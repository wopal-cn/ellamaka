/**
 * DSH test fixture: seed a complete version-keyed pnpm closure under a temp
 * `$WOPAL_HOME` so the unified Runtime Manager's fast path hits and
 * `createDshRuntimeApi` resolves `@deepseek-ai/*` modules from it.
 */
import { createHash } from "node:crypto"
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { stringify as stringifyYaml } from "yaml"
import { InstallationChannel, InstallationVersion } from "@wopal/ellamaka-core/installation/version"
import {
  CLOSURE_READY_FILE,
  CLOSURE_READY_SCHEMA,
  DEFAULT_DSH_RUNTIME_MANIFEST,
  MANAGED_NODE_VERSION,
  canonicalSerialize,
  detectCurrentHostPlatform,
  managedNodeAsset,
  managedNodePaths,
  resolveInstallAnchor,
} from "@wopal/ellamaka-cordis/runtime"

/** The real `@deepseek-ai/*` tree shipped with the cordis package. */
const CORDIS_DEEPSEEK_AI_DIR = dirname(dirname(require.resolve("@deepseek-ai/dsh/package.json")))

function buildMinimalPnpmLock(manifest: { dependencies: Record<string, string> }): {
  lockYaml: string
  hoistedLocations: Record<string, string[]>
} {
  const importerDeps: Record<string, { specifier: string; version: string }> = {}
  const packages: Record<string, Record<string, unknown>> = {}
  const snapshots: Record<string, Record<string, unknown>> = {}
  const hoistedLocations: Record<string, string[]> = {}

  for (const [name, version] of Object.entries(manifest.dependencies)) {
    importerDeps[name] = { specifier: version, version }
    const key = `${name}@${version}`
    packages[key] = { resolution: { integrity: "sha512-test-fixture" } }
    snapshots[key] = {}
    hoistedLocations[key] = [`node_modules/${name}`]
  }

  return {
    lockYaml: stringifyYaml({
      lockfileVersion: "9.0",
      importers: { ".": { dependencies: importerDeps } },
      packages,
      snapshots,
    }),
    hoistedLocations,
  }
}

/**
 * Seed a complete version-keyed pnpm closure for the default manifest under a
 * temp `wopalHome`. Returns the install anchor path.
 */
export function seedDshClosure(wopalHome: string): string {
  const manifest = DEFAULT_DSH_RUNTIME_MANIFEST
  const anchor = resolveInstallAnchor(wopalHome, manifest)
  const closureDir = join(wopalHome, "dsh", "closures", anchor.genId)
  const nodeModules = join(closureDir, "node_modules")
  mkdirSync(nodeModules, { recursive: true })
  symlinkSync(CORDIS_DEEPSEEK_AI_DIR, join(nodeModules, "@deepseek-ai"), "dir")
  for (const name of Object.keys(manifest.dependencies)) {
    if (name.startsWith("@deepseek-ai/")) continue
    const target = join(nodeModules, name)
    mkdirSync(dirname(target), { recursive: true })
    symlinkSync(dirname(require.resolve(`${name}/package.json`)), target, "dir")
  }
  writeFileSync(
    join(closureDir, "package.json"),
    JSON.stringify({ name: "ellamaka-dsh-closure", private: true, type: "module", dependencies: manifest.dependencies }),
  )
  writeFileSync(join(closureDir, "runtime-manifest.json"), canonicalSerialize(manifest))

  const { lockYaml, hoistedLocations } = buildMinimalPnpmLock(manifest)
  writeFileSync(join(closureDir, "pnpm-lock.yaml"), lockYaml)
  writeFileSync(join(nodeModules, ".modules.yaml"), stringifyYaml({ hoistedLocations }))

  const platform = detectCurrentHostPlatform()
  const lockSha256 = createHash("sha256").update(lockYaml).digest("hex")
  writeFileSync(
    join(closureDir, CLOSURE_READY_FILE),
    canonicalSerialize({
      schema: CLOSURE_READY_SCHEMA,
      dshVersion: anchor.genId,
      dependencies: manifest.dependencies,
      platform: platform.os,
      arch: platform.arch,
      ...(platform.libc ? { libc: platform.libc } : {}),
      lockSha256,
    }),
  )
  seedManagedNodeFixture(wopalHome)
  return anchor.path
}

/**
 * Seed a verified managed Node 24.22.3 record + lightweight executable stub
 * under a temp `wopalHome` so offline CLI tests that exercise preparation
 * without `usesElectronNode: true` never hit the network.
 */
export function seedManagedNodeFixture(wopalHome: string): void {
  const asset = managedNodeAsset()
  if (!asset || process.platform === "win32") return
  const paths = managedNodePaths({ wopalHome })
  mkdirSync(dirname(paths.executable), { recursive: true })
  const script = `#!/bin/sh\nif [ "$1" = "--version" ]; then\n  echo "v${MANAGED_NODE_VERSION}"\n  exit 0\nfi\nexec node "$@"\n`
  writeFileSync(paths.executable, script, "utf8")
  chmodSync(paths.executable, 0o755)
  const executableSha256 = createHash("sha256").update(Buffer.from(script, "utf8")).digest("hex")
  writeFileSync(
    paths.record,
    JSON.stringify(
      {
        schema: "ellamaka.dsh-managed-node/v1",
        version: MANAGED_NODE_VERSION,
        platform: process.platform,
        arch: process.arch,
        source: `https://nodejs.org/dist/v${MANAGED_NODE_VERSION}/${asset.path}`,
        archiveSha256: asset.sha256,
        executableSha256,
        owners: [{ product: "ellamaka-cli", version: InstallationVersion, channel: InstallationChannel }],
      },
      null,
      2,
    ) + "\n",
    "utf8",
  )
}
