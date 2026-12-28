import { randomUUID } from "node:crypto"
import {
  closeSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"
import {
  FlowError,
  validateGraph,
  validateTransition,
  type FlowGraph,
  type FlowNode,
  type FlowSource,
  type FlowStatus,
} from "./graph"
import { within } from "../fs-boundary"
import { validateFlowIdentities } from "./identity"

type Patch = {
  title?: string
  targetBranch?: string | null
  worktree?: FlowNode["worktree"]
  planIds?: readonly string[]
  status?: FlowStatus
  reviewCommit?: string | null
  reviewResult?: FlowNode["reviewResult"]
  userAcceptance?: FlowNode["userAcceptance"]
  delivery?: FlowNode["delivery"]
}
export type FlowChange =
  | { op: "node.patch"; id: string; patch: Patch }
  | { op: "edge.add"; from: string; to: string; reason: string }
  | { op: "edge.remove"; from: string; to: string }
  | {
      op: "group.set"
      group: {
        readonly id: string
        readonly title: string
        readonly goal: string
        readonly members: readonly { readonly nodeId: string; readonly responsibility: string }[]
      }
    }
  | { op: "group.remove"; id: string }
type Change = FlowChange
type Write = { expectedRevision: string | null; confirm: boolean }
type Create = Write & {
  id: string
  title: string
  projectId: string
  workflowMode: "direct" | "plan"
  source: FlowSource
  targetBranch?: string | null
  planIds?: readonly string[]
}
const isCode = (error: unknown, code: string): boolean =>
  typeof error === "object" && error !== null && "code" in error && error.code === code
const issue = (code: ConstructorParameters<typeof FlowError>[0], message: string): never => {
  throw new FlowError(code, message)
}

function releaseLock(path: string, token: string): void {
  try {
    if (readFileSync(path, "utf8") === token) unlinkSync(path)
  } catch (error) {
    if (!isCode(error, "ENOENT")) throw error
  }
}

export function createFlowService(options: { root: string; space: string }) {
  const root = realpathSync(options.root)
  const directory = join(root, ".wopal-space")
  const file = join(directory, "flow-graph.json")
  /**
   * The Graph may only live inside the real Space root. `.wopal-space` and the
   * Graph file are both checked after following symlinks, so a redirected
   * directory or a symlinked graph file can never be read or replaced outside
   * the Space. A missing directory keeps its previous meaning: reads are empty
   * and the first write initializes the file.
   */
  function guard(target: string): void {
    let real: string
    try {
      real = realpathSync(target)
    } catch (error) {
      if (!isCode(error, "ENOENT")) return issue("DF_REFERENCE_INVALID", "Graph location is not accessible")
      // On a concurrent atomic replacement, realpath may miss the old
      // entry while lstat already sees the new regular file. Only a symlink
      // can be dangling; resolve a newly observed entry before using it.
      let entry: ReturnType<typeof lstatSync>
      try {
        entry = lstatSync(target)
      } catch (statError) {
        if (isCode(statError, "ENOENT")) return
        return issue("DF_REFERENCE_INVALID", "Graph location is not accessible")
      }
      if (entry.isSymbolicLink()) return issue("DF_REFERENCE_INVALID", "Graph location is a dangling link")
      try {
        real = realpathSync(target)
      } catch {
        return issue("DF_REFERENCE_INVALID", "Graph location is not accessible")
      }
    }
    if (!within(root, real)) issue("DF_REFERENCE_INVALID", "Graph location escapes Space")
  }
  const empty = (): FlowGraph => ({
    schema: "wopal-flow-graph/v1",
    space: options.space,
    revision: null,
    nodes: [],
    edges: [],
    groups: [],
  })
  function read(): FlowGraph {
    guard(directory)
    guard(file)
    let bytes: string
    try {
      bytes = readFileSync(file, "utf8")
    } catch (error) {
      if (isCode(error, "ENOENT")) return empty()
      return issue("DF_GRAPH_INVALID", "Unable to read graph")
    }
    try {
      const graph: FlowGraph = JSON.parse(bytes)
      validateGraph(graph)
      if (graph.space !== options.space || graph.revision === null)
        return issue("DF_GRAPH_INVALID", "Graph belongs to another Space or has no revision")
      return graph
    } catch {
      return issue("DF_GRAPH_INVALID", "Graph is corrupted or unsupported")
    }
  }
  function locked<T>(operation: (assertLock: () => void) => T): T {
    guard(directory)
    guard(file)
    const path = file + ".lock"
    let fd: number
    try {
      fd = openSync(path, "wx", 0o600)
    } catch (error) {
      if (isCode(error, "EEXIST")) return issue("DF_LOCK_BUSY", "Graph lock is busy")
      return issue("DF_WRITE_FAILED", "Unable to acquire graph lock")
    }
    const token = randomUUID()
    try {
      writeFileSync(fd, token)
      return operation(() => {
        try {
          if (readFileSync(path, "utf8") === token) return
        } catch (error) {
          if (!isCode(error, "ENOENT")) throw error
        }
        issue("DF_LOCK_BUSY", "Graph lock ownership was lost")
      })
    } finally {
      closeSync(fd)
      releaseLock(path, token)
    }
  }
  function publish(graph: FlowGraph): FlowGraph {
    guard(directory)
    guard(file)
    const next = { ...graph, revision: randomUUID() }
    const temp = `${file}.${randomUUID()}.tmp`
    try {
      writeFileSync(temp, JSON.stringify(next, null, 2) + "\n", { flag: "wx", mode: 0o600 })
      renameSync(temp, file)
    } catch {
      try {
        unlinkSync(temp)
      } catch (error) {
        if (!isCode(error, "ENOENT")) throw error
      }
      return issue("DF_WRITE_FAILED", "Unable to write graph")
    }
    return next
  }
  function confirm(input: Write): void {
    if ((input as { confirm: unknown }).confirm !== true) issue("DF_CONFIRM_REQUIRED", "Confirmation required")
  }
  function revision(graph: FlowGraph, expected: string | null): void {
    if (graph.revision !== expected) issue("DF_REVISION_CONFLICT", "Graph revision changed")
  }
  return {
    status(filter: { nodeId?: string; projectId?: string; status?: FlowStatus } = {}) {
      const graph = read()
      const matched = graph.nodes.filter(
        (node) =>
          (!filter.nodeId || node.id === filter.nodeId) &&
          (!filter.projectId || node.projectId === filter.projectId) &&
          (!filter.status || node.status === filter.status),
      )
      const unsatisfied = matched.filter((node) =>
        graph.edges.some(
          (edge) => edge.to === node.id && graph.nodes.find((source) => source.id === edge.from)?.status !== "done",
        ),
      )
      return {
        graph,
        revision: graph.revision,
        matchedNodeIds: matched.map((node) => node.id),
        unsatisfiedNodeIds: unsatisfied.map((node) => node.id),
      }
    },
    create(input: Create) {
      confirm(input)
      return locked((assertLock) => {
        const graph = read()
        const existing = graph.nodes.find((node) => node.id === input.id)
        if (existing) {
          if (
            existing.projectId !== input.projectId ||
            existing.workflowMode !== input.workflowMode ||
            existing.source.kind !== input.source.kind ||
            existing.source.locator !== input.source.locator
          )
            return issue("DF_NODE_CONFLICT", "Node identity conflicts")
          return { graph, revision: graph.revision, nodeId: input.id, alreadyExists: true }
        }
        revision(graph, input.expectedRevision)
        const node: FlowNode = {
          id: input.id,
          projectId: input.projectId,
          title: input.title,
          workflowMode: input.workflowMode,
          source: input.source,
          planIds: [...(input.planIds ?? [])],
          targetBranch: input.targetBranch ?? null,
          worktree: null,
          status: "pending",
          reviewCommit: null,
          reviewResult: null,
          userAcceptance: null,
          delivery: null,
        }
        const candidate = { ...graph, nodes: [...graph.nodes, node] }
        validateGraph(candidate)
        validateFlowIdentities(options.root, candidate.nodes)
        assertLock()
        const saved = publish(candidate)
        return { graph: saved, revision: saved.revision, nodeId: input.id, alreadyExists: false }
      })
    },
    update(input: Write & { changes: readonly Change[] }) {
      confirm(input)
      return locked((assertLock) => {
        const graph = read()
        revision(graph, input.expectedRevision)
        if (graph.revision === null) return issue("DF_REVISION_CONFLICT", "Graph is not initialized")
        if (!Array.isArray(input.changes) || !input.changes.length)
          return issue("DF_REFERENCE_INVALID", "Changes required")
        const next: FlowGraph = structuredClone(graph)
        const patched = new Set<string>()
        for (const change of input.changes) {
          switch (change.op) {
            case "node.patch": {
              if (patched.has(change.id)) return issue("DF_NODE_CONFLICT", "Node patched twice")
              patched.add(change.id)
              const index = next.nodes.findIndex((node) => node.id === change.id)
              if (index < 0) return issue("DF_NODE_NOT_FOUND", "Node not found")
              const old = next.nodes[index]
              const allowed = new Set([
                "title",
                "targetBranch",
                "worktree",
                "planIds",
                "status",
                "reviewCommit",
                "reviewResult",
                "userAcceptance",
                "delivery",
              ])
              if (!change.patch || Object.keys(change.patch).some((key) => !allowed.has(key)))
                return issue("DF_REFERENCE_INVALID", "Invalid patch")
              const node = { ...old, ...change.patch }
              validateTransition(old, node)
              next.nodes[index] = node
              break
            }
            case "edge.add": {
              const source = graph.nodes.find((node) => node.id === change.from)
              const target = graph.nodes.find((node) => node.id === change.to)
              if (!source || !target) return issue("DF_REFERENCE_INVALID", "Edge endpoint missing")
              next.edges.push({ from: change.from, to: change.to, reason: change.reason })
              break
            }
            case "edge.remove": {
              const index = next.edges.findIndex((edge) => edge.from === change.from && edge.to === change.to)
              if (index < 0) return issue("DF_REFERENCE_INVALID", "Edge not found")
              next.edges.splice(index, 1)
              break
            }
            case "group.set": {
              const group = {
                id: change.group.id,
                title: change.group.title,
                goal: change.group.goal,
                members: change.group.members.map(
                  (member: { readonly nodeId: string; readonly responsibility: string }) => ({ ...member }),
                ),
              }
              const index = next.groups.findIndex((item) => item.id === group.id)
              if (index < 0) next.groups.push(group)
              else next.groups[index] = group
              break
            }
            case "group.remove": {
              const index = next.groups.findIndex((group) => group.id === change.id)
              if (index < 0) return issue("DF_REFERENCE_INVALID", "Group not found")
              next.groups.splice(index, 1)
              break
            }
            default:
              return issue("DF_REFERENCE_INVALID", "Unknown change")
          }
        }
        validateGraph(next)
        validateFlowIdentities(options.root, next.nodes)
        const changed = JSON.stringify(graph) !== JSON.stringify(next)
        assertLock()
        const saved = changed ? publish(next) : graph
        return { graph: saved, revision: saved.revision, changed }
      })
    },
    remove(input: Write & { id: string; reason: "completed" | "abandoned" }) {
      confirm(input)
      return locked((assertLock) => {
        const graph = read()
        revision(graph, input.expectedRevision)
        const node = graph.nodes.find((item) => item.id === input.id)
        if (!node) return issue("DF_NODE_NOT_FOUND", "Node not found")
        if (
          (input.reason === "completed" && node.status !== "done") ||
          (input.reason === "abandoned" && node.status === "done") ||
          !["completed", "abandoned"].includes(input.reason)
        )
          return issue("DF_TRANSITION_INVALID", "Invalid removal reason")
        if (input.reason === "abandoned" && graph.edges.some((edge) => edge.from === node.id))
          return issue("DF_DEPENDENCY_UNSATISFIED", "Active node has dependants")
        const next: FlowGraph = {
          ...graph,
          nodes: graph.nodes.filter((item) => item.id !== node.id),
          edges: graph.edges.filter((edge) => edge.from !== node.id && edge.to !== node.id),
          groups: graph.groups
            .map((group) => ({ ...group, members: group.members.filter((member) => member.nodeId !== node.id) }))
            .filter((group) => group.members.length),
        }
        validateGraph(next)
        assertLock()
        const saved = publish(next)
        return { graph: saved, revision: saved.revision, removedNodeId: node.id }
      })
    },
  }
}
