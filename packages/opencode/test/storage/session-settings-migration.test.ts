import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { drizzle } from "drizzle-orm/bun-sqlite"
import { migrate } from "drizzle-orm/bun-sqlite/migrator"
import { readFileSync, readdirSync } from "fs"
import path from "path"
import { SessionTable } from "../../src/session/session.sql"
import { fromRow } from "../../src/session/session"

test("migrates an existing session without settings", () => {
  const sqlite = new Database(":memory:")
  try {
    const db = drizzle({ client: sqlite })
    const dir = path.join(import.meta.dirname, "../../migration")
    const entries = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => ({
        name: entry.name,
        timestamp: Number(entry.name.split("_")[0]),
        sql: readFileSync(path.join(dir, entry.name, "migration.sql"), "utf-8"),
      }))
      .sort((a, b) => a.timestamp - b.timestamp)
    const index = entries.findIndex((entry) => entry.name === "20261129050933_session-settings")
    expect(index).toBeGreaterThan(0)
    migrate(db, entries.slice(0, index))
    sqlite.run("INSERT INTO project (id, worktree, time_created, time_updated, sandboxes) VALUES (?, ?, ?, ?, ?)", [
      "project_1",
      "/tmp/project",
      1,
      1,
      "[]",
    ])
    sqlite.run(
      "INSERT INTO session (id, project_id, slug, directory, title, version, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ["session_1", "project_1", "slug", "/tmp/project", "title", "1", 1, 1],
    )
    migrate(db, entries.slice(index))
    const row = db.select().from(SessionTable).get()
    expect(row).toBeDefined()
    expect(fromRow(row!).settings).toBeUndefined()
  } finally {
    sqlite.close()
  }
})
