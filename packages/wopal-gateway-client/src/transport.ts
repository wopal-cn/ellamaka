import OpenAI from "openai"
import type { Response, ResponseCreateParamsBase, ResponseStreamEvent } from "openai/resources/responses/responses"
import { parseCatalog, type GatewayReasoningEffort } from "./catalog.js"
import { GatewayError, gatewayError } from "./error.js"

export type GatewayConnection = { baseURL: string; auth: "none" } | { baseURL: string; auth: "api-key"; key: string }

type SdkResponseRequest = Omit<ResponseCreateParamsBase, "stream">
export type GatewayResponseRequest = Omit<SdkResponseRequest, "reasoning"> & {
  reasoning?:
    | (Omit<NonNullable<SdkResponseRequest["reasoning"]>, "effort"> & {
        effort?: GatewayReasoningEffort | null
      })
    | null
}
export type GatewayResponse = Response
export type GatewayResponseEvent = ResponseStreamEvent

export interface GatewayRequestOptions {
  signal?: AbortSignal
  headers?: Record<string, string>
}

export function normalizeGatewayURL(raw: string): string {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new GatewayError("invalid_connection")
  }
  const loopback =
    url.hostname === "localhost" || url.hostname === "[::1]" || /^127\.(?:\d{1,3}\.){2}\d{1,3}$/.test(url.hostname)
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && loopback))
  ) {
    throw new GatewayError("invalid_connection")
  }
  return url.origin + url.pathname.replace(/\/+$/, "")
}

export function normalizeConnection(connection: GatewayConnection): GatewayConnection {
  const baseURL = normalizeGatewayURL(connection.baseURL)
  if (connection.auth === "none") return { baseURL, auth: "none" }
  const key = connection.key.trim()
  if (!key || /[\r\n]/.test(connection.key)) throw new GatewayError("missing_credentials")
  return { baseURL, auth: "api-key", key }
}

export function createTransport(connection: GatewayConnection, shutdown: AbortSignal) {
  const sdk = new OpenAI({
    baseURL: connection.baseURL,
    apiKey: connection.auth === "api-key" ? connection.key : "unused",
    defaultHeaders: connection.auth === "none" ? { Authorization: null } : undefined,
    organization: null,
    project: null,
    webhookSecret: null,
    maxRetries: 0,
    timeout: 60_000,
    logLevel: "off",
    fetchOptions: { redirect: "error" },
  })

  function options(request?: GatewayRequestOptions) {
    return {
      signal: request?.signal ? AbortSignal.any([shutdown, request.signal]) : shutdown,
      headers: {
        ...request?.headers,
        // The host may provide attribution but connection settings own authentication.
        Authorization: connection.auth === "api-key" ? `Bearer ${connection.key}` : null,
        "OpenAI-Organization": null,
        "OpenAI-Project": null,
      },
    }
  }

  // The locked SDK serializes Gateway's "max" effort unchanged but omits it from its types.
  function sdkBody(body: GatewayResponseRequest): SdkResponseRequest {
    return body as SdkResponseRequest
  }

  return {
    async models(kind: "aggregate" | "raw", signal?: AbortSignal) {
      const request = options({ signal })
      try {
        const { data } = await sdk
          .get<unknown>(kind === "aggregate" ? "/models" : "/models/raw", request)
          .withResponse()
        return parseCatalog(data)
      } catch (error) {
        throw gatewayError(error, request.signal)
      }
    },
    async response(body: GatewayResponseRequest, request?: GatewayRequestOptions): Promise<GatewayResponse> {
      const settings = options(request)
      try {
        return await sdk.responses.create({ ...sdkBody(body), stream: false }, settings)
      } catch (error) {
        throw gatewayError(error, settings.signal)
      }
    },
    async *stream(body: GatewayResponseRequest, request?: GatewayRequestOptions): AsyncGenerator<GatewayResponseEvent> {
      const settings = options(request)
      try {
        let terminal = false
        const events = await sdk.responses.create({ ...sdkBody(body), stream: true }, settings)
        for await (const event of events) {
          terminal ||=
            event.type === "response.completed" ||
            event.type === "response.incomplete" ||
            event.type === "response.failed" ||
            event.type === "error"
          yield event
        }
        if (settings.signal.aborted) throw new GatewayError("aborted")
        if (!terminal) throw new GatewayError("incomplete_stream")
      } catch (error) {
        throw gatewayError(error, settings.signal)
      }
    },
  }
}
