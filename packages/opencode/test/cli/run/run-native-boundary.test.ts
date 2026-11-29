import { describe, expect, test } from "bun:test"
import { dshToolsOverrideForCommand, runNeedsLocalInstance } from "../../../src/cli/cmd/run/native-boundary"

/**
 * `run` is permanently native: it never mounts DSH, and `--attach` never needs
 * a local project instance. Both decisions live in one pure predicate module
 * that `src/index.ts` and `src/cli/cmd/run.ts` call, so the boundary is
 * exercised here instead of being string-matched out of those entry files.
 */
describe("run native/attach boundary", () => {
  test("CLI run disables built-in DSH tools, every other command leaves it inherited", () => {
    expect(dshToolsOverrideForCommand("run")).toBe("0")
    for (const command of ["serve", "web", "tui", "dsh", "attach", "generate", ""]) {
      expect(dshToolsOverrideForCommand(command)).toBeUndefined()
    }
  })

  test("attach needs no local instance, the in-process path needs one", () => {
    expect(runNeedsLocalInstance({ attach: "http://localhost:4096" })).toBe(false)
    expect(runNeedsLocalInstance({})).toBe(true)
    expect(runNeedsLocalInstance({ dir: "/somewhere" })).toBe(true)
  })

  test("attach short-circuits the instance even when --dir is present", () => {
    // `--dir` resolves a directory only for local runs; attaching to a remote
    // server must not load a local InstanceContext for that directory.
    expect(runNeedsLocalInstance({ attach: "http://localhost:4096", dir: "/somewhere" })).toBe(false)
  })
})
