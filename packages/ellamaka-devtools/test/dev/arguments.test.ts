import { expect, test } from "bun:test"
import { helpText, parseCommand } from "../../src/dev/arguments"

test("selects dev by default except for the global status and env list queries", () => {
  expect(parseCommand(["status"])).toEqual({ command: "status", name: undefined, json: false })
  expect(parseCommand(["status", "--json"])).toEqual({ command: "status", name: undefined, json: true })
  expect(parseCommand(["--env", "qa", "status"])).toEqual({ command: "status", name: "qa", json: false })
  expect(parseCommand(["--env", "qa", "status", "--json"])).toEqual({ command: "status", name: "qa", json: true })
  expect(parseCommand(["env", "list"])).toEqual({ command: "list" })
  expect(parseCommand(["stop"])).toEqual({ command: "stop", name: "dev", service: "all", cleanLogs: false })
  expect(parseCommand(["--env", "qa", "stop", "all", "--clean-logs"])).toEqual({
    command: "stop",
    name: "qa",
    service: "all",
    cleanLogs: true,
  })
})

test("parses worktree and explicitly allowed launch flags only", () => {
  expect(parseCommand(["--worktree", "some path", "web", "--debug", "--cdp-debug"])).toEqual({
    command: "start",
    name: "dev",
    worktree: "some path",
    service: "web",
    options: { debug: true, cdpDebug: true },
    json: false,
  })
  expect(parseCommand(["web", "--json"])).toEqual({
    command: "start",
    name: "dev",
    worktree: undefined,
    service: "web",
    options: { debug: false, cdpDebug: false },
    json: true,
  })
  expect(parseCommand(["desktop", "--cdp-debug", "--json"])).toEqual({
    command: "start",
    name: "dev",
    worktree: undefined,
    service: "desktop",
    options: { debug: false, cdpDebug: true },
    json: true,
  })
  expect(parseCommand(["desktop", "--no-rebuild"])).toEqual({
    command: "start",
    name: "dev",
    worktree: undefined,
    service: "desktop",
    options: { debug: false, cdpDebug: false, noRebuild: true },
    json: false,
  })
  expect(parseCommand(["web", "--backend-only", "--with-doc"])).toEqual({
    command: "start",
    name: "dev",
    worktree: undefined,
    service: "web",
    options: { debug: false, cdpDebug: false, backendOnly: true, withDoc: true },
    json: false,
  })
  expect(parseCommand(["tui", "--attach", "--debug"])).toEqual({
    command: "start",
    name: "dev",
    worktree: undefined,
    service: "tui",
    options: { debug: true, cdpDebug: false, attach: true },
    json: false,
  })
  expect(parseCommand(["tui", "-a"])).toEqual({
    command: "start",
    name: "dev",
    worktree: undefined,
    service: "tui",
    options: { debug: false, cdpDebug: false, attach: true },
    json: false,
  })
  expect(parseCommand(["tui", "--cwd", "../my-project", "--attach"])).toEqual({
    command: "start",
    name: "dev",
    worktree: undefined,
    service: "tui",
    options: { debug: false, cdpDebug: false, attach: true, cwd: "../my-project" },
    json: false,
  })
  expect(parseCommand(["--worktree", "some path", "restart", "web"])).toEqual({
    command: "restart",
    worktree: "some path",
    name: "dev",
  })
  expect(parseCommand(["env", "remove", "qa", "--confirm"])).toEqual({ command: "remove", name: "qa" })
  for (const args of [
    ["serve"],
    ["--worktree", "x", "stop"],
    ["tui", "--cdp-debug"],
    ["tui", "--json"],
    ["tui", "--attach", "-a"],
    ["tui", "--cwd"],
    ["tui", "--cwd", "--debug"],
    ["tui", "--cwd", "a", "--cwd", "b"],
    ["web", "--cwd", "a"],
    ["desktop", "--cwd", "a"],
    ["web", "--no-rebuild"],
    ["tui", "--no-rebuild"],
    ["tui", "--with-doc"],
    ["tui", "--backend-only"],
    ["desktop", "--with-doc"],
    ["desktop", "--backend-only"],
    ["desktop", "--attach"],
    ["web", "--attach"],
    ["web", "--backend-only", "--cdp-debug"],
    ["web", "--debug", "--debug"],
    ["web", "--json", "--json"],
    ["restart", "desktop"],
    ["--env", "qa", "env", "remove", "other", "--confirm"],
    ["env", "remove", "qa"],
    ["stop", "--everywhere"],
    ["--env", "../dev", "web"],
    ["web", "--env", "qa"],
    ["ontology", "switch"],
  ])
    expect(() => parseCommand(args)).toThrow()
})

test("normalizes every command form and rejects ambiguous or unknown arguments", () => {
  expect(parseCommand([])).toEqual({ command: "help" })
  expect(parseCommand(["--help"])).toEqual({ command: "help" })
  expect(parseCommand(["-h"])).toEqual({ command: "help" })
  expect(parseCommand(["help"])).toEqual({ command: "help" })
  for (const [args, topic] of [
    [["tui", "-h"], "tui"],
    [["tui", "--help"], "tui"],
    [["help", "tui"], "tui"],
    [["web", "-h"], "web"],
    [["desktop", "--help"], "desktop"],
    [["help", "desktop"], "desktop"],
    [["init", "-h"], "init"],
    [["status", "--help"], "status"],
    [["logs", "-h"], "logs"],
    [["stop", "-h"], "stop"],
    [["stop", "web", "--help"], "stop"],
    [["stop", "all", "-h"], "stop"],
    [["restart", "-h"], "restart"],
    [["restart", "web", "--help"], "restart"],
    [["env", "-h"], "env"],
    [["env", "list", "--help"], "env"],
    [["env", "remove", "-h"], "env"],
    [["ontology", "-h"], "ontology"],
    [["ontology", "switch", "--help"], "ontology"],
    [["--env", "qa", "tui", "-h"], "tui"],
  ] as const)
    expect(parseCommand(args)).toEqual({ command: "help", topic })
  expect(helpText("tui")).toContain("--debug")
  expect(helpText("tui")).toContain("-a, --attach")
  expect(helpText("tui")).toContain("--cwd <dir>")
  expect(helpText("tui")).toContain("--cdp-debug and --json are not supported")
  expect(helpText("desktop")).toContain("sidecar 4097, renderer 5173, cdp 9222")
  expect(helpText("desktop")).toContain("--no-rebuild")
  expect(helpText("web")).toContain("--backend-only")
  expect(helpText("web")).toContain("--with-doc")
  expect(helpText("web")).toContain("backend 4096, frontend 3000, doc 4100")
  expect(helpText()).toContain("scripts/dev-legacy.sh")
  expect(parseCommand(["tui"])).toEqual({
    command: "start",
    name: "dev",
    service: "tui",
    worktree: undefined,
    options: { debug: false, cdpDebug: false },
    json: false,
  })
  expect(parseCommand(["--env", "qa", "init"])).toEqual({ command: "init", name: "qa" })
  expect(parseCommand(["--env", "qa", "logs"])).toEqual({ command: "logs", name: "qa" })
  expect(parseCommand(["ontology", "switch", "candidate"])).toEqual({
    command: "switch",
    name: "dev",
    branch: "candidate",
  })
  expect(parseCommand(["stop", "web", "--clean-logs"])).toEqual({
    command: "stop",
    name: "dev",
    service: "web",
    cleanLogs: true,
  })
  expect(parseCommand(["stop", "--clean-logs"])).toEqual({
    command: "stop",
    name: "dev",
    service: "all",
    cleanLogs: true,
  })
  for (const args of [
    ["--env"],
    ["--env", "--debug", "web"],
    ["--env", "qa", "--env", "other", "status"],
    ["--worktree", "a", "--worktree", "b", "web"],
    ["--env", "qa", "env", "list"],
    ["env", "remove", "../qa", "--confirm"],
    ["env", "remove", "qa", "--confirm", "extra"],
    ["env", "remove", "QA", "--force"],
    ["status", "extra"],
    ["status", "--json", "extra"],
    ["status", "--json", "--json"],
    ["init", "extra"],
    ["logs", "extra"],
    ["logs", "--json"],
    ["restart", "web", "extra"],
    ["--env", "qa", "help"],
    ["web", "--cdp-debug", "--unknown"],
    ["stop", "web", "--clean-logs", "--debug"],
    ["ontology", "switch", "main", "extra"],
  ])
    expect(() => parseCommand(args)).toThrow()
})
