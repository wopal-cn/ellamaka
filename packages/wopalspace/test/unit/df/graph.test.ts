import { describe, expect, it } from "bun:test"
import { validateGraph, validateTransition, type FlowGraph, type FlowNode } from "../../../src/df/graph"

const node = (id: string, overrides: Partial<FlowNode> = {}): FlowNode => ({
  id,
  title: "Delivery",
  projectId: "projects/example",
  workflowMode: "direct",
  source: { kind: "request", locator: "request:example" },
  planIds: [],
  targetBranch: null,
  worktree: null,
  status: "pending",
  reviewCommit: null,
  reviewResult: null,
  userAcceptance: null,
  delivery: null,
  ...overrides,
})
const a = "0c0d48ed-7292-491d-b4ce-0f881171cab1"
const b = "0c0d48ed-7292-491d-b4ce-0f881171cab2"
const graph = (nodes: FlowNode[], edges: FlowGraph["edges"] = [], groups: FlowGraph["groups"] = []): FlowGraph => ({
  schema: "wopal-flow-graph/v1",
  space: "test",
  revision: null,
  nodes,
  edges,
  groups,
})
const ready = {
  targetBranch: "main",
  worktree: { relativePath: ".worktrees/example", branch: "feature", baseCommit: "a".repeat(40) },
}

describe("flow graph domain", () => {
  it("accepts a complete direct delivery lifecycle", () => {
    const pending = node(a)
    const implementing = { ...pending, ...ready, status: "implementing" as const }
    const validating = { ...implementing, status: "validating" as const, reviewCommit: "b".repeat(40) }
    const done = {
      ...validating,
      status: "done" as const,
      reviewResult: { status: "passed" as const },
      userAcceptance: { status: "passed" as const },
      delivery: { outcome: "merged" as const, landedCommit: "c".repeat(40) },
    }
    for (const item of [pending, implementing, validating, done]) validateGraph(graph([item]))
    validateTransition(pending, implementing)
    validateTransition(implementing, validating)
    validateTransition(validating, done)
  })

  it("accepts each delivery outcome with the evidence it requires", () => {
    const base = node(a, {
      ...ready,
      status: "done",
      reviewResult: { status: "passed" },
      userAcceptance: { status: "passed" },
    })
    for (const delivery of [
      { outcome: "merged" as const, landedCommit: "c".repeat(40) },
      { outcome: "pr" as const, prUrl: "https://example.test/pr/1" },
      { outcome: "no-change" as const },
    ])
      validateGraph(graph([{ ...base, delivery }]))
    for (const delivery of [
      { outcome: "merged" as const },
      { outcome: "pr" as const },
      { outcome: "no-change" as const, landedCommit: "c".repeat(40) },
    ])
      expect(() => validateGraph(graph([{ ...base, delivery }]))).toThrow()
  })

  it("accepts plan and ontology proposal deliveries through all four states", () => {
    for (const projectId of ["projects/example", ".wopal"]) {
      const pending = node(a, {
        projectId,
        workflowMode: "plan",
        source: { kind: "proposal", locator: `proposal:${projectId}:2026-12-02-example` },
        planIds: ["delivery"],
      })
      const implementing = { ...pending, ...ready, status: "implementing" as const }
      const validating = { ...implementing, status: "validating" as const }
      const done = {
        ...validating,
        status: "done" as const,
        reviewResult: { status: "passed" as const },
        userAcceptance: { status: "passed" as const },
        delivery: { outcome: "no-change" as const },
      }
      for (const current of [pending, implementing, validating, done]) validateGraph(graph([current]))
      validateTransition(pending, implementing)
      validateTransition(implementing, validating)
      validateTransition(validating, done)
    }
  })

  it("rejects cycles, dangling edges and duplicate group membership", () => {
    expect(() =>
      validateGraph(
        graph(
          [node(a), node(b)],
          [
            { from: a, to: b, reason: "one" },
            { from: b, to: a, reason: "two" },
          ],
        ),
      ),
    ).toThrow()
    expect(() => validateGraph(graph([node(a)], [{ from: a, to: b, reason: "missing" }]))).toThrow()
    expect(() =>
      validateGraph(
        graph(
          [node(a)],
          [],
          [
            { id: "one", title: "One", goal: "Goal", members: [{ nodeId: a, responsibility: "Build" }] },
            { id: "two", title: "Two", goal: "Goal", members: [{ nodeId: a, responsibility: "Test" }] },
          ],
        ),
      ),
    ).toThrow()
  })

  it("rejects invalid identity and evidence without mutating the graph", () => {
    for (const item of [
      node(a, { planIds: ["a"] }),
      node(a, { source: { kind: "proposal", locator: "proposal:projects/other:example" } }),
      node(a, { status: "done" }),
    ]) {
      const snapshot = graph([item])
      const before = JSON.stringify(snapshot)
      expect(() => validateGraph(snapshot)).toThrow()
      expect(JSON.stringify(snapshot)).toBe(before)
    }
  })

  it("requires canonical proposal identity including its complete date stem", () => {
    const source = { kind: "proposal" as const, locator: "proposal:projects/example:2026-12-02-example" }
    validateGraph(graph([node(a, { source })]))
    expect(() =>
      validateGraph(graph([node(a, { source: { ...source, locator: "proposal:projects/example:example" } })])),
    ).toThrow()
    expect(() =>
      validateGraph(
        graph([node(a, { source: { ...source, locator: "proposal:projects/example:2026-12-02-example.md" } })]),
      ),
    ).toThrow()
  })

  it("rejects delivery before done and stale early conclusions", () => {
    const pending = node(a)
    expect(() => validateGraph(graph([{ ...pending, reviewResult: { status: "passed" } }]))).toThrow()
    expect(() =>
      validateGraph(graph([{ ...pending, ...ready, status: "implementing", userAcceptance: { status: "passed" } }])),
    ).toThrow()
  })

  it("rejects missing plan facts, skipped transitions and changes to completed nodes", () => {
    const pending = node(a, {
      workflowMode: "plan",
      source: { kind: "issue", locator: "issue:github.com/example/repo#1" },
    })
    expect(() => validateTransition(pending, { ...pending, ...ready, status: "implementing" })).toThrow()
    expect(() => validateTransition(node(a), { ...node(a), ...ready, status: "validating" })).toThrow()
    const done = node(a, {
      ...ready,
      status: "done",
      reviewResult: { status: "passed" },
      userAcceptance: { status: "passed" },
      delivery: { outcome: "no-change" },
    })
    expect(() => validateTransition(done, { ...done, title: "Changed" })).toThrow()
  })

  it("keeps conclusions on plan reordering but not membership changes", () => {
    const before = node(a, {
      ...ready,
      workflowMode: "plan",
      source: { kind: "issue", locator: "issue:github.com/example/repo#1" },
      planIds: ["first", "second"],
      status: "validating",
      reviewResult: { status: "passed" },
      userAcceptance: { status: "passed" },
    })
    validateTransition(before, { ...before, planIds: ["second", "first"] })
    expect(() => validateTransition(before, { ...before, planIds: ["first"] })).toThrow()
  })

  it("reports corrupt persisted graph shapes with a stable graph error", () => {
    for (const malformed of [
      null,
      {},
      { ...graph([]), nodes: [null] },
      { ...graph([]), edges: [null] },
      { ...graph([]), groups: [null] },
    ]) {
      try {
        validateGraph(malformed as FlowGraph)
        throw new Error("Expected invalid graph")
      } catch (error) {
        expect((error as { code?: string }).code).toBe("DF_GRAPH_INVALID")
      }
    }
  })

  it("rejects malformed snapshots and invalid paths with stable errors", () => {
    for (const relativePath of [
      "/absolute",
      ".worktrees/Upper",
      ".worktrees/a/b",
      ".worktrees/../a",
      ".worktrees/a/",
      ".worktrees\\\\a",
    ]) {
      expect(() =>
        validateGraph(
          graph([node(a, { ...ready, worktree: { ...ready.worktree, relativePath }, status: "implementing" })]),
        ),
      ).toThrow()
    }
    expect(() =>
      validateGraph(graph([node(a, { source: { kind: "issue", locator: "issue:github.com/a/b#0" } })])),
    ).toThrow()
    expect(() =>
      validateGraph(
        graph([
          node(a, {
            ...ready,
            status: "done",
            reviewResult: { status: "passed" },
            userAcceptance: { status: "passed" },
            delivery: { outcome: "merged" },
          }),
        ]),
      ),
    ).toThrow()
  })

  it("rejects conflicting active plan identities and unfinished dependencies", () => {
    const first = node(a, {
      workflowMode: "plan",
      source: { kind: "issue", locator: "issue:github.com/example/repo#1" },
      planIds: ["plan"],
    })
    const second = node(b, { ...first, id: b })
    expect(() => validateGraph(graph([first, second]))).toThrow()
    expect(() =>
      validateGraph(
        graph([node(a), node(b, { ...ready, status: "implementing" })], [{ from: a, to: b, reason: "dependency" }]),
      ),
    ).toThrow()
  })

  it("invalidates conclusions for each reviewed field but not title", () => {
    const before = node(a, {
      ...ready,
      workflowMode: "plan",
      source: { kind: "issue", locator: "issue:github.com/example/repo#1" },
      planIds: ["first"],
      status: "validating",
      reviewCommit: "b".repeat(40),
      reviewResult: { status: "passed" },
      userAcceptance: { status: "passed" },
    })
    const changes: Partial<FlowNode>[] = [
      { reviewCommit: "c".repeat(40) },
      { targetBranch: "other" },
      { planIds: ["second"] },
      { worktree: { ...ready.worktree, branch: "other" } },
      { worktree: { ...ready.worktree, baseCommit: "c".repeat(40) } },
      { worktree: { ...ready.worktree, relativePath: ".worktrees/other" } },
    ]
    for (const change of changes) {
      expect(() => validateTransition(before, { ...before, ...change })).toThrow()
      validateTransition(before, { ...before, ...change, reviewResult: null, userAcceptance: null })
    }
    validateTransition(before, { ...before, title: "New title" })
    expect(() => validateTransition(before, { ...before, status: "implementing" })).toThrow()
    validateTransition(before, { ...before, status: "implementing", reviewResult: null, userAcceptance: null })
  })

  it("requires conclusions to be cleared when reviewed scope changes", () => {
    const before = node(a, {
      ...ready,
      status: "validating",
      reviewCommit: "b".repeat(40),
      reviewResult: { status: "passed" },
      userAcceptance: { status: "passed" },
    })
    expect(() => validateTransition(before, { ...before, targetBranch: "other" })).toThrow()
    expect(() =>
      validateTransition(before, {
        ...before,
        targetBranch: "other",
        status: "done",
        delivery: { outcome: "no-change" },
      }),
    ).toThrow()
    validateTransition(before, { ...before, title: "Renamed" })
    validateTransition(before, { ...before, targetBranch: "other", reviewResult: null, userAcceptance: null })
  })
})
