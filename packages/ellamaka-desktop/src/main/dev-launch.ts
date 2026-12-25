import { randomUUID } from "node:crypto"
import { lstatSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { basename, dirname, isAbsolute, join, resolve } from "node:path"
import { resolveNamedDevWopalHome } from "@wopal/ellamaka-core/wopal-home-env"
import { resolveUserDataPath } from "./user-data"

export type DevEnvironment = Record<string, string | undefined>

/**
 * The named development launch contract shared by Desktop Main and its
 * Sidecar: an unpackaged Desktop with `ELLAMAKA_DESKTOP_DEV=1`, `WOPAL_DEV=1`
 * and the `ELLAMAKA_DEV_USER_DATA` directory injected by the named environment
 * launcher. Other development launches and packaged apps must not consume the
 * named-launch-only environment overrides.
 */
export function isNamedDevLaunch(isPackaged: boolean, env: DevEnvironment): boolean {
  return (
    !isPackaged &&
    env.ELLAMAKA_DESKTOP_DEV === "1" &&
    env.WOPAL_DEV === "1" &&
    Boolean(env.ELLAMAKA_DEV_USER_DATA?.trim())
  )
}

/** The fixed Home of a named launch; it must be given explicitly and never falls back. */
export function requireNamedDevHome(env: DevEnvironment): string {
  const home = resolveNamedDevWopalHome(env, { installationLocal: true })
  if (home === undefined) throw new Error("Named Desktop development requires WOPAL_HOME")
  return home
}

function canonicalDirectory(value: string, label: string): string {
  if (!isAbsolute(value)) throw new Error(`${label} must be an absolute directory path`)
  const normalized = resolve(value)
  const info = lstatSync(normalized, { throwIfNoEntry: false })
  if (!info) throw new Error(`${label} directory does not exist: ${normalized}`)
  if (info.isSymbolicLink()) throw new Error(`${label} must not be a symbolic link: ${normalized}`)
  if (!info.isDirectory()) throw new Error(`${label} must be a directory: ${normalized}`)
  const real = realpathSync(normalized)
  if (real !== normalized) throw new Error(`${label} must be a canonical path: ${normalized}`)
  return real
}

/**
 * Desktop main/renderer log root. Named development launches keep Electron's
 * own per-run archives inside `<WOPAL_DEBUG_LOG_DIR>/electron`, separate from
 * Sidecar files written into `<WOPAL_DEBUG_LOG_DIR>` by the Core logger.
 * Legacy development launches (which may also set `WOPAL_DEBUG_LOG_DIR`) and
 * packaged apps keep the existing `<userData>/logs` location.
 */
export function resolveElectronLogRoot(input: { isPackaged: boolean; userData: string; env: DevEnvironment }): string {
  if (!isNamedDevLaunch(input.isPackaged, input.env)) return join(input.userData, "logs")
  const raw = input.env.WOPAL_DEBUG_LOG_DIR
  if (raw === undefined || raw.trim() === "") {
    throw new Error("Named Desktop development requires WOPAL_DEBUG_LOG_DIR")
  }
  const logDir = canonicalDirectory(raw.trim(), "WOPAL_DEBUG_LOG_DIR")
  const electronDir = join(logDir, "electron")
  const info = lstatSync(electronDir, { throwIfNoEntry: false })
  if (info) {
    if (info.isSymbolicLink())
      throw new Error(`WOPAL_DEBUG_LOG_DIR/electron must not be a symbolic link: ${electronDir}`)
    if (!info.isDirectory()) throw new Error(`WOPAL_DEBUG_LOG_DIR/electron must be a directory: ${electronDir}`)
    if (realpathSync(electronDir) !== electronDir) {
      throw new Error(`WOPAL_DEBUG_LOG_DIR/electron must be a canonical path: ${electronDir}`)
    }
  }
  return electronDir
}

/**
 * The named-launch-only readiness marker path. Absent outside a named launch,
 * so the legacy development entry and packaged apps never write one.
 */
export function resolveDevReadyFile(isPackaged: boolean, env: DevEnvironment): string | undefined {
  if (!isNamedDevLaunch(isPackaged, env)) return undefined
  const raw = env.ELLAMAKA_DEV_READY_FILE
  if (raw === undefined || raw.trim() === "") return undefined
  const target = resolve(raw.trim())
  if (!isAbsolute(raw.trim())) throw new Error("ELLAMAKA_DEV_READY_FILE must be an absolute path")
  const parent = canonicalDirectory(dirname(target), "ELLAMAKA_DEV_READY_FILE parent")
  const name = basename(target)
  if (name.length === 0 || name === "." || name === "..") {
    throw new Error("ELLAMAKA_DEV_READY_FILE must name a file")
  }
  const resolved = join(parent, name)
  if (lstatSync(resolved, { throwIfNoEntry: false })) {
    throw new Error(`ELLAMAKA_DEV_READY_FILE already exists: ${resolved}`)
  }
  return resolved
}

/**
 * The named-launch-only validated Electron userData directory. The directory
 * must already exist as a canonical, non-symlink directory created by the
 * environment launcher; Desktop never creates or redirects to an arbitrary
 * inherited path. `sessionData` follows the same isolated root.
 */
export function resolveDevUserData(isPackaged: boolean, env: DevEnvironment): string | undefined {
  if (!isNamedDevLaunch(isPackaged, env)) return undefined
  const raw = env.ELLAMAKA_DEV_USER_DATA
  if (raw === undefined || raw.trim() === "") {
    throw new Error("Named Desktop development requires ELLAMAKA_DEV_USER_DATA")
  }
  return canonicalDirectory(raw.trim(), "ELLAMAKA_DEV_USER_DATA")
}

/**
 * The named-launch-only validated target test space. The Sidecar's working
 * directory is the target Space rather than the source checkout or the user's
 * Home. The directory must be a canonical, non-symlink directory prepared by
 * the environment launcher; a named launch without it fails instead of
 * falling back.
 */
export function resolveDevSpace(isPackaged: boolean, env: DevEnvironment): string | undefined {
  if (!isNamedDevLaunch(isPackaged, env)) return undefined
  const raw = env.ELLAMAKA_DEV_SPACE
  if (raw === undefined || raw.trim() === "") {
    throw new Error("Named Desktop development requires ELLAMAKA_DEV_SPACE")
  }
  return canonicalDirectory(raw.trim(), "ELLAMAKA_DEV_SPACE")
}

export function resolveDesktopUserDataPaths(input: {
  isPackaged: boolean
  env: DevEnvironment
  appData: string
  channel: string
}): { userData: string; sessionData: string | null } {
  const devUserData = resolveDevUserData(input.isPackaged, input.env)
  if (devUserData) return { userData: devUserData, sessionData: devUserData }
  return {
    userData: resolveUserDataPath(input.isPackaged, input.appData, input.channel),
    sessionData: null,
  }
}

export type DesktopLaunchConfiguration = {
  userData: string
  sessionData: string | null
  home?: string
  readyFile?: string
  electronLogRoot: string
  space?: string
  named: boolean
}

/**
 * Resolve every path a Desktop launch depends on before Electron ready, the
 * single-instance lock, logging initialization, storage, or window creation.
 * A named development launch has no partial fallback: any invalid launcher
 * value fails the whole launch instead of silently selecting the real user
 * account's data, logs, or Space.
 */
export function resolveDesktopLaunchConfiguration(input: {
  isPackaged: boolean
  env: DevEnvironment
  appData: string
  channel: string
}): DesktopLaunchConfiguration {
  const named = isNamedDevLaunch(input.isPackaged, input.env)
  if (!named && !input.isPackaged && input.env.WOPAL_DEV === "1" && input.env.WOPAL_HOME?.trim()) {
    resolveNamedDevWopalHome(input.env, { installationLocal: true })
  }
  const rawHome = named ? requireNamedDevHome(input.env) : undefined
  const home = rawHome === undefined ? undefined : canonicalDirectory(rawHome, "WOPAL_HOME")
  const paths = resolveDesktopUserDataPaths(input)
  const readyFile = resolveDevReadyFile(input.isPackaged, input.env)
  const electronLogRoot = resolveElectronLogRoot({
    isPackaged: input.isPackaged,
    userData: paths.userData,
    env: input.env,
  })
  const space = resolveDevSpace(input.isPackaged, input.env)
  return {
    ...paths,
    electronLogRoot,
    named,
    ...(home === undefined ? {} : { home }),
    ...(readyFile === undefined ? {} : { readyFile }),
    ...(space === undefined ? {} : { space }),
  }
}

export type DevReadyPayload = {
  version: 1
  pid: number
  appPath: string
  userData: string
  appVersion: string
  appBuild: string | null
  rendererUrl: string | null
  sidecar: { status: "ready"; port: number; url: string | null }
  cdpPort: number | null
  window: { shown: true }
  writtenAt: string
}

/**
 * Publish the readiness marker atomically: the marker only exists after both
 * the observed Main window and a healthy Sidecar have reported readiness.
 * The payload contains addresses and ownership facts, never credentials.
 */
export function publishDevReadyMarker(path: string, payload: DevReadyPayload): void {
  const directory = canonicalDirectory(dirname(path), "Readiness marker directory")
  const target = join(directory, basename(path))
  if (lstatSync(target, { throwIfNoEntry: false })) {
    throw new Error(`Readiness marker already exists: ${target}`)
  }
  const partial = join(directory, `.${basename(path)}.${randomUUID()}.partial`)
  try {
    writeFileSync(partial, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600, flag: "wx" })
    renameSync(partial, target)
  } finally {
    rmSync(partial, { force: true })
  }
}

export type DevReadiness = {
  windowShown(): void
  sidecarReady(input: { url?: string }): void
  cleanup(): void
}

export function createDevReadiness(input: {
  readyFile?: string
  appPath: string
  userData: string
  appVersion: string
  appBuild?: string
  rendererUrl?: string
  sidecarPort: number
  cdpPort?: number
  onError?: (error: unknown) => void
  now?: () => Date
  pid?: number
}): DevReadiness {
  const readyFile = input.readyFile
  let shown = false
  let sidecarUrl: string | null | undefined
  let published = false
  const now = input.now ?? (() => new Date())
  const pid = input.pid ?? process.pid

  const publishIfReady = () => {
    if (!readyFile || published || !shown || sidecarUrl === undefined) return
    published = true
    try {
      publishDevReadyMarker(readyFile, {
        version: 1,
        pid,
        appPath: input.appPath,
        userData: input.userData,
        appVersion: input.appVersion,
        appBuild: input.appBuild ?? null,
        rendererUrl: input.rendererUrl ?? null,
        sidecar: { status: "ready", port: input.sidecarPort, url: sidecarUrl },
        cdpPort: input.cdpPort ?? null,
        window: { shown: true },
        writtenAt: now().toISOString(),
      })
    } catch (error) {
      published = false
      input.onError?.(error)
    }
  }

  return {
    windowShown() {
      shown = true
      publishIfReady()
    },
    sidecarReady({ url }) {
      sidecarUrl = url ?? null
      publishIfReady()
    },
    cleanup() {
      if (!readyFile || !published) return
      rmSync(readyFile, { force: true })
      published = false
    },
  }
}
