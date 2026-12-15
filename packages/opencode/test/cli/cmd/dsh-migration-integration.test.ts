import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  MIGRATION_ID_5_TO_6,
  acquireDshHomeRuntimeAccess,
  autoMigrationMarkerPath,
  prepareDshHome,
  resolveDshLayout,
} from "@wopal/ellamaka-cordis/runtime"

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const ENTRY = join(import.meta.dir, "../../../src/index.ts")

async function runCli(wopalHome: string, args: string[]) {
  const proc = Bun.spawn([process.execPath, ENTRY, ...args], {
    env: {
      ...process.env,
      WOPAL_HOME: wopalHome,
      ELLAMAKA_DSH_TOOLS: "1",
    },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { stdout, stderr, exitCode }
}

describe("ellamaka dsh migration CLI (short-lock single-shot state transitions)", () => {
  test("inspect -> begin-manual -> complete-manual -> begin-withdraw -> finish-withdraw across separate processes", async () => {
    const home = mkdtempSync(join(tmpdir(), "dsh-mig-cli-"))
    dirs.push(home)
    expect((await prepareDshHome({ wopalHome: home, closureVersion: 5 })).ok).toBe(true)

    const inspected = await runCli(home, ["dsh", "migration", "inspect", "--json"])
    expect(inspected.exitCode).toBe(0)
    expect(JSON.parse(inspected.stdout).homeState).toEqual({ kind: "managed", closureVersion: 5 })

    const flags = ["--from", "5", "--to", "6", "--migration-id", MIGRATION_ID_5_TO_6, "--json"]
    const begun = await runCli(home, ["dsh", "migration", "begin-manual", ...flags])
    expect(begun.exitCode).toBe(0)
    expect(JSON.parse(begun.stdout)).toEqual({ ok: true, state: "manual-pending" })

    // Lock must be immediately released after the single-shot transition exits,
    // while persisted migrating record still blocks normal runtime admission.
    const layout = resolveDshLayout(home)
    expect(existsSync(join(layout.homeLockPath, "exclusive"))).toBe(false)
    const blocked = await acquireDshHomeRuntimeAccess({ wopalHome: home, closureVersion: 6, dshVersion: "0.3.0-rc.1" })
    expect(blocked).toMatchObject({ ok: false, reason: "DSH_HOME_MIGRATING_MANUAL_PENDING" })

    const completed = await runCli(home, ["dsh", "migration", "complete-manual", ...flags])
    expect(completed.exitCode).toBe(0)
    expect(JSON.parse(completed.stdout)).toEqual({ ok: true, state: "manual-complete" })

    // Simulate unrecovered auto-migration marker blocking withdraw until recover-auto succeeds.
    const toolsFile = join(layout.profileDir, "ellamaka-tools", "cordis.patch.yml")
    const backupFile = join(home, "auto-bk.yml")
    mkdirSync(join(toolsFile, ".."), { recursive: true })
    writeFileSync(backupFile, "- id: tool-executor-native\n")
    writeFileSync(toolsFile, "- id: tool-registry-native\n")
    writeFileSync(
      autoMigrationMarkerPath(home),
      JSON.stringify({
        schema: "ellamaka.dsh-auto-migration/v1",
        migrationId: MIGRATION_ID_5_TO_6,
        backupDir: home,
        entries: [{ path: toolsFile, backup: backupFile, existed: true }],
      }),
    )

    const withdrawBlocked = await runCli(home, ["dsh", "migration", "begin-withdraw", ...flags])
    expect(withdrawBlocked.exitCode).not.toBe(0)
    expect(readFileSync(toolsFile, "utf8")).toBe("- id: tool-registry-native\n")

    const recovered = await runCli(home, ["dsh", "migration", "recover-auto", ...flags])
    expect(recovered.exitCode).toBe(0)
    expect(JSON.parse(recovered.stdout)).toEqual({ ok: true, state: "restored" })
    expect(readFileSync(toolsFile, "utf8")).toBe("- id: tool-executor-native\n")

    const withdrawing = await runCli(home, ["dsh", "migration", "begin-withdraw", ...flags])
    expect(withdrawing.exitCode).toBe(0)
    expect(JSON.parse(withdrawing.stdout)).toEqual({ ok: true, state: "withdrawing" })

    const finished = await runCli(home, ["dsh", "migration", "finish-withdraw", ...flags])
    expect(finished.exitCode).toBe(0)
    expect(JSON.parse(finished.stdout)).toEqual({ ok: true, state: "restored" })
    expect(JSON.parse(readFileSync(layout.homeStateFile, "utf8"))).toEqual({ closureVersion: 5 })
  }, 30_000)

  test("refuses begin-manual when Home lock is held by a live reader without modifying current.json", async () => {
    const home = mkdtempSync(join(tmpdir(), "dsh-mig-busy-"))
    dirs.push(home)
    expect((await prepareDshHome({ wopalHome: home, closureVersion: 5 })).ok).toBe(true)
    const access = await acquireDshHomeRuntimeAccess({ wopalHome: home, closureVersion: 5 })
    expect(access.ok).toBe(true)
    try {
      const res = await runCli(home, [
        "dsh",
        "migration",
        "begin-manual",
        "--from",
        "5",
        "--to",
        "6",
        "--migration-id",
        MIGRATION_ID_5_TO_6,
        "--json",
      ])
      expect(res.exitCode).not.toBe(0)
      expect(JSON.parse(readFileSync(resolveDshLayout(home).homeStateFile, "utf8"))).toEqual({ closureVersion: 5 })
    } finally {
      if (access.ok) await access.lease.release()
    }
  }, 30_000)

  test("guide outputs the bundled migration markdown without creating or locking Home", async () => {
    const home = mkdtempSync(join(tmpdir(), "dsh-mig-guide-"))
    dirs.push(home)
    const plain = await runCli(home, ["dsh", "migration", "guide"])
    expect(plain.exitCode).toBe(0)
    expect(plain.stdout).toContain("0.2.2-rc.3 → 0.3.0-rc.1")
    expect(plain.stdout).toContain("$WOPAL_HOME/backups/dsh/")
    expect(existsSync(join(home, "dsh"))).toBe(false)

    const json = await runCli(home, ["dsh", "migration", "guide", "--json"])
    expect(json.exitCode).toBe(0)
    const parsed = JSON.parse(json.stdout)
    expect(parsed.migrationId).toBe(MIGRATION_ID_5_TO_6)
    expect(parsed.homeGeneration).toBe(6)
    expect(parsed.content).toBe(plain.stdout)
  }, 30_000)

  test("B-02: an unsupported path or migration id is refused and leaves the record unchanged", async () => {
    const home = mkdtempSync(join(tmpdir(), "dsh-mig-path-"))
    dirs.push(home)
    expect((await prepareDshHome({ wopalHome: home, closureVersion: 5 })).ok).toBe(true)
    for (const flags of [
      ["--from", "5", "--to", "7", "--migration-id", MIGRATION_ID_5_TO_6],
      ["--from", "4", "--to", "6", "--migration-id", MIGRATION_ID_5_TO_6],
      ["--from", "5", "--to", "6", "--migration-id", "wrong"],
    ]) {
      const res = await runCli(home, ["dsh", "migration", "begin-manual", ...flags])
      expect(res.exitCode).not.toBe(0)
      expect(res.stderr).toContain("unsupported migration path")
      expect(JSON.parse(readFileSync(resolveDshLayout(home).homeStateFile, "utf8"))).toEqual({ closureVersion: 5 })
    }
  }, 30_000)
})
