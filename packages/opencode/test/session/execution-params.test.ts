import { NodeFileSystem } from "@effect/platform-node"
import { FetchHttpClient } from "effect/unstable/http"
import { describe, expect } from "bun:test"
import { Cause, Deferred, Effect, Exit, Fiber, Layer, Stream } from "effect"
import { sessionModelKey } from "@wopal/ellamaka-core/session-settings"
import { LLMEvent, responsesRequest, Usage } from "@wopal/ellamaka-llm"
import { GatewayError, type GatewayModel } from "@wopal/wopal-gateway-client"
import { createEllamakaClient } from "@wopal/ellamaka-sdk/v2/client"
import { createPluginClient } from "@/plugin/client-compat"
import { Agent as AgentSvc } from "../../src/agent/agent"
import { BackgroundJob } from "@/background/job"
import { Bus } from "../../src/bus"
import { Command } from "../../src/command"
import { Config } from "@/config/config"
import { CrossSpawnSpawner } from "@wopal/ellamaka-core/cross-spawn-spawner"
import { Env } from "../../src/env"
import { EventV2Bridge } from "@/event-v2-bridge"
import { Format } from "../../src/format"
import { Git } from "../../src/git"
import { Image } from "../../src/image/image"
import { InternalHook } from "@/hook/internal-hook"
import { Instruction } from "../../src/session/instruction"
import { LLM } from "../../src/session/llm"
import { LSP } from "@/lsp/lsp"
import { MCP } from "../../src/mcp"
import { ModelID, ProviderID } from "../../src/provider/schema"
import { Permission } from "../../src/permission"
import { Plugin } from "../../src/plugin"
import { Provider as ProviderSvc } from "@/provider/provider"
import { Question } from "../../src/question"
import { Reference } from "../../src/reference/reference"
import { RepositoryCache } from "../../src/reference/repository-cache"
import { Ripgrep } from "../../src/file/ripgrep"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { Server } from "../../src/server/server"
import { Session } from "@/session/session"
import { SessionCompaction } from "../../src/session/compaction"
import { SessionExecutionParams } from "../../src/session/execution-params"
import { SessionProcessor } from "../../src/session/processor"
import { SessionPrompt } from "../../src/session/prompt"
import { SessionRevert } from "../../src/session/revert"
import { SessionRunState } from "../../src/session/run-state"
import { MessageID, PartID } from "../../src/session/schema"
import { SessionStatus } from "../../src/session/status"
import { SessionSummary } from "../../src/session/summary"
import { Skill } from "../../src/skill"
import { SyncEvent } from "@/sync"
import { SystemPrompt } from "../../src/session/system"
import { Todo } from "../../src/session/todo"
import { ToolRegistry } from "@/tool/registry"
import { Truncate } from "@/tool/truncate"
import { AppFileSystem } from "@wopal/ellamaka-core/filesystem"
import * as Log from "@wopal/ellamaka-core/util/log"
import { TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

void Log.init({ print: false })

const capturedRequests: LLM.StreamInput[] = []
let llmStreamGate: Deferred.Deferred<void> | undefined
let llmStarted: Deferred.Deferred<void> | undefined

const fakeLLM = Layer.succeed(
  LLM.Service,
  LLM.Service.of({
    stream: (input: LLM.StreamInput) => {
      capturedRequests.push(input)
      return Stream.unwrap(
        Effect.gen(function* () {
          if (llmStarted) yield* Deferred.succeed(llmStarted, undefined)
          if (llmStreamGate) yield* Deferred.await(llmStreamGate)
          return Stream.fromIterable([
            LLMEvent.stepStart({ index: 0 }),
            LLMEvent.textStart({ id: "t1" }),
            LLMEvent.textDelta({ id: "t1", text: "ok" }),
            LLMEvent.textEnd({ id: "t1" }),
            LLMEvent.stepFinish({
              index: 0,
              reason: "stop",
              usage: new Usage({ inputTokens: 10, outputTokens: 5 }),
            }),
            LLMEvent.finish({
              reason: "stop",
              usage: new Usage({ inputTokens: 10, outputTokens: 5 }),
            }),
          ])
        }),
      )
    },
  }),
)

const summary = Layer.succeed(
  SessionSummary.Service,
  SessionSummary.Service.of({
    summarize: () => Effect.void,
  }),
)

const mcp = Layer.succeed(
  MCP.Service,
  MCP.Service.of({
    status: () => Effect.succeed({}),
    clients: () => Effect.succeed({}),
    capabilityEntries: () => Effect.succeed([]),
    tools: () => Effect.succeed({}),
    prompts: () => Effect.succeed({}),
    resources: () => Effect.succeed({}),
    add: () => Effect.succeed({ status: { status: "disabled" as const } }),
    connect: () => Effect.void,
    disconnect: () => Effect.void,
    getPrompt: () => Effect.succeed(undefined),
    readResource: () => Effect.succeed(undefined),
    startAuth: () => Effect.die("unexpected MCP auth in execution-params tests"),
    authenticate: () => Effect.die("unexpected MCP auth in execution-params tests"),
    finishAuth: () => Effect.die("unexpected MCP auth in execution-params tests"),
    removeAuth: () => Effect.void,
    supportsOAuth: () => Effect.succeed(false),
    hasStoredTokens: () => Effect.succeed(false),
    getAuthStatus: () => Effect.succeed("not_authenticated" as const),
  }),
)

const lsp = Layer.succeed(
  LSP.Service,
  LSP.Service.of({
    init: () => Effect.void,
    status: () => Effect.succeed([]),
    hasClients: () => Effect.succeed(false),
    touchFile: () => Effect.void,
    diagnostics: () => Effect.succeed({}),
    hover: () => Effect.succeed(undefined),
    definition: () => Effect.succeed([]),
    references: () => Effect.succeed([]),
    implementation: () => Effect.succeed([]),
    documentSymbol: () => Effect.succeed([]),
    workspaceSymbol: () => Effect.succeed([]),
    prepareCallHierarchy: () => Effect.succeed([]),
    incomingCalls: () => Effect.succeed([]),
    outgoingCalls: () => Effect.succeed([]),
  }),
)

let commandBeforeCalls = 0
let onCommandBefore: ((sessionID: string) => Effect.Effect<void>) | undefined

const pluginLayer = Layer.effect(
  Plugin.Service,
  Effect.gen(function* () {
    const base = yield* Plugin.Service
    return {
      list: base.list,
      init: base.init,
      trigger: (name, input, output) =>
        Effect.gen(function* () {
          if (name === "command.execute.before") {
            commandBeforeCalls += 1
            const payload = input as { sessionID?: string }
            if (onCommandBefore && payload.sessionID) {
              yield* onCommandBefore(payload.sessionID)
            }
          }
          return yield* base.trigger(name, input, output)
        }),
    }
  }),
).pipe(Layer.provide(Plugin.defaultLayer))

function makePromptLayer() {
  const status = SessionStatus.layer.pipe(Layer.provideMerge(Bus.layer))
  const run = SessionRunState.layer.pipe(Layer.provide(status))
  const infra = Layer.mergeAll(NodeFileSystem.layer, CrossSpawnSpawner.defaultLayer)
  const deps = Layer.mergeAll(
    Session.defaultLayer,
    fakeLLM,
    Env.defaultLayer,
    AgentSvc.defaultLayer,
    Command.defaultLayer,
    Permission.defaultLayer,
    pluginLayer,
    Config.defaultLayer,
    ProviderSvc.defaultLayer,
    lsp,
    mcp,
    AppFileSystem.defaultLayer,
    BackgroundJob.defaultLayer,
    status,
    SyncEvent.defaultLayer,
    EventV2Bridge.defaultLayer,
    InternalHook.defaultLayer,
  ).pipe(Layer.provideMerge(infra))
  const question = Question.layer.pipe(Layer.provideMerge(deps))
  const todo = Todo.layer.pipe(Layer.provideMerge(deps))
  const registry = ToolRegistry.layer.pipe(
    Layer.provide(Skill.defaultLayer),
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(CrossSpawnSpawner.defaultLayer),
    Layer.provide(RepositoryCache.defaultLayer),
    Layer.provide(Git.defaultLayer),
    Layer.provide(Reference.defaultLayer),
    Layer.provide(Ripgrep.defaultLayer),
    Layer.provide(Format.defaultLayer),
    Layer.provide(RuntimeFlags.layer({ experimentalEventSystem: true })),
    Layer.provideMerge(todo),
    Layer.provideMerge(question),
    Layer.provideMerge(deps),
  )
  const trunc = Truncate.layer.pipe(Layer.provideMerge(deps))
  const proc = SessionProcessor.layer.pipe(
    Layer.provide(summary),
    Layer.provide(Image.defaultLayer),
    Layer.provide(RuntimeFlags.layer({ experimentalEventSystem: true })),
    Layer.provideMerge(deps),
  )
  const compact = SessionCompaction.layer.pipe(
    Layer.provide(RuntimeFlags.layer({ experimentalEventSystem: true })),
    Layer.provideMerge(proc),
    Layer.provideMerge(deps),
  )
  return SessionPrompt.layer.pipe(
    Layer.provideMerge(SessionRevert.defaultLayer),
    Layer.provide(Image.defaultLayer),
    Layer.provide(Reference.defaultLayer),
    Layer.provide(summary),
    Layer.provideMerge(run),
    Layer.provideMerge(compact),
    Layer.provideMerge(proc),
    Layer.provideMerge(registry),
    Layer.provideMerge(trunc),
    Layer.provide(Instruction.defaultLayer),
    Layer.provide(SystemPrompt.defaultLayer),
    Layer.provide(RuntimeFlags.layer({ experimentalEventSystem: true })),
    Layer.provideMerge(deps),
    Layer.provide(summary),
  )
}

const it = testEffect(makePromptLayer())

const modelA = { providerID: ProviderID.make("test"), modelID: ModelID.make("model-a") }
const modelB = { providerID: ProviderID.make("test"), modelID: ModelID.make("model-b") }
const modelC = { providerID: ProviderID.make("test"), modelID: ModelID.make("model-c") }

const baseCfg = {
  model: "test/model-a",
  provider: {
    test: {
      name: "Test",
      npm: "@ai-sdk/openai",
      env: [],
      options: { apiKey: "test-key" },
      models: {
        "model-a": {
          name: "Model A",
          variants: { none: {}, low: {}, medium: {}, high: {}, xhigh: {} },
        },
        "model-b": {
          name: "Model B",
          variants: { none: {}, low: {}, medium: {}, high: {}, xhigh: {} },
        },
        "model-c": {
          name: "Model C",
          variants: { low: {}, high: {} },
        },
      },
    },
  },
  agent: {
    plan: {
      mode: "primary" as const,
      model: "test/model-b",
      variant: "low",
    },
    helper: {
      mode: "subagent" as const,
      model: "test/model-c",
      variant: "low",
    },
    compaction: {
      model: "test/model-a",
    },
  },
  command: {
    "plain-cmd": {
      template: "Run plain command",
    },
    "override-cmd": {
      template: "Run override command",
      agent: "plan",
      model: "test/model-b",
    },
    "subtask-cmd": {
      template: "Run subtask command",
      agent: "helper",
      subtask: true,
      description: "subtask probe",
    },
  },
}

const resetCaptures = () => {
  capturedRequests.length = 0
  llmStreamGate = undefined
  llmStarted = undefined
}

describe("session execution parameter inheritance (T01)", () => {
  it.instance(
    "preserves xhigh variant and target agent on same-model and omitted-param noReply notifications",
    () =>
      Effect.gen(function* () {
        resetCaptures()
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const session = yield* sessions.create({
          settings: {
            model: modelA,
            variants: { [sessionModelKey(modelA)]: "xhigh" },
          },
        })

        const first = yield* prompt.prompt({
          sessionID: session.id,
          agent: "build",
          model: modelA,
          variant: "xhigh",
          noReply: true,
          parts: [{ type: "text", text: "initial task" }],
        })
        expect(first.info.role).toBe("user")
        if (first.info.role !== "user") return
        expect(first.info.model.variant).toBe("xhigh")

        // Old-style notification: explicit same model, omitted variant and agent
        const sameModelNotice = yield* prompt.prompt({
          sessionID: session.id,
          model: modelA,
          noReply: true,
          parts: [{ type: "text", text: "system reminder (same model)", synthetic: true }],
        })
        expect(sameModelNotice.info.role).toBe("user")
        if (sameModelNotice.info.role !== "user") return
        expect(sameModelNotice.info.agent).toBe("build")
        expect(sameModelNotice.info.model).toEqual({
          providerID: modelA.providerID,
          modelID: modelA.modelID,
          variant: "xhigh",
        })

        // New-style notification: omitted agent, model, and variant
        const omittedNotice = yield* prompt.prompt({
          sessionID: session.id,
          noReply: true,
          parts: [{ type: "text", text: "system reminder (omitted)", synthetic: true }],
        })
        expect(omittedNotice.info.role).toBe("user")
        if (omittedNotice.info.role !== "user") return
        expect(omittedNotice.info.agent).toBe("build")
        expect(omittedNotice.info.model).toEqual({
          providerID: modelA.providerID,
          modelID: modelA.modelID,
          variant: "xhigh",
        })

        const persisted = yield* sessions.get(session.id)
        expect(persisted.settings?.variants?.[sessionModelKey(modelA)]).toBe("xhigh")
      }),
    { config: baseCfg },
  )

  it.instance(
    "inherits non-default target agent without switching to configured agent model",
    () =>
      Effect.gen(function* () {
        resetCaptures()
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const session = yield* sessions.create({
          agent: "plan",
          settings: {
            model: modelA,
            variants: { [sessionModelKey(modelA)]: "xhigh" },
          },
        })

        const notice = yield* prompt.prompt({
          sessionID: session.id,
          noReply: true,
          parts: [{ type: "text", text: "reminder for plan session", synthetic: true }],
        })
        expect(notice.info.role).toBe("user")
        if (notice.info.role !== "user") return
        expect(notice.info.agent).toBe("plan")
        expect(notice.info.model).toEqual({
          providerID: modelA.providerID,
          modelID: modelA.modelID,
          variant: "xhigh",
        })
      }),
    { config: baseCfg },
  )

  it.instance(
    "legacy session without history keeps Session.model id and ignores projected Session.model.variant",
    () =>
      Effect.gen(function* () {
        resetCaptures()
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const session = yield* sessions.create({
          model: { providerID: modelB.providerID, id: modelB.modelID, variant: "low" },
        })

        const msg = yield* prompt.prompt({
          sessionID: session.id,
          noReply: true,
          parts: [{ type: "text", text: "legacy continuation" }],
        })
        expect(msg.info.role).toBe("user")
        if (msg.info.role !== "user") return
        expect(msg.info.model.providerID).toBe(modelB.providerID)
        expect(msg.info.model.modelID).toBe(modelB.modelID)
        expect(msg.info.model.variant).toBeUndefined()
      }),
    { config: baseCfg },
  )

  it.instance(
    "new session without target facts uses default agent and model",
    () =>
      Effect.gen(function* () {
        resetCaptures()
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const session = yield* sessions.create({})

        const msg = yield* prompt.prompt({
          sessionID: session.id,
          noReply: true,
          parts: [{ type: "text", text: "fresh start" }],
        })
        expect(msg.info.role).toBe("user")
        if (msg.info.role !== "user") return
        expect(msg.info.agent).toBe("build")
        expect(msg.info.model.providerID).toBe(modelA.providerID)
        expect(msg.info.model.modelID).toBe(modelA.modelID)
      }),
    { config: baseCfg },
  )
})

describe("session execution parameter boundaries (T02)", () => {
  it.instance(
    "preserves explicit default and none, isolates variants across models, and keeps in-flight snapshot while active",
    () =>
      Effect.gen(function* () {
        resetCaptures()
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const session = yield* sessions.create({
          settings: {
            model: modelA,
            variants: { [sessionModelKey(modelA)]: "xhigh" },
          },
        })

        // Explicit default and none must never be replaced by settings.variants
        const explicitDefault = yield* prompt.prompt({
          sessionID: session.id,
          variant: "default",
          noReply: true,
          parts: [{ type: "text", text: "default effort" }],
        })
        expect(explicitDefault.info.role).toBe("user")
        if (explicitDefault.info.role !== "user") return
        expect(explicitDefault.info.model.variant).toBe("default")

        const explicitNone = yield* prompt.prompt({
          sessionID: session.id,
          variant: "none",
          noReply: true,
          parts: [{ type: "text", text: "none effort" }],
        })
        expect(explicitNone.info.role).toBe("user")
        if (explicitNone.info.role !== "user") return
        expect(explicitNone.info.model.variant).toBe("none")

        // Cross-model isolation: switching to modelB with no saved variant must not copy modelA's xhigh
        const switchedModel = yield* prompt.prompt({
          sessionID: session.id,
          model: modelB,
          noReply: true,
          parts: [{ type: "text", text: "use model B" }],
        })
        expect(switchedModel.info.role).toBe("user")
        if (switchedModel.info.role !== "user") return
        expect(switchedModel.info.model.modelID).toBe(modelB.modelID)
        expect(switchedModel.info.model.variant).toBeUndefined()

        // Active A/xhigh run: updating settings to B/high before submission leaves notification on A/xhigh
        yield* sessions.setSettings(session.id, {
          model: modelA,
          variants: { [sessionModelKey(modelA)]: "xhigh", [sessionModelKey(modelB)]: "high" },
        })
        llmStarted = yield* Deferred.make<void>()
        llmStreamGate = yield* Deferred.make<void>()
        const runFiber = yield* prompt
          .prompt({
            sessionID: session.id,
            agent: "build",
            model: modelA,
            variant: "xhigh",
            parts: [{ type: "text", text: "active run on A/xhigh" }],
          })
          .pipe(Effect.forkChild)
        yield* Deferred.await(llmStarted)

        yield* sessions.setSettings(session.id, { model: modelB })
        const duringUnsubmitted = yield* prompt.prompt({
          sessionID: session.id,
          noReply: true,
          parts: [{ type: "text", text: "notice before B submitted", synthetic: true }],
        })
        expect(duringUnsubmitted.info.role).toBe("user")
        if (duringUnsubmitted.info.role !== "user") return
        expect(duringUnsubmitted.info.model).toEqual({
          providerID: modelA.providerID,
          modelID: modelA.modelID,
          variant: "xhigh",
        })

        // Accepting B/high as next snapshot updates subsequent active notification
        yield* prompt.prompt({
          sessionID: session.id,
          model: modelB,
          variant: "high",
          noReply: true,
          parts: [{ type: "text", text: "explicit B/high accepted" }],
        })
        const afterAccepted = yield* prompt.prompt({
          sessionID: session.id,
          noReply: true,
          parts: [{ type: "text", text: "notice after B accepted", synthetic: true }],
        })
        expect(afterAccepted.info.role).toBe("user")
        if (afterAccepted.info.role !== "user") return
        expect(afterAccepted.info.model).toEqual({
          providerID: modelB.providerID,
          modelID: modelB.modelID,
          variant: "high",
        })

        // Complete active run, then confirm idle notification reads saved settings
        yield* Deferred.succeed(llmStreamGate, undefined)
        yield* Fiber.await(runFiber)
        const idleNotice = yield* prompt.prompt({
          sessionID: session.id,
          noReply: true,
          parts: [{ type: "text", text: "idle notice", synthetic: true }],
        })
        expect(idleNotice.info.role).toBe("user")
        if (idleNotice.info.role !== "user") return
        expect(idleNotice.info.model).toEqual({
          providerID: modelB.providerID,
          modelID: modelB.modelID,
          variant: "high",
        })
      }),
    { config: baseCfg },
  )

  it.instance(
    "pre-accept failure does not pollute session snapshot or clear revert, and revert excludes reverted messages",
    () =>
      Effect.gen(function* () {
        resetCaptures()
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const revert = yield* SessionRevert.Service
        const session = yield* sessions.create({
          agent: "build",
          settings: {
            model: modelA,
            variants: { [sessionModelKey(modelA)]: "xhigh" },
          },
        })

        const first = yield* prompt.prompt({
          sessionID: session.id,
          agent: "build",
          model: modelA,
          variant: "xhigh",
          noReply: true,
          parts: [{ type: "text", text: "first A/xhigh" }],
        })
        const second = yield* prompt.prompt({
          sessionID: session.id,
          agent: "plan",
          model: modelB,
          variant: "low",
          noReply: true,
          parts: [{ type: "text", text: "second B/low" }],
        })
        yield* revert.revert({ sessionID: session.id, messageID: second.info.id })

        // Invalid agent must fail without clearing revert or polluting Session.agent/model
        const badExit = yield* prompt
          .prompt({
            sessionID: session.id,
            agent: "does-not-exist",
            noReply: true,
            parts: [{ type: "text", text: "bad" }],
          })
          .pipe(Effect.exit)
        expect(Exit.isFailure(badExit)).toBe(true)

        const afterBad = yield* sessions.get(session.id)
        expect(afterBad.revert?.messageID).toBe(second.info.id)
        expect(afterBad.agent).toBe("plan")

        // Valid prompt after revert must keep the new message (revert.cleanup runs BEFORE persist)
        // and ignore the reverted B/low message when resolving parameters.
        const recovered = yield* prompt.prompt({
          sessionID: session.id,
          noReply: true,
          parts: [{ type: "text", text: "recovered after revert" }],
        })
        const stored = yield* sessions.messages({ sessionID: session.id })
        expect(stored.map((m) => m.info.id)).toEqual([first.info.id, recovered.info.id])
        expect(recovered.info.role).toBe("user")
        if (recovered.info.role !== "user") return
        expect(recovered.info.model).toEqual({
          providerID: modelA.providerID,
          modelID: modelA.modelID,
          variant: "xhigh",
        })
      }),
    { config: baseCfg },
  )
})

describe("session execution continuation (T03)", () => {
  it.instance(
    "shell preserves same-model variant, normal command inherits snapshot, and subtask separates parent/child params",
    () =>
      Effect.gen(function* () {
        resetCaptures()
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const session = yield* sessions.create({
          agent: "plan",
          settings: {
            model: modelA,
            variants: { [sessionModelKey(modelA)]: "xhigh" },
          },
        })

        // Shell placeholder preserves same-model variant
        const shellMsg = yield* prompt.shell({
          sessionID: session.id,
          agent: "build",
          command: "echo hi",
        })
        expect(shellMsg.info.role).toBe("assistant")
        if (shellMsg.info.role === "assistant") {
          expect(shellMsg.info.modelID).toBe(modelA.modelID)
          expect(shellMsg.info.variant).toBe("xhigh")
        }

        // Normal command inherits session snapshot (plan, modelA, xhigh)
        yield* prompt.command({
          sessionID: session.id,
          command: "plain-cmd",
          arguments: "",
        })
        const plainReq = capturedRequests.at(-1)
        expect(plainReq?.agent.name).toBe("plan")
        expect(plainReq?.user.model).toEqual({
          providerID: modelA.providerID,
          modelID: modelA.modelID,
          variant: "xhigh",
        })

        // Subtask command keeps parent user message on parent snapshot (plan, modelA, xhigh)
        // without copying helper agent or model-c into parent user message.
        yield* prompt.command({
          sessionID: session.id,
          command: "subtask-cmd",
          arguments: "",
        })
        const storedAfterSubtask = yield* sessions.messages({ sessionID: session.id })
        const subtaskUser = storedAfterSubtask.find((m) => m.parts.some((p) => p.type === "subtask"))
        expect(subtaskUser?.info.role).toBe("user")
        if (subtaskUser?.info.role === "user") {
          expect(subtaskUser.info.agent).toBe("plan")
          expect(subtaskUser.info.model).toEqual({
            providerID: modelA.providerID,
            modelID: modelA.modelID,
            variant: "xhigh",
          })
        }
        const subtaskPart = subtaskUser?.parts.find((p) => p.type === "subtask")
        expect(subtaskPart?.type).toBe("subtask")
        if (subtaskPart?.type === "subtask") {
          expect(subtaskPart.agent).toBe("helper")
          expect(subtaskPart.model).toEqual({
            providerID: modelC.providerID,
            modelID: modelC.modelID,
          })
        }
        const subtaskAssistant = storedAfterSubtask.find(
          (m) => m.info.role === "assistant" && m.info.parentID === subtaskUser?.info.id,
        )
        if (subtaskAssistant?.info.role === "assistant") {
          // Parent xhigh must NOT leak onto subtask model-c
          expect(subtaskAssistant.info.variant).toBeUndefined()
        }
      }),
    { config: baseCfg },
  )

  it.instance(
    "manual compaction marker does not overwrite ordinary fallback, and switched compaction agent drops parent variant",
    () =>
      Effect.gen(function* () {
        resetCaptures()
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const compaction = yield* SessionCompaction.Service
        const session = yield* sessions.create({
          agent: "build",
          settings: {
            model: modelA,
            variants: { [sessionModelKey(modelA)]: "xhigh" },
          },
        })

        const ordinary = yield* prompt.prompt({
          sessionID: session.id,
          agent: "build",
          model: modelA,
          variant: "xhigh",
          noReply: true,
          parts: [{ type: "text", text: "ordinary prompt" }],
        })

        // Manual compaction marker using modelC must NOT become findLatestOrdinaryUser
        yield* compaction.create({
          sessionID: session.id,
          agent: "build",
          model: { providerID: modelC.providerID, modelID: modelC.modelID },
          auto: false,
        })
        const latest = SessionExecutionParams.findLatestOrdinaryUser(session.id)
        expect(latest?.id).toBe(ordinary.info.id)

        // Compaction process switching from modelA (xhigh) to modelC must not leak xhigh
        const msgs = yield* sessions.messages({ sessionID: session.id })
        const marker = msgs.find((m) => m.parts.some((p) => p.type === "compaction"))!
        const result = yield* compaction.process({
          parentID: marker.info.id,
          messages: msgs,
          sessionID: session.id,
          auto: false,
        })
        const afterMsgsCheck = yield* sessions.messages({ sessionID: session.id })
        const summaryCheck = afterMsgsCheck.find((m) => m.info.role === "assistant" && m.info.summary === true)
        if (summaryCheck?.info.role === "assistant") expect(summaryCheck.info.error).toBeUndefined()
        expect(result).toBe("continue")
        const req = capturedRequests.at(-1)
        expect(req?.user.model).toEqual({
          providerID: modelC.providerID,
          modelID: modelC.modelID,
        })
        const afterMsgs = yield* sessions.messages({ sessionID: session.id })
        const summaryAssistant = afterMsgs.find((m) => m.info.role === "assistant" && m.info.summary === true)
        if (summaryAssistant?.info.role === "assistant") {
          expect(summaryAssistant.info.modelID).toBe(modelC.modelID)
          expect(summaryAssistant.info.variant).toBeUndefined()
        }
      }),
    {
      config: {
        ...baseCfg,
        agent: {
          ...baseCfg.agent,
          compaction: {
            model: "test/model-c",
          },
        },
      },
    },
  )

  it.instance(
    "same-model compaction preserves variant and auto overflow replay preserves variant and sandboxMode",
    () =>
      Effect.gen(function* () {
        resetCaptures()
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const compaction = yield* SessionCompaction.Service
        const session = yield* sessions.create({
          agent: "build",
          settings: {
            model: modelA,
            variants: { [sessionModelKey(modelA)]: "xhigh" },
            sandboxMode: "workspace-write",
          },
        })

        yield* prompt.prompt({
          sessionID: session.id,
          agent: "build",
          model: modelA,
          variant: "xhigh",
          noReply: true,
          parts: [{ type: "text", text: "first turn" }],
        })
        yield* prompt.prompt({
          sessionID: session.id,
          agent: "build",
          model: modelA,
          variant: "xhigh",
          noReply: true,
          parts: [{ type: "text", text: "turn to replay" }],
        })
        yield* compaction.create({
          sessionID: session.id,
          agent: "build",
          model: { providerID: modelA.providerID, modelID: modelA.modelID, variant: "xhigh" },
          auto: true,
          overflow: true,
        })
        const msgs = yield* sessions.messages({ sessionID: session.id })
        const marker = msgs.find((m) => m.parts.some((p) => p.type === "compaction"))!
        const outcome = yield* compaction.process({
          parentID: marker.info.id,
          messages: msgs,
          sessionID: session.id,
          auto: true,
          overflow: true,
        })
        const afterCheck = yield* sessions.messages({ sessionID: session.id })
        const sumCheck = afterCheck.find((m) => m.info.role === "assistant" && m.info.summary === true)
        if (sumCheck?.info.role === "assistant") expect(sumCheck.info.error).toBeUndefined()
        expect(outcome).toBe("continue")
        const req = capturedRequests.at(-1)
        expect(req?.user.model).toEqual({
          providerID: modelA.providerID,
          modelID: modelA.modelID,
          variant: "xhigh",
        })
        const after = yield* sessions.messages({ sessionID: session.id })
        const replayed = after.at(-1)
        expect(replayed?.info.role).toBe("user")
        if (replayed?.info.role === "user") {
          expect(replayed.info.model).toEqual({
            providerID: modelA.providerID,
            modelID: modelA.modelID,
            variant: "xhigh",
          })
          expect(replayed.info.sandboxMode).toBe("workspace-write")
        }
      }),
    { config: baseCfg },
  )

  it.instance(
    "HTTP summarize accepts empty body, {}, and auto:false via raw HTTP, generated SDK, and PluginClient",
    () =>
      Effect.gen(function* () {
        resetCaptures()
        const test = yield* TestInstance
        const sessions = yield* Session.Service
        const session = yield* sessions.create({
          agent: "build",
          settings: {
            model: modelA,
            variants: { [sessionModelKey(modelA)]: "xhigh" },
          },
        })
        const serverApp = Server.Default().app
        const capturedBodies: string[] = []
        const dirFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const req = new Request(input, init)
          capturedBodies.push(await req.clone().text())
          return serverApp.fetch(req)
        }) as typeof fetch

        // Raw HTTP with {}
        const rawEmptyObj = yield* Effect.promise(() =>
          dirFetch(`http://localhost/session/${session.id}/summarize`, {
            method: "POST",
            headers: { "x-opencode-directory": test.directory, "content-type": "application/json" },
            body: JSON.stringify({}),
          }),
        )
        expect(rawEmptyObj.status).toBe(200)

        // Raw HTTP with empty body
        const rawBlank = yield* Effect.promise(() =>
          dirFetch(`http://localhost/session/${session.id}/summarize`, {
            method: "POST",
            headers: { "x-opencode-directory": test.directory, "content-type": "application/json" },
            body: "",
          }),
        )
        expect(rawBlank.status).toBe(200)

        // Generated JS SDK with auto: false (no model fields)
        const sdk = createEllamakaClient({
          baseUrl: "http://localhost",
          directory: test.directory,
          fetch: dirFetch,
        })
        const sdkRes = yield* Effect.promise(() =>
          sdk.session.summarize({ sessionID: session.id, auto: false }),
        )
        expect(sdkRes.response.status).toBe(200)
        expect(sdkRes.data).toBe(true)

        // PluginClient compat with auto: false (no model fields)
        const compat = createPluginClient(sdk)
        const compatRes = yield* Effect.promise(() =>
          compat.session.summarize({ path: { id: session.id }, body: { auto: false } }),
        )
        expect(compatRes.response.status).toBe(200)
        expect(compatRes.data).toBe(true)

        // Both SDK and PluginClient send {"auto":false} with no providerID/modelID keys
        expect(capturedBodies[2]).toBe(JSON.stringify({ auto: false }))
        expect(capturedBodies[3]).toBe(JSON.stringify({ auto: false }))

        // Session settings remain untouched
        const after = yield* sessions.get(session.id)
        expect(after.settings?.model).toEqual(modelA)
        expect(after.settings?.variants?.[sessionModelKey(modelA)]).toBe("xhigh")
      }),
    { config: baseCfg },
  )

  it.instance(
    "serializes concurrent prompt acceptance and settings updates without losing valid variant",
    () =>
      Effect.gen(function* () {
        resetCaptures()
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const session = yield* sessions.create({
          agent: "build",
          settings: {
            model: modelA,
            variants: { [sessionModelKey(modelA)]: "xhigh" },
          },
        })

        const [accepted] = yield* Effect.all(
          [
            prompt.prompt({
              sessionID: session.id,
              noReply: true,
              parts: [{ type: "text", text: "concurrent notice", synthetic: true }],
            }),
            sessions.setSettings(session.id, {
              model: modelB,
              variants: { [sessionModelKey(modelB)]: "high" },
            }),
          ],
          { concurrency: "unbounded" },
        )

        expect(accepted.info.role).toBe("user")
        if (accepted.info.role !== "user") return
        if (accepted.info.model.modelID === modelA.modelID) {
          expect(accepted.info.model.variant).toBe("xhigh")
        } else {
          expect(accepted.info.model.modelID).toBe(modelB.modelID)
          expect(accepted.info.model.variant).toBe("high")
        }
      }),
    { config: baseCfg },
  )

  it.instance(
    "fails safely without writing a message or re-running hook when session agent mode changes during command preparation (B-04)",
    () =>
      Effect.gen(function* () {
        resetCaptures()
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service

        // Direction 1: primary (build) -> subagent (helper) during command.execute.before
        const primarySession = yield* sessions.create({
          settings: { model: modelA, variants: { [sessionModelKey(modelA)]: "xhigh" } },
        })
        const initialPrimary = yield* prompt.prompt({
          sessionID: primarySession.id,
          agent: "build",
          model: modelA,
          variant: "xhigh",
          noReply: true,
          parts: [{ type: "text", text: "seed primary" }],
        })
        expect(initialPrimary.info.role).toBe("user")
        if (initialPrimary.info.role !== "user") return

        const primaryBeforeCount = (yield* sessions.messages({ sessionID: primarySession.id })).length
        commandBeforeCalls = 0
        onCommandBefore = () =>
          prompt
            .prompt({
              sessionID: primarySession.id,
              agent: "helper",
              model: modelA,
              variant: "xhigh",
              noReply: true,
              parts: [{ type: "text", text: "concurrent switch to helper" }],
            })
            .pipe(Effect.orDie, Effect.asVoid)
        try {
          const exit = yield* Effect.exit(
            prompt.command({
              sessionID: primarySession.id,
              command: "plain-cmd",
              arguments: "",
            }),
          )
          expect(Exit.isFailure(exit)).toBe(true)
          if (Exit.isFailure(exit)) {
            const err = Cause.squash(exit.cause) as { data?: { message?: string } }
            expect(err?.data?.message).toContain("Session agent changed while preparing command")
          }
          expect(commandBeforeCalls).toBe(1)
          const afterPrimary = yield* sessions.messages({ sessionID: primarySession.id })
          // Only the concurrent noReply switch was persisted; command wrote nothing.
          expect(afterPrimary.length).toBe(primaryBeforeCount + 1)
        } finally {
          onCommandBefore = undefined
        }

        // Direction 2: subagent (helper) -> primary (build) during command.execute.before
        const subSession = yield* sessions.create({
          settings: { model: modelA, variants: { [sessionModelKey(modelA)]: "xhigh" } },
        })
        const initialSub = yield* prompt.prompt({
          sessionID: subSession.id,
          agent: "helper",
          model: modelA,
          variant: "xhigh",
          noReply: true,
          parts: [{ type: "text", text: "seed subagent" }],
        })
        expect(initialSub.info.role).toBe("user")
        if (initialSub.info.role !== "user") return

        const subBeforeCount = (yield* sessions.messages({ sessionID: subSession.id })).length
        commandBeforeCalls = 0
        onCommandBefore = () =>
          prompt
            .prompt({
              sessionID: subSession.id,
              agent: "build",
              model: modelA,
              variant: "xhigh",
              noReply: true,
              parts: [{ type: "text", text: "concurrent switch to build" }],
            })
            .pipe(Effect.orDie, Effect.asVoid)
        try {
          const exit = yield* Effect.exit(
            prompt.command({
              sessionID: subSession.id,
              command: "plain-cmd",
              arguments: "",
            }),
          )
          expect(Exit.isFailure(exit)).toBe(true)
          if (Exit.isFailure(exit)) {
            const err = Cause.squash(exit.cause) as { data?: { message?: string } }
            expect(err?.data?.message).toContain("Session agent changed while preparing command")
          }
          expect(commandBeforeCalls).toBe(1)
          const afterSub = yield* sessions.messages({ sessionID: subSession.id })
          // Only the concurrent noReply switch was persisted; command wrote nothing.
          expect(afterSub.length).toBe(subBeforeCount + 1)
        } finally {
          onCommandBefore = undefined
        }
      }),
    { config: baseCfg },
  )

  it.effect("maps Wopal Gateway reasoning.effort for xhigh, default, none, and preserves GatewayError type", () =>
    Effect.sync(() => {
      const gatewayModel: GatewayModel = {
        id: "spark-auto",
        object: "model",
        capabilities: { temperature: true, top_p: true },
        effort: {
          supported_levels: ["none", "minimal", "low", "medium", "high", "xhigh", "max"],
        },
      }
      const xhighReq = responsesRequest({ model: "spark-auto", system: [], history: [], effort: "xhigh" }, gatewayModel)
      expect(JSON.parse(JSON.stringify(xhighReq)).reasoning.effort).toBe("xhigh")

      const defaultReq = responsesRequest({ model: "spark-auto", system: [], history: [], effort: undefined }, gatewayModel)
      expect("effort" in JSON.parse(JSON.stringify(defaultReq)).reasoning).toBe(false)

      const noneReq = responsesRequest({ model: "spark-auto", system: [], history: [], effort: "none" }, gatewayModel)
      expect(JSON.parse(JSON.stringify(noneReq)).reasoning.effort).toBe("none")

      const err = new GatewayError("unsupported_reasoning_effort", 400)
      expect(err.code).toBe("unsupported_reasoning_effort")
      expect(err.status).toBe(400)
    }),
  )
})
