import { expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { childEnvironment, ensureEnvironmentDirectories, environmentPaths } from "../../src/dev/environment"
import { allocateListeners } from "../../src/dev/processes"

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

function fixtureSource(root: string, name: string) {
  const worktree = join(root, name)
  const frontend = join(worktree, "packages/ellamaka-app")
  mkdirSync(frontend, { recursive: true })
  writeFileSync(join(frontend, "package.json"), '{"name":"frontend-fixture","type":"module"}')
  writeFileSync(join(frontend, "index.html"), "<p>Frontend fixture</p>")
  writeFileSync(
    join(frontend, "vite.config.ts"),
    "export default { server: { proxy: { '/global': { target: process.env.ELLAMAKA_DSH_PROXY_TARGET } } } }\n",
  )
  mkdirSync(join(frontend, "node_modules"))
  symlinkSync(realpathSync(join(import.meta.dir, "../../../../node_modules/vite")), join(frontend, "node_modules/vite"))
  return frontend
}

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ellamaka-dev-frontend-")))
  const space = join(root, "space")
  mkdirSync(join(space, ".wopal-space"), { recursive: true })
  const paths = environmentPaths(space, "qa")
  return { root, space, paths, [Symbol.dispose]: () => rmSync(root, { recursive: true, force: true }) }
}

function spawnFrontend(
  paths: ReturnType<typeof fixture>["paths"],
  frontend: string,
  port: number,
  backendPort: number,
) {
  const child = Bun.spawn(
    [
      process.execPath,
      "--no-env-file",
      "--no-install",
      join(import.meta.dir, "../../src/dev/frontend.ts"),
      frontend,
      String(port),
    ],
    {
      cwd: paths.space,
      env: {
        ...childEnvironment(paths, "web"),
        VITE_ELLAMAKA_SERVER_HOST: "127.0.0.1",
        VITE_ELLAMAKA_SERVER_PORT: String(backendPort),
        ELLAMAKA_DSH_PROXY_TARGET: `http://127.0.0.1:${backendPort}`,
      },
      detached: true,
      timeout: 10_000,
      stdout: "pipe",
      stderr: "pipe",
    },
  )
  let log = ""
  const ready = Promise.withResolvers<void>()
  const read = (async () => {
    const decoder = new TextDecoder()
    const reader = child.stdout.getReader()
    try {
      for (;;) {
        const chunk = await reader.read()
        if (chunk.done) break
        log += decoder.decode(chunk.value, { stream: true })
        if (log.includes("[frontend] listening") && log.endsWith("\n")) ready.resolve()
      }
      log += decoder.decode()
    } finally {
      reader.releaseLock()
    }
  })()
  const stderr = new Response(child.stderr).text()
  const groupAlive = () => {
    try {
      process.kill(-child.pid, 0)
      return true
    } catch (error) {
      if (error instanceof Error && "code" in error) {
        if (error.code === "ESRCH") return false
        if (error.code === "EPERM" && process.platform === "darwin") return true
      }
      throw error
    }
  }
  const cleanup = async () => {
    try {
      process.kill(-child.pid, "SIGKILL")
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error
    }
    await waitFor(() => (!groupAlive() ? true : undefined), "frontend fixture process group cleanup")
    await Promise.all([child.exited, read, stderr])
  }
  return {
    child,
    get log() {
      return log
    },
    stderr,
    ready: ready.promise,
    cleanup,
  }
}

test("selected checkout Vite serves the page and proxy with its own dependencies", async () => {
  using temp = fixture()
  await ensureEnvironmentDirectories(temp.paths)
  const frontend = fixtureSource(temp.root, "source-a")
  const sentinel = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => Response.json({ path: new URL(request.url).pathname }),
  })
  const [listener] = await allocateListeners(["frontend"])
  let owned: ReturnType<typeof spawnFrontend> | undefined
  try {
    const child = (owned = spawnFrontend(temp.paths, frontend, listener!.port, sentinel.port!))
    const listening = `[frontend] listening on http://127.0.0.1:${listener!.port} (proxy -> http://127.0.0.1:${sentinel.port!})`
    await Promise.race([
      child.ready,
      child.child.exited.then(async (code) => {
        throw new Error(`Frontend exited ${code}: ${await child.stderr}`)
      }),
    ])
    const page = await fetch(`http://127.0.0.1:${listener!.port}/`, { signal: AbortSignal.timeout(3000) })
    expect(await page.text()).toContain("Frontend fixture")
    const proxied = await fetch(`http://127.0.0.1:${listener!.port}/global/health`, {
      signal: AbortSignal.timeout(3000),
    })
    expect(await proxied.json()).toEqual({ path: "/global/health" })
    expect(child.log).toContain(listening)
  } finally {
    try {
      await owned?.cleanup()
    } finally {
      await sentinel.stop(true)
    }
  }
})

test("a taken frontend port fails startup without drifting to another port and leaves the owner intact", async () => {
  using temp = fixture()
  await ensureEnvironmentDirectories(temp.paths)
  const frontend = fixtureSource(temp.root, "source-b")
  const owner = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("foreign") })
  let owned: ReturnType<typeof spawnFrontend> | undefined
  try {
    const child = (owned = spawnFrontend(temp.paths, frontend, owner.port!, owner.port!))
    const exited = await Promise.race([
      child.child.exited,
      child.ready.then(() => {
        throw new Error("Frontend started on an occupied port")
      }),
    ])
    expect(exited).toBe(1)
    expect(await child.stderr).toMatch(/already in use|EADDRINUSE/)
    expect(child.log).not.toContain("[frontend] listening")
    expect(await (await fetch(`http://127.0.0.1:${owner.port}/`, { signal: AbortSignal.timeout(3000) })).text()).toBe(
      "foreign",
    )
  } finally {
    try {
      await owned?.cleanup()
    } finally {
      await owner.stop(true)
    }
  }
})

test("invalid frontend arguments and missing selected-checkout dependencies exit without serving", async () => {
  using temp = fixture()
  await ensureEnvironmentDirectories(temp.paths)
  const frontend = fixtureSource(temp.root, "source-c")
  const missingDependencies = join(temp.root, "missing-checkout")
  mkdirSync(missingDependencies)
  writeFileSync(join(missingDependencies, "package.json"), "{}\n")
  const env = childEnvironment(temp.paths, "web")
  const invalidArguments = "Missing isolated Web frontend arguments"
  for (const [args, diagnostic] of [
    [[], invalidArguments],
    [[frontend, "0"], invalidArguments],
    [[frontend, "99999"], invalidArguments],
    [[missingDependencies, "12345"], /Cannot find package ['"]vite['"]/],
  ] as const) {
    // A rejected command can exit before a process table snapshot. It never
    // becomes a managed service; observe the owned child handle directly.
    const child = Bun.spawnSync(
      [process.execPath, "--no-env-file", "--no-install", join(import.meta.dir, "../../src/dev/frontend.ts"), ...args],
      { cwd: temp.space, env, timeout: 10_000, stdout: "pipe", stderr: "pipe" },
    )
    expect(child.exitCode, child.stderr.toString()).toBe(1)
    expect(child.stderr.toString()).toMatch(diagnostic)
    expect(child.stdout.toString()).not.toContain("[frontend] listening")
  }
  expect(existsSync(join(frontend, "node_modules", "vite"))).toBe(true)
})
