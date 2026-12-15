import { readFileSync } from "node:fs"
import type { DshRuntimeManifestV1 } from "./manifest.js"
import type { DshRuntimeApi } from "./loader.js"
import type { DshProfileName } from "./profile-resources.js"
import type { ManagedNodeDeps, ManagedNodeOwner } from "./managed-node.js"
import {
  MATERIALIZE_TIMEOUT_MS,
  closureDirForVersion,
  dshVersionForManifest,
  isDshEnabled,
  resolveInstallAnchor,
  type DshRuntimeStatus,
} from "./status.js"
import { ClosureInUseError, type MaterializeDeps, type PnpmRunContext, type RunPnpmLike } from "./materializer.js"
import { createDshLogger, type DshLoggerOptions, type LogBridge } from "./log.js"
import { DEFAULT_DSH_RUNTIME_MANIFEST } from "./embed-manifest.js"
import { acquireDshHomeRuntimeAccess, formatDshFailureMessage } from "./home-guard.js"
import { createDshPreparationService } from "./preparation.js"

// Re-export the wiring surface entries consume from `@wopal/ellamaka-cordis/runtime`
// in one place: the default manifest, the install-anchor resolver, and the
// runtime registry selector (Task 4 / §3.4.3).
export { DEFAULT_DSH_RUNTIME_MANIFEST }
export { DSH_CLOSURE_VERSION } from "./closure-version.js"
export {
  MIGRATION_ID_5_TO_6,
  autoMigrationMarkerPath,
  beginManualDshMigration,
  beginWithdrawDshMigration,
  completeManualDshMigration,
  finishWithdrawDshMigration,
  migratingFailureReason,
  recoverAutoDshMigration,
  acquireDshHomeRuntimeAccess,
  checkActiveDshVersionConflict,
  formatDshFailureMessage,
  hasLiveInstallationUsers,
  prepareDshHome,
  readActiveInstallation,
  readDshHomeState,
  withDshHomeExclusiveAccess,
} from "./home-guard.js"
export { createAutoMigration5To6, restoreAutoMigration } from "./migrations/run-5-to-6.js"
export { inspectMigration5To6 } from "./migrations/inspect-5-to-6.js"
export type {
  DshAutoMigration,
  DshHomeMigratingPhase,
  DshMigrationPath,
  DshMigrationTransitionResult,
  ActiveInstallationRecord,
  DshHomeFailureReason,
  DshHomeRuntimeAccessResult,
  DshHomeRuntimeLease,
} from "./home-guard.js"
export { createDshPreparationContributors, createDshPreparationService } from "./preparation.js"
export {
  MANAGED_NODE_VERSION,
  managedNodeAsset,
  managedNodePaths,
  inspectManagedNode,
  mayDeleteManagedNode,
} from "./managed-node.js"
export type { ManagedNodeDeps, ManagedNodeOwner, ManagedNodeRecord } from "./managed-node.js"
export {
  MANAGED_PNPM_VERSION,
  ManagedPnpmError,
  buildManagedPnpmInvocation,
  getRegisteredEmbeddedPnpmAssets,
  inspectManagedPnpm,
  managedPnpmPaths,
  prepareManagedPnpm,
  registerEmbeddedPnpmAssets,
} from "./managed-pnpm.js"
export type { EmbeddedPnpmAssets, ProfilePnpmInvocation, ResolvedManagedPnpm } from "./managed-pnpm.js"
export {
  CLOSURE_READY_FILE,
  CLOSURE_READY_SCHEMA,
  ClosureInUseError,
  detectCurrentHostPlatform,
} from "./materializer.js"
export { canonicalSerialize } from "./manifest.js"
export type { MaterializeDeps, PnpmRunContext, RunPnpmLike } from "./materializer.js"
export {
  closureDirForVersion,
  closureUsageLockForVersion,
  dshVersionForManifest,
  materializeLockForVersion,
  resolveDshLayout,
  resolveInstallAnchor,
} from "./status.js"
export { pickFastestRegistry, CANDIDATE_REGISTRIES, DEFAULT_REGISTRY } from "./registry.js"
export type { RegistryCandidate, RegistryProbeResult } from "./registry.js"
export type { InstallAnchor } from "./status.js"
// The single host→DSH level boundary (TRACE maps down to DEBUG) and the
// four-level vocabulary shared with the log bridge.
export { toDshLogLevel } from "./log.js"
export type { DshLogLevel } from "./log.js"

/**
 * Unified DSH Runtime Manager.
 *
 * Every entry (serve/web/TUI/Desktop sidecar) calls {@link initializeDshRuntime}
 * at startup. After the kill switch and manifest gate, the manager runs the
 * shared CorePreparation contributors (`dsh.closure`, `dsh.home`,
 * `dsh.profiles`), acquires a shared Home runtime lease, validates the closure
 * loader, and only then reports `ready`.
 *
 * Single-flight: concurrent calls in one process share one durable in-flight
 * promise, so only one materialisation runs. Multi-process coordination is the file lock.
 * Failures degrade (never overwrite a working closure, no retry this launch).
 *
 * Timeout (B-05): the hard materialisation timeout is applied at the CALLER
 * boundary, never inside the durable work. On timeout the caller returns
 * `degraded` WITHOUT releasing the lock while the underlying materialisation keeps
 * running — the durable work holds the lock and only releases it in its own
 * completion handler, so no second process can clear the same `staging/` and
 * materialisation concurrently. A concurrent call for the same fingerprint shares the
 * in-flight durable promise (kept until the materialisation settles), so it neither
 * touches staging nor steals the lock; after the abandoned materialisation settles, the
 * shared promise resolves — a successful activation still counts as `ready`
 * (idempotent).
 *
 * Hung materialisation / lock-holding (round-2 W-01 decision): a live-but-hung
 * materialisation holds the lock until the process dies — there is no lease or
 * GC (§3.4.7). This is an ACCEPTED self-healing limitation: when the hung
 * process dies, the atomic reclaim protocol (lock.ts B-01) reaps its lock and
 * the next launch retries; a live-but-hung process holding the lock is a
 * pathological network case where `degraded` with a structured log is the
 * designed behaviour (no child-process install is implemented).
 */

/** The fetch signature the manager may use for a network probe (tests stub it). */
export type FetchLike = (input: string, init?: RequestInit) => Promise<unknown>

/**
 * The loader-resolution hook used to validate the closure before `ready`.
 * Production defaults to a structural check on the `@deepseek-ai/dsh` anchor
 * (B-06); tests inject a stub so the loader gate fires without a real closure.
 */
export type LoaderResolver = (installAnchor: string) => unknown

export interface ManagerDeps extends MaterializeDeps {
  fetch?: FetchLike
  /**
   * Loader-resolution hook. When omitted, `finishReady` runs a structural
   * loadability check on the closure's `@deepseek-ai/dsh` package.json.
   */
  resolveLoader?: LoaderResolver
  /** Test/host seam for resolving the closure-bound runtime API used by preparation. */
  resolveRuntime?: (installAnchor: string) => DshRuntimeApi
}

export interface InitializeDshOptions {
  readonly wopalHome: string
  readonly logFile: string
  /** Runtime diagnostics follow the host's requested log level. */
  readonly logLevel?: DshLoggerOptions["minLevel"]
  /** Mirror runtime diagnostics only for an explicit interactive request. */
  readonly print?: boolean
  readonly entry: "serve" | "web" | "tui" | "init"
  readonly manifest: DshRuntimeManifestV1
  readonly profiles?: readonly DshProfileName[]
  readonly legacyAdoptionConfirmed?: boolean
  readonly pnpmDir?: string
  readonly usesElectronNode?: boolean
  readonly nodeOwner?: ManagedNodeOwner
  readonly managedNodeDeps?: ManagedNodeDeps
  readonly deps?: ManagerDeps
  /** For tests: explicit env instead of `process.env`. */
  readonly env?: Record<string, string | undefined>
  /**
   * Hard timeout for the whole materialisation (download + install combined),
   * DESIGN §3.4.4. Defaults to 5 minutes; tests inject a short value.
   */
  readonly timeoutMs?: number
}

interface ManagerContext {
  readonly options: InitializeDshOptions
  readonly log: LogBridge
  readonly dshVersion: string
  readonly closureDir: string
  anchor: string
}

/**
 * The durable in-flight work per `home::dshVersion`. It settles only when the
 * underlying materialisation settles, so a timed-out caller never
 * removes the entry while the abandoned materialisation is still running (B-05).
 */
const inFlight = new Map<string, Promise<DshRuntimeStatus>>()

/**
 * Initialize the DSH runtime for this launch. Returns the terminal runtime
 * status: `disabled` | `ready` | `degraded`.
 */
export function initializeDshRuntime(options: InitializeDshOptions): Promise<DshRuntimeStatus> {
  const env = options.env ?? process.env

  // 1. Gate — disabled short-circuits before ANY filesystem access and before
  // any log output: the logger is constructed lazily, so `ELLAMAKA_DSH_TOOLS=0`
  // creates no log file, no parent directory and writes nothing to stderr
  // (B-02). Returning `"disabled"` silently keeps the binding "disabled → no
  // file access, no dsh stage output" strict.
  if (!isDshEnabled(env)) {
    return Promise.resolve("disabled")
  }

  // The logger is only constructed after the gate passes, so the enabled paths
  // keep their structured diagnosis while the disabled path stays silent.
  const log = createDshLogger({
    logFile: options.logFile,
    minLevel: options.logLevel,
    print: options.print,
  })
  let dshVersion: string
  try {
    dshVersion = dshVersionForManifest(options.manifest)
  } catch (error) {
    log.error("dsh.init.degraded", {
      reason: error instanceof Error ? error.message : String(error),
    })
    return Promise.resolve("degraded")
  }

  const key = `${options.wopalHome}::${dshVersion}`
  const timeoutMs = options.timeoutMs ?? MATERIALIZE_TIMEOUT_MS
  const existing = inFlight.get(key)
  if (existing) {
    // Concurrent caller shares the durable work (single-flight). Apply this
    // caller's own timeout so a slow materialisation degrades this caller without ever
    // touching staging or stealing the lock (B-05).
    return raceTimeout(existing, timeoutMs, log)
  }

  const anchor = resolveInstallAnchor(options.wopalHome, options.manifest).path
  const ctx: ManagerContext = {
    options,
    log,
    dshVersion,
    closureDir: closureDirForVersion(options.wopalHome, dshVersion),
    anchor,
  }

  // The durable work settles only when the materialisation settles; it owns the lock and
  // its release. Single-flight reuses it across concurrent calls, keeping the
  // entry until settle (B-05).
  const work = run(ctx).catch((error) => {
    // Never crash the host: any unhandled failure degrades.
    ctx.log.error("dsh.init.degraded", { error })
    return "degraded" as DshRuntimeStatus
  })
  inFlight.set(key, work)
  void work.finally(() => inFlight.delete(key))
  return raceTimeout(work, timeoutMs, log)
}

/**
 * Race the durable work with the hard materialisation timeout. On timeout the
 * caller degrades WITHOUT aborting or releasing anything — the in-flight work
 * keeps running and releases the lock in its own completion handler (B-05).
 */
function raceTimeout(work: Promise<DshRuntimeStatus>, timeoutMs: number, log: LogBridge): Promise<DshRuntimeStatus> {
  return withTimeout(work, timeoutMs, `dsh materialisation timed out after ${Math.round(timeoutMs / 1000)}s`).catch(
    (error) => {
      if (error instanceof Error && error.message.startsWith("dsh materialisation timed out")) {
        log.error("dsh.stage.materialise.timeout", { error })
        return "degraded" as DshRuntimeStatus
      }
      throw error
    },
  )
}

/** Run the Plan-owned preparation contributors before admitting a runtime. */
async function run(ctx: ManagerContext): Promise<DshRuntimeStatus> {
  const { options, log } = ctx
  log.debug("dsh.stage.resolve", { dshVersion: ctx.dshVersion, closureDir: ctx.closureDir })
  const service = createDshPreparationService({
    wopalHome: options.wopalHome,
    logFile: options.logFile,
    logLevel: options.logLevel,
    print: options.print,
    manifest: options.manifest,
    profiles: options.profiles,
    legacyAdoptionConfirmed: options.legacyAdoptionConfirmed,
    pnpmDir: options.pnpmDir,
    usesElectronNode: options.usesElectronNode ?? !!process.versions.electron,
    nodeOwner: options.nodeOwner,
    managedNodeDeps: options.managedNodeDeps,
    deps: options.deps,
    env: options.env,
    timeoutMs: options.timeoutMs,
    closureVersion: options.manifest.closureVersion,
  })
  const result = await service.prepare(
    { target: { kind: "host" }, reason: `dsh:${options.entry}` },
    {
      onProgress: (event) =>
        log.debug("dsh.stage.preparation", { step: event.step, phase: event.phase, sequence: event.sequence }),
    },
  )
  if (result.state !== "READY") {
    log.error("dsh.init.degraded", {
      reason: result.reason,
      state: result.state,
      message: result.reason ? formatDshFailureMessage(result.reason, { dshVersion: ctx.dshVersion }) : undefined,
    })
    return "degraded"
  }

  ctx.anchor = resolveInstallAnchor(options.wopalHome, options.manifest).path
  const access = await acquireDshHomeRuntimeAccess({
    wopalHome: options.wopalHome,
    closureVersion: options.manifest.closureVersion,
    dshVersion: ctx.dshVersion,
  })
  if (!access.ok) {
    log.error("dsh.home.access.failed", {
      reason: access.reason,
      homeVersion: access.homeVersion,
      activeDshVersion: access.activeDshVersion,
      message: formatDshFailureMessage(access.reason, {
        homeVersion: access.homeVersion,
        runtimeVersion: options.manifest.closureVersion,
        activeDshVersion: access.activeDshVersion,
        dshVersion: ctx.dshVersion,
      }),
    })
    return "degraded"
  }
  try {
    return finishReady(ctx)
  } finally {
    await access.lease.release()
  }
}

/**
 * Default loader validation (B-06): the closure's primary export must be
 * loadable before the manager reports `ready`. Parses the `@deepseek-ai/dsh`
 * package.json and requires a resolvable entry point (`main`/`module`/
 * `exports`/`bin`) — a corrupt, missing, or entry-less anchor throws and the
 * closure degrades instead of leaking a crash at mount time. The full
 * six-module closure resolution happens at the entry mount (B-01), which is
 * itself wrapped in a degrade boundary.
 */
function defaultLoaderCheck(installAnchor: string): void {
  const raw: unknown = JSON.parse(readFileSync(installAnchor, "utf8"))
  if (
    typeof raw !== "object" ||
    raw === null ||
    (!("main" in raw) && !("module" in raw) && !("exports" in raw) && !("bin" in raw))
  ) {
    throw new Error("dsh runtime: @deepseek-ai/dsh has no resolvable entry point")
  }
}

/** Terminal transition to `ready` after preparation and Home admission. */
function finishReady(ctx: ManagerContext): DshRuntimeStatus {
  try {
    const loader = ctx.options.deps?.resolveLoader ?? defaultLoaderCheck
    loader(ctx.anchor)
  } catch (error) {
    ctx.log.error("dsh.init.load.failed", { anchor: ctx.anchor, error })
    return "degraded"
  }
  ctx.log.debug("dsh.stage.load", { anchor: ctx.anchor })
  ctx.log.debug("dsh.init.ready", { entry: ctx.options.entry })
  return "ready"
}

/** Reject a promise after `ms` with the given message (hard timeout). */
function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}
