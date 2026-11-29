import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import ts from "typescript"
import { scopedEnv } from "./fixture/process-env"

const root = join(import.meta.dir, "..", "..", "..")

async function source(path: string) {
  return Bun.file(new URL(path, `file://${root}/`)).text()
}

/**
 * `electron-builder.config.ts` resolves its channel at module load, so the
 * import needs a vocabulary-valid channel in the environment. The channel
 * matrix itself is asserted by calling `buildDesktopConfig(channel, env)`
 * directly with the environment it should read — the real config object is the
 * product behavior, not a string in the file.
 */
const builder = await (async () => {
  using _scope = scopedEnv({ ELLAMAKA_CHANNEL: "stable" })
  return await import("../../ellamaka-desktop/electron-builder.config")
})()

function parseSource(relative: string): ts.SourceFile {
  return ts.createSourceFile(relative, readFileSync(join(root, relative), "utf-8"), ts.ScriptTarget.Latest, true)
}

function walk(source: ts.SourceFile, visit: (node: ts.Node) => void): void {
  const recur = (node: ts.Node) => {
    visit(node)
    ts.forEachChild(node, recur)
  }
  recur(source)
}

function dottedName(node: ts.Node | undefined): string | undefined {
  if (!node) return undefined
  if (ts.isIdentifier(node)) return node.text
  if (ts.isPropertyAccessExpression(node)) {
    const left = dottedName(node.expression)
    return left === undefined ? undefined : `${left}.${node.name.text}`
  }
  return undefined
}

describe("desktop release repair", () => {
  test("publishes only beta or stable with one build context", async () => {
    const workflow = await source(".github/workflows/publish-ellamaka-desktop.yml")

    expect(workflow).toContain('default: "stable"')
    expect(workflow).toContain("channel: ${{ steps.version.outputs.channel }}")
    expect(workflow).toContain("ELLAMAKA_CHANNEL: ${{ needs.version.outputs.channel }}")
    expect(workflow).toContain("ELLAMAKA_VERSION: ${{ needs.version.outputs.version }}")
    expect(workflow).not.toContain("Build sidecar (Node.js runtime)")
    expect(workflow).toContain("--publish never")
  })

  test("release triggered by desktop tag push, with dispatch as re-release/dev path", async () => {
    const workflow = await source(".github/workflows/publish-ellamaka-desktop.yml")

    expect(workflow).toContain("workflow_dispatch:")
    expect(workflow).toMatch(/\n  push:\s*\n\s*tags:\s*\[\s*"ellamaka-desktop-v\*"\s*\]/)
    expect(workflow).toContain('github.event_name }}" = "push"')
    expect(workflow).toContain("${GITHUB_REF_NAME#ellamaka-desktop-v}")
  })

  test("dispatch channel choice offers only publishable channels (stable|beta)", async () => {
    const workflow = await source(".github/workflows/publish-ellamaka-desktop.yml")

    // main/local are local-only build channels: scripts/prebuild.ts writes a
    // development identity for them, yet the release job takes the stable
    // publish path for any non-beta channel. Offering main in the dispatch
    // surface makes "publish a dev-identity build to the stable feed" a
    // one-click operation, so it must not be selectable at all.
    const options = workflow.slice(
      workflow.indexOf('description: "Desktop build channel"'),
      workflow.indexOf('description: "Target platform(s) to build"'),
    )
    expect(options).toContain('default: "stable"')
    expect(options).toContain("- stable")
    expect(options).toContain("- beta")
    expect(options).not.toContain("- main")
    expect(options).not.toContain("- local")
  })

  test("dispatch validation fails closed on channel vocabulary and version shape", async () => {
    const workflow = await source(".github/workflows/publish-ellamaka-desktop.yml")

    // Out-of-vocabulary channels (main/local included) are rejected before
    // anything is built, and an explicit channel contradicting the
    // version-shape-derived channel fails the run — mirroring the build-env
    // fail-closed rule (D-03).
    expect(workflow).toContain("expected stable or beta")
    expect(workflow).toContain("main/local are local-only and never publishable")
    expect(workflow).toContain('inferred_channel="beta"')
    expect(workflow).toContain('inferred_channel="stable"')
    expect(workflow).toContain("contradicts version")

    // The guards must run inside the dispatch validation, before the build job
    // consumes the resolved channel.
    const vocabularyIdx = workflow.indexOf("main/local are local-only and never publishable")
    const mismatchIdx = workflow.indexOf("contradicts version")
    const buildIdx = workflow.indexOf("ELLAMAKA_CHANNEL: ${{ needs.version.outputs.channel }}")
    expect(vocabularyIdx).toBeGreaterThan(-1)
    expect(mismatchIdx).toBeGreaterThan(vocabularyIdx)
    expect(buildIdx).toBeGreaterThan(mismatchIdx)
  })

  test("release builds gate version against the desktop anchor package.json", async () => {
    const workflow = await source(".github/workflows/publish-ellamaka-desktop.yml")

    expect(workflow).toContain("packages/ellamaka-desktop/package.json")
    expect(workflow).toContain("Validate version matches package.json anchor")
  })

  test("isolates beta storage and fails closed on existing manifest", async () => {
    const workflow = await source(".github/workflows/publish-ellamaka-desktop.yml")

    expect(workflow).toContain('CHANNEL" = "beta"')
    expect(workflow).toContain("ellamaka-desktop/beta")
    // Per §9, use head-object to check for existing manifest (fail-closed),
    // not list-objects-v2 for recursive clear.
    expect(workflow).toContain("head-object")
    expect(workflow).not.toContain('aws s3 rm "s3://wopal-release/${VERSION_PREFIX}/"')
    expect(workflow).toContain("effective manifest already exists")
    expect(workflow).toContain(".zip.blockmap")
    expect(workflow).toContain(".exe.blockmap")
    // Latest manifest upload
    expect(workflow).toContain("${LATEST_PREFIX}/manifest.json")
    // TTL: versioned 30-day, latest 60-second, no legacy values
    expect(workflow).toContain("max-age=2592000")
    expect(workflow).toContain("max-age=60")
    expect(workflow).not.toContain("max-age=604800")
    expect(workflow).not.toContain("max-age=300")
    // Purge URL includes latest manifest
    expect(workflow).toContain("${LATEST_BASE}/manifest.json")
  })

  test("injects release version and ad-hoc signs macOS", () => {
    // Real config objects per channel: version injection, build identity,
    // product naming, and the ad-hoc signing identity are object fields.
    const beta = builder.buildDesktopConfig("beta", {
      ELLAMAKA_VERSION: "9.9.9",
      ELLAMAKA_BUILD_ID: "abcdef123456789",
    })
    expect(beta.mac?.identity).toBe("-")
    expect(beta.extraMetadata?.name).toBe("ellamaka-beta")
    expect(beta.extraMetadata?.version).toBe("9.9.9")
    expect(beta.extraMetadata?.ellamakaBuild).toBe("abcdef123456789")
    // The build version is the 12-char prefix of the build id.
    expect(beta.buildVersion).toBe("abcdef123456")
    expect(beta.win?.executableName).toBe("ellamaka")
    expect(beta.publish).toEqual({
      provider: "generic",
      url: "https://download.coursedao.com/ellamaka-desktop/beta/latest",
      channel: "latest",
    })

    // A release build defers the version to the package.json anchor: the
    // ELLAMAKA_RELEASE override must be ignored rather than stamped.
    const release = builder.buildDesktopConfig("stable", { ELLAMAKA_RELEASE: "true", ELLAMAKA_VERSION: "9.9.9" })
    expect(release.extraMetadata?.version).toBeUndefined()
    expect(release.publish).toEqual({
      provider: "generic",
      url: "https://download.coursedao.com/ellamaka-desktop/latest",
      channel: "latest",
    })
  })

  test("enables isolated beta update checks", () => {
    // constants.ts cannot be imported here (it reads import.meta.env at load
    // and pulls in electron); its CHANNEL/UPDATER_ENABLED matrix is covered
    // behaviorally by packages/ellamaka-desktop/src/main/constants.test.ts.
    // What is unique to the updater is the prerelease opt-in: assert the real
    // assignment shape in the AST, so only the beta channel allows prerelease
    // updates and a rewrite that drops or widens it fails here.
    const updater = parseSource("packages/ellamaka-desktop/src/main/updater.ts")

    let allowPrerelease: ts.Node | undefined
    walk(updater, (node) => {
      if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return
      if (dottedName(node.left) === "autoUpdater.allowPrerelease") allowPrerelease = node.right
    })
    expect(allowPrerelease, "the updater must set autoUpdater.allowPrerelease").toBeDefined()

    const right = allowPrerelease!
    if (!ts.isBinaryExpression(right)) throw new Error("allowPrerelease must be a comparison")
    expect(right.operatorToken.kind).toBe(ts.SyntaxKind.EqualsEqualsEqualsToken)
    expect(dottedName(right.left)).toBe("CHANNEL")
    expect(ts.isStringLiteralLike(right.right) ? right.right.text : undefined).toBe("beta")
  })

  test("pins release workflows to Node 24-native official actions", async () => {
    const cli = await source(".github/workflows/publish-ellamaka-cli.yml")
    const desktop = await source(".github/workflows/publish-ellamaka-desktop.yml")

    expect(cli).toContain("actions/checkout@v6")
    expect(cli).toContain("actions/cache@v5")

    expect(desktop).toContain("actions/checkout@v6")
    expect(desktop).toContain("oven-sh/setup-bun@v2")
    expect(desktop).toContain("actions/cache@v5")
    expect(desktop).toContain("actions/upload-artifact@v7")
    expect(desktop).toContain("actions/download-artifact@v8")
    expect(desktop).not.toContain("actions/upload-artifact@v5")
    expect(desktop).not.toContain("actions/download-artifact@v5")
  })

  test("carries build identity via release context into packages and manifests", async () => {
    const desktop = await source(".github/workflows/publish-ellamaka-desktop.yml")
    const cli = await source(".github/workflows/publish-ellamaka-cli.yml")

    expect(desktop).toContain("ELLAMAKA_BUILD_ID: ${{ github.sha }}")
    expect(desktop).toContain("ELLAMAKA_RELEASE_CONTEXT_PATH")
    expect(desktop).toContain("--release-context-path release-context.json")
    expect(cli).toContain("ELLAMAKA_RELEASE_CONTEXT_PATH")
    expect(cli).toContain("--release-context-path release-context.json")
  })

  test("gates both publish workflows on DSH runtime manifest freshness", async () => {
    // Both real build jobs run the read-only manifest check (--check) before
    // packaging, so a stale committed manifest fails the release closed.
    const cli = await source(".github/workflows/publish-ellamaka-cli.yml")
    const desktop = await source(".github/workflows/publish-ellamaka-desktop.yml")

    expect(cli).toContain("generate-dsh-runtime-manifest.ts --check")
    expect(desktop).toContain("generate-dsh-runtime-manifest.ts --check")
    // Gate must precede the packaging step in both workflows.
    expect(cli.indexOf("generate-dsh-runtime-manifest.ts --check")).toBeLessThan(cli.indexOf("- name: Build"))
    expect(desktop.indexOf("generate-dsh-runtime-manifest.ts --check")).toBeLessThan(
      desktop.indexOf("Build desktop (electron-vite)"),
    )
  })
})
