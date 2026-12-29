import { lstatSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs"
import { join, resolve } from "node:path"
import { readGatewaySettings, type GatewaySettings } from "@wopal/ellamaka-core/gateway-settings"
import { updateGatewaySettings } from "@wopal/wopalspace"
import { type Command, parseCommand, helpText } from "./arguments"
import {
  assertWritableRoots,
  childEnvironment,
  ensureEnvironmentDirectories,
  ensureEnvironmentParent,
  environmentPaths,
  listEnvironments,
  readGatewayDevConfig,
  services,
  type EnvironmentPaths,
  withEnvironmentLock,
} from "./environment"
import { confirmListener, identityState, inOwnedProcess, type CommandSpec } from "./processes"
import {
  type DesktopLauncher,
  devRuntimeEnv,
  PREFERRED_PORTS,
  type Registration,
  requireStopped,
  serviceFacts,
  startServiceLocked,
  type StopResult,
  stopServiceLocked,
} from "./services"
import { localOntologySource, projectRepository, targetSource } from "./source"

const logPaths = (paths: EnvironmentPaths) => ({
  ...Object.fromEntries(services.map((service) => [service, join(paths.logs, service)])),
  dshShared: join(paths.home, "logs"),
})

async function ontologyService() {
  return import("./ontology")
}

function ontologyInputs({ home, space, runtime }: EnvironmentPaths) {
  return { home, space, runtime }
}

function checkOwned(paths: EnvironmentPaths) {
  if (!paths.exists) throw new Error(`${paths.name}: environment not found; run dev.sh --env ${paths.name} init`)
  if (!paths.owned) throw new Error(`${paths.name}: cannot confirm directory ownership; inspect ${paths.root}`)
}

async function gatewayNotice(gateway: GatewaySettings) {
  const modelInfo = new URL(`${gateway.baseURL}/models`)
  // The connection may have been intentionally edited by the user. Init only
  // probes the newly selected loopback endpoint; it never sends credentials.
  const response = await fetch(modelInfo, { signal: AbortSignal.timeout(900), redirect: "error", proxy: "" }).catch(
    () => undefined,
  )
  if (response) await response.body?.cancel()
  if (!response) console.error(`Gateway dev is not listening at ${gateway.baseURL}; model requests are not available`)
  else if (gateway.auth === "api-key")
    console.error("Gateway dev requires authentication; configure it separately in this isolated Home")
  else if (!response.ok) console.error(`Gateway dev model catalog is unavailable (HTTP ${response.status})`)
}

async function initialize(paths: EnvironmentPaths, repo: ReturnType<typeof projectRepository>, explicit: boolean) {
  const ontology = await ontologyService()
  if (paths.exists) {
    checkOwned(paths)
    assertWritableRoots(paths)
    const facts = ontology.inspectDevEnvironment(ontologyInputs(paths))
    if (facts.ready && (await readGatewaySettings(paths.home))) {
      if (explicit) console.log(`${paths.name}: already initialized (${facts.branch ?? "unknown branch"})`)
      return
    }
    if (!explicit && !facts.ready && facts.reason) console.error(`${paths.name}: ${facts.reason}`)
  }
  // Do not begin clone/assembly when no safe persisted Gateway address exists.
  if (!paths.exists || !(await readGatewaySettings(paths.home))) readGatewayDevConfig(repo.space)
  ensureEnvironmentDirectories(paths)
  assertWritableRoots(paths)
  let gateway: GatewaySettings | undefined
  await ontology.initializeDevEnvironment({
    ...ontologyInputs(paths),
    source: localOntologySource(repo),
    async configureGateway() {
      if (await readGatewaySettings(paths.home)) return
      gateway = readGatewayDevConfig(repo.space)
      await updateGatewaySettings(paths.home, gateway)
    },
  })
  if (gateway) await gatewayNotice(gateway)
  const inspected = ontology.inspectDevEnvironment(ontologyInputs(paths))
  if (!inspected.ready || !(await readGatewaySettings(paths.home))) {
    throw new Error(inspected.reason ?? "Initialization is incomplete; correct the reported issue and retry init")
  }
  if (explicit) console.log(`${paths.name}: initialized at ${paths.root}`)
}

type DesktopPreparation = (input: {
  worktree: string
  runtime: string
  env: NodeJS.ProcessEnv
  rendererPort: number
  sidecarPort: number
  cdpPort?: number
  noRebuild?: boolean
  log: string
}) => Promise<CommandSpec & { ready: string; release: () => Promise<void> }>

const desktop: DesktopLauncher = async (paths, record, launch) => {
  const worktree = record.worktree
  const renderer = record.listeners.find(({ role }) => role === "renderer")!
  const sidecar = record.listeners.find(({ role }) => role === "sidecar")!
  const cdp = record.listeners.find(({ role }) => role === "cdp")
  const env = {
    ...childEnvironment(paths, "desktop"),
    ...devRuntimeEnv(paths, worktree, "desktop", record.options.debug),
    ELLAMAKA_DESKTOP_DEV: "1",
    ELLAMAKA_DEV_USER_DATA: paths.desktop,
  }
  const { prepareDesktopDev }: { prepareDesktopDev: DesktopPreparation } = await import(
    join(worktree, "packages/ellamaka-desktop/scripts/dev.ts")
  )
  const spec = await prepareDesktopDev({
    worktree,
    runtime: paths.runtime,
    env,
    rendererPort: renderer.port,
    sidecarPort: sidecar.port,
    cdpPort: cdp?.port,
    noRebuild: record.options.noRebuild,
    log: join(paths.logs, "desktop", "launcher.log"),
  })
  try {
    const owner = await launch(spec)
    // Sidecar uses authenticated product HTTP. Its /doc route may be protected;
    // readiness is proven by the window/Sidecar bootstrap marker and socket owner.
    await confirmListener(renderer, owner, "/", AbortSignal.timeout(90_000), 90_000)
    if (cdp) await confirmListener(cdp, owner, "/json/version")
    const deadline = performance.now() + 90_000
    while (!lstatSync(spec.ready, { throwIfNoEntry: false })) {
      if (identityState(owner) !== "live" || performance.now() >= deadline)
        throw new Error("Desktop did not publish window/Sidecar readiness; inspect Desktop logs")
      await Bun.sleep(100)
    }
    if (realpathSync(spec.ready) !== spec.ready || !spec.ready.startsWith(paths.runtime + "/"))
      throw new Error("Invalid Desktop readiness marker")
    const marker: {
      version?: number
      pid?: number
      userData?: string
      rendererUrl?: string
      cdpPort?: number | null
      window?: { shown?: boolean }
      sidecar?: { status?: string; port?: number }
    } = JSON.parse(readFileSync(spec.ready, "utf8"))
    if (
      marker.version !== 1 ||
      !marker.pid ||
      !inOwnedProcess(marker.pid, owner) ||
      marker.userData !== paths.desktop ||
      !marker.window?.shown ||
      marker.sidecar?.status !== "ready" ||
      marker.sidecar.port !== sidecar.port ||
      !marker.rendererUrl ||
      new URL(marker.rendererUrl).origin !== `http://${renderer.host}:${renderer.port}` ||
      marker.cdpPort !== (cdp?.port ?? null)
    ) {
      throw new Error("Desktop readiness does not match the selected environment and listeners")
    }
    await confirmListener(sidecar, owner, "")
  } finally {
    await spec.release()
  }
}

type ServiceStatus = {
  state: string
  reason?: string
  worktree: string | null
  worktreeMissing?: boolean
  branch: string | null
  commit: string | null
  processes: { role: string; pid: number }[]
  listeners: { role: string; host: string; port: number }[]
}

type EnvironmentStatus =
  | {
      name: string
      root: string
      home: string
      space: string
      desktop: string
      logs: Record<string, string>
      ontology: { ready: boolean; branch?: string; commit?: string; reason?: string }
      services: Record<string, ServiceStatus>
    }
  | { name: string; state: "unknown"; reason: string }

const shortSha = (sha: string | null | undefined) => (sha ? sha.slice(0, 7) : "")
const spaceRel = (space: string, path: string) => (path.startsWith(space + "/") ? path.slice(space.length + 1) : path)
const formatPids = (pids: { role: string; pid: number }[]) => pids.map(({ role, pid }) => `${role}=${pid}`).join(", ")

function formatStatus(environments: EnvironmentStatus[], space: string) {
  if (!environments.length) return "No Ellamaka dev environments found."
  return environments
    .map((env) => {
      if ("state" in env) {
        return `${env.name}  [${env.state}]\n  reason: ${env.reason}`
      }
      const revision = `${env.ontology.branch ?? "(detached)"}${env.ontology.commit ? ` @ ${shortSha(env.ontology.commit)}` : ""}`
      const ontologyText = env.ontology.ready
        ? revision
        : `not ready — ${env.ontology.reason ?? "unknown"}${env.ontology.branch || env.ontology.commit ? ` [${revision}]` : ""}`
      const lines = [
        `${env.name}  (ontology: ${ontologyText})`,
        `  root:    ${env.root}`,
        `  dirs:    wopal-home/  space/  desktop/  logs/  (dsh: wopal-home/logs/)`,
      ]
      for (const service of services) {
        const info = env.services[service]
        const label = `${service}:`.padEnd(8)
        if (info.state === "stopped") {
          const missing =
            info.worktreeMissing && info.worktree ? `  (last source missing: ${spaceRel(space, info.worktree)})` : ""
          lines.push(`  ${label} stopped${missing}`)
          continue
        }
        const endpoints = info.listeners.map(({ role, host, port }) => `${role}=http://${host}:${port}`).join("  ")
        const header = [`  ${label} ${info.state}`, endpoints, info.reason ? `(${info.reason})` : ""]
          .filter(Boolean)
          .join("  ")
        lines.push(header)
        if (info.processes.length) {
          lines.push(`           pids: ${formatPids(info.processes)}`)
        }
        if (info.worktree) {
          const missing = info.worktreeMissing ? " [MISSING]" : ""
          const ref = info.branch ?? "detached"
          lines.push(
            `           source: ${spaceRel(space, info.worktree)}${missing} (${ref}${info.commit ? ` @ ${shortSha(info.commit)}` : ""})`,
          )
        }
      }
      return lines.join("\n")
    })
    .join("\n\n")
}

function formatStop(name: string, target: string, results: StopResult[], paths: EnvironmentPaths, cleanLogs: boolean) {
  if (target !== "all") {
    const item = results[0]
    const logDir = join(paths.logs, item.service)
    if (!item.wasRunning) {
      return `${name}: ${item.service} already stopped${item.logsCleaned ? ` (logs cleaned: ${logDir})` : ""}`
    }
    const logNote = item.logsCleaned ? `logs cleaned: ${logDir}` : `logs kept: ${logDir}`
    return `${name}: stopped ${item.service}${item.pids.length ? ` (${formatPids(item.pids)})` : ""} — ${logNote}`
  }
  const stoppedCount = results.filter((item) => item.wasRunning).length
  const cleanedCount = results.filter((item) => item.logsCleaned).length
  if (stoppedCount === 0 && cleanedCount === 0) {
    return `${name}: nothing running (${results.map((item) => item.service).join(", ")} already stopped)`
  }
  const heading =
    stoppedCount > 0
      ? `${name}: stopped ${stoppedCount} service${stoppedCount === 1 ? "" : "s"}`
      : `${name}: nothing running (logs cleaned)`
  const lines = [heading]
  for (const item of results) {
    const label = `${item.service}:`.padEnd(8)
    const detail = item.wasRunning
      ? `stopped${item.pids.length ? ` (${formatPids(item.pids)})` : ""}`
      : "already stopped"
    lines.push(`  ${label} ${detail}${item.logsCleaned ? "  [logs cleaned]" : ""}`)
  }
  if (!cleanLogs) lines.push(`  logs kept: ${paths.logs} (pass --clean-logs to remove)`)
  return lines.join("\n")
}

function optionsDiffer(running: Registration["options"], requested: Registration["options"]) {
  return (
    running.debug !== requested.debug ||
    running.cdpDebug !== requested.cdpDebug ||
    Boolean(running.backendOnly) !== Boolean(requested.backendOnly) ||
    Boolean(running.withDoc) !== Boolean(requested.withDoc)
  )
}

function formatStart(
  name: string,
  record: Registration,
  logs: Record<string, string>,
  space: string,
  alreadyRunning = false,
  requested?: Registration["options"],
) {
  const preferred = PREFERRED_PORTS[record.service] ?? {}
  const lines = [`${name}: ${record.service} ${alreadyRunning ? "already running" : "started"}`]
  for (const listener of record.listeners) {
    const defaultPort = preferred[listener.role]
    const bumped = defaultPort !== undefined && defaultPort !== listener.port ? ` (default ${defaultPort} in use)` : ""
    lines.push(`  ${`${listener.role}:`.padEnd(9)} http://${listener.host}:${listener.port}${bumped}`)
  }
  lines.push(`  source:   ${spaceRel(space, record.worktree)}`)
  lines.push(`  logs:     ${logs[record.service]} (dsh: ${logs.dshShared})`)
  if (alreadyRunning && requested && record.service === "web" && optionsDiffer(record.options, requested)) {
    lines.push(`  note:     requested options differ from the running instance; run stop web first to apply them`)
  }
  return lines.join("\n")
}

async function status(repo: ReturnType<typeof projectRepository>, name: string | undefined, json: boolean) {
  const names = name === undefined ? listEnvironments(repo.space) : [name]
  let unreadable = false
  const environments: EnvironmentStatus[] = await Promise.all(
    names.map(async (item) => {
      try {
        const paths = environmentPaths(repo.space, item)
        checkOwned(paths)
        const ontology = await ontologyService()
        return {
          name: item,
          root: paths.root,
          home: paths.home,
          space: paths.space,
          desktop: paths.desktop,
          logs: logPaths(paths),
          ontology: ontology.inspectDevEnvironment(ontologyInputs(paths)),
          services: Object.fromEntries(
            services.map((service) => {
              const { state, record, live, reason } = serviceFacts(paths, service)
              if (state === "unknown") unreadable = true
              return [
                service,
                {
                  state,
                  reason,
                  worktree: record?.worktree ?? null,
                  worktreeMissing: record ? !lstatSync(record.worktree, { throwIfNoEntry: false }) : undefined,
                  branch: record?.branch ?? null,
                  commit: record?.commit ?? null,
                  processes: live,
                  listeners: state === "running" ? (record?.listeners ?? []) : [],
                },
              ]
            }),
          ),
        }
      } catch (error) {
        unreadable = true
        return {
          name: item,
          state: "unknown",
          reason: error instanceof Error ? error.message : "Cannot inspect environment",
        }
      }
    }),
  )
  console.log(
    json
      ? JSON.stringify(name === undefined ? environments : environments[0], null, 2)
      : formatStatus(environments, repo.space),
  )
  return unreadable ? 1 : 0
}

async function dispatch(
  request: Extract<Command, { name: string }>,
  repo: ReturnType<typeof projectRepository>,
  paths: EnvironmentPaths,
) {
  let current = environmentPaths(repo.space, paths.name)
  if (request.command !== "init" && request.command !== "start") checkOwned(current)
  switch (request.command) {
    case "init":
      if (!current.exists) {
        readGatewayDevConfig(repo.space)
        ensureEnvironmentParent(repo.space)
      }
      await withEnvironmentLock(current, async () => {
        current = environmentPaths(repo.space, current.name)
        await initialize(current, repo, true)
      })
      return
    case "switch": {
      await withEnvironmentLock(current, async () => {
        current = environmentPaths(repo.space, current.name)
        checkOwned(current)
        assertWritableRoots(current)
        requireStopped(current)
        const ontology = await ontologyService()
        const facts = ontology.switchDevOntology(
          { ...ontologyInputs(current), source: localOntologySource(repo) },
          request.branch,
        )
        console.log(`${request.name}: ontology ${facts.branch} @ ${shortSha(facts.commit)}`)
        if (facts.droppedSelections.length)
          console.log(`  ignored selections not in this branch: ${JSON.stringify(facts.droppedSelections)}`)
      })
      return
    }
    case "remove":
      await withEnvironmentLock(current, async () => {
        current = environmentPaths(repo.space, current.name)
        checkOwned(current)
        requireStopped(current)
        if (current.root !== join(current.parent, request.name) || realpathSync(current.root) !== current.root)
          throw new Error("Unsafe remove target")
        rmSync(current.root, { recursive: true })
        console.log(`${request.name}: removed`)
      })
      return
    case "stop": {
      await withEnvironmentLock(current, async () => {
        current = environmentPaths(repo.space, current.name)
        checkOwned(current)
        const targets = request.service === "all" ? services : [request.service]
        const results: StopResult[] = []
        const failures: unknown[] = []
        for (const service of targets) {
          try {
            results.push(await stopServiceLocked(current, service, request.cleanLogs))
          } catch (error) {
            failures.push(error)
          }
        }
        if (results.length && failures.length) {
          for (const item of results) {
            console.log(
              `${request.name}: ${item.wasRunning ? `stopped ${item.service}${item.pids.length ? ` (${formatPids(item.pids)})` : ""}` : `${item.service} already stopped`}`,
            )
          }
        }
        if (failures.length)
          throw new Error(failures.map((error) => (error instanceof Error ? error.message : "Stop failed")).join("; "))
        console.log(formatStop(request.name, request.service, results, current, request.cleanLogs))
      })
      return
    }
    case "restart": {
      return withEnvironmentLock(current, async () => {
        current = environmentPaths(repo.space, current.name)
        checkOwned(current)
        const { record, state, reason } = serviceFacts(current, "web")
        if (!record || state === "unknown")
          throw new Error(reason ?? "No recorded Web launch to restart; run web first")
        assertWritableRoots(current)
        const source = targetSource(repo, request.worktree ?? record.worktree)
        if (source.worktree !== record.worktree) requireStopped(current)
        const ontology = await ontologyService()
        const facts = ontology.inspectDevEnvironment(ontologyInputs(current))
        if (!facts.ready) throw new Error(facts.reason ?? "Environment is not initialized")
        await stopServiceLocked(current, "web", false)
        return startServiceLocked(current, source, "web", record.options, desktop)
      })
    }
    case "start": {
      let launchOptions = request.options
      if (request.service === "tui" && request.options.cwd !== undefined) {
        const candidate = resolve(process.cwd(), request.options.cwd)
        if (!statSync(candidate, { throwIfNoEntry: false })?.isDirectory()) {
          throw new Error(`TUI cwd does not exist or is not a directory: ${candidate}`)
        }
        launchOptions = { ...request.options, cwd: realpathSync(candidate) }
      }
      const source = targetSource(repo, request.worktree)
      if (!lstatSync(join(source.worktree, "node_modules"), { throwIfNoEntry: false })?.isDirectory())
        throw new Error("Install dependencies in the selected source checkout first")
      if (!current.exists) {
        readGatewayDevConfig(repo.space)
        ensureEnvironmentParent(repo.space)
      }
      return withEnvironmentLock(current, async () => {
        current = environmentPaths(repo.space, current.name)
        if (!current.exists) await initialize(current, repo, false)
        current = environmentPaths(repo.space, current.name)
        checkOwned(current)
        assertWritableRoots(current)
        const ontology = await ontologyService()
        const facts = ontology.inspectDevEnvironment(ontologyInputs(current))
        if (!facts.ready || !(await readGatewaySettings(current.home)))
          throw new Error(facts.reason ?? "Environment initialization is incomplete; run init and retry")
        return startServiceLocked(current, source, request.service, launchOptions, desktop)
      })
    }
  }
}

export async function run(args: string[], options: { repo?: ReturnType<typeof projectRepository> } = {}) {
  const request = parseCommand(args)
  if (request.command === "help") {
    console.log(helpText(request.topic))
    return 0
  }
  const repo = options.repo ?? projectRepository(resolve(import.meta.dir, "../../../.."))
  if (request.command === "status") return status(repo, request.name, request.json)
  if (request.command === "list") {
    console.log(listEnvironments(repo.space).join("\n"))
    return 0
  }
  if (!("name" in request)) throw new Error("Expected an environment name")
  const paths = environmentPaths(repo.space, request.name)
  if (request.command === "logs") {
    checkOwned(paths)
    for (const [name, dir] of Object.entries(logPaths(paths))) console.log(`${`${name}:`.padEnd(11)} ${dir}`)
    return 0
  }
  const result = await dispatch(request, repo, paths)
  if (result?.exited !== undefined) return result.exited
  if (result?.record) {
    const logs = logPaths(paths)
    if (request.command === "start" && request.json) {
      console.log(
        JSON.stringify(
          {
            environment: paths.name,
            service: result.record.service,
            worktree: result.record.worktree,
            listeners: result.record.listeners,
            logs,
          },
          null,
          2,
        ),
      )
    } else {
      console.log(
        formatStart(
          paths.name,
          result.record,
          logs,
          repo.space,
          "alreadyRunning" in result && result.alreadyRunning,
          request.command === "start" ? request.options : undefined,
        ),
      )
    }
  }
  return 0
}

export async function execute(args: string[], options: { repo?: ReturnType<typeof projectRepository> } = {}) {
  try {
    return await run(args, options)
  } catch (error) {
    // Output only boundary errors, not child launch args or inherited environment.
    console.error(`dev: ${error instanceof Error ? error.message : "operation failed"}`)
    console.error("Run scripts/dev.sh help for supported commands.")
    return 1
  }
}

if (import.meta.main) {
  process.exitCode = await execute(Bun.argv.slice(2))
}
