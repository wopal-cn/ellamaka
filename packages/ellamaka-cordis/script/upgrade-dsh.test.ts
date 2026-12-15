import { describe, expect, it } from "bun:test"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import {
  computePublishedFrontier,
  HomeGenerationError,
  type PublishedFrontier,
} from "../src/runtime/home-generation.ts"
import {
  UpgradeArgumentError,
  mergeMinimumReleaseAgeExcludes,
  planUpgrade,
  runUpgrade,
  type UpgradeDeps,
  type UpgradePlan,
  type UpgradeStep,
  writeEngineVersionFile,
  writeGenerationFile,
} from "./upgrade-dsh.ts"

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..")
const packageJsonPath = "packages/ellamaka-cordis/package.json"
const gatewayJsonPath = "packages/dsh-llm-wopal-gateway/package.json"
const closureVersionPath = "packages/ellamaka-cordis/src/runtime/closure-version.ts"

const FRONTIER_VERSION = "0.2.2-rc.3"

function frontierOf(generation: number, version = FRONTIER_VERSION): PublishedFrontier {
  return computePublishedFrontier([
    {
      product: "ellamaka-cli",
      tag: "ellamaka-cli-v2.0.10",
      commit: "0".repeat(40),
      generation,
      engineVersion: version,
    },
  ])
}

function plan(overrides: Partial<Parameters<typeof planUpgrade>[0]> = {}): UpgradePlan {
  return planUpgrade({
    currentVersion: FRONTIER_VERSION,
    targetVersion: FRONTIER_VERSION,
    currentGeneration: 5,
    decidedGeneration: 5,
    frontier: frontierOf(5),
    manifestsConsistent: true,
    ...overrides,
  })
}

describe("planUpgrade", () => {
  it("rejects a non-exact version", () => {
    expect(() => plan({ targetVersion: "^0.3.0" })).toThrow(UpgradeArgumentError)
    expect(() => plan({ targetVersion: "latest" })).toThrow(UpgradeArgumentError)
  })

  it("rejects a downgrade", () => {
    expect(() => plan({ currentVersion: "0.3.0-rc.1", targetVersion: "0.2.2-rc.3" })).toThrow(UpgradeArgumentError)
  })

  it("rejects a decided generation below the published frontier", () => {
    expect(() => plan({ frontier: frontierOf(6), decidedGeneration: 5 })).toThrow(HomeGenerationError)
  })

  it("is a no-op when version, decided generation, and manifest are aligned", () => {
    const result = plan()
    expect(result.mode).toBe("noop")
    expect(result.targetGeneration).toBe(5)
    expect(result.steps).toEqual(["check", "test-tools"])
  })

  it("keeps the same generation when an explicit decision keeps generation unchanged", () => {
    const result = plan({ targetVersion: "0.3.0-rc.1", decidedGeneration: 5 })
    expect(result.mode).toBe("full")
    expect(result.generationBumped).toBe(false)
    expect(result.steps).toEqual(["write-engine-version", "generate-manifest", "install", "check", "test-tools"])
  })

  it("bumps generation and runs the full pipeline when the decided generation increases", () => {
    const result = plan({ targetVersion: "0.3.0-rc.1", decidedGeneration: 6 })
    expect(result.mode).toBe("full")
    expect(result.generationBumped).toBe(true)
    expect(result.targetGeneration).toBe(6)
    expect(result.steps).toEqual([
      "write-engine-version",
      "write-generation",
      "generate-manifest",
      "install",
      "check",
      "test-tools",
    ])
  })

  it("repairs manifest/generation drift without reinstalling", () => {
    const result = plan({ manifestsConsistent: false, decidedGeneration: 6 })
    expect(result.mode).toBe("generation-only")
    expect(result.steps).toEqual(["write-generation", "generate-manifest", "check", "test-tools"])
  })
})

interface Harness {
  deps: UpgradeDeps
  calls: UpgradeStep[]
  state: { version: string; generation: number }
}

function harness(
  options: {
    failAt?: UpgradeStep
    generation?: number
    decidedGeneration?: number
    frontier?: PublishedFrontier
    manifestsConsistent?: boolean
  } = {},
): Harness {
  const calls: UpgradeStep[] = []
  const state = {
    version: FRONTIER_VERSION,
    generation: options.generation ?? 5,
  }
  const frontier = options.frontier ?? frontierOf(5)
  const decidedGeneration = options.decidedGeneration ?? 6
  const failAt = options.failAt

  const step = (name: UpgradeStep, run: () => void) => {
    calls.push(name)
    if (failAt === name) throw new Error(`injected failure at ${name}`)
    run()
  }

  const deps: UpgradeDeps = {
    plan: async (targetVersion) =>
      planUpgrade({
        currentVersion: state.version,
        targetVersion,
        currentGeneration: state.generation,
        decidedGeneration,
        frontier,
        manifestsConsistent: options.manifestsConsistent ?? true,
      }),
    writeEngineVersion: (version) => step("write-engine-version", () => void (state.version = version)),
    writeGeneration: (generation) => step("write-generation", () => void (state.generation = generation)),
    generateManifest: () => step("generate-manifest", () => {}),
    ageExemptions: (targetVersion) => [`@deepseek-ai/dsh@${targetVersion}`],
    install: () => step("install", () => {}),
    runCheck: () => step("check", () => {}),
    runToolTests: () => step("test-tools", () => {}),
    log: () => {},
  }
  return { deps, calls, state }
}

describe("runUpgrade", () => {
  it("rejects missing or malformed target with exit code 2", async () => {
    const { deps, calls } = harness()
    expect(await runUpgrade([], deps)).toBe(2)
    expect(await runUpgrade(["latest"], deps)).toBe(2)
    expect(calls).toEqual([])
  })

  it("prints the plan and touches nothing in dry-run mode", async () => {
    const { deps, calls } = harness()
    expect(await runUpgrade(["0.3.0-rc.1", "--dry-run"], deps)).toBe(0)
    expect(calls).toEqual([])
  })

  it("runs the step sequence for a full upgrade", async () => {
    const { deps, calls } = harness()
    expect(await runUpgrade(["0.3.0-rc.1"], deps)).toBe(0)
    expect(calls).toEqual([
      "write-engine-version",
      "write-generation",
      "generate-manifest",
      "install",
      "check",
      "test-tools",
    ])
  })

  it("reports failure with safe retry and manual recovery guidance", async () => {
    const { deps } = harness({ failAt: "install" })
    const logs: string[] = []
    deps.log = (line) => logs.push(line)

    expect(await runUpgrade(["0.3.0-rc.1"], deps)).toBe(1)
    const output = logs.join("\n")
    expect(output).toContain("失败: 安装依赖")
    expect(output).toContain("1) 直接重跑同一条命令：bun run dsh:upgrade 0.3.0-rc.1（目标代数仍为 6）")
    expect(output).toContain("dsh-home-generations.json")
    expect(output).not.toContain("dsh-runtime-lock.json")
  })
})

describe("temporary release-age exemptions and artifact writers", () => {
  it("merges exact exceptions into bunfig TOML cleanly", () => {
    const original = readFileSync(join(repositoryRoot, "bunfig.toml"), "utf8")
    const merged = mergeMinimumReleaseAgeExcludes(original, ["@deepseek-ai/dsh@0.3.0-rc.1"])
    expect(Bun.TOML.parse(merged)).toBeDefined()
    expect(merged).toContain("@deepseek-ai/dsh@0.3.0-rc.1")
  })

  it("updates both cordis and gateway @deepseek-ai/dsh versions and closure generation", () => {
    const dir = mkdtempSync(join(tmpdir(), "ellamaka-upgrade-"))
    try {
      mkdirSync(join(dir, "packages/ellamaka-cordis/src/runtime"), { recursive: true })
      mkdirSync(join(dir, "packages/dsh-llm-wopal-gateway"), { recursive: true })
      copyFileSync(join(repositoryRoot, packageJsonPath), join(dir, packageJsonPath))
      copyFileSync(join(repositoryRoot, gatewayJsonPath), join(dir, gatewayJsonPath))
      copyFileSync(join(repositoryRoot, closureVersionPath), join(dir, closureVersionPath))

      writeEngineVersionFile(dir, "0.3.1-rc.0")
      writeGenerationFile(dir, 7)

      expect(JSON.parse(readFileSync(join(dir, packageJsonPath), "utf8")).dependencies["@deepseek-ai/dsh"]).toBe(
        "0.3.1-rc.0",
      )
      expect(JSON.parse(readFileSync(join(dir, gatewayJsonPath), "utf8")).devDependencies["@deepseek-ai/dsh"]).toBe(
        "0.3.1-rc.0",
      )
      expect(readFileSync(join(dir, closureVersionPath), "utf8")).toMatch(/DSH_CLOSURE_VERSION = 7(\s|$)/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
