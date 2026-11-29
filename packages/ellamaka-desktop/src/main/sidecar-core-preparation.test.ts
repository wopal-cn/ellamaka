import { describe, expect, test } from "bun:test"
import { join } from "node:path"
import { resolveDshLaunchPaths } from "./dsh-launch"

const HOME = join("/", "home", "tester")

describe("Desktop sidecar DSH launch paths", () => {
  test("defaults the product root, plugin log dir and runtime log under the home directory", () => {
    const paths = resolveDshLaunchPaths({}, {}, HOME)

    expect(paths.wopalHome).toBe(join(HOME, ".wopal"))
    expect(paths.logDir).toBe(join(HOME, ".wopal", "logs"))
    expect(paths.runtimeLogFile).toBe(join(HOME, ".wopal", "logs", "dsh-runtime.log"))
    expect(paths.home).toBe(join(HOME, ".wopal", "dsh"))
  })

  test("a custom WOPAL_HOME in the sidecar env stays authoritative", () => {
    // A packaged user's custom product root must resolve DSH paths under their
    // own home, not the default ~/.wopal.
    const custom = join("/", "custom", "wopal")
    const paths = resolveDshLaunchPaths({}, { WOPAL_HOME: custom }, HOME)

    expect(paths.wopalHome).toBe(custom)
    expect(paths.logDir).toBe(join(custom, "logs"))
    expect(paths.runtimeLogFile).toBe(join(custom, "logs", "dsh-runtime.log"))
  })

  test("explicit start-command values win over the environment", () => {
    // The forwarded command carries the root Main resolved for this launch, so
    // a stale env value in the utility process must not override it.
    const command = {
      wopalHome: join("/", "launch-root"),
      pluginLogDir: join("/", "launch-root", "plugin-logs"),
      runtimeLogFile: join("/", "launch-root", "runtime.log"),
    }
    const paths = resolveDshLaunchPaths(command, { WOPAL_HOME: join("/", "stale-env-root") }, HOME)

    expect(paths.wopalHome).toBe(command.wopalHome)
    expect(paths.logDir).toBe(command.pluginLogDir)
    expect(paths.runtimeLogFile).toBe(command.runtimeLogFile)
    expect(paths.home).toBe(join("/", "launch-root", "dsh"))
  })

  test("each override is independent, so a partial command keeps derived defaults", () => {
    const wopalHome = join("/", "partial-root")
    const paths = resolveDshLaunchPaths({ wopalHome }, {}, HOME)

    expect(paths.logDir).toBe(join(wopalHome, "logs"))
    expect(paths.runtimeLogFile).toBe(join(wopalHome, "logs", "dsh-runtime.log"))
    expect(paths.home).toBe(join(wopalHome, "dsh"))
  })
})
