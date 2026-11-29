import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  InstallationLocal,
  InstallationVersion,
  InstallationVersionBase,
  stripPrerelease,
} from "@wopal/ellamaka-core/installation/version"
import { collectPluginDependencies } from "@wopal/ellamaka-core/plugin-dependencies"
import { compatibilityPluginDependency } from "../../src/core/plugin-dependency-preparation"

/**
 * Plugin dependency writes live behind explicit preparation boundaries: the
 * instance contributor (ellamaka-core) and the non-Space compatibility
 * preparation (opencode). Both pin the branded `@wopal/ellamaka-plugin` at the
 * prerelease-stripped base version, and config/TUI readers carry no install pin.
 *
 * These assertions exercise the real exported contract instead of reading the
 * preparation sources as text: the compatibility pin is called, the dependency
 * collector resolves a real temp plugin tree, and the published package is
 * read from its own manifest.
 */

const HOST_PLUGIN_CONTRACT = "@wopal/ellamaka-plugin"

async function withPlugins<A>(layout: Record<string, Record<string, unknown>>, body: (dir: string) => Promise<A>) {
  const dir = await mkdtemp(join(tmpdir(), "ellamaka-plugin-pin-"))
  try {
    for (const [rel, manifest] of Object.entries(layout)) {
      const file = join(dir, rel)
      await mkdir(join(file, ".."), { recursive: true })
      await writeFile(file, JSON.stringify(manifest))
    }
    return await body(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

describe("plugin contract pin", () => {
  test("the compatibility preparation pins the branded package, never the upstream name", () => {
    const pin = compatibilityPluginDependency()
    expect(pin.name).toBe(HOST_PLUGIN_CONTRACT)
  })

  test("the pin version is the prerelease-stripped base, not the candidate tag", () => {
    // A local build leaves the dependency unpinned so the workspace link wins;
    // a released build pins the published base version. Either way it follows
    // the strip-prerelease contract, never the candidate tag.
    expect(compatibilityPluginDependency().version).toBe(InstallationLocal ? undefined : InstallationVersionBase)
    expect(InstallationVersionBase).toBe(stripPrerelease(InstallationVersion))
    expect(stripPrerelease("2.0.5-rc.7")).toBe("2.0.5")
    expect(stripPrerelease("2.0.5")).toBe("2.0.5")
  })

  test("the collector treats the branded package as the host contract, not a plugin dependency", async () => {
    await withPlugins(
      {
        "plugins/demo/package.json": {
          name: "demo-plugin",
          dependencies: { [HOST_PLUGIN_CONTRACT]: "2.0.5", "left-pad": "^1.0.0" },
        },
      },
      async (dir) => {
        const collected = await collectPluginDependencies(dir)
        // The branded contract is stripped from the install list (the host
        // supplies it) but stays visible in the per-plugin snapshot.
        expect(collected.deps.map((dep) => dep.name)).toEqual(["left-pad"])
        expect(collected.plugins["demo-plugin"].deps).toHaveProperty(HOST_PLUGIN_CONTRACT)
        expect(collected.plugins["demo-plugin"].deps).toHaveProperty("left-pad")
      },
    )
  })

  test("the published plugin contract package carries the branded name", async () => {
    const manifest = JSON.parse(
      await readFile(new URL("../../../plugin/package.json", import.meta.url), "utf8"),
    ) as { name: string; dependencies?: Record<string, string> }
    expect(manifest.name).toBe(HOST_PLUGIN_CONTRACT)
    // No upstream scoped dependency may leak into the fork's public contract.
    for (const dependency of Object.keys(manifest.dependencies ?? {})) {
      expect(dependency.startsWith("@opencode-ai/")).toBe(false)
    }
  })
})
