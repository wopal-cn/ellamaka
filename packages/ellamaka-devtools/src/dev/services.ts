import {
  lstatSync,
  openSync,
  closeSync,
  constants,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { type LaunchOptions } from "./arguments"
import {
  childEnvironment,
  type EnvironmentPaths,
  publishJson,
  services,
  type Service,
  withEnvironmentLock,
} from "./environment"
import {
  allocateListeners,
  confirmListener,
  describeListeners,
  identityState,
  inOwnedProcess,
  launchProcess,
  listenerPids,
  processTable,
  stopProcess,
  type CommandSpec,
  type ProcessRecord,
} from "./processes"
import type { Source } from "./source"

const processSchema = z.object({
  role: z.string(),
  pid: z.number().int().positive(),
  startIdentity: z.string().min(1),
  group: z.number().int().positive().optional(),
})
const listenerSchema = z.object({
  role: z.string(),
  host: z.literal("127.0.0.1"),
  port: z.number().int().min(1).max(65535),
})
const registrationSchema = z.object({
  version: z.literal(1),
  service: z.enum(services),
  worktree: z.string().startsWith("/"),
  branch: z.string().nullable(),
  commit: z.string().regex(/^[0-9a-f]{40}$/),
  options: z.object({
    debug: z.boolean(),
    cdpDebug: z.boolean(),
    backendOnly: z.boolean().optional(),
    withDoc: z.boolean().optional(),
    attach: z.boolean().optional(),
    noRebuild: z.boolean().optional(),
    cwd: z.string().startsWith("/").optional(),
  }),
  processes: z.array(processSchema),
  listeners: z.array(listenerSchema),
  operation: z.enum(["starting", "stopping"]).nullable(),
})
export type Registration = z.infer<typeof registrationSchema>

function registrationPath(paths: EnvironmentPaths, service: Service) {
  return join(paths.runtime, `${service}.json`)
}

// The marker is written before a service can create an owned resource. A
// missing record is only benign when there has never been a launch attempt.
function historyPath(paths: EnvironmentPaths, service: Service) {
  return join(paths.runtime, `${service}.started`)
}

export function readRegistration(paths: EnvironmentPaths, service: Service): Registration | undefined {
  const file = registrationPath(paths, service)
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat) {
    if (lstatSync(historyPath(paths, service), { throwIfNoEntry: false }))
      throw new Error(`${service}: registration is missing; inspect ${paths.runtime}`)
    return
  }
  if (!stat.isFile() || realpathSync(file) !== file) throw new Error(`${service}: invalid registration path`)
  const result = registrationSchema.safeParse(JSON.parse(readFileSync(file, "utf8")))
  if (!result.success || result.data.service !== service)
    throw new Error(`${service}: invalid or unsupported registration`)
  return result.data
}

export function publish(paths: EnvironmentPaths, record: Registration) {
  publishJson(registrationPath(paths, record.service), record)
}

export function serviceFacts(paths: EnvironmentPaths, service: Service) {
  try {
    const record = readRegistration(paths, service)
    if (!record) return { state: "stopped" as const, record, live: [] }
    const table = record.processes.length ? processTable() : new Map()
    const states = record.processes.map((item) => ({ item, state: identityState(item, table) }))
    const live = states.filter(({ state }) => state === "live").map(({ item }) => item)
    if (states.some(({ state }) => state === "unknown")) {
      return { state: "unknown" as const, record, live, reason: "Unconfirmed process ownership" }
    }
    if (!live.length) {
      if (record.operation)
        return { state: "unknown" as const, record, live, reason: "Interrupted management operation" }
      return { state: "stopped" as const, record, live }
    }
    if (record.operation) return { state: record.operation, record, live }
    const requiredWebRoles = [
      "watcher",
      "backend",
      ...(record.options.backendOnly ? [] : ["frontend"]),
      ...(record.options.withDoc ? ["doc"] : []),
    ]
    const running =
      service === "web"
        ? requiredWebRoles.every((role) => live.some((item) => item.role === role))
        : live.some((item) => item.role === service)
    if (!running)
      return { state: "unhealthy" as const, record, live, reason: "A required service process is not running" }
    for (const listener of record.listeners) {
      const role = service === "desktop" ? "desktop" : listener.role === "cdp" ? "browser" : listener.role
      const owner = live.find((item) => item.role === role)
      const entries = listenerPids(listener)
      // Refresh ps if a listening PID appeared after our initial snapshot.
      const currentTable = entries.some(({ pid }) => !table.has(pid)) ? processTable() : table
      if (
        !owner ||
        !entries.length ||
        entries.some(
          ({ pid, address }) =>
            address !== `${listener.host}:${listener.port}` || !inOwnedProcess(pid, owner, currentTable),
        )
      ) {
        const detail = entries.length ? ` (${describeListeners(entries)})` : " (no listener)"
        return {
          state: "unhealthy" as const,
          record,
          live,
          reason: `${listener.role} socket does not belong to the recorded service${detail}`,
        }
      }
    }
    return { state: "running" as const, record, live }
  } catch (error) {
    return {
      state: "unknown" as const,
      record: undefined,
      live: [],
      reason: error instanceof Error ? error.message : "Cannot verify service registration",
    }
  }
}

export function requireStopped(paths: EnvironmentPaths) {
  for (const service of services) {
    const facts = serviceFacts(paths, service)
    if (facts.state !== "stopped")
      throw new Error(
        `${paths.name}/${service}: ${facts.reason ?? facts.state}; stop ${service} and verify its processes before retrying`,
      )
  }
}

function logPath(paths: EnvironmentPaths, service: Service, role: string) {
  return join(paths.logs, service, `${role}.log`)
}

function liveBun() {
  return process.execPath
}

export function devRuntimeEnv(
  paths: EnvironmentPaths,
  worktree: string,
  service: Service,
  debug: boolean,
): Record<string, string> {
  const env: Record<string, string> = {}
  const modelsFallback = join(worktree, ".ci", "models.json")
  if (lstatSync(modelsFallback, { throwIfNoEntry: false })?.isFile()) {
    env.ELLAMAKA_MODELS_FALLBACK_PATH = modelsFallback
  }
  if (debug) {
    env.WOPAL_PLUGIN_LOG_LEVEL = "debug"
    env.WOPAL_PLUGIN_LOG_FILE = join(paths.logs, service, "wopal-plugins-debug.log")
  }
  if (service === "desktop") {
    env.ELLAMAKA_LOG_LEVEL = debug ? "DEBUG" : "INFO"
    const entry = join(worktree, "packages", "opencode", "src", "index.ts")
    // resolveInstallCommand splits ELLAMAKA_DSH_INSTALL_COMMAND on whitespace,
    // so only emit it when the entry path contains no whitespace.
    if (lstatSync(entry, { throwIfNoEntry: false })?.isFile() && !/\s/.test(entry)) {
      const runner = /\s/.test(liveBun()) ? "bun" : liveBun()
      env.ELLAMAKA_DSH_INSTALL_COMMAND = `${runner} ${entry}`
    }
  }
  return env
}

function runtime(
  paths: EnvironmentPaths,
  record: Registration,
  service: "web" | "tui",
  attachUrl?: string,
): CommandSpec {
  const source = record.worktree
  const cwd = service === "tui" && record.options.cwd ? record.options.cwd : paths.space
  if (service === "tui" && record.options.cwd && !statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`TUI cwd does not exist or is not a directory: ${cwd}`)
  }
  const env = {
    ...childEnvironment(paths, service),
    ...devRuntimeEnv(paths, source, service, record.options.debug),
    PWD: cwd,
  }
  const bun = liveBun()
  const args = [
    "--no-env-file",
    "--conditions=browser",
    "--preload",
    join(source, "packages/ellamaka-cordis/src/runtime/preload.ts"),
    "--preload",
    join(source, "node_modules/@opentui/solid/scripts/preload.ts"),
    join(source, "packages/opencode/src/index.ts"),
  ]
  if (record.options.debug) args.push("--log-level", "DEBUG")
  if (service === "web") {
    const backend = record.listeners.find(({ role }) => role === "backend")!
    const frontend = record.listeners.find(({ role }) => role === "frontend")
    args.push("serve", "--hostname", "127.0.0.1", "--no-mdns", "--port", String(backend.port))
    if (frontend) args.push("--cors", `http://127.0.0.1:${frontend.port}`)
  } else if (attachUrl) {
    args.push("attach", attachUrl, "--dir", cwd)
  }
  return { argv: [bun, ...args], cwd, env, log: logPath(paths, service, service === "web" ? "backend" : "tui") }
}

async function registerProcess(paths: EnvironmentPaths, record: Registration, owner: ProcessRecord) {
  record.processes.push(owner)
  try {
    publish(paths, record)
  } catch (error) {
    await stopProcess(owner)
    throw error
  }
}

async function recordProcess(paths: EnvironmentPaths, record: Registration, role: string, spec: CommandSpec) {
  const child = await launchProcess(role, spec)
  await registerProcess(paths, record, child.record)
  return child
}

export async function startBackend(paths: EnvironmentPaths, record: Registration, signal?: AbortSignal) {
  const listener = record.listeners.find(({ role }) => role === "backend")!
  const occupied = listenerPids(listener)
  if (occupied.length)
    throw new Error(`Web backend port ${listener.port} is already occupied by ${describeListeners(occupied)}`)
  const log = logPath(paths, "web", "backend")
  const child = await recordProcess(paths, record, "backend", runtime(paths, record, "web"))
  try {
    await confirmListener(listener, child.record, "/global/health", signal)
  } catch (error) {
    throw new Error(`${error instanceof Error ? error.message : "Backend startup failed"}; see ${log}`, {
      cause: error,
    })
  }
  return child
}

async function startFrontend(paths: EnvironmentPaths, record: Registration) {
  const backend = record.listeners.find(({ role }) => role === "backend")!
  const frontend = record.listeners.find(({ role }) => role === "frontend")!
  const env = {
    ...childEnvironment(paths, "web"),
    VITE_ELLAMAKA_SERVER_HOST: backend.host,
    VITE_ELLAMAKA_SERVER_PORT: String(backend.port),
    ELLAMAKA_DSH_PROXY_TARGET: `http://${backend.host}:${backend.port}`,
  }
  const cwd = join(record.worktree, "packages", "ellamaka-app")
  const child = await recordProcess(paths, record, "frontend", {
    argv: [
      liveBun(),
      "--no-env-file",
      "--no-install",
      join(record.worktree, "packages/ellamaka-devtools/src/dev/frontend.ts"),
      cwd,
      String(frontend.port),
    ],
    cwd: paths.space,
    env,
    log: logPath(paths, "web", "frontend"),
  })
  await confirmListener(frontend, child.record, "/")
}

async function startDoc(paths: EnvironmentPaths, record: Registration) {
  const backend = record.listeners.find(({ role }) => role === "backend")!
  const doc = record.listeners.find(({ role }) => role === "doc")!
  const script = join(record.worktree, "scripts", "scalar-doc.ts")
  const env = {
    ...childEnvironment(paths, "web"),
    SCALAR_HOST: doc.host,
    SCALAR_PORT: String(doc.port),
    SCALAR_API: `http://${backend.host}:${backend.port}`,
  }
  const child = await recordProcess(paths, record, "doc", {
    argv: [liveBun(), "--no-env-file", script, "--no-open"],
    cwd: paths.space,
    env,
    log: logPath(paths, "web", "doc"),
  })
  await confirmListener(doc, child.record, "/api/doc.json")
}

async function startBrowser(paths: EnvironmentPaths, record: Registration) {
  const cdp = record.listeners.find(({ role }) => role === "cdp")!
  const frontend = record.listeners.find(({ role }) => role === "frontend")!
  const chrome = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    Bun.which("google-chrome"),
    Bun.which("chromium"),
  ].find((path) => path && lstatSync(path, { throwIfNoEntry: false }))
  if (!chrome) throw new Error("Web CDP requires Chrome or Chromium on this host")
  const profile = join(paths.runtime, "web-cdp")
  mkdirSync(profile, { recursive: true, mode: 0o700 })
  if (realpathSync(profile) !== profile) throw new Error("Invalid web CDP profile path")
  const child = await recordProcess(paths, record, "browser", {
    argv: [
      chrome,
      `--user-data-dir=${profile}`,
      "--remote-debugging-address=127.0.0.1",
      `--remote-debugging-port=${cdp.port}`,
      "--no-first-run",
      "--no-default-browser-check",
      `http://${frontend.host}:${frontend.port}/workbench`,
    ],
    cwd: paths.space,
    env: childEnvironment(paths, "web"),
    log: logPath(paths, "web", "cdp"),
  })
  await confirmListener(cdp, child.record, "/json/version")
}

export type DesktopLauncher = (
  paths: EnvironmentPaths,
  record: Registration,
  launch: (spec: CommandSpec) => Promise<ProcessRecord>,
) => Promise<void>

export const PREFERRED_PORTS: Readonly<Partial<Record<Service, Readonly<Record<string, number>>>>> = {
  web: { backend: 4096, frontend: 3000, doc: 4100, cdp: 9222 },
  desktop: { sidecar: 4097, renderer: 5173, cdp: 9222 },
}

export async function startService(
  paths: EnvironmentPaths,
  source: Source,
  service: Service,
  options: LaunchOptions,
  desktop: DesktopLauncher,
  preferredPorts: Readonly<Record<string, number>> = process.env.NODE_ENV === "test"
    ? {}
    : (PREFERRED_PORTS[service] ?? {}),
) {
  if (service === "tui" && options.cwd && !statSync(options.cwd, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`TUI cwd does not exist or is not a directory: ${options.cwd}`)
  }
  return withEnvironmentLock(paths, () => startServiceLocked(paths, source, service, options, desktop, preferredPorts))
}

export async function startServiceLocked(
  paths: EnvironmentPaths,
  source: Source,
  service: Service,
  options: LaunchOptions,
  desktop: DesktopLauncher,
  preferredPorts: Readonly<Record<string, number>> = process.env.NODE_ENV === "test"
    ? {}
    : (PREFERRED_PORTS[service] ?? {}),
) {
  if (service === "tui" && options.cwd && !statSync(options.cwd, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`TUI cwd does not exist or is not a directory: ${options.cwd}`)
  }
  processTable() // A denied host identity probe must fail before creating processes.
  for (const other of services) {
    const facts = serviceFacts(paths, other)
    if (facts.state === "stopped") continue
    if (facts.state === "unknown") throw new Error(`${other}: ${facts.reason}`)
    if (facts.record?.worktree !== source.worktree)
      throw new Error(`Active ${other} is from ${facts.record?.worktree}; stop all services for ${paths.name} first`)
    if (other === service) {
      if (facts.state !== "running")
        throw new Error(`${service} is ${facts.state}; inspect status or stop it before retrying`)
      return { record: facts.record, alreadyRunning: true as const }
    }
  }
  let attachUrl: string | undefined
  let autoStartedWeb = false
  const cleanupAutoStartedWeb = async (error: unknown) => {
    if (!autoStartedWeb) throw error
    try {
      await stopServiceLocked(paths, "web", false)
    } catch (cleanupError) {
      const message = error instanceof Error ? error.message : "Startup failed"
      const cleanup = cleanupError instanceof Error ? cleanupError.message : "Web cleanup failed"
      throw new Error(`${message}; web cleanup failed: ${cleanup}`, { cause: cleanupError })
    }
    throw error
  }
  if (service === "tui" && options.attach) {
    let webFacts = serviceFacts(paths, "web")
    if (webFacts.state === "stopped") {
      const started = await startServiceLocked(paths, source, "web", { debug: options.debug, cdpDebug: false }, desktop)
      autoStartedWeb = !started.alreadyRunning
      webFacts = { state: "running", record: started.record, live: [] }
    } else if (webFacts.state !== "running") {
      throw new Error(`web is ${webFacts.state}; inspect status or restart web before attaching TUI`)
    }
    const backend = webFacts.record?.listeners.find(({ role }) => role === "backend")
    if (!backend) {
      await cleanupAutoStartedWeb(new Error("Active web service has no backend listener to attach to"))
      throw new Error("Active web service has no backend listener to attach to")
    }
    attachUrl = `http://${backend.host}:${backend.port}`
  }
  const listenerRoles =
    service === "web"
      ? ["backend", ...(options.backendOnly ? [] : ["frontend"]), ...(options.withDoc ? ["doc"] : [])]
      : ["sidecar", "renderer"]
  if (options.cdpDebug) listenerRoles.push("cdp")
  let record: Registration
  try {
    const listeners = service === "tui" ? [] : await allocateListeners(listenerRoles, preferredPorts)
    record = { version: 1, service, ...source, options, processes: [], listeners, operation: "starting" }
    const logDir = join(paths.logs, service)
    mkdirSync(logDir, { recursive: true, mode: 0o700 })
    closeSync(
      openSync(
        historyPath(paths, service),
        constants.O_CREAT | constants.O_APPEND | constants.O_WRONLY | constants.O_NOFOLLOW,
        0o600,
      ),
    )
    publish(paths, record)
  } catch (error) {
    await cleanupAutoStartedWeb(error)
    throw error
  }
  try {
    let exited: Promise<number> | undefined
    if (service === "web") {
      await startBackend(paths, record)
      if (!options.backendOnly) await startFrontend(paths, record)
      if (options.withDoc) await startDoc(paths, record)
      if (options.cdpDebug) await startBrowser(paths, record)
      const watcherReady = join(paths.runtime, `web-watcher-${crypto.randomUUID()}.ready`)
      const watcher = await recordProcess(paths, record, "watcher", {
        argv: [
          liveBun(),
          "--no-env-file",
          join(record.worktree, "packages/ellamaka-devtools/src/dev/watcher.ts"),
          paths.owner,
          paths.name,
          watcherReady,
        ],
        cwd: paths.space,
        env: childEnvironment(paths, "web"),
        log: logPath(paths, "web", "watcher"),
      })
      const deadline = performance.now() + 10_000
      try {
        while (!lstatSync(watcherReady, { throwIfNoEntry: false })?.isFile()) {
          if (identityState(watcher.record) !== "live" || performance.now() >= deadline)
            throw new Error("Web source watcher did not become ready")
          await Bun.sleep(50)
        }
      } finally {
        rmSync(watcherReady, { force: true })
      }
    } else if (service === "desktop") {
      await desktop(paths, record, async (spec) => (await recordProcess(paths, record, "desktop", spec)).record)
    } else {
      const child = await launchProcess("tui", runtime(paths, record, "tui", attachUrl), true)
      if (child.record) await registerProcess(paths, record, child.record)
      exited = child.exited
    }
    record.operation = null
    publish(paths, record)
    return { record, exited }
  } catch (error) {
    const cleanupFailures: string[] = []
    try {
      await stopRegistration(paths, record)
    } catch (cleanupError) {
      cleanupFailures.push(cleanupError instanceof Error ? cleanupError.message : "Cleanup failed")
    }
    if (autoStartedWeb) {
      try {
        await stopServiceLocked(paths, "web", false)
      } catch (cleanupError) {
        cleanupFailures.push(
          `web cleanup failed: ${cleanupError instanceof Error ? cleanupError.message : "unknown error"}`,
        )
      }
    }
    if (cleanupFailures.length) {
      const message = error instanceof Error ? error.message : "Startup failed"
      throw new Error(`${message}; ${cleanupFailures.join("; ")}`, { cause: error })
    }
    throw error
  }
}

async function stopRegistration(paths: EnvironmentPaths, record: Registration) {
  record.operation = "stopping"
  publish(paths, record)
  const ordered = [...record.processes].sort((a, b) => Number(b.role === "watcher") - Number(a.role === "watcher"))
  const failures: unknown[] = []
  for (const owner of ordered) {
    try {
      await stopProcess(owner)
    } catch (error) {
      failures.push(error)
    }
  }
  if (failures.length)
    throw new Error(failures.map((error) => (error instanceof Error ? error.message : "Cleanup failed")).join("; "))
  record.operation = null
  publish(paths, record)
}

// stop/restart web must close watcher scheduling first: an in-flight reload
// would otherwise start a new backend while the service is being stopped.
// Signalling the watcher aborts its reload; cleanup then stops every remaining
// owned process.
export async function quietWebWatcher(paths: EnvironmentPaths) {
  const facts = serviceFacts(paths, "web")
  // A damaged or unverifiable registration must be reported by stop, not
  // partially dismantled while its ownership is still unknown.
  if (facts.state === "unknown") return
  const watcher = facts.record?.processes.find(({ role }) => role === "watcher")
  if (!watcher) return
  const state = identityState(watcher)
  if (state === "gone") return
  if (state === "unknown") throw new Error("web: cannot confirm the watcher identity before stopping")
  try {
    process.kill(watcher.pid, "SIGTERM")
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error
  }
  const deadline = performance.now() + 20_000
  let current = identityState(watcher)
  while (current === "live" && performance.now() < deadline) {
    await Bun.sleep(50)
    current = identityState(watcher)
  }
  if (current === "live") await stopProcess(watcher)
  else if (current === "unknown") throw new Error("web: cannot confirm the watcher stopped")
}

export type StopResult = {
  service: Service
  wasRunning: boolean
  pids: { role: string; pid: number }[]
  logsCleaned: boolean
}

export async function stopService(paths: EnvironmentPaths, service: Service, cleanLogs: boolean): Promise<StopResult> {
  return withEnvironmentLock(paths, () => stopServiceLocked(paths, service, cleanLogs))
}

export async function stopServiceLocked(
  paths: EnvironmentPaths,
  service: Service,
  cleanLogs: boolean,
): Promise<StopResult> {
  let facts = serviceFacts(paths, service)
  if (facts.state === "unknown") throw new Error(`${service}: ${facts.reason}`)
  const wasRunning = facts.state !== "stopped"
  const pids = wasRunning ? facts.live.map(({ role, pid }) => ({ role, pid })) : []
  // Close watcher scheduling first so an in-flight reload cannot launch a new
  // backend while the rest of the service is being stopped.
  if (service === "web" && facts.state !== "stopped") {
    await quietWebWatcher(paths)
    // The watcher may have published a replacement identity while shutting down.
    facts = serviceFacts(paths, service)
    if (facts.state === "unknown") throw new Error(`${service}: ${facts.reason}`)
  }
  if (facts.record && facts.state !== "stopped") await stopRegistration(paths, facts.record)
  // Each Desktop launch stages its own build copy; it is only needed while running.
  if (service === "desktop") rmSync(join(paths.runtime, "desktop-builds"), { recursive: true, force: true })
  let logsCleaned = false
  if (cleanLogs) {
    const path = join(paths.logs, service)
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (stat && (!stat.isDirectory() || realpathSync(path) !== path))
      throw new Error(`${service}: invalid log directory`)
    if (stat) {
      rmSync(path, { recursive: true })
      logsCleaned = true
    }
  }
  return { service, wasRunning, pids, logsCleaned }
}
