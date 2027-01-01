import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { planLayer } from "./run-tests-root"
import { integrationScriptFiles } from "./testing/integration-scripts"
import { PTY_INTEGRATION_FILES, SANDBOX_INTEGRATION_FILES } from "./testing/run-tests"
import { selectTestFile } from "./testing/select-file"

export type Step = {
  id: string
  command: string[]
  cwd?: string
  cases?: "bun" | "playwright" | "turbo"
  prerequisite?: boolean
  requires?: string[]
  parallelGroup?: string
  glob?: string
  na?: string
  expectedPackages?: string[]
  expectedName?: string
  expectedFile?: boolean
}
type Selection = { scope: string; steps: Step[]; notVerified: string[] }
type Observation = { code: number | null; output: string }
const root = resolve(import.meta.dir, "../../..")
const NEVER = [
  "L4 named development and real model checks",
  "separate delivery diff secret scan and historical audits",
] as const

const l0 = [
  { id: "typecheck", command: ["bun", "run", "typecheck", "--force"] },
  { id: "test-isolation", command: ["bun", "run", "check:test-isolation"] },
  { id: "lint", command: ["bun", "run", "lint"] },
  { id: "format-check", command: ["bun", "run", "format:check"] },
  { id: "css-check", command: ["bun", "run", "lint:css"], cwd: "packages/ellamaka-app" },
] satisfies [Step, Step, Step, Step, Step]
const browserInstall: Step = {
  id: "e2e-browser-install",
  command: ["bunx", "playwright", "install", "--with-deps", "chromium"],
  prerequisite: true,
}
function checks(platform: NodeJS.Platform): Step[] {
  const probes =
    platform === "win32" ? [] : [processInspection, ...ptySteps(platform).filter((step) => step.prerequisite)]
  return [
    ...l0.slice(0, 2),
    { id: "isolation-gate-tests", command: ["bun", "run", "test:isolation-gate"], cases: "bun" },
    ...Array.from(
      { length: 8 },
      (_, i): Step => ({
        id: `dsh-grep-cold-${i + 1}`,
        command: ["bun", "test", "test/cli/cmd/tui/dsh-mount.test.ts", "-t", "executes grep"],
        cwd: "packages/opencode",
        cases: "bun",
      }),
    ),
    l0[2],
    { id: "lint-gate-tests", command: ["bun", "run", "test:lint-gate"], cases: "bun" },
    ...l0.slice(3),
    ...probes,
    {
      id: "package-ci",
      requires: probes.map((step) => step.id),
      command: ["bunx", "turbo", "run", "test:ci", "--force", "--output-logs=full"],
      cases: "turbo",
    },
    {
      id: "root-script-tests",
      command: ["bun", "test", "--config", "/dev/null"],
      glob: "scripts/lib/*.test.ts",
      cases: "bun",
    },
    { id: "test-order-isolation", command: ["bun", "run", "check:test-order-isolation"], cwd: "packages/ellamaka-app" },
  ]
}

function layerSteps(layer: string, pkg: string): Step[] {
  return planLayer(layer, pkg).map(({ pkg, command }) => ({
    id: `${pkg}:${layer}`,
    command,
    cwd: `packages/${pkg}`,
    cases: layer === "e2e" && pkg === "ellamaka-app" ? "playwright" : "bun",
    ...(layer === "unit" || layer === "integration" ? { parallelGroup: layer } : {}),
  }))
}

const devtoolsDir = "packages/ellamaka-devtools"
const opencodeDir = "packages/opencode"
const cordisDir = "packages/ellamaka-cordis"
const devtoolsProcessScript = "test:integration:processes"
const processInspection: Step = {
  id: "process-inspection",
  command: [
    "bun",
    "--no-env-file",
    "-e",
    'import { processTable } from "./src/dev/processes"; try { processTable() } catch (error) { if (error.path === "/bin/ps" && ["EPERM", "EACCES"].includes(error.code)) process.exit(3); throw error }',
  ],
  cwd: devtoolsDir,
  prerequisite: true,
}
const devtoolsProcesses: Step = {
  id: "ellamaka-devtools:integration:processes",
  command: ["bun", "run", devtoolsProcessScript],
  cwd: devtoolsDir,
  cases: "bun",
  requires: [processInspection.id],
}
const opencodeSandbox: Step = {
  id: "opencode:integration:sandbox",
  command: ["bun", "run", "test:integration:sandbox"],
  cwd: opencodeDir,
  cases: "bun",
  requires: ["dsh-sandbox"],
}
const cordisSandbox: Step = {
  id: "ellamaka-cordis:integration:sandbox",
  command: ["bun", "run", "test:integration:sandbox"],
  cwd: cordisDir,
  cases: "bun",
  requires: ["dsh-sandbox"],
}

function ptySteps(platform: NodeJS.Platform): Step[] {
  const suite: Step = {
    id: "opencode:integration:pty",
    command: ["bun", "run", "test:integration:pty"],
    cwd: opencodeDir,
    cases: "bun",
    requires: ["pty"],
  }
  if (platform === "win32") return [{ ...suite, na: "POSIX PTY integration tests do not apply to win32" }]
  return [
    {
      id: "pty",
      command: [
        "bun",
        "--no-env-file",
        "-e",
        'import { ptyAvailable } from "./test/fixture/pty"; if (!ptyAvailable()) { const fs = require("node:fs"); try { fs.closeSync(fs.openSync("/dev/ptmx", "r+")) } catch (error) { if (["EPERM", "EACCES"].includes(error.code)) process.exit(3) } process.exit(1) }',
      ],
      cwd: opencodeDir,
      prerequisite: true,
    },
    suite,
  ]
}

function routineIntegration(pkg: string): Step[] {
  return layerSteps("integration", pkg).map((step) => {
    if (step.cwd === devtoolsDir)
      return {
        ...step,
        id: "ellamaka-devtools:integration:routine",
        command: ["bun", "run", "test:integration:routine"],
      }
    if (step.cwd === opencodeDir)
      return { ...step, id: "opencode:integration:routine", command: ["bun", "run", "test:integration:routine"] }
    if (step.cwd === cordisDir)
      return { ...step, id: "ellamaka-cordis:integration:routine", command: ["bun", "run", "test:integration:routine"] }
    return step
  })
}

function sandboxProbe(platform: NodeJS.Platform, prepareLinux = false): Step | undefined {
  if (platform === "darwin")
    return {
      id: "dsh-sandbox",
      command: [
        "sandbox-exec",
        "-p",
        '(version 1)(allow default)(deny file-read-data (literal "/nonexistent-ci-probe"))',
        "/usr/bin/true",
      ],
      prerequisite: true,
    }
  if (platform === "linux")
    return {
      id: "dsh-sandbox",
      command: ["bash", "scripts/ci/prepare-dsh-sandbox.sh", ...(prepareLinux ? [] : ["--probe-only"])],
      prerequisite: true,
    }
  return undefined
}

function systemIntegration(pkg: string, platform: NodeJS.Platform): Step[] {
  const processes = [processInspection, devtoolsProcesses]
  const pty = ptySteps(platform)
  const probe = sandboxProbe(platform)
  const sandbox = (step: Step): Step[] =>
    probe ? [probe, step] : [{ ...step, na: `Real OS sandbox checks apply to macOS and Linux, not ${platform}` }]
  if (pkg === "all") return [...processes, ...pty, ...slow(platform)]
  if (pkg === "ellamaka-devtools") return processes
  if (pkg === "ellamaka-cordis") return sandbox(cordisSandbox)
  if (pkg === "opencode") return [...pty, ...sandbox(opencodeSandbox)]
  throw new Error(`Package ${pkg} has no integration-system layer`)
}

function integrationSelection(layer: string, pkg: string, platform: NodeJS.Platform): Step[] {
  if (layer === "integration-system") return systemIntegration(pkg, platform)
  if (layer === "integration-routine") return routineIntegration(pkg)
  if (layer === "integration" && ["all", "ellamaka-devtools", "ellamaka-cordis", "opencode"].includes(pkg))
    return [...routineIntegration(pkg), ...systemIntegration(pkg, platform)]
  return layerSteps(layer, pkg)
}

function runFileSelection(file: string, name: string | undefined, platform: NodeJS.Platform): Step[] {
  const step = { id: file, ...selectTestFile(root, file, name) }
  if (step.cwd === devtoolsDir) {
    const { scripts }: { scripts: Record<string, string> } = JSON.parse(
      readFileSync(join(root, devtoolsDir, "package.json"), "utf8"),
    )
    if (
      integrationScriptFiles(scripts, devtoolsProcessScript).some(
        (systemFile) => join(devtoolsDir, systemFile) === file,
      )
    )
      return [processInspection, requireStep(step, processInspection.id)]
  }
  if (step.cwd === cordisDir && file === `${cordisDir}/test/dsh-sandbox-integration.test.ts`) {
    const probe = sandboxProbe(platform)
    return probe
      ? [probe, requireStep(step, probe.id)]
      : [{ ...step, na: `Real OS sandbox checks apply to macOS and Linux, not ${platform}` }]
  }
  if (step.cwd === opencodeDir) {
    if (SANDBOX_INTEGRATION_FILES.some((rel) => `${opencodeDir}/${rel}` === file)) {
      const probe = sandboxProbe(platform)
      return probe
        ? [probe, requireStep(step, probe.id)]
        : [{ ...step, na: `Real OS sandbox checks apply to macOS and Linux, not ${platform}` }]
    }
    if (PTY_INTEGRATION_FILES.some((rel) => `${opencodeDir}/${rel}` === file)) {
      const [probe] = ptySteps(platform)
      if (!probe?.prerequisite) return [{ ...step, na: probe?.na ?? `POSIX PTY checks do not apply to ${platform}` }]
      return [probe, requireStep(step, probe.id)]
    }
  }
  return [step]
}

function slow(platform: NodeJS.Platform, prepareLinux = false): Step[] {
  const tools: Step = {
    id: "dsh-tools",
    command: ["bun", "run", "test:tools"],
    cwd: cordisDir,
    cases: "bun",
    requires: ["dsh-sandbox"],
  }
  const probe = sandboxProbe(platform, prepareLinux)
  if (probe) return [probe, tools, opencodeSandbox]
  return [
    { ...tools, na: `Real DSH tool sandbox checks apply to macOS and Linux, not ${platform}` },
    { ...opencodeSandbox, na: `Real DSH tool sandbox checks apply to macOS and Linux, not ${platform}` },
  ]
}

export function jobSteps(job: string, platform: NodeJS.Platform = "linux"): Step[] {
  if (job === "checks") return checks(platform)
  if (job === "slow") return slow(platform, true)
  if (job === "e2e") return layerSteps("e2e", "all")
  throw new Error(`Unknown CI job: ${job}`)
}

function requireStep(step: Step, ...ids: string[]): Step {
  return { ...step, requires: [...(step.requires ?? []), ...ids] }
}

export type RunLayer = "gate" | "unit" | "integration" | "system" | "e2e"

function runLayerSelection(layer: RunLayer, pkg: string, platform: NodeJS.Platform): Step[] {
  if (layer === "gate") {
    if (pkg !== "all") throw new Error("gate is repository-wide; --package is not supported")
    return l0
  }
  if (layer === "unit" || layer === "e2e") return layerSteps(layer, pkg)
  if (layer === "integration") return routineIntegration(pkg)
  if (layer === "system") return systemIntegration(pkg, platform)
  throw new Error(`Unknown verification layer: ${String(layer)}`)
}

function parseFlags(args: string[]): Map<string, string> {
  if (args.length % 2 !== 0) throw new Error("Invalid verification command. Use scripts/ci/verify.sh --list.")
  const input = new Map<string, string>()
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i]
    const value = args[i + 1]
    if (flag === undefined || value === undefined)
      throw new Error("Invalid verification command. Use scripts/ci/verify.sh --list.")
    if (input.has(flag)) throw new Error(`Duplicate verification option: ${flag}`)
    input.set(flag, value)
  }
  return input
}

const RUN_LAYER_FLAGS = new Set(["--package", "--file", "--case"])

function selectRun(args: string[], platform: NodeJS.Platform): Selection | undefined {
  const [layer] = args
  if (layer === "file") {
    const file = args[1]
    if (file === undefined) throw new Error("run file requires a repository-relative test file")
    const input = parseFlags(args.slice(2))
    for (const flag of input.keys()) if (flag !== "--case") throw new Error(`Unknown option for run file: ${flag}`)
    const name = input.get("--case")
    return {
      scope: name === undefined ? file : `${file} / ${name}`,
      steps: runFileSelection(file, name, platform),
      notVerified: ["unselected tests and checks; full verification", ...NEVER],
    }
  }
  if (layer !== "gate" && layer !== "unit" && layer !== "integration" && layer !== "system" && layer !== "e2e")
    return undefined
  const input = parseFlags(args.slice(1))
  for (const flag of input.keys())
    if (!RUN_LAYER_FLAGS.has(flag)) throw new Error(`Unknown option for run ${layer}: ${flag}`)
  const file = input.get("--file")
  const name = input.get("--case")
  if (file !== undefined) {
    if (input.has("--package")) throw new Error("--file cannot be combined with --package")
    const scope = name === undefined ? file : `${file} / ${name}`
    return {
      scope,
      steps: runFileSelection(file, name, platform),
      notVerified: ["unselected tests and checks; full verification", ...NEVER],
    }
  }
  if (name !== undefined) throw new Error("--case requires --file")
  const pkg = input.get("--package") ?? "all"
  return {
    scope: pkg === "all" ? layer : `${pkg}/${layer}`,
    steps: runLayerSelection(layer, pkg, platform),
    notVerified: ["unselected packages and layers; full verification", ...NEVER],
  }
}

export function select(args: string[], platform: NodeJS.Platform = process.platform): Selection {
  const [command] = args
  if (command === "run") {
    const selection = selectRun(args.slice(1), platform)
    if (!selection) throw new Error("Invalid verification command. Use scripts/ci/verify.sh --list.")
    return selection
  }
  if (args.length === 1) {
    if (command === "gate")
      return { scope: command, steps: l0, notVerified: ["L1–L3 and native host checks", ...NEVER] }
    if (command === "e2e")
      return {
        scope: command,
        steps: layerSteps("e2e", "all"),
        notVerified: ["static, unit, integration and native host checks", ...NEVER],
      }
    if (command === "full" || command === "ci-local") {
      const [first, ...remaining] = slow(platform)
      const prep: Step[] =
        command === "ci-local"
          ? [{ id: "install", command: ["bun", "install", "--frozen-lockfile"], prerequisite: true }]
          : []
      return {
        scope: command,
        steps: [
          ...(first?.prerequisite ? [first] : []),
          ...prep,
          ...(command === "ci-local" ? checks(platform).map((step) => requireStep(step, "install")) : checks(platform)),
          ...(command === "ci-local" ? [requireStep(browserInstall, "install")] : []),
          ...layerSteps("e2e", "all").map((step) =>
            command === "ci-local"
              ? requireStep(step, step.cases === "playwright" ? "e2e-browser-install" : "install")
              : step,
          ),
          ...(first?.prerequisite ? remaining : first ? [first] : []).map((step) =>
            command === "ci-local" ? requireStep(step, "install") : step,
          ),
        ],
        notVerified: [...NEVER],
      }
    }
  }
  if (command === "job" && args.length === 2 && args[1] !== undefined)
    return {
      scope: `CI ${args[1]}`,
      steps: jobSteps(args[1], platform),
      notVerified: ["checks outside this CI job", ...NEVER],
    }
  if (command === "check" && args.length >= 3 && args.length % 2 === 1) {
    const input = new Map<string, string>()
    for (let i = 1; i < args.length; i += 2) {
      const flag = args[i]
      const value = args[i + 1]
      if (flag === undefined || value === undefined)
        throw new Error("Invalid verification command. Use scripts/ci/verify.sh --list.")
      if (input.has(flag)) throw new Error(`Duplicate verification option: ${flag}`)
      input.set(flag, value)
    }
    const file = input.get("--file")
    const name = input.get("--case")
    if (file && input.size === (name === undefined ? 1 : 2))
      return {
        scope: name === undefined ? file : `${file} / ${name}`,
        steps: runFileSelection(file, name, platform),
        notVerified: ["unselected tests and checks; full verification", ...NEVER],
      }
    const pkg = input.get("--package") ?? "all"
    const layer = input.get("--layer")
    if (layer && input.size === (input.has("--package") ? 2 : 1))
      return {
        scope: `${pkg}/${layer}`,
        steps: layer === "gate" && pkg === "all" ? l0 : integrationSelection(layer, pkg, platform),
        notVerified: ["unselected packages and layers; full verification", ...NEVER],
      }
  }
  throw new Error("Invalid verification command. Use scripts/ci/verify.sh --list.")
}

const EMPTY_SKIPS: ReadonlySet<string> = new Set()
const OPENCODE_KNOWN_SKIPS: ReadonlySet<string> = new Set([
  "file fsmonitor > status does not start fsmonitor for readonly git checks",
  "file fsmonitor > read does not start fsmonitor for git diffs",
  "FileWatcher > publishes root create, update, and delete events",
  "FileWatcher > watches non-git roots",
  "FileWatcher > cleanup stops publishing events",
  "FileWatcher > ignores .git/index changes",
  "FileWatcher > publishes .git/HEAD events",
  "FileWatcher > symlinked .git > publishes .git/HEAD events through a symlinked .git directory",
  "defaults Ctrl+Z to input undo on Windows",
  "keeps explicit input undo overrides on Windows",
  "ignores terminal suspend bindings on Windows",
  "sync HttpApi > returns structured validation errors",
  "Worktree.remove > stops fsmonitor before removing a worktree",
  "StructuredOutput Integration > produces structured output with simple schema",
  "StructuredOutput Integration > produces structured output with nested objects",
  "StructuredOutput Integration > works with text outputFormat (default)",
  "StructuredOutput Integration > stores outputFormat on user message",
  "DiffViewerFileTree > renders sorted hierarchical file rows",
])

function validateBunEvidence(text: string, allowedSkips: ReadonlySet<string>, label: string): string | undefined {
  const summaries = [...text.matchAll(/Ran (\d+) tests? across (\d+) files?/g)]
  if (!summaries.length || summaries.some(([, tests, files]) => Number(tests) === 0 || Number(files) === 0)) {
    return `${label}: no complete nonzero test execution evidence`
  }
  const passes = [...text.matchAll(/(?:^|\s)([1-9]\d*) pass\b/gm)]
  if (passes.length === 0) return `${label}: no passing tests recorded`
  if (/(?:^|\s)[1-9]\d* (?:fail|todo)\b/m.test(text)) {
    return `${label}: contains failing or todo tests`
  }
  const skippedNames = new Set(
    [...text.matchAll(/^\(skip\) (.+)$/gm)].map(([, name]) => name?.trim()).filter((name) => name !== undefined),
  )
  for (const name of skippedNames) {
    if (!allowedSkips.has(name)) return `${label}: unregistered skip (${name})`
  }
  const skipCounts = [...text.matchAll(/(?:^|\s)(\d+) skip\b/gm)].map(([, count]) => Number(count))
  if (skipCounts.some((count) => count > 0)) {
    if (skippedNames.size === 0 || skipCounts.some((count) => count > skippedNames.size)) {
      return `${label}: unregistered or unattributed skipped tests`
    }
  }
  return undefined
}

export function evidenceFailure(step: Step, output: string): string | undefined {
  if (!step.cases) return undefined
  if (step.cases === "playwright") {
    if (!/(?:^|\s)[1-9]\d* passed(?:\s|$)/m.test(output)) return `${step.id}: no passing Playwright tests recorded`
    const incomplete = /(?:^|\s)([1-9]\d* (?:skipped|failed|flaky|interrupted|did not run))(?:\s|$)/m.exec(output)
    if (incomplete) return `${step.id}: partial or skipped Playwright result (${incomplete[1]})`
    if (step.expectedName) {
      const names = [...output.matchAll(/^\[1\/1\] \[[^\]\r\n]+\] › .*?:\d+:\d+ › (.+)$/gm)]
      if (
        !/^\s*1 passed\b/m.test(output) ||
        names.length !== 1 ||
        names[0]?.[1]?.replaceAll(" › ", " > ") !== step.expectedName
      )
        return `${step.id}: expected exactly one passing Playwright case named ${JSON.stringify(step.expectedName)}`
    }
    return undefined
  }
  if (step.cases !== "turbo") {
    const skips =
      !step.expectedName && (step.id.startsWith("opencode:") || step.cwd === "packages/opencode")
        ? OPENCODE_KNOWN_SKIPS
        : EMPTY_SKIPS
    const invalid = validateBunEvidence(output, skips, step.id)
    if (invalid) return invalid
    if (step.expectedFile && !/^Ran \d+ tests? across 1 file\b/m.test(output))
      return `${step.id}: expected exactly one test file`
    if (!step.expectedName) return undefined
    const names = [...output.matchAll(/^\(pass\) (.+) \[[\d.]+m?s\]\r?$/gm)].map(([, name]) => name)
    if (!/^Ran 1 test across 1 file\b/m.test(output) || names.length !== 1 || names[0] !== step.expectedName)
      return `${step.id}: expected exactly one passing case named ${JSON.stringify(step.expectedName)}`
    return undefined
  }
  const taskCount = /Tasks:\s+(\d+) successful,\s+(\d+) total/.exec(output)
  if (!taskCount || Number(taskCount[1]) === 0 || Number(taskCount[1]) !== Number(taskCount[2])) {
    return `${step.id}: not all Turbo test:ci tasks succeeded`
  }
  if (!/^Cached:\s+0 cached,/m.test(output)) return `${step.id}: cached Turbo results are not fresh evidence`
  const byPackage = new Map<string, string[]>()
  for (const line of output.split(/\r?\n/)) {
    const match = /^([^\s]+):test:ci:\s?(.*)$/.exec(line)
    const [, pkg, text] = match ?? []
    if (pkg === undefined || text === undefined) continue
    const list = byPackage.get(pkg) ?? []
    list.push(text)
    byPackage.set(pkg, list)
  }
  const required = step.expectedPackages
    ? [...new Set([...step.expectedPackages, ...byPackage.keys()])]
    : [...byPackage.keys()]
  if (!required.length) return `${step.id}: no package test:ci output recorded`
  for (const name of required) {
    const lines = byPackage.get(name)
    if (!lines) return `${step.id}: missing test:ci output for ${name}`
    const reason = validateBunEvidence(
      lines.join("\n"),
      name === "@wopal/ellamaka" ? OPENCODE_KNOWN_SKIPS : EMPTY_SKIPS,
      name,
    )
    if (reason) return reason
  }
  return undefined
}

function groupExists(pid: number) {
  try {
    process.kill(-pid, 0)
    return true
  } catch (error) {
    return !(error instanceof Error && "code" in error && error.code === "ESRCH")
  }
}

export async function executeProcessStep(
  step: Step,
  options: {
    cwd: string
    env: NodeJS.ProcessEnv
    signal: AbortSignal
    globPaths?: string[]
    graceMs?: number
    pipeDrainMs?: number
    forwardOutput?: boolean
  },
): Promise<Observation> {
  if (options.signal.aborted) return { code: null, output: "Interrupted" }
  const graceMs = options.graceMs ?? 2_000
  const pipeDrainMs = options.pipeDrainMs ?? 1_000
  const forward = options.forwardOutput ?? true
  const child = Bun.spawn([...step.command, ...(options.globPaths ?? [])], {
    cwd: options.cwd,
    env: options.env,
    stdout: "pipe",
    stderr: "pipe",
    detached: true,
  })
  let sigkillSent = false
  const killGroup = (sig: NodeJS.Signals) => {
    try {
      process.kill(-child.pid, sig)
      if (sig === "SIGKILL") sigkillSent = true
    } catch (error) {
      const code = error instanceof Error && "code" in error ? error.code : undefined
      // On Darwin, signaling a freshly killed detached group before the leader
      // is reaped can fail with EPERM before settling to ESRCH.
      if (code === "ESRCH" || (code === "EPERM" && sig === "SIGKILL" && sigkillSent)) return
      throw error
    }
  }
  const activeReaders = new Set<{ cancel(): Promise<unknown> }>()
  const chunks: Record<"stdout" | "stderr", Uint8Array[]> = { stdout: [], stderr: [] }
  const cancelReaders = () => {
    for (const reader of activeReaders) void reader.cancel().catch(() => {})
  }
  const capture = async (stream: ReadableStream<Uint8Array>, key: "stdout" | "stderr", output: NodeJS.WriteStream) => {
    const reader = stream.getReader()
    activeReaders.add(reader)
    try {
      for (;;) {
        const read = await reader.read()
        if (read.done) break
        if (forward) output.write(read.value)
        chunks[key].push(read.value)
      }
    } catch {
      // Stream cancelled during bounded interruption or pipe-holder teardown.
    } finally {
      activeReaders.delete(reader)
      reader.releaseLock()
    }
  }
  const readStdout = capture(child.stdout, "stdout", process.stdout)
  const readStderr = capture(child.stderr, "stderr", process.stderr)
  const drainAll = Promise.all([readStdout, readStderr])
  let aborted = false
  let forced = false
  let graceTimer: ReturnType<typeof setTimeout> | undefined
  const abortedDone = Promise.withResolvers<void>()
  const onAbort = () => {
    if (aborted) return
    aborted = true
    killGroup("SIGTERM")
    graceTimer = setTimeout(() => {
      forced = true
      killGroup("SIGKILL")
      cancelReaders()
      abortedDone.resolve()
    }, graceMs)
  }
  options.signal.addEventListener("abort", onAbort, { once: true })
  if (options.signal.aborted) onAbort()
  let code: number | null = null
  try {
    const outcome = await Promise.race([
      child.exited.then((exitCode) => ({ kind: "exited" as const, exitCode })),
      abortedDone.promise.then(() => ({ kind: "forced" as const })),
    ])
    killGroup("SIGKILL")
    let exitTimer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      child.exited,
      new Promise<void>((resolve) => {
        exitTimer = setTimeout(resolve, 1_000)
      }),
    ])
    clearTimeout(exitTimer)
    let pipeTimer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      drainAll,
      new Promise<void>((resolve) => {
        pipeTimer = setTimeout(() => {
          cancelReaders()
          resolve()
        }, pipeDrainMs)
      }),
    ])
    clearTimeout(pipeTimer)
    const waitDeadline = performance.now() + 1_000
    while (groupExists(child.pid) && performance.now() < waitDeadline) await Bun.sleep(25)
    const lingering = groupExists(child.pid)
    const text = [chunks.stdout, chunks.stderr]
      .map((list) =>
        Buffer.concat(list)
          .toString()
          .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, ""),
      )
      .join("\n")
    if (aborted) {
      const notes = [
        forced ? "Interrupted (forced termination after grace period)" : "Interrupted",
        ...(lingering ? ["owned process group still alive after SIGKILL"] : []),
      ]
      return { code: null, output: `${text}\n${notes.join("; ")}` }
    }
    code = outcome.kind === "exited" ? outcome.exitCode : null
    if (lingering) return { code: null, output: `${text}\nowned process group still alive after exit` }
    return { code, output: text }
  } finally {
    clearTimeout(graceTimer)
    options.signal.removeEventListener("abort", onAbort)
    killGroup("SIGKILL")
    cancelReaders()
  }
}

function permissionRequirement(step: Step, result: Observation) {
  if (!step.prerequisite || !result.code) return
  if (step.id === "process-inspection" && result.code === 3) return "读取系统进程列表"
  if (step.id === "pty" && result.code === 3) return "创建真实终端"
  if (
    step.id === "dsh-sandbox" &&
    step.command[0] === "sandbox-exec" &&
    /sandbox_apply: (Operation not permitted|Permission denied)/i.test(result.output)
  )
    return "使用系统沙箱"
}

export async function runVerification(
  selection: Selection,
  execute: (step: Step) => Promise<Observation>,
  log = console.log,
) {
  const unchecked: string[] = []
  const passed = new Set<string>()
  let failed = false
  let blocked = false
  const permissions = new Map<string, string>()

  const unavailable = (step: Step, result: Observation) =>
    result.code === null ||
    (step.prerequisite && result.code !== 0) ||
    /Executable doesn't exist|Cannot find package ['"](?:playwright|@playwright\/test)|command not found|unable to determine executable/i.test(
      result.output,
    )

  const record = (step: Step, result: Observation) => {
    const requirement = permissionRequirement(step, result)
    if (requirement) {
      permissions.set(step.id, requirement)
      return
    }
    if (unavailable(step, result)) {
      blocked = true
      unchecked.push(`${step.id} (BLOCKED)`)
      log(
        `BLOCKED ${step.id}: required tools or host capabilities are unavailable; check the diagnostics and prerequisites`,
      )
      return
    }
    const reason = result.code === 0 ? evidenceFailure(step, result.output) : `exit ${result.code}`
    if (reason) {
      failed = true
      unchecked.push(`${step.id} (FAIL)`)
      log(`FAIL ${step.id}: ${reason}`)
      return
    }
    passed.add(step.id)
    log(`PASS ${step.id}`)
  }

  const runLine = (step: Step) => {
    if (step.prerequisite && step.command.includes("-e")) return log(`RUN ${step.id} [${step.cwd ?? "."}]`)
    log(
      `RUN ${step.id} [${step.cwd ?? "."}]: ${[...step.command, ...(step.glob ? [step.glob] : [])].map((part) => JSON.stringify(part)).join(" ")}`,
    )
  }

  const batches: Step[][] = []
  for (const step of selection.steps) {
    const last = batches.at(-1)
    if (step.parallelGroup && last?.[0]?.parallelGroup === step.parallelGroup) last.push(step)
    else batches.push([step])
  }

  for (const batch of batches) {
    const parallel = batch.length > 1
    const runnable: Step[] = []
    for (const step of batch) {
      if (step.na) {
        log(`N/A ${step.id}: ${step.na}`)
        unchecked.push(`${step.id} (N/A)`)
        continue
      }
      const missing = step.requires?.filter((id) => !passed.has(id)) ?? []
      if (missing.length) {
        if (missing.every((id) => permissions.has(id))) {
          unchecked.push(`${step.id} (需要权限)`)
          continue
        }
        const reason = `requires successful ${missing.join(", ")}`
        blocked = true
        log(`BLOCKED ${step.id}: ${reason}`)
        unchecked.push(`${step.id} (BLOCKED: ${reason})`)
        continue
      }
      runLine(step)
      runnable.push(step)
    }
    if (!runnable.length) continue
    if (!parallel) {
      const step = runnable[0]
      if (!step) continue
      const result = await execute(step)
      if (result.code === null && result.output) log(`${step.id}: ${result.output}`)
      record(step, result)
      continue
    }
    const results = await Promise.all(runnable.map(async (step) => ({ step, result: await execute(step) })))
    for (const { step, result } of results) {
      if (result.code === null && result.output) log(`${step.id}: ${result.output}`)
      record(step, result)
    }
  }
  if (permissions.size) {
    log(`需要提升权限：${[...permissions.values()].join("、")}。请申请相应权限后重新执行本次验证。`)
  }
  const status = failed ? "FAIL" : blocked ? "BLOCKED" : permissions.size ? "ELEVATED_PERMISSION_REQUIRED" : "PASS"
  log(`RESULT: ${status} (${selection.scope})`)
  log(`Not Verified: ${[...unchecked, ...selection.notVerified].join("; ")}`)
  return failed ? 1 : blocked ? 2 : permissions.size ? 3 : 0
}

export function list(): void {
  console.log("Usage: scripts/ci/verify.sh <command> [options]")
  console.log("")
  console.log("Layers (pick the smallest layer that answers the question):")
  console.log("  run gate                  Static quality gates (L0): typecheck, lint, format, test isolation, CSS")
  console.log("  run unit                  Unit tests (L1), all packages in parallel")
  console.log("  run integration           Routine integration (L2a), default dev sandbox, no elevation")
  console.log("  run system                System integration (L2b), needs real PTY/OS sandbox/process table")
  console.log("  run e2e                   End-to-end (L3)")
  console.log("  run file <path> [--case '<suite > ... > test name>']   One exact test file / case")
  console.log("")
  console.log("Packages per layer:")
  console.log(
    `  unit:        ${planLayer("unit", "all")
      .map(({ pkg }) => pkg)
      .join(", ")}`,
  )
  console.log(
    `  integration: ${routineIntegration("all")
      .map(({ cwd }) => cwd?.replace("packages/", ""))
      .join(", ")}`,
  )
  console.log("  system:      ellamaka-devtools, opencode, ellamaka-cordis")
  console.log(
    `  e2e:         ${planLayer("e2e", "all")
      .map(({ pkg }) => pkg)
      .join(", ")}`,
  )
  console.log("")
  console.log("Selectors: run <layer> --package <name> (not for gate); run file <path> [--case '<suite > ... > name>']")
  console.log("           --dry-run prints the planned steps without executing them")
  console.log("Legacy: gate, e2e, check --package <name> --layer <unit|integration|e2e>, check --file <path> [--case]")
  console.log(
    "CI only: job checks|slow|e2e. bun run ci:local prepares dependencies and Chromium before the applicable tests.",
  )
  console.log(
    "Prerequisites: repository-pinned Bun and frozen dependencies, Node and ripgrep; Playwright Chromium for App e2e; sandbox-exec (macOS) or the Linux DSH sandbox preparation for system.",
  )
  console.log("")
  console.log("Exit: 0 PASS, 1 FAIL, 2 BLOCKED, 3 ELEVATED_PERMISSION_REQUIRED (需要提升权限)")
  console.log("full verification steps:")
  for (const step of select(["full"]).steps)
    console.log(
      `  ${step.id}: ${step.command.join(" ")}${step.glob ? " " + step.glob : ""}${step.na ? ` (${step.na})` : ""}`,
    )
}

function packageCiNames() {
  const manifests = new Bun.Glob("packages/{*,sdk/*}/package.json").scanSync({ cwd: root })
  return [...manifests].flatMap((file) => {
    const pkg: { name: string; scripts?: Record<string, string> } = JSON.parse(readFileSync(join(root, file), "utf8"))
    return pkg.scripts?.["test:ci"] ? [pkg.name] : []
  })
}

async function main(args: string[]) {
  if (args.length === 1 && (args[0] === "--list" || args[0] === "--help")) {
    list()
    return 0
  }
  if (args.length === 1 && args[0] === "--print-local-steps") {
    console.log(
      select(["ci-local"])
        .steps.map(({ id }) => id)
        .join("\n"),
    )
    return 0
  }
  const dryRun = args.includes("--dry-run")
  const effective = args.filter((arg) => arg !== "--dry-run")
  let selection: Selection
  try {
    selection = select(effective)
  } catch (error) {
    console.error(`FAIL: ${error instanceof Error ? error.message : "invalid verification arguments"}`)
    console.error("Not Verified: no verification steps selected or executed")
    return 1
  }
  if (dryRun) {
    console.log(`Plan: ${selection.scope}`)
    for (const step of selection.steps) {
      const command = [...step.command, ...(step.glob ? [step.glob] : [])].map((part) => JSON.stringify(part)).join(" ")
      console.log(
        `  ${step.id} [${step.cwd ?? "."}]: ${command}${step.na ? ` (N/A: ${step.na})` : ""}${step.requires ? ` (requires: ${step.requires.join(", ")})` : ""}${step.parallelGroup ? ` (parallel: ${step.parallelGroup})` : ""}`,
      )
    }
    console.log(`Not Verified: ${selection.notVerified.join("; ")}`)
    return 0
  }
  selection.steps = selection.steps.map((step) =>
    step.cases === "turbo" ? { ...step, expectedPackages: packageCiNames() } : step,
  )
  const envSha = process.env.ELLAMAKA_VERIFY_CANDIDATE_SHA
  const envState = process.env.ELLAMAKA_VERIFY_CANDIDATE_STATE
  let sha: string
  let stateLabel: string
  if (envSha !== undefined || envState !== undefined) {
    if (!envSha || !/^[0-9a-f]{40}$/.test(envSha)) throw new Error("Invalid ELLAMAKA_VERIFY_CANDIDATE_SHA metadata")
    if (envState !== "clean" && envState !== "dirty-snapshot")
      throw new Error("Invalid ELLAMAKA_VERIFY_CANDIDATE_STATE metadata")
    sha = envSha
    stateLabel = envState === "clean" ? "clean (snapshot)" : "dirty-snapshot (local debug, not formal evidence)"
  } else {
    const identity = Bun.spawnSync(["git", "--no-optional-locks", "-C", root, "rev-parse", "--verify", "HEAD"])
    const worktree = Bun.spawnSync(["git", "--no-optional-locks", "-C", root, "status", "--porcelain"])
    if (identity.exitCode !== 0 || worktree.exitCode !== 0)
      throw new Error("Cannot confirm the source checkout and candidate identity")
    sha = identity.stdout.toString().trim()
    stateLabel = worktree.stdout.length ? "dirty (local debug, not formal evidence)" : "clean"
  }
  console.log(`Candidate: ${sha} | ${stateLabel} | ${process.platform}/${process.arch} | ${root}`)
  const parent = realpathSync(resolve(process.env.ELLAMAKA_VERIFY_TEMP_PARENT ?? tmpdir()))
  if (parent === root || parent.startsWith(root + "/"))
    throw new Error("Verification scratch root must be outside the checkout")
  const run = mkdtempSync(join(parent, "ellamaka-verify-"))
  const home = join(run, "home")
  for (const part of [home, join(run, "tmp"), join(run, "cache")]) mkdirSync(part, { mode: 0o700 })
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    LANG: "C",
    LC_ALL: "C",
    HOME: home,
    TMPDIR: join(run, "tmp"),
    XDG_CACHE_HOME: join(run, "cache"),
    CI: "true",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    ELECTRON_SKIP_BINARY_DOWNLOAD: "1",
    TURBO_TELEMETRY_DISABLED: "1",
    TURBO_CACHE_DIR: join(run, "cache", "turbo"),
    ELLAMAKA_TEST_RESULTS_DIR: join(run, "junit"),
    WOPAL_HOME: join(home, "not-a-product-home"),
    GIT_TERMINAL_PROMPT: "0",
    HUSKY: "0",
    PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(parent, "ellamaka-playwright-browsers"),
  }
  const launchSignal = new AbortController()
  const interrupt = () => launchSignal.abort()
  process.on("SIGINT", interrupt)
  process.on("SIGTERM", interrupt)
  let result: number | undefined
  try {
    result = await runVerification(selection, async (step) => {
      if (launchSignal.signal.aborted) return { code: null, output: "Interrupted" }
      if (!step.prerequisite && !existsSync(join(root, "node_modules")))
        return { code: null, output: "Install dependencies with bun install --frozen-lockfile first" }
      try {
        const cwd = join(root, step.cwd ?? "")
        const paths = step.glob ? [...new Bun.Glob(step.glob).scanSync({ cwd })].sort() : []
        if (step.glob && !paths.length) return { code: 1, output: "No test files match the configured root test scope" }
        return await executeProcessStep(step, { cwd, env, signal: launchSignal.signal, globPaths: paths })
      } catch (error) {
        const message = error instanceof Error ? error.message : "Cannot execute step"
        console.error(message)
        return { code: null, output: message }
      }
    })
    return result
  } finally {
    process.off("SIGINT", interrupt)
    process.off("SIGTERM", interrupt)
    if (result === 0 || result === 3) rmSync(run, { recursive: true, force: true })
    else console.error(`Preserved verification resources: ${run}`)
  }
}

if (import.meta.main) {
  try {
    process.exitCode = await main(Bun.argv.slice(2))
  } catch (error) {
    console.error(`BLOCKED: ${error instanceof Error ? error.message : "verification could not start"}`)
    console.error("Not Verified: required steps could not run")
    process.exitCode = 2
  }
}
