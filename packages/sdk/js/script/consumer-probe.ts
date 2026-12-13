#!/usr/bin/env bun
/**
 * Installed-package consumer probe.
 *
 * Resolves the generated SDK from an arbitrary installed consumer directory
 * (never from this source tree), then drives the ten development-flow and
 * read-only query operations through the trusted-local Worker and, when a
 * repository is supplied, through a real HTTP Server. The same entry serves
 * the pre-release tarball verification and the post-release registry check.
 *
 * Every GitHub read is served by a controlled `gh` stub placed first on PATH,
 * and product processes run with a fixture-owned environment, so
 * the probe neither reads a real login nor reaches the real GitHub API.
 *
 * Usage:
 *   bun script/consumer-probe.ts --consumer <dir> --version <version> [--repo <repo>] [--port <n>] [--keep-fixture]
 *
 * With `--keep-fixture` the isolated environment is left in place and only its root
 * is printed as a final `fixture <root>` line, so a Node or SEA consumer can
 * exercise the exact same Space instead of building a second one.
 */
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { isDeepStrictEqual } from "node:util"
import { probeEnvironment } from "./probe-environment"

type Args = { consumer: string; version: string; repo?: string; port?: number; keep: boolean }

function parseArgs(argv: string[]): Args {
  const values: Partial<Args> = {}
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]
    if (flag === "--consumer") values.consumer = argv[++index]
    else if (flag === "--version") values.version = argv[++index]
    else if (flag === "--repo") values.repo = argv[++index]
    else if (flag === "--port") values.port = Number(argv[++index])
    else if (flag === "--keep-fixture") values.keep = true
    else throw new Error(`unknown argument: ${flag}`)
  }
  if (!values.consumer || !values.version) throw new Error("--consumer and --version are required")
  if (values.port !== undefined && (!Number.isInteger(values.port) || values.port < 1 || values.port > 65535))
    throw new Error("--port must be a valid port")
  return { keep: false, ...values } as Args
}

const nodeId = "0c0d48ed-7292-491d-b4ce-0f881171cab1"
const httpNodeId = "6d1f9c2a-4b3e-4c8d-9a51-2f6a7b8c9d01"
const planName = "2026-01-02-example"
const issueLocator = "issue:github.com/owner/repo#1"

/**
 * A `gh` stub answering only the two reads this probe performs. It records each
 * call so the run can prove the remote was used instead of a real login.
 */
const ghStub = `#!/bin/sh
set -eu
if [ "\${GITHUB_TOKEN+x}\${GH_TOKEN+x}\${GH_ENTERPRISE_TOKEN+x}\${GITHUB_ENTERPRISE_TOKEN+x}\${GITHUB_API_TOKEN+x}\${OPENAI_API_KEY+x}\${AWS_SECRET_ACCESS_KEY+x}" != "" ] ||
   [ "$HOME" != "$WOPAL_HOME" ] || [ "$GH_CONFIG_DIR" != "\${WOPAL_HOME%/*}/gh-config" ]; then
  echo "controlled gh received a non-isolated environment" >&2
  exit 1
fi
case "$2" in
  */issues/1)
    printf '%s\\n' "$2" >> "$PROBE_GH_LOG"
    printf '%s' '{"number":1,"title":"Controlled issue","state":"open","updated_at":"2026-01-01T00:00:00Z","created_at":"2026-01-01T00:00:00Z","html_url":"https://github.com/owner/repo/issues/1","body":"Body","labels":[]}'
    ;;
  */issues/999)
    printf '%s\\n' "$2" >> "$PROBE_GH_LOG"
    echo "HTTP 502: Bad Gateway" >&2
    exit 1
    ;;
  */issues\\?*)
    printf '%s\\n' "$2" >> "$PROBE_GH_LOG"
    printf '%s' '[{"number":1,"title":"Controlled issue","state":"open","updated_at":"2026-01-01T00:00:00Z","created_at":"2026-01-01T00:00:00Z","html_url":"https://github.com/owner/repo/issues/1","body":"Body","labels":[]}]'
    ;;
  *)
    printf '%s\\n' "$2" >> "$PROBE_GH_LOG"
    echo "unexpected gh request" >&2
    exit 1
    ;;
esac
`

function fixture(root: string, env: Record<string, string>) {
  const home = env.WOPAL_HOME
  const ontology = join(home, "ontologies", "test-onto")
  const space = join(root, "space")
  const worktree = join(space, ".wopal")
  const origin = join(root, "origin.git")
  const bin = join(root, "bin")
  mkdirSync(bin)
  mkdirSync(env.GH_CONFIG_DIR)
  mkdirSync(env.TMPDIR)
  writeFileSync(join(bin, "gh"), ghStub)
  chmodSync(join(bin, "gh"), 0o755)
  writeFileSync(env.PROBE_GH_LOG, "")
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
    mkdirSync(join(absolute, ".."), { recursive: true })
    writeFileSync(absolute, text)
  }
  writeFileSync(env.GIT_CONFIG_GLOBAL, "")
  mkdirSync(ontology, { recursive: true })
  mkdirSync(space, { recursive: true })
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
    ".wopal-space/plans/app/" + planName + ".md",
    `# Example plan\n- **Format**: wopal-plan/v1\n- **Project ID**: projects/app\n- **Source**: ${issueLocator}\n\n## Implementation\n\n### Task one: Work\n- [x] Done\n`,
  )
  git(ontology, "branch", "space/demo-space")
  git(ontology, "worktree", "add", "--no-checkout", worktree, "space/demo-space")
  write(
    home,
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
    "docs/proposals/proposed/architecture/" + planName + ".md",
    `# Example proposal\nStatus: approved\n- **Class**: architecture\n`,
  )
  return { home, space, env }
}

/** Read the installed SDK version from the consumer's own node_modules. */
function installedVersion(consumer: string): string {
  const manifest = JSON.parse(readFileSync(join(consumer, "node_modules/@wopal/ellamaka-sdk/package.json"), "utf8"))
  return String(manifest.version)
}

/**
 * Resolve an installed subpath from the consumer's own node_modules. The packed
 * exports map uses `{ import, types }` conditional targets, so the file is read
 * from the installed manifest rather than CJS `require.resolve`.
 */
async function loadSdk(consumer: string) {
  const packageDir = join(consumer, "node_modules/@wopal/ellamaka-sdk")
  const manifest = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8")) as {
    exports?: Record<string, string | { import?: string }>
  }
  const target = (subpath: string): string => {
    const value = manifest.exports?.[subpath]
    const file = typeof value === "string" ? value : value?.import
    if (!file) throw new Error(`installed SDK does not export ${subpath}`)
    return pathToFileURL(join(packageDir, file)).href
  }
  return {
    local: await import(target("./local")),
    http: await import(target("./http")),
  }
}

type Result = { data?: unknown; error?: unknown }
type Method = (input: Record<string, unknown>) => Promise<Result>
type Client = {
  wopalSpace: {
    space: {
      df: Record<string, Method>
      issue: Record<string, Method>
      plan: Record<string, Method>
      proposal: Record<string, Method>
    }
  }
}

function fail(label: string, step: string, detail: unknown): never {
  throw new Error(`${label}: ${step}: ${JSON.stringify(detail)}`)
}
function expect(label: string, step: string, condition: boolean): void {
  if (!condition) fail(label, step, "assertion failed")
}
async function ok(label: string, step: string, call: Promise<Result>): Promise<unknown> {
  const result = await call
  if (result.error) fail(label, step, result.error)
  return result.data
}

/** Error code of a rejected call, or `undefined` when it unexpectedly succeeded. */
async function code(call: Promise<Result>): Promise<string | undefined> {
  return errorCode(await call)
}

function errorCode(result: Result): string | undefined {
  if (!result.error) return undefined
  const parsed = result.error as { data?: { code?: string }; code?: string }
  return parsed.data?.code ?? parsed.code
}

type Node = { id: string; title: string; status: string }

/**
 * Drive the full delivery lifecycle against one client and assert every public
 * result, including the association envelope and the rejected illegal patch.
 */
async function runScenario(client: Client, label: string, id: string) {
  const space = client.wopalSpace.space
  const before = (await ok(label, "df.status", space.df.status({ name: "demo-space" }))) as {
    revision: string | null
  }
  const created = (await ok(
    label,
    "df.create",
    space.df.create({
      name: "demo-space",
      id,
      projectId: "projects/app",
      title: "Delivery",
      workflowMode: "plan",
      source: { kind: "issue", locator: issueLocator },
      planIds: [planName],
      expectedRevision: before.revision,
      confirm: true,
    }),
  )) as { revision: string; nodeId: string; alreadyExists: boolean }
  expect(label, "df.create nodeId", created.nodeId === id)
  expect(label, "df.create alreadyExists", !created.alreadyExists)

  const worktree = { relativePath: "projects/app", branch: "feature", baseCommit: "a".repeat(40) }
  const started = (await ok(
    label,
    "df.update implementing",
    space.df.update({
      name: "demo-space",
      expectedRevision: created.revision,
      changes: [{ op: "node.patch", id, patch: { status: "implementing", targetBranch: "main", worktree } }],
      confirm: true,
    }),
  )) as { revision: string; changed: boolean }
  expect(label, "df.update changed", started.changed)

  // An immutable field in a patch must reject the whole transaction, leaving
  // both the revision and the previously accepted title untouched.
  const rejected = await code(
    space.df.update({
      name: "demo-space",
      expectedRevision: started.revision,
      changes: [{ op: "node.patch", id, patch: { title: "changed", projectId: "projects/other" } }],
      confirm: true,
    }),
  )
  expect(label, "illegal patch rejected", rejected === "DF_REFERENCE_INVALID")
  const untouched = (await ok(label, "df.status after rejection", space.df.status({ name: "demo-space" }))) as {
    revision: string
    graph: { nodes: Node[] }
  }
  expect(label, "illegal patch wrote nothing", untouched.revision === started.revision)
  expect(label, "illegal patch kept title", untouched.graph.nodes.find((node) => node.id === id)?.title === "Delivery")

  // Active deliveries are visible while the node is unfinished.
  const activePlans = (await ok(label, "plan.list active", space.plan.list({ name: "demo-space" }))) as {
    items: { planName: string; activeDeliveries: { id: string }[] }[]
  }
  expect(label, "plan.list found plan", activePlans.items[0]?.planName === planName)
  expect(
    label,
    "plan.list active delivery",
    activePlans.items[0]?.activeDeliveries.some((entry) => entry.id === id),
  )

  const issues = (await ok(
    label,
    "issue.list",
    space.issue.list({ name: "demo-space", projectId: "projects/app" }),
  )) as { items: { number: number; activeDeliveries: { id: string }[] }[]; failures: unknown[] }
  expect(label, "issue.list returned the controlled issue", issues.items.length === 1)
  expect(
    label,
    "issue.list active delivery",
    issues.items[0]?.activeDeliveries.some((entry) => entry.id === id),
  )
  expect(label, "issue.list no failures", issues.failures.length === 0)

  const issue = (await ok(
    label,
    "issue.view",
    space.issue.view({ name: "demo-space", projectId: "projects/app", number: 1 }),
  )) as { title: string; activeDeliveries: { id: string }[] }
  expect(label, "issue.view title", issue.title === "Controlled issue")
  expect(
    label,
    "issue.view active delivery",
    issue.activeDeliveries.some((entry) => entry.id === id),
  )

  const unavailable = await code(space.issue.view({ name: "demo-space", projectId: "projects/app", number: 999 }))
  expect(label, "controlled GitHub failure", unavailable === "ISSUE_REMOTE_FAILED")

  const plans = (await ok(
    label,
    "plan.view",
    space.plan.view({ name: "demo-space", projectId: "projects/app", planName }),
  )) as {
    document: string
    activeDeliveries: { id: string }[]
  }
  expect(label, "plan.view document", plans.document.includes("Example plan"))
  expect(
    label,
    "plan.view active delivery",
    plans.activeDeliveries.some((entry) => entry.id === id),
  )

  const proposals = (await ok(
    label,
    "proposal.list",
    space.proposal.list({ name: "demo-space", projectId: "projects/app" }),
  )) as { items: unknown[] }
  expect(label, "proposal.list found proposal", proposals.items.length === 1)
  const proposal = (await ok(
    label,
    "proposal.view",
    space.proposal.view({ name: "demo-space", projectId: "projects/app", proposalName: planName }),
  )) as { sourceVersion: { kind: string } }
  expect(label, "proposal.view source version", ["commit", "content"].includes(proposal.sourceVersion.kind))

  const validating = (await ok(
    label,
    "df.update validating",
    space.df.update({
      name: "demo-space",
      expectedRevision: untouched.revision,
      changes: [{ op: "node.patch", id, patch: { status: "validating", reviewCommit: "b".repeat(40) } }],
      confirm: true,
    }),
  )) as { revision: string }

  const done = (await ok(
    label,
    "df.update done",
    space.df.update({
      name: "demo-space",
      expectedRevision: validating.revision,
      changes: [
        {
          op: "node.patch",
          id,
          patch: {
            status: "done",
            reviewResult: { status: "passed" },
            userAcceptance: { status: "passed" },
            delivery: { outcome: "no-change" },
          },
        },
      ],
      confirm: true,
    }),
  )) as { revision: string }

  // A finished delivery is no longer an active delivery.
  const finished = (await ok(label, "plan.list finished", space.plan.list({ name: "demo-space" }))) as {
    items: { activeDeliveries: { id: string }[] }[]
  }
  expect(label, "done is not active", !finished.items[0]?.activeDeliveries.some((entry) => entry.id === id))

  const matched = (await ok(label, "df.status matched", space.df.status({ name: "demo-space" }))) as {
    matchedNodeIds: string[]
  }
  expect(label, "df.status matched node", matched.matchedNodeIds.includes(id))

  const removed = (await ok(
    label,
    "df.remove",
    space.df.remove({ name: "demo-space", id, expectedRevision: done.revision, reason: "completed", confirm: true }),
  )) as { graph: { nodes: unknown[] } }
  expect(label, "df.remove cleared the graph", removed.graph.nodes.length === 0)
}

/** Local Worker and HTTP Server must not lose each other's progress on one Graph. */
async function runCrossTransport(local: Client, http: Client) {
  const label = "cross"
  // Both transports address the same Graph file, so continue from its current
  // revision instead of assuming an empty graph.
  const current = (await ok(label, "local df.status", local.wopalSpace.space.df.status({ name: "demo-space" }))) as {
    revision: string | null
  }
  const created = (await ok(
    label,
    "local df.create",
    local.wopalSpace.space.df.create({
      name: "demo-space",
      id: httpNodeId,
      projectId: "projects/app",
      title: "Shared delivery",
      workflowMode: "plan",
      source: { kind: "issue", locator: issueLocator },
      planIds: [planName],
      expectedRevision: current.revision,
      confirm: true,
    }),
  )) as { revision: string }

  const seen = (await ok(label, "http df.status", http.wopalSpace.space.df.status({ name: "demo-space" }))) as {
    revision: string
  }
  expect(label, "http sees the local write", seen.revision === created.revision)

  const request = { name: "demo-space", expectedRevision: created.revision, confirm: true }
  const worktree = { relativePath: "projects/app", branch: "shared", baseCommit: "a".repeat(40) }
  const contenders = [
    {
      transport: "local",
      df: local.wopalSpace.space.df,
      input: {
        ...request,
        changes: [{ op: "node.patch", id: httpNodeId, patch: { title: "Worker title" } }],
      },
    },
    {
      transport: "http",
      df: http.wopalSpace.space.df,
      input: {
        ...request,
        changes: [
          { op: "node.patch", id: httpNodeId, patch: { status: "implementing", targetBranch: "main", worktree } },
        ],
      },
    },
  ]
  // Start both requests with the same revision before awaiting either result.
  const outcomes = await Promise.all(
    contenders.map(async (attempt) => ({ ...attempt, result: await attempt.df.update(attempt.input) })),
  )
  const winners = outcomes.filter(({ result }) => !result.error && result.data)
  const losers = outcomes.filter(({ result }) => result.error)
  if (winners.length !== 1 || losers.length !== 1)
    fail(
      label,
      "expected exactly one winner and one conflict",
      outcomes.map(({ transport, result }) => ({ transport, success: !!result.data, error: errorCode(result) })),
    )
  const [winner] = winners
  const [loser] = losers
  const conflict = errorCode(loser.result)
  expect(
    label,
    "loser reports a revision conflict or busy lock",
    conflict === "DF_REVISION_CONFLICT" || conflict === "DF_LOCK_BUSY",
  )

  type Snapshot = { revision: string; graph: { nodes: (Node & { targetBranch?: string; worktree?: unknown })[] } }
  const reread = (await ok(label, "loser rereads graph", loser.df.status({ name: request.name }))) as Snapshot
  expect(
    label,
    "re-read observes the winner's revision",
    reread.revision === (winner.result.data as Snapshot).revision && reread.revision !== request.expectedRevision,
  )
  expect(
    label,
    "a conflict does not alter the winner's graph",
    isDeepStrictEqual(reread.graph, (winner.result.data as Snapshot).graph),
  )
  const intermediate = reread.graph.nodes.find((node) => node.id === httpNodeId)
  expect(
    label,
    "only the winner's changes were applied",
    intermediate?.title === (winner.transport === "local" ? "Worker title" : "Shared delivery") &&
      intermediate.status === (winner.transport === "http" ? "implementing" : "pending"),
  )

  const retried = (await ok(
    label,
    "retry the original losing request with the new revision",
    loser.df.update({ ...loser.input, expectedRevision: reread.revision }),
  )) as Snapshot
  expect(label, "retried write advances the revision", retried.revision !== reread.revision)

  const [settled, httpSettled] = (await Promise.all([
    ok(label, "local df.status after retry", local.wopalSpace.space.df.status({ name: request.name })),
    ok(label, "http df.status after retry", http.wopalSpace.space.df.status({ name: request.name })),
  ])) as [Snapshot, Snapshot]
  expect(
    label,
    "both transports see the retry revision",
    settled.revision === retried.revision && httpSettled.revision === retried.revision,
  )
  expect(
    label,
    "both transports see the complete retried graph",
    isDeepStrictEqual(settled.graph, httpSettled.graph) && isDeepStrictEqual(settled.graph, retried.graph),
  )
  const node = settled.graph.nodes.find((node) => node.id === httpNodeId)
  expect(
    label,
    "the complete graph preserves both writes",
    node?.title === "Worker title" &&
      node.status === "implementing" &&
      node.targetBranch === "main" &&
      isDeepStrictEqual(node.worktree, worktree),
  )
  console.log(
    `cross-transport contention passed (${winner.transport} won, ${loser.transport} returned ${conflict}; original retry and full snapshots agree)`,
  )

  const cleared = (await ok(
    label,
    "local df.remove",
    local.wopalSpace.space.df.remove({
      name: "demo-space",
      id: httpNodeId,
      expectedRevision: settled.revision,
      reason: "abandoned",
      confirm: true,
    }),
  )) as { graph: { nodes: unknown[] } }
  expect(label, "cross-transport removal", cleared.graph.nodes.length === 0)
}

/**
 * Start a real Server, hand back a client bound to it, and keep the process
 * alive until `stop()` so every assertion runs against a live listener.
 */
async function startHttp(consumer: string, repo: string, port: number, value: ReturnType<typeof fixture>) {
  const child = Bun.spawn({
    cmd: [process.execPath, "--no-env-file", "src/index.ts", "serve", "--hostname=127.0.0.1", "--port=" + port],
    cwd: join(repo, "packages/opencode"),
    env: { ...value.env, ELLAMAKA_SERVER_PASSWORD: "" },
    stdout: "pipe",
    stderr: "pipe",
  })
  const stop = async () => {
    child.kill()
    await child.exited
  }
  try {
    const reader = child.stdout.getReader()
    const decoder = new TextDecoder()
    let output = ""
    const deadline = Date.now() + 60_000
    while (!output.includes("server listening")) {
      if (Date.now() > deadline) throw new Error("HTTP Server did not report readiness")
      const next = await reader.read()
      if (next.done) throw new Error("HTTP Server exited before readiness: " + output)
      output += decoder.decode(next.value)
    }
    reader.releaseLock()
    const sdk = await loadSdk(consumer)
    const client = sdk.http.createEllamakaClient({ baseUrl: "http://127.0.0.1:" + port })
    return { client: client as Client, stop }
  } catch (error) {
    await stop()
    throw error
  }
}

const args = parseArgs(process.argv.slice(2))
if (installedVersion(args.consumer) !== args.version)
  throw new Error(`installed SDK version ${installedVersion(args.consumer)} does not match ${args.version}`)
const root = mkdtempSync(join(tmpdir(), "ellamaka-consumer-fixture-"))
let retained = false
try {
  const env = probeEnvironment(root, process.env)
  const value = fixture(root, env)
  // The Worker inherits this process's environment. Remove everything not
  // explicitly allowed before loading any product code, not just known tokens.
  for (const key of Object.keys(process.env)) if (!Object.hasOwn(env, key)) delete process.env[key]
  Object.assign(process.env, env)
  const sdk = await loadSdk(args.consumer)
  const local = await sdk.local.createEllamakaLocalClient({ wopalHome: value.home, directory: value.space })
  try {
    await runScenario(local.client as Client, "local", nodeId)
  } finally {
    await local.dispose()
  }
  if (args.repo) {
    const server = await startHttp(args.consumer, resolve(args.repo), args.port ?? 4655, value)
    try {
      await runScenario(server.client, "http", nodeId)
      const localAgain = await sdk.local.createEllamakaLocalClient({ wopalHome: value.home, directory: value.space })
      try {
        await runCrossTransport(localAgain.client as Client, server.client)
      } finally {
        await localAgain.dispose()
      }
    } finally {
      await server.stop()
    }
  }
  const calls = readFileSync(env.PROBE_GH_LOG, "utf8").trim()
  if (!calls.includes("repos/owner/repo/issues")) throw new Error("the controlled GitHub remote was never used")
  console.log(`consumer probe passed for @wopal/ellamaka-sdk@${args.version} (${args.repo ? "local+http" : "local"})`)
  if (args.keep) {
    console.log("fixture " + root)
    retained = true
  }
} finally {
  if (!retained) rmSync(root, { recursive: true, force: true })
}
