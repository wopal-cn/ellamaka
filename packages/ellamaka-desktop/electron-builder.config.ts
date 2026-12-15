import type { Configuration } from "electron-builder"
import { resolveBuildChannel, type BuildChannel } from "@wopal/ellamaka-release/channel-resolve"

// electron-builder publish feed URL per channel (stable/beta publish; main
// and local never publish). The feed name itself (e.g. "/beta/latest") is
// electron-updater's own feed concept, out of the build channel vocabulary.
const PUBLISH_URLS: Record<BuildChannel, string | undefined> = {
  beta: "https://download.coursedao.com/ellamaka-desktop/beta/latest",
  stable: "https://download.coursedao.com/ellamaka-desktop/latest",
  main: undefined,
  local: undefined,
}

const PACKAGE_NAMES: Record<BuildChannel, string> = {
  beta: "ellamaka-beta",
  main: "ellamaka-main",
  stable: "ellamaka",
  local: "ellamaka-main",
}

const ARTIFACT_PREFIXES: Record<BuildChannel, string> = {
  beta: "ellamaka-desktop-beta",
  stable: "ellamaka-desktop",
  main: "ellamaka-desktop",
  local: "ellamaka-desktop",
}

const APP_IDS: Record<BuildChannel, string> = {
  beta: "ai.ellamaka.desktop.beta",
  main: "ai.ellamaka.desktop.main",
  stable: "ai.ellamaka.desktop",
  local: "ai.ellamaka.desktop.main",
}

const PRODUCT_NAMES: Record<BuildChannel, string> = {
  beta: "Ellamaka Beta",
  main: "Ellamaka Main",
  stable: "Ellamaka",
  local: "Ellamaka Main",
}

const PROTOCOL_NAMES: Record<BuildChannel, string> = {
  beta: "Ellamaka Beta",
  main: "Ellamaka",
  stable: "Ellamaka",
  local: "Ellamaka",
}

/** The channel-dependent release identity the packaged app carries. */
export type DesktopBuildIdentity = {
  appId: string
  productName: string
  packageName: string
  artifactPrefix: string
  protocolName: string
  publishUrl: string | undefined
}

export function resolveDesktopBuildIdentity(channel: BuildChannel): DesktopBuildIdentity {
  return {
    appId: APP_IDS[channel],
    productName: PRODUCT_NAMES[channel],
    packageName: PACKAGE_NAMES[channel],
    artifactPrefix: ARTIFACT_PREFIXES[channel],
    protocolName: PROTOCOL_NAMES[channel],
    publishUrl: PUBLISH_URLS[channel],
  }
}

/**
 * The full electron-builder configuration as a pure function of the channel
 * and the build environment. The default export feeds it the real process
 * environment; tests call it with explicit inputs instead of reading this file.
 *
 * Channel resolution stays strict (fail-closed) at the entry point: an
 * out-of-vocabulary `ELLAMAKA_CHANNEL` throws so a misconfigured build never
 * ships with the wrong identity.
 */
export function buildDesktopConfig(channel: BuildChannel, env: NodeJS.ProcessEnv = process.env): Configuration {
  const identity = resolveDesktopBuildIdentity(channel)

  // 版本真相源 = 本包 package.json（docs/DISTRIBUTION.md §3.2）。release 构建
  // 让 electron-builder 原生读它的 version（CI 已校验 tag == 锚点文件），
  // 只有非 release 构建（dev stamp）才用 ELLAMAKA_VERSION 覆盖。
  const isRelease = env.ELLAMAKA_RELEASE === "true"
  const version = isRelease ? undefined : env.ELLAMAKA_VERSION?.trim()
  const build = env.ELLAMAKA_BUILD_ID?.trim()
  const buildVersion = build ? build.slice(0, 12) : undefined
  const electronDist = env.ELECTRON_DIST?.trim()

  const publish =
    identity.publishUrl === undefined
      ? undefined
      : { provider: "generic" as const, url: identity.publishUrl, channel: "latest" }

  return {
    ...(electronDist ? { electronDist } : {}),
    ...(buildVersion ? { buildVersion } : {}),
    artifactName: `${identity.artifactPrefix}-\${os}-\${arch}.\${ext}`,
    appId: identity.appId,
    productName: identity.productName,
    copyright: "Copyright © 2025 Ellamaka",
    extraMetadata: {
      name: identity.packageName,
      ...(version ? { version } : {}),
      ...(build ? { ellamakaBuild: build } : {}),
    },
    directories: {
      output: "dist",
      buildResources: "resources",
    },
    files: ["out/**/*", "resources/**/*", "!resources/release-identity.json", "!resources/pnpm/**"],
    extraResources: [
      {
        // release-identity.json must live outside app.asar (Contents/Resources)
        // so external consumers (wopal-cli) can probe the embedded identity.
        from: "resources/release-identity.json",
        to: "release-identity.json",
      },
      {
        // Bundled pnpm (`pnpm.mjs` + `worker.js`) must live outside app.asar so
        // Electron Node workers can load worker.js directly across platforms.
        from: "resources/pnpm",
        to: "pnpm",
      },
    ],
    protocols: {
      name: identity.protocolName,
      schemes: ["ellamaka"],
    },
    ...(publish ? { publish } : {}),
    mac: {
      category: "public.app-category.developer-tools",
      icon: "resources/icons/icon.icns",
      identity: "-",
      hardenedRuntime: false,
      gatekeeperAssess: false,
      entitlements: "resources/entitlements.plist",
      entitlementsInherit: "resources/entitlements.plist",
      notarize: false,
      target: ["dmg", "zip"],
      artifactName: `${identity.artifactPrefix}-\${os}-\${arch}.\${ext}`,
    },
    dmg: {
      sign: false,
    },
    win: {
      icon: "resources/icons/icon.ico",
      target: ["nsis"],
      verifyUpdateCodeSignature: false,
      executableName: "ellamaka",
    },
    nsis: {
      oneClick: true,
      perMachine: false,
      installerIcon: "resources/icons/icon.ico",
      installerHeaderIcon: "resources/icons/icon.ico",
    },
    linux: {
      icon: "resources/icons",
      category: "Development",
      target: ["AppImage", "deb"],
      artifactName: `${identity.artifactPrefix}-\${os}-\${arch}.\${ext}`,
      executableName: "ellamaka",
    },
  }
}

export default buildDesktopConfig(resolveBuildChannel(process.env.ELLAMAKA_CHANNEL))
