import { afterEach, describe, expect, it } from "bun:test"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createCompatibilityFixture, type CompatibilityFixture } from "../../fixtures/compatibility/git-space"
import { systemGit } from "../../../src/space"
import { createPublicQueries } from "../../../src/query/compose"

const fixtures: CompatibilityFixture[] = []
afterEach(() => {
  while (fixtures.length) fixtures.pop()?.dispose()
})
const id = "0c0d48ed-7292-491d-b4ce-0f881171cab1"
const plan = "2026-01-02-example"
function fixture() {
  const value = createCompatibilityFixture(join(process.env.TMPDIR ?? "/tmp", "wopalspace-query-"), "clone")
  fixtures.push(value)
  const project = join(value.space, "projects/app")
  mkdirSync(project, { recursive: true })
  value.git(project, "init", "-q", "-b", "main")
  value.git(project, "remote", "add", "origin", "git@github.com:Owner/Repo.git")
  mkdirSync(join(value.space, ".wopal-space/plans/app"), { recursive: true })
  writeFileSync(
    join(value.space, ".wopal-space/plans/app", `${plan}.md`),
    `# Example\n- **Format**: wopal-plan/v1\n- **Project ID**: projects/app\n- **Source**: issue:github.com/owner/repo#1\n`,
  )
  mkdirSync(join(project, "docs/proposals/proposed/architecture"), { recursive: true })
  writeFileSync(
    join(project, "docs/proposals/proposed/architecture", `${plan}.md`),
    `# Proposal\nStatus: approved\n- **Class**: architecture\n`,
  )
  return value
}
const queries = (value: CompatibilityFixture) =>
  createPublicQueries({
    resolveSpace: (name) => ({ name, root: value.space, branch: "space/demo-space" }),
    git: systemGit,
    wopalHome: value.home,
    request: async () => [
      {
        number: 1,
        title: "Issue",
        state: "open",
        labels: [],
        updated_at: "2026-01-01T00:00:00Z",
        created_at: "2026-01-01T00:00:00Z",
        html_url: "https://github.com/owner/repo/issues/1",
      },
    ],
  })
function delivery(value: CompatibilityFixture, locator: string, planIds: string[]) {
  const flow = queries(value).df
  const created = flow.create("demo-space", {
    id,
    projectId: "projects/app",
    title: "Delivery",
    workflowMode: "plan",
    source: { kind: "issue", locator },
    planIds,
    expectedRevision: null,
    confirm: true,
  })
  flow.update("demo-space", {
    expectedRevision: created.revision,
    confirm: true,
    changes: [
      {
        op: "node.patch",
        id,
        patch: {
          status: "implementing",
          targetBranch: "main",
          worktree: { relativePath: "projects/app", branch: "feature", baseCommit: "a".repeat(40) },
        },
      },
    ],
  })
}
describe("public query composition", () => {
  it("links every entity to the same active delivery and excludes done nodes", async () => {
    const value = fixture()
    delivery(value, "issue:github.com/owner/repo#1", [plan])
    const api = queries(value)
    const issues = await api.issues.list("demo-space", {})
    expect(issues.graphStatus).toBe("ok")
    expect(issues.items[0]?.activeDeliveries.map((item) => item.id)).toEqual([id])
    expect(api.plans.list("demo-space", {}).items[0]?.activeDeliveries.map((item) => item.id)).toEqual([id])
    expect(api.proposals.list("demo-space", { projectId: "projects/app" }).items[0]?.activeDeliveries).toEqual([])
    const proposalNode = "0c0d48ed-7292-491d-b4ce-0f881171cab2"
    api.df.create("demo-space", {
      id: proposalNode,
      projectId: "projects/app",
      title: "Proposal delivery",
      workflowMode: "plan",
      source: { kind: "proposal", locator: `proposal:projects/app:${plan}` },
      planIds: [],
      expectedRevision: api.df.status("demo-space", {}).revision,
      confirm: true,
    })
    expect(
      api.proposals
        .view("demo-space", { projectId: "projects/app", proposalName: plan })
        .activeDeliveries.map((item) => item.id),
    ).toEqual([proposalNode])
  })
  it("reports missing and corrupted graphs without hiding entity results", async () => {
    const value = fixture()
    expect((await queries(value).issues.list("demo-space", {})).graphStatus).toBe("missing")
    mkdirSync(join(value.space, ".wopal-space"), { recursive: true })
    writeFileSync(join(value.space, ".wopal-space/flow-graph.json"), "{broken")
    const result = await queries(value).issues.list("demo-space", {})
    expect(result.graphStatus).toBe("corrupted")
    expect(result.graphError?.code).toBe("DF_GRAPH_INVALID")
    expect(result.items).toHaveLength(1)
    expect(result.items[0]?.activeDeliveries).toEqual([])
  })
})
