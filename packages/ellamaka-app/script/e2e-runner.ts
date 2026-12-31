import { existsSync, mkdirSync, realpathSync } from "node:fs"
import path from "node:path"
import {
  createRunDirectory,
  resolveRunBase,
  spawnOwnedProcess,
  startMockBackend,
  type MockBackend,
  type OwnedProcess,
} from "./e2e-resources"

export type RunPaths = {
  readonly runId: string
  readonly runDir: string
  readonly reportDir: string
  readonly outputDir: string
  readonly artifactDir: string
  readonly logDir: string
  readonly junitFile: string
}

export function buildRunPaths(runDir: string, runId: string): RunPaths {
  return {
    runId,
    runDir,
    reportDir: path.join(runDir, "playwright-report"),
    outputDir: path.join(runDir, "test-results"),
    artifactDir: path.join(runDir, "artifacts"),
    logDir: path.join(runDir, "logs"),
    junitFile: path.join(runDir, "junit.xml"),
  }
}

function isolatedEnv(baseEnv: NodeJS.ProcessEnv, run: RunPaths): NodeJS.ProcessEnv {
  const home = path.join(run.runDir, "home")
  return {
    PATH: baseEnv.PATH,
    LANG: "C",
    CI: baseEnv.CI,
    HOME: home,
    WOPAL_HOME: path.join(home, "wopal"),
    TMPDIR: path.join(run.runDir, "tmp"),
    XDG_CONFIG_HOME: path.join(home, "config"),
    XDG_CACHE_HOME: path.join(home, "cache"),
  }
}

/** Environment seen by the Vite dev server: only the runner's mock backend origin. */
export function buildWebServerEnv(
  baseEnv: NodeJS.ProcessEnv,
  mock: { port: number },
  run: RunPaths,
): NodeJS.ProcessEnv {
  const env = isolatedEnv(baseEnv, run)
  env.VITE_ELLAMAKA_SERVER_HOST = "127.0.0.1"
  env.VITE_ELLAMAKA_SERVER_PORT = String(mock.port)
  // The DSH proxy shares the same mock origin as the Runtime surface, so no
  // request can be proxied to another loopback service.
  env.ELLAMAKA_DSH_PROXY_TARGET = `http://127.0.0.1:${mock.port}`
  env.ELLAMAKA_E2E_LOG_DIR = run.logDir
  return env
}

/** Environment seen by the Playwright runner process. */
export function buildPlaywrightEnv(
  baseEnv: NodeJS.ProcessEnv,
  run: RunPaths,
  resources: { webOrigin: string; serverOrigin: string; serverPort: number; webPort: number },
): NodeJS.ProcessEnv {
  const env = isolatedEnv(baseEnv, run)
  env.PLAYWRIGHT_BROWSERS_PATH =
    baseEnv.PLAYWRIGHT_BROWSERS_PATH ?? path.join(resolveRunBase(process.cwd()), "ellamaka-playwright-browsers")
  env.PLAYWRIGHT_WORKERS = baseEnv.PLAYWRIGHT_WORKERS
  env.PLAYWRIGHT_FULLY_PARALLEL = baseEnv.PLAYWRIGHT_FULLY_PARALLEL
  env.ELLAMAKA_E2E_RUN_ID = run.runId
  env.ELLAMAKA_E2E_WEB_ORIGIN = resources.webOrigin
  env.ELLAMAKA_E2E_SERVER_ORIGIN = resources.serverOrigin
  env.ELLAMAKA_E2E_REPORT_DIR = run.reportDir
  env.ELLAMAKA_E2E_OUTPUT_DIR = run.outputDir
  env.ELLAMAKA_E2E_ARTIFACT_DIR = run.artifactDir
  env.PLAYWRIGHT_SERVER_HOST = "127.0.0.1"
  env.PLAYWRIGHT_SERVER_PORT = String(resources.serverPort)
  env.PLAYWRIGHT_PORT = String(resources.webPort)
  env.PLAYWRIGHT_BASE_URL = resources.webOrigin
  env.PLAYWRIGHT_JUNIT_OUTPUT = run.junitFile
  return env
}

function printSummary(run: RunPaths, resources: { webOrigin: string; serverOrigin: string }): void {
  console.error("ellamaka-app e2e run:")
  console.error(`  run: ${run.runId} (${run.runDir})`)
  console.error(`  web: ${resources.webOrigin}`)
  console.error(`  backend mock: ${resources.serverOrigin}`)
  console.error(`  report: ${run.reportDir}`)
  console.error(`  results: ${run.outputDir}`)
  console.error(`  junit: ${run.junitFile}`)
  console.error(`  logs: ${run.logDir}`)
}

export type RunResult = {
  readonly exitCode: number
  readonly run: RunPaths
  readonly cleanupErrors: string[]
}

export async function runAppE2e(options: {
  appDir: string
  repoRoot: string
  playwrightArgs: string[]
  env?: NodeJS.ProcessEnv
  signal?: AbortSignal
}): Promise<RunResult> {
  const baseEnv = options.env ?? process.env
  const appDir = path.resolve(options.appDir)
  const repoRoot = path.resolve(options.repoRoot)
  const runId = `${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
  const runDir = await createRunDirectory(repoRoot, "ellamaka-app-e2e-")
  const run = buildRunPaths(runDir, runId)
  for (const dir of [
    run.reportDir,
    run.outputDir,
    run.artifactDir,
    run.logDir,
    path.join(runDir, "home"),
    path.join(runDir, "tmp"),
  ])
    mkdirSync(dir, { recursive: true })

  const cleanupErrors: string[] = []
  let mock: MockBackend | undefined
  let web: OwnedProcess | undefined
  let playwright: OwnedProcess | undefined
  let interrupted: string | undefined

  const cleanup = async () => {
    for (const owned of [playwright, web]) {
      if (!owned) continue
      try {
        await owned.stop({ graceMs: 5000 })
      } catch (error) {
        cleanupErrors.push(error instanceof Error ? error.message : String(error))
      }
    }
    if (mock) {
      try {
        await mock.close()
      } catch (error) {
        cleanupErrors.push(error instanceof Error ? error.message : String(error))
      }
    }
    for (const error of cleanupErrors) console.error(`ellamaka-app e2e cleanup failed: ${error}`)
  }

  const aborted = Promise.withResolvers<string>()
  const onAbort = (reason: string) => {
    interrupted ??= reason
    aborted.resolve(reason)
  }
  const handlers: Array<[NodeJS.Signals, () => void]> = [
    ["SIGINT", () => onAbort("SIGINT")],
    ["SIGTERM", () => onAbort("SIGTERM")],
    ["SIGHUP", () => onAbort("SIGHUP")],
  ]
  for (const [signal, handler] of handlers) process.on(signal, handler)
  const cancel = () => onAbort("aborted")
  options.signal?.addEventListener("abort", cancel, { once: true })
  if (options.signal?.aborted) cancel()

  let exitCode = 1
  try {
    mock = await startMockBackend()
    const addressFile = path.join(runDir, "vite-address.json")
    const webEnv = buildWebServerEnv(baseEnv, mock, run)
    web = spawnOwnedProcess(
      "web",
      process.execPath,
      ["--no-env-file", path.join(appDir, "script/e2e-vite.ts"), addressFile],
      { cwd: appDir, env: webEnv, logPath: path.join(run.logDir, "web.log") },
    )
    const deadline = performance.now() + 30_000
    while (performance.now() < deadline) {
      if (existsSync(addressFile) || interrupted || web.hasExited()) break
      await Bun.sleep(50)
    }
    if (interrupted || web.hasExited() || !existsSync(addressFile))
      throw new Error("Test Vite startup was interrupted or failed; inspect its run log")
    const info: { pid: number; port: number } = await Bun.file(addressFile).json()
    if (
      info.pid !== web.pid ||
      !Number.isInteger(info.port) ||
      info.port < 1 ||
      info.port > 65535 ||
      info.port === mock.port
    )
      throw new Error("Unverified Vite listener")
    const resources = {
      webOrigin: `http://127.0.0.1:${info.port}`,
      serverOrigin: mock.origin,
      serverPort: mock.port,
      webPort: info.port,
    }
    printSummary(run, resources)

    const playwrightEnv = buildPlaywrightEnv(baseEnv, run, resources)
    const cli = path.join(repoRoot, "node_modules", "@playwright", "test", "cli.js")
    if (!existsSync(cli)) throw new Error(`Playwright CLI not found at ${cli}; dependencies are not installed`)
    playwright = spawnOwnedProcess(
      "playwright",
      process.execPath,
      ["--no-env-file", cli, "test", ...options.playwrightArgs],
      {
        cwd: appDir,
        env: playwrightEnv,
        logPath: path.join(run.logDir, "playwright.log"),
        forwardOutput: true,
      },
    )
    const outcome = await Promise.race([playwright.exited, aborted.promise.then(() => ({ code: null }))])
    if (interrupted) {
      exitCode = interrupted === "SIGINT" ? 130 : 143
    } else {
      exitCode = outcome.code ?? 1
    }
    if (mock.hits.length > 0) {
      console.error(
        `ellamaka-app e2e FAIL: ${mock.hits.length} request(s) reached the fail-closed backend mock instead of a browser route fixture: ${mock.hits.slice(0, 10).join(", ")}`,
      )
      if (exitCode === 0) exitCode = 1
    }
  } catch (error) {
    console.error(error instanceof Error ? (error.stack ?? error.message) : String(error))
    exitCode = interrupted ? 130 : 1
  } finally {
    await cleanup()
    options.signal?.removeEventListener("abort", cancel)
    for (const [signal, handler] of handlers) process.off(signal, handler)
    if (cleanupErrors.length > 0 && exitCode === 0) exitCode = 1
  }
  return { exitCode, run, cleanupErrors }
}

async function main() {
  const appDir = path.resolve(import.meta.dir, "..")
  const repoRoot = path.resolve(appDir, "../..")
  const raw = process.argv.slice(2)
  const args = raw[0] === "--" ? raw.slice(1) : raw
  if (args[0] === "--report") {
    const report = args[1] && realpathSync(args[1])
    if (!report || args.length !== 2 || !existsSync(path.join(report, "index.html")))
      throw new Error("Provide the explicit report directory printed by this run")
    const cli = path.join(repoRoot, "node_modules", "@playwright", "test", "cli.js")
    const child = Bun.spawn([process.execPath, "--no-env-file", cli, "show-report", report], {
      cwd: appDir,
      stdout: "inherit",
      stderr: "inherit",
    })
    process.exitCode = await child.exited
    return
  }
  // A title filter is allowed only with one file selector. Configuration and
  // reporters are still owned by the isolated runner and cannot be overridden.
  const [file, option, title] = args
  const scopedCase = args.length === 3 && file && !file.startsWith("-") && option === "--grep" && title
  if (!scopedCase && args.some((arg) => arg.startsWith("-") && arg !== "--headed" && arg !== "--ui"))
    throw new Error("Select test files by path; --grep requires one file selector and one title expression")
  const playwrightArgs = scopedCase ? [file, `--grep=${title}`] : args
  const result = await runAppE2e({ appDir, repoRoot, playwrightArgs })
  process.exitCode = result.exitCode
}

if (import.meta.main) {
  await main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "App e2e could not start")
    process.exitCode = 1
  })
}
