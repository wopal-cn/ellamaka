import { afterEach, describe, expect, it } from "bun:test"
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createCompatibilityFixture, type CompatibilityFixture } from "../../fixtures/compatibility/git-space"
import { validateFlowIdentities } from "../../../src/df/identity"
import type { FlowNode } from "../../../src/df/graph"

const fixtures: CompatibilityFixture[] = []
afterEach(() => {
  while (fixtures.length) fixtures.pop()?.dispose()
})
const node = (id: string, projectId: string, relativePath: string): FlowNode => ({
  id,
  projectId,
  title: "Delivery",
  workflowMode: "direct",
  source: {
    kind: projectId === ".wopal" ? "proposal" : "request",
    locator: projectId === ".wopal" ? "proposal:.wopal:example" : "request:example",
  },
  planIds: [],
  targetBranch: "main",
  worktree: { relativePath, branch: id, baseCommit: "a".repeat(40) },
  status: "implementing",
  reviewCommit: null,
  reviewResult: null,
  userAcceptance: null,
  delivery: null,
})

function fixture() {
  const value = createCompatibilityFixture(join(process.env.TMPDIR ?? "/tmp", "wopalspace-df-"), "clone")
  fixtures.push(value)
  for (const name of ["app", "other"]) {
    const path = join(value.space, "projects", name)
    mkdirSync(path, { recursive: true })
    value.git(path, "init", "-q", "-b", "main")
  }
  mkdirSync(join(value.space, ".worktrees", "one"), { recursive: true })
  mkdirSync(join(value.space, ".worktrees", "two"), { recursive: true })
  return value
}

describe("flow identity resolution", () => {
  it("accepts registered project and isolated directory identities without Git", () => {
    const value = fixture()
    validateFlowIdentities(value.space, [
      node("a", "projects/app", "projects/app"),
      node("b", "projects/other", ".worktrees/two"),
    ])
  })

  it("accepts ordinary project and ontology in isolated and non-isolated workspaces", () => {
    const value = fixture()
    for (const [project, path] of [
      ["projects/app", "projects/app"],
      ["projects/app", ".worktrees/one"],
      [".wopal", ".wopal"],
      [".wopal", ".worktrees/two"],
    ]) {
      validateFlowIdentities(value.space, [node("a", project!, path!)])
    }
  })

  it("rejects worktree aliases and escaping symbolic links", () => {
    const value = fixture()
    symlinkSync(join(value.space, ".worktrees", "one"), join(value.space, ".worktrees", "alias"))
    symlinkSync(value.root, join(value.space, ".worktrees", "outside"))
    expect(() =>
      validateFlowIdentities(value.space, [
        node("a", "projects/app", ".worktrees/one"),
        node("b", "projects/other", ".worktrees/alias"),
      ]),
    ).toThrow()
    expect(() => validateFlowIdentities(value.space, [node("a", "projects/app", ".worktrees/outside")])).toThrow()
  })

  it("rejects a worktree whose alias escapes its configured root", () => {
    const value = fixture()
    symlinkSync(join(value.space, "projects", "app"), join(value.space, ".worktrees", "misdirect"))
    expect(() => validateFlowIdentities(value.space, [node("a", "projects/other", ".worktrees/misdirect")])).toThrow()
  })

  it("rejects path aliases and parent-child occupancy of active directories", () => {
    const value = fixture()
    mkdirSync(join(value.space, "projects", "app", "nested"), { recursive: true })
    symlinkSync(join(value.space, "projects", "app", "nested"), join(value.space, ".worktrees", "nested"))
    const project = node("a", "projects/app", "projects/app")
    const nested = node("b", "projects/other", ".worktrees/nested")
    expect(() => validateFlowIdentities(value.space, [project, nested])).toThrow()
  })

  it("enforces the branch and directory occupancy of unfinished deliveries", () => {
    const value = fixture()
    const a = node("a", "projects/app", ".worktrees/one")
    const b = node("b", "projects/app", ".worktrees/two")
    if (!a.worktree || !b.worktree) throw new Error("expected worktrees")
    b.worktree.branch = a.worktree.branch
    expect(() => validateFlowIdentities(value.space, [a, b])).toThrow()
    b.worktree.branch = "other"
    validateFlowIdentities(value.space, [a, b])
  })

  it("validates the ontology and non-isolated project identities", () => {
    const value = fixture()
    validateFlowIdentities(value.space, [node("a", ".wopal", ".wopal"), node("b", "projects/app", "projects/app")])
    expect(() => validateFlowIdentities(value.space, [node("a", "projects/missing", "projects/missing")])).toThrow()
  })

  it("rejects aliases for a registered project", () => {
    const value = fixture()
    symlinkSync(join(value.space, "projects", "app"), join(value.space, "projects", "alias"))
    expect(() => validateFlowIdentities(value.space, [node("a", "projects/app", "projects/app")])).toThrow()
  })

  it("rejects a regular file registered as a worktree", () => {
    const value = fixture()
    writeFileSync(join(value.space, ".worktrees", "file"), "not a directory")
    expect(() => validateFlowIdentities(value.space, [node("a", "projects/app", ".worktrees/file")])).toThrow(
      /not a directory/,
    )
  })

  it("rejects an ontology identity that aliases an ordinary project directory", () => {
    const value = fixture()
    // `.wopal` is a worktree of the ontology repository in a real Space; pointing
    // it at a normal project must not create a second accepted identity.
    rmSync(join(value.space, ".wopal"), { recursive: true, force: true })
    symlinkSync(join(value.space, "projects", "app"), join(value.space, ".wopal"))
    expect(() =>
      validateFlowIdentities(value.space, [
        node("a", "projects/app", "projects/app"),
        node("b", ".wopal", "projects/app"),
      ]),
    ).toThrow(/alias/)
  })
})
