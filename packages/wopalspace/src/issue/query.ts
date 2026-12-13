import { join } from "node:path"
import { GithubRequestError } from "../github-request"
import { listSpaceProjectIdentities, type GitRunner } from "../space"
import { parseGitHubRemote, repositoryKey, type RepositoryIdentity } from "./repository"

type IssueCode =
  | "ISSUE_SCOPE_INVALID"
  | "ISSUE_AUTH_REQUIRED"
  | "ISSUE_REPO_NOT_FOUND"
  | "ISSUE_NOT_FOUND"
  | "ISSUE_REPO_AMBIGUOUS"
  | "ISSUE_REMOTE_FAILED"
export class IssueError extends Error {
  constructor(
    readonly code: IssueCode,
    message: string,
  ) {
    super(message)
    this.name = "IssueError"
  }
}
type Failure = { scope: "project" | "repository"; target: string; error: { code: IssueCode; message: string } }
type Target = { repository: RepositoryIdentity; projectIds: string[]; cwd: string }
type Issue = {
  repository: RepositoryIdentity
  projectIds: string[]
  number: number
  title: string
  state: string
  labels: string[]
  updatedAt: string
  url: string
}
type Detail = Issue & { body: string; createdAt: string; closedAt?: string | null }
type Scope = { projectId?: string; repository?: string }
type Cursor = { key: string; index: number; page: number; offset: number }
const invalid = (message: string): never => {
  throw new IssueError("ISSUE_SCOPE_INVALID", message)
}
function requestError(error: unknown): IssueError {
  if (error instanceof IssueError) return error
  if (error instanceof GithubRequestError && error.kind === "auth")
    return new IssueError("ISSUE_AUTH_REQUIRED", "GitHub authentication is unavailable")
  if (error instanceof GithubRequestError && error.kind === "not-found")
    return new IssueError("ISSUE_NOT_FOUND", "GitHub issue was not found")
  if (error instanceof GithubRequestError && error.kind === "rate-limited")
    return new IssueError("ISSUE_REMOTE_FAILED", "GitHub rate limit was exhausted")
  return new IssueError("ISSUE_REMOTE_FAILED", "GitHub request failed")
}
function parseItem(value: unknown, target: Target): Detail | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
  const item = value as Record<string, unknown>
  if (
    "pull_request" in item ||
    !Number.isInteger(item.number) ||
    typeof item.title !== "string" ||
    typeof item.state !== "string" ||
    typeof item.updated_at !== "string" ||
    typeof item.html_url !== "string" ||
    typeof item.created_at !== "string"
  )
    return undefined
  return {
    repository: target.repository,
    projectIds: target.projectIds,
    number: item.number as number,
    title: item.title,
    state: item.state,
    labels: Array.isArray(item.labels)
      ? item.labels.flatMap((label) =>
          label && typeof label === "object" && "name" in label && typeof label.name === "string" ? [label.name] : [],
        )
      : [],
    updatedAt: item.updated_at,
    url: item.html_url,
    body: typeof item.body === "string" ? item.body : "",
    createdAt: item.created_at,
    ...(item.closed_at === null || typeof item.closed_at === "string" ? { closedAt: item.closed_at } : {}),
  }
}
export function createIssueQuery(options: {
  root: string
  git: GitRunner
  request: (path: string, cwd: string) => Promise<unknown>
}) {
  function resolve(scope: Scope): { targets: Target[]; failures: Failure[] } {
    if (scope.projectId === ".wopal") invalid("Ontology does not own GitHub issues")
    const wanted = scope.repository ? parseGitHubRemote(`https://${scope.repository}`) : undefined
    if (scope.repository && (!wanted || repositoryKey(wanted) !== scope.repository.toLowerCase()))
      invalid("Invalid repository identity")
    const projects = listSpaceProjectIdentities(options.root)
    if (scope.projectId && !projects.some((project) => project.id === scope.projectId))
      throw new IssueError("ISSUE_REPO_NOT_FOUND", "Project not registered")
    const targets = new Map<string, Target>(),
      failures: Failure[] = []
    for (const project of projects.filter((item) => !scope.projectId || item.id === scope.projectId)) {
      const cwd = join(options.root, project.path)
      try {
        const names = options.git(cwd, ["remote"]).split("\n").filter(Boolean)
        const candidates = names.flatMap((name) => {
          try {
            const identity = parseGitHubRemote(options.git(cwd, ["remote", "get-url", name]))
            return identity ? [{ name, identity }] : []
          } catch {
            return []
          }
        })
        const unique = new Map(candidates.map((candidate) => [repositoryKey(candidate.identity), candidate.identity]))
        let chosen: RepositoryIdentity | undefined
        if (wanted) chosen = unique.get(repositoryKey(wanted))
        else
          chosen = names.includes("origin")
            ? candidates.find((candidate) => candidate.name === "origin")?.identity
            : unique.size === 1
              ? [...unique.values()][0]
              : undefined
        if (!chosen) {
          if (wanted && !scope.projectId) continue
          throw new IssueError(
            unique.size > 1 ? "ISSUE_REPO_AMBIGUOUS" : "ISSUE_REPO_NOT_FOUND",
            "GitHub repository cannot be resolved",
          )
        }
        const key = repositoryKey(chosen),
          existing = targets.get(key)
        if (existing) existing.projectIds.push(project.id)
        else targets.set(key, { repository: chosen, projectIds: [project.id], cwd })
      } catch (error) {
        const e =
          error instanceof IssueError ? error : new IssueError("ISSUE_REPO_NOT_FOUND", "Project remote cannot be read")
        if (scope.projectId) throw e
        failures.push({ scope: "project", target: project.id, error: { code: e.code, message: e.message } })
      }
    }
    if (wanted && !targets.size) throw new IssueError("ISSUE_REPO_NOT_FOUND", "Repository is not registered")
    return {
      targets: [...targets.values()].sort((a, b) =>
        repositoryKey(a.repository).localeCompare(repositoryKey(b.repository)),
      ),
      failures,
    }
  }
  return {
    async list(input: Scope & { state?: "open" | "closed" | "all"; cursor?: string; limit?: number }) {
      const state = input.state ?? "open",
        limit = input.limit ?? 50
      if (!["open", "closed", "all"].includes(state) || !Number.isInteger(limit) || limit < 1 || limit > 100)
        invalid("Invalid issue filter")
      const { targets, failures } = resolve(input)
      const key = JSON.stringify({
        repositories: targets.map((target) => repositoryKey(target.repository)),
        projectId: input.projectId ?? null,
        state,
        limit,
      })
      let cursor: Cursor = { key, index: 0, page: 1, offset: 0 }
      if (input.cursor) {
        try {
          cursor = JSON.parse(Buffer.from(input.cursor, "base64url").toString("utf8"))
        } catch {
          return invalid("Invalid cursor")
        }
        if (
          !cursor ||
          cursor.key !== key ||
          !Number.isInteger(cursor.index) ||
          cursor.index < 0 ||
          cursor.index >= targets.length ||
          !Number.isInteger(cursor.page) ||
          cursor.page < 1 ||
          !Number.isInteger(cursor.offset) ||
          cursor.offset < 0 ||
          cursor.offset >= 100
        )
          invalid("Cursor does not match scope")
      }
      const items: Issue[] = []
      let requests = 0
      while (cursor.index < targets.length && items.length < limit && requests < 5) {
        const target = targets[cursor.index]
        const query = new URLSearchParams({ state, per_page: "100", page: String(cursor.page) })
        let body: unknown[]
        try {
          const response = await options.request(
            `repos/${target.repository.owner}/${target.repository.repo}/issues?${query}`,
            target.cwd,
          )
          if (!Array.isArray(response)) throw new IssueError("ISSUE_REMOTE_FAILED", "GitHub returned invalid issues")
          body = response
        } catch (error) {
          const original = requestError(error)
          const e =
            original.code === "ISSUE_NOT_FOUND"
              ? new IssueError("ISSUE_REPO_NOT_FOUND", "GitHub repository was not found")
              : original
          if (input.projectId || input.repository) throw e
          failures.push({
            scope: "repository",
            target: repositoryKey(target.repository),
            error: { code: e.code, message: e.message },
          })
          cursor = { ...cursor, index: cursor.index + 1, page: 1, offset: 0 }
          requests++
          continue
        }
        requests++
        let index = cursor.offset
        while (index < body.length && items.length < limit) {
          const parsed = parseItem(body[index++], target)
          if (parsed) {
            const { body: _body, createdAt: _created, closedAt: _closed, ...summary } = parsed
            items.push(summary)
          }
        }
        if (index < body.length) cursor = { ...cursor, offset: index }
        else if (body.length >= 100) cursor = { ...cursor, page: cursor.page + 1, offset: 0 }
        else cursor = { ...cursor, index: cursor.index + 1, page: 1, offset: 0 }
      }
      return {
        items,
        nextCursor: cursor.index < targets.length ? Buffer.from(JSON.stringify(cursor)).toString("base64url") : null,
        failures,
      }
    },
    async view(input: Scope & { number: number }): Promise<Detail> {
      if ((!input.projectId && !input.repository) || !Number.isInteger(input.number) || input.number <= 0)
        invalid("Issue scope and positive number required")
      const { targets } = resolve(input)
      if (targets.length !== 1) throw new IssueError("ISSUE_REPO_AMBIGUOUS", "Issue repository is ambiguous")
      const target = targets[0]
      let body: unknown
      try {
        body = await options.request(
          `repos/${target.repository.owner}/${target.repository.repo}/issues/${input.number}`,
          target.cwd,
        )
      } catch (error) {
        throw requestError(error)
      }
      const parsed = parseItem(body, target)
      if (!parsed || parsed.number !== input.number) throw new IssueError("ISSUE_NOT_FOUND", "Issue not found")
      return parsed
    },
  }
}
