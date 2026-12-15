/**
 * Ellamaka-owned Tools patch conversion for the DSH 0.2.2-rc.3 -> 0.3.0-rc.1 upgrade.
 *
 * Only the one documented rename is converted:
 *   `tool-executor-native` / `@deepseek-ai/dsh-tool-executor-native`
 *     -> `tool-registry-native` / `@deepseek-ai/dsh-tool-registry-native`
 *
 * User settings (`disabled`, `config`, comments, `!!js` expressions) are kept
 * byte-for-byte by editing the YAML document in place. Unknown or conflicting
 * rows are never overwritten: the plan reports `manual-required`.
 */
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { randomUUID } from "node:crypto"
import { isMap, parseDocument, visit } from "yaml"
import { patchFiles } from "./sqlite-5-to-6.js"

export const OLD_TOOL_REGISTRY_ID = "tool-executor-native"
export const OLD_TOOL_REGISTRY_PACKAGE = "@deepseek-ai/dsh-tool-executor-native"
export const NEW_TOOL_REGISTRY_ID = "tool-registry-native"
export const NEW_TOOL_REGISTRY_PACKAGE = "@deepseek-ai/dsh-tool-registry-native"

export type ToolsMigrationPlan =
  | { status: "absent" }
  | { status: "noop" }
  | { status: "migrate"; file: string; rows: number; next: string }
  | { status: "manual-required"; file: string; reason: string }

export function toolsPatchFile(wopalHome: string): string {
  return join(wopalHome, "dsh", "home", "profiles", "ellamaka-tools", "cordis.patch.yml")
}

function scalar(map: unknown, key: string): string | undefined {
  if (!isMap(map)) return undefined
  const value = map.get(key)
  return typeof value === "string" ? value : undefined
}

/** Pure analysis of a patch file; never writes. */
export function planToolsMigration(file: string): ToolsMigrationPlan {
  if (!existsSync(file)) return { status: "absent" }
  let text: string
  try {
    text = readFileSync(file, "utf8")
  } catch (error) {
    return { status: "manual-required", file, reason: `cannot read patch file: ${String(error)}` }
  }
  const document = parseDocument(text)
  if (document.errors.length > 0) {
    return { status: "manual-required", file, reason: "patch file does not parse as YAML" }
  }

  let rows = 0
  let conflict: string | undefined
  let hasNew = false
  visit(document, {
    Map(_key, node) {
      const id = scalar(node, "id")
      const name = scalar(node, "name")
      const oldId = id === OLD_TOOL_REGISTRY_ID
      const oldName = name === OLD_TOOL_REGISTRY_PACKAGE
      if (id === NEW_TOOL_REGISTRY_ID || name === NEW_TOOL_REGISTRY_PACKAGE) hasNew = true
      if (!oldId && !oldName) return
      if (oldId && name !== undefined && !oldName) {
        conflict = `row "${OLD_TOOL_REGISTRY_ID}" uses custom package ${JSON.stringify(name)}`
        return
      }
      if (oldName && id !== undefined && !oldId) {
        conflict = `package ${OLD_TOOL_REGISTRY_PACKAGE} is mounted under custom id ${JSON.stringify(id)}`
        return
      }
      rows += 1
      if (oldId) node.set("id", NEW_TOOL_REGISTRY_ID)
      if (oldName) node.set("name", NEW_TOOL_REGISTRY_PACKAGE)
    },
  })

  if (conflict) return { status: "manual-required", file, reason: conflict }
  if (rows === 0) return { status: "noop" }
  if (hasNew) {
    return {
      status: "manual-required",
      file,
      reason: `both ${OLD_TOOL_REGISTRY_ID} and ${NEW_TOOL_REGISTRY_ID} rows exist`,
    }
  }
  return { status: "migrate", file, rows, next: document.toString() }
}

/**
 * The renamed Tools row may also sit in a user-customised Web (or other profile)
 * patch. Those are never converted automatically; report them so the upgrade
 * stays protected and follows the manual guide.
 */
export function findLegacyToolRowOutsideTools(wopalHome: string): { file: string } | undefined {
  const toolsFile = toolsPatchFile(wopalHome)
  for (const file of patchFiles(wopalHome)) {
    if (file === toolsFile) continue
    let found = false
    try {
      const document = parseDocument(readFileSync(file, "utf8"))
      visit(document, {
        Map(_key, node) {
          if (scalar(node, "id") === OLD_TOOL_REGISTRY_ID || scalar(node, "name") === OLD_TOOL_REGISTRY_PACKAGE) {
            found = true
          }
        },
      })
    } catch {
      // Unreadable patches are reported by the SQLite discovery step.
    }
    if (found) return { file }
  }
  return undefined
}

function writeAtomic(file: string, content: string): void {
  const temp = `${file}.tmp-${process.pid}-${randomUUID()}`
  try {
    writeFileSync(temp, content)
    renameSync(temp, file)
  } finally {
    rmSync(temp, { force: true })
  }
}

/** Apply a `migrate` plan. The caller backs the file up first. Verifies the written result. */
export function applyToolsMigration(plan: Extract<ToolsMigrationPlan, { status: "migrate" }>): void {
  mkdirParentGuard(plan.file)
  writeAtomic(plan.file, plan.next)
  const after = planToolsMigration(plan.file)
  if (after.status !== "noop") {
    throw new Error(`tools patch conversion verification failed (${after.status})`)
  }
}

function mkdirParentGuard(file: string): void {
  if (!existsSync(dirname(file))) throw new Error(`profile directory is missing: ${dirname(file)}`)
}
