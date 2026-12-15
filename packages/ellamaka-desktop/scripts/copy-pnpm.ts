import { copyFileSync, existsSync, mkdirSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, resolve } from "node:path"

const REQUIRED_FILES = ["pnpm.mjs", "worker.js"] as const

const req = createRequire(import.meta.url)
const pnpmDistDir = join(dirname(req.resolve("pnpm/package.json")), "dist")
const outDir = resolve(import.meta.dir, "..", "resources", "pnpm")

mkdirSync(outDir, { recursive: true })
for (const file of REQUIRED_FILES) {
  const src = join(pnpmDistDir, file)
  if (!existsSync(src)) {
    throw new Error(`Missing required pnpm bundle file: ${src}`)
  }
  copyFileSync(src, join(outDir, file))
}
console.log(`[copy-pnpm] copied ${REQUIRED_FILES.join(", ")} -> ${outDir}`)
