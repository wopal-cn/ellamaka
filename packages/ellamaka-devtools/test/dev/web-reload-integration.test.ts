import { linkDevLaunchers } from "./source-fixture"
import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, watch, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ensureEnvironmentDirectories, environmentPaths } from "../../src/dev/environment"
import { identityState, type ProcessRecord } from "../../src/dev/processes"
import { serviceFacts, startService, stopService } from "../../src/dev/services"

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
  writeFileSync(
    join(source, "index.ts"),
    `
    const port = Number(Bun.argv[Bun.argv.indexOf('--port') + 1])
    const server = Bun.serve({ hostname: '127.0.0.1', port, fetch: () => Response.json({ pid: process.pid, home: process.env.WOPAL_HOME, cwd: process.cwd() }) })
    process.on('SIGTERM', async () => { await server.stop(true); process.exit(0) })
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
  return { worktree, branch: "fixture", commit: "1".repeat(40), source }
}

async function waitForPublication<T>(path: string, read: () => T | undefined): Promise<T> {
  const watcher = watch(path)
  const completion = Promise.withResolvers<T>()
  const limit = AbortSignal.timeout(8000)
  const expired = () => completion.reject(new Error("Expected service registration was not published"))
  limit.addEventListener("abort", expired, { once: true })
  const check = () => {
    const value = read()
    if (value !== undefined) completion.resolve(value)
  }
  watcher.on("change", check)
  try {
    check()
    return await completion.promise
  } finally {
    limit.removeEventListener("abort", expired)
    watcher.close()
  }
}

test("Web reload replaces only its backend at the original address and rejects mixed checkouts", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ellamaka-dev-web-reload-")))
  mkdirSync(join(root, ".wopal-space"))
  const env = environmentPaths(root, "web-test")
  const launchDesktop = () => {
    throw new Error("fixture must not launch Desktop")
  }
  const opts = { debug: false, cdpDebug: false }
  const registered: ProcessRecord[] = []
  try {
    const source = fixtureSource(root, "source-a")
    const otherSource = fixtureSource(root, "source-b")
    ensureEnvironmentDirectories(env)
    const { record } = await startService(env, source, "web", opts, launchDesktop)
    if (!record) throw new Error("Missing Web process evidence")
    registered.push(...record.processes)
    const browserTarget = record.listeners.find(({ role }) => role === "frontend")!
    const backend = record.processes.find(({ role }) => role === "backend")!
    const frontend = record.processes.find(({ role }) => role === "frontend")!
    const ready = async () => await (await fetch(`http://127.0.0.1:${browserTarget.port}/global/health`)).json()
    expect(await ready()).toEqual({ pid: backend.pid, home: env.home, cwd: env.space })
    await expect(startService(env, otherSource, "desktop", opts, launchDesktop)).rejects.toThrow("stop all services")
    const repeated = await startService(env, source, "web", opts, launchDesktop)
    expect(repeated.record?.processes).toEqual(record.processes)
    writeFileSync(join(source.source, "change.ts"), "export const change = 1")
    const replacement = await waitForPublication(env.runtime, () => {
      const facts = serviceFacts(env, "web")
      const next = facts.live.find(({ role }) => role === "backend")
      return facts.state === "running" && next && next.pid !== backend.pid ? next : undefined
    })
    registered.push(replacement)
    expect(await ready()).toEqual({ pid: replacement.pid, home: env.home, cwd: env.space })
    expect(identityState(backend)).toBe("gone")
    expect(identityState(frontend)).toBe("live")
    expect(serviceFacts(env, "web").record?.listeners).toEqual(record.listeners)
    await stopService(env, "web", false)
    expect(serviceFacts(env, "web").state).toBe("stopped")
  } finally {
    try {
      const facts = serviceFacts(env, "web")
      const candidates = [...registered, ...facts.live]
      for (const owner of candidates) {
        if (identityState(owner) === "live") process.kill(-(owner.group ?? owner.pid), "SIGKILL")
      }
      for (const owner of candidates) expect(identityState(owner)).toBe("gone")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
}, 30_000)
