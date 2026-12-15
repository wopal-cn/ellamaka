import { randomUUID } from "node:crypto"
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { dirname, join } from "node:path"
import {
  acquireHomeLock,
  downgradeExclusiveToShared,
  listLiveHomeReaders,
  releaseHomeLock,
  type HomeLockToken,
} from "./home-lock.js"
import { closureUsageLockForVersion, resolveDshLayout } from "./status.js"

export type DshHomeFailureReason =
  | "DSH_HOME_BUSY"
  | "DSH_HOME_NEWER_THAN_RUNTIME"
  | "DSH_HOME_VERSION_UNKNOWN"
  | "DSH_HOME_LEGACY_ADOPTION_REQUIRED"
  | "DSH_HOME_BACKUP_FAILED"
  | "DSH_HOME_STATE_WRITE_FAILED"
  | "DSH_HOME_ACTIVE_VERSION_CONFLICT"
  | "DSH_CLOSURE_IN_USE"
  | "DSH_HOME_MIGRATING_MANUAL_PENDING"
  | "DSH_HOME_MIGRATING_AUTO_PENDING"
  | "DSH_HOME_MIGRATING_WITHDRAWING"
  | "DSH_HOME_MIGRATING_MISMATCH"
  | "DSH_HOME_MIGRATION_FAILED"
  | "DSH_HOME_MIGRATION_PRECONDITION_FAILED"

/** The only migration path shipped with this build: built-in DSH 0.2.2-rc.3 (Home gen 5) -> 0.3.0-rc.1 (gen 6). */
export const MIGRATION_ID_5_TO_6 = "dsh-0.2.2-rc.3-to-0.3.0-rc.1"

export type DshHomeMigratingPhase = "manual-pending" | "manual-complete" | "withdrawing"

const MIGRATING_PHASES: readonly DshHomeMigratingPhase[] = ["manual-pending", "manual-complete", "withdrawing"]

export interface ActiveInstallationRecord {
  readonly schema: "ellamaka.dsh-active-installation/v1"
  readonly dshVersion: string
  readonly updatedAt: string
}

export type DshHomeState =
  | { kind: "empty"; marker: false; homeExists: false }
  | { kind: "legacy"; marker: false; homeExists: true }
  | { kind: "unknown"; marker: boolean; homeExists: boolean }
  | { kind: "state-only"; closureVersion: number; marker: false; homeExists: boolean }
  | { kind: "managed"; closureVersion: number; marker: true; homeExists: boolean }
  | {
      kind: "migrating"
      fromGeneration: number
      toGeneration: number
      migrationId: string
      phase: DshHomeMigratingPhase
      marker: true
      homeExists: boolean
    }

/** One product-owned automatic migration step set for a confirmed generation path. */
export interface DshAutoMigration {
  readonly fromGeneration: number
  readonly toGeneration: number
  readonly migrationId: string
  /**
   * Runs under the exclusive Home lock after the migrating record is registered. It owns its
   * own backups and rollback. `restored` reports whether every automatic write was undone.
   */
  run(): Promise<{ ok: true } | { ok: false; restored: boolean; message?: string }>
}

export interface DshMigrationPath {
  readonly wopalHome: string
  readonly fromGeneration: number
  readonly toGeneration: number
  readonly migrationId: string
  readonly lockTimeoutMs?: number
}

export type DshMigrationTransitionResult =
  | { ok: true; state: "manual-pending" | "manual-complete" | "withdrawing" | "restored" | "unchanged" }
  | { ok: false; reason: DshHomeFailureReason; detail?: string }

export type PrepareDshHomeResult =
  | { ok: true; homeVersion: number; changed: boolean; backupDir?: string }
  | { ok: false; reason: DshHomeFailureReason; homeVersion?: number }

export interface DshHomeRuntimeLease {
  readonly mode: "shared"
  release(): Promise<void>
}

export type DshHomeRuntimeAccessResult =
  | { ok: true; homeVersion: number; dshVersion?: string; lease: DshHomeRuntimeLease }
  | { ok: false; reason: DshHomeFailureReason; homeVersion?: number; activeDshVersion?: string }

export type DshHomeExclusiveAccessResult<T> =
  | { ok: true; homeVersion: number; value: T }
  | { ok: false; reason: DshHomeFailureReason; homeVersion?: number }

export interface HomeGuardDeps {
  /** Test seam for deterministic backup failures. */
  copyHome?: (source: string, destination: string, defaultCopy: (source: string, destination: string) => void) => void
  /** Test seam around atomic metadata publication. */
  atomicWrite?: (file: string, content: string, defaultWrite: (file: string, content: string) => void) => void
  /** Test seam proving backup completes before current.json changes. */
  beforeStatePublish?: () => void
  /** Test seam for a bounded, non-fatal backup-retention diagnostic. */
  onCleanupWarning?: (message: string) => void
  /** Test seam for backup-retention deletion failures. */
  removeBackup?: (destination: string, defaultRemove: (destination: string) => void) => void
}

export interface PrepareDshHomeOptions {
  readonly wopalHome: string
  readonly closureVersion: number
  readonly lockTimeoutMs?: number
  /**
   * Explicit operator confirmation for the one-time adoption of a legacy Home.
   * The new lock cannot prove that pre-lock Ellamaka/DSH processes have stopped.
   */
  readonly legacyAdoptionConfirmed?: boolean
  /** Product-owned automatic generation migrations (matched by exact from/to generation). */
  readonly autoMigrations?: readonly DshAutoMigration[]
  readonly deps?: HomeGuardDeps
}

const DEFAULT_LOCK_TIMEOUT_MS = 1_000
const ACTIVE_INSTALLATION_SCHEMA = "ellamaka.dsh-active-installation/v1"
const ACTIVE_CONFLICT_POLL_CAP_MS = 100
const MANAGED_MARKER = "ellamaka-managed-v1\n"
const MAX_TRANSITION_BACKUPS = 3
const CLEANUP_WARNING = "DSH Home backup cleanup failed; older backups were left in place."
const TRANSITION_BACKUP_NAME_RE = /^(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)-\d+-[0-9a-f]{8}$/

/** Purely inspect Ellamaka-owned Home metadata; never creates directories. */
export async function readDshHomeState(wopalHome: string): Promise<DshHomeState> {
  const layout = resolveDshLayout(wopalHome)
  const homeExists = existsSync(layout.homeDir)
  const markerExists = existsSync(layout.managedMarkerFile)
  const stateExists = existsSync(layout.homeStateFile)
  let markerValid = false
  if (markerExists) {
    try {
      markerValid = readFileSync(layout.managedMarkerFile, "utf8") === MANAGED_MARKER
    } catch {
      return { kind: "unknown", marker: true, homeExists }
    }
    if (!markerValid) return { kind: "unknown", marker: true, homeExists }
  }

  if (!stateExists) {
    if (markerExists) return { kind: "unknown", marker: true, homeExists }
    return homeExists
      ? { kind: "legacy", marker: false, homeExists: true }
      : { kind: "empty", marker: false, homeExists: false }
  }

  let closureVersion: number
  try {
    const raw: unknown = JSON.parse(readFileSync(layout.homeStateFile, "utf8"))
    if (typeof raw === "object" && raw !== null && "status" in raw) {
      return parseMigratingRecord(raw, markerValid, homeExists)
    }
    if (typeof raw !== "object" || raw === null || !("closureVersion" in raw)) {
      return { kind: "unknown", marker: markerExists, homeExists }
    }
    const value = raw.closureVersion
    if (!Number.isInteger(value) || typeof value !== "number" || value <= 0) {
      return { kind: "unknown", marker: markerExists, homeExists }
    }
    closureVersion = value
  } catch {
    return { kind: "unknown", marker: markerExists, homeExists }
  }

  return markerValid
    ? { kind: "managed", closureVersion, marker: true, homeExists }
    : { kind: "state-only", closureVersion, marker: false, homeExists }
}

function parseMigratingRecord(raw: object, markerValid: boolean, homeExists: boolean): DshHomeState {
  const record = raw as Record<string, unknown>
  const keys = Object.keys(record).sort().join(",")
  const valid =
    markerValid &&
    keys === "fromGeneration,migrationId,phase,status,toGeneration" &&
    record.status === "migrating" &&
    typeof record.fromGeneration === "number" &&
    Number.isInteger(record.fromGeneration) &&
    record.fromGeneration > 0 &&
    typeof record.toGeneration === "number" &&
    Number.isInteger(record.toGeneration) &&
    record.toGeneration > record.fromGeneration &&
    typeof record.migrationId === "string" &&
    record.migrationId.length > 0 &&
    typeof record.phase === "string" &&
    (MIGRATING_PHASES as readonly string[]).includes(record.phase)
  if (!valid) return { kind: "unknown", marker: markerValid, homeExists }
  return {
    kind: "migrating",
    fromGeneration: record.fromGeneration as number,
    toGeneration: record.toGeneration as number,
    migrationId: record.migrationId as string,
    phase: record.phase as DshHomeMigratingPhase,
    marker: true,
    homeExists,
  }
}

/** Map a migrating record to the reason normal DSH access is refused. */
export function migratingFailureReason(state: Extract<DshHomeState, { kind: "migrating" }>): DshHomeFailureReason {
  if (state.phase === "manual-pending") return "DSH_HOME_MIGRATING_MANUAL_PENDING"
  if (state.phase === "withdrawing") return "DSH_HOME_MIGRATING_WITHDRAWING"
  return "DSH_HOME_MIGRATING_AUTO_PENDING"
}

/**
 * Prepare Home metadata under the shared/exclusive Home lock.
 *
 * This operation never returns a runtime lease. Runtime activation must call
 * acquireDshHomeRuntimeAccess separately, closing the prepare→activate race by
 * re-reading current.json while holding the long-lived shared lease.
 */
export async function prepareDshHome(options: PrepareDshHomeOptions): Promise<PrepareDshHomeResult> {
  assertClosureVersion(options.closureVersion)
  const timeoutMs = options.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS

  // Same-version/no-write and older-runtime refusal use a shared lock, so a
  // second same-version product can start while another runtime is active.
  const initial = await readDshHomeState(options.wopalHome)
  if (initial.kind === "managed" && initial.closureVersion >= options.closureVersion) {
    const shared = await acquireHomeLock(resolveDshLayout(options.wopalHome).homeLockPath, "shared", timeoutMs)
    if (!shared) return { ok: false, reason: "DSH_HOME_BUSY", homeVersion: initial.closureVersion }
    try {
      const stable = await readDshHomeState(options.wopalHome)
      if (stable.kind === "managed") {
        if (stable.closureVersion > options.closureVersion) {
          return { ok: false, reason: "DSH_HOME_NEWER_THAN_RUNTIME", homeVersion: stable.closureVersion }
        }
        if (stable.closureVersion === options.closureVersion) {
          return { ok: true, homeVersion: stable.closureVersion, changed: false }
        }
      }
      // Metadata changed while waiting. Release shared and fall through to the
      // exclusive path, which re-reads authoritative state before writing.
    } finally {
      await releaseHomeLock(resolveDshLayout(options.wopalHome).homeLockPath, shared)
    }
  }

  const layout = resolveDshLayout(options.wopalHome)
  const exclusive = await acquireHomeLock(layout.homeLockPath, "exclusive", timeoutMs)
  if (!exclusive) {
    const state = await readDshHomeState(options.wopalHome)
    return {
      ok: false,
      reason: "DSH_HOME_BUSY",
      ...(versionOf(state) === undefined ? {} : { homeVersion: versionOf(state) }),
    }
  }

  try {
    return await prepareUnderExclusive(options, exclusive)
  } finally {
    await releaseHomeLock(layout.homeLockPath, exclusive)
  }
}

/**
 * Run one automatic migration while the caller holds the exclusive Home lock.
 *
 * A pure-automatic path first registers `manual-complete` (keeping the original
 * generation recoverable); the final `{closureVersion: M}` is published only
 * after every required step and its verification succeeded.
 */
async function runAutoMigration(
  options: PrepareDshHomeOptions,
  migration: DshAutoMigration,
  pureAuto: boolean,
): Promise<PrepareDshHomeResult> {
  const from = migration.fromGeneration
  if (pureAuto) {
    if (!publishMigratingRecord(options, migration, "manual-complete")) {
      return { ok: false, reason: "DSH_HOME_STATE_WRITE_FAILED", homeVersion: from }
    }
  }
  let outcome: Awaited<ReturnType<DshAutoMigration["run"]>>
  try {
    outcome = await migration.run()
  } catch {
    // An unexpected throw cannot prove that automatic writes were undone.
    outcome = { ok: false, restored: false }
  }
  if (!outcome.ok) {
    if (pureAuto && outcome.restored) {
      // Complete restoration: the original generation record is safe to return.
      if (!publishClosureRecord(options, from)) {
        return { ok: false, reason: "DSH_HOME_MIGRATION_FAILED", homeVersion: from }
      }
    }
    return { ok: false, reason: "DSH_HOME_MIGRATION_FAILED", homeVersion: from }
  }
  if (!publishClosureRecord(options, migration.toGeneration)) {
    return { ok: false, reason: "DSH_HOME_STATE_WRITE_FAILED", homeVersion: from }
  }
  // The restore basis may be dropped only once the target generation is committed.
  rmSync(autoMigrationMarkerPath(options.wopalHome), { force: true })
  return { ok: true, homeVersion: migration.toGeneration, changed: true }
}

function publishMigratingRecord(
  options: { wopalHome: string; deps?: HomeGuardDeps },
  path: { fromGeneration: number; toGeneration: number; migrationId: string },
  phase: DshHomeMigratingPhase,
): boolean {
  try {
    const content = `${JSON.stringify({
      status: "migrating",
      fromGeneration: path.fromGeneration,
      toGeneration: path.toGeneration,
      migrationId: path.migrationId,
      phase,
    })}\n`
    writeAtomically(options as PrepareDshHomeOptions, resolveDshLayout(options.wopalHome).homeStateFile, content)
    return true
  } catch {
    return false
  }
}

function publishClosureRecord(options: { wopalHome: string; deps?: HomeGuardDeps }, generation: number): boolean {
  try {
    const content = `${JSON.stringify({ closureVersion: generation })}\n`
    writeAtomically(options as PrepareDshHomeOptions, resolveDshLayout(options.wopalHome).homeStateFile, content)
    return true
  } catch {
    return false
  }
}

async function prepareUnderExclusive(
  options: PrepareDshHomeOptions,
  _exclusive: HomeLockToken,
): Promise<PrepareDshHomeResult> {
  const state = await readDshHomeState(options.wopalHome)
  const current = versionOf(state)

  if (state.kind === "unknown") return { ok: false, reason: "DSH_HOME_VERSION_UNKNOWN" }

  if (state.kind === "migrating") {
    const match = options.autoMigrations?.find(
      (item) =>
        item.fromGeneration === state.fromGeneration &&
        item.toGeneration === state.toGeneration &&
        item.migrationId === state.migrationId &&
        item.toGeneration === options.closureVersion,
    )
    if (!match) return { ok: false, reason: "DSH_HOME_MIGRATING_MISMATCH", homeVersion: state.fromGeneration }
    // Only `manual-complete` (human steps done, or the pure-automatic path) may run automatic steps.
    if (state.phase !== "manual-complete") {
      return { ok: false, reason: migratingFailureReason(state), homeVersion: state.fromGeneration }
    }
    return runAutoMigration(options, match, false)
  }

  // A state-only record (marker missing) must not skip the product migration for its generation.
  if ((state.kind === "managed" || state.kind === "state-only") && state.closureVersion < options.closureVersion) {
    const match = options.autoMigrations?.find(
      (item) => item.fromGeneration === state.closureVersion && item.toGeneration === options.closureVersion,
    )
    if (match) {
      // Restore the managed marker first (same exclusive lock): the recovery paths and the
      // final generation read the Home as managed. No incompatible write starts if this fails.
      if (state.kind === "state-only" && !publishMarker(options)) {
        return { ok: false, reason: "DSH_HOME_STATE_WRITE_FAILED", homeVersion: state.closureVersion }
      }
      return runAutoMigration(options, match, true)
    }
  }
  if (current !== undefined && current > options.closureVersion) {
    return { ok: false, reason: "DSH_HOME_NEWER_THAN_RUNTIME", homeVersion: current }
  }

  if (state.kind === "managed" && current === options.closureVersion) {
    return { ok: true, homeVersion: options.closureVersion, changed: false }
  }

  if (state.kind === "legacy" && !options.legacyAdoptionConfirmed) {
    return { ok: false, reason: "DSH_HOME_LEGACY_ADOPTION_REQUIRED" }
  }

  // A valid state without its marker is not legacy. Repair the marker under
  // exclusive qualification, preserving the recorded generation.
  if (state.kind === "state-only") {
    if (!publishMarker(options)) {
      return { ok: false, reason: "DSH_HOME_STATE_WRITE_FAILED", homeVersion: state.closureVersion }
    }
    if (state.closureVersion === options.closureVersion) {
      return { ok: true, homeVersion: options.closureVersion, changed: true }
    }
  }

  let backupDir: string | undefined
  const needsBackup = state.kind === "legacy" || (current !== undefined && current < options.closureVersion)
  if (needsBackup) {
    try {
      backupDir = createBackup(options, state)
    } catch {
      return {
        ok: false,
        reason: "DSH_HOME_BACKUP_FAILED",
        ...(current === undefined ? {} : { homeVersion: current }),
      }
    }
  }

  if (!publishState(options)) {
    return {
      ok: false,
      reason: "DSH_HOME_STATE_WRITE_FAILED",
      ...(current === undefined ? {} : { homeVersion: current }),
    }
  }
  if (!publishMarker(options)) {
    // current.json may now be valid with a missing marker. That partial state is
    // intentionally fail-closed and repairable by a later exclusive prepare.
    return { ok: false, reason: "DSH_HOME_STATE_WRITE_FAILED", homeVersion: options.closureVersion }
  }

  if (backupDir) pruneTransitionBackups(options, backupDir)

  return {
    ok: true,
    homeVersion: options.closureVersion,
    changed: true,
    ...(backupDir ? { backupDir } : {}),
  }
}

/**
 * Run a repair/backfill operation while no runtime is using Home. This is the
 * only write-ownership seam for same-version managed Home resources.
 */
export async function withDshHomeExclusiveAccess<T>(
  options: { wopalHome: string; closureVersion: number; lockTimeoutMs?: number },
  operation: () => Promise<T> | T,
): Promise<DshHomeExclusiveAccessResult<T>> {
  assertClosureVersion(options.closureVersion)
  const layout = resolveDshLayout(options.wopalHome)
  const token = await acquireHomeLock(
    layout.homeLockPath,
    "exclusive",
    options.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS,
  )
  if (!token) {
    const state = await readDshHomeState(options.wopalHome)
    return {
      ok: false,
      reason: "DSH_HOME_BUSY",
      ...(versionOf(state) === undefined ? {} : { homeVersion: versionOf(state) }),
    }
  }
  try {
    const state = await readDshHomeState(options.wopalHome)
    if (state.kind === "migrating") {
      return { ok: false, reason: migratingFailureReason(state), homeVersion: state.fromGeneration }
    }
    if (state.kind !== "managed") {
      return {
        ok: false,
        reason: "DSH_HOME_VERSION_UNKNOWN",
        ...(versionOf(state) === undefined ? {} : { homeVersion: versionOf(state) }),
      }
    }
    if (state.closureVersion > options.closureVersion) {
      return { ok: false, reason: "DSH_HOME_NEWER_THAN_RUNTIME", homeVersion: state.closureVersion }
    }
    if (state.closureVersion !== options.closureVersion) {
      return { ok: false, reason: "DSH_HOME_VERSION_UNKNOWN", homeVersion: state.closureVersion }
    }
    return { ok: true, homeVersion: state.closureVersion, value: await operation() }
  } finally {
    await releaseHomeLock(layout.homeLockPath, token)
  }
}

/** Acquire the long-lived shared qualification used by an actual Home consumer. */
export async function acquireDshHomeRuntimeAccess(options: {
  wopalHome: string
  closureVersion: number
  dshVersion?: string
  lockTimeoutMs?: number
}): Promise<DshHomeRuntimeAccessResult> {
  assertClosureVersion(options.closureVersion)
  const layout = resolveDshLayout(options.wopalHome)
  const timeoutMs = options.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS

  if (!options.dshVersion) {
    const token = await acquireHomeLock(layout.homeLockPath, "shared", timeoutMs)
    if (!token) return { ok: false, reason: "DSH_HOME_BUSY" }

    const state = await readDshHomeState(options.wopalHome)
    const validated = validateManagedStateForRuntime(state, options.closureVersion)
    if (!validated.ok) {
      await releaseHomeLock(layout.homeLockPath, token)
      return validated
    }
    return {
      ok: true,
      homeVersion: validated.homeVersion,
      lease: createRuntimeLease(layout.homeLockPath, token),
    }
  }

  const dshVersion = options.dshVersion
  const usageLockPath = closureUsageLockForVersion(options.wopalHome, dshVersion)

  // Fast path: when Home is already managed at matching generation and active
  // DSH version matches, acquire shared locks directly (`home.lock` BEFORE
  // `closure-<dshVersion>.lock`) and re-verify under the shared lock.
  const peekState = await readDshHomeState(options.wopalHome)
  const peekActive = readActiveInstallation(options.wopalHome)
  if (
    peekState.kind === "managed" &&
    peekState.closureVersion === options.closureVersion &&
    peekActive?.dshVersion === dshVersion
  ) {
    const sharedHome = await acquireHomeLock(layout.homeLockPath, "shared", timeoutMs)
    if (!sharedHome) {
      return classifyHomeAccessConflict(options.wopalHome, options.closureVersion, dshVersion)
    }

    const stableState = await readDshHomeState(options.wopalHome)
    const validated = validateManagedStateForRuntime(stableState, options.closureVersion)
    if (!validated.ok) {
      await releaseHomeLock(layout.homeLockPath, sharedHome)
      return validated
    }

    const stableActive = readActiveInstallation(options.wopalHome)
    if (stableActive?.dshVersion === dshVersion) {
      const closureToken = await acquireHomeLock(usageLockPath, "shared", timeoutMs)
      if (!closureToken) {
        await releaseHomeLock(layout.homeLockPath, sharedHome)
        return { ok: false, reason: "DSH_CLOSURE_IN_USE", homeVersion: validated.homeVersion }
      }
      return {
        ok: true,
        homeVersion: validated.homeVersion,
        dshVersion,
        lease: createRuntimeLease(layout.homeLockPath, sharedHome, usageLockPath, closureToken),
      }
    }

    // Active version changed concurrently before we took shared; release and switch/fail cleanly.
    await releaseHomeLock(layout.homeLockPath, sharedHome)
  }

  // If another live Ellamaka instance clearly holds a different DSH version on the
  // same generation, wait briefly for a clean shutdown without starving same-version readers.
  const initialConflict = await waitBrieflyOnActiveConflict(
    options.wopalHome,
    options.closureVersion,
    dshVersion,
    timeoutMs,
  )
  if (initialConflict) return initialConflict

  // Version switch or initial active-installation registration: acquire exclusive
  // `home.lock` FIRST, then shared `closure-<dshVersion>.lock`, record active version,
  // then atomically downgrade `home.lock` to shared so concurrent different-version
  // launches never see an unprotected window.
  const exclusive = await acquireHomeLock(layout.homeLockPath, "exclusive", timeoutMs)
  if (!exclusive) {
    return classifyHomeAccessConflict(options.wopalHome, options.closureVersion, dshVersion)
  }

  let releasedExclusive = false
  try {
    const state = await readDshHomeState(options.wopalHome)
    const validated = validateManagedStateForRuntime(state, options.closureVersion)
    if (!validated.ok) return validated

    const closureToken = await acquireHomeLock(usageLockPath, "shared", timeoutMs)
    if (!closureToken) {
      return { ok: false, reason: "DSH_CLOSURE_IN_USE", homeVersion: validated.homeVersion }
    }

    try {
      publishActiveInstallation(options.wopalHome, dshVersion)
      const sharedHome = downgradeExclusiveToShared(layout.homeLockPath, exclusive)
      releasedExclusive = true
      return {
        ok: true,
        homeVersion: validated.homeVersion,
        dshVersion,
        lease: createRuntimeLease(layout.homeLockPath, sharedHome, usageLockPath, closureToken),
      }
    } catch {
      await releaseHomeLock(usageLockPath, closureToken)
      return { ok: false, reason: "DSH_HOME_STATE_WRITE_FAILED", homeVersion: validated.homeVersion }
    }
  } finally {
    if (!releasedExclusive) {
      await releaseHomeLock(layout.homeLockPath, exclusive)
    }
  }
}

/** Purely read the last active DSH version recorded under `state/active-installation.json`. */
export function readActiveInstallation(wopalHome: string): ActiveInstallationRecord | null {
  const file = resolveDshLayout(wopalHome).activeInstallationFile
  if (!existsSync(file)) return null
  try {
    const raw: unknown = JSON.parse(readFileSync(file, "utf8"))
    if (typeof raw !== "object" || raw === null) return null
    const record = raw as Partial<ActiveInstallationRecord>
    if (record.schema !== ACTIVE_INSTALLATION_SCHEMA) return null
    if (typeof record.dshVersion !== "string" || record.dshVersion.length === 0) return null
    if (typeof record.updatedAt !== "string") return null
    return {
      schema: ACTIVE_INSTALLATION_SCHEMA,
      dshVersion: record.dshVersion,
      updatedAt: record.updatedAt,
    }
  } catch {
    return null
  }
}

/** Check whether any live process holds a shared Home or per-version closure lease. */
export function hasLiveInstallationUsers(wopalHome: string, dshVersion?: string): boolean {
  const layout = resolveDshLayout(wopalHome)
  if (listLiveHomeReaders(layout.homeLockPath).length > 0) return true
  if (dshVersion) {
    try {
      if (listLiveHomeReaders(closureUsageLockForVersion(wopalHome, dshVersion)).length > 0) return true
    } catch {
      // Invalid version string has no valid closure lock.
    }
  }
  return false
}

/** Non-blocking read-only check for a concurrent active-version conflict on Home. */
export function checkActiveDshVersionConflict(
  wopalHome: string,
  targetDshVersion: string,
): { conflict: false } | { conflict: true; activeDshVersion: string } {
  const active = readActiveInstallation(wopalHome)
  if (!active || active.dshVersion === targetDshVersion) return { conflict: false }
  if (!hasLiveInstallationUsers(wopalHome, active.dshVersion)) return { conflict: false }
  return { conflict: true, activeDshVersion: active.dshVersion }
}

/** Plain-language user-facing error message for DSH Home/closure admission failures. */
export function formatDshFailureMessage(
  reason: string,
  context?: {
    homeVersion?: number
    runtimeVersion?: number
    activeDshVersion?: string
    dshVersion?: string
  },
): string {
  switch (reason) {
    case "DSH_HOME_ACTIVE_VERSION_CONFLICT":
      return `另一个 Ellamaka 正在使用不同版本的 AI 助手${context?.activeDshVersion ? ` (${context.activeDshVersion})` : ""}。请退出另一个 Ellamaka 后重试。其他功能仍可使用。`
    case "DSH_CLOSURE_IN_USE":
      return `AI 助手运行环境${context?.dshVersion ? ` (${context.dshVersion})` : ""} 正在被另一个 Ellamaka 进程使用且需要调整依赖，请退出另一个 Ellamaka 后重试。其他功能仍可使用。`
    case "DSH_HOME_MIGRATING_MANUAL_PENDING":
      return "AI 助手正在等待人工升级步骤完成，请按升级指南委托 Agent 继续或撤回。其他功能仍可使用。"
    case "DSH_HOME_MIGRATING_AUTO_PENDING":
      return "AI 助手的自动升级尚未完成，请重新启动对应的新版 Ellamaka，或按升级指南检查。其他功能仍可使用。"
    case "DSH_HOME_MIGRATING_WITHDRAWING":
      return "AI 助手升级正在撤回中，请按升级指南完成撤回后再使用。其他功能仍可使用。"
    case "DSH_HOME_MIGRATING_MISMATCH":
      return "检测到与当前版本不匹配的升级记录，已保持保护。请按升级指南检查。其他功能仍可使用。"
    case "DSH_HOME_MIGRATION_FAILED":
      return "AI 助手自动升级未能完成，原有数据已受保护。请查看升级指南。其他功能仍可使用。"
    case "DSH_HOME_MIGRATION_PRECONDITION_FAILED":
      return "升级状态切换的前置条件未满足，未做任何修改。"
    case "DSH_HOME_BUSY":
      return "AI 助手运行环境正在被另一个 Ellamaka 进程准备或维护，请稍后重试。其他功能仍可使用。"
    case "DSH_HOME_NEWER_THAN_RUNTIME":
      return `当前 DSH Home（代际 ${context?.homeVersion ?? "未知"}）高于当前 Ellamaka 支持的代际${context?.runtimeVersion ? ` (${context.runtimeVersion})` : ""}，请升级 Ellamaka 后重试。其他功能仍可使用。`
    case "DSH_HOME_VERSION_UNKNOWN":
      return "当前 DSH Home 状态未知或损坏，请检查或恢复后再启用 AI 助手。其他功能仍可使用。"
    case "DSH_HOME_LEGACY_ADOPTION_REQUIRED":
      return "检测到历史 DSH Home，请先确认接管后再启用 AI 助手。其他功能仍可使用。"
    case "DSH_HOME_BACKUP_FAILED":
      return "DSH Home 升级前备份失败，原有配置与数据未被修改。其他功能仍可使用。"
    case "DSH_HOME_STATE_WRITE_FAILED":
      return "DSH Home 状态写入失败，请检查目录权限后重试。其他功能仍可使用。"
    default:
      return `AI 助手当前不可用 (${reason})。其他功能仍可使用。`
  }
}

function createRuntimeLease(
  homeLockPath: string,
  homeToken: HomeLockToken,
  closureLockPath?: string,
  closureToken?: HomeLockToken,
): DshHomeRuntimeLease {
  let released = false
  return {
    mode: "shared",
    release: async () => {
      if (released) return
      released = true
      try {
        if (closureLockPath && closureToken) {
          await releaseHomeLock(closureLockPath, closureToken)
        }
      } finally {
        await releaseHomeLock(homeLockPath, homeToken)
      }
    },
  }
}

function validateManagedStateForRuntime(
  state: DshHomeState,
  closureVersion: number,
): { ok: true; homeVersion: number } | { ok: false; reason: DshHomeFailureReason; homeVersion?: number } {
  if (state.kind === "migrating") {
    return { ok: false, reason: migratingFailureReason(state), homeVersion: state.fromGeneration }
  }
  if (state.kind !== "managed") {
    return {
      ok: false,
      reason: "DSH_HOME_VERSION_UNKNOWN",
      ...(versionOf(state) ? { homeVersion: versionOf(state) } : {}),
    }
  }
  if (state.closureVersion > closureVersion) {
    return { ok: false, reason: "DSH_HOME_NEWER_THAN_RUNTIME", homeVersion: state.closureVersion }
  }
  if (state.closureVersion !== closureVersion) {
    return { ok: false, reason: "DSH_HOME_VERSION_UNKNOWN", homeVersion: state.closureVersion }
  }
  return { ok: true, homeVersion: state.closureVersion }
}

async function waitBrieflyOnActiveConflict(
  wopalHome: string,
  expectedClosureVersion: number,
  targetDshVersion: string,
  timeoutMs: number,
): Promise<DshHomeRuntimeAccessResult | null> {
  const initial = await readDshHomeState(wopalHome)
  if (initial.kind !== "managed" || initial.closureVersion !== expectedClosureVersion) return null
  const conflict = checkActiveDshVersionConflict(wopalHome, targetDshVersion)
  if (!conflict.conflict) return null

  const waitWindow = Math.min(timeoutMs, ACTIVE_CONFLICT_POLL_CAP_MS)
  const deadline = Date.now() + waitWindow
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10))
    const next = checkActiveDshVersionConflict(wopalHome, targetDshVersion)
    if (!next.conflict) return null
  }
  return {
    ok: false,
    reason: "DSH_HOME_ACTIVE_VERSION_CONFLICT",
    homeVersion: expectedClosureVersion,
    activeDshVersion: conflict.activeDshVersion,
  }
}

async function classifyHomeAccessConflict(
  wopalHome: string,
  expectedClosureVersion: number,
  targetDshVersion: string,
): Promise<DshHomeRuntimeAccessResult> {
  const state = await readDshHomeState(wopalHome)
  const validated = validateManagedStateForRuntime(state, expectedClosureVersion)
  if (!validated.ok) return validated
  const conflict = checkActiveDshVersionConflict(wopalHome, targetDshVersion)
  if (conflict.conflict) {
    return {
      ok: false,
      reason: "DSH_HOME_ACTIVE_VERSION_CONFLICT",
      homeVersion: validated.homeVersion,
      activeDshVersion: conflict.activeDshVersion,
    }
  }
  return { ok: false, reason: "DSH_HOME_BUSY", homeVersion: validated.homeVersion }
}

function publishActiveInstallation(wopalHome: string, dshVersion: string): void {
  const layout = resolveDshLayout(wopalHome)
  const record: ActiveInstallationRecord = {
    schema: ACTIVE_INSTALLATION_SCHEMA,
    dshVersion,
    updatedAt: new Date().toISOString(),
  }
  atomicWriteFile(layout.activeInstallationFile, `${JSON.stringify(record)}\n`)
}

function publishState(options: PrepareDshHomeOptions): boolean {
  const layout = resolveDshLayout(options.wopalHome)
  try {
    options.deps?.beforeStatePublish?.()
    const content = `${JSON.stringify({ closureVersion: options.closureVersion })}\n`
    writeAtomically(options, layout.homeStateFile, content)
    return true
  } catch {
    return false
  }
}

function publishMarker(options: PrepareDshHomeOptions): boolean {
  try {
    writeAtomically(options, resolveDshLayout(options.wopalHome).managedMarkerFile, MANAGED_MARKER)
    return true
  } catch {
    return false
  }
}

function writeAtomically(options: PrepareDshHomeOptions, file: string, content: string): void {
  const writer = options.deps?.atomicWrite
  if (writer) writer(file, content, atomicWriteFile)
  else atomicWriteFile(file, content)
}

function atomicWriteFile(file: string, content: string): void {
  mkdirSync(dirname(file), { recursive: true })
  const temp = `${file}.tmp-${process.pid}-${randomUUID()}`
  try {
    writeFileSync(temp, content)
    renameSync(temp, file)
  } finally {
    rmSync(temp, { force: true })
  }
}

function createBackup(options: PrepareDshHomeOptions, state: DshHomeState): string {
  const layout = resolveDshLayout(options.wopalHome)
  mkdirSync(layout.backupsDir, { recursive: true })
  const backupDir = join(
    layout.backupsDir,
    `${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}-${randomUUID().slice(0, 8)}`,
  )
  mkdirSync(backupDir)
  try {
    if (existsSync(layout.homeDir)) {
      const copy =
        options.deps?.copyHome ?? ((_source, _destination, defaultCopy) => defaultCopy(_source, _destination))
      copy(layout.homeDir, join(backupDir, "home"), (source, destination) => {
        cpSync(source, destination, { recursive: true, errorOnExist: true })
      })
    }

    const stateBackupDir = join(backupDir, "state")
    mkdirSync(stateBackupDir, { recursive: true })
    if (existsSync(layout.homeStateFile)) copyFileSync(layout.homeStateFile, join(stateBackupDir, "current.json"))
    if (existsSync(layout.managedMarkerFile)) copyFileSync(layout.managedMarkerFile, join(stateBackupDir, "managed"))

    const knownVersion = versionOf(state) ?? null
    writeFileSync(
      join(backupDir, "metadata.json"),
      `${JSON.stringify({ closureVersion: knownVersion, managed: state.kind === "managed" || state.kind === "state-only" })}\n`,
    )
    return backupDir
  } catch (error) {
    rmSync(backupDir, { recursive: true, force: true })
    throw error
  }
}

function pruneTransitionBackups(options: PrepareDshHomeOptions, currentBackupDir: string): void {
  try {
    const layout = resolveDshLayout(options.wopalHome)
    const candidates = readdirSync(layout.backupsDir, { withFileTypes: true }).flatMap((entry) => {
      if (!entry.isDirectory()) return []
      const match = TRANSITION_BACKUP_NAME_RE.exec(entry.name)
      return match ? [{ name: entry.name, timePrefix: match[1] }] : []
    })
    candidates.sort(
      (left, right) => right.timePrefix.localeCompare(left.timePrefix) || right.name.localeCompare(left.name),
    )

    const keep = new Set([currentBackupDir])
    for (const candidate of candidates) {
      if (keep.size >= MAX_TRANSITION_BACKUPS) break
      keep.add(join(layout.backupsDir, candidate.name))
    }

    const remove = options.deps?.removeBackup
    for (const candidate of candidates) {
      const backupDir = join(layout.backupsDir, candidate.name)
      if (keep.has(backupDir)) continue
      if (remove) remove(backupDir, removeBackupDir)
      else removeBackupDir(backupDir)
    }
  } catch {
    try {
      if (options.deps?.onCleanupWarning) options.deps.onCleanupWarning(CLEANUP_WARNING)
      else console.warn(CLEANUP_WARNING)
    } catch {
      // Diagnostics must never change the upgrade result.
    }
  }
}

function removeBackupDir(destination: string): void {
  rmSync(destination, { recursive: true, force: true })
}

function versionOf(state: DshHomeState): number | undefined {
  if (state.kind === "migrating") return state.fromGeneration
  return state.kind === "managed" || state.kind === "state-only" ? state.closureVersion : undefined
}

/** Marker recording product automatic writes that must be undone before the migration may continue. */
export function autoMigrationMarkerPath(wopalHome: string): string {
  return join(resolveDshLayout(wopalHome).stateDir, "auto-migration-active.json")
}

type TransitionOk = Extract<DshMigrationTransitionResult, { ok: true }>
type ShortLockResult<T> = { ok: true; value: T } | { ok: false; reason: DshHomeFailureReason; detail?: string }

/**
 * One short exclusive `home.lock` critical section for a manual/withdraw state
 * switch. The lock is never held across human backup, edit or restore steps.
 */
async function withShortExclusive<T>(
  path: DshMigrationPath,
  operation: (state: DshHomeState) => Promise<ShortLockResult<T>> | ShortLockResult<T>,
): Promise<ShortLockResult<T>> {
  const layout = resolveDshLayout(path.wopalHome)
  const token = await acquireHomeLock(layout.homeLockPath, "exclusive", path.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS)
  if (!token) return { ok: false, reason: "DSH_HOME_BUSY", detail: "Home lock is busy or an App is still running" }
  try {
    return await operation(await readDshHomeState(path.wopalHome))
  } finally {
    await releaseHomeLock(layout.homeLockPath, token)
  }
}

function pathMatches(state: Extract<DshHomeState, { kind: "migrating" }>, path: DshMigrationPath): boolean {
  return (
    state.fromGeneration === path.fromGeneration &&
    state.toGeneration === path.toGeneration &&
    state.migrationId === path.migrationId
  )
}

function precondition(detail: string): { ok: false; reason: DshHomeFailureReason; detail: string } {
  return { ok: false, reason: "DSH_HOME_MIGRATION_PRECONDITION_FAILED", detail }
}

function toTransition(
  result: ShortLockResult<DshMigrationTransitionResult & { ok: true }>,
): DshMigrationTransitionResult {
  return result.ok ? result.value : result
}

/** Register `manual-pending` over the unchanged original generation record (single short operation). */
export async function beginManualDshMigration(path: DshMigrationPath): Promise<DshMigrationTransitionResult> {
  return toTransition(
    await withShortExclusive<TransitionOk>(path, (state) => {
      if (state.kind !== "managed" || state.closureVersion !== path.fromGeneration) {
        return precondition(`Home must be managed at generation ${path.fromGeneration}`)
      }
      if (existsSync(autoMigrationMarkerPath(path.wopalHome)))
        return precondition("unfinished automatic migration marker")
      if (!publishMigratingRecord(path, path, "manual-pending")) {
        return { ok: false, reason: "DSH_HOME_STATE_WRITE_FAILED" }
      }
      return { ok: true, value: { ok: true, state: "manual-pending" } }
    }),
  )
}

/** `manual-pending` -> `manual-complete` after the human steps were checked. */
export async function completeManualDshMigration(path: DshMigrationPath): Promise<DshMigrationTransitionResult> {
  return toTransition(
    await withShortExclusive<TransitionOk>(path, (state) => {
      if (state.kind !== "migrating" || !pathMatches(state, path)) {
        return precondition("no matching migration record")
      }
      if (state.phase !== "manual-pending") return precondition(`phase is ${state.phase}, expected manual-pending`)
      if (!publishMigratingRecord(path, path, "manual-complete")) {
        return { ok: false, reason: "DSH_HOME_STATE_WRITE_FAILED" }
      }
      return { ok: true, value: { ok: true, state: "manual-complete" } }
    }),
  )
}

/**
 * Confirm product automatic writes are undone. `restore` replays the backup
 * recorded by the marker; the marker is deleted only after it reports success.
 */
export async function recoverAutoDshMigration(
  path: DshMigrationPath,
  restore: () => Promise<boolean>,
): Promise<DshMigrationTransitionResult> {
  return toTransition(
    await withShortExclusive<TransitionOk>(path, async (state) => {
      if (state.kind !== "migrating" || !pathMatches(state, path)) {
        return precondition("no matching migration record")
      }
      const marker = autoMigrationMarkerPath(path.wopalHome)
      if (!existsSync(marker)) return { ok: true, value: { ok: true, state: "unchanged" } }
      let restored = false
      try {
        restored = await restore()
      } catch {
        restored = false
      }
      if (!restored) return { ok: false, reason: "DSH_HOME_MIGRATION_FAILED", detail: "automatic changes not restored" }
      rmSync(marker, { force: true })
      return { ok: true, value: { ok: true, state: "restored" } }
    }),
  )
}

/** Register `withdrawing`; requires that no automatic write remains unrecovered. */
export async function beginWithdrawDshMigration(path: DshMigrationPath): Promise<DshMigrationTransitionResult> {
  return toTransition(
    await withShortExclusive<TransitionOk>(path, (state) => {
      if (state.kind !== "migrating" || !pathMatches(state, path)) {
        return precondition("no matching migration record")
      }
      if (existsSync(autoMigrationMarkerPath(path.wopalHome))) {
        return precondition("automatic changes are not confirmed restored; run recover-auto first")
      }
      if (state.phase === "withdrawing") return { ok: true, value: { ok: true, state: "unchanged" } }
      if (!publishMigratingRecord(path, path, "withdrawing")) {
        return { ok: false, reason: "DSH_HOME_STATE_WRITE_FAILED" }
      }
      return { ok: true, value: { ok: true, state: "withdrawing" } }
    }),
  )
}

/** `withdrawing` -> original `{closureVersion: from}` once every restore was confirmed. */
export async function finishWithdrawDshMigration(path: DshMigrationPath): Promise<DshMigrationTransitionResult> {
  return toTransition(
    await withShortExclusive<TransitionOk>(path, (state) => {
      if (state.kind !== "migrating" || !pathMatches(state, path)) {
        return precondition("no matching migration record")
      }
      if (state.phase !== "withdrawing") return precondition(`phase is ${state.phase}, expected withdrawing`)
      if (existsSync(autoMigrationMarkerPath(path.wopalHome))) {
        return precondition("automatic changes are not confirmed restored")
      }
      if (!publishClosureRecord(path, path.fromGeneration)) {
        return { ok: false, reason: "DSH_HOME_STATE_WRITE_FAILED" }
      }
      return { ok: true, value: { ok: true, state: "restored" } }
    }),
  )
}

function assertClosureVersion(value: number): void {
  if (!Number.isInteger(value) || value <= 0) throw new Error("closureVersion must be a positive integer")
}
