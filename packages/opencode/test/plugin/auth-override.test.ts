import { describe, expect } from "bun:test"
import path from "path"
import { pathToFileURL } from "url"
import { Effect, Layer } from "effect"
import { AppFileSystem } from "@wopal/ellamaka-core/filesystem"
import { provideInstance, TestInstance, tmpdirScoped } from "../fixture/fixture"
import { ProviderAuth } from "@/provider/auth"
import { ProviderID } from "../../src/provider/schema"
import { Plugin } from "@/plugin"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { Auth } from "@/auth"
import { Bus } from "@/bus"
import { TestConfig } from "../fixture/config"
import { testEffect } from "../lib/effect"
import { CrossSpawnSpawner } from "@wopal/ellamaka-core/cross-spawn-spawner"

const it = testEffect(Layer.mergeAll(CrossSpawnSpawner.defaultLayer, AppFileSystem.defaultLayer))

function layer(directory: string, plugins: string[]) {
  return ProviderAuth.layer.pipe(
    Layer.provide(Auth.defaultLayer),
    Layer.provide(
      Plugin.layer.pipe(
        Layer.provide(Bus.layer),
        Layer.provide(RuntimeFlags.layer()),
        Layer.provide(
          TestConfig.layer({
            get: () =>
              Effect.succeed({
                plugin: plugins,
                plugin_origins: plugins.map((plugin) => ({
                  spec: plugin,
                  source: path.join(directory, "opencode.json"),
                  scope: "local" as const,
                })),
              }),
            directories: () => Effect.succeed([directory]),
          }),
        ),
      ),
    ),
  )
}

describe("plugin.auth-override", () => {
  it.instance(
    "user plugin overrides built-in github-copilot auth",
    () =>
      Effect.gen(function* () {
        const tmp = yield* TestInstance
        const fs = yield* AppFileSystem.Service
        const pluginDir = path.join(tmp.directory, ".opencode", "plugin")

        yield* fs.writeWithDirs(
          path.join(pluginDir, "custom-copilot-auth.ts"),
          [
            "export default {",
            '  id: "demo.custom-copilot-auth",',
            "  server: async () => ({",
            "    auth: {",
            '      provider: "github-copilot",',
            "      methods: [",
            '        { type: "api", label: "Test Override Auth" },',
            "      ],",
            "      loader: async () => ({ access: 'test-token' }),",
            "    },",
            "  }),",
            "}",
            "",
          ].join("\n"),
        )

        const plain = yield* tmpdirScoped({ git: true })
        const plugin = pathToFileURL(path.join(pluginDir, "custom-copilot-auth.ts")).href
        const methods = yield* ProviderAuth.use.methods().pipe(Effect.provide(layer(tmp.directory, [plugin])))
        const plainMethods = yield* ProviderAuth.use
          .methods()
          .pipe(Effect.provide(layer(plain, [])), provideInstance(plain))

        const copilot = methods[ProviderID.make("github-copilot")]
        expect(copilot).toBeDefined()
        expect(copilot.length).toBe(1)
        expect(copilot[0].label).toBe("Test Override Auth")
        expect(plainMethods[ProviderID.make("github-copilot")][0].label).not.toBe("Test Override Auth")
      }),
    { git: true },
    30000,
  )
})

function pluginLayer(directory: string, plugins: string[]) {
  const source = path.join(directory, "opencode.json")
  return Plugin.layer.pipe(
    Layer.provide(Bus.layer),
    Layer.provide(RuntimeFlags.layer({ disableDefaultPlugins: true })),
    Layer.provide(
      TestConfig.layer({
        get: () =>
          Effect.succeed({
            plugin: plugins,
            plugin_origins: plugins.map((plugin) => ({ spec: plugin, source, scope: "local" as const })),
          }),
        directories: () => Effect.succeed([directory]),
      }),
    ),
  )
}

describe("plugin.config-hook-error-isolation", () => {
  it.instance(
    "one throwing config hook does not stop later plugins' config hooks",
    () =>
      Effect.gen(function* () {
        const tmp = yield* TestInstance
        const fs = yield* AppFileSystem.Service
        const pluginDir = path.join(tmp.directory, ".opencode", "plugin")
        const mark = path.join(tmp.directory, "config-hook-ran.txt")

        yield* fs.writeWithDirs(
          path.join(pluginDir, "throwing-config.ts"),
          [
            "export default {",
            '  id: "demo.throwing-config",',
            "  server: async () => ({",
            '    config: async () => { throw new Error("config hook boom") },',
            "  }),",
            "}",
            "",
          ].join("\n"),
        )
        yield* fs.writeWithDirs(
          path.join(pluginDir, "recording-config.ts"),
          [
            "export default {",
            '  id: "demo.recording-config",',
            "  server: async () => ({",
            `    config: async () => { await Bun.write(${JSON.stringify(mark)}, "ran") },`,
            "  }),",
            "}",
            "",
          ].join("\n"),
        )

        const plugins = [
          pathToFileURL(path.join(pluginDir, "throwing-config.ts")).href,
          pathToFileURL(path.join(pluginDir, "recording-config.ts")).href,
        ]
        const hooks = yield* Plugin.Service.use((plugin) => plugin.list()).pipe(
          Effect.provide(pluginLayer(tmp.directory, plugins)),
          provideInstance(tmp.directory),
        )

        // Both plugin server modules registered a hook. The first hook's
        // config callback threw; isolation means the loop continued and the
        // second plugin's config hook still ran (observed through its marker).
        expect(hooks.length).toBe(2)
        const recorded = yield* Effect.promise(() => Bun.file(mark).text())
        expect(recorded).toBe("ran")
      }),
    { git: true },
    30000,
  )
})
