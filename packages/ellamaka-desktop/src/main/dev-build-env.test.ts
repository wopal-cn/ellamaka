import { describe, expect, test } from "bun:test"
import { join } from "node:path"
import { resolveDevRendererServer } from "../../scripts/renderer-port"
import { DEFAULT_SIDECAR_DIST, resolveDesktopDevBuildEnvironment } from "../../scripts/dev-build-env"

const NAMED = {
  ELLAMAKA_DESKTOP_DEV: "1",
  WOPAL_DEV: "1",
  ELLAMAKA_DEV_USER_DATA: "/tmp/ellamaka-named-desktop",
} as const

describe("resolveDevRendererServer", () => {
  test("binds the selected decimal port to the loopback renderer with strictPort", () => {
    expect(resolveDevRendererServer({ ELLAMAKA_DEV_RENDERER_PORT: "53412" }, true)).toEqual({
      host: "127.0.0.1",
      port: 53412,
      strictPort: true,
    })
  })

  test("absent or empty injection keeps the electron-vite default", () => {
    expect(resolveDevRendererServer({}, true)).toBeUndefined()
    expect(resolveDevRendererServer({ ELLAMAKA_DEV_RENDERER_PORT: "" }, true)).toBeUndefined()
  })

  test("a non-named launch ignores the variable instead of drifting the port", () => {
    expect(resolveDevRendererServer({ ELLAMAKA_DEV_RENDERER_PORT: "53412" }, false)).toBeUndefined()
    // Invalid values in a non-named environment also stay unread.
    expect(resolveDevRendererServer({ ELLAMAKA_DEV_RENDERER_PORT: "not-a-port" }, false)).toBeUndefined()
  })

  test("rejects a value that is not a decimal TCP port", () => {
    for (const raw of ["0", "08", "65536", " 8080", "8080 ", "abc", "8080.5", "-1"]) {
      expect(() => resolveDevRendererServer({ ELLAMAKA_DEV_RENDERER_PORT: raw }, true)).toThrow(
        "ELLAMAKA_DEV_RENDERER_PORT",
      )
    }
  })
})

describe("resolveDesktopDevBuildEnvironment", () => {
  test("a named development launch consumes the launcher-provided build inputs", () => {
    const env = resolveDesktopDevBuildEnvironment({
      ...NAMED,
      ELLAMAKA_DEV_OUTPUT_DIR: "/tmp/runtime/app/out",
      ELLAMAKA_DEV_SIDECAR_DIST: "/tmp/runtime/sidecar-dist",
      ELLAMAKA_DEV_RENDERER_PORT: "53412",
    })
    expect(env).toEqual({
      named: true,
      outputDir: "/tmp/runtime/app/out",
      sidecarDist: "/tmp/runtime/sidecar-dist",
      envDir: "/tmp/runtime/app",
      rendererCacheDir: join("/tmp/runtime/app", "renderer-cache"),
      rendererServer: { host: "127.0.0.1", port: 53412, strictPort: true },
    })
  })

  test("the other dev entry (WOPAL_DEV only) and packaged builds keep the default electron-vite inputs", () => {
    const legacy = resolveDesktopDevBuildEnvironment({
      WOPAL_DEV: "1",
      ELLAMAKA_DESKTOP_DEV: "1",
      ELLAMAKA_DEV_OUTPUT_DIR: "/tmp/should-not-be-used",
      ELLAMAKA_DEV_SIDECAR_DIST: "/tmp/should-not-be-used",
      ELLAMAKA_DEV_RENDERER_PORT: "53412",
    })
    expect(legacy).toEqual({ named: false, sidecarDist: DEFAULT_SIDECAR_DIST })
    expect(resolveDesktopDevBuildEnvironment({})).toEqual({ named: false, sidecarDist: DEFAULT_SIDECAR_DIST })
  })

  test("a named launch with an invalid renderer port fails instead of falling back", () => {
    expect(() => resolveDesktopDevBuildEnvironment({ ...NAMED, ELLAMAKA_DEV_RENDERER_PORT: "99999" })).toThrow(
      "ELLAMAKA_DEV_RENDERER_PORT",
    )
  })

  test("named output and renderer inputs are omitted when the launcher did not provide them", () => {
    const env = resolveDesktopDevBuildEnvironment({ ...NAMED })
    expect(env).toEqual({ named: true, sidecarDist: DEFAULT_SIDECAR_DIST })
    expect(env.outputDir).toBeUndefined()
    expect(env.envDir).toBeUndefined()
  })
})
