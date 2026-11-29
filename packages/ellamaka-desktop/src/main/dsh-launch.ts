import { homedir } from "node:os"
import { join } from "node:path"

/**
 * The DSH resource paths a sidecar launch resolves. Kept pure (explicit command,
 * env and home directory) so the fallback chain is directly assertable instead
 * of inferred from the sidecar's source text.
 *
 * Precedence: the start command's explicit values, then the sidecar environment
 * (a custom `WOPAL_HOME` must stay authoritative for packaged users), then the
 * default `~/.wopal` product root.
 */
export type DshLaunchCommand = {
  wopalHome?: string
  pluginLogDir?: string
  runtimeLogFile?: string
}

export type DshLaunchPaths = {
  wopalHome: string
  logDir: string
  runtimeLogFile: string
  home: string
}

export function resolveDshLaunchPaths(
  command: DshLaunchCommand,
  env: Record<string, string | undefined> = process.env,
  homeDir: string = homedir(),
): DshLaunchPaths {
  const wopalHome = command.wopalHome ?? env.WOPAL_HOME ?? join(homeDir, ".wopal")
  const logDir = command.pluginLogDir ?? join(wopalHome, "logs")
  const runtimeLogFile = command.runtimeLogFile ?? join(wopalHome, "logs", "dsh-runtime.log")
  return { wopalHome, logDir, runtimeLogFile, home: join(wopalHome, "dsh") }
}
