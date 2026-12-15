import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { runSqliteWorker } from "../src/runtime/migrations/sqlite-5-to-6"

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const dshPackage = require.resolve("@deepseek-ai/dsh/package.json")
const sqlitePackage = dirname(require.resolve("@deepseek-ai/dsh-session-persistence-sqlite/package.json"))

/** Create a real schema-1 database from the official historical schema (`resources/sql/schema/v1.sql`). */
function createV1Database(file: string): void {
  const sql = readFileSync(join(sqlitePackage, "resources", "sql", "schema", "v1.sql"), "utf8")
  execFileSync(
    "node",
    [
      "--input-type=module",
      "-e",
      "import { DatabaseSync } from 'node:sqlite'; const db = new DatabaseSync(process.argv[1]); db.exec(process.argv[2]); db.close()",
      file,
      sql,
    ],
    { stdio: "pipe" },
  )
}

describe("SQLite Session store 1 -> 3 migration worker (real official provider)", () => {
  test("upgrades a real schema-1 database to schema 3 and verifies it", async () => {
    const root = mkdtempSync(join(tmpdir(), "dsh-sqlite-mig-"))
    dirs.push(root)
    mkdirSync(join(root, ".segments"), { recursive: true })
    const database = join(root, ".segments", "sessions.sqlite")
    createV1Database(database)

    const report = await runSqliteWorker({
      nodeExecutable: "node",
      installAnchor: dshPackage,
      root,
      usesElectronNode: false,
    })
    expect(report).toMatchObject({ ok: true, userVersion: 3 })
    expect(existsSync(database)).toBe(true)
  }, 60_000)

  test("a database that is not SQLite fails verification and is reported, never replaced", async () => {
    const root = mkdtempSync(join(tmpdir(), "dsh-sqlite-mig-"))
    dirs.push(root)
    mkdirSync(join(root, ".segments"), { recursive: true })
    const database = join(root, ".segments", "sessions.sqlite")
    execFileSync("node", [
      "-e",
      `require("node:fs").writeFileSync(process.argv[1], "not a database".repeat(200))`,
      database,
    ])

    const report = await runSqliteWorker({
      nodeExecutable: "node",
      installAnchor: dshPackage,
      root,
      usesElectronNode: false,
    })
    expect(report.ok).toBe(false)
    expect(readFileSync(database, "utf8").startsWith("not a database")).toBe(true)
  }, 60_000)
})
