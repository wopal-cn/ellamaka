import { expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { childEnvironment, ensureEnvironmentDirectories, environmentPaths } from "../../src/dev/environment"
import {
  allocateListeners,
  confirmListener,
  identityState,
  launchProcess,
  processTable,
  stopProcess,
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

async function waitGone(owner: ProcessRecord, timeoutMs = 5000) {
  await waitFor(() => (identityState(owner) === "gone" ? true : undefined), `${owner.role} to exit`, timeoutMs)
}

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ellamaka-dev-processes-")))
  const space = join(root, "space")
  mkdirSync(join(space, ".wopal-space"), { recursive: true })
  const paths = environmentPaths(space, "qa")
  return { root, space, paths, [Symbol.dispose]: () => rmSync(root, { recursive: true, force: true }) }
}

function pidGone(pid: number) {
  const row = processTable().get(pid)
  return !row || row.zombie
}

test("launch failures, gone owners, listener reservations, and aborted confirmation stay bounded", async () => {
  using temp = fixture()
  await ensureEnvironmentDirectories(temp.paths)
  const env = childEnvironment(temp.paths, "web")
  const log = join(temp.paths.logs, "web", "fixture.log")
  await expect(
    launchProcess("broken", { argv: ["/nonexistent/ellamaka-fixture", "arg"], cwd: temp.space, env, log }),
  ).rejects.toThrow()
  const gone: ProcessRecord = { role: "fixture", pid: 999_999, startIdentity: "never-started" }
  expect(identityState(gone)).toBe("gone")
  await stopProcess(gone)
  const reserved = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("reserved") })
  try {
    const listeners = await allocateListeners(["backend", "frontend", "cdp"])
    expect(listeners.map(({ host }) => host)).toEqual(["127.0.0.1", "127.0.0.1", "127.0.0.1"])
    expect(new Set(listeners.map(({ port }) => port)).size).toBe(3)
    expect(listeners.some(({ port }) => port === reserved.port)).toBe(false)
    for (const listener of listeners) {
      const server = Bun.serve({ hostname: "127.0.0.1", port: listener.port, fetch: () => new Response("free") })
      await server.stop(true)
    }
  } finally {
    await reserved.stop(true)
  }
  const child = await launchProcess("fixture", {
    argv: [
      process.execPath,
      "--no-env-file",
      "-e",
      "setInterval(() => {}, 1000); process.on('SIGTERM', () => process.exit(0))",
    ],
    cwd: temp.space,
    env,
    log,
  })
  try {
    const listener = (await allocateListeners(["fixture"]))[0]!
    await expect(confirmListener(listener, child.record, "/", AbortSignal.abort())).rejects.toThrow()
    await stopProcess(child.record)
    await waitGone(child.record)
  } finally {
    if (identityState(child.record) !== "gone") {
      process.kill(-(child.record.group ?? child.record.pid), "SIGKILL")
      await child.exited
    }
  }
})

test("a foreground child that exits before registration preserves its actual exit code", async () => {
  using temp = fixture()
  await ensureEnvironmentDirectories(temp.paths)
  for (const code of [0, 7]) {
    const child = await launchProcess(
      "tui",
      {
        argv: [process.execPath, "--no-env-file", "-e", `process.exit(${code})`],
        cwd: temp.space,
        env: childEnvironment(temp.paths, "tui"),
        log: join(temp.paths.logs, "tui", "fixture.log"),
      },
      true,
      () => new Map(),
    )
    expect(child.record).toBeUndefined()
    expect(await child.exited).toBe(code)
  }
})

test("a surviving process group member is unknown, is refused, and is cleaned independently", async () => {
  using temp = fixture()
  await ensureEnvironmentDirectories(temp.paths)
  const env = childEnvironment(temp.paths, "web")
  const log = join(temp.paths.logs, "web", "group.log")
  const childPidFile = join(temp.space, "child.pid")
  const releaseFile = join(temp.space, "release")
  let child: { record: ProcessRecord; exited: Promise<number> } | undefined
  let descendant: number | undefined
  try {
    const launched = await launchProcess("fixture", {
      argv: [
        process.execPath,
        "--no-env-file",
        "-e",
        `
        const { existsSync, writeFileSync } = require("node:fs")
        const { join } = require("node:path")
        const spawned = Bun.spawn([process.execPath, "--no-env-file", "-e", "setInterval(() => {}, 1000)"], { stdio: ["ignore", "ignore", "ignore"] })
        writeFileSync(join(process.cwd(), "child.pid"), String(spawned.pid))
        const timer = setInterval(() => { if (existsSync(join(process.cwd(), "release"))) { clearInterval(timer); process.exit(0) } }, 10)
      `,
      ],
      cwd: temp.space,
      env,
      log,
    })
    child = launched
    descendant = await waitFor(
      () => (existsSync(childPidFile) ? Number(readFileSync(childPidFile, "utf8").trim()) : undefined),
      "owned descendant pid",
    )
    writeFileSync(releaseFile, "exit")
    expect(await launched.exited).toBe(0)
    await waitFor(() => (identityState(launched.record) === "unknown" ? true : undefined), "unknown group ownership")
    await expect(stopProcess(launched.record)).rejects.toThrow("Cannot prove ownership")
    expect(pidGone(descendant)).toBe(false)
  } finally {
    const owned = child
    if (owned) {
      if (identityState(owned.record) === "unknown") process.kill(-owned.record.pid, "SIGKILL")
      if (descendant !== undefined && !pidGone(descendant)) process.kill(descendant, "SIGKILL")
      await waitFor(
        () =>
          identityState(owned.record) === "gone" && (descendant === undefined || pidGone(descendant))
            ? true
            : undefined,
        "fixture group cleanup",
      )
    }
  }
})

test("stopProcess removes the owned leader and its descendant without touching a foreign sentinel", async () => {
  using temp = fixture()
  await ensureEnvironmentDirectories(temp.paths)
  const env = childEnvironment(temp.paths, "web")
  const log = join(temp.paths.logs, "web", "cleanup.log")
  const sentinel = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("sentinel") })
  const childPidFile = join(temp.space, "owned-child.pid")
  let child: { record: ProcessRecord; exited: Promise<number> } | undefined
  let descendant: number | undefined
  try {
    const launched = await launchProcess("web", {
      argv: [
        process.execPath,
        "--no-env-file",
        "-e",
        `
        const { writeFileSync } = require("node:fs")
        const { join } = require("node:path")
        const spawned = Bun.spawn([process.execPath, "--no-env-file", "-e", "setInterval(() => {}, 1000)"], { stdio: ["ignore", "ignore", "ignore"] })
        writeFileSync(join(process.cwd(), "owned-child.pid"), String(spawned.pid))
        process.on("SIGTERM", () => { spawned.kill("SIGTERM"); process.exit(0) })
        setInterval(() => {}, 1000)
      `,
      ],
      cwd: temp.space,
      env,
      log,
    })
    child = launched
    descendant = await waitFor(
      () => (existsSync(childPidFile) ? Number(readFileSync(childPidFile, "utf8").trim()) : undefined),
      "owned descendant pid",
    )
    await stopProcess(launched.record)
    await launched.exited
    await waitFor(
      () => (identityState(launched.record) === "gone" && pidGone(descendant!) ? true : undefined),
      "owned process cleanup",
    )
    expect(identityState(launched.record)).toBe("gone")
    expect(pidGone(descendant)).toBe(true)
    expect(await (await fetch(`http://127.0.0.1:${sentinel.port}`)).text()).toBe("sentinel")
  } finally {
    if (child && identityState(child.record) !== "gone") process.kill(-child.record.pid, "SIGKILL")
    if (descendant !== undefined && !pidGone(descendant)) process.kill(descendant, "SIGKILL")
    await sentinel.stop(true)
  }
})

test("allocateListeners prefers legacy default ports and auto-increments past occupied ones", async () => {
  const block: ReturnType<typeof Bun.serve>[] = []
  let base = 0
  for (let attempt = 0; attempt < 20; attempt++) {
    const candidate = 42_000 + Math.floor(Math.random() * 10_000)
    const opened: ReturnType<typeof Bun.serve>[] = []
    try {
      for (let offset = 0; offset < 4; offset++) {
        opened.push(Bun.serve({ hostname: "127.0.0.1", port: candidate + offset, fetch: () => new Response("probe") }))
      }
      base = candidate
      await Promise.all(opened.map((server) => server.stop(true)))
      break
    } catch {
      await Promise.all(opened.map((server) => server.stop(true)))
    }
  }
  expect(base).toBeGreaterThan(0)
  // Hold the first port so backend bumps to base+1, forcing frontend past it to base+2.
  block.push(Bun.serve({ hostname: "127.0.0.1", port: base, fetch: () => new Response("busy") }))
  try {
    const preferred = { backend: base, frontend: base + 1, cdp: base + 3 }
    const listeners = await allocateListeners(["backend", "frontend", "cdp"], preferred)
    expect(listeners).toEqual([
      { role: "backend", host: "127.0.0.1", port: base + 1 },
      { role: "frontend", host: "127.0.0.1", port: base + 2 },
      { role: "cdp", host: "127.0.0.1", port: base + 3 },
    ])
    await expect(allocateListeners(["backend"], { backend: 0 })).rejects.toThrow("Invalid preferred port")
  } finally {
    await Promise.all(block.map((server) => server.stop(true)))
  }

  // A listener bound on [::1] must also be skipped even though 127.0.0.1 bind alone would succeed.
  let ipv6: ReturnType<typeof Bun.serve> | undefined
  try {
    ipv6 = Bun.serve({ hostname: "::1", port: 0, fetch: () => new Response("v6") })
  } catch {
    // Host has no IPv6 loopback; skip this assertion.
  }
  if (ipv6) {
    try {
      const [picked] = await allocateListeners(["backend"], { backend: ipv6.port! })
      expect(picked!.port).toBeGreaterThan(ipv6.port!)
    } finally {
      await ipv6.stop(true)
    }
  }
})
