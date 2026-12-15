import pnpmMjs from "../../../../node_modules/pnpm/dist/pnpm.mjs" with { type: "file" }
import workerJs from "../../../../node_modules/pnpm/dist/worker.js" with { type: "file" }
import { MANAGED_PNPM_VERSION, registerEmbeddedPnpmAssets } from "@wopal/ellamaka-cordis/runtime/managed-pnpm"

/**
 * Register CLI-embedded `{pnpm.mjs, worker.js}` assets (`MANAGED_PNPM_VERSION`).
 *
 * This module MUST only be imported by CLI entry points (`src/index.ts`), never
 * by `src/node.ts` or `@wopal/ellamaka-cordis`, because Desktop sidecar builds
 * forbid `bun:` / asset-bundle side effects and ship pnpm via `extraResources`.
 */
registerEmbeddedPnpmAssets({
  version: MANAGED_PNPM_VERSION,
  pnpmMjsPath: pnpmMjs,
  workerJsPath: workerJs,
})
