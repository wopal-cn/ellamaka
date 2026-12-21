import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { Global } from "@wopal/ellamaka-core/global"
import { InstallationVersion } from "@wopal/ellamaka-core/installation/version"
import {
  DEFAULT_DSH_RUNTIME_MANIFEST,
  DSH_CLOSURE_VERSION,
  dshVersionForManifest,
} from "@wopal/ellamaka-cordis/runtime"
import SHARED_MIGRATION_GUIDE from "../../../../docs/dsh-migrations/dsh-0.2.2-rc.3-to-0.3.0-rc.1.md" with { type: "text" }

export type DshReleaseProduct = "ellamaka-cli" | "ellamaka-desktop"

export const DSH_MIGRATION_GUIDE_COMMAND = "ellamaka dsh migration guide"
export const DSH_MIGRATION_GUIDE_FILENAME = "dsh-0.2.2-rc.3-to-0.3.0-rc.1.md"

export interface DshReleaseNotice {
  /** Dedup key scoped to DSH version + Home generation (shared across CLI and Desktop for the same WOPAL_HOME). */
  readonly id: string
  readonly product: DshReleaseProduct
  readonly releaseVersion: string
  readonly dshVersion: string
  readonly homeGeneration: number
  /** Local CLI command that prints the bundled migration guide without network access. */
  readonly guideCommand: string
  /** Deterministic temporary file path written on demand when the user copies the prompt for an Agent. */
  readonly guidePath: string
  /** Full Markdown migration guide bundled directly into CLI and Desktop artifacts. */
  readonly guideMarkdown: string
  /** Concise release summary for CLI / fallback rendering. */
  readonly summary: string
  /** Concise prompt pointing an Agent to `guidePath` (written on demand on copy). */
  readonly agentPrompt: string
}

const SEEN_FILENAME = "dsh-release-notice.json"

/** Return the bundled DSH upgrade and migration guide Markdown (works completely offline). */
export function getDshMigrationGuide(): string {
  return `${SHARED_MIGRATION_GUIDE.trimEnd()}\n`
}

/** Resolve the temp file path used when exporting the bundled guide on demand for an Agent. */
export function resolveDshMigrationGuideTempPath(tmpDir?: string): string {
  return join(tmpDir ?? Global.Path.tmp, DSH_MIGRATION_GUIDE_FILENAME)
}

/**
 * Materialize the bundled migration guide to the Ellamaka temp directory on demand
 * (called only when the user clicks "Copy for Agent"). Skips rewriting when the
 * target file already holds identical content, and never touches `$WOPAL_HOME/dsh/`.
 */
export function materializeDshMigrationGuideFile(tmpDir?: string): string {
  const file = resolveDshMigrationGuideTempPath(tmpDir)
  const content = getDshMigrationGuide()
  if (existsSync(file)) {
    try {
      if (readFileSync(file, "utf8") === content) return file
    } catch {
      // Rewrite atomically below if the existing file cannot be read.
    }
  }
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmp, content, "utf8")
  renameSync(tmp, file)
  return file
}

function normalizedVersion(raw: string | undefined): string {
  const trimmed = raw?.trim()
  if (!trimmed) return "local"
  return trimmed.replace(/^v/i, "")
}

/**
 * Resolve the DSH upgrade/migration release notice for the CURRENT running build.
 *
 * Contract: embeds the shared CLI/Desktop migration guide directly (no external
 * GitHub repo URL dependency), exports the guide to `Global.Path.tmp` only on
 * demand when the user clicks "Copy for Agent", and deduplicates by DSH version
 * + Home generation under `$WOPAL_HOME/state/dsh-release-notice.json` so CLI,
 * packaged Desktop channels, and dev builds share dismissal state.
 * NEVER reads `$WOPAL_HOME/dsh/state/current.json` or guesses what prior DSH
 * version the user ran; the Agent decides applicability on the machine by
 * following the guide.
 */
export function resolveDshReleaseNotice(
  input: {
    env?: Record<string, string | undefined>
    cliVersion?: string
    dshVersion?: string
    homeGeneration?: number
    tmpDir?: string
  } = {},
): DshReleaseNotice {
  const env = input.env ?? process.env
  const isDesktop = env.OPENCODE_CLIENT === "ellamaka-desktop"
  const product: DshReleaseProduct = isDesktop ? "ellamaka-desktop" : "ellamaka-cli"
  const releaseVersion = isDesktop
    ? normalizedVersion(env.ELLAMAKA_DESKTOP_VERSION)
    : normalizedVersion(input.cliVersion ?? InstallationVersion)
  const dshVersion = input.dshVersion ?? dshVersionForManifest(DEFAULT_DSH_RUNTIME_MANIFEST)
  const homeGeneration = input.homeGeneration ?? DSH_CLOSURE_VERSION
  const guideMarkdown = getDshMigrationGuide()
  const guidePath = resolveDshMigrationGuideTempPath(input.tmpDir)
  // Deduplicated by what the guide covers (DSH version + Home generation), shared
  // across CLI and all Desktop channels using the same WOPAL_HOME.
  const id = `dsh@${dshVersion}::gen@${homeGeneration}`

  const summary =
    `内置 DSH 已升级至 ${dshVersion}（本次升级有破坏性变更）。` +
    `如果你有自定义配置、插件或历史会话，可能需要调整配置或迁移，请运行 \`${DSH_MIGRATION_GUIDE_COMMAND}\` 查看升级说明。`

  // Keep the Agent prompt as a fixed, upgrade-agnostic template; all upgrade-specific
  // details live strictly inside the bundled migration guide referenced by `guidePath`.
  const agentPrompt = [
    `请先阅读这份 Ellamaka 内置 DSH 升级迁移指南：${guidePath}`,
    "新版启动通常已自动完成基础升级，人工迁移为可选步骤（仅涉及自定义配置、插件或升级受阻时）。请先按指南只读检查本机，向我说明是否还有需要手动处理的项及其影响，等我确认后再执行。",
  ].join("\n")

  return {
    id,
    product,
    releaseVersion,
    dshVersion,
    homeGeneration,
    guideCommand: DSH_MIGRATION_GUIDE_COMMAND,
    guidePath,
    guideMarkdown,
    summary,
    agentPrompt,
  }
}

export function formatDshCliNotice(notice: DshReleaseNotice): string {
  return `[ellamaka] ${notice.summary}\n`
}

function readSeenIds(file: string): string[] {
  if (!existsSync(file)) return []
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"))
    if (typeof parsed !== "object" || parsed === null || !Array.isArray((parsed as { seen?: unknown }).seen)) {
      return []
    }
    return (parsed as { seen: unknown[] }).seen.filter((item): item is string => typeof item === "string")
  } catch {
    return []
  }
}

function writeSeenIds(file: string, seen: readonly string[]): void {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify({ seen }, null, 2) + "\n", "utf8")
  renameSync(tmp, file)
}

export function isDshReleaseNoticeSeen(seen: readonly string[], noticeId: string): boolean {
  return seen.some((entry) => entry === noticeId || entry.endsWith(`::${noticeId}`))
}

function noticeSeenFile(wopalHome?: string): string {
  return join(wopalHome ?? Global.Path.wopalHome, "state", SEEN_FILENAME)
}

/** Check whether the given release notice has already been shown/dismissed under `$WOPAL_HOME/state/`. */
export function isDshNoticeDismissed(noticeId: string, options: { wopalHome?: string } = {}): boolean {
  return isDshReleaseNoticeSeen(readSeenIds(noticeSeenFile(options.wopalHome)), noticeId)
}

/** Persist dismissal of a release notice under `$WOPAL_HOME/state/dsh-release-notice.json`. */
export function dismissDshReleaseNotice(
  noticeId?: string,
  options: { wopalHome?: string; env?: Record<string, string | undefined> } = {},
): { id: string; dismissed: true } {
  const id = noticeId ?? resolveDshReleaseNotice({ env: options.env }).id
  const seenFile = noticeSeenFile(options.wopalHome)
  const seen = readSeenIds(seenFile)
  if (!isDshReleaseNoticeSeen(seen, id)) {
    writeSeenIds(seenFile, [...seen, id])
  }
  return { id, dismissed: true }
}

/**
 * Emit the DSH upgrade notice to stderr ONCE per DSH version + Home generation
 * under `$WOPAL_HOME/state/dsh-release-notice.json`. Silent when
 * `ELLAMAKA_DSH_TOOLS=0`; never writes to stdout and never touches
 * `$WOPAL_HOME/dsh/`.
 */
export function maybePrintDshCliReleaseNotice(
  options: {
    wopalHome?: string
    env?: Record<string, string | undefined>
    write?: (text: string) => void
  } = {},
): boolean {
  const env = options.env ?? process.env
  if (env.ELLAMAKA_DSH_TOOLS === "0") return false
  if (env.OPENCODE_CLIENT === "ellamaka-desktop") return false

  const wopalHome = options.wopalHome ?? Global.Path.wopalHome
  const notice = resolveDshReleaseNotice({ env })
  const seenFile = noticeSeenFile(wopalHome)
  const seen = readSeenIds(seenFile)
  if (isDshReleaseNoticeSeen(seen, notice.id)) return false

  const write = options.write ?? ((text: string) => process.stderr.write(text))
  write(formatDshCliNotice(notice))
  try {
    writeSeenIds(seenFile, [...seen, notice.id])
  } catch {
    // Non-fatal: failing to record the seen marker must never block CLI startup.
  }
  return true
}
