import { expect, test, afterAll } from "bun:test"
import { createRequire } from "node:module"
import { bootDshWeb } from "../src/dsh-web"
import { prepareDshProfiles } from "./fixture/prepare-dsh-profiles"
import { ownedTempDir, cleanupOwnedTempDirs } from "../../ellamaka-core/test/lib/temp-dir"

afterAll(cleanupOwnedTempDirs)

test("actual Web inventory has metadata for every global and shipped preset row without Node internals", async () => {
  const home = ownedTempDir("dsh-inventory-audit-")
  prepareDshProfiles(home)
  const host = await bootDshWeb({ home, port: 0, disablePtcRuntime: true })
  try {
    const pluginPackages = host.ctx.get("pluginPackages") as
      | { metaOf(specifier: string, parentURL: string): unknown }
      | undefined
    const inventory = await createRequire(import.meta.url)(
      "@deepseek-ai/dsh-host-plugin-inventory",
    ).readPluginInventory(host.ctx, (specifier: string, parentURL: string) =>
      pluginPackages?.metaOf(specifier, parentURL),
    )
    const errors: string[] = []
    let rows = 0
    let titles = 0
    const visit = (value: unknown) => {
      if (!value || typeof value !== "object") return
      const record = value as Record<string, unknown>
      if (typeof record.moduleName === "string") {
        rows++
        const meta = record.meta as { error?: string; title?: unknown } | undefined
        if (meta?.error) errors.push(record.moduleName + ": " + meta.error)
        if (meta?.title !== undefined) titles++
        if (["@deepseek-ai/dsh-persona", "@deepseek-ai/dsh-tool-fs"].includes(String(record.moduleName)))
          expect(meta?.title).toBeDefined()
      }
      for (const child of Object.values(record)) {
        if (Array.isArray(child)) for (const item of child) visit(item)
        else if (child && typeof child === "object") visit(child)
      }
    }
    visit(inventory)
    expect(rows).toBeGreaterThan(100)
    expect(errors).toEqual([])
    expect(titles).toBeGreaterThan(50)
    const manager = host.ctx.get("pluginManager") as {
      listBundles(): Promise<
        {
          name: string
          installed?: boolean
          enabled?: boolean
          meta?: { title?: unknown; error?: string }
          error?: { code?: string; platforms?: string[] }
        }[]
      >
    }
    const bundles = await manager.listBundles()
    expect(bundles.length).toBeGreaterThan(4)
    // A discoverable but unavailable bundle is valid inventory, not a metadata failure.
    const platformErrors = bundles.filter((bundle) => bundle.error?.code === "unsupported-platform")
    if (process.platform === "linux") {
      expect(platformErrors).toEqual([
        expect.objectContaining({
          name: "@deepseek-ai/dsh-cua-bundle",
          installed: false,
          enabled: false,
          error: { code: "unsupported-platform", platforms: ["darwin", "win32"] },
        }),
      ])
    } else {
      expect(platformErrors).toEqual([])
    }
    expect(
      bundles.filter((bundle) => bundle.meta?.error || (bundle.error && !platformErrors.includes(bundle))),
    ).toEqual([])
    // RC.3 exposes official-but-not-installed market candidates in its inventory.
    // Metadata is mandatory for actual shipped/installed bundles, not missing items.
    expect(
      bundles.filter(
        (bundle) => bundle.installed !== false && bundle.name.startsWith("@deepseek-ai/") && !bundle.meta?.title,
      ),
    ).toEqual([])
    expect(
      inventory.entries.filter(
        (entry: any) => entry.enabled && ["failed", "pending", "loading"].includes(entry.fiberPhase),
      ),
    ).toEqual([])
    expect(inventory.agentPresets.filter((preset: any) => preset.isDefault && preset.broken)).toEqual([])
  } finally {
    await host.dispose()
  }
}, 30000)
