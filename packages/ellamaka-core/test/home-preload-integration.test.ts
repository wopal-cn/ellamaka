import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { insideGitRepository, resolveTempRoot } from "./lib/temp-root"

// These tests run the real `bun test` runner in a child process so they observe
// what a user's test run actually does: the preload's Home redirect, its cleanup
// on normal and abnormal exit, and the TISO101 process-state guard. They cannot
// run in-process, because each one needs a fresh preload bootstrap.
//
// The `-integration.test.ts` suffix keeps them in the live-I/O layer: spawning
// subprocesses is integration behavior, not unit behavior.
const coreRoot = path.resolve(import.meta.dir, "..")
const homePrefix = "ellamaka-core-test-data-"

/**
 * A scratch root OUTSIDE every git checkout. The observation root must live
 * where the preload will actually create its Home: a root inside a checkout is
 * (correctly) rejected by the shared temp-root resolver, and the Home would be
 * created elsewhere, invisible to these assertions.
 */
function probeRoot(prefix: string) {
  return mkdtempSync(path.join(resolveTempRoot(), prefix))
}

/** Names of the per-run temp roots directly inside `dir`. */
function runRootsOf(dir: string) {
  return readdirSync(dir).filter((name) => name.startsWith("ellamaka-test-run-"))
}

type Run = { status: number | null; signal: NodeJS.Signals | null; output: string }

function runProbe(root: string, name: string, source: string, env: Record<string, string | undefined> = {}): Run {
  const file = path.join(root, name)
  writeFileSync(file, source)
  const child = spawnSync(process.execPath, ["test", "--preload", "./test/preload.ts", file], {
    cwd: coreRoot,
    env: { ...process.env, TMPDIR: root, ...env },
    encoding: "utf8",
    timeout: 30_000,
  })
  return { status: child.status, signal: child.signal, output: (child.stdout ?? "") + (child.stderr ?? "") }
}

describe("ellamaka-core home-preload runtime contract", () => {
  test("a leaked process.env key is rejected by TISO101, restored, and fails the run", () => {
    const root = probeRoot("core-guard-env-")
    try {
      const run = runProbe(
        root,
        "leak-env.test.ts",
        [
          'import { expect, test } from "bun:test"',
          'const key = "ELLAMAKA_CORE_TISO101_LEAK"',
          'test("leaks an env key", () => { process.env[key] = "dirty" })',
          'test("sees the restored baseline", () => {',
          "  expect(process.env[key]).toBeUndefined()",
          '  console.log("ENV_RESTORED")',
          "})",
        ].join("\n"),
      )

      expect(run.status).not.toBe(0)
      expect(run.output).toContain("[TISO101] test leaked process-global state:")
      expect(run.output).toContain("env.ELLAMAKA_CORE_TISO101_LEAK: added")
      expect(run.output).not.toContain("dirty")
      expect(run.output).toContain("ENV_RESTORED")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("a leaked working directory is rejected by TISO101 and restored", () => {
    const root = probeRoot("core-guard-cwd-")
    try {
      const run = runProbe(
        root,
        "leak-cwd.test.ts",
        [
          'import { expect, test } from "bun:test"',
          'import { mkdirSync } from "node:fs"',
          'import path from "node:path"',
          'test("leaks the working directory", () => {',
          '  const moved = path.join(process.env.WOPAL_HOME, "moved")',
          "  mkdirSync(moved, { recursive: true })",
          "  process.chdir(moved)",
          "})",
        ].join("\n"),
      )

      expect(run.status).not.toBe(0)
      expect(run.output).toContain("[TISO101] test leaked process-global state:")
      expect(run.output).toContain("cwd: expected")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("an explicit process.exit still reclaims the run root", () => {
    const root = probeRoot("core-exit-")
    try {
      const run = runProbe(
        root,
        "early-exit.test.ts",
        [
          'import { existsSync } from "node:fs"',
          'import path from "node:path"',
          'const tmp = process.env.TMPDIR ?? ""',
          'process.exit(path.basename(tmp).startsWith("ellamaka-test-run-") && existsSync(tmp) ? 23 : 24)',
        ].join("\n"),
      )
      expect(run.status, run.output).toBe(23)
      expect(runRootsOf(root)).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("normal teardown reclaims unowned temporary directories inside the run root", () => {
    const root = probeRoot("core-stray-")
    try {
      const run = runProbe(
        root,
        "stray.test.ts",
        [
          'import { test } from "bun:test"',
          'import { mkdtempSync, writeFileSync } from "node:fs"',
          'import os from "node:os"',
          'import path from "node:path"',
          'test("leaves a temporary directory behind", () => {',
          '  const stray = mkdtempSync(path.join(os.tmpdir(), "stray-"))',
          '  writeFileSync(path.join(stray, "payload"), "left for run cleanup")',
          '  console.log("PROBE_STRAY=" + stray)',
          // Disable the synchronous fallback only in this probe, so it must pass through afterAll.
          '  process.removeAllListeners("exit")',
          "})",
        ].join("\n"),
      )
      expect(run.status, run.output).toBe(0)
      const line = run.output.split(/\r?\n/).find((value) => value.startsWith("PROBE_STRAY="))
      expect(line).toBeDefined()
      const stray = line!.slice("PROBE_STRAY=".length).trim()
      const runRoot = path.dirname(stray)
      expect(path.dirname(runRoot)).toBe(realpathSync(root))
      expect(path.basename(runRoot).startsWith("ellamaka-test-run-")).toBe(true)
      expect(existsSync(stray)).toBe(false)
      expect(runRootsOf(root)).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("a SIGKILLed run leaves one marked run root that the next run reaps; foreign and live roots survive", async () => {
    const root = probeRoot("core-kill-")
    try {
      const killed = runProbe(root, "killed.test.ts", 'process.kill(process.pid, "SIGKILL")\n')
      expect(killed.signal, killed.output).toBe("SIGKILL")
      const abandoned = runRootsOf(root)
      expect(abandoned).toHaveLength(1)

      // A directory that only shares the run-root prefix is not ours.
      const foreign = path.join(root, "ellamaka-test-run-999999-foreign")
      mkdirSync(foreign)
      writeFileSync(path.join(foreign, "keep"), "untouched")

      // A correctly marked run root owned by a still-running PID is also owned
      // by someone else, even if it is in the same temp directory.
      const active = path.join(root, `ellamaka-test-run-${process.pid}-AbCd12`)
      mkdirSync(active)
      writeFileSync(path.join(active, ".ellamaka-test-run-owner"), String(process.pid))

      const invalid = ["", "   ", "not-a-pid", "0", "-1", "1.5"].map((marker, index) => {
        const name = `ellamaka-test-run-invalid-${index}`
        const target = path.join(root, name)
        mkdirSync(target)
        writeFileSync(path.join(target, ".ellamaka-test-run-owner"), marker)
        return name
      })

      const next = runProbe(root, "next.test.ts", "process.exit(23)\n")
      expect(next.status, next.output).toBe(23)
      const roots = runRootsOf(root)
      expect(roots.sort()).toEqual(
        [path.basename(foreign), `ellamaka-test-run-${process.pid}-AbCd12`, ...invalid].sort(),
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("the preload ignores a caller-supplied sentinel Home and never creates it", () => {
    const root = probeRoot("core-sentinel-")
    try {
      const sentinel = path.join(root, "caller-sentinel-home")
      const run = runProbe(
        root,
        "sentinel.test.ts",
        [
          'import { expect, test } from "bun:test"',
          'test("uses an isolated Home, not the caller value", () => {',
          '  console.log("PROBE_HOME=" + process.env.WOPAL_HOME)',
          "})",
        ].join("\n"),
        { WOPAL_HOME: sentinel },
      )

      expect(run.status, run.output).toBe(0)
      expect(existsSync(sentinel)).toBe(false)
      const line = run.output.split(/\r?\n/).find((l) => l.startsWith("PROBE_HOME="))
      expect(line).toBeDefined()
      const home = line!.slice("PROBE_HOME=".length).trim()
      expect(home).not.toBe(sentinel)
      expect(path.basename(home).startsWith(homePrefix)).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("a TMPDIR inside a git checkout is redirected outside every checkout", () => {
    const root = probeRoot("core-tmpdir-escape-")
    try {
      // Point the child's TMPDIR at a real directory inside this checkout: the
      // exact hazard the shared temp-root resolver exists to remove.
      const insideCheckout = path.join(coreRoot, "test", "fixture")
      expect(insideGitRepository(insideCheckout)).toBe(true)

      const run = runProbe(
        root,
        "tmpdir.test.ts",
        [
          'import { test } from "bun:test"',
          'import os from "node:os"',
          'test("reports the temp dirs in use", () => {',
          '  console.log("PROBE_TMPDIR=" + os.tmpdir())',
          '  console.log("PROBE_HOME=" + process.env.WOPAL_HOME)',
          "})",
        ].join("\n"),
        { TMPDIR: insideCheckout },
      )

      expect(run.status, run.output).toBe(0)
      const tmpdir = run.output.split(/\r?\n/).find((l) => l.startsWith("PROBE_TMPDIR="))
      const home = run.output.split(/\r?\n/).find((l) => l.startsWith("PROBE_HOME="))
      const reportedTmpdir = tmpdir!.slice("PROBE_TMPDIR=".length).trim()
      const reportedHome = home!.slice("PROBE_HOME=".length).trim()
      expect(insideGitRepository(reportedTmpdir)).toBe(false)
      expect(insideGitRepository(reportedHome)).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
