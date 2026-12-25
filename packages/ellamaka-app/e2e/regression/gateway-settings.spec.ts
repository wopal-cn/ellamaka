import { expect } from "@playwright/test"
import { test } from "../utils/test"
import { mockOpenCodeServer } from "../utils/mock-server"

test("shows the Gateway's catalog error after testing or saving a connection", async ({ page }) => {
  const directory = "/fixtures/gateway"
  const url = "http://127.0.0.1:11435/v1"
  const diagnostic = "The Gateway returned an invalid model catalog"
  await mockOpenCodeServer(page, {
    directory,
    project: { id: "fixture", worktree: directory, time: { created: 1 }, sandboxes: [] },
    provider: { all: [], connected: [], default: {} },
    sessions: [],
    pageMessages: () => ({ items: [] }),
  })
  await page.route("**/provider/wopal/refresh", (route) =>
    route.fulfill({ headers: { "access-control-allow-origin": "*" }, json: { status: "success" } }),
  )
  await page.route(/\/workbench\/settings\/gateway(?:\/test)?$/, async (route) => {
    const headers = { "access-control-allow-origin": "*" }
    if (route.request().method() === "GET") {
      await route.fulfill({
        headers,
        json: { configured: true, baseURL: "http://127.0.0.1:19435/v1", auth: "none", hasKey: false },
      })
      return
    }
    const payload = route.request().postDataJSON()
    expect(payload).toMatchObject({ baseURL: url, auth: "none" })
    expect(payload.key).toBeUndefined()
    await route.fulfill({
      status: 400,
      headers,
      json: { _tag: "GatewayManagementError", code: "invalid_catalog", message: diagnostic },
    })
  })

  await page.goto("/workbench")
  await page.getByRole("button", { name: "Workbench Settings" }).click()
  await page.getByRole("tab", { name: "Providers" }).click()
  await page.getByRole("region", { name: "Wopal Gateway" }).getByRole("button", { name: "Edit", exact: true }).click()
  const form = page.getByRole("dialog")
  await expect(form.getByRole("button", { name: "Disconnect" })).toBeEnabled()
  await form.getByLabel("Base URL").fill(url)

  for (const action of ["Test connection", "Save"]) {
    const method = action === "Test connection" ? "POST" : "PUT"
    const response = page.waitForResponse(
      (res) => res.request().method() === method && res.url().includes("/workbench/settings/gateway"),
    )
    await form.getByRole("button", { name: action, exact: true }).click()
    expect((await response).status()).toBe(400)
    await expect(form.getByRole("status")).toHaveText(diagnostic)
  }
})

test("distinguishes a reachable Gateway with no models from a successful catalog", async ({ page }) => {
  const directory = "/fixtures/gateway-empty"
  await mockOpenCodeServer(page, {
    directory,
    project: { id: "fixture", worktree: directory, time: { created: 1 }, sandboxes: [] },
    provider: { all: [], connected: [], default: {} },
    sessions: [],
    pageMessages: () => ({ items: [] }),
  })
  await page.route("**/provider/wopal/refresh", (route) => route.fulfill({ json: { status: "success" } }))
  await page.route(/\/workbench\/settings\/gateway(?:\/test)?$/, (route) =>
    route.fulfill({
      json:
        route.request().method() === "GET"
          ? { configured: true, baseURL: "http://127.0.0.1:19435/v1", auth: "none", hasKey: false }
          : { modelCount: 0 },
    }),
  )
  await page.goto("/workbench")
  await page.getByRole("button", { name: "Workbench Settings" }).click()
  await page.getByRole("tab", { name: "Providers" }).click()
  const entry = page.getByRole("region", { name: "Wopal Gateway" })
  await expect(entry.getByRole("textbox")).toHaveCount(0)
  await entry.getByRole("button", { name: "Edit", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByRole("switch", { name: "Use API key" })).toBeVisible()
  await dialog.getByRole("button", { name: "Test connection", exact: true }).click()
  await expect(dialog.getByRole("status")).toHaveText("Connection verified, but the Gateway has no available models.")
})
