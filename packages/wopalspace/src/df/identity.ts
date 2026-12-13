import { realpathSync, statSync } from "node:fs"
import { isAbsolute, join, relative } from "node:path"
import { listSpaceProjectIdentities } from "../space"
import { FlowError, type FlowNode } from "./graph"

function confined(root: string, target: string): boolean {
  const path = relative(root, target)
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith("../"))
}

/**
 * Resolve a worktree reference to its real directory inside the Space.
 *
 * The reference must be a real directory: a regular file, a symlink chain that
 * escapes the Space, or a missing path is not a worktree. Checking the resolved
 * path alone would accept a file, which no Git worktree can be.
 */
function resolveDirectory(root: string, relativePath: string): string {
  let real: string
  try {
    real = realpathSync(join(root, relativePath))
  } catch {
    throw new FlowError("DF_REFERENCE_INVALID", "Directory is not accessible")
  }
  if (!confined(root, real)) throw new FlowError("DF_REFERENCE_INVALID", "Directory escapes Space")
  let directory: boolean
  try {
    directory = statSync(real).isDirectory()
  } catch {
    throw new FlowError("DF_REFERENCE_INVALID", "Directory is not accessible")
  }
  if (!directory) throw new FlowError("DF_REFERENCE_INVALID", "Worktree is not a directory")
  return real
}

export function validateFlowIdentities(spaceRoot: string, nodes: FlowNode[]): void {
  const root = realpathSync(spaceRoot)
  const projects = listSpaceProjectIdentities(root)
  /** Every registered identity, including the reserved ontology identity, mapped to its real directory. */
  const identities = new Map<string, string>()
  const seen = new Set<string>()
  const claim = (id: string, real: string, conflict: string): void => {
    if (seen.has(real)) throw new FlowError("DF_REFERENCE_INVALID", conflict)
    seen.add(real)
    identities.set(id, real)
  }
  for (const item of projects)
    claim(item.id, resolveDirectory(root, item.path), "Project identities alias the same directory")
  if (nodes.some((node) => node.projectId === ".wopal"))
    claim(".wopal", resolveDirectory(root, ".wopal"), "Ontology identity aliases a project directory")
  const occupied: { path: string; projectId: string; branch: string }[] = []
  for (const node of nodes) {
    const project = identities.get(node.projectId)
    if (!project) throw new FlowError("DF_REFERENCE_INVALID", "Project is not registered")
    if (node.status === "done" || !node.worktree) continue
    const actual = resolveDirectory(root, node.worktree.relativePath)
    if (node.worktree.relativePath === node.projectId) {
      if (actual !== project) throw new FlowError("DF_REFERENCE_INVALID", "Worktree differs from project")
    } else {
      const worktrees = resolveDirectory(root, ".worktrees")
      if (!confined(worktrees, actual) || actual === worktrees)
        throw new FlowError("DF_REFERENCE_INVALID", "Worktree escapes worktrees root")
    }
    if (
      occupied.some(
        (other) =>
          confined(other.path, actual) ||
          confined(actual, other.path) ||
          (other.projectId === node.projectId && other.branch === node.worktree?.branch),
      )
    )
      throw new FlowError("DF_WORKTREE_CONFLICT", "Worktree already occupied")
    occupied.push({ path: actual, projectId: node.projectId, branch: node.worktree.branch })
  }
}
