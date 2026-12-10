import type { Context } from "@deepseek-ai/cordis"
import type {} from "@deepseek-ai/dsh-api-session-controller"
import type {} from "@deepseek-ai/dsh-commands"
import type {} from "@deepseek-ai/dsh-attachment"
import type {
  GenerateOptions,
  LlmResolvedModelInfo,
  StreamChunk,
  ContentBlock,
  ReasoningEffortId,
  ToolCallId,
} from "@deepseek-ai/dsh-llm"
import {
  GatewayError,
  gatewayResponseError,
  type GatewayClient,
  type GatewayModel,
  type GatewayResponse,
  type GatewayResponseRequest,
} from "@wopal/wopal-gateway-client"

type DshLlmModule = typeof import("@deepseek-ai/dsh-llm")
type Prepared = Awaited<ReturnType<GatewayClient["prepare"]>>
type Input = Exclude<NonNullable<GatewayResponseRequest["input"]>, string>
type Output = Extract<GatewayResponse["output"][number], { type: "message" | "reasoning" | "function_call" }>

function info(model: GatewayModel): LlmResolvedModelInfo {
  // DSH treats undefined inputModalities as unrestricted; project missing catalog modalities conservatively to text.
  const inputModalities =
    model.input_modalities === undefined
      ? (["text"] as const)
      : model.input_modalities.filter((item): item is "text" | "image" => item === "text" || item === "image")
  return {
    provider: "wopal",
    id: model.id,
    name: model.id,
    inputModalities,
    context: model.context_window ? { contextWindow: model.context_window } : undefined,
    defaultMaxTokens: model.max_output_tokens,
    reasoning: {
      efforts: model.effort.supported_levels.map((effort) => ({ id: effort as ReasoningEffortId, name: effort })),
    },
    systemPromptUpdate: "in-history",
  }
}

function replayItems(value: unknown, scope: string, model: string): Output[] | undefined {
  if (!value || typeof value !== "object" || !("response" in value)) return
  const envelope = value.response
  if (!envelope || typeof envelope !== "object") return
  const candidate = envelope as { scope?: unknown; model?: unknown; items?: unknown }
  if (candidate.scope !== scope || candidate.model !== model || !Array.isArray(candidate.items)) return
  return candidate.items.filter(
    (item): item is Output =>
      item &&
      typeof item === "object" &&
      (item.type === "message" ||
        item.type === "function_call" ||
        (item.type === "reasoning" && item.encrypted_content)),
  )
}

async function responsesInput(options: GenerateOptions, prepared: Prepared, ctx: Context) {
  const input: Input = []
  const leading = options.messages[0]
  const instructions = [options.system]
  const messages = leading?.role === "system" ? options.messages.slice(1) : options.messages
  if (leading?.role === "system") {
    instructions.push(
      leading.content
        .map((part) => {
          if (part.type !== "text") throw new GatewayError("invalid_gateway_request")
          return part.text
        })
        .join("\n"),
    )
  }
  for (const message of messages) {
    if (message.role === "assistant") {
      const replay = replayItems(message.source.replayState, prepared.scope, options.model)
      if (replay) {
        input.push(...replay)
        continue
      }
    }

    const content: Array<
      { type: "input_text"; text: string } | { type: "input_image"; image_url: string; detail: "auto" }
    > = []
    for (const part of message.content) {
      switch (part.type) {
        case "text":
          content.push({ type: "input_text", text: part.text })
          break
        case "image": {
          if (part.offloaded) throw new GatewayError("invalid_gateway_request")
          const image = await ctx.attachments.readImage(part.attachment, options.signal)
          content.push({
            type: "input_image",
            image_url: `data:${image.ref.mediaType};base64,${Buffer.from(image.data).toString("base64")}`,
            detail: "auto",
          })
          break
        }
        case "tool-call":
          if (content.length) input.push({ role: "assistant", content: content.splice(0) })
          input.push({ type: "function_call", call_id: part.id, name: part.name, arguments: part.arguments })
          break
        case "reasoning":
        case "tool-addition":
        case "tool-removal":
          break
        default:
          throw new GatewayError("invalid_gateway_request")
      }
    }
    if (message.role === "tool") {
      input.push({ type: "function_call_output", call_id: message.toolCallId, output: content })
    } else if (content.length) {
      input.push({ role: message.role, content })
    }
  }
  return { input, instructions: instructions.filter(Boolean).join("\n") || undefined }
}

function failure(runtime: DshLlmModule, error: unknown) {
  if (!(error instanceof GatewayError)) return new runtime.LlmError("Wopal Gateway request failed", "TRANSPORT")
  const status = error.status
  const retry = error.headers["retry-after"]
  const delay = error.headers["retry-after-ms"]
    ? Number(error.headers["retry-after-ms"])
    : retry
      ? /^\d+$/.test(retry)
        ? Number(retry) * 1000
        : Date.parse(retry) - Date.now()
      : undefined
  const code =
    error.code === "aborted"
      ? "ABORTED"
      : status === 401 || error.code === "missing_credentials"
        ? "AUTH"
        : status === 429
          ? "RATE_LIMIT"
          : status === 413 || error.code === "context_length_exceeded"
            ? "CONTEXT_WINDOW_EXCEEDED"
            : error.code === "model_route_unavailable"
              ? "UNKNOWN_MODEL"
              : error.code === "gateway_timeout"
                ? "TIMEOUT"
                : error.code === "incomplete_stream"
                  ? "STREAM_CLOSED"
                  : status && status >= 500
                    ? "SERVER"
                    : status
                      ? "INVALID_REQUEST"
                      : "TRANSPORT"
  return new runtime.LlmError(error.message, code, {
    status,
    providerRetryAfterMs: delay !== undefined && delay > 0 ? delay : undefined,
  })
}

async function* streamRequest(
  prepared: Prepared,
  model: GatewayModel,
  options: GenerateOptions,
  runtime: DshLlmModule,
  ctx: Context,
): AsyncGenerator<StreamChunk> {
  try {
    const reasoningEffort =
      options.reasoningEffort && model.effort.supported_levels.find((effort) => effort === options.reasoningEffort)
    if (options.reasoningEffort && !reasoningEffort) throw new GatewayError("unsupported_reasoning_effort", 400)
    if (options.stop?.length) throw new GatewayError("invalid_gateway_request")
    const body = await responsesInput(options, prepared, ctx)
    let response: GatewayResponse | undefined
    const toolCalls = new Map<number, { id: ToolCallId; name: string }>()
    const opened = new Map<number, "text" | "reasoning" | "tool-call">()
    const promptCacheKey = options.sessionId && options.sessionId.trim() ? options.sessionId : undefined
    for await (const event of prepared.stream(
      {
        ...body,
        model: model.id,
        store: false,
        include: ["reasoning.encrypted_content"],
        reasoning: { effort: reasoningEffort || undefined, summary: "auto" },
        prompt_cache_key: promptCacheKey,
        max_output_tokens: options.maxTokens ?? model.max_output_tokens,
        temperature: model.capabilities?.temperature === true ? options.temperature : undefined,
        tools: options.tools
          ?.map((tool) => ({
            type: "function" as const,
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
            strict: false,
          }))
          .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
      },
      { signal: options.signal, headers: runtime.attributionHeaders() },
    )) {
      if (event.type === "response.completed" || event.type === "response.incomplete") response = event.response
      if (event.type === "response.failed") throw gatewayResponseError(event.response.error?.code)
      if (event.type === "error") throw gatewayResponseError(event.code)
      if (event.type === "response.output_item.added" && event.item.type === "function_call") {
        toolCalls.set(event.output_index, { id: event.item.call_id as ToolCallId, name: event.item.name })
      }
      if (
        event.type === "response.output_text.delta" ||
        event.type === "response.reasoning_summary_text.delta" ||
        event.type === "response.reasoning_text.delta" ||
        event.type === "response.function_call_arguments.delta"
      ) {
        const index = event.output_index
        const type =
          event.type === "response.output_text.delta"
            ? "text"
            : event.type === "response.function_call_arguments.delta"
              ? "tool-call"
              : "reasoning"
        if (!opened.has(index)) {
          opened.set(index, type)
          yield { type: "block-start", index, blockType: type }
        }
        if (type === "text") yield { type: "text-delta", index, text: event.delta }
        if (type === "reasoning") yield { type: "reasoning-delta", index, text: event.delta }
        if (type === "tool-call") {
          const call = toolCalls.get(index)
          if (!call) throw new GatewayError("invalid_gateway_request")
          yield { type: "tool-call-delta", index, ...call, argumentsDelta: event.delta }
        }
      }
    }
    if (!response) throw new GatewayError("incomplete_stream")
    let tool = false
    for (const [index, item] of response.output.entries()) {
      let block: ContentBlock
      switch (item.type) {
        case "message":
          block = {
            type: "text",
            text: item.content.map((part) => (part.type === "output_text" ? part.text : part.refusal)).join(""),
          }
          break
        case "reasoning":
          block = { type: "reasoning", text: item.summary.map((part) => part.text).join("\n") }
          break
        case "function_call":
          if (response.status !== "completed") throw new GatewayError("incomplete_stream")
          tool = true
          block = { type: "tool-call", id: item.call_id as ToolCallId, name: item.name, arguments: item.arguments }
          break
        default:
          throw new GatewayError("invalid_gateway_request")
      }
      if (!opened.has(index)) yield { type: "block-start", index, blockType: block.type }
      yield { type: "block-end", index, block }
    }
    const usage = response.usage
    if (usage) {
      const cached =
        typeof usage.input_tokens_details?.cached_tokens === "number" &&
        Number.isFinite(usage.input_tokens_details.cached_tokens)
          ? usage.input_tokens_details.cached_tokens
          : undefined
      const reasoning =
        typeof usage.output_tokens_details?.reasoning_tokens === "number" &&
        Number.isFinite(usage.output_tokens_details.reasoning_tokens)
          ? usage.output_tokens_details.reasoning_tokens
          : undefined
      const total =
        typeof usage.total_tokens === "number" && Number.isFinite(usage.total_tokens) ? usage.total_tokens : undefined
      yield {
        type: "usage",
        usage: {
          inputTokens: Math.max(0, usage.input_tokens - (cached ?? 0)),
          outputTokens: usage.output_tokens,
          ...(total !== undefined ? { totalTokens: total } : {}),
          ...(cached !== undefined ? { cacheReadTokens: cached } : {}),
          ...(reasoning !== undefined ? { reasoningTokens: reasoning } : {}),
        },
      }
    }
    const maxTokens = response.incomplete_details?.reason === "max_output_tokens"
    if (response.status !== "completed" && !maxTokens) throw new GatewayError("incomplete_stream")
    yield {
      type: "finish",
      reason: { kind: maxTokens ? "max-tokens" : tool ? "tool-calls" : "stop" },
      replayState: { response: { scope: prepared.scope, model: model.id, items: response.output } },
    }
  } catch (error) {
    throw failure(runtime, error)
  }
}

export function createGatewayHostPlugin(runtime: DshLlmModule, client: GatewayClient) {
  return {
    name: "ellamaka-wopal-gateway",
    inject: ["llm", "attachments", "commands", "sessionController"],
    apply(ctx: Context) {
      class Adapter extends runtime.LlmAdapter {
        override providerInfo() {
          return { id: "wopal", name: "Wopal Gateway" }
        }
        override async listModels() {
          return (await client.discover()).models.map(info)
        }
        override async resolveModel(_provider: string, model: string) {
          const match = (await client.discover()).models.find((item) => item.id === model)
          if (!match) throw new runtime.LlmError("The Gateway model is not available", "UNKNOWN_MODEL")
          return info(match)
        }
        override async prepareCall(_provider: string, model: string, signal?: AbortSignal) {
          try {
            const prepared = await client.prepare(signal)
            const match = prepared.models.find((item) => item.id === model)
            if (!match) throw new GatewayError("model_route_unavailable", 404)
            return {
              model: info(match),
              stream: (options: GenerateOptions) => streamRequest(prepared, match, options, runtime, ctx),
            }
          } catch (error) {
            throw failure(runtime, error)
          }
        }
        override async *stream(options: GenerateOptions) {
          const prepared = await this.prepareCall(options.provider, options.model, options.signal)
          yield* prepared.stream(options)
        }
      }

      ctx.effect(() => {
        const disposeAdapter = ctx.llm.registerAdapter(["wopal"], new Adapter())
        const unsubscribe = client.subscribe(() => ctx.emit("llm/models-updated", "wopal"))
        const unregister = ctx.commands.register({
          name: "refresh-models",
          description: "Refresh Wopal Gateway models or restore default reasoning with --reset-effort",
          async handler(invocation) {
            const flag = invocation.rawInput.trim()
            if (flag && flag !== "--reset-effort")
              return { kind: "error", text: "Usage: /refresh-models [--reset-effort]" }
            const snapshot = await client.refresh()
            if (snapshot.status !== "success") {
              return { kind: "error", text: snapshot.error?.message ?? "Wopal Gateway is not configured" }
            }
            if (flag) {
              const { agent, signal } = invocation
              const current = agent.model.current()
              if (
                signal.aborted ||
                agent.status !== "idle" ||
                current?.provider !== "wopal" ||
                !snapshot.models.some((model) => model.id === current.model)
              ) {
                return { kind: "error", text: "Unable to reset reasoning for the current session model" }
              }
              try {
                await ctx.sessionController.selectModel({
                  sessionId: agent.session.id,
                  provider: "wopal",
                  model: current.model,
                })
              } catch {
                return { kind: "error", text: "Unable to update the current session model" }
              }
            }
            return { kind: "success", text: `Wopal Gateway returned ${snapshot.models.length} models` }
          },
        })
        return () => {
          unregister()
          unsubscribe()
          disposeAdapter()
        }
      })
    },
  }
}
