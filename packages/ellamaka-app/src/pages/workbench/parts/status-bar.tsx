import { Show, createMemo, For, createEffect, createResource, createSignal, onCleanup } from "solid-js"
import { Button } from "@wopal/ui/button"
import { Dialog } from "@wopal/ui/dialog"
import { useDialog } from "@wopal/ui/context/dialog"
import { Markdown } from "@wopal/ui/markdown"
import { useServer } from "@/context/server"
import { useServerSDK } from "@/context/server-sdk"
import { useLanguage } from "@/context/language"
import { resolveServerHealthKey } from "@/utils/server-health"
import { useWorkbenchState, type DiagnosticCopyAction, type DiagnosticLinkAction } from "../view-store"
import { useSessionStore } from "../session-store"
import { StatusBarStatusPopover, StatusBarServerStatusPopover } from "@/components/status-popover"
import { formatDshToolsDisabledMessage } from "@/components/status-plugins"
import { getStatusBarSegments } from "./status-bar-segments"
import { WorkbenchActiveDirectoryProvider } from "../workbench-directory-provider"
import { useWorkbenchRuntime } from "../workbench-runtime"
import { StatusBarDiagnosticsCenter } from "./status-bar-diagnostics"

export interface DshReleaseNoticePayload {
  readonly id: string
  readonly product: "ellamaka-cli" | "ellamaka-desktop"
  readonly releaseVersion: string
  readonly dshVersion: string
  readonly homeGeneration: number | string
  readonly guideCommand: string
  readonly guidePath: string
  readonly guideMarkdown: string
  readonly summary: string
  readonly agentPrompt: string
}

export const DSH_RELEASE_NOTICE_DIAGNOSTIC_ID = "dsh-release-notice"

function DshMigrationGuideDialog(props: {
  title: string
  cacheKey: string
  markdown: string
  agentPrompt: string
  prepareGuideFile: () => Promise<void>
  copyLabel: string
  copiedLabel: string
  closeLabel: string
}) {
  const dialog = useDialog()
  const [copied, setCopied] = createSignal(false)
  let timer: ReturnType<typeof setTimeout> | undefined

  onCleanup(() => {
    if (timer) clearTimeout(timer)
  })

  const copyPrompt = async () => {
    try {
      await Promise.all([navigator.clipboard.writeText(props.agentPrompt), props.prepareGuideFile()])
      setCopied(true)
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => setCopied(false), 2000)
    } catch {
      // Clipboard write or on-demand guide export failed.
    }
  }

  return (
    <Dialog title={props.title} size="large" class="w-[min(calc(100vw-40px),820px)]">
      <div class="flex flex-col gap-3 px-6 pb-5 min-h-0">
        <div class="max-h-[65vh] overflow-y-auto pr-2">
          <Markdown text={props.markdown} cacheKey={`dsh-migration-guide:${props.cacheKey}`} />
        </div>
        <div class="flex items-center justify-end gap-2 border-t border-v2-border-border-base pt-3">
          <Button variant="secondary" size="small" onClick={() => void copyPrompt()}>
            {copied() ? props.copiedLabel : props.copyLabel}
          </Button>
          <Button variant="primary" size="small" onClick={() => dialog.close()}>
            {props.closeLabel}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

/**
 * Build the Diagnostics Center entry for a first-start release notice.
 * Pure helper: exposes only "open bundled guide" and "copy for Agent" — never
 * App-side manual migration start/complete/withdraw orchestration buttons.
 */
export function buildDshReleaseNoticeDiagnostic(
  notice: DshReleaseNoticePayload,
  t: (
    key:
      | "workbench.dsh.notice.text"
      | "workbench.dsh.notice.openGuide"
      | "workbench.dsh.notice.copyForAgent"
      | "workbench.dsh.notice.copied",
    params?: Record<string, string>,
  ) => string,
  onDismiss: () => void,
  onOpenGuide: () => void,
  onPrepareCopy?: () => Promise<void>,
): {
  id: string
  text: string
  source: string
  autoDismiss: false
  link: DiagnosticLinkAction
  copyAction: DiagnosticCopyAction
  onDismiss: () => void
} {
  return {
    id: DSH_RELEASE_NOTICE_DIAGNOSTIC_ID,
    text: t("workbench.dsh.notice.text", {
      releaseVersion: notice.releaseVersion,
      dshVersion: notice.dshVersion,
      generation: String(notice.homeGeneration),
    }),
    source: "DSH",
    autoDismiss: false,
    link: {
      label: t("workbench.dsh.notice.openGuide"),
      onClick: onOpenGuide,
    },
    copyAction: {
      label: t("workbench.dsh.notice.copyForAgent"),
      copiedLabel: t("workbench.dsh.notice.copied"),
      text: notice.agentPrompt,
      prepare: onPrepareCopy,
    },
    onDismiss,
  }
}

/**
 * Coordinate DSH release notice dismissal with backend persistence.
 * Only marks the notice dismissed after the backend confirms success; silent
 * removal skips the POST, and failures invoke `onError` so the notice can be
 * re-surfaced and retried instead of staying suppressed for the session.
 */
export function createDshNoticeDismissController(options: {
  dismiss: () => Promise<unknown>
  isDismissed: () => boolean
  markDismissed: () => void
  onError: () => void
  isSuppressed: () => boolean
}) {
  let pending = false
  return async () => {
    if (options.isSuppressed() || options.isDismissed() || pending) return false
    pending = true
    try {
      const result = await options.dismiss()
      const failed =
        result != null &&
        typeof result === "object" &&
        (("error" in result && result.error != null) ||
          ("response" in result &&
            result.response != null &&
            typeof result.response === "object" &&
            "ok" in result.response &&
            result.response.ok === false))
      if (failed) {
        options.onError()
        return false
      }
      options.markDismissed()
      return true
    } catch {
      options.onError()
      return false
    } finally {
      pending = false
    }
  }
}

export function StatusBar() {
  const wb = useWorkbenchState()
  const sessionStore = useSessionStore()
  const server = useServer()
  const sdk = useServerSDK()
  const runtime = useWorkbenchRuntime()
  const language = useLanguage()
  const dialog = useDialog()
  const [dismissedNoticeKeys, setDismissedNoticeKeys] = createSignal<Record<string, true>>({})
  const [noticeRetrySeq, setNoticeRetrySeq] = createSignal(0)
  let suppressNoticeDismiss = false
  const removeReleaseNoticeSilently = () => {
    suppressNoticeDismiss = true
    try {
      wb.removeDiagnostic(DSH_RELEASE_NOTICE_DIAGNOSTIC_ID)
    } finally {
      suppressNoticeDismiss = false
    }
  }
  const serverHealthKey = createMemo(() => resolveServerHealthKey(server.key, server.current))
  const [releaseNotice] = createResource(
    () => (runtime.status === "online" ? serverHealthKey() : undefined),
    async () => {
      try {
        const response = await sdk.bff.workbench.dshNotice()
        return response.data?.notice
      } catch {
        return undefined
      }
    },
  )

  const activePath = createMemo(() => wb.activeTab()?.path ?? "")
  const space = createMemo(() => wb.spaceState(activePath()))
  const spaceName = createMemo(() => wb.activeTab()?.name ?? "")

  const segments = createMemo(() => {
    const name = spaceName()
    const sp = space()
    if (!name || !sp) return []
    return getStatusBarSegments({
      spaceName: name,
      activePanelID: sp.activePanelID,
      panels: sp.panels,
      getSessionTitle: (id) => sessionStore.getSession(id)?.title,
    })
  })

  createEffect(() => {
    const status = runtime.status
    if (status === "online") {
      wb.removeDiagnostic("runtime-connection-status")
    } else {
      let text = ""
      let type: "error" | "warning" | "info" = "warning"

      if (status === "offline") {
        text = language.t("workbench.runtime.offline") || "已断开连接"
        type = "error"
      } else if (status === "degraded") {
        text = language.t("workbench.runtime.degraded") || "事件流重连中"
        type = "warning"
      } else if (status === "recovering") {
        text = language.t("workbench.runtime.recovering") || "正在重连"
        type = "info"
      }

      wb.pushDiagnostic(type, text, {
        id: "runtime-connection-status",
        autoDismiss: false,
        onRetry: runtime.retry,
        source: "Connection",
      })
    }
  })

  createEffect(() => {
    if (runtime.dshTools === "degraded") {
      // No Retry button: runtime.retry only polls /global/health and cannot re-run dsh-adapter init.
      wb.pushDiagnostic("warning", formatDshToolsDisabledMessage(language.t, runtime.dshToolsReason), {
        id: "dsh-tools-status",
        autoDismiss: false,
        source: "dsh-adapter",
      })
    } else {
      wb.removeDiagnostic("dsh-tools-status")
    }
  })

  createEffect(() => {
    void noticeRetrySeq()
    const notice = releaseNotice()
    if (!notice || (runtime.dshWeb === "disabled" && runtime.dshTools === "disabled")) {
      removeReleaseNoticeSilently()
      return
    }
    const dismissKey = `${serverHealthKey()}::${notice.id}`
    if (dismissedNoticeKeys()[dismissKey]) return
    const materializeGuideFile = async () => {
      await sdk.bff.workbench.dshNoticeGuideFile({ throwOnError: true })
    }
    const dismissNotice = createDshNoticeDismissController({
      dismiss: () => sdk.bff.workbench.dshNoticeDismiss({ throwOnError: true }),
      isDismissed: () => dismissedNoticeKeys()[dismissKey] ?? false,
      markDismissed: () => setDismissedNoticeKeys((prev) => ({ ...prev, [dismissKey]: true })),
      onError: () => setNoticeRetrySeq((seq) => seq + 1),
      isSuppressed: () => suppressNoticeDismiss,
    })
    const entry = buildDshReleaseNoticeDiagnostic(
      notice,
      language.t,
      () => {
        void dismissNotice()
      },
      () => {
        void dialog.show(() => (
          <DshMigrationGuideDialog
            title={language.t("workbench.dsh.notice.openGuide")}
            cacheKey={notice.id}
            markdown={notice.guideMarkdown}
            agentPrompt={notice.agentPrompt}
            prepareGuideFile={materializeGuideFile}
            copyLabel={language.t("workbench.dsh.notice.copyForAgent")}
            copiedLabel={language.t("workbench.dsh.notice.copied")}
            closeLabel={language.t("ui.common.close") || "关闭"}
          />
        ))
      },
      materializeGuideFile,
    )
    wb.pushDiagnostic("info", entry.text, {
      id: entry.id,
      source: entry.source,
      autoDismiss: entry.autoDismiss,
      link: entry.link,
      copyAction: entry.copyAction,
      onDismiss: entry.onDismiss,
    })
  })

  return (
    <footer class="relative z-30 flex h-6 shrink-0 items-center justify-between gap-2 border-t border-v2-border-border-base bg-v2-background-bg-base px-2 text-10-regular text-v2-text-text-muted select-none">
      {/* 左区：空间 / panel / 会话 / 路径 的现代紧凑层级链 */}
      <div class="flex min-w-0 flex-1 items-center gap-1.5">
        <For each={segments()}>
          {(seg, idx) => (
            <>
              <Show when={idx() > 0}>
                <span class="text-v2-text-text-faint select-none">/</span>
              </Show>
              <span class="truncate text-v2-text-text-muted" title={seg.type === "path" ? "/" + seg.text : seg.text}>
                {seg.text}
              </span>
            </>
          )}
        </For>
      </div>

      {/* 中区：绝对居中诊断与提示中心 */}
      <StatusBarDiagnosticsCenter />

      {/* 右区：Server 状态控制按钮 + 名字，带有左边框分割 */}
      <div class="flex max-w-48 shrink-0 items-center gap-1 border-l border-v2-border-border-base pl-2">
        <WorkbenchActiveDirectoryProvider fallback={<StatusBarServerStatusPopover />}>
          {() => <StatusBarStatusPopover spaceRoot={activePath()} />}
        </WorkbenchActiveDirectoryProvider>
        <span class="truncate select-none ml-1">{server.name}</span>
      </div>
    </footer>
  )
}
