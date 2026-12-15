import { describe, expect, test } from "bun:test"
import { createEffect, createRoot, createSignal } from "solid-js"
import { createStore } from "solid-js/store"
import { makePersisted } from "@solid-primitives/storage"
import { Persist, PersistTesting, removePersisted } from "@/utils/persist"
import type { DshRuntimeStatus } from "@/utils/server-health"
import { initWorkbenchState } from "../view-store"
import { buildDshReleaseNoticeDiagnostic, createDshToolsDiagnosticRetry } from "./status-bar"
import { executeDiagnosticRetry } from "./status-bar-diagnostics"
import { getStatusBarSegments } from "./status-bar-segments"

describe("getStatusBarSegments", () => {
  test("returns empty array when activePanelID is undefined", () => {
    const segments = getStatusBarSegments({
      spaceName: "main",
      activePanelID: undefined,
      panels: [],
      getSessionTitle: () => undefined,
    })
    expect(segments).toEqual([])
  })

  test("returns empty array when active panel is not found in panels list", () => {
    const segments = getStatusBarSegments({
      spaceName: "main",
      activePanelID: "p-missing",
      panels: [{ id: "p-1", slotState: "empty", directory: "/workspace/main" }],
      getSessionTitle: () => undefined,
    })
    expect(segments).toEqual([])
  })

  test("returns panel index segment for empty slot panel", () => {
    const segments = getStatusBarSegments({
      spaceName: "main",
      activePanelID: "p-2",
      panels: [
        { id: "p-1", slotState: "empty", directory: "/workspace/main" },
        { id: "p-2", slotState: "empty", directory: "/workspace/main/sub" },
      ],
      getSessionTitle: () => undefined,
    })
    expect(segments).toEqual([{ type: "panel", text: "P2/2" }])
  })

  test("returns panel and session title segments if bound and session title exists", () => {
    const getSessionTitle = (id: string) => {
      if (id === "ses-1") return "Fix CSS Bug"
      return undefined
    }

    const segments = getStatusBarSegments({
      spaceName: "General",
      activePanelID: "p-1",
      panels: [{ id: "p-1", slotState: "bound", boundSessionId: "ses-1", directory: "/workspace/general" }],
      getSessionTitle,
    })
    expect(segments).toEqual([
      { type: "panel", text: "P1/1" },
      { type: "session", text: "Fix CSS Bug" },
    ])
  })

  test("returns panel segment if bound but session title is missing", () => {
    const segments = getStatusBarSegments({
      spaceName: "General",
      activePanelID: "p-1",
      panels: [{ id: "p-1", slotState: "bound", boundSessionId: "ses-2", directory: "/workspace/general" }],
      getSessionTitle: () => undefined,
    })
    expect(segments).toEqual([{ type: "panel", text: "P1/1" }])
  })
})

describe("dsh tools diagnostic retry", () => {
  test("keeps the degraded warning when server retry succeeds while dshTools remains degraded, and clears once ready", async () => {
    let dispose!: () => void
    const wb = createRoot((d) => {
      dispose = d
      return initWorkbenchState()
    })

    try {
      const [dshTools, setDshTools] = createSignal<DshRuntimeStatus>("degraded")
      let retryTarget: DshRuntimeStatus = "degraded"
      const runtime = {
        get dshTools() {
          return dshTools()
        },
        retry: async () => {
          setDshTools(retryTarget)
          return true
        },
      }

      const warningText = "沙箱插件 dsh-adapter 已禁用（DSH_HOME_BUSY），当前使用原生工具"
      wb.pushDiagnostic("warning", warningText, {
        id: "dsh-tools-status",
        autoDismiss: false,
        onRetry: createDshToolsDiagnosticRetry(runtime),
        source: "dsh-adapter",
      })

      const item = () => wb.diagnostics.find((entry) => entry.id === "dsh-tools-status")
      expect(item()?.text).toBe(warningText)

      // Server healthcheck returns true, but dshTools stays degraded -> alert must remain visible.
      const resolvedWhileDegraded = await executeDiagnosticRetry(item()!, wb.removeDiagnostic)
      expect(resolvedWhileDegraded).toBe(false)
      expect(item()?.text).toBe(warningText)

      // Once a subsequent retry recovers dshTools to ready -> alert clears immediately.
      retryTarget = "ready"
      const resolvedWhenReady = await executeDiagnosticRetry(item()!, wb.removeDiagnostic)
      expect(resolvedWhenReady).toBe(true)
      expect(item()).toBeUndefined()
    } finally {
      dispose()
    }
  })

  test("buildDshReleaseNoticeDiagnostic carries bundled guide viewer action, agent copy payload, on-demand prepare hook, and dismiss callback without orchestration buttons", async () => {
    let dismissed = false
    let openedGuide = false
    let preparedGuideFile = false
    const entry = buildDshReleaseNoticeDiagnostic(
      {
        id: "ellamaka-desktop::dsh@0.3.0-rc.1::gen@6",
        product: "ellamaka-desktop",
        releaseVersion: "2.0.9",
        dshVersion: "0.3.0-rc.1",
        homeGeneration: 6,
        guideCommand: "ellamaka dsh migration guide",
        guidePath: "/tmp/ellamaka/dsh-0.2.2-rc.3-to-0.3.0-rc.1.md",
        guideMarkdown: "# Bundled DSH Guide",
        summary: "summary",
        agentPrompt: "migrate per bundled guide",
      },
      (key, params) => `${key}:${params?.releaseVersion ?? ""}:${params?.dshVersion ?? ""}:${params?.generation ?? ""}`,
      () => {
        dismissed = true
      },
      () => {
        openedGuide = true
      },
      async () => {
        preparedGuideFile = true
      },
    )
    expect(entry.id).toBe("dsh-release-notice")
    expect(entry.autoDismiss).toBe(false)
    expect(entry.text).toBe("workbench.dsh.notice.text:2.0.9:0.3.0-rc.1:6")
    expect(entry.link.url).toBeUndefined()
    entry.link.onClick?.()
    expect(openedGuide).toBe(true)
    expect(entry.copyAction.text).toBe("migrate per bundled guide")
    expect(preparedGuideFile).toBe(false)
    await entry.copyAction.prepare?.()
    expect(preparedGuideFile).toBe(true)
    entry.onDismiss()
    expect(dismissed).toBe(true)
  })

  test("persists dismissed release notice across simulated reload even alongside StatusBar diagnostic cleanup effects", () => {
    const noticeId = "ellamaka-cli::dsh@0.3.0-rc.1::gen@6"
    const storageTarget = Persist.global("dsh-release-notice.v1")
    const storageKey = `${storageTarget.storage}:${storageTarget.key}`
    const previous = localStorage.getItem(storageKey)
    removePersisted(storageTarget)

    const mountCycle = (action: "remove" | "clearAll" | "none") => {
      let wb!: ReturnType<typeof initWorkbenchState>
      const dispose = createRoot((dis) => {
        wb = initWorkbenchState()
        const [noticeSeen, setNoticeSeen] = makePersisted(createStore<{ seen: Record<string, true> }>({ seen: {} }), {
          name: storageTarget.key,
          storage: PersistTesting.localStorageWithPrefix(storageTarget.storage!),
        })
        // Mirror StatusBar's healthy cleanup effects that previously triggered recursive updates.
        createEffect(() => {
          wb.removeDiagnostic("runtime-connection-status")
          wb.removeDiagnostic("dsh-tools-status")
        })
        createEffect(() => {
          if (noticeSeen.seen[noticeId]) return
          wb.pushDiagnostic("info", "DSH upgraded", {
            id: "dsh-release-notice",
            autoDismiss: false,
            onDismiss: () => setNoticeSeen("seen", noticeId, true),
          })
        })
        return dis
      })

      try {
        const shownBeforeDismiss = wb.diagnostics.some((item) => item.id === "dsh-release-notice")
        if (action === "remove") wb.removeDiagnostic("dsh-release-notice")
        if (action === "clearAll") wb.clearAllDiagnostics()
        return { shownBeforeDismiss, remaining: wb.diagnostics.length }
      } finally {
        dispose()
      }
    }

    try {
      // Dismiss via clearAll -> must write localStorage and stay hidden after reload.
      expect(mountCycle("clearAll")).toEqual({ shownBeforeDismiss: true, remaining: 0 })
      expect(JSON.parse(localStorage.getItem(storageKey) ?? "{}")).toEqual({ seen: { [noticeId]: true } })
      expect(mountCycle("none")).toEqual({ shownBeforeDismiss: false, remaining: 0 })

      // Reset and dismiss via single-item close -> must also write localStorage and stay hidden after reload.
      removePersisted(storageTarget)
      expect(mountCycle("remove")).toEqual({ shownBeforeDismiss: true, remaining: 0 })
      expect(JSON.parse(localStorage.getItem(storageKey) ?? "{}")).toEqual({ seen: { [noticeId]: true } })
      expect(mountCycle("none")).toEqual({ shownBeforeDismiss: false, remaining: 0 })
    } finally {
      removePersisted(storageTarget)
      if (previous !== null) localStorage.setItem(storageKey, previous)
    }
  })
})
