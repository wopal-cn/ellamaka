import { describe, expect, test, afterAll } from "bun:test"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { composeFullPatchStack } from "../src/plugins/compose"
import { ownedTempDir, cleanupOwnedTempDirs } from "../../ellamaka-core/test/lib/temp-dir"

afterAll(cleanupOwnedTempDirs)

/**
 * Official-bundle-semantics fixtures: a user plugin declaring the FULL
 * official cordis.patch.yml grammar (disable rows, nested config, !!js
 * expressions) — the shape real third-party plugins ship (e.g.
 * dsh-sandbox-roots). The Bridge composes profile layers VERBATIM from the
 * official loadProfile output; the retired handwritten subset parser could
 * not express any of this.
 */

/** An official loadProfile-style bundle layer with full-grammar patches. */
function officialLayer(packageName: string, patches: unknown[]) {
  return { packageName, patches }
}

describe("full patch stack: official bundle semantics (no Bridge-owned plugin track)", () => {
  test("user plugin bundle layers pass through verbatim (disable rows, config, !!js)", () => {
    const pluginPatches = [
      { id: "sandbox-policy", disabled: true },
      { id: "sandbox", disabled: true },
      {
        insert: [
          {
            id: "sandbox-roots-policy",
            name: "dsh-sandbox-roots",
            config: {
              mode: { __js: "process.env.DSH_PERMISSION_MODE ?? 'workspace-write'" },
              workspaceRoot: { __js: "process.cwd()" },
            },
          },
          { id: "sandbox-roots-sandbox", name: "dsh-sandbox-roots/sandbox" },
        ],
      },
    ]
    const layers = composeFullPatchStack({
      profileLayers: [
        officialLayer("@deepseek-ai/dsh-base", [{ id: "timer", name: "@deepseek-ai/cordis-plugin-timer" }]),
        officialLayer("dsh-sandbox-roots", pluginPatches),
      ],
      userPatches: [{ id: "dsh-plugin:hello", disabled: true }],
      extraPatches: [],
      homePatches: [],
    })
    // The plugin layer is IN the official bundle track, verbatim: the
    // disable rows appear as top-level rows and the config-bearing insert
    // block survives untouched (flattening is the Loader's job).
    expect(layers).toContainEqual({ id: "sandbox-policy", disabled: true })
    expect(layers).toContainEqual({
      insert: [
        { id: "sandbox-roots-policy", name: "dsh-sandbox-roots", config: expect.anything() },
        { id: "sandbox-roots-sandbox", name: "dsh-sandbox-roots/sandbox" },
      ],
    })
    // Composition order: official bundle rows -> user -> (extra/home).
    expect(layers.indexOf(layers.find((l) => (l as { id?: string }).id === "timer"))).toBeLessThan(
      layers.indexOf(layers.find((l) => (l as { id?: string }).id === "sandbox-policy")),
    )
    expect(layers.indexOf(layers.find((l) => "insert" in (l as object)))).toBeLessThan(
      layers.indexOf(layers.find((l) => (l as { id?: string }).id === "dsh-plugin:hello")),
    )
  })

  test("composeFullPatchStack no longer accepts a pluginLayers dimension", () => {
    // The Bridge-owned plugin track is retired: the stack input carries only
    // official layers (TS types enforce this; the runtime shape must not
    // synthesize insert rows from it either).
    const layers = composeFullPatchStack({
      profileLayers: [officialLayer("dsh-sandbox-roots", [{ insert: [{ id: "x", name: "dsh-sandbox-roots" }] }])],
      userPatches: [],
      extraPatches: [],
      homePatches: [],
    } as Parameters<typeof composeFullPatchStack>[0])
    expect(layers).toEqual([{ insert: [{ id: "x", name: "dsh-sandbox-roots" }] }])
  })
})

describe("user bundle name resolution (B1 拆雷, official layers)", () => {
  test("bare names inside official insert blocks resolve to file:// URLs; official layers and file:// names stay untouched", async () => {
    const { resolveUserBundleNames } = await import("../src/plugins/compose")
    const home = ownedTempDir("dsh-compose-resolve-")
    // A fake profile with an installed entity the bare name can resolve to.
    const profileDir = join(home, "home", "profiles", "web", "node_modules", "my-plugin")
    mkdirSync(profileDir, { recursive: true })
    writeFileSync(
      join(profileDir, "package.json"),
      JSON.stringify({ name: "my-plugin", version: "1.0.0", main: "index.js" }),
    )
    writeFileSync(join(profileDir, "index.js"), "export default {}\n")

    // Official insert shape (the form real bundles ship): the bare `name`
    // nested inside the insert block must resolve, mirroring applyEntryPatches.
    const userLayer = [
      {
        insert: [{ id: "entry", name: "my-plugin" }],
      },
    ]
    const resolved = resolveUserBundleNames([{ packageName: "my-plugin", patches: userLayer }], {
      dshRoot: home,
      profile: "web",
    })
    const insertRow = (resolved[0].patches[0] as { insert: { id: string; name: string }[] }).insert[0]
    expect(insertRow.id).toBe("entry")
    expect(insertRow.name).toMatch(/^file:\/\//)
    // Original layer objects are not mutated.
    expect((userLayer[0] as { insert: { name: string }[] }).insert[0].name).toBe("my-plugin")

    // Official @deepseek-ai/* layers stay UNTOUCHED: their bare names resolve
    // natively inside the closure, never rewritten.
    const officialResolved = resolveUserBundleNames(
      [
        {
          packageName: "@deepseek-ai/dsh-base",
          patches: [{ insert: [{ id: "timer", name: "@deepseek-ai/cordis-plugin-timer" }] }],
        },
      ],
      { dshRoot: home, profile: "web" },
    )
    expect((officialResolved[0].patches[0] as { insert: { name: string }[] }).insert[0].name).toBe(
      "@deepseek-ai/cordis-plugin-timer",
    )
  })
})
