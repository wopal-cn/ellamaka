import { expect, type Page } from "@playwright/test"
import { test } from "../utils/test"
import { mockOpenCodeServer } from "../utils/mock-server"

test.use({ actionTimeout: 10_000 })

const space = { path: "/fixtures/reliability-space", name: "Reliability space", type: "space" }
const directory = space.path + "/project"
const model = { providerID: "test", modelID: "neon" }

function makeUser(id: string, sessionID: string, text: string, created: number) {
  return {
    info: { id, sessionID, role: "user", time: { created }, agent: "build", model },
    parts: [{ id: `prt_${id}`, messageID: id, sessionID, type: "text", text }],
  }
}

function makeAssistant(
  id: string,
  sessionID: string,
  parentID: string,
  text: string,
  created: number,
  completed?: number,
) {
  return {
    info: {
      id,
      sessionID,
      role: "assistant",
      parentID,
      providerID: model.providerID,
      modelID: model.modelID,
      mode: "build",
      agent: "build",
      path: { cwd: directory, root: directory },
      cost: 0,
      tokens: { input: 10, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
      time: completed !== undefined ? { created, completed } : { created },
    },
    parts: [{ id: `prt_${id}`, messageID: id, sessionID, type: "text", text }],
  }
}

function seedWorkbench(page: Page, sessionID: string) {
  return page.addInitScript(
    ({ space, sessionID, directory }) => {
      if (localStorage.getItem("workbench")) return
      localStorage.setItem(
        "workbench",
        JSON.stringify({
          schemaVersion: 2,
          tabs: [
            { id: "General", name: "General", path: "", type: "general" },
            { id: "space-1", ...space },
          ],
          activeTabPath: space.path,
          display: { showTitlebar: true, showStatusbar: true, showSpaceRail: true, showFileViewer: false },
          spaces: {
            [space.path]: {
              activePanelID: "panel-0",
              panels: [
                {
                  id: "panel-0",
                  directory,
                  slotState: "bound",
                  boundSessionId: sessionID,
                  mode: "chat",
                  viewMode: "chat",
                  width: 1,
                },
              ],
            },
          },
        }),
      )
    },
    { space, sessionID, directory },
  )
}

test.describe("Workbench chat reliability (V02/V03/T04/T05/T08)", () => {
  test("status popover stays open, preserves selected tab and inner focus across live updates, and closes on Escape", async ({
    page,
  }) => {
    const sessionID = "ses_popover"
    const baseSession = {
      id: sessionID,
      title: "Popover Session",
      directory,
      projectID: "proj_rel",
      slug: "popover",
      version: "dev",
      time: { created: 1, updated: 1 },
    }
    const eventQueue: unknown[] = []
    let healthyState = true
    let assistantText = "Working on step 1..."
    let globalSsePolls = 0

    await mockOpenCodeServer(page, {
      directory,
      project: { id: "proj_rel", worktree: directory, time: { created: 1 }, sandboxes: [] },
      provider: {
        all: [
          {
            id: model.providerID,
            name: "Fixture provider",
            models: { neon: { id: "neon", name: "Neon", limit: { context: 200000 }, variants: { low: {} } } },
          },
        ],
        connected: [model.providerID],
        default: { test: model.modelID },
      },
      sessions: [baseSession],
      spaces: [space],
      events: () => [],
      pageMessages: (id) => {
        if (id !== sessionID) return { items: [] }
        return {
          items: [
            makeUser("msg_u_001", sessionID, "Run a long task", 1),
            makeAssistant("msg_a_001", sessionID, "msg_u_001", assistantText, 2),
          ],
        }
      },
    })

    // Serve /global/event separately with CORS headers and advance assistantText
    // only after a delta batch is delivered so SSE reconnect resync never rewinds it.
    await page.route(
      (url) => url.pathname === "/global/event" || url.pathname === "/event",
      (route) => {
        const url = new URL(route.request().url())
        const headers = { "access-control-allow-origin": "*", "cache-control": "no-cache" }
        if (url.pathname === "/event") {
          return route.fulfill({ status: 200, contentType: "text/event-stream", headers, body: ": ok\n\n" })
        }
        globalSsePolls += 1
        const batch = eventQueue.splice(0)
        for (const item of batch) {
          const payload = (item as { payload?: { type?: string; properties?: { messageID?: string; delta?: string } } })
            .payload
          if (
            payload?.type === "message.part.delta" &&
            payload.properties?.messageID === "msg_a_001" &&
            typeof payload.properties.delta === "string"
          ) {
            assistantText += payload.properties.delta
          }
        }
        return route.fulfill({
          status: 200,
          contentType: "text/event-stream",
          headers,
          body: batch.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") || ": ok\n\n",
        })
      },
    )

    // Return live MCP entries and toggling health so popover updates in place
    await page.route(
      (url) => url.pathname === "/mcp",
      (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          headers: { "access-control-allow-origin": "*" },
          body: JSON.stringify({ alpha: { status: "connected" } }),
        }),
    )
    await page.route(
      (url) => url.pathname === "/global/health",
      (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          headers: { "access-control-allow-origin": "*" },
          body: JSON.stringify({ healthy: healthyState, version: "1.0.0" }),
        }),
    )

    await seedWorkbench(page, sessionID)
    await page.goto("/workbench")

    await expect(page.locator("[data-component='chat-timeline']")).toContainText("Working on step 1...")
    await expect.poll(() => globalSsePolls).toBeGreaterThan(0)

    const trigger = page.locator("footer button[data-slot='popover-trigger']").last()
    await expect(trigger).toBeVisible()
    await trigger.click()

    const popover = page.locator("[data-component='popover-content']")
    await expect(popover).toBeVisible()

    const mcpTab = popover.locator("[data-slot='tabs-trigger'][data-value='mcp']")
    await expect(mcpTab).toBeVisible()
    await mcpTab.click()
    await expect(popover.locator("[data-component='tabs']")).toHaveAttribute("data-active", "mcp")

    const innerButton = popover.locator("[data-slot='tabs-content'] button").first()
    await expect(innerButton).toBeVisible()
    await innerButton.focus()
    await expect(innerButton).toBeFocused()

    // Emit sibling session creation, streaming part delta, and health flip while open
    healthyState = false
    eventQueue.push(
      {
        directory,
        payload: {
          type: "session.created",
          properties: {
            info: {
              id: "ses_sibling",
              title: "Sibling Session",
              directory,
              projectID: "proj_rel",
              slug: "sibling",
              version: "dev",
              time: { created: 10, updated: 10 },
            },
          },
        },
      },
      {
        directory,
        payload: {
          type: "message.part.delta",
          properties: {
            sessionID,
            messageID: "msg_a_001",
            partID: "prt_msg_a_001",
            field: "text",
            delta: " more output",
          },
        },
      },
    )

    // Wait for live streaming delta to actually arrive in the chat DOM
    await expect(page.locator("[data-component='chat-timeline']")).toContainText("more output")

    // Popover must remain open, on the MCP tab, with focus preserved on the exact button
    await expect(popover).toBeVisible()
    await expect(popover.locator("[data-component='tabs']")).toHaveAttribute("data-active", "mcp")
    await expect(innerButton).toBeFocused()

    // Normal Escape close still works
    await page.keyboard.press("Escape")
    await expect(popover).toBeHidden()
  })

  test("unequal-height completed live-tail prefix migrates into Virtua leaving <= 2 direct rows and <= 2px anchor drift", async ({
    page,
  }) => {
    const sessionID = "ses_long"
    const baseSession = {
      id: sessionID,
      title: "Long Streaming Session",
      directory,
      projectID: "proj_rel",
      slug: "long",
      version: "dev",
      time: { created: 1, updated: 1 },
    }
    const eventQueue: unknown[] = [
      {
        directory,
        payload: { type: "session.status", properties: { sessionID, status: { type: "busy" } } },
      },
    ]

    // Build 40 historical turns + 1 running turn with 40 unequal-height completed
    // assistant messages + 1 running assistant message.
    const items: unknown[] = []
    for (let i = 0; i < 40; i++) {
      const uid = `msg_u_${String(i).padStart(3, "0")}`
      const aid = `msg_a_${String(i).padStart(3, "0")}`
      const lines = (i % 3) * 4 + 2
      items.push(makeUser(uid, sessionID, `History prompt ${i}`, i * 2 + 1))
      items.push(
        makeAssistant(
          aid,
          sessionID,
          uid,
          Array.from({ length: lines }, (_, k) => `History ${i} line ${k + 1}`).join("\n\n"),
          i * 2 + 2,
          i * 2 + 2,
        ),
      )
    }

    const liveTurnID = "msg_u_900"
    items.push(makeUser(liveTurnID, sessionID, "Execute long multi-step workflow", 900))
    for (let i = 0; i < 40; i++) {
      const aid = `msg_la_${String(i).padStart(3, "0")}`
      const lines = i % 3 === 0 ? 1 : i % 3 === 1 ? 4 : 8
      items.push(
        makeAssistant(
          aid,
          sessionID,
          liveTurnID,
          Array.from({ length: lines }, (_, k) => `Live step ${i} paragraph ${k + 1}: unequal height payload`).join(
            "\n\n",
          ),
          901 + i,
          901 + i,
        ),
      )
    }
    items.push(
      makeAssistant(
        "msg_la_run",
        sessionID,
        liveTurnID,
        [
          "Currently streaming tail step...",
          ...Array.from({ length: 16 }, (_, k) => `Streaming tail output line ${k + 1}: fills viewport while running.`),
        ].join("\n\n"),
        999,
      ),
    )

    await mockOpenCodeServer(page, {
      directory,
      project: { id: "proj_rel", worktree: directory, time: { created: 1 }, sandboxes: [] },
      provider: {
        all: [
          {
            id: model.providerID,
            name: "Fixture provider",
            models: { neon: { id: "neon", name: "Neon", limit: { context: 200000 }, variants: { low: {} } } },
          },
        ],
        connected: [model.providerID],
        default: { test: model.modelID },
      },
      sessions: [baseSession],
      spaces: [space],
      events: () => eventQueue.splice(0),
      pageMessages: (id) => (id === sessionID ? { items } : { items: [] }),
    })

    await seedWorkbench(page, sessionID)
    await page.goto("/workbench")

    const scroller = page.locator("[data-component='chat-scroller']")
    await expect(scroller).toBeVisible()
    await expect(page.locator("[data-component='chat-live-tail']")).toContainText("Currently streaming tail step")

    // Move to bottom so completed off-screen live-tail rows migrate into Virtua
    await scroller.evaluate((el) => {
      el.scrollTop = el.scrollHeight
      el.dispatchEvent(new Event("scroll"))
    })

    await expect
      .poll(async () => page.locator("[data-component='chat-live-tail'] [data-row-key]").count(), { timeout: 10_000 })
      .toBeLessThanOrEqual(2)

    const bottomStats = await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>("[data-component='chat-scroller']")!
      const virtualMounted = document.querySelectorAll("[data-component='chat-virtual-history'] [data-row-key]").length
      const directMounted = document.querySelectorAll("[data-component='chat-live-tail'] [data-row-key]").length
      const keys = Array.from(document.querySelectorAll<HTMLElement>("[data-row-key]")).map((n) => n.dataset.rowKey)
      return {
        bottomGap: Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop),
        virtualMounted,
        directMounted,
        hasDuplicates: new Set(keys).size !== keys.length,
      }
    })
    expect(bottomStats.directMounted).toBeLessThanOrEqual(2)
    expect(bottomStats.virtualMounted).toBeLessThan(60)
    expect(bottomStats.hasDuplicates).toBe(false)
    expect(bottomStats.bottomGap).toBeLessThanOrEqual(2)

    // Protect msg_la_run in direct with an active non-collapsed text selection
    const selectedOk = await page.evaluate(() => {
      const target = document.querySelector<HTMLElement>(
        "[data-component='chat-live-tail'] [data-row-key^='assistant:msg_la_run:'] p",
      )
      if (!target || !target.firstChild) return false
      const range = document.createRange()
      range.setStart(target.firstChild, 0)
      range.setEnd(target.firstChild, Math.min(10, target.textContent?.length ?? 0))
      const selection = window.getSelection()!
      selection.removeAllRanges()
      selection.addRange(range)
      return !selection.isCollapsed
    })
    expect(selectedOk).toBe(true)

    // Complete msg_la_run and push unequal-height completed steps + anchor + tall running tail
    const makeParagraphs = (prefix: string, count: number) =>
      Array.from({ length: count }, (_, k) => `${prefix} paragraph ${k + 1}: unequal height payload`).join("\n\n")

    const completedRun = makeAssistant(
      "msg_la_run",
      sessionID,
      liveTurnID,
      [
        "Currently streaming tail step...",
        ...Array.from({ length: 16 }, (_, k) => `Streaming tail output line ${k + 1}: fills viewport while running.`),
      ].join("\n\n"),
      999,
      1000,
    )
    const msgM1 = makeAssistant("msg_la_m1", sessionID, liveTurnID, makeParagraphs("Migrate M1", 6), 1001, 1002)
    const msgM2 = makeAssistant("msg_la_m2", sessionID, liveTurnID, makeParagraphs("Migrate M2", 10), 1003, 1004)
    const msgAnchor = makeAssistant("msg_la_anchor", sessionID, liveTurnID, makeParagraphs("Anchor row", 8), 1005, 1006)
    const msgTail = makeAssistant("msg_la_tail", sessionID, liveTurnID, makeParagraphs("Running tail", 16), 1007)

    // Keep mock server's pageMessages source in sync so SSE reconnect resync never rewinds history
    const runIdx = items.findIndex((item) => (item as { info?: { id?: string } }).info?.id === "msg_la_run")
    if (runIdx >= 0) items[runIdx] = completedRun
    items.push(msgM1, msgM2, msgAnchor, msgTail)

    eventQueue.push(
      { directory, payload: { type: "message.updated", properties: { info: completedRun.info } } },
      { directory, payload: { type: "message.updated", properties: { info: msgM1.info } } },
      { directory, payload: { type: "message.part.updated", properties: { part: msgM1.parts[0] } } },
      { directory, payload: { type: "message.updated", properties: { info: msgM2.info } } },
      { directory, payload: { type: "message.part.updated", properties: { part: msgM2.parts[0] } } },
      { directory, payload: { type: "message.updated", properties: { info: msgAnchor.info } } },
      { directory, payload: { type: "message.part.updated", properties: { part: msgAnchor.parts[0] } } },
      { directory, payload: { type: "message.updated", properties: { info: msgTail.info } } },
      { directory, payload: { type: "message.part.updated", properties: { part: msgTail.parts[0] } } },
    )

    await expect(page.locator("[data-component='chat-live-tail']")).toContainText("Running tail paragraph 16")

    // msg_la_run must stay protected inside direct while selected
    const protectedCheck = await page.evaluate(() => {
      const directKeys = Array.from(
        document.querySelectorAll<HTMLElement>("[data-component='chat-live-tail'] [data-row-key]"),
      ).map((n) => n.dataset.rowKey)
      return {
        directCount: directKeys.length,
        hasProtected: directKeys.some((k) => k?.startsWith("assistant:msg_la_run:")),
      }
    })
    expect(protectedCheck.hasProtected).toBe(true)
    expect(protectedCheck.directCount).toBeGreaterThanOrEqual(5)

    // Scroll so msg_la_run / m1 / m2 are strictly ABOVE the viewport, msg_la_anchor is visible,
    // and msg_la_tail extends BELOW the viewport (not at bottom).
    const beforeState = await page.evaluate(async () => {
      const el = document.querySelector<HTMLElement>("[data-component='chat-scroller']")!
      const anchor = document.querySelector<HTMLElement>(
        "[data-component='chat-live-tail'] [data-row-key^='assistant:msg_la_anchor:']",
      )!
      const anchorKey = anchor.dataset.rowKey!
      // Pause bottom-following via a real upward wheel gesture before scrolling
      el.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, bubbles: true }))
      // Position anchor top flush with viewport top so m2 is strictly above viewport
      const delta = anchor.getBoundingClientRect().top - el.getBoundingClientRect().top
      el.scrollTop += delta
      el.dispatchEvent(new Event("scroll"))
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))

      const vp = el.getBoundingClientRect()
      const m2 = document.querySelector<HTMLElement>(
        "[data-component='chat-live-tail'] [data-row-key^='assistant:msg_la_m2:']",
      )
      const directCount = document.querySelectorAll("[data-component='chat-live-tail'] [data-row-key]").length
      return {
        anchorKey,
        beforeTop: anchor.getBoundingClientRect().top,
        beforeScrollTop: el.scrollTop,
        m2BelowViewportTop: m2 ? m2.getBoundingClientRect().bottom - vp.top : 999,
        bottomGap: el.scrollHeight - el.clientHeight - el.scrollTop,
        directCount,
        hasProtected: !!document.querySelector(
          "[data-component='chat-live-tail'] [data-row-key^='assistant:msg_la_run:']",
        ),
      }
    })
    expect(beforeState.hasProtected).toBe(true)
    expect(beforeState.m2BelowViewportTop).toBeLessThanOrEqual(1)
    expect(beforeState.bottomGap).toBeGreaterThan(50)

    // Move selection into the surviving suffix (msg_la_anchor) so msg_la_run/m1/m2 become
    // eligible to migrate while verifying surviving row DOM identity, suffix selection, and focus.
    const anchorHandle = await page.evaluateHandle(
      () =>
        document.querySelector<HTMLElement>(
          "[data-component='chat-live-tail'] [data-row-key^='assistant:msg_la_anchor:']",
        )!,
    )
    const tailHandle = await page.evaluateHandle(
      () =>
        document.querySelector<HTMLElement>(
          "[data-component='chat-live-tail'] [data-row-key^='assistant:msg_la_tail:']",
        )!,
    )

    // Move focus and selection into surviving suffix and observe first visible frame + settled frame right as prefix migrates
    const drift = await page.evaluate(
      async ({ anchorKey, beforeTop, beforeDirectCount, anchorEl, tailEl }) => {
        // Focus the surviving suffix row BEFORE adding the range so focus() does not clear selection.
        anchorEl.tabIndex = -1
        anchorEl.focus()
        const focusBeforeOk = document.activeElement === anchorEl

        const suffixParagraph = anchorEl.querySelector("p")
        const selection = window.getSelection()!
        selection.removeAllRanges()
        const expectedSelectionText = suffixParagraph?.textContent?.slice(0, 12) ?? ""
        if (suffixParagraph?.firstChild && expectedSelectionText.length > 0) {
          const range = document.createRange()
          range.setStart(suffixParagraph.firstChild, 0)
          range.setEnd(suffixParagraph.firstChild, expectedSelectionText.length)
          selection.addRange(range)
        }
        document.dispatchEvent(new Event("selectionchange"))

        // Sample first visible paint frame right after migration runs
        const result = await new Promise<{
          firstFrameDelta: number
          settledDelta: number
          afterDirectCount: number
          afterBottomGap: number
          hasDuplicates: boolean
          sameAnchorNode: boolean
          sameTailNode: boolean
          focusBeforeOk: boolean
          sameFocusNode: boolean
          suffixSelectionText: string
          expectedSelectionText: string
        }>((resolve) => {
          const waitMigration = (tries: number) => {
            requestAnimationFrame(() => {
              const count = document.querySelectorAll("[data-component='chat-live-tail'] [data-row-key]").length
              if (count <= beforeDirectCount - 3 || tries >= 20) {
                const el = document.querySelector<HTMLElement>("[data-component='chat-scroller']")!
                const node1 = document.querySelector<HTMLElement>(`[data-row-key="${anchorKey}"]`)
                const firstFrameDelta = node1 ? Math.abs(node1.getBoundingClientRect().top - beforeTop) : -1
                requestAnimationFrame(() =>
                  requestAnimationFrame(() => {
                    const node2 = document.querySelector<HTMLElement>(`[data-row-key="${anchorKey}"]`)
                    const tailNode2 = document.querySelector<HTMLElement>(
                      "[data-component='chat-live-tail'] [data-row-key^='assistant:msg_la_tail:']",
                    )
                    const settledDelta = node2 ? Math.abs(node2.getBoundingClientRect().top - beforeTop) : -1
                    const keys = Array.from(document.querySelectorAll<HTMLElement>("[data-row-key]")).map(
                      (n) => n.dataset.rowKey,
                    )
                    const currentSelection = window.getSelection()
                    resolve({
                      firstFrameDelta,
                      settledDelta,
                      afterDirectCount: count,
                      afterBottomGap: el.scrollHeight - el.clientHeight - el.scrollTop,
                      hasDuplicates: new Set(keys).size !== keys.length,
                      sameAnchorNode: node2 === anchorEl,
                      sameTailNode: tailNode2 === tailEl,
                      focusBeforeOk,
                      sameFocusNode: document.activeElement === anchorEl,
                      suffixSelectionText: currentSelection?.toString() ?? "",
                      expectedSelectionText,
                    })
                  }),
                )
                return
              }
              waitMigration(tries + 1)
            })
          }
          waitMigration(0)
        })
        return result
      },
      {
        anchorKey: beforeState.anchorKey,
        beforeTop: beforeState.beforeTop,
        beforeDirectCount: beforeState.directCount,
        anchorEl: anchorHandle,
        tailEl: tailHandle,
      },
    )

    expect(drift.afterDirectCount).toBeLessThanOrEqual(beforeState.directCount - 3)
    expect(drift.afterBottomGap).toBeGreaterThan(50)
    expect(drift.hasDuplicates).toBe(false)
    expect(drift.firstFrameDelta).toBeGreaterThanOrEqual(0)
    expect(drift.firstFrameDelta).toBeLessThanOrEqual(2)
    expect(drift.settledDelta).toBeGreaterThanOrEqual(0)
    expect(drift.settledDelta).toBeLessThanOrEqual(2)
    expect(drift.sameAnchorNode).toBe(true)
    expect(drift.sameTailNode).toBe(true)
    expect(drift.focusBeforeOk).toBe(true)
    expect(drift.sameFocusNode).toBe(true)
    expect(drift.expectedSelectionText.length).toBeGreaterThan(0)
    expect(drift.suffixSelectionText).toBe(drift.expectedSelectionText)

    // Scroll back up incrementally from current position so Virtua reliably mounts
    // both migrated M2 and M1 regardless of exact pixel height estimates.
    const foundMigrated = await scroller.evaluate(async (el) => {
      let sawM2 = false
      let sawM1 = false
      for (let step = 0; step < 20 && !(sawM2 && sawM1); step++) {
        el.scrollTop = Math.max(0, el.scrollTop - 180)
        el.dispatchEvent(new Event("scroll"))
        await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
        const m2 = el.querySelector("[data-component='chat-virtual-history'] [data-row-key^='assistant:msg_la_m2:']")
        const m1 = el.querySelector("[data-component='chat-virtual-history'] [data-row-key^='assistant:msg_la_m1:']")
        if (m2?.textContent?.includes("Migrate M2 paragraph 10")) sawM2 = true
        if (m1?.textContent?.includes("Migrate M1 paragraph 6")) sawM1 = true
      }
      return { sawM2, sawM1 }
    })
    expect(foundMigrated.sawM2).toBe(true)
    expect(foundMigrated.sawM1).toBe(true)
  })

  test("Stop button aborts a busy session, Escape stop preserves typed draft, and subsequent submit sends cleanly (V04)", async ({
    page,
  }) => {
    const sessionID = "ses_stop"
    const baseSession = {
      id: sessionID,
      title: "Stop Control Session",
      directory,
      projectID: "proj_rel",
      slug: "stop",
      version: "dev",
      time: { created: 1, updated: 1 },
    }
    const items = [
      makeUser("msg_u_stop", sessionID, "Start long running task", 1),
      makeAssistant("msg_a_stop", sessionID, "msg_u_stop", "Working on step 1...", 2),
    ]
    let sessionStatus: "busy" | "idle" = "busy"
    const eventQueue: unknown[] = []

    const abortCalls: string[] = []
    const promptCalls: Array<{ path: string; body: string }> = []

    await mockOpenCodeServer(page, {
      directory,
      project: { id: "proj_rel", worktree: directory, time: { created: 1 }, sandboxes: [] },
      provider: {
        all: [
          {
            id: model.providerID,
            name: "Fixture provider",
            models: { neon: { id: "neon", name: "Neon", limit: { context: 200000 }, variants: { low: {} } } },
          },
        ],
        connected: [model.providerID],
        default: { test: model.modelID },
      },
      sessions: [baseSession],
      spaces: [space],
      events: () => eventQueue.splice(0),
      pageMessages: (id) => (id === sessionID ? { items } : { items: [] }),
    })

    await page.route("**/*", async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      const cors = { "access-control-allow-origin": "*" }
      if (url.pathname === "/session/status") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          headers: cors,
          body: JSON.stringify(sessionStatus === "busy" ? { [sessionID]: { type: "busy" } } : {}),
        })
        return
      }
      if (url.pathname === "/global/session/status") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          headers: cors,
          body: JSON.stringify(sessionStatus === "busy" ? [{ sessionID, directory, status: { type: "busy" } }] : []),
        })
        return
      }
      if (req.method() === "POST" && url.pathname === `/session/${sessionID}/abort`) {
        abortCalls.push(url.pathname)
        await route.fulfill({ status: 200, contentType: "application/json", headers: cors, body: "true" })
        return
      }
      if (
        req.method() === "POST" &&
        (url.pathname === `/session/${sessionID}/prompt_async` || url.pathname === `/session/${sessionID}/message`)
      ) {
        promptCalls.push({ path: url.pathname, body: req.postData() ?? "" })
        await route.fulfill({ status: 204, headers: cors, body: "" })
        return
      }
      await route.fallback()
    })

    await seedWorkbench(page, sessionID)
    await page.goto("/workbench")

    const submitButton = page.locator("[data-action='prompt-submit']")
    await expect(submitButton).toBeVisible()
    await expect(page.locator("[data-component='chat-live-tail']")).toContainText("Working on step 1...")

    // 1. Blank composer while busy shows Stop button; clicking sends exactly 1 abort and 0 prompt requests.
    await expect(submitButton).toHaveAttribute("aria-label", /stop|停止/i)
    await submitButton.click()
    await expect.poll(() => abortCalls.length, { timeout: 5_000 }).toBe(1)
    expect(promptCalls).toHaveLength(0)

    // 2. Type a draft while still busy and press Escape to abort -> draft stays preserved, abort count = 2.
    const editor = page.locator("[data-component='prompt-input'][contenteditable='true']")
    await editor.click()
    await page.keyboard.type("Draft after stop")
    await expect(editor).toContainText("Draft after stop")
    await page.keyboard.press("Escape")
    await expect.poll(() => abortCalls.length, { timeout: 5_000 }).toBe(2)
    expect(promptCalls).toHaveLength(0)
    await expect(editor).toContainText("Draft after stop")

    // 3. Session returns idle -> submitting the preserved draft sends exactly 1 prompt request.
    sessionStatus = "idle"
    eventQueue.push({
      directory,
      payload: { type: "session.status", properties: { sessionID, status: { type: "idle" } } },
    })
    await expect(submitButton).toHaveAttribute("aria-label", /send|发送/i, { timeout: 5_000 })
    await submitButton.click()
    await expect.poll(() => promptCalls.length, { timeout: 5_000 }).toBe(1)
    expect(promptCalls[0]?.body).toContain("Draft after stop")
    expect(abortCalls).toHaveLength(2)
  })

  test("virtualized timeline stays painted across pre-scrolled mount, TUI hide/show, and clamped resize without wheel scroll", async ({
    page,
  }) => {
    const sessionID = "ses_virtua_paint"
    const baseSession = {
      id: sessionID,
      title: "Virtua Paint Stability",
      directory,
      projectID: "proj_rel",
      slug: "virtua-paint",
      version: "dev",
      time: { created: 1, updated: 1 },
    }
    const buildHistoryItems = (turnCount: number) => {
      const items: Array<{ info: Record<string, unknown>; parts: Array<Record<string, unknown>> }> = []
      for (let i = 0; i < turnCount; i++) {
        const userID = `msg_u_vp_${String(i).padStart(2, "0")}`
        const assistantID = `msg_a_vp_${String(i).padStart(2, "0")}`
        const baseTime = 1 + i * 10
        items.push(makeUser(userID, sessionID, `History prompt step ${i}`, baseTime))
        items.push({
          info: {
            id: assistantID,
            sessionID,
            role: "assistant",
            parentID: userID,
            providerID: model.providerID,
            modelID: model.modelID,
            mode: "build",
            agent: "build",
            path: { cwd: directory, root: directory },
            cost: 0,
            tokens: { input: 20, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: baseTime + 1, completed: baseTime + 5 },
          },
          parts: [
            {
              id: `prt_a_vp_t_${String(i).padStart(2, "0")}`,
              messageID: assistantID,
              sessionID,
              type: "tool",
              callID: `call_vp_${i}`,
              tool: "bash",
              state: {
                status: "completed",
                input: { command: `echo step-${i}` },
                output: `output line 1 for step ${i}\noutput line 2 for step ${i}\noutput line 3 for step ${i}\n`,
                title: `Shell Check step ${String(i).padStart(2, "0")} workspace state`,
                metadata: { exit: 0 },
                time: { start: baseTime + 2, end: baseTime + 4 },
              },
            },
          ],
        })
      }
      return items
    }
    const historyItems = buildHistoryItems(16)
    let completed = false
    let sessionStatus: "busy" | "idle" = "busy"
    const eventQueue: unknown[] = []
    const makeItems = () => [
      ...historyItems,
      makeUser("msg_u_vp_tail", sessionID, "Summarize all workspace checks", 500),
      {
        info: {
          id: "msg_a_vp_tail",
          sessionID,
          role: "assistant",
          parentID: "msg_u_vp_tail",
          providerID: model.providerID,
          modelID: model.modelID,
          mode: "build",
          agent: "build",
          path: { cwd: directory, root: directory },
          cost: 0,
          tokens: { input: 100, output: 100, reasoning: 50, cache: { read: 0, write: 0 } },
          time: completed ? { created: 501, completed: 520 } : { created: 501 },
        },
        parts: [
          {
            id: "prt_a_vp_z_final",
            messageID: "msg_a_vp_tail",
            sessionID,
            type: "text",
            text: "All inspection steps finished cleanly.",
            time: { start: 502, end: 503 },
          },
        ],
      },
    ]

    await mockOpenCodeServer(page, {
      directory,
      project: { id: "proj_rel", worktree: directory, time: { created: 1 }, sandboxes: [] },
      provider: {
        all: [
          {
            id: model.providerID,
            name: "Fixture provider",
            models: { neon: { id: "neon", name: "Neon", limit: { context: 200000 }, variants: { low: {} } } },
          },
        ],
        connected: [model.providerID],
        default: { test: model.modelID },
      },
      sessions: [baseSession],
      spaces: [space],
      events: () => eventQueue.splice(0),
      pageMessages: (id) => (id === sessionID ? { items: makeItems() } : { items: [] }),
    })

    await page.route("**/*", async (route) => {
      const url = new URL(route.request().url())
      const cors = { "access-control-allow-origin": "*" }
      if (url.pathname === "/pty" && route.request().method() === "POST") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          headers: cors,
          body: JSON.stringify({
            id: "pty_vp_1",
            title: "TUI",
            command: "ellamaka",
            args: [],
            cwd: directory,
            status: "running",
            pid: 1,
          }),
        })
        return
      }
      if (url.pathname === "/session/status") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          headers: cors,
          body: JSON.stringify(sessionStatus === "busy" ? { [sessionID]: { type: "busy" } } : {}),
        })
        return
      }
      if (url.pathname === "/global/session/status") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          headers: cors,
          body: JSON.stringify(sessionStatus === "busy" ? [{ sessionID, directory, status: { type: "busy" } }] : []),
        })
        return
      }
      await route.fallback()
    })

    await seedWorkbench(page, sessionID)
    await page.goto("/workbench")

    const readViewportPaint = () =>
      page.evaluate(() => {
        const panel = document.querySelector<HTMLElement>("[data-component='panel']")
        const scroller = panel?.querySelector<HTMLElement>("[data-component='chat-scroller']")
        const vh = panel?.querySelector<HTMLElement>("[data-component='chat-virtual-history']")
        const virtInner = vh?.firstElementChild as HTMLElement | null
        const liveTail = panel?.querySelector<HTMLElement>("[data-component='chat-live-tail']")
        if (!scroller) return null
        const sRect = scroller.getBoundingClientRect()
        const isPaintedInViewport = (row: HTMLElement) => {
          const rect = row.getBoundingClientRect()
          const itemWrapper = row.closest<HTMLElement>("div[style*='position: absolute']")
          const hidden = itemWrapper ? getComputedStyle(itemWrapper).visibility === "hidden" : false
          return !hidden && rect.height > 0 && rect.bottom > sRect.top + 1 && rect.top < sRect.bottom - 1
        }
        const virtualRows = vh
          ? Array.from(vh.querySelectorAll<HTMLElement>("[data-row-key]")).filter(isPaintedInViewport)
          : []
        const liveTailRows = liveTail
          ? Array.from(liveTail.querySelectorAll<HTMLElement>("[data-row-key]")).filter(isPaintedInViewport)
          : []
        const firstVirtualRowKey =
          virtualRows
            .slice()
            .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0]
            ?.getAttribute("data-row-key") ?? null
        const viewArea = panel?.querySelector<HTMLElement>("div[style*='isolation']")
        return {
          scrollerVisible: scroller.getClientRects().length > 0 && scroller.clientHeight > 0,
          hasVirtualHistory: Boolean(vh),
          scrollTop: Math.round(scroller.scrollTop),
          scrollHeight: Math.round(scroller.scrollHeight),
          clientHeight: scroller.clientHeight,
          maxScrollTop: Math.max(0, Math.round(scroller.scrollHeight - scroller.clientHeight)),
          virtItems: virtInner?.children.length ?? 0,
          virtPointerEvents: virtInner ? getComputedStyle(virtInner).pointerEvents : null,
          liveTailChildren: liveTail?.children.length ?? 0,
          paintedVirtualRows: virtualRows.length,
          paintedLiveTailRows: liveTailRows.length,
          firstVirtualRowKey,
          panelTransform: viewArea ? getComputedStyle(viewArea).transform : null,
        }
      })

    const clickVisibleVirtualToolTrigger = (edge: "first" | "last") =>
      page.evaluate((which) => {
        const scroller = document.querySelector<HTMLElement>("[data-component='chat-scroller']")
        const vh = document.querySelector<HTMLElement>("[data-component='chat-virtual-history']")
        if (!scroller || !vh) return null
        const sRect = scroller.getBoundingClientRect()
        const triggers = Array.from(
          vh.querySelectorAll<HTMLButtonElement>("button[data-slot='chat-tool-trigger'][aria-expanded='false']"),
        ).filter((btn) => {
          const rect = btn.getBoundingClientRect()
          return rect.height > 0 && rect.top >= sRect.top + 1 && rect.bottom <= sRect.bottom - 1
        })
        const target = which === "last" ? triggers.at(-1) : triggers[0]
        if (!target) return null
        const rowKey = target.closest<HTMLElement>("[data-row-key]")?.getAttribute("data-row-key") ?? null
        const triggerId = target.textContent?.trim() ?? ""
        const beforeHeight = Math.round(scroller.scrollHeight)
        target.click()
        return { rowKey, triggerId, beforeHeight }
      }, edge)

    const readToolTriggerState = (triggerId: string) =>
      page.evaluate((label) => {
        const scroller = document.querySelector<HTMLElement>("[data-component='chat-scroller']")
        const vh = document.querySelector<HTMLElement>("[data-component='chat-virtual-history']")
        const match = vh
          ? Array.from(
              vh.querySelectorAll<HTMLButtonElement>("button[data-slot='chat-tool-trigger'][aria-expanded]"),
            ).find((btn) => (btn.textContent?.trim() ?? "") === label)
          : null
        return {
          expanded: match?.getAttribute("aria-expanded") ?? null,
          scrollHeight: scroller ? Math.round(scroller.scrollHeight) : 0,
        }
      }, triggerId)

    // 1. Busy turn auto-scrolls to the bottom of the tall live tail (triggering pre-scrolled Virtualizer mount for migrated prefix).
    await expect(page.locator("[data-component='chat-live-tail']")).toContainText(
      "All inspection steps finished cleanly.",
    )
    await expect.poll(async () => (await readViewportPaint())?.scrollTop ?? 0).toBeGreaterThan(500)
    const beforeComplete = await readViewportPaint()
    expect(beforeComplete?.scrollerVisible).toBe(true)
    expect(beforeComplete?.liveTailChildren).toBeGreaterThan(0)
    expect(beforeComplete?.paintedLiveTailRows).toBeGreaterThan(0)
    expect(beforeComplete?.panelTransform).toBe("none")

    // Verify nested UI primitives inside chat-timeline override content-visibility to visible.
    const nestedContentVisibility = await page.evaluate(() => {
      const timeline = document.querySelector<HTMLElement>("[data-component='chat-timeline']")
      if (!timeline) return null
      const probe = document.createElement("div")
      probe.setAttribute("data-component", "file")
      timeline.appendChild(probe)
      const value = getComputedStyle(probe).contentVisibility
      probe.remove()
      return value
    })
    expect(nestedContentVisibility).toBe("visible")

    // 2. Turn completes -> remaining rows migrate into Virtualizer while scroller is already scrolled > 500px.
    // Without wheel scroll, virtual history stays painted and interactive (pointer-events non-null and != none).
    completed = true
    sessionStatus = "idle"
    const completedAssistant = makeItems().at(-1)!.info
    eventQueue.push(
      { directory, payload: { type: "message.updated", properties: { info: completedAssistant } } },
      { directory, payload: { type: "session.status", properties: { sessionID, status: { type: "idle" } } } },
    )
    const expectVirtuaInteractive = async () => {
      const latest: { value: Awaited<ReturnType<typeof readViewportPaint>> } = { value: null }
      await expect
        .poll(
          async () => {
            latest.value = await readViewportPaint()
            return Boolean(
              latest.value &&
                latest.value.paintedVirtualRows > 0 &&
                latest.value.virtPointerEvents &&
                latest.value.virtPointerEvents !== "none",
            )
          },
          { timeout: 5_000 },
        )
        .toBe(true)
      const snapshot = latest.value
      expect(snapshot?.hasVirtualHistory).toBe(true)
      expect(snapshot?.paintedVirtualRows).toBeGreaterThan(0)
      expect(snapshot?.virtPointerEvents).toBeTruthy()
      expect(snapshot?.virtPointerEvents).not.toBe("none")
      return snapshot
    }

    await expect
      .poll(async () => (await readViewportPaint())?.liveTailChildren ?? 99, { timeout: 8_000 })
      .toBeLessThanOrEqual(2)
    await expect
      .poll(async () => (await readViewportPaint())?.hasVirtualHistory ?? false, { timeout: 8_000 })
      .toBe(true)
    await expect.poll(async () => (await readViewportPaint())?.virtItems ?? 0, { timeout: 8_000 }).toBeGreaterThan(0)
    const afterComplete = await expectVirtuaInteractive()
    expect(afterComplete?.scrollTop).toBeGreaterThan(500)

    // 3. Hide via TUI (display:none) -> verify actually hidden -> return to Chat -> stays painted without wheel scroll.
    await page.getByRole("button", { name: "TUI" }).click()
    await expect.poll(async () => (await readViewportPaint())?.scrollerVisible ?? true, { timeout: 5_000 }).toBe(false)
    await page.getByRole("button", { name: "Chat" }).click()
    await expect.poll(async () => (await readViewportPaint())?.scrollerVisible ?? false, { timeout: 5_000 }).toBe(true)
    await expectVirtuaInteractive()

    // 4. Jump to clamped bottom -> verify actual bottom -> expand visible virtual tool trigger without auto-scroll -> stays painted.
    await page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>("[data-component='chat-scroller']")
      if (scroller) scroller.scrollTop = scroller.scrollHeight
    })
    await expect
      .poll(
        async () => {
          const state = await readViewportPaint()
          if (!state || state.maxScrollTop <= 0) return Number.POSITIVE_INFINITY
          return Math.abs(state.scrollTop - state.maxScrollTop)
        },
        { timeout: 5_000 },
      )
      .toBeLessThanOrEqual(2)
    await expectVirtuaInteractive()
    const bottomTrigger = await clickVisibleVirtualToolTrigger("last")
    expect(bottomTrigger).not.toBeNull()
    await expect
      .poll(async () => (await readToolTriggerState(bottomTrigger!.triggerId)).expanded, { timeout: 5_000 })
      .toBe("true")
    await expect
      .poll(async () => (await readToolTriggerState(bottomTrigger!.triggerId)).scrollHeight, { timeout: 5_000 })
      .toBeGreaterThan(bottomTrigger!.beforeHeight)
    const afterClampedResize = await expectVirtuaInteractive()
    const bottomFirstRowKey = afterClampedResize?.firstVirtualRowKey
    expect(bottomFirstRowKey).toBeTruthy()

    // 5. Jump to clamped top (scrollTop = 0) -> verify actual top and repainted row key -> expand visible virtual tool trigger -> stays painted.
    await page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>("[data-component='chat-scroller']")
      if (scroller) scroller.scrollTop = 0
    })
    await expect
      .poll(async () => (await readViewportPaint())?.scrollTop ?? 99, { timeout: 5_000 })
      .toBeLessThanOrEqual(1)
    await expect
      .poll(
        async () => {
          const state = await readViewportPaint()
          return Boolean(
            state &&
              state.paintedVirtualRows > 0 &&
              state.firstVirtualRowKey &&
              state.firstVirtualRowKey !== bottomFirstRowKey,
          )
        },
        { timeout: 5_000 },
      )
      .toBe(true)
    await expectVirtuaInteractive()
    const topTrigger = await clickVisibleVirtualToolTrigger("first")
    expect(topTrigger).not.toBeNull()
    expect(topTrigger?.triggerId).toBeTruthy()
    await expect
      .poll(async () => (await readToolTriggerState(topTrigger!.triggerId)).expanded, { timeout: 5_000 })
      .toBe("true")
    await expect
      .poll(async () => (await readToolTriggerState(topTrigger!.triggerId)).scrollHeight, { timeout: 5_000 })
      .toBeGreaterThan(topTrigger!.beforeHeight)
    await expectVirtuaInteractive()
  })

  test("virtual history stays painted on first mount when scroller is already pre-scrolled", async ({ page }) => {
    const sessionID = "ses_virtua_prescrolled"
    const baseSession = {
      id: sessionID,
      title: "Virtua Pre-Scrolled Mount",
      directory,
      projectID: "proj_rel",
      slug: "virtua-prescrolled",
      version: "dev",
      time: { created: 1, updated: 1 },
    }
    const turnCount = 16
    let firstTurnCompleted = false
    const eventQueue: unknown[] = []
    const makeTurnAssistant = (i: number) => {
      const userID = `msg_u_pre_${String(i).padStart(2, "0")}`
      const assistantID = `msg_a_pre_${String(i).padStart(2, "0")}`
      const baseTime = 1 + i * 10
      const isRunning = (i === 0 && !firstTurnCompleted) || i === turnCount - 1
      return {
        info: {
          id: assistantID,
          sessionID,
          role: "assistant",
          parentID: userID,
          providerID: model.providerID,
          modelID: model.modelID,
          mode: "build",
          agent: "build",
          path: { cwd: directory, root: directory },
          cost: 0,
          tokens: { input: 20, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
          time: isRunning ? { created: baseTime + 1 } : { created: baseTime + 1, completed: baseTime + 5 },
        },
        parts: [
          {
            id: `prt_pre_t_${String(i).padStart(2, "0")}`,
            messageID: assistantID,
            sessionID,
            type: "tool",
            callID: `call_pre_${i}`,
            tool: "bash",
            state: {
              status: "completed",
              input: { command: `echo pre-${i}` },
              output: `pre output line 1 for step ${i}\npre output line 2 for step ${i}\n`,
              title: `Shell Check pre step ${String(i).padStart(2, "0")}`,
              metadata: { exit: 0 },
              time: { start: baseTime + 2, end: baseTime + 4 },
            },
          },
          ...(i === turnCount - 1
            ? [
                {
                  id: "prt_pre_z_final",
                  messageID: assistantID,
                  sessionID,
                  type: "text",
                  text: "Tail turn still active.",
                  time: { start: baseTime + 5, end: baseTime + 6 },
                },
              ]
            : []),
        ],
      }
    }
    const makeItems = () => {
      const items: Array<{ info: Record<string, unknown>; parts: Array<Record<string, unknown>> }> = []
      for (let i = 0; i < turnCount; i++) {
        items.push(makeUser(`msg_u_pre_${String(i).padStart(2, "0")}`, sessionID, `Pre-scrolled step ${i}`, 1 + i * 10))
        items.push(makeTurnAssistant(i))
      }
      return items
    }

    await page.addInitScript(() => {
      const win = window as unknown as {
        __vhLastMount: { scrollTop: number; scrollHeight: number } | null
        __vhWasPresent: boolean
      }
      win.__vhLastMount = null
      win.__vhWasPresent = false
      const observer = new MutationObserver(() => {
        const vh = document.querySelector<HTMLElement>("[data-component='chat-virtual-history']")
        const isPresent = Boolean(vh)
        if (isPresent && !win.__vhWasPresent) {
          const scroller = document.querySelector<HTMLElement>("[data-component='chat-scroller']")
          win.__vhLastMount = {
            scrollTop: scroller ? Math.round(scroller.scrollTop) : -1,
            scrollHeight: scroller ? Math.round(scroller.scrollHeight) : -1,
          }
        }
        win.__vhWasPresent = isPresent
      })
      observer.observe(document, { childList: true, subtree: true })

      // Select row 0 in the same tick it enters live-tail so live-tail-migration holds off mounting
      // VirtualHistory until after auto-scroll reaches > 500px.
      const holdObserver = new MutationObserver(() => {
        const row0 = document.querySelector<HTMLElement>(
          "[data-component='chat-live-tail'] [data-row-key='user:msg_u_pre_00']",
        )
        if (!row0) return
        const range = document.createRange()
        range.selectNodeContents(row0)
        const selection = window.getSelection()
        if (!selection) return
        selection.removeAllRanges()
        selection.addRange(range)
        holdObserver.disconnect()
      })
      holdObserver.observe(document, { childList: true, subtree: true })
    })

    await mockOpenCodeServer(page, {
      directory,
      project: { id: "proj_rel", worktree: directory, time: { created: 1 }, sandboxes: [] },
      provider: {
        all: [
          {
            id: model.providerID,
            name: "Fixture provider",
            models: { neon: { id: "neon", name: "Neon", limit: { context: 200000 }, variants: { low: {} } } },
          },
        ],
        connected: [model.providerID],
        default: { test: model.modelID },
      },
      sessions: [baseSession],
      spaces: [space],
      events: () => eventQueue.splice(0),
      pageMessages: (id) => (id === sessionID ? { items: makeItems() } : { items: [] }),
    })

    await page.route("**/*", async (route) => {
      const url = new URL(route.request().url())
      const cors = { "access-control-allow-origin": "*" }
      if (url.pathname === "/session/status") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          headers: cors,
          body: JSON.stringify({ [sessionID]: { type: "busy" } }),
        })
        return
      }
      if (url.pathname === "/global/session/status") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          headers: cors,
          body: JSON.stringify([{ sessionID, directory, status: { type: "busy" } }]),
        })
        return
      }
      await route.fallback()
    })

    await seedWorkbench(page, sessionID)
    await page.goto("/workbench")

    const readState = () =>
      page.evaluate(() => {
        const panel = document.querySelector<HTMLElement>("[data-component='panel']")
        const scroller = panel?.querySelector<HTMLElement>("[data-component='chat-scroller']")
        const vh = panel?.querySelector<HTMLElement>("[data-component='chat-virtual-history']")
        const virtInner = vh?.firstElementChild as HTMLElement | null
        const liveTail = panel?.querySelector<HTMLElement>("[data-component='chat-live-tail']")
        if (!scroller) return null
        const sRect = scroller.getBoundingClientRect()
        const virtualRows = vh
          ? Array.from(vh.querySelectorAll<HTMLElement>("[data-row-key]")).filter((row) => {
              const rect = row.getBoundingClientRect()
              const itemWrapper = row.closest<HTMLElement>("div[style*='position: absolute']")
              const hidden = itemWrapper ? getComputedStyle(itemWrapper).visibility === "hidden" : false
              return !hidden && rect.height > 0 && rect.bottom > sRect.top + 1 && rect.top < sRect.bottom - 1
            })
          : []
        const win = window as unknown as {
          __vhLastMount: { scrollTop: number; scrollHeight: number } | null
        }
        return {
          scrollTop: Math.round(scroller.scrollTop),
          hasVirtualHistory: Boolean(vh),
          virtItems: virtInner?.children.length ?? 0,
          virtKeys: vh
            ? Array.from(vh.querySelectorAll<HTMLElement>("[data-row-key]")).map(
                (el) => el.getAttribute("data-row-key") ?? "",
              )
            : [],
          virtPointerEvents: virtInner ? getComputedStyle(virtInner).pointerEvents : null,
          paintedVirtualRows: virtualRows.length,
          liveTailChildren: liveTail?.children.length ?? 0,
          lastMount: win.__vhLastMount,
        }
      })

    // 1. Row 0 is protected by the init-script selection so live-tail-migration cannot keep VirtualHistory mounted;
    //    wait until the 16 running-anchored turns auto-scroll past 500px with VirtualHistory unmounted.
    await expect(page.locator("[data-component='chat-live-tail']")).toContainText("Tail turn still active.")
    await expect
      .poll(
        async () => {
          const state = await readState()
          return Boolean(state && state.scrollTop > 500 && !state.hasVirtualHistory)
        },
        { timeout: 5_000 },
      )
      .toBe(true)
    await page.evaluate(() => {
      ;(window as unknown as { __vhLastMount: null }).__vhLastMount = null
    })

    // 2. Complete turn 0 FIRST while selection still holds row 0 so liveTurnIndex jumps 0 -> 15 in one batch;
    //    then clear selection so VirtualHistory mounts ONCE over ALL off-screen completed rows at scrollTop > 500px.
    firstTurnCompleted = true
    eventQueue.push({
      directory,
      payload: { type: "message.updated", properties: { info: makeTurnAssistant(0).info } },
    })
    await expect.poll(() => eventQueue.length, { timeout: 5_000 }).toBe(0)
    await page.evaluate(() => {
      window.getSelection()?.removeAllRanges()
      document.dispatchEvent(new Event("selectionchange"))
    })

    await expect.poll(async () => (await readState())?.hasVirtualHistory ?? false, { timeout: 8_000 }).toBe(true)
    const mounted = await readState()
    expect(mounted?.lastMount).not.toBeNull()
    expect(mounted?.lastMount?.scrollTop ?? 0).toBeGreaterThan(500)
    expect(mounted?.scrollTop ?? 0).toBeGreaterThan(500)

    // Wait for Virtua to settle interactive at the pre-scrolled position (zero scroll or wheel calls).
    await expect
      .poll(
        async () => {
          const state = await readState()
          return Boolean(
            state &&
              state.hasVirtualHistory &&
              state.virtItems > 0 &&
              state.virtPointerEvents &&
              state.virtPointerEvents !== "none",
          )
        },
        { timeout: 5_000 },
      )
      .toBe(true)
    const settled = await readState()
    expect(settled?.virtKeys.some((k) => /_(0[89]|1[0-5])/.test(k))).toBe(true)
  })
})
