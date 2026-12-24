import { describe, expect, test } from "bun:test"
import type { Context } from "@deepseek-ai/cordis"
import { AsyncLocalStorage } from "node:async_hooks"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { createAppReady, createValidatedHmr, prepareProfileBundleLayers, supportsOfficialHmr } from "../src/dsh-web"
import { installProfileModuleRouting } from "../src/plugins/profile-resolution"
import { createPackageDshRuntimeApi } from "../src/runtime/loader"

const rootConfig = "/tmp/root-config.yml"
const path = pathToFileURL(rootConfig).href
type IncludeConfig = { path: string; patches: { id: string }[] }

function fixture(options: { apply?: () => void; rejectRestoreAt?: string } = {}) {
  const calls: string[] = []
  const logged: unknown[] = []
  const failure = new Error("original failure")
  const restoration = new Error("restoration failure")
  const include = {
    options: { name: "cordis:include", config: { path, patches: [{ id: "host" }] } },
    async update({ config }: { config: IncludeConfig }) {
      calls.push("update")
      if (options.rejectRestoreAt === "update") throw restoration
      this.options.config = config
    },
  }
  const loader = {
    entries: () => [include],
    async await() {
      calls.push("settle")
      if (options.rejectRestoreAt === "settle") throw restoration
    },
  }
  const ctx = {
    loader,
    get: () => loader,
    logger: { error: (error: unknown) => logged.push(error) },
  } as unknown as Context

  class FakeHmr {
    private readonly transaction = new AsyncLocalStorage<boolean>()

    runExclusive<T>(operation: () => Promise<T>) {
      return this.transaction.run(true, operation)
    }

    async reconcileProfile() {
      if (!this.transaction.getStore()) throw new Error("HMR profile reconciliation must run inside runExclusive")
      options.apply?.()
      if (options.rejectRestoreAt) include.options.config.patches[0].id = "bad"
      return { warnings: [], pending: [] }
    }
  }
  const Wrapped = createValidatedHmr(
    FakeHmr as unknown as typeof import("@deepseek-ai/dsh-hmr").default,
    ctx,
    rootConfig,
    async () => {
      const id = include.options.config.patches[0].id
      calls.push("validate " + id)
      if (id === "bad") throw failure
      if (options.rejectRestoreAt === "validate") throw restoration
    },
  )
  return { hmr: new Wrapped(), calls, include, logged, failure, restoration }
}

describe("official HMR availability", () => {
  test.each([
    { electron: undefined, bridge: true, loader: true, expected: false },
    { electron: "44.11.6", bridge: false, loader: true, expected: false },
    { electron: "44.11.6", bridge: true, loader: false, expected: false },
    { electron: "44.11.6", bridge: true, loader: true, expected: true },
  ])(
    "requires Electron, the realm bridge and the internal loader ($expected)",
    ({ electron, bridge, loader, expected }) => {
      const load = () => (id: string) =>
        id === "node-addon-require-builtin"
          ? { requireBuiltin: () => (bridge ? { internalBinding: () => {} } : undefined) }
          : { ModuleLoader: { fromInternal: () => (loader ? { version: "v2" } : undefined) } }
      expect(supportsOfficialHmr(rootConfig, electron, load)).toBe(expected)
    },
  )

  test("publishes readiness once at commit and honors unsubscription", () => {
    const ready = createAppReady()
    const calls: string[] = []
    ready.service.onReady(() => calls.push("early"))
    const unsubscribe = ready.service.onReady(() => calls.push("unsubscribed"))
    unsubscribe()
    expect(calls).toEqual([])
    ready.commit()
    ready.commit()
    ready.service.onReady(() => calls.push("late"))
    expect(calls).toEqual(["early", "late"])
  })
})

describe("official HMR validation", () => {
  test("runs Ellamaka validation after a successful reconciliation", async () => {
    const { hmr, calls } = fixture()
    expect(await hmr.runExclusive(() => hmr.reconcileProfile())).toEqual({ warnings: [], pending: [] })
    expect(calls).toEqual(["validate host"])
  })

  test("does not touch Include outside a transaction or when a preflight fails", async () => {
    const preflight = new Error("invalid profile patch")
    const { hmr, calls, include } = fixture({
      apply: () => {
        throw preflight
      },
    })
    await expect(hmr.reconcileProfile()).rejects.toThrow("must run inside runExclusive")
    await expect(hmr.runExclusive(() => hmr.reconcileProfile())).rejects.toBe(preflight)
    expect(calls).toEqual([])
    expect(include.options.config.patches).toEqual([{ id: "host" }])
  })

  test("restores an in-place patch mutation and validates the settled original configuration", async () => {
    const { hmr, calls, include, failure } = fixture({
      apply: () => {
        include.options.config.patches[0].id = "bad"
      },
    })
    await expect(hmr.runExclusive(() => hmr.reconcileProfile())).rejects.toBe(failure)
    expect(calls).toEqual(["validate bad", "update", "settle", "validate host"])
    expect(include.options.config.patches).toEqual([{ id: "host" }])
  })

  test.each(["update", "settle", "validate"])("preserves both errors when restoration fails at %s", async (stage) => {
    const { hmr, logged, failure, restoration } = fixture({ rejectRestoreAt: stage })
    const error = await hmr.runExclusive(() => hmr.reconcileProfile()).catch((error: unknown) => error)
    expect(error).toBeInstanceOf(AggregateError)
    expect((error as AggregateError).errors).toEqual([failure, restoration])
    expect(logged).toEqual([error])
  })
})

function createUserClientPluginFixture(dshRoot: string, profileName: string) {
  const profileDir = join(dshRoot, "home", "profiles", profileName)
  const pkgDir = join(profileDir, "node_modules", "@test", "hmr-client-plugin")
  mkdirSync(pkgDir, { recursive: true })
  writeFileSync(
    join(profileDir, "package.json"),
    JSON.stringify({
      name: `dsh-profile-${profileName}`,
      private: true,
      dsh: { profile: { bundles: ["@test/hmr-client-plugin"] } },
      dependencies: { "@test/hmr-client-plugin": "1.0.0" },
    }),
  )
  writeFileSync(
    join(pkgDir, "package.json"),
    JSON.stringify({
      name: "@test/hmr-client-plugin",
      version: "1.0.0",
      type: "module",
      exports: {
        ".": "./host.js",
        "./sub": "./sub.js",
        "./client": "./client.js",
        "./package.json": "./package.json",
      },
      dsh: {
        bundle: { patch: "./cordis.patch.yml" },
        client: { platform: "web" },
      },
    }),
  )
  writeFileSync(join(pkgDir, "host.js"), 'export const name = "hmr-client-plugin"\nexport function apply() {}\n')
  writeFileSync(join(pkgDir, "sub.js"), 'export const name = "hmr-client-sub"\nexport function apply() {}\n')
  writeFileSync(
    join(pkgDir, "client.js"),
    "window.__ModuleLoader__.load({ id: '@test/hmr-client-plugin', factory: () => ({}) })\n",
  )
  writeFileSync(
    join(pkgDir, "cordis.patch.yml"),
    "- insert:\n    - id: hmr-client\n      name: '@test/hmr-client-plugin'\n",
  )
  return { profileDir, pkgDir }
}

describe("web profile bundle layer naming and ClientModuleRegistry HMR lifecycle", () => {
  test("preserves bare package specifiers on web while resolving user bundle names on ellamaka-tools", () => {
    const dshRoot = realpathSync(mkdtempSync(join(tmpdir(), "dsh-bundle-layers-")))
    try {
      const installAnchor = createRequire(import.meta.url).resolve("@deepseek-ai/dsh/package.json")
      createUserClientPluginFixture(dshRoot, "web")
      createUserClientPluginFixture(dshRoot, "ellamaka-tools")
      const input = [
        {
          packageName: "@test/hmr-client-plugin",
          patches: [
            {
              insert: [
                { id: "hmr-client", name: "@test/hmr-client-plugin" },
                { id: "hmr-client-sub", name: "@test/hmr-client-plugin/sub" },
              ],
            },
          ],
        },
      ]

      const webLayers = prepareProfileBundleLayers("web", input, { installAnchor, dshRoot })
      const webRows = (webLayers[0].patches[0] as { insert: { name: string }[] }).insert
      expect(webRows.map((row) => row.name)).toEqual(["@test/hmr-client-plugin", "@test/hmr-client-plugin/sub"])

      const toolsLayers = prepareProfileBundleLayers("ellamaka-tools", input, { installAnchor, dshRoot })
      const toolsRows = (toolsLayers[0].patches[0] as { insert: { name: string }[] }).insert
      expect(toolsRows[0].name).toMatch(/^file:\/\/.*host\.js$/)
      expect(toolsRows[1].name).toMatch(/^file:\/\/.*sub\.js$/)
      // Original layer data stays untouched.
      expect((input[0].patches[0] as { insert: { name: string }[] }).insert[0].name).toBe("@test/hmr-client-plugin")
    } finally {
      rmSync(dshRoot, { recursive: true, force: true })
    }
  })

  test("hot-reconcile, uninstall, and reinstall leave zero zombie sources in ClientModuleRegistry", async () => {
    const dshRoot = realpathSync(mkdtempSync(join(tmpdir(), "dsh-client-hmr-lifecycle-")))
    const runtime = createPackageDshRuntimeApi()
    const installAnchor = createRequire(import.meta.url).resolve("@deepseek-ai/dsh/package.json")
    const closureRequire = createRequire(installAnchor)
    const loaderModule = closureRequire("@deepseek-ai/cordis-plugin-loader") as {
      EntryTree: { prototype: Parameters<typeof installProfileModuleRouting>[0] }
    }
    const { ClientModuleRegistry } = closureRequire("@deepseek-ai/dsh-client-modules") as {
      ClientModuleRegistry: new (ctx: Context) => {
        graph(): { entries: { id: string }[] }
        sources: Map<string, { loaderName: string; packageName: string }>
      }
    }
    const ctx = new runtime.cordis.Context()
    const warnings: unknown[] = []
    ctx.logger.warn = (...args: unknown[]) => {
      warnings.push(args.map((arg) => (arg instanceof Error ? arg.message : String(arg))).join(" "))
    }

    try {
      const { profileDir } = createUserClientPluginFixture(dshRoot, "web")
      const rootConfig = join(profileDir, "cordis.yml")
      writeFileSync(rootConfig, "[]\n")
      ctx.baseUrl = pathToFileURL(profileDir).href + "/"
      ctx.provide("profileContext", {
        name: "web",
        dir: profileDir,
        patchPath: join(profileDir, "cordis.patch.yml"),
        installAnchor,
        cwd: profileDir,
        home: join(dshRoot, "home"),
        startedBundles: ["@test/hmr-client-plugin"],
        overlayPaths: [],
      })

      await ctx.registry.plugin(runtime.pluginLoader)
      installProfileModuleRouting(loaderModule.EntryTree.prototype)

      const userLayer = {
        packageName: "@test/hmr-client-plugin",
        patches: [
          {
            insert: [
              { id: "hmr-client", name: "@test/hmr-client-plugin", config: { step: 1 } },
              { id: "hmr-client-sub", name: "@test/hmr-client-plugin/sub" },
            ],
          },
        ],
      }
      const bootPatches = prepareProfileBundleLayers("web", [userLayer], { installAnchor, dshRoot }).flatMap(
        (layer) => layer.patches,
      )
      await runtime.appBoot.mountRootInclude(
        ctx as unknown as Parameters<typeof runtime.appBoot.mountRootInclude>[0],
        rootConfig,
        bootPatches as Parameters<typeof runtime.appBoot.mountRootInclude>[2],
      )
      await ctx.get("loader")!.await()

      await ctx.registry.plugin(ClientModuleRegistry as never)
      const clientModules = ctx.get("clientModules" as never) as {
        graph(): { entries: { id: string }[] }
        sources: Map<string, { loaderName: string; packageName: string }>
      }
      const flushMicrotasks = async () => {
        await Promise.resolve()
        await Promise.resolve()
      }

      // 1. Boot mounted the plugin with a single canonical bare-specifier client source.
      expect(clientModules.graph().entries.map((entry) => entry.id)).toEqual(["@test/hmr-client-plugin"])
      expect([...clientModules.sources.values()].map((source) => source.loaderName)).toEqual([
        "@test/hmr-client-plugin",
      ])

      // 2. Official HMR / config-editor reconciles using bare package names from readProfilePatches.
      await runtime.appBoot.recomposeProfile(
        ctx as unknown as Parameters<typeof runtime.appBoot.recomposeProfile>[0],
        [{ insert: [{ id: "hmr-client", name: "@test/hmr-client-plugin", config: { step: 2 } }] }] as Parameters<
          typeof runtime.appBoot.recomposeProfile
        >[1],
        "dsh",
      )
      await flushMicrotasks()
      expect(warnings).toEqual([])
      expect([...clientModules.sources.values()].map((source) => source.loaderName)).toEqual([
        "@test/hmr-client-plugin",
      ])
      expect(clientModules.graph().entries.map((entry) => entry.id)).toEqual(["@test/hmr-client-plugin"])

      // 3. Uninstall / disable removes the entry: zero zombie sources may remain in ClientModuleRegistry.
      await runtime.appBoot.recomposeProfile(
        ctx as unknown as Parameters<typeof runtime.appBoot.recomposeProfile>[0],
        [] as Parameters<typeof runtime.appBoot.recomposeProfile>[1],
        "dsh",
      )
      await flushMicrotasks()
      expect(warnings).toEqual([])
      expect(clientModules.sources.size).toBe(0)
      expect(clientModules.graph().entries).toEqual([])

      // 4. Reinstall mounts the plugin again cleanly with zero duplicate-source warnings.
      await runtime.appBoot.recomposeProfile(
        ctx as unknown as Parameters<typeof runtime.appBoot.recomposeProfile>[0],
        [{ insert: [{ id: "hmr-client", name: "@test/hmr-client-plugin", config: { step: 3 } }] }] as Parameters<
          typeof runtime.appBoot.recomposeProfile
        >[1],
        "dsh",
      )
      await flushMicrotasks()
      expect(warnings).toEqual([])
      expect([...clientModules.sources.values()].map((source) => source.loaderName)).toEqual([
        "@test/hmr-client-plugin",
      ])
      expect(clientModules.graph().entries.map((entry) => entry.id)).toEqual(["@test/hmr-client-plugin"])
    } finally {
      await ctx.fiber.dispose().catch(() => undefined)
      rmSync(dshRoot, { recursive: true, force: true })
    }
  })
})
