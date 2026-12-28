import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { buildPublishPlan, loadPublishTargets, selectPublishTargets } from "../../../ellamaka-release/src/npm/plan"
import { readTarballEntries } from "../../../ellamaka-release/src/npm/content"
import { createBunRuntime, packLocalTarball } from "../../../ellamaka-release/src/npm/execute"
import { findLocalWorkerViolations } from "./bundle-local-worker"
import { repoRoot } from "./repo-root"
import { extractLegacyWorkerFromTarball, runNodeProbe, runSeaProbe } from "./sea-probe"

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

function assertPackedWorkerArtifacts(tarballBytes: Uint8Array, installedSdkDir: string) {
  const paths = new Set(readTarballEntries(tarballBytes).map((entry) => entry.path))
  for (const required of ["dist/local/worker.cjs", "dist/local/worker.js"]) {
    if (!paths.has(required)) throw new Error(`packed SDK tarball is missing ${required}`)
  }
  const cjsPath = join(installedSdkDir, "dist/local/worker.cjs")
  const esmPath = join(installedSdkDir, "dist/local/worker.js")
  const cjsViolations = findLocalWorkerViolations(readFileSync(cjsPath, "utf8"), { format: "cjs", repoRoot: repo })
  if (cjsViolations.length > 0) throw new Error(`packed worker.cjs failed static gate: ${cjsViolations.join("; ")}`)
  const esmViolations = findLocalWorkerViolations(readFileSync(esmPath, "utf8"), { format: "esm", repoRoot: repo })
  if (esmViolations.length > 0) throw new Error(`packed worker.js failed static gate: ${esmViolations.join("; ")}`)
  const syntax = Bun.spawnSync([nodeExec!, "--check", cjsPath], { stdout: "pipe", stderr: "pipe" })
  if (syntax.exitCode !== 0) throw new Error(`node --check failed for packed worker.cjs: ${syntax.stderr.toString()}`)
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
  const tarballBytes = packLocalTarball(entry, {
    repoRoot: repo,
    stagingDir: join(temp, "tarball"),
    runtime,
    log: () => {},
  })
  writeFileSync(
    join(consumer, "package.json"),
    JSON.stringify({ name: "ellamaka-local-consumer", private: true, type: "module" }, null, 2) + "\n",
  )
  run(["npm", "install", "--ignore-scripts", "--no-audit", "--no-fund", join(temp, "tarball", entry.tarball)], consumer)
  const installedSdkDir = join(consumer, "node_modules/@wopal/ellamaka-sdk")
  expectNoPrivateRuntimePackages(join(installedSdkDir, "package.json"))
  assertPackedWorkerArtifacts(tarballBytes, installedSdkDir)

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

  // Mode 1: Node file mode (default package-internal worker.cjs + explicit workerPath to worker.cjs).
  const installedWorkerCjs = join(installedSdkDir, "dist/local/worker.cjs")
  runNodeProbe({
    nodeExec,
    consumer,
    fixtureRoot,
    hostEnv: process.env,
    mode: "default",
    label: "Node default worker.cjs consumer",
  })
  runNodeProbe({
    nodeExec,
    consumer,
    fixtureRoot,
    hostEnv: process.env,
    workerFile: installedWorkerCjs,
    mode: "workerPath",
    label: "Node explicit workerPath worker.cjs consumer",
  })

  // Mode 2: Node in-memory mode (workerCode via eval: true).
  runNodeProbe({
    nodeExec,
    consumer,
    fixtureRoot,
    hostEnv: process.env,
    workerFile: installedWorkerCjs,
    mode: "workerCode",
    label: "Node in-memory workerCode consumer",
  })

  // Legacy single-file relocation regression: extract ONLY dist/local/worker.js
  // from the packed tarball into an empty isolated directory renamed to worker.mjs.
  const relocatedLegacy = extractLegacyWorkerFromTarball(tarballBytes, join(temp, "legacy-relocated"))
  runNodeProbe({
    nodeExec,
    consumer,
    fixtureRoot,
    hostEnv: process.env,
    workerFile: relocatedLegacy,
    mode: "workerPath",
    label: "Node relocated legacy worker.mjs consumer",
  })

  // Mode 3: Zero-sidecar real SEA embedded mode + independent read-only write-denial verification.
  const seaResult = await runSeaProbe({
    nodeExec,
    consumer,
    fixtureRoot,
    tempDir: temp,
    repoRoot: repo,
    hostEnv: process.env,
  })
  console.log(
    `local Worker clean-consumer verification passed (Node default/workerPath/workerCode, legacy relocated worker.mjs, and SEA zero-sidecar; read-only guard=${seaResult.writeGuardMode}, paths=${seaResult.guardedPaths.length})`,
  )
} finally {
  rmSync(temp, { recursive: true, force: true })
}
