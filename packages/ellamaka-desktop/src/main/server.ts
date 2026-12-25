import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { app, utilityProcess } from "electron"
import type { Details } from "electron"
import { WSL_ENABLED_KEY } from "./constants"
import { resolveDesktopProductPaths } from "./onboarding-gate"
import { getStore } from "./store"
import type { SqliteMigrationProgress } from "../preload/types"
import type { SidecarSpawnFactory } from "./sidecar-supervisor"
import {
  captureSidecarExperimentalConfig,
  getCapturedSidecarExperimentalConfig,
  stripSidecarOpencodeEnv,
} from "./sidecar-credentials"
import { protectNamedDevChildEnv, stripNamedDevIsolationEnv } from "@wopal/ellamaka-core/wopal-home-env"
import { isNamedDevLaunch } from "./dev-launch"

export type WslConfig = { enabled: boolean }

export type HealthCheck = { wait: Promise<void> }

type SidecarMessage =
  | { type: "sqlite"; progress: SqliteMigrationProgress }
  | { type: "ready" }
  | { type: "dshLegacyAdoptionRequired" }
  | { type: "stopped" }
  | { type: "error"; error: { message: string; stack?: string } }

export type SidecarLogLevel = "DEBUG" | "INFO" | "WARN" | "ERROR"

export type SidecarListener = {
  stop(): Promise<void>
  setLogLevel(level: SidecarLogLevel): void
  /** Confirm the one-time adoption of an unversioned DSH Home. */
  adoptLegacyDshHome(): void
}

export type SpawnedServer = {
  listener: SidecarListener
  health: { wait: Promise<void> }
}

const SIDECAR_SERVICE_NAME = "ellamaka server"
const SIDECAR_START_STALL_TIMEOUT = 60_000
const SIDECAR_STOP_TIMEOUT = 6_000
const SIDECAR_OUTPUT_WINDOW_MS = 10_000
const SIDECAR_OUTPUT_MAX_PER_WINDOW = 20

/** Injection seam for the Electron utility-process fork (tests drive the real spawn path). */
export type SidecarFork = typeof utilityProcess.fork

type SpawnLocalServerOptions = {
  needsMigration: boolean
  fork?: SidecarFork
  onSqliteProgress?: (progress: SqliteMigrationProgress) => void
  onDshLegacyAdoptionRequired?: () => void
  onStdout?: (message: string) => void
  onStderr?: (message: string) => void
  onExit?: (code: number) => void
}

export interface SidecarOutputForwarder {
  write(chunk: Buffer | string): void
  flush(): void
}

/**
 * The sidecar protocol uses IPC for state and startup, so stdout/stderr are
 * diagnostics only. Bound that relay before it reaches electron-log: a broken
 * dependency must not turn one sidecar warning into thousands of Desktop WARN
 * entries. The first records are retained and every dropped burst is made
 * visible as one summary record.
 */
export function createSidecarOutputForwarder(
  onOutput: ((message: string) => void) | undefined,
  options: {
    windowMs?: number
    maxPerWindow?: number
    now?: () => number
  } = {},
): SidecarOutputForwarder {
  const windowMs = options.windowMs ?? SIDECAR_OUTPUT_WINDOW_MS
  const maxPerWindow = options.maxPerWindow ?? SIDECAR_OUTPUT_MAX_PER_WINDOW
  const now = options.now ?? Date.now
  let windowStarted = now()
  let emitted = 0
  let suppressed = 0
  let previous: string | undefined

  const flush = () => {
    if (suppressed > 0) onOutput?.(`sidecar output suppressed ${suppressed} records in ${windowMs}ms`)
    suppressed = 0
  }

  const rotateWindow = (at: number) => {
    if (at - windowStarted < windowMs) return
    flush()
    windowStarted = at
    emitted = 0
    previous = undefined
  }

  return {
    write(chunk) {
      const message = String(chunk).trimEnd()
      if (!message) return
      const at = now()
      rotateWindow(at)
      if (message === previous || emitted >= maxPerWindow) {
        suppressed++
        return
      }
      previous = message
      emitted++
      onOutput?.(message)
    },
    flush,
  }
}

export function getWslConfig(): WslConfig {
  const value = getStore().get(WSL_ENABLED_KEY)
  return { enabled: typeof value === "boolean" ? value : false }
}

export function setWslConfig(config: WslConfig) {
  getStore().set(WSL_ENABLED_KEY, config.enabled)
}

/**
 * One Host Environment snapshot for this Desktop run: the effective product
 * root plus the environment the sidecar is created with. Production code never
 * rebuilds this from `process.env`; the startup path resolves it once through
 * `resolveDesktopHostEnvironment()` and hands the same value to every consumer.
 */
export type DesktopHostEnvironment = {
  home: string
  env: Record<string, string>
  /** Target test Space for a named development launch; absent otherwise. */
  space?: string
  /** Whether `home` came from an explicit launch/shell WOPAL_HOME (false for local-dev default fallback). */
  homeExplicit?: boolean
}

export async function spawnLocalServer(
  hostname: string,
  port: number,
  password: string,
  host: DesktopHostEnvironment,
  options: SpawnLocalServerOptions,
) {
  const sidecar = join(dirname(fileURLToPath(import.meta.url)), "sidecar.js")
  const paths = resolveDesktopProductPaths(host.home)
  const fork: SidecarFork = options.fork ?? ((...args) => utilityProcess.fork(...args))
  const child = fork(sidecar, [], {
    // A named development launch runs the Sidecar against its target test
    // Space; every other launch keeps the Main process working directory.
    cwd: host.space ?? process.cwd(),
    env: createSidecarEnv(password, host, app.isPackaged),
    serviceName: SIDECAR_SERVICE_NAME,
    stdio: "pipe",
    // Node otherwise prints process warnings directly to stderr even when the
    // sidecar's structured warning handler records them. Keep the raw printer
    // off so a MaxListeners warning cannot be relayed as an unbounded Desktop
    // WARN flood; `Log.init()` in the sidecar still captures every warning.
    execArgv: ["--experimental-strip-types", "--expose-internals", "--no-warnings"],
  })
  const stdout = createSidecarOutputForwarder(options.onStdout)
  const stderr = createSidecarOutputForwarder(options.onStderr)
  let exited = false
  const exit = defer<number>()

  const onProcessGone = (_event: unknown, details: Details) => {
    if (details.type !== "Utility" || details.name !== SIDECAR_SERVICE_NAME) return
    options.onStderr?.(`utility process gone reason=${details.reason} exitCode=${details.exitCode}`)
  }

  app.on("child-process-gone", onProcessGone)
  child.once("exit", (code) => {
    exited = true
    app.off("child-process-gone", onProcessGone)
    stdout.flush()
    stderr.flush()
    options.onExit?.(code)
    exit.resolve(code)
  })
  child.on("error", (error) => options.onStderr?.(`utility process error: ${serializeError(error).message}`))

  child.stdout?.on("data", (chunk: Buffer) => stdout.write(chunk))
  child.stderr?.on("data", (chunk: Buffer) => stderr.write(chunk))

  await new Promise<void>((resolve, reject) => {
    let done = false
    let timeout: NodeJS.Timeout

    const fail = (error: Error) => {
      if (done) return
      done = true
      cleanup()
      reject(error)
    }

    const refreshTimeout = () => {
      clearTimeout(timeout)
      timeout = setTimeout(() => {
        fail(new Error(`Sidecar did not become ready within ${SIDECAR_START_STALL_TIMEOUT}ms: ${sidecar}`))
      }, SIDECAR_START_STALL_TIMEOUT)
    }

    const onMessage = (message: SidecarMessage) => {
      if (message.type === "sqlite") {
        refreshTimeout()
        options.onSqliteProgress?.(message.progress)
        return
      }
      if (message.type === "ready") {
        if (done) return
        done = true
        clearTimeout(timeout)
        child.off("exit", onExit)
        // DSH preparation continues after readiness, so keep this listener for
        // later adoption notices until the child exits.
        resolve()
        return
      }
      if (message.type === "dshLegacyAdoptionRequired") {
        options.onDshLegacyAdoptionRequired?.()
        return
      }
      if (message.type === "error") {
        fail(Object.assign(new Error(message.error.message), { stack: message.error.stack }))
      }
    }
    const onExit = (code: number) => {
      fail(new Error(`Sidecar exited before ready with code ${code}`))
    }
    const cleanup = () => {
      clearTimeout(timeout)
      child.off("message", onMessage)
      child.off("exit", onExit)
    }
    child.once("exit", () => child.off("message", onMessage))

    child.on("message", onMessage)
    child.on("exit", onExit)
    refreshTimeout()
    child.postMessage({
      type: "start",
      hostname,
      port,
      password,
      needsMigration: options.needsMigration,
      // Drive the unified DSH Runtime Manager from the same product root this
      // run resolved, never from a possibly-stale child env. The plugin-log
      // directory is enough; each profile derives its own
      // `dsh-plugins-<profile>.log` inside it.
      wopalHome: paths.home,
      pluginLogDir: paths.dshLogDir,
      runtimeLogFile: paths.dshRuntimeLogFile,
    })
  }).catch((error) => {
    if (!exited) child.kill()
    throw error
  })

  const wait = (async () => {
    const url = `http://${hostname}:${port}`
    let healthy = false
    const gone = exit.promise.then((code) => {
      if (healthy) return
      throw new Error(`Sidecar exited before health check passed with code ${code}`)
    })

    const ready = async () => {
      while (true) {
        await new Promise((resolve) => setTimeout(resolve, 100))
        if (await checkHealth(url, password)) {
          healthy = true
          return
        }
      }
    }

    await Promise.race([ready(), gone])
  })()

  let stopping: Promise<void> | undefined

  return {
    listener: {
      stop: () => {
        if (stopping) return stopping
        if (exited) return Promise.resolve()
        child.postMessage({ type: "stop" })
        stopping = Promise.race([
          exit.promise.then(() => undefined),
          delay(SIDECAR_STOP_TIMEOUT).then(() => {
            if (!exited) child.kill()
          }),
        ])
        return stopping
      },
      setLogLevel: (level: SidecarLogLevel) => {
        if (!exited) child.postMessage({ type: "setLogLevel", level })
      },
      adoptLegacyDshHome: () => {
        if (!exited) child.postMessage({ type: "adoptLegacyDshHome" })
      },
    },
    health: { wait },
  }
}

export async function checkHealth(url: string, password?: string | null): Promise<boolean> {
  let healthUrl: URL
  try {
    healthUrl = new URL("/global/health", url)
  } catch {
    return false
  }

  const headers = new Headers()
  if (password) {
    const auth = Buffer.from(`ellamaka:${password}`).toString("base64")
    headers.set("authorization", `Basic ${auth}`)
  }

  try {
    const res = await fetch(healthUrl, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(3000),
    })
    return res.ok
  } catch {
    return false
  }
}

/**
 * Builds the explicit env for the sidecar utility process. Credentials and the
 * engine switches are written here — never into the main process's
 * process.env — so the sidecar child env carries exactly what the engine needs
 * and no other process (agent terminal, etc.) inherits server credentials.
 */
function resolveBundledPnpmDir(): string | undefined {
  if (app.isPackaged) {
    return typeof process.resourcesPath === "string" && process.resourcesPath.length > 0
      ? join(process.resourcesPath, "pnpm")
      : undefined
  }
  const appPath = typeof app.getAppPath === "function" ? app.getAppPath() : undefined
  return appPath ? join(appPath, "resources", "pnpm") : undefined
}

export function createSidecarEnv(
  password: string,
  host: DesktopHostEnvironment,
  packaged: boolean = app.isPackaged,
): Record<string, string> {
  const base = { ...host.env }
  const named = isNamedDevLaunch(packaged, base)
  const sanitized = named ? stripNamedDevIsolationEnv(base) : base
  // Preserve and re-assert the named development fixed-Home contract on the
  // sidecar child environment; shellEnv filtering and other child overrides
  // cannot redirect its Home or shell roots.
  const env = protectNamedDevChildEnv(sanitized, { source: sanitized, installationLocal: !packaged })
  const omitImplicitHome = !packaged && env.WOPAL_DEV === "1" && host.homeExplicit === false
  delete env.DEBUG
  if (process.platform === "linux") delete env.LD_PRELOAD
  // The login shell may carry sidecar-only OPENCODE_* values (e.g. a developer
  // who exported them in their shell rc). Those belong to the sidecar process,
  // never to the Electron main process: capture the user-configured switches
  // from the Host Environment so they can be forwarded to the sidecar instead
  // of silently dropped, then strip them from the sidecar base env before the
  // Desktop-owned values are applied.
  captureSidecarExperimentalConfig(env)
  const pnpmDir = resolveBundledPnpmDir()
  const baseEnv = stripSidecarOpencodeEnv(env)
  if (omitImplicitHome) delete baseEnv.WOPAL_HOME
  return Object.assign(
    baseEnv,
    {
      ELLAMAKA_SERVER_USERNAME: "ellamaka",
      ELLAMAKA_SERVER_PASSWORD: password,
      OPENCODE_CLIENT: "ellamaka-desktop",
      ELLAMAKA_DESKTOP_VERSION: app.getVersion(),
      OPENCODE_DISABLE_EMBEDDED_WEB_UI: "true",
      OPENCODE_EXPERIMENTAL_ICON_DISCOVERY: "true",
      OPENCODE_EXPERIMENTAL_FILEWATCHER: "true",
      // Explicit/packaged launches always pin WOPAL_HOME. An ordinary local-dev
      // launch that fell back to the default Home leaves it unset so Setup
      // keeps onboarding Home selection unlocked.
      ...(omitImplicitHome ? {} : { WOPAL_HOME: host.home }),
      // Official rc.1 packages resolve their harness home through $DSH_HOME
      // directly (e.g. dsh-agent-presets' user preset root), bypassing every
      // ctx/config seam the integration owns. Point it at the official-layout
      // home so those resolutions land inside $WOPAL_HOME/dsh/home (A1 layout
      // alignment) and never touch ~/.dsh.
      DSH_HOME: join(host.home, "dsh", "home"),
      ...(pnpmDir ? { ELLAMAKA_DSH_PNPM_DIR: pnpmDir } : {}),
    },
    // User-configured experimental switches win over the desktop defaults.
    getCapturedSidecarExperimentalConfig(),
  )
}

function delay(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms))
}

function serializeError(error: unknown) {
  if (error instanceof Error) return { message: error.message, stack: error.stack }
  return { message: String(error) }
}

function defer<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/**
 * Creates a SidecarSpawnFactory that wraps spawnLocalServer.
 * This is the injectable factory used by SidecarSupervisor.
 */
export function createSidecarSpawner(
  needsMigration: boolean,
  host: DesktopHostEnvironment,
  fork?: SidecarFork,
): SidecarSpawnFactory {
  return (hostname, port, password, options) =>
    spawnLocalServer(hostname, port, password, host, {
      needsMigration,
      fork,
      onSqliteProgress: options.onSqliteProgress,
      onDshLegacyAdoptionRequired: options.onDshLegacyAdoptionRequired,
      onStdout: options.onStdout,
      onStderr: options.onStderr,
      onExit: options.onExit,
    })
}
