import { describe, expect, test } from "bun:test"
import { resolveBuildChannel } from "@wopal/ellamaka-release/channel-resolve"
import { resolveDevSidecarChannel } from "../../scripts/dev-channel"

describe("desktop dev channel", () => {
  test("defaults sidecar builds to local while preserving explicit channels", () => {
    expect(resolveDevSidecarChannel(undefined)).toBe("local")
    expect(resolveDevSidecarChannel("")).toBe("local")
    expect(resolveDevSidecarChannel("  ")).toBe("local")
    expect(resolveDevSidecarChannel("main")).toBe("main")
    expect(resolveDevSidecarChannel("latest")).toBe("latest")
    // Shell-derived values keep surrounding whitespace out of the build chain.
    expect(resolveDevSidecarChannel("  beta  ")).toBe("beta")
  })

  test("the predev icon channel folds an unset value to local, never the legacy dev", () => {
    // predev resolves the icon channel with a "local" fallback. The legacy
    // "dev" literal is outside the closed vocabulary, so the strict resolver
    // rejects it and a fallback call can only ever yield "local".
    expect(resolveBuildChannel(undefined, "local")).toBe("local")
    expect(resolveBuildChannel("dev", "local")).toBe("local")
    expect(() => resolveBuildChannel("dev")).toThrow()
    expect(resolveDevSidecarChannel("dev")).toBe("dev")
  })
})
