#!/usr/bin/env bun
/**
 * Post-release verification: install the exact published SDK version from the
 * npm registry into a clean consumer outside the source tree, then run the same
 * installed-consumer probe and zero-sidecar SEA probe used before release.
 *
 * Usage:
 *   bun script/verify-published.ts --version <version> [--registry <url>]
 */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { repoRoot } from "./repo-root"
import { runSeaProbe } from "./sea-probe"

let version: string | undefined
let registry = "https://registry.npmjs.org/"
for (let index = 2; index < process.argv.length; index += 1) {
  const flag = process.argv[index]
  if (flag === "--version") version = process.argv[++index]
  else if (flag === "--registry") registry = process.argv[++index]!
  else throw new Error(`unknown argument: ${flag}`)
}
if (!version) throw new Error("--version is required")

const sdk = resolve(import.meta.dir, "..")
const repo = repoRoot()
const nodeExec = Bun.which("node")
if (!nodeExec) throw new Error("node executable is required for published SEA verification")
const root = realpathSync(mkdtempSync(join(tmpdir(), "ellamaka-published-verify-")))
const consumer = join(root, "consumer")
try {
  mkdirSync(consumer)
  writeFileSync(
    join(consumer, "package.json"),
    JSON.stringify({ name: "ellamaka-published-consumer", private: true, type: "module" }, null, 2) + "\n",
  )
  // A private cache, primed online. The host cache may predate the release and
  // `npm install` trusts it for registry resolution, so a freshly published
  // version looks missing (ETARGET) for as long as that cache lives.
  const cache = join(root, "npm-cache")
  const install = Bun.spawnSync(
    [
      "npm",
      "install",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--prefer-online",
      "--cache",
      cache,
      "--registry",
      registry,
      "@wopal/ellamaka-sdk@" + version,
    ],
    { cwd: consumer, stdout: "inherit", stderr: "inherit" },
  )
  if (install.exitCode !== 0) {
    throw new Error(
      "npm install of the published SDK failed: " +
        install.exitCode +
        " — if npm reports that the version does not exist, the version may not be on this registry yet " +
        "(publishing is asynchronous) rather than missing from this build",
    )
  }
  const installed = JSON.parse(readFileSync(join(consumer, "node_modules/@wopal/ellamaka-sdk/package.json"), "utf8"))
  if (installed.version !== version)
    throw new Error(`installed ${installed.version}, expected the requested ${version}`)
  const probe = Bun.spawnSync(
    [
      process.execPath,
      "--no-env-file",
      join(sdk, "script/consumer-probe.ts"),
      "--consumer",
      consumer,
      "--version",
      version,
      "--repo",
      repo,
      "--keep-fixture",
    ],
    { cwd: root, env: { ...process.env, TMPDIR: root }, stdout: "pipe", stderr: "inherit" },
  )
  const probeOut = probe.stdout.toString()
  process.stdout.write(probeOut)
  if (probe.exitCode !== 0) throw new Error("published SDK consumer probe failed: " + probe.exitCode)
  const fixtureLine = probeOut.split("\n").find((line) => line.startsWith("fixture "))
  if (!fixtureLine) throw new Error("consumer probe did not report its fixture")
  const fixtureRoot = realpathSync(fixtureLine.slice("fixture ".length))
  if (dirname(fixtureRoot) !== root) throw new Error("consumer probe fixture is outside the verification directory")
  const seaResult = await runSeaProbe({
    nodeExec,
    consumer,
    fixtureRoot,
    tempDir: root,
    repoRoot: repo,
    hostEnv: process.env,
  })
  console.log(
    `published @wopal/ellamaka-sdk@${version} verified from ${registry} (consumer-probe + SEA zero-sidecar; read-only guard=${seaResult.writeGuardMode})`,
  )
} finally {
  rmSync(root, { recursive: true, force: true })
}
