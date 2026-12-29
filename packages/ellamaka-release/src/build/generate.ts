import { join } from "node:path"
import { Script } from "../build-env"
import { catalogEnvironment, loadModelCatalog } from "./model-catalog"

export async function prepareModelCatalog(repoRoot: string): Promise<string> {
  const catalog = await loadModelCatalog({
    ...catalogEnvironment(process.env),
    snapshotPath: join(repoRoot, ".ci/models.json"),
    release: Script.release,
    warn: (message) => console.warn(`[generate] Warning: ${message}`),
  })
  return catalog.data
}
