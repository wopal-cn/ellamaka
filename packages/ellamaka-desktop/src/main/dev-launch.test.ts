import { describe, expect, test } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  createDevReadiness,
  isNamedDevLaunch,
  publishDevReadyMarker,
  resolveDesktopUserDataPaths,
  resolveDevReadyFile,
  resolveDesktopLaunchConfiguration,
  resolveDevSpace,
  resolveDevUserData,
  resolveElectronLogRoot,
} from "./dev-launch"

function fixture() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "ellamaka-dev-launch-")))
  return { dir, [Symbol.dispose]: () => rmSync(dir, { recursive: true, force: true }) }
}

const NAMED = {
  ELLAMAKA_DESKTOP_DEV: "1",
  WOPAL_DEV: "1",
  ELLAMAKA_DEV_USER_DATA: "/tmp/ellamaka-named-desktop",
} as const

describe("named development launch detection", () => {
  test("requires unpackaged mode and every named-launch marker", () => {
    expect(isNamedDevLaunch(false, { ...NAMED })).toBe(true)
    expect(isNamedDevLaunch(true, { ...NAMED })).toBe(false)
    expect(isNamedDevLaunch(false, { ...NAMED, WOPAL_DEV: undefined })).toBe(false)
    expect(isNamedDevLaunch(false, { ...NAMED, ELLAMAKA_DEV_USER_DATA: undefined })).toBe(false)
    expect(isNamedDevLaunch(false, { ...NAMED, ELLAMAKA_DESKTOP_DEV: "0" })).toBe(false)
  })

  test("the legacy entry (WOPAL_DEV only) is not a named launch", () => {
    expect(isNamedDevLaunch(false, { WOPAL_DEV: "1", ELLAMAKA_DESKTOP_DEV: "1" })).toBe(false)
  })
})

describe("named development userData isolation", () => {
  test("sets both userData and sessionData from the launcher-owned directory", () => {
    using temp = fixture()
    const desktop = join(temp.dir, "desktop")
    mkdirSync(desktop)
    expect(
      resolveDesktopUserDataPaths({
        isPackaged: false,
        env: { ...NAMED, ELLAMAKA_DEV_USER_DATA: desktop },
        appData: join(temp.dir, "appdata"),
        channel: "local",
      }),
    ).toEqual({ userData: desktop, sessionData: desktop })
  })

  test("legacy development and packaged launches keep the appId-scoped OS path", () => {
    using temp = fixture()
    const desktop = join(temp.dir, "desktop")
    mkdirSync(desktop)
    const legacy = resolveDesktopUserDataPaths({
      isPackaged: false,
      env: { ELLAMAKA_DESKTOP_DEV: "1", WOPAL_DEV: "1" },
      appData: join(temp.dir, "appdata"),
      channel: "local",
    })
    expect(legacy).toEqual({
      userData: join(temp.dir, "appdata", "ai.ellamaka.desktop.local"),
      sessionData: null,
    })
    const packaged = resolveDesktopUserDataPaths({
      isPackaged: true,
      env: { ...NAMED, ELLAMAKA_DEV_USER_DATA: desktop },
      appData: join(temp.dir, "appdata"),
      channel: "stable",
    })
    expect(packaged).toEqual({ userData: join(temp.dir, "appdata", "ai.ellamaka.desktop"), sessionData: null })
  })

  test("a named launch refuses a missing, relative, symlinked or non-canonical directory", () => {
    using temp = fixture()
    expect(() => resolveDevUserData(false, { ...NAMED })).toThrow("ELLAMAKA_DEV_USER_DATA")
    expect(() => resolveDevUserData(false, { ...NAMED, ELLAMAKA_DEV_USER_DATA: "relative/desktop" })).toThrow(
      "absolute",
    )
    expect(() => resolveDevUserData(false, { ...NAMED, ELLAMAKA_DEV_USER_DATA: join(temp.dir, "absent") })).toThrow(
      "does not exist",
    )
    const target = join(temp.dir, "real")
    const link = join(temp.dir, "link")
    mkdirSync(target)
    symlinkSync(target, link)
    expect(() => resolveDevUserData(false, { ...NAMED, ELLAMAKA_DEV_USER_DATA: link })).toThrow("symbolic link")
    const file = join(temp.dir, "file")
    writeFileSync(file, "x")
    expect(() => resolveDevUserData(false, { ...NAMED, ELLAMAKA_DEV_USER_DATA: file })).toThrow("must be a directory")
  })

  test("legacy or packaged launches ignore the named-launch variable entirely", () => {
    expect(resolveDevUserData(false, { WOPAL_DEV: "1", ELLAMAKA_DEV_USER_DATA: "/does/not/exist" })).toBeUndefined()
    expect(resolveDevUserData(true, { ...NAMED, ELLAMAKA_DEV_USER_DATA: "/does/not/exist" })).toBeUndefined()
  })
})

describe("Electron log root", () => {
  test("named development puts Electron archives under <WOPAL_DEBUG_LOG_DIR>/electron", () => {
    using temp = fixture()
    const logs = join(temp.dir, "logs")
    mkdirSync(logs)
    const root = resolveElectronLogRoot({
      isPackaged: false,
      userData: join(temp.dir, "user-data"),
      env: { ...NAMED, WOPAL_DEBUG_LOG_DIR: logs },
    })
    expect(root).toBe(join(logs, "electron"))
  })

  test("legacy dev keeps the userData logs path even with WOPAL_DEBUG_LOG_DIR set", () => {
    using temp = fixture()
    const logs = join(temp.dir, "logs")
    mkdirSync(logs)
    const root = resolveElectronLogRoot({
      isPackaged: false,
      userData: join(temp.dir, "user-data"),
      env: { WOPAL_DEV: "1", ELLAMAKA_DESKTOP_DEV: "1", WOPAL_DEBUG_LOG_DIR: logs },
    })
    expect(root).toBe(join(temp.dir, "user-data", "logs"))
  })

  test("packaged apps ignore the development override", () => {
    using temp = fixture()
    const logs = join(temp.dir, "logs")
    mkdirSync(logs)
    expect(
      resolveElectronLogRoot({
        isPackaged: true,
        userData: join(temp.dir, "user-data"),
        env: { ...NAMED, WOPAL_DEBUG_LOG_DIR: logs },
      }),
    ).toBe(join(temp.dir, "user-data", "logs"))
  })

  test("a named launch with a missing or invalid log directory fails instead of falling back", () => {
    using temp = fixture()
    expect(() => resolveElectronLogRoot({ isPackaged: false, userData: temp.dir, env: { ...NAMED } })).toThrow(
      "WOPAL_DEBUG_LOG_DIR",
    )
    expect(() =>
      resolveElectronLogRoot({
        isPackaged: false,
        userData: temp.dir,
        env: { ...NAMED, WOPAL_DEBUG_LOG_DIR: join(temp.dir, "absent") },
      }),
    ).toThrow("does not exist")
    const logs = join(temp.dir, "logs")
    const external = join(temp.dir, "external")
    mkdirSync(logs)
    mkdirSync(external)
    const link = join(logs, "electron")
    symlinkSync(external, link)
    expect(() =>
      resolveElectronLogRoot({ isPackaged: false, userData: temp.dir, env: { ...NAMED, WOPAL_DEBUG_LOG_DIR: logs } }),
    ).toThrow("symbolic link")
    rmSync(link)
    writeFileSync(link, "not-a-directory")
    expect(() =>
      resolveElectronLogRoot({ isPackaged: false, userData: temp.dir, env: { ...NAMED, WOPAL_DEBUG_LOG_DIR: logs } }),
    ).toThrow("must be a directory")
  })
})

describe("named development readiness", () => {
  test("legacy and packaged launches never resolve a readiness file", () => {
    using temp = fixture()
    expect(resolveDevReadyFile(false, { WOPAL_DEV: "1", ELLAMAKA_DEV_READY_FILE: join(temp.dir, "ready.json") })).toBe(
      undefined,
    )
    expect(resolveDevReadyFile(true, { ...NAMED, ELLAMAKA_DEV_READY_FILE: join(temp.dir, "ready.json") })).toBe(
      undefined,
    )
  })

  test("requires a fresh absolute path inside an existing directory", () => {
    using temp = fixture()
    const file = join(temp.dir, "desktop-ready.json")
    expect(resolveDevReadyFile(false, { ...NAMED, ELLAMAKA_DEV_READY_FILE: file })).toBe(file)
    expect(() => resolveDevReadyFile(false, { ...NAMED, ELLAMAKA_DEV_READY_FILE: "relative.json" })).toThrow("absolute")
    expect(() =>
      resolveDevReadyFile(false, { ...NAMED, ELLAMAKA_DEV_READY_FILE: join(temp.dir, "missing", "ready.json") }),
    ).toThrow("does not exist")
    writeFileSync(file, "{}")
    expect(() => resolveDevReadyFile(false, { ...NAMED, ELLAMAKA_DEV_READY_FILE: file })).toThrow("already exists")
  })

  test("publishes only after both the observed window and a healthy sidecar report", () => {
    using temp = fixture()
    const readyFile = join(temp.dir, "ready.json")
    const readiness = createDevReadiness({
      readyFile,
      appPath: "/src/packages/ellamaka-desktop",
      userData: join(temp.dir, "desktop"),
      appVersion: "0.0.0-local.20260101000000",
      appBuild: "abc123",
      rendererUrl: "http://127.0.0.1:53412",
      sidecarPort: 48801,
      cdpPort: 51111,
      now: () => new Date("2026-12-22T00:00:00.000Z"),
    })

    readiness.sidecarReady({ url: "http://127.0.0.1:48801" })
    expect(existsSync(readyFile)).toBe(false)
    readiness.windowShown()
    expect(existsSync(readyFile)).toBe(true)
    const payload = JSON.parse(readFileSync(readyFile, "utf8"))
    expect(payload).toMatchObject({
      version: 1,
      pid: process.pid,
      appPath: "/src/packages/ellamaka-desktop",
      userData: join(temp.dir, "desktop"),
      appVersion: "0.0.0-local.20260101000000",
      appBuild: "abc123",
      rendererUrl: "http://127.0.0.1:53412",
      sidecar: { status: "ready", port: 48801, url: "http://127.0.0.1:48801" },
      cdpPort: 51111,
      window: { shown: true },
      writtenAt: "2026-12-22T00:00:00.000Z",
    })
    expect(JSON.stringify(payload)).not.toContain("password")
  })

  test("window shown first still waits for the sidecar", () => {
    using temp = fixture()
    const readyFile = join(temp.dir, "ready.json")
    const readiness = createDevReadiness({
      readyFile,
      appPath: "/src",
      userData: temp.dir,
      appVersion: "1.0.0",
      sidecarPort: 4000,
    })
    readiness.windowShown()
    expect(existsSync(readyFile)).toBe(false)
    readiness.sidecarReady({})
    const payload = JSON.parse(readFileSync(readyFile, "utf8"))
    expect(payload.sidecar).toEqual({ status: "ready", port: 4000, url: null })
  })

  test("cleanup removes a published marker and stays idempotent", () => {
    using temp = fixture()
    const readyFile = join(temp.dir, "ready.json")
    const readiness = createDevReadiness({
      readyFile,
      appPath: "/src",
      userData: temp.dir,
      appVersion: "1.0.0",
      sidecarPort: 4000,
    })
    readiness.windowShown()
    readiness.sidecarReady({})
    expect(existsSync(readyFile)).toBe(true)
    readiness.cleanup()
    readiness.cleanup()
    expect(existsSync(readyFile)).toBe(false)
  })

  test("a duplicate or invalid marker target reports an error and does not overwrite", () => {
    using temp = fixture()
    const readyFile = join(temp.dir, "ready.json")
    const payload = {
      version: 1 as const,
      pid: 1,
      appPath: "/src",
      userData: temp.dir,
      appVersion: "1.0.0",
      appBuild: null,
      rendererUrl: null,
      sidecar: { status: "ready" as const, port: 4000, url: null },
      cdpPort: null,
      window: { shown: true as const },
      writtenAt: "2026-12-22T00:00:00.000Z",
    }
    publishDevReadyMarker(readyFile, payload)
    expect(() => publishDevReadyMarker(readyFile, payload)).toThrow("already exists")
  })
})

describe("named development target test space", () => {
  test("requires an existing canonical non-symlink directory", () => {
    using temp = fixture()
    const space = join(temp.dir, "space")
    mkdirSync(space)
    expect(resolveDevSpace(false, { ...NAMED, ELLAMAKA_DEV_SPACE: space })).toBe(space)
    expect(() => resolveDevSpace(false, { ...NAMED })).toThrow("ELLAMAKA_DEV_SPACE")
    expect(() => resolveDevSpace(false, { ...NAMED, ELLAMAKA_DEV_SPACE: "relative/space" })).toThrow("absolute")
    expect(() => resolveDevSpace(false, { ...NAMED, ELLAMAKA_DEV_SPACE: join(temp.dir, "absent") })).toThrow(
      "does not exist",
    )
    const link = join(temp.dir, "space-link")
    symlinkSync(space, link)
    expect(() => resolveDevSpace(false, { ...NAMED, ELLAMAKA_DEV_SPACE: link })).toThrow("symbolic link")
    const file = join(temp.dir, "space-file")
    writeFileSync(file, "x")
    expect(() => resolveDevSpace(false, { ...NAMED, ELLAMAKA_DEV_SPACE: file })).toThrow("must be a directory")
  })

  test("legacy and packaged launches ignore the space variable", () => {
    expect(resolveDevSpace(false, { WOPAL_DEV: "1", ELLAMAKA_DEV_SPACE: "/does/not/exist" })).toBeUndefined()
    expect(resolveDevSpace(true, { ...NAMED, ELLAMAKA_DEV_SPACE: "/does/not/exist" })).toBeUndefined()
  })
})

describe("Desktop launch configuration", () => {
  const appData = (dir: string) => join(dir, "appdata")

  test("a named development launch resolves every path from the launcher-owned directory before use", () => {
    using temp = fixture()
    const home = join(temp.dir, "wopal-home")
    const desktop = join(temp.dir, "desktop")
    const space = join(temp.dir, "space")
    const logs = join(temp.dir, "logs")
    mkdirSync(home)
    mkdirSync(desktop)
    mkdirSync(space)
    mkdirSync(logs)
    const readyFile = join(temp.dir, "ready.json")
    const launch = resolveDesktopLaunchConfiguration({
      isPackaged: false,
      env: {
        ...NAMED,
        WOPAL_HOME: home,
        ELLAMAKA_DEV_USER_DATA: desktop,
        ELLAMAKA_DEV_SPACE: space,
        WOPAL_DEBUG_LOG_DIR: logs,
        ELLAMAKA_DEV_READY_FILE: readyFile,
      },
      appData: appData(temp.dir),
      channel: "local",
    })
    expect(launch).toEqual({
      userData: desktop,
      sessionData: desktop,
      home,
      readyFile,
      electronLogRoot: join(logs, "electron"),
      space,
      named: true,
    })
  })

  test("the other dev entry and packaged builds resolve the appId-scoped paths and ignore named inputs", () => {
    using temp = fixture()
    const desktop = join(temp.dir, "desktop")
    const space = join(temp.dir, "space")
    const logs = join(temp.dir, "logs")
    mkdirSync(desktop)
    mkdirSync(space)
    mkdirSync(logs)
    for (const input of [
      {
        isPackaged: false,
        env: { WOPAL_DEV: "1", ELLAMAKA_DESKTOP_DEV: "1" },
        channel: "local",
        expected: join(appData(temp.dir), "ai.ellamaka.desktop.local"),
      },
      {
        isPackaged: true,
        env: { ...NAMED },
        channel: "stable",
        expected: join(appData(temp.dir), "ai.ellamaka.desktop"),
      },
    ]) {
      const launch = resolveDesktopLaunchConfiguration({
        isPackaged: input.isPackaged,
        env: {
          ...input.env,
          ...(input.isPackaged ? { ELLAMAKA_DEV_USER_DATA: desktop } : {}),
          ELLAMAKA_DEV_SPACE: space,
          WOPAL_DEBUG_LOG_DIR: logs,
          ELLAMAKA_DEV_READY_FILE: join(temp.dir, "ready.json"),
        },
        appData: appData(temp.dir),
        channel: input.channel,
      })
      expect(launch).toEqual({
        userData: input.expected,
        sessionData: null,
        electronLogRoot: join(input.expected, "logs"),
        named: false,
      })
    }
  })

  test("a named launch fails the whole configuration on any invalid launcher path", () => {
    using temp = fixture()
    const home = join(temp.dir, "wopal-home")
    const desktop = join(temp.dir, "desktop")
    const space = join(temp.dir, "space")
    const logs = join(temp.dir, "logs")
    const external = join(temp.dir, "external")
    mkdirSync(home)
    mkdirSync(desktop)
    mkdirSync(space)
    mkdirSync(logs)
    mkdirSync(external)
    const homeLink = join(temp.dir, "home-link")
    symlinkSync(external, homeLink)
    const valid = {
      ...NAMED,
      WOPAL_HOME: home,
      ELLAMAKA_DEV_USER_DATA: desktop,
      ELLAMAKA_DEV_SPACE: space,
      WOPAL_DEBUG_LOG_DIR: logs,
    }
    const cases = [
      [{ ...valid, WOPAL_HOME: undefined }, "WOPAL_HOME"],
      [{ ...valid, WOPAL_HOME: "relative/home" }, "WOPAL_HOME"],
      [{ ...valid, WOPAL_HOME: join(temp.dir, "absent-home") }, "WOPAL_HOME"],
      [{ ...valid, WOPAL_HOME: homeLink }, "symbolic link"],
      [{ ...valid, ELLAMAKA_DEV_USER_DATA: join(temp.dir, "absent") }, "ELLAMAKA_DEV_USER_DATA"],
      [{ ...valid, ELLAMAKA_DEV_SPACE: join(temp.dir, "absent") }, "ELLAMAKA_DEV_SPACE"],
      [{ ...valid, WOPAL_DEBUG_LOG_DIR: join(temp.dir, "absent") }, "WOPAL_DEBUG_LOG_DIR"],
      [{ ...valid, ELLAMAKA_DEV_READY_FILE: join(temp.dir, "absent", "ready.json") }, "ELLAMAKA_DEV_READY_FILE"],
    ] as const
    for (const [env, pattern] of cases) {
      expect(() =>
        resolveDesktopLaunchConfiguration({
          isPackaged: false,
          env,
          appData: appData(temp.dir),
          channel: "local",
        }),
      ).toThrow(pattern)
    }
    symlinkSync(external, join(logs, "electron"))
    expect(() =>
      resolveDesktopLaunchConfiguration({
        isPackaged: false,
        env: valid,
        appData: appData(temp.dir),
        channel: "local",
      }),
    ).toThrow("symbolic link")
  })
})
