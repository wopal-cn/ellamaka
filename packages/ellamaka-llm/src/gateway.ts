import {
  GatewayError,
  gatewayResponseError,
  type GatewayClient,
  type GatewayModel,
  type GatewayReasoningEffort,
  type GatewayResponse,
  type GatewayResponseRequest,
} from "@wopal/wopal-gateway-client"
import { Stream } from "effect"
import { LLMEvent, type UsageInput } from "./events"
import type { FinishReason, ProviderMetadata } from "./types"

export type GatewayInput = Exclude<NonNullable<GatewayResponseRequest["input"]>, string>
export type GatewayTool = Extract<NonNullable<GatewayResponseRequest["tools"]>[number], { type: "function" }>

export interface GatewayLLMRequest {
  model: string
  system: readonly string[]
  history: GatewayInput
  tools?: readonly GatewayTool[]
  toolChoice?: "none" | "auto" | "required"
  effort?: GatewayReasoningEffort
  temperature?: number
  topP?: number
  maxOutputTokens?: number
  sessionID?: string
  headers?: Record<string, string>
}

type Prepared = Awaited<ReturnType<GatewayClient["prepare"]>>

function modelFor(prepared: Prepared, request: GatewayLLMRequest) {
  const model = prepared.models.find((item) => item.id === request.model)
  if (!model) throw new GatewayError("model_route_unavailable", 404)
  if (request.effort !== undefined && !model.effort.supported_levels.includes(request.effort)) {
    throw new GatewayError("unsupported_reasoning_effort", 400)
  }
  return model
}

export function responsesRequest(request: GatewayLLMRequest, model: GatewayModel): GatewayResponseRequest {
  const promptCacheKey = request.sessionID && request.sessionID.trim() ? request.sessionID : undefined
  return {
    model: request.model,
    input: request.history,
    instructions: request.system.join("\n") || undefined,
    tools: request.tools?.length
      ? [...request.tools].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      : undefined,
    tool_choice: request.toolChoice,
    temperature: model.capabilities?.temperature === true ? request.temperature : undefined,
    top_p: model.capabilities?.top_p === true ? request.topP : undefined,
    max_output_tokens: request.maxOutputTokens ?? model.max_output_tokens,
    store: false,
    include: ["reasoning.encrypted_content"],
    reasoning: { effort: request.effort, summary: "auto" },
    prompt_cache_key: promptCacheKey,
  }
}

function usage(value: GatewayResponse["usage"]): UsageInput | undefined {
  if (!value) return
  const cached = value.input_tokens_details?.cached_tokens
  return {
    inputTokens: value.input_tokens,
    outputTokens: value.output_tokens,
    totalTokens: value.total_tokens,
    cacheReadInputTokens: cached,
    nonCachedInputTokens: cached === undefined ? undefined : Math.max(0, value.input_tokens - cached),
    reasoningTokens: value.output_tokens_details?.reasoning_tokens,
  }
}

export function gatewayReplayMetadata(
  scope: string,
  model: string,
  item: GatewayResponse["output"][number],
): ProviderMetadata {
  return { wopal: { scope, model, item } }
}

async function* convert(
  prepared: Prepared,
  request: GatewayLLMRequest,
  signal?: AbortSignal,
): AsyncGenerator<LLMEvent> {
  const model = modelFor(prepared, request)
  const text = new Set<string>()
  const thought = new Set<string>()
  const toolCalls = new Map<string, { id: string; name: string }>()
  let response: GatewayResponse | undefined
  yield LLMEvent.stepStart({ index: 0 })
  for await (const event of prepared.stream(responsesRequest(request, model), { signal, headers: request.headers })) {
    switch (event.type) {
      case "response.output_text.delta": {
        const id = `${event.item_id}:${event.content_index}`
        if (!text.has(id)) {
          text.add(id)
          yield LLMEvent.textStart({ id })
        }
        yield LLMEvent.textDelta({ id, text: event.delta })
        break
      }
      case "response.reasoning_summary_text.delta":
      case "response.reasoning_text.delta":
        if (!thought.has(event.item_id)) {
          thought.add(event.item_id)
          yield LLMEvent.reasoningStart({ id: event.item_id })
        }
        yield LLMEvent.reasoningDelta({ id: event.item_id, text: event.delta })
        break
      case "response.output_item.added":
        if (event.item.type === "function_call" && event.item.id) {
          const { call_id: id, name } = event.item
          toolCalls.set(event.item.id, { id, name })
          yield LLMEvent.toolInputStart({ id, name })
        }
        break
      case "response.function_call_arguments.delta": {
        const call = toolCalls.get(event.item_id)
        if (call) yield LLMEvent.toolInputDelta({ ...call, text: event.delta })
        break
      }
      case "response.completed":
      case "response.incomplete":
        response = event.response
        break
      case "response.failed":
        throw gatewayResponseError(event.response.error?.code)
      case "error":
        throw gatewayResponseError(event.code)
    }
  }

  if (!response) throw new GatewayError("incomplete_stream")
  const pending = []
  for (const item of response.output) {
    const metadata = gatewayReplayMetadata(prepared.scope, request.model, item)
    switch (item.type) {
      case "message":
        for (const [index, part] of item.content.entries()) {
          if (part.type !== "output_text") continue
          const id = `${item.id}:${index}`
          if (!text.delete(id)) {
            yield LLMEvent.textStart({ id })
            yield LLMEvent.textDelta({ id, text: part.text })
          }
          yield LLMEvent.textEnd({
            id,
            providerMetadata: item.content.length === 1 ? metadata : undefined,
          })
        }
        break
      case "reasoning":
        if (item.encrypted_content || thought.has(item.id) || item.summary.length > 0) {
          if (!thought.delete(item.id)) {
            yield LLMEvent.reasoningStart({ id: item.id })
            const summary = item.summary.map((entry) => entry.text).join("\n")
            if (summary) yield LLMEvent.reasoningDelta({ id: item.id, text: summary })
          }
          yield LLMEvent.reasoningEnd({ id: item.id, providerMetadata: metadata })
        }
        break
      case "function_call":
        pending.push({ item, metadata })
        break
      default:
        throw new GatewayError("invalid_gateway_request")
    }
  }
  for (const id of text) yield LLMEvent.textEnd({ id })
  for (const id of thought) yield LLMEvent.reasoningEnd({ id })
  for (const { item, metadata } of response.status === "completed" ? pending : []) {
    const call = { id: item.call_id, name: item.name, providerMetadata: metadata }
    yield LLMEvent.toolInputEnd(call)
    let input: unknown
    try {
      input = JSON.parse(item.arguments) as unknown
    } catch {
      yield LLMEvent.toolCall({ ...call, input: {} })
      yield LLMEvent.toolError({ ...call, message: "Invalid tool arguments" })
      continue
    }
    yield LLMEvent.toolCall({ ...call, input })
  }
  const reason: FinishReason =
    response.incomplete_details?.reason === "max_output_tokens"
      ? "length"
      : response.incomplete_details?.reason === "content_filter"
        ? "content-filter"
        : response.status !== "completed"
          ? "unknown"
          : pending.length
            ? "tool-calls"
            : "stop"
  const finish = { reason, usage: usage(response.usage) }
  yield LLMEvent.stepFinish({ index: 0, ...finish })
  yield LLMEvent.finish(finish)
}

export function gatewayStream(prepared: Prepared, request: GatewayLLMRequest, signal?: AbortSignal) {
  return Stream.fromAsyncIterable(convert(prepared, request, signal), (error: unknown) => error)
}

export async function gatewayGenerate(
  prepared: Prepared,
  request: GatewayLLMRequest,
  tool: GatewayTool,
  signal?: AbortSignal,
) {
  const model = modelFor(prepared, request)
  const response = await prepared.response(
    { ...responsesRequest({ ...request, tools: [tool] }, model), tool_choice: { type: "function", name: tool.name } },
    { signal, headers: request.headers },
  )
  if (response.status === "failed") throw gatewayResponseError(response.error?.code)
  if (response.status !== "completed") throw new GatewayError("incomplete_stream")
  const call = response.output.find((item) => item.type === "function_call" && item.name === tool.name)
  if (!call || call.type !== "function_call") throw new GatewayError("invalid_gateway_request")
  try {
    return JSON.parse(call.arguments) as unknown
  } catch {
    throw new GatewayError("invalid_gateway_request")
  }
}
