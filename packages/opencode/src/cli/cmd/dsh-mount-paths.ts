import { join } from "node:path"
import { toDshLogLevel, type DshLogLevel } from "@wopal/ellamaka-cordis/runtime"

/**
 * Filesystem facts for a DSH mount, kept pure so the serve/web assembly and its
 * tests agree on one layout.
 *
 * The DSH Home is the official-layout `<wopalHome>/dsh/home` (never a `~/.dsh`
 * fallback): B-class env-reading plugins (agent presets) must land inside the
 * managed Home. The runtime manager keeps one dedicated log file; every profile
 * derives its own `dsh-plugins-<profile>.log` inside the same directory, so the
 * two log families never interleave.
 */
export interface DshMountPaths {
  /** The DSH root (`<wopalHome>/dsh`). */
  readonly home: string
  /** The official-layout DSH Home that `DSH_HOME` points at. */
  readonly dshHome: string
  /** The plugin-log directory shared by every profile. */
  readonly logDir: string
  /** The dedicated DSH runtime-manager log file. */
  readonly runtimeLogFile: string
}

export function dshMountPaths(input: {
  wopalHome: string
  logDir: string
  runtimeLogFile?: string
}): DshMountPaths {
  const home = join(input.wopalHome, "dsh")
  return {
    home,
    dshHome: join(home, "home"),
    logDir: input.logDir,
    runtimeLogFile: input.runtimeLogFile ?? join(input.logDir, "dsh-runtime.log"),
  }
}

/**
 * The single host→dsh level mapping point.
 *
 * The host writes its effective level back to `ELLAMAKA_LOG_LEVEL`, so every
 * DSH consumer maps that one value here instead of re-deriving a level.
 */
export function dshMountLogLevel(env: Record<string, string | undefined>): DshLogLevel {
  return toDshLogLevel(env.ELLAMAKA_LOG_LEVEL)
}
