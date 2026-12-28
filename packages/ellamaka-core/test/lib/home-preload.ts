// Single source of truth for the per-process test Home every `home-preload`
// package installs before anything reads `Global.Path`.
//
// The packages that need it (`opencode`, `ellamaka-core`, `ellamaka-desktop`,
// `ellamaka-cordis`) differ in their own bootstrap work, but the isolation
// primitives must not: a preload that redirects TMPDIR but skips the exit hook,
// or one that reaps without an ownership marker, silently leaks either git
// worktree registrations or whole test Homes. Keeping the primitives here makes
// "the same base" a fact of the code rather than a promise.
//
// It owns TMPDIR for the whole run. The run — not an individual test — gets one
// disposable root: anything a test, fixture, or child process leaves in TMPDIR
// lives under that root and disappears with it at run teardown. A run killed
// before cleanup leaves a marked root that the next run reaps once the owning
// PID is gone, and an explicit `process.exit()` reclaims both the root and the
// Home synchronously. A test that leaks is never a leak into the shared OS temp
// directory.
//
// This module is test-only. It lives under `packages/ellamaka-core/test/`, is
// never exported from the package `exports` map, and is therefore absent from
// every production build.
//
// IMPORTANT: import order matters. A package preload calls
// `installHomePreload(...)` at top level and only *afterwards* imports anything
// that reads `Global.Path`, because that value is computed once at module load.
import { mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { afterAll, afterEach } from "bun:test"
import { stripGitLocatorVars } from "./git-env"
import { assertProcessStateClean, captureProcessState } from "./process-state-guard"
import { defined, orphanedWorktrees, repositoryOf, resolveTempRoot } from "./temp-root"

export interface HomePreloadOptions {
  /** Directory prefix, e.g. `opencode-test-data-`. Must be unique per package. */
  homePrefix: string
  /** Verify at teardown that no orphaned git worktree remains in a real checkout. */
  checkOrphanedWorktrees?: boolean
  /** Package-specific teardown, run before the Home directory is removed. */
  beforeCleanup?: () => Promise<void>
}

export interface HomePreload {
  /** The process-owned test Home now exported as `WOPAL_HOME`. */
  readonly home: string
  /** The temp root outside every checkout that `TMPDIR` now points at. */
  readonly tempRoot: string
  /** The checkout the ambient `TMPDIR` pointed into, if any (TISO102 watch list). */
  readonly ambientRepository: string | undefined
}

/** True when `pid` names a process that no longer exists. */
function isDead(pid: number) {
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    // Only ESRCH proves the process is gone; EPERM means it exists but is not
    // ours, and any other error leaves ownership uncertain.
    return error instanceof Error && "code" in error && error.code === "ESRCH"
  }
}

const busy = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error && error.code === "EBUSY"

/** Marker written inside a per-run temp root; only a marked root is reaped. */
const RUN_ROOT_MARKER = ".ellamaka-test-run-owner"
/** Every per-run temp root name starts with this, so abandoned roots are recognisable. */
const RUN_ROOT_PREFIX = "ellamaka-test-run-"

function realpathSafe(target: string) {
  try {
    return realpathSync(target)
  } catch {
    return path.resolve(target)
  }
}

/**
 * Reclaim per-run temp roots abandoned by a killed process.
 *
 * A SIGKILL, a machine restart, or an outer timeout can stop a run before its
 * cleanup. Only a directory named like a run root and carrying the ownership
 * marker is touched; a live run's root is left alone, and a similarly named
 * directory without our marker is never removed.
 */
function reapAbandonedRunRoots(base: string): void {
  let entries: string[]
  try {
    entries = readdirSync(base)
  } catch {
    return
  }
  for (const entry of entries) {
    if (!entry.startsWith(RUN_ROOT_PREFIX)) continue
    const target = path.join(base, entry)
    let marker: string
    try {
      marker = readFileSync(path.join(target, RUN_ROOT_MARKER), "utf8").trim()
    } catch {
      continue
    }
    if (!/^[0-9]+$/.test(marker)) continue
    const owner = Number(marker)
    if (!Number.isSafeInteger(owner) || owner < 1 || owner === process.pid) continue
    if (!isDead(owner)) continue
    try {
      rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {
      // A root that cannot be removed must not fail the run.
    }
  }
}

/**
 * Install the process-owned test Home inside a disposable per-run temp root.
 *
 * Order is the contract: pick a base outside every checkout, create a marked
 * per-run root there, point TMPDIR at it so everything the run leaves behind
 * stays inside it, reap abandoned roots, create this process's Home, register
 * synchronous exit cleanup and asynchronous
 * afterAll cleanup (Home first, then the run root), set `WOPAL_HOME`, then strip
 * git locator variables.
 *
 * The caller then runs its own package bootstrap (which may legitimately add or
 * delete env keys) and finally calls `guardProcessState()` to lock the state in.
 */
export async function installHomePreload(options: HomePreloadOptions): Promise<HomePreload> {
  // Remember which checkout the ambient TMPDIR pointed into: that is the
  // repository a leaking fixture would register its worktrees in, and it is not
  // necessarily the checkout this test process runs from.
  const ambientRepository = repositoryOf(os.tmpdir())
  // Pick a base outside every checkout, then give this run its own marked root
  // inside it. Every temp file the run creates is now inside the root regardless
  // of whether the test, a fixture, or a child process cleans up after itself.
  const base = resolveTempRoot()
  const runRoot = realpathSafe(mkdtempSync(path.join(base, RUN_ROOT_PREFIX)))
  // Publish only a complete PID; another runner may scan this root as we start.
  const pendingMarker = path.join(runRoot, `${RUN_ROOT_MARKER}.pending`)
  writeFileSync(pendingMarker, String(process.pid))
  renameSync(pendingMarker, path.join(runRoot, RUN_ROOT_MARKER))
  // TMPDIR is the run root itself: everything the run writes to the temp
  // directory lives inside this one disposable directory.
  process.env["TMPDIR"] = runRoot
  const tempRoot = runRoot

  reapAbandonedRunRoots(base)

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), options.homePrefix + process.pid + "-"))

  // afterAll is skipped by an explicit process.exit(). Keep a synchronous
  // fallback for the Home this process owns; after normal teardown the directory
  // is already gone, and SIGKILL cannot run any in-process cleanup at all.
  process.once("exit", () => {
    rmSync(dir, { recursive: true, force: true })
    rmSync(runRoot, { recursive: true, force: true })
  })

  afterAll(async () => {
    await options.beforeCleanup?.()

    // Windows can keep SQLite WAL handles alive until GC finalizers run, so force
    // GC and retry teardown instead of failing on a transient EBUSY.
    const remove = async (left: number, target: string): Promise<void> => {
      Bun.gc(true)
      await sleep(100)
      return fs.rm(target, { recursive: true, force: true }).catch((error) => {
        if (!busy(error)) throw error
        if (left <= 1) throw error
        return remove(left - 1, target)
      })
    }
    await remove(30, dir)

    if (options.checkOrphanedWorktrees) {
      // Backstop for the leak this suite is most likely to leave behind: a
      // worktree registered in a real checkout whose directory is already gone.
      // Deleting the temp tree removes the files, never the registration.
      const watched = [...new Set(defined([repositoryOf(process.cwd()), ambientRepository]))]
      const orphaned = watched.flatMap((repository) => orphanedWorktrees(repository))
      if (orphaned.length > 0)
        throw new Error(
          "test run registered git worktrees in a real checkout and left them behind: " +
            orphaned.join(", ") +
            " — fixtures must create worktrees inside a temp repository, not the current one",
        )
    }

    // Remove the run root last: it holds everything the run leaked into TMPDIR.
    await remove(30, runRoot)
  })

  process.env["WOPAL_HOME"] = dir

  // git exports its repository-locator variables (GIT_DIR, GIT_WORK_TREE, ...) to
  // hook processes. A test run started from a git hook inherits them, and a test
  // that runs bare `git` without the fixture would then resolve — and write — the
  // real checkout instead of its own temporary directory. Strip them for the whole
  // test process; the fixture re-pins them per temp directory when needed.
  stripGitLocatorVars()

  return { home: dir, tempRoot, ambientRepository }
}

/**
 * Snapshot the process and hard-fail on any later env or cwd change.
 *
 * Call once, after the package's own bootstrap has finished, so bootstrap's
 * intentional env edits are part of the baseline. Bun runs a preload afterEach
 * after the test file's cleanup hooks, so this catches real leaks rather than
 * temporary scoped mutations; the baseline is restored before the error is
 * thrown so one bad test cannot contaminate the rest of the run.
 */
export function guardProcessState(): void {
  const baseline = captureProcessState()
  afterEach(() => assertProcessStateClean(baseline))
  afterAll(() => assertProcessStateClean(baseline))
}
