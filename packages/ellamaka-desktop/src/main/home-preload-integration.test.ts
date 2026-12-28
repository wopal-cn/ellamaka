import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { readdir } from "node:fs/promises"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { insideGitRepository, resolveTempRoot } from "../../../ellamaka-core/test/lib/temp-root"

// These tests run the real `bun test` runner in a child process so they observe
// what a desktop test run actually does: the preload's Home redirect, its cleanup
// on normal and abnormal exit, and the TISO101 process-state guard. They cannot
// run in-process, because each one needs a fresh preload bootstrap.
//
// The `-integration.test.ts` suffix marks them as live-I/O behavior even though
// they sit under src/ (where `test:ci` scans).
const desktopRoot = path.resolve(import.meta.dir, "../..")
const homePrefix = "ellamaka-desktop-test-data-"

/**
 * A scratch root OUTSIDE every git checkout. The observation root must live
 * where the preload will actually create its Home: a root inside a checkout is
 * (correctly) rejected by the shared temp-root resolver, and the Home would be
 * created elsewhere, invisible to these assertions.
 */
function probeRoot(prefix: string) {
  return mkdtempSync(path.join(resolveTempRoot(), prefix))
}

type Run = { status: number | null; signal: NodeJS.Signals | null; output: string }

function runProbe(root: string, name: string, source: string, env: Record<string, string | undefined> = {}): Run {
  const file = path.join(root, name)
  writeFileSync(file, source)
  const child = spawnSync(process.execPath, ["test", "--preload", "./test/preload.ts", file], {
    cwd: desktopRoot,
    env: { ...process.env, TMPDIR: root, ...env },
    encoding: "utf8",
    timeout: 30_000,
  })
  return { status: child.status, signal: child.signal, output: (child.stdout ?? "") + (child.stderr ?? "") }
}

describe("ellamaka-desktop home-preload runtime contract", () => {
  test("a leaked process.env key is rejected by TISO101, restored, and fails the run", () => {
    const root = probeRoot("desktop-guard-env-")
    try {
      const run = runProbe(
        root,
        "leak-env.test.ts",
        [
          'import { expect, test } from "bun:test"',
          'const key = "ELLAMAKA_DESKTOP_TISO101_LEAK"',
          'test("leaks an env key", () => { process.env[key] = "dirty" })',
          'test("sees the restored baseline", () => {',
          "  expect(process.env[key]).toBeUndefined()",
          '  console.log("ENV_RESTORED")',
          "})",
        ].join("\n"),
      )

      expect(run.status).not.toBe(0)
      expect(run.output).toContain("[TISO101] test leaked process-global state:")
      expect(run.output).toContain("env.ELLAMAKA_DESKTOP_TISO101_LEAK: added")
      expect(run.output).not.toContain("dirty")
      expect(run.output).toContain("ENV_RESTORED")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("a leaked working directory is rejected by TISO101 and restored", () => {
    const root = probeRoot("desktop-guard-cwd-")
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
    const root = probeRoot("desktop-exit-")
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
      expect(readdirSync(root).filter((name) => name.startsWith("ellamaka-test-run-"))).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("a SIGKILLed run leaves one marked run root that the next run reaps; foreign and live roots survive", async () => {
    const root = probeRoot("desktop-kill-")
    try {
      const killed = runProbe(root, "killed.test.ts", 'process.kill(process.pid, "SIGKILL")\n')
      expect(killed.signal, killed.output).toBe("SIGKILL")
      const abandoned = (await readdir(root)).filter((name) => name.startsWith("ellamaka-test-run-"))
      expect(abandoned).toHaveLength(1)

      // A directory that only shares the run-root prefix is not ours.
      const foreign = path.join(root, "ellamaka-test-run-999999-foreign")
      mkdirSync(foreign)
      writeFileSync(path.join(foreign, "keep"), "untouched")

      // A correctly marked run root owned by a still-running PID is also owned
      // by someone else, even if it is in the same temp directory.
      const activeName = `ellamaka-test-run-${process.pid}-AbCd12`
      const active = path.join(root, activeName)
      mkdirSync(active)
      writeFileSync(path.join(active, ".ellamaka-test-run-owner"), String(process.pid))

      const next = runProbe(root, "next.test.ts", "process.exit(23)\n")
      expect(next.status, next.output).toBe(23)
      const roots = (await readdir(root)).filter((name) => name.startsWith("ellamaka-test-run-"))
      expect(roots.toSorted((a, b) => a.localeCompare(b))).toEqual(
        [path.basename(foreign), activeName].toSorted((a, b) => a.localeCompare(b)),
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("the preload ignores a caller-supplied sentinel Home and never creates it", () => {
    const root = probeRoot("desktop-sentinel-")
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
    const root = probeRoot("desktop-tmpdir-escape-")
    try {
      // Point the child's TMPDIR at a real directory inside this checkout: the
      // exact hazard the shared temp-root resolver exists to remove.
      const insideCheckout = path.join(desktopRoot, "src", "main")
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
