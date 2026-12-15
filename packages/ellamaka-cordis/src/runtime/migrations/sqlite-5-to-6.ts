/**
 * Optional SQLite Session store schema 1 -> 3 migration for DSH 0.3.0-rc.1.
 *
 * Only a database that the user actually configured is touched (the default
 * JSONL Home is skipped). The upgrade itself is performed by the official
 * `@deepseek-ai/dsh-session-persistence-sqlite` provider `start()` inside a
 * dedicated Node child (`recovery: "report"` so a damaged database is never
 * replaced by an empty one); Ellamaka only verifies the result.
 */
import { execFile } from "node:child_process"
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { join } from "node:path"
import { promisify } from "node:util"
import { isMap, isSeq, parseDocument, visit } from "yaml"

const execFileAsync = promisify(execFile)

export const SQLITE_PERSISTENCE_PACKAGE = "@deepseek-ai/dsh-session-persistence-sqlite"
const SQLITE_FILES = ["sessions.sqlite", "sessions.sqlite-wal", "sessions.sqlite-shm"] as const

export interface SqliteTarget {
  readonly root: string
  readonly database: string
  readonly source: string
}

export type SqliteDiscovery = { status: "ok"; targets: SqliteTarget[] } | { status: "manual-required"; reason: string }

/** Verification report produced by the dedicated Node worker. */
export interface SqliteWorkerReport {
  readonly ok: boolean
  readonly userVersion?: number
  readonly sessions?: number
  readonly sessionsBefore?: number | null
  readonly error?: string
}

export function patchFiles(wopalHome: string): string[] {
  const home = join(wopalHome, "dsh", "home")
  const files = [join(home, "cordis.patch.yml")]
  const profiles = join(home, "profiles")
  if (existsSync(profiles)) {
    for (const entry of readdirSync(profiles, { withFileTypes: true })) {
      if (entry.isDirectory()) files.push(join(profiles, entry.name, "cordis.patch.yml"))
    }
  }
  return files.filter((file) => existsSync(file))
}

/**
 * Find configured SQLite Session stores from the user patch layers. Dynamic
 * (`!!js`) or relative roots cannot be resolved safely, so they are reported
 * instead of guessed.
 */
export function discoverSqliteTargets(wopalHome: string): SqliteDiscovery {
  const targets: SqliteTarget[] = []
  const defaultRoot = join(wopalHome, "dsh", "home", "sessions")
  for (const file of patchFiles(wopalHome)) {
    let document
    try {
      document = parseDocument(readFileSync(file, "utf8"))
    } catch {
      return { status: "manual-required", reason: `cannot read ${file}` }
    }
    let failure: string | undefined
    visit(document, {
      Map(_key, node) {
        if (node.get("name") !== SQLITE_PERSISTENCE_PACKAGE) return
        // A disabled row is not part of the effective Session store; never upgrade its database.
        if (node.get("disabled") === true) return
        const config = node.get("config", true)
        let root = defaultRoot
        if (isMap(config)) {
          if (config.has("frameEvents")) {
            failure = `${file}: remove the retired \`frameEvents\` option before upgrading`
            return
          }
          const configured = config.get("root", true)
          if (configured !== undefined && configured !== null) {
            const value = isSeq(configured) ? undefined : (configured as { value?: unknown }).value
            if (typeof value !== "string" || !value.startsWith("/")) {
              failure = `${file}: SQLite Session root must be a literal absolute path`
              return
            }
            root = value
          }
        }
        targets.push({ root, database: join(root, ".segments", "sessions.sqlite"), source: file })
      },
    })
    if (failure) return { status: "manual-required", reason: failure }
  }
  const unique = new Map(targets.map((item) => [item.database, item]))
  return { status: "ok", targets: [...unique.values()].filter((item) => existsSync(item.database)) }
}

/** Source of the dedicated Node worker (run via `node --input-type=module -e`). */
export const SQLITE_WORKER_SOURCE = String.raw`
import { createRequire } from "node:module"
import { realpathSync } from "node:fs"
import { pathToFileURL } from "node:url"
import { DatabaseSync } from "node:sqlite"

const [anchor, root] = process.argv.slice(1)
const db = root + "/.segments/sessions.sqlite"
const report = { ok: false }
function readCount(handle, sql) {
  try { return Number(handle.prepare(sql).get().count) } catch { return null }
}
try {
  const before = new DatabaseSync(db, { readOnly: true })
  report.sessionsBefore = readCount(before, "SELECT count(*) AS count FROM sessions") ?? readCount(before, "SELECT count(*) AS count FROM traces")
  before.close()
  const require = createRequire(realpathSync(anchor))
  const load = (name) => import(pathToFileURL(require.resolve(name)).href)
  const { Context } = await load("@deepseek-ai/cordis")
  const plugin = await load("@deepseek-ai/dsh-session-persistence-sqlite")
  const ctx = new Context()
  await ctx.plugin(plugin, { root, recovery: "report", coldAfterDays: 0 })
  try {
    await ctx.sessionPersistence.start()
  } finally {
    await ctx.fiber.dispose()
  }
  const after = new DatabaseSync(db, { readOnly: true })
  report.userVersion = Number(after.prepare("PRAGMA user_version").get().user_version)
  const appId = Number(after.prepare("PRAGMA application_id").get().application_id)
  const tables = new Set(after.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map((row) => row.name))
  const required = ["events", "segment_paths", "segments", "sessions", "cold_segments"]
  report.sessions = readCount(after, "SELECT count(*) AS count FROM sessions")
  const summary = readCount(after, "SELECT count(*) AS count FROM session_summary")
  const anomalies = tables.has("frames_set_aside")
    ? 1
    : readCount(after, "SELECT count(*) AS count FROM events WHERE type = 'storage/unreadable' OR codec = 255")
  after.close()
  const problems = []
  if (appId !== 0x44535043) problems.push("application_id")
  if (report.userVersion !== 3) problems.push("user_version=" + report.userVersion)
  for (const name of required) if (!tables.has(name)) problems.push("missing table " + name)
  if (summary === null) problems.push("session_summary unreadable")
  if (anomalies !== 0) problems.push("storage anomalies=" + anomalies)
  if (report.sessionsBefore !== null && report.sessions < report.sessionsBefore) problems.push("sessions lost")
  report.ok = problems.length === 0
  if (!report.ok) report.error = problems.join("; ")
} catch (error) {
  report.error = error instanceof Error ? error.message : String(error)
}
process.stdout.write("\n@@SQLITE_REPORT@@" + JSON.stringify(report) + "\n")
`

export interface SqliteWorkerInvocation {
  readonly nodeExecutable: string
  readonly installAnchor: string
  readonly root: string
  readonly usesElectronNode: boolean
}

export type RunSqliteWorker = (invocation: SqliteWorkerInvocation) => Promise<SqliteWorkerReport>

/** Default worker runner: managed Node, or Electron's bundled Node with `ELECTRON_RUN_AS_NODE`. */
export const runSqliteWorker: RunSqliteWorker = async (invocation) => {
  try {
    const result = await execFileAsync(
      invocation.nodeExecutable,
      ["--input-type=module", "-e", SQLITE_WORKER_SOURCE, invocation.installAnchor, invocation.root],
      {
        env: { ...process.env, ...(invocation.usesElectronNode ? { ELECTRON_RUN_AS_NODE: "1" } : {}) },
        maxBuffer: 16 * 1024 * 1024,
        timeout: 10 * 60 * 1000,
        windowsHide: true,
      },
    )
    return parseWorkerReport(result.stdout)
  } catch (error) {
    const stdout = (error as { stdout?: unknown }).stdout
    if (typeof stdout === "string") {
      const report = parseWorkerReport(stdout)
      if (report.error) return report
    }
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export function parseWorkerReport(stdout: string): SqliteWorkerReport {
  const marker = stdout.lastIndexOf("@@SQLITE_REPORT@@")
  if (marker < 0) return { ok: false, error: "SQLite worker produced no report" }
  try {
    return JSON.parse(stdout.slice(marker + "@@SQLITE_REPORT@@".length)) as SqliteWorkerReport
  } catch {
    return { ok: false, error: "SQLite worker report is not valid JSON" }
  }
}

/** Copy the database and any WAL/SHM into `backupDir/<index>/`. Returns the restore entries. */
export function backupSqliteFiles(target: SqliteTarget, backupDir: string, index: number): RestoreEntry[] {
  const dir = join(backupDir, `sqlite-${index}`)
  mkdirSync(dir, { recursive: true })
  const segments = join(target.root, ".segments")
  return SQLITE_FILES.map((name) => {
    const path = join(segments, name)
    const backup = join(dir, name)
    if (existsSync(path)) {
      copyFileSync(path, backup)
      return { path, backup, existed: true }
    }
    return { path, backup, existed: false }
  })
}

export interface RestoreEntry {
  readonly path: string
  readonly backup: string
  readonly existed: boolean
}

/** Replace the current files with their backup copies (or remove files that did not exist). */
export function restoreEntries(entries: readonly RestoreEntry[]): boolean {
  try {
    for (const entry of entries) {
      if (entry.existed) copyFileSync(entry.backup, entry.path)
      else rmSync(entry.path, { force: true })
    }
    return true
  } catch {
    return false
  }
}
