import { describe, expect, test } from "bun:test"
import path from "path"
import { GIT_LOCATOR_VARS, gitEnv, stripGitLocatorVars } from "../../../ellamaka-core/test/lib/git-env"

// git documents these as the "repository location" variables it exports to hook
// processes. The module is the single source of truth for that list, so pin the
// critical names here rather than restating the whole literal.
const CRITICAL_LOCATORS = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"] as const

const MARKER = "OPENCODE_TEST_GIT_ENV_MARKER"

/** Seed `process.env` for the duration of `fn`, then restore the previous state. */
function withProcessEnv(seed: Record<string, string>, fn: () => void) {
  const saved = new Map<string, string | undefined>()
  for (const [key, value] of Object.entries(seed)) {
    saved.set(key, process.env[key])
    process.env[key] = value
  }
  try {
    fn()
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

describe("GIT_LOCATOR_VARS", () => {
  test("names every repository locator git hands to hook processes", () => {
    for (const key of CRITICAL_LOCATORS) expect(GIT_LOCATOR_VARS).toContain(key)
    expect(new Set(GIT_LOCATOR_VARS).size).toBe(GIT_LOCATOR_VARS.length)
  })
})

describe("stripGitLocatorVars", () => {
  test("removes every locator variable and keeps unrelated keys", () => {
    const env: Record<string, string | undefined> = { PATH: "/usr/bin:/bin", [MARKER]: "keep-me" }
    for (const key of GIT_LOCATOR_VARS) env[key] = "leaked"

    stripGitLocatorVars(env)

    for (const key of GIT_LOCATOR_VARS) expect(env[key]).toBeUndefined()
    expect(env.PATH).toBe("/usr/bin:/bin")
    expect(env[MARKER]).toBe("keep-me")
  })

  test("an explicit env object leaves process.env untouched", () => {
    withProcessEnv({ GIT_DIR: "/leaked/.git" }, () => {
      const env: Record<string, string | undefined> = { GIT_DIR: "/other/.git" }

      stripGitLocatorVars(env)

      expect(env.GIT_DIR).toBeUndefined()
      expect(process.env.GIT_DIR).toBe("/leaked/.git")
    })
  })

  test("defaults to process.env and strips locators in place", () => {
    withProcessEnv({ GIT_DIR: "/leaked/.git", GIT_INDEX_FILE: "/leaked/.git/index", [MARKER]: "keep-me" }, () => {
      stripGitLocatorVars()

      expect(process.env.GIT_DIR).toBeUndefined()
      expect(process.env.GIT_INDEX_FILE).toBeUndefined()
      expect(process.env[MARKER]).toBe("keep-me")
    })
  })
})

describe("gitEnv", () => {
  test("pins GIT_DIR and GIT_WORK_TREE to the given directory", () => {
    const dir = path.join("/tmp", "opencode-test-git-env")

    const env = gitEnv(dir)

    expect(env).not.toBe(process.env)
    expect(env.GIT_DIR).toBe(path.join(dir, ".git"))
    expect(env.GIT_WORK_TREE).toBe(dir)
  })

  test("drops inherited locators and carries the rest of the environment", () => {
    const dir = path.join("/tmp", "opencode-test-git-env")
    const seed = Object.fromEntries([...GIT_LOCATOR_VARS.map((key) => [key, `/leaked/${key}`]), [MARKER, "keep-me"]])

    withProcessEnv(seed, () => {
      const env = gitEnv(dir)

      expect(env.GIT_DIR).toBe(path.join(dir, ".git"))
      expect(env.GIT_WORK_TREE).toBe(dir)
      for (const key of GIT_LOCATOR_VARS) {
        if (key === "GIT_DIR" || key === "GIT_WORK_TREE") continue
        expect(env[key]).toBeUndefined()
      }
      expect(env[MARKER]).toBe("keep-me")
      expect(env.PATH).toBe(process.env.PATH)
    })
  })
})
