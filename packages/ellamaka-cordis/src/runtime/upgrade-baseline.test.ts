import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { DSH_CLOSURE_VERSION } from "./closure-version"
import { parseDshHomeGenerations } from "./home-generation"
import { DSH_RUNTIME_ABI, buildDshRuntimeManifest, getDshVersionFromManifest } from "./manifest"

const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"))
const gatewayPkg = JSON.parse(
  readFileSync(new URL("../../../dsh-llm-wopal-gateway/package.json", import.meta.url), "utf8"),
)
const manifest = JSON.parse(readFileSync(new URL("../../generated/dsh-runtime-manifest.json", import.meta.url), "utf8"))
const registry = parseDshHomeGenerations(
  readFileSync(new URL("../../dsh-home-generations.json", import.meta.url), "utf8"),
)

describe("dsh 0.3.0-rc.1 release baseline", () => {
  test("declares @deepseek-ai/dsh@0.3.0-rc.1 as the pinned official dependency across packages", () => {
    const officialDirectDependencies = Object.keys(pkg.dependencies).filter((name) => name.startsWith("@deepseek-ai/"))
    expect(officialDirectDependencies).toEqual(["@deepseek-ai/dsh"])
    expect(pkg.dependencies["@deepseek-ai/dsh"]).toBe("0.3.0-rc.1")
    expect(gatewayPkg.devDependencies["@deepseek-ai/dsh"]).toBe("0.3.0-rc.1")
  })

  test("binds the generated manifest and generation registry to generation 6 and Bridge ABI 2", () => {
    expect(DSH_CLOSURE_VERSION).toBe(6)
    expect(DSH_RUNTIME_ABI).toBe(2)
    expect(manifest).toEqual(buildDshRuntimeManifest(pkg))
    expect(getDshVersionFromManifest(manifest)).toBe("0.3.0-rc.1")

    const record = registry.generations.find((entry) => entry.dshVersion === "0.3.0-rc.1")
    expect(record).toEqual({
      dshVersion: "0.3.0-rc.1",
      closureVersion: 6,
      proposal: "2026-12-01-dsh-upgrade-migration.md",
    })
  })
})
