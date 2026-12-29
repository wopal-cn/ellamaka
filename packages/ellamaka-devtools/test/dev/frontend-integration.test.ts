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
import { childEnvironment, ensureEnvironmentDirectories, environmentPaths } from "../../src/dev/environment"
import {
  allocateListeners,
  confirmListener,
  identityState,
  launchProcess,
  type ProcessRecord,
} from "../../src/dev/processes"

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
  return launchProcess("frontend", {
    argv: [
      process.execPath,
      "--no-env-file",
      "--no-install",
      join(import.meta.dir, "../../src/dev/frontend.ts"),
      frontend,
      String(port),
    ],
    cwd: paths.space,
    env: {
      ...childEnvironment(paths, "web"),
      VITE_ELLAMAKA_SERVER_HOST: "127.0.0.1",
      VITE_ELLAMAKA_SERVER_PORT: String(backendPort),
      ELLAMAKA_DSH_PROXY_TARGET: `http://127.0.0.1:${backendPort}`,
    },
    log: join(paths.logs, "web", "frontend.log"),
  })
}

async function cleanup(records: readonly ProcessRecord[]) {
  for (const owner of records) {
    if (identityState(owner) === "live") process.kill(-(owner.group ?? owner.pid), "SIGKILL")
  }
  await waitFor(
    () => (records.every((owner) => identityState(owner) === "gone") ? true : undefined),
    "frontend fixture cleanup",
  )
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
  let child: { record: ProcessRecord; exited: Promise<number> } | undefined
  try {
    child = await spawnFrontend(temp.paths, frontend, listener!.port, sentinel.port!)
    const owned = child.record
    await confirmListener(listener!, owned, "/")
    const page = await fetch(`http://127.0.0.1:${listener!.port}/`)
    const html = await page.text()
    expect(html).toContain("Frontend fixture")
    const proxied = await (await fetch(`http://127.0.0.1:${listener!.port}/global/health`)).json()
    expect(proxied).toEqual({ path: "/global/health" })
    const log = readFileSync(join(temp.paths.logs, "web", "frontend.log"), "utf8")
    expect(log).toContain(
      `[frontend] listening on http://127.0.0.1:${listener!.port} (proxy -> http://127.0.0.1:${sentinel.port!})`,
    )
  } finally {
    if (child) {
      await cleanup([child.record])
      await child.exited
    }
    await sentinel.stop(true)
  }
})

test("a taken frontend port fails startup without drifting to another port and leaves the owner intact", async () => {
  using temp = fixture()
  await ensureEnvironmentDirectories(temp.paths)
  const frontend = fixtureSource(temp.root, "source-b")
  const owner = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("existing") })
  const sentinel = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("backend") })
  const [listener] = await allocateListeners(["frontend"])
  let child: { record: ProcessRecord; exited: Promise<number> } | undefined
  try {
    await owner.stop(true)
    const occupied = Bun.serve({ hostname: "127.0.0.1", port: listener!.port, fetch: () => new Response("foreign") })
    try {
      child = await spawnFrontend(temp.paths, frontend, listener!.port, sentinel.port!)
      expect(await child.exited).not.toBe(0)
      expect(await (await fetch(`http://127.0.0.1:${listener!.port}/`)).text()).toBe("foreign")
      expect(identityState(child.record)).toBe("gone")
    } finally {
      await occupied.stop(true)
    }
  } finally {
    if (child) await cleanup([child.record])
    await sentinel.stop(true)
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
