import { expect, test } from "bun:test"
import { mkdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createEllamakaLocalClient } from "../dist/local.js"
import { createCompatibilityFixture } from "../../../wopalspace/test/fixtures/compatibility/git-space"
import { scopedEnv } from "./fixture/process-env"

const node = "0c0d48ed-7292-491d-b4ce-0f881171cab1"
const planName = "2026-01-02-example"

/**
 * Real generated client over the trusted-local Worker: the ten new operations
 * must be usable through the installed contract, not only the service layer.
 */
test("generated local SDK drives the flow lifecycle and read-only queries", async () => {
  const fixture = createCompatibilityFixture(join(tmpdir(), "ellamaka-sdk-queries-"))
  const restoreEnv = scopedEnv({
    GIT_CONFIG_GLOBAL: fixture.env.GIT_CONFIG_GLOBAL,
    GIT_CONFIG_NOSYSTEM: fixture.env.GIT_CONFIG_NOSYSTEM,
    GIT_AUTHOR_NAME: fixture.env.GIT_AUTHOR_NAME,
    GIT_AUTHOR_EMAIL: fixture.env.GIT_AUTHOR_EMAIL,
    GIT_COMMITTER_NAME: fixture.env.GIT_COMMITTER_NAME,
    GIT_COMMITTER_EMAIL: fixture.env.GIT_COMMITTER_EMAIL,
  })
  const project = join(fixture.space, "projects", "app")
  mkdirSync(join(fixture.space, ".wopal-space", "plans", "app"), { recursive: true })
  mkdirSync(join(project, "docs", "proposals", "proposed", "architecture"), { recursive: true })
  writeFileSync(
    join(fixture.space, ".wopal-space", "plans", "app", `${planName}.md`),
    `# Example plan\n- **Format**: wopal-plan/v1\n- **Project ID**: projects/app\n- **Source**: issue:github.com/owner/repo#1\n\n## Implementation\n\n### Task one: Work\n- [x] Done\n`,
  )
  writeFileSync(
    join(project, "docs", "proposals", "proposed", "architecture", `${planName}.md`),
    `# Example proposal\nStatus: approved\n- **Class**: architecture\n`,
  )
  fixture.git(project, "init", "-q", "-b", "main")
  fixture.git(project, "remote", "add", "origin", "git@github.com:owner/repo.git")
  const before = fixture.snapshot()
  const gitFacts = () => {
    const after = fixture.snapshot()
    return {
      refs: after.refs,
      index: after.index,
      meta: after.meta,
      registry: after.registry,
      objectCount: Object.keys(after.objects).length,
    }
  }
  const baseline = gitFacts()
  const local = await createEllamakaLocalClient({ wopalHome: fixture.home, directory: fixture.space })
  try {
    const space = local.client.wopalSpace.space
    const created = await space.df.create({
      name: "demo-space",
      id: node,
      projectId: "projects/app",
      title: "Delivery",
      workflowMode: "plan",
      source: { kind: "issue", locator: "issue:github.com/owner/repo#1" },
      planIds: [planName],
      expectedRevision: null,
      confirm: true,
    })
    expect(created.error).toBeUndefined()
    expect(created.data?.nodeId).toBe(node)
    expect(created.data?.graph.revision).not.toBeNull()

    const started = await space.df.update({
      name: "demo-space",
      expectedRevision: created.data?.revision ?? null,
      changes: [
        {
          op: "node.patch",
          id: node,
          patch: {
            status: "implementing",
            targetBranch: "main",
            worktree: { relativePath: "projects/app", branch: "feature", baseCommit: "a".repeat(40) },
          },
        },
      ],
      confirm: true,
    })
    expect(started.data?.graph.nodes[0]?.status).toBe("implementing")

    const checking = await space.df.update({
      name: "demo-space",
      expectedRevision: started.data?.revision ?? null,
      changes: [{ op: "node.patch", id: node, patch: { status: "validating", reviewCommit: "b".repeat(40) } }],
      confirm: true,
    })
    expect(checking.data?.graph.nodes[0]?.status).toBe("validating")

    const finished = await space.df.update({
      name: "demo-space",
      expectedRevision: checking.data?.revision ?? null,
      changes: [
        {
          op: "node.patch",
          id: node,
          patch: {
            status: "done",
            reviewResult: { status: "passed" },
            userAcceptance: { status: "passed" },
            delivery: { outcome: "no-change" },
          },
        },
      ],
      confirm: true,
    })
    expect(finished.data?.graph.nodes[0]?.status).toBe("done")

    const status = await space.df.status({ name: "demo-space" })
    expect(status.data?.matchedNodeIds).toEqual([node])

    const plans = await space.plan.list({ name: "demo-space" })
    expect(plans.data?.items[0]?.planName).toBe(planName)
    expect(plans.data?.items[0]?.taskSummary).toEqual({ total: 1, completed: 1 })
    const plan = await space.plan.view({ name: "demo-space", projectId: "projects/app", planName })
    expect(plan.data?.document).toContain("Example plan")

    const proposals = await space.proposal.list({ name: "demo-space", projectId: "projects/app" })
    expect(proposals.data?.items[0]?.proposalName).toBe(planName)
    const proposal = await space.proposal.view({
      name: "demo-space",
      projectId: "projects/app",
      proposalName: planName,
    })
    expect(proposal.data?.sourceVersion.kind).toBe("content")

    const issues = await space.issue.list({ name: "demo-space" })
    expect(issues.data?.items).toEqual([])
    expect(issues.data?.failures.length).toBeGreaterThan(0)
    const scoped = await space.issue.list({ name: "demo-space", projectId: "projects/app" })
    expect(scoped.error).toBeDefined()
    const issue = await space.issue.view({ name: "demo-space", projectId: "projects/app", number: 1 })
    expect(issue.error).toBeDefined()

    const removed = await space.df.remove({
      name: "demo-space",
      id: node,
      expectedRevision: finished.data?.revision ?? null,
      reason: "completed",
      confirm: true,
    })
    expect(removed.data?.graph.nodes).toEqual([])
  } finally {
    await local.dispose()
    expect(gitFacts()).toEqual(baseline)
    expect(before.refs).toBe(fixture.snapshot().refs)
    fixture.dispose()
    restoreEnv()
  }
})
