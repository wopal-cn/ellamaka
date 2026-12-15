import { getFilename } from "@wopal/ellamaka-core/util/path"

/** Project label for the composer: the explicit name, else the directory basename. */
export const displayName = (project: { name?: string; worktree: string }) =>
  project.name || getFilename(project.worktree)
