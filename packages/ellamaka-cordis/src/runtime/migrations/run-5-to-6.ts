/**
 * Product-owned automatic steps of the 5 -> 6 Home upgrade (Tools patch
 * conversion + optional SQLite Session schema upgrade).
 *
 * Contract:
 * - Nothing incompatible is written before a complete backup exists and the
 *   rollback marker `state/auto-migration-active.json` is durable.
 * - Any failure restores every automatic write; only a verified restore lets the
 *   caller report `restored: true`.
 * - The marker is removed only after a verified restore or after the Home guard
 *   committed the target generation, so an interrupted run keeps the Home
 *   protected until `recover-auto` / next start.
 */
import { randomUUID } from "node:crypto"
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"
import { MIGRATION_ID_5_TO_6, autoMigrationMarkerPath, type DshAutoMigration } from "../home-guard.js"
import { resolveDshLayout } from "../status.js"
import {
  OLD_TOOL_REGISTRY_ID,
  applyToolsMigration,
  findLegacyToolRowOutsideTools,
  planToolsMigration,
  toolsPatchFile,
  type ToolsMigrationPlan,
} from "./tools-5-to-6.js"
import {
  backupSqliteFiles,
  discoverSqliteTargets,
  restoreEntries,
  runSqliteWorker,
  type RestoreEntry,
  type RunSqliteWorker,
  type SqliteTarget,
} from "./sqlite-5-to-6.js"

const MARKER_SCHEMA = "ellamaka.dsh-auto-migration/v1"

interface AutoMigrationMarker {
  readonly schema: typeof MARKER_SCHEMA
  readonly migrationId: string
  readonly backupDir: string
  readonly entries: readonly RestoreEntry[]
}

export interface AutoMigration5To6Options {
  readonly wopalHome: string
  readonly installAnchor: string
  readonly nodeExecutable: string
  readonly usesElectronNode: boolean
  /** Test seam for the SQLite worker. */
  readonly runSqliteWorker?: RunSqliteWorker
  /** Test seam: fail after the Tools conversion to exercise rollback. */
  readonly afterToolsApplied?: () => void
}

function writeAtomic(file: string, content: string): void {
  mkdirSync(join(file, ".."), { recursive: true })
  const temp = `${file}.tmp-${process.pid}-${randomUUID()}`
  try {
    writeFileSync(temp, content)
    renameSync(temp, file)
  } finally {
    rmSync(temp, { force: true })
  }
}

function readMarker(wopalHome: string): AutoMigrationMarker | undefined {
  const file = autoMigrationMarkerPath(wopalHome)
  if (!existsSync(file)) return undefined
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<AutoMigrationMarker>
    if (parsed.schema !== MARKER_SCHEMA || !Array.isArray(parsed.entries) || typeof parsed.backupDir !== "string") {
      return undefined
    }
    return parsed as AutoMigrationMarker
  } catch {
    return undefined
  }
}

/**
 * Restore every automatic write recorded by the marker. Returns true only when
 * the restore is confirmed; an unreadable marker is treated as unconfirmed.
 */
export async function restoreAutoMigration(wopalHome: string): Promise<boolean> {
  const file = autoMigrationMarkerPath(wopalHome)
  if (!existsSync(file)) return true
  const marker = readMarker(wopalHome)
  if (!marker) return false
  return restoreEntries(marker.entries)
}

/** Build the product automatic migration for the confirmed 5 -> 6 path. */
export function createAutoMigration5To6(options: AutoMigration5To6Options): DshAutoMigration {
  return {
    fromGeneration: 5,
    toGeneration: 6,
    migrationId: MIGRATION_ID_5_TO_6,
    run: () => runAutoMigration5To6(options),
  }
}

async function runAutoMigration5To6(
  options: AutoMigration5To6Options,
): Promise<{ ok: true } | { ok: false; restored: boolean; message?: string }> {
  const { wopalHome } = options
  const markerFile = autoMigrationMarkerPath(wopalHome)

  // A marker left by an interrupted run must be undone before anything new is written.
  if (existsSync(markerFile)) {
    if (!(await restoreAutoMigration(wopalHome))) {
      return { ok: false, restored: false, message: "previous automatic migration could not be restored" }
    }
    rmSync(markerFile, { force: true })
  }

  const toolsFile = toolsPatchFile(wopalHome)
  const toolsPlan: ToolsMigrationPlan = planToolsMigration(toolsFile)
  if (toolsPlan.status === "manual-required") {
    return { ok: false, restored: true, message: `Tools patch needs manual migration: ${toolsPlan.reason}` }
  }
  const legacyRow = findLegacyToolRowOutsideTools(wopalHome)
  if (legacyRow) {
    return {
      ok: false,
      restored: true,
      message: `${legacyRow.file} still uses the retired ${OLD_TOOL_REGISTRY_ID} row; migrate it manually`,
    }
  }
  const discovery = discoverSqliteTargets(wopalHome)
  if (discovery.status === "manual-required") {
    return { ok: false, restored: true, message: `SQLite Session store needs manual migration: ${discovery.reason}` }
  }
  const sqliteTargets: SqliteTarget[] = discovery.targets
  if (toolsPlan.status !== "migrate" && sqliteTargets.length === 0) return { ok: true }

  const layout = resolveDshLayout(wopalHome)
  const stamp = new Date().toISOString().replace(/[:.]/g, "-")
  const backupDir = join(layout.backupsDir, `${stamp}-${process.pid}-migration-${MIGRATION_ID_5_TO_6}`)
  const entries: RestoreEntry[] = []
  try {
    mkdirSync(backupDir, { recursive: true })
    if (toolsPlan.status === "migrate") {
      const backup = join(backupDir, `tools-${basename(toolsFile)}`)
      copyFileSync(toolsFile, backup)
      entries.push({ path: toolsFile, backup, existed: true })
    }
    sqliteTargets.forEach((target, index) => entries.push(...backupSqliteFiles(target, backupDir, index)))
    // The marker is durable BEFORE the first incompatible write.
    const marker: AutoMigrationMarker = { schema: MARKER_SCHEMA, migrationId: MIGRATION_ID_5_TO_6, backupDir, entries }
    writeAtomic(markerFile, `${JSON.stringify(marker)}\n`)
  } catch (error) {
    // Nothing incompatible was written yet; drop the partial backup.
    rmSync(markerFile, { force: true })
    return { ok: false, restored: true, message: `backup failed: ${String(error)}` }
  }

  try {
    if (toolsPlan.status === "migrate") {
      applyToolsMigration(toolsPlan)
      options.afterToolsApplied?.()
    }
    const worker = options.runSqliteWorker ?? runSqliteWorker
    for (const target of sqliteTargets) {
      const report = await worker({
        nodeExecutable: options.nodeExecutable,
        installAnchor: options.installAnchor,
        root: target.root,
        usesElectronNode: options.usesElectronNode,
      })
      if (!report.ok) throw new Error(`SQLite migration failed for ${target.database}: ${report.error ?? "unknown"}`)
    }
  } catch (error) {
    const restored = restoreEntries(entries)
    if (restored) rmSync(markerFile, { force: true })
    return { ok: false, restored, message: error instanceof Error ? error.message : String(error) }
  }

  // All required steps and verification passed; the backup stays for the user.
  // The marker is kept: the Home guard removes it only after the target generation is committed.
  return { ok: true }
}
