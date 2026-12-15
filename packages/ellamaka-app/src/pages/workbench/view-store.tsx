import { createSimpleContext } from "@wopal/ui/context"
import { makePersisted } from "@solid-primitives/storage"
import { batch, createEffect, createSignal, onCleanup, onMount, untrack } from "solid-js"
import { createStore } from "solid-js/store"
import {
  clonePersistedWorkbench,
  createWorkbenchStore,
  GENERAL_TAB_PATH,
  PERSISTED_DEFAULTS,
  type PersistedWorkbench,
  type WorkbenchSessionBinding,
  type WopalSpace,
} from "./workbench-store"
import { scopeFromTab, type SpaceScope } from "./workbench-scope"
import { selectActiveWorkbenchContext } from "./active-workbench-context"
import type { BoundWorkbenchPanel } from "./workbench-actions"

export {
  DISPLAY_DEFAULTS,
  GENERAL_TAB_NAME,
  GENERAL_TAB_PATH,
  type PanelMode,
  type PanelSlotState,
  type PanelViewMode,
  type SpaceWorkbenchState,
  type WorkbenchDisplayState,
  type WorkbenchPanel,
  type WopalSpace,
} from "./workbench-store"

export type DiagnosticMessageType = "info" | "warning" | "error"

export interface DiagnosticLinkAction {
  label: string
  url?: string
  onClick?: () => void
}

export interface DiagnosticCopyAction {
  label: string
  copiedLabel?: string
  text: string
  prepare?: () => Promise<void>
}

export interface DiagnosticMessage {
  id: string
  type: DiagnosticMessageType
  text: string
  timestamp: number
  source?: string
  autoDismiss?: boolean
  link?: DiagnosticLinkAction
  copyAction?: DiagnosticCopyAction
  onRetry?: () => boolean | Promise<boolean>
  onDismiss?: () => void
}

const STATUS_MESSAGE_DURATION = 5_000

export function watchWorkbenchPersistence(
  workbench: ReturnType<typeof createWorkbenchStore>,
  hydrated: () => boolean,
  queueSave: () => void,
) {
  createEffect(() => {
    workbench.trackPersisted()
    if (hydrated()) queueSave()
  })
}

export function initWorkbenchState() {
  const workbench = createWorkbenchStore()
  const [hydrated, setHydrated] = createSignal(false)

  const [persisted, setPersisted] = makePersisted(
    createStore<PersistedWorkbench>(clonePersistedWorkbench(PERSISTED_DEFAULTS)),
    {
      name: "workbench",
      storage: typeof window !== "undefined" ? window.localStorage : undefined,
    },
  )

  onMount(() => {
    workbench.hydrate(persisted)
    setHydrated(true)
  })

  let saveTimer: ReturnType<typeof setTimeout> | undefined
  let dirty = false

  const syncToPersisted = () => {
    if (!dirty) return
    dirty = false
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = undefined
    const snapshot = workbench.snapshot()
    batch(() => {
      setPersisted("display", snapshot.display)
      setPersisted("spaces", snapshot.spaces)
      setPersisted("tabs", snapshot.tabs)
      setPersisted("schemaVersion", 2)
      setPersisted("activeTabPath", snapshot.activeTabPath)
    })
  }

  const queueSave = () => {
    dirty = true
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(syncToPersisted, 150)
  }

  watchWorkbenchPersistence(workbench, hydrated, queueSave)

  onMount(() => {
    const handleVisibility = () => {
      if (document.visibilityState === "hidden") syncToPersisted()
    }
    const handlePageHide = () => syncToPersisted()
    window.addEventListener("visibilitychange", handleVisibility)
    window.addEventListener("pagehide", handlePageHide)
    onCleanup(() => {
      window.removeEventListener("visibilitychange", handleVisibility)
      window.removeEventListener("pagehide", handlePageHide)
      if (saveTimer) clearTimeout(saveTimer)
    })
  })

  const [refreshVersion, setRefreshVersion] = createSignal(0)
  const [persistentHint, setPersistentHintValue] = createSignal("")
  const [statusMessage, setStatusMessageValue] = createSignal("")
  // DSH selection is transient UI navigation, not a persisted Runtime fact.
  // The actual Web availability/status lives in WorkbenchRuntime.
  const [dshSelected, setDshSelected] = createSignal(false)
  let persistentHintTimer: ReturnType<typeof setTimeout> | undefined
  let statusMessageTimer: ReturnType<typeof setTimeout> | undefined

  const [diagnosticsList, setDiagnosticsList] = createSignal<DiagnosticMessage[]>([])
  const diagnosticTimers = new Map<string, ReturnType<typeof setTimeout>>()

  const removeDiagnostic = (id: string) => {
    const timer = diagnosticTimers.get(id)
    if (timer) {
      clearTimeout(timer)
      diagnosticTimers.delete(id)
    }
    // Untrack so callers inside createEffect (e.g. StatusBar clearing status
    // diagnostics) never subscribe to diagnosticsList and re-trigger themselves.
    const existing = untrack(diagnosticsList).find((item) => item.id === id)
    if (!existing) return
    setDiagnosticsList((prev) => prev.filter((item) => item.id !== id))
    existing.onDismiss?.()
  }

  const clearAllDiagnostics = () => {
    for (const timer of diagnosticTimers.values()) {
      clearTimeout(timer)
    }
    diagnosticTimers.clear()
    const existing = untrack(diagnosticsList)
    if (existing.length === 0) return
    setDiagnosticsList([])
    for (const item of existing) item.onDismiss?.()
  }

  const pushDiagnostic = (
    type: DiagnosticMessageType,
    text: string,
    options?: {
      id?: string
      source?: string
      autoDismiss?: boolean
      link?: DiagnosticLinkAction
      copyAction?: DiagnosticCopyAction
      onRetry?: () => boolean | Promise<boolean>
      onDismiss?: () => void
    },
  ): string => {
    const id = options?.id ?? `${type}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    const autoDismiss = options?.autoDismiss ?? type === "info"

    const existingTimer = diagnosticTimers.get(id)
    if (existingTimer) {
      clearTimeout(existingTimer)
      diagnosticTimers.delete(id)
    }

    setDiagnosticsList((prev) => {
      const filtered = prev.filter((item) => item.id !== id)
      return [
        ...filtered,
        {
          id,
          type,
          text,
          timestamp: Date.now(),
          source: options?.source,
          autoDismiss,
          link: options?.link,
          copyAction: options?.copyAction,
          onRetry: options?.onRetry,
          onDismiss: options?.onDismiss,
        },
      ]
    })

    if (autoDismiss) {
      const timer = setTimeout(() => {
        removeDiagnostic(id)
      }, STATUS_MESSAGE_DURATION)
      diagnosticTimers.set(id, timer)
    }

    return id
  }

  const timedMessage = (
    message: string,
    timer: ReturnType<typeof setTimeout> | undefined,
    setTimer: (value: ReturnType<typeof setTimeout> | undefined) => void,
    setValue: (value: string) => void,
    diagId: string,
  ) => {
    if (timer) clearTimeout(timer)
    setTimer(undefined)
    setValue(message)
    if (!message) {
      removeDiagnostic(diagId)
      return
    }
    pushDiagnostic("info", message, { id: diagId, autoDismiss: true })
  }

  const setPersistentHint = (message: string) => {
    timedMessage(
      message,
      persistentHintTimer,
      (value) => {
        persistentHintTimer = value
      },
      setPersistentHintValue,
      "legacy-persistent-hint",
    )
  }
  const setStatusMessage = (message: string) => {
    timedMessage(
      message,
      statusMessageTimer,
      (value) => {
        statusMessageTimer = value
      },
      setStatusMessageValue,
      "legacy-status-message",
    )
  }

  onCleanup(() => {
    for (const timer of diagnosticTimers.values()) {
      clearTimeout(timer)
    }
    diagnosticTimers.clear()
    if (persistentHintTimer) clearTimeout(persistentHintTimer)
    if (statusMessageTimer) clearTimeout(statusMessageTimer)
  })

  const bindSessionToPanel = (path: string, panelID: string, session: WorkbenchSessionBinding) =>
    workbench.bindSessionToPanel(path, panelID, session)

  // Task 1 (O4): StorePort methods — wb directly satisfies WorkbenchActionStorePort
  // so createWorkbenchActions can receive the store without an adapter layer.
  // boundPanels reuses the canonical findSessionBinding selector so the deep
  // link and Session Tree share one binding lookup (D-03).
  const boundPanels = (sessionID: string): BoundWorkbenchPanel[] => {
    const binding = workbench.findSessionBinding(sessionID)
    if (!binding) return []
    const tab = workbench.tabs.find((candidate) => candidate.path === binding.spacePath)
    const scope: SpaceScope = tab
      ? scopeFromTab(tab)
      : binding.spacePath
        ? { kind: "space", name: binding.spacePath, path: binding.spacePath }
        : { kind: "general" }
    const panel = workbench.spaceState(binding.spacePath)?.panels.find((p) => p.id === binding.panelID)
    if (!panel) return []
    return [{ scope, panelID: binding.panelID, panel }]
  }

  const active = () => {
    const ctx = selectActiveWorkbenchContext({
      spaces: workbench.spaces,
      tabs: workbench.tabs,
      activeTabPath: workbench.activeTabPath,
    })
    return ctx ? { scope: ctx.scope, panelID: ctx.panel.id } : undefined
  }

  const state = {
    ready: hydrated,
    display: () => workbench.display,
    get spaces() {
      return workbench.spaces
    },
    spaceState: workbench.spaceState,
    ensureSpace: workbench.ensureSpace,
    reconcileSpacePath: workbench.reconcileSpacePath,
    addPanel: workbench.addPanel,
    removePanel: workbench.removePanel,
    setPanelMode: workbench.setPanelMode,
    setPanelPtyId: workbench.setPanelPtyId,
    setPanelSplitTerminal: workbench.setPanelSplitTerminal,
    setActivePanel: workbench.setActivePanel,
    setPanelDirectory: workbench.setPanelDirectory,
    setDisplay: workbench.setDisplay,
    removeSpace: workbench.removeSpace,
    setPanelWidth: workbench.setPanelWidth,
    setPanelSplitHeight: workbench.setPanelSplitHeight,
    resetPanelWidths: workbench.resetPanelWidths,
    bindSessionToPanel,
    unbindSessionFromPanel: workbench.unbindSessionFromPanel,
    unbindSessionGlobal: workbench.unbindSessionGlobal,
    setPanelSlotState: workbench.setPanelSlotState,
    setPanelViewMode: workbench.setPanelViewMode,
    isSessionBound: workbench.isSessionBound,
    boundPanelIdForSession: workbench.boundPanelIdForSession,
    findSessionBinding: workbench.findSessionBinding,
    boundPanels,
    active,
    get tabs() {
      return workbench.tabs
    },
    activeTab: workbench.activeTab,
    get activeDirectory() {
      return workbench.activeDirectory
    },
    get activeTabPath() {
      return workbench.activeTabPath
    },
    get activeSpaceName() {
      return workbench.activeSpaceName
    },
    openTab(space: WopalSpace) {
      setDshSelected(false)
      workbench.openTab(space)
    },
    closeTab: workbench.closeTab,
    closeOtherTabs: workbench.closeOtherTabs,
    closeRightTabs: workbench.closeRightTabs,
    pinTab: workbench.pinTab,
    unpinTab: workbench.unpinTab,
    setActive(path: string) {
      setDshSelected(false)
      workbench.setActive(path)
    },
    get dshSelected() {
      return dshSelected()
    },
    selectDsh() {
      setDshSelected(true)
    },
    clearDshSelection() {
      setDshSelected(false)
    },
    validateTabs: workbench.validateTabs,
    get statusMessage() {
      return statusMessage()
    },
    setStatusMessage,
    get persistentHint() {
      return persistentHint()
    },
    setPersistentHint,
    get diagnostics() {
      return diagnosticsList()
    },
    pushDiagnostic,
    removeDiagnostic,
    clearAllDiagnostics,
    get refreshVersion() {
      return refreshVersion()
    },
    triggerRefresh: () => setRefreshVersion((version) => version + 1),
  }

  if (typeof window !== "undefined") {
    const debugWindow: Window & { __workbenchState?: typeof state } = window
    debugWindow.__workbenchState = state
  }

  return state
}

const WorkbenchStateContext = createSimpleContext({
  name: "WorkbenchState",
  init: initWorkbenchState,
})

export const useWorkbenchState = () => WorkbenchStateContext.use()
export const WorkbenchStateProvider = WorkbenchStateContext.provider
