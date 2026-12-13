export type FlowStatus = "pending" | "implementing" | "validating" | "done"
export type FlowSource = { kind: "proposal" | "issue" | "request"; locator: string }
export type FlowResult = { status: "passed" | "failed"; note?: string }
export type FlowWorktree = { relativePath: string; branch: string; baseCommit: string }
export type FlowDelivery = {
  outcome: "merged" | "pr" | "no-change"
  landedCommit?: string | null
  prUrl?: string
  note?: string
}
export type FlowNode = {
  id: string
  title: string
  projectId: string
  workflowMode: "direct" | "plan"
  source: FlowSource
  planIds: string[]
  targetBranch: string | null
  worktree: FlowWorktree | null
  status: FlowStatus
  reviewCommit: string | null
  reviewResult: FlowResult | null
  userAcceptance: FlowResult | null
  delivery: FlowDelivery | null
}
export type FlowGraph = {
  schema: "wopal-flow-graph/v1"
  space: string
  revision: string | null
  nodes: FlowNode[]
  edges: { from: string; to: string; reason: string }[]
  groups: { id: string; title: string; goal: string; members: { nodeId: string; responsibility: string }[] }[]
}

export type FlowErrorCode =
  | "DF_GRAPH_INVALID"
  | "DF_NODE_CONFLICT"
  | "DF_TRANSITION_INVALID"
  | "DF_DEPENDENCY_UNSATISFIED"
  | "DF_REFERENCE_INVALID"
  | "DF_WORKTREE_CONFLICT"
  | "DF_LOCK_BUSY"
  | "DF_WRITE_FAILED"
  | "DF_NODE_NOT_FOUND"
  | "DF_REVISION_CONFLICT"
  | "DF_CONFIRM_REQUIRED"
export class FlowError extends Error {
  constructor(
    readonly code: FlowErrorCode,
    message: string,
  ) {
    super(message)
    this.name = "FlowError"
  }
}

const sha = /^[0-9a-f]{40}$/i
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const planName = /^[a-z0-9][a-z0-9._-]*$/
const nonempty = (s: unknown): s is string => typeof s === "string" && s.trim().length > 0
const fail = (code: FlowErrorCode, message: string): never => {
  throw new FlowError(code, message)
}

function validateNode(node: FlowNode): void {
  if (!uuid.test(node.id) || !nonempty(node.title) || !nonempty(node.projectId))
    fail("DF_REFERENCE_INVALID", "Invalid node identity")
  if (
    !["direct", "plan"].includes(node.workflowMode) ||
    !["pending", "implementing", "validating", "done"].includes(node.status)
  )
    fail("DF_TRANSITION_INVALID", "Invalid workflow mode or status")
  if (!node.source || !nonempty(node.source.locator)) fail("DF_REFERENCE_INVALID", "Invalid source")
  const source = node.source
  const validSource =
    source.kind === "proposal"
      ? source.locator.startsWith(`proposal:${node.projectId}:`) &&
        /^\d{4}-\d{2}-\d{2}-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(source.locator.slice(`proposal:${node.projectId}:`.length))
      : source.kind === "issue"
        ? /^issue:[^/\s]+\/[^/\s]+\/[^/#\s]+#[1-9][0-9]*$/.test(source.locator)
        : source.kind === "request" && /^request:\S+$/.test(source.locator)
  if (
    !validSource ||
    (node.projectId === ".wopal" && source.kind !== "proposal") ||
    (node.workflowMode === "plan" && source.kind === "request")
  )
    fail("DF_REFERENCE_INVALID", "Invalid source for project or workflow")
  if (
    !Array.isArray(node.planIds) ||
    node.planIds.some((id) => !planName.test(id)) ||
    new Set(node.planIds).size !== node.planIds.length ||
    (node.workflowMode === "direct" && node.planIds.length)
  )
    fail("DF_REFERENCE_INVALID", "Invalid plan identities")
  if (node.targetBranch !== null && !nonempty(node.targetBranch)) fail("DF_REFERENCE_INVALID", "Invalid target branch")
  if (node.worktree !== null) {
    const { relativePath, branch, baseCommit } = node.worktree
    const parts = typeof relativePath === "string" ? relativePath.split("/") : []
    if (
      !parts.length ||
      parts.some((p) => !/^[a-z0-9._-]+$/.test(p) || p === "." || p === "..") ||
      !(relativePath === node.projectId || (parts.length === 2 && parts[0] === ".worktrees")) ||
      !nonempty(branch) ||
      !sha.test(baseCommit)
    )
      fail("DF_REFERENCE_INVALID", "Invalid worktree identity")
  }
  if (node.reviewCommit !== null && !sha.test(node.reviewCommit)) fail("DF_REFERENCE_INVALID", "Invalid review commit")
  for (const result of [node.reviewResult, node.userAcceptance])
    if (
      result !== null &&
      (!result ||
        !["passed", "failed"].includes(result.status) ||
        (result.note !== undefined && typeof result.note !== "string"))
    )
      fail("DF_TRANSITION_INVALID", "Invalid conclusion")
  if (
    (node.status === "pending" || node.status === "implementing") &&
    (node.reviewResult !== null || node.userAcceptance !== null)
  )
    fail("DF_TRANSITION_INVALID", "Conclusions require validation")
  if (
    node.status !== "pending" &&
    (!node.targetBranch || !node.worktree || (node.workflowMode === "plan" && !node.planIds.length))
  )
    fail("DF_TRANSITION_INVALID", "Implementation facts missing")
  if (node.status !== "done" && node.delivery !== null)
    fail("DF_TRANSITION_INVALID", "Delivery is only valid when done")
  if (node.status === "done") {
    const d = node.delivery
    if (
      node.reviewResult?.status !== "passed" ||
      node.userAcceptance?.status !== "passed" ||
      !d ||
      !["merged", "pr", "no-change"].includes(d.outcome) ||
      (d.outcome === "merged" && !sha.test(d.landedCommit ?? "")) ||
      (d.outcome === "pr" && !nonempty(d.prUrl)) ||
      (d.outcome === "no-change" && d.landedCommit != null) ||
      (d.landedCommit != null && !sha.test(d.landedCommit))
    )
      fail("DF_TRANSITION_INVALID", "Completed delivery evidence missing or invalid")
  }
}

export function validateTransition(before: FlowNode, after: FlowNode): void {
  if (
    before.id !== after.id ||
    before.projectId !== after.projectId ||
    before.workflowMode !== after.workflowMode ||
    before.source.kind !== after.source.kind ||
    before.source.locator !== after.source.locator
  )
    fail("DF_TRANSITION_INVALID", "Immutable identity changed")
  if (before.status === "done" && JSON.stringify(before) !== JSON.stringify(after))
    fail("DF_TRANSITION_INVALID", "Completed nodes are locked")
  const allowed: Record<FlowStatus, FlowStatus[]> = {
    pending: ["pending", "implementing"],
    implementing: ["implementing", "validating"],
    validating: ["validating", "implementing", "done"],
    done: ["done"],
  }
  if (!allowed[before.status].includes(after.status)) fail("DF_TRANSITION_INVALID", "Invalid status transition")
  const scopeChanged =
    before.reviewCommit !== after.reviewCommit ||
    before.targetBranch !== after.targetBranch ||
    JSON.stringify([...before.planIds].sort()) !== JSON.stringify([...after.planIds].sort()) ||
    JSON.stringify(before.worktree) !== JSON.stringify(after.worktree)
  if (
    before.status === "validating" &&
    (scopeChanged || after.status === "implementing") &&
    (after.reviewResult !== null || after.userAcceptance !== null)
  )
    fail("DF_TRANSITION_INVALID", "Conclusions must be cleared")
  validateNode(after)
}

export function validateGraph(graph: FlowGraph): void {
  if (
    !graph ||
    graph.schema !== "wopal-flow-graph/v1" ||
    !nonempty(graph.space) ||
    !(graph.revision === null || nonempty(graph.revision)) ||
    !Array.isArray(graph.nodes) ||
    !Array.isArray(graph.edges) ||
    !Array.isArray(graph.groups)
  )
    fail("DF_GRAPH_INVALID", "Invalid graph")
  const record = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === "object" && !Array.isArray(value)
  for (const node of graph.nodes) {
    if (
      !record(node) ||
      typeof node.id !== "string" ||
      typeof node.title !== "string" ||
      typeof node.projectId !== "string" ||
      typeof node.workflowMode !== "string" ||
      typeof node.status !== "string" ||
      !record(node.source) ||
      typeof node.source.kind !== "string" ||
      typeof node.source.locator !== "string" ||
      !Array.isArray(node.planIds) ||
      node.planIds.some((value) => typeof value !== "string") ||
      !(node.targetBranch === null || typeof node.targetBranch === "string") ||
      !(node.reviewCommit === null || typeof node.reviewCommit === "string") ||
      !(
        node.worktree === null ||
        (record(node.worktree) &&
          typeof node.worktree.relativePath === "string" &&
          typeof node.worktree.branch === "string" &&
          typeof node.worktree.baseCommit === "string")
      ) ||
      !(node.reviewResult === null || record(node.reviewResult)) ||
      !(node.userAcceptance === null || record(node.userAcceptance)) ||
      !(node.delivery === null || record(node.delivery))
    )
      fail("DF_GRAPH_INVALID", "Invalid node shape")
  }
  for (const edge of graph.edges)
    if (
      !record(edge) ||
      typeof edge.from !== "string" ||
      typeof edge.to !== "string" ||
      typeof edge.reason !== "string"
    )
      fail("DF_GRAPH_INVALID", "Invalid edge shape")
  for (const group of graph.groups)
    if (
      !record(group) ||
      typeof group.id !== "string" ||
      typeof group.title !== "string" ||
      typeof group.goal !== "string" ||
      !Array.isArray(group.members) ||
      group.members.some(
        (member) => !record(member) || typeof member.nodeId !== "string" || typeof member.responsibility !== "string",
      )
    )
      fail("DF_GRAPH_INVALID", "Invalid group shape")
  const nodes = new Map<string, FlowNode>()
  const plans = new Set<string>()
  for (const node of graph.nodes) {
    validateNode(node)
    if (nodes.has(node.id)) fail("DF_NODE_CONFLICT", "Duplicate node")
    nodes.set(node.id, node)
    if (node.status !== "done")
      for (const plan of node.planIds) {
        const key = `${node.projectId}\0${plan}`
        if (plans.has(key)) fail("DF_NODE_CONFLICT", "Plan already belongs to an active delivery")
        plans.add(key)
      }
  }
  const links = new Set<string>()
  const outgoing = new Map<string, string[]>()
  for (const edge of graph.edges) {
    const from = nodes.get(edge.from),
      to = nodes.get(edge.to)
    if (!from || !to) throw new FlowError("DF_REFERENCE_INVALID", "Invalid graph edge")
    if (edge.from === edge.to || !nonempty(edge.reason) || links.has(`${edge.from}\0${edge.to}`))
      fail("DF_REFERENCE_INVALID", "Invalid graph edge")
    links.add(`${edge.from}\0${edge.to}`)
    outgoing.set(edge.from, [...(outgoing.get(edge.from) ?? []), edge.to])
    if (from.status !== "done" && to.status !== "pending") fail("DF_DEPENDENCY_UNSATISFIED", "Unfinished dependency")
  }
  const visiting = new Set<string>(),
    visited = new Set<string>()
  const visit = (id: string): void => {
    if (visiting.has(id)) fail("DF_REFERENCE_INVALID", "Cyclic dependencies")
    if (visited.has(id)) return
    visiting.add(id)
    for (const next of outgoing.get(id) ?? []) visit(next)
    visiting.delete(id)
    visited.add(id)
  }
  for (const id of nodes.keys()) visit(id)
  const groups = new Set<string>(),
    members = new Set<string>()
  for (const group of graph.groups) {
    if (
      !nonempty(group.id) ||
      !nonempty(group.title) ||
      !nonempty(group.goal) ||
      groups.has(group.id) ||
      !Array.isArray(group.members)
    )
      fail("DF_REFERENCE_INVALID", "Invalid group")
    groups.add(group.id)
    for (const member of group.members) {
      if (!nodes.has(member.nodeId) || !nonempty(member.responsibility) || members.has(member.nodeId))
        fail("DF_REFERENCE_INVALID", "Invalid group member")
      members.add(member.nodeId)
    }
  }
}
