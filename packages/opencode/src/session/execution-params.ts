import { sessionModelKey } from "@wopal/ellamaka-core/session-settings"
import { NamedError } from "@wopal/ellamaka-core/util/error"
import { Effect, Semaphore } from "effect"
import type { Agent } from "@/agent/agent"
import type { Bus } from "@/bus"
import { Provider } from "@/provider/provider"
import { ModelID, ProviderID } from "@/provider/schema"
import { MessageV2 } from "./message-v2"
import { SessionID } from "./schema"
import * as Session from "./session"
import type { SessionStatus } from "./status"

export type ModelRef = {
  providerID: ProviderID
  modelID: ModelID
}

export type ResolvedExecutionParams = {
  agent: Agent.Info
  model: {
    providerID: ProviderID
    modelID: ModelID
    variant?: string
  }
}

export function sameModel(a: ModelRef, b: ModelRef): boolean {
  return a.providerID === b.providerID && a.modelID === b.modelID
}

/**
 * Manual compaction markers (`auto: false`) are one-off summary triggers and
 * must not impersonate the latest ordinary user message or overwrite fallback
 * selection history. Auto compaction markers (`auto: true`), ordinary prompts,
 * reminders, and recovery messages carry valid ordinary execution snapshots.
 */
export function isManualCompactionMarker(message: MessageV2.WithParts): boolean {
  if (message.info.role !== "user") return false
  if (message.parts.length === 0) return false
  return message.parts.every((part) => part.type === "compaction" && !part.auto)
}

/**
 * Reads the newest ordinary user message from persisted history, stopping at
 * the first match in `MessageV2.stream`'s descending `(time.created, id)` order.
 * When `revert` is set and its target exists, messages that
 * `SessionRevert.cleanup` will remove are excluded (matching `revert.ts`
 * positional semantics across wrap-around).
 */
export function findLatestOrdinaryUser(sessionID: SessionID, revert?: Session.Info["revert"]): MessageV2.User | undefined {
  let seenRevertTarget = !revert?.messageID
  let firstOrdinary: MessageV2.User | undefined
  for (const message of MessageV2.stream(sessionID)) {
    if (!firstOrdinary && message.info.role === "user" && !isManualCompactionMarker(message)) {
      firstOrdinary = message.info
    }
    if (!seenRevertTarget) {
      if (message.info.id === revert!.messageID) {
        seenRevertTarget = true
        if (!revert!.partID) continue
      } else {
        continue
      }
    }
    if (message.info.role !== "user") continue
    if (isManualCompactionMarker(message)) continue
    return message.info
  }
  return seenRevertTarget ? undefined : firstOrdinary
}

export function isSessionActive(status: SessionStatus.Info): boolean {
  return status.type !== "idle"
}

export interface PerSessionAcceptLock {
  readonly withLock: <A, E, R>(sessionID: SessionID, effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
}

/**
 * Lightweight ref-counted per-session semaphore manager that serializes only
 * the short message-acceptance critical section for a single session. Idle
 * session keys are removed immediately once the last waiter exits.
 */
export function makeAcceptLock(): PerSessionAcceptLock {
  const entries = new Map<SessionID, { sem: Semaphore.Semaphore; refs: number }>()

  const withLock = <A, E, R>(sessionID: SessionID, effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        let entry = entries.get(sessionID)
        if (!entry) {
          entry = { sem: Semaphore.makeUnsafe(1), refs: 0 }
          entries.set(sessionID, entry)
        }
        entry.refs += 1
        return entry
      }),
      (entry) => entry.sem.withPermits(1)(effect),
      (entry) =>
        Effect.sync(() => {
          entry.refs -= 1
          if (entry.refs === 0 && entries.get(sessionID) === entry) {
            entries.delete(sessionID)
          }
        }),
    )

  return { withLock }
}

const agentNotFound = Effect.fnUntraced(function* (input: {
  agentName: string
  sessionID: SessionID
  agents: Agent.Interface
  bus: Bus.Interface
}) {
  const available = (yield* input.agents.list()).filter((a) => !a.hidden).map((a) => a.name)
  const hint = available.length ? ` Available agents: ${available.join(", ")}` : ""
  const error = new NamedError.Unknown({ message: `Agent not found: "${input.agentName}".${hint}` })
  yield* input.bus.publish(Session.Event.Error, { sessionID: input.sessionID, error: error.toObject() })
  return yield* Effect.die(error)
})

export const resolveAgent = Effect.fn("SessionExecutionParams.resolveAgent")(function* (input: {
  session: Session.Info
  isActive: boolean
  latestOrdinary: MessageV2.User | undefined
  explicitAgent?: string
  agents: Agent.Interface
  bus: Bus.Interface
}) {
  if (input.explicitAgent !== undefined) {
    const explicit = yield* input.agents.get(input.explicitAgent)
    if (!explicit) {
      return yield* agentNotFound({
        agentName: input.explicitAgent,
        sessionID: input.session.id,
        agents: input.agents,
        bus: input.bus,
      })
    }
    return explicit
  }

  const targetAgentName = input.isActive
    ? (input.latestOrdinary?.agent ?? input.session.agent)
    : (input.session.agent ?? input.latestOrdinary?.agent)

  if (targetAgentName !== undefined) {
    const target = yield* input.agents.get(targetAgentName)
    if (!target) {
      return yield* agentNotFound({
        agentName: targetAgentName,
        sessionID: input.session.id,
        agents: input.agents,
        bus: input.bus,
      })
    }
    return target
  }

  return yield* input.agents.defaultInfo()
})

export const resolveExecutionParams = Effect.fn("SessionExecutionParams.resolve")(function* (input: {
  session: Session.Info
  isActive: boolean
  latestOrdinary: MessageV2.User | undefined
  explicitAgent?: string
  explicitModel?: ModelRef
  explicitVariant?: string
  agents: Agent.Interface
  provider: Provider.Interface
  bus: Bus.Interface
}): Effect.fn.Return<ResolvedExecutionParams> {
  const resolvedAgent = yield* resolveAgent({
    session: input.session,
    isActive: input.isActive,
    latestOrdinary: input.latestOrdinary,
    explicitAgent: input.explicitAgent,
    agents: input.agents,
    bus: input.bus,
  })

  const settingsModel: ModelRef | undefined = input.session.settings?.model
    ? {
        providerID: ProviderID.make(input.session.settings.model.providerID),
        modelID: ModelID.make(input.session.settings.model.modelID),
      }
    : undefined
  // Legacy Session.model carries `id` (not `modelID`) and its `variant` may
  // have been populated by projection defaults, so never read its `variant`.
  const legacySessionModel: ModelRef | undefined = input.session.model
    ? {
        providerID: input.session.model.providerID,
        modelID: input.session.model.id,
      }
    : undefined
  const ordinaryModel: ModelRef | undefined = input.latestOrdinary
    ? {
        providerID: input.latestOrdinary.model.providerID,
        modelID: input.latestOrdinary.model.modelID,
      }
    : undefined

  let finalModel: ModelRef
  if (input.explicitModel !== undefined) {
    finalModel = input.explicitModel
  } else if (input.explicitAgent !== undefined && resolvedAgent.model) {
    finalModel = resolvedAgent.model
  } else if (input.isActive && ordinaryModel) {
    finalModel = ordinaryModel
  } else {
    finalModel =
      settingsModel ??
      ordinaryModel ??
      legacySessionModel ??
      resolvedAgent.model ??
      (yield* input.provider.defaultModel().pipe(Effect.orDie))
  }

  let finalVariant: string | undefined
  if (input.explicitVariant !== undefined) {
    finalVariant = input.explicitVariant
  } else {
    const settingsVariant = input.session.settings?.variants?.[sessionModelKey(finalModel)]
    const snapshotMatches =
      input.latestOrdinary !== undefined && sameModel(input.latestOrdinary.model, finalModel)
    const snapshotVariant = snapshotMatches ? input.latestOrdinary?.model.variant : undefined

    const computeAgentVariant = Effect.gen(function* () {
      if (!resolvedAgent.variant || !resolvedAgent.model) return undefined
      if (!sameModel(resolvedAgent.model, finalModel)) return undefined
      const full = yield* input.provider.getModel(finalModel.providerID, finalModel.modelID).pipe(
        Effect.catchIf(
          (error): error is Provider.ModelNotFoundError => Provider.ModelNotFoundError.isInstance(error),
          () => Effect.succeed(undefined),
        ),
      )
      return full?.variants?.[resolvedAgent.variant] ? resolvedAgent.variant : undefined
    })

    if (input.isActive && snapshotMatches) {
      finalVariant = snapshotVariant ?? settingsVariant ?? (yield* computeAgentVariant)
    } else {
      finalVariant = settingsVariant ?? snapshotVariant ?? (yield* computeAgentVariant)
    }
  }

  return {
    agent: resolvedAgent,
    model: {
      providerID: finalModel.providerID,
      modelID: finalModel.modelID,
      ...(finalVariant !== undefined ? { variant: finalVariant } : {}),
    },
  }
})

export * as SessionExecutionParams from "./execution-params"
