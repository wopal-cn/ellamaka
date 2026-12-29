import { lstatSync, readdirSync, readFileSync, watch, writeFileSync, type FSWatcher } from "node:fs"
import { basename, join } from "node:path"
import { environmentPaths, type EnvironmentPaths } from "./environment"
import { listenerPids, stopProcess, type ProcessRecord } from "./processes"
import { publish, readRegistration, startBackend } from "./services"

// Replace the backend process in place. `stop`/`restart` first terminate this
// watcher (see quietWebWatcher), so a reload never races a service stop.
async function reload(paths: EnvironmentPaths, signal: AbortSignal) {
  const record = readRegistration(paths, "web")
  if (
    !record ||
    record.operation ||
    !record.processes.some(({ role, pid }) => role === "watcher" && pid === process.pid)
  )
    return
  const listener = record.listeners.find(({ role }) => role === "backend")!
  const previous = record.processes.filter(({ role }) => role === "backend")
  record.operation = "starting"
  publish(paths, record)
  try {
    for (const backend of previous) await stopProcess(backend)
    if (listenerPids(listener).length) throw new Error("Original Web backend port did not become free")
    signal.throwIfAborted()
    let replacement: ProcessRecord
    try {
      replacement = (await startBackend(paths, record, signal)).record
    } catch (error) {
      const attempted = record.processes.find(
        ({ role, pid }) => role === "backend" && !previous.some((item) => item.pid === pid),
      )
      if (attempted) await stopProcess(attempted)
      throw error
    }
    record.processes = record.processes.filter((item) => item.role !== "backend" || item.pid === replacement.pid)
    console.log(`[watcher] backend reloaded (pid ${replacement.pid}, port ${listener.port})`)
  } finally {
    record.operation = null
    publish(paths, record)
  }
}

type PackageManifest = {
  name?: string
  dependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
}

// Packages whose source changes belong strictly to shared UI assets rather
// than the Web backend runtime (`packages/opencode` only imports alert audio
// files from `@wopal/ui` for the TUI).
const FRONTEND_ONLY_WORKSPACE_DEPS = new Set(["@wopal/ui"])

function readManifest(dir: string): PackageManifest | undefined {
  const file = join(dir, "package.json")
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return undefined
  try {
    return JSON.parse(readFileSync(file, "utf8")) as PackageManifest
  } catch {
    return undefined
  }
}

function backendPackageDirectories(checkout: string): string[] {
  const backendDir = join(checkout, "packages", "opencode")
  const packagesDir = join(checkout, "packages")
  const byName = new Map<string, { dir: string; manifest: PackageManifest }>()
  if (lstatSync(packagesDir, { throwIfNoEntry: false })?.isDirectory()) {
    for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const base = join(packagesDir, entry.name)
      const candidates = [base]
      if (entry.name === "sdk") {
        for (const sub of readdirSync(base, { withFileTypes: true })) {
          if (sub.isDirectory()) candidates.push(join(base, sub.name))
        }
      }
      for (const dir of candidates) {
        const manifest = readManifest(dir)
        if (manifest?.name) byName.set(manifest.name, { dir, manifest })
      }
    }
  }
  const selected = new Set<string>([backendDir])
  const backendManifest = readManifest(backendDir)
  if (!backendManifest) return [...selected]
  const queue: PackageManifest[] = [backendManifest]
  const visited = new Set<string>(backendManifest.name ? [backendManifest.name] : [])
  while (queue.length) {
    const manifest = queue.shift()!
    for (const section of [manifest.dependencies, manifest.optionalDependencies]) {
      if (!section) continue
      for (const [name, version] of Object.entries(section)) {
        if (!version.startsWith("workspace:") || FRONTEND_ONLY_WORKSPACE_DEPS.has(name) || visited.has(name)) continue
        const target = byName.get(name)
        if (!target) continue
        visited.add(name)
        selected.add(target.dir)
        queue.push(target.manifest)
      }
    }
  }
  return [...selected]
}

export function sourceRoots(checkout: string) {
  const roots = new Set<string>()
  const options = ["src", "migration", "generated"]
  for (const root of backendPackageDirectories(checkout)) {
    if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) continue
    for (const part of options) {
      const path = join(root, part)
      if (lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) roots.add(path)
    }
    roots.add(root)
  }
  return [...roots, checkout]
}

const ignoredPath =
  /(?:^|[/\\])(?:\.git|node_modules|dist|out|test-results|playwright-report|\.turbo|\.wopal-space|logs|coverage)(?:[/\\]|$)|\.(?:test|spec)\.[cm]?[jt]sx?$|\.md$|[/\\]?\.DS_Store$|\.sw[px]$|~$/
const startupConfig = /^(?:package\.json|bun\.lock|(?:bunfig|tsconfig)[.].+|\.oxlintrc\.json)$/

async function watchWeb(paths: EnvironmentPaths, ready: string) {
  const controller = new AbortController()
  const { signal } = controller
  let reloadController: AbortController | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let inFlight: Promise<void> = Promise.resolve()
  let pending = false
  let busy = false
  const watchers: FSWatcher[] = []
  const closed = Promise.withResolvers<void>()
  const close = () => {
    controller.abort()
    clearTimeout(timer)
    pending = false
    reloadController?.abort()
    for (const watcher of watchers) watcher.close()
    closed.resolve()
  }
  process.on("SIGTERM", close)
  process.on("SIGINT", close)
  const report = (error: unknown) =>
    console.error(`Web reload failed: ${error instanceof Error ? error.message : "unknown error"}`)
  const run = () => {
    if (signal.aborted || busy || !pending) return
    pending = false
    busy = true
    const current = new AbortController()
    reloadController = current
    const onShutdown = () => current.abort()
    signal.addEventListener("abort", onShutdown, { once: true })
    console.log("[watcher] source change detected; reloading backend")
    inFlight = reload(paths, current.signal)
      .catch((error) => {
        if (!current.signal.aborted && !signal.aborted) report(error)
      })
      .finally(() => {
        signal.removeEventListener("abort", onShutdown)
        if (reloadController === current) reloadController = undefined
        busy = false
        // Edits made during this reload are coalesced into one follow-up reload.
        if (pending && !signal.aborted) schedule()
      })
  }
  const schedule = (delay = 180) => {
    if (signal.aborted) return
    pending = true
    clearTimeout(timer)
    timer = setTimeout(run, delay)
  }
  try {
    const record = readRegistration(paths, "web")
    if (!record) throw new Error("Missing Web registration")
    const roots = sourceRoots(record.worktree)
    for (const root of roots) {
      const recursive = ["src", "migration", "generated"].includes(basename(root))
      const watcher = watch(root, { recursive }, (_event, file) => {
        const path = file?.toString() ?? ""
        if (!path || (recursive ? !ignoredPath.test(path) : startupConfig.test(path))) schedule()
      })
      watcher.on("error", (error) => {
        report(error)
        close()
        process.exitCode = 1
      })
      watchers.push(watcher)
    }
    writeFileSync(ready, String(process.pid), { flag: "wx", mode: 0o600 })
    console.log(`[watcher] ready (pid ${process.pid}, watching ${roots.length} roots)`)
    await closed.promise
    await inFlight
  } finally {
    close()
    process.off("SIGTERM", close)
    process.off("SIGINT", close)
  }
}

if (import.meta.main) {
  const [owner, name, ready] = Bun.argv.slice(2)
  if (!owner || !name || !ready) throw new Error("Missing named Web environment")
  const paths = environmentPaths(owner, name)
  if (ready !== join(paths.runtime, basename(ready)) || !/^web-watcher-[a-f0-9-]+\.ready$/.test(basename(ready)))
    throw new Error("Invalid Web watcher readiness path")
  await watchWeb(paths, ready)
}
