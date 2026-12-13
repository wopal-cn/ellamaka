import { afterEach, describe, expect, it } from "bun:test"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createCompatibilityFixture, type CompatibilityFixture } from "../../fixtures/compatibility/git-space"
import { spaceGit } from "../../fixtures/compatibility/space"
import { commitAssemblyState } from "../../../src/space/snapshot"
import { createFlowService } from "../../../src/df/service"

const fixtures: CompatibilityFixture[] = []
afterEach(() => {
  while (fixtures.length) fixtures.pop()?.dispose()
})
const id = "0c0d48ed-7292-491d-b4ce-0f881171cab1"

describe("flow graph Git isolation", () => {
  it("never stages or commits the runtime graph during a managed Space commit", () => {
    const value = createCompatibilityFixture(join(process.env.TMPDIR ?? "/tmp", "wopalspace-df-git-"), "clone")
    fixtures.push(value)
    const flow = createFlowService({ root: value.space, space: "demo-space" })
    mkdirSync(join(value.space, "projects", "app"), { recursive: true })
    value.git(join(value.space, "projects", "app"), "init", "-q", "-b", "main")
    flow.create({
      id,
      projectId: "projects/app",
      title: "Delivery",
      workflowMode: "direct",
      source: { kind: "request", locator: "request:example" },
      expectedRevision: null,
      confirm: true,
    })
    const git = spaceGit(value)
    const committed = commitAssemblyState(value.space, git, { message: "space state" })
    expect(committed.committed).toBe(true)
    const files = git(value.space, ["ls-tree", "-r", "--name-only", "HEAD"])
    expect(files).not.toContain("flow-graph.json")
    expect(files).not.toContain(".wopal-space/flow-graph.json")
    const status = git(value.space, ["status", "--porcelain"])
    expect(status).toContain(".wopal-space/flow-graph.json")
    // The lock and atomic temp files stay local too, never tracked.
    writeFileSync(join(value.space, ".wopal-space", "flow-graph.json.tmp"), "{}")
    expect(git(value.space, ["ls-files"])).not.toContain("flow-graph.json")
  })
})
