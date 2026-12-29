import { describe, expect, test } from "bun:test"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { prepareDesktopDev, resolveDesktopDependency, selectSidecarArtifact } from "../../scripts/dev"

// The real prepareDesktopDev runs builds as real child processes, so this is
// the integration layer. Every scenario uses a synthetic worktree whose build
// scripts are fixtures: no workspace artifact, node_modules or dev environment
// is read or written.

const ELECTRON_VERSION = "44.11.6"
const EXECUTABLE = "electron-bin"

function makeWorktree(options: { sidecar?: "fresh" | "stale" | "missing" | "fail" } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "desktop-dev-build-")))
  const worktree = join(dir, "worktree")
  const desktop = join(worktree, "packages/ellamaka-desktop")
  const runtime = join(worktree, "packages/opencode")
  const tools = join(dir, "tools")
  mkdirSync(join(desktop, "scripts"), { recursive: true })
  mkdirSync(join(desktop, "resources"), { recursive: true })
  mkdirSync(runtime, { recursive: true })
  const releaseCli = join(worktree, "packages/ellamaka-release/src/cli")
  mkdirSync(releaseCli, { recursive: true })
  mkdirSync(join(worktree, "node_modules/.bin"), { recursive: true })
  mkdirSync(join(worktree, "node_modules/electron/dist"), { recursive: true })
  mkdirSync(tools, { recursive: true })

  writeFileSync(join(desktop, "package.json"), JSON.stringify({ name: "@wopal/ellamaka-desktop", version: "0.0.0" }))
  writeFileSync(join(desktop, "resources/marker.txt"), "resource")
  writeFileSync(join(desktop, "scripts/copy-pnpm.ts"), "process.exit(0)\n")
  writeFileSync(join(desktop, "scripts/copy-icons.ts"), "process.exit(0)\n")
  writeFileSync(join(worktree, "node_modules/.bin/electron-vite"), "#!/bin/sh\n")
  chmodSync(join(worktree, "node_modules/.bin/electron-vite"), 0o755)

  const electron = join(worktree, "node_modules/electron")
  writeFileSync(join(electron, "package.json"), JSON.stringify({ name: "electron", version: ELECTRON_VERSION }))
  writeFileSync(join(electron, "dist/version"), ELECTRON_VERSION)
  writeFileSync(join(electron, "path.txt"), EXECUTABLE)
  writeFileSync(join(electron, "dist", EXECUTABLE), "#!/bin/sh\n")
  chmodSync(join(electron, "dist", EXECUTABLE), 0o755)

  const mode = options.sidecar ?? "fresh"
  const sidecar = join(runtime, "dist/node/node.js")
  const sidecarScript =
    mode === "fail"
      ? "process.exit(1)\n"
      : mode === "missing"
        ? "process.exit(0)\n"
        : mode === "stale"
          ? `import { mkdirSync, writeFileSync, utimesSync } from "node:fs"
const file = ${JSON.stringify(sidecar)}
mkdirSync(${JSON.stringify(join(runtime, "dist/node"))}, { recursive: true })
writeFileSync(file, "// old artifact\\n")
const past = new Date(Date.now() - 60_000)
utimesSync(file, past, past)
`
          : `import { mkdirSync, writeFileSync } from "node:fs"
mkdirSync(${JSON.stringify(join(runtime, "dist/node"))}, { recursive: true })
writeFileSync(${JSON.stringify(sidecar)}, "// built by the selected worktree\\n")
`
  writeFileSync(join(releaseCli, "build-node.ts"), sidecarScript)

  // A `node` shim makes the Node lookup deterministic on any host.
  writeFileSync(join(tools, "node"), "#!/bin/sh\nexit 0\n")
  chmodSync(join(tools, "node"), 0o755)

  return {
    dir,
    worktree,
    runtime,
    sidecar,
    tools,
    [Symbol.dispose]: () => rmSync(dir, { recursive: true, force: true }),
  }
}

function launchInput(fixture: ReturnType<typeof makeWorktree>) {
  return {
    worktree: fixture.worktree,
    runtime: join(fixture.dir, "runtime"),
    env: {
      PATH: `${fixture.tools}:${process.env.PATH ?? ""}`,
      HOME: join(fixture.dir, "os-home"),
      WOPAL_DEV: "1",
      ELLAMAKA_DESKTOP_DEV: "1",
      ELLAMAKA_DEV_USER_DATA: "/tmp/ellamaka-named-desktop",
      PWD: join(fixture.dir, "space"),
    },
    rendererPort: 53412,
    sidecarPort: 48801,
    log: join(fixture.dir, "launcher.log"),
  }
}

describe("selectSidecarArtifact", () => {
  test("accepts a fresh canonical artifact inside the selected worktree", () => {
    using fixture = makeWorktree()
    mkdirSync(join(fixture.runtime, "dist/node"), { recursive: true })
    writeFileSync(fixture.sidecar, "// fresh\n")
    expect(selectSidecarArtifact(fixture.worktree, fixture.sidecar, Date.now())).toBe(fixture.sidecar)
  })

  test("rejects a missing, stale, symlinked, or foreign artifact", () => {
    using fixture = makeWorktree()
    const started = Date.now()
    expect(() => selectSidecarArtifact(fixture.worktree, fixture.sidecar, started)).toThrow("did not produce")
    mkdirSync(join(fixture.runtime, "dist/node"), { recursive: true })
    writeFileSync(fixture.sidecar, "// old\n")
    const old = new Date(started - 60_000)
    utimesSync(fixture.sidecar, old, old)
    expect(() => selectSidecarArtifact(fixture.worktree, fixture.sidecar, started)).toThrow("stale")
    // A fresh artifact reached through a symlink is not the selected worktree's
    // own file.
    const link = join(fixture.runtime, "dist/node/linked.js")
    writeFileSync(join(fixture.dir, "elsewhere.js"), "// fresh\n")
    symlinkSync(join(fixture.dir, "elsewhere.js"), link)
    expect(() => selectSidecarArtifact(fixture.worktree, link, started)).toThrow("canonical")
    const foreign = join(fixture.dir, "foreign/node.js")
    mkdirSync(join(fixture.dir, "foreign"), { recursive: true })
    writeFileSync(foreign, "// fresh\n")
    expect(() => selectSidecarArtifact(fixture.worktree, foreign, started)).toThrow("not inside the selected worktree")
    const directory = join(fixture.runtime, "dist/node/dir.js")
    mkdirSync(directory, { recursive: true })
    expect(() => selectSidecarArtifact(fixture.worktree, directory, started)).toThrow("regular file")
  })
})

describe("resolveDesktopDependency", () => {
  test("resolves a dependency installed in the selected worktree", () => {
    using fixture = makeWorktree()
    expect(
      resolveDesktopDependency(fixture.worktree, join(fixture.worktree, "packages/ellamaka-desktop"), "electron"),
    ).toBe(join(fixture.worktree, "node_modules/electron"))
  })

  test("rejects a dependency resolved outside the selected worktree", () => {
    using fixture = makeWorktree()
    const outside = join(fixture.dir, "outside/node_modules")
    mkdirSync(join(outside, "foreign-pkg"), { recursive: true })
    writeFileSync(join(outside, "foreign-pkg/package.json"), JSON.stringify({ name: "foreign-pkg", version: "1.0.0" }))
    const consumer = join(fixture.dir, "outside/consumer")
    mkdirSync(join(consumer, "node_modules"), { recursive: true })
    writeFileSync(join(consumer, "package.json"), JSON.stringify({ name: "consumer", version: "1.0.0" }))
    symlinkSync(join(outside, "foreign-pkg"), join(consumer, "node_modules/foreign-pkg"))
    expect(() => resolveDesktopDependency(fixture.worktree, consumer, "foreign-pkg")).toThrow(
      "is not installed in the selected source worktree",
    )
  })
})

describe("prepareDesktopDev", () => {
  test("builds and selects artifacts from the selected worktree only", async () => {
    using fixture = makeWorktree()
    const spec = await prepareDesktopDev(launchInput(fixture))
    try {
      expect(existsSync(spec.ready)).toBe(false)
      expect(spec.env.ELLAMAKA_DEV_SPACE).toBe(join(fixture.dir, "space"))
      expect(spec.env.ELLAMAKA_DEV_RENDERER_PORT).toBe("53412")
      expect(spec.env.ELLAMAKA_PORT).toBe("48801")
      expect(spec.env.ELLAMAKA_DSH_PROXY_TARGET).toBe("http://127.0.0.1:48801")
      expect(spec.env.ELLAMAKA_DESKTOP_CDP).toBeUndefined()
      // The sidecar copy is private to this launch, not the source artifact.
      expect(spec.env.ELLAMAKA_DEV_SIDECAR_DIST).not.toBe(join(fixture.runtime, "dist/node"))
      expect(readFileSync(join(spec.env.ELLAMAKA_DEV_SIDECAR_DIST!, "node.js"), "utf8")).toContain("selected worktree")
      // The launch artifact entry points at the private output directory.
      const artifact = spec.env.ELECTRON_ENTRY!
      expect(spec.env.ELLAMAKA_DEV_OUTPUT_DIR).toBe(join(artifact, "out"))
      expect(existsSync(join(artifact, "resources/marker.txt"))).toBe(true)
    } finally {
      await spec.release()
    }
  })

  test("passes the selected CDP port when --cdp-debug allocated one", async () => {
    using fixture = makeWorktree()
    const input = { ...launchInput(fixture), cdpPort: 51111 }
    const spec = await prepareDesktopDev(input)
    try {
      expect(spec.env.ELLAMAKA_DESKTOP_CDP).toBe("1")
      expect(spec.env.ELLAMAKA_DESKTOP_CDP_PORT).toBe("51111")
    } finally {
      await spec.release()
    }
  })

  test("a failed build rejects instead of returning a launchable old artifact", async () => {
    using fixture = makeWorktree({ sidecar: "fail" })
    await expect(prepareDesktopDev(launchInput(fixture))).rejects.toThrow("Sidecar build failed")
  })

  test("a missing artifact rejects the launch", async () => {
    using fixture = makeWorktree({ sidecar: "missing" })
    await expect(prepareDesktopDev(launchInput(fixture))).rejects.toThrow("did not produce")
  })

  test("a stale artifact left by an earlier build rejects the launch", async () => {
    using fixture = makeWorktree({ sidecar: "stale" })
    await expect(prepareDesktopDev(launchInput(fixture))).rejects.toThrow("stale")
  })

  test("--no-rebuild reuses an existing canonical sidecar artifact without rebuilding and rejects when missing", async () => {
    using fixture = makeWorktree({ sidecar: "fail" })
    await expect(prepareDesktopDev({ ...launchInput(fixture), noRebuild: true })).rejects.toThrow(
      "without --no-rebuild",
    )
    mkdirSync(join(fixture.runtime, "dist/node"), { recursive: true })
    writeFileSync(fixture.sidecar, "// prebuilt sidecar\n")
    const past = new Date(Date.now() - 60_000)
    utimesSync(fixture.sidecar, past, past)
    const spec = await prepareDesktopDev({ ...launchInput(fixture), noRebuild: true })
    try {
      expect(readFileSync(join(spec.env.ELLAMAKA_DEV_SIDECAR_DIST!, "node.js"), "utf8")).toContain("prebuilt sidecar")
    } finally {
      await spec.release()
    }
  })
})
