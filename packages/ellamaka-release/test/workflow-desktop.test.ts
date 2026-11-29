import { describe, expect, test } from "bun:test"
import { readFileSync } from "fs"
import { dirname, join, resolve } from "path"
import { fileURLToPath } from "url"
import { planWithdraw } from "../src/cleanup/core"
import { PRODUCTS } from "../src/cleanup/products"
import { scopedEnv } from "./fixture/process-env"

const currentDir = dirname(fileURLToPath(import.meta.url))
const root = resolve(currentDir, "..", "..", "..")
const workflow = readFileSync(join(root, ".github", "workflows", "publish-ellamaka-desktop.yml"), "utf8")

/**
 * `electron-builder.config.ts` resolves the build channel at import time, so
 * the module needs a vocabulary-valid channel in the environment around the
 * dynamic import. The real config is then built per channel and asserted on
 * as an object — the packaging targets are the product behavior, not a string
 * in the file.
 */
const builder = await (async () => {
  using _scope = scopedEnv({ ELLAMAKA_CHANNEL: "stable" })
  return await import("../../ellamaka-desktop/electron-builder.config")
})()

/** The `release` job's YAML, so npm/OIDC assertions cannot match another job. */
function releaseJob(): string {
  const start = workflow.indexOf("\n  release:\n")
  const end = workflow.indexOf("\n  cleanup:\n")
  if (start < 0 || end < start) throw new Error("cannot locate the desktop release job")
  return workflow.slice(start, end)
}

describe("publish-ellamaka-desktop workflow", () => {
  test("uploads the versioned set driven by the manifest declaration", () => {
    // The uploaded set equals the declared set by construction; dist globs
    // must not drive versioned uploads.
    expect(workflow).toContain("Uploading versioned artifacts (declared set)...")
    expect(workflow).toContain('put_with_cache "dist/${name}" "${VERSION_PREFIX}/${name}"')
    expect(workflow).toContain('console.log([a.name, a.ext].join("\\t"))')
  })

  test("verifies versioned uploads against the manifest, not local dist files", () => {
    expect(workflow).toContain("Verifying R2 uploads against manifest...")
    expect(workflow).toContain("ERROR: manifest artifact missing sha256/size: $mname")
    expect(workflow).toContain("manifest_sha")
    expect(workflow).toContain("manifest_size")
    expect(workflow).toContain("while IFS=$'\\t' read -r name ext; do")
  })

  test("promotes latest aliases only after versioned verification passes", () => {
    // A failed verify must never point the beta/stable latest channel at a
    // broken release. Previously the aliases were written before verify.
    const verifyIdx = workflow.indexOf("Verifying R2 uploads against manifest...")
    const manifestIdx = workflow.indexOf("promoted latest manifest: ${LATEST_PREFIX}/manifest.json")
    const feedIdx = workflow.indexOf("promoted feed: ${LATEST_PREFIX}/${feed}")
    expect(verifyIdx).toBeGreaterThan(-1)
    expect(manifestIdx).toBeGreaterThan(verifyIdx)
    expect(feedIdx).toBeGreaterThan(verifyIdx)
  })

  test("no longer produces or uploads rpm packages", () => {
    // The workflow must not mention rpm artifacts at all (a glob or MIME type
    // left behind would drag rpm back into the published set).
    expect(workflow).not.toMatch(/\*\.rpm/)
    expect(workflow).not.toContain("application/x-rpm")

    // Both publishable channels build only AppImage + deb for Linux — proven
    // by the real config object, so a target added back fails here.
    for (const channel of ["stable", "beta"] as const) {
      const config = builder.buildDesktopConfig(channel, {})
      expect(config.linux?.target).toEqual(["AppImage", "deb"])
      // No rpm artifact name, target, or extra resource survives anywhere.
      expect(JSON.stringify(config).toLowerCase()).not.toContain("rpm")
    }
  })

  test("versions updater feeds and blockmaps for withdrawal restore", () => {
    // 撤回需要从 fallback 的 versioned prefix 恢复 latest（manifest + feeds
    // + updater 资产）。feeds 只在构建期生成，必须随版本归档，否则撤回后
    // latest feeds 悬空、自动更新全渠道失效。
    expect(workflow).toContain('"${VERSION_PREFIX}/${feed}"')
    expect(workflow).toContain("versioned feed")
    expect(workflow).toContain("dist/ellamaka-desktop-*.blockmap")
  })

  test("cleanup withdraw restores the whole latest channel and guards fallback health", () => {
    // Drive the real withdrawal planner with the desktop product config: a
    // beta withdrawal must restore the whole latest channel (manifest + feeds
    // + updater copies), and a withdrawn fallback must be refused.
    const desktop = PRODUCTS["ellamaka-desktop"]
    const snapshot = {
      versionedPaths: ["ellamaka-desktop/beta/v1.16.0-beta.1", "ellamaka-desktop/beta/v1.15.0-beta.2"],
      tags: [],
    }
    const aliases = { "ellamaka-desktop/beta/latest/manifest.json": "1.16.0-beta.1" }

    const plan = planWithdraw({
      config: desktop,
      version: "1.16.0-beta.1",
      snapshot,
      aliases,
      withdrawn: { products: { "ellamaka-desktop": ["1.16.0-beta.1"] } },
      fallbackVersion: "1.15.0-beta.2",
    })
    expect(plan.allowed).toBe(true)
    // Restores the channel root, not just the manifest file.
    expect(plan.steps).toContainEqual({ action: "restore-latest-channel", target: "ellamaka-desktop/beta/latest" })

    const blocked = planWithdraw({
      config: desktop,
      version: "1.16.0-beta.1",
      snapshot,
      aliases,
      withdrawn: { products: { "ellamaka-desktop": ["1.16.0-beta.1", "1.15.0-beta.2"] } },
      fallbackVersion: "1.15.0-beta.2",
    })
    expect(blocked.allowed).toBe(false)
    expect(blocked.reason).toContain("itself withdrawn")
  })

  test("withdraw purge covers latest feeds and updater copies", () => {
    const cleanupYml = readFileSync(join(root, ".github", "workflows", "cleanup-releases.yml"), "utf8")

    expect(cleanupYml).toContain("${ROOT}/latest/latest.yml")
    expect(cleanupYml).toContain("${ROOT}/latest/${name}.blockmap")
  })

  test("gates on DSH runtime manifest and lock freshness in the release gate", () => {
    // The packaged sidecar inlines generated/dsh-runtime-manifest.json at
    // bundle time; the committed manifest must match the source before
    // packaging. Both read-only checks now live in the shared Linux release
    // gate, and the packaging matrix waits for it instead of repeating them.
    expect(workflow).toContain("Check DSH runtime manifest")
    expect(workflow).toContain("generate-dsh-runtime-manifest.ts --check")
    expect(workflow).toContain("generate-dsh-runtime-lock.ts --check")
    const gateIdx = workflow.indexOf("generate-dsh-runtime-lock.ts --check")
    const buildIdx = workflow.indexOf("Build desktop (electron-vite)")
    expect(gateIdx).toBeGreaterThan(-1)
    expect(buildIdx).toBeGreaterThan(gateIdx)
    expect(workflow).toContain("needs: [version, release-gate]")
  })

  test("keeps npm publishing outside the Desktop product workflow", () => {
    const job = releaseJob()
    expect(job).not.toContain("publish-npm.ts")
    expect(workflow).not.toContain("Publish npm packages")
    expect(workflow).not.toContain("registry-url: 'https://registry.npmjs.org'")
    expect(job).not.toContain("id-token: write")
    expect(job).toContain("contents: write")
  })
})
