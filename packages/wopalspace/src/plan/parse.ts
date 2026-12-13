export type PlanErrorCode =
  | "PLAN_SCOPE_INVALID"
  | "PLAN_LEGACY_FORMAT_UNSUPPORTED"
  | "PLAN_FORMAT_UNSUPPORTED"
  | "PLAN_PATH_ESCAPE"
  | "PLAN_NOT_FOUND"
  | "PLAN_AMBIGUOUS"
  | "PLAN_FORMAT_INVALID"
export class PlanError extends Error {
  constructor(
    readonly code: PlanErrorCode,
    message: string,
  ) {
    super(message)
    this.name = "PlanError"
  }
}
export type PlanTask = { id: string; title: string; completed: boolean }
export type ParsedPlan = {
  title: string
  projectId: string
  source: string
  designSource?: string
  tasks: PlanTask[]
  taskSummary: { total: number; completed: number }
}
const fail = (message: string): never => {
  throw new PlanError("PLAN_FORMAT_INVALID", message)
}
export function parsePlan(document: string, projectId: string): ParsedPlan {
  const lines = document.split(/\r?\n/)
  let title: string | undefined,
    header = false,
    afterHeader = false,
    fence: { char: string; size: number } | undefined
  const metadata = new Map<string, string>(),
    tasks: PlanTask[] = [],
    ids = new Set<string>()
  let current: PlanTask | undefined,
    doneSeen = false,
    duplicate = false,
    taskError = false
  const keys = new Set(["Format", "Project ID", "Source", "Design Source"])
  for (const line of lines) {
    const opening = line.match(/^\s{0,3}(`{3,}|~{3,})/)
    if (fence) {
      if (opening && opening[1][0] === fence.char && opening[1].length >= fence.size && line.trim() === opening[1])
        fence = undefined
      continue
    }
    if (opening) {
      fence = { char: opening[1][0], size: opening[1].length }
      continue
    }
    if (!title) {
      const match = line.match(/^#\s+(.+?)\s*$/)
      if (match) {
        title = match[1]
        header = true
      }
      continue
    }
    if (header && /^##\s/.test(line)) {
      header = false
      afterHeader = true
    }
    if (header) {
      const meta = line.match(/^- \*\*([^*]+)\*\*:\s*(.*?)\s*$/)
      if (meta && keys.has(meta[1])) {
        if (metadata.has(meta[1])) duplicate = true
        metadata.set(meta[1], meta[2])
      }
      continue
    }
    if (!afterHeader) continue
    const task = line.match(/^### Task ([A-Za-z0-9][A-Za-z0-9_-]*):\s+(.+?)\s*$/)
    if (task) {
      if (ids.has(task[1])) taskError = true
      ids.add(task[1])
      current = { id: task[1], title: task[2], completed: false }
      tasks.push(current)
      doneSeen = false
      continue
    }
    if (/^#{1,3}\s/.test(line)) {
      current = undefined
      continue
    }
    const done = line.match(/^- \[([ xX])\] Done$/)
    if (current && done) {
      if (doneSeen) taskError = true
      current.completed = done[1].toLowerCase() === "x"
      doneSeen = true
    }
  }
  if (!title || !title.trim()) throw new PlanError("PLAN_FORMAT_INVALID", "Plan title missing")
  const format = metadata.get("Format")
  if (format === undefined) throw new PlanError("PLAN_LEGACY_FORMAT_UNSUPPORTED", "Legacy plan format is unsupported")
  if (duplicate) fail("Duplicate plan metadata")
  if (format !== "wopal-plan/v1") throw new PlanError("PLAN_FORMAT_UNSUPPORTED", "Unsupported plan format")
  if (taskError) fail("Duplicate task identity or completion marker")
  const source = metadata.get("Source")
  const proposalPrefix = `proposal:${projectId}:`
  const validProposal =
    source?.startsWith(proposalPrefix) &&
    /^\d{4}-\d{2}-\d{2}-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(source.slice(proposalPrefix.length))
  const validIssue = projectId !== ".wopal" && /^issue:[^/\s]+\/[^/\s]+\/[^/#\s]+#[1-9][0-9]*$/.test(source ?? "")
  if (metadata.get("Project ID") !== projectId || !source || (!validProposal && !validIssue))
    throw new PlanError("PLAN_FORMAT_INVALID", "Invalid plan identity or source")
  const designSource = metadata.get("Design Source")
  return {
    title,
    projectId,
    source,
    ...(designSource !== undefined ? { designSource } : {}),
    tasks,
    taskSummary: { total: tasks.length, completed: tasks.filter((task) => task.completed).length },
  }
}
