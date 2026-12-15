/**
 * Read-only diagnosis for the 5 -> 6 upgrade. Never writes, never takes a lock,
 * never loads plugins: safe to run before, during and after a migration.
 */
import { existsSync, readdirSync } from "node:fs"
import { join } from "node:path"
import {
  MIGRATION_ID_5_TO_6,
  autoMigrationMarkerPath,
  readActiveInstallation,
  readDshHomeState,
} from "../home-guard.js"
import { resolveDshLayout } from "../status.js"
import { findLegacyToolRowOutsideTools, planToolsMigration, toolsPatchFile } from "./tools-5-to-6.js"
import { discoverSqliteTargets } from "./sqlite-5-to-6.js"

export interface MigrationInspection {
  readonly migrationId: string
  readonly homeState: ReturnType<typeof stateSummary>
  readonly autoMigrationMarkerPresent: boolean
  readonly activeDshVersion?: string
  readonly tools: { readonly status: string; readonly reason?: string; readonly rows?: number }
  readonly sqlite: { readonly status: string; readonly reason?: string; readonly databases?: string[] }
  readonly legacyFingerprintClosures: string[]
}

function stateSummary(state: Awaited<ReturnType<typeof readDshHomeState>>) {
  switch (state.kind) {
    case "managed":
    case "state-only":
      return { kind: state.kind, closureVersion: state.closureVersion }
    case "migrating":
      return {
        kind: state.kind,
        fromGeneration: state.fromGeneration,
        toGeneration: state.toGeneration,
        migrationId: state.migrationId,
        phase: state.phase,
      }
    default:
      return { kind: state.kind }
  }
}

export async function inspectMigration5To6(wopalHome: string): Promise<MigrationInspection> {
  const layout = resolveDshLayout(wopalHome)
  const tools = planToolsMigration(toolsPatchFile(wopalHome))
  const legacyRow = findLegacyToolRowOutsideTools(wopalHome)
  const sqlite = discoverSqliteTargets(wopalHome)
  const legacy = existsSync(layout.closuresDir)
    ? readdirSync(layout.closuresDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && /^[0-9a-f]{12}$/.test(entry.name))
        .map((entry) => join(layout.closuresDir, entry.name))
    : []
  const active = readActiveInstallation(wopalHome)
  return {
    migrationId: MIGRATION_ID_5_TO_6,
    homeState: stateSummary(await readDshHomeState(wopalHome)),
    autoMigrationMarkerPresent: existsSync(autoMigrationMarkerPath(wopalHome)),
    ...(active ? { activeDshVersion: active.dshVersion } : {}),
    tools: legacyRow
      ? { status: "manual-required", reason: `${legacyRow.file} still uses the retired tool-executor-native row` }
      : tools.status === "manual-required"
        ? { status: tools.status, reason: tools.reason }
        : tools.status === "migrate"
          ? { status: tools.status, rows: tools.rows }
          : { status: tools.status },
    sqlite:
      sqlite.status === "manual-required"
        ? { status: sqlite.status, reason: sqlite.reason }
        : { status: sqlite.targets.length > 0 ? "migrate" : "none", databases: sqlite.targets.map((t) => t.database) },
    legacyFingerprintClosures: legacy,
  }
}
