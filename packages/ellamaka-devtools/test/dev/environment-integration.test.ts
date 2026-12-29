import { expect, test } from "bun:test"
import {
  mkdirSync,
  mkdtempSync,
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  assertWritableRoots,
  childEnvironment,
  ensureEnvironmentDirectories,
  environmentPaths,
  listEnvironments,
  parseGatewayDevConfig,
  publishJson,
  readGatewayDevConfig,
  validName,
  withEnvironmentLock,
} from "../../src/dev/environment"

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ellamaka-dev-environment-")))
  mkdirSync(join(root, ".wopal-space"))
  return { root, [Symbol.dispose]: () => rmSync(root, { recursive: true, force: true }) }
}

test("maps only the persisted Gateway listen address and auth mode", () => {
  expect(parseGatewayDevConfig(JSON.stringify({ listen: { host: "0.0.0.0", port: 54484 } }))).toEqual({
    baseURL: "http://127.0.0.1:54484/v1",
    auth: "none",
  })
  expect(parseGatewayDevConfig(JSON.stringify({ listen: { host: "::", port: 8080 }, apiKey: "fixture-key" }))).toEqual({
    baseURL: "http://[::1]:8080/v1",
    auth: "api-key",
  })
  for (const listen of [
    { host: "192.0.2.1", port: 80 },
    { host: "127.1", port: 80 },
    { host: "localhost", port: 0 },
    { host: "127.0.0.1", port: "80" },
  ]) {
    expect(() => parseGatewayDevConfig(JSON.stringify({ listen }))).toThrow("Gateway dev")
  }
  expect(() => parseGatewayDevConfig('{"apiKey":"do-not-print"')).toThrow(/^Invalid Gateway dev config/)
})

test("child environment keeps the user's shell settings and replaces only Home, Runtime and dev selectors", () => {
  using temp = fixture()
  const paths = environmentPaths(temp.root, "qa")
  const env = childEnvironment(paths, "web", {
    PATH: "/usr/bin",
    TERM: "xterm",
    HOME: "/fixture/real",
    ZDOTDIR: "/fixture/real",
    SSH_AUTH_SOCK: "/fixture/agent",
    WOPAL_HOME: "/fixture/real/wopal",
    DSH_HOME: "/fixture/real/dsh",
    WOPAL_SPACE_ROOT: "/fixture/real/space",
    ELLAMAKA_SERVER_PASSWORD: "fixture-pass",
    ELLAMAKA_PORT: "1234",
    OPENCODE_DB: "/fixture/outside/runtime.db",
    OPENCODE_CONFIG: "/fixture/outside/settings.json",
    OPENCODE_CONFIG_CONTENT: '{"fixture":true}',
    OPENCODE_CONFIG_DIR: "/fixture/outside/config",
    OPENCODE_AUTH_CONTENT: '{"fixture":true}',
    OPENCODE_TEST_HOME: "/fixture/outside/home",
    OPENCODE_TEST_MANAGED_CONFIG_DIR: "/fixture/outside/managed",
  })
  expect(env).toMatchObject({
    PATH: "/usr/bin",
    TERM: "xterm",
    HOME: "/fixture/real",
    ZDOTDIR: "/fixture/real",
    SSH_AUTH_SOCK: "/fixture/agent",
    WOPAL_DEV: "1",
    WOPAL_HOME: paths.home,
    DSH_HOME: join(paths.home, "dsh", "home"),
    WOPAL_DEBUG_LOG_DIR: join(paths.logs, "web"),
    PWD: paths.space,
  })
  for (const key of [
    "WOPAL_SPACE_ROOT",
    "ELLAMAKA_SERVER_PASSWORD",
    "ELLAMAKA_PORT",
    "OPENCODE_DB",
    "OPENCODE_CONFIG",
    "OPENCODE_CONFIG_CONTENT",
    "OPENCODE_CONFIG_DIR",
    "OPENCODE_AUTH_CONTENT",
    "OPENCODE_TEST_HOME",
    "OPENCODE_TEST_MANAGED_CONFIG_DIR",
  ]) {
    expect(env[key]).toBeUndefined()
  }
  expect(
    Object.keys(env)
      .filter((key) => /^(?:WOPAL|DSH|ELLAMAKA)_/.test(key))
      .sort(),
  ).toEqual(["DSH_HOME", "WOPAL_DEBUG_LOG_DIR", "WOPAL_DEV", "WOPAL_HOME"])
})

test("paths are read-only until management and reject traversal, aliases, and symlink roots", () => {
  using temp = fixture()
  const paths = environmentPaths(temp.root, "qa")
  expect(existsSync(paths.root)).toBe(false)
  expect(() => environmentPaths(temp.root, "../qa")).toThrow("environment name")
  mkdirSync(paths.root, { recursive: true })
  expect(() => environmentPaths(temp.root, "QA")).toThrow("case")
  symlinkSync(temp.root, join(paths.parent, "outside"))
  expect(() => environmentPaths(temp.root, "outside")).toThrow("symbolic link")
  writeFileSync(paths.home, "unidentified")
  expect(() => environmentPaths(temp.root, "qa")).toThrow("directory")
})

test("reads Gateway dev only from persisted config without a running state file", async () => {
  using temp = fixture()
  const runtime = join(temp.root, ".wopal-space/envs/wopal-gateway/dev/wopal-home/gateway")
  expect(() => readGatewayDevConfig(temp.root)).toThrow("no persisted connection")
  mkdirSync(runtime, { recursive: true })
  let requested: string | undefined
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      requested = new URL(request.url).pathname
      return Response.json({ data: [] })
    },
  })
  try {
    writeFileSync(join(runtime, "config.json"), JSON.stringify({ listen: { host: "0.0.0.0", port: server.port } }))
    const connection = readGatewayDevConfig(temp.root)
    expect(connection).toEqual({ baseURL: `http://127.0.0.1:${server.port}/v1`, auth: "none" })
    expect(await (await fetch(connection.baseURL + "/models")).json()).toEqual({ data: [] })
    expect(requested).toBe("/v1/models")
  } finally {
    await server.stop(true)
  }
})

test("refuses to adopt or write through an unowned directory or linked Home carrier", () => {
  using temp = fixture()
  const paths = environmentPaths(temp.root, "qa")
  mkdirSync(paths.root, { recursive: true })
  expect(() => ensureEnvironmentDirectories(paths)).toThrow("not owned")
  rmSync(paths.root, { recursive: true })
  ensureEnvironmentDirectories(paths)
  symlinkSync(temp.root, join(paths.home, "config"))
  expect(() => assertWritableRoots(environmentPaths(temp.root, "qa"))).toThrow("symbolic link")
})

test("validates environment names exactly and lists only valid sibling environments", () => {
  for (const name of ["dev", "qa", "dev-2", "A_b", "0", "My-Env_1"]) expect(validName(name)).toBe(true)
  for (const name of ["", "-dev", "_dev", "dev space", "dev/qa", "../dev", "dév", "a.b"])
    expect(validName(name)).toBe(false)
  using temp = fixture()
  expect(listEnvironments(temp.root)).toEqual([])
  for (const name of ["zeta", "dev", "Alpha", "not valid"])
    mkdirSync(join(temp.root, ".wopal-space", "envs", "ellamaka", name), { recursive: true })
  writeFileSync(join(temp.root, ".wopal-space", "envs", "ellamaka", "notes.txt"), "ignored")
  expect(listEnvironments(temp.root)).toEqual(["Alpha", "dev", "zeta"])
})

test("publishes JSON atomically without exposing partial files", () => {
  using temp = fixture()
  const target = join(temp.root, "records", "web.json")
  mkdirSync(join(temp.root, "records"))
  publishJson(target, { version: 1, ports: [1, 2] })
  expect(JSON.parse(readFileSync(target, "utf8"))).toEqual({ version: 1, ports: [1, 2] })
  expect(readdirSync(join(temp.root, "records"))).toEqual(["web.json"])
  publishJson(target, { version: 1, updated: true })
  expect(JSON.parse(readFileSync(target, "utf8"))).toEqual({ version: 1, updated: true })
  expect(readdirSync(join(temp.root, "records"))).toEqual(["web.json"])
})

test("rejects an unowned root and a mismatched owner marker", () => {
  using temp = fixture()
  const paths = environmentPaths(temp.root, "qa")
  mkdirSync(paths.root, { recursive: true })
  writeFileSync(
    join(paths.root, ".ellamaka-dev.json"),
    JSON.stringify({ version: 1, name: "qa", root: join(temp.root, "elsewhere") }),
  )
  expect(environmentPaths(temp.root, "qa").owned).toBe(false)
  writeFileSync(join(paths.root, ".ellamaka-dev.json"), JSON.stringify({ version: 1, name: "other", root: paths.root }))
  expect(() => ensureEnvironmentDirectories(environmentPaths(temp.root, "qa"))).toThrow("not owned")
})

test("withEnvironmentLock rejects a symlinked .locks directory without writing outside", async () => {
  using temp = fixture()
  const paths = environmentPaths(temp.root, "qa")
  const external = join(temp.root, "external-locks")
  mkdirSync(external, { recursive: true })
  ensureEnvironmentDirectories(paths)
  symlinkSync(external, join(paths.parent, ".locks"))
  let ran = false
  await expect(
    withEnvironmentLock(paths, async () => {
      ran = true
    }),
  ).rejects.toThrow("symbolic link")
  expect(ran).toBe(false)
  expect(readdirSync(external)).toEqual([])
})
