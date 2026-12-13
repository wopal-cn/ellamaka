import { realpathSync } from "node:fs"
import { isAbsolute, relative } from "node:path"

/**
 * Filesystem confinement shared by the development-flow and read-only query
 * domains.
 *
 * A Space root is the trusted boundary: every path these domains read or write
 * must resolve, after following every symlink, inside the *real* Space root.
 * Checking the raw joined path is not enough — a symlink may already redirect
 * `.wopal-space`, a project directory, `docs/products`, or `.wopal` outside the
 * Space, and no caller may read or write through it.
 */

/** True when `target` is `root` itself or a descendant of it. Both must be real paths. */
export function within(root: string, target: string): boolean {
  const path = relative(root, target)
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith("../") && !path.startsWith("..\\"))
}

/**
 * Report whether `target` resolves inside the already-resolved `root`.
 *
 * The caller resolves `root` once because it is the trusted anchor; when
 * `target` cannot be resolved there is no boundary to trust and the answer is
 * false.
 */
export function resolvesWithin(root: string, target: string): boolean {
  try {
    return within(root, realpathSync(target))
  } catch {
    return false
  }
}
