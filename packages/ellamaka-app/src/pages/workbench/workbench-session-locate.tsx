import { onCleanup } from "solid-js"
import { Dialog } from "@wopal/ui/dialog"
import { Button } from "@wopal/ui/button"
import { createSimpleContext } from "@wopal/ui/context"
import { useDialog } from "@wopal/ui/context/dialog"
import { useServerSDK } from "@/context/server-sdk"
import { useLanguage } from "@/context/language"
import { useWorkbenchState } from "./view-store"
import { useWorkbenchActions } from "./workbench-actions"
import { useSpaceStore } from "./space-store"
import { reportWorkbenchError } from "./workbench-error"
import { scopePath } from "./workbench-scope"
import { coordinateWorkbenchSessionLink, type WorkbenchSessionGroupSummary } from "./workbench-session-deep-link-core"

// ── Workbench session locator ──────────────────────────────────────────
// The single programmatic entry that locates an existing Session in the
// Workbench. Every product entry that means "show me this Session" — the
// `?session=ID` deep link, a Session error notification and a command-palette
// Session pick — resolves the owning Space through the server-side
// session-tree projection and delegates the Tab/Panel mutation to the
// `revealSession` transaction on WorkbenchActions. Target-unreachable and
// panel-occupied outcomes keep their existing handling.

function OverwriteConfirmDialog(props: {
  scopeLabel: string
  index: number
  onConfirm: () => void
  onCancel: () => void
}) {
  const language = useLanguage()
  const t = (k: string, p?: Record<string, string | number | boolean>) =>
    language.t(k as Parameters<typeof language.t>[0], p)
  return (
    <Dialog title={t("workbench.panel.overwriteTitle")} fit>
      <div class="flex flex-col gap-4 pl-6 pr-2.5 pb-3 min-w-[320px]">
        <div class="flex flex-col gap-1">
          <span class="text-12-regular text-text-muted">{props.scopeLabel}</span>
          <span class="text-14-regular text-text-strong">
            {t("workbench.panel.overwriteConfirmText", { index: String(props.index) })}
          </span>
          <span class="text-12-regular text-text-muted">{t("workbench.panel.overwriteConfirmHint")}</span>
        </div>
        <div class="flex justify-end gap-2">
          <Button variant="ghost" size="large" onClick={props.onCancel}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" size="large" onClick={props.onConfirm}>
            {t("ui.common.confirm")}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

function initWorkbenchSessionLocator() {
  const wb = useWorkbenchState()
  const actions = useWorkbenchActions()
  const spaceStore = useSpaceStore()
  const sdk = useServerSDK()
  const dialog = useDialog()
  const language = useLanguage()
  const t = (k: string, params?: Record<string, string | number | boolean>) =>
    language.t(k as Parameters<typeof language.t>[0], params)

  type Request = { retire: (consume: boolean) => void }
  let active: Request | undefined
  onCleanup(() => {
    const previous = active
    active = undefined
    previous?.retire(false)
  })

  const locate = (sessionID: string, source?: { current: () => boolean; consume: () => void }) => {
    let dismissConfirmation: (() => void) | undefined
    const request: Request = {
      retire(consume) {
        dismissConfirmation?.()
        if (consume && source?.current()) source.consume()
      },
    }
    const previous = active
    active = request
    previous?.retire(true)

    const isCurrent = () => active === request && (source?.current() ?? true)
    const finish = (consume: boolean) => {
      if (active !== request) return
      active = undefined
      request.retire(consume)
    }
    const fail = (error: unknown) => {
      if (!isCurrent()) return
      reportWorkbenchError("locate session", error)
      finish(true)
    }

    void (async () => {
      const raw = await sdk.bff.workbench.sessionTree()
      if (!isCurrent()) return
      if (raw.error) throw raw.error
      // The canonical session tree is the only private session projection; the
      // locator flattens its locations back into the Space/General grouping
      // this resolver has always consumed.
      const groups: WorkbenchSessionGroupSummary[] = (raw.data?.scopes ?? []).map((scope) => ({
        path: scope.path,
        type: scope.kind,
        sessions: (scope.locations ?? []).flatMap((location) =>
          (location.sessions ?? []).map((session) => ({
            id: session.id,
            title: session.title,
            directory: session.directory,
            directoryHealth: session.directoryHealth,
          })),
        ),
      }))

      await coordinateWorkbenchSessionLink({
        sessionID,
        groups,
        spaces: spaceStore.spaces(),
        reveal: (input) => actions.revealSession(input),
        openTab: (space) => wb.openTab(space),
        showConfirm: ({ scope, panelID }, onConfirm, onCancel) => {
          const index = wb.spaceState(scopePath(scope))?.panels.findIndex((panel) => panel.id === panelID) ?? -1
          if (index < 0) return finish(true)
          const scopeLabel = scope.kind === "general" ? t("workbench.sidebar.sessions") : scope.name
          let confirmed = false
          const onClose = () => {
            if (!confirmed && isCurrent()) onCancel()
          }
          const dismiss = () => {
            if (dialog.active?.onClose === onClose) dialog.close()
          }
          dismissConfirmation = dismiss
          void dialog
            .show(
              () => (
                <OverwriteConfirmDialog
                  index={index + 1}
                  scopeLabel={scopeLabel}
                  onConfirm={() => {
                    if (!isCurrent() || confirmed) return
                    confirmed = true
                    dismiss()
                    void onConfirm().catch(fail)
                  }}
                  onCancel={dismiss}
                />
              ),
              onClose,
            )
            .then(() => {
              if (!isCurrent()) dismiss()
            }, fail)
        },
        setStatusMessage: (message) => wb.setStatusMessage(message),
        consume: () => {
          if (isCurrent()) finish(true)
        },
        t,
        isCurrent,
      })
    })().catch(fail)
    return () => finish(false)
  }

  return { locate }
}

const WorkbenchSessionLocatorContext = createSimpleContext({
  name: "WorkbenchSessionLocator",
  init: initWorkbenchSessionLocator,
})

export const WorkbenchSessionLocatorProvider = WorkbenchSessionLocatorContext.provider
export const useWorkbenchSessionLocator = WorkbenchSessionLocatorContext.use
