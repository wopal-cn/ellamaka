// Test-owned temporary directories that clean themselves up when the file's
// tests finish.
//
// A test that calls mkdtemp owns the directory it creates and must remove it
// (TISO011). Repeating `const roots: string[] = []; afterAll(() => roots.forEach(rm))`
// in every file is noise and easy to forget. This helper keeps the ownership
// model in one place: `ownedTempDir(prefix)` creates under `os.tmpdir()` and
// records the directory, and `cleanupOwnedTempDirs()` removes everything this
// file created so far.
//
// Each test file registers the cleanup itself at module top level:
//
//   import { afterAll } from "bun:test"
//   import { ownedTempDir, cleanupOwnedTempDirs } from ".../temp-dir"
//   afterAll(cleanupOwnedTempDirs)
//
// The registration must sit at module top level, not inside the helper call:
// Bun treats an `afterAll` registered during `beforeAll` as belonging to the
// phase that just ran, which removes the directory before the tests use it,
// and a top-level registration inside this shared module only runs for the
// first file that imports it (module state is shared across files). Registering
// per file, at top level, is the one shape that works.
//
// It sits under `packages/ellamaka-core/test/lib/` and is imported by the owning
// package's test files directly, the same way `home-preload` and `git-env` are.
// It does not read `Global.Path`; the runner's TMPDIR (a run-owned root) decides
// where the directory actually lands.

import { mkdtempSync, rmSync } from "node:fs"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const created = new Set<string>()

/** Create a temp directory under `os.tmpdir()` that `cleanupOwnedTempDirs` removes. */
export function ownedTempDir(prefix: string): string {
  const root = mkdtempSync(path.join(os.tmpdir(), prefix))
  created.add(root)
  return root
}

/** Async variant of `ownedTempDir`. */
export async function ownedTempDirAsync(prefix: string): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  created.add(root)
  return root
}

/**
 * Remove every directory this file created. Register it at module top level:
 * `afterAll(cleanupOwnedTempDirs)`.
 */
export function cleanupOwnedTempDirs(): void {
  const roots = [...created]
  created.clear()
  for (const root of roots) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
}
