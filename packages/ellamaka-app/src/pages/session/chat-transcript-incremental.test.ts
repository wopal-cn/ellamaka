import { describe, expect, test } from "bun:test"
import { render } from "solid-js/web"
import { createComponent, createRoot, createSignal } from "solid-js"
import { createStore, produce } from "solid-js/store"
import type { AssistantMessage, Message, Part, SessionStatus, UserMessage } from "@wopal/ellamaka-sdk/v2"
import { PromptNavigator } from "./prompt-navigator"
import {
  ASSISTANT_SEGMENT_PARTS,
  createIncrementalTranscriptProjection,
  projectTranscript,
  type TranscriptRow,
} from "./chat-transcript"

function userMessage(id: string, opts: Partial<UserMessage> = {}): UserMessage {
  return {
    id,
    sessionID: "ses_1",
    role: "user",
    time: { created: 1000 },
    agent: "primary",
    model: { providerID: "openai", modelID: "gpt-4o" },
    ...opts,
  }
}

function assistantMessage(id: string, parentID: string, opts: Partial<AssistantMessage> = {}): AssistantMessage {
  return {
    id,
    sessionID: "ses_1",
    role: "assistant",
    time: { created: 2000, completed: 3000 },
    parentID,
    modelID: "gpt-4o",
    providerID: "openai",
    mode: "primary",
    agent: "primary",
    path: { cwd: "/", root: "/" },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    ...opts,
  }
}

function textPart(id: string, messageID: string, text: string, opts: Partial<Part> = {}): Part {
  return { id, sessionID: "ses_1", messageID, type: "text", text, ...opts } as Part
}

function reasoningPart(id: string, messageID: string, text: string): Part {
  return { id, sessionID: "ses_1", messageID, type: "reasoning", text, time: { start: 0, end: 1 } }
}

function toolPart(
  id: string,
  messageID: string,
  tool: string,
  status: "pending" | "running" | "completed",
  raw = "",
): Part {
  if (status === "pending") {
    return {
      id,
      sessionID: "ses_1",
      messageID,
      type: "tool",
      callID: `call_${id}`,
      tool,
      state: { status: "pending", input: {}, raw },
    }
  }
  if (status === "running") {
    return {
      id,
      sessionID: "ses_1",
      messageID,
      type: "tool",
      callID: `call_${id}`,
      tool,
      state: { status: "running", input: {}, time: { start: 1 } },
    }
  }
  return {
    id,
    sessionID: "ses_1",
    messageID,
    type: "tool",
    callID: `call_${id}`,
    tool,
    state: { status: "completed", input: {}, output: "done", title: tool, metadata: {}, time: { start: 1, end: 2 } },
  }
}

const idle: SessionStatus = { type: "idle" }
const busy: SessionStatus = { type: "busy" }

describe("createIncrementalTranscriptProjection (T06)", () => {
  test("performs 0 historical getParts reads across 100 reasoning and 100 text streaming deltas on 200 turns", () => {
    const messages: Message[] = []
    const partMap: Record<string, Part[]> = {}
    const historicalIDs = new Set<string>()

    for (let i = 0; i < 200; i++) {
      const uid = `u_${String(i).padStart(3, "0")}`
      const aid = `a_${String(i).padStart(3, "0")}`
      messages.push(userMessage(uid), assistantMessage(aid, uid))
      partMap[uid] = [textPart(`pu_${i}`, uid, `question ${i}`)]
      partMap[aid] = [textPart(`pa_${i}`, aid, `answer ${i}`)]
      historicalIDs.add(uid)
      historicalIDs.add(aid)
    }

    const activeU = "u_live"
    const activeA = "a_live"
    messages.push(userMessage(activeU), assistantMessage(activeA, activeU, { time: { created: 2000 } }))
    partMap[activeU] = [textPart("pu_live", activeU, "live question")]
    partMap[activeA] = [reasoningPart("pr_live", activeA, "start"), textPart("pt_live", activeA, "hello")]

    const [store, setStore] = createStore({ messages, part: partMap })
    const readsByID = new Map<string, number>()
    const getParts = (id: string) => {
      readsByID.set(id, (readsByID.get(id) ?? 0) + 1)
      return store.part[id] ?? []
    }

    createRoot((dispose) => {
      const proj = createIncrementalTranscriptProjection({
        sessionID: () => "ses_1",
        messages: () => store.messages,
        getParts,
        status: () => busy,
      })

      // Warm up
      const initialVirtual = proj.virtualRows()
      const initialDirect = proj.directRows()
      expect(initialVirtual).toHaveLength(400)
      expect(initialDirect).toHaveLength(2)

      // Reset read counters after warm-up
      readsByID.clear()

      // 100 in-place reasoning text deltas
      for (let d = 0; d < 100; d++) {
        setStore(
          produce((draft) => {
            ;(draft.part[activeA]![0] as { text: string }).text = `start delta ${d}`
          }),
        )
        expect(proj.virtualRows()).toBe(initialVirtual)
        expect(proj.directRows()).toBe(initialDirect)
      }
      // 100 in-place assistant text deltas
      for (let d = 0; d < 100; d++) {
        setStore(
          produce((draft) => {
            ;(draft.part[activeA]![1] as { text: string }).text = `hello delta ${d}`
          }),
        )
        expect(proj.virtualRows()).toBe(initialVirtual)
        expect(proj.directRows()).toBe(initialDirect)
      }

      let historicalReads = 0
      for (const id of historicalIDs) {
        historicalReads += readsByID.get(id) ?? 0
      }
      expect(historicalReads).toBe(0)

      // Live content reflects the latest in-place delta directly from the store
      const liveRow = proj.directRows().find((r) => r.type === "assistant") as Extract<
        TranscriptRow,
        { type: "assistant" }
      >
      expect((liveRow.parts[0] as { text: string }).text).toBe("start delta 99")
      expect((liveRow.parts[1] as { text: string }).text).toBe("hello delta 99")

      // Mutating 1 historical Part via full snapshot replacement reads ONLY that message
      readsByID.clear()
      const prevRow10 = proj.virtualRows().find((r) => r.turnID === "u_010" && r.type === "assistant")
      const prevRow11 = proj.virtualRows().find((r) => r.turnID === "u_011" && r.type === "assistant")
      setStore("part", "a_010", [textPart("pa_10", "a_010", "revised answer 10")])
      const nextVirtual = proj.virtualRows()
      const nextRow10 = nextVirtual.find((r) => r.turnID === "u_010" && r.type === "assistant") as Extract<
        TranscriptRow,
        { type: "assistant" }
      >
      const nextRow11 = nextVirtual.find((r) => r.turnID === "u_011" && r.type === "assistant")

      expect(readsByID.size).toBe(1)
      expect(readsByID.get("a_010")).toBeGreaterThan(0)
      expect(nextRow10).not.toBe(prevRow10)
      expect((nextRow10.parts[0] as { text: string }).text).toBe("revised answer 10")
      expect(nextRow11).toBe(prevRow11)

      dispose()
    })
  })

  test("PromptNavigator performs 0 historical assistant getParts reads across 100 streaming deltas while closed", () => {
    const userMessages: UserMessage[] = []
    const partMap: Record<string, Part[]> = {}
    const histAssistantIDs = new Set<string>()
    const assistantsByParent: Record<string, AssistantMessage[]> = {}

    for (let i = 0; i < 200; i++) {
      const uid = `u_${String(i).padStart(3, "0")}`
      const aid = `a_${String(i).padStart(3, "0")}`
      userMessages.push(userMessage(uid))
      assistantsByParent[uid] = [assistantMessage(aid, uid)]
      partMap[uid] = [textPart(`pu_${i}`, uid, `q ${i}`)]
      partMap[aid] = [textPart(`pa_${i}`, aid, `a ${i}`)]
      histAssistantIDs.add(aid)
    }
    const activeA = "a_live"
    userMessages.push(userMessage("u_live"))
    assistantsByParent["u_live"] = [assistantMessage(activeA, "u_live", { time: { created: 2000 } })]
    partMap["u_live"] = [textPart("pu_live", "u_live", "live q")]
    partMap[activeA] = [textPart("pt_live", activeA, "live a")]

    const [store, setStore] = createStore({ part: partMap })
    let histAssistantReads = 0
    const getParts = (id: string) => {
      if (histAssistantIDs.has(id)) histAssistantReads++
      return store.part[id] ?? []
    }

    const host = document.createElement("div")
    document.body.append(host)
    const dispose = render(
      () =>
        createComponent(PromptNavigator, {
          sessionID: "ses_1",
          userMessages,
          historyMore: false,
          historyLoading: false,
          loadOlder: async () => {},
          onJump: () => {},
          getParts,
          getAssistantByParent: (uid) => assistantsByParent[uid] ?? [],
        }),
      host,
    )

    try {
      expect(histAssistantReads).toBe(0)
      for (let d = 0; d < 100; d++) {
        setStore(
          produce((draft) => {
            ;(draft.part[activeA]![0] as { text: string }).text = `live a delta ${d}`
          }),
        )
      }
      expect(histAssistantReads).toBe(0)
      expect(host.querySelectorAll("[data-slot='chat-prompt-tick']").length).toBe(201)
    } finally {
      dispose()
      host.remove()
    }
  })
})

describe("createIncrementalTranscriptProjection semantics & invalidation (T07)", () => {
  test("handles reasoning visibility transitions, tool state changes, pending read raw growth, and footer moves", () => {
    const u1 = userMessage("u1")
    const a1 = assistantMessage("a1", "u1", { time: { created: 2000 } })
    const [store, setStore] = createStore<{ messages: Message[]; part: Record<string, Part[]>; status: SessionStatus }>(
      {
        messages: [u1, a1],
        part: {
          u1: [textPart("pu1", "u1", "hi")],
          a1: [
            reasoningPart("r1", "a1", "[REDACTED]"),
            textPart("t1", "a1", ""),
            toolPart("tool1", "a1", "read", "pending", '{"filePath":"/a.ts"'),
          ],
        },
        status: busy,
      },
    )

    createRoot((dispose) => {
      const proj = createIncrementalTranscriptProjection({
        sessionID: () => "ses_1",
        messages: () => store.messages,
        getParts: (id) => store.part[id] ?? [],
        status: () => store.status,
      })

      const asst0 = () =>
        proj.rows().find((r): r is Extract<TranscriptRow, { type: "assistant" }> => r.type === "assistant")!

      // Initially reasoning is redacted-only (hidden) and text is empty (no metaPartID)
      expect(asst0().parts.map((p) => p.id)).toEqual(["t1", "tool1"])
      expect(asst0().metaPartID).toBeUndefined()

      // Reasoning flips from redacted -> visible
      setStore(
        produce((draft) => {
          ;(draft.part["a1"]![0] as { text: string }).text = "real thought"
        }),
      )
      expect(asst0().parts.map((p) => p.id)).toEqual(["r1", "t1", "tool1"])

      // Text flips from empty -> non-empty -> metaPartID set
      setStore(
        produce((draft) => {
          ;(draft.part["a1"]![1] as { text: string }).text = "final answer"
        }),
      )
      expect(asst0().metaPartID).toBe("t1")

      // Pending read tool raw input grows -> row refreshes
      const beforeRead = asst0()
      setStore(
        produce((draft) => {
          ;(draft.part["a1"]![2] as { state: unknown }).state = {
            status: "pending",
            input: {},
            raw: '{"filePath":"/a.ts","line_end":5}',
          }
        }),
      )
      const afterRead = asst0()
      expect(afterRead).not.toBe(beforeRead)

      // Tool completes
      setStore("part", "a1", 2, toolPart("tool1", "a1", "read", "completed"))
      expect((asst0().parts[2] as { state: { status: string } }).state.status).toBe("completed")

      // Second assistant message arrives -> metaPartID moves from a1 to a2
      const a2 = assistantMessage("a2", "u1", { time: { created: 2100 } })
      setStore("part", "a2", [textPart("t2", "a2", "follow up")])
      setStore("messages", [u1, a1, a2])

      const assistantRows = proj
        .rows()
        .filter((r): r is Extract<TranscriptRow, { type: "assistant" }> => r.type === "assistant")
      expect(assistantRows.map((r) => r.metaPartID)).toEqual([undefined, "t2"])

      // Multi-segment assistant message places metaPartID on final segment
      const segParts: Part[] = []
      for (let i = 0; i < ASSISTANT_SEGMENT_PARTS + 3; i++) {
        segParts.push(textPart(`sp_${i}`, "a2", `chunk ${i}`))
      }
      setStore("part", "a2", segParts)
      const a2Rows = proj
        .rows()
        .filter(
          (r): r is Extract<TranscriptRow, { type: "assistant" }> => r.type === "assistant" && r.message.id === "a2",
        )
      expect(a2Rows).toHaveLength(2)
      expect(a2Rows[0]?.metaPartID).toBeUndefined()
      expect(a2Rows[1]?.metaPartID).toBe(`sp_${ASSISTANT_SEGMENT_PARTS + 2}`)

      dispose()
    })
  })

  test("handles out-of-order [assistant, user] merge without duplicates, history prepend, delete, revert, and session switch", () => {
    const a1 = assistantMessage("a1", "u1")
    const u1 = userMessage("u1")
    const u2 = userMessage("u2")
    const a2 = assistantMessage("a2", "u2")

    // Verify pure projectTranscript also fixes out-of-order duplicates
    const pureOutOfOrder = projectTranscript({ messages: [a1, u1], getParts: () => [], status: idle })
    expect(pureOutOfOrder.turns).toHaveLength(1)
    expect(pureOutOfOrder.turns[0]?.partial).toBeUndefined()
    expect(pureOutOfOrder.turns[0]?.user.id).toBe("u1")

    const [sessionID, setSessionID] = createSignal("ses_1")
    const [revert, setRevert] = createSignal<string | undefined>(undefined)
    const [store, setStore] = createStore<{ messages: Message[]; part: Record<string, Part[]> }>({
      messages: [a1],
      part: { a1: [textPart("pa1", "a1", "reply 1")] },
    })

    createRoot((dispose) => {
      const proj = createIncrementalTranscriptProjection({
        sessionID,
        messages: () => store.messages,
        getParts: (id) => store.part[id] ?? [],
        status: () => idle,
        revert,
      })

      // Partial turn first
      expect(proj.turns()).toHaveLength(1)
      expect(proj.turns()[0]?.partial).toBe(true)

      // Out-of-order merge: u1 arrives after a1
      setStore("messages", [a1, u1])
      expect(proj.turns()).toHaveLength(1)
      expect(proj.turns()[0]?.partial).toBeUndefined()

      // History prepend + second turn
      const u0 = userMessage("u0")
      const a0 = assistantMessage("a0", "u0")
      setStore("part", "u0", [textPart("pu0", "u0", "older")])
      setStore("part", "a0", [textPart("pa0", "a0", "older reply")])
      setStore("part", "u2", [textPart("pu2", "u2", "newer")])
      setStore("part", "a2", [textPart("pa2", "a2", "newer reply")])
      setStore("messages", [u0, a0, u1, a1, u2, a2])
      expect(proj.turns().map((t) => t.id)).toEqual(["u0", "u1", "u2"])

      // Revert shrinks and restores
      setRevert("u2")
      expect(proj.turns().map((t) => t.id)).toEqual(["u0", "u1"])
      setRevert(undefined)
      expect(proj.turns().map((t) => t.id)).toEqual(["u0", "u1", "u2"])

      // Delete removes turn
      setStore("messages", [u0, a0, u1, a1])
      expect(proj.turns().map((t) => t.id)).toEqual(["u0", "u1"])

      // Session switch clears old cache cleanly
      const oldRow = proj.rows()[0]
      setSessionID("ses_2")
      setStore("messages", [u0, a0])
      expect(proj.turns()).toHaveLength(1)
      expect(proj.rows()[0]).not.toBe(oldRow)

      dispose()
    })
  })
})
