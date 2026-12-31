import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { environmentPaths, type EnvironmentPaths } from "../../src/dev/environment"
import type { ProcessRecord } from "../../src/dev/processes"
import type { Registration } from "../../src/dev/services"

export function serviceFixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ellamaka-dev-services-")))
  mkdirSync(join(root, ".wopal-space"))
  const paths = environmentPaths(root, "qa")
  return { root, paths, [Symbol.dispose]: () => rmSync(root, { recursive: true, force: true }) }
}

export function registration(
  paths: EnvironmentPaths,
  service: Registration["service"],
  processes: ProcessRecord[],
  listeners: Registration["listeners"] = [],
  extra: Partial<Registration> = {},
): Registration {
  return {
    version: 1,
    service,
    worktree: paths.owner,
    branch: "fixture",
    commit: "0".repeat(40),
    options: { debug: false, cdpDebug: false },
    processes,
    listeners,
    operation: null,
    ...extra,
  }
}
