import { SDKProvider } from "@/context/sdk"
import { Show, createMemo, type JSX } from "solid-js"
import { selectActiveWorkbenchContext, type ActiveWorkbenchSnapshot } from "./active-workbench-context"
import { useWorkbenchState } from "./view-store"
import { scopeKey, type SpaceScope } from "./workbench-scope"
import { sanitizeDirectory } from "./directory-utils"
import { useSessionStore } from "./session-store"

export type WorkbenchDirectoryTarget = {
  key: string
  scope: SpaceScope
  panelID?: string
  directory: string
}

export type WorkbenchPanelDirectoryTarget = Pick<WorkbenchDirectoryTarget, "key" | "directory">

export function selectWorkbenchPanelDirectoryTarget(input: {
  id: string
  directory: string
}): WorkbenchPanelDirectoryTarget {
  return {
    key: `${input.id}\n${input.directory}`,
    directory: input.directory,
  }
}

export function readWorkbenchDirectoryMode(input: { isWopalSpaceLoading: boolean; isWopalSpace: boolean }) {
  if (input.isWopalSpaceLoading) return false
  return input.isWopalSpace
}

export function selectWorkbenchDirectoryTarget(input: ActiveWorkbenchSnapshot): WorkbenchDirectoryTarget | undefined {
  const active = selectActiveWorkbenchContext(input)
  if (active && active.panel.slotState === "bound" && active.sessionID) {
    return {
      key: `${scopeKey(active.scope)}\n${active.panel.id}\n${active.directory}`,
      scope: active.scope,
      panelID: active.panel.id,
      directory: active.directory,
    }
  }
  return undefined
}

function sameDirectoryTarget(
  a: WorkbenchDirectoryTarget | undefined,
  b: WorkbenchDirectoryTarget | undefined,
): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return (
    a.key === b.key &&
    a.directory === b.directory &&
    a.panelID === b.panelID &&
    a.scope.kind === b.scope.kind &&
    scopeKey(a.scope) === scopeKey(b.scope)
  )
}

function samePanelDirectoryTarget(
  a: WorkbenchPanelDirectoryTarget | undefined,
  b: WorkbenchPanelDirectoryTarget | undefined,
): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return a.key === b.key && a.directory === b.directory
}

export function WorkbenchActiveDirectoryProvider(props: {
  children: (target: WorkbenchDirectoryTarget) => JSX.Element
  fallback?: JSX.Element
}) {
  const wb = useWorkbenchState()
  const sessions = useSessionStore()
  const target = createMemo<WorkbenchDirectoryTarget | undefined>(
    () => {
      const active = selectActiveWorkbenchContext({
        spaces: wb.spaces,
        tabs: wb.tabs,
        activeTabPath: wb.activeTabPath,
      })
      if (!active || active.panel.slotState !== "bound" || !active.sessionID) return undefined
      if (sessions.getSession(active.sessionID)?.projectPath !== active.directory) return undefined
      return {
        key: `${scopeKey(active.scope)}\n${active.panel.id}\n${active.directory}`,
        scope: active.scope,
        panelID: active.panel.id,
        directory: active.directory,
      }
    },
    undefined,
    { equals: sameDirectoryTarget },
  )

  return (
    <Show when={target()} keyed fallback={props.fallback}>
      {(current) => {
        // Sanitize before handing the directory to SDKProvider: a malicious
        // or corrupted path must not become the x-opencode-directory header.
        // Empty string (General space) is allowed; unsafe values fall back
        // to empty so downstream SDK calls simply omit the header.
        const sanitized = sanitizeDirectory(current.directory)
        if (sanitized === undefined) {
          console.error("Rejected unsafe workbench directory, falling back to empty:", current.directory)
        }
        const safeDirectory = sanitized ?? ""
        return (
          <SDKProvider directory={safeDirectory}>
            {props.children({ ...current, directory: safeDirectory })}
          </SDKProvider>
        )
      }}
    </Show>
  )
}

export function WorkbenchPanelDirectoryProvider(props: {
  panelID: string
  directory: string
  runtime?: boolean
  children: (target: WorkbenchPanelDirectoryTarget) => JSX.Element
}) {
  const target = createMemo<WorkbenchPanelDirectoryTarget | undefined>(
    () =>
      selectWorkbenchPanelDirectoryTarget({
        id: props.panelID,
        directory: props.directory,
      }),
    undefined,
    { equals: samePanelDirectoryTarget },
  )

  return (
    <Show when={target()} keyed>
      {(current) => {
        const sanitized = sanitizeDirectory(current.directory)
        if (sanitized === undefined) {
          console.error("Rejected unsafe panel directory, falling back to empty:", current.directory)
        }
        const safeDirectory = sanitized ?? ""
        return (
          <SDKProvider directory={safeDirectory} runtime={props.runtime}>
            {props.children({ ...current, directory: safeDirectory })}
          </SDKProvider>
        )
      }}
    </Show>
  )
}
