import { afterEach, describe, expect, it } from "bun:test"
import { mkdirSync, realpathSync, renameSync as mvSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createCompatibilityFixture, type CompatibilityFixture } from "../../fixtures/compatibility/git-space"
import { systemGit } from "../../../src/space"
import { createProposalQuery } from "../../../src/proposal/query"

const fixtures: CompatibilityFixture[] = []
afterEach(() => {
  while (fixtures.length) fixtures.pop()?.dispose()
})
function fixture() {
  const value = createCompatibilityFixture(join(process.env.TMPDIR ?? "/tmp", "wopalspace-proposal-"), "clone")
  fixtures.push(value)
  const project = join(value.space, "projects", "app")
  mkdirSync(project, { recursive: true })
  value.git(project, "init", "-q", "-b", "main")
  return { value, project }
}
const name = "2026-01-02-example"
const doc = (title: string, status = "approved") =>
  `# ${title}\n\nStatus: ${status}\n\n- **Class**: architecture\n- **Delivery**: plan\n\n## Problem\nBody\n`
function put(root: string, lifecycle: string, title: string, base = "docs/proposals") {
  const directory = join(root, base, lifecycle, "architecture")
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, `${name}.md`), doc(title))
}
describe("proposal read-only queries", () => {
  it("finds projects and multiple products without confusing same names", () => {
    const { value, project } = fixture()
    put(project, "proposed", "Project")
    put(join(value.space, "docs/products/first"), "proposed", "First product", "proposals")
    put(join(value.space, "docs/products/second"), "implemented", "Second product", "proposals")
    const query = createProposalQuery({ root: value.space, git: systemGit, ontologyBranch: "space/demo-space" })
    const list = query.list({})
    expect(list.total).toBe(3)
    expect(query.list({ projectId: "product", lifecycle: "implemented" }).total).toBe(1)
    expect(query.view({ productId: "first", proposalName: name }).title).toBe("First product")
    expect(query.view({ projectId: "projects/app", proposalName: name }).title).toBe("Project")
    expect(query.view({ projectId: "projects/app", proposalName: name }).sourceVersion.kind).toBe("content")
  })
  it("finds product proposals in the flat product-owned layout without a docs layer", () => {
    const { value } = fixture()
    const product = join(value.space, "docs/products/wopal-space")
    mkdirSync(join(product, "proposals/implemented/architecture"), { recursive: true })
    writeFileSync(join(product, "proposals/implemented/architecture", `${name}.md`), doc("Governance"))
    const query = createProposalQuery({ root: value.space, git: systemGit, ontologyBranch: "space/demo-space" })
    const list = query.list({ projectId: "product" })
    expect(list.items.map((item) => item.proposalName)).toEqual([name])
    expect(list.items[0]?.productId).toBe("wopal-space")
    expect(list.items[0]?.path).toBe(`docs/products/wopal-space/proposals/implemented/architecture/${name}.md`)
    const detail = query.view({ productId: "wopal-space", proposalName: name })
    expect(detail.title).toBe("Governance")
    expect(detail.lifecycle).toBe("implemented")
  })

  it("does not allow explicit branch selection of the registered project directory", () => {
    const { value, project } = fixture()
    put(project, "proposed", "Main")
    value.git(project, "add", ".")
    value.git(project, "commit", "-qm", "proposal")
    const query = createProposalQuery({ root: value.space, git: systemGit, ontologyBranch: "space/demo-space" })
    expect(() => query.view({ projectId: "projects/app", proposalName: name, branch: "main" })).toThrow()
  })

  it("returns exact bytes and source identity for the registered ontology ref", () => {
    const { value } = fixture()
    const relative = `docs/proposals/proposed/architecture/${name}.md`
    put(value.worktree, "proposed", "Registered")
    value.git(value.worktree, "add", relative)
    value.git(value.worktree, "commit", "-qm", "proposal")
    value.git(value.worktree, "checkout", "-b", "evo/temporary")
    put(value.worktree, "proposed", "Unregistered branch")
    const query = createProposalQuery({ root: value.space, git: systemGit, ontologyBranch: "space/demo-space" })
    const result = query.view({ projectId: ".wopal", proposalName: name })
    expect(result.title).toBe("Registered")
    expect(result.document).toBe(doc("Registered"))
    expect(result.sourceVersion.kind).toBe("commit")
  })

  it("reads unmaterialized tracked proposals from the index ref but respects deletions", () => {
    const { value, project } = fixture()
    put(project, "proposed", "Sparse")
    value.git(project, "add", ".")
    value.git(project, "commit", "-qm", "proposal")
    value.git(project, "sparse-checkout", "init", "--no-cone")
    value.git(project, "sparse-checkout", "set", "/unrelated")
    const query = createProposalQuery({ root: value.space, git: systemGit, ontologyBranch: "space/demo-space" })
    expect(query.view({ projectId: "projects/app", proposalName: name }).title).toBe("Sparse")
    expect(query.view({ projectId: "projects/app", proposalName: name }).sourceVersion.kind).toBe("commit")
    value.git(project, "sparse-checkout", "disable")
    const file = join(project, "docs/proposals/proposed/architecture", `${name}.md`)
    unlinkSync(file)
    expect(() => query.view({ projectId: "projects/app", proposalName: name })).toThrow()
  })

  it("reports duplicate proposal identities without choosing one", () => {
    const { value, project } = fixture()
    put(project, "proposed", "First")
    put(project, "implemented", "Second")
    const query = createProposalQuery({ root: value.space, git: systemGit, ontologyBranch: "space/demo-space" })
    const result = query.list({ projectId: "projects/app" })
    expect(result.items).toEqual([])
    expect(result.failures.map((entry) => entry.error.code)).toContain("PROPOSAL_AMBIGUOUS")
    expect(() => query.view({ projectId: "projects/app", proposalName: name })).toThrow()
  })

  it("rejects an identity whose duplicate pair has one valid and one corrupt document", () => {
    const { value, project } = fixture()
    put(project, "proposed", "Valid")
    const broken = join(project, "docs/proposals/implemented/architecture")
    mkdirSync(broken, { recursive: true })
    writeFileSync(join(broken, `${name}.md`), "# Broken\n\nno usable header\n")
    const query = createProposalQuery({ root: value.space, git: systemGit, ontologyBranch: "space/demo-space" })
    // Identity is decided by path, so the corrupt sibling cannot silently yield the valid one.
    const result = query.list({ projectId: "projects/app" })
    expect(result.items).toEqual([])
    expect(result.failures.map((entry) => entry.error.code)).toContain("PROPOSAL_AMBIGUOUS")
    expect(() => query.view({ projectId: "projects/app", proposalName: name })).toThrow(/Duplicate proposal identity/)
  })

  it("keeps other scopes queryable when one scope cannot be scanned", () => {
    const { value, project } = fixture()
    put(project, "proposed", "Project")
    const blocked = join(value.space, "docs/products/blocked")
    mkdirSync(join(blocked, "proposals/proposed/architecture"), { recursive: true })
    writeFileSync(join(blocked, "proposals/proposed/architecture", `${name}.md`), doc("Blocked"))
    // A lifecycle directory that resolves outside its own scope must fail only that scope.
    const escape = join(value.space, "docs/products/escape")
    mkdirSync(join(escape, "proposals"), { recursive: true })
    mkdirSync(join(value.space, "outside"), { recursive: true })
    const { symlinkSync } = require("node:fs") as typeof import("node:fs")
    symlinkSync(join(value.space, "outside"), join(escape, "proposals/proposed"))
    const query = createProposalQuery({ root: value.space, git: systemGit, ontologyBranch: "space/demo-space" })
    const result = query.list({})
    expect(result.items.map((item) => item.title).sort()).toEqual(["Blocked", "Project"])
    expect(result.failures.map((entry) => entry.error.code)).toContain("PROPOSAL_PATH_ESCAPE")
    const products = query.list({ projectId: "product" })
    expect(products.items.map((item) => item.title)).toEqual(["Blocked"])
    expect(products.failures).toEqual([
      { scope: "product", target: "escape", error: { code: "PROPOSAL_PATH_ESCAPE", message: expect.any(String) } },
    ])
    expect(() => query.list({ productId: "escape" })).toThrow(expect.objectContaining({ code: "PROPOSAL_PATH_ESCAPE" }))
    expect(() => query.list({ projectId: "product", productId: "escape" })).toThrow(
      expect.objectContaining({ code: "PROPOSAL_PATH_ESCAPE" }),
    )
    expect(query.view({ productId: "blocked", proposalName: name }).title).toBe("Blocked")
  })

  it("reads only a verified isolated project branch", () => {
    const { value, project } = fixture()
    put(project, "proposed", "Main")
    value.git(project, "add", ".")
    value.git(project, "commit", "-qm", "proposal")
    mkdirSync(join(value.space, ".worktrees"), { recursive: true })
    const worktree = join(value.space, ".worktrees", "app-feature")
    value.git(project, "worktree", "add", worktree, "-b", "feature/query")
    put(worktree, "proposed", "Branch")
    const query = createProposalQuery({ root: value.space, git: systemGit, ontologyBranch: "space/demo-space" })
    expect(query.view({ projectId: "projects/app", proposalName: name }).title).toBe("Main")
    expect(query.view({ projectId: "projects/app", proposalName: name, branch: "feature/query" }).title).toBe("Branch")
    expect(() => query.view({ projectId: "projects/app", proposalName: name, branch: "unknown" })).toThrow()
  })

  it("uses content version when only trailing bytes differ", () => {
    const { value, project } = fixture()
    put(project, "proposed", "Project")
    value.git(project, "add", ".")
    value.git(project, "commit", "-qm", "proposal")
    const file = join(project, "docs/proposals/proposed/architecture", `${name}.md`)
    writeFileSync(file, doc("Project") + "\n")
    const query = createProposalQuery({ root: value.space, git: systemGit, ontologyBranch: "space/demo-space" })
    expect(query.view({ projectId: "projects/app", proposalName: name }).sourceVersion.kind).toBe("content")
  })

  it("reads content or commit source version and rejects invalid scopes", () => {
    const { value, project } = fixture()
    put(project, "proposed", "Project")
    value.git(project, "add", ".")
    value.git(project, "commit", "-qm", "proposal")
    const query = createProposalQuery({ root: value.space, git: systemGit, ontologyBranch: "space/demo-space" })
    expect(query.view({ projectId: "projects/app", proposalName: name }).sourceVersion.kind).toBe("commit")
    put(project, "proposed", "Edited")
    expect(query.view({ projectId: "projects/app", proposalName: name }).sourceVersion.kind).toBe("content")
    expect(() => query.view({ projectId: "projects/app", productId: "first", proposalName: name })).toThrow()
    expect(() => query.view({ productId: "first", proposalName: name, branch: "arbitrary" })).toThrow()
  })
})

describe("proposal scope isolation", () => {
  it("keeps ordinary projects queryable when the ontology branch cannot be resolved", () => {
    const { value, project } = fixture()
    put(project, "proposed", "Project")
    // A Git runner that refuses every ontology call: the project scope must still answer.
    const failing = Object.assign(
      (cwd: string, args: readonly string[]) => {
        if (realpathSync(cwd) === realpathSync(join(value.space, ".wopal"))) throw new Error("ontology git unavailable")
        return systemGit(cwd, args)
      },
      { capture: systemGit.capture },
    )
    const query = createProposalQuery({ root: value.space, git: failing, ontologyBranch: "space/demo-space" })
    const result = query.list({})
    expect(result.items.map((item) => item.title)).toEqual(["Project"])
    expect(result.failures.map((entry) => entry.error.code)).toContain("PROPOSAL_SCOPE_INVALID")
  })

  it("never calls Git for an ontology root that escapes the Space", () => {
    const { value, project } = fixture()
    put(project, "proposed", "Project")
    mvSync(join(value.space, ".wopal"), join(value.root, "outside-ontology"))
    symlinkSync(join(value.root, "outside-ontology"), join(value.space, ".wopal"))
    let calls = 0
    const counting = Object.assign(
      (cwd: string, args: readonly string[]) => {
        if (realpathSync(cwd) === realpathSync(join(value.space, ".wopal"))) calls += 1
        return systemGit(cwd, args)
      },
      { capture: systemGit.capture },
    )
    const query = createProposalQuery({ root: value.space, git: counting, ontologyBranch: "space/demo-space" })
    // An explicit ontology scope reports the escape without invoking Git first.
    expect(() => query.list({ projectId: ".wopal" })).toThrow(/escapes Space/)
    expect(calls).toBe(0)
    // The default aggregate keeps the healthy project and reports the ontology failure.
    const aggregate = query.list({})
    expect(aggregate.items.map((item) => item.title)).toEqual(["Project"])
    expect(calls).toBe(0)
  })
})
