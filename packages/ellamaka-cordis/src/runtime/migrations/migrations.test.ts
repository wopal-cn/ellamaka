import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  MIGRATION_ID_5_TO_6,
  acquireDshHomeRuntimeAccess,
  autoMigrationMarkerPath,
  beginManualDshMigration,
  beginWithdrawDshMigration,
  completeManualDshMigration,
  finishWithdrawDshMigration,
  prepareDshHome,
  readDshHomeState,
  recoverAutoDshMigration,
  withDshHomeExclusiveAccess,
  type DshMigrationPath,
} from "../home-guard"
import { resolveDshLayout } from "../status"
import { createAutoMigration5To6, restoreAutoMigration } from "./run-5-to-6"
import { inspectMigration5To6 } from "./inspect-5-to-6"
import { applyToolsMigration, planToolsMigration, toolsPatchFile } from "./tools-5-to-6"
import { discoverSqliteTargets, parseWorkerReport } from "./sqlite-5-to-6"

const dirs: string[] = []

function tmpHome(): string {
  const dir = mkdtempSync(join(tmpdir(), "dsh-migration-"))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const OLD_TOOLS = [
  "# my notes",
  "- id: tool-executor-native",
  "  name: '@deepseek-ai/dsh-tool-executor-native'",
  "  disabled: false",
  "  config:",
  "    limit: !!js 1000 * 60",
  "- id: tool-bash",
  "  disabled: true",
  "",
].join("\n")

function writeTools(home: string, content: string): string {
  const file = toolsPatchFile(home)
  mkdirSync(join(file, ".."), { recursive: true })
  writeFileSync(file, content)
  return file
}

function pathOf(home: string, extra: Partial<DshMigrationPath> = {}): DshMigrationPath {
  return { wopalHome: home, fromGeneration: 5, toGeneration: 6, migrationId: MIGRATION_ID_5_TO_6, ...extra }
}

async function gen5Home(): Promise<string> {
  const home = tmpHome()
  expect((await prepareDshHome({ wopalHome: home, closureVersion: 5 })).ok).toBe(true)
  return home
}

function stateRecord(home: string): unknown {
  return JSON.parse(readFileSync(resolveDshLayout(home).homeStateFile, "utf8"))
}

const successMigration = (home: string, calls: string[] = []) => ({
  fromGeneration: 5,
  toGeneration: 6,
  migrationId: MIGRATION_ID_5_TO_6,
  run: async () => {
    calls.push("run")
    expect((stateRecord(home) as { phase: string }).phase).toBe("manual-complete")
    return { ok: true as const }
  },
})

describe("Tools 5->6 patch conversion", () => {
  test("renames the registry row, keeps user rows, comments and !!js expressions, and is idempotent", () => {
    const home = tmpHome()
    const file = writeTools(home, OLD_TOOLS)
    const plan = planToolsMigration(file)
    expect(plan.status).toBe("migrate")
    if (plan.status !== "migrate") return
    applyToolsMigration(plan)
    const next = readFileSync(file, "utf8")
    expect(next).toContain("id: tool-registry-native")
    expect(next).toContain("@deepseek-ai/dsh-tool-registry-native")
    expect(next).not.toContain("executor")
    expect(next).toContain("# my notes")
    expect(next).toContain("limit: !!js 1000 * 60")
    expect(next).toContain("id: tool-bash")
    expect(planToolsMigration(file).status).toBe("noop")
    expect(readFileSync(file, "utf8")).toBe(next)
  })

  test("converts an id-only override row and leaves unrelated files untouched when there is no old row", () => {
    const home = tmpHome()
    const file = writeTools(home, "- id: tool-executor-native\n  disabled: true\n")
    const plan = planToolsMigration(file)
    expect(plan.status).toBe("migrate")
    const untouched = writeTools(tmpHome(), "- id: mine\n  disabled: true\n")
    expect(planToolsMigration(untouched).status).toBe("noop")
    expect(planToolsMigration(join(home, "missing.yml")).status).toBe("absent")
  })

  test("refuses custom packages, mixed rows and unparseable YAML without rewriting", () => {
    for (const content of [
      "- id: tool-executor-native\n  name: 'third-party/executor'\n",
      "- id: custom\n  name: '@deepseek-ai/dsh-tool-executor-native'\n",
      "- id: tool-executor-native\n- id: tool-registry-native\n",
      "- id: [unterminated\n",
    ]) {
      const file = writeTools(tmpHome(), content)
      expect(planToolsMigration(file).status).toBe("manual-required")
      expect(readFileSync(file, "utf8")).toBe(content)
    }
  })
})

describe("Home migrating record", () => {
  test("only an exact valid record is a migrating state; everything else is unknown", async () => {
    const home = await gen5Home()
    const layout = resolveDshLayout(home)
    const valid = {
      status: "migrating",
      fromGeneration: 5,
      toGeneration: 6,
      migrationId: MIGRATION_ID_5_TO_6,
      phase: "manual-pending",
    }
    writeFileSync(layout.homeStateFile, JSON.stringify(valid))
    expect(await readDshHomeState(home)).toMatchObject({
      kind: "migrating",
      phase: "manual-pending",
      fromGeneration: 5,
    })

    for (const bad of [
      { ...valid, closureVersion: 5 },
      { ...valid, phase: "other" },
      { ...valid, toGeneration: 5 },
      { ...valid, fromGeneration: 0 },
      { ...valid, migrationId: "" },
      { ...valid, status: "done" },
      { status: "migrating", fromGeneration: 5, toGeneration: 6, phase: "manual-pending" },
    ]) {
      writeFileSync(layout.homeStateFile, JSON.stringify(bad))
      expect((await readDshHomeState(home)).kind).toBe("unknown")
    }
    // The managed marker must remain valid.
    writeFileSync(layout.homeStateFile, JSON.stringify(valid))
    writeFileSync(layout.managedMarkerFile, "broken\n")
    expect((await readDshHomeState(home)).kind).toBe("unknown")
  })

  test("every migrating phase refuses normal runtime access and exclusive repairs", async () => {
    const home = await gen5Home()
    for (const phase of ["manual-pending", "manual-complete", "withdrawing"] as const) {
      writeFileSync(
        resolveDshLayout(home).homeStateFile,
        JSON.stringify({
          status: "migrating",
          fromGeneration: 5,
          toGeneration: 6,
          migrationId: MIGRATION_ID_5_TO_6,
          phase,
        }),
      )
      const access = await acquireDshHomeRuntimeAccess({ wopalHome: home, closureVersion: 6, dshVersion: "0.3.0-rc.1" })
      expect(access.ok).toBe(false)
      const exclusive = await withDshHomeExclusiveAccess({ wopalHome: home, closureVersion: 6 }, () => "x")
      expect(exclusive.ok).toBe(false)
    }
  })
})

describe("manual + automatic migration state machine", () => {
  test("begin-manual -> complete-manual -> product auto step -> generation 6", async () => {
    const home = await gen5Home()
    expect(await beginManualDshMigration(pathOf(home))).toEqual({ ok: true, state: "manual-pending" })
    expect(stateRecord(home)).toEqual({
      status: "migrating",
      fromGeneration: 5,
      toGeneration: 6,
      migrationId: MIGRATION_ID_5_TO_6,
      phase: "manual-pending",
    })
    expect(readFileSync(resolveDshLayout(home).managedMarkerFile, "utf8")).toContain("managed")

    const calls: string[] = []
    // Human steps unfinished: the product must not run automatic writes.
    const blocked = await prepareDshHome({
      wopalHome: home,
      closureVersion: 6,
      autoMigrations: [successMigration(home, calls)],
    })
    expect(blocked).toEqual({ ok: false, reason: "DSH_HOME_MIGRATING_MANUAL_PENDING", homeVersion: 5 })
    expect(calls).toEqual([])

    expect(await completeManualDshMigration(pathOf(home))).toEqual({ ok: true, state: "manual-complete" })
    const done = await prepareDshHome({
      wopalHome: home,
      closureVersion: 6,
      autoMigrations: [successMigration(home, calls)],
    })
    expect(done).toMatchObject({ ok: true, homeVersion: 6, changed: true })
    expect(calls).toEqual(["run"])
    expect(stateRecord(home)).toEqual({ closureVersion: 6 })
  })

  test("pure automatic path registers manual-complete first and commits only after success", async () => {
    const home = await gen5Home()
    const calls: string[] = []
    const result = await prepareDshHome({
      wopalHome: home,
      closureVersion: 6,
      autoMigrations: [successMigration(home, calls)],
    })
    expect(result).toMatchObject({ ok: true, homeVersion: 6 })
    expect(calls).toEqual(["run"])
    expect(stateRecord(home)).toEqual({ closureVersion: 6 })
  })

  test("pure automatic failure: restored returns to the original generation, unconfirmed stays migrating", async () => {
    for (const restored of [true, false]) {
      const home = await gen5Home()
      const result = await prepareDshHome({
        wopalHome: home,
        closureVersion: 6,
        autoMigrations: [
          {
            fromGeneration: 5,
            toGeneration: 6,
            migrationId: MIGRATION_ID_5_TO_6,
            run: async () => ({ ok: false as const, restored }),
          },
        ],
      })
      expect(result).toEqual({ ok: false, reason: "DSH_HOME_MIGRATION_FAILED", homeVersion: 5 })
      if (restored) expect(stateRecord(home)).toEqual({ closureVersion: 5 })
      else expect((stateRecord(home) as { phase: string }).phase).toBe("manual-complete")
    }
    // A thrown step cannot prove restoration.
    const home = await gen5Home()
    await prepareDshHome({
      wopalHome: home,
      closureVersion: 6,
      autoMigrations: [
        {
          fromGeneration: 5,
          toGeneration: 6,
          migrationId: MIGRATION_ID_5_TO_6,
          run: async () => {
            throw new Error("boom")
          },
        },
      ],
    })
    expect((stateRecord(home) as { status: string }).status).toBe("migrating")
  })

  test("mixed path failure never falls back to the original record or commits the target", async () => {
    const home = await gen5Home()
    await beginManualDshMigration(pathOf(home))
    await completeManualDshMigration(pathOf(home))
    const result = await prepareDshHome({
      wopalHome: home,
      closureVersion: 6,
      autoMigrations: [
        {
          fromGeneration: 5,
          toGeneration: 6,
          migrationId: MIGRATION_ID_5_TO_6,
          run: async () => ({ ok: false, restored: true }),
        },
      ],
    })
    expect(result.ok).toBe(false)
    expect((stateRecord(home) as { phase: string }).phase).toBe("manual-complete")
  })

  test("a mismatched migration id or generation path never triggers automatic steps", async () => {
    const home = await gen5Home()
    writeFileSync(
      resolveDshLayout(home).homeStateFile,
      JSON.stringify({
        status: "migrating",
        fromGeneration: 5,
        toGeneration: 6,
        migrationId: "other-path",
        phase: "manual-complete",
      }),
    )
    const calls: string[] = []
    const result = await prepareDshHome({
      wopalHome: home,
      closureVersion: 6,
      autoMigrations: [successMigration(home, calls)],
    })
    expect(result).toEqual({ ok: false, reason: "DSH_HOME_MIGRATING_MISMATCH", homeVersion: 5 })
    expect(calls).toEqual([])
  })

  test("withdrawing never resumes automatic upgrade and finish-withdraw restores the original record", async () => {
    const home = await gen5Home()
    await beginManualDshMigration(pathOf(home))
    expect(await beginWithdrawDshMigration(pathOf(home))).toEqual({ ok: true, state: "withdrawing" })
    const calls: string[] = []
    const blocked = await prepareDshHome({
      wopalHome: home,
      closureVersion: 6,
      autoMigrations: [successMigration(home, calls)],
    })
    expect(blocked).toEqual({ ok: false, reason: "DSH_HOME_MIGRATING_WITHDRAWING", homeVersion: 5 })
    expect(calls).toEqual([])
    // Interrupted withdrawal stays withdrawing; repeating is safe.
    expect(await beginWithdrawDshMigration(pathOf(home))).toEqual({ ok: true, state: "unchanged" })
    expect(await finishWithdrawDshMigration(pathOf(home))).toEqual({ ok: true, state: "restored" })
    expect(stateRecord(home)).toEqual({ closureVersion: 5 })
  })

  test("transitions refuse wrong phases, wrong paths and a busy Home without touching the record", async () => {
    const home = await gen5Home()
    expect(await completeManualDshMigration(pathOf(home))).toMatchObject({
      ok: false,
      reason: "DSH_HOME_MIGRATION_PRECONDITION_FAILED",
    })
    expect(await finishWithdrawDshMigration(pathOf(home))).toMatchObject({ ok: false })
    expect(await beginManualDshMigration(pathOf(home, { fromGeneration: 4 }))).toMatchObject({ ok: false })
    expect(stateRecord(home)).toEqual({ closureVersion: 5 })

    const access = await acquireDshHomeRuntimeAccess({ wopalHome: home, closureVersion: 5 })
    expect(access.ok).toBe(true)
    try {
      expect(await beginManualDshMigration(pathOf(home, { lockTimeoutMs: 50 }))).toMatchObject({
        ok: false,
        reason: "DSH_HOME_BUSY",
      })
      expect(stateRecord(home)).toEqual({ closureVersion: 5 })
    } finally {
      if (access.ok) await access.lease.release()
    }

    await beginManualDshMigration(pathOf(home))
    expect(await beginManualDshMigration(pathOf(home))).toMatchObject({ ok: false })
    expect(await beginManualDshMigration(pathOf(home, { migrationId: "x" }))).toMatchObject({ ok: false })
    expect(await completeManualDshMigration(pathOf(home, { migrationId: "x" }))).toMatchObject({ ok: false })
  })

  test("the lock is released between short transitions so human steps never hold home.lock", async () => {
    const home = await gen5Home()
    await beginManualDshMigration(pathOf(home))
    const lockDir = resolveDshLayout(home).homeLockPath
    expect(existsSync(join(lockDir, "exclusive"))).toBe(false)
    expect(readdirSync(join(lockDir, "shared"))).toEqual([])
  })
})

describe("automatic 5->6 steps with backup and rollback", () => {
  function options(home: string, extra: Partial<Parameters<typeof createAutoMigration5To6>[0]> = {}) {
    return {
      wopalHome: home,
      installAnchor: "/unused",
      nodeExecutable: process.execPath,
      usesElectronNode: false,
      ...extra,
    }
  }

  test("converts Tools, keeps the marker until the Home guard commits generation 6, keeps a backup and is a no-op next time", async () => {
    const home = await gen5Home()
    const file = writeTools(home, OLD_TOOLS)
    const result = await prepareDshHome({
      wopalHome: home,
      closureVersion: 6,
      autoMigrations: [createAutoMigration5To6(options(home))],
    })
    expect(result).toMatchObject({ ok: true, homeVersion: 6 })
    expect(readFileSync(file, "utf8")).toContain("tool-registry-native")
    expect(stateRecord(home)).toEqual({ closureVersion: 6 })
    expect(existsSync(autoMigrationMarkerPath(home))).toBe(false)
    const backups = readdirSync(resolveDshLayout(home).backupsDir)
    expect(backups.some((name) => name.includes(MIGRATION_ID_5_TO_6))).toBe(true)
    expect(await createAutoMigration5To6(options(home)).run()).toEqual({ ok: true })
  })

  test("B-01: a failed final generation commit keeps the restore marker so withdraw is refused", async () => {
    const home = await gen5Home()
    const file = writeTools(home, OLD_TOOLS)
    const result = await prepareDshHome({
      wopalHome: home,
      closureVersion: 6,
      autoMigrations: [createAutoMigration5To6(options(home))],
      deps: {
        atomicWrite: (target, content, defaultWrite) => {
          if (content.includes('"closureVersion":6')) throw new Error("disk full")
          defaultWrite(target, content)
        },
      },
    })
    expect(result).toMatchObject({ ok: false, reason: "DSH_HOME_STATE_WRITE_FAILED" })
    expect(existsSync(autoMigrationMarkerPath(home))).toBe(true)
    expect(await beginWithdrawDshMigration(pathOf(home))).toMatchObject({
      ok: false,
      reason: "DSH_HOME_MIGRATION_PRECONDITION_FAILED",
    })
    // Recovery restores the automatic write before the original generation can return.
    expect(await recoverAutoDshMigration(pathOf(home), () => restoreAutoMigration(home))).toEqual({
      ok: true,
      state: "restored",
    })
    expect(readFileSync(file, "utf8")).toBe(OLD_TOOLS)
  })

  test("B-03: a retired tool-executor-native row in a custom Web patch is manual-required, not committed", async () => {
    const home = await gen5Home()
    const web = join(resolveDshLayout(home).profileDir, "web", "cordis.patch.yml")
    mkdirSync(join(web, ".."), { recursive: true })
    const content = "- id: tool-executor-native\n  name: '@deepseek-ai/dsh-tool-executor-native'\n"
    writeFileSync(web, content)
    const result = await prepareDshHome({
      wopalHome: home,
      closureVersion: 6,
      autoMigrations: [createAutoMigration5To6(options(home))],
    })
    expect(result).toMatchObject({ ok: false, reason: "DSH_HOME_MIGRATION_FAILED", homeVersion: 5 })
    expect(stateRecord(home)).toEqual({ closureVersion: 5 })
    expect(readFileSync(web, "utf8")).toBe(content)
    expect((await inspectMigration5To6(home)).tools.status).toBe("manual-required")
  })

  test("B-02: a state-only generation 5 record still goes through the product migration", async () => {
    const home = await gen5Home()
    const file = writeTools(home, OLD_TOOLS)
    rmSync(resolveDshLayout(home).managedMarkerFile, { force: true })
    expect((await readDshHomeState(home)).kind).toBe("state-only")
    const result = await prepareDshHome({
      wopalHome: home,
      closureVersion: 6,
      autoMigrations: [createAutoMigration5To6(options(home))],
    })
    expect(result).toMatchObject({ ok: true, homeVersion: 6 })
    expect(readFileSync(file, "utf8")).toContain("tool-registry-native")
    expect(await readDshHomeState(home)).toMatchObject({ kind: "managed", closureVersion: 6 })
    const access = await acquireDshHomeRuntimeAccess({ wopalHome: home, closureVersion: 6, dshVersion: "0.3.0-rc.1" })
    expect(access.ok).toBe(true)
    if (access.ok) await access.lease.release()
  })

  test("B-02-R: a failed final commit from state-only keeps a recognisable migrating record and recovers", async () => {
    const home = await gen5Home()
    const file = writeTools(home, OLD_TOOLS)
    rmSync(resolveDshLayout(home).managedMarkerFile, { force: true })
    const result = await prepareDshHome({
      wopalHome: home,
      closureVersion: 6,
      autoMigrations: [createAutoMigration5To6(options(home))],
      deps: {
        atomicWrite: (target, content, defaultWrite) => {
          if (content.includes('"closureVersion":6')) throw new Error("disk full")
          defaultWrite(target, content)
        },
      },
    })
    expect(result).toMatchObject({ ok: false, reason: "DSH_HOME_STATE_WRITE_FAILED" })
    expect(await readDshHomeState(home)).toMatchObject({ kind: "migrating", fromGeneration: 5 })
    expect(await recoverAutoDshMigration(pathOf(home), () => restoreAutoMigration(home))).toEqual({
      ok: true,
      state: "restored",
    })
    expect(readFileSync(file, "utf8")).toBe(OLD_TOOLS)
    expect(await beginWithdrawDshMigration(pathOf(home))).toEqual({ ok: true, state: "withdrawing" })
    expect(await finishWithdrawDshMigration(pathOf(home))).toEqual({ ok: true, state: "restored" })
    expect(await readDshHomeState(home)).toMatchObject({ kind: "managed", closureVersion: 5 })
  })

  test("a failure after the Tools write restores the original bytes and removes the marker", async () => {
    const home = await gen5Home()
    const file = writeTools(home, OLD_TOOLS)
    const result = await createAutoMigration5To6(
      options(home, {
        afterToolsApplied: () => {
          throw new Error("simulated crash window")
        },
      }),
    ).run()
    expect(result).toMatchObject({ ok: false, restored: true })
    expect(readFileSync(file, "utf8")).toBe(OLD_TOOLS)
    expect(existsSync(autoMigrationMarkerPath(home))).toBe(false)
  })

  test("manual-required Tools content performs no write and reports a restored failure", async () => {
    const home = await gen5Home()
    const content = "- id: tool-executor-native\n  name: 'third-party/executor'\n"
    const file = writeTools(home, content)
    const result = await createAutoMigration5To6(options(home)).run()
    expect(result).toMatchObject({ ok: false, restored: true })
    expect(readFileSync(file, "utf8")).toBe(content)
    expect(existsSync(autoMigrationMarkerPath(home))).toBe(false)
  })

  test("SQLite: backs up db/wal/shm, restores them when verification fails, never leaves a marker", async () => {
    const home = await gen5Home()
    const root = join(home, "sessions-db")
    const segments = join(root, ".segments")
    mkdirSync(segments, { recursive: true })
    writeFileSync(join(segments, "sessions.sqlite"), "ORIGINAL-DB")
    writeFileSync(join(segments, "sessions.sqlite-wal"), "ORIGINAL-WAL")
    const patch = join(resolveDshLayout(home).profileDir, "web", "cordis.patch.yml")
    mkdirSync(join(patch, ".."), { recursive: true })
    writeFileSync(
      patch,
      `- id: sqlite\n  name: '@deepseek-ai/dsh-session-persistence-sqlite'\n  config:\n    root: ${root}\n`,
    )
    expect(discoverSqliteTargets(home)).toMatchObject({ status: "ok", targets: [{ root }] })

    const failing = await createAutoMigration5To6(
      options(home, {
        runSqliteWorker: async () => {
          // Simulate a worker that corrupted the database before failing verification.
          writeFileSync(join(segments, "sessions.sqlite"), "HALF-MIGRATED")
          writeFileSync(join(segments, "sessions.sqlite-shm"), "NEW-SHM")
          return { ok: false, error: "user_version=2" }
        },
      }),
    ).run()
    expect(failing).toMatchObject({ ok: false, restored: true })
    expect(readFileSync(join(segments, "sessions.sqlite"), "utf8")).toBe("ORIGINAL-DB")
    expect(readFileSync(join(segments, "sessions.sqlite-wal"), "utf8")).toBe("ORIGINAL-WAL")
    expect(existsSync(join(segments, "sessions.sqlite-shm"))).toBe(false)
    expect(existsSync(autoMigrationMarkerPath(home))).toBe(false)

    const ok = await createAutoMigration5To6(options(home, { runSqliteWorker: async () => ({ ok: true }) })).run()
    expect(ok).toEqual({ ok: true })
  })

  test("B-05: a disabled SQLite row is not an upgrade target", () => {
    const home = tmpHome()
    const segments = join(home, "sessions-db", ".segments")
    mkdirSync(segments, { recursive: true })
    writeFileSync(join(segments, "sessions.sqlite"), "DB")
    const patch = join(resolveDshLayout(home).profileDir, "web", "cordis.patch.yml")
    mkdirSync(join(patch, ".."), { recursive: true })
    writeFileSync(
      patch,
      `- id: sqlite\n  name: '@deepseek-ai/dsh-session-persistence-sqlite'\n  disabled: true\n  config:\n    root: ${join(home, "sessions-db")}\n`,
    )
    expect(discoverSqliteTargets(home)).toEqual({ status: "ok", targets: [] })
  })

  test("SQLite discovery rejects frameEvents and dynamic/relative roots instead of guessing", () => {
    for (const config of [
      "    frameEvents: true\n",
      "    root: relative/path\n",
      "    root: !!js dshHomePath('x')\n",
    ]) {
      const home = tmpHome()
      const patch = join(resolveDshLayout(home).profileDir, "web", "cordis.patch.yml")
      mkdirSync(join(patch, ".."), { recursive: true })
      writeFileSync(patch, `- id: sqlite\n  name: '@deepseek-ai/dsh-session-persistence-sqlite'\n  config:\n${config}`)
      expect(discoverSqliteTargets(home).status).toBe("manual-required")
    }
    expect(discoverSqliteTargets(tmpHome())).toEqual({ status: "ok", targets: [] })
  })

  test("worker report parsing tolerates noise and rejects missing/garbled reports", () => {
    expect(parseWorkerReport('noise\n@@SQLITE_REPORT@@{"ok":true,"userVersion":3}\n')).toMatchObject({
      ok: true,
      userVersion: 3,
    })
    expect(parseWorkerReport("nothing").ok).toBe(false)
    expect(parseWorkerReport("@@SQLITE_REPORT@@{bad").ok).toBe(false)
  })

  test("recover-auto restores an interrupted run and withdraw is blocked until it is confirmed", async () => {
    const home = await gen5Home()
    const file = writeTools(home, OLD_TOOLS)
    await beginManualDshMigration(pathOf(home))
    await completeManualDshMigration(pathOf(home))
    // Crash residue: the incompatible write happened and the marker remains.
    const marker = {
      schema: "ellamaka.dsh-auto-migration/v1",
      migrationId: MIGRATION_ID_5_TO_6,
      backupDir: join(home, "bk"),
      entries: [{ path: file, backup: join(home, "bk", "tools.yml"), existed: true }],
    }
    mkdirSync(join(home, "bk"), { recursive: true })
    writeFileSync(join(home, "bk", "tools.yml"), OLD_TOOLS)
    writeFileSync(file, "- id: tool-registry-native\n")
    writeFileSync(autoMigrationMarkerPath(home), JSON.stringify(marker))

    expect(await beginWithdrawDshMigration(pathOf(home))).toMatchObject({
      ok: false,
      reason: "DSH_HOME_MIGRATION_PRECONDITION_FAILED",
    })
    expect(await recoverAutoDshMigration(pathOf(home), () => restoreAutoMigration(home))).toEqual({
      ok: true,
      state: "restored",
    })
    expect(readFileSync(file, "utf8")).toBe(OLD_TOOLS)
    expect(existsSync(autoMigrationMarkerPath(home))).toBe(false)
    expect(await beginWithdrawDshMigration(pathOf(home))).toEqual({ ok: true, state: "withdrawing" })
    expect(await finishWithdrawDshMigration(pathOf(home))).toEqual({ ok: true, state: "restored" })
    expect(stateRecord(home)).toEqual({ closureVersion: 5 })
  })

  test("an unconfirmed restore keeps the marker and the migrating record", async () => {
    const home = await gen5Home()
    await beginManualDshMigration(pathOf(home))
    writeFileSync(autoMigrationMarkerPath(home), "not-json")
    expect(await recoverAutoDshMigration(pathOf(home), () => restoreAutoMigration(home))).toMatchObject({
      ok: false,
      reason: "DSH_HOME_MIGRATION_FAILED",
    })
    expect(existsSync(autoMigrationMarkerPath(home))).toBe(true)
  })

  test("a leftover marker is restored before a new run writes anything", async () => {
    const home = await gen5Home()
    const file = writeTools(home, OLD_TOOLS)
    mkdirSync(join(home, "bk"), { recursive: true })
    writeFileSync(join(home, "bk", "t.yml"), OLD_TOOLS)
    writeFileSync(file, "- id: damaged\n")
    writeFileSync(
      autoMigrationMarkerPath(home),
      JSON.stringify({
        schema: "ellamaka.dsh-auto-migration/v1",
        migrationId: MIGRATION_ID_5_TO_6,
        backupDir: join(home, "bk"),
        entries: [{ path: file, backup: join(home, "bk", "t.yml"), existed: true }],
      }),
    )
    expect(await createAutoMigration5To6(options(home)).run()).toEqual({ ok: true })
    expect(readFileSync(file, "utf8")).toContain("tool-registry-native")
    expect(readFileSync(file, "utf8")).toContain("id: tool-bash")
  })

  test("inspect is read-only and reports the plan", async () => {
    const home = await gen5Home()
    writeTools(home, OLD_TOOLS)
    const before = readFileSync(resolveDshLayout(home).homeStateFile, "utf8")
    const report = await inspectMigration5To6(home)
    expect(report.homeState).toEqual({ kind: "managed", closureVersion: 5 })
    expect(report.tools).toEqual({ status: "migrate", rows: 1 })
    expect(report.autoMigrationMarkerPresent).toBe(false)
    expect(readFileSync(resolveDshLayout(home).homeStateFile, "utf8")).toBe(before)
  })
})
