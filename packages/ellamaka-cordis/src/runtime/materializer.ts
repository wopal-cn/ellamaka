import { execFile } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { promisify } from "node:util"
import semver from "semver"
import { parse as parseYaml } from "yaml"
import type { DshRuntimeManifestV1 } from "./manifest.js"
import { canonicalSerialize } from "./manifest.js"
import { buildManagedPnpmInvocation, prepareManagedPnpm, type ProfilePnpmInvocation } from "./managed-pnpm.js"
import { acquireHomeLock, releaseHomeLock } from "./home-lock.js"
import {
  closureDirForVersion,
  closureUsageLockForVersion,
  dshVersionForManifest,
  resolveDshLayout,
  resolveInstallAnchor,
} from "./status.js"
import { pickFastestRegistry, type FetchLike } from "./registry.js"
import type { LogBridge } from "./log.js"

const execFileAsync = promisify(execFile)

export const CLOSURE_READY_SCHEMA = "ellamaka.dsh-closure-ready/v1"
export const CLOSURE_READY_FILE = ".ellamaka-ready.json"

export interface ClosureReadyMarker {
  readonly schema: typeof CLOSURE_READY_SCHEMA
  readonly dshVersion: string
  readonly dependencies: Readonly<Record<string, string>>
  readonly platform: string
  readonly arch: string
  readonly libc?: string
  readonly lockSha256: string
}

export interface PnpmRunContext {
  readonly closureDir: string
  readonly invocation: ProfilePnpmInvocation
  readonly registry?: string
  readonly args: readonly string[]
}

export type RunPnpmLike = (context: PnpmRunContext) => Promise<void>

export interface MaterializeDeps {
  /** Custom pnpm runner (tests inject a deterministic fake without network). */
  runPnpm?: RunPnpmLike
  /** Fetch for fastest-registry probe; production defaults to global fetch. */
  fetch?: FetchLike
  /** Explicit registry override (tests or explicit npm_config_registry). */
  registry?: string
  /** Optional platform override for cross-platform integrity tests. */
  platform?: { readonly os: string; readonly arch: string; readonly libc?: string }
  /** Node executable override for test environments without managed Node. */
  nodeExecutable?: string
  /** Timeout for closure-in-use lock (defaults to 0 = immediate conflict failure). */
  inUseLockTimeoutMs?: number
}

export interface MaterializeResult {
  /** Absolute path to `@deepseek-ai/dsh/package.json` in the activated closure. */
  readonly anchor: string
  /** Absolute path to the activated closure directory (`closures/<dshVersion>`). */
  readonly closureDir: string
  readonly dshVersion: string
}

export interface MaterializeOptions {
  readonly home: string
  readonly manifest: DshRuntimeManifestV1
  readonly pnpmDir?: string
  readonly env?: Record<string, string | undefined>
  readonly usesElectronNode?: boolean
  readonly nodeExecutable?: string
  readonly deps?: MaterializeDeps
  readonly log?: LogBridge
}

export class ClosureInUseError extends Error {
  readonly code = "DSH_CLOSURE_IN_USE"
  constructor(dshVersion: string) {
    super(
      `AI 助手运行环境 (${dshVersion}) 正在被另一个 Ellamaka 进程使用且需要调整依赖，请退出另一个 Ellamaka 后重试。`,
    )
    this.name = "ClosureInUseError"
  }
}

const globalFetch: FetchLike = (url, init) => fetch(url, init)
let cachedRegistry: string | undefined

export function resetCachedRegistryForTests(): void {
  cachedRegistry = undefined
}

let detectedLibcCache: string | undefined | null = null
export function detectCurrentHostPlatform(override?: MaterializeDeps["platform"]): {
  os: string
  arch: string
  libc?: string
} {
  if (override) return override
  const os = process.platform
  const arch = process.arch
  if (os !== "linux") return { os, arch }
  if (detectedLibcCache === null) {
    const envLibc = process.env["OPENCODE_LIBC"]
    if (envLibc === "musl" || envLibc === "glibc") {
      detectedLibcCache = envLibc
    } else {
      try {
        const report = process.report?.getReport?.() as { header?: { glibcVersionRuntime?: string } } | undefined
        detectedLibcCache = report?.header?.glibcVersionRuntime ? "glibc" : "musl"
      } catch {
        detectedLibcCache = "glibc"
      }
    }
  }
  return { os, arch, libc: detectedLibcCache }
}

function explicitUserRegistry(env?: Record<string, string | undefined>): string | undefined {
  const source = env ?? process.env
  const val = source["npm_config_registry"] ?? source["PNPM_CONFIG_REGISTRY"]
  return val && val.trim().length > 0 ? val.trim() : undefined
}

async function resolveRegistry(
  deps: MaterializeDeps | undefined,
  env?: Record<string, string | undefined>,
): Promise<string | undefined> {
  if (deps?.registry) return deps.registry
  const userReg = explicitUserRegistry(env)
  if (userReg) return undefined
  if (cachedRegistry) return cachedRegistry
  const fetchFn = deps?.fetch ?? globalFetch
  const winner = await pickFastestRegistry(fetchFn)
  cachedRegistry = winner.url
  return winner.url
}

function sha256Hex(content: string | Buffer): string {
  return createHash("sha256").update(content).digest("hex")
}

function closurePackageJson(manifest: DshRuntimeManifestV1): string {
  return (
    JSON.stringify(
      {
        name: "ellamaka-dsh-closure",
        private: true,
        type: "module",
        dependencies: manifest.dependencies,
      },
      null,
      2,
    ) + "\n"
  )
}

function writeAtomic(filePath: string, content: string): void {
  mkdirSync(dirname(filePath), { recursive: true })
  const tmp = `${filePath}.tmp-${process.pid}-${randomUUID()}`
  try {
    writeFileSync(tmp, content)
    renameSync(tmp, filePath)
  } finally {
    rmSync(tmp, { force: true })
  }
}

export function clearReadyMarker(closureDir: string): void {
  rmSync(join(closureDir, CLOSURE_READY_FILE), { force: true })
}

export function readReadyMarker(closureDir: string): ClosureReadyMarker | null {
  const filePath = join(closureDir, CLOSURE_READY_FILE)
  if (!existsSync(filePath)) return null
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Partial<ClosureReadyMarker>
    if (
      parsed.schema !== CLOSURE_READY_SCHEMA ||
      typeof parsed.dshVersion !== "string" ||
      typeof parsed.dependencies !== "object" ||
      parsed.dependencies === null ||
      typeof parsed.platform !== "string" ||
      typeof parsed.arch !== "string" ||
      typeof parsed.lockSha256 !== "string"
    ) {
      return null
    }
    return parsed as ClosureReadyMarker
  } catch {
    return null
  }
}

function satisfiesConstraint(actual: string, expected: string): boolean {
  if (actual === expected) return true
  const validRange = semver.validRange(expected)
  if (!validRange) return false
  return semver.satisfies(actual, validRange, { includePrerelease: true })
}

function matchesPlatformList(value: string | undefined, list: unknown): boolean {
  if (!Array.isArray(list) || list.length === 0) return true
  const items = list.filter((entry): entry is string => typeof entry === "string")
  if (items.length === 0) return true
  if (value === undefined) return false

  const negated = items.filter((item) => item.startsWith("!")).map((item) => item.slice(1))
  if (negated.includes(value)) return false

  const positive = items.filter((item) => !item.startsWith("!"))
  if (positive.length > 0) return positive.includes(value)
  return true
}

export function packageAppliesToPlatform(
  meta: { os?: unknown; cpu?: unknown; libc?: unknown } | undefined,
  platform: { os: string; arch: string; libc?: string },
): boolean {
  if (!meta) return true
  if (!matchesPlatformList(platform.os, meta.os)) return false
  if (!matchesPlatformList(platform.arch, meta.cpu)) return false
  if (meta.libc !== undefined && platform.os === "linux") {
    if (!matchesPlatformList(platform.libc ?? "glibc", meta.libc)) return false
  }
  return true
}

function parsePackageKeyNameVersion(key: string): { name: string; version: string; baseKey: string } | null {
  // Examples:
  //   "@deepseek-ai/dsh@0.3.0-rc.1(abc)" -> name: "@deepseek-ai/dsh", version: "0.3.0-rc.1", baseKey: "@deepseek-ai/dsh@0.3.0-rc.1"
  //   "yaml@2.9.0" -> name: "yaml", version: "2.9.0", baseKey: "yaml@2.9.0"
  const peerIdx = key.indexOf("(")
  const baseKey = peerIdx === -1 ? key : key.slice(0, peerIdx)
  const searchFrom = baseKey.startsWith("@") ? baseKey.indexOf("/") + 1 : 0
  const atIdx = baseKey.indexOf("@", searchFrom)
  if (atIdx <= 0) return null
  const name = baseKey.slice(0, atIdx)
  const version = baseKey.slice(atIdx + 1)
  if (!name || !version) return null
  return { name, version, baseKey }
}

function resolveSnapshotDepKey(depName: string, versionSpec: string): string {
  // In pnpm v9 lockfiles, snapshot dep values can be "0.3.0-rc.1", "0.3.0-rc.1(peer)", or "npm:@pkg@1.0.0"
  if (versionSpec.startsWith("@") || versionSpec.includes("@")) {
    const paren = versionSpec.indexOf("(")
    const head = paren === -1 ? versionSpec : versionSpec.slice(0, paren)
    const searchFrom = head.startsWith("@") ? head.indexOf("/") + 1 : 0
    if (head.includes("@", searchFrom)) return versionSpec
  }
  return `${depName}@${versionSpec}`
}

interface ParsedLockDocument {
  importers?: { "."?: { dependencies?: Record<string, { specifier?: string; version?: string }> } }
  packages?: Record<string, { os?: unknown; cpu?: unknown; libc?: unknown }>
  snapshots?: Record<
    string,
    {
      optional?: boolean
      dependencies?: Record<string, string>
      optionalDependencies?: Record<string, string>
    }
  >
}

function verifyPackageOnDisk(pkgDir: string, expectedName: string, expectedVersion: string): void {
  const pkgJsonPath = join(pkgDir, "package.json")
  if (!existsSync(pkgJsonPath)) {
    throw new Error(`dsh runtime: missing package.json for ${expectedName}@${expectedVersion} at ${pkgDir}`)
  }
  const pkg = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as { name?: unknown; version?: unknown }
  if (pkg.name !== expectedName || pkg.version !== expectedVersion) {
    throw new Error(
      `dsh runtime: closure package mismatch at ${pkgDir}: found ${String(pkg.name)}@${String(pkg.version)}, expected ${expectedName}@${expectedVersion}`,
    )
  }
}

/**
 * Full structural and content integrity check for a closure directory:
 * 1. Valid `.ellamaka-ready.json` matching exact DSH version, dependencies, platform, and lock hash.
 * 2. Closure `package.json` dependencies match `manifest.dependencies`.
 * 3. Parses `pnpm-lock.yaml` and walks the reachable graph from root dependencies,
 *    filtering by target platform (`os`/`cpu`/`libc`), and verifies EVERY applicable
 *    installed package exists on disk with matching name & version via `.modules.yaml`
 *    `hoistedLocations` (or `node_modules/<name>`).
 */
export function verifyClosureContent(
  closureDir: string,
  manifest: DshRuntimeManifestV1,
  platformOverride?: MaterializeDeps["platform"],
): void {
  const dshVersion = dshVersionForManifest(manifest)
  const platform = detectCurrentHostPlatform(platformOverride)

  const lockPath = join(closureDir, "pnpm-lock.yaml")
  if (!existsSync(lockPath)) {
    throw new Error("dsh runtime: closure pnpm-lock.yaml is missing")
  }
  const lockRaw = readFileSync(lockPath, "utf8")
  const lockSha256 = sha256Hex(lockRaw)

  const ready = readReadyMarker(closureDir)
  if (!ready) {
    throw new Error("dsh runtime: closure readiness marker (.ellamaka-ready.json) is missing or invalid")
  }
  if (ready.dshVersion !== dshVersion) {
    throw new Error(`dsh runtime: closure ready marker dshVersion ${ready.dshVersion} !== ${dshVersion}`)
  }
  if (canonicalSerialize(ready.dependencies) !== canonicalSerialize(manifest.dependencies)) {
    throw new Error("dsh runtime: closure ready marker dependencies do not match manifest")
  }
  if (ready.platform !== platform.os || ready.arch !== platform.arch || (ready.libc ?? undefined) !== platform.libc) {
    throw new Error(
      `dsh runtime: closure ready marker platform ${ready.platform}-${ready.arch} does not match ${platform.os}-${platform.arch}`,
    )
  }
  if (ready.lockSha256 !== lockSha256) {
    throw new Error("dsh runtime: closure pnpm-lock.yaml changed after readiness marker was written")
  }

  const pkgPath = join(closureDir, "package.json")
  if (!existsSync(pkgPath)) {
    throw new Error("dsh runtime: closure package.json is missing")
  }
  const closurePkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { dependencies?: unknown }
  if (canonicalSerialize(closurePkg.dependencies) !== canonicalSerialize(manifest.dependencies)) {
    throw new Error("dsh runtime: closure package.json dependencies do not match manifest")
  }

  // Verify exact install anchor and direct constraints first.
  const anchorPkgPath = join(closureDir, "node_modules", "@deepseek-ai", "dsh", "package.json")
  verifyPackageOnDisk(dirname(anchorPkgPath), "@deepseek-ai/dsh", dshVersion)
  for (const [depName, constraint] of Object.entries(manifest.dependencies)) {
    const depPkgPath = join(closureDir, "node_modules", ...depName.split("/"), "package.json")
    if (!existsSync(depPkgPath)) {
      throw new Error(`dsh runtime: missing direct dependency ${depName}`)
    }
    const parsed = JSON.parse(readFileSync(depPkgPath, "utf8")) as { name?: unknown; version?: unknown }
    if (
      parsed.name !== depName ||
      typeof parsed.version !== "string" ||
      !satisfiesConstraint(parsed.version, constraint)
    ) {
      throw new Error(
        `dsh runtime: dependency ${depName} version ${String(parsed.version)} does not satisfy ${constraint}`,
      )
    }
  }

  const lock = parseYaml(lockRaw) as ParsedLockDocument | null
  if (!lock || typeof lock !== "object" || !lock.importers?.["."]?.dependencies || !lock.packages || !lock.snapshots) {
    throw new Error("dsh runtime: closure pnpm-lock.yaml is incomplete or invalid")
  }

  // Verify lockfile root importer dependencies cover & satisfy manifest dependencies.
  const importerDeps = lock.importers["."].dependencies
  for (const [name, expected] of Object.entries(manifest.dependencies)) {
    const recorded = importerDeps[name]
    const versionPart = recorded?.version ? recorded.version.replace(/\(.*\)$/, "") : undefined
    if (!versionPart || !satisfiesConstraint(versionPart, expected)) {
      throw new Error(
        `dsh runtime: pnpm-lock.yaml root dependency ${name} (${versionPart}) does not satisfy ${expected}`,
      )
    }
  }

  // Read hoistedLocations from `.modules.yaml` when available for exact disk locations.
  let hoistedLocations: Record<string, string[]> | undefined
  const modulesYamlPath = join(closureDir, "node_modules", ".modules.yaml")
  if (existsSync(modulesYamlPath)) {
    const parsedModules = parseYaml(readFileSync(modulesYamlPath, "utf8")) as {
      hoistedLocations?: Record<string, string[]>
    } | null
    hoistedLocations = parsedModules?.hoistedLocations
  }

  // Traverse reachable dependency graph from root importer, verifying all platform-applicable packages.
  const visited = new Set<string>()
  const queue: Array<{ snapshotKey: string; optionalEdge: boolean }> = Object.entries(importerDeps).map(
    ([name, entry]) => ({
      snapshotKey: resolveSnapshotDepKey(name, entry.version ?? ""),
      optionalEdge: false,
    }),
  )

  while (queue.length > 0) {
    const current = queue.shift()!
    if (visited.has(current.snapshotKey)) continue
    visited.add(current.snapshotKey)

    const meta = parsePackageKeyNameVersion(current.snapshotKey)
    if (!meta) continue
    const pkgMeta = lock.packages[meta.baseKey]
    const snap = lock.snapshots[current.snapshotKey]
    const applicable = packageAppliesToPlatform(pkgMeta, platform)

    if (!applicable) {
      // Incompatible platform optional dependency must not cause failure; ensure it wasn't mistakenly required.
      if (!current.optionalEdge && snap && !snap.optional) {
        throw new Error(
          `dsh runtime: required package ${meta.baseKey} is incompatible with ${platform.os}-${platform.arch}`,
        )
      }
      continue
    }

    if (!snap) {
      if (current.optionalEdge) continue
      throw new Error(`dsh runtime: pnpm-lock.yaml snapshot missing for ${current.snapshotKey}`)
    }

    const mappedPaths = hoistedLocations?.[current.snapshotKey]
    if (mappedPaths && mappedPaths.length > 0) {
      for (const relPath of mappedPaths) {
        verifyPackageOnDisk(join(closureDir, relPath), meta.name, meta.version)
      }
    } else {
      verifyPackageOnDisk(join(closureDir, "node_modules", ...meta.name.split("/")), meta.name, meta.version)
    }

    for (const [depName, depSpec] of Object.entries(snap.dependencies ?? {})) {
      queue.push({ snapshotKey: resolveSnapshotDepKey(depName, depSpec), optionalEdge: false })
    }
    for (const [depName, depSpec] of Object.entries(snap.optionalDependencies ?? {})) {
      queue.push({ snapshotKey: resolveSnapshotDepKey(depName, depSpec), optionalEdge: true })
    }
  }
}

function isClosureComplete(
  closureDir: string,
  manifest: DshRuntimeManifestV1,
  platformOverride?: MaterializeDeps["platform"],
): boolean {
  try {
    verifyClosureContent(closureDir, manifest, platformOverride)
    return true
  } catch {
    return false
  }
}

/** Verify an already-activated version-keyed closure on disk. */
export function validateClosureOnDisk(options: {
  home: string
  manifest: DshRuntimeManifestV1
  deps?: MaterializeDeps
}): string | null {
  try {
    const dshVersion = dshVersionForManifest(options.manifest)
    const closureDir = closureDirForVersion(options.home, dshVersion)
    if (!isClosureComplete(closureDir, options.manifest, options.deps?.platform)) return null
    return resolveInstallAnchor(options.home, options.manifest).path
  } catch {
    return null
  }
}

/** Integrity check throwing an actionable error when missing or damaged. */
export async function checkClosureIntegrity(options: {
  home: string
  manifest: DshRuntimeManifestV1
  deps?: MaterializeDeps
}): Promise<void> {
  const dshVersion = dshVersionForManifest(options.manifest)
  const closureDir = closureDirForVersion(options.home, dshVersion)
  verifyClosureContent(closureDir, options.manifest, options.deps?.platform)
}

async function defaultRunPnpm(ctx: PnpmRunContext): Promise<void> {
  const args = [...ctx.invocation.args, ...ctx.args]
  const res = await execFileAsync(ctx.invocation.command, args, {
    cwd: ctx.closureDir,
    env: ctx.invocation.env,
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  })
  void res
}

function buildInstallArgs(storeDir: string, registry: string | undefined): string[] {
  const args = [
    "install",
    "--ignore-scripts",
    "--config.node-linker=hoisted",
    "--config.auto-install-peers=true",
    `--config.store-dir=${storeDir}`,
  ]
  if (registry) args.push(`--config.registry=${registry}`)
  return args
}

function publishVerifiedClosureState(
  closureDir: string,
  manifest: DshRuntimeManifestV1,
  platform: { os: string; arch: string; libc?: string },
): void {
  const dshVersion = dshVersionForManifest(manifest)
  const lockRaw = readFileSync(join(closureDir, "pnpm-lock.yaml"), "utf8")
  const lockSha256 = sha256Hex(lockRaw)
  writeAtomic(join(closureDir, "runtime-manifest.json"), `${canonicalSerialize(manifest)}\n`)
  const ready: ClosureReadyMarker = {
    schema: CLOSURE_READY_SCHEMA,
    dshVersion,
    dependencies: manifest.dependencies,
    platform: platform.os,
    arch: platform.arch,
    ...(platform.libc ? { libc: platform.libc } : {}),
    lockSha256,
  }
  writeAtomic(join(closureDir, CLOSURE_READY_FILE), `${canonicalSerialize(ready)}\n`)
  // Verify again right after writing `.ellamaka-ready.json` so disk state is airtight.
  verifyClosureContent(closureDir, manifest, platform)
}

/**
 * Materialise or repair the version-keyed DSH closure (`$WOPAL_HOME/dsh/closures/<dshVersion>/`)
 * using bundled `pnpm.mjs` + `worker.js` and the shared store.
 *
 * Protection rules:
 * - Acquires `closure-<dshVersion>.lock` in `exclusive` mode; fails immediately with
 *   `ClosureInUseError` (`DSH_CLOSURE_IN_USE`) if any process holds a live shared lease.
 * - Clears `.ellamaka-ready.json` BEFORE making any in-place dependency or repair mutation,
 *   ensuring interrupted updates force a full verify & repair on the next start.
 * - Retries cleanly (deleting `node_modules` and `pnpm-lock.yaml` while reusing the shared
 *   pnpm store) if incremental update/repair cannot recover.
 */
export async function materializeClosure(options: MaterializeOptions): Promise<MaterializeResult> {
  const layout = resolveDshLayout(options.home)
  const log = options.log
  const dshVersion = dshVersionForManifest(options.manifest)
  const closureDir = closureDirForVersion(options.home, dshVersion)
  const usageLockPath = closureUsageLockForVersion(options.home, dshVersion)
  const platform = detectCurrentHostPlatform(options.deps?.platform)
  const anchor = resolveInstallAnchor(options.home, options.manifest).path

  const usageToken = await acquireHomeLock(usageLockPath, "exclusive", options.deps?.inUseLockTimeoutMs ?? 0)
  if (!usageToken) {
    throw new ClosureInUseError(dshVersion)
  }

  try {
    if (isClosureComplete(closureDir, options.manifest, platform)) {
      log?.info("materializer.activate.skip", { closureDir, dshVersion, reason: "exists" })
      return { anchor, closureDir, dshVersion }
    }

    const pnpm = await prepareManagedPnpm({
      wopalHome: options.home,
      pnpmDir: options.pnpmDir,
      env: options.env,
    })
    const nodeExec = options.deps?.nodeExecutable ?? options.nodeExecutable ?? process.execPath
    const invocation = buildManagedPnpmInvocation({
      wopalHome: options.home,
      nodeExecutable: nodeExec,
      pnpmMjsPath: pnpm.pnpmMjs,
      usesElectronNode: options.usesElectronNode,
      parentEnv: options.env,
    })

    const registry = await resolveRegistry(options.deps, options.env)
    const runPnpm = options.deps?.runPnpm ?? defaultRunPnpm
    const installArgs = buildInstallArgs(layout.storeDir, registry)

    log?.info("materializer.prepare.start", {
      dshVersion,
      closureDir,
      registry: registry ?? "user-configured",
    })

    // In-place update/repair MUST delete `.ellamaka-ready.json` BEFORE modifying
    // `package.json` or `node_modules`.
    clearReadyMarker(closureDir)
    mkdirSync(closureDir, { recursive: true })
    writeAtomic(join(closureDir, "package.json"), closurePackageJson(options.manifest))

    let attempt1Error: Error | undefined
    try {
      await runPnpm({ closureDir, invocation, registry, args: installArgs })
      publishVerifiedClosureState(closureDir, options.manifest, platform)
      log?.info("materializer.activate", { closureDir, dshVersion, mode: "incremental" })
      return { anchor, closureDir, dshVersion }
    } catch (error) {
      attempt1Error = error instanceof Error ? error : new Error(String(error))
      log?.warn("materializer.repair.reinstall", {
        closureDir,
        dshVersion,
        reason: attempt1Error.message,
      })
    }

    // Attempt 1 failed or left unverifiable tree: wipe closure tree (preserving shared store!)
    // and perform a clean reinstall. `.ellamaka-ready.json` stays cleared on failure.
    clearReadyMarker(closureDir)
    rmSync(join(closureDir, "node_modules"), { recursive: true, force: true })
    rmSync(join(closureDir, "pnpm-lock.yaml"), { force: true })
    writeAtomic(join(closureDir, "package.json"), closurePackageJson(options.manifest))

    try {
      await runPnpm({ closureDir, invocation, registry, args: installArgs })
      publishVerifiedClosureState(closureDir, options.manifest, platform)
      log?.info("materializer.activate", { closureDir, dshVersion, mode: "clean-reinstall" })
      return { anchor, closureDir, dshVersion }
    } catch (cleanError) {
      clearReadyMarker(closureDir)
      const message = cleanError instanceof Error ? cleanError.message : String(cleanError)
      throw new Error(
        `dsh runtime: closure install failed for ${dshVersion} (incremental: ${attempt1Error.message}; clean: ${message})`,
      )
    }
  } finally {
    await releaseHomeLock(usageLockPath, usageToken)
  }
}
