import { describe, expect, test } from "bun:test"
import { join } from "node:path"

// electron.vite.config.ts derives its inputs at module load from
// process.env, so each scenario runs the real config in its own short-lived
// Bun process and prints the resolved plain data. No packaging, Electron, or
// dev server is started.

const PACKAGE_ROOT = join(import.meta.dir, "../..")
const CONFIG = join(PACKAGE_ROOT, "electron.vite.config.ts")

type Resolved = {
  main: { envDir?: string; outDir?: string }
  preload: { envDir?: string; outDir?: string }
  renderer: {
    envDir?: string
    cacheDir?: string
    server: { host?: string; port?: number; strictPort?: boolean; proxy?: Record<string, unknown> }
  }
}

const PROBE = `
const mod = await import(${JSON.stringify(CONFIG)})
const raw = mod.default
const config = typeof raw === "function" ? await raw({ command: "serve", mode: "development" }) : raw
const server = config.renderer?.server ?? {}
const proxy = server.proxy ?? {}
console.log(JSON.stringify({
  main: { envDir: config.main?.envDir, outDir: config.main?.build?.outDir },
  preload: { envDir: config.preload?.envDir, outDir: config.preload?.build?.outDir },
  renderer: {
    envDir: config.renderer?.envDir,
    cacheDir: config.renderer?.cacheDir,
    server: {
      host: server.host,
      port: server.port,
      strictPort: server.strictPort,
      proxyKeys: Object.keys(proxy),
    },
  },
}))
`

function resolveConfig(env: Record<string, string | undefined>): Resolved {
  const childEnv: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue
    if (
      [
        "ELLAMAKA_DESKTOP_DEV",
        "WOPAL_DEV",
        "ELLAMAKA_DEV_USER_DATA",
        "ELLAMAKA_DEV_OUTPUT_DIR",
        "ELLAMAKA_DEV_SIDECAR_DIST",
        "ELLAMAKA_DEV_RENDERER_PORT",
        "ELLAMAKA_CHANNEL",
        "SENTRY_AUTH_TOKEN",
        "SENTRY_ORG",
        "SENTRY_PROJECT",
      ].includes(key)
    ) {
      continue
    }
    childEnv[key] = value
  }
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) childEnv[key] = value
  }
  const proc = Bun.spawnSync(["bun", "--no-env-file", "-e", PROBE], {
    cwd: PACKAGE_ROOT,
    env: childEnv,
    stdout: "pipe",
    stderr: "pipe",
  })
  if (proc.exitCode !== 0) {
    throw new Error(`config probe failed: ${proc.stderr.toString()}`)
  }
  return JSON.parse(proc.stdout.toString().trim().split("\n").at(-1)!) as Resolved
}

const NAMED = {
  ELLAMAKA_DESKTOP_DEV: "1",
  WOPAL_DEV: "1",
  ELLAMAKA_DEV_USER_DATA: "/tmp/ellamaka-named-desktop",
} as const

describe("Desktop electron-vite config under a named development launch", () => {
  test("binds the launcher renderer port strictly to loopback and keeps the DSH proxy", () => {
    const config = resolveConfig({
      ...NAMED,
      HOME: "/tmp/isolated-os-home",
      ELLAMAKA_DEV_RENDERER_PORT: "53412",
      ELLAMAKA_DSH_PROXY_TARGET: "http://127.0.0.1:48801",
    })
    expect(config.renderer.server.host).toBe("127.0.0.1")
    expect(config.renderer.server.port).toBe(53412)
    expect(config.renderer.server.strictPort).toBe(true)
    expect(config.renderer.server.proxyKeys).toEqual(["/dsh"])
  })

  test("routes build output and env/cache inputs to the launcher directories", () => {
    const config = resolveConfig({
      ...NAMED,
      ELLAMAKA_DEV_OUTPUT_DIR: "/tmp/runtime/app/out",
    })
    expect(config.main.outDir).toBe("/tmp/runtime/app/out/main")
    expect(config.preload.outDir).toBe("/tmp/runtime/app/out/preload")
    expect(config.main.envDir).toBe("/tmp/runtime/app")
    expect(config.preload.envDir).toBe("/tmp/runtime/app")
    expect(config.renderer.envDir).toBe("/tmp/runtime/app")
    expect(config.renderer.cacheDir).toBe(join("/tmp/runtime/app", "renderer-cache"))
  })

  test("an invalid injected port fails the config instead of starting on another port", () => {
    expect(() =>
      resolveConfig({
        ...NAMED,
        HOME: "/tmp/isolated-os-home",
        ELLAMAKA_DEV_RENDERER_PORT: "0",
      }),
    ).toThrow("ELLAMAKA_DEV_RENDERER_PORT")
  })

  test("without a renderer port the config keeps electron-vite's default server", () => {
    const config = resolveConfig({ ...NAMED, HOME: "/tmp/isolated-os-home" })
    expect(config.renderer.server.host).toBeUndefined()
    expect(config.renderer.server.port).toBeUndefined()
    expect(config.renderer.server.strictPort).toBeUndefined()
  })
})

describe("Desktop electron-vite config without a named development launch", () => {
  test("the other dev entry ignores the named build and renderer inputs", () => {
    const config = resolveConfig({
      WOPAL_DEV: "1",
      ELLAMAKA_DESKTOP_DEV: "1",
      HOME: "/tmp/real-home",
      ELLAMAKA_DEV_OUTPUT_DIR: "/tmp/should-not-be-used",
      ELLAMAKA_DEV_RENDERER_PORT: "53412",
    })
    expect(config.renderer.server.port).toBeUndefined()
    expect(config.renderer.server.strictPort).toBeUndefined()
    expect(config.renderer.cacheDir).toBeUndefined()
    // electron-vite keeps its own defaults rather than the launcher directory.
    expect(config.main.outDir).toBeUndefined()
    expect(config.preload.outDir).toBeUndefined()
  })
})
