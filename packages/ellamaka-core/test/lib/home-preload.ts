// Single source of truth for the per-process test Home every `home-preload`
// package installs before anything reads `Global.Path`.
//
// The three packages that need it (`opencode`, `ellamaka-core`,
// `ellamaka-desktop`) differ in their own bootstrap work, but the isolation
// primitives must not: a preload that redirects TMPDIR but skips the exit hook,
// or one that reaps without an ownership marker, silently leaks either git
// worktree registrations or whole test Homes. Keeping the primitives here makes
// "the same base" a fact of the code rather than a promise.
//
// This module is test-only. It lives under `packages/ellamaka-core/test/`, is
// never exported from the package `exports` map, and is therefore absent from
// every production build.
//
// IMPORTANT: import order matters. A package preload calls
// `installHomePreload(...)` at top level and only *afterwards* imports anything
// that reads `Global.Path`, because that value is computed once at module load.
import { rmSync } from "node:fs"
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
  /** Ownership marker file written inside the Home (e.g. `.opencode-test-owner`). */
  ownerMarker: string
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

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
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

/**
 * Reclaim Homes abandoned by a killed process.
 *
 * SIGKILL cannot run an exit hook, so a killed test process leaves its Home
 * behind. Delete only a directory whose name matches this preload's prefix, whose
 * ownership marker names the directory itself, and whose original PID is gone;
 * a similarly named directory, an unmarked one, or a Home owned by a still-running
 * test is left untouched.
 */
async function reapAbandonedHomes(tempRoot: string, homePrefix: string, ownerMarker: string) {
  const pattern = new RegExp("^" + escapeRegExp(homePrefix) + "([0-9]+)-[A-Za-z0-9]{6}$")
  for (const entry of await fs.readdir(tempRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const match = pattern.exec(entry.name)
    if (!match) continue
    const pid = Number(match[1])
    if (!Number.isSafeInteger(pid) || pid < 1 || pid === process.pid) continue
    if (!isDead(pid)) continue
    const target = path.join(tempRoot, entry.name)
    if ((await fs.readFile(path.join(target, ownerMarker), "utf8").catch(() => undefined)) !== entry.name) continue
    await fs.rm(target, { recursive: true, force: true })
  }
}

const busy = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error && error.code === "EBUSY"

/**
 * Redirect TMPDIR, create the process-owned Home, export it as `WOPAL_HOME`, and
 * register exit/afterAll cleanup.
 *
 * Order is the contract: pick a temp root outside every checkout, point TMPDIR at
 * it, reap abandoned Homes, create this process's Home and write its marker,
 * register synchronous exit cleanup and asynchronous afterAll cleanup, set
 * `WOPAL_HOME`, then strip git locator variables.
 *
 * The caller then runs its own package bootstrap (which may legitimately add or
 * delete env keys) and finally calls `guardProcessState()` to lock the state in.
 */
export async function installHomePreload(options: HomePreloadOptions): Promise<HomePreload> {
  // Remember which checkout the ambient TMPDIR pointed into: that is the
  // repository a leaking fixture would register its worktrees in, and it is not
  // necessarily the checkout this test process runs from.
  const ambientRepository = repositoryOf(os.tmpdir())
  const tempRoot = resolveTempRoot()
  process.env["TMPDIR"] = tempRoot

  await reapAbandonedHomes(tempRoot, options.homePrefix, options.ownerMarker)

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), options.homePrefix + process.pid + "-"))

  // afterAll is skipped by an explicit process.exit(). Keep a synchronous
  // fallback for the Home this process owns; after normal teardown the directory
  // is already gone, and SIGKILL cannot run any in-process cleanup at all.
  process.once("exit", () => rmSync(dir, { recursive: true, force: true }))
  await fs.writeFile(path.join(dir, options.ownerMarker), path.basename(dir))

  afterAll(async () => {
    await options.beforeCleanup?.()

    // Windows can keep SQLite WAL handles alive until GC finalizers run, so force
    // GC and retry teardown instead of failing on a transient EBUSY.
    const remove = async (left: number): Promise<void> => {
      Bun.gc(true)
      await sleep(100)
      return fs.rm(dir, { recursive: true, force: true }).catch((error) => {
        if (!busy(error)) throw error
        if (left <= 1) throw error
        return remove(left - 1)
      })
    }
    await remove(30)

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
