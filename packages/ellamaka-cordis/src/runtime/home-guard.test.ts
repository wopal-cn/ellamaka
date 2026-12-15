import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, readdirSync } from "node:fs"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import {
  acquireDshHomeRuntimeAccess,
  checkActiveDshVersionConflict,
  formatDshFailureMessage,
  prepareDshHome,
  readActiveInstallation,
  readDshHomeState,
} from "./home-guard.js"
import { acquireHomeLock, releaseHomeLock } from "./home-lock.js"
import { closureUsageLockForVersion, resolveDshLayout } from "./status.js"

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })))
})

async function tempHome(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ellamaka-home-guard-"))
  roots.push(root)
  return root
}

async function seedTransitionBackup(wopalHome: string, timestamp: string, suffix: string): Promise<string> {
  const backupDir = path.join(resolveDshLayout(wopalHome).backupsDir, `${timestamp}-${suffix}`)
  await fs.mkdir(backupDir, { recursive: true })
  await fs.writeFile(path.join(backupDir, "seed.txt"), suffix)
  return backupDir
}

async function waitForFile(file: string): Promise<void> {
  const deadline = Date.now() + 5_000
  while (!existsSync(file)) {
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${file}`)
    await Bun.sleep(10)
  }
}

function spawnLockWorker(lockPath: string, mode: "shared" | "exclusive", root: string, id: string) {
  const readyPath = path.join(root, `${id}.ready`)
  const releasePath = path.join(root, `${id}.release`)
  const worker = Bun.spawn(
    [
      process.execPath,
      path.join(import.meta.dir, "../../test/fixture/home-lock-worker.ts"),
      lockPath,
      mode,
      readyPath,
      releasePath,
    ],
    { stdout: "pipe", stderr: "pipe" },
  )
  return { worker, readyPath, releasePath }
}

describe("Home shared/exclusive lock", () => {
  test("allows real same-version processes to coexist and blocks an exclusive switch", async () => {
    const wopalHome = await tempHome()
    const lockPath = resolveDshLayout(wopalHome).homeLockPath
    const first = spawnLockWorker(lockPath, "shared", wopalHome, "first")
    const second = spawnLockWorker(lockPath, "shared", wopalHome, "second")
    await Promise.all([waitForFile(first.readyPath), waitForFile(second.readyPath)])

    expect(await acquireHomeLock(lockPath, "exclusive", 80)).toBeNull()

    await Promise.all([fs.writeFile(first.releasePath, "release"), fs.writeFile(second.releasePath, "release")])
    expect(await first.worker.exited).toBe(0)
    expect(await second.worker.exited).toBe(0)

    const exclusive = await acquireHomeLock(lockPath, "exclusive", 500)
    expect(exclusive?.mode).toBe("exclusive")
    if (exclusive) await releaseHomeLock(lockPath, exclusive)
  })
})

describe("prepareDshHome", () => {
  test("records a fresh Home generation and managed marker before activation", async () => {
    const wopalHome = await tempHome()
    const result = await prepareDshHome({ wopalHome, closureVersion: 1 })
    expect(result).toEqual({ ok: true, homeVersion: 1, changed: true })
    expect(await readDshHomeState(wopalHome)).toEqual({
      kind: "managed",
      closureVersion: 1,
      marker: true,
      homeExists: false,
    })
  })

  test("same generation gets a separate shared runtime lease and an older runtime refuses a newer Home", async () => {
    const wopalHome = await tempHome()
    expect(await prepareDshHome({ wopalHome, closureVersion: 2 })).toEqual({
      ok: true,
      homeVersion: 2,
      changed: true,
    })

    const same = await acquireDshHomeRuntimeAccess({ wopalHome, closureVersion: 2 })
    expect(same).toMatchObject({ ok: true, homeVersion: 2 })
    if (same.ok) await same.lease.release()

    const older = await acquireDshHomeRuntimeAccess({ wopalHome, closureVersion: 1 })
    expect(older).toEqual({ ok: false, reason: "DSH_HOME_NEWER_THAN_RUNTIME", homeVersion: 2 })
  })

  test("a real running process makes version advance busy without backup or state changes", async () => {
    const wopalHome = await tempHome()
    expect((await prepareDshHome({ wopalHome, closureVersion: 1 })).ok).toBe(true)
    const layout = resolveDshLayout(wopalHome)
    const active = spawnLockWorker(layout.homeLockPath, "shared", wopalHome, "active")
    await waitForFile(active.readyPath)

    const newer = await prepareDshHome({ wopalHome, closureVersion: 2, lockTimeoutMs: 80 })
    expect(newer).toEqual({ ok: false, reason: "DSH_HOME_BUSY", homeVersion: 1 })
    expect(await readDshHomeState(wopalHome)).toMatchObject({ kind: "managed", closureVersion: 1 })
    expect(existsSync(layout.backupsDir)).toBe(false)

    await fs.writeFile(active.releasePath, "release")
    expect(await active.worker.exited).toBe(0)
  })

  test("backs up Home before atomically publishing a newer generation", async () => {
    const wopalHome = await tempHome()
    expect((await prepareDshHome({ wopalHome, closureVersion: 1 })).ok).toBe(true)
    const layout = resolveDshLayout(wopalHome)
    await fs.mkdir(layout.homeDir, { recursive: true })
    await fs.writeFile(path.join(layout.homeDir, "user-data.txt"), "keep-me")

    let sawBackupBeforeState = false
    const upgraded = await prepareDshHome({
      wopalHome,
      closureVersion: 2,
      deps: {
        beforeStatePublish: () => {
          const backups = readdirSync(layout.backupsDir)
          const backupName = backups[0]
          sawBackupBeforeState =
            backups.length === 1 &&
            backupName !== undefined &&
            existsSync(path.join(layout.backupsDir, backupName, "home", "user-data.txt")) &&
            existsSync(path.join(layout.backupsDir, backupName, "metadata.json"))
        },
      },
    })
    expect(upgraded).toMatchObject({ ok: true, homeVersion: 2, changed: true })
    if (!upgraded.ok) return
    expect(sawBackupBeforeState).toBe(true)
    expect(upgraded.backupDir).toBeTruthy()
    expect(await fs.readFile(path.join(upgraded.backupDir!, "home", "user-data.txt"), "utf8")).toBe("keep-me")
    expect(JSON.parse(await fs.readFile(path.join(upgraded.backupDir!, "metadata.json"), "utf8"))).toMatchObject({
      closureVersion: 1,
      managed: true,
    })
    expect(await readDshHomeState(wopalHome)).toMatchObject({ kind: "managed", closureVersion: 2 })
  })

  test("retains the newest three transition backups and leaves unrecognized entries untouched", async () => {
    const wopalHome = await tempHome()
    expect((await prepareDshHome({ wopalHome, closureVersion: 1 })).ok).toBe(true)
    const layout = resolveDshLayout(wopalHome)

    const oldest = await seedTransitionBackup(wopalHome, "2020-01-01T00-00-00-000Z", "100-aaaaaaaa")
    const second = await seedTransitionBackup(wopalHome, "2020-01-02T00-00-00-000Z", "101-bbbbbbbb")
    const third = await seedTransitionBackup(wopalHome, "2020-01-03T00-00-00-000Z", "102-cccccccc")
    const newestOld = await seedTransitionBackup(wopalHome, "2020-01-04T00-00-00-000Z", "103-dddddddd")
    const unknownDir = path.join(layout.backupsDir, "manual-copy")
    const unknownFile = path.join(layout.backupsDir, "README")
    await fs.mkdir(unknownDir)
    await fs.writeFile(unknownFile, "keep")

    const upgraded = await prepareDshHome({ wopalHome, closureVersion: 2 })
    expect(upgraded).toMatchObject({ ok: true, homeVersion: 2, changed: true })
    if (!upgraded.ok || !upgraded.backupDir) return

    expect(existsSync(upgraded.backupDir)).toBe(true)
    expect(existsSync(newestOld)).toBe(true)
    expect(existsSync(third)).toBe(true)
    expect(existsSync(second)).toBe(false)
    expect(existsSync(oldest)).toBe(false)
    expect(existsSync(unknownDir)).toBe(true)
    expect(existsSync(unknownFile)).toBe(true)
  })

  test("a cleanup failure reports one bounded diagnostic without failing or rolling back the upgrade", async () => {
    const wopalHome = await tempHome()
    expect((await prepareDshHome({ wopalHome, closureVersion: 1 })).ok).toBe(true)
    for (const day of ["01", "02", "03", "04"]) {
      await seedTransitionBackup(wopalHome, `2020-01-${day}T00-00-00-000Z`, `${day}-eeeeeeee`)
    }

    const warnings: string[] = []
    const upgraded = await prepareDshHome({
      wopalHome,
      closureVersion: 2,
      deps: {
        removeBackup: () => {
          throw new Error("permission denied")
        },
        onCleanupWarning: (message) => warnings.push(message),
      },
    })

    expect(upgraded).toMatchObject({ ok: true, homeVersion: 2, changed: true })
    if (!upgraded.ok || !upgraded.backupDir) return
    expect(existsSync(upgraded.backupDir)).toBe(true)
    expect(await readDshHomeState(wopalHome)).toMatchObject({ kind: "managed", closureVersion: 2 })
    expect(warnings).toEqual(["DSH Home backup cleanup failed; older backups were left in place."])
  })

  test("a marker publication failure skips backup pruning", async () => {
    const wopalHome = await tempHome()
    expect((await prepareDshHome({ wopalHome, closureVersion: 1 })).ok).toBe(true)
    const layout = resolveDshLayout(wopalHome)
    const oldest = await seedTransitionBackup(wopalHome, "2020-01-01T00-00-00-000Z", "100-ffffffff")
    const second = await seedTransitionBackup(wopalHome, "2020-01-02T00-00-00-000Z", "101-11111111")
    const third = await seedTransitionBackup(wopalHome, "2020-01-03T00-00-00-000Z", "102-22222222")
    const fourth = await seedTransitionBackup(wopalHome, "2020-01-04T00-00-00-000Z", "103-33333333")

    const failed = await prepareDshHome({
      wopalHome,
      closureVersion: 2,
      deps: {
        atomicWrite: (file, content, defaultWrite) => {
          if (file === layout.managedMarkerFile) throw new Error("read-only filesystem")
          defaultWrite(file, content)
        },
      },
    })

    expect(failed).toEqual({ ok: false, reason: "DSH_HOME_STATE_WRITE_FAILED", homeVersion: 2 })
    expect([oldest, second, third, fourth].every((backup) => existsSync(backup))).toBe(true)
  })

  test("an older runtime refuses a newer generation without touching Home data", async () => {
    const wopalHome = await tempHome()
    expect((await prepareDshHome({ wopalHome, closureVersion: 2 })).ok).toBe(true)
    const layout = resolveDshLayout(wopalHome)
    await fs.mkdir(layout.homeDir, { recursive: true })
    await fs.writeFile(path.join(layout.homeDir, "newer-data.txt"), "preserve")

    expect(await prepareDshHome({ wopalHome, closureVersion: 1 })).toEqual({
      ok: false,
      reason: "DSH_HOME_NEWER_THAN_RUNTIME",
      homeVersion: 2,
    })
    expect(await fs.readdir(layout.homeDir)).toEqual(["newer-data.txt"])
    expect(await fs.readFile(path.join(layout.homeDir, "newer-data.txt"), "utf8")).toBe("preserve")
    expect(existsSync(layout.backupsDir)).toBe(false)
    expect(await readDshHomeState(wopalHome)).toMatchObject({ kind: "managed", closureVersion: 2 })
  })

  test("a backup failure preserves the previous generation and grants no write access", async () => {
    const wopalHome = await tempHome()
    expect((await prepareDshHome({ wopalHome, closureVersion: 1 })).ok).toBe(true)
    const layout = resolveDshLayout(wopalHome)
    await fs.mkdir(layout.homeDir, { recursive: true })
    await fs.writeFile(path.join(layout.homeDir, "data"), "must-back-up")
    const failed = await prepareDshHome({
      wopalHome,
      closureVersion: 2,
      deps: {
        copyHome: () => {
          throw new Error("disk full")
        },
      },
    })
    expect(failed).toEqual({ ok: false, reason: "DSH_HOME_BACKUP_FAILED", homeVersion: 1 })
    expect(await readDshHomeState(wopalHome)).toMatchObject({ kind: "managed", closureVersion: 1 })
  })

  test("a state publication failure preserves the previous generation and grants no write access", async () => {
    const wopalHome = await tempHome()
    expect((await prepareDshHome({ wopalHome, closureVersion: 1 })).ok).toBe(true)
    const layout = resolveDshLayout(wopalHome)
    const failed = await prepareDshHome({
      wopalHome,
      closureVersion: 2,
      deps: {
        atomicWrite: (file, content, defaultWrite) => {
          if (file === layout.homeStateFile) throw new Error("read-only filesystem")
          defaultWrite(file, content)
        },
      },
    })
    expect(failed).toEqual({ ok: false, reason: "DSH_HOME_STATE_WRITE_FAILED", homeVersion: 1 })
    expect(await readDshHomeState(wopalHome)).toMatchObject({ kind: "managed", closureVersion: 1 })
    expect(existsSync(layout.backupsDir)).toBe(true)
  })

  test("unknown or corrupt metadata refuses Home writes", async () => {
    const wopalHome = await tempHome()
    const layout = resolveDshLayout(wopalHome)
    await fs.mkdir(layout.stateDir, { recursive: true })
    await fs.writeFile(layout.managedMarkerFile, "ellamaka-managed-v1\n")

    expect(await prepareDshHome({ wopalHome, closureVersion: 1 })).toEqual({
      ok: false,
      reason: "DSH_HOME_VERSION_UNKNOWN",
    })

    await fs.writeFile(layout.homeStateFile, "not-json")
    expect(await prepareDshHome({ wopalHome, closureVersion: 1 })).toEqual({
      ok: false,
      reason: "DSH_HOME_VERSION_UNKNOWN",
    })
  })

  test("a corrupt managed marker with valid state is unknown and never repaired implicitly", async () => {
    const wopalHome = await tempHome()
    const layout = resolveDshLayout(wopalHome)
    await fs.mkdir(layout.stateDir, { recursive: true })
    await fs.writeFile(layout.homeStateFile, '{"closureVersion":2}\n')
    await fs.writeFile(layout.managedMarkerFile, "corrupt-marker\n")

    expect(await prepareDshHome({ wopalHome, closureVersion: 2 })).toEqual({
      ok: false,
      reason: "DSH_HOME_VERSION_UNKNOWN",
    })
    expect(await fs.readFile(layout.managedMarkerFile, "utf8")).toBe("corrupt-marker\n")
  })

  test("repairs a missing marker from valid state without treating Home as legacy", async () => {
    const wopalHome = await tempHome()
    const layout = resolveDshLayout(wopalHome)
    await fs.mkdir(layout.stateDir, { recursive: true })
    await fs.writeFile(layout.homeStateFile, '{"closureVersion":3}\n')
    await fs.mkdir(layout.homeDir, { recursive: true })
    await fs.writeFile(path.join(layout.homeDir, "data"), "preserve")

    const repaired = await prepareDshHome({ wopalHome, closureVersion: 3 })
    expect(repaired).toEqual({ ok: true, homeVersion: 3, changed: true })
    expect(await fs.readFile(path.join(layout.homeDir, "data"), "utf8")).toBe("preserve")
    expect(await fs.readFile(layout.managedMarkerFile, "utf8")).toBe("ellamaka-managed-v1\n")
    expect(existsSync(layout.backupsDir)).toBe(false)
  })

  test("legacy Home requires explicit offline adoption confirmation, then backs up as unknown", async () => {
    const wopalHome = await tempHome()
    const layout = resolveDshLayout(wopalHome)
    await fs.mkdir(layout.homeDir, { recursive: true })
    await fs.writeFile(path.join(layout.homeDir, "legacy.txt"), "legacy")

    expect(await prepareDshHome({ wopalHome, closureVersion: 1 })).toEqual({
      ok: false,
      reason: "DSH_HOME_LEGACY_ADOPTION_REQUIRED",
    })

    const adopted = await prepareDshHome({ wopalHome, closureVersion: 1, legacyAdoptionConfirmed: true })
    expect(adopted).toMatchObject({ ok: true, homeVersion: 1, changed: true })
    if (!adopted.ok) return
    expect(JSON.parse(await fs.readFile(path.join(adopted.backupDir!, "metadata.json"), "utf8"))).toEqual({
      closureVersion: null,
      managed: false,
    })
    expect(await fs.readFile(path.join(adopted.backupDir!, "home", "legacy.txt"), "utf8")).toBe("legacy")
  })
})

describe("concurrent DSH version conflict & closure usage protection", () => {
  test("same generation + same dshVersion coexists concurrently and records active installation", async () => {
    const wopalHome = await tempHome()
    expect((await prepareDshHome({ wopalHome, closureVersion: 6 })).ok).toBe(true)

    const a = await acquireDshHomeRuntimeAccess({ wopalHome, closureVersion: 6, dshVersion: "0.3.0-rc.1" })
    const b = await acquireDshHomeRuntimeAccess({ wopalHome, closureVersion: 6, dshVersion: "0.3.0-rc.1" })
    expect(a).toMatchObject({ ok: true, homeVersion: 6, dshVersion: "0.3.0-rc.1" })
    expect(b).toMatchObject({ ok: true, homeVersion: 6, dshVersion: "0.3.0-rc.1" })
    expect(readActiveInstallation(wopalHome)?.dshVersion).toBe("0.3.0-rc.1")
    expect(checkActiveDshVersionConflict(wopalHome, "0.3.0-rc.1")).toEqual({ conflict: false })

    if (a.ok) await a.lease.release()
    if (b.ok) await b.lease.release()
  })

  test("same generation + different dshVersion rejects the second consumer until the first exits, then switches safely", async () => {
    const wopalHome = await tempHome()
    expect((await prepareDshHome({ wopalHome, closureVersion: 6 })).ok).toBe(true)
    const layout = resolveDshLayout(wopalHome)
    await fs.mkdir(layout.homeDir, { recursive: true })
    await fs.writeFile(path.join(layout.homeDir, "keep.txt"), "safe")

    const first = await acquireDshHomeRuntimeAccess({
      wopalHome,
      closureVersion: 6,
      dshVersion: "0.2.2-rc.4",
      lockTimeoutMs: 100,
    })
    expect(first).toMatchObject({ ok: true, homeVersion: 6, dshVersion: "0.2.2-rc.4" })
    expect(checkActiveDshVersionConflict(wopalHome, "0.3.0-rc.1")).toEqual({
      conflict: true,
      activeDshVersion: "0.2.2-rc.4",
    })

    const second = await acquireDshHomeRuntimeAccess({
      wopalHome,
      closureVersion: 6,
      dshVersion: "0.3.0-rc.1",
      lockTimeoutMs: 60,
    })
    expect(second).toEqual({
      ok: false,
      reason: "DSH_HOME_ACTIVE_VERSION_CONFLICT",
      homeVersion: 6,
      activeDshVersion: "0.2.2-rc.4",
    })
    expect(readActiveInstallation(wopalHome)?.dshVersion).toBe("0.2.2-rc.4")

    if (first.ok) await first.lease.release()
    expect(checkActiveDshVersionConflict(wopalHome, "0.3.0-rc.1")).toEqual({ conflict: false })

    // Once the first consumer exits, switching DSH version on the same generation succeeds without migration.
    const switched = await acquireDshHomeRuntimeAccess({
      wopalHome,
      closureVersion: 6,
      dshVersion: "0.3.0-rc.1",
      lockTimeoutMs: 100,
    })
    expect(switched).toMatchObject({ ok: true, homeVersion: 6, dshVersion: "0.3.0-rc.1" })
    expect(readActiveInstallation(wopalHome)?.dshVersion).toBe("0.3.0-rc.1")
    expect(await fs.readFile(path.join(layout.homeDir, "keep.txt"), "utf8")).toBe("safe")
    if (switched.ok) await switched.lease.release()
  })

  test("concurrent race between two different DSH versions admits exactly one and rejects the other in either order", async () => {
    for (const [firstVer, secondVer] of [
      ["0.2.2-rc.4", "0.3.0-rc.1"],
      ["0.3.0-rc.1", "0.2.2-rc.4"],
    ] as const) {
      const wopalHome = await tempHome()
      expect((await prepareDshHome({ wopalHome, closureVersion: 6 })).ok).toBe(true)

      const [r1, r2] = await Promise.all([
        acquireDshHomeRuntimeAccess({ wopalHome, closureVersion: 6, dshVersion: firstVer, lockTimeoutMs: 120 }),
        acquireDshHomeRuntimeAccess({ wopalHome, closureVersion: 6, dshVersion: secondVer, lockTimeoutMs: 120 }),
      ])

      const successes = [r1, r2].filter((r) => r.ok)
      const failures = [r1, r2].filter((r) => !r.ok)
      expect(successes).toHaveLength(1)
      expect(failures).toHaveLength(1)
      expect(failures[0]).toMatchObject({ ok: false, reason: "DSH_HOME_ACTIVE_VERSION_CONFLICT", homeVersion: 6 })
      for (const s of successes) {
        if (s.ok) await s.lease.release()
      }
    }
  })

  test("returns DSH_CLOSURE_IN_USE when the version closure usage lock is held exclusive", async () => {
    const wopalHome = await tempHome()
    expect((await prepareDshHome({ wopalHome, closureVersion: 6 })).ok).toBe(true)
    const closureLock = closureUsageLockForVersion(wopalHome, "0.3.0-rc.1")
    const exclusive = await acquireHomeLock(closureLock, "exclusive", 200)
    expect(exclusive).not.toBeNull()

    try {
      const res = await acquireDshHomeRuntimeAccess({
        wopalHome,
        closureVersion: 6,
        dshVersion: "0.3.0-rc.1",
        lockTimeoutMs: 40,
      })
      expect(res).toEqual({ ok: false, reason: "DSH_CLOSURE_IN_USE", homeVersion: 6 })
    } finally {
      if (exclusive) await releaseHomeLock(closureLock, exclusive)
    }
  })

  test("formatDshFailureMessage formats plain-language diagnostics without jargon", () => {
    const conflict = formatDshFailureMessage("DSH_HOME_ACTIVE_VERSION_CONFLICT", { activeDshVersion: "0.2.2-rc.3" })
    expect(conflict).toContain("另一个 Ellamaka")
    expect(conflict).toContain("其他功能仍可使用")
    const inUse = formatDshFailureMessage("DSH_CLOSURE_IN_USE", { dshVersion: "0.3.0-rc.1" })
    expect(inUse).toContain("请退出另一个 Ellamaka 后重试")
  })
})
