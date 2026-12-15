import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { buildReleaseIdentity } from "@wopal/ellamaka-release/identity"
import { DSH_HOME_GENERATIONS_SCHEMA } from "../src/runtime/home-generation.ts"
import {
  computeManifestFingerprint,
  canonicalSerialize,
  DSH_RUNTIME_ABI,
  DSH_RUNTIME_SCHEMA,
} from "../src/runtime/manifest.ts"
import { readAtTag, resolvePublishedFrontier, verifyCheckoutHomeGeneration } from "./check-dsh-home-generation.ts"

const tag = "ellamaka-cli-v2.0.10"
const closurePath = "packages/ellamaka-cordis/src/runtime/closure-version.ts"
const packagePath = "packages/ellamaka-cordis/package.json"
const gatewayPackagePath = "packages/dsh-llm-wopal-gateway/package.json"
const registryPath = "packages/ellamaka-cordis/dsh-home-generations.json"
const manifestPath = "packages/ellamaka-cordis/generated/dsh-runtime-manifest.json"
const noticePath = "packages/opencode/src/workbench/dsh-release-notice.ts"
const proposalPath = "docs/proposals/proposed/architecture/2026-12-01-dsh-upgrade-migration.md"
const closureSource = "export const DSH_CLOSURE_VERSION = 5\n"
const engineVersion = "0.2.2-rc.3"

let repoRoot: string

function git(...args: string[]): string {
  return execFileSync("git", ["-C", repoRoot, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  })
}

function buildManifestJson(closureVersion: number, dshVersion: string): string {
  const base = {
    schema: DSH_RUNTIME_SCHEMA,
    closureVersion,
    bridgeAbi: DSH_RUNTIME_ABI,
    dependencies: {
      "@deepseek-ai/dsh": dshVersion,
      "node-addon-require-builtin": "0.1.10",
    },
  }
  const fingerprint = computeManifestFingerprint(base)
  return `${canonicalSerialize({ ...base, fingerprint })}\n`
}

function validMigrationGuideMarkdown(from: string, to: string): string {
  return [
    `# Ellamaka 内置 AI 助手（DSH）升级迁移指南（${from} → ${to}）`,
    "",
    "## 2. 第一步：快速检查本机（只读）",
    "备份目录：$WOPAL_HOME/backups/dsh/",
    "",
    "## 4. 最后一步：清理历史遗留与旧备份（可选，须经用户同意）",
    "确认后清理旧闭包与 $WOPAL_HOME/backups/dsh/。",
    "",
    "## 6. 官方参考文档（按需查阅）",
    `- https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v${to}`,
    "",
  ].join("\n")
}

function writeCheckoutState(
  options: {
    dshVersion?: string
    gatewayVersion?: string
    generation?: number
    registryGenerations?: Array<{ dshVersion: string; closureVersion: number; proposal: string | null }>
    proposalStatus?: string | null
    manifestDshVersion?: string
    manifestClosureVersion?: number
    guideFromVersion?: string
    guideTargetVersion?: string
    guideContent?: string
  } = {},
): void {
  const dshVersion = options.dshVersion ?? engineVersion
  const gatewayVersion = options.gatewayVersion ?? dshVersion
  const generation = options.generation ?? 5
  const registryGenerations = options.registryGenerations ?? [
    { dshVersion: "0.2.2-rc.3", closureVersion: 5, proposal: null },
  ]
  const guideFrom = options.guideFromVersion ?? "0.2.2-rc.3"
  const guideTo = options.guideTargetVersion ?? dshVersion
  const guideFilename = `dsh-${guideFrom}-to-${guideTo}.md`

  const files: Array<[string, string]> = [
    [closurePath, `export const DSH_CLOSURE_VERSION = ${generation}\n`],
    [
      packagePath,
      JSON.stringify({
        name: "@wopal/ellamaka-cordis",
        dependencies: { "@deepseek-ai/dsh": dshVersion, "node-addon-require-builtin": "0.1.10" },
      }),
    ],
    [
      gatewayPackagePath,
      JSON.stringify({ name: "@wopal/dsh-llm-wopal-gateway", devDependencies: { "@deepseek-ai/dsh": gatewayVersion } }),
    ],
    [registryPath, JSON.stringify({ schema: DSH_HOME_GENERATIONS_SCHEMA, generations: registryGenerations })],
    [
      manifestPath,
      buildManifestJson(options.manifestClosureVersion ?? generation, options.manifestDshVersion ?? dshVersion),
    ],
    [
      noticePath,
      [
        `import SHARED_MIGRATION_GUIDE from "../../../../docs/dsh-migrations/${guideFilename}" with { type: "text" }`,
        `export const DSH_MIGRATION_GUIDE_FILENAME = "${guideFilename}"`,
        `export const _guide = SHARED_MIGRATION_GUIDE`,
        "",
      ].join("\n"),
    ],
    [`docs/dsh-migrations/${guideFilename}`, options.guideContent ?? validMigrationGuideMarkdown(guideFrom, guideTo)],
  ]
  if (options.proposalStatus !== null) {
    files.push([proposalPath, `# Proposal\n\nStatus: ${options.proposalStatus ?? "approved"}\n`])
  } else {
    rmSync(join(repoRoot, proposalPath), { force: true })
  }

  for (const [rel, content] of files) {
    mkdirSync(dirname(join(repoRoot, rel)), { recursive: true })
    writeFileSync(join(repoRoot, rel), content)
  }
}

beforeEach(() => {
  repoRoot = mkdtempSync(join(tmpdir(), "ellamaka-generation-history-"))
  git("init", "--template=")
  git("config", "user.name", "Generation Test")
  git("config", "user.email", "generation@example.invalid")
  writeCheckoutState()
  mkdirSync(dirname(join(repoRoot, "packages/ellamaka-cordis/src/runtime/home-guard.ts")), { recursive: true })
  writeFileSync(join(repoRoot, "packages/ellamaka-cordis/src/runtime/home-guard.ts"), "// baseline\n")
  git("add", ".")
  git("-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "commit", "-m", "Historical release")
  git("tag", tag)
})

afterEach(() => {
  rmSync(repoRoot, { recursive: true, force: true })
})

function removeBlob(path: string): void {
  const oid = git("rev-parse", `${tag}:${path}`).trim()
  unlinkSync(join(repoRoot, ".git", "objects", oid.slice(0, 2), oid.slice(2)))
  expect(git("ls-tree", "-z", tag, "--", path)).not.toBe("")
}

function manifest(): string {
  const commit = git("rev-parse", tag).trim()
  return JSON.stringify({
    version: "2.0.10",
    releaseIdentity: buildReleaseIdentity({
      product: "ellamaka-cli",
      version: "2.0.10",
      channel: "stable",
      upstreamLock: { schemaVersion: 1, sources: { opencode: { version: "1.0.0", gitCommit: "0".repeat(40) } } },
      gitCommit: commit,
      builtAt: "2026-11-15T00:00:00Z",
      workflowRunId: "1",
    }),
  })
}

function publishClosureSource(source: string): void {
  writeFileSync(join(repoRoot, closurePath), source)
  git("add", closurePath)
  git("-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "commit", "-m", "Update published generation")
  git("tag", "-f", tag)
  writeFileSync(join(repoRoot, closurePath), closureSource)
}

async function runCheck(): Promise<{ stdout: string }> {
  const fetchMock = spyOn(globalThis, "fetch").mockResolvedValue(new Response(manifest()))
  let stdout = ""
  const writeSpy = spyOn(process.stdout, "write").mockImplementation(((chunk: string | Uint8Array) => {
    stdout += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
    return true
  }) as typeof process.stdout.write)
  try {
    await verifyCheckoutHomeGeneration(repoRoot)
    return { stdout }
  } finally {
    writeSpy.mockRestore()
    fetchMock.mockRestore()
  }
}

describe("readAtTag with real Git history", () => {
  it("reads the tagged content even when the working file changes", () => {
    writeFileSync(join(repoRoot, closurePath), "working copy differs\n")
    expect(readAtTag(repoRoot, tag, closurePath)).toBe(closureSource)
  })

  it("returns null only for a path absent from a valid tree", () => {
    expect(readAtTag(repoRoot, tag, "not-in-this-release.ts")).toBeNull()
  })

  it("propagates a bad ref even when the requested path is absent", () => {
    expect(() => readAtTag(repoRoot, "missing-release", "not-in-this-release.ts")).toThrow()
  })

  it("propagates an unreadable blob whose path is still in the tree", () => {
    removeBlob(closurePath)
    expect(() => readAtTag(repoRoot, tag, closurePath)).toThrow()
  })
})

describe("published history fails closed without network access", () => {
  it.each([
    ["empty source", ""],
    ["missing constant", "export const OTHER = 3\n"],
    ["non-numeric initializer", "export const DSH_CLOSURE_VERSION = unknown\n"],
    ["zero", "export const DSH_CLOSURE_VERSION = 0\n"],
    ["fraction", "export const DSH_CLOSURE_VERSION = 3.5\n"],
    ["duplicate declarations", `${closureSource}${closureSource}`],
  ])("rejects an existing published closure file with %s", async (_label, source) => {
    publishClosureSource(source)
    const fetchMock = spyOn(globalThis, "fetch").mockResolvedValue(new Response(manifest()))
    try {
      await expect(resolvePublishedFrontier(repoRoot)).rejects.toMatchObject({ code: "DSH_HOME_GENERATION_INVALID" })
    } finally {
      fetchMock.mockRestore()
    }
  })

  it("keeps generation 0 for a release that genuinely predates closure-version.ts", async () => {
    git("rm", closurePath)
    git("-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "commit", "-m", "Release without generation")
    git("tag", "-f", tag)
    const fetchMock = spyOn(globalThis, "fetch").mockResolvedValue(new Response(manifest()))
    try {
      const { committed } = await resolvePublishedFrontier(repoRoot)
      expect(committed).toHaveLength(1)
      expect(committed[0]?.generation).toBe(0)
    } finally {
      fetchMock.mockRestore()
    }
  })

  it("rejects unreadable published content when blob is missing", async () => {
    const body = manifest()
    removeBlob(packagePath)
    const fetchMock = spyOn(globalThis, "fetch").mockResolvedValue(new Response(body))
    try {
      await expect(resolvePublishedFrontier(repoRoot)).rejects.toMatchObject({ status: 128 })
    } finally {
      fetchMock.mockRestore()
    }
  })
})

describe("registry-based generation gate", () => {
  it("allows source and dependency changes within the same generation without forcing a bump", async () => {
    writeFileSync(join(repoRoot, "packages/ellamaka-cordis/src/runtime/home-guard.ts"), "// modified product code\n")
    const result = await runCheck()
    expect(result.stdout).toContain("ok:")
  })

  it("allows an explicit bumped generation when registry, manifest, code, and approved proposal match", async () => {
    writeCheckoutState({
      dshVersion: "0.3.0-rc.1",
      generation: 6,
      registryGenerations: [
        { dshVersion: "0.2.2-rc.3", closureVersion: 5, proposal: null },
        { dshVersion: "0.3.0-rc.1", closureVersion: 6, proposal: "2026-12-01-dsh-upgrade-migration.md" },
      ],
      proposalStatus: "approved",
    })
    const result = await runCheck()
    expect(result.stdout).toContain("从 5 提升到 6")
    expect(result.stdout).toContain("迁移指南 docs/dsh-migrations/dsh-0.2.2-rc.3-to-0.3.0-rc.1.md 已按模板校验通过")
  })

  it("rejects DSH upgrades whose bundled migration guide is stale, incomplete, or leaks internal dev details", async () => {
    const bumpedRegistry = [
      { dshVersion: "0.2.2-rc.3", closureVersion: 5, proposal: null },
      { dshVersion: "0.3.0-rc.1", closureVersion: 6, proposal: "2026-12-01-dsh-upgrade-migration.md" },
    ]

    // Notice still wired to an older target version guide
    writeCheckoutState({
      dshVersion: "0.3.0-rc.1",
      generation: 6,
      registryGenerations: bumpedRegistry,
      guideTargetVersion: "0.2.2-rc.5",
    })
    await expect(runCheck()).rejects.toMatchObject({ code: "DSH_MIGRATION_GUIDE_INVALID" })

    // Missing standalone post-upgrade cleanup section
    writeCheckoutState({
      dshVersion: "0.3.0-rc.1",
      generation: 6,
      registryGenerations: bumpedRegistry,
      guideContent:
        "# Guide\n\n## 2. 检查\n$WOPAL_HOME/backups/dsh/\n\n## 6. 官方参考文档\nhttps://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.1\n",
    })
    await expect(runCheck()).rejects.toMatchObject({ code: "DSH_MIGRATION_GUIDE_INVALID" })

    // Leaks internal developer/debug term
    writeCheckoutState({
      dshVersion: "0.3.0-rc.1",
      generation: 6,
      registryGenerations: bumpedRegistry,
      guideContent: `${validMigrationGuideMarkdown("0.2.2-rc.3", "0.3.0-rc.1")}\nRun dev.sh for testing.\n`,
    })
    await expect(runCheck()).rejects.toMatchObject({ code: "DSH_MIGRATION_GUIDE_INVALID" })
  })

  it("rejects missing registry entry, duplicate DSH versions, unapproved proposal, mismatched code/manifest, and downgrades", async () => {
    // Missing decision for new DSH version
    writeCheckoutState({ dshVersion: "0.3.0-rc.1", generation: 6 })
    await expect(runCheck()).rejects.toMatchObject({ code: "DSH_HOME_GENERATION_MISSING_DECISION" })

    // Duplicate entry in dsh-home-generations.json
    writeCheckoutState({
      dshVersion: "0.3.0-rc.1",
      generation: 6,
      registryGenerations: [
        { dshVersion: "0.2.2-rc.3", closureVersion: 5, proposal: null },
        { dshVersion: "0.3.0-rc.1", closureVersion: 6, proposal: "2026-12-01-dsh-upgrade-migration.md" },
        { dshVersion: "0.3.0-rc.1", closureVersion: 7, proposal: "2026-12-01-dsh-upgrade-migration.md" },
      ],
    })
    await expect(runCheck()).rejects.toMatchObject({ code: "DSH_HOME_GENERATION_DUPLICATE" })

    // Unapproved proposal
    writeCheckoutState({
      dshVersion: "0.3.0-rc.1",
      generation: 6,
      registryGenerations: [
        { dshVersion: "0.2.2-rc.3", closureVersion: 5, proposal: null },
        { dshVersion: "0.3.0-rc.1", closureVersion: 6, proposal: "2026-12-01-dsh-upgrade-migration.md" },
      ],
      proposalStatus: "review",
    })
    await expect(runCheck()).rejects.toMatchObject({ code: "DSH_HOME_GENERATION_PROPOSAL_NOT_APPROVED" })

    // Mismatched closure-version vs registry
    writeCheckoutState({
      dshVersion: "0.3.0-rc.1",
      generation: 5,
      registryGenerations: [
        { dshVersion: "0.2.2-rc.3", closureVersion: 5, proposal: null },
        { dshVersion: "0.3.0-rc.1", closureVersion: 6, proposal: "2026-12-01-dsh-upgrade-migration.md" },
      ],
      proposalStatus: "approved",
    })
    await expect(runCheck()).rejects.toMatchObject({ code: "DSH_HOME_GENERATION_MISMATCH" })

    // Generation below published frontier
    writeCheckoutState({
      dshVersion: "0.3.1-rc.0",
      generation: 7,
      registryGenerations: [
        { dshVersion: "0.2.2-rc.3", closureVersion: 5, proposal: null },
        { dshVersion: "0.3.0-rc.1", closureVersion: 6, proposal: "2026-12-01-dsh-upgrade-migration.md" },
        { dshVersion: "0.3.1-rc.0", closureVersion: 7, proposal: "2026-12-01-dsh-upgrade-migration.md" },
      ],
    })
    git("add", ".")
    git("-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "commit", "-m", "Published gen 7 release")
    git("tag", "-f", tag)

    writeCheckoutState({
      dshVersion: "0.3.0-rc.1",
      generation: 6,
      registryGenerations: [
        { dshVersion: "0.2.2-rc.3", closureVersion: 5, proposal: null },
        { dshVersion: "0.3.0-rc.1", closureVersion: 6, proposal: "2026-12-01-dsh-upgrade-migration.md" },
      ],
    })
    await expect(runCheck()).rejects.toMatchObject({ code: "DSH_HOME_GENERATION_STALE" })
  })
})
