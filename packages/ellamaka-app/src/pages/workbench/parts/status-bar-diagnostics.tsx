/* @jsxImportSource solid-js */
import { createSignal, createMemo, For, Show, onCleanup } from "solid-js"
import { Button } from "@wopal/ui/button"
import { Popover } from "@wopal/ui/popover"
import { Icon } from "@wopal/ui/icon"
import { useWorkbenchState, type DiagnosticMessage } from "../view-store"
import { useLanguage } from "@/context/language"
import { usePlatform } from "@/context/platform"

function formatTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  })
}

/** Run a diagnostic item's retry handler and remove it only when retry resolves true. */
export async function executeDiagnosticRetry(
  item: Pick<DiagnosticMessage, "id" | "onRetry">,
  removeDiagnostic: (id: string) => void,
): Promise<boolean> {
  if (!item.onRetry) return false
  const resolved = await item.onRetry()
  if (resolved) removeDiagnostic(item.id)
  return resolved
}

export function StatusBarDiagnosticsCenter() {
  const wb = useWorkbenchState()
  const language = useLanguage()
  const platform = usePlatform()
  const [open, setOpen] = createSignal(false)
  const [showDefaultHint] = createSignal(false)
  const [retryingID, setRetryingID] = createSignal<string>()
  const [copiedID, setCopiedID] = createSignal<string>()
  let copiedTimer: ReturnType<typeof setTimeout> | undefined

  onCleanup(() => {
    if (copiedTimer) clearTimeout(copiedTimer)
  })

  const copyForAgent = async (item: DiagnosticMessage) => {
    const action = item.copyAction
    if (!action?.text) return
    try {
      const clipboardTask = navigator.clipboard.writeText(action.text)
      const prepareTask = action.prepare ? action.prepare() : Promise.resolve()
      await Promise.all([clipboardTask, prepareTask])
      setCopiedID(item.id)
      if (copiedTimer) clearTimeout(copiedTimer)
      copiedTimer = setTimeout(() => {
        if (copiedID() === item.id) setCopiedID(undefined)
      }, 2000)
    } catch {
      // Clipboard write or on-demand preparation failed; keep button state unchanged.
    }
  }

  const list = createMemo(() => wb.diagnostics)
  const latest = createMemo(() => {
    const items = list()
    return items.length > 0 ? items[items.length - 1] : undefined
  })

  const severity = createMemo(() => {
    const items = list()
    if (items.some((item) => item.type === "error")) return "error"
    if (items.some((item) => item.type === "warning")) return "warning"
    return "info"
  })

  const triggerIcon = createMemo(() => {
    const sev = severity()
    if (sev === "error") return "circle-x"
    if (sev === "warning") return "warning"
    return "bubble-5"
  })

  const triggerColorClass = createMemo(() => {
    const sev = severity()
    if (sev === "error") return "text-icon-critical-base"
    if (sev === "warning") return "text-icon-warning-base"
    return "text-text-strong"
  })

  const retry = async (item: DiagnosticMessage) => {
    if (!item.onRetry || retryingID()) return
    setRetryingID(item.id)
    try {
      await executeDiagnosticRetry(item, wb.removeDiagnostic)
    } catch {
      return
    } finally {
      setRetryingID(undefined)
    }
  }

  return (
    <div class="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 flex items-center z-10">
      <Show
        when={list().length > 0}
        fallback={
          <Show when={showDefaultHint()}>
            <span class="text-10-regular text-v2-text-text-muted select-none truncate max-w-[800px]">
              {language.t("workbench.status.defaultHint") || "提示：双击会话或拖拽会话到面板中即可在工作台打开"}
            </span>
          </Show>
        }
      >
        <Popover
          open={open()}
          onOpenChange={setOpen}
          placement="top"
          style={{ "max-width": "min(calc(100vw - 24px), 560px)", width: "min(calc(100vw - 24px), 560px)" }}
          title={language.t("workbench.status.diagnostics.title") || "异常提示中心"}
          trigger={
            <button
              type="button"
              class="flex items-center gap-1.5 rounded px-2 py-0.5 text-11-medium text-text-strong hover:bg-v2-overlay-simple-overlay-hover transition-colors max-w-[840px] select-none border border-transparent hover:border-v2-border-border-base cursor-pointer"
              aria-label={language.t("workbench.status.diagnostics.title") || "异常提示中心"}
            >
              <Icon name={triggerIcon()} class={`size-3.5 shrink-0 ${triggerColorClass()}`} />
              <span class="truncate max-w-[700px]">{latest()?.text}</span>
              <Show when={list().length > 1}>
                <span class="rounded-full bg-v2-background-bg-layer-02 px-1.5 py-0.2 text-9-medium text-v2-text-text-muted shrink-0">
                  +{list().length - 1}
                </span>
              </Show>
            </button>
          }
        >
          <div class="flex flex-col max-h-[340px] w-full">
            <div class="flex flex-col max-h-[280px] w-full overflow-y-auto divide-y divide-v2-border-border-base">
              <For each={[...list()].reverse()}>
                {(item: DiagnosticMessage) => (
                  <div class="flex items-start gap-2.5 py-2.5 first:pt-1 last:pb-1">
                    <div class="mt-0.5 shrink-0">
                      <Show when={item.type === "error"}>
                        <Icon name="circle-x" class="text-icon-critical-base size-3.5" />
                      </Show>
                      <Show when={item.type === "warning"}>
                        <Icon name="warning" class="text-icon-warning-base size-3.5" />
                      </Show>
                      <Show when={item.type === "info"}>
                        <Icon name="bubble-5" class="text-v2-text-text-muted size-3.5" />
                      </Show>
                    </div>
                    <div class="min-w-0 flex-1">
                      <div class="flex items-start justify-between gap-2">
                        <div class="text-12-regular break-words text-text-strong leading-relaxed">{item.text}</div>
                        <button
                          type="button"
                          class="-mt-0.5 -mr-1 shrink-0 rounded p-1 text-v2-text-text-muted hover:bg-v2-overlay-simple-overlay-hover hover:text-text-strong transition-colors cursor-pointer"
                          onClick={() => wb.removeDiagnostic(item.id)}
                          title={language.t("ui.common.close") || "关闭"}
                          aria-label={language.t("ui.common.close") || "关闭"}
                        >
                          <Icon name="close-small" class="size-3.5" />
                        </button>
                      </div>
                      <div class="mt-2.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                        <div class="flex items-center gap-1.5 text-11-regular text-v2-text-text-faint">
                          <span>{formatTime(item.timestamp)}</span>
                          <Show when={item.source}>
                            <span>• {item.source}</span>
                          </Show>
                        </div>
                        <Show when={item.link || item.copyAction || item.onRetry}>
                          <div class="flex flex-wrap items-center gap-2">
                            <Show when={item.link}>
                              {(link) => (
                                <Button
                                  type="button"
                                  variant="secondary"
                                  size="small"
                                  class="cursor-pointer"
                                  onClick={() => {
                                    const action = link()
                                    if (action.onClick) action.onClick()
                                    else if (action.url) platform.openLink(action.url)
                                  }}
                                >
                                  {link().label}
                                </Button>
                              )}
                            </Show>
                            <Show when={item.copyAction}>
                              {(copyAction) => (
                                <Button
                                  type="button"
                                  variant="secondary"
                                  size="small"
                                  class="cursor-pointer"
                                  onClick={() => void copyForAgent(item)}
                                >
                                  {copiedID() === item.id
                                    ? (copyAction().copiedLabel ??
                                      language.t("workbench.dsh.notice.copied") ??
                                      "已复制")
                                    : copyAction().label}
                                </Button>
                              )}
                            </Show>
                            <Show when={item.onRetry}>
                              <Button
                                type="button"
                                variant="secondary"
                                size="small"
                                class="cursor-pointer"
                                disabled={retryingID() === item.id}
                                onClick={() => void retry(item)}
                              >
                                {retryingID() === item.id
                                  ? language.t("workbench.status.diagnostics.retrying") || "重试中…"
                                  : language.t("workbench.status.diagnostics.retry") || "重试"}
                              </Button>
                            </Show>
                          </div>
                        </Show>
                      </div>
                    </div>
                  </div>
                )}
              </For>
            </div>
            <div class="mt-2 flex shrink-0 items-center justify-between border-t border-v2-border-border-base pt-2 text-11-regular">
              <span class="text-v2-text-text-muted">
                {list().length} {language.t("workbench.status.diagnostics.count") || "条消息"}
              </span>
              <button
                type="button"
                class="rounded px-2 py-0.5 text-11-medium text-v2-text-text-muted hover:bg-v2-overlay-simple-overlay-hover hover:text-text-strong transition-colors flex items-center gap-1 cursor-pointer"
                onClick={() => {
                  wb.clearAllDiagnostics()
                  setOpen(false)
                }}
              >
                <Icon name="trash" class="size-3" />
                <span>{language.t("workbench.status.diagnostics.clearAll") || "清除全部"}</span>
              </button>
            </div>
          </div>
        </Popover>
      </Show>
    </div>
  )
}
