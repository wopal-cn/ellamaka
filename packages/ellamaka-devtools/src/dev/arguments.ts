import { services, validName, type Service } from "./environment"

export type LaunchOptions = {
  debug: boolean
  cdpDebug: boolean
  backendOnly?: boolean
  withDoc?: boolean
  attach?: boolean
  noRebuild?: boolean
  cwd?: string
}
export type HelpTopic = "init" | "web" | "desktop" | "tui" | "restart" | "stop" | "status" | "logs" | "ontology" | "env"
export type Command =
  | { command: "help"; topic?: HelpTopic }
  | { command: "list" }
  | { command: "status"; name: string | undefined; json: boolean }
  | { command: "init" | "logs" | "remove"; name: string }
  | { command: "start"; name: string; service: Service; worktree?: string; options: LaunchOptions; json: boolean }
  | { command: "stop"; name: string; service: Service | "all"; cleanLogs: boolean }
  | { command: "restart"; name: string; worktree?: string }
  | { command: "switch"; name: string; branch: string }

function isService(value: string | undefined): value is Service {
  return services.some((service) => service === value)
}

function environmentName(value: string) {
  if (!validName(value)) throw new Error(`Invalid environment name: ${JSON.stringify(value)}`)
  return value
}

const helpTopics = new Set<HelpTopic>([
  "init",
  "web",
  "desktop",
  "tui",
  "restart",
  "stop",
  "status",
  "logs",
  "ontology",
  "env",
])

function isHelpFlag(value: string | undefined) {
  return value === "-h" || value === "--help"
}

function asHelpTopic(value: string | undefined): HelpTopic | undefined {
  return value && helpTopics.has(value as HelpTopic) ? (value as HelpTopic) : undefined
}

function isKnownSubcommandHelp(command: string | undefined, args: readonly string[]): HelpTopic | undefined {
  const topic = asHelpTopic(command)
  if (!topic) return undefined
  if (args.length === 1 && isHelpFlag(args[0])) return topic
  if (args.length === 2 && isHelpFlag(args[1])) {
    const validSub =
      (command === "stop" && (args[0] === "all" || isService(args[0]))) ||
      (command === "restart" && args[0] === "web") ||
      (command === "env" && (args[0] === "list" || args[0] === "remove")) ||
      (command === "ontology" && args[0] === "switch")
    if (validSub) return topic
  }
  return undefined
}

export function parseCommand(input: readonly string[]): Command {
  const args = [...input]
  let name: string | undefined
  let worktree: string | undefined
  while (args[0] === "--env" || args[0] === "--worktree") {
    const key = args.shift()
    const value = args.shift()
    if (!value || value.startsWith("--")) throw new Error(`${key} requires a value`)
    if (key === "--env" && name === undefined) name = environmentName(value)
    else if (key === "--worktree" && worktree === undefined) worktree = value
    else throw new Error(`${key} can only be specified once`)
  }
  const command = args.shift()
  const selected = name ?? "dev"
  const helpTopic = isKnownSubcommandHelp(command, args)
  if (helpTopic) return { command: "help", topic: helpTopic }
  if (command === "help" && name === undefined && worktree === undefined && args.length === 1) {
    const topic = asHelpTopic(args[0])
    if (topic) return { command: "help", topic }
  }
  if (isService(command)) {
    const flags = new Set<string>()
    let cwd: string | undefined
    const allowed = new Set<string>(["--debug"])
    if (command === "web" || command === "desktop") {
      allowed.add("--cdp-debug")
      allowed.add("--json")
    }
    if (command === "web") {
      allowed.add("--backend-only")
      allowed.add("--with-doc")
    }
    if (command === "desktop") {
      allowed.add("--no-rebuild")
    }
    if (command === "tui") {
      allowed.add("--attach")
      allowed.add("-a")
    }
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]
      if (command === "tui" && arg === "--cwd") {
        const value = args[++i]
        if (!value || value.startsWith("--")) throw new Error("--cwd requires a value")
        if (cwd !== undefined) throw new Error("--cwd can only be specified once")
        cwd = value
        continue
      }
      if (!allowed.has(arg) || flags.has(arg)) throw new Error(`Invalid ${command} launch options`)
      flags.add(arg)
    }
    if (command === "web" && flags.has("--backend-only") && flags.has("--cdp-debug")) {
      throw new Error("--backend-only cannot be combined with --cdp-debug")
    }
    if (flags.has("--attach") && flags.has("-a")) {
      throw new Error("Invalid tui launch options")
    }
    const options: LaunchOptions = { debug: flags.has("--debug"), cdpDebug: flags.has("--cdp-debug") }
    if (flags.has("--backend-only")) options.backendOnly = true
    if (flags.has("--with-doc")) options.withDoc = true
    if (flags.has("--attach") || flags.has("-a")) options.attach = true
    if (flags.has("--no-rebuild")) options.noRebuild = true
    if (cwd !== undefined) options.cwd = cwd
    return { command: "start", name: selected, service: command, worktree, options, json: flags.has("--json") }
  }
  if (command === "restart" && args.length === 1 && args[0] === "web") return { command, name: selected, worktree }
  if (worktree !== undefined) throw new Error("--worktree is only supported for launches and restart web")
  if (command === "stop") {
    const target = args[0]
    const service = target === "all" || isService(target) ? (args.shift() as Service | "all") : "all"
    const cleanLogs = args.length === 1 && args[0] === "--clean-logs"
    if (args.length && !cleanLogs) throw new Error("Expected stop [web|desktop|tui|all] [--clean-logs]")
    return { command, name: selected, service, cleanLogs }
  }
  if (command === "env") {
    if (name !== undefined) throw new Error("env commands do not accept --env")
    if (args.length === 1 && args[0] === "list") return { command: "list" }
    if (args.length === 3 && args[0] === "remove" && args[2] === "--confirm")
      return { command: "remove", name: environmentName(args[1]) }
    throw new Error("Expected env list or env remove <name> --confirm")
  }
  if (command === "ontology" && args.length === 2 && args[0] === "switch" && args[1] && !args[1].startsWith("-")) {
    return { command: "switch", name: selected, branch: args[1] }
  }
  if (command === "status" && (args.length === 0 || (args.length === 1 && args[0] === "--json"))) {
    return { command, name, json: args[0] === "--json" }
  }
  if (!args.length) {
    if ((command === undefined || command === "help" || command === "--help" || command === "-h") && name === undefined)
      return { command: "help" }
    if (command === "init" || command === "logs") return { command, name: selected }
  }
  throw new Error(`Unsupported command or options: ${JSON.stringify(command)}`)
}

export const usage = `Usage: scripts/dev.sh [--env <name>] [--worktree <path>] <command> [options]

Global options (must appear before <command>):
  --env <name>                       Target named environment (default: dev)
  --worktree <path>                  Source checkout for web, desktop, tui, or restart web

Commands:
  init                               Prepare the selected environment without starting services
  web [--debug] [--backend-only] [--with-doc] [--cdp-debug] [--json]
                                     Start backend + Workbench frontend + watcher in background
                                     Ports (auto-bump): backend 4096, frontend 3000, doc 4100, cdp 9222
  desktop [--debug] [--no-rebuild] [--cdp-debug] [--json]
                                     Build Sidecar and start Electron Desktop in background
                                     Ports (auto-bump): sidecar 4097, renderer 5173, cdp 9222
  tui [--debug] [--attach|-a] [--cwd <dir>]
                                     Start interactive TUI in foreground (default cwd: test space/)
                                     --attach connects to this environment's Web backend (starts it if stopped)
  restart web                        Restart Web with its original options and checkout
  stop [web|desktop|tui|all] [--clean-logs]
                                     Stop services in the selected environment (default: all)
  status [--json]                    Inspect all environments, or only --env <name>
  logs                               Show the selected environment's log paths
  ontology switch <branch>           Temporarily assemble a committed local ontology branch
  env list                           List environment names
  env remove <name> --confirm        Delete a confirmed stopped environment
  help [command] | -h | --help       Show general or per-command help (also <command> -h)

Remaining legacy-only modes (unisolated real Home, custom --port/--app-port, restart backend/frontend/doc, stop --everywhere, tui -ns) stay in scripts/dev-legacy.sh.
Examples:
  scripts/dev.sh --env qa init
  scripts/dev.sh --env qa --worktree ../candidate web --cdp-debug
  scripts/dev.sh tui -h
  scripts/dev.sh --env qa status
  scripts/dev.sh --env qa ontology switch space/dev-space
  scripts/dev.sh --env qa stop all
  scripts/dev.sh env remove qa --confirm`

const commandHelp: Record<HelpTopic, string> = {
  init: `Usage: scripts/dev.sh [--env <name>] init

Prepare the selected isolated environment without starting any service:
  - creates wopal-home/, space/, desktop/, logs/, and runtime/
  - clones the local ontology source and assembles space/dev-space
  - copies the persisted Gateway dev address into wopal-home/config/settings.jsonc
Safe to re-run: keeps existing settings, sessions, and ontology branch.`,
  web: `Usage: scripts/dev.sh [--env <name>] [--worktree <path>] web [options]

Start the Web backend, Workbench frontend (HMR), and backend source watcher in background.
Auto-initializes the target environment on first launch.

Options:
  --debug        Enable DEBUG backend logs and wopal-plugins-debug.log
  --backend-only Start only the backend server and watcher (skip Workbench; incompatible with --cdp-debug)
  --with-doc     Also start the Scalar API reference (default port 4100, auto-increment)
  --cdp-debug    Launch Chrome/Chromium with CDP pointing at Workbench
  --json         Print JSON launch result instead of readable summary
  -h, --help     Show this help

Default ports (auto-increment on conflict):
  backend 4096, frontend 3000, doc 4100 (with --with-doc), cdp 9222 (with --cdp-debug)`,
  desktop: `Usage: scripts/dev.sh [--env <name>] [--worktree <path>] desktop [options]

Build/verify Sidecar from the selected worktree and start Electron Desktop in background
with isolated userData and sessionData under the target environment.
Auto-initializes the target environment on first launch.

Options:
  --debug        Set ELLAMAKA_LOG_LEVEL=DEBUG and write wopal-plugins-debug.log
  --no-rebuild   Reuse existing Sidecar/icons build in the selected worktree (faster)
  --cdp-debug    Enable Electron DevTools Protocol (CDP)
  --json         Print JSON launch result instead of readable summary
  -h, --help     Show this help

Default ports (auto-increment on conflict):
  sidecar 4097, renderer 5173, cdp 9222 (when --cdp-debug is set)

Notes:
  - By default, Sidecar, managed pnpm, and icons are rebuilt from the selected worktree
    on every launch (pass --no-rebuild to reuse an existing build).
  - Closing the window on macOS may leave Desktop/Sidecar running; run
    scripts/dev.sh [--env <name>] stop desktop to exit cleanly.`,
  tui: `Usage: scripts/dev.sh [--env <name>] [--worktree <path>] tui [options]

Start the interactive TUI in foreground (default cwd: the environment's test space/),
preserving the TUI exit code. Auto-initializes the target environment on first launch.

Options:
  --debug        Enable DEBUG logs and write wopal-plugins-debug.log
  -a, --attach   Attach to this environment's Web backend (starting Web first if stopped)
  --cwd <dir>    Working directory for TUI (relative to caller cwd; default: test space/)
  -h, --help     Show this help

Modes / restrictions:
  - Foreground interactive mode; default runs an in-process backend (no network listeners)
  - --cdp-debug and --json are not supported
  - Legacy -ns (--disable-wopalspace): scripts/dev-legacy.sh tui`,
  restart: `Usage: scripts/dev.sh [--env <name>] [--worktree <path>] restart web

Stop and relaunch Web in the selected environment using its original checkout and options.
Only web is supported (Desktop and TUI must be stopped and started again).
Switching --worktree requires stopping all services in the environment first.`,
  stop: `Usage: scripts/dev.sh [--env <name>] stop [web|desktop|tui|all] [--clean-logs]

Stop the specified service (default: all) in the selected environment without deleting
persistent Home, Space, or Desktop data.

Options:
  --clean-logs   Remove only the stopped service's private logs/<service>/ directory
                 (preserves shared DSH logs in wopal-home/logs/ and all user data)
  -h, --help     Show this help`,
  status: `Usage: scripts/dev.sh [--env <name>] status [--json]

Read-only inspection of all Ellamaka named environments, or only --env <name>.
Does not create, initialize, start, or stop anything.

Options:
  --json         Output structured JSON instead of readable text
  -h, --help     Show this help`,
  logs: `Usage: scripts/dev.sh [--env <name>] logs

Print the selected environment's private service log directories and shared DSH log path.`,
  ontology: `Usage: scripts/dev.sh [--env <name>] ontology switch <branch>

Check out a committed local ontology branch in the target environment's sparse test space
and align managed plugins. Requires all services in the environment to be stopped and no
uncommitted edits. Switch back to space/dev-space to restore normal development.`,
  env: `Usage: scripts/dev.sh env <list | remove <name> --confirm>

Manage named environments (does not accept --env):
  env list                      List existing environment names
  env remove <name> --confirm   Delete a confirmed stopped environment and all its data`,
}

export function helpText(topic?: HelpTopic) {
  return topic ? commandHelp[topic] : usage
}
