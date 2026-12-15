import { homedir } from "node:os"
import { join } from "node:path"

/**
 * Pure path & gating helpers for the DSH Runtime Manager (DESIGN-dsh.md
 * §3.4.2 / §3.4.4). No I/O: these derive the layout and gate only from their
 * inputs, so they are trivially testable and safe to call before any
 * filesystem work.
 *
 * Layout vocabulary (DESIGN-dsh.md "唯一 home 与目录所有权"):
 * - `$WOPAL_HOME/dsh` is the Ellamaka territory root (`dshHome`) — it is NOT
 *   the DSH home.
 * - `$WOPAL_HOME/dsh/home` is the DSH home (`homeDir`): a 100% official-layout
 *   harness home (`profiles/`, `.agent-presets/`, `sessions/`, `settings.yaml`,
 *   ...).
 * - `$WOPAL_HOME/dsh/closures/<dshVersion>/` holds immutable/reconcilable
 *   DSH-version-keyed closures (`nodeLinker: hoisted`), backed by the shared
 *   store at `$WOPAL_HOME/dsh/store/pnpm-store/`.
 */

/** The one runtime status a manager run can end in. */
export type DshRuntimeStatus = "disabled" | "preparing" | "ready" | "degraded"

/** The resolved install anchor: absolute path to the closure's dsh package.json. */
export interface InstallAnchor {
  path: string
  genId: string
}

/** The directory layout of the DSH territory (DESIGN §3.4.2). */
export interface DshLayout {
  /** `$WOPAL_HOME/dsh` — the Ellamaka territory root (NOT the DSH home). */
  readonly dshHome: string
  /** `dsh/home` — the DSH home: a 100% official-layout harness home. */
  readonly homeDir: string
  /** `dsh/home/profiles` — official-semantics profile area, preserved across versions. */
  readonly profileDir: string
  /** `dsh/closures` — closures keyed by full built-in DSH version (`<dshVersion>`). */
  readonly closuresDir: string
  /** `dsh/store/pnpm-store` — shared content-addressable pnpm store. */
  readonly storeDir: string
  /** `dsh/store/pnpm-meta` — isolated XDG/npmrc/home directories for managed pnpm. */
  readonly pnpmMetaDir: string
  /** `dsh/staging` — legacy transient materialisation area kept for cleanup/tests. */
  readonly stagingDir: string
  /** `dsh/locks` — closure materialisation and usage mutex directory. */
  readonly locksDir: string
  /** `dsh/locks/materialize.lock` — default cross-process materialisation mutex. */
  readonly lockFile: string
  /** `$WOPAL_HOME/backups/dsh` — rollback snapshots made before generation changes / migrations. */
  readonly backupsDir: string
  /** `dsh/state` — Ellamaka-owned minimal Home metadata. */
  readonly stateDir: string
  /** `dsh/state/current.json` — active Home closureVersion or migrating record. */
  readonly homeStateFile: string
  /** `dsh/state/managed` — minimal persistent ownership marker. */
  readonly managedMarkerFile: string
  /** `dsh/state/home.lock` — shared runtime / exclusive version-change guard. */
  readonly homeLockPath: string
  /** `dsh/state/active-installation.json` — currently active DSH installation lease metadata. */
  readonly activeInstallationFile: string
}

const EXACT_VERSION_DIR_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

/**
 * Derive the DSH territory layout from `$WOPAL_HOME`. `$DSH_HOME` is never
 * consulted — Ellamaka always uses `$WOPAL_HOME/dsh` as the territory root and
 * `$WOPAL_HOME/dsh/home` as the DSH home (DESIGN §3.4.2).
 */
export function resolveDshLayout(wopalHome: string): DshLayout {
  const dshHome = join(wopalHome, "dsh")
  const homeDir = dshHomeDirOf(dshHome)
  return {
    dshHome,
    homeDir,
    profileDir: homeProfilesDirOf(dshHome),
    closuresDir: join(dshHome, "closures"),
    storeDir: join(dshHome, "store", "pnpm-store"),
    pnpmMetaDir: join(dshHome, "store", "pnpm-meta"),
    stagingDir: join(dshHome, "staging"),
    locksDir: join(dshHome, "locks"),
    lockFile: join(dshHome, "locks", "materialize.lock"),
    backupsDir: join(wopalHome, "backups", "dsh"),
    stateDir: join(dshHome, "state"),
    homeStateFile: join(dshHome, "state", "current.json"),
    managedMarkerFile: join(dshHome, "state", "managed"),
    homeLockPath: join(dshHome, "state", "home.lock"),
    activeInstallationFile: join(dshHome, "state", "active-installation.json"),
  }
}

/** The DSH home of a territory root (`<dshRoot>/home`). */
export function dshHomeDirOf(dshRoot: string): string {
  return join(dshRoot, "home")
}

/** The official-semantics profiles area of a territory root (`<dshRoot>/home/profiles`). */
export function homeProfilesDirOf(dshRoot: string): string {
  return join(dshHomeDirOf(dshRoot), "profiles")
}

/** Gate the Ellamaka-owned DSH integration on `ELLAMAKA_DSH_TOOLS`. */
export function isDshToolsEnabled(env: Record<string, string | undefined>): boolean {
  return env["ELLAMAKA_DSH_TOOLS"] !== "0"
}

/** @deprecated Use profile-specific intent; retained for legacy imports. */
export const isDshEnabled = isDshToolsEnabled

/** Extract the exact `@deepseek-ai/dsh` version directory name from a manifest. */
export function dshVersionForManifest(manifest: { dependencies?: Readonly<Record<string, string>> }): string {
  const version = manifest.dependencies?.["@deepseek-ai/dsh"]
  if (typeof version !== "string" || !EXACT_VERSION_DIR_RE.test(version)) {
    throw new Error(
      `dsh runtime: manifest must declare an exact @deepseek-ai/dsh version (got ${JSON.stringify(version)})`,
    )
  }
  return version
}

/** Version-keyed closure directory: `$WOPAL_HOME/dsh/closures/<dshVersion>/`. */
export function closureDirForVersion(wopalHome: string, dshVersion: string): string {
  if (!EXACT_VERSION_DIR_RE.test(dshVersion)) {
    throw new Error(`dsh runtime: invalid closure DSH version "${dshVersion}"`)
  }
  return join(resolveDshLayout(wopalHome).closuresDir, dshVersion)
}

/** Cross-process materialisation mutex for one DSH version closure. */
export function materializeLockForVersion(wopalHome: string, dshVersion: string): string {
  if (!EXACT_VERSION_DIR_RE.test(dshVersion)) {
    throw new Error(`dsh runtime: invalid lock DSH version "${dshVersion}"`)
  }
  return join(resolveDshLayout(wopalHome).locksDir, `materialize-${dshVersion}.lock`)
}

/** Shared-reader / exclusive-mutator usage guard for one DSH version closure. */
export function closureUsageLockForVersion(wopalHome: string, dshVersion: string): string {
  if (!EXACT_VERSION_DIR_RE.test(dshVersion)) {
    throw new Error(`dsh runtime: invalid usage lock DSH version "${dshVersion}"`)
  }
  return join(resolveDshLayout(wopalHome).locksDir, `closure-${dshVersion}.lock`)
}

/**
 * Resolve the install anchor for a manifest's target closure:
 * `$WOPAL_HOME/dsh/closures/<dshVersion>/node_modules/@deepseek-ai/dsh/package.json`.
 */
export function resolveInstallAnchor(
  wopalHome: string,
  manifest: { dependencies?: Readonly<Record<string, string>> },
): InstallAnchor {
  const dshVersion = dshVersionForManifest(manifest)
  return {
    path: join(closureDirForVersion(wopalHome, dshVersion), "node_modules", "@deepseek-ai", "dsh", "package.json"),
    genId: dshVersion,
  }
}

/** Legacy npm cache path helper retained for compatibility where referenced. */
export function expandCacheDir(): string {
  return join(homedir(), ".npm", "_cacache")
}

/** Hard timeout for a whole materialisation (download + install combined). */
export const MATERIALIZE_TIMEOUT_MS = 5 * 60 * 1000
