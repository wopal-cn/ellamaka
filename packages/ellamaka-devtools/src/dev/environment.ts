import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { isIP } from "node:net"
import { join } from "node:path"
import type { GatewaySettings } from "@wopal/ellamaka-core/gateway-settings"
import { Flock } from "@wopal/ellamaka-core/util/flock"
import { stripNamedDevIsolationEnv } from "@wopal/ellamaka-core/wopal-home-env"
import { normalizeGatewayURL } from "@wopal/wopal-gateway-client"

export const services = ["web", "desktop", "tui"] as const
export type Service = (typeof services)[number]

function missing(error: unknown) {
  return error instanceof Error && "code" in error && error.code === "ENOENT"
}

function entry(path: string, kind: "directory" | "file") {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return false
  if (stat.isSymbolicLink()) throw new Error(`Refusing symbolic link: ${path}`)
  if (!(kind === "directory" ? stat.isDirectory() : stat.isFile()) || realpathSync(path) !== path) {
    throw new Error(`Expected a canonical ${kind}: ${path}`)
  }
  return true
}

export function validName(name: string) {
  return /^[a-z0-9][a-z0-9_-]*$/i.test(name)
}

function environmentParent(space: string, create = false) {
  if (!entry(space, "directory") || !entry(join(space, ".wopal-space"), "directory")) {
    throw new Error("The project does not belong to a recognized WopalSpace")
  }
  const envs = join(space, ".wopal-space", "envs")
  const parent = join(envs, "ellamaka")
  for (const dir of [envs, parent]) {
    if (!entry(dir, "directory") && create) {
      try {
        mkdirSync(dir, { mode: 0o700 })
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error
      }
      if (!entry(dir, "directory")) throw new Error(`Cannot prepare directory: ${dir}`)
    }
  }
  return parent
}

export function environmentPaths(space: string, name: string) {
  if (!validName(name)) throw new Error(`Invalid environment name: ${JSON.stringify(name)}`)
  const parent = environmentParent(space)
  const root = join(parent, name)
  // The lock namespace is case-folded on every filesystem. A case-only
  // alternate spelling must not select an existing environment, even on APFS.
  const aliases = entry(parent, "directory")
    ? readdirSync(parent).filter((candidate) => candidate !== name && candidate.toLowerCase() === name.toLowerCase())
    : []
  if (aliases.length) throw new Error(`Environment name ${name} conflicts with existing case spelling ${aliases[0]}`)
  const home = join(root, "wopal-home")
  const runtime = join(root, "runtime")
  const logs = join(root, "logs")
  const desktop = join(root, "desktop")
  const testSpace = join(root, "space")
  const exists = entry(root, "directory")
  const ownerFile = join(root, ".ellamaka-dev.json")
  const ownership = JSON.stringify({ version: 1, name, root }) + "\n"
  const owned = exists && entry(ownerFile, "file") && readFileSync(ownerFile, "utf8") === ownership
  if (exists) {
    for (const dir of [home, testSpace, desktop, logs, runtime, ...services.map((service) => join(logs, service))]) {
      entry(dir, "directory")
    }
  }
  return {
    name,
    parent,
    root,
    owner: space,
    home,
    runtime,
    logs,
    desktop,
    space: testSpace,
    exists,
    owned,
    ownerFile,
    ownership,
  }
}

export type EnvironmentPaths = ReturnType<typeof environmentPaths>

export function publishJson(file: string, data: unknown) {
  const part = `${file}.${crypto.randomUUID()}.partial`
  writeFileSync(part, JSON.stringify(data, null, 2) + "\n", { mode: 0o600, flag: "wx" })
  try {
    renameSync(part, file)
  } finally {
    rmSync(part, { force: true })
  }
}

export function ensureEnvironmentParent(space: string) {
  return environmentParent(space, true)
}

export async function withEnvironmentLock<T>(paths: EnvironmentPaths, fn: () => Promise<T>): Promise<T> {
  const parent = environmentParent(paths.owner, false)
  if (!entry(parent, "directory")) {
    throw new Error(`${paths.name}: environment directory parent does not exist`)
  }
  const lockDir = join(parent, ".locks")
  const key = `${realpathSync(parent)}/${paths.name.toLowerCase()}`
  for (let attempt = 0; attempt < 3; attempt++) {
    entry(lockDir, "directory")
    let lease: Awaited<ReturnType<typeof Flock.acquire>>
    try {
      lease = await Flock.acquire(key, {
        dir: lockDir,
        staleMs: 60_000,
        timeoutMs: 0,
        baseDelayMs: 5,
        maxDelayMs: 5,
      })
    } catch (error) {
      // Retry if another releasing command just removed the empty `.locks` directory.
      if (
        attempt < 2 &&
        error instanceof Error &&
        "code" in error &&
        error.code === "ENOENT" &&
        entry(parent, "directory")
      ) {
        continue
      }
      if (error instanceof Error && error.message.startsWith("Timed out waiting for lock:")) {
        throw new Error(`${paths.name}: another dev operation is in progress; wait for it to finish and retry`, {
          cause: error,
        })
      }
      throw error
    }
    async function release() {
      try {
        await lease.release()
      } finally {
        removeEmptyLockDir(lockDir)
      }
    }
    try {
      return await fn()
    } finally {
      await release()
    }
  }
  throw new Error(`${paths.name}: could not acquire environment operation lock`)
}

function removeEmptyLockDir(dir: string) {
  try {
    rmdirSync(dir)
  } catch (error) {
    if (
      !(
        error instanceof Error &&
        "code" in error &&
        ["ENOENT", "ENOTEMPTY", "EEXIST", "EBUSY"].includes(String(error.code))
      )
    )
      throw error
  }
}

export function listEnvironments(space: string) {
  const parent = environmentParent(space)
  return entry(parent, "directory") ? readdirSync(parent).filter(validName).sort() : []
}

export function ensureEnvironmentDirectories(paths: EnvironmentPaths) {
  environmentParent(paths.owner, true)
  const { root, home, space, desktop, logs, runtime, exists, owned, ownerFile, ownership } = environmentPaths(
    paths.owner,
    paths.name,
  )
  if (exists && !owned)
    throw new Error(`${paths.name}: existing directory is not owned by Ellamaka dev; inspect ${root}`)
  if (!exists) {
    mkdirSync(root, { mode: 0o700 })
    writeFileSync(ownerFile, ownership, { mode: 0o600, flag: "wx" })
  }
  for (const dir of [home, space, desktop, logs, runtime, ...services.map((service) => join(logs, service))]) {
    if (!entry(dir, "directory")) mkdirSync(dir, { mode: 0o700 })
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined
}

export function parseGatewayDevConfig(text: string): GatewaySettings {
  const invalid = () => new Error("Invalid Gateway dev config: expected a persisted loopback or wildcard host and port")
  let config: Record<string, unknown> | undefined
  try {
    config = record(JSON.parse(text))
  } catch {
    throw invalid()
  }
  const listen = record(config?.listen)
  const host = listen?.host
  const port = listen?.port
  const key = config?.apiKey
  if (
    typeof host !== "string" ||
    typeof port !== "number" ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    (key !== undefined && typeof key !== "string")
  )
    throw invalid()
  const ip = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host
  const v6 = isIP(ip) === 6 && !ip.includes("%") ? new URL(`http://[${ip}]`).hostname : undefined
  const loopback =
    host === "0.0.0.0" || host === "localhost"
      ? "127.0.0.1"
      : v6 === "[::]" || v6 === "[::1]"
        ? "[::1]"
        : isIP(host) === 4 && host.startsWith("127.")
          ? host
          : undefined
  if (!loopback) throw invalid()
  return { baseURL: normalizeGatewayURL(`http://${loopback}:${port}/v1`), auth: key?.trim() ? "api-key" : "none" }
}

export function readGatewayDevConfig(space: string) {
  let dir = space
  for (const part of [".wopal-space", "envs", "wopal-gateway", "dev", "wopal-home", "gateway"]) {
    dir = join(dir, part)
    if (!entry(dir, "directory"))
      throw new Error("Gateway dev has no persisted connection; initialize Gateway dev separately and retry")
  }
  const file = join(dir, "config.json")
  if (!entry(file, "file"))
    throw new Error("Gateway dev has no persisted connection; initialize Gateway dev separately and retry")
  try {
    return parseGatewayDevConfig(readFileSync(file, "utf8"))
  } catch (error) {
    if (!missing(error)) throw error
    throw new Error("Gateway dev has no persisted connection; initialize Gateway dev separately and retry", {
      cause: error,
    })
  }
}

// The product resolves these writable locations before application services
// start. Reject an existing link rather than allowing it to select host data.
export function assertWritableRoots(paths: EnvironmentPaths) {
  for (const part of [
    "config",
    "logs",
    "state",
    "dsh",
    "ellamaka",
    "ontologies",
    ".setup",
    "agents",
    "skills",
    "rules",
    "commands",
    "general_tasks",
  ]) {
    entry(join(paths.home, part), "directory")
  }
  for (const dir of [
    join(paths.home, "dsh", "home"),
    join(paths.home, "dsh", "state"),
    join(paths.home, "ellamaka", "data"),
    join(paths.space, ".wopal"),
    join(paths.space, ".wopal-space"),
  ]) {
    entry(dir, "directory")
  }
  for (const file of [
    join(paths.home, "config", "settings.jsonc"),
    join(paths.home, ".setup", "ellamaka.json"),
    join(paths.home, "ellamaka", "data", "auth.json"),
  ]) {
    entry(file, "file")
  }
}

// A named launch keeps the user's own shell environment (HOME, git, ssh, PATH...).
// Only the variables that select Home, Runtime, product state/auth overrides or
// dev behavior are replaced or dropped so they cannot leak in.
export function childEnvironment(
  paths: EnvironmentPaths,
  service: Service,
  inherited: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(stripNamedDevIsolationEnv(inherited))) {
    if (value !== undefined && !/^(?:WOPAL|DSH|ELLAMAKA)_/.test(key)) env[key] = value
  }
  return {
    ...env,
    WOPAL_DEV: "1",
    WOPAL_HOME: paths.home,
    DSH_HOME: join(paths.home, "dsh", "home"),
    WOPAL_DEBUG_LOG_DIR: join(paths.logs, service),
    PWD: paths.space,
  }
}
