import { expect, test } from "bun:test"
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { ensureEnvironmentDirectories } from "../../src/dev/environment"
import {
  devRuntimeEnv,
  readRegistration,
  requireStopped,
  serviceFacts,
  startBackend,
  stopService,
} from "../../src/dev/services"
import { registration, serviceFixture } from "./service-fixture"

test("registration validation distinguishes never-started, stopped, damaged, and unknown ownership", async () => {
  using temp = serviceFixture()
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
  using temp = serviceFixture()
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
  using temp = serviceFixture()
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

test("devRuntimeEnv restores legacy debug, plugin log, models fallback, and Desktop install command contracts", () => {
  using temp = serviceFixture()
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
