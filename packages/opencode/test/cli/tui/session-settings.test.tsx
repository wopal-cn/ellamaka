
import { afterEach, expect, spyOn, test } from "bun:test"
import { createTestRenderer } from "@opentui/core/testing"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { Global } from "@wopal/ellamaka-core/global"
import { tmpdir } from "../../fixture/fixture"
import { createTuiResolvedConfig } from "../../fixture/tui-runtime"
import { tui, type TuiHandle } from "../../../src/cli/cmd/tui/app"
import { createEventSource, createFetch, directory, json } from "../../fixture/tui-sdk"
import { TuiPluginRuntime } from "../../../src/cli/cmd/tui/plugin/runtime"

const model = { providerID: "test", modelID: "alpha" }
const alternate = { providerID: "test", modelID: "beta" }
const time = { created: 1, updated: 1 }
const sessions = [
  { id: "ses_tui_alpha", projectID: "proj_test", slug: "alpha", title: "Alpha chat", directory, version: "test", time, settings: { model, sandboxMode: "read-only", variants: { [JSON.stringify(["test", "alpha"])]: "xhigh" } } },
  { id: "ses_tui_beta", projectID: "proj_test", slug: "beta", title: "Beta chat", directory, version: "test", time, settings: { model: alternate, variants: { [JSON.stringify(["test", "beta"])]: "default" } } },
]
const alphaHistory = {
  info: { id: "msg_alpha", sessionID: sessions[0].id, role: "user", time: { created: 2 }, agent: "build", model: { ...model, variant: "low" } },
  parts: [{ id: "prt_alpha", sessionID: sessions[0].id, messageID: "msg_alpha", type: "text", text: "Earlier alpha" }],
}
const models = {
  alpha: { id: "alpha", name: "Fixture Alpha Reasoning Model With Long Name", variants: { low: {}, xhigh: {} }, capabilities: { reasoning: true }, limit: { context: 200000 } },
  beta: { id: "beta", name: "Fixture Beta", variants: { low: {}, xhigh: {} }, capabilities: { reasoning: true }, limit: { context: 200000 } },
}
type TestRenderer = Awaited<ReturnType<typeof createTestRenderer>>
type TestTarget = Awaited<ReturnType<typeof tmpdir>>
let active: { app?: TuiHandle; renderer?: TestRenderer; target?: TestTarget; restore?: () => void } | undefined
let released = false
let release!: () => void

afterEach(async () => {
  if (!released) release?.()
  released = true
  await active?.app?.exit().catch(() => {})
  await active?.app?.done.catch(() => {})
  if (active?.renderer?.renderer.isDestroyed === false) active.renderer.renderer.destroy()
  active?.restore?.()
  await active?.target?.[Symbol.asyncDispose]()
  await TuiPluginRuntime.dispose().catch(() => {})
})

test("keeps chat settings and retries the same draft after a failed send", async () => {
  const target = await tmpdir()
  const saved = { config: Global.Path.config, state: Global.Path.state, temp: Global.Path.tmp }
  const configured = path.join(target.path, "config")
  const state = path.join(target.path, "state")
  const temp = path.join(target.path, "tmp")
  Global.Path.config = configured
  Global.Path.state = state
  Global.Path.tmp = temp
  await mkdir(configured, { recursive: true })
  await mkdir(state, { recursive: true })
  await mkdir(temp, { recursive: true })
  await Bun.write(path.join(state, "kv.json"), JSON.stringify({ animations_enabled: false }))
  const renderer = await createTestRenderer({ width: 110, height: 30, useThread: false })
  const theme = spyOn(renderer.renderer, "waitForThemeMode").mockResolvedValue("dark")
  active = {
    renderer,
    target,
    restore: () => {
      theme.mockRestore()
      Global.Path.config = saved.config
      Global.Path.state = saved.state
      Global.Path.tmp = saved.temp
    },
  }
  const events = createEventSource()
  const bodies: Record<string, unknown>[] = []
  const bodiesPerSession = new Map<string, Record<string, unknown>[]>()
  const settings = new Map(sessions.map((session) => [session.id, structuredClone(session.settings)]))
  const created = { ...sessions[1], id: "ses_tui_new", title: "New chat" }
  let hasCreated = false
  let failPrompt = false
  let receiptMode: "missing" | "unknown" | "saved" = "missing"
  let failAbort = true
  let failSandboxProbe = false
  let aborts = 0
  let reverts = 0
  const base = createFetch((url) => {
    const id = [...sessions, created].find((session) => url.pathname.startsWith("/session/" + session.id))
    if (url.pathname === "/config/providers") return json({ providers: [{ id: "test", name: "Fixture Provider", models }], default: { test: "beta" } })
    if (url.pathname === "/provider") return json({ all: [{ id: "test", name: "Fixture Provider", models }], connected: ["test"], default: { test: "beta" } })
    if (url.pathname === "/agent") return json([{ name: "build", mode: "primary", model: alternate, variant: "xhigh", options: {}, permission: [] }])
    if (url.pathname === "/config") return json({ model: "test/beta" })
    if (url.pathname === "/session") return json([...sessions, ...(hasCreated ? [created] : [])].map((session) => ({ ...session, settings: settings.get(session.id) })))
    if (url.pathname === "/session/status") return json({})
    if (url.pathname === "/question" || url.pathname === "/permission") return json([])
    if (!id) return
    if (url.pathname.endsWith("/message")) return json(id.id === sessions[0].id ? [alphaHistory] : [])
    if (url.pathname.endsWith("/todo") || url.pathname.endsWith("/children") || url.pathname.endsWith("/diff")) return json([])
    if (url.pathname === "/session/" + id.id) return json({ ...id, settings: settings.get(id.id) })
  })
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init)
    const url = new URL(req.url)
    if (failSandboxProbe && url.pathname === "/global/health") throw new Error("network disconnected")
    if (req.method === "POST" && url.pathname === "/session") {
      const body = await req.json() as { settings: typeof created.settings }
      hasCreated = true
      settings.set(created.id, body.settings)
      return json({ ...created, settings: body.settings })
    }
    if (req.method === "PATCH" && url.pathname.startsWith("/session/")) {
      const id = url.pathname.split("/")[2]
      const body = await req.json() as { settings: { variants?: Record<string, string> } }
      const previous = settings.get(id)!
      const next = { ...previous, ...body.settings, variants: { ...previous.variants, ...body.settings.variants } }
      settings.set(id, next)
      return json({ ...[...sessions, created].find((session) => session.id === id), settings: next })
    }
    if (req.method === "POST" && url.pathname.endsWith("/abort")) {
      aborts++
      return failAbort ? json({ message: "interrupt failed" }, { status: 503 }) : json(true)
    }
    if (req.method === "POST" && url.pathname.endsWith("/revert")) {
      reverts++
      return json({ message: "undo failed" }, { status: 503 })
    }
    if (req.method === "POST" && url.pathname.endsWith("/prompt_async")) {
      const body = JSON.parse(await req.text())
      const list = bodiesPerSession.get(url.pathname.split("/")[2]) ?? []
      list.push(body)
      bodiesPerSession.set(url.pathname.split("/")[2], list)
      bodies.push(body)
      if (failPrompt) {
        await new Promise<void>((resolve) => (release = resolve))
        return json({ message: "connection dropped" }, { status: 503 })
      }
      return new Response(null, { status: 204 })
    }
    if (req.method === "GET" && /\/message\/[^/]+$/.test(url.pathname)) {
      if (receiptMode === "missing") return json(null, { status: 404 })
      if (receiptMode === "unknown") return json(null, { status: 503 })
      const body = bodies.find((item) => item.messageID === url.pathname.split("/").at(-1))
      return json({ info: { role: "user" }, parts: body?.parts })
    }
    
    return base.fetch(req)
  }) as typeof globalThis.fetch
  const app = tui({
    url: "http://test",
    renderer: renderer.renderer,
    config: createTuiResolvedConfig({ plugin_enabled: Object.fromEntries(["home-footer","home-tips","sidebar-context","sidebar-mcp","sidebar-lsp","sidebar-todo","sidebar-files","sidebar-footer","plugin-manager","session-v2-debug","which-key"].map((x) => ["internal:" + x, false])) }),
    directory,
    fetch,
    events: events.source,
    args: { sessionID: sessions[0].id },
  })
  active.app = app
  const frame = () => renderer.captureCharFrame()
  const wait = async (ready: () => boolean, message: string) => {
    const deadline = Date.now() + 3_000
    do {
      await renderer.renderOnce()
      if (ready()) return
      await new Promise<void>((resolve) => setImmediate(resolve))
    } while (Date.now() < deadline)
    throw new Error(message + "\n" + frame())
  }
  const emit = (type: string, properties: Record<string, unknown>) => events.emit({ directory: "global", payload: { id: "evt_" + type, type, properties } } as never)
  const command = (name: string) => emit("tui.command.execute", { command: name })
  const submit = async (text: string, id: string, index: number) => {
    await renderer.mockInput.typeText(text)
    renderer.mockInput.pressEnter()
    await wait(() => (bodiesPerSession.get(id)?.length ?? 0) > index, "request was not sent")
    return bodiesPerSession.get(id)![index]!
  }

  await app.ready
  await wait(() => frame().includes("Earlier alpha") && frame().includes("xhigh"), "Session settings were overridden by stale history")
  emit("tui.session.select", { sessionID: sessions[1].id })
  await wait(() => frame().includes("Fixture Beta") && !frame().includes("Earlier alpha"), "Beta did not use its own settings")
  expect(await submit("First in beta", sessions[1].id, 0)).toMatchObject({ model: alternate, variant: "default" })
  expect(bodies[0]).not.toHaveProperty("sandboxMode")
  await wait(() => !frame().includes("First in beta"), "Accepted prompt stayed in the input")

  emit("tui.session.select", { sessionID: sessions[0].id })
  await wait(() => frame().includes("Earlier alpha") && frame().includes("xhigh"), "Alpha did not restore its saved effort")
  failPrompt = true
  await renderer.mockInput.typeText("Keep this draft")
  renderer.mockInput.pressEnter()
  await wait(() => (bodiesPerSession.get(sessions[0].id)?.length ?? 0) === 1, "Failed request was not sent")
  release()
  released = true
  await wait(() => frame().includes("connection dropped") && frame().includes("Keep this draft"), "Failed request did not preserve its draft")
  const alphaBody = bodiesPerSession.get(sessions[0].id)![0]!
  expect(alphaBody).toMatchObject({ model, variant: "xhigh", sandboxMode: "read-only" })
  expect(frame()).toContain("Keep this draft")
  renderer.resize(42, 20)
  await renderer.renderOnce()
  await renderer.renderOnce()
  expect(frame()).toContain("Effort: xhigh")
  expect(frame()).toContain("Sandbox: read-only")

  failPrompt = false
  command("variant.cycle")
  await wait(() => !frame().includes("Effort: xhigh"), "Variant did not change")
  renderer.mockInput.pressEnter()
  await wait(() => bodies.length === 3 && !frame().includes("Keep this draft"), "Retry did not acknowledge the original draft")
  expect(bodies[2]).toMatchObject({ model, variant: "default", sandboxMode: "read-only" })

  renderer.resize(110, 30)
  receiptMode = "unknown"
  failPrompt = true
  released = false
  await renderer.mockInput.typeText("Already accepted")
  renderer.mockInput.pressEnter()
  await wait(() => bodies.length === 4, "Unconfirmed request was not sent")
  release()
  released = true
  await wait(() => frame().includes("connection dropped") && frame().includes("Already accepted"), "Unconfirmed draft was not retained")
  receiptMode = "saved"
  failPrompt = false
  renderer.mockInput.pressEnter()
  await wait(() => !frame().includes("Already accepted"), "Accepted draft was not cleared")
  expect(bodies).toHaveLength(4)
  receiptMode = "missing"

  events.emit({ directory, project: "proj_test", payload: {
    id: "evt_busy",
    type: "session.status",
    properties: { sessionID: sessions[0].id, status: { type: "busy" } },
  } } as never)
  await wait(() => frame().includes("interrupt"), "Session did not become busy")
  command("session.undo")
  await wait(() => frame().includes("Could not undo"), "Undo failure was not shown")
  expect(aborts).toBe(1)
  expect(reverts).toBe(0)
  expect(frame().split("Earlier alpha")).toHaveLength(2)
  failAbort = false
  await renderer.mockInput.typeText("Unsent undo draft")
  command("session.undo")
  await wait(() => reverts === 1, "Undo did not attempt revert after abort")
  expect(frame()).toContain("Unsent undo draft")

  failSandboxProbe = true
  command("sandbox.mode")
  await wait(() => frame().includes("The chat sandbox is unavailable"), "Sandbox network failure was not shown")

  command("session.new")
  await wait(() => !frame().includes("Earlier alpha"), "New chat did not open")
  failPrompt = true
  released = false
  await renderer.mockInput.typeText("New chat retry")
  renderer.mockInput.pressEnter()
  await wait(() => (bodiesPerSession.get(created.id)?.length ?? 0) === 1, "New chat request was not sent")
  release()
  released = true
  await wait(() => frame().includes("connection dropped") && frame().includes("New chat retry"), "New chat draft was lost")
  command("variant.cycle")
  await wait(() => frame().includes("· Default"), "New chat variant did not change")
  failPrompt = false
  renderer.mockInput.pressEnter()
  await wait(() => (bodiesPerSession.get(created.id)?.length ?? 0) === 2, "New chat retry was not sent")
  expect(bodiesPerSession.get(created.id)![1]).toMatchObject({ model: alternate, variant: "default" })
  expect(settings.get(created.id)?.variants[JSON.stringify(["test", "beta"])]).toBe("default")
})

