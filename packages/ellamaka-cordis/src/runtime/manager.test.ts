import { afterEach, describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { stringify as stringifyYaml } from "yaml"
import { initializeDshRuntime, type InitializeDshOptions, type ManagerDeps } from "./manager"
import {
  CLOSURE_READY_FILE,
  CLOSURE_READY_SCHEMA,
  detectCurrentHostPlatform,
  type PnpmRunContext,
} from "./materializer"
import { acquireDshHomeRuntimeAccess, prepareDshHome, readDshHomeState } from "./home-guard"
import { canonicalSerialize, type DshRuntimeManifestV1 } from "./manifest"
import { acquireHomeLock, releaseHomeLock } from "./home-lock"
import {
  closureDirForVersion,
  closureUsageLockForVersion,
  materializeLockForVersion,
  resolveDshLayout,
  resolveInstallAnchor,
} from "./status"
import { createPackageDshRuntimeApi } from "./loader"

const dirs: string[] = []

function tmpHome(): string {
  const dir = mkdtempSync(join(tmpdir(), "dsh-mgr-"))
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

function buildLockYaml(manifest: DshRuntimeManifestV1): {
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
    packages[key] = { resolution: { integrity: "sha512-test" } }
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

function writeSyntheticClosure(
  closureDir: string,
  manifest: DshRuntimeManifestV1,
  options?: { writeReadyMarker?: boolean; omitDshEntryPoint?: boolean },
): string {
  const platform = detectCurrentHostPlatform()
  const { lockYaml, hoistedLocations } = buildLockYaml(manifest)
  mkdirSync(join(closureDir, "node_modules"), { recursive: true })
  writeFileSync(
    join(closureDir, "package.json"),
    JSON.stringify({
      name: "ellamaka-dsh-closure",
      private: true,
      type: "module",
      dependencies: manifest.dependencies,
    }),
  )
  writeFileSync(join(closureDir, "runtime-manifest.json"), canonicalSerialize(manifest))
  writeFileSync(join(closureDir, "pnpm-lock.yaml"), lockYaml)
  writeFileSync(join(closureDir, "node_modules", ".modules.yaml"), stringifyYaml({ hoistedLocations }))

  for (const [name, version] of Object.entries(manifest.dependencies)) {
    const dest = join(closureDir, "node_modules", ...name.split("/"))
    mkdirSync(dest, { recursive: true })
    const body: Record<string, string> = { name, version }
    if (name === "@deepseek-ai/dsh" && !options?.omitDshEntryPoint) body.bin = "bin/dsh.js"
    writeFileSync(join(dest, "package.json"), JSON.stringify(body))
  }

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

  return resolveInstallAnchor(closureDir.replace(/\/dsh\/closures\/[^/]+$/, ""), manifest).path
}

function fakeRunPnpm(
  manifest: DshRuntimeManifestV1,
  hook?: (ctx: PnpmRunContext) => void | Promise<void>,
): ManagerDeps["runPnpm"] {
  return async (ctx) => {
    if (hook) await hook(ctx)
    writeSyntheticClosure(ctx.closureDir, manifest)
  }
}

function testDeps(hook?: (ctx: PnpmRunContext) => void | Promise<void>, manifest = MANIFEST): { deps: ManagerDeps } {
  return {
    deps: {
      fetch: async () => ({ status: 200, ok: true }),
      nodeExecutable: process.execPath,
      runPnpm: fakeRunPnpm(manifest, hook),
    },
  }
}

function makeBaseOptions(home: string, overrides: Partial<InitializeDshOptions> = {}): InitializeDshOptions {
  return {
    wopalHome: home,
    logFile: join(home, "logs", "dsh.log"),
    entry: "serve",
    manifest: MANIFEST,
    usesElectronNode: true,
    ...overrides,
    deps: {
      fetch: async () => ({ status: 200, ok: true }),
      nodeExecutable: process.execPath,
      resolveRuntime: () => createPackageDshRuntimeApi(),
      ...overrides.deps,
    },
  }
}

function seedClosure(home: string): string {
  return seedClosureAt(home, MANIFEST)
}

function seedClosureAt(home: string, manifest: DshRuntimeManifestV1): string {
  const closureDir = closureDirForVersion(home, manifest.dependencies["@deepseek-ai/dsh"])
  writeSyntheticClosure(closureDir, manifest, { writeReadyMarker: true })
  return resolveInstallAnchor(home, manifest).path
}

describe("initializeDshRuntime state machine", () => {
  test("ELLAMAKA_DSH_TOOLS=0 -> disabled with zero file access", async () => {
    const home = tmpHome()
    const options = makeBaseOptions(home, {
      deps: {
        fetch: async () => {
          throw new Error("must not fetch")
        },
      },
    })
    const status = await initializeDshRuntime({ ...options, env: { ELLAMAKA_DSH_TOOLS: "0" } })
    expect(status).toBe("disabled")
    expect(existsSync(resolveDshLayout(home).dshHome)).toBe(false)
  })

  test("ELLAMAKA_DSH_TOOLS=0 -> no log file, no parent dir, clean stderr (B-02)", async () => {
    const home = tmpHome()
    const logFile = join(home, "logs", "dsh.log")
    const origWrite = process.stderr.write.bind(process.stderr)
    const written: string[] = []
    ;(process.stderr as { write: (s: string) => boolean }).write = (chunk) => {
      written.push(chunk)
      return true
    }
    try {
      const status = await initializeDshRuntime({
        ...makeBaseOptions(home),
        logFile,
        env: { ELLAMAKA_DSH_TOOLS: "0" },
      })
      expect(status).toBe("disabled")
      expect(written.filter((s) => s.includes("[dsh]"))).toEqual([])
      expect(existsSync(logFile)).toBe(false)
      expect(existsSync(join(home, "logs"))).toBe(false)
    } finally {
      ;(process.stderr as { write: (s: string) => boolean }).write = origWrite
    }
  })

  test("target closure already materialised -> ready without any network fetch", async () => {
    const home = tmpHome()
    seedClosure(home)
    const fetchSpy = async () => {
      throw new Error("must not fetch")
    }
    const status = await initializeDshRuntime(makeBaseOptions(home, { deps: { fetch: fetchSpy } }))
    expect(status).toBe("ready")
  })

  test("missing closure -> hold lock, run pnpm, verify, activate, ready", async () => {
    const home = tmpHome()
    const status = await initializeDshRuntime(makeBaseOptions(home, testDeps()))
    expect(status).toBe("ready")
    const closureDir = closureDirForVersion(home, "0.3.0-rc.1")
    expect(existsSync(closureDir)).toBe(true)
    expect(existsSync(join(closureDir, CLOSURE_READY_FILE))).toBe(true)
    expect(existsSync(join(closureDir, "node_modules", "@deepseek-ai", "dsh", "package.json"))).toBe(true)
  })

  test("closure failure happens before Home state is created", async () => {
    const home = tmpHome()
    const status = await initializeDshRuntime(
      makeBaseOptions(home, {
        deps: {
          runPnpm: async () => {
            throw new Error("download failed")
          },
        },
      }),
    )
    expect(status).toBe("degraded")
    const layout = resolveDshLayout(home)
    expect(existsSync(layout.homeDir)).toBe(false)
    expect(existsSync(layout.stateDir)).toBe(false)
  })

  test("activation failure after the 5 -> 6 automatic migration keeps generation 6 and the user data", async () => {
    const home = tmpHome()
    expect((await prepareDshHome({ wopalHome: home, closureVersion: 5 })).ok).toBe(true)
    const layout = resolveDshLayout(home)
    mkdirSync(layout.homeDir, { recursive: true })
    writeFileSync(join(layout.homeDir, "user-data"), "preserve")

    seedClosureAt(home, MANIFEST)
    const status = await initializeDshRuntime(
      makeBaseOptions(home, {
        deps: {
          fetch: async () => {
            throw new Error("must not fetch")
          },
          resolveLoader: () => {
            throw new Error("loader broken")
          },
        },
      }),
    )
    expect(status).toBe("degraded")
    expect(await readDshHomeState(home)).toMatchObject({ kind: "managed", closureVersion: 6 })
    // Nothing needed conversion, so the automatic step took no backup and wrote nothing.
    expect(existsSync(layout.backupsDir)).toBe(false)
    expect(readFileSync(join(layout.homeDir, "user-data"), "utf8")).toBe("preserve")
  })

  test("pnpm failure -> degraded and never overwrites a different DSH version closure", async () => {
    const home = tmpHome()
    const otherManifest: DshRuntimeManifestV1 = {
      ...MANIFEST,
      dependencies: { "@deepseek-ai/dsh": "0.2.2-rc.3", "@deepseek-ai/cordis": "4.2.0" },
    }
    const existingAnchor = seedClosureAt(home, otherManifest)
    const status = await initializeDshRuntime(
      makeBaseOptions(home, {
        deps: {
          runPnpm: async () => {
            throw new Error("pnpm exploded")
          },
        },
      }),
    )
    expect(status).toBe("degraded")
    expect(existsSync(existingAnchor)).toBe(true)
  })

  test("damaged closure (anchor missing) is treated as missing and repaired via pnpm", async () => {
    const home = tmpHome()
    const closureDir = closureDirForVersion(home, "0.3.0-rc.1")
    writeSyntheticClosure(closureDir, MANIFEST, { writeReadyMarker: true })
    rmSync(join(closureDir, "node_modules", "@deepseek-ai", "dsh", "package.json"))

    const status = await initializeDshRuntime(makeBaseOptions(home, testDeps()))
    expect(status).toBe("ready")
    expect(existsSync(join(closureDir, "node_modules", "@deepseek-ai", "dsh", "package.json"))).toBe(true)
  })

  test("concurrent calls: one materialises, the other shares single-flight work then resolves ready", async () => {
    const home = tmpHome()
    let runCount = 0
    const gated = fakeRunPnpm(MANIFEST, () => {
      runCount++
    })
    const options = makeBaseOptions(home, { deps: { runPnpm: gated } })
    const [a, b] = await Promise.all([initializeDshRuntime(options), initializeDshRuntime(options)])
    expect(a).toBe("ready")
    expect(b).toBe("ready")
    expect(runCount).toBe(1)
  })

  test("idempotent: two sequential calls both resolve ready", async () => {
    const home = tmpHome()
    const options = makeBaseOptions(home, testDeps())
    expect(await initializeDshRuntime(options)).toBe("ready")
    expect(await initializeDshRuntime(options)).toBe("ready")
  })

  test("ready closure exposes an installAnchor that loader can resolve", async () => {
    const home = tmpHome()
    const status = await initializeDshRuntime(makeBaseOptions(home, testDeps()))
    expect(status).toBe("ready")
    expect(existsSync(resolveInstallAnchor(home, MANIFEST).path)).toBe(true)
  })

  test("verification failure (missing anchor) -> degraded with no ready marker", async () => {
    const home = tmpHome()
    const status = await initializeDshRuntime(
      makeBaseOptions(home, {
        deps: {
          runPnpm: async (ctx) => {
            writeSyntheticClosure(ctx.closureDir, MANIFEST)
            rmSync(join(ctx.closureDir, "node_modules", "@deepseek-ai", "dsh", "package.json"))
          },
        },
      }),
    )
    expect(status).toBe("degraded")
    expect(existsSync(join(closureDirForVersion(home, "0.3.0-rc.1"), CLOSURE_READY_FILE))).toBe(false)
  })

  test("verification failure (wrong dependency version) -> degraded with no ready marker", async () => {
    const home = tmpHome()
    const status = await initializeDshRuntime(
      makeBaseOptions(home, {
        deps: {
          runPnpm: async (ctx) => {
            writeSyntheticClosure(ctx.closureDir, MANIFEST)
            writeFileSync(
              join(ctx.closureDir, "node_modules", "@deepseek-ai", "cordis", "package.json"),
              JSON.stringify({ name: "@deepseek-ai/cordis", version: "9.9.9" }),
            )
          },
        },
      }),
    )
    expect(status).toBe("degraded")
    expect(existsSync(join(closureDirForVersion(home, "0.3.0-rc.1"), CLOSURE_READY_FILE))).toBe(false)
  })

  test("materialisation timeout -> degraded with no retry this launch", async () => {
    const home = tmpHome()
    const status = await initializeDshRuntime(
      makeBaseOptions(home, {
        deps: {
          runPnpm: async () => {
            await new Promise<void>(() => {})
          },
        },
        timeoutMs: 80,
      }),
    )
    expect(status).toBe("degraded")
    expect(existsSync(join(closureDirForVersion(home, "0.3.0-rc.1"), CLOSURE_READY_FILE))).toBe(false)
  })

  test("same-generation different DSH version while active degrades cleanly without clearing closure", async () => {
    const home = tmpHome()
    expect((await prepareDshHome({ wopalHome: home, closureVersion: 6 })).ok).toBe(true)
    const active = await acquireDshHomeRuntimeAccess({ wopalHome: home, closureVersion: 6, dshVersion: "0.2.2-rc.4" })
    expect(active.ok).toBe(true)
    try {
      const logFile = join(home, "logs", "conflict.log")
      const status = await initializeDshRuntime(makeBaseOptions(home, { logFile }))
      expect(status).toBe("degraded")
      expect(readFileSync(logFile, "utf8")).toContain("DSH_HOME_ACTIVE_VERSION_CONFLICT")
    } finally {
      if (active.ok) await active.lease.release()
    }
  })

  test("degrades when closure usage lock is held shared during a required install", async () => {
    const home = tmpHome()
    expect((await prepareDshHome({ wopalHome: home, closureVersion: 6 })).ok).toBe(true)
    const lockPath = closureUsageLockForVersion(home, "0.3.0-rc.1")
    const shared = await acquireHomeLock(lockPath, "shared", 200)
    expect(shared).not.toBeNull()
    try {
      const status = await initializeDshRuntime(makeBaseOptions(home))
      expect(status).toBe("degraded")
    } finally {
      if (shared) await releaseHomeLock(lockPath, shared)
    }
  })
})

describe("B-05: timeout must not abandon a running materialisation while releasing the lock", () => {
  test("call A times out -> degraded; call B (same version) shares in-flight promise while A holds the lock", async () => {
    const home = tmpHome()
    let gateCount = 0
    let releaseGate: () => void = () => {}
    const gatePromise = new Promise<void>((resolve) => {
      releaseGate = resolve
    })
    const gatedRun: ManagerDeps["runPnpm"] = async (ctx) => {
      gateCount++
      await gatePromise
      writeSyntheticClosure(ctx.closureDir, MANIFEST)
    }
    const options = makeBaseOptions(home, {
      deps: { runPnpm: gatedRun },
      timeoutMs: 60,
    })

    const a = await initializeDshRuntime(options)
    expect(a).toBe("degraded")
    expect(gateCount).toBe(1)
    const lockPath = materializeLockForVersion(home, "0.3.0-rc.1")
    expect(existsSync(lockPath)).toBe(true)

    const bPromise = initializeDshRuntime(options)
    // Drain microtasks/macrotasks via queueMicrotask / Promise.resolve instead of fixed delay:
    // the second single-flight call attaches synchronously to the in-flight map entry.
    await Promise.resolve()
    await Promise.resolve()
    expect(gateCount).toBe(1)
    expect(existsSync(lockPath)).toBe(true)

    releaseGate()
    expect(await bPromise).toBe("ready")
    expect(gateCount).toBe(1)
    expect(existsSync(lockPath)).toBe(false)
    expect(existsSync(join(closureDirForVersion(home, "0.3.0-rc.1"), CLOSURE_READY_FILE))).toBe(true)
  }, 20_000)

  test("timed-out caller returns degraded while failing durable work drains and clears ready marker", async () => {
    const home = tmpHome()
    let releaseGate: () => void = () => {}
    const gatePromise = new Promise<void>((resolve) => {
      releaseGate = resolve
    })
    let markSettled: () => void = () => {}
    const settledPromise = new Promise<void>((resolve) => {
      markSettled = resolve
    })
    const gatedFail: ManagerDeps["runPnpm"] = async () => {
      try {
        await gatePromise
        throw new Error("pnpm failed after gate")
      } finally {
        queueMicrotask(markSettled)
      }
    }
    const options = makeBaseOptions(home, {
      deps: { runPnpm: gatedFail },
      timeoutMs: 60,
    })
    const a = await initializeDshRuntime(options)
    expect(a).toBe("degraded")
    const lockPath = materializeLockForVersion(home, "0.3.0-rc.1")
    expect(existsSync(lockPath)).toBe(true)

    releaseGate()
    await settledPromise
    // Wait until the lockfile cleanup runs in `run`'s finally after `runPnpm` rejects.
    const lockDeadline = Date.now() + 2_000
    while (existsSync(lockPath) && Date.now() < lockDeadline) {
      await Promise.resolve()
    }
    expect(existsSync(lockPath)).toBe(false)
    expect(existsSync(join(closureDirForVersion(home, "0.3.0-rc.1"), CLOSURE_READY_FILE))).toBe(false)
  }, 20_000)
})

describe("B-06: loader failure degrades instead of crashing", () => {
  test("closure with a broken @deepseek-ai/dsh entry -> degraded, not ready", async () => {
    const home = tmpHome()
    writeSyntheticClosure(closureDirForVersion(home, "0.3.0-rc.1"), MANIFEST, {
      writeReadyMarker: true,
      omitDshEntryPoint: true,
    })
    const status = await initializeDshRuntime(makeBaseOptions(home))
    expect(status).toBe("degraded")
  })
})

describe("unified preparation seeds profiles idempotently", () => {
  test("honors DEBUG for runtime stage diagnostics", async () => {
    const home = tmpHome()
    seedClosure(home)
    const logFile = join(home, "logs", "dsh-runtime.log")

    expect(await initializeDshRuntime(makeBaseOptions(home, { logFile, logLevel: "DEBUG" }))).toBe("ready")
    expect(readFileSync(logFile, "utf8")).toContain("[DEBUG] [dsh] dsh.stage.resolve")
  })

  test("complete closure with missing profiles dir -> ready and profiles seeded", async () => {
    const home = tmpHome()
    seedClosure(home)
    const status = await initializeDshRuntime(makeBaseOptions(home))
    expect(status).toBe("ready")
    const layout = resolveDshLayout(home)
    expect(existsSync(join(layout.profileDir, "web", "package.json"))).toBe(true)
    expect(existsSync(join(layout.profileDir, "web", "cordis.patch.yml"))).toBe(true)
    expect(existsSync(join(layout.profileDir, "ellamaka-tools", "package.json"))).toBe(true)
    expect(existsSync(join(layout.profileDir, "node_modules"))).toBe(true)
  })

  test("existing user profile files are never overwritten during preparation", async () => {
    const home = tmpHome()
    seedClosure(home)
    const layout = resolveDshLayout(home)
    expect((await prepareDshHome({ wopalHome: home, closureVersion: MANIFEST.closureVersion })).ok).toBe(true)
    mkdirSync(join(layout.profileDir, "web"), { recursive: true })
    writeFileSync(join(layout.profileDir, "web", "cordis.patch.yml"), "- { id: user-tool, disabled: false }\n")
    const status = await initializeDshRuntime(makeBaseOptions(home))
    expect(status).toBe("ready")
    expect(readFileSync(join(layout.profileDir, "web", "cordis.patch.yml"), "utf8")).toBe(
      "- { id: user-tool, disabled: false }\n",
    )
  })
})
