import { randomUUID } from "node:crypto"
import { resolve } from "node:path"
import { InstallationVersion, InstallationChannel } from "@wopal/ellamaka-core/installation/version"
import type {
  CorePreparationEvent,
  CorePreparationResult,
  CorePreparationService,
} from "@wopal/ellamaka-core/preparation"
import {
  DEFAULT_DSH_RUNTIME_MANIFEST,
  createDshPreparationService,
  dshVersionForManifest,
  readDshHomeState,
  type DshLogLevel,
} from "@wopal/ellamaka-cordis/runtime"
import { GlobalBus } from "@/bus/global"
import "./preparation-event"

export type DshHostPreparationStatus = "disabled" | "prepared" | "degraded"

export type DshHostPreparationOptions = {
  wopalHome: string
  runtimeLogFile: string
  logLevel?: DshLogLevel
  print?: boolean
  env?: Record<string, string | undefined>
  /** Operator confirmation for the one-time adoption of an unversioned Home. */
  legacyAdoptionConfirmed?: boolean
  onProgress?: (event: CorePreparationEvent) => void
  profiles?: readonly ("web" | "ellamaka-tools")[]
  /** Explicit source selector for tests; production detects Electron. */
  usesElectronNode?: boolean
  /** Explicit directory containing bundled `{pnpm.mjs, worker.js}` (e.g. Desktop resources). */
  pnpmDir?: string
}

export type DshRuntimeHealth = {
  closureVersion: number
  homeVersion?: number
  reasonCode?: string
}

type HostRuntime = {
  key: string
  service: CorePreparationService
  options: DshHostPreparationOptions
  preparing: boolean
  lastResult?: CorePreparationResult
  lastPublished?: { runId: string; sequence: number }
}

const hosts = new Map<string, HostRuntime>()
let current: HostRuntime | undefined
let disabledRuntime: DshRuntimeHealth | undefined

function requestedProfiles(options: DshHostPreparationOptions) {
  return options.profiles ?? (["web", "ellamaka-tools"] as const)
}

function hostKey(options: DshHostPreparationOptions): string {
  const identity = `${dshVersionForManifest(DEFAULT_DSH_RUNTIME_MANIFEST)}@${DEFAULT_DSH_RUNTIME_MANIFEST.closureVersion}`
  const profiles = [...requestedProfiles(options)].sort().join(",") || "none"
  const pnpmDir = options.pnpmDir ?? process.env["ELLAMAKA_DSH_PNPM_DIR"] ?? ""
  // A confirmed legacy adoption is a distinct preparation attempt; it must not
  // reuse the service created for the unconfirmed (degraded) inspection.
  return `${resolve(options.wopalHome)}::${identity}::${profiles}::${options.legacyAdoptionConfirmed ? "adopted" : "default"}::${options.usesElectronNode ?? !!process.versions.electron}::${pnpmDir}`
}

function publish(
  runtime: HostRuntime | undefined,
  event: CorePreparationEvent,
  observer?: (event: CorePreparationEvent) => void,
) {
  observer?.(event)
  if (runtime?.lastPublished?.runId === event.runId && runtime.lastPublished.sequence >= event.sequence) return
  if (runtime) runtime.lastPublished = { runId: event.runId, sequence: event.sequence }
  GlobalBus.emit("event", {
    directory: "global",
    payload: { type: "core.preparation", properties: event },
  })
}

function getRuntime(options: DshHostPreparationOptions): HostRuntime {
  const key = hostKey(options)
  const found = hosts.get(key)
  if (found) {
    found.options = options
    return found
  }
  const runtime: HostRuntime = {
    key,
    options,
    preparing: false,
    service: createDshPreparationService({
      wopalHome: options.wopalHome,
      logFile: options.runtimeLogFile,
      logLevel: options.logLevel,
      print: options.print,
      env: options.env,
      manifest: DEFAULT_DSH_RUNTIME_MANIFEST,
      closureVersion: DEFAULT_DSH_RUNTIME_MANIFEST.closureVersion,
      profiles: requestedProfiles(options),
      nodeOwner: { product: "ellamaka-cli", version: InstallationVersion, channel: InstallationChannel },
      usesElectronNode: options.usesElectronNode ?? !!process.versions.electron,
      pnpmDir: options.pnpmDir ?? process.env["ELLAMAKA_DSH_PNPM_DIR"],
      ...(options.legacyAdoptionConfirmed ? { legacyAdoptionConfirmed: true } : {}),
    }),
  }
  hosts.set(key, runtime)
  return runtime
}

export type DshHostPreparationResult = {
  status: DshHostPreparationStatus
  preparation?: CorePreparationResult
}

export async function prepareDshHost(options: DshHostPreparationOptions): Promise<DshHostPreparationResult> {
  const profiles = requestedProfiles(options)
  if (profiles.length === 0) {
    disabledRuntime = { closureVersion: DEFAULT_DSH_RUNTIME_MANIFEST.closureVersion }
    const event: CorePreparationEvent = {
      runId: randomUUID(),
      sequence: 1,
      target: { kind: "host" },
      step: "dsh",
      phase: "skipped",
      state: "READY",
      elapsedMs: 0,
      code: "DSH_DISABLED",
    }
    publish(undefined, event, options.onProgress)
    return { status: "disabled" }
  }
  disabledRuntime = undefined
  const runtime = getRuntime({ ...options, profiles })
  current = runtime
  runtime.preparing = true
  try {
    const preparation = await runtime.service.prepare(
      { target: { kind: "host" }, reason: "product-startup" },
      { onProgress: (event) => publish(runtime, event, options.onProgress) },
    )
    runtime.lastResult = preparation
    if (preparation.state !== "READY") {
      return { status: "degraded", preparation }
    }
    return { status: "prepared", preparation }
  } finally {
    runtime.preparing = false
  }
}

export type DshProfilePreparationResults = {
  web: DshHostPreparationResult
  tools: DshHostPreparationResult
}

/**
 * Prepare each requested profile independently while reusing the same closure
 * and Home. The first profile may materialise shared resources; the second
 * observes them as READY and only owns its profile-specific preparation.
 */
export async function prepareDshProfiles(options: DshHostPreparationOptions): Promise<DshProfilePreparationResults> {
  const profiles = requestedProfiles(options)
  if (profiles.length === 0) {
    await prepareDshHost({ ...options, profiles: [] })
    return { web: { status: "disabled" }, tools: { status: "disabled" } }
  }

  const web = profiles.includes("web")
    ? await prepareDshHost({ ...options, profiles: ["web"] })
    : { status: "disabled" as const }
  const tools = profiles.includes("ellamaka-tools")
    ? await prepareDshHost({ ...options, profiles: ["ellamaka-tools"] })
    : { status: "disabled" as const }
  return { web, tools }
}

export function writeCorePreparationProgress(event: CorePreparationEvent): void {
  const elapsed = `${(event.elapsedMs / 1000).toFixed(1)}s`
  const amount =
    event.current === undefined
      ? ""
      : event.total === undefined
        ? ` ${event.current}${event.unit ? ` ${event.unit}` : ""}`
        : ` ${event.current}/${event.total}${event.unit ? ` ${event.unit}` : ""}`
  const code = event.code ? ` ${event.code}` : ""
  const line = `core-preparation ${event.step} ${event.phase} ${elapsed}${amount}${code}`
  // TTY may update the current line; non-TTY/CI gets stable line events.
  if (process.stderr.isTTY) process.stderr.write(`\r${line}\x1b[K`)
  else process.stderr.write(`${line}\n`)
}

export async function getCorePreparationHealth(): Promise<{
  dshRuntime: DshRuntimeHealth
  preparation?: CorePreparationResult
}> {
  if (disabledRuntime) return { dshRuntime: disabledRuntime }
  const runtime = current
  if (!runtime) return { dshRuntime: { closureVersion: DEFAULT_DSH_RUNTIME_MANIFEST.closureVersion } }

  const preparation = runtime.preparing ? await runtime.service.inspect({ kind: "host" }) : runtime.lastResult
  const state = await readDshHomeState(runtime.options.wopalHome)
  const homeVersion = "closureVersion" in state ? state.closureVersion : undefined
  const reasonCode = preparation?.reason
  return {
    dshRuntime: {
      closureVersion: DEFAULT_DSH_RUNTIME_MANIFEST.closureVersion,
      ...(homeVersion === undefined ? {} : { homeVersion }),
      ...(reasonCode ? { reasonCode } : {}),
    },
    ...(preparation ? { preparation } : {}),
  }
}
