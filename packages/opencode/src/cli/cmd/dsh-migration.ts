import { Effect } from "effect"
import { Global } from "@wopal/ellamaka-core/global"
import {
  DEFAULT_DSH_RUNTIME_MANIFEST,
  DSH_CLOSURE_VERSION,
  MIGRATION_ID_5_TO_6,
  beginManualDshMigration,
  beginWithdrawDshMigration,
  completeManualDshMigration,
  dshVersionForManifest,
  finishWithdrawDshMigration,
  inspectMigration5To6,
  recoverAutoDshMigration,
  restoreAutoMigration,
  type DshMigrationPath,
  type DshMigrationTransitionResult,
} from "@wopal/ellamaka-cordis/runtime"
import { getDshMigrationGuide } from "@/workbench/dsh-release-notice"
import { effectCmd, fail } from "../effect-cmd"

/**
 * `ellamaka dsh migration <action>` — single-shot, short-lock operations for the
 * DSH Home generation upgrade guide. Each action takes `home.lock` for one
 * critical section, re-checks the recorded path/phase, switches the record
 * atomically and exits; the lock is never held across human backup/edit steps.
 * `guide` and `inspect` are strictly read-only and never take a lock.
 * It never starts the engine and never loads DSH plugins.
 */
const ACTIONS = [
  "guide",
  "inspect",
  "begin-manual",
  "complete-manual",
  "recover-auto",
  "begin-withdraw",
  "finish-withdraw",
] as const
type Action = (typeof ACTIONS)[number]

function isAction(value: unknown): value is Action {
  return typeof value === "string" && (ACTIONS as readonly string[]).includes(value)
}

async function transition(
  action: Exclude<Action, "guide" | "inspect">,
  path: DshMigrationPath,
): Promise<DshMigrationTransitionResult> {
  switch (action) {
    case "begin-manual":
      return beginManualDshMigration(path)
    case "complete-manual":
      return completeManualDshMigration(path)
    case "recover-auto":
      return recoverAutoDshMigration(path, () => restoreAutoMigration(path.wopalHome))
    case "begin-withdraw":
      return beginWithdrawDshMigration(path)
    case "finish-withdraw":
      return finishWithdrawDshMigration(path)
  }
}

export const DshMigrationCommand = effectCmd({
  command: "migration <action>",
  describe: "inspect or switch the DSH Home upgrade state (used by the official upgrade guide)",
  instance: false,
  light: true,
  builder: (yargs) =>
    yargs
      .positional("action", {
        type: "string",
        choices: [...ACTIONS],
        describe: "guide | inspect | begin-manual | complete-manual | recover-auto | begin-withdraw | finish-withdraw",
      })
      .option("from", { type: "number", default: 5, describe: "source Home generation" })
      .option("to", { type: "number", default: 6, describe: "target Home generation" })
      .option("migration-id", { type: "string", default: MIGRATION_ID_5_TO_6, describe: "migration path id from the guide" })
      .option("json", { type: "boolean", default: false, describe: "machine-readable output" }),
  handler: Effect.fn("Cli.dshMigration")(function* (args) {
    const action: unknown = args.action
    if (!isAction(action)) return yield* fail(`error: unknown migration action ${String(action)}`)
    const wopalHome = Global.Path.wopalHome
    const json = args.json === true

    if (action === "guide") {
      const content = getDshMigrationGuide()
      if (json) {
        process.stdout.write(
          `${JSON.stringify({
            migrationId: MIGRATION_ID_5_TO_6,
            dshVersion: dshVersionForManifest(DEFAULT_DSH_RUNTIME_MANIFEST),
            homeGeneration: DSH_CLOSURE_VERSION,
            content,
          })}\n`,
        )
      } else {
        process.stdout.write(content)
      }
      return undefined
    }

    if (action === "inspect") {
      const report = yield* Effect.promise(() => inspectMigration5To6(wopalHome))
      process.stdout.write(json ? `${JSON.stringify(report)}\n` : `${JSON.stringify(report, null, 2)}\n`)
      return undefined
    }

    const path: DshMigrationPath = {
      wopalHome,
      fromGeneration: Number(args.from),
      toGeneration: Number(args.to),
      migrationId: String(args["migration-id"]),
    }
    if (path.fromGeneration !== 5 || path.toGeneration !== 6 || path.migrationId !== MIGRATION_ID_5_TO_6) {
      return yield* fail(
        `error: unsupported migration path (only 5 -> 6, ${MIGRATION_ID_5_TO_6}); no record or user file was changed`,
      )
    }
    const result = yield* Effect.promise(() => transition(action, path))
    if (!result.ok) {
      const detail = result.detail ? `: ${result.detail}` : ""
      if (json) process.stdout.write(`${JSON.stringify(result)}\n`)
      return yield* fail(`error: ${action} refused (${result.reason}${detail}); no record or user file was changed`)
    }
    process.stdout.write(json ? `${JSON.stringify(result)}\n` : `${action}: ok (${result.state})\n`)
    return undefined
  }),
})
