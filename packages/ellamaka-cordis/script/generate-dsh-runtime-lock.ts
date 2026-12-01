/**
 * Generate `generated/dsh-runtime-lock.json` from the DSH runtime manifest.
 *
 *   bun packages/ellamaka-cordis/script/generate-dsh-runtime-lock.ts
 *   bun packages/ellamaka-cordis/script/generate-dsh-runtime-lock.ts --check
 *
 * `--check`: compare the in-repo lock against the current manifest and exit
 * non-zero on drift (drift guard for CI/release gate), without writing.
 *
 * The lock is the complete transitive dependency tree resolved from the
 * manifest's exact direct dependency versions. It is produced at BUILD time
 * (source environment, where Arborist is reliable) and embedded into the CLI
 * binary and Desktop sidecar. At runtime the materialiser reads the embedded
 * lock and downloads each package with `pacote` — it never resolves the tree
 * itself (SEA single-file binaries cannot run Arborist's tree solver).
 *
 * Fast path: when the in-repo lock already binds the current manifest
 * fingerprint, nothing is rewritten. Any fingerprint change triggers a fresh
 * Arborist solve; a committed package table is never reused merely because it
 * happens to contain the new direct dependency pins. This keeps the lock tied
 * to one manifest generation instead of a partially revalidated old tree.
 *
 * The lock carries only the `packages` table of the resolved npm lockfile v3
 * tree: each entry maps a `node_modules/...` path (including nested entries
 * carrying a different version of the same package) to its exact version. The
 * runtime registry is chosen dynamically, so the lock stores no registry URL
 * (the registry is a transport channel, not a version truth source — DESIGN
 * §3.4.3).
 */
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { Arborist } from "@npmcli/arborist"
import { normalizeRuntimeLockPath } from "./runtime-lock-path.ts"
import { buildDshRuntimeManifest, parseDshRuntimeManifest } from "../src/runtime/manifest.ts"
import {
  DSH_RUNTIME_LOCK_SCHEMA,
  parseDshRuntimeLock,
  validateEmbeddedLock,
  type DshRuntimeLockV1,
} from "../src/runtime/lockfile.ts"

// Locate the package root (two levels up from this script) regardless of cwd.
const scriptDir = dirname(fileURLToPath(import.meta.url))
const pkgRoot = join(scriptDir, "..")
const manifestPath = join(pkgRoot, "generated", "dsh-runtime-manifest.json")
const lockPath = join(pkgRoot, "generated", "dsh-runtime-lock.json")

const args = process.argv.slice(2)
const checkOnly = args.includes("--check")
const quiet = args.includes("--quiet")

function fatal(message: string): never {
  process.stderr.write(`error: ${message}\n`)
  process.exit(1)
}

/** Read the package.json subset the manifest builder needs without unsafe casts. */
function readPackageJson(path: string): { dependencies?: Record<string, string> } {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"))
  if (typeof parsed !== "object" || parsed === null || !("dependencies" in parsed)) return {}
  const rawDependencies = parsed.dependencies
  if (typeof rawDependencies !== "object" || rawDependencies === null) return {}
  const dependencies: Record<string, string> = {}
  for (const [name, version] of Object.entries(rawDependencies)) {
    if (typeof version !== "string") fatal(`package.json dependency "${name}" must have a string version`)
    dependencies[name] = version
  }
  return { dependencies }
}

if (!existsSync(manifestPath)) {
  fatal(`manifest not found at ${manifestPath}; run generate-dsh-runtime-manifest.ts first`)
}
const manifest = parseDshRuntimeManifest(readFileSync(manifestPath, "utf8"))

// Freshness gate: the manifest is a pure function of this package's DSH
// dependencies (manifest.ts), so recompute it from package.json here and
// refuse to bind a lock to a stale manifest file. Binding the tree to an
// outdated manifest once produced a lock whose fingerprint matched nothing
// in package.json — the runtime drift gate then rejected it at materialise
// time, after minutes of resolution work had been invested.
const expectedManifest = buildDshRuntimeManifest(readPackageJson(join(pkgRoot, "package.json")))
const fingerprint = manifest.fingerprint
if (!fingerprint || fingerprint !== expectedManifest.fingerprint) {
  fatal(
    `manifest at ${manifestPath} is out of date with package.json (file binds ${manifest.fingerprint}, package.json needs ${expectedManifest.fingerprint}); run generate-dsh-runtime-manifest.ts first`,
  )
}

/** Read the in-repo lock, or `null` when missing/malformed. */
function readExistingLock(): DshRuntimeLockV1 | null {
  if (!existsSync(lockPath)) return null
  try {
    const lock = parseDshRuntimeLock(readFileSync(lockPath, "utf8"))
    validateEmbeddedLock(lock, manifest)
    return lock
  } catch {
    return null
  }
}

/** Resolve the full transitive tree with Arborist in a throwaway staging dir. */
async function resolveLock(): Promise<Record<string, { version: string; optional?: boolean }>> {
  const staging = mkdtempSync(join(tmpdir(), "dsh-lock-"))
  if (!quiet)
    process.stdout.write(`resolving the full dependency tree (~several minutes, one-off per version bump)...\n`)
  try {
    writeFileSync(
      join(staging, "package.json"),
      JSON.stringify({ name: "ellamaka-dsh-closure", private: true, dependencies: manifest.dependencies }),
    )
    const arborist = new Arborist({
      path: realpathSync(staging),
      binLinks: false,
      progress: false,
      ignoreScripts: true,
      savePrefix: "",
      force: true,
    })
    // `reify` is the only tree-solving path proven to complete against the DSH
    // tree; it also downloads tarballs, which the npm cacache makes cheap on
    // repeat runs. The staged package-lock.json IS the resolved tree.
    await arborist.reify({ save: true, saveType: "prod" })
    const lock: unknown = JSON.parse(readFileSync(join(staging, "package-lock.json"), "utf8"))
    if (typeof lock !== "object" || lock === null || !("packages" in lock)) {
      fatal("arborist produced a package-lock without a packages table")
    }
    const packages = lock.packages
    if (typeof packages !== "object" || packages === null) {
      fatal("arborist produced an invalid package-lock packages table")
    }
    const out: Record<string, { version: string; optional?: boolean }> = {}
    for (const [path, entry] of Object.entries(packages)) {
      if (path === "") continue // the root entry carries no version
      if (typeof entry !== "object" || entry === null || !("version" in entry) || typeof entry.version !== "string") {
        continue
      }
      const normalized = normalizeRuntimeLockPath(path)
      if (normalized === undefined) {
        throw new Error(`arborist produced a non-root-relative package path "${path}"`)
      }
      if (Object.hasOwn(out, normalized)) {
        throw new Error(`arborist produced duplicate package path "${normalized}" after normalization`)
      }
      // Preserve npm's `optional` marker: platform-specific native-binding
      // packages (e.g. @koromix/koffi-*) are optionalDependencies and may be
      // absent from a given registry mirror. The materialiser skips download
      // failures for optional packages instead of failing the whole closure.
      const entryOut: { version: string; optional?: boolean } = { version: entry.version }
      if (entry.optional === true) entryOut.optional = true
      out[normalized] = entryOut
    }
    return out
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

if (checkOnly) {
  // Drift gate: the lock must exist and bind the current manifest fingerprint.
  const existing = readExistingLock()
  if (existing === null) {
    fatal(`--check: generated lock missing, malformed, or out of date at ${lockPath}; run the generator`)
  }
  if (!quiet)
    process.stdout.write(`ok: lock up to date (${Object.keys(existing.packages).length} packages, fingerprint match)\n`)
  process.exit(0)
}

// Fast path: an in-repo lock that already binds the current fingerprint is
// reused as-is — no re-resolution, the run finishes in milliseconds.
const existing = readExistingLock()
if (existing) {
  if (!quiet)
    process.stdout.write(
      `ok: lock already binds current manifest (${Object.keys(existing.packages).length} packages)\n`,
    )
  process.exit(0)
}

const packages = await resolveLock()
const lock = { schema: DSH_RUNTIME_LOCK_SCHEMA, manifestFingerprint: fingerprint, packages } as const
validateEmbeddedLock(lock, manifest)
const output = `${JSON.stringify(lock, null, 2)}\n`

writeFileSync(lockPath, output)
if (!quiet) process.stdout.write(`wrote lock (${Object.keys(packages).length} packages)\n`)
