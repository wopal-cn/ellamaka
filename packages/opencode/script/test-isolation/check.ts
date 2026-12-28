#!/usr/bin/env bun
/**
 * Test isolation gate.
 *
 * Usage:
 *   bun run check:test-isolation             # fail on any violation outside the baseline
 *   bun run check:test-isolation -- --fix    # rewrite the baseline from the current source
 *   bun run check:test-isolation -- --files <path>...  # file-level rules on the given paths only
 *
 * The baseline is an exact debt list. A new violation fails the gate, and a
 * fixed violation fails too, because the stale baseline entry has to be
 * removed. The baseline may only shrink.
 *
 * `--files` is the pre-commit local mode: it runs only the file-level rules on
 * the named paths, so an unrelated commit is never blocked by stale debt in
 * files that were not staged. It never reports the repository-wide TISO007
 * stale check or the package-level TISO009 analysis, and it never edits the
 * baseline. When none of the named paths is an applicable test file it reports
 * "0 applicable test files; skipped" instead of claiming a pass: a pass for
 * zero scanned files would be a false green.
 */

import { spawnSync } from "node:child_process"
import { readdir, readFile, writeFile, stat } from "node:fs/promises"
import path from "node:path"
import { RULES, type RuleId } from "./rules"
import {
  deriveIntegrationFiles,
  isTestFile,
  scanRepository,
  scanSource,
  violationKey,
  type GateFileSystem,
  type PackageDiscovery,
  type Violation,
} from "./scan"
import { baselineSize, compareBaseline, entryKey, splitEntryKey, type Baseline } from "./baseline"

const BASELINE_PATH = ".ci/test-isolation-baseline.json"
const SCAN_ROOTS = ["packages", "scripts"]
const NL = "\n"
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "test-results", "coverage", "build"])

/** Rules that are not source violations and therefore cannot be seeded. */
const NON_SEEDABLE_RULES: ReadonlySet<string> = new Set(["TISO007"])

async function collectRepoFiles(root: string, current: string, files: Map<string, string>) {
  const entries = await readdir(current, { withFileTypes: true })
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue
    const absolute = path.join(current, entry.name)
    if (entry.isDirectory()) {
      const relative = path.relative(root, absolute).split(path.sep).join("/")
      if (relative === "packages/ellamaka-desktop/out") continue
      await collectRepoFiles(root, absolute, files)
      continue
    }
    if (!entry.isFile()) continue
    if (!/\.(?:[cm]?[jt]s|[jt]sx)$/.test(entry.name) && entry.name !== "package.json" && entry.name !== "bunfig.toml") {
      continue
    }
    const rel = path.relative(root, absolute).split(path.sep).join("/")
    const content = await readFile(absolute, "utf8")
    files.set(rel, content)
  }
}

/**
 * Resolve the set of tracked/existing repository files for TISO010 product-source checks.
 *
 * Uses `git ls-files` (tracked) unioned with `git ls-files --others --exclude-standard`
 * (newly created untracked product source files not yet staged/committed) in a git
 * checkout. Falls back to walking all on-disk files under SCAN_ROOTS when running
 * in a synthetic temp repo without `.git`. Non-existent paths are never in the set.
 */
async function collectTrackedFiles(root: string): Promise<ReadonlySet<string>> {
  const tracked = spawnSync("git", ["-C", root, "ls-files", "-z"], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  })
  if (tracked.status === 0) {
    const result = new Set<string>()
    for (const entry of tracked.stdout.split("\0")) {
      if (entry.length > 0) result.add(entry.split(path.sep).join("/"))
    }
    const untracked = spawnSync("git", ["-C", root, "ls-files", "--others", "--exclude-standard", "-z"], {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    })
    if (untracked.status === 0) {
      for (const entry of untracked.stdout.split("\0")) {
        if (entry.length > 0) result.add(entry.split(path.sep).join("/"))
      }
    }
    return result
  }
  const disk = new Set<string>()
  const walkAll = async (current: string) => {
    const entries = await readdir(current, { withFileTypes: true })
    for (const entry of entries) {
      if (SKIP_DIRS.has(entry.name)) continue
      const absolute = path.join(current, entry.name)
      if (entry.isDirectory()) {
        const relative = path.relative(root, absolute).split(path.sep).join("/")
        if (relative === "packages/ellamaka-desktop/out") continue
        await walkAll(absolute)
        continue
      }
      if (!entry.isFile()) continue
      disk.add(path.relative(root, absolute).split(path.sep).join("/"))
    }
  }
  for (const scanRoot of SCAN_ROOTS) {
    const absolute = path.join(root, scanRoot)
    const exists = await stat(absolute).catch(() => undefined)
    if (exists) await walkAll(absolute)
  }
  return disk
}

export async function loadRepositoryFiles(root: string): Promise<GateFileSystem> {
  const files = new Map<string, string>()
  const rootPkg = path.join(root, "package.json")
  const rootPkgContent = await readFile(rootPkg, "utf8").catch(() => undefined)
  if (rootPkgContent !== undefined) files.set("package.json", rootPkgContent)

  for (const scanRoot of SCAN_ROOTS) {
    const absolute = path.join(root, scanRoot)
    const exists = await stat(absolute).catch(() => undefined)
    if (!exists) continue
    await collectRepoFiles(root, absolute, files)
  }
  const trackedFiles = await collectTrackedFiles(root)
  return { files, trackedFiles }
}

export async function runGateCheck(root: string): Promise<{
  violations: Violation[]
  packages: PackageDiscovery[]
  testFiles: string[]
  baseline: Baseline
  comparison: ReturnType<typeof compareBaseline>
  freshViolations: Violation[]
}> {
  const fs = await loadRepositoryFiles(root)
  const { violations, packages, testFiles } = scanRepository(fs, root)
  const baseline = await readBaseline(root)
  const comparison = compareBaseline(
    baseline,
    violations.map((violation) => violationKey(violation)),
  )
  const fresh = comparison.fresh
  const freshViolations = violations.filter((violation) => fresh.includes(violationKey(violation)))
  return { violations, packages, testFiles, baseline, comparison, freshViolations }
}

async function readBaseline(root: string): Promise<Baseline> {
  const file = path.join(root, BASELINE_PATH)
  const content = await readFile(file, "utf8").catch(() => undefined)
  if (!content) return { version: 1, entries: [] }
  // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- The baseline file is written by this script and validated below.
  return JSON.parse(content) as Baseline
}

async function writeBaseline(root: string, baseline: Baseline) {
  const file = path.join(root, BASELINE_PATH)
  await stat(path.dirname(file)).catch(async () => {
    const { mkdir } = await import("node:fs/promises")
    await mkdir(path.dirname(file), { recursive: true })
  })
  const seededRules = baseline.seededRules ? [...new Set(baseline.seededRules)].sort() : undefined
  const sorted: Baseline = {
    version: baseline.version,
    ...(seededRules && seededRules.length > 0 ? { seededRules } : {}),
    entries: [...baseline.entries].sort((a, b) =>
      (a.rule + a.file + a.detail).localeCompare(b.rule + b.file + b.detail),
    ),
  }
  await writeFile(file, JSON.stringify(sorted, null, 2) + "\n")
}

/** Rebuild the baseline from the current violations, keeping one entry per target. */
function rebuildBaseline(baseline: Baseline, violations: Violation[]): Baseline {
  const counts = new Map<string, { rule: RuleId; file: string; detail: string; count: number }>()
  for (const violation of violations) {
    const record = { rule: violation.rule, file: violation.file, detail: violation.detail }
    const key = entryKey(record)
    const existing = counts.get(key)
    if (existing) {
      existing.count += 1
      continue
    }
    counts.set(key, { ...record, count: 1 })
  }
  return {
    version: baseline.version,
    ...(baseline.seededRules && baseline.seededRules.length > 0 ? { seededRules: baseline.seededRules } : {}),
    entries: [...counts.values()],
  }
}

/** Append the seeded rule's current violations without touching existing entries. */
function appendSeededEntries(baseline: Baseline, violations: Violation[], rule: RuleId): Baseline {
  const counts = new Map<string, { rule: RuleId; file: string; detail: string; count: number }>()
  for (const violation of violations) {
    if (violation.rule !== rule) continue
    const record = { rule: violation.rule, file: violation.file, detail: violation.detail }
    const key = entryKey(record)
    const existing = counts.get(key)
    if (existing) {
      existing.count += 1
      continue
    }
    counts.set(key, { ...record, count: 1 })
  }
  const added = [...counts.values()].sort((a, b) => (a.file + a.detail).localeCompare(b.file + b.detail))
  const seededRules = [...new Set([...(baseline.seededRules ?? []), rule])].sort()
  return {
    version: baseline.version,
    seededRules,
    entries: [...baseline.entries, ...added],
  }
}

/** Write the baseline exactly as given, preserving the existing entry order. */
async function writeBaselineInOrder(root: string, baseline: Baseline) {
  const file = path.join(root, BASELINE_PATH)
  await stat(path.dirname(file)).catch(async () => {
    const { mkdir } = await import("node:fs/promises")
    await mkdir(path.dirname(file), { recursive: true })
  })
  await writeFile(file, JSON.stringify(baseline, null, 2) + "\n")
}

export type CheckCliResult = { exitCode: number; output: string }

function flagValue(argv: string[], flag: string): string | undefined {
  const index = argv.indexOf(flag)
  if (index === -1) return undefined
  return argv[index + 1]
}

/**
 * One-shot baseline seeding for a newly added rule.
 *
 * A brand new rule starts with an empty baseline, and `--fix` rightly refuses
 * to record anything new. This mode is the single controlled exception: it may
 * append *only* the named rule's existing violations, and only when every
 * precondition below holds. Any failure exits non-zero and leaves the baseline
 * file untouched. Once seeded, the rule can only shrink through `--fix`.
 */
async function runSeedRule(root: string, argv: string[]): Promise<CheckCliResult> {
  const ruleId = flagValue(argv, "--seed-rule")
  if (!ruleId || ruleId.startsWith("--")) {
    return { exitCode: 1, output: "--seed-rule requires a registered rule id" + NL }
  }
  if (argv.includes("--fix")) {
    return { exitCode: 1, output: "--seed-rule cannot be combined with --fix" + NL }
  }
  if (argv.includes("--files")) {
    return { exitCode: 1, output: "--seed-rule cannot be combined with --files" + NL }
  }
  if (!Object.hasOwn(RULES, ruleId)) {
    return { exitCode: 1, output: "--seed-rule " + ruleId + ": unknown rule" + NL }
  }
  if (NON_SEEDABLE_RULES.has(ruleId)) {
    return { exitCode: 1, output: "--seed-rule " + ruleId + ": this rule is not a seedable source rule" + NL }
  }
  const rule = ruleId as RuleId

  const { violations, baseline, comparison } = await runGateCheck(root)
  if ((baseline.seededRules ?? []).includes(rule)) {
    return {
      exitCode: 1,
      output: "--seed-rule " + ruleId + ": this rule was already seeded once and cannot be re-seeded" + NL,
    }
  }
  if (baseline.entries.some((entry) => entry.rule === rule)) {
    return { exitCode: 1, output: "--seed-rule " + ruleId + ": the baseline already has entries for this rule" + NL }
  }
  const otherFresh = comparison.fresh.filter((key) => splitEntryKey(key).rule !== rule)
  if (otherFresh.length > 0) {
    return {
      exitCode: 1,
      output:
        "--seed-rule " +
        ruleId +
        ": refusing to seed while other rules have new violations (" +
        otherFresh.length +
        ")" +
        NL,
    }
  }

  const next = appendSeededEntries(baseline, violations, rule)
  const added = next.entries.length - baseline.entries.length
  await writeBaselineInOrder(root, next)
  if (added === 0) {
    return { exitCode: 0, output: "no " + ruleId + " violations to seed; rule marked as seeded" + NL }
  }
  return { exitCode: 0, output: "seeded " + added + " " + ruleId + " baseline entries" + NL }
}

/** Rules that run per file, safe for the pre-commit local mode. */
const FILE_LEVEL_RULES: ReadonlySet<RuleId> = new Set([
  "TISO001",
  "TISO002",
  "TISO003",
  "TISO004",
  "TISO005",
  "TISO006",
  "TISO008",
  "TISO010",
  "TISO011",
])

/** Resolve a caller-supplied path to a repository-relative POSIX path. */
function toRepoRelative(root: string, candidate: string) {
  const absolute = path.isAbsolute(candidate) ? candidate : path.resolve(root, candidate)
  return path
    .relative(root, absolute)
    .split(path.sep)
    .join("/")
    .replace(/^\.\//, "")
}

/**
 * Local mode: run file-level rules on the named paths only.
 *
 * This is what the pre-commit hook calls for a staged test or fixture change.
 * It deliberately skips the repository-wide stale check (TISO007) and the
 * package-level Home analysis (TISO009): both need the whole repository, and
 * neither can tell the truth about a partial change. Deleted paths and paths
 * outside the scan scope are ignored so a staging set that names them never
 * fails on its own. The baseline is read, never written.
 *
 * Only test files (`isTestFile`) are scanned. A helper module under
 * `test/lib/` or a fixture under `test/fixtures/` is not a test file and is
 * never judged here; the package-level TISO009 analysis covers it in the full
 * scan. When nothing applicable remains, the report says so explicitly rather
 * than returning a pass for zero scanned files.
 */
async function runFiles(root: string, argv: string[]): Promise<CheckCliResult> {
  if (argv.includes("--fix")) {
    return { exitCode: 1, output: "--files cannot be combined with --fix" + NL }
  }
  const index = argv.indexOf("--files")
  const requested = argv.slice(index + 1).filter((argument) => !argument.startsWith("--"))
  if (requested.length === 0) {
    return { exitCode: 1, output: "--files requires at least one path" + NL }
  }

  const trackedFiles = await collectTrackedFiles(root)
  // The local mode must reach the same layer verdict as the full scan, so it
  // derives integration files from each owning package's manifest with the same
  // helper and the same package discovery the full scan uses. Looking only in
  // the file's own directory would read `test/package.json`, which does not
  // exist, and silently classify every derived integration file as unit.
  const integrationFiles = new Set<string>()
  const packageDirs = [...trackedFiles]
    .filter((file) => file === "package.json" || file.endsWith("/package.json"))
    .map((file) => (file === "package.json" ? "." : file.slice(0, -"/package.json".length)))
  for (const pkgDir of packageDirs) {
    const manifestPath = pkgDir === "." ? "package.json" : pkgDir + "/package.json"
    const manifestText = await readFile(path.join(root, manifestPath), "utf8").catch(() => undefined)
    for (const file of deriveIntegrationFiles(manifestText, pkgDir)) integrationFiles.add(file)
  }
  const violations: Violation[] = []
  const scanned: string[] = []
  for (const candidate of requested) {
    const relative = toRepoRelative(root, candidate)
    if (relative.startsWith("..") || path.isAbsolute(relative)) continue
    if (!relative.startsWith("packages/") && !relative.startsWith("scripts/")) continue
    if (!isTestFile(relative)) continue
    const content = await readFile(path.join(root, relative), "utf8").catch(() => undefined)
    if (content === undefined) continue
    scanned.push(relative)
    for (const violation of scanSource(relative, content, { root, trackedFiles, integrationFiles })) {
      if (FILE_LEVEL_RULES.has(violation.rule)) violations.push(violation)
    }
  }

  // Nothing applicable means nothing was judged. Saying the rules are
  // "satisfied" here would report a pass for zero scans, which is exactly the
  // false green the pre-commit hook must not produce.
  if (scanned.length === 0) {
    return { exitCode: 0, output: "test isolation (local): 0 applicable test files; skipped" + NL }
  }

  const baseline = await readBaseline(root)
  const comparison = compareBaseline(
    baseline,
    violations.map((violation) => violationKey(violation)),
  )
  const fresh = comparison.fresh
  const freshViolations = violations.filter((violation) => fresh.includes(violationKey(violation)))

  if (fresh.length > 0) {
    let output = "\nNEW test isolation violations (" + fresh.length + "):\n"
    for (const violation of freshViolations) {
      const rule = RULES[violation.rule]
      output += "\n  " + violation.rule + "  " + violation.file + ":" + violation.line + "\n"
      output += "    " + violation.detail + "\n"
      output += "    " + rule.title + "\n"
      output += "    " + rule.message + "\n"
    }
    output +=
      "\ntest isolation (local): " +
      scanned.length +
      " files, " +
      violations.length +
      " violations (" +
      comparison.baselined +
      " baselined, " +
      freshViolations.length +
      " new)\n"
    output += "\nfix the violations; the local gate never edits the baseline.\n"
    return { exitCode: 1, output }
  }

  let output = "test isolation (local): " + scanned.length + " files, " + violations.length + " violations"
  output += " (" + comparison.baselined + " baselined, 0 new)\n"
  output += "all test isolation rules satisfied for the selected files\n"
  return { exitCode: 0, output }
}

async function runDefault(root: string, argv: string[]): Promise<CheckCliResult> {
  const fix = argv.includes("--fix")
  const { violations, testFiles: files, baseline, comparison, freshViolations } = await runGateCheck(root)
  const fresh = comparison.fresh
  let output = ""

  if (fix) {
    const next = rebuildBaseline(baseline, violations)
    const before = baselineSize(baseline)
    const after = baselineSize(next)
    if (comparison.fresh.length > 0) {
      output += "refusing to grow the baseline: " + before + " -> " + after + " violations" + NL
      output += "the baseline may only shrink; fix the new violations instead of recording them." + NL
      return { exitCode: 1, output }
    }
    await writeBaseline(root, next)
    output += "baseline rewritten: " + next.entries.length + " entries, " + after + " violations" + NL
    return { exitCode: 0, output }
  }

  let failed = false

  if (fresh.length > 0) {
    failed = true
    output += "\nNEW test isolation violations (" + fresh.length + "):\n"
    for (const violation of freshViolations) {
      const rule = RULES[violation.rule]
      output += "\n  " + violation.rule + "  " + violation.file + ":" + violation.line + "\n"
      output += "    " + violation.detail + "\n"
      output += "    " + rule.title + "\n"
      output += "    " + rule.message + "\n"
    }
  }

  if (comparison.stale.length > 0) {
    failed = true
    output += "\nSTALE baseline entries (" + comparison.stale.length + "):\n"
    for (const entry of comparison.stale) {
      const rule = RULES[entry.rule]
      output += "\n  " + entry.rule + "  " + entry.file + "\n"
      output += "    " + rule.title + "\n"
      output += "    " + RULES.TISO007.message + "\n"
    }
  }

  output +=
    "\ntest isolation: " +
    files.length +
    " test files, " +
    violations.length +
    " violations (" +
    comparison.baselined +
    " baselined, " +
    freshViolations.length +
    " new, " +
    comparison.stale.length +
    " stale)\n"

  if (failed) {
    output += "\nfix the violations, or run 'bun run check:test-isolation -- --fix' after reviewing each one.\n"
    return { exitCode: 1, output }
  }
  output += "all test isolation rules satisfied\n"
  return { exitCode: 0, output }
}

/** Run one check:test-isolation invocation and report its exit code and output. */
export async function runCheckCli(argv: string[], root: string): Promise<CheckCliResult> {
  if (argv.includes("--seed-rule")) return runSeedRule(root, argv)
  if (argv.includes("--files")) return runFiles(root, argv)
  return runDefault(root, argv)
}

async function main() {
  const root = path.resolve(import.meta.dir, "..", "..", "..", "..")
  const result = await runCheckCli(process.argv.slice(2), root)
  process.stdout.write(result.output)
  if (result.exitCode !== 0) process.exit(result.exitCode)
}

if (import.meta.main) {
  await main()
}
