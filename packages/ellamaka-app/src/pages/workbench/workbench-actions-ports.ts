import { ptyManager, ptyReferences } from "./pty-manager"
import { scopePath, scopeName, type SpaceScope } from "./workbench-scope"
import { uuid } from "@/utils/uuid"
import type { WorkbenchActionPtyPort, WorkbenchActionSessionPort, WorkbenchActionStorePort } from "./workbench-actions"

type ServerSDK = ReturnType<typeof import("@/context/server-sdk").useServerSDK>
type SessionStore = ReturnType<typeof import("./session-store").useSessionStore>
type SessionProjectionWriter = ReturnType<typeof import("./session-store").useSessionProjectionWriter>
type WorkbenchState = ReturnType<typeof import("./view-store").useWorkbenchState>

export type SessionServerSDK = {
  client: {
    global: {
      session: {
        get: (
          input: { sessionID: string },
          options: { throwOnError: true },
        ) => Promise<{
          data?: {
            id?: string
            parentID?: string
            title?: string
            directory: string
            time: { created: number; updated?: number; archived?: number }
          }
        }>
      }
    }
  }
  bff: {
    workbench: {
      createSession: (input: {
        requestID: string
        target: { type: "general" } | { type: "space"; spacePath: string; directory?: string }
      }) => Promise<{
        data?: {
          id?: string
          title?: string
          directory: string
          directoryHealth?: "healthy" | "missing" | "unavailable"
          timeCreated?: number | string
          timeUpdated?: number | string
        }
      }>
    }
  }
  createClient: (input: { directory: string; throwOnError: boolean }) => {
    session: {
      get: (input: { sessionID: string }) => Promise<{
        data?: {
          id?: string
          parentID?: string
          title?: string
          directory: string
          time: { created: number; updated?: number; archived?: number }
        }
      }>
      update: (input: { sessionID: string; title: string }) => Promise<unknown>
      delete: (input: { sessionID: string }) => Promise<unknown>
    }
  }
}

export async function probePtyRequest(
  request: () => Promise<{ response: { status: number } }>,
): Promise<"alive" | "dead" | "unknown"> {
  try {
    const result = await request()
    if (result.response.status === 404) return "dead"
    if (result.response.status >= 200 && result.response.status < 300) return "alive"
    return "unknown"
  } catch {
    return "unknown"
  }
}

export function buildStorePort(wb: WorkbenchState): WorkbenchActionStorePort {
  return {
    panel: (scope, panelID) => wb.spaceState(scopePath(scope))?.panels.find((panel) => panel.id === panelID),
    panels: (scope) => wb.spaceState(scopePath(scope))?.panels ?? [],
    boundPanels: wb.boundPanels,
    active: wb.active,
    addPanel: (scope) => wb.addPanel(scopePath(scope)),
    ensureSpace: (scope) => wb.ensureSpace(scopePath(scope)),
    setActivePanel: (scope, panelID) => wb.setActivePanel(scopePath(scope), panelID),
    setActive: (spacePath) => wb.setActive(spacePath),
    activePanelID: (scope) => wb.spaceState(scopePath(scope))?.activePanelID,
    removePanel: (scope, panelID) => wb.removePanel(scopePath(scope), panelID),
    removeSpace: (scope) => wb.removeSpace(scopePath(scope)),
    commitSessionBinding: (scope, panelID, session) => wb.bindSessionToPanel(scopePath(scope), panelID, session),
    reconcileSpaceIdentity: (from, to) => wb.reconcileSpacePath(scopePath(from), scopePath(to)),
    commitPanelDirectory: (scope, panelID, directory) => wb.setPanelDirectory(scopePath(scope), panelID, directory),
    commitSessionUnbinding: (scope, panelID) => wb.unbindSessionFromPanel(scopePath(scope), panelID),
    commitPanelPty: (scope, panelID, kind, ptyID) => wb.setPanelPtyId(scopePath(scope), panelID, kind, ptyID),
    commitPanelMode: (scope, panelID, mode) => wb.setPanelViewMode(scopePath(scope), panelID, mode),
    commitSplitTerminal: (scope, panelID, open) => wb.setPanelSplitTerminal(scopePath(scope), panelID, open),
    spacePaths: () => Object.keys(wb.spaces),
    pushDiagnostic: (type, text, options) => wb.pushDiagnostic(type, text, options),
  }
}

export function buildPtyPort(serverSDK: ServerSDK, store: WorkbenchActionStorePort): WorkbenchActionPtyPort {
  const transfer = async (from: SpaceScope, to: SpaceScope) => {
    await ptyManager.transferSpace(
      scopePath(from),
      scopePath(to),
      (panelID) => store.panel(from, panelID),
      (panelID) => store.panel(to, panelID),
    )
  }
  const sdkForDirectory = (directory: string) => ({
    client: serverSDK.createClient({ directory, throwOnError: true }),
  })

  return {
    reconcileSpaceIdentity: transfer,
    disposePanel: ({ scope, panel }) =>
      ptyManager.disposePanel(scopePath(scope), panel.id, sdkForDirectory(panel.directory), ptyReferences(panel)),
    ensure: ({ scope, panel, kind, directory, create }) =>
      ptyManager.ensure({
        spacePath: scopePath(scope),
        panelId: panel.id,
        kind,
        existingPtyId: kind === "tui" ? panel.tuiPtyId : kind === "term" ? panel.termPtyId : panel.splitPtyId,
        sdk: sdkForDirectory(directory),
        directory,
        createFn: create,
      }),
    disposePty: ({ scope, panelID, kind, knownPtyID, directory, onlyKnown }) =>
      ptyManager.disposePty({
        spacePath: scopePath(scope),
        panelId: panelID,
        kind,
        sdk: sdkForDirectory(directory),
        onlyKnown,
        knownPtyId: knownPtyID,
      }),
    probe: ({ directory, ptyID }) =>
      probePtyRequest(() => serverSDK.createClient({ directory, throwOnError: false }).pty.get({ ptyID })),
    forgetPty: ({ scope, panelID, kind }) => ptyManager.delete(scopePath(scope), panelID, kind),
    clearMemory: () => ptyManager.clearMemoryOnly(),
  }
}

export function buildSessionPort(
  serverSDK: SessionServerSDK,
  sessions: SessionStore,
  projection: SessionProjectionWriter,
): WorkbenchActionSessionPort {
  return {
    create: async ({ scope, initialView, relativeDirectory }) => {
      const target =
        scope.kind === "general"
          ? { type: "general" as const }
          : {
              type: "space" as const,
              spacePath: scope.path,
              directory: relativeDirectory,
            }
      const result = await serverSDK.bff.workbench.createSession({ requestID: uuid(), target })
      if (!result.data?.id) throw new Error("Session creation returned no session id")
      const createdAt = typeof result.data.timeCreated === "number" ? result.data.timeCreated : Date.now()
      return {
        id: result.data.id,
        title: result.data.title ?? (scope.kind === "general" ? "New chat" : `${scope.name} chat`),
        directory: result.data.directory,
        type: initialView ?? "chat",
        directoryHealth: result.data.directoryHealth,
        createdAt,
        lastActiveAt: typeof result.data.timeUpdated === "number" ? result.data.timeUpdated : createdAt,
      }
    },
    get: async ({ sessionID }) => {
      const result = await serverSDK.client.global.session.get({ sessionID }, { throwOnError: true })
      if (!result.data?.id) throw new Error(`Forked Session not found: ${sessionID}`)
      return {
        id: result.data.id,
        parentID: result.data.parentID,
        title: result.data.title ?? result.data.id,
        directory: result.data.directory,
        type: "chat",
        createdAt: result.data.time.created,
        lastActiveAt: result.data.time.updated ?? result.data.time.created,
        timeArchived: result.data.time.archived,
      }
    },
    project: ({ scope, session: serverSession }) => {
      const existing = sessions.getSession(serverSession.id)
      projection.upsert({
        id: serverSession.id,
        spaceName: scopeName(scope),
        spacePath: scopePath(scope),
        projectPath: serverSession.directory,
        type: serverSession.type,
        title: serverSession.title,
        directoryHealth: serverSession.directoryHealth ?? existing?.directoryHealth ?? "healthy",
        createdAt: serverSession.createdAt ?? existing?.createdAt ?? Date.now(),
        lastActiveAt: serverSession.lastActiveAt ?? existing?.lastActiveAt ?? Date.now(),
        timeArchived: serverSession.timeArchived,
      })
    },
    rename: async ({ sessionID, directory, title }) => {
      const client = serverSDK.createClient({ directory, throwOnError: true })
      await client.session.update({ sessionID, title })
      projection.patch(sessionID, { title })
    },
    remove: async ({ session: serverSession }) => {
      const client = serverSDK.createClient({ directory: serverSession.directory, throwOnError: true })
      await client.session.delete({ sessionID: serverSession.id })
      projection.remove(serverSession.id)
    },
    discardProjection: ({ sessionID }) => {
      projection.remove(sessionID)
    },
  }
}
