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
import { ensureEnvironmentDirectories, environmentPaths, type EnvironmentPaths } from "../../src/dev/environment"
import { identityState, listenerPids, processTable, type ProcessRecord } from "../../src/dev/processes"
import { readRegistration, serviceFacts, startService, stopService } from "../../src/dev/services"
import type { Source } from "../../src/dev/source"
import { sourceRoots } from "../../src/dev/watcher"

const yieldTurn = () => new Promise<void>((resolve) => setImmediate(resolve))

async function waitFor<T>(read: () => T | undefined, label: string, timeoutMs = 15_000): Promise<T> {
  const deadline = performance.now() + timeoutMs
  for (;;) {
    const value = read()
    if (value !== undefined) return value
    if (performance.now() >= deadline) throw new Error(`Timed out waiting for ${label}`)
    await yieldTurn()
  }
}

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ellamaka-dev-watcher-")))
  mkdirSync(join(root, ".wopal-space"))
  const paths = environmentPaths(root, "qa")
  return { root, paths, [Symbol.dispose]: () => rmSync(root, { recursive: true, force: true }) }
}

function fixtureSource(root: string, name: string) {
  const worktree = join(root, name)
  linkDevLaunchers(worktree)
  const source = join(worktree, "packages/opencode/src")
  const backendDep = join(worktree, "packages/backend-dep/src")
  const uiDep = join(worktree, "packages/ui/src")
  const frontend = join(worktree, "packages/ellamaka-app")
  const frontendSrc = join(frontend, "src")
  for (const dir of [
    source,
    backendDep,
    uiDep,
    frontendSrc,
    join(worktree, "packages/ellamaka-cordis/src/runtime"),
    join(worktree, "node_modules/@opentui/solid/scripts"),
  ]) {
    mkdirSync(dir, { recursive: true })
  }
  writeFileSync(
    join(worktree, "packages/opencode/package.json"),
    JSON.stringify({
      name: "@wopal/ellamaka",
      dependencies: {
        "@fixture/backend-dep": "workspace:*",
        "@wopal/ui": "workspace:*",
      },
    }),
  )
  writeFileSync(join(worktree, "packages/backend-dep/package.json"), JSON.stringify({ name: "@fixture/backend-dep" }))
  writeFileSync(join(backendDep, "helper.ts"), "export const helper = 1\n")
  writeFileSync(join(worktree, "packages/ui/package.json"), JSON.stringify({ name: "@wopal/ui" }))
  writeFileSync(join(uiDep, "button.css"), ".btn { color: black; }\n")
  writeFileSync(join(worktree, "packages/ellamaka-cordis/src/runtime/preload.ts"), "export {}")
  writeFileSync(join(worktree, "node_modules/@opentui/solid/scripts/preload.ts"), "export {}")
  const healthy = (marker: string) => `
    import { spawn } from "node:child_process"
    import { appendFileSync, existsSync } from "node:fs"
    import { join } from "node:path"
    // ${marker}
    const port = Number(Bun.argv[Bun.argv.indexOf("--port") + 1])
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" })
    appendFileSync(join(process.cwd(), ".descendant-pids"), child.pid + "\\n")
    appendFileSync(join(process.cwd(), ".backend-starts"), process.pid + "\\n")
    const server = Bun.serve({ hostname: "127.0.0.1", port, fetch: () => Response.json({ pid: process.pid }) })
    process.on("SIGTERM", async () => {
      if (existsSync(join(process.cwd(), ".slow-stop"))) await Bun.sleep(800)
      child.kill("SIGKILL")
      await server.stop(true)
      process.exit(0)
    })
  `
  const failing = `
    import { appendFileSync } from "node:fs"
    import { join } from "node:path"
    appendFileSync(join(process.cwd(), ".backend-starts"), process.pid + "\\n")
    process.exit(1)
  `
  writeFileSync(join(source, "index.ts"), healthy("v1"))
  writeFileSync(join(frontend, "package.json"), '{"name":"app-fixture","type":"module"}')
  writeFileSync(join(frontend, "index.html"), "<p>Frontend fixture</p>")
  writeFileSync(join(frontendSrc, "index.css"), "body { color: black; }\n")
  writeFileSync(
    join(frontend, "vite.config.ts"),
    `export default { server: { proxy: { '/global': { target: process.env.ELLAMAKA_DSH_PROXY_TARGET } } } }`,
  )
  mkdirSync(join(frontend, "node_modules"))
  symlinkSync(realpathSync(join(import.meta.dir, "../../../../node_modules/vite")), join(frontend, "node_modules/vite"))
  return {
    source: { worktree, branch: "fixture", commit: "1".repeat(40) } satisfies Source,
    sourceDir: source,
    backendDepDir: backendDep,
    uiDepDir: uiDep,
    frontendSrcDir: frontendSrc,
    backendIndex: join(source, "index.ts"),
    healthy,
    failing,
  }
}

const failureCount = (paths: EnvironmentPaths) => {
  try {
    return readFileSync(join(paths.logs, "web", "watcher.log"), "utf8").split("Web reload failed").length - 1
  } catch {
    return 0
  }
}
const backendStarts = (paths: EnvironmentPaths) => {
  try {
    return readFileSync(join(paths.space, ".backend-starts"), "utf8").split("\n").filter(Boolean).map(Number)
  } catch {
    return []
  }
}
const descendantPids = (paths: EnvironmentPaths) => {
  try {
    return readFileSync(join(paths.space, ".descendant-pids"), "utf8").split("\n").filter(Boolean).map(Number)
  } catch {
    return []
  }
}

async function cleanup(paths: EnvironmentPaths, extra: readonly ProcessRecord[]) {
  const registered = readRegistration(paths, "web")?.processes ?? []
  const facts = serviceFacts(paths, "web")
  const all = [...extra, ...registered, ...facts.live]
  const seen = new Set<number>()
  const owners = all.filter(({ pid }) => (seen.has(pid) ? false : (seen.add(pid), true)))
  for (const owner of [...owners].sort((a, b) => Number(b.role === "watcher") - Number(a.role === "watcher"))) {
    if (identityState(owner) !== "gone") {
      try {
        process.kill(-(owner.group ?? owner.pid), "SIGKILL")
      } catch {}
    }
  }
  for (const pid of [...backendStarts(paths), ...descendantPids(paths)]) {
    if (processTable().has(pid)) {
      try {
        process.kill(-pid, "SIGKILL")
      } catch {}
      try {
        process.kill(pid, "SIGKILL")
      } catch {}
    }
  }
  await waitFor(() => {
    const table = processTable()
    const ownersGone = owners.every((owner) => identityState(owner) === "gone")
    const startsGone = [...backendStarts(paths), ...descendantPids(paths)].every(
      (pid) => !table.has(pid) || table.get(pid)!.zombie,
    )
    return ownersGone && startsGone ? true : undefined
  }, "watcher fixture cleanup")
}

test("watcher ignores frontend and shared UI edits but reloads on backend workspace dependencies", async () => {
  using temp = fixture()
  const registered: ProcessRecord[] = []
  const launchDesktop = () => {
    throw new Error("fixture must not launch Desktop")
  }
  try {
    const { source, backendDepDir, uiDepDir, frontendSrcDir } = fixtureSource(temp.root, "source-scope")
    const roots = sourceRoots(source.worktree)
    expect(roots).toContain(join(source.worktree, "packages/opencode/src"))
    expect(roots).toContain(backendDepDir)
    expect(roots.some((path) => path.includes("packages/ellamaka-app"))).toBe(false)
    expect(roots.some((path) => path.includes("packages/ui"))).toBe(false)
    // Dev tooling never runs inside the backend, so it is not watched.
    expect(roots.some((path) => path.includes("packages/ellamaka-devtools"))).toBe(false)

    await ensureEnvironmentDirectories(temp.paths)
    const started = await startService(temp.paths, source, "web", { debug: false, cdpDebug: false }, launchDesktop)
    if (!started.record) throw new Error("Missing Web record")
    registered.push(...started.record.processes)
    const original = started.record.processes.find(({ role }) => role === "backend")!

    writeFileSync(join(frontendSrcDir, "index.css"), "body { color: red; }\n")
    writeFileSync(join(uiDepDir, "button.css"), ".btn { color: red; }\n")
    expect(backendStarts(temp.paths)).toEqual([original.pid])
    expect(serviceFacts(temp.paths, "web").live.find(({ role }) => role === "backend")?.pid).toBe(original.pid)

    writeFileSync(join(backendDepDir, "helper.ts"), "export const helper = 2\n")
    const replacement = await waitFor(() => {
      const facts = serviceFacts(temp.paths, "web")
      const next = facts.live.find(({ role }) => role === "backend")
      return facts.state === "running" && next && next.pid !== original.pid ? next : undefined
    }, "backend dependency reload")
    registered.push(replacement)
    expect(serviceFacts(temp.paths, "web").record?.listeners).toEqual(started.record.listeners)
    expect(backendStarts(temp.paths)).toEqual([original.pid, replacement.pid])
    await stopService(temp.paths, "web", false)
  } finally {
    await cleanup(temp.paths, registered)
  }
}, 40_000)

test("a failed replacement start keeps the frontend and watcher, and the next edit recovers", async () => {
  using temp = fixture()
  const registered: ProcessRecord[] = []
  const launchDesktop = () => {
    throw new Error("fixture must not launch Desktop")
  }
  try {
    const { source, backendIndex, healthy, failing } = fixtureSource(temp.root, "source-b")
    await ensureEnvironmentDirectories(temp.paths)
    const started = await startService(temp.paths, source, "web", { debug: false, cdpDebug: false }, launchDesktop)
    if (!started.record) throw new Error("Missing Web record")
    registered.push(...started.record.processes)
    const original = started.record.processes.find(({ role }) => role === "backend")!
    const frontend = started.record.processes.find(({ role }) => role === "frontend")!
    const watcher = started.record.processes.find(({ role }) => role === "watcher")!
    const descendant = await waitFor(() => descendantPids(temp.paths)[0], "backend descendant pid")
    expect(processTable().has(descendant)).toBe(true)

    writeFileSync(backendIndex, failing)
    await waitFor(() => (failureCount(temp.paths) === 1 ? true : undefined), "failed replacement start")
    expect(serviceFacts(temp.paths, "web").state).toBe("unhealthy")
    expect(identityState(original)).toBe("gone")
    expect(identityState(frontend)).toBe("live")
    expect(identityState(watcher)).toBe("live")
    await waitFor(() => {
      const entry = processTable().get(descendant)
      return !entry || entry.zombie ? true : undefined
    }, "descendant exit after reload")
    expect(backendStarts(temp.paths).length).toBe(2)

    writeFileSync(backendIndex, healthy("v2"))
    const replacement = await waitFor(() => {
      const facts = serviceFacts(temp.paths, "web")
      const next = facts.live.find(({ role }) => role === "backend")
      return facts.state === "running" && next && next.pid !== original.pid ? next : undefined
    }, "recovered Web reload")
    registered.push(replacement)
    const starts = backendStarts(temp.paths)
    expect(starts.length).toBe(3)
    expect(starts[0]).toBe(original.pid)
    expect(starts[2]).toBe(replacement.pid)
    await stopService(temp.paths, "web", false)
    expect(serviceFacts(temp.paths, "web").state).toBe("stopped")
  } finally {
    await cleanup(temp.paths, registered)
  }
}, 40_000)

test("stop closes watcher scheduling around a pending reload and leaves no owned processes behind", async () => {
  using temp = fixture()
  const registered: ProcessRecord[] = []
  const launchDesktop = () => {
    throw new Error("fixture must not launch Desktop")
  }
  try {
    const { source, sourceDir } = fixtureSource(temp.root, "source-c")
    await ensureEnvironmentDirectories(temp.paths)
    const started = await startService(temp.paths, source, "web", { debug: false, cdpDebug: false }, launchDesktop)
    if (!started.record) throw new Error("Missing Web record")
    registered.push(...started.record.processes)
    const backend = started.record.processes.find(({ role }) => role === "backend")!
    const listener = started.record.listeners.find(({ role }) => role === "backend")!
    const frontendListener = started.record.listeners.find(({ role }) => role === "frontend")!

    writeFileSync(join(sourceDir, "racing-change.ts"), "export const racing = true\n")
    await stopService(temp.paths, "web", false)
    expect(serviceFacts(temp.paths, "web").state).toBe("stopped")
    await waitFor(
      () => (started.record!.processes.every((owner) => identityState(owner) === "gone") ? true : undefined),
      "stopped Web processes",
    )
    expect(listenerPids(listener)).toEqual([])
    expect(listenerPids(frontendListener)).toEqual([])
    expect(identityState(backend)).toBe("gone")
    // A lazy watcher must not resurrect a backend after stop returned.
    const table = processTable()
    expect(backendStarts(temp.paths).every((pid) => !table.has(pid) || table.get(pid)!.zombie)).toBe(true)
    expect(serviceFacts(temp.paths, "web").state).toBe("stopped")

    const restarted = await startService(temp.paths, source, "web", { debug: false, cdpDebug: false }, launchDesktop)
    if (!restarted.record) throw new Error("Missing restarted Web record")
    registered.push(...restarted.record.processes)
    expect(serviceFacts(temp.paths, "web").state).toBe("running")
    expect(restarted.record.processes.find(({ role }) => role === "backend")?.pid).not.toBe(backend.pid)
    await stopService(temp.paths, "web", false)
    expect(serviceFacts(temp.paths, "web").state).toBe("stopped")
  } finally {
    await cleanup(temp.paths, registered)
  }
}, 40_000)

test("rapid consecutive source changes coalesce into one backend replacement", async () => {
  using temp = fixture()
  const registered: ProcessRecord[] = []
  const launchDesktop = () => {
    throw new Error("fixture must not launch Desktop")
  }
  try {
    const { source, sourceDir } = fixtureSource(temp.root, "source-d")
    await ensureEnvironmentDirectories(temp.paths)
    mkdirSync(join(temp.paths.home, "logs"), { recursive: true })
    const sharedLog = join(temp.paths.home, "logs", "dsh.log")
    writeFileSync(sharedLog, "shared diagnostic")
    const started = await startService(temp.paths, source, "web", { debug: false, cdpDebug: false }, launchDesktop)
    if (!started.record) throw new Error("Missing Web record")
    registered.push(...started.record.processes)
    const original = started.record.processes.find(({ role }) => role === "backend")!

    writeFileSync(join(sourceDir, "burst.ts"), "export const burst = 1\n")
    writeFileSync(join(sourceDir, "burst.ts"), "export const burst = 2\n")
    writeFileSync(join(sourceDir, "burst-other.ts"), "export const other = 1\n")
    const replacement = await waitFor(() => {
      const facts = serviceFacts(temp.paths, "web")
      const next = facts.live.find(({ role }) => role === "backend")
      return facts.state === "running" && next && next.pid !== original.pid ? next : undefined
    }, "coalesced Web reload")
    registered.push(replacement)
    await waitFor(
      () =>
        serviceFacts(temp.paths, "web").state === "running" && !serviceFacts(temp.paths, "web").record?.operation
          ? true
          : undefined,
      "coalesced reload settled",
    )
    expect(backendStarts(temp.paths)).toEqual([original.pid, replacement.pid])
    expect(identityState(original)).toBe("gone")
    expect(readFileSync(sharedLog, "utf8")).toBe("shared diagnostic")
    await stopService(temp.paths, "web", true)
    expect(readFileSync(sharedLog, "utf8")).toBe("shared diagnostic")
    expect(existsSync(join(temp.paths.logs, "web"))).toBe(false)
  } finally {
    await cleanup(temp.paths, registered)
  }
}, 40_000)
