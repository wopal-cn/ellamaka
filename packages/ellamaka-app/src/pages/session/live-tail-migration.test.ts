import { describe, expect, test } from "bun:test"
import { createRoot, createSignal } from "solid-js"
import { createStore, produce } from "solid-js/store"
import type { AssistantMessage, Message, Part, SessionStatus, UserMessage } from "@wopal/ellamaka-sdk/v2"
import { createIncrementalTranscriptProjection, type TranscriptRow } from "./chat-transcript"
import { createBoundedExpansionState } from "./chat-render.utils"
import {
  createLiveTailMigration,
  evaluateMigratablePrefix,
  type MigrationLayoutSnapshot,
  type RowLayoutState,
} from "./live-tail-migration"

function userMessage(id: string): UserMessage {
  return {
    id,
    sessionID: "ses_1",
    role: "user",
    time: { created: 1000 },
    agent: "primary",
    model: { providerID: "openai", modelID: "gpt-4o" },
  }
}

function assistantMessage(id: string, parentID: string, completed = true): AssistantMessage {
  return {
    id,
    sessionID: "ses_1",
    role: "assistant",
    time: completed ? { created: 2000, completed: 3000 } : { created: 2000 },
    parentID,
    modelID: "gpt-4o",
    providerID: "openai",
    mode: "primary",
    agent: "primary",
    path: { cwd: "/", root: "/" },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  }
}

function textPart(id: string, messageID: string, text: string): Part {
  return { id, sessionID: "ses_1", messageID, type: "text", text }
}

function toolPart(id: string, messageID: string, status: "pending" | "running" | "completed"): Part {
  if (status === "completed") {
    return {
      id,
      sessionID: "ses_1",
      messageID,
      type: "tool",
      callID: `call_${id}`,
      tool: "bash",
      state: { status: "completed", input: {}, output: "ok", title: "bash", metadata: {}, time: { start: 1, end: 2 } },
    }
  }
  return {
    id,
    sessionID: "ses_1",
    messageID,
    type: "tool",
    callID: `call_${id}`,
    tool: "bash",
    state:
      status === "pending"
        ? { status: "pending", input: {}, raw: "" }
        : { status: "running", input: {}, time: { start: 1 } },
  }
}

function buildLongFixture() {
  const messages: Message[] = []
  const parts: Record<string, Part[]> = {}
  for (let i = 0; i < 200; i++) {
    const uid = `u_${String(i).padStart(3, "0")}`
    const aid = `a_${String(i).padStart(3, "0")}`
    messages.push(userMessage(uid), assistantMessage(aid, uid, true))
    parts[uid] = [textPart(`pu_${i}`, uid, `q ${i}`)]
    parts[aid] = [textPart(`pa_${i}`, aid, `a ${i}`)]
  }
  const lu = "u_long"
  messages.push(userMessage(lu))
  parts[lu] = [textPart("pu_long", lu, "long task")]
  for (let i = 0; i < 300; i++) {
    const aid = `al_${String(i).padStart(3, "0")}`
    messages.push(assistantMessage(aid, lu, true))
    parts[aid] = [textPart(`pal_${i}`, aid, `step ${i}`)]
  }
  messages.push(assistantMessage("al_run", lu, false))
  parts["al_run"] = [textPart("pal_run", "al_run", "still running")]
  return { messages, parts }
}

const makeLayout = (
  states: Record<string, RowLayoutState>,
  overrides: Partial<MigrationLayoutSnapshot> = {},
): MigrationLayoutSnapshot => ({
  scrollerClientHeight: 600,
  viewportTop: 0,
  viewportBottom: 600,
  scrollTop: 10000,
  scrollHeight: 10600,
  atBottom: true,
  rowState: (key) => states[key],
  ...overrides,
})

describe("live tail migration (T08)", () => {
  test("migrates 301 completed off-screen prefix rows into virtual history leaving <= 2 direct rows", () => {
    const { messages, parts } = buildLongFixture()
    const [store, setStore] = createStore({ messages, part: parts })
    const [status] = createSignal<SessionStatus>({ type: "busy" })

    const states: Record<string, RowLayoutState> = {}
    states["user:u_long"] = { rectTop: -19000, rectBottom: -18940 }
    for (let i = 0; i < 300; i++) {
      const aid = `al_${String(i).padStart(3, "0")}`
      states[`assistant:${aid}:pal_${i}`] = { rectTop: -18940 + i * 60, rectBottom: -18880 + i * 60 }
    }
    states["assistant:al_run:pal_run"] = { rectTop: 200, rectBottom: 320 }

    createRoot((dispose) => {
      const proj = createIncrementalTranscriptProjection({
        sessionID: () => "ses_1",
        messages: () => store.messages,
        getParts: (id) => store.part[id] ?? [],
        status,
      })
      const migration = createLiveTailMigration({
        sessionID: () => "ses_1",
        allRows: proj.rows,
        baseVirtualRows: proj.virtualRows,
        baseDirectRows: proj.directRows,
        status,
        historyShift: () => false,
        getParts: (id) => store.part[id] ?? [],
        scroller: () => undefined,
        measureLayout: () => makeLayout(states),
      })

      expect(migration.directRows()).toHaveLength(302)
      expect(migration.virtualRows()).toHaveLength(400)
      const runningRowBefore = migration.directRows().at(-1)!

      const moved = migration.reconcile()
      expect(moved).toBe(301)
      expect(migration.directRows().length).toBeLessThanOrEqual(2)
      expect(migration.directRows()).toHaveLength(1)
      expect(migration.directRows()[0]).toBe(runningRowBefore)
      expect(migration.virtualRows()).toHaveLength(701)

      // Partition is strictly contiguous, ordered, and duplicate-free
      const allKeys = proj.rows().map((r) => r.key)
      const combinedKeys = [...migration.virtualRows(), ...migration.directRows()].map((r) => r.key)
      expect(combinedKeys).toEqual(allKeys)

      // Late content update on a migrated assistant row updates in place without migrating back
      const migratedRowKey = "assistant:al_010:pal_10"
      setStore(
        produce((draft) => {
          ;(draft.part["al_010"]![0] as { text: string }).text = "late revision"
        }),
      )
      expect(migration.virtualRows().some((r) => r.key === migratedRowKey)).toBe(true)
      expect(migration.directRows().some((r) => r.key === migratedRowKey)).toBe(false)
      const revised = migration.virtualRows().find((r) => r.key === migratedRowKey) as Extract<
        TranscriptRow,
        { type: "assistant" }
      >
      expect((revised.parts[0] as { text: string }).text).toBe("late revision")

      dispose()
    })
  })

  test("blocks migration on historyShift, hidden scroller, pending/running tool, and protected rows, and does not force-migrate on idle or next turn", () => {
    const u1 = userMessage("u1")
    const a1 = assistantMessage("a1", "u1", true)
    const a2 = assistantMessage("a2", "u1", true)
    const a3 = assistantMessage("a3", "u1", false)
    const [store, setStore] = createStore<{ messages: Message[]; part: Record<string, Part[]> }>({
      messages: [u1, a1, a2, a3],
      part: {
        u1: [textPart("pu1", "u1", "start")],
        a1: [textPart("pa1", "a1", "done 1")],
        a2: [textPart("pa2", "a2", "done 2")],
        a3: [textPart("pa3", "a3", "running")],
      },
    })
    const [status, setStatus] = createSignal<SessionStatus>({ type: "busy" })
    const [historyShift, setHistoryShift] = createSignal(true)
    const [hidden, setHidden] = createSignal(false)
    let protectedRow2 = true
    let a3AboveViewport = false

    const states = (): Record<string, RowLayoutState> => ({
      "user:u1": { rectTop: -400, rectBottom: -340 },
      "assistant:a1:pa1": { rectTop: -340, rectBottom: -280 },
      "assistant:a2:pa2": { rectTop: -280, rectBottom: -220, hasSelection: protectedRow2 },
      "assistant:a3:pa3": a3AboveViewport ? { rectTop: -120, rectBottom: -60 } : { rectTop: 100, rectBottom: 160 },
      "user:u2": { rectTop: 160, rectBottom: 220 },
    })

    createRoot((dispose) => {
      const proj = createIncrementalTranscriptProjection({
        sessionID: () => "ses_1",
        messages: () => store.messages,
        getParts: (id) => store.part[id] ?? [],
        status,
      })
      const migration = createLiveTailMigration({
        sessionID: () => "ses_1",
        allRows: proj.rows,
        baseVirtualRows: proj.virtualRows,
        baseDirectRows: proj.directRows,
        status,
        historyShift,
        getParts: (id) => store.part[id] ?? [],
        scroller: () => undefined,
        measureLayout: () => (hidden() ? makeLayout(states(), { scrollerClientHeight: 0 }) : makeLayout(states())),
      })

      // historyShift blocks migration
      expect(migration.reconcile()).toBe(0)
      setHistoryShift(false)

      // hidden scroller blocks migration
      setHidden(true)
      expect(migration.reconcile()).toBe(0)
      setHidden(false)

      // Stops before protected a2 (migrates u1 and a1 only)
      expect(migration.reconcile()).toBe(2)
      expect(migration.directRows().map((r) => r.key)).toEqual(["assistant:a2:pa2", "assistant:a3:pa3"])

      // Going idle does NOT force-migrate protected a2
      setStatus({ type: "idle" })
      expect(migration.reconcile()).toBe(0)
      expect(migration.directRows()[0]?.key).toBe("assistant:a2:pa2")

      // Starting next turn does NOT force-migrate protected a2
      const u2 = userMessage("u2")
      setStore("part", "u2", [textPart("pu2", "u2", "next")])
      setStore("messages", [u1, a1, a2, assistantMessage("a3", "u1", true), u2])
      setStatus({ type: "busy" })
      expect(migration.reconcile()).toBe(0)
      expect(migration.directRows()[0]?.key).toBe("assistant:a2:pa2")

      // Clearing protection reclaims off-screen a2 while visible a3 stays in direct
      protectedRow2 = false
      expect(migration.reconcile()).toBe(1)
      expect(migration.directRows().map((r) => r.key)).toEqual(["assistant:a3:pa3", "user:u2"])

      // Once a3 scrolls above the viewport, it also reclaims into virtual history
      a3AboveViewport = true
      expect(migration.reconcile()).toBe(1)
      expect(migration.directRows().map((r) => r.key)).toEqual(["user:u2"])

      dispose()
    })

    // Pending/running tool blocks assistant row migration
    const rowWithRunningTool = assistantMessage("at", "u1", true)
    const rows = [
      { type: "user" as const, key: "user:u1", turnID: "u1", message: u1, parts: [] },
      { type: "assistant" as const, key: "assistant:at:t1", turnID: "u1", message: rowWithRunningTool, parts: [] },
      { type: "assistant" as const, key: "assistant:a3:pa3", turnID: "u1", message: a3, parts: [] },
    ]
    const blockedCount = evaluateMigratablePrefix({
      allRows: rows,
      directStartIndex: 0,
      status: { type: "busy" },
      historyShift: false,
      pointerDown: false,
      getParts: (id) => (id === "at" ? [toolPart("t1", "at", "running")] : []),
      layout: makeLayout({
        "user:u1": { rectTop: -300, rectBottom: -240 },
        "assistant:at:t1": { rectTop: -240, rectBottom: -180 },
        "assistant:a3:pa3": { rectTop: 100, rectBottom: 160 },
      }),
    })
    expect(blockedCount).toBe(1) // user:u1 migrates, assistant:at:t1 stays because tool is still running
  })

  test("bounded expansion state keeps manual toggles when defaults are not bulk-written", () => {
    const state = createBoundedExpansionState(200)
    // Simulate user manually expanding tool #1
    state.set("ses_1", "bash", "call_manual_1", true)

    // Mounting 250 default-closed tools no longer writes defaults into the cache
    expect(state.get("ses_1", "bash", "call_manual_1")).toBe(true)

    // Exceeding 200 explicit toggles still obeys FIFO eviction
    for (let i = 0; i < 200; i++) {
      state.set("ses_1", "bash", `call_explicit_${i}`, true)
    }
    expect(state.get("ses_1", "bash", "call_manual_1")).toBeUndefined()
    expect(state.get("ses_1", "bash", "call_explicit_199")).toBe(true)
  })

  test("preserves protection when splitKey is deleted during idle and when a direct row re-segments (B-02)", () => {
    const u1 = userMessage("u1")
    const a1 = assistantMessage("a1", "u1", true)
    const a2 = assistantMessage("a2", "u1", false)
    const [store, setStore] = createStore<{ messages: Message[]; part: Record<string, Part[]> }>({
      messages: [u1, a1, a2],
      part: {
        u1: [textPart("pu1", "u1", "start")],
        a1: [textPart("pa1", "a1", "step a")],
        a2: [textPart("pa2", "a2", "step b")],
      },
    })
    const [status, setStatus] = createSignal<SessionStatus>({ type: "busy" })
    const [sessionID, setSessionID] = createSignal("ses_1")
    let bProtected = true

    const states = (): Record<string, RowLayoutState> => ({
      "user:u1": { rectTop: -300, rectBottom: -240 },
      "assistant:a1:pa1": { rectTop: -40, rectBottom: 20 },
      "assistant:a2:pa2": { rectTop: -120, rectBottom: -60, hasSelection: bProtected },
      "assistant:a1:pa1_next": { rectTop: -40, rectBottom: 20 },
    })

    createRoot((dispose) => {
      const proj = createIncrementalTranscriptProjection({
        sessionID,
        messages: () => store.messages,
        getParts: (id) => store.part[id] ?? [],
        status,
      })
      const migration = createLiveTailMigration({
        sessionID,
        allRows: proj.rows,
        baseVirtualRows: proj.virtualRows,
        baseDirectRows: proj.directRows,
        status,
        historyShift: () => false,
        getParts: (id) => store.part[id] ?? [],
        scroller: () => undefined,
        measureLayout: () => makeLayout(states()),
      })

      // Migrate user:u1 into virtual, keeping [a1, a2] in direct with a2 protected
      expect(migration.reconcile()).toBe(1)
      expect(migration.directRows().map((r) => r.key)).toEqual(["assistant:a1:pa1", "assistant:a2:pa2"])

      // Going idle keeps [a1, a2] in direct because a2 is selected
      setStatus({ type: "idle" })
      expect(migration.reconcile()).toBe(0)
      expect(migration.directRows().map((r) => r.key)).toEqual(["assistant:a1:pa1", "assistant:a2:pa2"])

      // Deleting splitKey row a1 MUST NOT bypass protection and move b (a2) into virtual
      setStore("messages", [u1, assistantMessage("a2", "u1", true)])
      expect(migration.directRows().map((r) => r.key)).toEqual(["assistant:a2:pa2"])
      expect(migration.virtualRows().some((r) => r.key === "assistant:a2:pa2")).toBe(false)
      expect(migration.reconcile()).toBe(0)

      // Clearing selection allows a2 to migrate through reconcile
      bProtected = false
      expect(migration.reconcile()).toBe(1)
      expect(migration.directRows()).toHaveLength(0)

      // Reset with busy session and re-segment the splitKey row (assistant:a1:pa1 -> assistant:a1:pa1_next)
      setSessionID("ses_2")
      setStore({
        messages: [u1, a1, a2],
        part: {
          u1: [textPart("pu1", "u1", "start")],
          a1: [textPart("pa1", "a1", "step a")],
          a2: [textPart("pa2", "a2", "step b")],
        },
      })
      setStatus({ type: "busy" })
      bProtected = true
      expect(migration.reconcile()).toBe(1)
      expect(migration.directRows().map((r) => r.key)).toEqual(["assistant:a1:pa1", "assistant:a2:pa2"])
      setStore("part", "a1", [textPart("pa1_next", "a1", "step a re-segmented")])
      expect(migration.directRows().map((r) => r.key)).toEqual(["assistant:a1:pa1_next", "assistant:a2:pa2"])
      expect(migration.virtualRows().map((r) => r.key)).toEqual(["user:u1"])

      // Switching session falls back cleanly to the new session's base partition
      setStore("messages", [u1, a1, assistantMessage("a2", "u1", true)])
      setStatus({ type: "idle" })
      setSessionID("ses_3")
      expect(migration.directRows()).toHaveLength(0)
      expect(migration.virtualRows()).toHaveLength(3)

      dispose()
    })
  })
})
