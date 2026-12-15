import { existsSync } from "node:fs"
import { resolve } from "node:path"
import {
  createCorePreparationService,
  type CorePreparationContributor,
  type CorePreparationService,
  type CorePreparationStepResult,
} from "@wopal/ellamaka-core/preparation"
import type { InitializeDshOptions } from "./manager.js"
import { ClosureInUseError, checkClosureIntegrity, materializeClosure, validateClosureOnDisk } from "./materializer.js"
import { acquireMaterializeLock, releaseMaterializeLock } from "./lock.js"
import { createDshLogger } from "./log.js"
import { dshVersionForManifest, materializeLockForVersion, resolveInstallAnchor } from "./status.js"
import { createAutoMigration5To6 } from "./migrations/run-5-to-6.js"
import {
  MIGRATION_ID_5_TO_6,
  checkActiveDshVersionConflict,
  migratingFailureReason,
  prepareDshHome,
  readDshHomeState,
  withDshHomeExclusiveAccess,
} from "./home-guard.js"
import { createDshRuntimeApi, createPackageDshRuntimeApi } from "./loader.js"
import { inspectDshProfileResources, prepareDshProfileResources, type DshProfileName } from "./profile-resources.js"
import {
  inspectManagedNode,
  managedNodePaths,
  prepareManagedNode,
  ManagedNodeError,
  type ManagedNodeOwner,
  type ManagedNodeDeps,
} from "./managed-node.js"
import { inspectManagedPnpm, prepareManagedPnpm, ManagedPnpmError } from "./managed-pnpm.js"

export type DshPreparationOptions = Omit<InitializeDshOptions, "entry"> & {
  readonly closureVersion: number
  readonly profiles?: readonly DshProfileName[]
  /** Operator confirmation for the one-time adoption of an unversioned Home. */
  readonly legacyAdoptionConfirmed?: boolean
  /** Explicit resource directory containing `{pnpm.mjs, worker.js}` (e.g. Desktop extraResources). */
  readonly pnpmDir?: string
  /** Product and version that own this managed runtime resource. */
  readonly nodeOwner?: ManagedNodeOwner
  /** Desktop reuses its bundled Electron Node instead of downloading one. */
  readonly usesElectronNode?: boolean
  /** Dependency seam for isolated managed runtime tests. */
  readonly managedNodeDeps?: ManagedNodeDeps
}

const LOCK_WAIT_MS = 10 * 60 * 1000

function ready(): CorePreparationStepResult {
  return { state: "READY" }
}

function disabled(options: DshPreparationOptions): boolean {
  return options.profiles?.length === 0
}

function profiles(options: DshPreparationOptions): readonly DshProfileName[] {
  return options.profiles ?? ["web", "ellamaka-tools"]
}

function closureAnchor(options: DshPreparationOptions): string | null {
  return validateClosureOnDisk({ home: options.wopalHome, manifest: options.manifest, deps: options.deps })
}

async function inspectClosure(options: DshPreparationOptions): Promise<CorePreparationStepResult> {
  if (disabled(options)) return ready()
  try {
    dshVersionForManifest(options.manifest)
  } catch {
    return { state: "DEGRADED", code: "DSH_CLOSURE_INVALID" }
  }
  const anchor = closureAnchor(options)
  if (!anchor) return { state: "NEEDS_PREPARATION" }
  try {
    await checkClosureIntegrity({ home: options.wopalHome, manifest: options.manifest, deps: options.deps })
    return ready()
  } catch {
    return { state: "NEEDS_PREPARATION", code: "DSH_CLOSURE_DAMAGED" }
  }
}

async function inspectPrePreparationHomeGate(
  options: DshPreparationOptions,
): Promise<CorePreparationStepResult | null> {
  const state = await readDshHomeState(options.wopalHome)
  if (state.kind === "unknown") return { state: "DEGRADED", code: "DSH_HOME_VERSION_UNKNOWN" }
  if (state.kind === "migrating") {
    if (!migrationSupported(state, options)) return { state: "DEGRADED", code: "DSH_HOME_MIGRATING_MISMATCH" }
    // Only `manual-complete` may continue; earlier/withdrawing phases never prepare anything.
    if (state.phase === "manual-complete") return null
    return { state: "DEGRADED", code: migratingFailureReason(state) }
  }
  if (state.kind === "legacy" && !options.legacyAdoptionConfirmed) {
    return { state: "DEGRADED", code: "DSH_HOME_LEGACY_ADOPTION_REQUIRED" }
  }
  if ((state.kind === "managed" || state.kind === "state-only") && state.closureVersion > options.closureVersion) {
    return { state: "DEGRADED", code: "DSH_HOME_NEWER_THAN_RUNTIME" }
  }
  if (state.kind === "managed" && state.closureVersion === options.closureVersion) {
    try {
      const dshVersion = dshVersionForManifest(options.manifest)
      const conflict = checkActiveDshVersionConflict(options.wopalHome, dshVersion)
      if (conflict.conflict) {
        return { state: "DEGRADED", code: "DSH_HOME_ACTIVE_VERSION_CONFLICT" }
      }
    } catch {
      return { state: "DEGRADED", code: "DSH_CLOSURE_INVALID" }
    }
  }
  return null
}

async function prepareClosure(
  options: DshPreparationOptions,
  context: Parameters<CorePreparationContributor["prepare"]>[1],
): Promise<CorePreparationStepResult> {
  if (disabled(options)) return ready()
  context.signal.throwIfAborted()
  const before = await inspectClosure(options)
  if (before.state === "READY") return before
  if (before.state === "DEGRADED") return before

  let dshVersion: string
  try {
    dshVersion = dshVersionForManifest(options.manifest)
  } catch {
    return { state: "DEGRADED", code: "DSH_CLOSURE_INVALID" }
  }

  const lockFile = materializeLockForVersion(options.wopalHome, dshVersion)
  context.report({ phase: "lock" })
  const token = await acquireMaterializeLock(lockFile, LOCK_WAIT_MS)
  if (!token) return { state: "BUSY", code: "DSH_CLOSURE_BUSY" }
  try {
    context.signal.throwIfAborted()
    const afterLock = await inspectClosure(options)
    if (afterLock.state === "READY") return afterLock
    context.report({ phase: "materialize" })
    const log = createDshLogger({ logFile: options.logFile, minLevel: options.logLevel, print: options.print })
    const nodeExecutable = options.usesElectronNode
      ? (options.deps?.nodeExecutable ?? process.execPath)
      : (options.deps?.nodeExecutable ?? managedNodePaths(managedNodeOptions(options)).executable)
    await materializeClosure({
      home: options.wopalHome,
      manifest: options.manifest,
      pnpmDir: options.pnpmDir,
      env: options.env,
      usesElectronNode: options.usesElectronNode,
      nodeExecutable,
      deps: options.deps,
      log,
    })
    // A cancellation that arrives during the durable publication is observed
    // only after publication settles; the generic service reports cancellation.
    context.signal.throwIfAborted()
    context.report({ phase: "closure.completed" })
    return ready()
  } catch (error) {
    if (error instanceof ClosureInUseError) {
      return { state: "BUSY", code: error.code }
    }
    throw error
  } finally {
    await releaseMaterializeLock(lockFile, token)
  }
}

function migrationSupported(
  state: { fromGeneration: number; toGeneration: number; migrationId: string },
  options: DshPreparationOptions,
): boolean {
  return (
    state.fromGeneration === 5 &&
    state.toGeneration === options.closureVersion &&
    state.migrationId === MIGRATION_ID_5_TO_6
  )
}

async function inspectHome(options: DshPreparationOptions): Promise<CorePreparationStepResult> {
  if (disabled(options)) return ready()
  const state = await readDshHomeState(options.wopalHome)
  if (state.kind === "migrating") {
    if (!migrationSupported(state, options)) return { state: "DEGRADED", code: "DSH_HOME_MIGRATING_MISMATCH" }
    if (state.phase === "manual-complete") return { state: "NEEDS_PREPARATION" }
    return { state: "DEGRADED", code: migratingFailureReason(state) }
  }
  if (state.kind === "managed") {
    if (state.closureVersion === options.closureVersion) return ready()
    if (state.closureVersion > options.closureVersion) return { state: "DEGRADED", code: "DSH_HOME_NEWER_THAN_RUNTIME" }
    return { state: "NEEDS_PREPARATION" }
  }
  if (state.kind === "unknown") return { state: "DEGRADED", code: "DSH_HOME_VERSION_UNKNOWN" }
  if (state.kind === "legacy" && !options.legacyAdoptionConfirmed)
    return { state: "DEGRADED", code: "DSH_HOME_LEGACY_ADOPTION_REQUIRED" }
  return { state: "NEEDS_PREPARATION" }
}

/** Product-owned automatic migrations for the generation this build ships. */
function automaticMigrations(options: DshPreparationOptions) {
  if (options.closureVersion !== 6) return []
  const nodeExecutable = options.usesElectronNode
    ? (options.deps?.nodeExecutable ?? process.execPath)
    : (options.deps?.nodeExecutable ?? managedNodePaths(managedNodeOptions(options)).executable)
  return [
    createAutoMigration5To6({
      wopalHome: options.wopalHome,
      installAnchor: resolveInstallAnchor(options.wopalHome, options.manifest).path,
      nodeExecutable,
      usesElectronNode: options.usesElectronNode === true,
    }),
  ]
}

async function prepareHome(
  options: DshPreparationOptions,
  context: Parameters<CorePreparationContributor["prepare"]>[1],
): Promise<CorePreparationStepResult> {
  if (disabled(options)) return ready()
  context.report({ phase: "home.prepare" })
  const result = await prepareDshHome({
    wopalHome: options.wopalHome,
    closureVersion: options.closureVersion,
    ...(options.legacyAdoptionConfirmed ? { legacyAdoptionConfirmed: true } : {}),
    autoMigrations: automaticMigrations(options),
  })
  if (result.ok) {
    context.report({ phase: "home.completed" })
    return ready()
  }
  return {
    state: result.reason === "DSH_HOME_BUSY" ? "BUSY" : "DEGRADED",
    code: result.reason,
  }
}

function requiresManagedNode(options: DshPreparationOptions): boolean {
  // All non-disabled CLI entries (including Tools-only TUI & standalone dsh plugin)
  // require managed Node (`24.22.3`) for bundled `pnpm@11.28.5` when not using Electron Node.
  return !disabled(options) && !options.usesElectronNode
}

function managedNodeOptions(options: DshPreparationOptions) {
  return {
    wopalHome: options.wopalHome,
    owner: options.nodeOwner ?? { product: "ellamaka-cli" as const, version: "local", channel: "dev" },
  }
}

async function inspectNode(options: DshPreparationOptions): Promise<CorePreparationStepResult> {
  if (!requiresManagedNode(options)) return ready()
  const inspection = await inspectManagedNode(managedNodeOptions(options), options.managedNodeDeps)
  if (inspection === "READY") return ready()
  if (inspection === "NEEDS_PREPARATION") return { state: "NEEDS_PREPARATION" }
  return { state: "DEGRADED", code: inspection.code }
}

async function prepareNode(
  options: DshPreparationOptions,
  context: Parameters<CorePreparationContributor["prepare"]>[1],
): Promise<CorePreparationStepResult> {
  if (!requiresManagedNode(options)) return ready()
  try {
    await prepareManagedNode(
      managedNodeOptions(options),
      context.signal,
      (phase) => context.report({ phase }),
      options.managedNodeDeps,
    )
    return ready()
  } catch (error) {
    return {
      state: error instanceof ManagedNodeError && error.code === "DSH_WEB_PTC_NODE_BUSY" ? "BUSY" : "DEGRADED",
      code: error instanceof ManagedNodeError ? error.code : "DSH_WEB_PTC_NODE_PREPARATION_FAILED",
    }
  }
}

async function inspectPnpm(options: DshPreparationOptions): Promise<CorePreparationStepResult> {
  if (disabled(options)) return ready()
  const inspection = await inspectManagedPnpm({
    wopalHome: options.wopalHome,
    pnpmDir: options.pnpmDir,
    env: options.env,
  })
  if (inspection === "READY") return ready()
  if (inspection === "NEEDS_PREPARATION") return { state: "NEEDS_PREPARATION" }
  return { state: "DEGRADED", code: inspection.code }
}

async function preparePnpm(
  options: DshPreparationOptions,
  context: Parameters<CorePreparationContributor["prepare"]>[1],
): Promise<CorePreparationStepResult> {
  if (disabled(options)) return ready()
  try {
    context.report({ phase: "pnpm.prepare" })
    await prepareManagedPnpm({
      wopalHome: options.wopalHome,
      pnpmDir: options.pnpmDir,
      env: options.env,
    })
    return ready()
  } catch (error) {
    return {
      state: "DEGRADED",
      code: error instanceof ManagedPnpmError ? error.code : "DSH_PNPM_PREPARATION_FAILED",
    }
  }
}

// Node & bundled pnpm belong to the closure preparation step. Upfront read-only
// Home compatibility and active-version checks short-circuit BEFORE any binary
// extraction, Node download, or closure materialisation runs.
async function inspectClosureResources(options: DshPreparationOptions): Promise<CorePreparationStepResult> {
  if (disabled(options)) return ready()
  const homeGate = await inspectPrePreparationHomeGate(options)
  if (homeGate) return homeGate
  const node = await inspectNode(options)
  if (node.state !== "READY") return node
  const pnpm = await inspectPnpm(options)
  if (pnpm.state !== "READY") return pnpm
  return inspectClosure(options)
}

async function prepareClosureResources(
  options: DshPreparationOptions,
  context: Parameters<CorePreparationContributor["prepare"]>[1],
): Promise<CorePreparationStepResult> {
  if (disabled(options)) return ready()
  context.signal.throwIfAborted()
  const homeGate = await inspectPrePreparationHomeGate(options)
  if (homeGate) return homeGate
  const node = await prepareNode(options, context)
  if (node.state !== "READY") return node
  const pnpm = await preparePnpm(options, context)
  if (pnpm.state !== "READY") return pnpm
  return prepareClosure(options, context)
}

function profileRuntime(options: DshPreparationOptions) {
  const anchor = resolveInstallAnchor(options.wopalHome, options.manifest).path
  if (!existsSync(anchor)) return createPackageDshRuntimeApi()
  return (options.deps?.resolveRuntime ?? createDshRuntimeApi)(anchor)
}

async function inspectProfiles(options: DshPreparationOptions): Promise<CorePreparationStepResult> {
  if (disabled(options)) return ready()
  const inspection = inspectDshProfileResources(options.wopalHome, profiles(options))
  return inspection.ready ? ready() : { state: "NEEDS_PREPARATION" }
}

async function prepareProfiles(
  options: DshPreparationOptions,
  context: Parameters<CorePreparationContributor["prepare"]>[1],
): Promise<CorePreparationStepResult> {
  if (disabled(options)) return ready()
  context.report({ phase: "profiles.prepare" })
  const result = await withDshHomeExclusiveAccess(
    { wopalHome: options.wopalHome, closureVersion: options.closureVersion },
    () => prepareDshProfileResources(options.wopalHome, profileRuntime(options), profiles(options)),
  )
  if (result.ok) {
    context.report({ phase: "profiles.completed" })
    return ready()
  }
  return {
    state: result.reason === "DSH_HOME_BUSY" ? "BUSY" : "DEGRADED",
    code: result.reason,
  }
}

/** The Plan-owned DSH resources exposed through the unified CorePreparation protocol. */
export function createDshPreparationContributors(
  options: DshPreparationOptions,
): readonly CorePreparationContributor[] {
  if (options.closureVersion !== options.manifest.closureVersion)
    throw new Error("DSH preparation closureVersion must match the embedded manifest")
  const shared: CorePreparationContributor[] = [
    {
      step: "dsh.closure",
      target: "host",
      inspect: () => inspectClosureResources(options),
      prepare: (_target, context) => prepareClosureResources(options, context),
    },
    {
      step: "dsh.home",
      target: "host",
      inspect: () => inspectHome(options),
      prepare: (_target, context) => prepareHome(options, context),
    },
  ]
  shared.push({
    step: "dsh.profiles",
    target: "host",
    inspect: () => inspectProfiles(options),
    prepare: (_target, context) => prepareProfiles(options, context),
  })
  return shared
}

/** Internal generic factory wiring; product entry orchestration remains Task 6. */
export function createDshPreparationService(options: DshPreparationOptions): CorePreparationService {
  const identity =
    options.manifest.dependencies["@deepseek-ai/dsh"] ??
    options.manifest.fingerprint ??
    `closure-${options.closureVersion}`
  return createCorePreparationService({
    hostKey: `${resolve(options.wopalHome)}::${identity}`,
    contributors: createDshPreparationContributors(options),
  })
}
