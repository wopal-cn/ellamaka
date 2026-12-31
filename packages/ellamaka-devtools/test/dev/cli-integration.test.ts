import { linkDevLaunchers } from "./source-fixture"
import { capture, cliFixture, git } from "./cli-fixture"
import { expect, test } from "bun:test"
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { updateGatewaySettings } from "@wopal/wopalspace"
import { createCompatibilityFixture } from "../../../wopalspace/test/fixtures/compatibility/git-space"
import { execute } from "../../src/dev/cli"
import { ensureEnvironmentDirectories, environmentPaths, type EnvironmentPaths } from "../../src/dev/environment"
import { initializeDevEnvironment } from "../../src/dev/ontology"
import { identityState, type ProcessRecord } from "../../src/dev/processes"
import { serviceFacts, startService, stopService } from "../../src/dev/services"

const yieldTurn = () => new Promise<void>((resolve) => setImmediate(resolve))

async function waitFor<T>(read: () => T | undefined, label: string, timeoutMs = 10_000): Promise<T> {
  const deadline = performance.now() + timeoutMs
  for (;;) {
    const value = read()
    if (value !== undefined) return value
    if (performance.now() >= deadline) throw new Error(`Timed out waiting for ${label}`)
    await yieldTurn()
  }
}

function fixtureSource(root: string, name: string) {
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
  writeFileSync(join(worktree, "package.json"), "{}")
  mkdirSync(join(worktree, "node_modules"), { recursive: true })
  writeFileSync(
    join(source, "index.ts"),
    `
    import { existsSync, readFileSync } from "node:fs"
    import { join } from "node:path"
    if (!Bun.argv.includes("serve")) {
      const file = join(process.cwd(), ".tui-exit")
      process.exit(existsSync(file) ? Number(readFileSync(file, "utf8").trim()) || 0 : 0)
    }
    const port = Number(Bun.argv[Bun.argv.indexOf("--port") + 1])
    const server = Bun.serve({ hostname: "127.0.0.1", port, fetch: () => Response.json({ pid: process.pid }) })
    process.on("SIGTERM", async () => {
      await server.stop(true)
      process.exit(0)
    })
  `,
  )
  writeFileSync(join(frontend, "package.json"), '{"name":"app-fixture","type":"module"}')
  writeFileSync(join(frontend, "index.html"), "<p>Frontend fixture</p>")
  writeFileSync(
    join(frontend, "vite.config.ts"),
    `export default { server: { proxy: { '/global': { target: process.env.ELLAMAKA_DSH_PROXY_TARGET } } } }`,
  )
  mkdirSync(join(frontend, "node_modules"))
  symlinkSync(realpathSync(join(import.meta.dir, "../../../../node_modules/vite")), join(frontend, "node_modules/vite"))
  return { worktree, branch: "fixture", commit: "1".repeat(40) }
}

async function cleanupProcesses(paths: EnvironmentPaths, extra: readonly ProcessRecord[]) {
  const registered = [
    ...extra,
    ...(["web", "desktop", "tui"] as const).flatMap((service) => [
      ...(serviceFacts(paths, service).record?.processes ?? []),
      ...serviceFacts(paths, service).live,
    ]),
  ]
  const seen = new Set<number>()
  for (const owner of registered) {
    if (seen.has(owner.pid)) continue
    seen.add(owner.pid)
    if (identityState(owner) !== "gone") {
      try {
        process.kill(-(owner.group ?? owner.pid), "SIGKILL")
      } catch {}
    }
  }
  await waitFor(
    () => (registered.every((owner) => identityState(owner) === "gone") ? true : undefined),
    "CLI fixture cleanup",
  )
}

test("remove refuses active or unknown services", async () => {
  using temp = cliFixture()
  const paths = environmentPaths(temp.space, "qa")
  const source = fixtureSource(temp.root, "source-a")
  const registered: ProcessRecord[] = []
  const launchDesktop = () => {
    throw new Error("fixture must not launch Desktop")
  }
  try {
    await ensureEnvironmentDirectories(paths)
    const started = await startService(paths, source, "web", { debug: false, cdpDebug: false }, launchDesktop)
    if (!started.record) throw new Error("Missing Web record")
    registered.push(...started.record.processes)
    const active = await capture(() => execute(["env", "remove", "qa", "--confirm"], { repo: temp.repo }))
    expect(active.value).toBe(1)
    expect(active.errors.join("\n")).toContain("web")
    expect(existsSync(paths.root)).toBe(true)
    expect(serviceFacts(paths, "web").state).toBe("running")
    const stopping = await capture(() => execute(["--env", "qa", "stop", "web"], { repo: temp.repo }))
    expect(stopping.value).toBe(0)
    expect(stopping.logs[0]).toContain("qa: stopped web (")
    expect(stopping.logs[0]).toContain("logs kept:")
    const stoppedAgain = await capture(() => execute(["--env", "qa", "stop", "all"], { repo: temp.repo }))
    expect(stoppedAgain.value).toBe(0)
    expect(stoppedAgain.logs[0]).toBe("qa: nothing running (web, desktop, tui already stopped)")
    expect(serviceFacts(paths, "web").state).toBe("stopped")

    const removal = await capture(() => execute(["env", "remove", "qa", "--confirm"], { repo: temp.repo }))
    expect(removal.value).toBe(0)
    expect(existsSync(paths.root)).toBe(false)
  } finally {
    await cleanupProcesses(paths, registered)
  }
}, 40_000)

test("remove and switch refuse to run while a start operation holds the environment lock", async () => {
  using temp = cliFixture()
  const paths = environmentPaths(temp.space, "qa")
  const source = fixtureSource(temp.root, "source-lock")
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const launched: ProcessRecord[] = []
  try {
    await ensureEnvironmentDirectories(paths)
    const start = startService(paths, source, "desktop", { debug: false, cdpDebug: false }, async (_p, _r, launch) => {
      const owner = await launch({
        argv: [process.execPath, "-e", "setInterval(() => {}, 10000)"],
        cwd: paths.space,
        env: { PATH: process.env.PATH ?? "", PWD: paths.space },
        log: join(paths.logs, "desktop", "launcher.log"),
      })
      launched.push(owner)
      entered.resolve()
      await release.promise
    })
    await entered.promise
    const removed = await capture(() => execute(["env", "remove", "qa", "--confirm"], { repo: temp.repo }))
    expect(removed.value).toBe(1)
    expect(removed.errors.join("\n")).toContain("another dev operation")
    const switched = await capture(() => execute(["--env", "qa", "ontology", "switch", "main"], { repo: temp.repo }))
    expect(switched.value).toBe(1)
    expect(switched.errors.join("\n")).toContain("another dev operation")
    expect(existsSync(paths.root)).toBe(true)
    release.resolve()
    await start
    const facts = serviceFacts(paths, "desktop")
    expect(facts.record?.processes).toEqual(launched)
    expect(facts.live).toEqual(launched)
    await stopService(paths, "desktop", false)
  } finally {
    release.resolve()
    await cleanupProcesses(paths, launched)
  }
}, 30_000)

test("CLI restart web keeps its checkout and options while refused or mixed-worktree commands leave active services intact", async () => {
  using temp = cliFixture()
  const compat = createCompatibilityFixture(realpathSync(tmpdir()))
  const registered: ProcessRecord[] = []
  let initializedPaths: EnvironmentPaths | undefined
  try {
    const main = join(temp.root, "source-repo")
    mkdirSync(main, { recursive: true })
    git(main, "init", "-q", "-b", "main")
    git(main, "commit", "--allow-empty", "-qm", "Base")
    const worktreeA = join(temp.root, "source-a")
    const worktreeB = join(temp.root, "source-b")
    git(main, "worktree", "add", "-q", "-b", "feature-a", worktreeA)
    git(main, "worktree", "add", "-q", "-b", "feature-b", worktreeB)
    const sourceA = fixtureSource(temp.root, "source-a")
    fixtureSource(temp.root, "source-b")
    const repo = { space: compat.space, common: realpathSync(join(main, ".git")), checkout: realpathSync(main) }

    const paths = environmentPaths(compat.space, "qa")
    initializedPaths = paths
    await ensureEnvironmentDirectories(paths)
    await initializeDevEnvironment({
      home: paths.home,
      space: paths.space,
      runtime: paths.runtime,
      source: realpathSync(compat.ontology),
      configureGateway: async () => {
        await updateGatewaySettings(paths.home, { baseURL: "http://127.0.0.1:54484/v1", auth: "none" })
      },
    })

    const started = await capture(() => execute(["--env", "qa", "--worktree", worktreeA, "web", "--debug"], { repo }))
    expect(started.value).toBe(0)
    const facts = serviceFacts(paths, "web")
    expect(facts.state).toBe("running")
    if (!facts.record) throw new Error("Missing Web record")
    const first = facts.record
    registered.push(...first.processes)
    const backend = first.processes.find(({ role }) => role === "backend")!
    const watcher = first.processes.find(({ role }) => role === "watcher")!
    expect(first.worktree).toBe(realpathSync(worktreeA))
    expect(first.branch).toBe("feature-a")
    expect(first.options).toEqual({ debug: true, cdpDebug: false })
    const listener = first.listeners.find(({ role }) => role === "backend")!
    expect(await (await fetch(`http://127.0.0.1:${listener.port}/global/health`)).json()).toEqual({ pid: backend.pid })

    const refusedRestart = await capture(() =>
      execute(["--env", "qa", "--worktree", worktreeB, "restart", "web"], { repo }),
    )
    expect(refusedRestart.value).toBe(1)
    expect(refusedRestart.errors.join("\n")).toContain("web")
    expect(serviceFacts(paths, "web").state).toBe("running")
    expect(identityState(watcher)).toBe("live")
    expect(identityState(backend)).toBe("live")

    const mixedStart = await capture(() => execute(["--env", "qa", "--worktree", worktreeB, "desktop"], { repo }))
    expect(mixedStart.value).toBe(1)
    expect(mixedStart.errors.join("\n")).toContain("stop all services")
    expect(serviceFacts(paths, "web").state).toBe("running")

    const restarted = await capture(() => execute(["--env", "qa", "restart", "web"], { repo }))
    expect(restarted.value).toBe(0)
    const afterRestart = serviceFacts(paths, "web")
    expect(afterRestart.state).toBe("running")
    if (!afterRestart.record) throw new Error("Missing restarted Web record")
    const second = afterRestart.record
    registered.push(...second.processes)
    const secondBackend = second.processes.find(({ role }) => role === "backend")!
    expect(secondBackend.pid).not.toBe(backend.pid)
    expect(second.options).toEqual(first.options)
    expect(second.worktree).toBe(first.worktree)
    for (const item of second.listeners) {
      expect(item.host).toBe("127.0.0.1")
      expect(Number.isInteger(item.port) && item.port > 0 && item.port <= 65535).toBe(true)
    }
    expect(new Set(second.listeners.map(({ port }) => port)).size).toBe(second.listeners.length)
    const secondListener = second.listeners.find(({ role }) => role === "backend")!
    expect(await (await fetch(`http://127.0.0.1:${secondListener.port}/global/health`)).json()).toEqual({
      pid: secondBackend.pid,
    })
    expect(identityState(backend)).toBe("gone")
    expect(identityState(second.processes.find(({ role }) => role === "watcher")!)).toBe("live")
    expect(identityState(second.processes.find(({ role }) => role === "frontend")!)).toBe("live")

    // A backend source edit makes the watcher replace the backend in place.
    writeFileSync(join(sourceA.worktree, "packages", "opencode", "src", "busy-edit.ts"), "export const busyEdit = 1\n")
    const reloaded = await waitFor(() => {
      const facts = serviceFacts(paths, "web")
      const next = facts.live.find(({ role }) => role === "backend")
      return facts.state === "running" && !facts.record?.operation && next && next.pid !== secondBackend.pid
        ? facts.record!
        : undefined
    }, "backend reload after a source edit")
    registered.push(...reloaded.processes)
    const reloadedBackend = reloaded.processes.find(({ role }) => role === "backend")!
    const reloadedListener = reloaded.listeners.find(({ role }) => role === "backend")!
    expect(reloadedListener.port).toBe(secondListener.port)
    expect(identityState(secondBackend)).toBe("gone")
    expect(await (await fetch(`http://127.0.0.1:${reloadedListener.port}/global/health`)).json()).toEqual({
      pid: reloadedBackend.pid,
    })

    const stopped = await capture(() => execute(["--env", "qa", "stop", "all"], { repo }))
    expect(stopped.value).toBe(0)
    expect(serviceFacts(paths, "web").state).toBe("stopped")
    await waitFor(
      () =>
        [first, second, reloaded]
          .flatMap((record) => record.processes)
          .every((owner) => identityState(owner) === "gone")
          ? true
          : undefined,
      "CLI stopped processes",
    )

    const switched = await capture(() => execute(["--env", "qa", "--worktree", worktreeB, "web"], { repo }))
    expect(switched.value).toBe(0)
    const switchedFacts = serviceFacts(paths, "web")
    expect(switchedFacts.state).toBe("running")
    if (!switchedFacts.record) throw new Error("Missing switched Web record")
    registered.push(...switchedFacts.record.processes)
    expect(switchedFacts.record.worktree).toBe(realpathSync(worktreeB))
    expect(switchedFacts.record.branch).toBe("feature-b")
    expect(switchedFacts.record.options).toEqual({ debug: false, cdpDebug: false })
    const stoppedAgain = await capture(() => execute(["--env", "qa", "stop"], { repo }))
    expect(stoppedAgain.value).toBe(0)
    expect(serviceFacts(paths, "web").state).toBe("stopped")

    const tui = await capture(() => execute(["--env", "qa", "--worktree", worktreeB, "tui"], { repo }))
    expect(tui.value, tui.errors.join("\n")).toBe(0)
    expect(serviceFacts(paths, "tui").state).toBe("stopped")
    await waitFor(
      () =>
        serviceFacts(paths, "tui").record?.processes.every((owner) => identityState(owner) === "gone")
          ? true
          : undefined,
      "CLI stopped TUI",
    )
    writeFileSync(join(paths.space, ".tui-exit"), "9")
    const failingTui = await capture(() => execute(["--env", "qa", "--worktree", worktreeB, "tui"], { repo }))
    expect(failingTui.value, failingTui.errors.join("\n")).toBe(9)
    expect(serviceFacts(paths, "tui").state).toBe("stopped")
    expect(serviceFacts(paths, "web").state).toBe("stopped")
  } finally {
    try {
      if (initializedPaths) await cleanupProcesses(initializedPaths, registered)
    } finally {
      compat.dispose()
    }
  }
}, 60_000)

test("two named environments keep independent processes, status facts, and missing-worktree cleanup", async () => {
  using temp = cliFixture()
  const compat = createCompatibilityFixture(realpathSync(tmpdir()))
  const registered: Record<string, ProcessRecord[]> = { qa: [], staging: [] }
  const envPaths = { qa: environmentPaths(compat.space, "qa"), staging: environmentPaths(compat.space, "staging") }
  try {
    const main = join(temp.root, "shared-repo")
    mkdirSync(main, { recursive: true })
    git(main, "init", "-q", "-b", "main")
    git(main, "commit", "--allow-empty", "-qm", "Base")
    const qaWorktree = join(temp.root, "qa-source")
    const stagingWorktree = join(temp.root, "staging-source")
    git(main, "worktree", "add", "-q", "-b", "qa-branch", qaWorktree)
    git(main, "worktree", "add", "-q", "-b", "staging-branch", stagingWorktree)
    fixtureSource(temp.root, "qa-source")
    fixtureSource(temp.root, "staging-source")
    const repo = { space: compat.space, common: realpathSync(join(main, ".git")), checkout: realpathSync(main) }

    for (const name of ["qa", "staging"] as const) {
      const paths = envPaths[name]
      await ensureEnvironmentDirectories(paths)
      await initializeDevEnvironment({
        home: paths.home,
        space: paths.space,
        runtime: paths.runtime,
        source: realpathSync(compat.ontology),
        configureGateway: async () => {
          await updateGatewaySettings(paths.home, { baseURL: "http://127.0.0.1:54484/v1", auth: "none" })
        },
      })
    }
    const qaStart = await capture(() => execute(["--env", "qa", "--worktree", qaWorktree, "web"], { repo }))
    expect(qaStart.value, qaStart.errors.join("\n")).toBe(0)
    expect(qaStart.logs[0]).toContain("qa: web started")
    expect(qaStart.logs[0]).toContain("backend:")
    expect(qaStart.logs[0]).toContain("frontend:")
    expect(readFileSync(join(envPaths.qa.logs, "web", "watcher.log"), "utf8")).toContain("[watcher] ready")
    const stagingStart = await capture(() =>
      execute(["--env", "staging", "--worktree", stagingWorktree, "web", "--json"], { repo }),
    )
    expect(stagingStart.value, stagingStart.errors.join("\n")).toBe(0)
    expect(JSON.parse(stagingStart.logs[0]!)).toMatchObject({ environment: "staging", service: "web" })
    for (const name of ["qa", "staging"] as const) {
      const facts = serviceFacts(envPaths[name], "web")
      expect(facts.state).toBe("running")
      registered[name]!.push(...(facts.record?.processes ?? []))
      expect(facts.record?.worktree).toBe(realpathSync(name === "qa" ? qaWorktree : stagingWorktree))
    }
    const [qaRecord, stagingRecord] = [
      serviceFacts(envPaths.qa, "web").record!,
      serviceFacts(envPaths.staging, "web").record!,
    ]
    const qaPort = qaRecord.listeners.find(({ role }) => role === "backend")!.port
    const stagingPort = stagingRecord.listeners.find(({ role }) => role === "backend")!.port
    expect(qaPort).not.toBe(stagingPort)
    expect(await (await fetch(`http://127.0.0.1:${qaPort}/global/health`)).json()).toEqual({
      pid: qaRecord.processes.find(({ role }) => role === "backend")!.pid,
    })

    const status = await capture(() => execute(["status", "--json"], { repo }))
    expect(status.value, status.errors.join("\n")).toBe(0)
    const listed = JSON.parse(status.logs[0]!) as {
      name: string
      services: Record<string, { state: string; worktree: string }>
    }[]
    expect(listed.map(({ name }) => name)).toEqual(["qa", "staging"])
    for (const item of listed) expect(item.services.web.state).toBe("running")
    const statusText = await capture(() => execute(["status"], { repo }))
    expect(statusText.value, statusText.errors.join("\n")).toBe(0)
    expect(statusText.logs[0]).toContain("qa  (ontology:")
    expect(statusText.logs[0]).toContain("staging  (ontology:")
    expect(statusText.logs[0]).toContain(`backend=http://127.0.0.1:${qaPort}`)
    expect(statusText.logs[0]).toContain("pids:")

    const qaStop = await capture(() => execute(["--env", "qa", "stop", "all"], { repo }))
    expect(qaStop.value, qaStop.errors.join("\n")).toBe(0)
    expect(qaStop.logs[0]).toContain("qa: stopped 1 service")
    expect(qaStop.logs[0]).toContain("desktop: already stopped")
    expect(qaStop.logs[0]).toContain("logs kept:")
    expect(serviceFacts(envPaths.qa, "web").state).toBe("stopped")
    expect(serviceFacts(envPaths.staging, "web").state).toBe("running")

    rmSync(stagingWorktree, { recursive: true, force: true })
    await waitFor(() => {
      const facts = serviceFacts(envPaths.staging, "web")
      return facts.state !== "starting" && facts.state !== "stopping" ? true : undefined
    }, "staging web settled after worktree removal")
    const missingStatus = await capture(() => execute(["--env", "staging", "status", "--json"], { repo }))
    expect(missingStatus.value, missingStatus.errors.join("\n")).toBe(0)
    const stagingStatus = JSON.parse(missingStatus.logs[0]!)
    expect(stagingStatus.services.web.state).not.toBe("stopped")
    expect(stagingStatus.services.web.worktreeMissing).toBe(true)
    const missingText = await capture(() => execute(["--env", "staging", "status"], { repo }))
    expect(missingText.value, missingText.errors.join("\n")).toBe(0)
    expect(missingText.logs[0]).toContain("[MISSING]")
    const stagingStop = await capture(() => execute(["--env", "staging", "stop", "all"], { repo }))
    expect(stagingStop.value, stagingStop.errors.join("\n")).toBe(0)
    expect(serviceFacts(envPaths.staging, "web").state).toBe("stopped")

    // The main checkout remains an untouched registered worktree.
    expect(existsSync(join(repo.checkout, "node_modules"))).toBe(false)
  } finally {
    try {
      for (const name of ["qa", "staging"] as const) await cleanupProcesses(envPaths[name], registered[name]!)
    } finally {
      compat.dispose()
    }
  }
}, 60_000)
