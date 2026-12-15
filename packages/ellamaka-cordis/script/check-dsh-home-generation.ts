/**
 * Verify that this checkout's DSH Home generation decision matches the
 * repository generation registry (`dsh-home-generations.json`), runtime
 * manifest, approved proposal, and published release frontier
 * (DESIGN-dsh.md §release-boundary).
 *
 *   bun packages/ellamaka-cordis/script/check-dsh-home-generation.ts
 *
 * Read-only: it never writes a file.
 *
 * A release counts as "committed" only when all of the following hold:
 *   - a namespaced tag `ellamaka-{cli,desktop}-v<version>` exists,
 *   - the versioned immutable R2 manifest exists (HTTP 200),
 *   - the manifest's ReleaseIdentity parses, its product/version match the tag,
 *     and its build.sourceTag / build.gitCommit match the tag and its commit.
 *
 * Tags without a manifest are failed attempts and are ignored. Unreadable
 * manifests, unreachable history, or a broken identity fail closed.
 */
import { execFileSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { PRODUCTS } from "@wopal/ellamaka-release/cleanup/products"
import {
  parseNamespacedTag,
  parseReleaseIdentity,
  parseReleaseVersion,
  type ReleaseChannel,
} from "@wopal/ellamaka-release/identity"
import {
  HomeGenerationError,
  computePublishedFrontier,
  evaluateHomeGenerationDecision,
  parseClosureGeneration,
  parseDshHomeGenerations,
  parseProposalStatus,
  type CommittedRelease,
  type DshHomeGenerationEntry,
  type DshHomeGenerationsFile,
  type ProposalResolution,
} from "../src/runtime/home-generation.ts"
import { getDshVersionFromManifest, parseDshRuntimeManifest } from "../src/runtime/manifest.ts"

const scriptDir = dirname(fileURLToPath(import.meta.url))
const packageRoot = resolve(scriptDir, "..")
const defaultRepoRoot = resolve(packageRoot, "../..")

/** Same CDN root as scripts/lib/release.sh:manifest_url and ellamaka-release inventory. */
const RELEASE_CDN_BASE = "https://download.coursedao.com"

const PACKAGE_JSON = "packages/ellamaka-cordis/package.json"
const GATEWAY_PACKAGE_JSON = "packages/dsh-llm-wopal-gateway/package.json"
const CLOSURE_VERSION_FILE = "packages/ellamaka-cordis/src/runtime/closure-version.ts"
const REGISTRY_FILE = "packages/ellamaka-cordis/dsh-home-generations.json"
const MANIFEST_FILE = "packages/ellamaka-cordis/generated/dsh-runtime-manifest.json"
const NOTICE_FILE = "packages/opencode/src/workbench/dsh-release-notice.ts"
const MIGRATION_GUIDE_DIR = "docs/dsh-migrations"
const PROPOSAL_ROOTS = ["docs/proposals/proposed", "docs/proposals/implemented"] as const
const GUIDE_IMPORT_RE =
  /import\s+SHARED_MIGRATION_GUIDE\s+from\s+["'][^"']*\/docs\/dsh-migrations\/(dsh-([0-9A-Za-z.-]+)-to-([0-9A-Za-z.-]+)\.md)["']\s+with\s*\{\s*type:\s*["']text["']\s*\}/
const GUIDE_FILENAME_RE = /export\s+const\s+DSH_MIGRATION_GUIDE_FILENAME\s*=\s*["'](dsh-[^"']+\.md)["']/
const BANNED_GUIDE_TERMS = [
  "dsh-upgrade-sop",
  "docs/proposals/",
  "docs/references/",
  "github.com/wopal-cn/ellamaka",
  "dev.sh",
  "pnpm.mjs",
  "home.lock",
  "ellamaka-cli-v",
  "ellamaka-desktop-v",
] as const

function fail(code: string, message: string): never {
  throw new HomeGenerationError(code, message)
}

function git(repoRoot: string, args: string[]): string {
  return execFileSync("git", args, { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
}

/** Read a file at a tag; `null` when the path did not exist in that release. */
export function readAtTag(repoRoot: string, tag: string, path: string): string | null {
  if (git(repoRoot, ["ls-tree", "-z", tag, "--", path]) === "") return null
  return git(repoRoot, ["show", `${tag}:${path}`])
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function exactDshVersion(
  raw: string,
  where: string,
  section: "dependencies" | "devDependencies" = "dependencies",
): string {
  const parsed: unknown = JSON.parse(raw)
  if (!isRecord(parsed)) fail("DSH_HOME_GENERATION_INVALID", `${where} 不是 JSON 对象`)
  const deps = parsed[section]
  if (!isRecord(deps)) fail("DSH_HOME_GENERATION_INVALID", `${where} 缺少 ${section}`)
  const version = deps["@deepseek-ai/dsh"]
  if (typeof version !== "string" || version.length === 0) {
    fail("DSH_HOME_GENERATION_INVALID", `${where} 没有声明 @deepseek-ai/dsh 依赖`)
  }
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) {
    fail("DSH_HOME_GENERATION_INVALID", `${where} 的 @deepseek-ai/dsh 必须是精确版本，实际为 ${version}`)
  }
  return version
}

async function fetchManifest(url: string): Promise<unknown> {
  let response: Response
  try {
    response = await fetch(url, { redirect: "follow" })
  } catch (error) {
    throw new HomeGenerationError(
      "DSH_HOME_GENERATION_ORACLE_UNAVAILABLE",
      `无法读取 release manifest ${url}: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  if (response.status === 404) return null
  if (response.status !== 200) {
    fail(
      "DSH_HOME_GENERATION_ORACLE_UNAVAILABLE",
      `release manifest ${url} 返回 HTTP ${response.status}，无法判断该 tag 是否为已提交 release`,
    )
  }
  const body = await response.text()
  try {
    return JSON.parse(body)
  } catch {
    throw new HomeGenerationError("DSH_HOME_GENERATION_ORACLE_UNAVAILABLE", `release manifest ${url} 不是合法 JSON`)
  }
}

export interface ReleaseCandidates {
  committed: CommittedRelease[]
  failedAttempts: string[]
}

async function collectCommittedReleases(repoRoot: string): Promise<ReleaseCandidates> {
  const tags = git(repoRoot, ["tag", "-l", "ellamaka-cli-v*", "ellamaka-desktop-v*"])
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .sort()

  const committed: CommittedRelease[] = []
  const failedAttempts: string[] = []

  for (const tag of tags) {
    const parsed = parseNamespacedTag(tag)
    const product = parsed.product
    const commit = git(repoRoot, ["rev-list", "-n", "1", tag]).trim()
    const channel: ReleaseChannel = parseReleaseVersion(parsed.version).channel
    const url = `${RELEASE_CDN_BASE}/${PRODUCTS[product].pathForVersion(parsed.version, channel)}/manifest.json`

    const manifest = await fetchManifest(url)
    if (manifest === null) {
      failedAttempts.push(tag)
      continue
    }

    if (!isRecord(manifest)) {
      fail("DSH_HOME_GENERATION_ORACLE_UNAVAILABLE", `${tag} 的 manifest 不是 JSON 对象`)
    }
    const record = manifest
    if (record.version !== parsed.version) {
      fail("DSH_HOME_GENERATION_ORACLE_UNAVAILABLE", `${tag} 的 manifest 版本 ${String(record.version)} 与 tag 不一致`)
    }
    if (record.releaseIdentity === undefined) {
      fail("DSH_HOME_GENERATION_ORACLE_UNAVAILABLE", `${tag} 的 manifest 缺少 releaseIdentity，无法确认来源`)
    }

    let identity
    try {
      identity = parseReleaseIdentity(record.releaseIdentity)
    } catch (error) {
      fail(
        "DSH_HOME_GENERATION_ORACLE_UNAVAILABLE",
        `${tag} 的 ReleaseIdentity 不合法: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    if (identity.kind !== "release") {
      fail("DSH_HOME_GENERATION_ORACLE_UNAVAILABLE", `${tag} 的 ReleaseIdentity 不是 release 记录`)
    }
    if (identity.product !== product) {
      fail(
        "DSH_HOME_GENERATION_ORACLE_UNAVAILABLE",
        `${tag} 的 ReleaseIdentity 产品是 ${identity.product}，与 tag 不一致`,
      )
    }
    if (identity.version !== parsed.version) {
      fail("DSH_HOME_GENERATION_ORACLE_UNAVAILABLE", `${tag} 的 ReleaseIdentity 版本与 tag 不一致`)
    }
    if (identity.build.sourceTag !== tag) {
      fail(
        "DSH_HOME_GENERATION_ORACLE_UNAVAILABLE",
        `${tag} 的 ReleaseIdentity sourceTag 是 ${identity.build.sourceTag}，与 tag 不一致`,
      )
    }
    if (identity.build.gitCommit !== commit) {
      fail(
        "DSH_HOME_GENERATION_ORACLE_UNAVAILABLE",
        `${tag} 的 ReleaseIdentity gitCommit ${identity.build.gitCommit} 与 tag 指向的 commit ${commit} 不一致`,
      )
    }

    const closureSource = readAtTag(repoRoot, tag, CLOSURE_VERSION_FILE)
    const generation = closureSource === null ? 0 : parseClosureGeneration(closureSource)
    if (generation === null) {
      fail(
        "DSH_HOME_GENERATION_INVALID",
        `${tag}:${CLOSURE_VERSION_FILE} 存在但没有可解析的 DSH_CLOSURE_VERSION；只有历史文件不存在才是 generation 0`,
      )
    }
    if (generation === 0) {
      committed.push({ product, tag, commit, generation, engineVersion: "" })
      continue
    }
    const pkgSource = readAtTag(repoRoot, tag, PACKAGE_JSON)
    if (pkgSource === null) {
      fail("DSH_HOME_GENERATION_ORACLE_UNAVAILABLE", `${tag} 声明了代数 ${generation} 却缺少 ${PACKAGE_JSON}`)
    }
    const dshVersion = exactDshVersion(pkgSource, `${tag}:${PACKAGE_JSON}`)

    let registryGenerations: readonly DshHomeGenerationEntry[] | undefined
    const registrySource = readAtTag(repoRoot, tag, REGISTRY_FILE)
    if (registrySource !== null) {
      registryGenerations = parseDshHomeGenerations(registrySource).generations
    }

    committed.push({
      product,
      tag,
      commit,
      generation,
      engineVersion: dshVersion,
      ...(registryGenerations ? { registryGenerations } : {}),
    })
  }

  return { committed, failedAttempts }
}

function readCheckoutFile(repoRoot: string, relPath: string, code: string): string {
  const fullPath = join(repoRoot, relPath)
  try {
    return readFileSync(fullPath, "utf8")
  } catch {
    fail(code, `缺少必需文件: ${relPath}`)
  }
}

export function readExactDshVersion(repoRoot: string): string {
  return exactDshVersion(readCheckoutFile(repoRoot, PACKAGE_JSON, "DSH_HOME_GENERATION_INVALID"), PACKAGE_JSON)
}

export function readGatewayDshVersion(repoRoot: string): string | undefined {
  const fullPath = join(repoRoot, GATEWAY_PACKAGE_JSON)
  if (!existsSync(fullPath)) return undefined
  return exactDshVersion(readFileSync(fullPath, "utf8"), GATEWAY_PACKAGE_JSON, "devDependencies")
}

export function readCheckoutGeneration(repoRoot: string): number {
  const source = readCheckoutFile(repoRoot, CLOSURE_VERSION_FILE, "DSH_HOME_GENERATION_INVALID")
  const parsed = parseClosureGeneration(source)
  if (parsed === null) {
    fail("DSH_HOME_GENERATION_INVALID", `${CLOSURE_VERSION_FILE} 缺少可解析的 DSH_CLOSURE_VERSION`)
  }
  return parsed
}

export function readRegistry(repoRoot: string): DshHomeGenerationsFile {
  const raw = readCheckoutFile(repoRoot, REGISTRY_FILE, "DSH_HOME_GENERATION_MISSING_DECISION")
  return parseDshHomeGenerations(raw)
}

function findProposalFiles(repoRoot: string, filename: string): string[] {
  const matches: string[] = []
  const walk = (dir: string) => {
    if (!existsSync(dir)) return
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile() && entry.name === filename) matches.push(relative(repoRoot, full))
    }
  }
  for (const root of PROPOSAL_ROOTS) walk(join(repoRoot, root))
  return matches.sort()
}

export function resolveProposalInCheckout(repoRoot: string, proposal: string): ProposalResolution {
  const matches = findProposalFiles(repoRoot, proposal)
  if (matches.length === 0) return { kind: "missing", proposal }
  if (matches.length > 1) return { kind: "ambiguous", proposal, matches }
  const relPath = matches[0]
  const content = readFileSync(join(repoRoot, relPath), "utf8")
  const status = parseProposalStatus(content)
  if (!status) {
    fail("DSH_HOME_GENERATION_PROPOSAL_NOT_APPROVED", `提案 ${relPath} 缺少 Status 行`)
  }
  return { kind: "found", proposal, path: relPath, status }
}

/**
 * Verify that every post-baseline DSH upgrade ships a bundled, user-readable
 * shared migration guide matching `docs/references/dsh-upgrade-sop.md` and
 * `docs/references/dsh-migration-guide-template.md`.
 */
export function verifyBundledMigrationGuide(repoRoot: string, currentDshVersion: string): string {
  const noticeSource = readCheckoutFile(repoRoot, NOTICE_FILE, "DSH_MIGRATION_GUIDE_INVALID")
  const importMatch = GUIDE_IMPORT_RE.exec(noticeSource)
  if (!importMatch) {
    fail(
      "DSH_MIGRATION_GUIDE_INVALID",
      `${NOTICE_FILE} 必须使用 with { type: "text" } 静态内嵌 docs/dsh-migrations/dsh-<from>-to-${currentDshVersion}.md（见 docs/references/dsh-upgrade-sop.md）`,
    )
  }
  const [, guideFilename, , targetInFilename] = importMatch
  if (targetInFilename !== currentDshVersion) {
    fail(
      "DSH_MIGRATION_GUIDE_INVALID",
      `${NOTICE_FILE} 当前内嵌的迁移指南是 ${guideFilename}，目标版本 (${targetInFilename}) 与当前 DSH (${currentDshVersion}) 不一致；请按 docs/references/dsh-upgrade-sop.md 与 docs/references/dsh-migration-guide-template.md 编写并接入新版指南`,
    )
  }
  const filenameMatch = GUIDE_FILENAME_RE.exec(noticeSource)
  if (!filenameMatch || filenameMatch[1] !== guideFilename) {
    fail(
      "DSH_MIGRATION_GUIDE_INVALID",
      `${NOTICE_FILE} 的 DSH_MIGRATION_GUIDE_FILENAME 必须与内嵌文件名 ${guideFilename} 一致`,
    )
  }

  const guideRelPath = `${MIGRATION_GUIDE_DIR}/${guideFilename}`
  const guide = readCheckoutFile(repoRoot, guideRelPath, "DSH_MIGRATION_GUIDE_INVALID")
  if (!guide.startsWith("# ")) {
    fail("DSH_MIGRATION_GUIDE_INVALID", `${guideRelPath} 必须以一级 Markdown 标题开头`)
  }
  const requiredChecks: ReadonlyArray<readonly [boolean, string]> = [
    [guide.includes("$WOPAL_HOME/backups/dsh/"), "缺少统一备份路径 $WOPAL_HOME/backups/dsh/"],
    [/^## 2\.\s/m.test(guide), "缺少第 2 节（快速只读检查）"],
    [/^## 4\.\s.*清理/m.test(guide), "缺少第 4 节（独立的升级后历史遗留与备份清理收尾）"],
    [/^## 6\.\s.*官方参考/m.test(guide), "缺少第 6 节（官方参考文档）"],
    [
      guide.includes("https://github.com/deepseek-ai/deepseek-harness/"),
      "第 6 节缺少指向 deepseek-harness 官方文档的公开链接",
    ],
  ]
  for (const [ok, reason] of requiredChecks) {
    if (!ok) {
      fail(
        "DSH_MIGRATION_GUIDE_INVALID",
        `${guideRelPath} 不符合用户迁移指南模板：${reason}（请对照 docs/references/dsh-migration-guide-template.md 补齐）`,
      )
    }
  }
  for (const term of BANNED_GUIDE_TERMS) {
    if (guide.includes(term)) {
      fail(
        "DSH_MIGRATION_GUIDE_INVALID",
        `${guideRelPath} 包含面向用户指南禁止写入的内部/调试内容 "${term}"（请按 docs/references/dsh-migration-guide-template.md 改写为用户可读语言）`,
      )
    }
  }
  return guideRelPath
}

/** Resolve the published generation frontier for a checkout. */
export async function resolvePublishedFrontier(repoRoot: string): Promise<ReleaseCandidates> {
  return collectCommittedReleases(repoRoot)
}

export async function verifyCheckoutHomeGeneration(repoRoot: string): Promise<void> {
  const { committed, failedAttempts } = await collectCommittedReleases(repoRoot)
  const frontier = computePublishedFrontier(committed)

  const currentDshVersion = readExactDshVersion(repoRoot)
  const gatewayDshVersion = readGatewayDshVersion(repoRoot)
  const codeGeneration = readCheckoutGeneration(repoRoot)
  const registry = readRegistry(repoRoot)

  const manifestRaw = readCheckoutFile(repoRoot, MANIFEST_FILE, "DSH_HOME_GENERATION_MISMATCH")
  let manifest
  try {
    manifest = parseDshRuntimeManifest(manifestRaw)
  } catch (error) {
    fail(
      "DSH_HOME_GENERATION_MISMATCH",
      `无法解析 ${MANIFEST_FILE}: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  const manifestDshVersion = getDshVersionFromManifest(manifest)

  const verdict = evaluateHomeGenerationDecision({
    frontier,
    codeGeneration,
    currentDshVersion,
    gatewayDshVersion,
    manifestDshVersion,
    manifestClosureVersion: manifest.closureVersion,
    registry,
    resolveProposal: (proposal) => resolveProposalInCheckout(repoRoot, proposal),
  })

  const decisionEntry = registry.generations.find((entry) => entry.dshVersion === currentDshVersion)
  const guideRelPath =
    decisionEntry && decisionEntry.proposal !== null
      ? verifyBundledMigrationGuide(repoRoot, currentDshVersion)
      : undefined

  process.stdout.write(
    `已确认 ${committed.length} 个已提交 release（忽略 ${failedAttempts.length} 个无 manifest 的 failed attempt tag），published frontier = ${frontier.generation}\n`,
  )

  switch (verdict.status) {
    case "aligned":
      process.stdout.write(
        `ok: DSH ${verdict.dshVersion} 的 Home 代际 (${verdict.generation}) 与 dsh-home-generations.json 及 published frontier 一致\n`,
      )
      break
    case "bumped":
      process.stdout.write(
        `ok: DSH ${verdict.dshVersion} 的 Home 代际已按已批准提案从 ${verdict.frontier} 提升到 ${verdict.generation}\n`,
      )
      break
    case "bootstrap":
      process.stdout.write(
        `ok: 暂无已提交的代际基准（published frontier = 0），DSH ${verdict.dshVersion} 使用 Home 代际 ${verdict.generation}\n`,
      )
      break
  }
  if (guideRelPath) {
    process.stdout.write(`ok: 迁移指南 ${guideRelPath} 已按模板校验通过并接入发布通知\n`)
  }
}

async function main(): Promise<void> {
  const repoRoot = process.env["ELLAMAKA_REPO_ROOT"] ?? defaultRepoRoot
  await verifyCheckoutHomeGeneration(repoRoot)
}

if (import.meta.main) {
  try {
    await main()
  } catch (error) {
    if (error instanceof HomeGenerationError) {
      process.stderr.write(`error: ${error.message}\n`)
      process.exit(1)
    }
    process.stderr.write(`error: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  }
}
