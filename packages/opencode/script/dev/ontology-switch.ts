import { lstatSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { join } from "node:path"
import { parse, type ParseError } from "jsonc-parser"
import {
  alignSpaceConfig,
  applySparsePatterns,
  assertAssemblyRanges,
  assertNoOperationInProgress,
  projectAssemblyView,
  type GitRunner,
} from "@wopal/wopalspace/space-assembly"
import { publishJson } from "./environment"

function hasRef(git: GitRunner, cwd: string, args: readonly string[]) {
  try { return git(cwd, args) } catch (cause) {
    if (cause && typeof cause === "object" && "status" in cause && cause.status === 1) return undefined
    throw cause
  }
}

type Revision = { branch: string; commit: string }
type PluginNames = Record<string, string[]>
interface PendingSwitch {
  version: 1
  from: Revision
  to: Revision
  plugins: { before: PluginNames; after: PluginNames }
}

const revisionSha = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{40}$/.test(value)
const branchName = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(value) && !revisionSha(value) && value !== "main"
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
const names = (value: unknown): value is PluginNames =>
  object(value) &&
  Object.values(value).every(
    (list: unknown) => Array.isArray(list) && list.every((name: unknown) => typeof name === "string"),
  )
const revision = (value: unknown): value is Revision =>
  object(value) && branchName(value.branch) && revisionSha(value.commit)

export function checkedOutRevision(worktree: string, git: GitRunner): Revision {
  const branch = git(worktree, ["symbolic-ref", "--quiet", "--short", "HEAD"])
  const commit = git(worktree, ["rev-parse", "--verify", "HEAD^{commit}"])
  if (!branchName(branch) || !revisionSha(commit))
    throw new Error("Cannot confirm the actual ontology branch and commit")
  return { branch, commit }
}

function pendingSwitch(runtime: string) {
  const path = join(runtime, "ontology-switch.json")
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return { path }
  if (!stat.isFile() || realpathSync(path) !== path) throw new Error("Ontology recovery record path is unsafe")
  let data: unknown
  try {
    data = JSON.parse(readFileSync(path, "utf8"))
  } catch {
    throw new Error("Unusable ontology recovery record; inspect it before launching services")
  }
  if (
    !object(data) ||
    data.version !== 1 ||
    !revision(data.from) ||
    !revision(data.to) ||
    !object(data.plugins) ||
    !names(data.plugins.before) ||
    !names(data.plugins.after)
  ) {
    throw new Error("Unusable ontology recovery record; inspect it before launching services")
  }
  const pending: PendingSwitch = {
    version: 1,
    from: data.from,
    to: data.to,
    plugins: { before: data.plugins.before, after: data.plugins.after },
  }
  return { path, pending }
}

function union(a: PluginNames, b: PluginNames): PluginNames {
  return Object.fromEntries(
    [...new Set([...Object.keys(a), ...Object.keys(b)])].map((section) => [
      section,
      [...new Set([...(a[section] ?? []), ...(b[section] ?? [])])].sort(),
    ]),
  )
}

export function inspectDevAssembly(input: { repo: string; space: string; runtime: string; git: GitRunner }) {
  const worktree = join(input.space, ".wopal")
  const actual = checkedOutRevision(worktree, input.git)
  let pending: PendingSwitch | undefined
  try {
    pending = pendingSwitch(input.runtime).pending
  } catch (error) {
    return {
      ...actual,
      ready: false as const,
      reason: error instanceof Error ? error.message : "Unusable ontology recovery record",
    }
  }
  if (pending)
    return {
      ...actual,
      ready: false as const,
      reason: `Interrupted ontology switch ${pending.from.branch} → ${pending.to.branch}; stop services and retry that target or space/dev-space`,
    }
  const expected = projectAssemblyView(input.repo, input.space, actual.commit, input.git)
  assertAssemblyRanges(worktree, expected.patterns, input.git)
  return { ...actual, ready: true as const }
}

export function switchDevAssembly(input: {
  repo: string
  space: string
  runtime: string
  source: string
  branch: string
  git: GitRunner
}) {
  const { repo, space, runtime, source, branch, git } = input
  const worktree = join(space, ".wopal")
  const registered = "space/dev-space"
  if (!branchName(branch) || branch.startsWith("refs/"))
    throw new Error("Provide an unambiguous ontology branch name other than main")
  git(repo, ["check-ref-format", "refs/heads/" + branch])
  assertNoOperationInProgress(git, worktree)
  if (git(worktree, ["status", "--porcelain", "--untracked-files=all"]))
    throw new Error("Ontology worktree has uncommitted changes; preserve them before switching")
  const current = checkedOutRevision(worktree, git)
  const { path, pending } = pendingSwitch(runtime)
  if (pending && branch !== pending.to.branch && branch !== registered)
    throw new Error("Retry the recorded target or return to space/dev-space before another switch")
  if (
    branch !== registered &&
    [repo, source].some((path) => hasRef(git, path, ["show-ref", "--verify", "--quiet", "refs/tags/" + branch]) !== undefined)
  )
    throw new Error("Branch name is ambiguous with an ontology tag")
  if (branch !== registered) {
    if (
      git(repo, ["symbolic-ref", "--quiet", "--short", "HEAD"]) !== "main" ||
      git(repo, ["status", "--porcelain", "--untracked-files=all"])
    )
      throw new Error("Isolated ontology main is not clean; return it to main and retry")
    if (hasRef(git, source, ["show-ref", "--verify", "--quiet", "refs/heads/" + branch]) === undefined)
      throw new Error("Candidate branch does not exist in the local source")
    git(repo, ["fetch", "--no-tags", "origin", "refs/heads/main:refs/remotes/origin/main"])
    git(repo, ["merge", "--ff-only", "refs/remotes/origin/main"])
    git(repo, ["fetch", "--no-tags", "origin", "refs/heads/" + branch])
  }
  const targetRef = branch === registered ? "refs/heads/" + registered : "FETCH_HEAD"
  const target = { branch, commit: git(repo, ["rev-parse", "--verify", targetRef + "^{commit}"]) }
  const from = projectAssemblyView(repo, space, current.commit, git)
  const to = projectAssemblyView(repo, space, target.commit, git)
  if (JSON.stringify(from.schemaModel) !== JSON.stringify(to.schemaModel))
    throw new Error("Candidate changes the Space skeleton; use a separate validation environment")
  const settings = join(worktree, "config", "settings.local.jsonc")
  const stat = lstatSync(settings, { throwIfNoEntry: false })
  if (stat) {
    if (!stat.isFile() || realpathSync(settings) !== settings)
      throw new Error("The local plugin settings path is not a regular in-environment file")
    const errors: ParseError[] = []
    const value: unknown = parse(readFileSync(settings, "utf8"), errors, { allowTrailingComma: true })
    if (errors.length || !object(value))
      throw new Error("Local plugin settings are damaged; restore them before switching")
  }
  const local = hasRef(git, repo, ["rev-parse", "--verify", "--quiet", "refs/heads/" + branch])
  if (
    local !== undefined &&
    local !== target.commit &&
    hasRef(git, repo, ["merge-base", "--is-ancestor", local, target.commit]) === undefined
  ) {
    throw new Error("The local candidate has unique commits or has diverged; refusing to overwrite it")
  }
  const ignored = git(worktree, ["ls-files", "--others", "--ignored", "--exclude-standard", "-z"])
    .split("\0")
    .filter(Boolean)
  if (
    ignored.some((item) =>
      [...to.files].some((file) => item === file || item.startsWith(file + "/") || file.startsWith(item + "/")),
    )
  )
    throw new Error("Candidate checkout would overwrite an ignored file")
  publishJson(path, {
        version: 1,
        from: pending?.from ?? current,
        to: target,
        plugins: {
          before: pending ? union(pending.plugins.before, pending.plugins.after) : from.managed,
          after: to.managed,
        },
  } satisfies PendingSwitch)
  if (local === undefined) git(repo, ["branch", "--", branch, target.commit])
  if (current.branch !== branch) git(worktree, ["switch", "--no-overwrite-ignore", "--no-guess", "--", branch])
  if (checkedOutRevision(worktree, git).commit !== target.commit) git(worktree, ["merge", "--ff-only", target.commit])
  applySparsePatterns(git, worktree, to.patterns)
  assertAssemblyRanges(worktree, to.patterns, git)
  const actual = checkedOutRevision(worktree, git)
  if (
    actual.branch !== branch ||
    actual.commit !== target.commit ||
    git(worktree, ["status", "--porcelain", "--untracked-files=all"])
  )
    throw new Error("Candidate checkout not fully verified; recovery record retained")
  const managed = union(
    to.specs.extraManaged,
    union(from.managed, pending ? union(pending.plugins.before, pending.plugins.after) : {}),
  )
  const result = alignSpaceConfig(worktree, to.specs.desired, managed)
  if (!result.ok) throw new Error(result.error ?? "Candidate plugin alignment failed; recovery record retained")
  const recheck = alignSpaceConfig(worktree, to.specs.desired, managed)
  if (!recheck.ok || recheck.changed)
    throw new Error("Candidate plugin alignment was not stable; recovery record retained")
  rmSync(path)
  return { ...actual, droppedSelections: to.dropped }
}
