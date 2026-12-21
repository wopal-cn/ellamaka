import { createMemo, createRoot, createSignal, onCleanup, type Accessor } from "solid-js"
import type { AssistantMessage, Message, Part, SessionStatus, UserMessage } from "@wopal/ellamaka-sdk/v2"
import { isRenderablePart, visibleReasoningText } from "./chat-render.utils"
import { ASSISTANT_SEGMENT_PARTS, type ChatTurn, type TranscriptRow } from "./chat-transcript"

export type IncrementalTranscriptInput = {
  sessionID: () => string
  messages: () => Message[]
  getParts: (messageID: string) => Part[]
  status: () => SessionStatus
  revert?: () => string | undefined
  showReasoningSummaries?: () => boolean
}

export type IncrementalTranscriptProjection = {
  turns: Accessor<ChatTurn[]>
  rows: Accessor<TranscriptRow[]>
  virtualRows: Accessor<TranscriptRow[]>
  directRows: Accessor<TranscriptRow[]>
  promptIndex: Accessor<Map<string, string>>
  assistantByParent: (parentID: string) => AssistantMessage[]
  dispose: () => void
}

const emptyAssistants: AssistantMessage[] = []

function isUserMessage(message: Message): message is UserMessage {
  return message.role === "user"
}

function isAssistantMessage(message: Message): message is AssistantMessage {
  return message.role === "assistant"
}

function isRunning(message: AssistantMessage): boolean {
  return typeof message.time.completed !== "number"
}

function isError(message: AssistantMessage): boolean {
  return !!message.error
}

function isAborted(message: AssistantMessage): boolean {
  return message.error?.name === "MessageAbortedError"
}

function userRowKey(turnID: string): string {
  return `user:${turnID}`
}

function compactionRowKey(turnID: string): string {
  return `compaction:${turnID}`
}

function assistantRowKey(messageID: string, firstPartID: string | undefined): string {
  return `assistant:${messageID}:${firstPartID ?? "none"}`
}

function errorRowKey(messageID: string): string {
  return `error:${messageID}`
}

function sameRows(a: TranscriptRow[], b: TranscriptRow[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function sameError(a: AssistantMessage["error"], b: AssistantMessage["error"]): boolean {
  if (a === b) return true
  if (!a || !b) return false
  if (a.name !== b.name) return false
  return JSON.stringify(a.data) === JSON.stringify(b.data)
}

function sameMessage(a: Message, b: Message): boolean {
  if (a === b) return true
  if (a.id !== b.id || a.role !== b.role) return false
  if (a.role === "user" && b.role === "user") {
    return (
      a.time.created === b.time.created &&
      a.agent === b.agent &&
      a.model.providerID === b.model.providerID &&
      a.model.modelID === b.model.modelID &&
      a.model.variant === b.model.variant &&
      a.summary?.title === b.summary?.title
    )
  }
  if (a.role === "assistant" && b.role === "assistant") {
    return (
      a.parentID === b.parentID &&
      a.time.created === b.time.created &&
      a.time.completed === b.time.completed &&
      a.agent === b.agent &&
      a.modelID === b.modelID &&
      a.providerID === b.providerID &&
      a.cost === b.cost &&
      a.tokens.input === b.tokens.input &&
      a.tokens.output === b.tokens.output &&
      a.tokens.reasoning === b.tokens.reasoning &&
      sameError(a.error, b.error)
    )
  }
  return false
}

function sameAssistantList(a: AssistantMessage[], b: AssistantMessage[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (!sameMessage(a[i], b[i])) return false
  }
  return true
}

function toolFingerprint(part: Part): string {
  if (part.type !== "tool") return `${part.id}:${part.type}`
  const state = part.state as { status?: string; raw?: string; time?: { end?: number } } | undefined
  const raw = part.tool === "read" && state?.status === "pending" ? (state.raw ?? "") : ""
  return `${part.id}:${part.type}:${state?.status ?? ""}:${state?.time?.end ?? ""}:${raw}`
}

function partSnapshotKey(parts: Part[]): string[] {
  return parts.map((p) => `${p.id}:${p.type}`)
}

function samePartSnapshot(
  a: { ref: Part[]; keys: string[]; items: Part[] } | undefined,
  b: { ref: Part[]; keys: string[]; items: Part[] },
): boolean {
  if (!a) return false
  if (a.ref === b.ref && a.items.length === b.items.length) {
    for (let i = 0; i < b.items.length; i++) {
      if (a.items[i] !== b.items[i] || a.keys[i] !== b.keys[i]) return false
    }
    return true
  }
  return false
}

function partFingerprint(part: Part): string {
  const state = (part as { state?: { status?: string; raw?: string; time?: { end?: number } } }).state
  const raw = part.type === "tool" && part.tool === "read" && state?.status === "pending" ? (state.raw ?? "") : ""
  return `${part.id}:${part.type}:${state?.status ?? ""}:${state?.time?.end ?? ""}:${raw}`
}

function isStaticVisiblePart(part: Part, message: AssistantMessage): boolean {
  if (part.type === "reasoning") return true
  return isRenderablePart(part, message)
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

type PartGuard = {
  dispose: () => void
  setPart: (next: Part) => void
  visible: Accessor<boolean>
  nonEmptyText: Accessor<boolean>
  toolKey: Accessor<string>
}

type AssistantEntry = {
  id: string
  dispose: () => void
  setMessage: (next: AssistantMessage) => void
  setIsFinal: (next: boolean) => void
  message: Accessor<AssistantMessage>
  rows: Accessor<TranscriptRow[]>
  errorRow: Accessor<TranscriptRow | undefined>
}

type TurnEntry = {
  id: string
  dispose: () => void
  setUser: (next: UserMessage) => void
  setAssistants: (next: AssistantMessage[]) => void
  user: Accessor<UserMessage>
  assistants: Accessor<AssistantMessage[]>
  headRow: Accessor<TranscriptRow>
  rows: Accessor<TranscriptRow[]>
}

type StructuralState = {
  orderedTurnIDs: string[]
  turns: ChatTurn[]
  liveTurnIndex: number
  activeTurnIndex: number
}

function sameStructuralState(a: StructuralState | undefined, b: StructuralState): boolean {
  if (!a) return false
  if (a.liveTurnIndex !== b.liveTurnIndex || a.activeTurnIndex !== b.activeTurnIndex) return false
  if (a.orderedTurnIDs.length !== b.orderedTurnIDs.length) return false
  for (let i = 0; i < b.orderedTurnIDs.length; i++) {
    if (a.orderedTurnIDs[i] !== b.orderedTurnIDs[i]) return false
    const ta = a.turns[i]
    const tb = b.turns[i]
    if (ta.partial !== tb.partial) return false
    if (!sameMessage(ta.user, tb.user)) return false
    if (!sameAssistantList(ta.assistant, tb.assistant)) return false
  }
  return true
}

function createAssistantEntry(
  initial: AssistantMessage,
  initialFinal: boolean,
  getParts: (messageID: string) => Part[],
): AssistantEntry {
  return createRoot((disposeRoot) => {
    const [message, setMessage] = createSignal(initial, { equals: sameMessage })
    const [isFinal, setIsFinal] = createSignal(initialFinal)

    const partSnapshot = createMemo(
      () => {
        const ref = getParts(initial.id)
        const items = ref.slice()
        return { ref, keys: partSnapshotKey(items), items }
      },
      undefined,
      { equals: samePartSnapshot },
    )

    const guards = new Map<string, PartGuard>()
    const disposeGuards = () => {
      for (const guard of guards.values()) guard.dispose()
      guards.clear()
    }

    const activeGuards = createMemo(() => {
      const snap = partSnapshot()
      const seen = new Set<string>()
      const entries: Array<{ part: Part; index: number; guard: PartGuard }> = []

      for (let index = 0; index < snap.items.length; index++) {
        const part = snap.items[index]
        const guardKey = `${part.id}:${part.type}`
        seen.add(guardKey)
        let guard = guards.get(guardKey)
        if (!guard) {
          guard = createRoot((disposeGuard) => {
            const [currentPart, setCurrentPart] = createSignal(part)
            const visible = createMemo(() => {
              const p = currentPart()
              if (p.type === "reasoning") return visibleReasoningText(p.text).length > 0
              return isStaticVisiblePart(p, message())
            })
            const nonEmptyText = createMemo(() => {
              const p = currentPart()
              if (p.type !== "text" || p.synthetic) return false
              return p.text.trim().length > 0
            })
            const toolKey = createMemo(() => {
              const p = currentPart()
              return p.type === "tool" ? toolFingerprint(p) : ""
            })
            return { dispose: disposeGuard, setPart: setCurrentPart, visible, nonEmptyText, toolKey }
          })
          guards.set(guardKey, guard)
        } else {
          guard.setPart(part)
        }
        entries.push({ part, index, guard })
      }

      for (const [key, guard] of guards) {
        if (!seen.has(key)) {
          guard.dispose()
          guards.delete(key)
        }
      }
      return entries
    })

    // Key includes array snapshot order, visibility booleans, nonEmptyText
    // booleans, tool structural fingerprints, message metadata, and isFinal.
    // Streaming text/reasoning deltas keep booleans identical and stop here.
    const rowCache = new Map<string, { fingerprint: string; row: TranscriptRow }>()

    const rows = createMemo<TranscriptRow[]>(() => {
      const msg = message()
      const finalInTurn = isFinal()
      const entries = activeGuards()
      const visibleEntries: Array<{ part: Part; nonEmptyText: boolean; toolKey: string }> = []
      for (const entry of entries) {
        if (!entry.guard.visible()) continue
        visibleEntries.push({
          part: entry.part,
          nonEmptyText: entry.guard.nonEmptyText(),
          toolKey: entry.guard.toolKey(),
        })
      }

      const seenKeys = new Set<string>()
      const msgTime = `${(msg.time as { updated?: number; completed?: number }).updated ?? ""}:${msg.time.completed ?? ""}`
      const msgErr = msg.error?.name ?? ""
      const out: TranscriptRow[] = []

      const stabilizeAssistant = (key: string, parts: Part[], metaPartID: string | undefined, fpParts: string) => {
        const fingerprint = `assistant:${msg.id}:${msgTime}:${msgErr}:${metaPartID ?? ""}:${fpParts}`
        const cached = rowCache.get(key)
        seenKeys.add(key)
        if (cached && cached.fingerprint === fingerprint && cached.row.type === "assistant") {
          const prevParts = cached.row.parts
          if (
            prevParts.length === parts.length &&
            prevParts.every((p, idx) => p === parts[idx]) &&
            cached.row.message === msg
          ) {
            return cached.row
          }
        }
        const row: TranscriptRow = {
          type: "assistant",
          key,
          turnID: msg.parentID,
          message: msg,
          parts,
          metaPartID,
        }
        rowCache.set(key, { fingerprint, row })
        return row
      }

      const segments = chunk(visibleEntries, ASSISTANT_SEGMENT_PARTS)
      if (segments.length === 0) {
        out.push(stabilizeAssistant(assistantRowKey(msg.id, undefined), [], undefined, ""))
      } else {
        for (let segIdx = 0; segIdx < segments.length; segIdx++) {
          const segment = segments[segIdx]
          let metaPartID: string | undefined
          if (finalInTurn && segIdx === segments.length - 1) {
            for (let idx = segment.length - 1; idx >= 0; idx--) {
              const item = segment[idx]
              if (item.part.type === "text" && item.nonEmptyText) {
                metaPartID = item.part.id
                break
              }
            }
          }
          const parts = segment.map((item) => item.part)
          const fpParts = segment
            .map((item) => (item.part.type === "tool" ? item.toolKey : `${item.part.id}:${item.part.type}`))
            .join(",")
          out.push(stabilizeAssistant(assistantRowKey(msg.id, parts[0]?.id), parts, metaPartID, fpParts))
        }
      }

      for (const key of rowCache.keys()) {
        if (!seenKeys.has(key)) rowCache.delete(key)
      }
      return out
    })

    const errorRow = createMemo<TranscriptRow | undefined>(() => {
      const msg = message()
      if (!isError(msg) || isAborted(msg)) return undefined
      return { type: "error", key: errorRowKey(msg.id), turnID: msg.parentID, message: msg }
    })

    const dispose = () => {
      disposeGuards()
      rowCache.clear()
      disposeRoot()
    }

    return {
      id: initial.id,
      dispose,
      setMessage,
      setIsFinal,
      message,
      rows,
      errorRow,
    }
  })
}

function createTurnEntry(
  initialUser: UserMessage,
  initialAssistants: AssistantMessage[],
  getParts: (messageID: string) => Part[],
): TurnEntry {
  return createRoot((disposeRoot) => {
    const [user, setUser] = createSignal(initialUser, { equals: sameMessage })
    const [assistants, setAssistants] = createSignal(initialAssistants, {
      equals: sameAssistantList,
    })

    const assistantEntries = new Map<string, AssistantEntry>()
    const disposeAssistants = () => {
      for (const entry of assistantEntries.values()) entry.dispose()
      assistantEntries.clear()
    }

    let prevHead: { fingerprint: string; parts: Part[]; user: UserMessage; row: TranscriptRow } | undefined

    const headRow = createMemo<TranscriptRow>(() => {
      const currentUser = user()
      const parts = getParts(currentUser.id).slice()
      const compaction = parts.length > 0 && parts.every((part) => part.type === "compaction")
      const fp = `${compaction ? "compaction" : "user"}:${currentUser.id}:${parts.map(partFingerprint).join(",")}`
      if (
        prevHead &&
        prevHead.fingerprint === fp &&
        prevHead.user === currentUser &&
        prevHead.parts.length === parts.length &&
        prevHead.parts.every((p, idx) => p === parts[idx])
      ) {
        return prevHead.row
      }
      const row: TranscriptRow = compaction
        ? { type: "compaction", key: compactionRowKey(currentUser.id), turnID: currentUser.id, parts }
        : { type: "user", key: userRowKey(currentUser.id), turnID: currentUser.id, message: currentUser, parts }
      prevHead = { fingerprint: fp, parts, user: currentUser, row }
      return row
    })

    const orderedAssistantEntries = createMemo<AssistantEntry[]>(() => {
      const list = assistants()
      const seen = new Set<string>()
      const entries: AssistantEntry[] = []
      const lastIndex = list.length - 1
      for (let i = 0; i < list.length; i++) {
        const msg = list[i]
        seen.add(msg.id)
        const final = i === lastIndex
        let entry = assistantEntries.get(msg.id)
        if (!entry) {
          entry = createAssistantEntry(msg, final, getParts)
          assistantEntries.set(msg.id, entry)
        } else {
          entry.setMessage(msg)
          entry.setIsFinal(final)
        }
        entries.push(entry)
      }
      for (const [id, entry] of assistantEntries) {
        if (!seen.has(id)) {
          entry.dispose()
          assistantEntries.delete(id)
        }
      }
      return entries
    })

    const rows = createMemo(
      () => {
        const out: TranscriptRow[] = [headRow()]
        const entries = orderedAssistantEntries()
        for (const entry of entries) {
          out.push(...entry.rows())
        }
        for (const entry of entries) {
          const err = entry.errorRow()
          if (err) out.push(err)
        }
        return out
      },
      [] as TranscriptRow[],
      { equals: sameRows },
    )

    const dispose = () => {
      disposeAssistants()
      prevHead = undefined
      disposeRoot()
    }

    return {
      id: initialUser.id,
      dispose,
      setUser,
      setAssistants,
      user,
      assistants,
      headRow,
      rows,
    }
  })
}

export function createIncrementalTranscriptProjection(
  input: IncrementalTranscriptInput,
): IncrementalTranscriptProjection {
  let cachedSessionID = input.sessionID()
  const turnEntries = new Map<string, TurnEntry>()

  const clearEntries = () => {
    for (const entry of turnEntries.values()) entry.dispose()
    turnEntries.clear()
  }

  onCleanup(clearEntries)

  // Layer 1: Structural grouping ONLY. Never reads getParts.
  const structural = createMemo<StructuralState>(
    () => {
      const nextSessionID = input.sessionID()
      if (nextSessionID !== cachedSessionID) {
        clearEntries()
        cachedSessionID = nextSessionID
      }

      const messages = input.messages()
      const revert = input.revert?.()
      const status = input.status()

      const visible = revert
        ? messages.filter((m) => {
            if (isUserMessage(m)) return m.id < revert
            if (isAssistantMessage(m)) return m.parentID < revert
            return false
          })
        : messages

      const userByID = new Map<string, UserMessage>()
      const assistantsByParent = new Map<string, AssistantMessage[]>()
      for (const message of visible) {
        if (isUserMessage(message)) {
          userByID.set(message.id, message)
          continue
        }
        if (!isAssistantMessage(message)) continue
        const list = assistantsByParent.get(message.parentID)
        if (list) list.push(message)
        else assistantsByParent.set(message.parentID, [message])
      }

      const turns: ChatTurn[] = []
      const turnByID = new Map<string, ChatTurn>()
      for (const message of visible) {
        if (isUserMessage(message)) {
          const existing = turnByID.get(message.id)
          if (existing) {
            existing.user = message
            delete existing.partial
            continue
          }
          const turn: ChatTurn = {
            id: message.id,
            user: message,
            assistant: assistantsByParent.get(message.id) ?? emptyAssistants,
          }
          turns.push(turn)
          turnByID.set(message.id, turn)
          continue
        }
        if (!isAssistantMessage(message)) continue
        if (turnByID.has(message.parentID)) continue
        const turn: ChatTurn = {
          id: message.parentID,
          user: userByID.get(message.parentID) ?? {
            id: message.parentID,
            sessionID: message.sessionID,
            role: "user",
            time: { created: message.time.created },
            agent: message.agent,
            model: { providerID: message.providerID, modelID: message.modelID },
          },
          assistant: assistantsByParent.get(message.parentID) ?? emptyAssistants,
          partial: true,
        }
        turns.push(turn)
        turnByID.set(message.parentID, turn)
      }

      const seenTurnIDs = new Set<string>()
      for (const turn of turns) {
        seenTurnIDs.add(turn.id)
        const entry = turnEntries.get(turn.id)
        if (!entry) {
          turnEntries.set(turn.id, createTurnEntry(turn.user, turn.assistant, input.getParts))
        } else {
          entry.setUser(turn.user)
          entry.setAssistants(turn.assistant)
        }
      }
      for (const [turnID, entry] of turnEntries) {
        if (!seenTurnIDs.has(turnID)) {
          entry.dispose()
          turnEntries.delete(turnID)
        }
      }

      const runningTurnIndex = turns.findIndex((t) => t.assistant.some(isRunning))
      const activeTurnIndex = status.type === "idle" ? -1 : turns.length - 1
      const liveTurnIndex = runningTurnIndex !== -1 ? runningTurnIndex : activeTurnIndex

      return {
        orderedTurnIDs: turns.map((t) => t.id),
        turns,
        liveTurnIndex,
        activeTurnIndex,
      }
    },
    { orderedTurnIDs: [], turns: [], liveTurnIndex: -1, activeTurnIndex: -1 },
    { equals: sameStructuralState },
  )

  const turns = createMemo(() => structural().turns)

  const rows = createMemo(
    () => {
      const state = structural()
      const out: TranscriptRow[] = []
      for (const turnID of state.orderedTurnIDs) {
        const entry = turnEntries.get(turnID)
        if (entry) out.push(...entry.rows())
      }
      return out
    },
    [] as TranscriptRow[],
    { equals: sameRows },
  )

  const virtualRows = createMemo(
    () => {
      const state = structural()
      const hasLiveTurn = state.liveTurnIndex !== -1
      const out: TranscriptRow[] = []
      for (let index = 0; index < state.orderedTurnIDs.length; index++) {
        const turnID = state.orderedTurnIDs[index]
        const turn = state.turns[index]
        const isLiveTurn = hasLiveTurn && index >= state.liveTurnIndex
        const turnRunning = turn.assistant.some(isRunning)
        const turnActive = index === state.activeTurnIndex
        const inDirect = isLiveTurn && (turnRunning || turnActive || index === state.liveTurnIndex)
        if (inDirect) continue
        const entry = turnEntries.get(turnID)
        if (entry) out.push(...entry.rows())
      }
      return out
    },
    [] as TranscriptRow[],
    { equals: sameRows },
  )

  const directRows = createMemo(
    () => {
      const state = structural()
      const hasLiveTurn = state.liveTurnIndex !== -1
      const out: TranscriptRow[] = []
      for (let index = 0; index < state.orderedTurnIDs.length; index++) {
        const turnID = state.orderedTurnIDs[index]
        const turn = state.turns[index]
        const isLiveTurn = hasLiveTurn && index >= state.liveTurnIndex
        const turnRunning = turn.assistant.some(isRunning)
        const turnActive = index === state.activeTurnIndex
        const inDirect = isLiveTurn && (turnRunning || turnActive || index === state.liveTurnIndex)
        if (!inDirect) continue
        const entry = turnEntries.get(turnID)
        if (entry) out.push(...entry.rows())
      }
      return out
    },
    [] as TranscriptRow[],
    { equals: sameRows },
  )

  const promptIndex = createMemo(() => {
    const state = structural()
    const index = new Map<string, string>()
    for (const turnID of state.orderedTurnIDs) {
      const entry = turnEntries.get(turnID)
      if (!entry) continue
      index.set(turnID, entry.headRow().key)
    }
    return index
  })

  const assistantByParent = (parentID: string): AssistantMessage[] => {
    structural()
    const entry = turnEntries.get(parentID)
    return entry ? entry.assistants() : emptyAssistants
  }

  return {
    turns,
    rows,
    virtualRows,
    directRows,
    promptIndex,
    assistantByParent,
    dispose: clearEntries,
  }
}
