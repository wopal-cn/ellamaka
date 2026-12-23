/**
 * Bundled single-version `pnpm` runtime (`pnpm.mjs` + sibling `worker.js`).
 *
 * Neither CLI nor Desktop requires system `node`, `npm`, `pnpm`, or Corepack:
 * - Desktop packages `{pnpm.mjs, worker.js}` in `<resourcesPath>/pnpm/` and runs
 *   them via Electron's bundled Node (`ELECTRON_RUN_AS_NODE=1`).
 * - CLI embeds `{pnpm.mjs, worker.js}` as Bun file assets and atomically extracts
 *   them into `$WOPAL_HOME/dsh/runtime/pnpm/11.28.5/`, running them via the
 *   product-managed Node (`24.22.3`).
 */
import { createHash, randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { chmod, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { delimiter, dirname, join } from "node:path"
import { acquireMaterializeLock, releaseMaterializeLock } from "./lock.js"

export const MANAGED_PNPM_VERSION = "11.28.5"
export const MANAGED_PNPM_FILES = ["pnpm.mjs", "worker.js"] as const
const PNPM_RECORD_SCHEMA = "ellamaka.dsh-managed-pnpm/v1"
const EMBEDDED_PNPM_GLOBAL_KEY = "__ellamakaEmbeddedPnpmAssets"
const LOCK_WAIT_MS = 10 * 60 * 1000

export interface EmbeddedPnpmAssets {
  readonly version: string
  readonly pnpmMjsPath: string
  readonly workerJsPath: string
}

export interface ManagedPnpmPaths {
  readonly runtimeRoot: string
  readonly installDir: string
  readonly pnpmMjs: string
  readonly workerJs: string
  readonly record: string
  readonly storeDir: string
  readonly metaDir: string
  readonly xdgConfigHome: string
  readonly xdgCacheHome: string
  readonly xdgStateHome: string
  readonly userHome: string
  readonly npmUserConfig: string
  readonly npmGlobalConfig: string
  readonly lock: string
}

export interface ManagedPnpmRecord {
  readonly schema: typeof PNPM_RECORD_SCHEMA
  readonly version: typeof MANAGED_PNPM_VERSION
  readonly pnpmMjsSha256: string
  readonly workerJsSha256: string
}

export interface ResolvedManagedPnpm {
  readonly source: "explicit" | "extracted" | "workspace"
  readonly dir: string
  readonly pnpmMjs: string
  readonly workerJs: string
}

export interface ProfilePnpmInvocation {
  readonly command: string
  readonly args: string[]
  readonly env: Record<string, string>
}

export class ManagedPnpmError extends Error {
  constructor(
    readonly code: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.name = "ManagedPnpmError"
  }
}

export interface ManagedPnpmOptions {
  readonly wopalHome: string
  /** Explicit resource directory (Desktop `<resources>/pnpm` or test override). */
  readonly pnpmDir?: string
  readonly env?: Record<string, string | undefined>
  /** Force extracting embedded/workspace files into `$WOPAL_HOME/dsh/runtime/pnpm/...` (used by tests/CLI simulation). */
  readonly forceExtract?: boolean
}

/** Register embedded CLI `{pnpm.mjs, worker.js}` asset paths (CLI entry only). */
export function registerEmbeddedPnpmAssets(assets: EmbeddedPnpmAssets): void {
  if (assets.version !== MANAGED_PNPM_VERSION) {
    throw new ManagedPnpmError(
      "DSH_PNPM_VERSION_MISMATCH",
      `Embedded pnpm version "${assets.version}" does not match pinned "${MANAGED_PNPM_VERSION}"`,
    )
  }
  ;(globalThis as Record<string, unknown>)[EMBEDDED_PNPM_GLOBAL_KEY] = assets
}

export function getRegisteredEmbeddedPnpmAssets(): EmbeddedPnpmAssets | undefined {
  const value = (globalThis as Record<string, unknown>)[EMBEDDED_PNPM_GLOBAL_KEY]
  if (typeof value !== "object" || value === null) return undefined
  const candidate = value as Partial<EmbeddedPnpmAssets>
  if (
    candidate.version === MANAGED_PNPM_VERSION &&
    typeof candidate.pnpmMjsPath === "string" &&
    typeof candidate.workerJsPath === "string"
  ) {
    return candidate as EmbeddedPnpmAssets
  }
  return undefined
}

export function isBunfsAssetPath(path: string): boolean {
  return path.startsWith("/$bunfs/") || /^B:[\\/]~BUN[\\/]/i.test(path)
}

export function managedPnpmPaths(wopalHome: string): ManagedPnpmPaths {
  const runtimeRoot = join(wopalHome, "dsh", "runtime", "pnpm")
  const installDir = join(runtimeRoot, MANAGED_PNPM_VERSION)
  const storeDir = join(wopalHome, "dsh", "store", "pnpm-store")
  const metaDir = join(wopalHome, "dsh", "store", "pnpm-meta")
  return {
    runtimeRoot,
    installDir,
    pnpmMjs: join(installDir, "pnpm.mjs"),
    workerJs: join(installDir, "worker.js"),
    record: join(installDir, "managed.json"),
    storeDir,
    metaDir,
    xdgConfigHome: join(metaDir, "config"),
    xdgCacheHome: join(metaDir, "cache"),
    xdgStateHome: join(metaDir, "state"),
    userHome: join(metaDir, "home"),
    npmUserConfig: join(metaDir, "npmrc"),
    npmGlobalConfig: join(metaDir, "global-npmrc"),
    lock: join(runtimeRoot, ".prepare.lock"),
  }
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex")
}

async function isReadableRegularFile(filePath: string): Promise<boolean> {
  try {
    const st = await lstat(filePath)
    return st.isFile() && !st.isSymbolicLink()
  } catch {
    return false
  }
}

async function verifyPnpmPairInDir(dir: string): Promise<boolean> {
  return (await isReadableRegularFile(join(dir, "pnpm.mjs"))) && (await isReadableRegularFile(join(dir, "worker.js")))
}

function resolveWorkspacePnpmDistDir(): string | undefined {
  try {
    const req = createRequire(import.meta.url)
    const pkgPath = req.resolve("pnpm/package.json")
    return join(dirname(pkgPath), "dist")
  } catch {
    return undefined
  }
}

function recordShape(input: unknown): input is ManagedPnpmRecord {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return false
  const candidate = input as Partial<ManagedPnpmRecord>
  return (
    candidate.schema === PNPM_RECORD_SCHEMA &&
    candidate.version === MANAGED_PNPM_VERSION &&
    typeof candidate.pnpmMjsSha256 === "string" &&
    /^[a-f0-9]{64}$/.test(candidate.pnpmMjsSha256) &&
    typeof candidate.workerJsSha256 === "string" &&
    /^[a-f0-9]{64}$/.test(candidate.workerJsSha256)
  )
}

async function verifyExtractedInstallation(
  paths: ManagedPnpmPaths,
  expectedHashes?: { readonly pnpmMjsSha256: string; readonly workerJsSha256: string },
): Promise<boolean> {
  if (!(await verifyPnpmPairInDir(paths.installDir))) return false
  try {
    const raw: unknown = JSON.parse(await readFile(paths.record, "utf8"))
    if (!recordShape(raw)) return false
    const pnpmBytes = await readFile(paths.pnpmMjs)
    const workerBytes = await readFile(paths.workerJs)
    if (sha256(pnpmBytes) !== raw.pnpmMjsSha256) return false
    if (sha256(workerBytes) !== raw.workerJsSha256) return false
    if (expectedHashes) {
      if (raw.pnpmMjsSha256 !== expectedHashes.pnpmMjsSha256) return false
      if (raw.workerJsSha256 !== expectedHashes.workerJsSha256) return false
    }
    return true
  } catch {
    return false
  }
}

async function ensurePnpmMetaDirs(paths: ManagedPnpmPaths): Promise<void> {
  await mkdir(paths.storeDir, { recursive: true })
  await mkdir(paths.xdgConfigHome, { recursive: true })
  await mkdir(paths.xdgCacheHome, { recursive: true })
  await mkdir(paths.xdgStateHome, { recursive: true })
  await mkdir(paths.userHome, { recursive: true })
  if (!existsSync(paths.npmUserConfig)) {
    await writeFile(paths.npmUserConfig, "", { flag: "wx", mode: 0o600 }).catch(() => {})
  }
}

async function extractEmbeddedPair(
  paths: ManagedPnpmPaths,
  source: { readonly pnpmMjsPath: string; readonly workerJsPath: string },
): Promise<ResolvedManagedPnpm> {
  await mkdir(paths.runtimeRoot, { recursive: true })
  const token = await acquireMaterializeLock(paths.lock, LOCK_WAIT_MS)
  if (!token) {
    throw new ManagedPnpmError("DSH_PNPM_BUSY", "Managed pnpm extraction is locked by another process")
  }
  try {
    const pnpmBytes = await readFile(source.pnpmMjsPath)
    const workerBytes = await readFile(source.workerJsPath)
    const expected = { pnpmMjsSha256: sha256(pnpmBytes), workerJsSha256: sha256(workerBytes) }

    if (await verifyExtractedInstallation(paths, expected)) {
      return { source: "extracted", dir: paths.installDir, pnpmMjs: paths.pnpmMjs, workerJs: paths.workerJs }
    }

    const stage = await mkdtemp(join(paths.runtimeRoot, ".stage-"))
    try {
      await writeFile(join(stage, "pnpm.mjs"), pnpmBytes, { mode: 0o644 })
      await chmod(join(stage, "pnpm.mjs"), 0o644)
      await writeFile(join(stage, "worker.js"), workerBytes, { mode: 0o644 })
      await chmod(join(stage, "worker.js"), 0o644)
      const record: ManagedPnpmRecord = {
        schema: PNPM_RECORD_SCHEMA,
        version: MANAGED_PNPM_VERSION,
        ...expected,
      }
      await writeFile(join(stage, "managed.json"), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 })

      const previous = `${paths.installDir}.previous-${randomUUID()}`
      let movedOld = false
      if (existsSync(paths.installDir)) {
        await rename(paths.installDir, previous)
        movedOld = true
      }
      try {
        await rename(stage, paths.installDir)
      } catch (error) {
        if (movedOld && !existsSync(paths.installDir)) {
          await rename(previous, paths.installDir)
        }
        throw error
      }
      if (movedOld) await rm(previous, { recursive: true, force: true })
      return { source: "extracted", dir: paths.installDir, pnpmMjs: paths.pnpmMjs, workerJs: paths.workerJs }
    } finally {
      await rm(stage, { recursive: true, force: true })
    }
  } finally {
    await releaseMaterializeLock(paths.lock, token)
  }
}

/** Inspect whether bundled pnpm is immediately usable without performing writes. */
export async function inspectManagedPnpm(
  options: ManagedPnpmOptions,
): Promise<"READY" | "NEEDS_PREPARATION" | { code: string }> {
  const env = options.env ?? process.env
  const explicitDir = options.pnpmDir ?? env["ELLAMAKA_DSH_PNPM_DIR"]
  if (explicitDir) {
    return (await verifyPnpmPairInDir(explicitDir)) ? "READY" : { code: "DSH_PNPM_MISSING" }
  }

  const embedded = getRegisteredEmbeddedPnpmAssets()
  const paths = managedPnpmPaths(options.wopalHome)
  if (embedded && (options.forceExtract || isBunfsAssetPath(embedded.pnpmMjsPath))) {
    try {
      const pnpmBytes = await readFile(embedded.pnpmMjsPath)
      const workerBytes = await readFile(embedded.workerJsPath)
      const ready = await verifyExtractedInstallation(paths, {
        pnpmMjsSha256: sha256(pnpmBytes),
        workerJsSha256: sha256(workerBytes),
      })
      return ready ? "READY" : "NEEDS_PREPARATION"
    } catch {
      return { code: "DSH_PNPM_MISSING" }
    }
  }
  if (embedded && (await verifyPnpmPairInDir(dirname(embedded.pnpmMjsPath)))) {
    return "READY"
  }

  const wsDir = resolveWorkspacePnpmDistDir()
  if (wsDir && (await verifyPnpmPairInDir(wsDir))) {
    if (options.forceExtract) {
      return (await verifyExtractedInstallation(paths)) ? "READY" : "NEEDS_PREPARATION"
    }
    return "READY"
  }
  return { code: "DSH_PNPM_MISSING" }
}

/**
 * Prepare bundled `pnpm@11.28.5` (`{pnpm.mjs, worker.js}`) and isolated
 * shared store/config directories under `$WOPAL_HOME/dsh/store/`.
 */
export async function prepareManagedPnpm(options: ManagedPnpmOptions): Promise<ResolvedManagedPnpm> {
  const env = options.env ?? process.env
  const paths = managedPnpmPaths(options.wopalHome)
  await ensurePnpmMetaDirs(paths)

  const explicitDir = options.pnpmDir ?? env["ELLAMAKA_DSH_PNPM_DIR"]
  if (explicitDir) {
    if (!(await verifyPnpmPairInDir(explicitDir))) {
      throw new ManagedPnpmError(
        "DSH_PNPM_MISSING",
        `Bundled pnpm files {pnpm.mjs, worker.js} are missing under ${explicitDir}`,
      )
    }
    return {
      source: "explicit",
      dir: explicitDir,
      pnpmMjs: join(explicitDir, "pnpm.mjs"),
      workerJs: join(explicitDir, "worker.js"),
    }
  }

  const embedded = getRegisteredEmbeddedPnpmAssets()
  if (embedded) {
    if (options.forceExtract || isBunfsAssetPath(embedded.pnpmMjsPath) || isBunfsAssetPath(embedded.workerJsPath)) {
      return extractEmbeddedPair(paths, embedded)
    }
    const embeddedDir = dirname(embedded.pnpmMjsPath)
    if (await verifyPnpmPairInDir(embeddedDir)) {
      return {
        source: "workspace",
        dir: embeddedDir,
        pnpmMjs: embedded.pnpmMjsPath,
        workerJs: embedded.workerJsPath,
      }
    }
  }

  const wsDir = resolveWorkspacePnpmDistDir()
  if (wsDir && (await verifyPnpmPairInDir(wsDir))) {
    if (options.forceExtract) {
      return extractEmbeddedPair(paths, {
        pnpmMjsPath: join(wsDir, "pnpm.mjs"),
        workerJsPath: join(wsDir, "worker.js"),
      })
    }
    return {
      source: "workspace",
      dir: wsDir,
      pnpmMjs: join(wsDir, "pnpm.mjs"),
      workerJs: join(wsDir, "worker.js"),
    }
  }

  throw new ManagedPnpmError("DSH_PNPM_MISSING", "Bundled pnpm@11.28.5 ({pnpm.mjs, worker.js}) could not be located")
}

const PRESERVED_ENV_KEYS = new Set([
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "NODE_AUTH_TOKEN",
  "SYSTEMROOT",
  "SystemRoot",
  "WINDIR",
  "COMSPEC",
  "ComSpec",
  "PATHEXT",
  "LANG",
  "LC_ALL",
  "TERM",
  "TZ",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LD_LIBRARY_PATH",
  "DYLD_LIBRARY_PATH",
])

const PRESERVED_CONFIG_SUFFIXES = new Set(["registry", "cafile", "strict_ssl", "proxy", "https_proxy", "noproxy"])

function preservedConfigSuffix(key: string): { prefix: "npm" | "pnpm"; suffix: string } | undefined {
  const lower = key.toLowerCase()
  const prefix = lower.startsWith("pnpm_config_") ? "pnpm" : lower.startsWith("npm_config_") ? "npm" : undefined
  if (!prefix) return undefined
  const suffix = key.slice(`${prefix}_config_`.length)
  if (PRESERVED_CONFIG_SUFFIXES.has(suffix.toLowerCase()) || suffix.startsWith("@") || suffix.startsWith("//")) {
    return { prefix, suffix }
  }
  return undefined
}

/**
 * Construct a controlled `ProfilePnpmInvocation` for both runtime closure
 * installs and DSH official plugin management (`ProfileContext.packageManager`).
 *
 * Isolates XDG/user pnpm/npm config from arbitrary host globals while keeping
 * supported proxy, CA, registry, and auth variables intact and keeping pnpm 11's
 * default `minimumReleaseAge` enabled.
 */
export function buildManagedPnpmInvocation(options: {
  readonly wopalHome: string
  readonly nodeExecutable: string
  readonly pnpmMjsPath: string
  readonly usesElectronNode?: boolean
  readonly parentEnv?: Record<string, string | undefined>
}): ProfilePnpmInvocation {
  const workerPath = join(dirname(options.pnpmMjsPath), "worker.js")
  if (!existsSync(options.pnpmMjsPath) || !existsSync(workerPath)) {
    throw new ManagedPnpmError(
      "DSH_PNPM_MISSING",
      `Managed pnpm requires both pnpm.mjs and worker.js side-by-side at ${dirname(options.pnpmMjsPath)}`,
    )
  }

  const paths = managedPnpmPaths(options.wopalHome)
  const sourceEnv = options.parentEnv ?? process.env
  const env: Record<string, string> = {}

  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value === undefined) continue
    if (PRESERVED_ENV_KEYS.has(key)) {
      env[key] = value
      continue
    }
    const cfg = preservedConfigSuffix(key)
    if (!cfg) continue
    env[key] = value
    // pnpm 11 reads `pnpm_config_*` / `PNPM_CONFIG_*`, ignoring `npm_config_*`.
    // Mirror allowlisted `npm_config_*` entries unless the caller already set `pnpm_config_*`.
    if (cfg.prefix === "npm") {
      const pnpmKey = `pnpm_config_${cfg.suffix}`
      const pnpmUpperKey = `PNPM_CONFIG_${cfg.suffix.toUpperCase()}`
      if (sourceEnv[pnpmKey] === undefined && sourceEnv[pnpmUpperKey] === undefined) {
        env[pnpmKey] = value
      }
    }
  }

  const nodeBinDir = dirname(options.nodeExecutable)
  const parentPath = sourceEnv["PATH"] ?? sourceEnv["Path"]
  env["PATH"] = parentPath ? `${nodeBinDir}${delimiter}${parentPath}` : nodeBinDir
  if (options.usesElectronNode) {
    env["ELECTRON_RUN_AS_NODE"] = "1"
  }

  // Isolate global user pnpm/npm config while keeping shared store & supply-chain checks.
  // pnpm 11 only honors `pnpm_config_*` (not `npm_config_*`); keep npm user/global config
  // vars as well so npm-based lifecycle helpers cannot read arbitrary host config.
  env["HOME"] = paths.userHome
  env["USERPROFILE"] = paths.userHome
  env["XDG_CONFIG_HOME"] = paths.xdgConfigHome
  env["XDG_CACHE_HOME"] = paths.xdgCacheHome
  env["XDG_STATE_HOME"] = paths.xdgStateHome
  env["npm_config_userconfig"] = paths.npmUserConfig
  env["npm_config_globalconfig"] = paths.npmGlobalConfig
  env["pnpm_config_userconfig"] = paths.npmUserConfig
  env["pnpm_config_globalconfig"] = paths.npmGlobalConfig
  env["pnpm_config_store_dir"] = paths.storeDir
  env["pnpm_config_update_notifier"] = "false"
  env["pnpm_config_manage_package_manager_versions"] = "false"
  env["pnpm_config_enable_global_virtual_store"] = "false"
  env["pnpm_config_verify_deps_before_run"] = "false"

  return {
    command: options.nodeExecutable,
    args: [options.pnpmMjsPath],
    env,
  }
}
