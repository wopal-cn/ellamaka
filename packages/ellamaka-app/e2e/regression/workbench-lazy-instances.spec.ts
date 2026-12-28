import { expect, type Page, type Request } from "@playwright/test"
import { test } from "../utils/test"
import { readAppE2eEnvironment } from "../utils/run-environment"
import { mockOpenCodeServer, type MockServerConfig } from "../utils/mock-server"

const roots = ["/fixtures/alpha", "/fixtures/beta", "/fixtures/empty"]
const capturedRequests = new Map<Page, Array<{ path: string; directory: string }>>()
test.afterEach(async ({ page }, info) => {
  if (info.status !== info.expectedStatus) {
    console.log(
      "Runtime requests:",
      JSON.stringify(capturedRequests.get(page)?.filter((x) => instancePaths.test(x.path))),
    )
  }
  await info.attach("runtime-requests", {
    body: JSON.stringify(capturedRequests.get(page) ?? [], null, 2),
    contentType: "application/json",
  })
  capturedRequests.delete(page)
})
const tabs = roots.map((path, index) => ({
  id: `space-${index}`,
  name: ["Alpha", "Beta", "Empty"][index],
  path,
  type: "space",
}))
const sessions = [
  { id: "ses_alpha", title: "Alpha opened on demand", directory: `${roots[0]}/project` },
  { id: "ses_history", title: "History stays cold", directory: `${roots[0]}/historical` },
  { id: "ses_beta", title: "Beta restored on visit", directory: `${roots[1]}/project` },
].map((session) => ({
  ...session,
  projectID: "proj_fixture",
  slug: session.id,
  version: "dev",
  time: { created: 1700000000000, updated: 1700000000000 },
}))

async function setup(
  page: Page,
  initialBound: boolean,
  withCachedMessages = false,
  includeColdNotification = false,
  extraEvents: () => unknown[] = () => [],
  sessionFixture?: Pick<MockServerConfig, "sessions" | "sessionTree"> & {
    generalPanels?: ((typeof sessions)[number] & { splitPtyId?: string })[]
  },
) {
  const requests: Array<{ path: string; directory: string; method: string }> = []
  capturedRequests.set(page, requests)
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(error.message))
  await mockOpenCodeServer(page, {
    directory: roots[0],
    project: { id: "proj_fixture", worktree: roots[0], time: { created: 1 }, sandboxes: [] },
    provider: {
      all: [
        {
          id: "test",
          name: "Test",
          models: { model: { id: "model", name: "Fixture model", limit: { context: 200000 } } },
        },
      ],
      connected: ["test"],
      default: { test: "model" },
    },
    sessions: sessionFixture?.sessions ?? sessions,
    sessionTree: sessionFixture?.sessionTree,
    spaces: tabs,
    pageMessages: (sessionID) => ({ items: withCachedMessages ? [cachedMessage(sessionID)] : [] }),
    events: () => [
      { directory: "global", payload: { id: "connected", type: "server.connected", properties: {} } },
      ...extraEvents(),
      ...(includeColdNotification
        ? [
            {
              directory: sessions[1].directory,
              payload: { id: "cold-idle", type: "session.idle", properties: { sessionID: sessions[1].id } },
            },
          ]
        : []),
    ],
  })
  await page.route("**/*", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.pathname.startsWith("/dsh/")) return route.fulfill({ status: 200, contentType: "text/html", body: "" })
    if (url.origin !== readAppE2eEnvironment().serverOrigin) return route.fallback()
    // Record which directories the Runtime actually loaded. WopalSpace and
    // App BFF routes are answered by mockOpenCodeServer before this handler
    // runs, so they never count as a Runtime instance.
    const directory =
      url.searchParams.get("directory") ?? decodeURIComponent(request.headers()["x-opencode-directory"] ?? "")
    requests.push({ path: url.pathname, directory, method: request.method() })
    return route.fallback()
  })
  await page.addInitScript(
    ({ tabs, roots, sessions, initialBound, generalPanels }) => {
      localStorage.setItem(
        "workbench",
        JSON.stringify({
          schemaVersion: 2,
          tabs: [{ id: "General", name: "General", path: "", type: "general" }, ...tabs],
          activeTabPath: roots[0],
          display: { showTitlebar: true, showStatusbar: true, showSpaceRail: true, showFileViewer: false },
          spaces: Object.fromEntries(
            ["", ...roots].map((path, index) => [
              path,
              {
                activePanelID: !path && generalPanels.length ? `general-${generalPanels.length}` : `panel-${index}`,
                panels:
                  !path && generalPanels.length
                    ? generalPanels.map((session, index) => ({
                        id: `general-${index + 1}`,
                        directory: session.directory,
                        slotState: "bound",
                        boundSessionId: session.id,
                        splitPtyId: session.splitPtyId,
                        splitTerminal: !!session.splitPtyId,
                        mode: "chat",
                        viewMode: "chat",
                        width: 1,
                      }))
                    : [
                        {
                          id: `panel-${index}`,
                          directory: path === "" ? "/fixtures/old-general" : path,
                          slotState: path === roots[1] || (path === roots[0] && initialBound) ? "bound" : "empty",
                          boundSessionId:
                            path === roots[1]
                              ? sessions[2].id
                              : path === roots[0] && initialBound
                                ? sessions[0].id
                                : undefined,
                          ...(path === roots[1]
                            ? { directory: sessions[2].directory }
                            : path === roots[0]
                              ? { directory: sessions[0].directory }
                              : {}),
                          mode: "chat",
                          viewMode: "chat",
                          width: 1,
                        },
                      ],
              },
            ]),
          ),
        }),
      )
      localStorage.setItem(
        "opencode.global.dat:server",
        JSON.stringify({ projects: { local: [{ worktree: "/fixtures/old-project", expanded: true }] } }),
      )
    },
    { tabs, roots, sessions, initialBound, generalPanels: sessionFixture?.generalPanels ?? [] },
  )
  return { requests, errors }
}

function cachedMessage(sessionID: string) {
  const messageID = `msg_${sessionID}`
  return {
    info: {
      id: messageID,
      sessionID,
      role: "user",
      time: { created: 1700000000000 },
      summary: { diffs: [] },
      agent: "build",
      model: { providerID: "test", modelID: "model" },
    },
    parts: [
      {
        id: `prt_${sessionID}`,
        sessionID,
        messageID,
        type: "text",
        text: "Restored after reconnect",
      },
    ],
  }
}

const instancePaths =
  /^(\/provider$|\/path$|\/project($|\/)|\/agent$|\/config$|\/lsp$|\/mcp$|\/session($|\/)|\/file($|\/)|\/wopal-space\/mode$)/
const loadedDirectories = (requests: Array<{ path: string; directory: string }>) =>
  [...new Set(requests.filter((x) => instancePaths.test(x.path)).map((x) => x.directory))].sort()

test("empty spaces, session rows, and file browsing do not acquire a runtime; opening a Panel does", async ({
  page,
}) => {
  const { requests, errors } = await setup(page, false)
  await page.goto("/workbench")
  await expect(page.getByRole("tab", { name: "ALPHA", exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: /History stays cold/ }).first()).toBeVisible()
  expect(loadedDirectories(requests)).toEqual([])

  await page
    .getByRole("button", { name: /文件|Files/i, exact: true })
    .first()
    .click()
  await expect(page.getByText("README.md", { exact: true }).first()).toBeVisible()
  await page.getByText("README.md", { exact: true }).first().click()
  await expect(page.getByText("File browsing without a session runtime").first()).toBeVisible()
  expect(loadedDirectories(requests)).toEqual([])

  await page.getByRole("button", { name: "Sessions", exact: true }).click()
  const row = page.getByRole("button", { name: sessions[0].title, exact: true }).first()
  await row.click()
  expect(loadedDirectories(requests)).toEqual([])
  await row.dblclick()
  await expect.poll(() => loadedDirectories(requests)).toEqual([sessions[0].directory])

  await page.getByRole("tab", { name: "BETA", exact: true }).click()
  await expect.poll(() => loadedDirectories(requests)).toEqual([sessions[0].directory, sessions[2].directory])
  await page.getByRole("tab", { name: "EMPTY", exact: true }).click()
  await expect(page.getByRole("tab", { name: "EMPTY", exact: true })).toHaveAttribute("aria-selected", "true")
  expect(loadedDirectories(requests)).toEqual([sessions[0].directory, sessions[2].directory])
  expect(errors).toEqual([])
})

test("initial load restores only current Space sessions and preserves Panel identity across visits", async ({
  page,
}) => {
  const { requests, errors } = await setup(page, true)
  await page.goto("/workbench")
  await expect(page.locator('[data-panel-id="panel-1"]')).toBeVisible()
  await expect.poll(() => loadedDirectories(requests)).toEqual([sessions[0].directory])
  const prompt = page.locator('[data-panel-id="panel-1"] [contenteditable="true"]').first()
  await prompt.fill("Keep this unsent draft")
  await page.locator('[data-panel-id="panel-1"]').evaluate((element) => element.setAttribute("data-kept", "yes"))
  await page.getByRole("tab", { name: "BETA", exact: true }).click()
  await expect.poll(() => loadedDirectories(requests)).toEqual([sessions[0].directory, sessions[2].directory])
  await page.getByRole("tab", { name: "ALPHA", exact: true }).click()
  await expect(page.locator('[data-panel-id="panel-1"]')).toHaveAttribute("data-kept", "yes")
  await expect(prompt).toContainText("Keep this unsent draft")
  expect(requests.some((x) => x.directory === sessions[1].directory)).toBe(false)
  expect(errors).toEqual([])
})

test("a server reconnect recovers only the visible Space and leaves its background panels cold", async ({ page }) => {
  const { requests, errors } = await setup(page, true, true)
  await page.goto("/workbench")
  await expect.poll(() => loadedDirectories(requests)).toEqual([sessions[0].directory])

  await page.getByRole("tab", { name: "BETA", exact: true }).click()
  await expect.poll(() => loadedDirectories(requests)).toEqual([sessions[0].directory, sessions[2].directory])
  await page.getByRole("tab", { name: "ALPHA", exact: true }).click()
  await expect(page.locator('[data-panel-id="panel-1"]')).toBeVisible()

  // The mocked SSE stream closes after each response, which produces a real
  // reconnect/resync. Start a fresh request window after both tabs have loaded
  // so only recovery traffic is being attributed here.
  await page.waitForTimeout(350)
  const recoveryStart = requests.length
  await expect.poll(() => loadedDirectories(requests.slice(recoveryStart))).toEqual([sessions[0].directory])
  await page.waitForTimeout(600)

  const recoveryDirectories = loadedDirectories(requests.slice(recoveryStart))
  expect(recoveryDirectories).toEqual([sessions[0].directory])
  expect(errors).toEqual([])
})

test("a cold session notification reads metadata without starting its directory", async ({ page }) => {
  const { requests, errors } = await setup(page, false, false, true)
  await page.goto("/workbench")
  await expect.poll(() => requests.some((request) => request.path === "/global/session/ses_history")).toBe(true)
  expect(loadedDirectories(requests)).toEqual([])
  expect(errors).toEqual([])
})

for (const entry of ["/", "/Zml4dHVyZXM/session/ses_alpha", "/workbench/retired"]) {
  test(`neutral entry ${entry} reaches an empty Workbench without loading a directory or creating a session`, async ({
    page,
  }) => {
    const { requests, errors } = await setup(page, false)
    await page.goto(entry)
    await expect(page).toHaveURL(/\/workbench$/)
    await expect(page.getByRole("tab", { name: "ALPHA", exact: true })).toHaveAttribute("aria-selected", "true")
    await expect(page.getByRole("button", { name: sessions[0].title, exact: true }).first()).toBeVisible()
    expect(loadedDirectories(requests)).toEqual([])
    expect(requests.filter((request) => request.method === "POST" && request.path.includes("session"))).toEqual([])
    expect(errors).toEqual([])
  })
}

for (const entry of ["/", "/workbench"]) {
  test(`a session deep link at ${entry} selects the existing Panel in its owning Space`, async ({ page }) => {
    const { requests, errors } = await setup(page, false)
    await page.goto(`${entry}?session=${sessions[2].id}`)
    await expect(page.getByRole("tab", { name: "BETA", exact: true })).toHaveAttribute("aria-selected", "true")
    await expect(page.locator('[data-panel-id="panel-2"]')).toBeVisible()
    await expect(page).toHaveURL(/\/workbench$/)
    await expect.poll(() => loadedDirectories(requests)).toEqual([sessions[2].directory])
    expect(errors).toEqual([])
  })
}

test("a failed root Setup check can retry into Onboarding without querying an unbound Home", async ({ page }) => {
  const { requests, errors } = await setup(page, false)
  let checks = 0
  await page.route("**/wopal-space/setup/inspect", (route) => {
    if (++checks === 1) return route.fulfill({ status: 503, json: { message: "Setup unavailable" } })
    return route.fulfill({
      json: {
        home: {
          path: "/fixtures/unbound",
          binding: { locked: false, selectable: true, mode: "development" },
          foundation: { ready: false, missing: [] },
          writable: true,
        },
        ontology: { status: "missing", items: [] },
        space: { status: "missing", items: [] },
        credentials: { github: { configured: false }, providers: [] },
        state: { status: "absent", completed: false, currentStep: "foundation", steps: {} },
      },
    })
  })
  await page.goto(`/?session=${sessions[2].id}`)
  await expect(page.getByText("无法读取初始化状态，请重试。")).toBeVisible()
  await expect(page).toHaveURL(/\/\?session=ses_beta$/)
  await page.getByRole("button", { name: "重试", exact: true }).click()
  await expect(page).toHaveURL(/\/onboarding$/)
  await expect(page.getByRole("textbox", { name: "Wopal Home" })).toBeVisible()
  expect(requests.filter((request) => request.path === "/global/config" || instancePaths.test(request.path))).toEqual(
    [],
  )
  expect(errors).toEqual([])
})

async function pickPaletteSession(page: Page, title: string) {
  const modifier = (await page.evaluate(() => /Mac/.test(navigator.platform))) ? "Meta" : "Control"
  await page.keyboard.press(`${modifier}+Shift+p`)
  const dialog = page.getByRole("dialog")
  const search = dialog.getByRole("textbox")
  await expect(search).toBeVisible()
  await search.fill(title)
  await dialog.getByText(title, { exact: true }).click()
}

async function navigateWorkbench(page: Page, href: string) {
  await page.evaluate((href) => {
    const link = document.createElement("a")
    link.href = href
    document.body.append(link)
    link.click()
    link.remove()
  }, href)
}

test("the command palette binds the selected existing session without navigating away from Workbench", async ({
  page,
}) => {
  const { errors } = await setup(page, true)
  await page.route("**/find/file?*", (route) => route.fulfill({ json: [] }))
  await page.goto("/workbench")
  await expect(page.locator('[data-panel-id="panel-1"] [contenteditable="true"]').first()).toBeVisible()
  await pickPaletteSession(page, sessions[1].title)
  await expect(page.getByRole("main").getByText(sessions[1].title, { exact: true })).toBeVisible()
  await expect(page).toHaveURL(/\/workbench$/)
  expect(errors).toEqual([])
})

test("a delayed deep link cannot override the newer command palette selection", async ({ page }) => {
  const { requests, errors } = await setup(page, true)
  await page.route("**/find/file?*", (route) => route.fulfill({ json: [] }))
  await page.goto("/workbench")
  await expect(page.locator('[data-panel-id="panel-1"] [contenteditable="true"]').first()).toBeVisible()
  await expect(page.getByRole("button", { name: sessions[0].title, exact: true }).first()).toBeVisible()
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const settled = Promise.withResolvers<void>()
  await page.route(
    "**/workbench/session-tree",
    async (route) => {
      started.resolve()
      await release.promise
      await route.fallback()
      settled.resolve()
    },
    { times: 1 },
  )
  try {
    await navigateWorkbench(page, `/workbench?session=${sessions[2].id}`)
    await started.promise
    await pickPaletteSession(page, sessions[1].title)
    await expect(page.getByRole("main").getByText(sessions[1].title, { exact: true })).toBeVisible()
  } finally {
    release.resolve()
  }
  await settled.promise
  await expect(page).toHaveURL(/\/workbench$/)
  await expect(page.getByRole("tab", { name: "ALPHA", exact: true })).toHaveAttribute("aria-selected", "true")
  await expect(page.getByRole("main").getByText(sessions[1].title, { exact: true })).toBeVisible()
  expect(loadedDirectories(requests)).not.toContain(sessions[2].directory)
  expect(requests.filter((request) => request.method === "POST" && request.path.includes("session"))).toEqual([])
  expect(errors).toEqual([])
})

test("a newer deep link wins while a different session is loading", async ({ page }) => {
  const { errors } = await setup(page, true)
  await page.goto("/workbench")
  await expect(page.getByRole("main").getByText(sessions[0].title, { exact: true })).toBeVisible()
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const settled = Promise.withResolvers<void>()
  await page.route(
    `**/global/session/${sessions[1].id}`,
    async (route) => {
      started.resolve()
      await release.promise
      await route.fallback()
      settled.resolve()
    },
    { times: 1 },
  )
  try {
    await navigateWorkbench(page, `/workbench?session=${sessions[1].id}`)
    await started.promise
    await navigateWorkbench(page, `/workbench?session=${sessions[2].id}`)
    await expect(page).toHaveURL(/\/workbench$/)
    await expect(page.getByRole("tab", { name: "BETA", exact: true })).toHaveAttribute("aria-selected", "true")
  } finally {
    release.resolve()
  }
  await settled.promise
  await expect(page.getByRole("tab", { name: "BETA", exact: true })).toHaveAttribute("aria-selected", "true")
  await page.getByRole("tab", { name: "ALPHA", exact: true }).click()
  await expect(page.getByRole("main").getByText(sessions[0].title, { exact: true })).toBeVisible()
  await expect(page.getByRole("main").getByText(sessions[1].title, { exact: true })).toBeHidden()
  expect(errors).toEqual([])
})

const generalSession = {
  ...sessions[0],
  id: "ses_general",
  title: "Existing General session",
  directory: "/fixtures/general/project",
  directoryHealth: "healthy",
}
const existingGeneralSessions = [1, 2, 3].map((index) => ({
  ...generalSession,
  id: `ses_general_${index}`,
  title: `General existing ${index}`,
}))
const generalSessions = [generalSession, ...existingGeneralSessions]
const generalFixture = {
  sessions: [...sessions, ...generalSessions],
  sessionTree: {
    scopes: [
      {
        key: "general",
        kind: "general",
        name: "General",
        path: "",
        sessionCount: generalSessions.length,
        truncated: false,
        locations: [
          {
            key: "general-project",
            kind: "general-directory",
            path: generalSession.directory,
            name: "General project",
            sessionCount: generalSessions.length,
            sessions: generalSessions,
          },
        ],
      },
    ],
  },
}

for (const scenario of [
  "empty slot",
  "new Panel from DSH",
  "full Space: confirm",
  "full Space: cancel",
  "full Space: query removed",
]) {
  test(`a General session deep link handles ${scenario}`, async ({ page }) => {
    const full = scenario.startsWith("full")
    const fromDsh = scenario === "new Panel from DSH"
    const { requests, errors } = await setup(page, false, false, false, undefined, {
      ...generalFixture,
      generalPanels: full ? existingGeneralSessions : fromDsh ? existingGeneralSessions.slice(0, 1) : [],
    })
    if (fromDsh) {
      await page.route("**/global/health", (route) =>
        route.fulfill({
          json: {
            healthy: true,
            dsh: { web: fromDsh ? "ready" : "disabled", tools: "disabled" },
          },
        }),
      )
      await page.route("**/workbench/dsh-url", (route) => route.fulfill({ json: { url: "/dsh/" } }))
    }
    await page.goto("/workbench")
    const alpha = page.getByRole("tab", { name: "ALPHA", exact: true, includeHidden: true })
    const assistant = page.getByRole("tab", { name: "ASSISTANT", exact: true })
    const dsh = page.getByRole("tab", { name: "DSH", exact: true })
    const target = page.getByRole("main").getByText(generalSession.title, { exact: true })
    await expect(alpha).toHaveAttribute("aria-selected", "true")
    if (fromDsh) {
      await dsh.click()
      await expect(dsh).toHaveAttribute("aria-selected", "true")
    }
    await navigateWorkbench(page, `/workbench?session=${generalSession.id}`)
    if (full) {
      const dialog = page.getByRole("dialog", { name: "Overwrite Panel Session" })
      await expect(dialog.getByText("ASSISTANT", { exact: true })).toBeVisible()
      await expect(dialog.getByText(/Panel #3/)).toBeVisible()
      await expect(alpha).toHaveAttribute("aria-selected", "true")
      if (scenario.endsWith("confirm")) await dialog.getByRole("button", { name: "Confirm", exact: true }).click()
      else if (scenario.endsWith("cancel")) await dialog.getByRole("button", { name: "Cancel", exact: true }).click()
      else await navigateWorkbench(page, "/workbench")
      await expect(dialog).toBeHidden()
    }
    await expect(page).toHaveURL(/\/workbench$/)
    if (scenario.endsWith("cancel") || scenario.endsWith("removed")) {
      await expect(alpha).toHaveAttribute("aria-selected", "true")
      await assistant.click()
      await expect(page.getByRole("main").getByText(existingGeneralSessions[2].title, { exact: true })).toBeVisible()
      await expect(target).toBeHidden()
    } else {
      await expect(assistant).toHaveAttribute("aria-selected", "true")
      await expect(target).toBeVisible()
      if (fromDsh) {
        await expect(dsh).toHaveAttribute("aria-selected", "false")
        await expect(page.getByRole("main").getByText(existingGeneralSessions[0].title, { exact: true })).toBeVisible()
      }
      if (full) {
        await expect(
          page.locator('[data-panel-id="general-3"]').getByText(generalSession.title, { exact: true }),
        ).toBeVisible()
      }
    }
    expect(requests.filter((request) => request.method === "POST" && request.path.includes("session"))).toEqual([])
    expect(errors).toEqual([])
  })
}

for (const sessionID of [sessions[2].id, undefined]) {
  test(`clicking a session error notification ${sessionID ? "locates the target Panel" : "opens Workbench without a target"}`, async ({
    page,
  }) => {
    let sendError = false
    const { errors } = await setup(page, false, false, false, () => {
      if (!sendError) return []
      sendError = false
      return [
        {
          directory: sessions[2].directory,
          payload: { id: "error-notification", type: "session.error", properties: { sessionID } },
        },
      ]
    })
    await page.addInitScript(() => {
      localStorage.setItem("settings.v3", JSON.stringify({ notifications: { errors: true } }))
      Object.defineProperty(document, "hasFocus", { value: () => false })
      // Replace the OS notification surface, leaving the real App click callback in place.
      const click = document.createElement("button")
      click.textContent = "Click test notification"
      Object.defineProperty(window, "Notification", {
        value: class {
          static permission = "granted"
          onclick?: () => void
          constructor() {
            click.onclick = () => this.onclick?.()
            document.body.append(click)
          }
          close() {
            click.remove()
          }
        },
      })
    })
    const initialURL = sessionID ? "/workbench" : "/workbench?notificationProbe=1"
    await page.goto(initialURL)
    await expect(page).toHaveURL((url) => url.pathname + url.search === initialURL)
    const target = page.getByRole("tab", { name: sessionID ? "BETA" : "ALPHA", exact: true })
    await expect(target).toBeVisible()
    sendError = true
    await expect(page).toHaveURL((url) => url.pathname + url.search === initialURL)
    await page.getByRole("button", { name: "Click test notification" }).click()
    await expect(target).toHaveAttribute("aria-selected", "true")
    if (sessionID) await expect(page.locator('[data-panel-id="panel-2"]')).toBeVisible()
    await expect(page).toHaveURL(/\/workbench$/)
    expect(errors).toEqual([])
  })
}

for (const interruption of ["reselect original", "select another", "remove query"] as const) {
  test(`a confirmed replacement owns its PTY cleanup when users ${interruption}`, async ({ page }) => {
    const original = existingGeneralSessions[2]
    const ptyID = "pty_fixture_split"
    const { requests, errors } = await setup(page, true, false, false, undefined, {
      ...generalFixture,
      sessionTree: {
        scopes: [
          ...generalFixture.sessionTree.scopes,
          {
            key: roots[1],
            kind: "space",
            name: "Beta",
            path: roots[1],
            locations: [{ sessions: [{ ...sessions[2], directoryHealth: "healthy" }] }],
          },
        ],
      },
      generalPanels: [...existingGeneralSessions.slice(0, 2), { ...original, splitPtyId: ptyID }],
    })
    const release = Promise.withResolvers<void>()
    let alive = true
    let connected = false
    await page.route(`**/pty/${ptyID}/connect-token*`, (route) =>
      route.fulfill({ json: { ticket: "fixture-ticket", expires_in: 30 } }),
    )
    await page.route(`**/pty/${ptyID}?*`, async (route) => {
      if (route.request().method() === "GET") {
        return route.fulfill(alive ? { json: { id: ptyID } } : { status: 404, json: {} })
      }
      if (route.request().method() === "PUT") return route.fulfill({ json: { id: ptyID } })
      if (route.request().method() !== "DELETE") return route.fallback()
      await release.promise
      alive = false
      await route.fulfill({ json: true })
    })
    await page.routeWebSocket(`**/pty/${ptyID}/connect?*`, () => {
      connected = true
    })
    // The route mock returns a finite event body. For this connected-client
    // scenario keep the stream open after delivering that body, instead of
    // triggering resync while the user is confirming the replacement.
    await page.addInitScript(() => {
      const fetchResponse = window.fetch.bind(window)
      window.fetch = async (input, init) => {
        const response = await fetchResponse(input, init)
        if (!response.headers.get("content-type")?.startsWith("text/event-stream") || !response.body) return response
        const reader = response.body.getReader()
        let ended = false
        return new Response(
          new ReadableStream<Uint8Array>({
            async pull(controller) {
              if (ended) return
              const part = await reader.read()
              if (part.done) ended = true
              else controller.enqueue(part.value)
            },
            cancel: () => reader.cancel(),
          }),
          { status: response.status, headers: response.headers },
        )
      }
    })
    await page.goto("/workbench")
    const assistant = page.getByRole("tab", { name: "ASSISTANT", exact: true })
    const alpha = page.getByRole("tab", { name: "ALPHA", exact: true })
    const beta = page.getByRole("tab", { name: "BETA", exact: true })
    const panel = page.locator('[data-panel-id="general-3"]')
    const terminal = panel.locator("[data-split-terminal]")
    const dialog = page.getByRole("dialog", { name: "Overwrite Panel Session" })
    await assistant.click()
    await expect(panel.getByText(original.title, { exact: true })).toBeVisible()
    await expect(terminal).toBeVisible()
    await expect.poll(() => connected).toBe(true)

    let deleteRequest: Request | undefined
    try {
      await navigateWorkbench(page, `/workbench?session=${generalSession.id}`)
      await expect(dialog.getByText(/Panel #3/)).toBeVisible()
      const [deleting] = await Promise.all([
        page.waitForRequest(
          (request) => request.method() === "DELETE" && new URL(request.url()).pathname === `/pty/${ptyID}`,
          {
            timeout: 10_000,
          },
        ),
        dialog.getByRole("button", { name: "Confirm", exact: true }).click(),
      ])
      deleteRequest = deleting
      expect(alive).toBe(true)
      if (interruption === "reselect original") {
        await navigateWorkbench(page, `/workbench?session=${original.id}`)
        // The old session is no longer bound. Reselecting it must not
        // silently activate a Panel whose terminal is being destroyed.
        await expect(dialog.getByText(/Panel #3/)).toBeVisible()
        await expect(page).toHaveURL(new RegExp(`session=${original.id}$`))
      } else if (interruption === "select another") {
        await navigateWorkbench(page, `/workbench?session=${sessions[2].id}`)
        await expect(beta).toHaveAttribute("aria-selected", "true")
        await expect(page).toHaveURL(/\/workbench$/)
      } else {
        await navigateWorkbench(page, "/workbench")
        await alpha.click()
      }
    } finally {
      release.resolve()
    }
    expect((await deleteRequest?.response())?.ok()).toBe(true)
    expect(alive).toBe(false)
    if (interruption === "reselect original") {
      await expect(page).toHaveURL(new RegExp(`session=${original.id}$`))
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click()
    } else {
      await expect(interruption === "select another" ? beta : alpha).toHaveAttribute("aria-selected", "true")
      await assistant.click()
    }
    await expect(page).toHaveURL(/\/workbench$/)
    await expect(panel.getByText(generalSession.title, { exact: true })).toBeVisible()
    await expect(terminal).toHaveCount(0)
    const saved = () =>
      page.evaluate(() => {
        const general = JSON.parse(localStorage.getItem("workbench") ?? "{}").spaces?.[""]
        const panel = general?.panels.find((panel: { id: string }) => panel.id === "general-3")
        return {
          activePanelID: general?.activePanelID,
          boundSessionId: panel?.boundSessionId,
          splitTerminal: panel?.splitTerminal,
          splitPtyId: panel?.splitPtyId,
        }
      })
    await expect.poll(saved).toEqual({
      activePanelID: "general-3",
      boundSessionId: generalSession.id,
      splitTerminal: false,
      splitPtyId: undefined,
    })
    expect(
      requests.filter((request) => request.method === "POST" && /^\/(?:pty$|session(?:$|\/))/.test(request.path)),
    ).toEqual([])
    expect(errors).toEqual([])
  })
}
