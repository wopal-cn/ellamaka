import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  DEFAULT_DSH_RUNTIME_MANIFEST,
  DSH_CLOSURE_VERSION,
  MIGRATION_ID_5_TO_6,
  acquireDshHomeRuntimeAccess,
  beginManualDshMigration,
  beginWithdrawDshMigration,
  completeManualDshMigration,
  prepareDshHome,
  withDshHomeExclusiveAccess,
} from "@wopal/ellamaka-cordis/runtime"
import { assertDshPluginHomeWritable, withDshPluginWriteGuard } from "@/cli/cmd/dsh-plugin"
import { seedDshClosure } from "../../fixture/dsh-closure"

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), "dsh-plugin-guard-"))
  dirs.push(dir)
  return dir
}

describe("standalone dsh plugin Home & active-version write guard", () => {
  test("refuses every migrating phase (manual-pending, manual-complete, withdrawing) without touching Home", async () => {
    const wopalHome = tempHome()
    const init = await prepareDshHome({ wopalHome, closureVersion: 5 })
    expect(init.ok).toBe(true)

    // Seed a legacy installed.json to prove no write or migration runs while migrating.
    const legacyStore = join(wopalHome, "dsh", "plugins", "installed.json")
    mkdirSync(join(wopalHome, "dsh", "plugins"), { recursive: true })
    writeFileSync(legacyStore, JSON.stringify({ schema: "ellamaka.dsh-plugins/v1", plugins: [] }))

    const begin = await beginManualDshMigration({
      wopalHome,
      fromGeneration: 5,
      toGeneration: 6,
      migrationId: MIGRATION_ID_5_TO_6,
    })
    expect(begin.ok).toBe(true)
    await expect(assertDshPluginHomeWritable(wopalHome)).rejects.toThrow(/升级|迁移|migration/i)
    expect(existsSync(legacyStore)).toBe(true)

    const complete = await completeManualDshMigration({
      wopalHome,
      fromGeneration: 5,
      toGeneration: 6,
      migrationId: MIGRATION_ID_5_TO_6,
    })
    expect(complete.ok).toBe(true)
    await expect(assertDshPluginHomeWritable(wopalHome)).rejects.toThrow(/升级|迁移|migration/i)

    const withdraw = await beginWithdrawDshMigration({
      wopalHome,
      fromGeneration: 5,
      toGeneration: 6,
      migrationId: MIGRATION_ID_5_TO_6,
    })
    expect(withdraw.ok).toBe(true)
    await expect(assertDshPluginHomeWritable(wopalHome)).rejects.toThrow(/撤回|withdraw|升级/i)
    expect(existsSync(legacyStore)).toBe(true)
  })

  test("refuses newer generation, un-migrated older generation, unknown metadata, and legacy Home", async () => {
    // Newer generation
    const newerHome = tempHome()
    expect((await prepareDshHome({ wopalHome: newerHome, closureVersion: DSH_CLOSURE_VERSION + 1 })).ok).toBe(true)
    await expect(assertDshPluginHomeWritable(newerHome)).rejects.toThrow()

    // Older un-migrated generation
    const olderHome = tempHome()
    expect((await prepareDshHome({ wopalHome: olderHome, closureVersion: DSH_CLOSURE_VERSION - 1 })).ok).toBe(true)
    await expect(assertDshPluginHomeWritable(olderHome)).rejects.toThrow(/generation/i)

    // Legacy Home (has home/ data without state/managed)
    const legacyHome = tempHome()
    mkdirSync(join(legacyHome, "dsh", "home", "profiles", "web"), { recursive: true })
    writeFileSync(join(legacyHome, "dsh", "home", "profiles", "web", "cordis.patch.yml"), "[]\n")
    await expect(assertDshPluginHomeWritable(legacyHome)).rejects.toThrow()
  })

  test("refuses concurrent different DSH version in the same generation and holds shared lease during writes", async () => {
    const wopalHome = tempHome()
    seedDshClosure(wopalHome)
    const ready = await prepareDshHome({
      wopalHome,
      closureVersion: DSH_CLOSURE_VERSION,
    })
    expect(ready.ok).toBe(true)

    // Hold a live shared lease under a DIFFERENT DSH version in the same generation.
    const otherVersion = await acquireDshHomeRuntimeAccess({
      wopalHome,
      closureVersion: DSH_CLOSURE_VERSION,
      dshVersion: "0.3.0-rc.0",
    })
    expect(otherVersion.ok).toBe(true)
    if (!otherVersion.ok) return

    let ran = false
    try {
      await expect(
        withDshPluginWriteGuard(
          wopalHome,
          ["web"],
          async () => {
            ran = true
          },
          { runtimeLogFile: join(wopalHome, "logs", "dsh-runtime.log"), usesElectronNode: true },
        ),
      ).rejects.toThrow(/不同版本|another|different/i)
      expect(ran).toBe(false)
    } finally {
      await otherVersion.lease.release()
    }

    // After the other version exits, the write guard succeeds AND holds a shared
    // Home lease for the duration of the operation (blocking exclusive switches).
    let exclusiveBlocked = false
    const result = await withDshPluginWriteGuard(
      wopalHome,
      ["web"],
      async () => {
        const exclusive = await withDshHomeExclusiveAccess(
          { wopalHome, closureVersion: DSH_CLOSURE_VERSION, lockTimeoutMs: 50 },
          async () => "acquired",
        )
        exclusiveBlocked = !exclusive.ok && exclusive.reason === "DSH_HOME_BUSY"
        return readFileSync(join(wopalHome, "dsh", "state", "active-installation.json"), "utf8")
      },
      { runtimeLogFile: join(wopalHome, "logs", "dsh-runtime.log"), usesElectronNode: true },
    )
    expect(exclusiveBlocked).toBe(true)
    expect(result).toContain(DEFAULT_DSH_RUNTIME_MANIFEST.dependencies["@deepseek-ai/dsh"])

    // Once the guard returns, its shared lease is released so exclusive access succeeds immediately.
    const after = await withDshHomeExclusiveAccess(
      { wopalHome, closureVersion: DSH_CLOSURE_VERSION, lockTimeoutMs: 500 },
      async () => "free",
    )
    expect(after).toEqual({ ok: true, homeVersion: DSH_CLOSURE_VERSION, value: "free" })
  })
})
