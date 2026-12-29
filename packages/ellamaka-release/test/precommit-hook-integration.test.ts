import { afterAll, describe, expect, test } from "bun:test"
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "fs"
import { tmpdir } from "os"
import { dirname, join, resolve } from "path"
import { fileURLToPath } from "url"

const currentDir = dirname(fileURLToPath(import.meta.url))
const root = resolve(currentDir, "..", "..", "..")
const workflowText = (file: string) => readFileSync(join(root, ".github", "workflows", file), "utf8")

const hook = readFileSync(join(root, ".husky", "pre-commit"), "utf8")
const gitleaksIgnore = readFileSync(join(root, ".gitleaksignore"), "utf8")

/** Gitleaks release pinned by the wrapper, plus the official checksums. */
const PINNED_VERSION = "8.30.1"
const PINNED_CHECKSUMS: Record<string, string> = {
  darwin_arm64: "b40ab0ae55c505963e365f271a8d3846efbc170aa17f2607f13df610a9aeb6a5",
  darwin_x64: "dfe101a4db2255fc85120ac7f3d25e4342c3c20cf749f2c20a18081af1952709",
  linux_arm64: "e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080",
  linux_x64: "551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb",
}

function platformKey(): string {
  const os = process.platform === "darwin" ? "darwin" : "linux"
  const arch = process.arch === "arm64" ? "arm64" : "x64"
  return `${os}_${arch}`
}

const cacheHome = mkdtempSync(join(tmpdir(), "ellamaka-gitleaks-cache-"))
const scratch = mkdtempSync(join(tmpdir(), "ellamaka-gitleaks-scratch-"))

afterAll(() => {
  rmSync(cacheHome, { recursive: true, force: true })
  rmSync(scratch, { recursive: true, force: true })
})

/** A PATH without any global gitleaks, as on a clean developer machine. */
const minimalPath = "/usr/bin:/bin:/usr/sbin:/sbin"

function cleanGitEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue
    if (key.startsWith("GIT_")) continue
    env[key] = value
  }
  return env
}

function runWrapper(args: string[], cwd: string, extraEnv: Record<string, string> = {}) {
  const result = Bun.spawnSync({
    cmd: ["bash", join(root, "scripts", "ci", "run-gitleaks.sh"), ...args],
    cwd,
    env: { ...cleanGitEnv(), PATH: minimalPath, XDG_CACHE_HOME: cacheHome, ...extraEnv },
  })
  return {
    exitCode: result.exitCode,
    output: `${result.stdout.toString()}${result.stderr.toString()}`,
  }
}

function git(cwd: string, args: string[]) {
  const result = Bun.spawnSync({ cmd: ["git", ...args], cwd, env: { ...cleanGitEnv(), PATH: minimalPath } })
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr.toString()}`)
  return result.stdout.toString()
}

/**
 * Run the pre-commit hook the way husky actually runs it: write the hook into the
 * repository under test and execute it as a file with `sh -e <path>`, so `$0` is
 * the hook path and `-e` is on. The earlier form, `sh -c "<hook text>"`, set `$0`
 * to `sh`. The hook's own bash re-exec branch keys off `$0` being a real path, so
 * under dash (Ubuntu's `/bin/sh`) that branch never fired and the hook bailed out
 * with "this hook needs bash" — a failure that only appears on Linux CI, never on
 * macOS where `/bin/sh` is bash.
 *
 * The host `sh` stays the default so the suite covers the shell a developer
 * actually commits under; the dash-specific regression passes an explicit shell.
 */
function runHook(repo: string, extraEnv: Record<string, string> = {}, shell = "sh") {
  const hookPath = join(repo, ".husky", "pre-commit")
  mkdirSync(dirname(hookPath), { recursive: true })
  writeFileSync(hookPath, hook, { mode: 0o755 })
  return Bun.spawnSync({
    cmd: [shell, "-e", hookPath],
    cwd: repo,
    env: { ...cleanGitEnv(), ...extraEnv },
  })
}

/** Resolve a dash binary for the Linux `/bin/sh` regression; the test fails loudly if absent. */
function dashShell(): string {
  for (const candidate of [Bun.which("dash"), "/bin/dash", "/usr/bin/dash"]) {
    if (candidate && existsSync(candidate)) return candidate
  }
  throw new Error("dash is required for the Linux /bin/sh pre-commit regression (install dash)")
}

function parseCalls(capture: string, callMarker: string): string[][] {
  const tokens = capture.split("\0")
  if (tokens[tokens.length - 1] === "") tokens.pop()
  const calls: string[][] = []
  for (const token of tokens) {
    if (token === callMarker) {
      calls.push([])
      continue
    }
    const current = calls[calls.length - 1]
    if (!current) throw new Error("the capture starts with an argument instead of a call marker")
    current.push(token)
  }
  return calls
}

/** The hook made no `bun`/`bunx` call at all, so the capture file never appeared. */
function readCalls(capture: string, callMarker: string): string[][] {
  if (!existsSync(capture)) return []
  return parseCalls(readFileSync(capture, "utf8"), callMarker)
}

describe("pre-commit hook", () => {
  test("does not run any test suite", () => {
    // Test suites moved to the nightly/manual CI workflow and the release
    // gate. A pre-commit suite is a tax people skip with --no-verify.
    expect(hook).not.toMatch(/bun test|test:unit|test:integration|test:tools|test:ci/)
    expect(hook).not.toContain("typecheck")
  })

  test("checks only staged files with the repository lint command", () => {
    const executable = hook
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("#"))
      .join("\n")
    expect(executable).toContain("git diff --cached --name-only -z")
    // `T` (type change) must be in the filter: a symlink replaced by a regular
    // file still has content to check. Without it such a commit bypasses all
    // three gates.
    expect(executable).toMatch(/--diff-filter=[ACMRT]*T/)
    // Incremental mode: `lint:files` judges only the selected files against the
    // baseline. The bare `lint` command would compare the whole repository and
    // is not what a staged-only hook should run. Asserted against the executable
    // lines only, so the header prose cannot satisfy it.
    expect(executable).toContain("bun run lint:files")
    expect(executable).not.toMatch(/bun run lint[^:]/)
  })

  test("includes a staged type change in the checked file set", () => {
    // Real Git proof for the `T` status: a tracked symlink replaced by a
    // regular file is reported by `git diff --cached` as `T`, not `M`.
    const repo = mkdtempSync(join(scratch, "hook-type-change-"))
    const bin = join(repo, "test-bin")
    const capture = join(repo, "bun-argv")
    const callMarker = "<call>"
    mkdirSync(bin)
    mkdirSync(join(repo, "scripts", "ci"), { recursive: true })
    writeFileSync(
      join(bin, "bun"),
      '#!/bin/sh\nprintf \'%s\\0\' "$CALL_MARKER" >> "$ELLAMAKA_TEST_CAPTURE"\nprintf \'%s\\0\' "$@" >> "$ELLAMAKA_TEST_CAPTURE"\n',
      { mode: 0o755 },
    )
    writeFileSync(join(repo, "scripts", "ci", "run-gitleaks.sh"), 'touch "$GITLEAKS_MARKER"\nexit 0\n')
    git(repo, ["init", "-q"])
    git(repo, ["config", "user.email", "hook-test@example.com"])
    git(repo, ["config", "user.name", "hook test"])
    // A tracked symlink, committed first, then replaced by a regular file.
    writeFileSync(join(repo, "target.ts"), "export const target = 1\n")
    symlinkSync("target.ts", join(repo, "linked.ts"))
    git(repo, ["add", "target.ts", "linked.ts"])
    git(repo, ["commit", "-q", "-m", "init"])
    rmSync(join(repo, "linked.ts"))
    writeFileSync(join(repo, "linked.ts"), "export const linked = 1\n")
    git(repo, ["add", "linked.ts"])

    expect(git(repo, ["diff", "--cached", "--name-status"])).toContain("T\tlinked.ts")

    const scannerRan = join(repo, "gitleaks-ran")
    const result = runHook(repo, {
      PATH: `${bin}:${minimalPath}`,
      TMPDIR: repo,
      ELLAMAKA_TEST_CAPTURE: capture,
      CALL_MARKER: callMarker,
      GITLEAKS_MARKER: scannerRan,
    })
    expect(result.exitCode, result.stdout.toString() + result.stderr.toString()).toBe(0)

    const calls = parseCalls(readFileSync(capture, "utf8"), callMarker)
    // The type-changed file reaches lint. Before the fix it produced no calls
    // at all and the hook exited 0 without checking anything.
    expect(calls[0]).toEqual(["run", "lint:files", "--", "linked.ts"])
    expect(existsSync(scannerRan)).toBe(true)
  })

  test("passes filenames containing n and spaces to both checks as intact arguments", () => {
    const repo = mkdtempSync(join(scratch, "hook-argv-"))
    const bin = join(repo, "test-bin")
    const capture = join(repo, "bun-argv")
    // A value that cannot collide with a real argv token.
    const callMarker = "<call>"
    mkdirSync(bin)
    mkdirSync(join(repo, "packages", "with spaces"), { recursive: true })
    mkdirSync(join(repo, "scripts", "ci"), { recursive: true })
    // The hook calls `bun` once per stage, so every invocation is appended with
    // a record marker instead of overwriting the previous one. Arguments are
    // NUL-separated so a path containing spaces survives intact.
    writeFileSync(
      join(bin, "bun"),
      '#!/bin/sh\nprintf \'%s\\0\' "$CALL_MARKER" >> "$ELLAMAKA_TEST_CAPTURE"\nprintf \'%s\\0\' "$@" >> "$ELLAMAKA_TEST_CAPTURE"\n',
      { mode: 0o755 },
    )
    // The scanner is an external boundary; this test observes shell argv only.
    writeFileSync(join(repo, "scripts", "ci", "run-gitleaks.sh"), "exit 0\n")
    const files = ["packages/button.ts", "packages/with spaces/plugin.ts"]
    for (const file of files) writeFileSync(join(repo, file), "export {}\n")
    git(repo, ["init", "-q"])
    git(repo, ["add", "--", ...files])
    const result = runHook(repo, {
      PATH: `${bin}:${minimalPath}`,
      ELLAMAKA_TEST_CAPTURE: capture,
      CALL_MARKER: callMarker,
    })
    expect(result.stderr.toString()).toBe("")
    expect(result.exitCode).toBe(0)

    // Split the capture back into one argv array per `bun` invocation.
    const calls = parseCalls(readFileSync(capture, "utf8"), callMarker)

    // Lint receives the staged files themselves, in order and unsplit.
    expect(calls[0]).toEqual(["run", "lint:files", "--", ...files])
    // The format scope resolver is invoked without the paths: `--intersect`
    // reads them from stdin, so no staged filename may leak into its argv.
    expect(calls[1]).toEqual(["run", "packages/ellamaka-devtools/src/format/files.ts", "--intersect"])
    expect(calls.length).toBe(2)
  })

  test("hands the resolved format scope to prettier as intact arguments", () => {
    // W-02: the previous test only proved the resolver is invoked. Here the
    // fake resolver returns a real NUL-separated list, so the test observes the
    // actual argv `prettier --check` receives. A dropped or split filename in
    // the format stage now fails the test instead of passing silently.
    const repo = mkdtempSync(join(scratch, "hook-prettier-argv-"))
    const bin = join(repo, "test-bin")
    const bunCapture = join(repo, "bun-argv")
    const prettierCapture = join(repo, "prettier-argv")
    const resolverStdin = join(repo, "resolver-stdin")
    const scopeList = join(repo, "scope-list")
    const callMarker = "<call>"
    mkdirSync(bin)
    mkdirSync(join(repo, "packages", "with spaces"), { recursive: true })
    mkdirSync(join(repo, "scripts", "ci"), { recursive: true })
    writeFileSync(
      join(bin, "bun"),
      [
        "#!/bin/sh",
        'printf \'%s\\0\' "$CALL_MARKER" >> "$ELLAMAKA_TEST_CAPTURE"',
        'printf \'%s\\0\' "$@" >> "$ELLAMAKA_TEST_CAPTURE"',
        'case "$*" in',
        '  *format/files.ts*) cat > "$ELLAMAKA_RESOLVER_STDIN"; cat "$ELLAMAKA_SCOPE_LIST" ;;',
        "esac",
        "exit 0",
        "",
      ].join("\n"),
      { mode: 0o755 },
    )
    writeFileSync(
      join(bin, "bunx"),
      [
        "#!/bin/sh",
        'printf \'%s\\0\' "$CALL_MARKER" >> "$ELLAMAKA_PRETTIER_CAPTURE"',
        'printf \'%s\\0\' "$@" >> "$ELLAMAKA_PRETTIER_CAPTURE"',
        'exit "${PRETTIER_EXIT_CODE:-0}"',
        "",
      ].join("\n"),
      { mode: 0o755 },
    )
    writeFileSync(join(repo, "scripts", "ci", "run-gitleaks.sh"), 'touch "$GITLEAKS_MARKER"\nexit 0\n')

    const staged = [
      "packages/nname.ts",
      "packages/with spaces/plugin.ts",
      "packages/opencode/src/upstream.ts",
      "docs/notes.md",
    ]
    for (const file of staged) {
      mkdirSync(dirname(join(repo, file)), { recursive: true })
      writeFileSync(join(repo, file), "x\n")
    }
    git(repo, ["init", "-q"])
    git(repo, ["add", "--", ...staged])

    // The resolver's answer: every staged candidate except the upstream file,
    // which sits outside the formatting scope.
    const resolved = staged.filter((file) => !file.startsWith("packages/opencode/"))
    writeFileSync(scopeList, resolved.map((file) => file + "\0").join(""))

    const scannerRan = join(repo, "gitleaks-ran")
    const result = runHook(repo, {
      PATH: `${bin}:${minimalPath}`,
      ELLAMAKA_TEST_CAPTURE: bunCapture,
      ELLAMAKA_PRETTIER_CAPTURE: prettierCapture,
      ELLAMAKA_RESOLVER_STDIN: resolverStdin,
      ELLAMAKA_SCOPE_LIST: scopeList,
      CALL_MARKER: callMarker,
      GITLEAKS_MARKER: scannerRan,
    })
    expect(result.exitCode).toBe(0)

    // The candidates the hook handed to the resolver: NUL-separated, unsplit.
    // Compared as sets because git reports the staged paths in its own order.
    const candidates = readFileSync(resolverStdin, "utf8").split("\0")
    if (candidates[candidates.length - 1] === "") candidates.pop()
    expect([...candidates].sort()).toEqual([...staged].sort())

    // And the argv prettier actually received.
    const prettierCalls = parseCalls(readFileSync(prettierCapture, "utf8"), callMarker)
    expect(prettierCalls).toEqual([["prettier", "--check", "--", ...resolved]])
    // Names containing spaces and the letter n survive whole; the upstream file
    // never reaches prettier.
    expect(prettierCalls[0]).toContain("packages/with spaces/plugin.ts")
    expect(prettierCalls[0]).toContain("packages/nname.ts")
    expect(prettierCalls[0]).not.toContain("packages/opencode/src/upstream.ts")
    expect(existsSync(scannerRan)).toBe(true)
  })

  test("fails the commit when prettier fails and still runs gitleaks", () => {
    const repo = mkdtempSync(join(scratch, "hook-prettier-fail-"))
    const bin = join(repo, "test-bin")
    const scopeList = join(repo, "scope-list")
    const resolverStdin = join(repo, "resolver-stdin")
    const bunCapture = join(repo, "bun-argv")
    const prettierCapture = join(repo, "prettier-argv")
    const callMarker = "<call>"
    mkdirSync(bin)
    mkdirSync(join(repo, "scripts", "ci"), { recursive: true })
    writeFileSync(
      join(bin, "bun"),
      [
        "#!/bin/sh",
        'printf \'%s\\0\' "$CALL_MARKER" >> "$ELLAMAKA_TEST_CAPTURE"',
        'printf \'%s\\0\' "$@" >> "$ELLAMAKA_TEST_CAPTURE"',
        'case "$*" in',
        '  *format/files.ts*) cat > "$ELLAMAKA_RESOLVER_STDIN"; cat "$ELLAMAKA_SCOPE_LIST" ;;',
        "esac",
        "exit 0",
        "",
      ].join("\n"),
      { mode: 0o755 },
    )
    writeFileSync(
      join(bin, "bunx"),
      [
        "#!/bin/sh",
        'printf \'%s\\0\' "$CALL_MARKER" >> "$ELLAMAKA_PRETTIER_CAPTURE"',
        'printf \'%s\\0\' "$@" >> "$ELLAMAKA_PRETTIER_CAPTURE"',
        'exit "${PRETTIER_EXIT_CODE:-0}"',
        "",
      ].join("\n"),
      { mode: 0o755 },
    )
    writeFileSync(join(repo, "scripts", "ci", "run-gitleaks.sh"), 'touch "$GITLEAKS_MARKER"\nexit 0\n')
    writeFileSync(join(repo, "docs.md"), "# title\n")
    git(repo, ["init", "-q"])
    git(repo, ["add", "docs.md"])
    writeFileSync(scopeList, "docs.md\0")

    const scannerRan = join(repo, "gitleaks-ran")
    const result = runHook(repo, {
      PATH: `${bin}:${minimalPath}`,
      ELLAMAKA_TEST_CAPTURE: bunCapture,
      ELLAMAKA_PRETTIER_CAPTURE: prettierCapture,
      ELLAMAKA_RESOLVER_STDIN: resolverStdin,
      ELLAMAKA_SCOPE_LIST: scopeList,
      CALL_MARKER: callMarker,
      GITLEAKS_MARKER: scannerRan,
      PRETTIER_EXIT_CODE: "1",
    })
    // A formatting failure on its own is enough to block the commit...
    expect(result.exitCode).not.toBe(0)
    expect(result.stderr.toString()).toContain("bun run format")
    // ...and the secret scan still ran.
    expect(existsSync(scannerRan)).toBe(true)
  })

  test("scans staged content with the repo's gitleaks bootstrap", () => {
    expect(hook).toContain("scripts/ci/run-gitleaks.sh")
    expect(hook).not.toContain("|| true")
    expect(hook).not.toContain("continue-on-error")
    expect(hook).not.toContain("gitleaks git")
  })

  test("runs the bootstrap before the fast checks are considered done", () => {
    // Match the executable lines, not the prose above them: the header comment
    // mentions both commands, and an assertion that lands in a comment proves
    // nothing about the order they actually run in.
    const lintIndex = hook.split("\n").findIndex((line) => line.trimStart().startsWith("bun run lint"))
    const gitleaksIndex = hook
      .split("\n")
      .findIndex((line) => line.trimStart().startsWith("sh scripts/ci/run-gitleaks.sh"))
    expect(lintIndex).toBeGreaterThan(-1)
    expect(gitleaksIndex).toBeGreaterThan(lintIndex)
  })

  test("still scans for secrets after a failing lint or format check", () => {
    // Behavioural proof, not a text-shape check: `bun` fails every stage and the
    // scanner writes its own marker. If the hook used `set -e` (or otherwise
    // aborted on the first failure) the marker would never appear and a secret
    // would reach the commit unnoticed.
    const repo = mkdtempSync(join(scratch, "hook-gitleaks-after-failure-"))
    const bin = join(repo, "test-bin")
    const scannerRan = join(repo, "gitleaks-ran")
    mkdirSync(bin)
    mkdirSync(join(repo, "scripts", "ci"), { recursive: true })
    writeFileSync(join(bin, "bun"), "#!/bin/sh\nexit 1\n", { mode: 0o755 })
    writeFileSync(join(repo, "scripts", "ci", "run-gitleaks.sh"), 'touch "$GITLEAKS_MARKER"\nexit 0\n')
    writeFileSync(join(repo, "broken.ts"), "export const x = 1\n")
    git(repo, ["init", "-q"])
    git(repo, ["add", "broken.ts"])
    const result = runHook(repo, { PATH: `${bin}:${minimalPath}`, GITLEAKS_MARKER: scannerRan })
    expect(existsSync(scannerRan)).toBe(true)
    // The failing checks still fail the commit.
    expect(result.exitCode).not.toBe(0)
  })

  test("runs the staged checks through dash as Linux /bin/sh does", () => {
    // Regression for the Linux-only failure: `/bin/sh` there is dash, while
    // macOS `/bin/sh` is bash. Executing the hook as a real file under dash
    // proves the bash re-exec branch works in the POSIX shell CI uses.
    const repo = mkdtempSync(join(scratch, "hook-dash-success-"))
    const bin = join(repo, "test-bin")
    const capture = join(repo, "bun-argv")
    const scannerRan = join(repo, "gitleaks-ran")
    const callMarker = "<call>"
    mkdirSync(bin)
    mkdirSync(join(repo, "scripts", "ci"), { recursive: true })
    writeFileSync(
      join(bin, "bun"),
      [
        "#!/bin/sh",
        'printf \'%s\\0\' "$CALL_MARKER" >> "$ELLAMAKA_TEST_CAPTURE"',
        'printf \'%s\\0\' "$@" >> "$ELLAMAKA_TEST_CAPTURE"',
        'case "$*" in',
        "  *format/files.ts*) cat >/dev/null; exit 0 ;;",
        "esac",
        "exit 0",
        "",
      ].join("\n"),
      { mode: 0o755 },
    )
    writeFileSync(join(repo, "scripts", "ci", "run-gitleaks.sh"), 'touch "$GITLEAKS_MARKER"\nexit 0\n')
    writeFileSync(join(repo, "thing.ts"), "export const value = 1\n")
    git(repo, ["init", "-q"])
    git(repo, ["add", "thing.ts"])

    const result = runHook(
      repo,
      {
        PATH: `${bin}:${minimalPath}`,
        ELLAMAKA_TEST_CAPTURE: capture,
        CALL_MARKER: callMarker,
        GITLEAKS_MARKER: scannerRan,
      },
      dashShell(),
    )
    expect(result.exitCode).toBe(0)
    // The success path actually ran the lint command on the staged file.
    expect(parseCalls(readFileSync(capture, "utf8"), callMarker)).toEqual([
      ["run", "lint:files", "--", "thing.ts"],
      ["run", "packages/ellamaka-devtools/src/format/files.ts", "--intersect"],
    ])
    expect(existsSync(scannerRan)).toBe(true)
  })

  test("blocks the commit through dash when a check fails and still scans for secrets", () => {
    const repo = mkdtempSync(join(scratch, "hook-dash-failure-"))
    const bin = join(repo, "test-bin")
    const scannerRan = join(repo, "gitleaks-ran")
    mkdirSync(bin)
    mkdirSync(join(repo, "scripts", "ci"), { recursive: true })
    writeFileSync(join(bin, "bun"), "#!/bin/sh\nexit 1\n", { mode: 0o755 })
    writeFileSync(join(repo, "scripts", "ci", "run-gitleaks.sh"), 'touch "$GITLEAKS_MARKER"\nexit 0\n')
    writeFileSync(join(repo, "broken.ts"), "export const x = 1\n")
    git(repo, ["init", "-q"])
    git(repo, ["add", "broken.ts"])

    const result = runHook(repo, { PATH: `${bin}:${minimalPath}`, GITLEAKS_MARKER: scannerRan }, dashShell())
    expect(result.exitCode).not.toBe(0)
    expect(existsSync(scannerRan)).toBe(true)
  })
})

describe("pre-commit test isolation gate", () => {
  interface HookRepoOptions {
    staged: string[]
    contents?: Record<string, string>
    /**
     * Paths committed in a base commit and then removed from the index, so the
     * staged diff really carries a `D` status instead of a mere absence.
     */
    deleted?: string[]
    /** `[from, to]` pairs committed as `from` and staged as a real `R` rename. */
    renamed?: [string, string][]
    baseline?: { version: number; entries: unknown[] }
    realGate?: boolean
    isolationExit?: number
  }

  /**
   * Drive the real hook inside a throwaway repository.
   *
   * `realGate` swaps the `check:test-isolation` stage from a stub for the real
   * gate script, so the isolation tests prove the actual rule and baseline
   * behaviour rather than only the argv shape.
   */
  function runHookRepo(options: HookRepoOptions) {
    const repo = mkdtempSync(join(scratch, "hook-isolation-"))
    const bin = join(repo, "test-bin")
    const capture = join(repo, "bun-argv")
    const callMarker = "<call>"
    mkdirSync(bin)
    mkdirSync(join(repo, "scripts", "ci"), { recursive: true })
    writeFileSync(
      join(bin, "bun"),
      [
        "#!/bin/sh",
        'printf \'%s\\0\' "$CALL_MARKER" >> "$ELLAMAKA_TEST_CAPTURE"',
        'printf \'%s\\0\' "$@" >> "$ELLAMAKA_TEST_CAPTURE"',
        'case "$*" in',
        "  *format/files.ts*) cat >/dev/null; exit 0 ;;",
        "esac",
        'if [ "$1" = "run" ] && [ "$2" = "check:test-isolation" ]; then',
        '  if [ "${REAL_GATE:-0}" = "1" ]; then',
        "    shift 2",
        '    [ "${1:-}" = "--" ] && shift',
        '    exec "$REAL_BUN" "$GATE_SCRIPT" "$@"',
        "  fi",
        '  exit "${ISOLATION_EXIT:-0}"',
        "fi",
        "exit 0",
        "",
      ].join("\n"),
      { mode: 0o755 },
    )
    writeFileSync(join(repo, "scripts", "ci", "run-gitleaks.sh"), "exit 0\n")

    if (options.realGate) {
      cpSync(
        join(root, "packages", "ellamaka-devtools", "src", "test-isolation"),
        join(repo, "packages", "ellamaka-devtools", "src", "test-isolation"),
        { recursive: true },
      )
      // The scanner derives the opencode integration directories from the
      // runner's own INTEGRATION_DIRS, so the fixture must carry that module
      // alongside the gate or importing the scanner fails outright.
      mkdirSync(join(repo, "packages", "ellamaka-devtools", "src", "testing"), { recursive: true })
      cpSync(
        join(root, "packages", "ellamaka-devtools", "src", "testing", "run-tests.ts"),
        join(repo, "packages", "ellamaka-devtools", "src", "testing", "run-tests.ts"),
      )
      symlinkSync(join(root, "node_modules"), join(repo, "node_modules"), "dir")
      const baseline = options.baseline ?? { version: 1, entries: [] }
      mkdirSync(join(repo, ".ci"), { recursive: true })
      writeFileSync(join(repo, ".ci", "test-isolation-baseline.json"), JSON.stringify(baseline, null, 2) + "\n")
    }

    // A rename destination is written after `git mv`; creating it here first
    // would make the move fail on an existing file.
    const renameTargets = new Set((options.renamed ?? []).map(([, to]) => to))
    for (const [file, content] of Object.entries(options.contents ?? {})) {
      if (renameTargets.has(file)) continue
      mkdirSync(dirname(join(repo, file)), { recursive: true })
      writeFileSync(join(repo, file), content)
    }
    git(repo, ["init", "-q"])
    git(repo, ["config", "user.email", "hook-test@example.com"])
    git(repo, ["config", "user.name", "hook test"])
    // Deletions and renames only produce a `D`/`R` status against a base
    // commit: a file that was never committed and is simply absent is invisible
    // to `git diff --cached`. Commit the source paths first, then remove or
    // move them in the index.
    const renamedFrom = (options.renamed ?? []).map(([from]) => from)
    const baseFiles = [...(options.deleted ?? []), ...renamedFrom]
    if (baseFiles.length > 0) {
      for (const file of baseFiles) {
        if (existsSync(join(repo, file))) continue
        mkdirSync(dirname(join(repo, file)), { recursive: true })
        writeFileSync(join(repo, file), "expect(1).toBe(1)\n")
      }
      git(repo, ["add", "--", ...baseFiles])
      git(repo, ["commit", "-q", "-m", "base"])
      if (options.deleted?.length) git(repo, ["rm", "-q", "--", ...options.deleted])
      for (const [from, to] of options.renamed ?? []) {
        mkdirSync(dirname(join(repo, to)), { recursive: true })
        git(repo, ["mv", "--", from, to])
        const content = options.contents?.[to]
        if (content !== undefined) writeFileSync(join(repo, to), content)
      }
    }
    // A deletion-only commit has nothing to add; `git add` with no pathspec
    // fails, so only run it when the staged set is non-empty.
    if (options.staged.length > 0) git(repo, ["add", "--", ...options.staged])

    const result = runHook(repo, {
      PATH: `${bin}:${minimalPath}`,
      ELLAMAKA_TEST_CAPTURE: capture,
      CALL_MARKER: callMarker,
      ISOLATION_EXIT: String(options.isolationExit ?? 0),
      REAL_GATE: options.realGate ? "1" : "0",
      REAL_BUN: process.execPath,
      GATE_SCRIPT: "./packages/ellamaka-devtools/src/test-isolation/check.ts",
    })
    return {
      exitCode: result.exitCode,
      calls: readCalls(capture, callMarker),
      output: `${result.stdout.toString()}${result.stderr.toString()}`,
    }
  }

  const isolationCalls = (calls: string[][]) => calls.filter((call) => call.includes("check:test-isolation"))

  test("Tier 1 re-scans the whole repository when a harness path is staged", () => {
    for (const harness of [
      "packages/demo/bunfig.toml",
      "packages/demo/test/preload.ts",
      "packages/ellamaka-devtools/src/test-isolation/gate.ts",
    ]) {
      const result = runHookRepo({ staged: [harness], contents: { [harness]: "x\n" } })
      expect(result.exitCode, harness).toBe(0)
      expect(isolationCalls(result.calls), harness).toEqual([["run", "check:test-isolation"]])
    }
  })

  test("Tier 2 runs the local mode on exactly the staged test files", () => {
    const staged = [
      "packages/demo/src/thing.test.ts",
      "packages/demo/src/thing.ts",
      "packages/demo/test/fixtures/sample.json",
    ]
    const result = runHookRepo({
      staged,
      contents: {
        "packages/demo/src/thing.test.ts": "expect(1).toBe(1)\n",
        "packages/demo/src/thing.ts": "export const value = 1\n",
        "packages/demo/test/fixtures/sample.json": "{}\n",
      },
    })
    expect(result.exitCode).toBe(0)
    const calls = isolationCalls(result.calls)
    expect(calls).toHaveLength(1)
    const [call] = calls
    if (!call) throw new Error("expected one isolation call")
    expect(call.slice(0, 4)).toEqual(["run", "check:test-isolation", "--", "--files"])
    // Only the test file is handed to `--files`. A non-code fixture such as
    // sample.json is not a test file, so `--files` would skip it while still
    // printing a pass; routing it there produced a false green.
    expect(call.slice(4)).toEqual(["packages/demo/src/thing.test.ts"])
  })

  test("Tier 1 runs the full scan for a staged code fixture or helper", () => {
    // A helper outside any test directory still lives under `*/test/lib/`, and
    // a fixture module under `*/test/fixtures/` participates in the package
    // level TISO009 reachable-helper analysis. `--files` never scans either
    // one, so both have to take the full-scan route.
    for (const helper of ["packages/demo/test/fixtures/helper.ts", "packages/demo/test/lib/util.ts"]) {
      const result = runHookRepo({ staged: [helper], contents: { [helper]: "export const helper = 1\n" } })
      expect(result.exitCode, helper).toBe(0)
      expect(isolationCalls(result.calls), helper).toEqual([["run", "check:test-isolation"]])
    }
  })

  test("Tier 3 skips the gate for a non-code fixture alone", () => {
    // A data fixture holds no code and is not a test file: no rule in either
    // mode can inspect it, so paying for a scan would be pure overhead.
    const result = runHookRepo({
      staged: ["packages/demo/test/fixtures/sample.json"],
      contents: { "packages/demo/test/fixtures/sample.json": "{}\n" },
    })
    expect(result.exitCode).toBe(0)
    expect(isolationCalls(result.calls)).toEqual([])
  })

  test("Tier 1 runs the full scan for a deleted harness file on a deletion-only commit", () => {
    // `staged` only collects ACMRT, so a commit that just deletes a harness
    // file leaves it empty. The deletion still needs the full scan: a removed
    // preload or bunfig changes how every test in the package runs.
    for (const harness of ["packages/demo/bunfig.toml", "packages/demo/test/preload.ts"]) {
      const result = runHookRepo({ staged: [], deleted: [harness], contents: { [harness]: "x\n" } })
      expect(result.exitCode, harness).toBe(0)
      expect(isolationCalls(result.calls), harness).toEqual([["run", "check:test-isolation"]])
    }
  })

  test("Tier 1 runs the full scan for a deleted test file on a deletion-only commit", () => {
    // Deleting a baselined test file leaves a stale TISO007 entry behind, and
    // only the full scan can see it.
    const result = runHookRepo({ staged: [], deleted: ["packages/demo/src/old.test.ts"] })
    expect(result.exitCode).toBe(0)
    expect(isolationCalls(result.calls)).toEqual([["run", "check:test-isolation"]])
  })

  test("Tier 1 runs the full scan when a test file is renamed", () => {
    // A rename reports the new path under ACMRT and hides the old one from the
    // `D` filter unless `--no-renames` is used. The old name may still own
    // baseline entries, so the full scan has to run either way.
    const result = runHookRepo({
      staged: ["packages/demo/src/bar.test.ts"],
      renamed: [["packages/demo/src/foo.test.ts", "packages/demo/src/bar.test.ts"]],
      contents: { "packages/demo/src/bar.test.ts": "expect(2).toBe(2)\n" },
    })
    expect(result.exitCode).toBe(0)
    expect(isolationCalls(result.calls)).toEqual([["run", "check:test-isolation"]])
  })

  test("Tier 3 skips the gate when an ordinary business file is deleted", () => {
    // A deleted product file carries no test harness meaning and has no
    // baseline entry, so the deletion must stay on the zero-overhead path.
    const result = runHookRepo({ staged: [], deleted: ["packages/demo/src/thing.ts"] })
    expect(result.exitCode).toBe(0)
    expect(isolationCalls(result.calls)).toEqual([])
  })

  test("Tier 3 leaves the isolation gate untouched for unrelated changes", () => {
    const result = runHookRepo({
      staged: ["packages/demo/src/thing.ts", "docs/notes.md"],
      contents: {
        "packages/demo/src/thing.ts": "export const value = 1\n",
        "docs/notes.md": "notes\n",
      },
    })
    expect(result.exitCode).toBe(0)
    expect(isolationCalls(result.calls)).toEqual([])
  })

  test("blocks the commit when the local gate finds a new TISO010 violation", () => {
    const testFile = "packages/demo/src/thing.test.ts"
    const result = runHookRepo({
      staged: [testFile],
      contents: {
        [testFile]: [
          'const source = await Bun.file(new URL("./thing.ts", import.meta.url)).text()',
          'expect(source).toContain("value")',
        ].join("\n"),
        "packages/demo/src/thing.ts": "export const value = true\n",
      },
      realGate: true,
    })
    // The real `--files` entry point reports the TISO010 violation and exits 1;
    // the hook must surface that failure instead of swallowing it.
    expect(result.exitCode).not.toBe(0)
    expect(result.output).toContain("TISO010")
    const calls = isolationCalls(result.calls)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toContain("--files")
  })

  test("does not block an unrelated commit on stale baseline entries outside the staged set", () => {
    const stagedFile = "packages/demo/src/clean.test.ts"
    const result = runHookRepo({
      staged: [stagedFile],
      contents: { [stagedFile]: "expect(1).toBe(1)\n" },
      realGate: true,
      baseline: {
        version: 1,
        entries: [{ rule: "TISO001", file: "packages/demo/src/other.test.ts", detail: "mock.module(x)", count: 1 }],
      },
    })
    // The full gate would fail TISO007 on that stale entry; local mode must not
    // look at files the commit does not touch.
    expect(result.exitCode).toBe(0)
    expect(result.output).not.toContain("STALE")
    expect(result.output).not.toContain("TISO007")
  })
})

/** A PATH entry with stubbed `uname` for one platform, prepended to minimalPath. */
function platformBin(os: string, arch: string): string {
  const dir = mkdtempSync(join(scratch, "bin-"))
  writeFileSync(
    join(dir, "uname"),
    [
      "#!/bin/sh",
      'case "$1" in',
      `  -s) echo ${JSON.stringify(os)} ;;`,
      `  -m) echo ${JSON.stringify(arch)} ;;`,
      `  *) echo ${JSON.stringify(os)} ;;`,
      "esac",
      "",
    ].join("\n"),
    { mode: 0o755 },
  )
  return dir
}

/** A PATH entry with the Linux prerequisites stubbed and a scripted bwrap. */
function sandboxBin(bwrap: string): string {
  const dir = mkdtempSync(join(scratch, "sandbox-bin-"))
  writeFileSync(join(dir, "uname"), "#!/bin/sh\necho Linux\n", { mode: 0o755 })
  writeFileSync(join(dir, "id"), "#!/bin/sh\necho 0\n", { mode: 0o755 })
  writeFileSync(join(dir, "bwrap"), bwrap, { mode: 0o755 })
  return dir
}

function runSandbox(bwrap: string) {
  const bin = sandboxBin(bwrap)
  const result = Bun.spawnSync({
    cmd: ["bash", join(root, "scripts", "ci", "prepare-dsh-sandbox.sh")],
    env: { ...cleanGitEnv(), PATH: `${bin}:${minimalPath}` },
  })
  return {
    exitCode: result.exitCode,
    output: `${result.stdout.toString()}${result.stderr.toString()}`,
  }
}

describe("gitleaks bootstrap", () => {
  test("pins the release version and the official checksum for every supported asset", () => {
    // For each platform the wrapper must resolve the pinned checksum for that
    // asset. A corrupted download makes it name the expected digest, which
    // proves version + per-asset pin by real execution.
    const cases = [
      { os: "Darwin", arch: "arm64", key: "darwin_arm64" },
      { os: "Darwin", arch: "x86_64", key: "darwin_x64" },
      { os: "Linux", arch: "aarch64", key: "linux_arm64" },
      { os: "Linux", arch: "x86_64", key: "linux_x64" },
    ] as const
    for (const c of cases) {
      const bin = platformBin(c.os, c.arch)
      const mirror = mkdtempSync(join(scratch, "mirror-"))
      const cache = mkdtempSync(join(scratch, "cache-"))
      const asset = `gitleaks_${PINNED_VERSION}_${c.key}.tar.gz`
      writeFileSync(join(mirror, asset), "not the pinned artifact")

      const result = runWrapper(["version"], root, {
        PATH: `${bin}:${minimalPath}`,
        GITLEAKS_DOWNLOAD_BASE_URL: `file://${mirror}`,
        XDG_CACHE_HOME: cache,
      })
      expect(result.exitCode, c.key).not.toBe(0)
      expect(result.output, c.key).toContain(PINNED_VERSION)
      expect(result.output, c.key).toContain(PINNED_CHECKSUMS[c.key]!)
      // Nothing is installed from a rejected archive.
      expect(existsSync(join(cache, "ellamaka", "gitleaks", PINNED_VERSION, "gitleaks")), c.key).toBe(false)
    }
  }, 300_000)

  test("resolves the verified binary from its cache, never from PATH", () => {
    // A decoy `gitleaks` on PATH must never be executed: the wrapper always
    // runs the checksum-verified cache copy.
    const bin = mkdtempSync(join(scratch, "decoy-"))
    const marker = join(scratch, "decoy-ran")
    writeFileSync(join(bin, "gitleaks"), `#!/bin/sh\ntouch ${JSON.stringify(marker)}\nexit 1\n`, { mode: 0o755 })

    const result = runWrapper(["version"], root, { PATH: `${bin}:${minimalPath}` })
    expect(result.exitCode).toBe(0)
    expect(result.output).toContain(PINNED_VERSION)
    expect(existsSync(marker)).toBe(false)
  }, 300_000)

  test("verifies the checksum before executing and never needs a global install", () => {
    // Covered behaviorally above: a corrupted archive is rejected and never
    // installed, and a PATH copy is never used. Here we keep the repository
    // clean of any vendored binary.
    expect(existsSync(join(root, "vendor", "gitleaks"))).toBe(false)
    expect(existsSync(join(root, "scripts", "ci", "gitleaks"))).toBe(false)
  })

  test("keeps the existing fixture fingerprints for staged scans", () => {
    // Staged scans fingerprint as file:rule:line (no commit), so the
    // redaction-test fixtures need file-scoped entries in addition to the
    // historical commit-scoped ones.
    expect(gitleaksIgnore).toContain("packages/http-recorder/test/record-replay.test.ts:generic-api-key:127")
    expect(gitleaksIgnore).toContain("packages/http-recorder/test/record-replay.test.ts:gcp-api-key:129")
    expect(gitleaksIgnore).toContain("packages/http-recorder/test/record-replay.test.ts:generic-api-key:150")
    expect(gitleaksIgnore).toContain("packages/http-recorder/test/record-replay.test.ts:generic-api-key:314")
  })

  test("downloads once, then reuses the cached binary", () => {
    const first = runWrapper(["version"], root)
    expect(first.output).toContain(PINNED_VERSION)
    expect(first.exitCode).toBe(0)

    const binary = join(cacheHome, "ellamaka", "gitleaks", PINNED_VERSION, "gitleaks")
    expect(existsSync(binary)).toBe(true)
    const installedAt = statSync(binary).mtimeMs

    const second = runWrapper(["version"], root)
    expect(second.exitCode).toBe(0)
    expect(statSync(binary).mtimeMs).toBe(installedAt)
    expect(readdirSync(dirname(binary)).filter((name) => name.includes(".download."))).toEqual([])
  }, 120_000)

  test("rejects a download whose bytes do not match the pinned checksum", () => {
    const mirror = join(scratch, "mirror")
    const corruptedCache = join(scratch, "corrupted-cache")
    mkdirSync(mirror, { recursive: true })
    const asset = `gitleaks_${PINNED_VERSION}_${platformKey()}.tar.gz`
    writeFileSync(join(mirror, asset), "not the pinned artifact")

    const result = runWrapper(["version"], root, {
      GITLEAKS_DOWNLOAD_BASE_URL: `file://${mirror}`,
      XDG_CACHE_HOME: corruptedCache,
    })
    expect(result.exitCode).not.toBe(0)
    expect(result.output).toMatch(/checksum mismatch/i)
    expect(existsSync(join(corruptedCache, "ellamaka", "gitleaks", PINNED_VERSION, "gitleaks"))).toBe(false)
  }, 120_000)

  test("blocks a fake secret staged for commit", () => {
    const repo = join(scratch, "leaky-repo")
    mkdirSync(repo, { recursive: true })
    git(repo, ["init", "-q", "."])
    git(repo, ["config", "user.email", "hook-test@example.com"])
    git(repo, ["config", "user.name", "hook test"])
    git(repo, ["commit", "-q", "--allow-empty", "-m", "init"])
    writeFileSync(join(repo, "config.ts"), 'const apiKey = "sk-proj-9fK2mQ7xR4tY8pL1nB6vC3dZ5wH0jS2aG4eU7iO9kM1"\n')
    git(repo, ["add", "config.ts"])

    const result = runWrapper([], repo)
    expect(result.exitCode).not.toBe(0)
    expect(result.output).toContain("generic-api-key")
  }, 120_000)
})

describe("DSH sandbox preparation", () => {
  test("probes bubblewrap for real and passes the job when it can confine", () => {
    // A working bwrap: read-only and workspace-write probes succeed, and the
    // read-only enforcement probe (writing at /) is denied.
    const result = runSandbox(
      [
        "#!/bin/sh",
        'case "$*" in',
        "  *ellamaka-sandbox-probe*) exit 1 ;;",
        '  *--version*) echo "bwrap 0.9.0" ;;',
        "  *) exit 0 ;;",
        "esac",
        "",
      ].join("\n"),
    )
    expect(result.exitCode).toBe(0)
    expect(result.output).toContain("ok: DSH system sandbox is available")
  })

  test("fails the job when a namespace cannot be created", () => {
    // The read-only profile probe fails: the script must exit non-zero instead
    // of skipping, so a release gate cannot pass without a working sandbox.
    const result = runSandbox(
      ["#!/bin/sh", 'case "$*" in', '  *--version*) echo "bwrap 0.9.0" ;;', "  *) exit 1 ;;", "esac", ""].join("\n"),
    )
    expect(result.exitCode).not.toBe(0)
    expect(result.output).toMatch(/probe failed|cannot create/i)
  })

  test("fails when confinement is not enforced (a write to / succeeds)", () => {
    const result = runSandbox(
      ["#!/bin/sh", 'case "$*" in', '  *--version*) echo "bwrap 0.9.0" ;;', "  *) exit 0 ;;", "esac", ""].join("\n"),
    )
    // The read-only enforcement probe must be denied; here every invocation
    // succeeds, so the script reports that confinement is missing.
    expect(result.exitCode).not.toBe(0)
    expect(result.output).toMatch(/read-only|confine/i)
  })

  test("the Publish workflows call the probe instead of installing ad hoc", () => {
    for (const file of ["publish-ellamaka-cli.yml", "publish-ellamaka-desktop.yml"]) {
      expect(workflowText(file)).toContain("bash scripts/ci/prepare-dsh-sandbox.sh")
    }
  })
})
