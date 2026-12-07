import { gatewayClient } from "@/gateway/connection"
import { SystemPrompt } from "../system"
import type { StreamRequest } from "../llm"
import type { Plugin } from "@/plugin"
import { Effect, Stream } from "effect"
import { asSchema } from "ai"
import { GatewayError, reasoningEfforts, type GatewayReasoningEffort } from "@wopal/wopal-gateway-client"
import { gatewayStream, LLMEvent, ToolResultValue, type GatewayInput, type GatewayTool } from "@wopal/ellamaka-llm"
import { resolveTools } from "./request"
import { gatewayHistory } from "./wopal-history"
import { errorMessage } from "@/util/error"

function effort(variant: string | undefined): GatewayReasoningEffort | undefined {
  if (!variant || variant === "default") return
  const selected = reasoningEfforts.find((value) => value === variant)
  if (!selected) throw new GatewayError("unsupported_reasoning_effort", 400)
  return selected
}

export const wopalStream = Effect.fn("LLM.wopalStream")(function* (input: StreamRequest, plugin: Plugin.Interface) {
  const gateway = yield* Effect.tryPromise({
    try: () => gatewayClient().prepare(input.abort),
    catch: (error) => error,
  })
  const configured = input.agent.model?.providerID === input.model.providerID &&
    input.agent.model.modelID === input.model.id ? input.agent.variant : undefined
  const system = [
    [
      ...(input.agent.prompt ? [input.agent.prompt] : SystemPrompt.provider(input.model)),
      ...input.system,
      ...(input.user.system ? [input.user.system] : []),
    ].filter(Boolean).join("\n"),
  ]
  yield* plugin.trigger(
    "experimental.chat.system.transform",
    { sessionID: input.sessionID, model: input.model },
    { system },
  )

  const tools = resolveTools(input)
  const definitions: GatewayTool[] = []
  for (const [name, tool] of Object.entries(tools)) {
    const inputSchema = yield* Effect.promise(() => Promise.resolve(asSchema(tool.inputSchema).jsonSchema))
    definitions.push({ type: "function", name, description: tool.description, parameters: { ...inputSchema }, strict: false })
  }

  const history = yield* Effect.try({
    try: (): GatewayInput => [
      ...gatewayHistory(input.gatewayHistory ?? [], input.model.id, gateway.scope, input.gatewayHistoryOptions),
      ...(input.gatewaySuffix ?? []),
    ],
    catch: (error) => error,
  })
  const selected = yield* Effect.try({
    try: () => effort(input.small ? undefined : input.user.model.variant ?? configured),
    catch: (error) => error,
  })
  const calls = new Map<string, Extract<LLMEvent, { type: "tool-call" }>>()
  const run = (call: Extract<LLMEvent, { type: "tool-call" }>) =>
    Effect.tryPromise({
      try: async () => {
        input.abort.throwIfAborted()
        const tool = Object.hasOwn(tools, call.name) ? tools[call.name] : undefined
        if (!tool?.execute) throw new Error(`Unknown or unavailable tool: ${call.name}`)
        const validator = asSchema(tool.inputSchema).validate
        const result = await validator?.(call.input)
        if (result?.success === false) throw new Error(`Invalid input for tool: ${call.name}`)
        const value = await tool.execute(result?.value ?? call.input, {
          toolCallId: call.id,
          messages: input.messages,
          abortSignal: input.abort,
        })
        return LLMEvent.toolResult({
          id: call.id,
          name: call.name,
          result: ToolResultValue.make(value),
        })
      },
      catch: (error) => LLMEvent.toolError({
        id: call.id,
        name: call.name,
        message: errorMessage(error),
        error,
      }),
    }).pipe(Effect.catch((error) => Effect.succeed(error)))

  return gatewayStream(gateway, {
    model: input.model.id,
    history,
    tools: definitions,
    toolChoice: input.toolChoice,
    system,
    effort: selected,
    temperature: input.agent.temperature,
    topP: input.agent.topP,
    sessionID: input.sessionID,
  }, input.abort).pipe(
    Stream.mapEffect((event): Effect.Effect<ReadonlyArray<LLMEvent>> => {
      if ("name" in event && !Object.hasOwn(tools, event.name)) {
        const lower = event.name.toLowerCase()
        if (Object.hasOwn(tools, lower)) event = { ...event, name: lower }
      }
      if (event.type === "tool-call") calls.set(event.id, event)
      if (event.type === "tool-error") calls.delete(event.id)
      if (event.type !== "step-finish") return Effect.succeed([event])
      const batch = [...calls.values()]
      calls.clear()
      return Effect.forEach(batch, run, { concurrency: "unbounded" }).pipe(
        Effect.map((outputs) => [...outputs, event]),
      )
    }),
    Stream.flatMap(Stream.fromIterable),
  )
})
