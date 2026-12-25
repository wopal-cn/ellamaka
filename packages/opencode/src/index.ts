import "@wopal/ellamaka-cordis/runtime/preload"
import "./core/embedded-pnpm"
import yargs from "yargs"
import { hideBin } from "yargs/helpers"
import { RunCommand } from "./cli/cmd/run"
import { dshToolsOverrideForCommand } from "./cli/cmd/run/native-boundary"
import { GenerateCommand } from "./cli/cmd/generate"
import * as Log from "@wopal/ellamaka-core/util/log"
import { ConsoleCommand } from "./cli/cmd/account"
import { ProvidersCommand } from "./cli/cmd/providers"
import { AgentCommand } from "./cli/cmd/agent"
import { UpgradeCommand } from "./cli/cmd/upgrade"
import { UninstallCommand } from "./cli/cmd/uninstall"
import { ModelsCommand } from "./cli/cmd/models"
import { UI } from "./cli/ui"
import { Installation } from "./installation"
import { InstallationVersion } from "@wopal/ellamaka-core/installation/version"
import { NamedError } from "@wopal/ellamaka-core/util/error"
import { FormatError } from "./cli/error"
import { ServeCommand } from "./cli/cmd/serve"
import { DebugCommand } from "./cli/cmd/debug"
import { StatsCommand } from "./cli/cmd/stats"
import { McpCommand } from "./cli/cmd/mcp"
import { GithubCommand } from "./cli/cmd/github"
import { ExportCommand } from "./cli/cmd/export"
import { ImportCommand } from "./cli/cmd/import"
import { AttachCommand } from "./cli/cmd/tui/attach"
import { TuiThreadCommand } from "./cli/cmd/tui/thread"
import { AcpCommand } from "./cli/cmd/acp"
import { EOL } from "os"
import { WebCommand } from "./cli/cmd/web"
import { PrCommand } from "./cli/cmd/pr"
import { BINARY_NAME } from "@wopal/ellamaka-brand/branding"
import { SessionCommand } from "./cli/cmd/session"
import { DbCommand } from "./cli/cmd/db"
import { Global } from "@wopal/ellamaka-core/global"
import { isWopalHomeLockedAtStartup, resolveNamedDevWopalHome } from "@wopal/ellamaka-core/wopal-home-env"
import { detectWopalSpace } from "@wopal/ellamaka-brand/detect"
import { errorMessage } from "./util/error"
import { PluginCommand } from "./cli/cmd/plug"
import { DshPluginCommand } from "./cli/cmd/dsh-plugin"
import { DshMigrationCommand } from "./cli/cmd/dsh-migration"
import { runDshOfficialIfRequested } from "./cli/cmd/dsh-official"
import { DshWebChildCommand } from "./cli/cmd/dsh-web-child-command"
import { DshDumpConfigCommand, runDshDump } from "./cli/cmd/dsh-dump-config"
import { dshDumpResolve, dshRootFlagsBeforePlugin, DSH_HELP_EXAMPLES } from "./cli/cmd/dsh-cli"
import { resolveLogLevel, resolveTrace } from "./cli/log-level"
import { Effect } from "effect"
import { Heap } from "./cli/heap"
import { ensureProcessMetadata } from "@wopal/ellamaka-core/util/opencode-process"
import { isRecord } from "@/util/record"
import { readSetupState } from "@wopal/wopalspace"
import { ensureRuntimeStorage, useBootstrapDatabase } from "@/storage/runtime-bootstrap"

ensureProcessMetadata("main")

process.on("unhandledRejection", (e) => {
  Log.Default.error("rejection", {
    e: errorMessage(e),
  })
})

process.on("uncaughtException", (e) => {
  Log.Default.error("exception", {
    e: errorMessage(e),
  })
})

const args = hideBin(process.argv)

function show(out: string) {
  const text = out.trimStart()
  if (!text.startsWith(BINARY_NAME + " ")) {
    process.stderr.write(UI.logo() + EOL + EOL)
    process.stderr.write(text)
    return
  }
  process.stderr.write(out)
}

// Server commands host multiple instances per-request; their space config is
// resolved per-instance in config.ts (tryLoadWopalSpaceConfig). Setting a
// process-wide WOPAL_SPACE flag from launch cwd here would be wrong for them —
// one server can host both space and General instances at the same time.
const SERVER_COMMANDS = new Set(["serve", "web"])

const cli = yargs(args)
  .parserConfiguration({ "populate--": true })
  .scriptName(BINARY_NAME)
  .wrap(100)
  .help("help", "show help")
  .alias("help", "h")
  .version("version", "show version number", InstallationVersion)
  .alias("version", "v")
  .option("print-logs", {
    describe: "print logs to stderr",
    type: "boolean",
  })
  .option("log-level", {
    describe: "log level",
    type: "string",
    choices: ["TRACE", "DEBUG", "INFO", "WARN", "ERROR"],
  })
  .option("trace", {
    describe: "trace categories (comma-separated, e.g. session,llm); run `--trace` alone to list them",
    type: "string",
  })
  .option("pure", {
    describe: "run without external plugins",
    type: "boolean",
  })
  .option("disable-wopalspace", {
    describe: "disable WopalSpace mode (use native opencode behavior)",
    type: "boolean",
  })
  .middleware(async (opts) => {
    // Always clear any inherited WOPAL_SPACE / WOPAL_SPACE_ROOT from user env
    delete process.env.WOPAL_SPACE
    delete process.env.WOPAL_SPACE_ROOT

    if (opts.pure) {
      process.env.OPENCODE_PURE = "1"
    }

    const command = typeof opts._?.[0] === "string" ? opts._[0] : ""
    // `run` is permanently native, even if the Space requests the sandbox.
    const dshToolsOverride = dshToolsOverrideForCommand(command)
    if (dshToolsOverride !== undefined) process.env.ELLAMAKA_DSH_TOOLS = dshToolsOverride
    // Contract generation and native plugin-management children are pure/tooling
    // paths. They do not initialize the runtime Home.
    if (command === "generate" || command === "dsh") return

    // The named development fixed-Home contract must never fall back to the
    // real user Home: reject a missing or non-canonical launch Home here,
    // before any Runtime or product path uses the import-time default.
    resolveNamedDevWopalHome(process.env)

    const serverCommand = SERVER_COMMANDS.has(command)
    // A server trusts Setup state only when an explicit WOPAL_HOME is present.
    // Normal mode and a source/local development run (WOPAL_DEV=1) lock that Home
    // immediately; other development launches lock it only once onboarding is
    // completed, and never touch the user's shell profile.
    const explicitHome = Boolean(process.env.WOPAL_HOME?.trim())
    const setupState = serverCommand && explicitHome ? readSetupState(Global.Path.wopalHome) : undefined
    const completed = setupState?.status === "ok" && setupState.state.completed
    const startupHomeLocked = serverCommand && isWopalHomeLockedAtStartup(process.env, { completed })
    const initializeRuntime = !serverCommand || (startupHomeLocked && completed)
    if (serverCommand && !initializeRuntime) useBootstrapDatabase()
    if (initializeRuntime) await Global.ensure()

    const role: "serve" | "tui" = serverCommand ? "serve" : "tui"
    const detection = detectWopalSpace(process.cwd())
    // The logger routes by role and space itself (`WOPAL_SPACE_ROOT` below) —
    // the entry must not rewrite the dev log directory (D-03/D-04).
    if (!opts.disableWopalspace && !SERVER_COMMANDS.has(command) && detection) {
      process.env.WOPAL_SPACE = "1"
      process.env.WOPAL_SPACE_ROOT = detection.root
    }
    const requested = opts.logLevel
    const requestedLevel: Log.Level | undefined =
      requested === "TRACE" ||
      requested === "DEBUG" ||
      requested === "INFO" ||
      requested === "WARN" ||
      requested === "ERROR"
        ? requested
        : undefined

    // TRACE names its categories: a bare `--log-level TRACE` is rejected so an
    // accidental run cannot open every diagnostic area at once. `--trace` with
    // no value is the discovery path.
    const rawTrace: string | boolean | undefined =
      typeof opts.trace === "string" ? opts.trace : opts.trace === true ? true : undefined
    const resolvedTrace = resolveTrace({ requested: requestedLevel, trace: rawTrace })
    if (resolvedTrace.kind === "error") {
      process.stderr.write(resolvedTrace.message + EOL)
      process.exit(1)
    }
    if (resolvedTrace.kind === "list") {
      process.stderr.write(
        ["Available trace categories:", ...Log.traceCategories().map((category) => `  ${category}`)].join(EOL) + EOL,
      )
      process.exit(0)
    }
    const trace = resolvedTrace.categories
    const level = resolveLogLevel({ requested: requestedLevel, trace })
    // Write the effective level back so the process tree speaks one language:
    // workers and child processes inherit ELLAMAKA_LOG_LEVEL and never resolve
    // the persisted sources themselves (DESIGN-config-settings.md).
    process.env.ELLAMAKA_LOG_LEVEL = level

    await Log.init({
      print: process.argv.includes("--print-logs"),
      dev: Installation.isLocal(),
      role,
      level,
      trace,
    })

    Heap.start()

    process.env.AGENT = "1"
    process.env.OPENCODE = "1"
    process.env.OPENCODE_PID = String(process.pid)

    if (initializeRuntime) {
      const tty = process.stderr.isTTY
      const width = 36
      const orange = "\x1b[38;5;214m"
      const muted = "\x1b[0;2m"
      const reset = "\x1b[0m"
      let last = -1
      let announced = false
      try {
        const result = await ensureRuntimeStorage({
          progress: (event) => {
            if (!announced) {
              announced = true
              process.stderr.write("Performing one time database migration, may take a few minutes..." + EOL)
              if (tty) process.stderr.write("\x1b[?25l")
            }
            const percent = Math.floor((event.current / event.total) * 100)
            if (percent === last && event.current !== event.total) return
            last = percent
            if (tty) {
              const fill = Math.round((percent / 100) * width)
              const bar = `${"■".repeat(fill)}${"･".repeat(width - fill)}`
              process.stderr.write(
                `\r${orange}${bar} ${percent.toString().padStart(3)}%${reset} ${muted}${event.label.padEnd(12)} ${event.current}/${event.total}${reset}`,
              )
              if (event.current === event.total) process.stderr.write("\n")
            } else {
              process.stderr.write(`sqlite-migration:${percent}${EOL}`)
            }
          },
        })
        if (result.databaseCreated && !announced) {
          process.stderr.write("Performing one time database migration, may take a few minutes..." + EOL)
          announced = true
        }
      } finally {
        if (announced && tty) process.stderr.write("\x1b[?25h")
        else if (announced) process.stderr.write(`sqlite-migration:done${EOL}`)
      }
      if (announced) process.stderr.write("Database migration complete." + EOL)
    }
  })
  .usage("")
  .completion("completion", "generate shell completion script")
  .command(AcpCommand)
  .command(McpCommand)
  .command(TuiThreadCommand)
  .command(AttachCommand)
  .command(RunCommand)
  .command(GenerateCommand)
  .command(DebugCommand)
  .command(ConsoleCommand)
  .command(ProvidersCommand)
  .command(AgentCommand)
  .command(UpgradeCommand)
  .command(UninstallCommand)
  .command(ServeCommand)
  .command(WebCommand)
  .command(ModelsCommand)
  .command(StatsCommand)
  .command(ExportCommand)
  .command(ImportCommand)
  .command(GithubCommand)
  .command(PrCommand)
  .command(SessionCommand)
  .command(PluginCommand)
  .command({
    command: "dsh [args...]",
    describe: "dsh profile tools — plugin management and config dumps (official dsh CLI shape)",
    builder: (y) =>
      y
        .positional("args", {
          type: "string",
          array: true,
          default: [] as string[],
          describe: "launch arguments after the dsh flags (boot mode is served by `ellamaka serve`)",
        })
        // The launcher flags the official dsh parser owns (official order);
        // yargs hoists parent options, so they parse in every position.
        .option("profile", {
          type: "string",
          describe: "the profile under $WOPAL_HOME/dsh/home/profiles to operate on",
        })
        .option("patch", {
          type: "string",
          nargs: 1,
          array: true,
          describe: "extra patch-list overlay applied after the profile layer (repeatable, argv order)",
        })
        .option("dump-config", {
          type: "boolean",
          describe: "print the composed profile tree and exit",
        })
        .option("dump-default-config", {
          type: "boolean",
          describe: "print the profile's bundle layers (no user layer) and exit",
        })
        .middleware(() => {
          // Official rejectParentOptions (bin.js): launcher flags must not
          // precede the `plugin` subcommand. yargs hoists parent options, so
          // the position check runs on the raw argv, not parsed values.
          if (dshRootFlagsBeforePlugin(args)) {
            throw new Error(
              "error: dsh plugin takes none of parent --profile, --patch, --dump-config, or --dump-default-config before the subcommand (official dsh semantics); use: `ellamaka dsh plugin --profile <name> add <package>`",
            )
          }
        })
        .command(DshPluginCommand)
        .command(DshMigrationCommand)
        .command(DshDumpConfigCommand)
        .command(DshWebChildCommand)
        .epilogue(DSH_HELP_EXAMPLES),
    handler: async (argv) => {
      // Official resolveBoot semantics (Plan 223 D-01/D-03): the root flags
      // resolve a config dump; boot mode (`--profile <name>` without a dump
      // flag) errors pointing at `ellamaka serve` (Out of Scope here).
      const invocation = dshDumpResolve(
        {
          profile: argv.profile,
          patch: argv.patch,
          "dump-config": argv["dump-config"] === true,
          "dump-default-config": argv["dump-default-config"] === true,
        },
        argv.args ?? [],
      )
      await Effect.runPromise(
        runDshDump({
          profileName: invocation.profile,
          defaultOnly: invocation.defaultOnly,
          overlayPatches: invocation.patches,
        }),
      )
    },
  })
  .command(DbCommand)
  .fail((msg, err) => {
    // yargs receives no error object for usage mistakes (unknown flag, wrong
    // arity, bad enum value); a real failure always arrives as `err`. Keying on
    // `err` instead of the message text keeps this working regardless of the
    // yargs locale, whose translations would otherwise fall through to the
    // silent `process.exit(1)` below.
    if (err) throw err
    if (msg) process.stderr.write(msg + EOL + EOL)
    cli.showHelp(show)
    process.exit(1)
  })
  .strict()

try {
  // The official-installer child role owns its own argv and exits; intercept it
  // before yargs, whose parent `--profile` would otherwise swallow the flag.
  if (await runDshOfficialIfRequested(process.argv)) process.exit()
  if (args.includes("-h") || args.includes("--help")) {
    await cli.parse(args, (err: Error | undefined, _argv: unknown, out: string) => {
      if (err) throw err
      if (!out) return
      show(out)
    })
  } else {
    await cli.parse()
  }
} catch (e) {
  let data: Record<string, any> = {}
  if (e instanceof Error) {
    Object.assign(data, {
      name: e.name,
      message: e.message,
      cause: e.cause?.toString(),
      stack: e.stack,
    })
  }

  if (e instanceof NamedError) {
    const obj = e.toObject()
    if (isRecord(obj.data)) {
      for (const [key, value] of Object.entries(obj.data)) {
        if (key === "name" || key === "stack" || key === "cause") continue
        data[key] = value
      }
    }
  }

  if (e instanceof ResolveMessage) {
    Object.assign(data, {
      name: e.name,
      message: e.message,
      code: e.code,
      specifier: e.specifier,
      referrer: e.referrer,
      position: e.position,
      importKind: e.importKind,
    })
  }
  Log.Default.error("fatal", data)
  const formatted = FormatError(e)
  if (formatted) UI.error(formatted)
  if (formatted === undefined) {
    UI.error("Unexpected error, check log file at " + Log.file() + " for more details" + EOL)
    process.stderr.write(errorMessage(e) + EOL)
  }
  process.exitCode = 1
} finally {
  // Some subprocesses don't react properly to SIGTERM and similar signals.
  // Most notably, some docker-container-based MCP servers don't handle such signals unless
  // run using `docker run --init`.
  // Explicitly exit to avoid any hanging subprocesses.
  process.exit()
}
