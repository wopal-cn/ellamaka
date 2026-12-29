import { linkDevLaunchers } from "./source-fixture"
import { expect, test } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  childEnvironment,
  ensureEnvironmentDirectories,
  environmentPaths,
  type EnvironmentPaths,
} from "../../src/dev/environment"
import { identityState, processTable, type ProcessRecord } from "../../src/dev/processes"
import {
  devRuntimeEnv,
  publish,
  readRegistration,
  requireStopped,
  serviceFacts,
  startBackend,
  startService,
  stopService,
  type DesktopLauncher,
  type Registration,
} from "../../src/dev/services"
import type { Source } from "../../src/dev/source"

const yieldTurn = () => new Promise<void>((resolve) => setImmediate(resolve))

async function waitFor<T>(read: () => T | undefined, label: string, timeoutMs = 8000): Promise<T> {
  const deadline = performance.now() + timeoutMs
  for (;;) {
    const value = read()
    if (value !== undefined) return value
    if (performance.now() >= deadline) throw new Error(`Timed out waiting for ${label}`)
    await yieldTurn()
  }
}

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ellamaka-dev-services-")))
  mkdirSync(join(root, ".wopal-space"))
  const paths = environmentPaths(root, "qa")
  return { root, paths, [Symbol.dispose]: () => rmSync(root, { recursive: true, force: true }) }
}

function fixtureSource(root: string, name: string, options: { frontend?: boolean } = {}) {
  const worktree = join(root, name)
  linkDevLaunchers(worktree)
  const source = join(worktree, "packages/opencode/src")
  const frontend = join(worktree, "packages/ellamaka-app")
  for (const dir of [
    source,
    frontend,
    join(worktree, "packages/ellamaka-cordis/src/runtime"),
    join(worktree, "node_modules/@opentui/solid/scripts"),
  ]) {
    mkdirSync(dir, { recursive: true })
  }
  writeFileSync(join(worktree, "packages/ellamaka-cordis/src/runtime/preload.ts"), "export {}")
  writeFileSync(join(worktree, "node_modules/@opentui/solid/scripts/preload.ts"), "export {}")
  writeFileSync(
    join(source, "index.ts"),
    `
    import { existsSync, readFileSync, appendFileSync } from "node:fs"
    import { join } from "node:path"
    if (!Bun.argv.includes("serve")) {
      const file = join(process.cwd(), ".tui-exit")
      const code = existsSync(file) ? Number(readFileSync(file, "utf8").trim()) : 0
      process.exit(Number.isInteger(code) ? code : 0)
    }
    const port = Number(Bun.argv[Bun.argv.indexOf("--port") + 1])
    appendFileSync(join(process.cwd(), ".backend-starts"), process.pid + "\\n")
    const server = Bun.serve({ hostname: "127.0.0.1", port, fetch: () => Response.json({ pid: process.pid, home: process.env.WOPAL_HOME, cwd: process.cwd() }) })
    process.on("SIGTERM", async () => { await server.stop(true); process.exit(0) })
  `,
  )
  writeFileSync(join(frontend, "package.json"), '{"name":"app-fixture","type":"module"}')
  writeFileSync(join(frontend, "index.html"), "<p>Frontend fixture</p>")
  writeFileSync(
    join(frontend, "vite.config.ts"),
    `export default { server: { proxy: { '/global': { target: process.env.ELLAMAKA_DSH_PROXY_TARGET } } } }`,
  )
  if (options.frontend !== false) {
    mkdirSync(join(frontend, "node_modules"))
    symlinkSync(
      realpathSync(join(import.meta.dir, "../../../../node_modules/vite")),
      join(frontend, "node_modules/vite"),
    )
  }
  return { worktree, branch: "fixture", commit: "1".repeat(40) } satisfies Source
}

function registration(
  paths: EnvironmentPaths,
  service: Registration["service"],
  processes: ProcessRecord[],
  listeners: Registration["listeners"] = [],
  extra: Partial<Registration> = {},
): Registration {
  return {
    version: 1,
    service,
    worktree: paths.owner,
    branch: "fixture",
    commit: "0".repeat(40),
    options: { debug: false, cdpDebug: false },
    processes,
    listeners,
    operation: null,
    ...extra,
  }
}

async function cleanupProcesses(records: readonly ProcessRecord[]) {
  for (const owner of records) {
    if (identityState(owner) === "live") process.kill(-(owner.group ?? owner.pid), "SIGKILL")
  }
  for (const owner of records) {
    await waitFor(() => (identityState(owner) === "gone" ? true : undefined), `${owner.role} gone`)
  }
}

test("registration validation distinguishes never-started, stopped, damaged, and unknown ownership", async () => {
  using temp = fixture()
  await ensureEnvironmentDirectories(temp.paths)
  expect(readRegistration(temp.paths, "web")).toBeUndefined()
  expect(serviceFacts(temp.paths, "web").state).toBe("stopped")
  requireStopped(temp.paths)
  mkdirSync(join(temp.paths.runtime, "web.json"), { recursive: true })
  expect(() => readRegistration(temp.paths, "web")).toThrow("invalid registration path")
  rmSync(join(temp.paths.runtime, "web.json"), { recursive: true })

  writeFileSync(join(temp.paths.runtime, "web.started"), "1")
  expect(() => readRegistration(temp.paths, "web")).toThrow("registration is missing")
  expect(serviceFacts(temp.paths, "web").state).toBe("unknown")
  expect(() => requireStopped(temp.paths)).toThrow("web")

  writeFileSync(join(temp.paths.runtime, "web.json"), "{not-json")
  expect(serviceFacts(temp.paths, "web").state).toBe("unknown")
  writeFileSync(
    join(temp.paths.runtime, "web.json"),
    JSON.stringify({ ...registration(temp.paths, "web", []), service: "desktop" }),
  )
  expect(serviceFacts(temp.paths, "web").state).toBe("unknown")
  writeFileSync(
    join(temp.paths.runtime, "web.json"),
    JSON.stringify({ ...registration(temp.paths, "web", []), version: 2 }),
  )
  expect(serviceFacts(temp.paths, "web").state).toBe("unknown")
  writeFileSync(
    join(temp.paths.runtime, "web.json"),
    JSON.stringify({
      ...registration(temp.paths, "web", []),
      listeners: [{ role: "backend", host: "0.0.0.0", port: 1 }],
    }),
  )
  expect(serviceFacts(temp.paths, "web").state).toBe("unknown")
  writeFileSync(
    join(temp.paths.runtime, "web.json"),
    JSON.stringify(registration(temp.paths, "web", [], [], { operation: "starting" })),
  )
  expect(serviceFacts(temp.paths, "web").state).toBe("unknown")

  const target = join(temp.root, "linked.json")
  writeFileSync(target, JSON.stringify(registration(temp.paths, "web", [])))
  rmSync(join(temp.paths.runtime, "web.json"))
  symlinkSync(target, join(temp.paths.runtime, "web.json"))
  expect(serviceFacts(temp.paths, "web").state).toBe("unknown")
  rmSync(join(temp.paths.runtime, "web.json"))
  writeFileSync(join(temp.paths.runtime, "web.json"), JSON.stringify(registration(temp.paths, "web", [])))
  expect(serviceFacts(temp.paths, "web")).toMatchObject({ state: "stopped", live: [] })
  writeFileSync(
    join(temp.paths.runtime, "web.json"),
    JSON.stringify(registration(temp.paths, "web", [], [], { operation: "stopping" })),
  )
  expect(serviceFacts(temp.paths, "web").state).toBe("unknown")
  await expect(stopService(temp.paths, "web", true)).rejects.toThrow("web")
  expect(existsSync(join(temp.paths.logs, "web"))).toBe(true)
})

test("stop refuses unknown state, keeps logs on failure, and rejects linked log directories", async () => {
  using temp = fixture()
  await ensureEnvironmentDirectories(temp.paths)
  writeFileSync(join(temp.paths.logs, "web", "backend.log"), "diagnostic")
  writeFileSync(join(temp.paths.logs, "desktop", "desktop.log"), "other service")
  mkdirSync(join(temp.paths.home, "logs"), { recursive: true })
  writeFileSync(join(temp.paths.home, "logs", "dsh.log"), "shared")
  writeFileSync(join(temp.paths.runtime, "web.json"), "damaged")
  await expect(stopService(temp.paths, "web", true)).rejects.toThrow("web")
  expect(readFileSync(join(temp.paths.logs, "web", "backend.log"), "utf8")).toBe("diagnostic")
  rmSync(join(temp.paths.runtime, "web.json"))
  await stopService(temp.paths, "web", true)
  expect(existsSync(join(temp.paths.logs, "web"))).toBe(false)
  expect(readFileSync(join(temp.paths.logs, "desktop", "desktop.log"), "utf8")).toBe("other service")
  expect(readFileSync(join(temp.paths.home, "logs", "dsh.log"), "utf8")).toBe("shared")

  const outside = join(temp.root, "outside-logs")
  mkdirSync(outside)
  writeFileSync(join(outside, "sentinel"), "keep")
  mkdirSync(join(temp.paths.logs, "web"), { recursive: true })
  rmSync(join(temp.paths.logs, "web"), { recursive: true })
  symlinkSync(outside, join(temp.paths.logs, "web"))
  await expect(stopService(temp.paths, "web", true)).rejects.toThrow("invalid log directory")
  expect(readFileSync(join(outside, "sentinel"), "utf8")).toBe("keep")
  await stopService(temp.paths, "web", false)
})

test("backend start refuses an occupied port without touching the foreign listener", async () => {
  using temp = fixture()
  await ensureEnvironmentDirectories(temp.paths)
  const occupied = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("sentinel") })
  try {
    const record = registration(temp.paths, "web", [], [{ role: "backend", host: "127.0.0.1", port: occupied.port! }], {
      operation: "starting",
    })
    await expect(startBackend(temp.paths, record)).rejects.toThrow("already occupied")
    expect(await (await fetch(`http://127.0.0.1:${occupied.port}`)).text()).toBe("sentinel")
    expect(record.processes).toEqual([])
  } finally {
    await occupied.stop(true)
  }
})

test("partial Web startup failure cleans only its processes, keeps diagnostics, and allows retry", async () => {
  using temp = fixture()
  const registered: ProcessRecord[] = []
  const launchDesktop: DesktopLauncher = () => {
    throw new Error("fixture must not launch Desktop")
  }
  const sentinel = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("outside") })
  try {
    const broken = fixtureSource(temp.root, "broken-source", { frontend: false })
    const healthy = fixtureSource(temp.root, "healthy-source")
    await ensureEnvironmentDirectories(temp.paths)
    await expect(
      startService(temp.paths, broken, "web", { debug: false, cdpDebug: false }, launchDesktop),
    ).rejects.toThrow()
    const failed = serviceFacts(temp.paths, "web")
    expect(failed.state).toBe("stopped")
    expect(failed.record?.operation).toBeNull()
    expect(existsSync(join(temp.paths.logs, "web", "backend.log"))).toBe(true)
    expect(await (await fetch(`http://127.0.0.1:${sentinel.port}`)).text()).toBe("outside")
    const { record } = await startService(temp.paths, healthy, "web", { debug: false, cdpDebug: false }, launchDesktop)
    if (!record) throw new Error("Missing Web record")
    registered.push(...record.processes)
    expect(serviceFacts(temp.paths, "web").state).toBe("running")
    await stopService(temp.paths, "web", false)
    expect(serviceFacts(temp.paths, "web").state).toBe("stopped")
  } finally {
    try {
      const facts = serviceFacts(temp.paths, "web")
      await cleanupProcesses([...registered, ...facts.live])
    } finally {
      await sentinel.stop(true)
    }
  }
})

test("services coexist in one environment, reject mixed checkouts, and stop independently", async () => {
  using temp = fixture()
  const registered: ProcessRecord[] = []
  const source = fixtureSource(temp.root, "source-a")
  const other = fixtureSource(temp.root, "source-b")
  const launchDesktop: DesktopLauncher = async (paths, record, launch) => {
    const sidecar = record.listeners.find(({ role }) => role === "sidecar")!
    const renderer = record.listeners.find(({ role }) => role === "renderer")!
    await launch({
      argv: [
        process.execPath,
        "--no-env-file",
        "-e",
        `
        const servers = [
          Bun.serve({ hostname: "127.0.0.1", port: ${sidecar.port}, fetch: () => new Response("sidecar") }),
          Bun.serve({ hostname: "127.0.0.1", port: ${renderer.port}, fetch: () => new Response("renderer") }),
        ]
        process.on("SIGTERM", async () => { await Promise.all(servers.map((server) => server.stop(true))); process.exit(0) })
        setInterval(() => {}, 1000)
      `,
      ],
      cwd: paths.space,
      env: childEnvironment(paths, "desktop"),
      log: join(paths.logs, "desktop", "desktop.log"),
    })
  }
  try {
    await ensureEnvironmentDirectories(temp.paths)
    const web = await startService(temp.paths, source, "web", { debug: false, cdpDebug: false }, launchDesktop)
    if (!web.record) throw new Error("Missing Web record")
    registered.push(...web.record.processes)
    const repeated = await startService(temp.paths, source, "web", { debug: false, cdpDebug: false }, launchDesktop)
    expect(repeated.record?.processes).toEqual(web.record.processes)
    expect(serviceFacts(temp.paths, "web").state).toBe("running")
    const desktop = await startService(temp.paths, source, "desktop", { debug: false, cdpDebug: false }, launchDesktop)
    if (!desktop.record) throw new Error("Missing Desktop record")
    registered.push(...desktop.record.processes)
    expect(serviceFacts(temp.paths, "desktop").state).toBe("running")
    await expect(
      startService(temp.paths, other, "desktop", { debug: false, cdpDebug: false }, launchDesktop),
    ).rejects.toThrow("stop all services")
    await expect(
      startService(temp.paths, other, "tui", { debug: false, cdpDebug: false }, launchDesktop),
    ).rejects.toThrow("stop all services")
    await stopService(temp.paths, "desktop", true)
    expect(serviceFacts(temp.paths, "desktop").state).toBe("stopped")
    expect(serviceFacts(temp.paths, "web").state).toBe("running")
    expect(existsSync(join(temp.paths.logs, "desktop"))).toBe(false)
    expect(existsSync(join(temp.paths.logs, "web", "backend.log"))).toBe(true)

    const tui = await startService(temp.paths, source, "tui", { debug: false, cdpDebug: false }, launchDesktop)
    if (!tui.record || !tui.exited) throw new Error("Missing TUI exit evidence")
    registered.push(...tui.record.processes)
    expect(await tui.exited).toBe(0)
    await waitFor(
      () => (serviceFacts(temp.paths, "tui").state === "stopped" ? true : undefined),
      "TUI stopped after normal exit",
    )
    writeFileSync(join(temp.paths.space, ".tui-exit"), "7")
    const failedTui = await startService(temp.paths, source, "tui", { debug: false, cdpDebug: false }, launchDesktop)
    if (!failedTui.record || !failedTui.exited) throw new Error("Missing TUI exit evidence")
    registered.push(...failedTui.record.processes)
    expect(await failedTui.exited).toBe(7)
    expect(serviceFacts(temp.paths, "web").state).toBe("running")
    await stopService(temp.paths, "web", false)
    expect(serviceFacts(temp.paths, "web").state).toBe("stopped")

    // Once every service stopped, the same environment accepts the other
    // registered worktree and records it as the active source.
    const switched = await startService(temp.paths, other, "desktop", { debug: false, cdpDebug: false }, launchDesktop)
    if (!switched.record) throw new Error("Missing switched Desktop record")
    registered.push(...switched.record.processes)
    expect(switched.record.worktree).toBe(other.worktree)
    expect(serviceFacts(temp.paths, "desktop").record?.worktree).toBe(other.worktree)
    await stopService(temp.paths, "desktop", false)
  } finally {
    const facts = serviceFacts(temp.paths, "web")
    const desktopFacts = serviceFacts(temp.paths, "desktop")
    const tuiFacts = serviceFacts(temp.paths, "tui")
    await cleanupProcesses([...registered, ...facts.live, ...desktopFacts.live, ...tuiFacts.live])
  }
}, 30_000)

test("a live foreign PID with a stale start identity is treated gone and is never signalled", async () => {
  using temp = fixture()
  await ensureEnvironmentDirectories(temp.paths)
  const foreign = Bun.spawn([process.execPath, "--no-env-file", "-e", "setInterval(() => {}, 1000)"], {
    stdio: ["ignore", "ignore", "ignore"],
  })
  try {
    const row = processTable().get(foreign.pid)!
    expect(row).toBeDefined()
    publish(temp.paths, {
      version: 1,
      service: "web",
      worktree: temp.root,
      branch: "fixture",
      commit: "0".repeat(40),
      options: { debug: false, cdpDebug: false },
      processes: [{ role: "web", pid: foreign.pid, startIdentity: "stale identity" }],
      listeners: [],
      operation: null,
    })
    expect(serviceFacts(temp.paths, "web").state).toBe("stopped")
    requireStopped(temp.paths)
    await stopService(temp.paths, "web", false)
    expect(processTable().get(foreign.pid)).toBeDefined()
    expect(processTable().get(foreign.pid)!.zombie).toBe(false)
  } finally {
    foreign.kill("SIGKILL")
    await foreign.exited
  }
})

test("devRuntimeEnv restores legacy debug, plugin log, models fallback, and Desktop install command contracts", () => {
  using temp = fixture()
  const worktree = join(temp.root, "wt")
  mkdirSync(join(worktree, ".ci"), { recursive: true })
  mkdirSync(join(worktree, "packages", "opencode", "src"), { recursive: true })
  expect(devRuntimeEnv(temp.paths, worktree, "web", false)).toEqual({})
  expect(devRuntimeEnv(temp.paths, worktree, "desktop", false)).toEqual({ ELLAMAKA_LOG_LEVEL: "INFO" })

  const models = join(worktree, ".ci", "models.json")
  const entry = join(worktree, "packages", "opencode", "src", "index.ts")
  writeFileSync(models, "{}\n")
  writeFileSync(entry, "export {}\n")
  expect(devRuntimeEnv(temp.paths, worktree, "web", false)).toEqual({ ELLAMAKA_MODELS_FALLBACK_PATH: models })
  expect(devRuntimeEnv(temp.paths, worktree, "web", true)).toEqual({
    ELLAMAKA_MODELS_FALLBACK_PATH: models,
    WOPAL_PLUGIN_LOG_LEVEL: "debug",
    WOPAL_PLUGIN_LOG_FILE: join(temp.paths.logs, "web", "wopal-plugins-debug.log"),
  })
  expect(devRuntimeEnv(temp.paths, worktree, "tui", true)).toEqual({
    ELLAMAKA_MODELS_FALLBACK_PATH: models,
    WOPAL_PLUGIN_LOG_LEVEL: "debug",
    WOPAL_PLUGIN_LOG_FILE: join(temp.paths.logs, "tui", "wopal-plugins-debug.log"),
  })
  const desktopDebug = devRuntimeEnv(temp.paths, worktree, "desktop", true)
  expect(desktopDebug).toMatchObject({
    ELLAMAKA_MODELS_FALLBACK_PATH: models,
    ELLAMAKA_LOG_LEVEL: "DEBUG",
    WOPAL_PLUGIN_LOG_LEVEL: "debug",
    WOPAL_PLUGIN_LOG_FILE: join(temp.paths.logs, "desktop", "wopal-plugins-debug.log"),
  })
  expect(desktopDebug.ELLAMAKA_DSH_INSTALL_COMMAND).toEndWith(` ${entry}`)
  expect(desktopDebug.ELLAMAKA_DEV_DEBUG).toBeUndefined()

  const spacedWorktree = join(temp.root, "wt with space")
  mkdirSync(join(spacedWorktree, "packages", "opencode", "src"), { recursive: true })
  writeFileSync(join(spacedWorktree, "packages", "opencode", "src", "index.ts"), "export {}\n")
  expect(devRuntimeEnv(temp.paths, spacedWorktree, "desktop", false).ELLAMAKA_DSH_INSTALL_COMMAND).toBeUndefined()
})

test("web --backend-only and --with-doc run without frontend and stop Scalar together with Web", async () => {
  using temp = fixture()
  const registered: ProcessRecord[] = []
  const launchDesktop: DesktopLauncher = () => {
    throw new Error("must not launch Desktop")
  }
  try {
    const source = fixtureSource(temp.root, "source-doc", { frontend: false })
    mkdirSync(join(source.worktree, "scripts"), { recursive: true })
    writeFileSync(
      join(source.worktree, "scripts", "scalar-doc.ts"),
      `
      const host = process.env.SCALAR_HOST || "127.0.0.1"
      const port = Number(process.env.SCALAR_PORT)
      const api = process.env.SCALAR_API
      const server = Bun.serve({
        hostname: host,
        port,
        fetch: (req) => new URL(req.url).pathname === "/api/doc.json" ? Response.json({ api }) : new Response("ok"),
      })
      process.on("SIGTERM", async () => { await server.stop(true); process.exit(0) })
    `,
    )
    await ensureEnvironmentDirectories(temp.paths)
    const started = await startService(
      temp.paths,
      source,
      "web",
      { debug: false, cdpDebug: false, backendOnly: true, withDoc: true },
      launchDesktop,
    )
    if (!started.record) throw new Error("Missing Web record")
    registered.push(...started.record.processes)
    expect(started.record.processes.map(({ role }) => role).sort()).toEqual(["backend", "doc", "watcher"])
    expect(started.record.listeners.map(({ role }) => role).sort()).toEqual(["backend", "doc"])
    expect(serviceFacts(temp.paths, "web").state).toBe("running")
    const backend = started.record.listeners.find(({ role }) => role === "backend")!
    const doc = started.record.listeners.find(({ role }) => role === "doc")!
    // Under bun test, startService uses ephemeral ports so tests never hijack live dev ports.
    expect(backend.port).not.toBe(4096)
    expect(doc.port).not.toBe(4100)
    expect(await (await fetch(`http://127.0.0.1:${doc.port}/api/doc.json`)).json()).toEqual({
      api: `http://127.0.0.1:${backend.port}`,
    })
    await stopService(temp.paths, "web", false)
    expect(serviceFacts(temp.paths, "web").state).toBe("stopped")
    for (const owner of started.record.processes) expect(identityState(owner)).toBe("gone")
  } finally {
    const facts = serviceFacts(temp.paths, "web")
    await cleanupProcesses([...registered, ...facts.live])
  }
}, 30_000)

test("tui --attach starts Web when stopped and attaches to the environment's backend listener", async () => {
  using temp = fixture()
  const registered: ProcessRecord[] = []
  const launchDesktop: DesktopLauncher = () => {
    throw new Error("must not launch Desktop")
  }
  try {
    const source = fixtureSource(temp.root, "source-attach")
    writeFileSync(
      join(source.worktree, "packages/opencode/src/index.ts"),
      `
      import { writeFileSync } from "node:fs"
      import { join } from "node:path"
      if (Bun.argv.includes("attach")) {
        writeFileSync(join(process.cwd(), ".attach-args"), JSON.stringify(Bun.argv.slice(Bun.argv.indexOf("attach"))))
        process.exit(0)
      }
      const port = Number(Bun.argv[Bun.argv.indexOf("--port") + 1])
      const server = Bun.serve({ hostname: "127.0.0.1", port, fetch: () => Response.json({ pid: process.pid }) })
      process.on("SIGTERM", async () => { await server.stop(true); process.exit(0) })
    `,
    )
    await ensureEnvironmentDirectories(temp.paths)
    const attached = await startService(
      temp.paths,
      source,
      "tui",
      { debug: false, cdpDebug: false, attach: true },
      launchDesktop,
    )
    expect(await attached.exited).toBe(0)
    const webFacts = serviceFacts(temp.paths, "web")
    expect(webFacts.state).toBe("running")
    registered.push(...(webFacts.record?.processes ?? []))
    const backend = webFacts.record!.listeners.find(({ role }) => role === "backend")!
    expect(JSON.parse(readFileSync(join(temp.paths.space, ".attach-args"), "utf8"))).toEqual([
      "attach",
      `http://127.0.0.1:${backend.port}`,
      "--dir",
      temp.paths.space,
    ])
    await stopService(temp.paths, "web", false)
  } finally {
    const facts = serviceFacts(temp.paths, "web")
    await cleanupProcesses([...registered, ...facts.live])
  }
}, 30_000)

test("tui --cwd sets both process cwd/PWD and attach --dir", async () => {
  using temp = fixture()
  const registered: ProcessRecord[] = []
  const launchDesktop: DesktopLauncher = () => {
    throw new Error("must not launch Desktop")
  }
  try {
    const customCwd = join(temp.root, "custom-project")
    mkdirSync(customCwd, { recursive: true })
    const source = fixtureSource(temp.root, "source-cwd")
    writeFileSync(
      join(source.worktree, "packages/opencode/src/index.ts"),
      `
      import { writeFileSync } from "node:fs"
      import { join } from "node:path"
      if (Bun.argv.includes("serve")) {
        const port = Number(Bun.argv[Bun.argv.indexOf("--port") + 1])
        const server = Bun.serve({ hostname: "127.0.0.1", port, fetch: () => Response.json({ pid: process.pid }) })
        process.on("SIGTERM", async () => { await server.stop(true); process.exit(0) })
      } else {
        const mode = Bun.argv.includes("attach") ? "attach" : "inproc"
        writeFileSync(join(process.cwd(), ".cwd-" + mode), JSON.stringify({ cwd: process.cwd(), pwd: process.env.PWD, args: Bun.argv.slice(Bun.argv.indexOf("attach")) }))
        process.exit(0)
      }
    `,
    )
    await ensureEnvironmentDirectories(temp.paths)
    const inproc = await startService(
      temp.paths,
      source,
      "tui",
      { debug: false, cdpDebug: false, cwd: customCwd },
      launchDesktop,
    )
    expect(await inproc.exited).toBe(0)
    expect(JSON.parse(readFileSync(join(customCwd, ".cwd-inproc"), "utf8"))).toMatchObject({
      cwd: customCwd,
      pwd: customCwd,
    })

    const attached = await startService(
      temp.paths,
      source,
      "tui",
      { debug: false, cdpDebug: false, attach: true, cwd: customCwd },
      launchDesktop,
    )
    expect(await attached.exited).toBe(0)
    const webFacts = serviceFacts(temp.paths, "web")
    registered.push(...(webFacts.record?.processes ?? []))
    const backend = webFacts.record!.listeners.find(({ role }) => role === "backend")!
    expect(JSON.parse(readFileSync(join(customCwd, ".cwd-attach"), "utf8"))).toEqual({
      cwd: customCwd,
      pwd: customCwd,
      args: ["attach", `http://127.0.0.1:${backend.port}`, "--dir", customCwd],
    })
    await expect(
      startService(
        temp.paths,
        source,
        "tui",
        { debug: false, cdpDebug: false, cwd: join(temp.root, "missing") },
        launchDesktop,
      ),
    ).rejects.toThrow("TUI cwd")
    await stopService(temp.paths, "web", false)
  } finally {
    const facts = serviceFacts(temp.paths, "web")
    await cleanupProcesses([...registered, ...facts.live])
  }
}, 30_000)

test("concurrent start and stop on the same environment serialize via the operation lock without overwriting registrations", async () => {
  using temp = fixture()
  const launched: ProcessRecord[] = []
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let launchCount = 0
  const source = fixtureSource(temp.root, "source-concurrent")
  const desktop: DesktopLauncher = async (_paths, _record, launch) => {
    launchCount++
    const owner = await launch({
      argv: [process.execPath, "-e", "setInterval(() => {}, 10000)"],
      cwd: temp.paths.space,
      env: childEnvironment(temp.paths, "desktop"),
      log: join(temp.paths.logs, "desktop", `launch-${launchCount}.log`),
    })
    launched.push(owner)
    entered.resolve()
    await release.promise
  }
  try {
    await ensureEnvironmentDirectories(temp.paths)
    const first = startService(temp.paths, source, "desktop", { debug: false, cdpDebug: false }, desktop)
    await entered.promise
    // A second start and a stop must both fail fast instead of racing the live launch.
    await expect(
      startService(temp.paths, source, "desktop", { debug: false, cdpDebug: false }, desktop),
    ).rejects.toThrow("another dev operation")
    await expect(stopService(temp.paths, "desktop", false)).rejects.toThrow("another dev operation")
    release.resolve()
    const started = await first
    expect(launchCount).toBe(1)
    expect(started.record.processes).toEqual(launched)
    expect(serviceFacts(temp.paths, "desktop").record?.processes).toEqual(launched)
    expect(existsSync(join(temp.paths.parent, ".locks"))).toBe(false)
    await stopService(temp.paths, "desktop", false)
    for (const owner of launched) expect(identityState(owner)).toBe("gone")
  } finally {
    release.resolve()
    await cleanupProcesses(launched)
  }
}, 30_000)

test("tui --attach failure stops an auto-started Web but leaves an already running Web intact", async () => {
  using temp = fixture()
  const registered: ProcessRecord[] = []
  const launchDesktop: DesktopLauncher = () => {
    throw new Error("must not launch Desktop")
  }
  try {
    const customCwd = join(temp.root, "attach-cwd")
    mkdirSync(customCwd, { recursive: true })
    const arm = join(temp.root, "drop-cwd")
    writeFileSync(arm, "1")
    const source = fixtureSource(temp.root, "source-attach-fail")
    writeFileSync(
      join(source.worktree, "packages/opencode/src/index.ts"),
      `
      import { existsSync, rmSync } from "node:fs"
      if (Bun.argv.includes("serve")) {
        if (existsSync(${JSON.stringify(arm)})) {
          rmSync(${JSON.stringify(arm)}, { force: true })
          rmSync(${JSON.stringify(customCwd)}, { recursive: true, force: true })
        }
        const port = Number(Bun.argv[Bun.argv.indexOf("--port") + 1])
        const server = Bun.serve({ hostname: "127.0.0.1", port, fetch: () => Response.json({ pid: process.pid }) })
        process.on("SIGTERM", async () => { await server.stop(true); process.exit(0) })
      } else {
        process.exit(0)
      }
    `,
    )
    await ensureEnvironmentDirectories(temp.paths)

    await expect(
      startService(
        temp.paths,
        source,
        "tui",
        { debug: false, cdpDebug: false, attach: true, cwd: customCwd },
        launchDesktop,
      ),
    ).rejects.toThrow("TUI cwd")
    expect(serviceFacts(temp.paths, "web").state).toBe("stopped")
    expect(serviceFacts(temp.paths, "web").record?.processes.length).toBeGreaterThan(0)
    expect(serviceFacts(temp.paths, "tui").state).toBe("stopped")
    expect(existsSync(join(temp.paths.logs, "web", "backend.log"))).toBe(true)

    const existing = await startService(temp.paths, source, "web", { debug: false, cdpDebug: false }, launchDesktop)
    registered.push(...existing.record.processes)
    // With Web already running, replacing logs/tui with a file fails TUI startup without touching Web.
    rmSync(join(temp.paths.logs, "tui"), { recursive: true, force: true })
    writeFileSync(join(temp.paths.logs, "tui"), "block")
    await expect(
      startService(temp.paths, source, "tui", { debug: false, cdpDebug: false, attach: true }, launchDesktop),
    ).rejects.toThrow()
    expect(serviceFacts(temp.paths, "web").state).toBe("running")
    expect(serviceFacts(temp.paths, "web").record?.processes).toEqual(existing.record.processes)
    await stopService(temp.paths, "web", false)
  } finally {
    const facts = serviceFacts(temp.paths, "web")
    await cleanupProcesses([...registered, ...facts.live])
  }
}, 30_000)
