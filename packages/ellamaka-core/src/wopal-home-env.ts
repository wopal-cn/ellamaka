import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir, userInfo } from "node:os"
import { basename, isAbsolute, join, resolve } from "node:path"
import { InstallationLocal } from "./installation/version"

const BLOCK_START = "# >>> wopal home >>>"
const BLOCK_END = "# <<< wopal home <<<"

export interface PersistWopalHomeEnvDeps {
  homeDir?: () => string
  platform?: NodeJS.Platform
}

export interface WopalHomeLockOptions {
  completed?: boolean
  /** Whether this build is a source/local Runtime that locks an explicit development Home. */
  installationLocal?: boolean
}

/**
 * Inherited `OPENCODE_*` variables that redirect database, config, auth, or
 * test roots outside an isolated development Home.
 */
export const NAMED_DEV_ISOLATION_ENV_KEYS = [
  "OPENCODE_DB",
  "OPENCODE_CONFIG",
  "OPENCODE_CONFIG_CONTENT",
  "OPENCODE_CONFIG_DIR",
  "OPENCODE_AUTH_CONTENT",
  "OPENCODE_TEST_HOME",
  "OPENCODE_TEST_MANAGED_CONFIG_DIR",
] as const

const NAMED_DEV_ISOLATION_ENV_KEY_SET: ReadonlySet<string> = new Set(NAMED_DEV_ISOLATION_ENV_KEYS)

export function stripNamedDevIsolationEnv<T extends Record<string, string | undefined>>(env: T): T {
  const next: Record<string, string | undefined> = {}
  for (const [key, value] of Object.entries(env)) {
    if (!NAMED_DEV_ISOLATION_ENV_KEY_SET.has(key)) next[key] = value
  }
  return next as T
}

function canonicalAbsolute(value: string): boolean {
  return isAbsolute(value) && resolve(value) === value
}

/**
 * Whether the development fixed-Home contract is active: a source/local
 * Runtime started with `WOPAL_DEV=1` and an explicit `WOPAL_HOME`. Packaged
 * channels never consume it, and a development launch without an explicit
 * Home keeps its selectable-Home behavior.
 */
export function isNamedDevHomeLocked(
  env: NodeJS.ProcessEnv = process.env,
  options: WopalHomeLockOptions = {},
): boolean {
  if (!(options.installationLocal ?? InstallationLocal)) return false
  return env.WOPAL_DEV === "1" && Boolean(env.WOPAL_HOME?.trim())
}

/**
 * Validate the explicitly supplied Home for the development fixed-Home contract.
 * Returns `undefined` when the contract is not active. A missing or non-canonical
 * absolute Home fails instead of falling back to the real user Home.
 */
export function resolveNamedDevWopalHome(
  env: NodeJS.ProcessEnv = process.env,
  options: WopalHomeLockOptions = {},
): string | undefined {
  if (!isNamedDevHomeLocked(env, options)) return undefined
  const home = env.WOPAL_HOME?.trim()
  if (!home || !canonicalAbsolute(home)) {
    throw new Error("WOPAL_DEV=1 requires WOPAL_HOME to be an absolute canonical directory path")
  }
  return home
}

/**
 * Whether `WOPAL_HOME` should be treated as locked immediately at Host startup.
 *
 * Normal mode locks any explicit `WOPAL_HOME`. A source/local Runtime in
 * development mode (`WOPAL_DEV=1`) locks the validated explicit Home
 * immediately, independently of Setup completion. Other development launches
 * lock it once onboarding is completed, keeping an uncompleted or absent
 * launch Home selectable on the first onboarding step.
 */
export function isWopalHomeLockedAtStartup(
  env: NodeJS.ProcessEnv = process.env,
  options: WopalHomeLockOptions = {},
): boolean {
  if (isNamedDevHomeLocked(env, options)) return resolveNamedDevWopalHome(env, options) !== undefined
  if (!env.WOPAL_HOME?.trim()) return false
  if (env.WOPAL_DEV === "1") return options.completed === true
  return true
}

/**
 * Pin the fixed-Home contract on a child-process environment so plugin
 * `shell.env` output, per-child environment overrides or shell policy cannot
 * redirect the Agent's child processes away from the fixed Home. Returns the
 * input unchanged outside the active named contract.
 */
export function protectNamedDevChildEnv<T extends Record<string, string | undefined>>(
  env: T,
  options: WopalHomeLockOptions & { source?: NodeJS.ProcessEnv } = {},
): T {
  const source = options.source ?? process.env
  const home = resolveNamedDevWopalHome(source, options)
  if (!home) return env
  const protectedKeys = [
    "HOME",
    "ZDOTDIR",
    "TMPDIR",
    "XDG_CONFIG_HOME",
    "XDG_CACHE_HOME",
    "XDG_DATA_HOME",
    "XDG_STATE_HOME",
  ] as const
  const next: Record<string, string | undefined> = { ...env }
  for (const key of protectedKeys) {
    if (source[key] === undefined) delete next[key]
    else next[key] = source[key]
  }
  // Non-interactive Bash and POSIX shells can read these even without login flags.
  for (const key of ["BASH_ENV", "ENV"]) delete next[key]
  next.WOPAL_HOME = home
  next.DSH_HOME = join(home, "dsh", "home")
  next.WOPAL_DEV = "1"
  return next as T
}

function getUserShell() {
  try {
    const login = userInfo().shell
    return process.env.SHELL || (login && login !== "unknown" ? login : undefined) || "/bin/sh"
  } catch {
    return process.env.SHELL || "/bin/sh"
  }
}

function wopalHomeForProfile(wopalHome: string): string {
  const defaultHome = join(homedir(), ".wopal")
  return wopalHome === defaultHome ? "${HOME}/.wopal" : wopalHome
}

function renderWopalBlock(shellName: string, wopalHome: string): string {
  const profileHome = wopalHomeForProfile(wopalHome)
  const varRef = "${WOPAL_HOME}"
  const lines = [BLOCK_START]
  if (shellName === "fish") {
    lines.push(`set -gx WOPAL_HOME "${profileHome}"`)
    lines.push(`fish_add_path "${varRef}/bin"`)
  } else {
    lines.push(`export WOPAL_HOME="${profileHome}"`)
    lines.push(`export PATH="${varRef}/bin:$PATH"`)
  }
  lines.push(BLOCK_END)
  return lines.join("\n")
}

function ensureShellBlock(profilePath: string, shellName: string, wopalHome: string): void {
  const block = renderWopalBlock(shellName, wopalHome)
  const escapedStart = BLOCK_START.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const escapedEnd = BLOCK_END.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const blockRegex = new RegExp(`${escapedStart}[\\s\\S]*?${escapedEnd}`)
  let content = existsSync(profilePath) ? readFileSync(profilePath, "utf-8") : ""

  content = content.replace(/\n?# WopalSpace Environment\nexport WOPAL_HOME=.*\n?/g, "")
  content = content.replace(/\n?# WopalSpace Environment\nset -gx WOPAL_HOME .*\n?/g, "")
  content = blockRegex.test(content)
    ? content.replace(blockRegex, block)
    : content.replace(/\n+$/, "").length === 0
      ? block
      : `${content.replace(/\n+$/, "")}\n\n${block}`

  writeFileSync(profilePath, content.endsWith("\n") ? content : `${content}\n`, "utf-8")
}

/**
 * Persist the product-level WOPAL_HOME contract for the current user.
 * `WOPAL_DEV=1` is deliberately process-only and never edits user profiles.
 */
export function persistWopalHomeEnv(
  wopalHome: string,
  deps: PersistWopalHomeEnvDeps = {},
): { success: boolean; message?: string } {
  if (process.env.WOPAL_DEV === "1") {
    process.env.WOPAL_HOME = wopalHome
    return { success: true, message: "Skipped shell profile update (dev mode)." }
  }

  if ((deps.platform ?? process.platform) === "win32") {
    const psScript = `[Environment]::SetEnvironmentVariable('WOPAL_HOME', '${wopalHome.replace(/'/g, "''")}', 'User')`
    const result = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", psScript], {
      windowsHide: true,
    })
    if (result.error || result.status !== 0) {
      const message =
        result.error?.message || result.stderr?.toString() || `PowerShell exited with code ${result.status}`
      return { success: false, message: `Failed to set Windows environment variable: ${message}` }
    }
    process.env.WOPAL_HOME = wopalHome
    return { success: true, message: "Windows WOPAL_HOME user environment variable set." }
  }

  const shellName = basename(getUserShell()).toLowerCase()
  const home = (deps.homeDir ?? homedir)()
  const profiles =
    shellName === "zsh"
      ? [join(home, ".zshrc")]
      : shellName === "bash"
        ? [join(home, ".bashrc"), ...(existsSync(join(home, ".bash_profile")) ? [join(home, ".bash_profile")] : [])]
        : shellName === "fish"
          ? [join(home, ".config", "fish", "config.fish")]
          : [join(home, ".profile")]

  try {
    for (const profilePath of profiles) {
      mkdirSync(join(profilePath, ".."), { recursive: true })
      ensureShellBlock(profilePath, shellName, wopalHome)
    }
    process.env.WOPAL_HOME = wopalHome
    return { success: true, message: `Updated shell profile(s) for ${shellName}.` }
  } catch (error) {
    return { success: false, message: error instanceof Error ? error.message : String(error) }
  }
}
