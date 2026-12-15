import { normalizeSpacePath, spaceScope, type SpaceScope } from "./workbench-scope"
import type { RevealSessionInput, RevealSessionResult } from "./workbench-actions"
import type { WopalSpace } from "./space-store"

// ── Pure coordination logic (unit-tested directly) ──────────────────────
// Resolves a notification deep link into a Space scope via the server-side
// session-tree projection, then delegates the actual Tab/Panel/Projection/
// PTY mutation to the single `revealSession` transaction on WorkbenchActions.
// Kept free of Solid/router imports so it can be unit-tested in isolation.

export type WorkbenchSessionGroupSummary = {
  path: string
  type: "space" | "general"
  sessions: Array<{
    id: string
    title: string
    directory: string
    directoryHealth: "healthy" | "missing" | "unavailable"
  }>
}

export type CoordinateWorkbenchSessionLinkParams = {
  sessionID: string
  groups: WorkbenchSessionGroupSummary[]
  spaces: WopalSpace[]
  reveal: (input: RevealSessionInput) => Promise<RevealSessionResult>
  openTab: (space: WopalSpace) => void
  showConfirm: (
    target: { scope: SpaceScope; panelID: string },
    confirm: () => Promise<void>,
    cancel: () => void,
  ) => void
  setStatusMessage: (message: string) => void
  consume: () => void
  t: (key: string, params?: Record<string, string | number | boolean>) => string
  isCurrent?: () => boolean
}

export async function coordinateWorkbenchSessionLink(params: CoordinateWorkbenchSessionLinkParams): Promise<void> {
  const { sessionID, groups, spaces, reveal, openTab, showConfirm, setStatusMessage, consume, t, isCurrent } = params

  if (isCurrent && !isCurrent()) return

  const group = groups.find((candidate) => candidate.sessions.some((s) => s.id === sessionID))
  if (!group) {
    setStatusMessage(t("workbench.status.sessionNotFound"))
    consume()
    return
  }
  const groupSession = group.sessions.find((s) => s.id === sessionID)!

  // Unavailable directory → never load; just surface a localized hint.
  if (groupSession.directoryHealth !== "healthy") {
    setStatusMessage(t("workbench.status.dirHealthWarning"))
    consume()
    return
  }

  let scope: SpaceScope
  if (group.type === "general") {
    scope = { kind: "general" }
  } else {
    const space = spaces.find((candidate) => candidate.path === normalizeSpacePath(group.path))
    if (!space) {
      setStatusMessage(t("workbench.status.spaceNotRegistered"))
      consume()
      return
    }
    scope = spaceScope(space.name, space.path)
  }

  const input = { scope, sessionID, directory: groupSession.directory, ...(isCurrent ? { isCurrent } : {}) }
  const settle = (result: RevealSessionResult) => {
    if (isCurrent && !isCurrent()) return
    if (result.status === "activated" || result.status === "loaded") {
      const actualSpace = result.scopePath ? spaces.find((space) => space.path === result.scopePath) : undefined
      if (actualSpace) openTab(actualSpace)
    } else if (result.status === "unavailable") {
      setStatusMessage(t("workbench.status.sessionUnavailable", { reason: result.reason ?? "" }))
    }
    consume()
  }
  const result = await reveal(input)
  if (isCurrent && !isCurrent()) return
  const confirmReplacement = result.confirmReplacement
  if (result.status === "replacement_required" && result.panelID && confirmReplacement) {
    showConfirm(
      { scope, panelID: result.panelID },
      async () => {
        if (isCurrent && !isCurrent()) return
        settle(await confirmReplacement())
      },
      consume,
    )
    return
  }
  settle(result)
}
