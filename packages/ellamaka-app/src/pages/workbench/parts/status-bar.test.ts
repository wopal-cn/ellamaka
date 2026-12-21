import { describe, expect, test } from "bun:test"
import { createRoot } from "solid-js"
import { initWorkbenchState } from "../view-store"
import { buildDshReleaseNoticeDiagnostic, createDshNoticeDismissController } from "./status-bar"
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

describe("diagnostics retry and DSH release notice", () => {
  test("executeDiagnosticRetry removes a diagnostic only when onRetry resolves true", async () => {
    let dispose!: () => void
    const wb = createRoot((d) => {
      dispose = d
      return initWorkbenchState()
    })

    try {
      let shouldResolve = false
      const warningText = "连接已断开"
      wb.pushDiagnostic("error", warningText, {
        id: "runtime-connection-status",
        autoDismiss: false,
        onRetry: async () => shouldResolve,
        source: "Connection",
      })

      const item = () => wb.diagnostics.find((entry) => entry.id === "runtime-connection-status")
      expect(item()?.text).toBe(warningText)

      const unresolved = await executeDiagnosticRetry(item()!, wb.removeDiagnostic)
      expect(unresolved).toBe(false)
      expect(item()?.text).toBe(warningText)

      shouldResolve = true
      const resolved = await executeDiagnosticRetry(item()!, wb.removeDiagnostic)
      expect(resolved).toBe(true)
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
        id: "dsh@0.3.0-rc.1::gen@6",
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

  test("createDshNoticeDismissController confirms persistence before marking dismissed, recovers on failure, and skips silent removal", async () => {
    let calls = 0
    let dismissed = false
    let errors = 0
    let suppressed = true
    let mode: "reject" | "error-response" | "ok" = "reject"

    const controller = createDshNoticeDismissController({
      dismiss: async () => {
        calls += 1
        if (mode === "reject") throw new Error("network offline")
        if (mode === "error-response") return { error: { code: "EACCES" }, response: { ok: false } }
        return { data: { id: "dsh@0.3.0-rc.1::gen@6", dismissed: true }, response: { ok: true } }
      },
      isDismissed: () => dismissed,
      markDismissed: () => {
        dismissed = true
      },
      onError: () => {
        errors += 1
      },
      isSuppressed: () => suppressed,
    })

    // Silent programmatic removal must not call POST or mark dismissed.
    expect(await controller()).toBe(false)
    expect(calls).toBe(0)
    expect(dismissed).toBe(false)
    expect(errors).toBe(0)

    // Network rejection must not mark dismissed and must trigger recovery.
    suppressed = false
    expect(await controller()).toBe(false)
    expect(calls).toBe(1)
    expect(dismissed).toBe(false)
    expect(errors).toBe(1)

    // Non-throwing HTTP error response must also recover instead of suppressing.
    mode = "error-response"
    expect(await controller()).toBe(false)
    expect(calls).toBe(2)
    expect(dismissed).toBe(false)
    expect(errors).toBe(2)

    // Retry succeeds and marks dismissed; subsequent calls become no-ops.
    mode = "ok"
    expect(await controller()).toBe(true)
    expect(calls).toBe(3)
    expect(dismissed).toBe(true)
    expect(errors).toBe(2)

    expect(await controller()).toBe(false)
    expect(calls).toBe(3)
  })
})
