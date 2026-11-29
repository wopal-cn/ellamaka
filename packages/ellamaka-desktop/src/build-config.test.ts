import { describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { resolveBuildChannel } from "@wopal/ellamaka-release/channel-resolve"
import viteConfigExport from "../electron.vite.config"
import { scopedEnv } from "../test/fixture/process-env"

const root = join(import.meta.dir, "..")

const nodePtyPkg = `@lydell/node-pty-${process.platform}-${process.arch}`

// electron-builder.config.ts resolves the channel strictly at import time, so
// the import needs a vocabulary-valid channel in the environment.
const builder = await (async () => {
  using _scope = scopedEnv({ ELLAMAKA_CHANNEL: "local" })
  return await import("../electron-builder.config")
})()

type ViteConfig = Awaited<typeof viteConfigExport>

async function resolveViteConfig(): Promise<ViteConfig> {
  return typeof viteConfigExport === "function"
    ? await viteConfigExport({ command: "build", mode: "production" })
    : viteConfigExport
}

async function resolveMainBuild() {
  const config = await resolveViteConfig()
  const main = config.main
  if (!main?.build) throw new Error("main build config missing")
  return main.build
}

describe("electron.vite.config.ts channel resolution", () => {
  test("injects the shared channel vocabulary into the main bundle only", async () => {
    const config = await resolveViteConfig()

    // One injection point: the main bundle's define, computed by the shared
    // resolver with the local fallback the dev chain relies on.
    expect(config.main?.define?.["import.meta.env.ELLAMAKA_CHANNEL"]).toBe(
      JSON.stringify(resolveBuildChannel(process.env.ELLAMAKA_CHANNEL, "local")),
    )
    // The renderer receives it through the shared appPlugin (ellamaka-app
    // vite.js). A renderer-section define would be the same value injected a
    // second time, so the two places could drift apart.
    expect(config.renderer?.define?.["import.meta.env.ELLAMAKA_CHANNEL"]).toBeUndefined()
  })

  test("resolves the renderer publicDir against the renderer root to the app's public directory", async () => {
    const config = await resolveViteConfig()
    const renderer = config.renderer
    if (!renderer) throw new Error("renderer config missing")

    // Vite resolves `publicDir` relative to `root`, not the config file.
    const resolved = join(root, String(renderer.root), String(renderer.publicDir))
    expect(existsSync(resolved)).toBe(true)
    expect(existsSync(join(resolved, "oc-theme-preload.js"))).toBe(true)
  })
})

describe("Desktop main bundle config", () => {
  test("inlines the TypeScript-only workspace package instead of externalizing it", async () => {
    const build = await resolveMainBuild()
    const externalize = build.externalizeDeps

    expect(externalize).not.toBe(true)
    if (typeof externalize !== "object" || externalize === null) throw new Error("externalizeDeps not configured")
    // `@wopal/ellamaka-core` ships `.ts` sources; leaving it external would make
    // the packaged main process depend on runtime type stripping plus the
    // workspace package being shipped.
    expect(externalize.exclude).toEqual(["@wopal/ellamaka-core"])
    expect(externalize.include).toEqual([nodePtyPkg])
  })

  test("keeps every other externalization and entry point unchanged", async () => {
    const build = await resolveMainBuild()

    expect(build.rollupOptions?.external).toEqual(["kerberos"])
    expect(Object.keys(build.rollupOptions?.input ?? {})).toEqual(["index", "sidecar", "source-ts-loader"])
  })
})

describe("electron-builder.config.ts channel resolution", () => {
  test("strict resolution rejects an out-of-vocabulary channel", () => {
    // Fail-closed: a misconfigured build must never ship with the wrong identity.
    expect(() => resolveBuildChannel(undefined)).toThrow()
    expect(() => resolveBuildChannel("dev")).toThrow()
  })

  test("stable publishes a generic feed under the release identity", () => {
    const config = builder.buildDesktopConfig("stable", {})
    const identity = builder.resolveDesktopBuildIdentity("stable")

    expect(config.appId).toBe("ai.ellamaka.desktop")
    expect(config.productName).toBe("Ellamaka")
    expect(config.extraMetadata?.name).toBe("ellamaka")
    expect(config.protocols).toEqual({ name: "Ellamaka", schemes: ["ellamaka"] })
    expect(config.publish).toEqual({
      provider: "generic",
      url: "https://download.coursedao.com/ellamaka-desktop/latest",
      channel: "latest",
    })
    expect(identity.artifactPrefix).toBe("ellamaka-desktop")
  })

  test("beta carries its own identity and feed", () => {
    const config = builder.buildDesktopConfig("beta", {})

    expect(config.appId).toBe("ai.ellamaka.desktop.beta")
    expect(config.productName).toBe("Ellamaka Beta")
    expect(config.extraMetadata?.name).toBe("ellamaka-beta")
    expect(config.publish).toEqual({
      provider: "generic",
      url: "https://download.coursedao.com/ellamaka-desktop/beta/latest",
      channel: "latest",
    })
  })

  test("main and local share the main identity and never publish", () => {
    for (const channel of ["main", "local"] as const) {
      const config = builder.buildDesktopConfig(channel, {})
      expect(config.appId).toBe("ai.ellamaka.desktop.main")
      expect(config.productName).toBe("Ellamaka Main")
      expect(config.extraMetadata?.name).toBe("ellamaka-main")
      expect(config.publish).toBeUndefined()
    }
  })

  test("release builds defer the version to package.json and dev stamps override it", () => {
    const release = builder.buildDesktopConfig("stable", { ELLAMAKA_RELEASE: "true", ELLAMAKA_VERSION: "9.9.9" })
    expect(release.extraMetadata?.version).toBeUndefined()

    const devStamp = builder.buildDesktopConfig("local", { ELLAMAKA_VERSION: " 9.9.9 " })
    expect(devStamp.extraMetadata?.version).toBe("9.9.9")
  })

  test("truncates the build id and forwards an explicit Electron distribution", () => {
    const config = builder.buildDesktopConfig("local", {
      ELLAMAKA_BUILD_ID: "0123456789abcdef0123",
      ELECTRON_DIST: "/opt/electron",
    })

    expect(config.extraMetadata?.ellamakaBuild).toBe("0123456789abcdef0123")
    expect(config.buildVersion).toBe("0123456789ab")
    expect(config.electronDist).toBe("/opt/electron")
  })

  test("keeps the channel-prefixed artifact name and platform targets", () => {
    const beta = builder.buildDesktopConfig("beta", {})
    expect(beta.artifactName).toBe("ellamaka-desktop-beta-${os}-${arch}.${ext}")
    expect(beta.mac?.artifactName).toBe("ellamaka-desktop-beta-${os}-${arch}.${ext}")

    const stable = builder.buildDesktopConfig("stable", {})
    expect(stable.linux?.target).toEqual(["AppImage", "deb"])
    expect(stable.mac?.target).toEqual(["dmg", "zip"])
    expect(stable.win?.target).toEqual(["nsis"])
    // macOS ad-hoc signs: identity "-" keeps the local build unsigned-but-valid.
    expect(stable.mac?.identity).toBe("-")
  })
})
