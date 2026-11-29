import { systemGit, type GitRunner } from "../../../src/space/git"
import type { CompatibilityFixture } from "./git-space"

/**
 * Real Git boundary for the Space services under test. It reuses the shared
 * fixture environment so commits the service creates (assembly state, capability
 * adoption, sync merges) never depend on the developer's or the CI runner's
 * global Git configuration, and local remotes keep working through file://
 * transport. An explicit per-call environment still wins.
 */
export function spaceGit(fixture: CompatibilityFixture): GitRunner {
  const env = (extra?: Readonly<Record<string, string>>) => ({ ...fixture.env, ...extra })
  const capture = systemGit.capture
  const runner = (cwd: string, args: readonly string[], extra?: Readonly<Record<string, string>>) =>
    systemGit(cwd, args, env(extra))
  if (!capture) return runner
  return Object.assign(runner, {
    capture: (cwd: string, args: readonly string[], extra?: Readonly<Record<string, string>>) =>
      capture(cwd, args, env(extra)),
  })
}
