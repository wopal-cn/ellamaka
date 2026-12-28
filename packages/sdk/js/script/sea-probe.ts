import { execFileSync } from "node:child_process"
import {
  chmodSync,
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { build } from "esbuild"
import { readTarballEntries } from "../../../ellamaka-release/src/npm/content"
import { probeEnvironment } from "./probe-environment"
import { assertRuntimeProbe } from "./runtime-verdict"

export type ProbeMode = "default" | "workerPath" | "workerCode"

const IN_FLIGHT_START_TIMEOUT_MS = 4_000
const IN_FLIGHT_ABORT_TIMEOUT_MS = 4_000
const DISPOSE_TIMEOUT_MS = 2_000
const PROBE_SUBPROCESS_TIMEOUT_MS = 45_000
const BUILD_CMD_TIMEOUT_MS = 60_000

/**
 * Shared writable probe body used by both Node (`default` / `workerPath` /
 * `workerCode`) and zero-sidecar SEA consumers so every mode enforces the
 * exact same assertions without duplicated logic.
 *
 * In-flight cancellation uses a FIFO-gated controlled `gh` route (`issues/998`)
 * plus a `Worker.prototype.postMessage` observer: abort fires only after the
 * `request` message has been dispatched and `gh` has actually started while
 * the call is still unsettled, then asserts that `{ type: "abort", id }` was
 * posted for the same request ID, the call ended with HTTP 499 and no data
 * before the FIFO was released, and a follow-up request succeeds.
 */
function sharedWritableProbeBody(): string {
  return [
    "function raceTimeout(promise, ms, message) {",
    "  let timer",
    "  const timeout = new Promise((_, reject) => {",
    "    timer = setTimeout(() => reject(new Error(message)), ms)",
    "    timer.unref?.()",
    "  })",
    "  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))",
    "}",
    "async function disposeClient(local, workers, timeoutMs) {",
    "  const disposal = local.dispose()",
    "  disposal.catch(() => {})",
    "  try {",
    "    await raceTimeout(disposal, timeoutMs, `timed out after ${timeoutMs}ms waiting for local.dispose()`)",
    "  } catch (error) {",
    "    await Promise.allSettled([...workers].map((worker) => worker.terminate()))",
    "    throw error",
    "  }",
    "}",
    "function releaseFifo(fifoPath) {",
    "  let fd",
    "  try {",
    "    fd = openSync(fifoPath, fsConstants.O_WRONLY | fsConstants.O_NONBLOCK)",
    '    writeSync(fd, "go\\n")',
    "  } catch {",
    "    // No reader left (subprocess already exited or was terminated on abort).",
    "  } finally {",
    "    if (fd !== undefined) { try { closeSync(fd) } catch {} }",
    "  }",
    "}",
    "function waitForLine(fifoPath) {",
    '  const stream = createReadStream(fifoPath, { encoding: "utf8" })',
    "  const promise = new Promise((resolve, reject) => {",
    '    stream.once("data", () => { stream.destroy(); resolve("started") })',
    '    stream.once("end", () => resolve("eof"))',
    '    stream.once("error", reject)',
    "  })",
    "  promise.catch(() => {})",
    "  return {",
    "    promise,",
    "    close() {",
    "      releaseFifo(fifoPath)",
    "      stream.destroy()",
    "    },",
    "  }",
    "}",
    "async function runWritable(home, directory, workerOptions, startedFifo, releaseFifoPath) {",
    "  const events = []",
    "  const workers = new Set()",
    "  const originalPostMessage = Worker.prototype.postMessage",
    "  Worker.prototype.postMessage = function (message, ...rest) {",
    '    if (this && typeof this.terminate === "function") workers.add(this)',
    "    if (message && typeof message === 'object') {",
    "      events.push({ type: message.type, id: message.id, url: message.request?.url })",
    "    }",
    "    return originalPostMessage.call(this, message, ...rest)",
    "  }",
    "  let local",
    "  let verdict",
    "  let primaryError",
    "  let teardownError",
    "  try {",
    "    local = await createEllamakaLocalClient({ wopalHome: home, directory, ...workerOptions })",
    "    const space = local.client.wopalSpace.space",
    '    const id = "0c0d48ed-7292-491d-b4ce-0f881171cab1"',
    '    const before = await space.df.status({ name: "demo-space" })',
    "    const created = await space.df.create({",
    '      name: "demo-space", id, projectId: "projects/app", title: "Node delivery",',
    '      workflowMode: "plan",',
    '      source: { kind: "issue", locator: "issue:github.com/owner/repo#1" },',
    '      planIds: ["2026-01-02-example"],',
    "      expectedRevision: before.data?.revision ?? null,",
    "      confirm: true,",
    "    })",
    '    const plans = await space.plan.list({ name: "demo-space" })',
    '    const plan = await space.plan.view({ name: "demo-space", projectId: "projects/app", planName: "2026-01-02-example" })',
    '    const proposals = await space.proposal.list({ name: "demo-space", projectId: "projects/app" })',
    '    const proposal = await space.proposal.view({ name: "demo-space", projectId: "projects/app", proposalName: "2026-01-02-example" })',
    '    const issues = await space.issue.list({ name: "demo-space", projectId: "projects/app" })',
    '    const issue = await space.issue.view({ name: "demo-space", projectId: "projects/app", number: 1 })',
    '    const issueFailure = await space.issue.view({ name: "demo-space", projectId: "projects/app", number: 999 })',
    '    const status = await space.df.status({ name: "demo-space" })',
    "    const spaces = await space.list()",
    "    const ontologies = await local.client.wopalSpace.ontology.list()",
    '    const setup = await local.request("/wopal-space/setup/inspect")',
    "    const setupBody = await setup.json()",
    "    const preAbort = new AbortController()",
    "    preAbort.abort()",
    "    let preAborted = false",
    "    try {",
    '      await local.request("/wopal-space/spaces", { signal: preAbort.signal })',
    "    } catch (error) {",
    '      preAborted = error?.name === "AbortError"',
    "    }",
    "    let inFlightAborted = false",
    "    const inFlight = new AbortController()",
    "    let settled = false",
    "    const started = waitForLine(startedFifo)",
    "    try {",
    '      const cancelledCall = space.issue.view({ name: "demo-space", projectId: "projects/app", number: 998 }, { signal: inFlight.signal }).finally(() => { settled = true })',
    "      cancelledCall.catch(() => {})",
    "      const first = await raceTimeout(",
    '        Promise.race([started.promise, cancelledCall.then(() => "settled-early", () => "settled-early")]),',
    `        ${IN_FLIGHT_START_TIMEOUT_MS},`,
    '        "timed out waiting for in-flight request to start",',
    "      )",
    '      if (first === "started") {',
    '        const dispatched = events.find((entry) => entry.type === "request" && typeof entry.url === "string" && entry.url.includes("number=998"))',
    "        const settledAtAbort = settled",
    "        inFlight.abort()",
    "        const cancelledResult = await raceTimeout(",
    "          cancelledCall,",
    `          ${IN_FLIGHT_ABORT_TIMEOUT_MS},`,
    '          "timed out waiting for aborted in-flight request to settle",',
    "        )",
    '        const abortPosted = Boolean(dispatched && events.some((entry) => entry.type === "abort" && entry.id === dispatched.id))',
    "        const afterAbort = await raceTimeout(",
    "          space.list(),",
    `          ${IN_FLIGHT_ABORT_TIMEOUT_MS},`,
    '          "timed out waiting for follow-up request after abort",',
    "        )",
    "        inFlightAborted =",
    "          Boolean(dispatched) &&",
    "          !settledAtAbort &&",
    "          abortPosted &&",
    "          cancelledResult.response?.status === 499 &&",
    "          cancelledResult.data === undefined &&",
    "          afterAbort.data?.items?.length === 1",
    "      }",
    "    } finally {",
    "      inFlight.abort()",
    "      started.close()",
    "      releaseFifo(releaseFifoPath)",
    "    }",
    "    const removed = await space.df.remove({",
    '      name: "demo-space", id,',
    "      expectedRevision: created.data?.revision ?? null,",
    '      reason: "abandoned", confirm: true,',
    "    })",
    "    verdict = {",
    "      created: created.data?.nodeId ?? null,",
    "      plans: plans.data?.items?.length ?? -1,",
    "      hasPlan: plans.data?.items?.[0]?.activeDeliveries?.some((entry) => entry.id === id) ?? false,",
    '      planDocument: (plan.data?.document ?? "").includes("Example plan"),',
    "      proposals: proposals.data?.items?.length ?? -1,",
    "      proposalVersion: proposal.data?.sourceVersion?.kind ?? null,",
    "      issued: issues.data?.items?.length ?? -1,",
    "      issueTitle: issue.data?.title ?? null,",
    "      issueError: issueFailure.error?.data?.code ?? issueFailure.error?.code ?? null,",
    "      matched: status.data?.matchedNodeIds?.includes(id) ?? false,",
    "      spaces: spaces.data?.items?.length ?? -1,",
    "      ontologies: ontologies.data?.items?.length ?? -1,",
    "      setupRejected: setupBody?.data?.code ?? null,",
    "      preAborted,",
    "      inFlightAborted,",
    "      removed: removed.data?.graph?.nodes?.length ?? -1,",
    "    }",
    "  } catch (error) {",
    "    primaryError = error",
    "    throw error",
    "  } finally {",
    "    Worker.prototype.postMessage = originalPostMessage",
    "    if (local) {",
    "      try {",
    `        await disposeClient(local, workers, ${DISPOSE_TIMEOUT_MS})`,
    "      } catch (disposeError) {",
    "        teardownError = disposeError",
    "        if (primaryError) console.error(disposeError)",
    "      }",
    "    }",
    "  }",
    "  if (teardownError) throw teardownError",
    "  const afterDispose = await local.client.wopalSpace.space.list()",
    "  console.log(JSON.stringify({ ...verdict, disposedRejected: afterDispose.error?.name ?? null }))",
    "}",
  ].join("\n")
}

/**
 * Shared Node runtime probe entry source for `default`, `workerPath`, and
 * `workerCode` modes.
 */
export function runtimeProbeSource(mode: ProbeMode): string {
  const imports = [
    'import { closeSync, constants as fsConstants, createReadStream, openSync, readFileSync, writeSync } from "node:fs"',
    'import { fileURLToPath } from "node:url"',
    'import { Worker } from "node:worker_threads"',
    'import { createEllamakaLocalClient } from "@wopal/ellamaka-sdk/local"',
  ]
  const invocation =
    mode === "workerCode"
      ? [
          "const [home, directory, startedFifo, releaseFifoPath, workerArg] = process.argv.slice(2)",
          'const workerOptions = { workerCode: readFileSync(fileURLToPath(workerArg), "utf8") }',
        ]
      : mode === "workerPath"
        ? [
            "const [home, directory, startedFifo, releaseFifoPath, workerArg] = process.argv.slice(2)",
            "const workerOptions = { workerPath: new URL(workerArg) }",
          ]
        : ["const [home, directory, startedFifo, releaseFifoPath] = process.argv.slice(2)", "const workerOptions = {}"]

  return [
    ...imports,
    sharedWritableProbeBody(),
    ...invocation,
    "runWritable(home, directory, workerOptions, startedFifo, releaseFifoPath).catch((error) => { console.error(error); process.exitCode = 1 })",
  ].join("\n")
}

/**
 * SEA entry reusing `sharedWritableProbeBody()` for the writable probe and
 * adding only SEA-specific `--read-only-query` and `--write-then-delete` modes.
 */
function seaProbeEntrySource(): string {
  return [
    'import { closeSync, constants as fsConstants, createReadStream, openSync, unlinkSync, writeFileSync, writeSync } from "node:fs"',
    'import { join } from "node:path"',
    'import { getAsset } from "node:sea"',
    'import { Worker } from "node:worker_threads"',
    'import { createEllamakaLocalClient } from "@wopal/ellamaka-sdk/local"',
    sharedWritableProbeBody(),
    "const args = process.argv.slice(2)",
    "async function runWriteThenDelete(targets) {",
    "  const results = []",
    "  let anySucceeded = false",
    "  for (const dir of targets) {",
    "    const file = join(dir, `.ellamaka-write-probe-${process.pid}-${Date.now()}-${results.length}`)",
    "    try {",
    '      writeFileSync(file, "transient")',
    "      unlinkSync(file)",
    "      anySucceeded = true",
    "      results.push({ dir, wroteAndDeleted: true, code: null })",
    "    } catch (error) {",
    "      results.push({ dir, wroteAndDeleted: false, code: error?.code ?? String(error) })",
    "    }",
    "  }",
    "  console.log(JSON.stringify({ results }))",
    "  if (!anySucceeded) process.exitCode = 1",
    "}",
    "async function runReadOnlyQuery(home, directory) {",
    '  const local = await createEllamakaLocalClient({ wopalHome: home, directory, workerCode: getAsset("local-worker.cjs", "utf8") })',
    "  try {",
    "    const space = local.client.wopalSpace.space",
    "    const spaces = await space.list()",
    "    const ontologies = await local.client.wopalSpace.ontology.list()",
    '    const status = await space.df.status({ name: "demo-space" })',
    '    const plans = await space.plan.list({ name: "demo-space" })',
    '    const plan = await space.plan.view({ name: "demo-space", projectId: "projects/app", planName: "2026-01-02-example" })',
    '    const proposals = await space.proposal.list({ name: "demo-space", projectId: "projects/app" })',
    '    const proposal = await space.proposal.view({ name: "demo-space", projectId: "projects/app", proposalName: "2026-01-02-example" })',
    '    const issues = await space.issue.list({ name: "demo-space", projectId: "projects/app" })',
    '    const issue = await space.issue.view({ name: "demo-space", projectId: "projects/app", number: 1 })',
    '    const setup = await local.request("/wopal-space/setup/inspect")',
    "    const setupBody = await setup.json()",
    "    console.log(JSON.stringify({",
    "      spaces: spaces.data?.items?.length ?? -1,",
    "      ontologies: ontologies.data?.items?.length ?? -1,",
    "      graphNodes: status.data?.graph?.nodes?.length ?? -1,",
    "      plans: plans.data?.items?.length ?? -1,",
    '      planDocument: (plan.data?.document ?? "").includes("Example plan"),',
    "      proposals: proposals.data?.items?.length ?? -1,",
    "      proposalVersion: proposal.data?.sourceVersion?.kind ?? null,",
    "      issued: issues.data?.items?.length ?? -1,",
    "      issueTitle: issue.data?.title ?? null,",
    "      setupRejected: setupBody?.data?.code ?? null,",
    "    }))",
    "  } finally {",
    "    await local.dispose()",
    "  }",
    "}",
    "async function main() {",
    '  if (args[0] === "--write-then-delete") return runWriteThenDelete(args.slice(1))',
    '  if (args[0] === "--read-only-query") return runReadOnlyQuery(args[1], args[2])',
    '  return runWritable(args[0], args[1], { workerCode: getAsset("local-worker.cjs", "utf8") }, args[2], args[3])',
    "}",
    "main().catch((error) => { console.error(error); process.exitCode = 1 })",
  ].join("\n")
}

interface AbortFixture {
  env: Record<string, string>
  startedFifo: string
  releaseFifo: string
  cleanup: () => void
}

/**
 * Wrap the controlled `gh` stub with a FIFO-gated `issues/998` route so
 * in-flight cancellation waits deterministically until the Worker has invoked
 * `gh`, with zero fixed sleeps and zero edits to `consumer-probe.ts`.
 */
function createAbortFixture(fixtureRoot: string, hostEnv: NodeJS.ProcessEnv): AbortFixture {
  const baseEnv = probeEnvironment(fixtureRoot, hostEnv)
  const dir = mkdtempSync(join(tmpdir(), "ellamaka-abort-fifo-"))
  const binDir = join(dir, "bin")
  mkdirSync(binDir)
  const startedFifo = join(dir, "started.fifo")
  const releaseFifo = join(dir, "release.fifo")
  execFileSync("mkfifo", [startedFifo, releaseFifo])
  const baseGh = join(fixtureRoot, "bin", "gh")
  const wrapperGh = join(binDir, "gh")
  writeFileSync(
    wrapperGh,
    [
      "#!/bin/sh",
      "set -eu",
      'case "${2:-}" in',
      "  */issues/998)",
      `    exec 3<> ${JSON.stringify(releaseFifo)}`,
      `    printf 'started\\n' > ${JSON.stringify(startedFifo)}`,
      "    read -r _ <&3 || true",
      "    exec 3>&-",
      `    printf '%s' '{"number":998,"title":"Slow issue","state":"open","updated_at":"2026-01-01T00:00:00Z","created_at":"2026-01-01T00:00:00Z","html_url":"https://github.com/owner/repo/issues/998","body":"Body","labels":[]}'`,
      "    ;;",
      "  *)",
      `    exec ${JSON.stringify(baseGh)} "$@"`,
      "    ;;",
      "esac",
      "",
    ].join("\n"),
  )
  chmodSync(wrapperGh, 0o755)
  return {
    env: { ...baseEnv, PATH: [binDir, baseEnv.PATH].filter(Boolean).join(delimiter) },
    startedFifo,
    releaseFifo,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  }
}

const READ_ONLY_GH_STUB = `#!/bin/sh
set -eu
case "$2" in
  */issues/1)
    printf '%s' '{"number":1,"title":"Controlled issue","state":"open","updated_at":"2026-01-01T00:00:00Z","created_at":"2026-01-01T00:00:00Z","html_url":"https://github.com/owner/repo/issues/1","body":"Body","labels":[]}'
    ;;
  */issues\\?*)
    printf '%s' '[{"number":1,"title":"Controlled issue","state":"open","updated_at":"2026-01-01T00:00:00Z","created_at":"2026-01-01T00:00:00Z","html_url":"https://github.com/owner/repo/issues/1","body":"Body","labels":[]}]'
    ;;
  *)
    echo "unexpected read-only gh request" >&2
    exit 1
    ;;
esac
`

function setTreeWritable(target: string, writable: boolean): void {
  const stat = lstatSync(target)
  if (stat.isSymbolicLink()) return
  if (stat.isDirectory()) {
    if (writable) chmodSync(target, 0o755)
    for (const entry of readdirSync(target)) setTreeWritable(join(target, entry), writable)
    if (!writable) chmodSync(target, 0o555)
    return
  }
  chmodSync(target, writable ? 0o644 : stat.mode & 0o111 ? 0o555 : 0o444)
}

function escapeSbpl(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')
}

function canUseSandboxExec(): boolean {
  if (process.platform !== "darwin") return false
  const probe = Bun.spawnSync(["sandbox-exec", "-p", "(version 1)(allow default)", "/usr/bin/true"], {
    stdout: "pipe",
    stderr: "pipe",
    timeout: 10_000,
  })
  return probe.exitCode === 0
}

function buildReadOnlyFixture(root: string, hostEnv: NodeJS.ProcessEnv) {
  const userHome = join(root, "home")
  const wopalHome = join(root, "wopal-home")
  const ontology = join(wopalHome, "ontologies", "test-onto")
  const space = join(root, "space")
  const worktree = join(space, ".wopal")
  const origin = join(root, "origin.git")
  const bin = join(root, "bin")
  const ghConfig = join(root, "gh-config")
  const roCwd = join(root, "cwd")
  const roTmp = join(root, "tmp")
  const gitConfig = join(root, "gitconfig")
  const planName = "2026-01-02-example"
  const issueLocator = "issue:github.com/owner/repo#1"

  for (const dir of [userHome, wopalHome, ontology, space, bin, ghConfig, roCwd, roTmp]) {
    mkdirSync(dir, { recursive: true })
  }
  writeFileSync(join(bin, "gh"), READ_ONLY_GH_STUB)
  chmodSync(join(bin, "gh"), 0o555)
  writeFileSync(gitConfig, "")

  const env: Record<string, string> = {
    PATH: [bin, hostEnv.PATH].filter(Boolean).join(delimiter),
    HOME: userHome,
    WOPAL_HOME: wopalHome,
    GH_CONFIG_DIR: ghConfig,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: gitConfig,
    GIT_AUTHOR_NAME: "ReadOnly Probe",
    GIT_AUTHOR_EMAIL: "probe@example.invalid",
    GIT_COMMITTER_NAME: "ReadOnly Probe",
    GIT_COMMITTER_EMAIL: "probe@example.invalid",
    TMPDIR: roTmp,
    ...(process.platform === "win32" ? { TEMP: roTmp, TMP: roTmp } : {}),
  }

  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-c", "init.defaultBranch=main", "-c", "protocol.file.allow=always", ...args], {
      cwd,
      env,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
      timeout: 30_000,
    }).trim()
  const write = (cwd: string, file: string, text: string) => {
    const absolute = join(cwd, file)
    mkdirSync(dirname(absolute), { recursive: true })
    writeFileSync(absolute, text)
  }

  git(ontology, "init", "-q", "-b", "main")
  write(
    ontology,
    "assembly/archetypes/coding.yaml",
    "version: 1\ntype: coding\nagents: []\nskills: []\nrules: []\ncommands: []\nplugins: {}\n",
  )
  git(ontology, "add", ".")
  git(ontology, "commit", "-qm", "assembly baseline")
  git(root, "clone", "--bare", ontology, origin)
  git(ontology, "remote", "add", "origin", origin)
  git(ontology, "fetch", "origin")
  git(space, "init", "-q", "-b", "main")
  write(
    space,
    ".wopal-space/space-meta.json",
    JSON.stringify(
      {
        version: 3,
        type: "coding",
        schema: "coding-space-schema.yaml",
        source: { ontology: "test-onto" },
        include: [],
        exclude: [],
      },
      null,
      2,
    ) + "\n",
  )
  write(
    space,
    `.wopal-space/plans/app/${planName}.md`,
    `# Example plan\n- **Format**: wopal-plan/v1\n- **Project ID**: projects/app\n- **Source**: ${issueLocator}\n\n## Implementation\n\n### Task one: Work\n- [x] Done\n`,
  )
  git(ontology, "branch", "space/demo-space")
  git(ontology, "worktree", "add", "--no-checkout", worktree, "space/demo-space")
  write(
    wopalHome,
    "config/settings.jsonc",
    JSON.stringify(
      {
        ontologies: { "test-onto": { path: ontology, upstream: origin, fork: false } },
        spaces: {
          "demo-space": {
            name: "demo-space",
            path: space,
            ontology: "test-onto",
            branch: "space/demo-space",
            type: "coding",
          },
        },
      },
      null,
      2,
    ) + "\n",
  )
  const project = join(space, "projects", "app")
  mkdirSync(project, { recursive: true })
  git(project, "init", "-q", "-b", "main")
  git(project, "remote", "add", "origin", "git@github.com:owner/repo.git")
  write(
    project,
    `docs/proposals/proposed/architecture/${planName}.md`,
    `# Example proposal\nStatus: approved\n- **Class**: architecture\n`,
  )

  return { env, userHome, wopalHome, space, roCwd, roTmp }
}

function assertReadOnlyProbeOutput(stdout: string): void {
  const text = stdout.trim()
  const result = JSON.parse(text.slice(text.lastIndexOf("\n") + 1)) as Record<string, unknown>
  const check = (condition: boolean, message: string) => {
    if (!condition) throw new Error(`SEA read-only query probe ${message}: ${stdout}`)
  }
  check(result.spaces === 1, "did not list the space")
  check(result.ontologies === 1, "did not list the ontology")
  check(result.graphNodes === 0, "expected an empty read-only Flow Graph")
  check(result.plans === 1 && result.planDocument === true, "did not read plan queries")
  check(
    result.proposals === 1 && (result.proposalVersion === "commit" || result.proposalVersion === "content"),
    "did not read proposal queries",
  )
  check(result.issued === 1 && result.issueTitle === "Controlled issue", "did not read issue queries")
  check(result.setupRejected === "LOCAL_OPERATION_UNSUPPORTED", "did not reject Setup on local transport")
}

function parseCounterexampleOutput(stdout: string): { dir: string; wroteAndDeleted: boolean; code: string | null }[] {
  const text = stdout.trim()
  const parsed = JSON.parse(text.slice(text.lastIndexOf("\n") + 1)) as {
    results: { dir: string; wroteAndDeleted: boolean; code: string | null }[]
  }
  return parsed.results
}

function describeExit(result: ReturnType<typeof Bun.spawnSync>, timeoutMs: number): string {
  if (result.exitCode === null && result.signalCode) {
    return `signal ${result.signalCode} (exceeded ${timeoutMs}ms timeout or terminated)`
  }
  return `exit ${String(result.exitCode)}`
}

function runCmd(command: string[], cwd: string): void {
  const result = Bun.spawnSync(command, {
    cwd,
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
    timeout: BUILD_CMD_TIMEOUT_MS,
  })
  if (result.exitCode !== 0) {
    throw new Error(`${command.join(" ")} failed with ${describeExit(result, BUILD_CMD_TIMEOUT_MS)}`)
  }
}

export interface NodeProbeOptions {
  nodeExec: string
  consumer: string
  fixtureRoot: string
  hostEnv: NodeJS.ProcessEnv
  workerFile?: string
  mode: ProbeMode
  label: string
}

export function runNodeProbe(options: NodeProbeOptions): void {
  const abortFixture = createAbortFixture(options.fixtureRoot, options.hostEnv)
  try {
    const space = join(options.fixtureRoot, "space")
    const probePath = join(options.consumer, `probe-${options.mode}.mjs`)
    writeFileSync(probePath, runtimeProbeSource(options.mode))
    const args = [
      options.nodeExec,
      probePath,
      abortFixture.env.WOPAL_HOME,
      space,
      abortFixture.startedFifo,
      abortFixture.releaseFifo,
    ]
    if (options.mode !== "default") {
      if (!options.workerFile) throw new Error(`workerFile is required for ${options.mode} probe`)
      args.push(pathToFileURL(options.workerFile).href)
    }
    const output = Bun.spawnSync(args, {
      cwd: options.consumer,
      env: abortFixture.env,
      stdout: "pipe",
      stderr: "inherit",
      timeout: PROBE_SUBPROCESS_TIMEOUT_MS,
    })
    if (output.exitCode !== 0) {
      throw new Error(`${options.label} failed with ${describeExit(output, PROBE_SUBPROCESS_TIMEOUT_MS)}`)
    }
    assertRuntimeProbe(options.label, output.stdout.toString())
  } finally {
    abortFixture.cleanup()
  }
}

export function extractLegacyWorkerFromTarball(tarballBytes: Uint8Array, destDir: string): string {
  const entry = readTarballEntries(tarballBytes).find((item) => item.path === "dist/local/worker.js")
  if (!entry) throw new Error("packed SDK tarball is missing dist/local/worker.js")
  mkdirSync(destDir, { recursive: true })
  const relocated = join(destDir, "worker.mjs")
  writeFileSync(relocated, entry.content)
  return relocated
}

export interface SeaProbeOptions {
  nodeExec: string
  consumer: string
  fixtureRoot: string
  tempDir: string
  repoRoot: string
  hostEnv: NodeJS.ProcessEnv
}

export interface SeaProbeResult {
  writeGuardMode: "sandbox-exec" | "readonly-chmod"
  guardedPaths: string[]
}

/**
 * Build a zero-sidecar Node SEA binary embedding `dist/local/worker.cjs` from
 * the installed consumer package, copy only that single executable into an
 * empty directory, then run:
 * 1. The writable business probe on `fixtureRoot`.
 * 2. A negative write-then-delete self-proof (writable control passes with 0
 *    leftover files; guarded run must deny every guarded path).
 * 3. An independent read-only SEA query probe across read-only `HOME`,
 *    `WOPAL_HOME`, relocated binary directory, `cwd`, platform temp dir, and
 *    Space directory.
 */
export async function runSeaProbe(options: SeaProbeOptions): Promise<SeaProbeResult> {
  const seaBuildDir = join(options.tempDir, "sea-build")
  const seaAloneDir = join(options.tempDir, "sea-alone")
  const roRoot = join(options.tempDir, "sea-readonly")
  const controlDir = join(options.tempDir, "sea-write-control")
  mkdirSync(seaBuildDir, { recursive: true })
  mkdirSync(seaAloneDir, { recursive: true })
  mkdirSync(controlDir, { recursive: true })

  const workerCjs = join(options.consumer, "node_modules/@wopal/ellamaka-sdk/dist/local/worker.cjs")
  const seaEntry = join(seaBuildDir, "entry.mjs")
  writeFileSync(seaEntry, seaProbeEntrySource())
  await build({
    entryPoints: [seaEntry],
    absWorkingDir: options.consumer,
    nodePaths: [join(options.consumer, "node_modules")],
    bundle: true,
    platform: "node",
    format: "cjs",
    outfile: join(seaBuildDir, "bundle.cjs"),
    external: ["node:*"],
  })

  const configPath = join(seaBuildDir, "sea-config.json")
  writeFileSync(
    configPath,
    JSON.stringify(
      {
        main: join(seaBuildDir, "bundle.cjs"),
        output: join(seaBuildDir, "sea-prep.blob"),
        assets: { "local-worker.cjs": workerCjs },
        disableExperimentalSEAWarning: true,
        useCodeCache: false,
        useSnapshot: false,
      },
      null,
      2,
    ) + "\n",
  )
  runCmd([options.nodeExec, "--experimental-sea-config", configPath], seaBuildDir)

  const binaryName = process.platform === "win32" ? "ellamaka-sdk-sea.exe" : "ellamaka-sdk-sea"
  const builtBinary = join(seaBuildDir, binaryName)
  cpSync(realpathSync(options.nodeExec), builtBinary)
  chmodSync(builtBinary, 0o755)
  const postjectArgs = [
    resolve(options.repoRoot, "node_modules/.bin/postject"),
    builtBinary,
    "NODE_SEA_BLOB",
    join(seaBuildDir, "sea-prep.blob"),
    "--sentinel-fuse",
    "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2",
  ]
  if (process.platform === "darwin") postjectArgs.push("--macho-segment-name", "NODE_SEA")
  runCmd(postjectArgs, seaBuildDir)
  if (process.platform === "darwin") runCmd(["codesign", "-f", "--sign", "-", builtBinary], seaBuildDir)

  const relocatedBinary = join(seaAloneDir, binaryName)
  cpSync(builtBinary, relocatedBinary)
  chmodSync(relocatedBinary, 0o755)
  if (JSON.stringify(readdirSync(seaAloneDir)) !== JSON.stringify([binaryName])) {
    throw new Error(`SEA relocation directory must contain only ${binaryName}`)
  }

  // 1. Writable business probe (zero sidecar directory).
  const abortFixture = createAbortFixture(options.fixtureRoot, options.hostEnv)
  try {
    const space = join(options.fixtureRoot, "space")
    const seaWritable = Bun.spawnSync(
      [relocatedBinary, abortFixture.env.WOPAL_HOME, space, abortFixture.startedFifo, abortFixture.releaseFifo],
      {
        cwd: seaAloneDir,
        env: abortFixture.env,
        stdout: "pipe",
        stderr: "inherit",
        timeout: PROBE_SUBPROCESS_TIMEOUT_MS,
      },
    )
    if (seaWritable.exitCode !== 0) {
      throw new Error(
        `SEA embedded writable consumer failed with ${describeExit(seaWritable, PROBE_SUBPROCESS_TIMEOUT_MS)}`,
      )
    }
    assertRuntimeProbe("SEA embedded writable consumer", seaWritable.stdout.toString())
  } finally {
    abortFixture.cleanup()
  }

  // 2. Build independent read-only fixture with distinct HOME and WOPAL_HOME.
  const ro = buildReadOnlyFixture(roRoot, options.hostEnv)
  const guardedPaths = [ro.userHome, ro.wopalHome, seaAloneDir, ro.roCwd, ro.roTmp, ro.space]
  const useSandbox = canUseSandboxExec()
  const writeGuardMode: SeaProbeResult["writeGuardMode"] = useSandbox ? "sandbox-exec" : "readonly-chmod"

  const runGuarded = (argv: string[]) => {
    if (useSandbox) {
      const denyWrites = [
        ...guardedPaths,
        realpathSync(tmpdir()),
        ...(process.platform === "darwin" ? ["/private/tmp"] : []),
      ]
        .filter((value, index, array) => array.indexOf(value) === index)
        .map((dir) => `(deny file-write* (subpath "${escapeSbpl(realpathSync(dir))}"))`)
      const installedLocalDir = realpathSync(dirname(workerCjs))
      const profile = [
        "(version 1)",
        "(allow default)",
        ...denyWrites,
        `(deny file-read* (subpath "${escapeSbpl(installedLocalDir)}"))`,
      ].join("")
      return Bun.spawnSync(["sandbox-exec", "-p", profile, ...argv], {
        cwd: ro.roCwd,
        env: ro.env,
        stdout: "pipe",
        stderr: "pipe",
        timeout: PROBE_SUBPROCESS_TIMEOUT_MS,
      })
    }
    return Bun.spawnSync(argv, {
      cwd: ro.roCwd,
      env: ro.env,
      stdout: "pipe",
      stderr: "pipe",
      timeout: PROBE_SUBPROCESS_TIMEOUT_MS,
    })
  }

  try {
    // 2a. Writable control: write-then-delete succeeds and leaves zero files behind.
    const controlBefore = readdirSync(controlDir)
    const controlRun = Bun.spawnSync([relocatedBinary, "--write-then-delete", controlDir], {
      cwd: controlDir,
      env: ro.env,
      stdout: "pipe",
      stderr: "inherit",
      timeout: PROBE_SUBPROCESS_TIMEOUT_MS,
    })
    const controlAfter = readdirSync(controlDir)
    if (controlRun.exitCode !== 0) {
      throw new Error(
        `write-then-delete writable control unexpectedly failed (${describeExit(controlRun, PROBE_SUBPROCESS_TIMEOUT_MS)}): ${controlRun.stdout.toString()}`,
      )
    }
    const controlResults = parseCounterexampleOutput(controlRun.stdout.toString())
    if (!controlResults[0]?.wroteAndDeleted || JSON.stringify(controlBefore) !== JSON.stringify(controlAfter)) {
      throw new Error("write-then-delete writable control did not prove snapshot-blind transient write")
    }

    // 2b. Apply OS write blocking when using chmod fallback.
    if (!useSandbox) {
      if (process.platform === "win32") {
        throw new Error(
          "Windows read-only SEA write-blocking probe is not yet implemented (only macOS sandbox-exec and Unix read-only chmod are supported)",
        )
      }
      for (const dir of guardedPaths) setTreeWritable(dir, false)
    }

    // 2c. Negative self-proof: under the exact active guard, write-then-delete must fail on EVERY guarded path.
    const blockedRun = runGuarded([relocatedBinary, "--write-then-delete", ...guardedPaths])
    if (blockedRun.exitCode === null) {
      throw new Error(
        `read-only write guard (${writeGuardMode}) write-then-delete terminated unexpectedly (${describeExit(blockedRun, PROBE_SUBPROCESS_TIMEOUT_MS)})`,
      )
    }
    if (blockedRun.exitCode === 0) {
      throw new Error(
        `read-only write guard (${writeGuardMode}) failed to block write-then-delete: ${blockedRun.stdout.toString()}`,
      )
    }
    const blockedResults = parseCounterexampleOutput(blockedRun.stdout.toString())
    if (blockedResults.length !== guardedPaths.length) {
      throw new Error(`write-then-delete counterexample did not test all ${guardedPaths.length} guarded paths`)
    }
    for (const entry of blockedResults) {
      if (entry.wroteAndDeleted) {
        throw new Error(`write guard (${writeGuardMode}) allowed transient write in ${entry.dir}`)
      }
      if (!entry.code || !["EACCES", "EPERM", "EROFS"].includes(entry.code)) {
        throw new Error(`unexpected denial code for ${entry.dir}: ${String(entry.code)}`)
      }
    }

    // 2d. Independent read-only real SEA query probe under the verified guard.
    const seaReadOnly = runGuarded([relocatedBinary, "--read-only-query", ro.wopalHome, ro.space])
    if (seaReadOnly.exitCode !== 0) {
      throw new Error(
        `SEA read-only query probe failed under ${writeGuardMode} (${describeExit(seaReadOnly, PROBE_SUBPROCESS_TIMEOUT_MS)}):\n${seaReadOnly.stderr.toString()}`,
      )
    }
    assertReadOnlyProbeOutput(seaReadOnly.stdout.toString())

    if (JSON.stringify(readdirSync(seaAloneDir)) !== JSON.stringify([binaryName])) {
      throw new Error(`SEA relocation directory changed during execution: ${readdirSync(seaAloneDir).join(", ")}`)
    }
  } finally {
    if (!useSandbox && process.platform !== "win32") {
      for (const dir of guardedPaths) {
        try {
          setTreeWritable(dir, true)
        } catch {
          // Best-effort restore so outer temp cleanup can succeed.
        }
      }
    }
  }

  return { writeGuardMode, guardedPaths }
}
