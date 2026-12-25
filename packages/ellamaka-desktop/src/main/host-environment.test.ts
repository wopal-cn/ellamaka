import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { isWopalHomeLockedAtStartup } from "@wopal/ellamaka-core/wopal-home-env"
import { resolveDesktopLaunchConfiguration } from "./dev-launch"
import { createSidecarEnv } from "./server"
import { resolveDesktopHostEnvironment } from "./shell-env"

function fixture() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "host-env-")))
  return { dir, [Symbol.dispose]: () => rmSync(dir, { recursive: true, force: true }) }
}

const NAMED = {
  ELLAMAKA_DESKTOP_DEV: "1",
  WOPAL_DEV: "1",
  ELLAMAKA_DEV_USER_DATA: "/tmp/ellamaka-named-desktop",
} as const

describe("Desktop Host Environment", () => {
  test("selects the inherited root before reading global settings and filters only shell variables", async () => {
    const dir = mkdtempSync(join(tmpdir(), "host-env-"))
    try {
      const a = join(dir, "a")
      const b = join(dir, "b")
      for (const root of [a, b]) mkdirSync(join(root, "config"), { recursive: true })
      writeFileSync(
        join(a, "config", "settings.jsonc"),
        '{"wopal":{"execution":{"shellEnv":{"mode":"allowlist","list":["PATH","CUSTOM_*"]}}}}',
      )
      writeFileSync(
        join(b, "config", "settings.jsonc"),
        '{"wopal":{"execution":{"shellEnv":{"mode":"denylist","list":["PATH"]}}}}',
      )
      const result = await resolveDesktopHostEnvironment({
        inherited: { WOPAL_HOME: a, PATH: "/bin", KEEP: "inherited", CUSTOM_A: "old" },
        shell: { WOPAL_HOME: b, PATH: "/tools:/bin", CUSTOM_A: "new", CUSTOMX_A: "unmatched", KEEP: "shell" },
        homeDir: dir,
      })
      expect(result.home).toBe(a)
      expect(result.env).toEqual({ WOPAL_HOME: a, PATH: "/tools:/bin", KEEP: "inherited", CUSTOM_A: "new" })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test.each([
    [{ mode: "allowlist", list: [] }, "/bin", "inherited"],
    [{ mode: "denylist", list: [] }, "/tools", "shell"],
    [{ mode: "inherit", list: ["PATH"] }, "/tools", "shell"],
    [{ mode: "denylist", list: ["WOPAL_HOME"] }, "/tools", "shell"],
  ])("keeps the shell-selected root independently of policy %j", async (policy, path, keep) => {
    const dir = mkdtempSync(join(tmpdir(), "host-env-"))
    try {
      const root = join(dir, "root")
      mkdirSync(join(root, "config"), { recursive: true })
      writeFileSync(
        join(root, "config", "settings.jsonc"),
        JSON.stringify({ wopal: { execution: { shellEnv: policy } } }),
      )
      const result = await resolveDesktopHostEnvironment({
        inherited: { PATH: "/bin", KEEP: "inherited" },
        shell: { WOPAL_HOME: root, PATH: "/tools", KEEP: "shell", PWD: "/probe", DISABLE_AUTO_UPDATE: "true" },
        homeDir: dir,
      })
      expect(result.home).toBe(root)
      expect(result.env).toEqual({ WOPAL_HOME: root, PATH: path, KEEP: keep })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("uses the default root after total probe failure or on Windows", async () => {
    const dir = mkdtempSync(join(tmpdir(), "host-env-"))
    try {
      for (const platform of ["linux", "win32"] as const) {
        const result = await resolveDesktopHostEnvironment({
          inherited: { PATH: "/bin" },
          shell: null,
          platform,
          homeDir: dir,
        })
        expect(result).toEqual({ home: join(dir, ".wopal"), env: { PATH: "/bin", WOPAL_HOME: join(dir, ".wopal") } })
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("Windows never starts a shell probe", async () => {
    const dir = mkdtempSync(join(tmpdir(), "host-env-"))
    try {
      let launched = false
      const result = await resolveDesktopHostEnvironment({
        platform: "win32",
        inherited: { PATH: "/bin" },
        homeDir: dir,
        candidates: ["/bin/sh"],
        onSpawn: () => {
          launched = true
        },
      })
      expect(launched).toBe(false)
      expect(result.env.WOPAL_HOME).toBe(join(dir, ".wopal"))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("ignores an invalid inherited root and accepts the shell's absolute root", async () => {
    const dir = mkdtempSync(join(tmpdir(), "host-env-"))
    try {
      const root = join(dir, "root")
      const result = await resolveDesktopHostEnvironment({
        inherited: { WOPAL_HOME: "relative/path", PATH: "/bin" },
        shell: { WOPAL_HOME: root, PATH: "/tools" },
        homeDir: dir,
      })
      expect(result).toEqual({ home: root, env: { WOPAL_HOME: root, PATH: "/tools" } })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("Desktop Host Environment of a named development launch", () => {
  test("uses the launcher-provided Home and target Space without probing a login shell", async () => {
    using temp = fixture()
    const home = join(temp.dir, "wopal-home")
    const space = join(temp.dir, "space")
    const osHome = join(temp.dir, "os-home")
    mkdirSync(join(home, "config"), { recursive: true })
    mkdirSync(space)
    let launched = false
    const result = await resolveDesktopHostEnvironment({
      packaged: false,
      inherited: {
        ...NAMED,
        WOPAL_HOME: home,
        ELLAMAKA_DEV_SPACE: space,
        HOME: osHome,
        ZDOTDIR: osHome,
        TMPDIR: join(osHome, "tmp"),
        XDG_CONFIG_HOME: join(osHome, "config"),
        PATH: "/bin",
      },
      candidates: ["/bin/sh"],
      homeDir: temp.dir,
      onSpawn: () => {
        launched = true
      },
    })
    expect(launched).toBe(false)
    expect(result.home).toBe(home)
    expect(result.space).toBe(space)
    expect(result.env.WOPAL_HOME).toBe(home)
    expect(result.env.HOME).toBe(osHome)
    expect(result.env.TMPDIR).toBe(join(osHome, "tmp"))
    expect(result.env.PATH).toBe("/bin")
  })

  test("a shellEnv policy cannot redirect the fixed Home or its shell roots", async () => {
    using temp = fixture()
    const home = join(temp.dir, "wopal-home")
    const space = join(temp.dir, "space")
    mkdirSync(join(home, "config"), { recursive: true })
    mkdirSync(space)
    writeFileSync(
      join(home, "config", "settings.jsonc"),
      '{"wopal":{"execution":{"shellEnv":{"mode":"denylist","list":["PATH"]}}}}',
    )
    const result = await resolveDesktopHostEnvironment({
      packaged: false,
      inherited: {
        ...NAMED,
        WOPAL_HOME: home,
        ELLAMAKA_DEV_SPACE: space,
        HOME: join(temp.dir, "os-home"),
        PATH: "/bin",
      },
      // A shell value would win without the fixed-Home contract; the named
      // launch skips the probe and keeps the launcher-owned value.
      shell: { WOPAL_HOME: join(temp.dir, "elsewhere"), PATH: "/tools", HOME: join(temp.dir, "elsewhere") },
      homeDir: temp.dir,
    })
    expect(result.home).toBe(home)
    expect(result.env.WOPAL_HOME).toBe(home)
    expect(result.env.HOME).toBe(join(temp.dir, "os-home"))
    expect(result.env.PATH).toBe("/bin")
  })

  test("a missing or non-canonical Home fails instead of falling back to the user Home", async () => {
    using temp = fixture()
    const home = join(temp.dir, "wopal-home")
    const space = join(temp.dir, "space")
    mkdirSync(home)
    mkdirSync(space)
    const homeWithParentSegment = `${temp.dir}/wopal-home/../wopal-home`
    for (const value of [undefined, "", "relative/home", homeWithParentSegment]) {
      const inherited: Record<string, string> = { ...NAMED, ELLAMAKA_DEV_SPACE: space }
      if (value !== undefined) inherited.WOPAL_HOME = value
      await expect(
        resolveDesktopHostEnvironment({ packaged: false, inherited, shell: null, homeDir: temp.dir }),
      ).rejects.toThrow("WOPAL_HOME")
    }
  })

  test("a named launch without a valid target Space fails instead of using a fallback", async () => {
    using temp = fixture()
    const home = join(temp.dir, "wopal-home")
    mkdirSync(home)
    await expect(
      resolveDesktopHostEnvironment({
        packaged: false,
        inherited: { ...NAMED, WOPAL_HOME: home },
        shell: null,
        homeDir: temp.dir,
      }),
    ).rejects.toThrow("ELLAMAKA_DEV_SPACE")
  })

  test("packaged Desktop ignores the named-launch inputs and keeps normal Home selection", async () => {
    using temp = fixture()
    const home = join(temp.dir, "wopal-home")
    mkdirSync(join(home, "config"), { recursive: true })
    const result = await resolveDesktopHostEnvironment({
      packaged: true,
      inherited: { ...NAMED, WOPAL_HOME: home, PATH: "/bin" },
      shell: { PATH: "/tools" },
      homeDir: temp.dir,
    })
    expect(result.space).toBeUndefined()
    // The ordinary Home precedence still applies; nothing consumes the named-launch inputs.
    expect(result.home).toBe(home)
  })

  test("the other dev entry (WOPAL_DEV only) keeps explicit, implicit, and invalid Home semantics", async () => {
    using temp = fixture()
    const home = join(temp.dir, "wopal-home")
    mkdirSync(home)

    const implicit = await resolveDesktopHostEnvironment({
      packaged: false,
      inherited: { WOPAL_DEV: "1", PATH: "/bin", ELLAMAKA_DEV_SPACE: join(temp.dir, "absent") },
      shell: { PATH: "/tools", WOPAL_DEV: "0" },
      homeDir: temp.dir,
    })
    expect(implicit.home).toBe(join(temp.dir, ".wopal"))
    expect(implicit.homeExplicit).toBe(false)
    expect(implicit.env.WOPAL_DEV).toBe("1")
    expect(implicit.env.WOPAL_HOME).toBeUndefined()
    const implicitSidecar = createSidecarEnv("secret", implicit, false)
    expect(implicitSidecar.WOPAL_DEV).toBe("1")
    expect(implicitSidecar.WOPAL_HOME).toBeUndefined()
    expect(isWopalHomeLockedAtStartup(implicitSidecar, { installationLocal: true, completed: false })).toBe(false)

    const explicit = await resolveDesktopHostEnvironment({
      packaged: false,
      inherited: { WOPAL_DEV: "1", WOPAL_HOME: home, PATH: "/bin", ELLAMAKA_DEV_SPACE: join(temp.dir, "absent") },
      shell: { PATH: "/tools" },
      homeDir: temp.dir,
    })
    expect(explicit.home).toBe(home)
    expect(explicit.homeExplicit).toBe(true)
    expect(explicit.space).toBeUndefined()
    expect(explicit.env.PATH).toBe("/tools")
    const explicitSidecar = createSidecarEnv("secret", explicit, false)
    expect(explicitSidecar.WOPAL_HOME).toBe(home)
    expect(isWopalHomeLockedAtStartup(explicitSidecar, { installationLocal: true, completed: false })).toBe(true)

    for (const invalid of ["relative/home", "~/home", `${temp.dir}/a/../b`]) {
      expect(() =>
        resolveDesktopLaunchConfiguration({
          isPackaged: false,
          appData: temp.dir,
          channel: "local",
          env: { WOPAL_DEV: "1", WOPAL_HOME: invalid },
        }),
      ).toThrow("WOPAL_HOME")
      await expect(
        resolveDesktopHostEnvironment({
          packaged: false,
          inherited: { WOPAL_DEV: "1", WOPAL_HOME: invalid, PATH: "/bin" },
          shell: null,
          homeDir: temp.dir,
        }),
      ).rejects.toThrow("WOPAL_HOME")
    }
  })
})
