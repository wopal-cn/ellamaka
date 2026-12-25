import { expect, test } from "bun:test"
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import path from "node:path"
import { jobSteps } from "../verify"
import { planning } from "../run-tests"
import { planLayer, type ConcretePackage } from "../run-tests-root"
import { insideGitRepository, resolveTempRoot } from "../../../ellamaka-core/test/lib/temp-root"
import { loadRepositoryFiles } from "./check"
import { INTEGRATION_FILES, INTEGRATION_ROOTS } from "./rules"
import { scanRepository } from "./scan"

const repoRoot = path.resolve(import.meta.dir, "..", "..", "..", "..")

function read(relative: string) {
  return readFileSync(path.join(repoRoot, relative), "utf8")
}

/** The string entries of an exported array literal in a source file. */
function arrayItems(source: string, name: string): string[] {
  const start = source.indexOf("export const " + name)
  expect(start).toBeGreaterThan(-1)
  const open = source.indexOf("[", start)
  const close = source.indexOf("]", open)
  const body = source.slice(open + 1, close)
  return [...body.matchAll(/"([^"]+)"/g)].map((match) => match[1] ?? "")
}

test("opencode integration directories still match the runner configuration", () => {
  const dirs = arrayItems(read("packages/opencode/script/run-tests.ts"), "INTEGRATION_DIRS")
  const prefix = "packages/opencode/test/"
  const declared = INTEGRATION_ROOTS.filter((root) => root.startsWith(prefix)).map((root) => root.slice(prefix.length))
  expect([...declared].sort()).toEqual([...dirs].sort())
})

test("cordis integration files still match its test:integration script", () => {
  // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- The manifest is repository-owned and only scripts is read.
  const manifest = JSON.parse(read("packages/ellamaka-cordis/package.json")) as { scripts: Record<string, string> }
  const command = manifest.scripts["test:integration"] ?? ""
  const pattern = /test\/[A-Za-z0-9_.-]+[.]test[.]ts/g
  const files = [...command.matchAll(pattern)].map((match) => "packages/ellamaka-cordis/" + match[0])
  const declared = INTEGRATION_FILES.filter((file) => file.startsWith("packages/ellamaka-cordis/"))
  expect([...declared].sort()).toEqual([...new Set(files)].sort())
})

test("every listed integration file exists", () => {
  for (const file of INTEGRATION_FILES) {
    expect(statSync(path.join(repoRoot, file)).isFile()).toBe(true)
  }
})

test("cordis excludes every declared integration file from its unit command", () => {
  // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- Repository-owned manifest, only scripts is read.
  const manifest = JSON.parse(read("packages/ellamaka-cordis/package.json")) as { scripts: Record<string, string> }
  const command = manifest.scripts["test:unit"] ?? ""
  const pattern = /--path-ignore-patterns\s+['"]([^'"]+)['"]/.exec(command)?.[1]
  expect(pattern).toBeDefined()
  const ignored = new Bun.Glob(pattern!)
  const prefix = "packages/ellamaka-cordis/"
  for (const file of INTEGRATION_FILES.filter((file) => file.startsWith(prefix))) {
    expect(ignored.match(file.slice(prefix.length)), file).toBe(true)
  }
})

test("package discovery covers every package with executable Bun tests across test/, src/, script/, and nested sdk/js", async () => {
  const fs = await loadRepositoryFiles(repoRoot)
  const { packages } = scanRepository(fs, repoRoot)
  const discoveredDirs = packages.map((p) => p.packageDir)

  expect(discoveredDirs).toContain("packages/opencode")
  expect(discoveredDirs).toContain("packages/ellamaka-core")
  expect(discoveredDirs).toContain("packages/ellamaka-app")
  expect(discoveredDirs).toContain("packages/ellamaka-desktop")
  expect(discoveredDirs).toContain("packages/ellamaka-cordis")
  expect(discoveredDirs).toContain("packages/ui")
  expect(discoveredDirs).toContain("packages/sdk/js")
  expect(discoveredDirs).toContain("packages/wopalspace")

  const opencodePkg = packages.find((p) => p.packageDir === "packages/opencode")!
  expect(opencodePkg.preloadValid).toBe(true)
  expect(opencodePkg.testFiles.some((f) => f.startsWith("packages/opencode/script/"))).toBe(true)
  expect(opencodePkg.testFiles.some((f) => f.startsWith("packages/opencode/src/"))).toBe(true)

  const corePkg = packages.find((p) => p.packageDir === "packages/ellamaka-core")!
  expect(corePkg.preloadValid).toBe(true)
  expect(corePkg.homeBindings.length).toBeGreaterThan(0)

  // Every package configured in run-tests-root.ts must be present in the scanner discovery list
  const rootPlanned = new Set<ConcretePackage>([
    ...planLayer("unit", "all").map((c) => c.pkg),
    ...planLayer("integration", "all").map((c) => c.pkg),
    ...planLayer("e2e", "all").map((c) => c.pkg),
  ])
  for (const pkg of rootPlanned) {
    expect(discoveredDirs).toContain(`packages/${pkg}`)
  }

  // Every non-preload package must have zero Home bindings (no-global-paths)
  for (const pkg of packages) {
    if (!pkg.preloadValid) {
      expect(pkg.homeBindings, `${pkg.packageDir} has Home bindings without valid preload`).toEqual([])
    }
  }

  // File-level coverage check against opencode's actual runner planning (unit + integration + e2e)
  const opencodeTestRoot = path.join(repoRoot, "packages/opencode/test")
  const runnerEntries = [
    ...planning("unit", opencodeTestRoot),
    ...planning("integration", opencodeTestRoot),
    ...planning("e2e", opencodeTestRoot),
  ]
  const scannedOpencodeFiles = new Set(opencodePkg.testFiles)
  const scannedOpencodeHelpers = new Set(opencodePkg.reachableHelpers)
  for (const entry of runnerEntries) {
    const normalized = `packages/opencode/${entry.replace(/\/$/, "")}`
    if (entry.endsWith(".test.ts") || entry.endsWith(".test.tsx")) {
      expect(scannedOpencodeFiles.has(normalized), `missing runner file ${normalized}`).toBe(true)
    } else {
      const existingCodeFiles = [...fs.files.keys()].filter(
        (f) => f.startsWith(normalized + "/") && /\.(?:[cm]?[jt]s|[jt]sx)$/.test(f),
      )
      for (const file of existingCodeFiles) {
        expect(
          scannedOpencodeFiles.has(file) || scannedOpencodeHelpers.has(file),
          `runner dir ${normalized} code file ${file} not covered by scan`,
        ).toBe(true)
      }
    }
  }
  expect(scannedOpencodeHelpers.size).toBeGreaterThan(0)

  // File-level coverage check against ellamaka-cordis test:contracts and test:integration
  // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion
  const cordisManifest = JSON.parse(read("packages/ellamaka-cordis/package.json")) as {
    scripts: Record<string, string>
  }
  const cordisPkg = packages.find((p) => p.packageDir === "packages/ellamaka-cordis")!
  const scannedCordisFiles = new Set(cordisPkg.testFiles)
  for (const scriptKey of ["test:contracts", "test:integration", "test:tools"]) {
    const cmd = cordisManifest.scripts[scriptKey] ?? ""
    for (const match of cmd.matchAll(/(?:src|script|test)\/[A-Za-z0-9_./-]+\.test\.ts/g)) {
      const rel = `packages/ellamaka-cordis/${match[0]}`
      expect(scannedCordisFiles.has(rel), `cordis ${scriptKey} file ${rel} missing from scan`).toBe(true)
    }
  }

  // Verify Playwright .spec.ts e2e entries under packages/ellamaka-app/e2e are also in the scanned file set
  const appPkg = packages.find((p) => p.packageDir === "packages/ellamaka-app")!
  expect(appPkg.testFiles.some((f) => f.startsWith("packages/ellamaka-app/e2e/") && f.endsWith(".spec.ts"))).toBe(true)
})

// Tests must never turn a package directory into scratch space. A probe written
// under `<package>/.tmp` survives its test run as an empty directory, is not
// gitignored, and silently pollutes every later scan of the repository.
test("no package directory contains a stray temporary directory", () => {
  const strays: string[] = []
  const packagesDir = path.join(repoRoot, "packages")
  if (existsSync(path.join(repoRoot, ".tmp"))) strays.push(".tmp")
  for (const entry of readdirSync(packagesDir)) {
    const candidate = path.join(packagesDir, entry, ".tmp")
    if (existsSync(candidate)) strays.push(`packages/${entry}/.tmp`)
  }
  expect(
    strays,
    "test probes belong in .wopal-space/.tmp or the owning package's scoped temp fixture, never in a package directory",
  ).toEqual([])
})

// A fixture that creates a git worktree inside a checkout registers it in that
// checkout's .git/worktrees. Deleting the temp directory removes the files but
// not the registration, so the real repo keeps a phantom entry forever and the
// leak survives in a place no test cleanup reaches.
//
// This checks the behavior rather than the preload's text: the shared home-preload
// base must resolve a temp root outside every checkout even when a caller hands it
// a TMPDIR inside one. The per-package subprocess tests prove the rest of the
// contract (TMPDIR and WOPAL_HOME actually redirected, Home reclaimed on exit).
test("the test temp root always resolves outside every git checkout", () => {
  const repoRoot = path.resolve(import.meta.dir, "..", "..", "..", "..")
  // A TMPDIR inside the workspace is the real hazard: agents are told to write
  // scratch files under <space>/.wopal-space/.tmp, which sits in the space repo.
  // Use an existing directory so this probe never creates a stray one inside a
  // package (resolveTempRoot mkdirs its candidates).
  const insideCheckout = path.join(repoRoot, "packages", "opencode", "test", "fixture")
  expect(insideGitRepository(insideCheckout)).toBe(true)
  const resolved = resolveTempRoot([insideCheckout, "/tmp", "/var/tmp"])
  expect(insideGitRepository(resolved)).toBe(false)
})

test("the shared home-preload base refuses a temp root inside a checkout", () => {
  const repoRoot = path.resolve(import.meta.dir, "..", "..", "..", "..")
  expect(() => resolveTempRoot([repoRoot])).toThrow(/outside a git repository/)
})

// --- file-level CI coverage: every non-E2E test file must have an owner -----
//
// A package can declare test:ci and still skip files: a hardcoded file list can
// drop a suite, and a --path-ignore-patterns can grow to swallow real tests.
// This gate resolves only *active* CI workflow invocations (turbo `test:ci`,
// `bun run --cwd <pkg> <script>`, root `bun run <script>`, and explicit
// `bun test` steps) to the files they actually execute, and fails when any
// non-E2E test file belongs to none of them. Zero exemptions: a green test:ci
// script is not proof of coverage; only the file set executed by CI is.

/** E2E suites run under their own Playwright/runner layer, never test:ci. */
function isE2ETestFile(file: string): boolean {
  if (/(^|\/)e2e\//.test(file)) return true
  if (/-e2e\.test\.[cm]?[jt]sx?$/.test(file)) return true
  return /\.spec\.[cm]?[jt]sx?$/.test(file)
}

/**
 * A `.test` file under a `fixtures/` directory is a sample the suites consume
 * (e.g. packages/ellamaka-app/script/fixtures/src/leaky.test.ts), not a test the
 * runner executes. The singular `test/fixture/` directory holds real helper
 * tests, so only the plural fixture-input directory is excluded.
 */
function isFixtureInputTestFile(file: string): boolean {
  return /(^|\/)fixtures\//.test(file)
}

const SEPARATE_VALUE_FLAGS = new Set([
  "--timeout",
  "--conditions",
  "--preload",
  "--reporter",
  "--reporter-outfile",
  "--path-ignore-patterns",
  "--config",
  "--max-concurrency",
  "--rerun-each",
  "--seed",
  "--test-name-pattern",
  "-t",
])

/** The positionals and ignore globs of a `bun test` invocation, or undefined. */
function parseBunTestTargets(command: string): { positionals: string[]; ignorePatterns: string[] } | undefined {
  const marker = command.indexOf("bun test")
  if (marker < 0) return undefined
  const tokens = command.slice(marker + "bun test".length).match(/"[^"]*"|'[^']*'|\S+/g) ?? []
  const positionals: string[] = []
  const ignorePatterns: string[] = []
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]
    if (token === undefined) continue
    if (!token.startsWith("-")) {
      positionals.push(token.replace(/^['"]|['"]$/g, ""))
      continue
    }
    const [flag, inline] = token.split("=", 2) as [string, string | undefined]
    if (flag === "--path-ignore-patterns") {
      const value = inline ?? tokens[++index]?.replace(/^['"]|['"]$/g, "")
      if (value) ignorePatterns.push(value)
    } else if (inline === undefined && SEPARATE_VALUE_FLAGS.has(flag)) {
      index++
    }
  }
  return { positionals, ignorePatterns }
}

/** The `bunfig.toml` `[test] root`, relative to the package, when declared. */
function bunfigTestRoot(fs: { files: Map<string, string> }, packageDir: string): string | undefined {
  const raw = fs.files.get(packageDir === "." ? "bunfig.toml" : packageDir + "/bunfig.toml")
  if (!raw) return undefined
  let inTest = false
  for (const line of raw.split("\n")) {
    const trimmed = line.trim()
    if (trimmed.startsWith("[")) {
      inTest = trimmed === "[test]"
      continue
    }
    if (!inTest) continue
    const match = /^root\s*=\s*"([^"]+)"/.exec(trimmed)
    if (match?.[1]) return match[1]
  }
  return undefined
}

/** The repo-relative test files a single `bun test` target names. */
function expandTarget(packageDir: string, target: string, allTestFiles: string[]): string[] {
  const joined = path.posix.normalize(path.posix.join(packageDir === "." ? "" : packageDir, target))
  if (joined === "." || joined === "") return [...allTestFiles]
  if (/[*?{]/.test(joined)) {
    const glob = new Bun.Glob(joined)
    return allTestFiles.filter((file) => glob.match(file))
  }
  return allTestFiles.filter((file) => file === joined || file.startsWith(joined + "/"))
}

/** The files one package script (`test:ci` / `test:tools` / root script) actually executes. */
function scriptCoverage(
  command: string | undefined,
  packageDir: string,
  candidateFiles: string[],
  fs: { files: Map<string, string> },
): Set<string> {
  const covered = new Set<string>()
  const parsed = command ? parseBunTestTargets(command) : undefined
  if (!parsed) return covered
  const ignored = parsed.ignorePatterns.map((glob) => new Bun.Glob(glob))
  const isIgnored = (file: string) => ignored.some((glob) => glob.match(file))
  if (parsed.positionals.length === 0) {
    const root = bunfigTestRoot(fs, packageDir)
    const scope = root
      ? path.posix.normalize(path.posix.join(packageDir === "." ? "" : packageDir, root))
      : packageDir
    for (const file of candidateFiles) {
      if (!(scope === "." || scope === "" || file.startsWith(scope + "/"))) continue
      if (isIgnored(file)) continue
      covered.add(file)
    }
    return covered
  }
  for (const target of parsed.positionals) {
    for (const file of expandTarget(packageDir, target, candidateFiles)) {
      if (isIgnored(file)) continue
      covered.add(file)
    }
  }
  return covered
}

type WorkflowStep = {
  run?: string
  if?: string | boolean
  "working-directory"?: string
}

type WorkflowJob = {
  if?: string | boolean
  steps?: WorkflowStep[]
}

/** Treat jobs/steps guarded by an `if:` condition as non-unconditional (not guaranteed to run). */
function isDisabledOrConditional(condition: string | boolean | undefined): boolean {
  if (condition === undefined || condition === true) return false
  if (condition === false) return true
  const trimmed = condition.trim()
  if (trimmed === "true" || trimmed === "${{ true }}") return false
  return true
}

/**
 * Resolve every test file that the workflow actually executes unconditionally:
 * - `bunx turbo run <task>` -> runs `<task>` in every package declaring it;
 * - `bun run --cwd <dir> <script>` -> runs `<script>` from `<dir>/package.json`;
 * - `bun run <script>` -> runs `<script>` from the step's working-directory `package.json`;
 * - `bun test ...` -> explicit test step, honoring `--path-ignore-patterns`.
 */
function resolveWorkflowCoverage(
  workflowYaml: string,
  packages: Array<{ packageDir: string; testFiles: string[] }>,
  fs: { files: Map<string, string> },
): { covered: Set<string>; turboTasks: Set<string>; packagesWithActiveScript: Set<string> } {
  // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- Repository-owned workflow; only the parsed jobs/steps are read below.
  const workflow = Bun.YAML.parse(workflowYaml) as { jobs?: Record<string, WorkflowJob> }
  const allTestFiles = packages.flatMap((pkg) => pkg.testFiles)
  const pkgByDir = new Map(packages.map((pkg) => [pkg.packageDir, pkg]))
  const scriptsOf = (dir: string): Record<string, string> => {
    const manifestPath = dir === "." ? "package.json" : dir + "/package.json"
    // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- Repository-owned manifest; only scripts is read.
    const manifest = JSON.parse(fs.files.get(manifestPath) ?? "{}") as { scripts?: Record<string, string> }
    return manifest.scripts ?? {}
  }

  const covered = new Set<string>()
  const turboTasks = new Set<string>()
  const packagesWithActiveScript = new Set<string>()

  for (const job of Object.values(workflow.jobs ?? {})) {
    if (isDisabledOrConditional(job.if)) continue
    for (const step of job.steps ?? []) {
      if (isDisabledOrConditional(step.if)) continue
      if (!step.run) continue
      const dir = (step["working-directory"] ?? ".").replace(/^\.\//, "").replace(/\/+$/, "") || "."
      const wrapper = /^scripts\/ci\/verify\.sh job (checks|slow|e2e)$/.exec(step.run.trim())
      const invocations = wrapper?.[1] && dir === "."
        ? jobSteps(wrapper[1]).map((planned) => ({ rawLine: [...planned.command, ...(planned.glob ? [planned.glob] : [])].join(" "), workingDir: planned.cwd ?? "." }))
        : step.run.split("\n").map((rawLine) => ({ rawLine, workingDir: dir }))

      for (const { rawLine, workingDir } of invocations) {
        const line = rawLine.trim()
        if (!line || line.startsWith("#")) continue

        // 1. `bunx turbo run <task>` / `turbo run <task>`
        const turboMatch = /\bturbo\s+run\s+([A-Za-z0-9:_-]+)/.exec(line)
        if (turboMatch?.[1]) {
          const task = turboMatch[1]
          turboTasks.add(task)
          for (const pkg of packages) {
            const cmd = scriptsOf(pkg.packageDir)[task]
            if (!cmd) continue
            packagesWithActiveScript.add(pkg.packageDir)
            for (const file of scriptCoverage(cmd, pkg.packageDir, pkg.testFiles, fs)) covered.add(file)
          }
          continue
        }

        // 2. `bun run --cwd <dir> <script>`
        const cwdRunMatch = /\bbun\s+run\s+--cwd(?:=|\s+)([^\s'"]+|'[^']+'|"[^"]+")\s+([A-Za-z0-9:_-]+)/.exec(line)
        if (cwdRunMatch?.[1] && cwdRunMatch[2]) {
          const dir = path.posix.normalize(
            path.posix.join(workingDir === "." ? "" : workingDir, cwdRunMatch[1].replace(/^['"]|['"]$/g, "")),
          )
          const scriptName = cwdRunMatch[2]
          const cmd = scriptsOf(dir)[scriptName]
          if (cmd) {
            packagesWithActiveScript.add(dir)
            const candidates = pkgByDir.get(dir)?.testFiles ?? allTestFiles
            for (const file of scriptCoverage(cmd, dir, candidates, fs)) covered.add(file)
          }
          continue
        }

        // 3. `bun run <script>` in the step's working directory
        const localRunMatch = /\bbun\s+run\s+([A-Za-z0-9:_-]+)/.exec(line)
        if (localRunMatch?.[1]) {
          const scriptName = localRunMatch[1]
          const cmd = scriptsOf(workingDir)[scriptName]
          if (cmd) {
            const candidates = workingDir === "." ? allTestFiles : (pkgByDir.get(workingDir)?.testFiles ?? allTestFiles)
            for (const file of scriptCoverage(cmd, workingDir, candidates, fs)) covered.add(file)
          }
          continue
        }

        // 4. Direct `bun test ...` step (honoring `--path-ignore-patterns`)
        if (line.includes("bun test")) {
          for (const file of scriptCoverage(line, workingDir, allTestFiles, fs)) covered.add(file)
        }
      }
    }
  }

  return { covered, turboTasks, packagesWithActiveScript }
}

test("every non-E2E test file is actually executed by an unconditional CI workflow entry point", async () => {
  const fs = await loadRepositoryFiles(repoRoot)
  const { packages } = scanRepository(fs, repoRoot)
  const workflowText = readFileSync(path.join(repoRoot, ".github", "workflows", "ci.yml"), "utf8")
  const { covered, packagesWithActiveScript } = resolveWorkflowCoverage(workflowText, packages, fs)

  const packagesWithoutOwner: string[] = []
  const uncovered: string[] = []

  for (const pkg of packages) {
    const required = pkg.testFiles.filter((file) => !isE2ETestFile(file) && !isFixtureInputTestFile(file))
    if (required.length === 0) continue

    const hasStepCoverage = required.some((file) => covered.has(file))
    if (!packagesWithActiveScript.has(pkg.packageDir) && !hasStepCoverage) {
      packagesWithoutOwner.push(pkg.packageDir)
    }

    for (const file of required) {
      if (!covered.has(file)) uncovered.push(file)
    }
  }

  expect(packagesWithoutOwner, "package has tests but no active CI entry point executes them").toEqual([])
  expect(uncovered, "non-E2E test files that no active CI entry point executes").toEqual([])
})

test("CI file coverage gate detects removed test:tools invocation, step exclusions, and conditional/disabled steps", () => {
  const synthFs = {
    files: new Map<string, string>([
      ["package.json", JSON.stringify({ name: "root", scripts: {} })],
      [
        "packages/demo/package.json",
        JSON.stringify({
          name: "@wopal/demo",
          scripts: {
            "test:ci": "bun test --path-ignore-patterns '**/slow.test.ts'",
            "test:tools": "bun test test/slow.test.ts",
          },
        }),
      ],
    ]),
  }
  const synthPackages = [
    {
      packageDir: "packages/demo",
      testFiles: ["packages/demo/test/unit.test.ts", "packages/demo/test/slow.test.ts"],
    },
    {
      packageDir: ".",
      testFiles: ["scripts/lib/a.test.ts", "scripts/lib/b.test.ts"],
    },
  ]

  // 1. Removing the slow-job `test:tools` call leaves slow.test.ts uncovered even though package.json still declares test:tools.
  const withoutSlowCall = [
    "jobs:",
    "  ci:",
    "    steps:",
    "      - run: bunx turbo run test:ci",
  ].join("\n")
  const r1 = resolveWorkflowCoverage(withoutSlowCall, synthPackages, synthFs)
  expect(r1.covered.has("packages/demo/test/unit.test.ts")).toBe(true)
  expect(r1.covered.has("packages/demo/test/slow.test.ts")).toBe(false)

  // 2. Adding --path-ignore-patterns to an explicit workflow `bun test` step excludes that file from coverage.
  const withStepExclusion = [
    "jobs:",
    "  ci:",
    "    steps:",
    "      - run: bun test --config /dev/null --path-ignore-patterns '**/b.test.ts' scripts/lib/*.test.ts",
  ].join("\n")
  const r2 = resolveWorkflowCoverage(withStepExclusion, synthPackages, synthFs)
  expect(r2.covered.has("scripts/lib/a.test.ts")).toBe(true)
  expect(r2.covered.has("scripts/lib/b.test.ts")).toBe(false)

  // 3. A conditionally disabled job or step (`if: false` / `if: github.event_name == ...`) does not count as coverage.
  const withDisabledStep = [
    "jobs:",
    "  slow:",
    "    steps:",
    "      - if: false",
    "        run: bun run --cwd packages/demo test:tools",
    "  conditional:",
    "    if: github.event_name == 'workflow_dispatch'",
    "    steps:",
    "      - run: bun test --config /dev/null scripts/lib/*.test.ts",
  ].join("\n")
  const r3 = resolveWorkflowCoverage(withDisabledStep, synthPackages, synthFs)
  expect(r3.covered.has("packages/demo/test/slow.test.ts")).toBe(false)
  expect(r3.covered.has("scripts/lib/a.test.ts")).toBe(false)
})
