import { describe, expect, test } from "bun:test"
import { nextFollowupToSend } from "./panel-chat-followup"
import { panelChatRoute } from "./panel-chat-route"

/**
 * Panel chat routing and follow-up queue contracts.
 *
 * These are the pure units the PanelChat surface wires up: the keyed router
 * identity that decides when a panel remounts, and the dispatch rule that keeps
 * a prompt typed mid-turn queued instead of dropping it into the transcript.
 * The surface's DOM is not mounted here on purpose: the SDK/file provider
 * graph is replaced process-wide by other suites in this package, so behavior
 * that can be expressed as a pure decision is tested as one.
 */

type Item = { id: string }

function dispatch(items: Item[], state: Partial<Parameters<typeof nextFollowupToSend>[1]> = {}) {
  return nextFollowupToSend(items, {
    busy: false,
    sending: false,
    failedID: undefined,
    paused: false,
    child: false,
    blocked: false,
    ...state,
  })
}

describe("panelChatRoute", () => {
  test("changes the keyed router identity for a new Session or directory", () => {
    const first = panelChatRoute("/fixtures/workspaces/space-a", "session-a")
    const nextSession = panelChatRoute("/fixtures/workspaces/space-a", "session-b")
    const nextDirectory = panelChatRoute("/fixtures/workspaces/space-b", "session-b")

    expect(first.key).not.toBe(nextSession.key)
    expect(nextSession.key).not.toBe(nextDirectory.key)
    expect(nextDirectory.path).toContain("/session/session-b")
  })

  test("is stable for the same Session and directory so the panel does not remount spuriously", () => {
    const route = panelChatRoute("/fixtures/workspaces/space-a", "session-a")
    expect(panelChatRoute("/fixtures/workspaces/space-a", "session-a")).toEqual(route)
  })

  test("encodes the directory into the route's dir param", () => {
    const route = panelChatRoute("/fixtures/workspaces/space-a", "session-a")
    // The dir segment is base64, so the raw path never leaks into the URL and
    // the router can key on it safely.
    expect(route.path).toMatch(/^\/[^/]+\/session\/session-a$/)
    expect(route.path).not.toContain("/fixtures/workspaces/space-a")
  })
})

describe("PanelChat followup dispatch", () => {
  test("keeps a prompt queued while the current turn is busy", () => {
    const items: Item[] = [{ id: "q1" }]
    // A prompt typed while the agent works stays local; it must not become a
    // transcript message mid-turn.
    expect(dispatch(items, { busy: true })).toBeUndefined()
  })

  test("withholds the item while a send is already in flight", () => {
    expect(dispatch([{ id: "q1" }], { sending: true })).toBeUndefined()
  })

  test("does not retry an item that already failed until the state changes", () => {
    expect(dispatch([{ id: "q1" }], { failedID: "q1" })).toBeUndefined()
    expect(dispatch([{ id: "q2" }], { failedID: "q1" })).toEqual({ id: "q2" })
  })

  test("holds the queue when delivery is paused, child-bound, or blocked", () => {
    for (const state of [{ paused: true }, { child: true }, { blocked: true }]) {
      expect(dispatch([{ id: "q1" }], state)).toBeUndefined()
    }
  })

  test("dispatches the first item once the turn becomes idle", () => {
    const items: Item[] = [{ id: "q1" }, { id: "q2" }]
    expect(dispatch(items)).toEqual(items[0])
  })

  test("does nothing when the queue is empty", () => {
    expect(dispatch([])).toBeUndefined()
  })
})
