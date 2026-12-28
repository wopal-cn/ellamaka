import { describe, expect, test, afterAll } from "bun:test"
import { mkdirSync, writeFileSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { bootDshTools, bootDshWeb } from "../src/dsh-web"
import { prepareDshProfiles } from "./fixture/prepare-dsh-profiles"
import { ownedTempDir, cleanupOwnedTempDirs } from "../../ellamaka-core/test/lib/temp-dir"

afterAll(cleanupOwnedTempDirs)

describe("rc.2 profile assembly", () => {
  test("tools supplies every adopted provider without Session or model lifecycle", async () => {
    const home = ownedTempDir("dsh-rc2-tools-")
    prepareDshProfiles(home)
    const host = await bootDshTools({ home, port: 0 })
    try {
      const tools = host.ctx.get("tools") as { getAll(): { name: string }[] }
      expect(
        tools
          .getAll()
          .map((s) => s.name)
          .sort(),
      ).toEqual(["bash", "edit", "glob", "grep", "read", "str_replace_editor", "write"].sort())
      expect(host.ctx.get("sessions", false)).toBeUndefined()
      expect(host.ctx.get("agents", false)).toBeUndefined()
      expect(host.ctx.get("configEditor", false)).toBeUndefined()
      expect(host.ctx.get("approval", false)).toBeDefined()
    } finally {
      await host.dispose()
    }
  }, 30000)
  test("Bun web uses profileContext, config HMR and healthy native presets", async () => {
    const home = ownedTempDir("dsh-rc2-web-")
    prepareDshProfiles(home)
    const host = await bootDshWeb({
      home,
      port: 0,
      disablePtcRuntime: true,
      ellamakaCommand: [process.execPath, "fixture.ts"],
    })
    try {
      expect(host.ctx.get("configEditor", false)).toBeDefined()
      const facts = host.ctx.get("profileContext") as {
        home: string
        name: string
        packageManager?: { command: string; args: readonly string[]; env: Readonly<Record<string, string>> }
      }
      expect(facts.home).toBe(join(home, "home"))
      expect(facts.name).toBe("web")
      // 0.3.0-rc.1 injects Ellamaka's bundled pnpm@11.28.5 packageManager into
      // ProfileContext so plugin installs never depend on system pnpm/npm.
      expect(facts.packageManager).toBeDefined()
      expect(typeof facts.packageManager?.command).toBe("string")
      expect(Array.isArray(facts.packageManager?.args)).toBe(true)
      const hmr = host.ctx.get("hmr") as { watchConfig: unknown; runExclusive: unknown }
      expect(typeof hmr.watchConfig).toBe("function")
      expect(typeof hmr.runExclusive).toBe("function")
      const presets = host.ctx.get("agentPresets") as { list(): Promise<{ id: string; broken?: boolean }[]> }
      const list = await presets.list()
      expect(list.map((p) => p.id).sort()).toEqual(["chat", "cordis", "minimal", "standard"])
      expect(list.some((p) => p.broken)).toBe(false)
    } finally {
      await host.dispose()
    }
  }, 30000)
})

test("legacy settings stay intact and cannot start a partial Web import", async () => {
  const home = ownedTempDir("dsh-legacy-guard-")
  mkdirSync(join(home, "home"))
  const legacy = join(home, "home/settings.yaml")
  writeFileSync(legacy, "fixture-section: preserved\n")
  await expect(bootDshWeb({ home, port: 0 })).rejects.toThrow(/Legacy DSH settings require migration/)
  expect(readFileSync(legacy, "utf8")).toBe("fixture-section: preserved\n")
  prepareDshProfiles(home)
  const tools = await bootDshTools({ home, port: 0 })
  await tools.dispose()
}, 30000)
