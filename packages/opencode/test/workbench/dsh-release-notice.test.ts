import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  DSH_MIGRATION_GUIDE_COMMAND,
  DSH_MIGRATION_GUIDE_FILENAME,
  dismissDshReleaseNotice,
  formatDshCliNotice,
  getDshMigrationGuide,
  isDshNoticeDismissed,
  materializeDshMigrationGuideFile,
  maybePrintDshCliReleaseNotice,
  resolveDshReleaseNotice,
} from "@/workbench/dsh-release-notice"

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("DSH release notice", () => {
  test("bundles one shared guide offline without GitHub repo links or hardcoded product release versions", () => {
    const guide = getDshMigrationGuide()
    expect(guide).toStartWith("# Ellamaka 内置 AI 助手（DSH）升级迁移指南")
    expect(guide).not.toContain("<h1>")
    expect(guide).toContain("0.2.2-rc.3")
    expect(guide).toContain("0.3.0-rc.1")
    expect(guide).toContain("$WOPAL_HOME/backups/dsh/")
    expect(guide).toContain("## 4. 最后一步：清理历史遗留与旧备份（可选，须经用户同意）")
    expect(guide).toContain("$WOPAL_HOME/dsh/cache/node/")
    expect(guide).toContain("## 6. 官方参考文档（按需查阅）")
    expect(guide).toContain("tool-registry-roots/guide.zh.md")
    expect(guide).toContain("sqlite-event-rows/guide.zh.md")
    expect(guide).toContain("session-store-package/guide.zh.md")
    expect(guide).not.toContain("v2.0.10")
    expect(guide).not.toContain("v2.0.9")
    expect(guide).not.toContain("dsh-upgrade-sop")
    expect(guide).not.toContain("2026-12-01-dsh-upgrade-migration")
    expect(guide).not.toContain("dev.sh")
    expect(guide).not.toContain("pnpm.mjs")
    expect(guide).not.toContain("home.lock")

    const tmpRoot = mkdtempSync(join(tmpdir(), "dsh-guide-tmp-"))
    dirs.push(tmpRoot)
    const cli = resolveDshReleaseNotice({ env: {}, cliVersion: "2.1.0", tmpDir: tmpRoot })
    expect(cli.product).toBe("ellamaka-cli")
    expect(cli.releaseVersion).toBe("2.1.0")
    expect(cli.dshVersion).toBe("0.3.0-rc.1")
    expect(cli.homeGeneration).toBe(6)
    expect(cli.guideCommand).toBe(DSH_MIGRATION_GUIDE_COMMAND)
    expect(cli.guidePath).toBe(join(tmpRoot, DSH_MIGRATION_GUIDE_FILENAME))
    expect(existsSync(cli.guidePath)).toBe(false)
    expect(cli.guideMarkdown).toBe(guide)
    expect(cli.summary).toContain(DSH_MIGRATION_GUIDE_COMMAND)
    expect(cli.summary).not.toContain("github.com/wopal-cn/ellamaka")
    expect(cli.agentPrompt).toBe(
      [
        `请先阅读这份 Ellamaka 内置 DSH 升级迁移指南：${cli.guidePath}`,
        "新版启动通常已自动完成基础升级，人工迁移为可选步骤（仅涉及自定义配置、插件或升级受阻时）。请先按指南只读检查本机，向我说明是否还有需要手动处理的项及其影响，等我确认后再执行。",
      ].join("\n"),
    )
    expect(cli.agentPrompt).not.toContain("2.1.0")
    expect(cli.agentPrompt).not.toContain("SQLite")
    expect(cli.agentPrompt).not.toContain("ellamaka dsh migration guide")
    expect(cli.agentPrompt).not.toContain("github.com/wopal-cn/ellamaka")

    const materialized = materializeDshMigrationGuideFile(tmpRoot)
    expect(materialized).toBe(cli.guidePath)
    expect(readFileSync(materialized, "utf8")).toBe(guide)
    const firstStat = statSync(materialized)
    expect(materializeDshMigrationGuideFile(tmpRoot)).toBe(cli.guidePath)
    expect(statSync(materialized).ino).toBe(firstStat.ino)

    const desktop = resolveDshReleaseNotice({
      env: { OPENCODE_CLIENT: "ellamaka-desktop", ELLAMAKA_DESKTOP_VERSION: "2.1.0" },
      tmpDir: tmpRoot,
    })
    expect(desktop.product).toBe("ellamaka-desktop")
    expect(desktop.releaseVersion).toBe("2.1.0")
    expect(desktop.guideMarkdown).toBe(cli.guideMarkdown)
    expect(desktop.guidePath).toBe(cli.guidePath)
    expect(desktop.agentPrompt).toBe(cli.agentPrompt)
    // Shared across CLI and all Desktop channels for the same DSH version + Home generation.
    expect(desktop.id).toBe(cli.id)
    expect(desktop.id).toBe("dsh@0.3.0-rc.1::gen@6")

    const devCli = resolveDshReleaseNotice({ env: {}, cliVersion: "2.1.1-main.20261215", tmpDir: tmpRoot })
    expect(devCli.guideMarkdown).toBe(cli.guideMarkdown)
    // W-03: the same DSH version + Home generation is one notice; ordinary later releases do not re-show it.
    expect(devCli.id).toBe(cli.id)
    expect(devCli.summary).toContain("本次升级有破坏性变更")
    expect(devCli.summary).toContain(DSH_MIGRATION_GUIDE_COMMAND)
    expect(devCli.summary).not.toContain("2.1.1-main.20261215")
  })

  test("CLI stderr notice prints once per release, never touches dsh/, and stays silent when ELLAMAKA_DSH_TOOLS=0", () => {
    const disabledHome = mkdtempSync(join(tmpdir(), "dsh-notice-disabled-"))
    dirs.push(disabledHome)
    const disabledLines: string[] = []
    expect(
      maybePrintDshCliReleaseNotice({
        wopalHome: disabledHome,
        env: { ELLAMAKA_DSH_TOOLS: "0" },
        write: (line) => disabledLines.push(line),
      }),
    ).toBe(false)
    expect(disabledLines).toEqual([])
    expect(existsSync(join(disabledHome, "state"))).toBe(false)
    expect(existsSync(join(disabledHome, "dsh"))).toBe(false)

    const home = mkdtempSync(join(tmpdir(), "dsh-notice-enabled-"))
    dirs.push(home)
    const lines: string[] = []
    const first = maybePrintDshCliReleaseNotice({
      wopalHome: home,
      env: {},
      write: (line) => lines.push(line),
    })
    const second = maybePrintDshCliReleaseNotice({
      wopalHome: home,
      env: {},
      write: (line) => lines.push(line),
    })
    expect(first).toBe(true)
    expect(second).toBe(false)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toBe(formatDshCliNotice(resolveDshReleaseNotice({ env: {} })))
    expect(existsSync(join(home, "dsh"))).toBe(false)
    expect(isDshNoticeDismissed("dsh@0.3.0-rc.1::gen@6", { wopalHome: home })).toBe(true)
  })

  test("shares dismissal state across CLI and Desktop and honors legacy prefixed entries", async () => {
    const { mkdirSync, writeFileSync } = await import("node:fs")
    const sharedHome = mkdtempSync(join(tmpdir(), "dsh-notice-shared-"))
    dirs.push(sharedHome)

    const notice = resolveDshReleaseNotice({
      env: { OPENCODE_CLIENT: "ellamaka-desktop", ELLAMAKA_DESKTOP_VERSION: "2.1.0" },
    })
    expect(isDshNoticeDismissed(notice.id, { wopalHome: sharedHome })).toBe(false)
    expect(dismissDshReleaseNotice(notice.id, { wopalHome: sharedHome })).toEqual({
      id: notice.id,
      dismissed: true,
    })
    expect(dismissDshReleaseNotice(notice.id, { wopalHome: sharedHome })).toEqual({
      id: notice.id,
      dismissed: true,
    })
    expect(isDshNoticeDismissed(notice.id, { wopalHome: sharedHome })).toBe(true)
    expect(JSON.parse(readFileSync(join(sharedHome, "state", "dsh-release-notice.json"), "utf8"))).toEqual({
      seen: [notice.id],
    })

    // CLI sees the Desktop dismissal immediately and stays silent.
    const cliLines: string[] = []
    expect(
      maybePrintDshCliReleaseNotice({
        wopalHome: sharedHome,
        env: {},
        write: (line) => cliLines.push(line),
      }),
    ).toBe(false)
    expect(cliLines).toEqual([])

    // Legacy product-prefixed entries also suppress the notice without needing migration.
    const legacyHome = mkdtempSync(join(tmpdir(), "dsh-notice-legacy-"))
    dirs.push(legacyHome)
    mkdirSync(join(legacyHome, "state"), { recursive: true })
    writeFileSync(
      join(legacyHome, "state", "dsh-release-notice.json"),
      JSON.stringify({ seen: ["ellamaka-cli::dsh@0.3.0-rc.1::gen@6"] }),
    )
    expect(isDshNoticeDismissed("dsh@0.3.0-rc.1::gen@6", { wopalHome: legacyHome })).toBe(true)
  })
})
