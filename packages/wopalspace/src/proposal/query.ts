import { createHash } from "node:crypto"
import { lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs"
import { join, relative } from "node:path"
import { resolvesWithin, within } from "../fs-boundary"
import { listSpaceProjectIdentities, type GitRunner } from "../space"
import { parseProposal, ProposalError } from "./parse"

type Lifecycle = "proposed" | "implemented" | "rejected" | "archived"
type Scope = { projectId?: string; productId?: string; branch?: string }
type Version = { kind: "commit"; ref: string; sha: string } | { kind: "content"; sha256: string }
type Proposal = {
  proposalName: string
  projectId?: string
  productId?: string
  path: string
  title: string
  class: string
  status: string
  lifecycle: Lifecycle
  delivery?: string
  sourceVersion: Version
}
type Entry = { summary: Proposal; document: string }
type Failure = { scope: "project" | "product" | "document"; target: string; error: { code: string; message: string } }
type Target = {
  projectId?: string
  productId?: string
  root: string
  /** Repository-relative proposals root: projects keep `docs/proposals`, a product owns `proposals`. */
  base: string
  gitRoot?: string
  ref?: string
  tree?: boolean
}
/** One candidate document located by path, before any content is read or parsed. */
type Candidate = {
  identity: string
  target: Target
  path: string
  lifecycle: Lifecycle
  proposalClass: string
  proposalName: string
  /** Content must come from the Git index rather than the worktree (sparse checkout). */
  indexed: boolean
}
const stem = /^\d{4}-\d{2}-\d{2}-[a-z0-9]+(?:-[a-z0-9]+)*$/
const component = /^[a-z0-9][a-z0-9-]*$/
const lifecycles: Lifecycle[] = ["proposed", "implemented", "rejected", "archived"]
const missing = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT"

export function createProposalQuery(options: { root: string; git: GitRunner; ontologyBranch: string }) {
  const root = realpathSync(options.root)
  function git(repo: string, args: string[]): string | undefined {
    try {
      return options.git(repo, args)
    } catch {
      return undefined
    }
  }
  /** Run Git for a listing that must succeed; a silent empty list would fake a missing scope. */
  function gitListing(repo: string, args: string[], failure: string): string {
    const output = git(repo, args)
    if (output === undefined) throw new ProposalError("PROPOSAL_FORMAT_INVALID", failure)
    return output
  }
  function selectBranch(target: Target, branch: string): Target {
    // Validate the target root before any Git call: a scope that has escaped the
    // Space must never reach a Git process, even if it would be rejected later.
    if (!resolvesWithin(root, target.root))
      throw new ProposalError("PROPOSAL_PATH_ESCAPE", "Proposal root escapes Space")
    if (!target.gitRoot || !branch || branch.startsWith("-") || branch.includes("..") || /[~^:?*[\\\s]/.test(branch))
      throw new ProposalError("PROPOSAL_SCOPE_INVALID", "Invalid branch scope")
    const worktrees = git(target.gitRoot, ["worktree", "list", "--porcelain"])
    if (!worktrees) throw new ProposalError("PROPOSAL_SCOPE_INVALID", "Branch ownership unavailable")
    let path: string | undefined, selected: string | undefined
    for (const line of worktrees.split("\n")) {
      if (line.startsWith("worktree ")) path = line.slice(9)
      if (line === `branch refs/heads/${branch}` && path) selected = path
    }
    if (!selected) {
      if (
        target.projectId === ".wopal" &&
        branch === options.ontologyBranch &&
        git(target.gitRoot, ["rev-parse", "--verify", `refs/heads/${branch}^{commit}`])
      )
        return { ...target, ref: branch, tree: true }
      throw new ProposalError("PROPOSAL_SCOPE_INVALID", "Branch is not an owned worktree")
    }
    const actual = realpathSync(selected),
      worktreesRoot = join(root, ".worktrees")
    if (actual === realpathSync(target.gitRoot) && target.projectId !== ".wopal")
      throw new ProposalError("PROPOSAL_SCOPE_INVALID", "Branch must identify an isolated worktree")
    if (actual !== realpathSync(target.gitRoot)) {
      if (!resolvesWithin(root, worktreesRoot))
        throw new ProposalError("PROPOSAL_SCOPE_INVALID", "Isolated worktrees unavailable")
      const canonical = realpathSync(worktreesRoot)
      if (!within(canonical, actual) || actual === canonical)
        throw new ProposalError("PROPOSAL_PATH_ESCAPE", "Worktree escapes Space")
    }
    return { ...target, root: actual, gitRoot: actual, ref: branch }
  }
  function targets(scope: Scope): { target: Target; branch: string | undefined }[] {
    if (scope.productId && scope.projectId && scope.projectId !== "product")
      throw new ProposalError("PROPOSAL_SCOPE_INVALID", "Product and project scopes conflict")
    if (scope.productId && !component.test(scope.productId))
      throw new ProposalError("PROPOSAL_SCOPE_INVALID", "Invalid product identity")
    if (scope.branch && (!scope.projectId || scope.projectId === "product" || scope.productId))
      throw new ProposalError("PROPOSAL_SCOPE_INVALID", "Branch requires a single project")
    const projects = listSpaceProjectIdentities(root).map((p) => ({
      projectId: p.id,
      root: join(root, p.path),
      base: "docs/proposals",
      gitRoot: join(root, p.path),
    }))
    const ontology = join(root, ".wopal")
    const projectTargets: Target[] = [
      ...projects,
      { projectId: ".wopal", root: ontology, base: "docs/proposals", gitRoot: ontology },
    ]
    const productsRoot = join(root, "docs/products")
    const productNames: string[] = resolvesWithin(root, productsRoot)
      ? readdirSync(productsRoot)
          .filter((name) => component.test(name))
          .sort()
      : []
    const productTargets: Target[] = productNames.map((name) => ({
      projectId: "product",
      productId: name,
      root: join(root, "docs/products", name),
      base: "proposals",
    }))
    let found =
      scope.projectId === "product" || scope.productId
        ? productTargets.filter((item) => !scope.productId || item.productId === scope.productId)
        : scope.projectId
          ? projectTargets.filter((item) => item.projectId === scope.projectId)
          : [...projectTargets, ...productTargets]
    if ((scope.projectId && scope.projectId !== "product" && !found.length) || (scope.productId && !found.length))
      throw new ProposalError("PROPOSAL_SCOPE_INVALID", "Scope not registered")
    if (scope.branch) return found.map((target) => ({ target, branch: scope.branch! }))
    return found.map((target) => ({
      target,
      branch: target.projectId === ".wopal" ? options.ontologyBranch : undefined,
    }))
  }

  /**
   * Resolve one target's branch after validating its own boundary.
   *
   * A scope that cannot be resolved records a failure for that scope only; the
   * other scopes still answer. An explicit scope keeps its hard error, because
   * the caller asked for exactly that scope.
   */
  function resolveTarget(target: Target, branch: string | undefined, failures: Failure[]): Target | undefined {
    try {
      // Boundary first: an escaped root must never reach a Git process.
      if (!resolvesWithin(root, target.root))
        throw new ProposalError("PROPOSAL_PATH_ESCAPE", "Proposal root escapes Space")
      if (!branch) return target
      if (target.projectId === ".wopal" && target.gitRoot) {
        const current = git(target.gitRoot, ["branch", "--show-current"])
        if (current === branch) return target
      }
      return selectBranch(target, branch)
    } catch (error) {
      const e =
        error instanceof ProposalError ? error : new ProposalError("PROPOSAL_SCOPE_INVALID", "Scope is unavailable")
      failures.push({
        scope: target.productId ? "product" : "project",
        target: target.productId ?? target.projectId ?? "",
        error: { code: e.code, message: e.message },
      })
      return undefined
    }
  }

  /**
   * Locate every candidate path for one target without reading content.
   *
   * Identity and duplicates are decided by path alone, so a corrupt sibling
   * document can never hide an ambiguous identity. A scope that cannot be
   * scanned reports its own failure instead of aborting the whole aggregation.
   */
  function locate(target: Target, candidates: Candidate[], failures: Failure[]): void {
    const failScope = (code: string, message: string): void => {
      failures.push({
        scope: target.productId ? "product" : "project",
        target: target.productId ?? target.projectId ?? "",
        error: { code, message },
      })
    }
    if (!resolvesWithin(root, target.root)) return failScope("PROPOSAL_PATH_ESCAPE", "Proposal root escapes Space")
    const scopeRoot = realpathSync(target.root)
    const repo = target.gitRoot,
      base = target.base
    let paths: string[] = []
    try {
      if (target.tree && repo && target.ref) {
        paths = gitListing(
          repo,
          ["ls-tree", "-r", "--name-only", target.ref, "--", base],
          "Unable to list proposal ref",
        )
          .split("\n")
          .filter(Boolean)
      } else {
        for (const lifecycle of lifecycles) {
          const location = join(scopeRoot, base, lifecycle)
          let classes: string[]
          try {
            // Resolve first: an absent directory simply has no proposals, while a
            // directory that resolves outside the scope is a boundary violation.
            if (!within(scopeRoot, realpathSync(location)))
              throw new ProposalError("PROPOSAL_PATH_ESCAPE", "Proposal directory escapes scope")
            classes = readdirSync(location)
          } catch (error) {
            if (missing(error)) continue
            throw error instanceof ProposalError
              ? error
              : new ProposalError("PROPOSAL_FORMAT_INVALID", "Unable to scan proposals")
          }
          for (const proposalClass of classes.filter((value) => component.test(value))) {
            const directory = join(location, proposalClass)
            try {
              if (!within(realpathSync(location), realpathSync(directory)))
                throw new ProposalError("PROPOSAL_PATH_ESCAPE", "Proposal class escapes scope")
              for (const name of readdirSync(directory))
                if (name.endsWith(".md")) paths.push(`${base}/${lifecycle}/${proposalClass}/${name}`)
            } catch (error) {
              if (!missing(error)) throw new ProposalError("PROPOSAL_PATH_ESCAPE", "Unable to read proposal class")
            }
          }
        }
      }
    } catch (error) {
      const e =
        error instanceof ProposalError
          ? error
          : new ProposalError("PROPOSAL_FORMAT_INVALID", "Unable to scan proposals")
      failScope(e.code, e.message)
      return
    }
    const indexed = new Set<string>()
    if (!target.tree && repo) {
      const output = git(repo, ["ls-files", "-t", "--", base])
      if (output === undefined) {
        failScope("PROPOSAL_FORMAT_INVALID", "Unable to list indexed proposals")
        return
      }
      for (const line of output.split("\n")) {
        if (!line.startsWith("S ")) continue
        const path = line.slice(2)
        if (!paths.includes(path)) paths.push(path)
        indexed.add(path)
      }
    }
    const prefix = base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    const shape = new RegExp(`^${prefix}/(proposed|implemented|rejected|archived)/([a-z0-9-]+)/([^/]+)\\.md$`)
    const scopeKey = target.productId ?? target.projectId ?? ""
    for (const path of paths) {
      const match = path.match(shape)
      if (!match || !stem.test(match[3])) continue
      candidates.push({
        identity: `${target.projectId ?? ""}:${scopeKey}:${match[3]}`,
        target,
        path,
        lifecycle: match[1] as Lifecycle,
        proposalClass: match[2],
        proposalName: match[3],
        indexed: indexed.has(path),
      })
    }
  }

  function read(candidate: Candidate): Entry {
    const { target, path, proposalClass, proposalName, lifecycle, indexed } = candidate
    const repo = target.gitRoot
    let document: string, sourceVersion: Version
    const absolute = join(target.root, path)
    if ((target.tree && repo && target.ref) || (indexed && repo)) {
      const ref = target.ref ?? "HEAD"
      const textResult = options.git.capture?.(repo, ["show", `${ref}:${path}`])
      const text = textResult?.ok ? textResult.stdout : undefined
      const sha = git(repo, ["rev-parse", `${ref}^{commit}`])
      if (text === undefined || !sha) throw new ProposalError("PROPOSAL_FORMAT_INVALID", "Cannot read proposal ref")
      document = text
      sourceVersion = { kind: "commit", ref, sha }
    } else {
      lstatSync(absolute)
      if (!resolvesWithin(realpathSync(target.root), absolute))
        throw new ProposalError("PROPOSAL_PATH_ESCAPE", "Proposal escapes scope")
      document = readFileSync(absolute, "utf8")
      const head = repo ? git(repo, ["rev-parse", "HEAD"]) : undefined
      const committedBlob = repo && head ? git(repo, ["rev-parse", `HEAD:${path}`]) : undefined
      const contentBlob = repo && head ? git(repo, ["hash-object", "--no-filters", "--", path]) : undefined
      if (head && committedBlob && contentBlob === committedBlob)
        sourceVersion = { kind: "commit", ref: target.ref ?? "HEAD", sha: head }
      else sourceVersion = { kind: "content", sha256: createHash("sha256").update(document).digest("hex") }
    }
    const parsed = parseProposal(document, proposalClass)
    return {
      summary: {
        ...parsed,
        proposalName,
        ...(target.projectId ? { projectId: target.projectId } : {}),
        ...(target.productId ? { productId: target.productId } : {}),
        path: relative(root, absolute).split(/[\\/]/).join("/"),
        lifecycle,
        sourceVersion,
      },
      document,
    }
  }

  /** Locate every candidate, then group by identity: duplicates are decided before any read. */
  function scan(scope: Scope) {
    const candidates: Candidate[] = [],
      failures: Failure[] = []
    for (const selected of targets(scope)) {
      const target = resolveTarget(selected.target, selected.branch, failures)
      if (target) locate(target, candidates, failures)
    }
    const grouped = new Map<string, Candidate[]>()
    for (const candidate of candidates)
      grouped.set(candidate.identity, [...(grouped.get(candidate.identity) ?? []), candidate])
    return { grouped, failures }
  }

  return {
    list(input: Scope & { class?: string; status?: string; lifecycle?: Lifecycle; offset?: number; limit?: number }) {
      const offset = input.offset ?? 0,
        limit = input.limit ?? 50
      if (
        !Number.isInteger(offset) ||
        offset < 0 ||
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 100 ||
        (input.class && !component.test(input.class)) ||
        (input.lifecycle && !lifecycles.includes(input.lifecycle))
      )
        throw new ProposalError("PROPOSAL_SCOPE_INVALID", "Invalid proposal filter")
      const { grouped, failures } = scan(input)
      // A caller that named one scope asked for that scope: its failure is the
      // answer, not an empty list. The all-products and unscoped queries aggregate.
      const explicit = !!input.productId || (!!input.projectId && input.projectId !== "product")
      const scopeFailure = explicit ? failures.find((item) => item.scope !== "document") : undefined
      if (scopeFailure)
        throw new ProposalError(
          scopeFailure.error.code as ConstructorParameters<typeof ProposalError>[0],
          scopeFailure.error.message,
        )
      const unique: Entry[] = []
      for (const [identity, group] of grouped) {
        if (group.length > 1) {
          failures.push({
            scope: "document",
            target: identity,
            error: { code: "PROPOSAL_AMBIGUOUS", message: "Duplicate proposal identity" },
          })
          continue
        }
        try {
          unique.push(read(group[0]))
        } catch (error) {
          const e =
            error instanceof ProposalError
              ? error
              : new ProposalError("PROPOSAL_FORMAT_INVALID", "Unable to read proposal")
          failures.push({ scope: "document", target: group[0].path, error: { code: e.code, message: e.message } })
        }
      }
      const matching = unique
        .filter(
          ({ summary }) =>
            (!input.class || summary.class === input.class) &&
            (!input.status || summary.status === input.status) &&
            (!input.lifecycle || summary.lifecycle === input.lifecycle),
        )
        .sort((a, b) =>
          JSON.stringify([a.summary.projectId, a.summary.productId, a.summary.proposalName]).localeCompare(
            JSON.stringify([b.summary.projectId, b.summary.productId, b.summary.proposalName]),
          ),
        )
      return {
        items: matching.slice(offset, offset + limit).map((entry) => entry.summary),
        total: matching.length,
        offset,
        limit,
        hasMore: offset + limit < matching.length,
        failures,
      }
    },
    view(input: Scope & { proposalName: string }) {
      if (
        !stem.test(input.proposalName) ||
        (!input.projectId && !input.productId) ||
        (input.projectId === "product" && !input.productId)
      )
        throw new ProposalError("PROPOSAL_SCOPE_INVALID", "Single scope and proposal name required")
      const { grouped, failures } = scan(input)
      const wanted = [...grouped.values()].filter((group) => group[0].proposalName === input.proposalName)
      if (wanted.length > 1 || wanted.some((group) => group.length > 1))
        throw new ProposalError("PROPOSAL_AMBIGUOUS", "Duplicate proposal identity")
      if (!wanted.length) {
        // A scope that could not be scanned is not the same as a missing document.
        const scopeFailure = failures.find((item) => item.scope !== "document")
        if (scopeFailure)
          throw new ProposalError(
            scopeFailure.error.code as ConstructorParameters<typeof ProposalError>[0],
            scopeFailure.error.message,
          )
        throw new ProposalError("PROPOSAL_NOT_FOUND", "Proposal not found")
      }
      const entry = read(wanted[0][0])
      return { ...entry.summary, document: entry.document }
    },
  }
}
