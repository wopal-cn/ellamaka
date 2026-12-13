#!/usr/bin/env bun
/**
 * Post-release verification: install the exact published SDK version from the
 * npm registry into a clean consumer outside the source tree, then run the same
 * installed-consumer probe used before release.
 *
 * Usage:
 *   bun script/verify-published.ts --version <version> [--registry <url>]
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { repoRoot } from "./repo-root"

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
const root = mkdtempSync(join(tmpdir(), "ellamaka-published-verify-"))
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
    ],
    { cwd: root, stdout: "inherit", stderr: "inherit" },
  )
  if (probe.exitCode !== 0) throw new Error("published SDK consumer probe failed: " + probe.exitCode)
  console.log(`published @wopal/ellamaka-sdk@${version} verified from ${registry}`)
} finally {
  rmSync(root, { recursive: true, force: true })
}
