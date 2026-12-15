import { describe, expect, test } from "bun:test"
import { join } from "node:path"
import { resolveDshEntryPoint, runDshOfficialIfRequested } from "@/cli/cmd/dsh-official"

/**
 * `ellamaka dsh official` runs the closure's official `dsh` CLI in a child of
 * the current CLI. Its entry point comes from the build's pinned closure; when
 * that closure is not materialised the install verb cannot run at all, and the
 * user must be told which closure is missing instead of a bare module error.
 */

const GEN = "0.3.0-rc.1"
const MANIFEST = { dependencies: { "@deepseek-ai/dsh": GEN } }

/** The paths the resolver must produce for `wopalHome`. */
function layout(wopalHome: string) {
  const packageDir = join(wopalHome, "dsh", "closures", GEN, "node_modules", "@deepseek-ai", "dsh")
  return {
    packageDir,
    packageJson: join(packageDir, "package.json"),
    bin: join(packageDir, "lib", "bin.js"),
  }
}

/** A filesystem stub that reports only the listed paths as present. */
function present(paths: readonly string[]) {
  return (path: string) => paths.includes(path)
}

describe("resolveDshEntryPoint", () => {
  test("uses the materialised closure's official entry point", () => {
    const wopalHome = "/tmp/wopal-home"
    const { packageJson, bin } = layout(wopalHome)
    expect(
      resolveDshEntryPoint({
        wopalHome,
        manifest: MANIFEST,
        exists: present([packageJson, bin]),
      }),
    ).toBe(bin)
  })

  test("a compiled product reports the missing closure instead of a module error", () => {
    // A compiled binary carries its bundle under Bun's in-memory filesystem, so
    // resolving a package from its module URL can never succeed. The fallback
    // must therefore be skipped entirely, and the real cause named.
    const wopalHome = "/tmp/wopal-home"
    const { packageDir } = layout(wopalHome)
    let required = false
    let message = ""
    try {
      resolveDshEntryPoint({
        wopalHome,
        manifest: MANIFEST,
        exists: () => false,
        moduleUrl: "file:///$bunfs/root/chunk-aaaaaaaa.js",
        resolvePackage: () => {
          required = true
          return "/nowhere/package.json"
        },
      })
    } catch (error) {
      message = error instanceof Error ? error.message : String(error)
    }
    expect(required).toBe(false)
    expect(message).toContain(GEN)
    expect(message).toContain(packageDir)
    expect(message).toContain("materialise")
    expect(message).not.toContain("Cannot find module")
  })

  test("a source launch still falls back to package resolution", () => {
    // `bun src/index.ts` has a real module URL, so the workspace dependency is a
    // legitimate fallback in a dev checkout.
    const packageDir = "/repo/packages/ellamaka-cordis/node_modules/@deepseek-ai/dsh"
    expect(
      resolveDshEntryPoint({
        wopalHome: "/tmp/wopal-home",
        manifest: MANIFEST,
        exists: present([join(packageDir, "lib", "bin.js")]),
        moduleUrl: "file:///repo/packages/opencode/src/cli/cmd/dsh-official.ts",
        resolvePackage: () => join(packageDir, "package.json"),
      }),
    ).toBe(join(packageDir, "lib", "bin.js"))
  })

  test("an incomplete closure names the missing entry point", () => {
    const wopalHome = "/tmp/wopal-home"
    const { packageJson, bin } = layout(wopalHome)
    expect(() =>
      resolveDshEntryPoint({
        wopalHome,
        manifest: MANIFEST,
        exists: present([packageJson]),
      }),
    ).toThrow(bin)
  })
})

describe("runDshOfficialIfRequested", () => {
  test("B-04: a --home that is not a `dsh` directory is refused instead of guarding another Home", async () => {
    const argv = ["ellamaka", "dsh", "official", "--home", "/tmp/not-a-dsh-dir", "plugin", "--profile", "web", "list"]
    await expect(runDshOfficialIfRequested(argv)).rejects.toThrow('must be a "dsh" directory')
  })
})
