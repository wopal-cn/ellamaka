import { resolve } from "node:path"

/**
 * Monorepo root resolved from this script directory.
 *
 * `script/` lives at `packages/sdk/js/script`, so the root is four levels up.
 * Both the pre-release and the post-release verification entries share this
 * resolver so their `--repo` argument can never diverge.
 */
export const repoRoot = (): string => resolve(import.meta.dir, "../../../..")
