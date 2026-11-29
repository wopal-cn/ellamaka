// Behavioral tests for the serve-side DSH engine assembly.
//
// The packaged-CLI condition (dsh closure under $WOPAL_HOME/dsh, absent from
// the module graph) cannot be reproduced by spawning the source CLI — from
// source, require.resolve always finds the workspace node_modules. The
// manager-driven anchor resolution lives in @wopal/ellamaka-cordis/runtime
// (`resolveInstallAnchor`, tested in that package); this file pins the
// behavior of the shared assembly seams the `serve` and `web` entries call.
import { describe, expect, test } from "bun:test"
import { dshEntryPlan } from "../../../src/cli/cmd/dsh-entry-plan"
import { dshMountLogLevel, dshMountPaths } from "../../../src/cli/cmd/dsh-mount-paths"

// The regression this locks in: DSH assembly used to live inline in the serve
// handler, so the `web` entry silently shipped without any /dsh mount. Both
// server-owning entries now share one entry plan, so they cannot drift.
describe("server entry points share one dsh mount decision", () => {
  test("serve and web mount at startup only when setup is completed on a locked Home", () => {
    for (const entry of ["serve", "web"] as const) {
      expect(
        dshEntryPlan({ entry, setupCompleted: true, homeLockedAtStartup: true }),
      ).toMatchObject({ entry, mountAtStartup: true, deferredStatuses: [] })
    }
  })

  test("serve and web both defer the mount when setup is unfinished", () => {
    const decisions = (["serve", "web"] as const).map((entry) =>
      dshEntryPlan({ entry, setupCompleted: false, homeLockedAtStartup: true }),
    )
    for (const plan of decisions) {
      expect(plan.mountAtStartup).toBe(false)
      // Both DSH surfaces report disabled while the mount waits for first use.
      expect(plan.deferredStatuses).toEqual(["web", "tools"])
    }
    // Identical decision across the two entries apart from the label.
    expect(decisions.map((plan) => plan.mountAtStartup)).toEqual([false, false])
  })

  test("an unlocked launch Home defers the mount even after setup completed", () => {
    // The setup state may sit on an editable launch-Home candidate; mounting
    // from it would seed profiles from a Home the host never locked.
    for (const entry of ["serve", "web"] as const) {
      expect(dshEntryPlan({ entry, setupCompleted: true, homeLockedAtStartup: false }).mountAtStartup).toBe(false)
    }
  })
})

describe("dsh mount paths", () => {
  test("points DSH_HOME at the official-layout home under $WOPAL_HOME", () => {
    const paths = dshMountPaths({ wopalHome: "/home/user/.wopal", logDir: "/home/user/.wopal/logs" })
    // Never a ~/.dsh fallback: B-class env-reading plugins must land in the
    // managed Home.
    expect(paths.home).toBe("/home/user/.wopal/dsh")
    expect(paths.dshHome).toBe("/home/user/.wopal/dsh/home")
  })

  test("gives the runtime manager its own dedicated log and hands profiles the log directory", () => {
    const paths = dshMountPaths({ wopalHome: "/w", logDir: "/w/logs" })
    // The runtime manager owns one dedicated file, distinct from the directory
    // the profile mounts receive; each profile then derives its own bounded
    // `dsh-plugins-<profile>.log` inside that directory.
    expect(paths.runtimeLogFile).toBe("/w/logs/dsh-runtime.log")
    expect(paths.logDir).toBe("/w/logs")
    expect(paths.logDir).not.toBe(paths.runtimeLogFile)
  })

  test("honours an explicit runtime log file override", () => {
    const paths = dshMountPaths({ wopalHome: "/w", logDir: "/w/logs", runtimeLogFile: "/custom/runtime.log" })
    expect(paths.runtimeLogFile).toBe("/custom/runtime.log")
  })
})

describe("dsh mount log level", () => {
  test("maps the host's effective level through the single cordis mapping", () => {
    // The host writes its effective level back to ELLAMAKA_LOG_LEVEL; DSH must
    // read that one value, with TRACE folding onto the DSH DEBUG vocabulary.
    expect(dshMountLogLevel({ ELLAMAKA_LOG_LEVEL: "TRACE" })).toBe("DEBUG")
    expect(dshMountLogLevel({ ELLAMAKA_LOG_LEVEL: "DEBUG" })).toBe("DEBUG")
    expect(dshMountLogLevel({ ELLAMAKA_LOG_LEVEL: "WARN" })).toBe("WARN")
  })

  test("defaults an unset or unrecognized level to INFO", () => {
    expect(dshMountLogLevel({})).toBe("INFO")
    expect(dshMountLogLevel({ ELLAMAKA_LOG_LEVEL: "verbose" })).toBe("INFO")
  })
})
