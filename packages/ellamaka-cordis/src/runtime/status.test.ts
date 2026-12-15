import { describe, expect, test } from "bun:test"
import { join } from "node:path"
import {
  closureDirForVersion,
  closureUsageLockForVersion,
  dshHomeDirOf,
  dshVersionForManifest,
  expandCacheDir,
  homeProfilesDirOf,
  isDshToolsEnabled,
  materializeLockForVersion,
  resolveDshLayout,
  resolveInstallAnchor,
} from "./status"
import type { DshRuntimeManifestV1 } from "./manifest"

describe("isDshToolsEnabled (Gate)", () => {
  test("returns false when ELLAMAKA_DSH_TOOLS is exactly 0", () => {
    expect(isDshToolsEnabled({ ELLAMAKA_DSH_TOOLS: "0" })).toBe(false)
  })

  test("returns true when the variable is unset", () => {
    expect(isDshToolsEnabled({})).toBe(true)
  })

  test("returns true for any non-0 value", () => {
    expect(isDshToolsEnabled({ ELLAMAKA_DSH_TOOLS: "1" })).toBe(true)
    expect(isDshToolsEnabled({ ELLAMAKA_DSH_TOOLS: "false" })).toBe(true)
  })
})

describe("resolveDshLayout", () => {
  test("derives the official-layout home under the territory root (never DSH_HOME)", () => {
    const layout = resolveDshLayout("/tmp/wh")
    expect(layout.dshHome).toBe("/tmp/wh/dsh")
    expect(layout.homeDir).toBe("/tmp/wh/dsh/home")
    expect(layout.profileDir).toBe("/tmp/wh/dsh/home/profiles")
    expect(layout.closuresDir).toBe("/tmp/wh/dsh/closures")
    expect(layout.storeDir).toBe("/tmp/wh/dsh/store/pnpm-store")
    expect(layout.pnpmMetaDir).toBe("/tmp/wh/dsh/store/pnpm-meta")
    expect(layout.stagingDir).toBe("/tmp/wh/dsh/staging")
    expect(layout.locksDir).toBe("/tmp/wh/dsh/locks")
    expect(layout.lockFile).toBe("/tmp/wh/dsh/locks/materialize.lock")
    expect(layout.backupsDir).toBe("/tmp/wh/backups/dsh")
    expect(layout.stateDir).toBe("/tmp/wh/dsh/state")
    expect(layout.homeStateFile).toBe("/tmp/wh/dsh/state/current.json")
    expect(layout.managedMarkerFile).toBe("/tmp/wh/dsh/state/managed")
    expect(layout.homeLockPath).toBe("/tmp/wh/dsh/state/home.lock")
    expect(layout.activeInstallationFile).toBe("/tmp/wh/dsh/state/active-installation.json")
  })
})

describe("dshHomeDirOf / homeProfilesDirOf", () => {
  test("derives the DSH home and the profiles area from a territory root", () => {
    expect(dshHomeDirOf("/tmp/wh/dsh")).toBe("/tmp/wh/dsh/home")
    expect(homeProfilesDirOf("/tmp/wh/dsh")).toBe("/tmp/wh/dsh/home/profiles")
  })
})

describe("version-keyed closure helpers", () => {
  test("extracts exact @deepseek-ai/dsh version including prerelease suffix", () => {
    expect(dshVersionForManifest({ dependencies: { "@deepseek-ai/dsh": "0.3.0-rc.1" } })).toBe("0.3.0-rc.1")
    expect(() => dshVersionForManifest({ dependencies: { "@deepseek-ai/dsh": "^0.3.0-rc.1" } })).toThrow()
    expect(() => dshVersionForManifest({ dependencies: {} })).toThrow()
  })

  test("derives per-version closure and lock paths cleanly", () => {
    expect(closureDirForVersion("/tmp/wh", "0.3.0-rc.1")).toBe("/tmp/wh/dsh/closures/0.3.0-rc.1")
    expect(materializeLockForVersion("/tmp/wh", "0.3.0-rc.1")).toBe("/tmp/wh/dsh/locks/materialize-0.3.0-rc.1.lock")
    expect(closureUsageLockForVersion("/tmp/wh", "0.3.0-rc.1")).toBe("/tmp/wh/dsh/locks/closure-0.3.0-rc.1.lock")
    expect(() => closureDirForVersion("/tmp/wh", "../escape")).toThrow()
  })
})

describe("expandCacheDir", () => {
  test("resolves ~ to the user home npm cacache dir", () => {
    expect(expandCacheDir()).toMatch(/[\\/]_cacache$/)
  })
})

describe("resolveInstallAnchor", () => {
  const MANIFEST: DshRuntimeManifestV1 = {
    schema: "ellamaka.dsh-runtime/v1",
    closureVersion: 6,
    bridgeAbi: 1,
    dependencies: { "@deepseek-ai/dsh": "0.3.0-rc.1" },
    fingerprint: "sha256:9e1ee84dfdd992bf9ebb37c7506f13bc17b87158d02783c2b1b24fd25a32cda7",
  }

  test("derives the closure anchor path and dshVersion genId without fingerprint coupling", () => {
    const anchor = resolveInstallAnchor("/tmp/wh", { ...MANIFEST, fingerprint: undefined })
    expect(anchor.genId).toBe("0.3.0-rc.1")
    expect(anchor.path).toBe("/tmp/wh/dsh/closures/0.3.0-rc.1/node_modules/@deepseek-ai/dsh/package.json")
  })

  test("matches the exact anchor layout the runtime manager materialises", () => {
    const anchor = resolveInstallAnchor("/tmp/wh", MANIFEST)
    expect(anchor.path).toBe(
      join(
        resolveDshLayout("/tmp/wh").closuresDir,
        "0.3.0-rc.1",
        "node_modules",
        "@deepseek-ai",
        "dsh",
        "package.json",
      ),
    )
  })

  test("throws when the manifest lacks an exact @deepseek-ai/dsh dependency", () => {
    expect(() =>
      resolveInstallAnchor("/tmp/wh", { ...MANIFEST, dependencies: { "@deepseek-ai/dsh": ">=0.3.0" } }),
    ).toThrow()
  })
})
