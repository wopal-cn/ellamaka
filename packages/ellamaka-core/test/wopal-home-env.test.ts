import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  isWopalHomeLockedAtStartup,
  persistWopalHomeEnv,
  protectNamedDevChildEnv,
  resolveNamedDevWopalHome,
} from "../src/wopal-home-env"
import { scopedEnv } from "./fixture/process-env"

describe("persistWopalHomeEnv", () => {
  let home: string

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "ellamaka-wopal-home-env-"))
  })

  afterEach(() => {
    rmSync(home, { recursive: true, force: true })
  })

  test("normal mode persists WOPAL_HOME to the user shell profile and current process", () => {
    using _environment = scopedEnv({ SHELL: "/bin/zsh", WOPAL_DEV: undefined, WOPAL_HOME: undefined })
    const selected = join(home, "normal-home")

    const result = persistWopalHomeEnv(selected, { homeDir: () => home, platform: "darwin" })

    expect(result.success).toBe(true)
    expect(process.env.WOPAL_HOME).toBe(selected)
    expect(readFileSync(join(home, ".zshrc"), "utf8")).toContain(`export WOPAL_HOME="${selected}"`)
  })

  test("development mode applies WOPAL_HOME only to the current process", () => {
    using _environment = scopedEnv({ SHELL: "/bin/zsh", WOPAL_DEV: "1", WOPAL_HOME: undefined })
    const selected = join(home, "dev-home")

    const result = persistWopalHomeEnv(selected, { homeDir: () => home, platform: "darwin" })

    expect(result.success).toBe(true)
    expect(process.env.WOPAL_HOME).toBe(selected)
    expect(existsSync(join(home, ".zshrc"))).toBe(false)
  })
})

describe("protectNamedDevChildEnv", () => {
  test("preserves the launched Home and shell roots over conflicting child values", () => {
    const root = join(tmpdir(), "named-dev-env")
    const home = join(root, "wopal-home")
    const osHome = join(root, "os-home")
    const source = { WOPAL_HOME: home, WOPAL_DEV: "1", HOME: osHome, ZDOTDIR: osHome }
    const unrelated = join(tmpdir(), "other-env")
    const incoming: NodeJS.ProcessEnv = {
      HOME: unrelated,
      WOPAL_HOME: unrelated,
      DSH_HOME: unrelated,
      XDG_CACHE_HOME: unrelated,
      TERM: "dumb",
    }
    expect(protectNamedDevChildEnv(incoming, { source, installationLocal: true })).toEqual({
      WOPAL_HOME: home,
      DSH_HOME: join(home, "dsh", "home"),
      WOPAL_DEV: "1",
      HOME: osHome,
      ZDOTDIR: osHome,
      TERM: "dumb",
    })
    expect(protectNamedDevChildEnv(incoming, { source, installationLocal: false })).toBe(incoming)
    expect(incoming.WOPAL_HOME).toBe(unrelated)
  })
})

describe("isWopalHomeLockedAtStartup", () => {
  test("locks an explicit normal-mode WOPAL_HOME regardless of completion state", () => {
    expect(isWopalHomeLockedAtStartup({ WOPAL_HOME: "/tmp/home" })).toBe(true)
    expect(isWopalHomeLockedAtStartup({ WOPAL_HOME: "/tmp/home" }, { completed: false })).toBe(true)
    expect(isWopalHomeLockedAtStartup({ WOPAL_HOME: "/tmp/home" }, { completed: true })).toBe(true)
  })

  test("never locks when WOPAL_HOME is absent or empty", () => {
    expect(isWopalHomeLockedAtStartup({ WOPAL_HOME: "" })).toBe(false)
    expect(isWopalHomeLockedAtStartup({})).toBe(false)
    expect(isWopalHomeLockedAtStartup({}, { completed: true })).toBe(false)
    expect(isWopalHomeLockedAtStartup({ WOPAL_HOME: "", WOPAL_DEV: "1" }, { completed: true })).toBe(false)
  })

  test("a local development launch locks its explicit Home even while Setup is incomplete", () => {
    const env = { WOPAL_HOME: join(tmpdir(), "named-wopal-home"), WOPAL_DEV: "1" }
    expect(isWopalHomeLockedAtStartup(env, { installationLocal: true, completed: false })).toBe(true)
    expect(isWopalHomeLockedAtStartup(env, { installationLocal: false, completed: false })).toBe(false)
    expect(resolveNamedDevWopalHome(env, { installationLocal: false })).toBeUndefined()
    expect(resolveNamedDevWopalHome({ WOPAL_DEV: "1" }, { installationLocal: true })).toBeUndefined()
    expect(() =>
      resolveNamedDevWopalHome({ ...env, WOPAL_HOME: "relative/home" }, { installationLocal: true }),
    ).toThrow("requires WOPAL_HOME")
  })

  test("a non-local development launch locks an explicit Home only when onboarding is completed", () => {
    const options = { installationLocal: false }
    expect(isWopalHomeLockedAtStartup({ WOPAL_HOME: "/tmp/home", WOPAL_DEV: "1" }, options)).toBe(false)
    expect(
      isWopalHomeLockedAtStartup({ WOPAL_HOME: "/tmp/home", WOPAL_DEV: "1" }, { ...options, completed: false }),
    ).toBe(false)
    expect(
      isWopalHomeLockedAtStartup({ WOPAL_HOME: "/tmp/home", WOPAL_DEV: "1" }, { ...options, completed: true }),
    ).toBe(true)
  })
})
