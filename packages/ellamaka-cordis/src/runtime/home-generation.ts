/**
 * Product-owned DSH Home generation contract (DESIGN-dsh.md
 * §release-boundary / §runtime-ownership).
 *
 * Home generation bumps are explicit compatibility decisions made per DSH
 * upgrade SOP (`docs/references/dsh-upgrade-sop.md`), approved in a proposal,
 * and recorded in `packages/ellamaka-cordis/dsh-home-generations.json`.
 * Source/dependency fingerprint changes within a generation do NOT force a
 * generation bump.
 *
 * This module is pure data + pure functions. Git/R2/filesystem access lives
 * in `script/check-dsh-home-generation.ts` so the contract stays unit-testable.
 */

export const DSH_HOME_GENERATIONS_SCHEMA = "ellamaka.dsh-home-generations/v1"
export const BASELINE_DSH_VERSION = "0.2.2-rc.3"
export const BASELINE_CLOSURE_VERSION = 5

const EXACT_VERSION_RE = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/
const PROPOSAL_BASENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.md$/

/**
 * Product sources that write into `$WOPAL_HOME/dsh/home`.
 * Tracked alongside `DSH_FS_MUTATION_EXEMPTIONS` so every mutating `fs` call
 * site under `packages/ellamaka-cordis/src/` stays explicitly classified.
 */
export const DSH_HOME_GENERATION_INPUTS: readonly string[] = [
  // Home layout + state metadata (state/current.json, managed marker, backups).
  "packages/ellamaka-cordis/src/runtime/home-guard.ts",
  // Profile scaffolding written into home/profiles/<profile>.
  "packages/ellamaka-cordis/src/runtime/profile-resources.ts",
  // Root include reset before every mount (home/profiles/<profile>/cordis.yml).
  "packages/ellamaka-cordis/src/dsh-web.ts",
  // Same root include reset on the diagnostics path.
  "packages/ellamaka-cordis/src/diagnostics/dump-config.ts",
  // Profile manifest written into the profile directory.
  "packages/ellamaka-cordis/src/plugins/profile-manifest.ts",
  // Composed node_modules links inside the profile directory.
  "packages/ellamaka-cordis/src/plugins/compose.ts",
  // Package resolution links inside the profile directory.
  "packages/ellamaka-cordis/src/plugins/profile-resolution.ts",
  // User-facing patch layer edits persisted inside the profile directory.
  "packages/ellamaka-cordis/src/plugins/patch-layer.ts",
  // Legacy plugin store migration inside the DSH territory.
  "packages/ellamaka-cordis/src/plugins/migrate-store.ts",
  // Product-owned automatic 5 -> 6 Home migration (Tools patch + optional SQLite Session store).
  "packages/ellamaka-cordis/src/runtime/migrations/tools-5-to-6.ts",
  "packages/ellamaka-cordis/src/runtime/migrations/sqlite-5-to-6.ts",
  "packages/ellamaka-cordis/src/runtime/migrations/run-5-to-6.ts",
]

/**
 * Production files that call a mutating `fs` API but cannot change persisted
 * Home content. Every entry needs a reason; the AST drift gate rejects
 * unregistered mutation call sites.
 */
export const DSH_FS_MUTATION_EXEMPTIONS: Readonly<Record<string, string>> = {
  "packages/ellamaka-cordis/src/runtime/lock.ts":
    "generic materialisation mutex; the caller owns the path and the lock directory is transient",
  "packages/ellamaka-cordis/src/runtime/home-lock.ts":
    "transient shared/exclusive lock directories inside the DSH territory; created and removed around one operation, never part of persisted Home data",
  "packages/ellamaka-cordis/src/runtime/materializer.ts":
    "writes versioned closure directories under dsh/closures and shared store under dsh/store, not the DSH home",
  "packages/ellamaka-cordis/src/runtime/log.ts": "writes rotated runtime log files, not DSH home content",
  "packages/ellamaka-cordis/src/runtime/web-child.ts": "writes a best-effort /tmp trace log for the web child process",
  "packages/ellamaka-cordis/src/runtime/managed-node.ts":
    "installs a versioned managed Node executable under dsh/runtime/node and caches official download bytes under dsh/cache/node; never writes persisted dsh/home data",
  "packages/ellamaka-cordis/src/runtime/managed-pnpm.ts":
    "extracts bundled pnpm files into dsh/runtime/pnpm and prepares shared store/meta dirs under dsh/store; never writes persisted dsh/home data",
}

/** `fs` APIs that never mutate the filesystem. */
export const FS_READ_ONLY_APIS: ReadonlySet<string> = new Set([
  "access",
  "accessSync",
  "createReadStream",
  "existsSync",
  "fstatSync",
  "lstat",
  "lstatSync",
  "opendir",
  "opendirSync",
  "readFile",
  "readFileSync",
  "readSync",
  "readdir",
  "readdirSync",
  "readlink",
  "readlinkSync",
  "realpath",
  "realpathSync",
  "stat",
  "statSync",
  "watch",
  "watchFile",
])

/** `fs` APIs that mutate the filesystem and therefore need classification. */
export const FS_MUTATION_APIS: ReadonlySet<string> = new Set([
  "appendFile",
  "appendFileSync",
  "chmod",
  "chmodSync",
  "chown",
  "chownSync",
  "closeSync",
  "copyFile",
  "copyFileSync",
  "cp",
  "cpSync",
  "createWriteStream",
  "ftruncate",
  "ftruncateSync",
  "fsync",
  "fsyncSync",
  "futimes",
  "futimesSync",
  "lchmod",
  "lchmodSync",
  "lchown",
  "lchownSync",
  "link",
  "linkSync",
  "lutimes",
  "lutimesSync",
  "mkdir",
  "mkdirSync",
  "mkdtemp",
  "mkdtempSync",
  "open",
  "openSync",
  "rename",
  "renameSync",
  "rm",
  "rmSync",
  "rmdir",
  "rmdirSync",
  "symlink",
  "symlinkSync",
  "truncate",
  "truncateSync",
  "unlink",
  "unlinkSync",
  "utimes",
  "utimesSync",
  "write",
  "writeFile",
  "writeFileSync",
  "writeSync",
  "writev",
  "writevSync",
])

export class HomeGenerationError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(`${code}: ${message}`)
    this.name = "HomeGenerationError"
    this.code = code
  }
}

function fail(code: string, message: string): never {
  throw new HomeGenerationError(code, message)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export interface DshHomeGenerationEntry {
  readonly dshVersion: string
  readonly closureVersion: number
  readonly proposal: string | null
}

export interface DshHomeGenerationsFile {
  readonly schema: typeof DSH_HOME_GENERATIONS_SCHEMA
  readonly generations: readonly DshHomeGenerationEntry[]
}

/**
 * Parse and validate `packages/ellamaka-cordis/dsh-home-generations.json`.
 * Rejects malformed entries, duplicate `dshVersion` records, regressions in
 * `closureVersion`, and missing proposal filenames (except the pre-registry
 * baseline `0.2.2-rc.3` @ generation 5).
 */
export function parseDshHomeGenerations(raw: string): DshHomeGenerationsFile {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    fail("DSH_HOME_GENERATION_INVALID", "dsh-home-generations.json 不是合法 JSON")
  }
  if (!isRecord(parsed) || parsed["schema"] !== DSH_HOME_GENERATIONS_SCHEMA) {
    fail("DSH_HOME_GENERATION_INVALID", `dsh-home-generations.json schema 必须是 "${DSH_HOME_GENERATIONS_SCHEMA}"`)
  }
  const rawList = parsed["generations"]
  if (!Array.isArray(rawList) || rawList.length === 0) {
    fail("DSH_HOME_GENERATION_INVALID", "dsh-home-generations.json 必须包含非空 generations 数组")
  }

  const seenVersions = new Set<string>()
  const entries: DshHomeGenerationEntry[] = []
  let prevGeneration = 0

  for (const [index, item] of rawList.entries()) {
    if (!isRecord(item)) {
      fail("DSH_HOME_GENERATION_INVALID", `generations[${index}] 必须是对象`)
    }
    const dshVersion = item["dshVersion"]
    const closureVersion = item["closureVersion"]
    const proposal = item["proposal"]

    if (typeof dshVersion !== "string" || !EXACT_VERSION_RE.test(dshVersion)) {
      fail(
        "DSH_HOME_GENERATION_INVALID",
        `generations[${index}].dshVersion 必须是精确版本，实际为 ${JSON.stringify(dshVersion)}`,
      )
    }
    if (seenVersions.has(dshVersion)) {
      fail("DSH_HOME_GENERATION_DUPLICATE", `dsh-home-generations.json 中存在重复的 DSH 版本记录: ${dshVersion}`)
    }
    seenVersions.add(dshVersion)

    if (typeof closureVersion !== "number" || !Number.isSafeInteger(closureVersion) || closureVersion <= 0) {
      fail(
        "DSH_HOME_GENERATION_INVALID",
        `generations[${index}].closureVersion 必须是正整数，实际为 ${JSON.stringify(closureVersion)}`,
      )
    }
    if (closureVersion < prevGeneration) {
      fail(
        "DSH_HOME_GENERATION_STALE",
        `generations[${index}] (${dshVersion}) 的代数 ${closureVersion} 低于前一条记录的 ${prevGeneration}`,
      )
    }
    prevGeneration = closureVersion

    const isInitialBaseline = dshVersion === BASELINE_DSH_VERSION && closureVersion === BASELINE_CLOSURE_VERSION
    if (proposal === null) {
      if (!isInitialBaseline) {
        fail(
          "DSH_HOME_GENERATION_PROPOSAL_MISSING",
          `${dshVersion}（第 ${closureVersion} 代）必须绑定已批准的升级提案文件名`,
        )
      }
    } else if (typeof proposal !== "string" || !PROPOSAL_BASENAME_RE.test(proposal)) {
      fail(
        "DSH_HOME_GENERATION_INVALID",
        `generations[${index}].proposal 必须是 .md 唯一文件名（不能包含路径分隔符），实际为 ${JSON.stringify(proposal)}`,
      )
    }

    entries.push({ dshVersion, closureVersion, proposal })
  }

  return {
    schema: DSH_HOME_GENERATIONS_SCHEMA,
    generations: entries,
  }
}

export type DshProduct = "ellamaka-cli" | "ellamaka-desktop"

/** One release that provably reached users. */
export interface CommittedRelease {
  readonly product: DshProduct
  /** Namespaced release tag, e.g. `ellamaka-cli-v2.0.9-rc.1`. */
  readonly tag: string
  /** Full source commit the tag points at. */
  readonly commit: string
  /** Generation declared by that release's source; 0 when it predates the constant. */
  readonly generation: number
  /** Exact `@deepseek-ai/dsh` version that release pinned; empty when it predates the DSH package. */
  readonly engineVersion: string
  /** Parsed `dsh-home-generations.json` if present at this historical tag. */
  readonly registryGenerations?: readonly DshHomeGenerationEntry[]
}

export interface PublishedFrontier {
  readonly generation: number
  /** Highest committed closureVersion per `dshVersion` from releases carrying a generation registry. */
  readonly registryGenerationsByDshVersion: ReadonlyMap<string, number>
  readonly releases: readonly CommittedRelease[]
}

const CLOSURE_DECLARATION_RE = /(?:export\s+)?(?:const|let|var)\s+DSH_CLOSURE_VERSION(?!\w)/g
const CLOSURE_SOURCE_RE = new RegExp(
  `^\\s*(?:(?:\\/\\*[\\s\\S]*?\\*\\/|\\/\\/[^\\r\\n]*(?:\\r?\\n|$))\\s*)*` +
    `(?:export\\s+)?const\\s+DSH_CLOSURE_VERSION\\s*(?::\\s*number\\s*)?=\\s*(\\d+)\\s*;?` +
    `\\s*(?:(?:\\/\\*[\\s\\S]*?\\*\\/|\\/\\/[^\\r\\n]*(?:\\r?\\n|$))\\s*)*$`,
)

/**
 * Read the generation constant out of a `closure-version.ts` source text.
 * Returns `null` when the release predates the constant (generation 0), and
 * throws when the constant exists but is not a positive integer.
 */
export function parseClosureGeneration(source: string): number | null {
  const declarations = [...source.matchAll(CLOSURE_DECLARATION_RE)]
  if (declarations.length === 0) return null
  if (declarations.length !== 1) {
    fail("DSH_HOME_GENERATION_INVALID", "DSH_CLOSURE_VERSION 只能声明一次")
  }
  const match = source.match(CLOSURE_SOURCE_RE)
  if (!match) {
    fail("DSH_HOME_GENERATION_INVALID", "DSH_CLOSURE_VERSION 必须是单个十进制正整数常量")
  }
  const value = Number(match[1])
  if (!Number.isSafeInteger(value) || value <= 0) {
    fail("DSH_HOME_GENERATION_INVALID", `DSH_CLOSURE_VERSION 必须是正整数，实际为 ${match[1]}`)
  }
  return value
}

/**
 * Compute the published generation frontier across confirmed CLI/Desktop
 * releases. Fails closed when no release can be confirmed, and verifies that
 * releases which already adopted `dsh-home-generations.json` did not assign two
 * different generations to the same DSH version.
 */
export function computePublishedFrontier(releases: readonly CommittedRelease[]): PublishedFrontier {
  if (releases.length === 0) {
    fail(
      "DSH_HOME_GENERATION_NO_BASELINE",
      "无法确认任何已提交的 CLI/Desktop release（缺少有效 immutable manifest 或 ReleaseIdentity 与 tag 不符），拒绝把「什么都不知道」当成代数 0",
    )
  }
  const registryGenerationsByDshVersion = new Map<string, number>()

  for (const item of releases) {
    if (!Number.isSafeInteger(item.generation) || item.generation < 0) {
      fail("DSH_HOME_GENERATION_INVALID", `${item.tag} 的代数 ${String(item.generation)} 不是非负整数`)
    }
    if (item.registryGenerations) {
      for (const entry of item.registryGenerations) {
        const prev = registryGenerationsByDshVersion.get(entry.dshVersion)
        if (prev !== undefined && prev !== entry.closureVersion) {
          fail(
            "DSH_HOME_GENERATION_CONFLICT",
            `已发布记录中 ${entry.dshVersion} 同时声明了第 ${prev} 代与第 ${entry.closureVersion} 代`,
          )
        }
        registryGenerationsByDshVersion.set(entry.dshVersion, entry.closureVersion)
      }
      if (item.engineVersion) {
        const declared = registryGenerationsByDshVersion.get(item.engineVersion)
        if (declared !== undefined && declared !== item.generation) {
          fail(
            "DSH_HOME_GENERATION_CONFLICT",
            `${item.tag} 声称 ${item.engineVersion} 为第 ${item.generation} 代，与其 dsh-home-generations.json (${declared}) 不一致`,
          )
        }
      }
    }
  }

  const generation = Math.max(...releases.map((item) => item.generation))
  const atFrontier = releases.filter((item) => item.generation === generation)
  return { generation, registryGenerationsByDshVersion, releases: atFrontier }
}

export type ProposalResolution =
  | { readonly kind: "not-required" }
  | { readonly kind: "missing"; readonly proposal: string }
  | { readonly kind: "ambiguous"; readonly proposal: string; readonly matches: readonly string[] }
  | { readonly kind: "found"; readonly proposal: string; readonly path: string; readonly status: string }

/** Parse `Status: <value>` from a proposal markdown header. */
export function parseProposalStatus(markdown: string): string | null {
  const match = /^Status:\s*(.+?)\s*$/m.exec(markdown)
  return match?.[1]?.trim() || null
}

export interface GenerationDecisionInput {
  readonly frontier: PublishedFrontier
  readonly codeGeneration: number
  readonly currentDshVersion: string
  readonly gatewayDshVersion?: string
  readonly manifestDshVersion: string
  readonly manifestClosureVersion: number
  readonly registry: DshHomeGenerationsFile
  readonly resolveProposal: (proposal: string) => ProposalResolution
}

export type GenerationDecisionVerdict =
  | { readonly status: "aligned"; readonly generation: number; readonly frontier: number; readonly dshVersion: string }
  | { readonly status: "bumped"; readonly generation: number; readonly frontier: number; readonly dshVersion: string }
  | { readonly status: "bootstrap"; readonly generation: number; readonly dshVersion: string }

/**
 * Evaluate the checkout's Home generation decision against the repository
 * registry, runtime manifest, proposal approval status, and published frontier.
 *
 * Ordinary code and dependency changes within the same generation never trigger
 * a forced generation bump.
 */
export function evaluateHomeGenerationDecision(input: GenerationDecisionInput): GenerationDecisionVerdict {
  const {
    frontier,
    codeGeneration,
    currentDshVersion,
    gatewayDshVersion,
    manifestDshVersion,
    manifestClosureVersion,
    registry,
    resolveProposal,
  } = input

  if (!Number.isSafeInteger(codeGeneration) || codeGeneration <= 0) {
    fail("DSH_HOME_GENERATION_INVALID", `当前 DSH_CLOSURE_VERSION 必须是正整数，实际为 ${String(codeGeneration)}`)
  }
  if (!EXACT_VERSION_RE.test(currentDshVersion)) {
    fail(
      "DSH_HOME_GENERATION_INVALID",
      `packages/ellamaka-cordis/package.json 的 @deepseek-ai/dsh 必须是精确版本，实际为 ${currentDshVersion}`,
    )
  }
  if (manifestDshVersion !== currentDshVersion) {
    fail(
      "DSH_HOME_GENERATION_MISMATCH",
      `dsh-runtime-manifest.json 的 @deepseek-ai/dsh (${manifestDshVersion}) 与 package.json (${currentDshVersion}) 不一致`,
    )
  }
  if (gatewayDshVersion !== undefined && gatewayDshVersion !== currentDshVersion) {
    fail(
      "DSH_HOME_GENERATION_MISMATCH",
      `packages/dsh-llm-wopal-gateway/package.json 的 @deepseek-ai/dsh (${gatewayDshVersion}) 与 ellamaka-cordis (${currentDshVersion}) 不一致`,
    )
  }
  if (manifestClosureVersion !== codeGeneration) {
    fail(
      "DSH_HOME_GENERATION_MISMATCH",
      `dsh-runtime-manifest.json 的 closureVersion (${manifestClosureVersion}) 与 DSH_CLOSURE_VERSION (${codeGeneration}) 不一致`,
    )
  }

  const entry = registry.generations.find((item) => item.dshVersion === currentDshVersion)
  if (!entry) {
    fail(
      "DSH_HOME_GENERATION_MISSING_DECISION",
      `dsh-home-generations.json 缺少对内置 DSH 版本 ${currentDshVersion} 的确认记录`,
    )
  }
  if (entry.closureVersion !== codeGeneration) {
    fail(
      "DSH_HOME_GENERATION_MISMATCH",
      `dsh-home-generations.json 为 ${currentDshVersion} 登记的是第 ${entry.closureVersion} 代，与当前 DSH_CLOSURE_VERSION (${codeGeneration}) 不一致`,
    )
  }

  // Same DSH version cannot change generation once published with a registry.
  for (const item of registry.generations) {
    const publishedForVersion = frontier.registryGenerationsByDshVersion.get(item.dshVersion)
    if (publishedForVersion !== undefined && publishedForVersion !== item.closureVersion) {
      fail(
        "DSH_HOME_GENERATION_CONFLICT",
        `dsh-home-generations.json 不得修改已发布的 ${item.dshVersion} 代际（已发布为第 ${publishedForVersion} 代，当前为第 ${item.closureVersion} 代）`,
      )
    }
  }

  if (codeGeneration < frontier.generation) {
    fail("DSH_HOME_GENERATION_STALE", `当前代数 ${codeGeneration} 低于已发布最高代数 ${frontier.generation}，禁止降代`)
  }

  if (entry.proposal !== null) {
    const resolved = resolveProposal(entry.proposal)
    if (resolved.kind === "missing") {
      fail(
        "DSH_HOME_GENERATION_PROPOSAL_MISSING",
        `找不到 ${currentDshVersion} 对应的升级提案文件: ${resolved.proposal}（应位于 docs/proposals/proposed 或 implemented）`,
      )
    }
    if (resolved.kind === "ambiguous") {
      fail(
        "DSH_HOME_GENERATION_PROPOSAL_AMBIGUOUS",
        `提案文件名 ${resolved.proposal} 不唯一: ${resolved.matches.join(", ")}`,
      )
    }
    if (resolved.kind === "found" && resolved.status !== "approved" && resolved.status !== "implemented") {
      fail(
        "DSH_HOME_GENERATION_PROPOSAL_NOT_APPROVED",
        `提案 ${resolved.proposal} 状态为 "${resolved.status}"，必须是 approved 或 implemented 才允许发布`,
      )
    }
  }

  if (frontier.generation === 0) {
    return { status: "bootstrap", generation: codeGeneration, dshVersion: currentDshVersion }
  }
  if (codeGeneration > frontier.generation) {
    return {
      status: "bumped",
      generation: codeGeneration,
      frontier: frontier.generation,
      dshVersion: currentDshVersion,
    }
  }
  return {
    status: "aligned",
    generation: codeGeneration,
    frontier: frontier.generation,
    dshVersion: currentDshVersion,
  }
}
