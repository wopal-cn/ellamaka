import { afterEach, describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { stringify as stringifyYaml } from "yaml"
import { acquireHomeLock, releaseHomeLock } from "./home-lock"
import type { DshRuntimeManifestV1 } from "./manifest"
import { canonicalSerialize } from "./manifest"
import {
  CLOSURE_READY_FILE,
  CLOSURE_READY_SCHEMA,
  ClosureInUseError,
  checkClosureIntegrity,
  detectCurrentHostPlatform,
  materializeClosure,
  validateClosureOnDisk,
  type MaterializeDeps,
  type PnpmRunContext,
} from "./materializer"
import { closureDirForVersion, closureUsageLockForVersion, resolveDshLayout, resolveInstallAnchor } from "./status"

const dirs: string[] = []

function tmpHome(): string {
  const dir = mkdtempSync(join(tmpdir(), "dsh-mat-"))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

const MANIFEST: DshRuntimeManifestV1 = {
  schema: "ellamaka.dsh-runtime/v1",
  closureVersion: 6,
  bridgeAbi: 1,
  dependencies: {
    "@deepseek-ai/dsh": "0.3.0-rc.1",
    "@deepseek-ai/cordis": "4.2.0",
  },
}

interface SyntheticGraph {
  readonly packages: Record<string, { version: string; os?: string[]; cpu?: string[]; libc?: string[] }>
  readonly snapshots: Record<
    string,
    {
      optional?: boolean
      dependencies?: Record<string, string>
      optionalDependencies?: Record<string, string>
    }
  >
  readonly importerDeps: Record<string, { specifier: string; version: string }>
}

function defaultSyntheticGraph(manifest: DshRuntimeManifestV1): SyntheticGraph {
  const dshVer = manifest.dependencies["@deepseek-ai/dsh"]
  const cordisVer = manifest.dependencies["@deepseek-ai/cordis"] ?? "4.2.0"
  return {
    importerDeps: {
      "@deepseek-ai/dsh": { specifier: dshVer, version: dshVer },
      "@deepseek-ai/cordis": { specifier: cordisVer, version: cordisVer },
    },
    packages: {
      [`@deepseek-ai/dsh@${dshVer}`]: { version: dshVer },
      [`@deepseek-ai/cordis@${cordisVer}`]: { version: cordisVer },
      "@deepseek-ai/dsh-scope@1.0.0": { version: "1.0.0" },
      "foreign-win32-only@1.0.0": { version: "1.0.0", os: ["win32"] },
    },
    snapshots: {
      [`@deepseek-ai/dsh@${dshVer}`]: {
        dependencies: { "@deepseek-ai/dsh-scope": "1.0.0" },
        optionalDependencies: { "foreign-win32-only": "1.0.0" },
      },
      [`@deepseek-ai/cordis@${cordisVer}`]: {},
      "@deepseek-ai/dsh-scope@1.0.0": {},
      "foreign-win32-only@1.0.0": { optional: true },
    },
  }
}

function buildLockYaml(graph: SyntheticGraph): string {
  return stringifyYaml({
    lockfileVersion: "9.0",
    importers: { ".": { dependencies: graph.importerDeps } },
    packages: Object.fromEntries(
      Object.entries(graph.packages).map(([k, v]) => [
        k,
        {
          resolution: { integrity: "sha512-stub" },
          ...(v.os ? { os: v.os } : {}),
          ...(v.cpu ? { cpu: v.cpu } : {}),
          ...(v.libc ? { libc: v.libc } : {}),
        },
      ]),
    ),
    snapshots: graph.snapshots,
  })
}

function writeSyntheticInstalledClosure(
  closureDir: string,
  manifest: DshRuntimeManifestV1,
  graph: SyntheticGraph,
  options?: { writeReadyMarker?: boolean; omitPackage?: string },
): void {
  const platform = detectCurrentHostPlatform()
  const lockYaml = buildLockYaml(graph)
  mkdirSync(join(closureDir, "node_modules"), { recursive: true })
  writeFileSync(
    join(closureDir, "package.json"),
    JSON.stringify({ name: "ellamaka-dsh-closure", dependencies: manifest.dependencies }),
  )
  writeFileSync(join(closureDir, "runtime-manifest.json"), canonicalSerialize(manifest))
  writeFileSync(join(closureDir, "pnpm-lock.yaml"), lockYaml)

  const hoistedLocations: Record<string, string[]> = {}
  for (const key of Object.keys(graph.snapshots)) {
    const at = key.lastIndexOf("@")
    const name = key.slice(0, at)
    const version = key.slice(at + 1)
    const pkgMeta = graph.packages[key]
    if (pkgMeta?.os && !pkgMeta.os.includes(platform.os)) continue
    if (options?.omitPackage === name) continue

    const relPath = join("node_modules", ...name.split("/"))
    hoistedLocations[key] = [relPath.replaceAll("\\", "/")]
    const dest = join(closureDir, relPath)
    mkdirSync(dest, { recursive: true })
    const body: Record<string, unknown> = { name, version }
    if (name === "@deepseek-ai/dsh") body.bin = "bin/dsh.js"
    writeFileSync(join(dest, "package.json"), JSON.stringify(body))
  }
  writeFileSync(join(closureDir, "node_modules", ".modules.yaml"), stringifyYaml({ hoistedLocations }))

  if (options?.writeReadyMarker) {
    const lockSha256 = createHash("sha256").update(lockYaml).digest("hex")
    writeFileSync(
      join(closureDir, CLOSURE_READY_FILE),
      canonicalSerialize({
        schema: CLOSURE_READY_SCHEMA,
        dshVersion: manifest.dependencies["@deepseek-ai/dsh"],
        dependencies: manifest.dependencies,
        platform: platform.os,
        arch: platform.arch,
        ...(platform.libc ? { libc: platform.libc } : {}),
        lockSha256,
      }),
    )
  }
}

function fakeDeps(options?: {
  onRun?: (ctx: PnpmRunContext) => Promise<void> | void
  graph?: SyntheticGraph
  manifest?: DshRuntimeManifestV1
}): MaterializeDeps {
  const manifest = options?.manifest ?? MANIFEST
  const graph = options?.graph ?? defaultSyntheticGraph(manifest)
  return {
    fetch: async () => ({ status: 200, ok: true }),
    nodeExecutable: process.execPath,
    runPnpm: async (ctx) => {
      if (options?.onRun) await options.onRun(ctx)
      writeSyntheticInstalledClosure(ctx.closureDir, manifest, graph)
    },
  }
}

describe("materializeClosure", () => {
  test("materialises closure into closures/<dshVersion>/ via pnpm with hoisted + auto-install-peers + ignore-scripts", async () => {
    const home = tmpHome()
    let seenArgs: readonly string[] = []
    let readyClearedBeforeRun = false

    const result = await materializeClosure({
      home,
      manifest: MANIFEST,
      deps: fakeDeps({
        onRun: (ctx) => {
          seenArgs = ctx.args
          readyClearedBeforeRun = !existsSync(join(ctx.closureDir, CLOSURE_READY_FILE))
        },
      }),
    })

    const closureDir = closureDirForVersion(home, "0.3.0-rc.1")
    expect(result.dshVersion).toBe("0.3.0-rc.1")
    expect(result.closureDir).toBe(closureDir)
    expect(result.anchor).toBe(resolveInstallAnchor(home, MANIFEST).path)
    expect(readyClearedBeforeRun).toBe(true)
    expect(seenArgs).toContain("install")
    expect(seenArgs).toContain("--ignore-scripts")
    expect(seenArgs).toContain("--config.node-linker=hoisted")
    expect(seenArgs).toContain("--config.auto-install-peers=true")
    expect(seenArgs).toContain(`--config.store-dir=${resolveDshLayout(home).storeDir}`)
    expect(existsSync(join(closureDir, CLOSURE_READY_FILE))).toBe(true)
    expect(existsSync(join(closureDir, "pnpm-lock.yaml"))).toBe(true)
    expect(existsSync(join(closureDir, "node_modules", ".modules.yaml"))).toBe(true)
    expect(existsSync(join(closureDir, "node_modules", "@deepseek-ai", "dsh-scope", "package.json"))).toBe(true)
  })

  test("clears .ellamaka-ready.json before in-place repair and recovers cleanly while keeping shared store", async () => {
    const home = tmpHome()
    const closureDir = closureDirForVersion(home, "0.3.0-rc.1")
    writeSyntheticInstalledClosure(closureDir, MANIFEST, defaultSyntheticGraph(MANIFEST), { writeReadyMarker: true })
    // Corrupt transitive dependency while updating manifest slightly to trigger in-place update
    rmSync(join(closureDir, "node_modules", "@deepseek-ai", "dsh-scope"), { recursive: true, force: true })

    const sharedStoreSeed = join(resolveDshLayout(home).storeDir, "v11", "sentinel")
    mkdirSync(dirname(sharedStoreSeed), { recursive: true })
    writeFileSync(sharedStoreSeed, "keep-store")

    let attempt = 0
    let readyExistedOnAttempt1 = true
    const result = await materializeClosure({
      home,
      manifest: MANIFEST,
      deps: {
        fetch: async () => ({ status: 200, ok: true }),
        nodeExecutable: process.execPath,
        runPnpm: async (ctx) => {
          attempt++
          if (attempt === 1) {
            readyExistedOnAttempt1 = existsSync(join(ctx.closureDir, CLOSURE_READY_FILE))
            throw new Error("incremental failure")
          }
          writeSyntheticInstalledClosure(ctx.closureDir, MANIFEST, defaultSyntheticGraph(MANIFEST))
        },
      },
    })

    expect(readyExistedOnAttempt1).toBe(false)
    expect(attempt).toBe(2)
    expect(existsSync(sharedStoreSeed)).toBe(true)
    expect(existsSync(join(result.closureDir, CLOSURE_READY_FILE))).toBe(true)
    expect(validateClosureOnDisk({ home, manifest: MANIFEST })).toBe(result.anchor)
  })

  test("failed install leaves no ready marker so next boot must repair", async () => {
    const home = tmpHome()
    const closureDir = closureDirForVersion(home, "0.3.0-rc.1")
    writeSyntheticInstalledClosure(closureDir, MANIFEST, defaultSyntheticGraph(MANIFEST), { writeReadyMarker: true })
    // Corrupt lock hash to force repair
    writeFileSync(join(closureDir, "pnpm-lock.yaml"), "corrupted: true\n")

    await expect(
      materializeClosure({
        home,
        manifest: MANIFEST,
        deps: {
          fetch: async () => ({ status: 200, ok: true }),
          nodeExecutable: process.execPath,
          runPnpm: async () => {
            throw new Error("offline")
          },
        },
      }),
    ).rejects.toThrow(/offline/)

    expect(existsSync(join(closureDir, CLOSURE_READY_FILE))).toBe(false)
    expect(validateClosureOnDisk({ home, manifest: MANIFEST })).toBeNull()
  })

  test("fails closed with DSH_CLOSURE_IN_USE without clearing ready marker when closure lock is held shared", async () => {
    const home = tmpHome()
    const closureDir = closureDirForVersion(home, "0.3.0-rc.1")
    writeSyntheticInstalledClosure(closureDir, MANIFEST, defaultSyntheticGraph(MANIFEST), { writeReadyMarker: true })
    const usageLock = closureUsageLockForVersion(home, "0.3.0-rc.1")
    const shared = await acquireHomeLock(usageLock, "shared", 200)
    expect(shared).not.toBeNull()

    try {
      let caught: unknown
      try {
        await materializeClosure({ home, manifest: MANIFEST, deps: fakeDeps() })
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(ClosureInUseError)
      expect((caught as ClosureInUseError).code).toBe("DSH_CLOSURE_IN_USE")
      expect(existsSync(join(closureDir, CLOSURE_READY_FILE))).toBe(true)
    } finally {
      if (shared) await releaseHomeLock(usageLock, shared)
    }
  })

  test("different DSH versions reside in independent closure directories without overwriting each other", async () => {
    const home = tmpHome()
    const v1Manifest: DshRuntimeManifestV1 = {
      ...MANIFEST,
      dependencies: { "@deepseek-ai/dsh": "0.2.2-rc.3", "@deepseek-ai/cordis": "4.2.0" },
    }
    const r1 = await materializeClosure({
      home,
      manifest: v1Manifest,
      deps: fakeDeps({ manifest: v1Manifest }),
    })
    const r2 = await materializeClosure({
      home,
      manifest: MANIFEST,
      deps: fakeDeps({ manifest: MANIFEST }),
    })

    expect(r1.closureDir).not.toBe(r2.closureDir)
    expect(validateClosureOnDisk({ home, manifest: v1Manifest })).toBe(r1.anchor)
    expect(validateClosureOnDisk({ home, manifest: MANIFEST })).toBe(r2.anchor)
  })
})

describe("validateClosureOnDisk & checkClosureIntegrity", () => {
  test("returns anchor for a verified closure and skips non-matching optional OS packages", async () => {
    const home = tmpHome()
    const closureDir = closureDirForVersion(home, "0.3.0-rc.1")
    writeSyntheticInstalledClosure(closureDir, MANIFEST, defaultSyntheticGraph(MANIFEST), { writeReadyMarker: true })
    const anchor = resolveInstallAnchor(home, MANIFEST).path
    expect(validateClosureOnDisk({ home, manifest: MANIFEST })).toBe(anchor)
    await expect(checkClosureIntegrity({ home, manifest: MANIFEST })).resolves.toBeUndefined()
  })

  test("fails closed when transitive package, ready marker, or lock hash is damaged", async () => {
    const home = tmpHome()
    const closureDir = closureDirForVersion(home, "0.3.0-rc.1")
    writeSyntheticInstalledClosure(closureDir, MANIFEST, defaultSyntheticGraph(MANIFEST), { writeReadyMarker: true })
    const anchor = resolveInstallAnchor(home, MANIFEST).path
    expect(validateClosureOnDisk({ home, manifest: MANIFEST })).toBe(anchor)

    // Removing a transitive package listed in pnpm-lock.yaml must invalidate closure
    rmSync(join(closureDir, "node_modules", "@deepseek-ai", "dsh-scope"), { recursive: true, force: true })
    expect(validateClosureOnDisk({ home, manifest: MANIFEST })).toBeNull()
    await expect(checkClosureIntegrity({ home, manifest: MANIFEST })).rejects.toThrow(/dsh-scope/)

    // Restoring package + changing pnpm-lock.yaml hash must also invalidate
    writeSyntheticInstalledClosure(closureDir, MANIFEST, defaultSyntheticGraph(MANIFEST), { writeReadyMarker: true })
    expect(validateClosureOnDisk({ home, manifest: MANIFEST })).toBe(anchor)
    writeFileSync(join(closureDir, "pnpm-lock.yaml"), `${readFileSync(join(closureDir, "pnpm-lock.yaml"), "utf8")}\n`)
    expect(validateClosureOnDisk({ home, manifest: MANIFEST })).toBeNull()

    // Deleting .ellamaka-ready.json must invalidate even if node_modules looks intact
    writeSyntheticInstalledClosure(closureDir, MANIFEST, defaultSyntheticGraph(MANIFEST), { writeReadyMarker: true })
    rmSync(join(closureDir, CLOSURE_READY_FILE))
    expect(validateClosureOnDisk({ home, manifest: MANIFEST })).toBeNull()
  })
})
