import { mkdirSync, symlinkSync } from "node:fs"
import { join } from "node:path"

export function linkDevLaunchers(worktree: string) {
  const target = join(worktree, "packages/ellamaka-devtools/src")
  mkdirSync(target, { recursive: true })
  symlinkSync(join(import.meta.dir, "../../src/dev"), join(target, "dev"), "dir")
}
