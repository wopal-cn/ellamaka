import { describe, expect, test } from "bun:test"
import { resolveBuildChannel } from "../src/channel-resolve"
import { embeddedWebUiBuildOptions } from "../src/build/embedded-web-ui"

// Release channels are derived from the version shape; the App build only
// reads ELLAMAKA_CHANNEL. The embedded Web UI must receive the channel the
// binary was built with through the App's own channel resolver.
describe("embeddedWebUiBuildOptions", () => {
  test("derives release channels the inherited environment omits", () => {
    for (const [version, channel] of [
      ["2.3.0", "stable"],
      ["2.3.0-beta.1", "beta"],
    ] as const) {
      const options = embeddedWebUiBuildOptions("/app", channel, {
        ELLAMAKA_RELEASE: "1",
        ELLAMAKA_VERSION: version,
        PATH: "/usr/bin",
      })
      expect(resolveBuildChannel(options.env.ELLAMAKA_CHANNEL, "local")).toBe(channel)
      expect(options.env.ELLAMAKA_RELEASE).toBe("1")
      expect(options.env.ELLAMAKA_VERSION).toBe(version)
    }
  })

  test("keeps explicit main and local development channels", () => {
    for (const channel of ["main", "local"] as const) {
      const options = embeddedWebUiBuildOptions("/app", channel, { ELLAMAKA_CHANNEL: channel, PATH: "/usr/bin" })
      expect(resolveBuildChannel(options.env.ELLAMAKA_CHANNEL, "local")).toBe(channel)
    }
  })

  test("overrides a stale inherited channel for every resolved channel", () => {
    for (const channel of ["stable", "beta", "main", "local"] as const) {
      const options = embeddedWebUiBuildOptions("/app", channel, { ELLAMAKA_CHANNEL: "local" })
      expect(resolveBuildChannel(options.env.ELLAMAKA_CHANNEL, "local")).toBe(channel)
    }
  })

  test("runs the App build in its directory with the rest of the environment intact", () => {
    const base = { PATH: "/usr/bin", HOME: "/tmp/home", ELLAMAKA_BUILD_VERBOSE: "1" }
    const options = embeddedWebUiBuildOptions("/app", "main", base)
    expect(options.cmd).toEqual(["bun", "run", "build"])
    expect(options.cwd).toBe("/app")
    expect(options.env).toEqual({ ...base, ELLAMAKA_CHANNEL: "main" })
  })
})
