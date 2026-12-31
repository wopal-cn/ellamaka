import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { environmentPaths } from "../../src/dev/environment"

export function processFixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ellamaka-dev-processes-")))
  const space = join(root, "space")
  mkdirSync(join(space, ".wopal-space"), { recursive: true })
  const paths = environmentPaths(space, "qa")
  return { root, space, paths, [Symbol.dispose]: () => rmSync(root, { recursive: true, force: true }) }
}
