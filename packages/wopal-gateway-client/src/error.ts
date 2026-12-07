import OpenAI from "openai"

const messages = {
  aborted: "The Gateway request was canceled",
  gateway_unavailable: "The Gateway request failed",
  invalid_connection: "The Gateway API URL must use HTTPS or loopback HTTP",
  missing_credentials: "The Gateway API key is missing or belongs to a different address",
  unconfigured: "The Gateway connection is not configured",
  invalid_catalog: "The Gateway returned an invalid model catalog",
  incomplete_stream: "The Gateway stream ended before a terminal event",
  gateway_timeout: "The Gateway request timed out",
  invalid_gateway_request: "The Gateway rejected the request",
  invalid_api_key: "The Gateway rejected the API key",
  authentication_error: "The Gateway rejected the API key",
  model_route_unavailable: "The Gateway model is no longer available",
  unsupported_reasoning_effort: "The Gateway model does not offer the selected reasoning effort",
  context_length_exceeded: "The Gateway model context is full",
  rate_limit_exceeded: "The Gateway rate limit was reached",
} as const

export type GatewayErrorCode = keyof typeof messages

export class GatewayError extends Error {
  override readonly name = "GatewayError"

  constructor(
    readonly code: GatewayErrorCode,
    readonly status?: number,
    readonly headers: Readonly<Record<string, string>> = {},
  ) {
    super(messages[code])
  }

  get retryable() {
    return (
      (this.code === "gateway_unavailable" && this.status === undefined) ||
      this.code === "gateway_timeout" ||
      this.status === 429 ||
      (this.status !== undefined && this.status >= 500)
    )
  }
}

export function gatewayResponseError(code?: string | null, headers?: Readonly<Record<string, string>>): GatewayError {
  switch (code) {
    case "model_route_unavailable":
      return new GatewayError(code, 404, headers)
    case "unsupported_reasoning_effort":
      return new GatewayError(code, 400, headers)
    case "context_length_exceeded":
      return new GatewayError(code, 413, headers)
    case "authentication_error":
    case "invalid_api_key":
      return new GatewayError(code, 401, headers)
    case "rate_limit_exceeded":
      return new GatewayError(code, 429, headers)
    default:
      return new GatewayError("gateway_unavailable", 502, headers)
  }
}

function sanitizeHeaders(headers: Headers): Record<string, string> {
  const result: Record<string, string> = {}
  const after = headers.get("retry-after")
  if (after && /^\d{1,9}$/.test(after)) {
    result["retry-after"] = after
  } else if (after && /^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(after)) {
    const date = Date.parse(after)
    if (Number.isFinite(date)) result["retry-after"] = new Date(date).toUTCString()
  }
  const milliseconds = headers.get("retry-after-ms")
  if (milliseconds && /^\d{1,9}$/.test(milliseconds)) result["retry-after-ms"] = milliseconds
  return result
}

export function gatewayError(error: unknown, signal?: AbortSignal): GatewayError {
  if (error instanceof GatewayError) return error
  if (signal?.aborted || error instanceof OpenAI.APIUserAbortError) return new GatewayError("aborted")
  if (error instanceof OpenAI.APIConnectionTimeoutError) return new GatewayError("gateway_timeout")
  if (error instanceof OpenAI.APIError) {
    const headers = error.headers ? sanitizeHeaders(error.headers) : {}
    if (error.status === undefined && typeof error.code === "string") {
      return gatewayResponseError(error.code, headers)
    }
    const code =
      typeof error.code === "string" && Object.hasOwn(messages, error.code)
        ? (error.code as GatewayErrorCode)
        : error.status === 401
          ? "invalid_api_key"
          : error.status && error.status < 500 && error.status !== 429
            ? "invalid_gateway_request"
            : "gateway_unavailable"
    return new GatewayError(code, error.status, headers)
  }
  return new GatewayError("gateway_unavailable")
}
