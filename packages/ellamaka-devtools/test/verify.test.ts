import { expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { evidenceFailure, executeProcessStep, runVerification, select } from "../src/verify"

function groupAlive(pid: number) {
  try {
    process.kill(-pid, 0)
    return true
  } catch (error) {
    return !(error instanceof Error && "code" in error && error.code === "ESRCH")
  }
}

function pidAlive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return !(error instanceof Error && "code" in error && error.code === "ESRCH")
  }
}

const yieldTurn = () => new Promise<void>((resolve) => setImmediate(resolve))

async function waitForFile(path: string, timeoutMs = 5_000) {
  const deadline = performance.now() + timeoutMs
  while (performance.now() < deadline) {
    try {
      const text = readFileSync(path, "utf8").trim()
      if (text) return text
    } catch {}
    await yieldTurn()
  }
  throw new Error(`Timed out waiting for ${path}`)
}

test("selects only supported scopes and preserves explicit package selection", () => {
  expect(select(["run", "integration", "--package", "wopalspace"])).toMatchObject({
    steps: [{ id: "wopalspace:integration" }],
  })
  expect(() => select(["check", "--package", "ellamaka-app", "--layer", "integration"])).toThrow()
  expect(() => select(["full", "--unexpected"])).toThrow()
  expect(select(["gate"]).steps.map((step) => step.id)).toEqual([
    "typecheck",
    "test-isolation",
    "lint",
    "format-check",
    "css-check",
  ])
})

test("run selects each documented layer and never bundles them into a fast group", () => {
  expect(select(["run", "gate"]).steps.map((step) => step.id)).toEqual([
    "typecheck",
    "test-isolation",
    "lint",
    "format-check",
    "css-check",
  ])
  expect(() => select(["run", "gate", "--package", "opencode"])).toThrow(/repository-wide/)
  expect(select(["run", "unit", "--package", "opencode"]).steps.map(({ id }) => id)).toEqual(["opencode:unit"])
  expect(select(["run", "unit"]).steps.every((step) => step.parallelGroup === "unit")).toBe(true)
  expect(select(["run", "integration", "--package", "opencode"]).steps.map(({ id }) => id)).toEqual([
    "opencode:integration:routine",
  ])
  expect(select(["run", "integration"]).steps.map(({ id }) => id)).toEqual([
    "opencode:integration:routine",
    "ellamaka-cordis:integration:routine",
    "ellamaka-devtools:integration:routine",
    "wopalspace:integration",
    "wopal-gateway-client:integration",
  ])
  expect(select(["run", "system", "--package", "opencode"], "darwin").steps.map(({ id }) => id)).toEqual([
    "pty",
    "opencode:integration:pty",
    "dsh-sandbox",
    "opencode:integration:sandbox",
  ])
  expect(select(["run", "system", "--package", "ellamaka-cordis"], "darwin").steps.map(({ id }) => id)).toEqual([
    "dsh-sandbox",
    "ellamaka-cordis:integration:sandbox",
  ])
  expect(select(["run", "e2e"]).steps.map(({ id }) => id)).toEqual(["opencode:e2e", "ellamaka-app:e2e"])
  expect(() => select(["fast"])).toThrow()
  expect(() => select(["run", "unit", "--bogus"])).toThrow()
  expect(() => select(["run", "unit", "--case", "x"])).toThrow(/requires --file/)
})

test("run file selects one test file or case and validates it", () => {
  const path = "packages/ellamaka-devtools/test/verify.test.ts"
  const selection = select(["run", "file", path, "--case", "outer > handles a.b?"])
  expect(selection.steps).toHaveLength(1)
  const step = selection.steps[0]!
  expect(step.cwd).toBe("packages/ellamaka-devtools")
  expect(step.command).toContain("./test/verify.test.ts")
  expect(step.command).toContain("^outer(?: | > )handles a\\.b\\?$")
  expect(() => select(["run", "file", "packages/ellamaka-devtools/test/not-found.test.ts"])).toThrow()
  expect(select(["run", "unit", "--file", path]).steps).toHaveLength(1)
  expect(() => select(["run", "unit", "--file", path, "--package", "opencode"])).toThrow()
})

test("system group keeps probes out of routine integration and runs them with matching capability", () => {
  const ids = new Set(select(["run", "integration"], "darwin").steps.map(({ id }) => id))
  expect(ids).not.toContain("process-inspection")
  expect(ids).not.toContain("pty")
  expect(ids).not.toContain("dsh-sandbox")
  expect(ids).not.toContain("opencode:integration:pty")
  expect(ids).not.toContain("opencode:integration:sandbox")
  expect(ids).toContain("opencode:integration:routine")
  expect(ids).toContain("ellamaka-devtools:integration:routine")
  const system = select(["run", "system"], "darwin").steps.map(({ id }) => id)
  expect(system).toEqual(
    expect.arrayContaining([
      "process-inspection",
      "ellamaka-devtools:integration:processes",
      "pty",
      "opencode:integration:pty",
      "dsh-sandbox",
      "opencode:integration:sandbox",
    ]),
  )
})

test("system group blocks only the process checks when process inspection is unavailable", async () => {
  const routine = select(["run", "integration", "--package", "ellamaka-devtools"], "darwin")
  expect(routine.steps.map(({ id }) => id)).toEqual(["ellamaka-devtools:integration:routine"])
  const selection = select(["run", "system", "--package", "ellamaka-devtools"], "darwin")
  expect(selection.steps.map(({ id }) => id)).toEqual(["process-inspection", "ellamaka-devtools:integration:processes"])
  const calls: string[] = []
  const lines: string[] = []
  const result = await runVerification(
    selection,
    async (step) => {
      calls.push(step.id)
      return step.id === "process-inspection"
        ? { code: 1, output: "Cannot read a real process table" }
        : { code: 0, output: "1 pass\n0 fail\nRan 1 test across 1 file." }
    },
    (line) => lines.push(line),
  )
  expect(result).toBe(2)
  expect(new Set(calls)).toEqual(new Set(["process-inspection"]))
  expect(lines.at(-1)).toContain("ellamaka-devtools:integration:processes (BLOCKED")
  const file = "packages/ellamaka-devtools/test/dev/processes-integration.test.ts"
  expect(select(["run", "file", file]).steps.map(({ id }) => id)).toEqual(["process-inspection", file])
})

test("selects an exact repository test file and anchors a literal Bun case name", () => {
  const path = "packages/ellamaka-devtools/test/verify.test.ts"
  const selection = select(["run", "file", path, "--case", "outer > handles a.b?"])
  expect(selection.steps).toHaveLength(1)
  const step = selection.steps[0]!
  expect(step.cwd).toBe("packages/ellamaka-devtools")
  expect(step.command).toContain("./test/verify.test.ts")
  expect(step.command).toContain("^outer(?: | > )handles a\\.b\\?$")
  expect(() => select(["run", "file", "packages/ellamaka-devtools/../ellamaka-devtools/test/verify.test.ts"])).toThrow()
  expect(() => select(["run", "file", "packages/ellamaka-devtools/test/not-found.test.ts"])).toThrow()
  expect(() => select(["run", "file", "packages/ellamaka-devtools/test/verify.test.ts", "--case"])).toThrow()
  const passingCase = "(pass) outer > handles a.b? [0.15ms]\n1 pass\n0 fail\nRan 1 test across 1 file."
  expect(evidenceFailure(step, passingCase)).toBeUndefined()
  expect(evidenceFailure(step, passingCase.replace("1 pass", "2 pass").replace("1 test", "2 tests"))).toBeDefined()
  expect(evidenceFailure(step, passingCase.replace("outer > handles a.b?", "outer handles a.b?"))).toBeDefined()
  const wholeFile = select(["run", "file", path]).steps[0]!
  expect(evidenceFailure(wholeFile, passingCase.replace("1 file", "2 files"))).toContain("exactly one test file")
})

test("Playwright point runs require the complete browser test title and exactly one pass", () => {
  const file = "packages/ellamaka-app/e2e/regression/workbench-chat-reliability.spec.ts"
  const name = "Workbench chat reliability (V02/V03/T04/T05/T08) > a specific case"
  const step = select(["run", "file", file, "--case", name]).steps[0]!
  expect(step.command.slice(0, 3)).toEqual(["bun", "run", "test:e2e"])
  const report =
    "[1/1] [chromium] › e2e/regression/workbench-chat-reliability.spec.ts:90:3 › Workbench chat reliability (V02/V03/T04/T05/T08) › a specific case\n  1 passed (2.4s)"
  expect(evidenceFailure(step, report)).toBeUndefined()
  expect(evidenceFailure(step, report.replace("specific case", "other case"))).toBeDefined()
  expect(evidenceFailure(step, report.replace("1 passed", "2 passed"))).toBeDefined()
})

test("zero cases and unexecuted commands cannot produce PASS", async () => {
  const command = select(["run", "integration", "--package", "wopalspace"])
  const capture: string[] = []
  for (const observation of [
    { code: 0, output: "0 pass\nRan 0 tests across 0 files." },
    { code: null, output: "missing dependency" },
  ]) {
    const result = await runVerification(
      command,
      async () => observation,
      (line) => capture.push(line),
    )
    expect(result).not.toBe(0)
  }
  expect(capture.join("\n")).toContain("BLOCKED")
  expect(capture.join("\n")).toContain("FAIL")
})

test("rejects partial passes, todo tests, and unregistered skips while allowing registered skips and platform N/A", async () => {
  const playwright = { id: "ellamaka-app:e2e", command: ["bun"], cases: "playwright" as const }
  expect(evidenceFailure(playwright, "1 passed (2.1s)")).toBeUndefined()
  expect(evidenceFailure(playwright, "1 passed\n2 skipped (2.1s)")).toContain("skipped")
  expect(evidenceFailure(playwright, "2 passed\n1 flaky (2.1s)")).toContain("flaky")

  const appUnit = { id: "ellamaka-app:unit", command: ["bun"], cases: "bun" as const }
  expect(
    evidenceFailure(appUnit, "1 pass\n1 skip\n0 fail\nRan 2 tests across 1 file.\n(skip) unlisted case"),
  ).toContain("unregistered skip")
  expect(evidenceFailure(appUnit, "1 pass\n1 todo\n0 fail\nRan 2 tests across 1 file.")).toContain("todo")
  expect(evidenceFailure(appUnit, "1 pass\n1 skip\n0 fail\nRan 2 tests across 1 file.")).toContain(
    "unregistered or unattributed",
  )

  const opencodeUnit = { id: "opencode:unit", command: ["bun"], cases: "bun" as const }
  expect(
    evidenceFailure(
      opencodeUnit,
      "(skip) defaults Ctrl+Z to input undo on Windows\n1 pass\n1 skip\n0 fail\nRan 2 tests across 1 file.",
    ),
  ).toBeUndefined()
  expect(
    evidenceFailure(opencodeUnit, "(skip) brand new hidden skip\n1 pass\n1 skip\n0 fail\nRan 2 tests across 1 file."),
  ).toContain("unregistered skip")

  const turbo = {
    id: "package-ci",
    command: ["bunx", "turbo"],
    cases: "turbo" as const,
    expectedPackages: ["@wopal/ellamaka", "@wopal/ui"],
  }
  const validTurbo = [
    "@wopal/ellamaka:test:ci: (skip) defaults Ctrl+Z to input undo on Windows",
    "@wopal/ellamaka:test:ci: 10 pass",
    "@wopal/ellamaka:test:ci: 1 skip",
    "@wopal/ellamaka:test:ci: 0 fail",
    "@wopal/ellamaka:test:ci: Ran 11 tests across 2 files.",
    "@wopal/ui:test:ci: 5 pass",
    "@wopal/ui:test:ci: 0 fail",
    "@wopal/ui:test:ci: Ran 5 tests across 1 file.",
    "Tasks: 2 successful, 2 total",
    "Cached: 0 cached, 2 total",
  ].join("\n")
  expect(evidenceFailure(turbo, validTurbo)).toBeUndefined()
  expect(
    evidenceFailure(
      turbo,
      validTurbo.replace(
        "@wopal/ui:test:ci: 5 pass",
        "@wopal/ui:test:ci: (skip) extra\n@wopal/ui:test:ci: 5 pass\n@wopal/ui:test:ci: 1 skip",
      ),
    ),
  ).toContain("unregistered skip")

  const winLog: string[] = []
  const winSelection = select(["full"], "win32")
  const winOutcome = await runVerification(
    winSelection,
    async (step) => {
      if (step.cases === "playwright") return { code: 0, output: "1 passed (1.0s)" }
      if (step.cases === "turbo") return { code: 0, output: validTurbo }
      return { code: 0, output: "1 pass\n0 fail\nRan 1 test across 1 file." }
    },
    (line) => winLog.push(line),
  )
  expect(winOutcome).toBe(0)
  expect(winLog.join("\n")).toContain("N/A dsh-tools")
  expect(winLog.join("\n")).toContain("RESULT: PASS (full)")
})

test("permission denials request elevation once and never mask independent failures", async () => {
  const selection = select(["run", "system"], "darwin")
  const lines: string[] = []
  const calls: string[] = []
  const denied = async (step: { id: string }) => {
    calls.push(step.id)
    return step.id === "dsh-sandbox"
      ? { code: 71, output: "sandbox-exec: sandbox_apply: Operation not permitted" }
      : { code: 3, output: "" }
  }
  expect(await runVerification(selection, denied, (line) => lines.push(line))).toBe(3)
  expect(calls).toEqual(["process-inspection", "pty", "dsh-sandbox"])
  expect(lines).toContain("RESULT: ELEVATED_PERMISSION_REQUIRED (system)")
  expect(lines.filter((line) => line.includes("需要提升权限"))).toHaveLength(1)
  expect(lines.join("\n")).not.toContain("BLOCKED")
  expect(lines.at(-1)).toContain("opencode:integration:pty")
  for (const code of [1, 2]) {
    const result = await runVerification(
      selection,
      async (step) => {
        if (step.id === "pty") return { code: code === 2 ? 1 : 0, output: "PTY spawn failed" }
        if (step.id === "opencode:integration:pty") return { code: 3, output: "EPERM assertion" }
        return denied(step)
      },
      () => {},
    )
    expect(result).toBe(code)
  }
})

test("full checks probe process and terminal access before the package batch", () => {
  const { steps } = select(["full"], "darwin")
  const batch = steps.findIndex((step) => step.id === "package-ci")
  for (const id of ["process-inspection", "pty"]) {
    expect(steps.slice(0, batch).some((step) => step.id === id)).toBe(true)
    expect(steps[batch]?.requires).toContain(id)
  }
})

test("a missing system sandbox blocks only the DSH tests and cannot pass full verification", async () => {
  const { steps } = select(["full"], "darwin")
  const selected = steps.filter(({ id }) => ["dsh-sandbox", "dsh-tools", "typecheck"].includes(id))
  expect(selected).toHaveLength(3)
  const calls: string[] = []
  const lines: string[] = []
  const result = await runVerification(
    { scope: "full", steps: selected, notVerified: [] },
    async (step) => {
      calls.push(step.id)
      return step.id === "dsh-sandbox" ? { code: 1, output: "bubblewrap is required" } : { code: 0, output: "" }
    },
    (line) => lines.push(line),
  )
  expect(new Set(calls)).toEqual(new Set(["dsh-sandbox", "typecheck"]))
  expect(result).toBe(2)
  expect(lines).toContain("PASS typecheck")
  expect(lines).toContain("RESULT: BLOCKED (full)")
  expect(lines.at(-1)).toContain("dsh-tools (BLOCKED")
})

test("interrupted step terminates a SIGTERM-ignoring child and pipe-holding grandchild within bounds", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ellamaka-verify-interrupt-"))
  const pidFile = join(dir, "pids.json")
  const script = join(dir, "stubborn.ts")
  writeFileSync(
    script,
    `
import { spawn } from "node:child_process"
import { writeFileSync } from "node:fs"
process.on("SIGTERM", () => {})
const grandchild = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: ["ignore", "inherit", "inherit"] })
writeFileSync(${JSON.stringify(pidFile)}, JSON.stringify({ child: process.pid, grandchild: grandchild.pid }))
setInterval(() => {}, 1000)
`,
  )
  let pids: { child: number; grandchild: number } | undefined
  try {
    const controller = new AbortController()
    const started = performance.now()
    const pending = executeProcessStep(
      { id: "stubborn", command: [process.execPath, "--no-env-file", script] },
      {
        cwd: dir,
        env: { PATH: process.env.PATH },
        signal: controller.signal,
        graceMs: 150,
        pipeDrainMs: 150,
        forwardOutput: false,
      },
    )
    pids = JSON.parse(await waitForFile(pidFile)) as { child: number; grandchild: number }
    controller.abort()
    const result = await pending
    expect(performance.now() - started).toBeLessThan(5_000)
    expect(result.code).toBeNull()
    expect(result.output).toContain("Interrupted")
    expect(pidAlive(pids.child)).toBe(false)
    expect(pidAlive(pids.grandchild)).toBe(false)
    expect(groupAlive(pids.child)).toBe(false)
  } finally {
    if (pids) {
      try {
        process.kill(-pids.child, "SIGKILL")
      } catch {}
      try {
        process.kill(pids.grandchild, "SIGKILL")
      } catch {}
    }
    rmSync(dir, { recursive: true, force: true })
  }
}, 15_000)
