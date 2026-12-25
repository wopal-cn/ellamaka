import { dirname, join } from "node:path"
import { resolveDevRendererServer } from "./renderer-port"

export type DevEnvironment = Record<string, string | undefined>

export type DevRendererServer = { host: "127.0.0.1"; port: number; strictPort: true }

export type DesktopDevBuildEnvironment = {
  named: boolean
  outputDir?: string
  sidecarDist: string
  envDir?: string
  rendererCacheDir?: string
  rendererServer?: DevRendererServer
}

export const DEFAULT_SIDECAR_DIST = "../opencode/dist/node"

/**
 * Resolve the electron-vite build/dev inputs from one process environment.
 *
 * Only a named development launch (`ELLAMAKA_DESKTOP_DEV=1`, `WOPAL_DEV=1`,
 * `ELLAMAKA_DEV_USER_DATA`) consumes the launcher-provided output
 * directory, separate sidecar artifact directory, renderer cache/env directory
 * (derived from the output directory) and renderer port. Other development entries and packaged builds ignore
 * those variables and keep electron-vite's default build behavior.
 */
export function resolveDesktopDevBuildEnvironment(env: DevEnvironment = process.env): DesktopDevBuildEnvironment {
  const named = env.ELLAMAKA_DESKTOP_DEV === "1" && env.WOPAL_DEV === "1" && Boolean(env.ELLAMAKA_DEV_USER_DATA?.trim())
  const outputDir = named ? env.ELLAMAKA_DEV_OUTPUT_DIR : undefined
  const sidecarDist = (named ? env.ELLAMAKA_DEV_SIDECAR_DIST : undefined) || DEFAULT_SIDECAR_DIST
  // Per-launch staging directory next to the output: it holds no .env files, and
  // keeps the renderer cache out of the user's real HOME.
  const envDir = outputDir ? dirname(outputDir) : undefined
  const rendererServer = resolveDevRendererServer(env, named)
  return {
    named,
    ...(outputDir ? { outputDir } : {}),
    sidecarDist,
    ...(envDir ? { envDir, rendererCacheDir: join(envDir, "renderer-cache") } : {}),
    ...(rendererServer ? { rendererServer } : {}),
  }
}
