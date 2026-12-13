import { afterEach, describe, expect, it } from "bun:test"
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createCompatibilityFixture, type CompatibilityFixture } from "../../fixtures/compatibility/git-space"
import { createFlowService } from "../../../src/df/service"

const fixtures: CompatibilityFixture[] = []
afterEach(() => {
  while (fixtures.length) fixtures.pop()?.dispose()
})
function fixture() {
  const value = createCompatibilityFixture(join(process.env.TMPDIR ?? "/tmp", "wopalspace-df-service-"), "clone")
  fixtures.push(value)
  const project = join(value.space, "projects/app")
  mkdirSync(project, { recursive: true })
  value.git(project, "init", "-q", "-b", "main")
  return {
    value,
    service: createFlowService({ root: value.space, space: "demo-space" }),
    file: join(value.space, ".wopal-space/flow-graph.json"),
  }
}
const id = "0c0d48ed-7292-491d-b4ce-0f881171cab1"
const create = {
  id,
  projectId: "projects/app",
  title: "Example",
  workflowMode: "direct" as const,
  source: { kind: "request" as const, locator: "request:example" },
  expectedRevision: null,
  confirm: true,
}

describe("flow graph transactions", () => {
  it("initializes on create, preserves no-ops and removes abandoned nodes", () => {
    const { service } = fixture()
    expect(service.status().revision).toBeNull()
    const created = service.create(create)
    expect(created.alreadyExists).toBe(false)
    expect(created.revision).not.toBeNull()
    expect(service.create(create).alreadyExists).toBe(true)
    const unchanged = service.update({
      expectedRevision: created.revision,
      changes: [{ op: "node.patch", id, patch: { title: "Example" } }],
      confirm: true,
    })
    expect(unchanged.changed).toBe(false)
    expect(unchanged.revision).toBe(created.revision)
    const removed = service.remove({ id, expectedRevision: created.revision, reason: "abandoned", confirm: true })
    expect(removed.graph.nodes).toEqual([])
  })

  it("rejects adding an unsatisfied dependency while starting its target", () => {
    const { service, file } = fixture()
    const first = service.create(create)
    const secondId = "0c0d48ed-7292-491d-b4ce-0f881171cab2"
    const second = service.create({ ...create, id: secondId, expectedRevision: first.revision })
    const before = readFileSync(file, "utf8")
    expect(() =>
      service.update({
        expectedRevision: second.revision,
        confirm: true,
        changes: [
          { op: "edge.add", from: id, to: secondId, reason: "dependency" },
          {
            op: "node.patch",
            id: secondId,
            patch: {
              status: "implementing",
              targetBranch: "main",
              worktree: { relativePath: "projects/app", branch: "feature", baseCommit: "a".repeat(40) },
            },
          },
        ],
      }),
    ).toThrow()
    expect(readFileSync(file, "utf8")).toBe(before)
  })

  it("does not start a node when its final snapshot retains an unfinished dependency", () => {
    const { service, file, value } = fixture()
    const first = service.create(create)
    const secondId = "0c0d48ed-7292-491d-b4ce-0f881171cab2"
    const second = service.create({ ...create, id: secondId, expectedRevision: first.revision })
    mkdirSync(join(value.space, ".worktrees", "second"), { recursive: true })
    const worktree = { relativePath: "projects/app", branch: "one", baseCommit: "a".repeat(40) }
    const started = service.update({
      expectedRevision: second.revision,
      confirm: true,
      changes: [
        { op: "node.patch", id, patch: { status: "implementing", targetBranch: "main", worktree } },
        { op: "edge.add", from: id, to: secondId, reason: "dependency" },
      ],
    })
    const validating = service.update({
      expectedRevision: started.revision,
      confirm: true,
      changes: [{ op: "node.patch", id, patch: { status: "validating" } }],
    })
    const before = readFileSync(file, "utf8")
    expect(() =>
      service.update({
        expectedRevision: validating.revision,
        confirm: true,
        changes: [
          {
            op: "node.patch",
            id: secondId,
            patch: {
              status: "implementing",
              targetBranch: "main",
              worktree: { ...worktree, relativePath: ".worktrees/second", branch: "two" },
            },
          },
        ],
      }),
    ).toThrow()
    expect(readFileSync(file, "utf8")).toBe(before)
  })

  it("allows completing a dependency and starting its target in one atomic transaction", () => {
    const { service, file, value } = fixture()
    const first = service.create(create)
    const secondId = "0c0d48ed-7292-491d-b4ce-0f881171cab2"
    const second = service.create({ ...create, id: secondId, expectedRevision: first.revision })
    mkdirSync(join(value.space, ".worktrees", "second"), { recursive: true })
    const worktree = { relativePath: "projects/app", branch: "one", baseCommit: "a".repeat(40) }
    const started = service.update({
      expectedRevision: second.revision,
      confirm: true,
      changes: [{ op: "node.patch", id, patch: { status: "implementing", targetBranch: "main", worktree } }],
    })
    const validating = service.update({
      expectedRevision: started.revision,
      confirm: true,
      changes: [{ op: "node.patch", id, patch: { status: "validating" } }],
    })
    const before = readFileSync(file, "utf8")
    const updated = service.update({
      expectedRevision: validating.revision,
      confirm: true,
      changes: [
        {
          op: "node.patch",
          id,
          patch: {
            status: "done",
            reviewResult: { status: "passed" },
            userAcceptance: { status: "passed" },
            delivery: { outcome: "no-change" },
          },
        },
        { op: "edge.add", from: id, to: secondId, reason: "dependency" },
        {
          op: "node.patch",
          id: secondId,
          patch: {
            status: "implementing",
            targetBranch: "main",
            worktree: { ...worktree, relativePath: ".worktrees/second", branch: "two" },
          },
        },
      ],
    })
    expect(updated.graph.nodes.find((node) => node.id === secondId)?.status).toBe("implementing")
    expect(readFileSync(file, "utf8")).not.toBe(before)
  })

  it("does not allow removing and recreating an edge around the dependency gate", () => {
    const { service, file } = fixture()
    const first = service.create(create)
    const secondId = "0c0d48ed-7292-491d-b4ce-0f881171cab2"
    const second = service.create({ ...create, id: secondId, expectedRevision: first.revision })
    const started = service.update({
      expectedRevision: second.revision,
      confirm: true,
      changes: [
        {
          op: "node.patch",
          id: secondId,
          patch: {
            status: "implementing",
            targetBranch: "main",
            worktree: { relativePath: "projects/app", branch: "feature", baseCommit: "a".repeat(40) },
          },
        },
      ],
    })
    const bytes = readFileSync(file, "utf8")
    expect(() =>
      service.update({
        expectedRevision: started.revision,
        confirm: true,
        changes: [{ op: "edge.add", from: id, to: secondId, reason: "dependency" }],
      }),
    ).toThrow()
    expect(readFileSync(file, "utf8")).toBe(bytes)
  })

  it("preserves graph bytes when the lock path is occupied by a directory", () => {
    const { service, file } = fixture()
    const first = service.create(create)
    const before = readFileSync(file, "utf8")
    mkdirSync(file + ".lock")
    expect(() =>
      service.update({
        expectedRevision: first.revision,
        confirm: true,
        changes: [{ op: "node.patch", id, patch: { title: "New" } }],
      }),
    ).toThrow()
    expect(readFileSync(file, "utf8")).toBe(before)
  })

  it("clears nullable facts and replaces plan identity as whole sets", () => {
    const { service } = fixture()
    const first = service.create({
      ...create,
      workflowMode: "plan",
      source: { kind: "issue", locator: "issue:github.com/owner/repo#1" },
      planIds: ["one", "two"],
      targetBranch: "main",
    })
    const updated = service.update({
      expectedRevision: first.revision,
      confirm: true,
      changes: [{ op: "node.patch", id, patch: { targetBranch: null, planIds: ["three"] } }],
    })
    expect(updated.graph.nodes[0]?.targetBranch).toBeNull()
    expect(updated.graph.nodes[0]?.planIds).toEqual(["three"])
  })

  it("requires the literal true confirmation value", () => {
    const { service, file } = fixture()
    expect(() => service.create({ ...create, confirm: "yes" as unknown as boolean })).toThrow()
    expect(() => readFileSync(file, "utf8")).toThrow()
  })

  it("rejects node identity conflicts and preserves bytes after invalid changes", () => {
    const { service, file } = fixture()
    const first = service.create(create)
    const before = readFileSync(file, "utf8")
    expect(() => service.create({ ...create, projectId: "projects/other", expectedRevision: first.revision })).toThrow()
    expect(() =>
      service.update({
        expectedRevision: first.revision,
        confirm: true,
        changes: [{ op: "node.patch", id, patch: { status: "done" } }],
      }),
    ).toThrow()
    expect(readFileSync(file, "utf8")).toBe(before)
  })

  it("removes a completed dependency and retains the downstream node", () => {
    const { service } = fixture()
    const first = service.create(create)
    const other = "0c0d48ed-7292-491d-b4ce-0f881171cab2"
    const second = service.create({ ...create, id: other, expectedRevision: first.revision })
    const worktree = { relativePath: "projects/app", branch: "one", baseCommit: "a".repeat(40) }
    const started = service.update({
      expectedRevision: second.revision,
      confirm: true,
      changes: [
        { op: "node.patch", id, patch: { status: "implementing", targetBranch: "main", worktree } },
        { op: "edge.add", from: id, to: other, reason: "dependency" },
      ],
    })
    const checking = service.update({
      expectedRevision: started.revision,
      confirm: true,
      changes: [{ op: "node.patch", id, patch: { status: "validating" } }],
    })
    const done = service.update({
      expectedRevision: checking.revision,
      confirm: true,
      changes: [
        {
          op: "node.patch",
          id,
          patch: {
            status: "done",
            reviewResult: { status: "passed" },
            userAcceptance: { status: "passed" },
            delivery: { outcome: "no-change" },
          },
        },
      ],
    })
    const removed = service.remove({ id, expectedRevision: done.revision, confirm: true, reason: "completed" })
    expect(removed.graph.nodes.map((node) => node.id)).toEqual([other])
    expect(removed.graph.edges).toEqual([])
  })

  it("updates groups atomically and cleans them when removing their last member", () => {
    const { service } = fixture()
    const first = service.create(create)
    const grouped = service.update({
      expectedRevision: first.revision,
      confirm: true,
      changes: [
        {
          op: "group.set",
          group: { id: "one", title: "One", goal: "Goal", members: [{ nodeId: id, responsibility: "Implement" }] },
        },
      ],
    })
    expect(grouped.graph.groups).toHaveLength(1)
    const removed = service.remove({ id, expectedRevision: grouped.revision, confirm: true, reason: "abandoned" })
    expect(removed.graph.groups).toEqual([])
  })

  it("rejects abandoning a node with dependants", () => {
    const { service, file } = fixture()
    const first = service.create(create)
    const other = "0c0d48ed-7292-491d-b4ce-0f881171cab2"
    const second = service.create({ ...create, id: other, expectedRevision: first.revision })
    const linked = service.update({
      expectedRevision: second.revision,
      confirm: true,
      changes: [{ op: "edge.add", from: id, to: other, reason: "dependency" }],
    })
    const bytes = readFileSync(file, "utf8")
    expect(() =>
      service.remove({ id, expectedRevision: linked.revision, confirm: true, reason: "abandoned" }),
    ).toThrow()
    expect(readFileSync(file, "utf8")).toBe(bytes)
    expect(service.status({ nodeId: other }).unsatisfiedNodeIds).toEqual([other])
  })

  it("refuses an uninitialized update even with a null revision", () => {
    const { service, file } = fixture()
    expect(() =>
      service.update({
        expectedRevision: null,
        confirm: true,
        changes: [{ op: "group.set", group: { id: "group", title: "Group", goal: "Goal", members: [] } }],
      }),
    ).toThrow()
    expect(() => readFileSync(file, "utf8")).toThrow()
  })

  it("performs a complete lifecycle and permits explicit null and plan replacement", () => {
    const { service } = fixture()
    const first = service.create({
      ...create,
      workflowMode: "plan",
      source: { kind: "issue", locator: "issue:github.com/owner/repo#1" },
      planIds: ["old"],
    })
    const worktree = { relativePath: "projects/app", branch: "feature", baseCommit: "a".repeat(40) }
    const started = service.update({
      expectedRevision: first.revision,
      confirm: true,
      changes: [
        { op: "node.patch", id, patch: { status: "implementing", targetBranch: "main", worktree, planIds: ["new"] } },
      ],
    })
    expect(started.graph.nodes[0]?.planIds).toEqual(["new"])
    const checking = service.update({
      expectedRevision: started.revision,
      confirm: true,
      changes: [{ op: "node.patch", id, patch: { status: "validating", reviewCommit: "b".repeat(40) } }],
    })
    const finished = service.update({
      expectedRevision: checking.revision,
      confirm: true,
      changes: [
        {
          op: "node.patch",
          id,
          patch: {
            status: "done",
            reviewResult: { status: "passed" },
            userAcceptance: { status: "passed" },
            delivery: { outcome: "merged", landedCommit: "c".repeat(40) },
          },
        },
      ],
    })
    expect(finished.graph.nodes[0]?.status).toBe("done")
    expect(
      service.remove({ id, expectedRevision: finished.revision, confirm: true, reason: "completed" }).graph.nodes,
    ).toEqual([])
  })

  it("does not publish if the lock is replaced while computing a change", () => {
    const { service, file } = fixture()
    const first = service.create(create)
    const bytes = readFileSync(file, "utf8")
    const changes = [
      {
        op: "node.patch" as const,
        id,
        patch: {
          get title() {
            writeFileSync(file + ".lock", "replacement")
            return "Changed"
          },
        },
      },
    ]
    expect(() => service.update({ expectedRevision: first.revision, changes, confirm: true })).toThrow()
    expect(readFileSync(file, "utf8")).toBe(bytes)
  })

  it("does not rebuild a graph that disappears after a known revision", () => {
    const { service, file } = fixture()
    const first = service.create(create)
    const hidden = file + ".saved"
    const bytes = readFileSync(file, "utf8")
    writeFileSync(hidden, bytes)
    unlinkSync(file)
    expect(() =>
      service.update({
        expectedRevision: first.revision,
        confirm: true,
        changes: [{ op: "node.patch", id, patch: { title: "Changed" } }],
      }),
    ).toThrow()
    expect(() => readFileSync(file, "utf8")).toThrow()
    expect(readFileSync(hidden, "utf8")).toBe(bytes)
  })

  it("rejects revision, confirmation and corrupt snapshots without changing bytes", () => {
    const { service, file } = fixture()
    const created = service.create(create)
    const bytes = readFileSync(file, "utf8")
    expect(() =>
      service.update({
        expectedRevision: null,
        changes: [{ op: "node.patch", id, patch: { title: "New" } }],
        confirm: true,
      }),
    ).toThrow()
    expect(() =>
      service.remove({ id, expectedRevision: created.revision, reason: "abandoned", confirm: false }),
    ).toThrow()
    expect(readFileSync(file, "utf8")).toBe(bytes)
    writeFileSync(file, "{broken")
    expect(() => service.status()).toThrow()
    expect(() => service.create(create)).toThrow()
    expect(readFileSync(file, "utf8")).toBe("{broken")
  })

  it("does not clear a lock that was replaced during a transaction", () => {
    const { service, file } = fixture()
    const first = service.create(create)
    const lock = file + ".lock"
    const changes = [
      {
        op: "node.patch" as const,
        id,
        patch: {
          get title() {
            writeFileSync(lock, "replacement")
            return "Changed"
          },
        },
      },
    ]
    expect(() => service.update({ expectedRevision: first.revision, changes, confirm: true })).toThrow()
    expect(readFileSync(lock, "utf8")).toBe("replacement")
  })

  it("serializes competing independent writers without losing updates", async () => {
    const { service, value } = fixture()
    service.create(create)
    const runner = join(value.root, "flow-writer.ts")
    writeFileSync(
      runner,
      `const [moduleUrl, root, id] = process.argv.slice(2)\nconst { createFlowService } = await import(moduleUrl!)\nconst flow = createFlowService({ root, space: "demo-space" })\nfor (let n = 0; n < 10000; n++) {\n  const revision = flow.status().revision\n  try { flow.create({ id, projectId: "projects/app", title: id, workflowMode: "direct", source: { kind: "request", locator: "request:parallel" }, expectedRevision: revision, confirm: true }); process.exit(0) }\n  catch (error) { if (!["DF_LOCK_BUSY", "DF_REVISION_CONFLICT"].includes(error.code)) throw error }\n}\nprocess.exit(1)\n`,
    )
    const moduleUrl = new URL("../../../src/df/service.ts", import.meta.url).href
    const ids = Array.from(
      { length: 4 },
      (_, index) => `0c0d48ed-7292-491d-b4ce-0f881171ca${(index + 20).toString(16)}`,
    )
    const children = ids.map((nodeId) =>
      Bun.spawn({ cmd: [process.execPath, runner, moduleUrl, value.space, nodeId], stdout: "pipe", stderr: "pipe" }),
    )
    try {
      const results = await Promise.all(
        children.map(async (child) => ({ code: await child.exited, stderr: await new Response(child.stderr).text() })),
      )
      expect(results).toEqual(ids.map(() => ({ code: 0, stderr: "" })))
      expect(
        service
          .status()
          .graph.nodes.map((node) => node.id)
          .sort(),
      ).toEqual([id, ...ids].sort())
    } finally {
      for (const child of children) if (child.exitCode === null) child.kill()
      await Promise.all(children.map((child) => child.exited))
    }
  })

  it("readers observe only complete snapshots while another process writes", async () => {
    const { service, value } = fixture()
    service.create(create)
    const runner = join(value.root, "flow-snapshot-writer.ts")
    writeFileSync(
      runner,
      `const [moduleUrl, root, id] = process.argv.slice(2)\nconst { createFlowService } = await import(moduleUrl!)\nconst flow = createFlowService({ root, space: "demo-space" })\nfor (let n = 0; n < 250; n++) { const revision = flow.status().revision; flow.update({ expectedRevision: revision, changes: [{ op: "node.patch", id, patch: { title: "Version " + n } }], confirm: true }); process.stdout.write("updated\\n") }\n`,
    )
    const moduleUrl = new URL("../../../src/df/service.ts", import.meta.url).href
    const child = Bun.spawn({
      cmd: [process.execPath, runner, moduleUrl, value.space, id],
      stdout: "pipe",
      stderr: "pipe",
    })
    let reads = 0
    try {
      for await (const chunk of child.stdout) {
        const snapshot = service.status()
        expect(snapshot.graph.nodes).toHaveLength(1)
        expect(snapshot.revision).toBe(snapshot.graph.revision)
        reads += chunk.length
      }
      const code = await child.exited
      const stderr = await new Response(child.stderr).text()
      expect({ code, stderr }).toEqual({ code: 0, stderr: "" })
      expect(reads).toBeGreaterThan(0)
      expect(service.status().graph.nodes[0]?.title).toBe("Version 249")
    } finally {
      if (child.exitCode === null) child.kill()
      await child.exited
    }
  })

  it("never takes an existing lock", () => {
    const { service, file } = fixture()
    writeFileSync(file + ".lock", "other")
    expect(() => service.create(create)).toThrow()
    expect(readFileSync(file + ".lock", "utf8")).toBe("other")
  })
})

describe("flow graph boundary confinement", () => {
  it("rejects a graph file that a symlink redirects outside the Space", () => {
    const value = createCompatibilityFixture(join(process.env.TMPDIR ?? "/tmp", "wopalspace-df-escape-"), "clone")
    fixtures.push(value)
    const outside = join(value.root, "outside")
    mkdirSync(outside, { recursive: true })
    const escaped = {
      schema: "wopal-flow-graph/v1",
      space: "demo-space",
      revision: "outside-revision",
      nodes: [],
      edges: [],
      groups: [],
    }
    writeFileSync(join(outside, "flow-graph.json"), JSON.stringify(escaped))
    // Replace the real `.wopal-space` with a link to a directory outside the Space.
    unlinkSync(join(value.space, ".wopal-space/space-meta.json"))
    const { rmSync, symlinkSync } = require("node:fs") as typeof import("node:fs")
    rmSync(join(value.space, ".wopal-space"), { recursive: true, force: true })
    symlinkSync(outside, join(value.space, ".wopal-space"))
    const service = createFlowService({ root: value.space, space: "demo-space" })
    // Reading must not surface an outside graph, and writing must not touch it.
    expect(() => service.status()).toThrow(/escapes Space/)
    expect(() =>
      service.create({
        id,
        projectId: "projects/app",
        title: "Example",
        workflowMode: "direct",
        source: { kind: "request", locator: "request:example" },
        expectedRevision: null,
        confirm: true,
      }),
    ).toThrow(/escapes Space/)
    expect(JSON.parse(readFileSync(join(outside, "flow-graph.json"), "utf8"))).toEqual(escaped)
  })
})

describe("flow graph dangling link", () => {
  it("rejects a graph path that is a dangling symlink instead of replacing it", () => {
    const value = createCompatibilityFixture(join(process.env.TMPDIR ?? "/tmp", "wopalspace-df-dangling-"), "clone")
    fixtures.push(value)
    const outside = join(value.root, "outside")
    mkdirSync(outside, { recursive: true })
    const target = join(outside, "not-created.json")
    const { symlinkSync, lstatSync, readFileSync } = require("node:fs") as typeof import("node:fs")
    // The fixture starts without a graph file, so the path is free for the link.
    symlinkSync(target, join(value.space, ".wopal-space/flow-graph.json"))
    const service = createFlowService({ root: value.space, space: "demo-space" })
    expect(() => service.status()).toThrow(/dangling link/)
    expect(() =>
      service.create({
        id,
        projectId: "projects/app",
        title: "Example",
        workflowMode: "direct",
        source: { kind: "request", locator: "request:example" },
        expectedRevision: null,
        confirm: true,
      }),
    ).toThrow(/dangling link/)
    // The link itself and the absent target are unchanged.
    expect(lstatSync(join(value.space, ".wopal-space/flow-graph.json")).isSymbolicLink()).toBe(true)
    expect(() => readFileSync(target)).toThrow()
  })
})
