import { alwaysAssembledPatterns } from "./assembly"
import { validateAssemblyTree } from "./assembly-ops"
import {
  computeEffectivePatterns,
  findMissingTemplatesFromTree,
  materializationPatternsFromTree,
  pruneSelections,
  readArchetypeFromTree,
  readAssemblyTree,
  readSpaceSchemaFromTree,
  readTreeFile,
  resolveSchemaName,
} from "./assembly-tree"
import { type GitRunner } from "./git"
import {
  applyPluginExclusions,
  declaredPluginNamesFromSettings,
  excludedPluginNames,
  spacePluginSpecs,
} from "./local-config"
import { mountPatternPaths, shadowedPaths } from "./selection"
import { requireWritableState } from "./snapshot"
import { checkSparseConsistency, listSparsePatterns } from "./sparse"

/** Project a committed tree using the registered Space's saved selections without changing either. */
export function projectAssemblyView(repo: string, space: string, commit: string, git: GitRunner) {
  const { state } = requireWritableState(space)
  const facts = readAssemblyTree(repo, commit, git)
  const manifest = readArchetypeFromTree(facts, state.type, git)
  const schema = resolveSchemaName(manifest)
  if (manifest.type !== state.type || schema !== state.schema) {
    throw new Error("Assembly tree requires a different Space type or schema")
  }
  const schemaModel = readSpaceSchemaFromTree(facts, schema, git)
  if (findMissingTemplatesFromTree(facts, schemaModel).length) {
    throw new Error("Assembly tree refers to missing schema templates")
  }
  const problems = validateAssemblyTree(git, repo, commit)
  const required = alwaysAssembledPatterns(manifest)
  const defaults = materializationPatternsFromTree(facts, manifest, required)
  if (problems.length || defaults.problems.length) {
    throw new Error(`Assembly tree cannot resolve: ${[...problems, ...defaults.problems].join("; ")}`)
  }
  const selected = pruneSelections(facts, state.type, state, git)
  const declared = declaredPluginNamesFromSettings(readTreeFile(facts, "config/settings.jsonc", git))
  const specs = applyPluginExclusions(
    spacePluginSpecs(declared, manifest),
    manifest,
    excludedPluginNames(selected.state.exclude),
  )
  const managed = Object.fromEntries(
    Object.entries(manifest.plugins).map(([section, plugins]) => [
      section,
      [...new Set([...plugins, ...declared(section)])],
    ]),
  )
  return {
    patterns: computeEffectivePatterns(
      defaults.patterns,
      required,
      mountPatternPaths(selected.state),
      shadowedPaths(selected.state),
    ),
    specs,
    managed,
    dropped: selected.dropped,
    files: facts.files,
    schemaModel,
  }
}

/** Confirm both the configured sparse patterns and the resulting checkout. */
export function assertAssemblyRanges(worktree: string, patterns: readonly string[], git: GitRunner) {
  const existing = listSparsePatterns(git, worktree).sort()
  if (
    JSON.stringify(existing) !== JSON.stringify([...patterns].sort()) ||
    !checkSparseConsistency(git, worktree, patterns).consistent
  ) {
    throw new Error("Ontology sparse checkout does not match the effective assembly")
  }
}

export { assertNoOperationInProgress } from "./assembly-ops"
export { alignSpaceConfig } from "./local-config"
export { applySparsePatterns } from "./sparse"
export type { GitRunner } from "./git"
