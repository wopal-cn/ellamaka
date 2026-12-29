import { expect, test } from "bun:test"
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { loadRepositoryFiles, runGateCheck } from "../../src/test-isolation/check"
import { scanRepository, scanSource, validateHomePreloadSource, violationKey } from "../../src/test-isolation/scan"

const options = { root: "/repo", relative: (value: string) => value }

function scan(file: string, source: string) {
  return scanSource(file, source, options)
}

const rulesOf = (file: string, source: string) => scan(file, source).map((violation) => violation.rule)
const keysOf = (file: string, source: string) => scan(file, source).map(violationKey)

test("TISO001 reports a module replacement in an ordinary test", () => {
  const violations = scan(
    "packages/ellamaka-app/src/example.test.ts",
    ['import { mock } from "bun:test"', 'void mock.module("@wopal/ui/context", () => ({}))'].join("\n"),
  )
  expect(violations.map((violation) => violation.rule)).toEqual(["TISO001"])
})

test("TISO001 accepts a fixture sample that a gate test consumes", () => {
  // Gate fixtures are data, not tests the suite runs: the file lives under
  // fixtures/ and a checker reads it, so it may replace modules on purpose.
  const violations = scan(
    "packages/ellamaka-app/script/fixtures/src/leaky.test.ts",
    ['void mock.module("./something", () => ({}))'].join("\n"),
  )
  expect(violations).toEqual([])
})

test("TISO001 does not exempt ordinary tests merely placed in a fixture directory", () => {
  expect(rulesOf("packages/opencode/test/fixture/leak.test.ts", 'mock.module("shared", () => ({}))')).toEqual([
    "TISO001",
  ])
})

test("TISO002 reports an environment mutation and names the key", () => {
  const violations = scan("packages/ellamaka-app/src/example.test.ts", ['process.env.OPENCODE_PURE = "1"'].join("\n"))
  expect(violations).toEqual([expect.objectContaining({ rule: "TISO002", detail: "process.env.OPENCODE_PURE" })])
})

test("TISO002 reports a deleted environment variable", () => {
  const violations = scan("packages/ellamaka-app/src/example.test.ts", ["delete process.env.OPENCODE_PURE"].join("\n"))
  expect(violations.map((violation) => violation.rule)).toEqual(["TISO002"])
})

test("TISO003 reports a fixed delay but not a zero delay", () => {
  const fixed = scan("packages/ellamaka-app/src/example.test.ts", ['Effect.sleep("100 millis")'].join("\n"))
  expect(fixed.map((violation) => violation.rule)).toEqual(["TISO003"])

  const zero = scan("packages/ellamaka-app/src/example.test.ts", ["Effect.sleep(0)"].join("\n"))
  expect(zero).toEqual([])
})

test("TISO003 reports a bare setTimeout and setInterval delay", () => {
  expect(rulesOf("packages/ellamaka-app/src/example.test.ts", ["setTimeout(() => {}, 50)"].join("\n"))).toEqual([
    "TISO003",
  ])
  expect(rulesOf("packages/ellamaka-app/src/example.test.ts", ["setInterval(() => {}, 50)"].join("\n"))).toEqual([
    "TISO003",
  ])
})

test("TISO004 reports live I/O in the unit layer but not in the integration layer", () => {
  expect(
    rulesOf("packages/ellamaka-app/src/example.test.ts", ['Bun.spawn(["bun", "run", "script.ts"])'].join("\n")),
  ).toEqual(["TISO004"])

  const integration = scan(
    "packages/opencode/test/server/example.test.ts",
    ['Bun.spawn(["bun", "run", "script.ts"])'].join("\n"),
  )
  expect(integration).toEqual([])
})

test("TISO004 follows a named child_process import, a namespace import and a bare fetch", () => {
  expect(
    rulesOf(
      "packages/ellamaka-app/src/example.test.ts",
      ['import { spawnSync } from "node:child_process"', 'spawnSync("git", ["status"])'].join("\n"),
    ),
  ).toEqual(["TISO004"])

  expect(
    rulesOf(
      "packages/ellamaka-app/src/example.test.ts",
      ['import * as cp from "node:child_process"', 'cp.execSync("git status")'].join("\n"),
    ),
  ).toEqual(["TISO004"])

  expect(
    rulesOf("packages/ellamaka-app/src/example.test.ts", ['await fetch("http://127.0.0.1:1/ping")'].join("\n")),
  ).toEqual(["TISO004"])
})

test("TISO004 ignores a local function that only shares the name", () => {
  const violations = scan(
    "packages/ellamaka-app/src/example.test.ts",
    ["function spawn(command: string) { return command }", 'spawn("not a process")'].join("\n"),
  )
  expect(violations).toEqual([])
})

test("TISO004 ignores a locally declared fetch instead of the network global", () => {
  // A top-level const that shadows the global fetch is the real false positive
  // seen in ellamaka-release, where a registry helper is named fetch.
  const file = "packages/ellamaka-app/src/example.test.ts"
  expect(
    rulesOf(
      file,
      [
        "const fetch = (name: string, version: string) => name + version",
        'void fetch("@wopal/ellamaka-plugin", "2.0.5")',
      ].join("\n"),
    ),
  ).toEqual([])

  // A function declaration shadows the global for the whole file.
  expect(
    rulesOf(file, ["function fetch(path: string) { return path }", 'void fetch("http://127.0.0.1/x")'].join("\n")),
  ).toEqual([])

  // A destructured or namespace import that binds fetch.
  expect(rulesOf(file, ['import { fetch } from "./stub"', 'void fetch("http://127.0.0.1/x")'].join("\n"))).toEqual([])
  expect(rulesOf(file, ['import fetch from "./stub"', 'void fetch("http://127.0.0.1/x")'].join("\n"))).toEqual([])
  expect(
    rulesOf(file, ['import * as fetch from "./stub"', 'void fetch.load("http://127.0.0.1/x")'].join("\n")),
  ).toEqual([])

  // A class declaration also occupies the top-level name.
  expect(rulesOf(file, ["class fetch {}", "void new fetch()"].join("\n"))).toEqual([])

  // A factory result bound inside a test body shadows the global in that scope.
  expect(
    rulesOf(
      file,
      [
        'import { test } from "bun:test"',
        'test("packs", () => {',
        '  const fetch = createRegistryTarballFetcher({ stagingDir: "x" })',
        '  return fetch("@wopal/ellamaka-plugin", "2.0.5", "registry")',
        "})",
      ].join("\n"),
    ),
  ).toEqual([])

  // A block-scoped declaration in an inner scope shadows there.
  expect(
    rulesOf(file, ["function helper(fetch: (path: string) => void) { void fetch('http://127.0.0.1/x') }"].join("\n")),
  ).toEqual([])
})

test("TISO004 still reports the real global fetch in the unit layer", () => {
  const file = "packages/ellamaka-app/src/example.test.ts"
  // Bare global fetch is still live I/O.
  expect(rulesOf(file, 'await fetch("https://example.com")')).toEqual(["TISO004"])
  // globalThis.fetch always names the real global even when fetch is shadowed.
  expect(
    rulesOf(file, ["const fetch = () => undefined", 'await globalThis.fetch("https://example.com")'].join("\n")),
  ).toEqual(["TISO004"])
  // A shadow inside one function only covers that scope; the bare global call
  // in a sibling scope is still reported.
  expect(
    rulesOf(
      file,
      [
        "function shadowed() { const fetch = () => undefined; return fetch() }",
        'void fetch("https://example.com")',
      ].join("\n"),
    ),
  ).toEqual(["TISO004"])
  // An integration-layer test is still exempt.
  expect(scan("packages/opencode/test/server/example.test.ts", 'await fetch("https://example.com")')).toEqual([])
})

test("TISO004 ignores a locally imported child_process name that a nested scope shadows", () => {
  expect(
    rulesOf(
      "packages/ellamaka-app/src/example.test.ts",
      [
        'import { spawnSync } from "node:child_process"',
        "function helper(spawnSync: (command: string) => void) { spawnSync('echo') }",
      ].join("\n"),
    ),
  ).toEqual([])
})

test("TISO004 keeps a package test directory that the runner treats as unit", () => {
  // ellamaka-core runs test/ under test:unit, so a subprocess there is a
  // violation rather than an integration exemption.
  expect(
    rulesOf("packages/ellamaka-core/test/util/flock.test.ts", ['Bun.spawn(["bun", "worker.ts"])'].join("\n")),
  ).toEqual(["TISO004"])
})

test("TISO004 honors a file the derived integration set covers", () => {
  // The layer comes from the integration set derived from the package's
  // test:integration script, not from any hand-written list. dsh-web.test.ts has
  // no -integration suffix, so this only passes because the caller supplies the
  // derived set — exactly what scanRepository does with the real manifest.
  const file = "packages/ellamaka-cordis/test/dsh-web.test.ts"
  const violations = scanSource(file, ['Bun.spawn(["bun", "worker.ts"])'].join("\n"), {
    ...options,
    integrationFiles: new Set([file]),
  })
  expect(violations).toEqual([])
})

test("TISO004 still reports when the file is absent from the derived set", () => {
  // A file that the script no longer runs must fall back to unit, so the
  // derivation cannot exempt a test that stopped being integration.
  const violations = scanSource(
    "packages/ellamaka-cordis/test/dsh-web.test.ts",
    ['Bun.spawn(["bun", "worker.ts"])'].join("\n"),
    { ...options, integrationFiles: new Set() },
  )
  expect(violations.map((violation) => violation.rule)).toEqual(["TISO004"])
})

test("TISO005 reports only, skip and todo", () => {
  expect(rulesOf("packages/ellamaka-app/src/example.test.ts", ['test.only("works", () => {})'].join("\n"))).toEqual([
    "TISO005",
  ])
  expect(rulesOf("packages/ellamaka-app/src/example.test.ts", ['test.skip("later", () => {})'].join("\n"))).toEqual([
    "TISO005",
  ])
  expect(rulesOf("packages/ellamaka-app/src/example.test.ts", ['test.todo("later")'].join("\n"))).toEqual(["TISO005"])
})

test("TISO005 ignores a product method that happens to be called skip or todo", () => {
  expect(rulesOf("packages/ellamaka-app/src/example.test.ts", ["controller.skip()"].join("\n"))).toEqual([])
  expect(rulesOf("packages/ellamaka-app/src/example.test.ts", ['sdk.session.todo({ title: "x" })'].join("\n"))).toEqual(
    [],
  )
})

test("TISO008 reports in-process concurrent test controls", () => {
  expect(rulesOf("packages/opencode/test/example.test.ts", 'test.concurrent("race", () => {})')).toEqual(["TISO008"])
  expect(rulesOf("packages/opencode/test/example.test.ts", 'describe.concurrent("race", () => {})')).toEqual([
    "TISO008",
  ])
})

test("TISO008 follows bun:test aliases and namespace imports", () => {
  expect(
    rulesOf(
      "packages/opencode/test/example.test.ts",
      ['import { test as bunTest } from "bun:test"', 'bunTest.concurrent("race", () => {})'].join("\n"),
    ),
  ).toEqual(["TISO008"])

  expect(
    rulesOf(
      "packages/opencode/test/example.test.ts",
      ['import * as bt from "bun:test"', 'bt.describe.concurrent("race", () => {})'].join("\n"),
    ),
  ).toEqual(["TISO008"])
})

test("TISO008 reports chained concurrent controls", () => {
  expect(rulesOf("packages/opencode/test/example.test.ts", 'test.concurrent.each([[1]])("race", () => {})')).toEqual([
    "TISO008",
  ])
})

test("TISO008 ignores a local object that only shares a test-control name", () => {
  expect(
    rulesOf(
      "packages/opencode/test/example.test.ts",
      ["const test = { concurrent: (name: string) => name }", 'test.concurrent("product operation")'].join("\n"),
    ),
  ).toEqual([])
})

test("TISO008 keeps canonical controls outside a nested shadow", () => {
  const violations = scan(
    "packages/opencode/test/example.test.ts",
    [
      "function helper() { const test = { concurrent: () => {} }; test.concurrent() }",
      'test.concurrent("real test", () => {})',
    ].join("\n"),
  )
  expect(violations.filter((violation) => violation.rule === "TISO008")).toHaveLength(1)
  expect(violations.find((violation) => violation.rule === "TISO008")?.line).toBe(2)
})

test("TISO008 ignores a nested shadow of a bun:test alias", () => {
  expect(
    rulesOf(
      "packages/opencode/test/example.test.ts",
      [
        'import { test as bunTest } from "bun:test"',
        "function helper() { const bunTest = { concurrent: () => {} }; bunTest.concurrent() }",
      ].join("\n"),
    ),
  ).toEqual([])
})

test("TISO008 ignores explicit concurrency created inside one ordinary test", () => {
  expect(
    rulesOf(
      "packages/opencode/test/example.test.ts",
      'test("race", async () => { await Promise.all([runOne(), runTwo()]) })',
    ),
  ).not.toContain("TISO008")
})

test("TISO008 leaves documented owner-aware package concurrency helpers to their fixture contract", () => {
  expect(
    rulesOf(
      "packages/opencode/test/example.test.ts",
      ['import { cliIt } from "./lib/cli-process"', 'cliIt.concurrent("isolated cli process", () => runCli())'].join(
        "\n",
      ),
    ),
  ).not.toContain("TISO008")
})

test("TISO003 baseline key ignores spacing, line wrapping, comments, and trailing commas", () => {
  const file = "packages/ellamaka-cordis/src/runtime/home-guard.test.ts"
  const variants = [
    "await Bun.sleep(100)",
    "await Bun.sleep( 100 )",
    "await Bun.sleep(\n  100,\n)",
    "await Bun.sleep(/* pause */ 100)",
    "await Bun.sleep(\n  /* pause */\n  100, // trailing comment\n)",
  ]
  const keys = variants.map((source) => keysOf(file, source))
  for (const key of keys) expect(key).toEqual(keys[0])
  expect(keys[0]).toHaveLength(1)
  expect(keys[0]?.[0]).toBe("TISO003|" + file + "|Bun.sleep(100)")
})

test("TISO004 baseline key ignores indentation, wrapping, and trailing commas on a long call", () => {
  const file = "packages/ellamaka-cordis/src/runtime/lock.test.ts"
  const flat = 'Bun.spawn(["bun", "run", helper], { stdout: "pipe", stderr: "pipe", stdin: "pipe" })'
  const wrapped = [
    "Bun.spawn(",
    '  ["bun", "run", helper],',
    "  {",
    '    stdout: "pipe",',
    '    stderr: "pipe",',
    '    stdin: "pipe",',
    "  },",
    ")",
  ].join("\n")
  const commented = [
    "Bun.spawn( // launch the helper",
    '  ["bun", "run", helper],',
    "  /* options */",
    '  { stdout: "pipe", stderr: "pipe", stdin: "pipe" },',
    ")",
  ].join("\n")
  const keys = [flat, wrapped, commented].map((source) => keysOf(file, source))
  for (const key of keys) expect(key).toEqual(keys[0])
  expect(keys[0]).toHaveLength(1)
})

test("TISO005 baseline key ignores wrapping and trailing commas", () => {
  const file = "packages/opencode/test/file/fsmonitor.test.ts"
  const flat = 'test.skip("read does not start fsmonitor", () => {})'
  const wrapped = ["test.skip(", '  "read does not start fsmonitor",', "  () => {},", ")"].join("\n")
  const keys = [flat, wrapped].map((source) => keysOf(file, source))
  for (const key of keys) expect(key).toEqual(keys[0])
  expect(keys[0]).toHaveLength(1)
})

test("TISO008 baseline key ignores wrapping and trailing commas", () => {
  const file = "packages/opencode/test/example.test.ts"
  const flat = 'test.concurrent("race", () => {})'
  const wrapped = ["test.concurrent(", '  "race",', "  () => {},", ")"].join("\n")
  const keys = [flat, wrapped].map((source) => keysOf(file, source))
  for (const key of keys) expect(key).toEqual(keys[0])
  expect(keys[0]).toHaveLength(1)
})

test("baseline key keeps string-literal interiors exact so distinct values stay distinct", () => {
  const file = "packages/ellamaka-cordis/test/dsh-virtual-webserver.test.ts"
  const doubleSpace = keysOf(file, 'await fetch("https://a.test/x  y")')
  const singleSpace = keysOf(file, 'await fetch("https://a.test/x y")')
  expect(doubleSpace[0]).not.toBe(singleSpace[0])
  // A formatting-only change around the literal is still one key.
  expect(keysOf(file, 'await fetch( "https://a.test/x  y" )')).toEqual(doubleSpace)
})

test("baseline key keeps template-literal interiors exact including interpolations", () => {
  const file = "packages/ellamaka-desktop/src/main/dsh-proxy.test.ts"
  const spaced = keysOf(file, "await fetch(`http://127.0.0.1:${port}/a  b`)")
  const singleSpaced = keysOf(file, "await fetch(`http://127.0.0.1:${port}/a b`)")
  expect(spaced[0]).not.toBe(singleSpaced[0])
  // Whitespace inside the substitution expression is formatting-only.
  expect(keysOf(file, "await fetch( `http://127.0.0.1:${ port }/a  b` )")).toEqual(spaced)
  // Multiple substitutions keep every middle/tail interior verbatim.
  const multi = keysOf(file, "await fetch(`http://127.0.0.1:${port}/a  b ${tail} c  d`)")
  const multiSpaced = keysOf(file, "await fetch( `http://127.0.0.1:${ port }/a  b ${tail} c  d` )")
  expect(multi).toEqual(multiSpaced)
  expect(multi[0]).not.toBe(keysOf(file, "await fetch(`http://127.0.0.1:${port}/a b ${tail} c  d`)")[0])
})

test("a second identical formatting-only variant still counts as a separate violation", () => {
  // Normalization must not collapse two real occurrences into one: the baseline
  // records a count per key, so a duplicate call has to raise the count and fail
  // the gate even though both variants normalize to the same detail.
  const file = "packages/ellamaka-cordis/src/runtime/home-guard.test.ts"
  const violations = scan(
    file,
    ["await Bun.sleep(100)", "await Bun.sleep( 100 )", "await Bun.sleep(\n  100,\n)"].join("\n"),
  )
  expect(violations).toHaveLength(3)
  expect(new Set(violations.map(violationKey)).size).toBe(1)
})

test("baseline key keeps regular-expression interiors exact", () => {
  // A regex literal reaches a rule's detail through a call argument; setInterval
  // is a fixed-wait call, so the argument's interior is preserved in the key.
  const file = "packages/ellamaka-app/src/example.test.ts"
  const doubleSpace = keysOf(file, "setInterval(() => /a  b/.test(value), 50)")
  const singleSpace = keysOf(file, "setInterval(() => /a b/.test(value), 50)")
  expect(doubleSpace).toHaveLength(1)
  expect(singleSpace).toHaveLength(1)
  expect(doubleSpace[0]).not.toBe(singleSpace[0])
  // Formatting around the regex is not part of its interior.
  expect(keysOf(file, "setInterval( () => /a  b/.test( value ), 50 )")).toEqual(doubleSpace)
})

test("TISO006 reports a write to a shared global path", () => {
  expect(
    rulesOf(
      "packages/ellamaka-app/src/example.test.ts",
      ['await fs.writeFile(Global.Path.config + "/settings.jsonc", "{}")'].join("\n"),
    ),
  ).toEqual(["TISO006"])

  expect(
    rulesOf(
      "packages/ellamaka-app/src/example.test.ts",
      ['await Bun.write(path.join(Global.Path.data, "state.json"), "{}")'].join("\n"),
    ),
  ).toEqual(["TISO006"])
})

test("files that are not tests are never scanned", () => {
  const violations = scan(
    "packages/ellamaka-app/src/example.ts",
    ['void mock.module("@wopal/ui/context", () => ({}))'].join("\n"),
  )
  expect(violations).toEqual([])
})

test("the violation key identifies one violation precisely", () => {
  const first = scan(
    "packages/ellamaka-app/src/example.test.ts",
    ['void mock.module("@wopal/ui/context", () => ({}))'].join("\n"),
  )[0]
  const second = scan(
    "packages/ellamaka-app/src/example.test.ts",
    ['void mock.module("@wopal/ui/toast", () => ({}))'].join("\n"),
  )[0]
  expect(violationKey(first)).not.toBe(violationKey(second))
})

// ---------------------------------------------------------------------------
// TISO010 — reading repository product source into a text-matching assertion
// ---------------------------------------------------------------------------

test("TISO011 reports a mkdtemp directory the file never removes", () => {
  const sync = scan(
    "packages/ellamaka-app/src/example.test.ts",
    ['import { mkdtempSync } from "node:fs"', 'const root = mkdtempSync("/tmp/x-")'].join("\n"),
  ).filter((violation) => violation.rule === "TISO011")
  expect(sync).toHaveLength(1)
  expect(sync[0]?.detail).toBe("mkdtempSync(...)")

  const async = scan(
    "packages/ellamaka-app/src/example.test.ts",
    ['import { mkdtemp } from "node:fs/promises"', "await mkdtemp('/tmp/x-')"].join("\n"),
  ).filter((violation) => violation.rule === "TISO011")
  expect(async).toHaveLength(1)
  expect(async[0]?.detail).toBe("mkdtemp(...)")
})

test("TISO011 accepts a mkdtemp directory the file removes", () => {
  const violations = scan(
    "packages/ellamaka-app/src/example.test.ts",
    [
      'import { mkdtempSync, rmSync } from "node:fs"',
      'const root = mkdtempSync("/tmp/x-")',
      "rmSync(root, { recursive: true, force: true })",
    ].join("\n"),
  )
  expect(violations.filter((violation) => violation.rule === "TISO011")).toEqual([])
})

test("TISO011 reports fs.mkdtempSync without a capture (member-callee form)", () => {
  const violations = scan(
    "packages/ellamaka-app/src/example.test.ts",
    ['import * as fs from "node:fs"', 'const root = fs.mkdtempSync("/tmp/x-")'].join("\n"),
  ).filter((violation) => violation.rule === "TISO011")
  expect(violations).toHaveLength(1)
  expect(violations[0]?.detail).toBe("mkdtempSync(...)")
})

test("TISO010 reports Bun.file(new URL(...)) feeding a toContain assertion", () => {
  const violations = scan(
    "packages/ellamaka-app/src/example.test.ts",
    [
      'const source = await Bun.file(new URL("./thing.tsx", import.meta.url)).text()',
      'expect(source).toContain("data-testid")',
    ].join("\n"),
  )
  expect(violations.filter((violation) => violation.rule === "TISO010")).toEqual([
    expect.objectContaining({
      file: "packages/ellamaka-app/src/example.test.ts",
      detail: "packages/ellamaka-app/src/thing.tsx",
    }),
  ])
})

test("TISO010 reports Bun.file(path.join(...)) feeding a toMatch assertion", () => {
  const violations = scan(
    "packages/ellamaka-app/src/example.test.ts",
    [
      'import { join } from "node:path"',
      'const source = await Bun.file(join(import.meta.dir, "thing.ts")).text()',
      "expect(source).toMatch(/export function/)",
    ].join("\n"),
  )
  expect(violations.filter((violation) => violation.rule === "TISO010")).toEqual([
    expect.objectContaining({ detail: "packages/ellamaka-app/src/thing.ts" }),
  ])
})

test("TISO010 reports readFileSync and readFile with the same path shapes", () => {
  const sync = scan(
    "packages/ellamaka-app/src/example.test.ts",
    [
      'import { readFileSync } from "node:fs"',
      'const source = readFileSync(new URL("./thing.ts", import.meta.url), "utf8")',
      'source.includes("export")',
    ].join("\n"),
  )
  expect(sync.filter((violation) => violation.rule === "TISO010")).toHaveLength(1)

  const promise = scan(
    "packages/ellamaka-app/src/example.test.ts",
    [
      'import { readFile } from "node:fs/promises"',
      'import path from "node:path"',
      'const source = await readFile(path.join(import.meta.dir, "thing.ts"), "utf8")',
      "void source.matchAll(/export/g)",
    ].join("\n"),
  )
  expect(promise.filter((violation) => violation.rule === "TISO010")).toHaveLength(1)
})

test("TISO010 follows a single-layer wrapper that forwards a static path", () => {
  const wrapper = scan(
    "packages/ellamaka-app/src/example.test.ts",
    [
      'import { readFileSync } from "node:fs"',
      'import { join } from "node:path"',
      "function readSource(relative: string) {",
      '  return readFileSync(join(import.meta.dir, relative), "utf8")',
      "}",
      'const source = readSource("thing.ts")',
      'expect(source).toContain("export")',
    ].join("\n"),
  )
  expect(wrapper.filter((violation) => violation.rule === "TISO010")).toEqual([
    expect.objectContaining({ detail: "packages/ellamaka-app/src/thing.ts" }),
  ])

  const urlWrapper = scan(
    "packages/ellamaka-app/src/example.test.ts",
    [
      'const root = new URL("../../../", import.meta.url)',
      "async function source(path: string) {",
      "  return Bun.file(new URL(path, root)).text()",
      "}",
      'const workflow = await source("scripts/deploy.sh")',
      'expect(workflow).toContain("set -e")',
    ].join("\n"),
  )
  expect(urlWrapper.filter((violation) => violation.rule === "TISO010")).toEqual([
    expect.objectContaining({ detail: "scripts/deploy.sh" }),
  ])
})

test("TISO010 reports every text-matching sink on a source read", () => {
  const sinks = [
    'expect(source).toContain("x")',
    "expect(source).toMatch(/x/)",
    'source.indexOf("x")',
    'source.includes("x")',
    "source.match(/x/)",
    "source.matchAll(/x/g)",
    "void /x/.test(source)",
  ]
  for (const sink of sinks) {
    const violations = scan(
      "packages/ellamaka-app/src/example.test.ts",
      ['const source = await Bun.file(new URL("./thing.ts", import.meta.url)).text()', sink].join("\n"),
    )
    expect(
      violations.filter((violation) => violation.rule === "TISO010"),
      sink,
    ).toHaveLength(1)
  }
})

test("TISO010 ignores a script that is only handed to Function or a VM", () => {
  const executed = scan(
    "packages/ellamaka-app/src/example.test.ts",
    [
      'const src = await Bun.file(new URL("./theme.js", import.meta.url)).text()',
      "const run = () => Function(src)()",
      "run()",
    ].join("\n"),
  )
  expect(executed.filter((violation) => violation.rule === "TISO010")).toEqual([])

  const vm = scan(
    "packages/ellamaka-app/src/example.test.ts",
    [
      'import vm from "node:vm"',
      'const src = await Bun.file(new URL("./theme.js", import.meta.url)).text()',
      "vm.runInNewContext(src)",
    ].join("\n"),
  )
  expect(vm.filter((violation) => violation.rule === "TISO010")).toEqual([])
})

test("TISO010 ignores source handed to an AST analyzer without text matching", () => {
  const violations = scan(
    "packages/ellamaka-app/src/example.test.ts",
    [
      'import { readFileSync } from "node:fs"',
      "function scanSource(name: string, text: string) {",
      '  return { name, lines: text.split("\\n").length }',
      "}",
      'const result = scanSource("thing.ts", readFileSync(new URL("./thing.ts", import.meta.url), "utf8"))',
      "void result",
    ].join("\n"),
  )
  expect(violations.filter((violation) => violation.rule === "TISO010")).toEqual([])
})

test("TISO010 ignores an unresolvable dynamic read path", () => {
  const violations = scan(
    "packages/ellamaka-app/src/example.test.ts",
    [
      'import { readFileSync } from "node:fs"',
      "const target = makeTempPath()",
      'const source = readFileSync(target, "utf8")',
      'expect(source).toContain("x")',
    ].join("\n"),
  )
  expect(violations.filter((violation) => violation.rule === "TISO010")).toEqual([])
})

test("TISO010 ignores non-source contract files but flags source extensions", () => {
  const contract = scan(
    "packages/ellamaka-app/src/example.test.ts",
    [
      'const yml = await Bun.file(new URL("./ci.yml", import.meta.url)).text()',
      'expect(yml).toContain("runs-on")',
      'const json = await Bun.file(new URL("./manifest.json", import.meta.url)).text()',
      'expect(json).toContain("name")',
      'const md = await Bun.file(new URL("./README.md", import.meta.url)).text()',
      'expect(md).toContain("title")',
    ].join("\n"),
  )
  expect(contract.filter((violation) => violation.rule === "TISO010")).toEqual([])

  const source = scan(
    "packages/ellamaka-app/src/example.test.ts",
    [
      'const sh = await Bun.file(new URL("./deploy.sh", import.meta.url)).text()',
      'expect(sh).toContain("set -e")',
      'const css = await Bun.file(new URL("./index.css", import.meta.url)).text()',
      'expect(css).toContain("--background")',
    ].join("\n"),
  )
  expect(source.filter((violation) => violation.rule === "TISO010")).toHaveLength(2)
})

test("TISO010 ignores fixtures, test files, and value equality assertions", () => {
  const violations = scan(
    "packages/ellamaka-app/src/example.test.ts",
    [
      'const fixture = await Bun.file(new URL("../fixtures/data.js", import.meta.url)).text()',
      'expect(fixture).toContain("x")',
      'const other = await Bun.file(new URL("./other.test.ts", import.meta.url)).text()',
      'expect(other).toContain("x")',
      'expect(readFileSync(new URL("./thing.ts", import.meta.url), "utf8")).toBe("x")',
    ].join("\n"),
  )
  expect(violations.filter((violation) => violation.rule === "TISO010")).toEqual([])
})

test("TISO010 catches inline new RegExp().test, let reassignment, static string paths, helper-forwarded literals, and separate scopes", () => {
  const tracked = new Set([
    "packages/ellamaka-app/src/app.tsx",
    "packages/ellamaka-app/src/a.tsx",
    "packages/ellamaka-app/src/b.tsx",
  ])
  const scanTracked = (source: string) =>
    scanSource("packages/ellamaka-app/src/example.test.ts", source, { root: "/repo", trackedFiles: tracked }).filter(
      (violation) => violation.rule === "TISO010",
    )

  // Inline new RegExp(...).test(src) and RegExp(...).test(src)
  expect(
    scanTracked(
      [
        'const src = await Bun.file(new URL("./app.tsx", import.meta.url)).text()',
        'expect(new RegExp("something").test(src)).toBe(true)',
      ].join("\n"),
    ).map((v) => v.detail),
  ).toEqual(["packages/ellamaka-app/src/app.tsx"])

  // Variable declared first, then assigned later
  expect(
    scanTracked(
      [
        "let src: string",
        'test("a", async () => {',
        '  src = await Bun.file(new URL("./app.tsx", import.meta.url)).text()',
        '  expect(src).toContain("x")',
        "})",
      ].join("\n"),
    ).map((v) => v.detail),
  ).toEqual(["packages/ellamaka-app/src/app.tsx"])

  // Static literal path directly and through a single-layer helper
  expect(
    scanTracked(
      [
        'import { readFileSync } from "node:fs"',
        'const src = readFileSync("packages/ellamaka-app/src/app.tsx", "utf8")',
        'expect(src).toContain("x")',
      ].join("\n"),
    ).map((v) => v.detail),
  ).toEqual(["packages/ellamaka-app/src/app.tsx"])

  expect(
    scanTracked(
      [
        'import { readFileSync } from "node:fs"',
        'function readText(p: string) { return readFileSync(p, "utf8") }',
        'const src = readText("packages/ellamaka-app/src/app.tsx")',
        'expect(src).toContain("x")',
      ].join("\n"),
    ).map((v) => v.detail),
  ).toEqual(["packages/ellamaka-app/src/app.tsx"])

  // Same variable name in sibling scopes keeps distinct resolved targets
  expect(
    scanTracked(
      [
        'test("a", async () => {',
        '  const src = await Bun.file(new URL("./a.tsx", import.meta.url)).text()',
        '  expect(src).toContain("a")',
        "})",
        'test("b", async () => {',
        '  const src = await Bun.file(new URL("./b.tsx", import.meta.url)).text()',
        '  expect(src).toContain("b")',
        "})",
      ].join("\n"),
    ).map((v) => v.detail),
  ).toEqual(["packages/ellamaka-app/src/a.tsx", "packages/ellamaka-app/src/b.tsx"])

  // Non-tracked / non-existent product path is not reported when trackedFiles is provided
  expect(
    scanTracked(
      [
        'const src = await Bun.file(new URL("./does-not-exist.tsx", import.meta.url)).text()',
        'expect(src).toContain("x")',
      ].join("\n"),
    ),
  ).toEqual([])
})

test("TISO010 scopes path variables per lexical block and resolves package-cwd static relative paths", () => {
  const tracked = new Set([
    "packages/ellamaka-app/package.json",
    "packages/ellamaka-app/src/app.tsx",
    "packages/ellamaka-app/src/data.json",
  ])
  const scanTracked = (file: string, source: string) =>
    scanSource(file, source, { root: "/repo", trackedFiles: tracked }).filter(
      (violation) => violation.rule === "TISO010",
    )

  // Reusing `const p` across sibling test blocks must not bleed `./data.json` into the `./app.tsx` test
  expect(
    scanTracked(
      "packages/ellamaka-app/src/example.test.ts",
      [
        'test("a", async () => {',
        '  const p = "./data.json"',
        "  const src = await Bun.file(new URL(p, import.meta.url)).text()",
        '  expect(src).toContain("x")',
        "})",
        'test("b", async () => {',
        '  const p = "./app.tsx"',
        "  const src = await Bun.file(new URL(p, import.meta.url)).text()",
        '  expect(src).toContain("y")',
        "})",
      ].join("\n"),
    ).map((v) => v.detail),
  ).toEqual(["packages/ellamaka-app/src/app.tsx"])

  // Static package-cwd relative path such as readFileSync("./src/app.tsx", "utf8")
  expect(
    scanTracked(
      "packages/ellamaka-app/src/components/example.test.ts",
      [
        'import { readFileSync } from "node:fs"',
        'const src = readFileSync("./src/app.tsx", "utf8")',
        'expect(src).toContain("x")',
      ].join("\n"),
    ).map((v) => v.detail),
  ).toEqual(["packages/ellamaka-app/src/app.tsx"])

  // Package-cwd static JSON read remains allowed
  expect(
    scanTracked(
      "packages/ellamaka-app/src/components/example.test.ts",
      [
        'import { readFileSync } from "node:fs"',
        'const data = readFileSync("./src/data.json", "utf8")',
        'expect(data).toContain("x")',
      ].join("\n"),
    ),
  ).toEqual([])

  // A test directly under src/ resolves the package-cwd form, not testDir/src
  expect(
    scanTracked(
      "packages/ellamaka-app/src/example.test.ts",
      [
        'import { readFileSync } from "node:fs"',
        'const src = readFileSync("./src/app.tsx", "utf8")',
        'expect(src).toContain("x")',
      ].join("\n"),
    ).map((v) => v.detail),
  ).toEqual(["packages/ellamaka-app/src/app.tsx"])
})

const VALID_PRELOAD_SOURCE = [
  'import os from "os"',
  'import path from "path"',
  'import fs from "fs/promises"',
  'import { afterAll } from "bun:test"',
  'const dir = path.join(os.tmpdir(), "pkg-test-home-" + process.pid)',
  "await fs.mkdir(dir, { recursive: true })",
  'process.env["WOPAL_HOME"] = dir',
  "afterAll(async () => { await fs.rm(dir, { recursive: true, force: true }) })",
].join("\n")

test("TISO009 reports direct Global, Global.Path, and Home-bound layer (including direct/destructured defaultLayer imports) in a package without Home preload", () => {
  const result = scanRepository({
    files: new Map([
      ["packages/alpha/package.json", JSON.stringify({ name: "@wopal/alpha", scripts: { test: "bun test" } })],
      [
        "packages/alpha/test/direct.test.ts",
        [
          'import { Global } from "@wopal/ellamaka-core/global"',
          'import { AccountV2, defaultLayer as accountLayer } from "@wopal/ellamaka-core/account"',
          'import { Config } from "@wopal/ellamaka-core/config"',
          "const home = Global.Path.wopalHome",
          "void AccountV2.defaultLayer",
          "void accountLayer",
          "const { defaultLayer: cfgLayer } = Config",
          "void [home, cfgLayer]",
        ].join("\n"),
      ],
    ]),
  })
  const tiso009 = result.violations.filter((v) => v.rule === "TISO009")
  expect(tiso009.map((v) => v.detail)).toEqual([
    expect.stringContaining("Global.Path.wopalHome"),
    expect.stringContaining("AccountV2.defaultLayer"),
    expect.stringContaining("account.defaultLayer"),
    expect.stringContaining("Config.defaultLayer"),
  ])
})

test("TISO009 follows reachable test helpers across test/, src/, script/, e2e, .spec.ts, and nested fixture packages", () => {
  const result = scanRepository({
    files: new Map([
      ["packages/nested/subpkg/package.json", JSON.stringify({ name: "@wopal/subpkg", scripts: { test: "bun test" } })],
      [
        "packages/nested/subpkg/src/feature.spec.ts",
        'import { makeTestLayer } from "../script/helper"\nimport { makeLayer } from "./setup"\nmakeTestLayer()\nmakeLayer()',
      ],
      ["packages/nested/subpkg/src/setup.ts", 'export { makeLayer } from "./assembly"'],
      [
        "packages/nested/subpkg/src/assembly.ts",
        'import { AccountV2 } from "@wopal/ellamaka-core/account"\nexport const makeLayer = () => AccountV2.defaultLayer',
      ],
      [
        "packages/nested/subpkg/script/helper.ts",
        'import { Config } from "@wopal/ellamaka-core/config"\nexport const makeTestLayer = () => Config.defaultLayer',
      ],
      [
        "packages/nested/subpkg/e2e/smoke.test.ts",
        'import { Global } from "@wopal/ellamaka-core/global"\nvoid Global.ensure()',
      ],
      // Parent package has a valid preload, but nested child under test/fixtures/child has its own package.json without preload
      ["packages/isolated/package.json", JSON.stringify({ name: "@wopal/isolated", scripts: { test: "bun test" } })],
      ["packages/isolated/bunfig.toml", '[test]\npreload = ["./test/preload.ts"]\n'],
      ["packages/isolated/test/preload.ts", VALID_PRELOAD_SOURCE],
      [
        "packages/isolated/test/fixtures/child/package.json",
        JSON.stringify({ name: "@wopal/fixture-child", scripts: { test: "bun test" } }),
      ],
      [
        "packages/isolated/test/fixtures/child/test/child.test.ts",
        'import { AccountV2 } from "@wopal/ellamaka-core/account"\nvoid AccountV2.defaultLayer',
      ],
    ]),
  })
  const tiso009 = result.violations.filter((v) => v.rule === "TISO009")
  expect(tiso009.map((v) => ({ file: v.file, detail: v.detail }))).toEqual([
    {
      file: "packages/isolated/test/fixtures/child/test/child.test.ts",
      detail: expect.stringContaining(
        "@wopal/fixture-child (packages/isolated/test/fixtures/child): AccountV2.defaultLayer",
      ),
    },
    {
      file: "packages/nested/subpkg/e2e/smoke.test.ts",
      detail: expect.stringContaining("@wopal/subpkg (packages/nested/subpkg): Global.ensure"),
    },
    {
      file: "packages/nested/subpkg/script/helper.ts",
      detail: expect.stringContaining("@wopal/subpkg (packages/nested/subpkg): Config.defaultLayer"),
    },
    {
      file: "packages/nested/subpkg/src/assembly.ts",
      detail: expect.stringContaining("@wopal/subpkg (packages/nested/subpkg): AccountV2.defaultLayer"),
    },
  ])
})

test("TISO009 does not false-positive on non-Home defaultLayer such as AppFileSystem.defaultLayer or EventV2.defaultLayer", () => {
  const result = scanRepository({
    files: new Map([
      ["packages/pure/package.json", JSON.stringify({ name: "@wopal/pure", scripts: { test: "bun test" } })],
      [
        "packages/pure/test/pure.test.ts",
        [
          'import { AppFileSystem } from "@wopal/ellamaka-core/filesystem"',
          'import { EventV2 } from "@wopal/ellamaka-core/event"',
          'import { Policy } from "@wopal/ellamaka-core/policy"',
          "const layer = [AppFileSystem.defaultLayer, EventV2.defaultLayer, Policy.defaultLayer]",
          "void layer",
        ].join("\n"),
      ],
    ]),
  })
  expect(result.violations.filter((v) => v.rule === "TISO009")).toEqual([])
})

test("TISO009 accepts a package with a valid Home preload and rejects invalid preload variants", () => {
  // Valid preload passes
  const validRepo = scanRepository({
    files: new Map([
      ["packages/isolated/package.json", JSON.stringify({ name: "@wopal/isolated", scripts: { test: "bun test" } })],
      ["packages/isolated/bunfig.toml", '[test]\npreload = ["./test/preload.ts"]\n'],
      ["packages/isolated/test/preload.ts", VALID_PRELOAD_SOURCE],
      [
        "packages/isolated/test/account.test.ts",
        'import { AccountV2 } from "@wopal/ellamaka-core/account"\nvoid AccountV2.defaultLayer',
      ],
    ]),
  })
  expect(validRepo.violations.filter((v) => v.rule === "TISO009")).toEqual([])

  // 1. Self-assignment: process.env.WOPAL_HOME = process.env.WOPAL_HOME ?? ...
  expect(
    validateHomePreloadSource(
      "test/preload.ts",
      [
        'import os from "os"',
        'import path from "path"',
        'import { afterAll } from "bun:test"',
        'process.env.WOPAL_HOME = process.env.WOPAL_HOME || path.join(os.tmpdir(), "x")',
        "afterAll(() => {})",
      ].join("\n"),
    ).valid,
  ).toBe(false)

  // 2. Fixed literal path or real homedir
  expect(
    validateHomePreloadSource(
      "test/preload.ts",
      [
        'import { afterAll } from "bun:test"',
        'process.env.WOPAL_HOME = "/tmp/fixed-shared-home"',
        "afterAll(() => {})",
      ].join("\n"),
    ).valid,
  ).toBe(false)
  expect(
    validateHomePreloadSource(
      "test/preload.ts",
      [
        'import os from "os"',
        'import path from "path"',
        'import { afterAll } from "bun:test"',
        'process.env.WOPAL_HOME = path.join(os.homedir(), ".wopal")',
        "afterAll(() => {})",
      ].join("\n"),
    ).valid,
  ).toBe(false)

  // 3. Evaluated after Global import (both before-statement and hoisted static import after assignment)
  expect(
    validateHomePreloadSource(
      "test/preload.ts",
      [
        'import os from "os"',
        'import path from "path"',
        'import fs from "fs/promises"',
        'import { afterAll } from "bun:test"',
        'import { Global } from "@wopal/ellamaka-core/global"',
        'const dir = path.join(os.tmpdir(), "late-" + process.pid)',
        "process.env.WOPAL_HOME = dir",
        "void Global.Path.wopalHome",
        "afterAll(async () => { await fs.rm(dir, { recursive: true, force: true }) })",
      ].join("\n"),
    ).valid,
  ).toBe(false)
  expect(
    validateHomePreloadSource(
      "test/preload.ts",
      [
        'import os from "os"',
        'import path from "path"',
        'import fs from "fs/promises"',
        'import { afterAll } from "bun:test"',
        'const dir = path.join(os.tmpdir(), "hoisted-" + process.pid)',
        "process.env.WOPAL_HOME = dir",
        'import { Global } from "@wopal/ellamaka-core/global"',
        "void Global.Path.wopalHome",
        "afterAll(async () => { await fs.rm(dir, { recursive: true, force: true }) })",
      ].join("\n"),
    ).valid,
  ).toBe(false)

  // 3b. Shared non-unique tmpdir or empty afterAll without rm/rmSync
  expect(
    validateHomePreloadSource(
      "test/preload.ts",
      [
        'import os from "os"',
        'import path from "path"',
        'import fs from "fs/promises"',
        'import { afterAll } from "bun:test"',
        'const dir = path.join(os.tmpdir(), "shared-fixed-name")',
        "process.env.WOPAL_HOME = dir",
        "afterAll(async () => { await fs.rm(dir, { recursive: true, force: true }) })",
      ].join("\n"),
    ).valid,
  ).toBe(false)
  expect(
    validateHomePreloadSource(
      "test/preload.ts",
      [
        'import os from "os"',
        'import path from "path"',
        'import { afterAll } from "bun:test"',
        'const dir = path.join(os.tmpdir(), "no-rm-" + process.pid)',
        "process.env.WOPAL_HOME = dir",
        "afterAll(() => {})",
      ].join("\n"),
    ).valid,
  ).toBe(false)

  // 4. Test script overrides preload with --config /dev/null, --config ./other.toml, bun --config /dev/null test, or another --preload
  for (const badScript of [
    "bun test --preload ./other-mock.ts",
    "bun test --config ./test/empty.toml",
    "bun --config /dev/null test",
  ]) {
    const overriddenRepo = scanRepository({
      files: new Map([
        [
          "packages/overridden/package.json",
          JSON.stringify({
            name: "@wopal/overridden",
            scripts: { test: badScript },
          }),
        ],
        ["packages/overridden/bunfig.toml", '[test]\npreload = ["./test/preload.ts"]\n'],
        ["packages/overridden/test/preload.ts", VALID_PRELOAD_SOURCE],
        [
          "packages/overridden/test/use-global.test.ts",
          'import { Global } from "@wopal/ellamaka-core/global"\nvoid Global.Path.data',
        ],
      ]),
    })
    expect(
      overriddenRepo.violations.filter((v) => v.rule === "TISO009"),
      badScript,
    ).toHaveLength(1)
  }
})

test("TISO009 resolves and validates a shared Home installer a preload delegates to", () => {
  const helperSource = [
    'import os from "os"',
    'import path from "path"',
    'import fs from "fs/promises"',
    'import { afterAll } from "bun:test"',
    "export async function installHomePreload(prefix) {",
    '  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix + process.pid + "-"))',
    '  process.env["WOPAL_HOME"] = dir',
    "  afterAll(async () => { await fs.rm(dir, { recursive: true, force: true }) })",
    "  return dir",
    "}",
  ].join("\n")
  const delegatingPreload = [
    'import { installHomePreload } from "./lib/home-preload"',
    'await installHomePreload("pkg-test-data-")',
  ].join("\n")

  const repo = scanRepository({
    files: new Map([
      [
        "packages/delegating/package.json",
        JSON.stringify({ name: "@wopal/delegating", scripts: { test: "bun test" } }),
      ],
      ["packages/delegating/bunfig.toml", '[test]\npreload = ["./test/preload.ts"]\n'],
      ["packages/delegating/test/preload.ts", delegatingPreload],
      ["packages/delegating/test/lib/home-preload.ts", helperSource],
      [
        "packages/delegating/test/use-global.test.ts",
        'import { Global } from "@wopal/ellamaka-core/global"\nvoid Global.Path.wopalHome',
      ],
    ]),
  })
  expect(repo.violations.filter((v) => v.rule === "TISO009")).toEqual([])

  // A direct call to the validator with a resolver must accept the same shape.
  const resolver = (fromFile: string, specifier: string) =>
    specifier === "./lib/home-preload"
      ? { path: "packages/delegating/test/lib/home-preload.ts", source: helperSource }
      : undefined
  expect(validateHomePreloadSource("packages/delegating/test/preload.ts", delegatingPreload, resolver).valid).toBe(true)
})

test("TISO009 rejects a delegated helper that is broken, missing, or trusts existing WOPAL_HOME", () => {
  const delegatingPreload = [
    'import { installHomePreload } from "./lib/home-preload"',
    'await installHomePreload("pkg-test-data-")',
  ].join("\n")

  const head = [
    'import os from "os"',
    'import path from "path"',
    'import fs from "fs/promises"',
    'import { afterAll } from "bun:test"',
  ]

  // 1. Tampered helper: fixed literal Home instead of a process-unique temp dir.
  const fixedLiteral = [
    ...head,
    "export async function installHomePreload(prefix) {",
    '  const dir = "/tmp/fixed-shared-home" + prefix',
    '  process.env["WOPAL_HOME"] = dir',
    "  afterAll(async () => { await fs.rm(dir, { recursive: true, force: true }) })",
    "}",
  ].join("\n")
  expect(
    validateHomePreloadSource("test/preload.ts", delegatingPreload, () => ({
      path: "test/lib/home-preload.ts",
      source: fixedLiteral,
    })).valid,
  ).toBe(false)

  // 2. Tampered helper: trusts the caller's existing WOPAL_HOME.
  const trustsExisting = [
    ...head,
    "export function installHomePreload() {",
    '  process.env["WOPAL_HOME"] = process.env.WOPAL_HOME || path.join(os.tmpdir(), "x" + process.pid)',
    "  afterAll(async () => { await fs.rm(process.env.WOPAL_HOME, { recursive: true, force: true }) })",
    "}",
  ].join("\n")
  expect(
    validateHomePreloadSource("test/preload.ts", delegatingPreload, () => ({
      path: "test/lib/home-preload.ts",
      source: trustsExisting,
    })).valid,
  ).toBe(false)

  // 3. Helper does not export the called function at all.
  const wrongExport = [
    ...head,
    "export function somethingElse() {}",
    "afterAll(async () => { await fs.rm(os.tmpdir(), { recursive: true, force: true }) })",
  ].join("\n")
  expect(
    validateHomePreloadSource("test/preload.ts", delegatingPreload, () => ({
      path: "test/lib/home-preload.ts",
      source: wrongExport,
    })).valid,
  ).toBe(false)

  // 4. Helper cannot be resolved: fail closed, never trust the call name.
  expect(validateHomePreloadSource("test/preload.ts", delegatingPreload, () => undefined).valid).toBe(false)

  // 5. No resolver at all: fail closed.
  expect(validateHomePreloadSource("test/preload.ts", delegatingPreload).valid).toBe(false)

  // 6. Unawaited async installer call: Global.Path can evaluate before WOPAL_HOME is assigned.
  const validAsyncHelper = [
    ...head,
    "export async function installHomePreload() {",
    '  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pkg-" + process.pid + "-"))',
    '  process.env["WOPAL_HOME"] = dir',
    "  afterAll(async () => { await fs.rm(dir, { recursive: true, force: true }) })",
    "}",
  ].join("\n")
  const resolveValid = () => ({ path: "test/lib/home-preload.ts", source: validAsyncHelper })
  expect(
    validateHomePreloadSource(
      "test/preload.ts",
      [
        'import { installHomePreload } from "./lib/home-preload"',
        "installHomePreload()",
        'await import("@wopal/ellamaka-core/global")',
      ].join("\n"),
      resolveValid,
    ).valid,
  ).toBe(false)

  // 7. Conditional call (e.g. if (false)): not guaranteed to execute.
  expect(
    validateHomePreloadSource(
      "test/preload.ts",
      [
        'import { installHomePreload } from "./lib/home-preload"',
        "if (false) { await installHomePreload() }",
        'await import("@wopal/ellamaka-core/global")',
      ].join("\n"),
      resolveValid,
    ).valid,
  ).toBe(false)

  // 8. Calling an unsafe function in a file that also exports a safe sibling must still fail.
  const mixedHelper = [
    validAsyncHelper,
    "export function unsafeInstall() {",
    '  process.env["WOPAL_HOME"] = "/Users/someone/.wopal"',
    "}",
  ].join("\n")
  expect(
    validateHomePreloadSource(
      "test/preload.ts",
      [
        'import { unsafeInstall } from "./lib/home-preload"',
        "unsafeInstall()",
        'await import("@wopal/ellamaka-core/global")',
      ].join("\n"),
      () => ({ path: "test/lib/home-preload.ts", source: mixedHelper }),
    ).valid,
  ).toBe(false)

  // 9. Shared installer dynamically imports Global BEFORE assigning WOPAL_HOME.
  const earlyImportHelper = [
    ...head,
    "export async function installHomePreload() {",
    '  await import("@wopal/ellamaka-core/global")',
    '  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pkg-" + process.pid + "-"))',
    "  afterAll(async () => { await fs.rm(dir, { recursive: true, force: true }) })",
    '  process.env["WOPAL_HOME"] = dir',
    "}",
  ].join("\n")
  expect(
    validateHomePreloadSource("test/preload.ts", delegatingPreload, () => ({
      path: "test/lib/home-preload.ts",
      source: earlyImportHelper,
    })).valid,
  ).toBe(false)

  // 10. Shared helper dynamically imports Global at module top level.
  const topLevelDynamicImportHelper = [
    ...head,
    'await import("@wopal/ellamaka-core/global")',
    "export async function installHomePreload() {",
    '  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pkg-" + process.pid + "-"))',
    '  process.env["WOPAL_HOME"] = dir',
    "  afterAll(async () => { await fs.rm(dir, { recursive: true, force: true }) })",
    "}",
  ].join("\n")
  expect(
    validateHomePreloadSource("test/preload.ts", delegatingPreload, () => ({
      path: "test/lib/home-preload.ts",
      source: topLevelDynamicImportHelper,
    })).valid,
  ).toBe(false)

  // 11. Shared installer dynamically imports Global AFTER assigning WOPAL_HOME (valid order).
  const lateImportHelper = [
    ...head,
    "export async function installHomePreload() {",
    '  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pkg-" + process.pid + "-"))',
    '  process.env["WOPAL_HOME"] = dir',
    '  await import("@wopal/ellamaka-core/global")',
    "  afterAll(async () => { await fs.rm(dir, { recursive: true, force: true }) })",
    "}",
  ].join("\n")
  expect(
    validateHomePreloadSource("test/preload.ts", delegatingPreload, () => ({
      path: "test/lib/home-preload.ts",
      source: lateImportHelper,
    })).valid,
  ).toBe(true)
})

test("full gate entry (runGateCheck) catches violations in test/fixture/ and temporary package structures without directory exemption", async () => {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "ellamaka-gate-entry-"))
  try {
    mkdirSync(path.join(tmpRoot, "packages", "sample", "test", "fixture"), { recursive: true })
    writeFileSync(path.join(tmpRoot, "package.json"), JSON.stringify({ name: "sample-root", private: true }))
    writeFileSync(
      path.join(tmpRoot, "packages", "sample", "package.json"),
      JSON.stringify({ name: "@wopal/sample", scripts: { test: "bun test" } }),
    )
    // Put a violation inside test/fixture/ to verify no directory-wide exemption exists
    writeFileSync(
      path.join(tmpRoot, "packages", "sample", "test", "fixture", " sneaky.test.ts"),
      ['import { Global } from "@wopal/ellamaka-core/global"', "void Global.Path.wopalHome"].join("\n"),
    )

    const report = await runGateCheck(tmpRoot)
    expect(report.freshViolations.map((v) => v.rule)).toContain("TISO009")
    expect(report.freshViolations[0]?.file).toBe("packages/sample/test/fixture/ sneaky.test.ts")
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test("repository scan excludes Desktop build output while retaining source directories named out", async () => {
  const repoRoot = path.resolve(import.meta.dir, "../../../..")
  const workspaceTmp = path.resolve(repoRoot, "../..", ".wopal-space/.tmp")
  const userTmp = path.join(os.homedir(), "tmp")
  const tempBase = existsSync(workspaceTmp) ? workspaceTmp : existsSync(userTmp) ? userTmp : os.tmpdir()
  const root = mkdtempSync(path.join(tempBase, "isolation-gate-"))
  try {
    const files = [
      "packages/ellamaka-desktop/out/main/generated.js",
      "packages/ellamaka-desktop/src/out/source.ts",
      "packages/another/out/source.ts",
    ]
    for (const file of files) {
      const target = path.join(root, file)
      mkdirSync(path.dirname(target), { recursive: true })
      writeFileSync(target, "export const value = true")
    }
    const scanned = await loadRepositoryFiles(root)
    expect(scanned.files.has(files[0])).toBe(false)
    expect(scanned.files.has(files[1])).toBe(true)
    expect(scanned.files.has(files[2])).toBe(true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
