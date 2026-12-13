import { lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs"
import { isAbsolute, join, relative } from "node:path"
import { listSpaceProjectIdentities } from "../space"
import { parsePlan, PlanError, type ParsedPlan } from "./parse"

type Failure = { scope: "project" | "document"; target: string; error: { code: string; message: string } }
type PlanSummary = Omit<ParsedPlan, "tasks"> & { planName: string; path: string }
type Entry = { summary: PlanSummary; document: string; tasks: ParsedPlan["tasks"] }
const planNamePattern = /^[a-z0-9][a-z0-9._-]*$/
const missing = (error: unknown): boolean =>
  typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT"
function contained(root: string, path: string): boolean {
  const rel = relative(root, path)
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith("../")
}
export function createPlanQuery(options: { root: string }) {
  const root = realpathSync(options.root)
  function projects(projectId?: string): string[] {
    const registered = [...listSpaceProjectIdentities(root).map((item) => item.id), ".wopal"]
    if (projectId && !registered.includes(projectId)) throw new PlanError("PLAN_SCOPE_INVALID", "Unknown project")
    return projectId ? [projectId] : registered
  }
  function collect(projectId?: string) {
    const entries: Entry[] = [],
      failures: Failure[] = []
    const identities = new Map<string, number>()
    for (const id of projects(projectId)) {
      const base = join(root, ".wopal-space/plans")
      const dir = join(base, id === ".wopal" ? id : id.slice("projects/".length))
      for (const path of [dir, join(dir, "done")]) {
        let names: string[]
        try {
          const baseReal = realpathSync(base)
          const dirReal = realpathSync(dir)
          const pathReal = realpathSync(path)
          if (!contained(root, baseReal) || !contained(baseReal, dirReal) || !contained(dirReal, pathReal))
            throw new PlanError("PLAN_PATH_ESCAPE", "Plan directory escapes its scope")
          names = readdirSync(path)
            .filter((name) => name.endsWith(".md"))
            .sort()
        } catch (error) {
          if (missing(error)) continue
          const e =
            error instanceof PlanError ? error : new PlanError("PLAN_FORMAT_INVALID", "Unable to read plan directory")
          if (projectId) throw e
          failures.push({ scope: "project", target: id, error: { code: e.code, message: e.message } })
          continue
        }
        for (const name of names) {
          const file = join(path, name),
            planName = name.slice(0, -3)
          try {
            if (!planNamePattern.test(planName)) throw new PlanError("PLAN_SCOPE_INVALID", "Invalid plan name")
            lstatSync(file)
            if (!contained(realpathSync(path), realpathSync(file)))
              throw new PlanError("PLAN_PATH_ESCAPE", "Plan document escapes its scope")
            const key = `${id}\0${planName}`
            identities.set(key, (identities.get(key) ?? 0) + 1)
            const document = readFileSync(file, "utf8"),
              parsed = parsePlan(document, id)
            const { tasks, ...data } = parsed
            entries.push({
              summary: { ...data, planName, path: relative(root, file).split(/[\\/]/).join("/") },
              document,
              tasks,
            })
          } catch (error) {
            const e =
              error instanceof PlanError ? error : new PlanError("PLAN_FORMAT_INVALID", "Unable to read plan document")
            if (e.code === "PLAN_LEGACY_FORMAT_UNSUPPORTED") {
              const key = `${id}\0${planName}`
              const count = identities.get(key) ?? 0
              if (count <= 1) identities.delete(key)
              else identities.set(key, count - 1)
              continue
            }
            failures.push({
              scope: "document",
              target: relative(root, file),
              error: { code: e.code, message: e.message },
            })
          }
        }
      }
    }
    const grouped = new Map<string, Entry[]>()
    for (const entry of entries) {
      const key = `${entry.summary.projectId}\0${entry.summary.planName}`
      grouped.set(key, [...(grouped.get(key) ?? []), entry])
    }
    const unique: Entry[] = []
    for (const [key, group] of grouped) {
      if (group.length === 1 && identities.get(key) === 1) unique.push(group[0])
      else
        failures.push({
          scope: "document",
          target: key.replace("\0", ":"),
          error: { code: "PLAN_AMBIGUOUS", message: "Duplicate plan identity" },
        })
    }
    unique.sort(
      (a, b) =>
        a.summary.projectId.localeCompare(b.summary.projectId) || a.summary.planName.localeCompare(b.summary.planName),
    )
    return { unique, failures }
  }
  return {
    list(input: { projectId?: string; planName?: string; source?: string; offset?: number; limit?: number }) {
      const offset = input.offset ?? 0,
        limit = input.limit ?? 50
      if (
        !Number.isInteger(offset) ||
        offset < 0 ||
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 100 ||
        (input.planName && !planNamePattern.test(input.planName))
      )
        throw new PlanError("PLAN_SCOPE_INVALID", "Invalid plan filter")
      const { unique, failures } = collect(input.projectId)
      const filtered = unique.filter(
        ({ summary }) =>
          (!input.planName || summary.planName === input.planName) &&
          (!input.source || summary.source === input.source),
      )
      return {
        items: filtered.slice(offset, offset + limit).map((item) => item.summary),
        total: filtered.length,
        offset,
        limit,
        hasMore: offset + limit < filtered.length,
        failures,
      }
    },
    view(input: { projectId: string; planName: string }) {
      if (!planNamePattern.test(input.planName)) throw new PlanError("PLAN_SCOPE_INVALID", "Invalid plan name")
      projects(input.projectId)
      const base = join(root, ".wopal-space/plans")
      const dir = join(base, input.projectId === ".wopal" ? ".wopal" : input.projectId.slice("projects/".length))
      const paths = [join(dir, `${input.planName}.md`), join(dir, "done", `${input.planName}.md`)]
      const existing = paths.filter((path) => {
        try {
          lstatSync(path)
          return true
        } catch (error) {
          if (missing(error)) return false
          throw error
        }
      })
      if (existing.length === 0) throw new PlanError("PLAN_NOT_FOUND", "Plan not found")
      if (existing.length > 1) throw new PlanError("PLAN_AMBIGUOUS", "Duplicate plan identity")
      const path = existing[0]!
      let real: string
      try {
        real = realpathSync(path)
      } catch {
        throw new PlanError("PLAN_PATH_ESCAPE", "Plan path is inaccessible")
      }
      const baseReal = realpathSync(base),
        dirReal = realpathSync(dir)
      if (!contained(root, baseReal) || !contained(baseReal, dirReal) || !contained(dirReal, real))
        throw new PlanError("PLAN_PATH_ESCAPE", "Plan document escapes its scope")
      const document = readFileSync(path, "utf8"),
        { tasks, ...summary } = parsePlan(document, input.projectId)
      return {
        ...summary,
        planName: input.planName,
        path: relative(root, path).split(/[\\/]/).join("/"),
        document,
        tasks,
      }
    },
  }
}
