import { expect, type Locator, type Page } from "@playwright/test"
import { test } from "../utils/test"
import { checksum } from "@wopal/ellamaka-core/util/encode"
import type { SessionSettings, SessionSettingsPatch } from "@wopal/ellamaka-sdk/v2"
import { mockOpenCodeServer } from "../utils/mock-server"

test.use({ actionTimeout: 10_000 })

const space = { path: "/fixtures/chat-space", name: "Chat space", type: "space" }
const directory = space.path + "/project"
const model = { providerID: "test", modelID: "neon" }
const alternate = { providerID: "test", modelID: "other" }
const sessions = ["a", "b"].map((id) => ({
  id: "ses_" + id,
  title: "Chat " + id,
  directory,
  projectID: "proj_fixture",
  slug: id,
  version: "dev",
  time: { created: 1, updated: 1 },
}))

async function setup(
  page: Page,
  extraSessions: typeof sessions = [],
  configure?: () => Promise<void>,
  initialSettings?: SessionSettings,
) {
  await mockOpenCodeServer(page, {
    directory,
    project: { id: "proj_fixture", worktree: directory, time: { created: 1 }, sandboxes: [] },
    provider: {
      all: [
        {
          id: model.providerID,
          name: "Fixture provider",
          models: {
            neon: { id: "neon", name: "Neon", limit: { context: 200000 }, variants: { low: {}, xhigh: {} } },
            other: { id: "other", name: "Other model", limit: { context: 200000 }, variants: { low: {}, xhigh: {} } },
          },
        },
      ],
      connected: [model.providerID],
      default: { test: model.modelID },
    },
    sessions: [
      ...sessions.map((session, i) => (i === 0 ? { ...session, settings: initialSettings } : session)),
      ...extraSessions,
    ],
    spaces: [space],
    pageMessages: (sessionID) => {
      if (sessionID !== sessions[0].id) return { items: [] }
      const id = "msg_000000000001"
      return {
        items: [
          {
            info: { id, sessionID, role: "user", time: { created: 1 }, agent: "build", model },
            parts: [{ id: "prt_history", messageID: id, sessionID, type: "text", text: "Earlier prompt" }],
          },
        ],
      }
    },
  })
  await page.addInitScript(
    ({ space, sessions }) => {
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
              panels: sessions.map((session, i) => ({
                id: "panel-" + i,
                directory: session.directory,
                slotState: "bound",
                boundSessionId: session.id,
                mode: "chat",
                viewMode: "chat",
                width: 1,
              })),
            },
          },
        }),
      )
    },
    { space, sessions },
  )
  const settings = new Map<string, SessionSettings>()
  if (initialSettings) settings.set(sessions[0].id, initialSettings)
  await page.route(
    (url) => /^\/session\/ses_[^/]+$/.test(url.pathname),
    (route) => {
      const request = route.request()
      const id = new URL(request.url()).pathname.split("/").at(-1)!
      const found = [...sessions, ...extraSessions].find((session) => session.id === id)
      if (!found) return route.fallback()
      if (request.method() === "PATCH") {
        const patch = (request.postDataJSON() as { settings: SessionSettingsPatch }).settings
        const previous = settings.get(id)
        settings.set(id, {
          model:
            patch.fillMissing && previous?.model
              ? previous.model
              : patch.resetModel
                ? undefined
                : (patch.model ?? previous?.model),
          sandboxMode: patch.fillMissing
            ? (previous?.sandboxMode ?? patch.sandboxMode)
            : (patch.sandboxMode ?? previous?.sandboxMode),
          variants: patch.fillMissing
            ? { ...patch.variants, ...previous?.variants }
            : { ...previous?.variants, ...patch.variants },
        })
      }
      return route.fulfill({ json: { ...found, settings: settings.get(id) } })
    },
  )
  await page.route(
    (url) => url.pathname === "/session",
    (route) => {
      const request = route.request()
      if (request.method() === "GET") {
        return route.fulfill({
          json: [...sessions, ...extraSessions].map((session) => ({ ...session, settings: settings.get(session.id) })),
        })
      }
      if (request.method() !== "POST" || !extraSessions.length) return route.fallback()
      const created = extraSessions[0]
      const values = (request.postDataJSON() as { settings?: SessionSettings } | null)?.settings
      if (values) settings.set(created.id, values)
      return route.fulfill({ json: { ...created, settings: values } })
    },
  )
  await configure?.()
  await page.goto("/workbench")
  return settings
}

const variantControl = (panel: Locator) => panel.locator('[data-action="prompt-model-variant"]')
const modelControl = (panel: Locator) => panel.locator('[data-action="prompt-model"]')

async function chooseVariant(page: Page, panel: Locator, name: string) {
  const editor = panel.locator('[contenteditable="true"]')
  await editor.click()
  await expect(editor).toBeFocused()
  const trigger = variantControl(panel)
  await trigger.click()
  await expect(trigger).toHaveAttribute("aria-expanded", "true")
  await page.getByRole("option", { name, exact: true }).press("Enter")
  await expect(variantControl(panel)).toHaveText(name)
}

async function chooseModel(page: Page, panel: Locator, modelID: string) {
  await modelControl(panel).click()
  await page.locator(`[data-slot="list-item"][data-key="test:${modelID}"]`).click()
  await expect(panel.locator('[contenteditable="true"]')).toBeFocused()
}

async function send(page: Page, panel: Locator, text: string) {
  const request = page.waitForRequest(
    (request) => request.method() === "POST" && new URL(request.url()).pathname.endsWith("/prompt_async"),
  )
  await panel.locator('[contenteditable="true"]').fill(text)
  await panel.locator('[data-action="prompt-submit"]').click()
  return (await request).postDataJSON()
}

test("keeps a chosen effort when reopening history and retrying a failed send", async ({ page }) => {
  await setup(page)
  let attempts = 0
  await page.route("**/session/ses_a/prompt_async*", (route) => {
    attempts++
    return attempts === 1
      ? route.fulfill({ status: 500, json: { message: "Fixture send failure" } })
      : route.fulfill({ status: 204 })
  })

  const a = page.locator('[data-panel-id="panel-0"]')
  const b = page.locator('[data-panel-id="panel-1"]')
  await expect(a.locator('[data-slot="chat-user-text"]')).toHaveText("Earlier prompt")
  await chooseVariant(page, a, "xhigh")
  await chooseVariant(page, b, "low")

  await page.reload()
  await expect(a.locator('[data-slot="chat-user-text"]')).toHaveText("Earlier prompt")
  expect(await send(page, a, "Try sending")).toMatchObject({ model, variant: "xhigh" })
  await expect(a.locator('[contenteditable="true"]')).toHaveText("Try sending")
  expect(await send(page, a, "Retry")).toMatchObject({ model, variant: "xhigh" })
})

test("a chat's selected effort is private and survives reopening", async ({ page }) => {
  await setup(page)
  const a = page.locator('[data-panel-id="panel-0"]')
  const b = page.locator('[data-panel-id="panel-1"]')
  await expect(a.locator('[data-slot="chat-user-text"]')).toHaveText("Earlier prompt")
  await chooseVariant(page, a, "xhigh")
  await expect(variantControl(b)).toHaveText(/default/i)
  await chooseVariant(page, a, "Default")
  await chooseVariant(page, b, "low")

  await page.reload()
  await expect(variantControl(a)).toHaveText(/default/i)
  await expect(variantControl(b)).toHaveText("low")
  await page.route("**/session/ses_a/prompt_async*", (route) => route.fulfill({ status: 204 }))
  expect(await send(page, a, "Use default")).toMatchObject({ model, variant: "default" })
})

test("model selection stays in its chat and each model keeps its own effort", async ({ page }) => {
  await setup(page)
  const a = page.locator('[data-panel-id="panel-0"]')
  const b = page.locator('[data-panel-id="panel-1"]')
  await expect(modelControl(b)).toHaveText("Neon")
  await chooseVariant(page, a, "xhigh")
  await chooseModel(page, a, alternate.modelID)
  await expect(modelControl(a)).toHaveText("Other model")
  await expect(modelControl(b)).toHaveText("Neon")
  await expect(variantControl(a)).toHaveText(/default/i)
  await chooseVariant(page, a, "low")

  await chooseModel(page, a, model.modelID)
  await expect(variantControl(a)).toHaveText("xhigh")
  await page.route("**/session/ses_a/prompt_async*", (route) => route.fulfill({ status: 204 }))
  expect(await send(page, a, "Send with Neon")).toMatchObject({ model, variant: "xhigh" })
})

test("carries draft choices to the created chat independently of its message history", async ({ page }) => {
  const created = { ...sessions[0], id: "ses_created", title: "Created from draft" }
  await setup(page, [created])
  await page.route("**/session/ses_created/prompt_async*", (route) => route.fulfill({ status: 204 }))

  const a = page.locator('[data-panel-id="panel-0"]')
  await expect(a.locator('[data-slot="chat-user-text"]')).toHaveText("Earlier prompt")
  const editor = a.locator('[contenteditable="true"]')
  await editor.fill("/new")
  await editor.press("Enter")
  await expect(a.locator('[data-slot="chat-user-text"]')).toHaveCount(0)
  await chooseModel(page, a, alternate.modelID)
  await chooseVariant(page, a, "xhigh")
  expect(await send(page, a, "First draft message")).toMatchObject({ model: alternate, variant: "xhigh" })

  await page.reload()
  await expect(modelControl(a)).toHaveText("Other model")
  await expect(variantControl(a)).toHaveText("xhigh")
  expect(await send(page, a, "Second draft message")).toMatchObject({ model: alternate, variant: "xhigh" })
})

async function mockSandbox(page: Page) {
  await page.route(
    (url) => url.pathname === "/global/health",
    (route) => route.fulfill({ json: { healthy: true, dsh: { tools: "ready" } } }),
  )
  await page.route(
    (url) => url.pathname === "/config-v2",
    (route) =>
      route.fulfill({
        json: {
          effective: {
            ellamaka: {},
            wopal: {
              dsh: { web: { enabled: false } },
              pluginConfig: { "dsh-adapter": { sandbox: { enabled: true, mode: "workspace-write" } } },
            },
          },
        },
      }),
  )
}

const sandbox = (panel: Locator) => panel.locator("[data-sandbox-preset]")

// Matches Persist.workspace(dir, "sandbox-choice") storage key in src/utils/persist.ts
// without importing app src/ modules excluded by e2e/tsconfig.json.
function workspaceSandboxStorageKey(dir: string) {
  const key = dir.replace(/\/+$/, "") || "/"
  const head = (key.slice(0, 12) || "workspace").replace(/[^a-zA-Z0-9._-]/g, "-")
  const sum = checksum(key) ?? "0"
  return `opencode.workspace.${head}.${sum}.dat:workspace:sandbox-choice`
}

async function chooseReadOnly(page: Page, panel: Locator) {
  const editor = panel.locator('[contenteditable="true"]')
  await editor.click()
  await expect(editor).toBeFocused()
  const trigger = panel.locator('[data-action="prompt-sandbox"]')
  await trigger.click()
  await expect(trigger).toHaveAttribute("aria-expanded", "true")
  await page.getByRole("option", { name: "Read Only", exact: true }).press("Enter")
  await expect(sandbox(panel)).toHaveAttribute("data-sandbox-preset", "read-only")
}

test("migrates the legacy sandbox choice once", async ({ page }) => {
  let patches = 0
  page.on("request", (request) => {
    if (request.method() === "PATCH" && new URL(request.url()).pathname === `/session/${sessions[0].id}`) patches++
  })
  const settings = await setup(page, [], async () => {
    await mockSandbox(page)
    await page.addInitScript((sessionID) => {
      if (localStorage.getItem("legacy-sandbox-seeded")) return
      localStorage.setItem("legacy-sandbox-seeded", "yes")
      localStorage.setItem("sandbox-choice.v1", JSON.stringify({ session: { [sessionID]: "read-only" } }))
    }, sessions[0].id)
  })
  await expect.poll(() => settings.get(sessions[0].id)?.sandboxMode).toBe("read-only")
  await expect.poll(() => patches).toBe(1)
  // persist.ts moves `sandbox-choice.v1` into the workspace-scoped key on first read;
  // local.tsx clears the session entry from that scoped store inside writer.write(...).then().
  const scopedKey = workspaceSandboxStorageKey(directory)
  await expect
    .poll(() =>
      page.evaluate(
        ({ id, key }) => {
          if (localStorage.getItem("sandbox-choice.v1") !== null) return false
          const raw = localStorage.getItem(key)
          if (raw === null) return false
          const parsed = JSON.parse(raw) as { session?: Record<string, unknown> }
          return !parsed.session?.[id]
        },
        { id: sessions[0].id, key: scopedKey },
      ),
    )
    .toBe(true)
  await page.reload()
  await expect(sandbox(page.locator('[data-panel-id="panel-0"]'))).toHaveAttribute("data-sandbox-preset", "read-only")
  await expect.poll(() => patches).toBe(1)
})

test("Chat reopens with the settings saved on the server", async ({ page }) => {
  const settings = await setup(page)
  await page.route(
    (url) => url.pathname.endsWith("/prompt_async"),
    (route) => route.fulfill({ status: 204 }),
  )
  const a = page.locator('[data-panel-id="panel-0"]')
  await expect(a.locator('[data-slot="chat-user-text"]')).toHaveText("Earlier prompt")
  await chooseModel(page, a, alternate.modelID)
  await chooseVariant(page, a, "xhigh")
  expect(settings.get(sessions[0].id)).toMatchObject({
    model: alternate,
    variants: { [JSON.stringify(["test", "other"])]: "xhigh" },
  })
  expect(settings.get(sessions[1].id)).toBeUndefined()
  await page.reload()
  await expect(modelControl(a)).toHaveText("Other model")
  await expect(variantControl(a)).toHaveText("xhigh")
  await expect(modelControl(page.locator('[data-panel-id="panel-1"]'))).toHaveText("Neon")
  expect(await send(page, a, "Chat saved this")).toMatchObject({ model: alternate, variant: "xhigh" })
})

test("carries the draft sandbox choice into the first request and remembers it after reopening", async ({ page }) => {
  await page.setViewportSize({ width: 1680, height: 900 })
  const created = { ...sessions[0], id: "ses_created", title: "Created from draft" }
  await setup(page, [created], () => mockSandbox(page))
  await page.route(
    (url) => url.pathname.endsWith("/prompt_async"),
    (route) => route.fulfill({ status: 204 }),
  )

  const panel = page.locator('[data-panel-id="panel-0"]')
  await expect(panel.locator('[data-slot="chat-user-text"]')).toHaveText("Earlier prompt")
  const editor = panel.locator('[contenteditable="true"]')
  await editor.fill("/new")
  await editor.press("Enter")
  await expect(panel.locator('[data-slot="chat-user-text"]')).toHaveCount(0)
  await chooseReadOnly(page, panel)

  const first = page.waitForRequest(
    (request) => new URL(request.url()).pathname === "/session/ses_created/prompt_async",
  )
  await editor.fill("Use read-only mode")
  await editor.press("Enter")
  expect((await first).postDataJSON()).toMatchObject({ sandboxMode: "read-only" })

  await page.reload()
  await expect(sandbox(panel)).toHaveAttribute("data-sandbox-preset", "read-only")
  expect(await send(page, panel, "Still read-only")).toMatchObject({ sandboxMode: "read-only" })
})

test("separate chats in the same directory retain their sandbox choices after reopening", async ({ page }) => {
  await page.setViewportSize({ width: 1680, height: 900 })
  await setup(page, [], () => mockSandbox(page))
  await page.route(
    (url) => url.pathname.endsWith("/prompt_async"),
    (route) => route.fulfill({ status: 204 }),
  )
  await page.route(
    (url) => url.pathname.endsWith("/permissions/escalation"),
    (route) => route.fulfill({ json: true }),
  )
  const a = page.locator('[data-panel-id="panel-0"]')
  const b = page.locator('[data-panel-id="panel-1"]')
  await expect(a.locator('[data-slot="chat-user-text"]')).toHaveText("Earlier prompt")
  await chooseReadOnly(page, a)
  await expect(sandbox(b)).toHaveAttribute("data-sandbox-preset", "workspace-write")
  await chooseReadOnly(page, b)

  await page.reload()
  await expect(sandbox(a)).toHaveAttribute("data-sandbox-preset", "read-only")
  await expect(sandbox(b)).toHaveAttribute("data-sandbox-preset", "read-only")
})

test("retains a busy follow-up when abort fails, then sends its original settings on retry", async ({ page }) => {
  await setup(page, [], async () => {
    await page.route(
      (url) => url.pathname === "/session/status",
      (route) => route.fulfill({ json: { ses_a: { type: "busy" } } }),
    )
  })
  let releaseAbort!: () => void
  const abortAllowed = new Promise<void>((resolve) => (releaseAbort = resolve))
  let aborts = 0
  await page.route(
    (url) => url.pathname === "/session/ses_a/abort",
    async (route) => {
      aborts++
      if (aborts === 1) {
        await abortAllowed
        return route.fulfill({ status: 503, json: { message: "Fixture abort failed" } })
      }
      return route.fulfill({ status: 200, json: true })
    },
  )
  const posted: unknown[] = []
  await page.route("**/session/ses_a/prompt_async*", (route) => {
    posted.push(route.request().postDataJSON())
    return route.fulfill({ status: 204 })
  })

  const panel = page.locator('[data-panel-id="panel-0"]')
  await expect(panel.locator('[data-slot="chat-user-text"]')).toHaveText("Earlier prompt")
  await expect(panel.locator('[data-action="prompt-submit"]')).toHaveAttribute("aria-label", "Stop")
  await chooseVariant(page, panel, "xhigh")
  const editor = panel.locator('[contenteditable="true"]')
  await editor.fill("Queued prompt")
  await editor.press("Enter")
  const queue = panel.locator('[data-component="session-followup-dock"]')
  const sendNow = queue.getByRole("button", { name: "Send now", exact: true })
  await expect(queue.getByText("Queued prompt", { exact: true })).toBeVisible()
  await chooseVariant(page, panel, "low")

  try {
    await sendNow.click()
    await expect.poll(() => aborts).toBe(1)
    await expect(sendNow).toBeDisabled({ timeout: 2500 })
  } finally {
    releaseAbort()
  }
  await expect(page.getByText("Request failed", { exact: true })).toBeVisible()
  await expect(sendNow).toBeEnabled()
  expect(posted).toEqual([])

  await sendNow.click()
  await expect(queue).toHaveCount(0)
  expect(aborts).toBe(2)
  expect(posted).toEqual([expect.objectContaining({ model, variant: "xhigh" })])
})

test("keeps the Send button clickable in a narrow composer with the sandbox selector", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  await setup(page, [], () => mockSandbox(page))
  await page.route("**/session/ses_a/prompt_async*", (route) => route.fulfill({ status: 204 }))
  const panel = page.locator('[data-panel-id="panel-0"]')
  await expect(panel.locator('[data-slot="chat-user-text"]')).toHaveText("Earlier prompt")
  await expect(sandbox(panel)).toHaveAttribute("data-sandbox-preset", "workspace-write")
  expect(await send(page, panel, "Send from a split pane")).toMatchObject({ model })
})

test("reports removed Gateway models and catalog refresh errors outside the composer", async ({ page }) => {
  let refreshes = 0
  await setup(
    page,
    [],
    async () => {
      await page.route("**/provider/wopal/refresh*", (route) => {
        refreshes++
        return route.fulfill({
          json:
            refreshes === 1
              ? { status: "success" }
              : { status: "failed", diagnostic: { code: "catalog", message: "Fixture catalog refresh failed" } },
        })
      })
    },
    { model: { providerID: "wopal", modelID: "removed-model" } },
  )
  const panel = page.locator('[data-panel-id="panel-0"]')
  const diagnostics = page.locator('button[aria-label="Diagnostics & Info Center"]')
  await diagnostics.click()
  await expect(
    page
      .getByText("Gateway: Gateway model removed-model is unavailable. Select another model.", { exact: true })
      .last(),
  ).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(panel.getByText("Gateway model removed-model is unavailable.", { exact: false })).toHaveCount(0)
  await modelControl(panel).click()
  const refresh = page.getByRole("button", { name: "Refresh Gateway models", exact: true })
  await expect(refresh).toBeVisible()
  await expect(refresh.locator("svg")).toHaveCount(1)
  await expect(refresh).toHaveText("")
  await expect.poll(() => refreshes).toBe(1)
  await refresh.click()
  await page.keyboard.press("Escape")
  await diagnostics.click()
  await expect(page.getByText("Gateway: Fixture catalog refresh failed", { exact: true }).last()).toBeVisible()
  await expect(panel.getByText("Fixture catalog refresh failed")).toHaveCount(0)
})

test("reports unavailable Gateway reasoning outside the composer", async ({ page }) => {
  const selected = { providerID: "wopal", modelID: "available-model" }
  await setup(
    page,
    [],
    async () => {
      await page.route(
        (url) => url.pathname === "/provider",
        (route) =>
          route.fulfill({
            json: {
              all: [
                {
                  id: "wopal",
                  name: "Wopal Gateway",
                  models: {
                    "available-model": {
                      id: selected.modelID,
                      name: "Available model",
                      limit: { context: 200000 },
                      variants: { low: {} },
                    },
                  },
                },
              ],
              connected: ["wopal"],
              default: { wopal: selected.modelID },
            },
          }),
      )
    },
    { model: selected, variants: { [JSON.stringify([selected.providerID, selected.modelID])]: "high" } },
  )
  const panel = page.locator('[data-panel-id="panel-0"]')
  await page.locator('button[aria-label="Diagnostics & Info Center"]').click()
  await expect(
    page.getByText("Gateway: Reasoning effort high is unavailable. Select Default.", { exact: true }).last(),
  ).toBeVisible()
  await expect(panel.getByText("Reasoning effort high is unavailable.", { exact: false })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(variantControl(panel)).toBeVisible()
})

test("does not report a Gateway model unavailable while its catalog is loading", async ({ page }) => {
  const selected = { providerID: "wopal", modelID: "delayed-model" }
  const errors: string[] = []
  page.on("console", (message) => {
    if (message.text().includes("Gateway model delayed-model is unavailable")) errors.push(message.text())
  })
  let release!: () => void
  const ready = new Promise<void>((resolve) => {
    release = resolve
  })
  let requested = false
  try {
    await setup(
      page,
      [],
      async () => {
        await page.route(
          (url) => url.pathname === "/provider",
          async (route) => {
            requested = true
            await ready
            await route.fulfill({
              json: {
                all: [
                  {
                    id: "wopal",
                    name: "Wopal Gateway",
                    models: {
                      "delayed-model": {
                        id: selected.modelID,
                        name: "Delayed model",
                        limit: { context: 200000 },
                        variants: {},
                      },
                    },
                  },
                ],
                connected: ["wopal"],
                default: { wopal: selected.modelID },
              },
            })
          },
        )
      },
      { model: selected },
    )
    await expect.poll(() => requested).toBe(true)
    const panel = page.locator('[data-panel-id="panel-0"]')
    await expect(panel.locator('[contenteditable="true"]')).toBeVisible()
    expect(errors).toEqual([])
    release()
    await expect(modelControl(panel)).toContainText("Delayed model")
    expect(errors).toEqual([])
  } finally {
    release()
  }
})

test("restores panel focus without creating ownerless Solid computations", async ({ page }) => {
  await page.addInitScript(() => {
    const warnings: string[] = []
    const warn = console.warn
    console.warn = (...args: unknown[]) => {
      if (String(args[0]).includes("computations created outside a")) warnings.push(new Error().stack ?? "")
      warn.apply(console, args)
    }
    Object.defineProperty(window, "__ownerWarnings", { value: warnings })
  })
  await setup(page)
  const panel = page.locator('[data-panel-id="panel-0"]')
  await expect(modelControl(panel)).toContainText("Neon")
  await chooseVariant(page, panel, "low")
  await chooseVariant(page, panel, "xhigh")
  const warnings = await page.evaluate(() =>
    (window as unknown as { __ownerWarnings: string[] }).__ownerWarnings.map((stack) =>
      stack
        .split("\n")
        .filter((line) => line.includes("/src/"))
        .slice(0, 5),
    ),
  )
  expect(warnings).toEqual([])
})

test("keeps the Gateway model name and effort when a refresh removes and restores its route", async ({ page }) => {
  const selected = { providerID: "wopal", modelID: "maintenance-model" }
  let available = true
  let refreshes = 0
  const requests: unknown[] = []
  await setup(
    page,
    [],
    async () => {
      await page.route(
        (url) => url.pathname === "/provider",
        (route) =>
          route.fulfill({
            json: {
              all: [
                {
                  id: "wopal",
                  name: "Wopal Gateway",
                  models: available
                    ? {
                        [selected.modelID]: {
                          id: selected.modelID,
                          name: "Maintenance model",
                          limit: { context: 200000 },
                          variants: { high: {}, low: {} },
                        },
                      }
                    : {},
                },
              ],
              connected: ["wopal"],
              default: available ? { wopal: selected.modelID } : {},
            },
          }),
      )
      await page.route("**/provider/wopal/refresh*", (route) => {
        available = ++refreshes > 1
        return route.fulfill({ json: { status: "success" } })
      })
      await page.route("**/session/ses_a/prompt_async*", (route) => {
        requests.push(route.request().postDataJSON())
        return route.fulfill({ status: 204 })
      })
    },
    { model: selected, variants: { [JSON.stringify([selected.providerID, selected.modelID])]: "high" } },
  )
  const panel = page.locator('[data-panel-id="panel-0"]')
  await expect(modelControl(panel)).toContainText("Maintenance model")
  await expect(variantControl(panel)).toHaveText("high")
  await modelControl(panel).click()
  await expect.poll(() => refreshes).toBe(1)
  await expect(page.locator('[data-key="wopal:maintenance-model"]')).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(modelControl(panel)).toContainText("Maintenance model")
  await expect(variantControl(panel)).toHaveText("high")
  await panel.locator('[contenteditable="true"]').fill("Try unavailable model")
  await panel.locator('[data-action="prompt-submit"]').click()
  await expect(panel.locator('[contenteditable="true"]')).toHaveText("Try unavailable model")
  expect(requests).toEqual([])
  const diagnostics = page.locator('button[aria-label="Diagnostics & Info Center"]')
  await diagnostics.click()
  await expect(
    page
      .getByText("Gateway: Gateway model maintenance-model is unavailable. Select another model.", { exact: true })
      .last(),
  ).toBeVisible()
  await page.keyboard.press("Escape")
  await modelControl(panel).click()
  await expect.poll(() => refreshes).toBe(2)
  await expect(page.locator('[data-key="wopal:maintenance-model"]')).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(modelControl(panel)).toContainText("Maintenance model")
  await expect(variantControl(panel)).toHaveText("high")
  expect(await send(page, panel, "Try restored model")).toMatchObject({ model: selected, variant: "high" })
})

test("highlights the selected model on opening and refreshing the model picker", async ({ page }) => {
  await setup(page, [], undefined, { model: alternate })
  const panel = page.locator('[data-panel-id="panel-0"]')
  await expect(modelControl(panel)).toHaveText("Other model")
  await modelControl(panel).click()
  const first = page.locator('[data-slot="list-item"][data-key="test:neon"]')
  const selected = page.locator('[data-slot="list-item"][data-key="test:other"]')
  const search = page.getByRole("textbox", { name: "Search models" })
  await expect(selected).toHaveAttribute("data-selected", "true")
  await expect(selected).toHaveAttribute("data-active", "true")
  await expect(first).toHaveAttribute("data-active", "false")
  await page.getByRole("button", { name: "Refresh Gateway models", exact: true }).click()
  await expect(selected).toHaveAttribute("data-active", "true")
  await search.fill("Neon")
  await expect(first).toHaveAttribute("data-active", "true")
  await search.fill("")
  await expect(selected).toHaveAttribute("data-active", "true")
  await search.press("ArrowUp")
  await expect(first).toHaveAttribute("data-active", "true")
  await expect(selected).toHaveAttribute("data-selected", "true")
  await search.press("Enter")
  await expect(modelControl(panel)).toHaveText("Neon")
})

test("opens the prompt directory at the current turn and toggles it closed", async ({ page }) => {
  const prompts = Array.from({ length: 24 }, (_, i) => {
    const id = `msg_${String(i + 1).padStart(12, "0")}`
    return {
      info: { id, sessionID: "ses_a", role: "user", time: { created: i + 1 }, agent: "build", model },
      parts: [
        {
          id: `prt_${id}`,
          messageID: id,
          sessionID: "ses_a",
          type: "text",
          text: `Prompt ${i + 1}: ${"Long history ".repeat(30)}`,
        },
      ],
    }
  })
  await setup(page, [], async () => {
    await page.route(
      (url) => url.pathname === "/session/ses_a/message",
      (route) => route.fulfill({ json: prompts }),
    )
  })
  const panel = page.locator('[data-panel-id="panel-0"]')
  const trigger = panel.locator('[data-component="chat-prompt-directory-trigger"]')
  const directory = panel.locator('[data-component="chat-prompt-popover"]')
  const scroller = panel.locator('[data-component="chat-scroller"]')
  const latest = directory.locator(`[data-message-id="${prompts.at(-1)!.info.id}"]`)
  await expect(trigger).toBeVisible()
  await expect(panel.locator('[data-slot="chat-prompt-tick"]')).toHaveCount(prompts.length)
  await expect.poll(() => scroller.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight
  })
  await trigger.click()
  await expect(trigger).toHaveAttribute("aria-expanded", "true")
  await expect(directory).toBeVisible()
  await expect(directory.locator('[data-slot="chat-prompt-item"]')).toHaveCount(prompts.length)
  await expect(latest).toHaveAttribute("data-active", "true")
  await expect(directory.locator('[data-slot="chat-prompt-item"]').first()).toHaveAttribute("data-active", "false")
  await expect(latest).toBeInViewport()
  await trigger.click()
  await expect(trigger).toHaveAttribute("aria-expanded", "false")
  await expect(directory).toBeHidden()
  await trigger.click()
  await expect(directory).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(directory).toBeHidden()
})

test("prompt directory uses only one hover background and fits short history", async ({ page }) => {
  await setup(page)
  const panel = page.locator('[data-panel-id="panel-0"]')
  const trigger = panel.locator('[data-component="chat-prompt-directory-trigger"]')
  const directory = panel.locator('[data-component="chat-prompt-popover"]')
  await expect(trigger).toBeVisible()
  await trigger.click()
  const item = directory.locator('[data-slot="chat-prompt-item"]').first()
  await expect(item).toBeVisible()
  await expect(item).toHaveCSS("background-color", "rgba(0, 0, 0, 0)")
  await item.hover()
  await expect(item).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)")
  await trigger.hover()
  await expect(item).toHaveCSS("background-color", "rgba(0, 0, 0, 0)")
  const gap = await directory.evaluate((el) => {
    const last = el.querySelector('[data-slot="chat-prompt-item"]:last-child')!
    return el.getBoundingClientRect().bottom - last.getBoundingClientRect().bottom
  })
  expect(gap).toBeLessThanOrEqual(16)
})
