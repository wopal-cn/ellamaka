/** Preserve root-relative paths, including every nested node_modules segment. */
export function normalizeRuntimeLockPath(path: string): string | undefined {
  if (path.startsWith("node_modules/")) return path

  // Arborist can include an escaped staging prefix on symlinked temp paths.
  if (!path.startsWith("../")) return undefined
  const marker = path.indexOf("/node_modules/")
  return marker === -1 ? undefined : path.slice(marker + 1)
}
