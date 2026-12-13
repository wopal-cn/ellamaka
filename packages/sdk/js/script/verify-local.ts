import { chmodSync, cpSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { build } from "esbuild"
import { buildPublishPlan, loadPublishTargets, selectPublishTargets } from "../../../ellamaka-release/src/npm/plan"
import { createBunRuntime, packLocalTarball } from "../../../ellamaka-release/src/npm/execute"
import { probeEnvironment } from "./probe-environment"
import { repoRoot } from "./repo-root"
import { assertRuntimeProbe } from "./runtime-verdict"

/**
 * Node/SEA runtime entry shared by both local consumers.
 *
 * It must exercise the new capabilities rather than only the legacy
 * `space.list` smoke call: create a node, read the three query domains, then
 * remove it, printing one JSON verdict the caller asserts on.
 */
function runtimeProbe(): string {
  return [
    'import { createEllamakaLocalClient } from "@wopal/ellamaka-sdk/local"',
    "const [home, directory, workerArg] = process.argv.slice(2)",
    "async function main() {",
    "  const local = await createEllamakaLocalClient({",
    "    wopalHome: home,",
    "    directory,",
    "    ...(workerArg ? { workerPath: new URL(workerArg) } : {}),",
    "  })",
    "  try {",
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
    '    const status = await space.df.status({ name: "demo-space" })',
    "    const spaces = await space.list()",
    "    const removed = await space.df.remove({",
    '      name: "demo-space", id,',
    "      expectedRevision: created.data?.revision ?? null,",
    '      reason: "abandoned", confirm: true,',
    "    })",
    "    console.log(JSON.stringify({",
    "      created: created.data?.nodeId ?? null,",
    "      plans: plans.data?.items?.length ?? -1,",
    "      hasPlan: plans.data?.items?.[0]?.activeDeliveries?.some((entry) => entry.id === id) ?? false,",
    '      planDocument: (plan.data?.document ?? "").includes("Example plan"),',
    "      proposals: proposals.data?.items?.length ?? -1,",
    "      proposalVersion: proposal.data?.sourceVersion?.kind ?? null,",
    "      issued: issues.data?.items?.length ?? -1,",
    "      issueTitle: issue.data?.title ?? null,",
    "      matched: status.data?.matchedNodeIds?.includes(id) ?? false,",
    "      spaces: spaces.data?.items?.length ?? -1,",
    "      removed: removed.data?.graph?.nodes?.length ?? -1,",
    "    }))",
    "  } finally {",
    "    await local.dispose()",
    "  }",
    "}",
    "main().catch((error) => { console.error(error); process.exitCode = 1 })",
  ].join("\n")
}

const sdk = resolve(import.meta.dir, "..")
const repo = repoRoot()
const temp = realpathSync(mkdtempSync(join(tmpdir(), "ellamaka-local-verify-")))
const consumer = join(temp, "consumer")
const home = join(temp, "home")
const runtime = createBunRuntime()
const nodeExec = Bun.which("node")
if (!nodeExec) throw new Error("node executable is required for local SEA verification")
function expectNoPrivateRuntimePackages(manifest: string) {
  const parsed: unknown = JSON.parse(readFileSync(manifest, "utf8"))
  if (!parsed || typeof parsed !== "object") throw new Error("SDK package manifest is not an object")
  const pkg = Object.fromEntries(Object.entries(parsed))
  for (const key of ["dependencies", "optionalDependencies", "peerDependencies"]) {
    const value = pkg[key]
    if (!value || typeof value !== "object") continue
    for (const name of Object.keys(value)) {
      if (name === "@wopal/wopalspace" || name === "@wopal/ellamaka-core" || name === "@wopal/ellamaka-cordis")
        throw new Error(`published SDK has unpublished runtime dependency ${name}`)
    }
  }
}

function run(command: string[], cwd = temp) {
  const result = Bun.spawnSync(command, { cwd, stdin: "inherit", stdout: "inherit", stderr: "inherit" })
  if (result.exitCode !== 0) throw new Error(`${command.join(" ")} failed with ${result.exitCode}`)
}

try {
  mkdirSync(join(temp, "tarball"), { recursive: true })
  mkdirSync(consumer, { recursive: true })
  mkdirSync(home)
  const target = selectPublishTargets(loadPublishTargets(repo), ["@wopal/ellamaka-sdk"])[0]
  const entry = buildPublishPlan({
    targets: [target],
    releaseVersion: target.manifest.version,
    isPublished: () => false,
  }).entries[0]
  packLocalTarball(entry, { repoRoot: repo, stagingDir: join(temp, "tarball"), runtime, log: () => {} })
  writeFileSync(
    join(consumer, "package.json"),
    JSON.stringify({ name: "ellamaka-local-consumer", private: true, type: "module" }, null, 2) + "\n",
  )
  run(["npm", "install", "--ignore-scripts", "--no-audit", "--no-fund", join(temp, "tarball", entry.tarball)], consumer)
  expectNoPrivateRuntimePackages(join(consumer, "node_modules/@wopal/ellamaka-sdk/package.json"))
  // The installed package — not the source tree — must serve all ten new
  // operations through the trusted-local Worker. This is the same entry the
  // post-release registry check calls.
  const probe = join(sdk, "script/consumer-probe.ts")
  const probeRun = Bun.spawnSync(
    [
      process.execPath,
      "--no-env-file",
      probe,
      "--consumer",
      consumer,
      "--version",
      entry.version,
      "--repo",
      repo,
      "--keep-fixture",
      // The Node and SEA consumers below reuse this isolated Space, so the
      // controlled `gh` stub must stay first on PATH for them too.
    ],
    { cwd: temp, env: { ...process.env, TMPDIR: temp }, stdout: "pipe", stderr: "inherit" },
  )
  const probeOut = probeRun.stdout.toString()
  process.stdout.write(probeOut)
  if (probeRun.exitCode !== 0) throw new Error("installed consumer probe failed: " + probeRun.exitCode)
  const fixtureLine = probeOut.split("\n").find((line) => line.startsWith("fixture "))
  if (!fixtureLine) throw new Error("consumer probe did not report its fixture")
  const fixtureRoot = realpathSync(fixtureLine.slice("fixture ".length))
  if (dirname(fixtureRoot) !== temp) throw new Error("consumer probe fixture is outside the verification directory")
  const nodeEnv = probeEnvironment(fixtureRoot, process.env)
  const space = join(fixtureRoot, "space")
  const nodeProbe = join(consumer, "probe.mjs")
  writeFileSync(nodeProbe, runtimeProbe())
  const nodeOutput = Bun.spawnSync([nodeExec, nodeProbe, nodeEnv.WOPAL_HOME, space], {
    cwd: consumer,
    env: nodeEnv,
    stdout: "pipe",
    stderr: "inherit",
  })
  if (nodeOutput.exitCode !== 0) throw new Error(`Node local consumer failed with ${nodeOutput.exitCode}`)
  assertRuntimeProbe("Node local consumer", nodeOutput.stdout.toString())

  const sea = join(temp, "sea")
  mkdirSync(join(sea, "local"), { recursive: true })
  const worker = join(consumer, "node_modules/@wopal/ellamaka-sdk/dist/local/worker.js")
  cpSync(worker, join(sea, "local/worker.js"))
  const seaEntry = join(sea, "entry.mjs")
  writeFileSync(seaEntry, runtimeProbe())
  await build({
    entryPoints: [seaEntry],
    absWorkingDir: consumer,
    nodePaths: [join(consumer, "node_modules")],
    bundle: true,
    platform: "node",
    format: "cjs",
    outfile: join(sea, "bundle.cjs"),
    external: ["node:*"],
  })
  const config = join(sea, "sea-config.json")
  writeFileSync(
    config,
    JSON.stringify(
      {
        main: join(sea, "bundle.cjs"),
        output: join(sea, "sea-prep.blob"),
        disableExperimentalSEAWarning: true,
        useCodeCache: false,
        useSnapshot: false,
      },
      null,
      2,
    ) + "\n",
  )
  run([nodeExec, "--experimental-sea-config", config])
  const binary = join(sea, "ellamaka-sdk-sea")
  cpSync(realpathSync(nodeExec), binary)
  chmodSync(binary, 0o755)
  const args = [
    "postject",
    binary,
    "NODE_SEA_BLOB",
    join(sea, "sea-prep.blob"),
    "--sentinel-fuse",
    "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2",
  ]
  if (process.platform === "darwin") args.push("--macho-segment-name", "NODE_SEA")
  run([resolve(repo, "node_modules/.bin/postject"), ...args.slice(1)])
  if (process.platform === "darwin") run(["codesign", "-f", "--sign", "-", binary])
  const workerUrl = pathToFileURL(join(dirname(binary), "local", "worker.js")).href
  const seaOutput = Bun.spawnSync([binary, nodeEnv.WOPAL_HOME, space, workerUrl], {
    cwd: sea,
    env: nodeEnv,
    stdout: "pipe",
    stderr: "inherit",
  })
  if (seaOutput.exitCode !== 0) throw new Error(`SEA local consumer failed with ${seaOutput.exitCode}`)
  assertRuntimeProbe("SEA local consumer", seaOutput.stdout.toString())
  console.log("local Worker clean-consumer verification passed (Node and SEA)")
} finally {
  rmSync(temp, { recursive: true, force: true })
}
