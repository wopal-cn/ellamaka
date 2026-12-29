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
  expect(select(["check", "--package", "wopalspace", "--layer", "integration"])).toMatchObject({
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

test("zero cases and unexecuted commands cannot produce PASS", async () => {
  const command = select(["check", "--package", "wopalspace", "--layer", "integration"])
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

test("full and local stop at a failed macOS sandbox preflight without running or relaunching tests", async () => {
  for (const args of [["full"], ["ci-local"]]) {
    const calls: string[] = []
    const result = await runVerification(
      select(args, "darwin"),
      async (step) => {
        calls.push(step.command.join(" "))
        return { code: 71, output: "sandbox_apply: Operation not permitted" }
      },
      () => {},
    )
    expect(result).toBe(2)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toContain("sandbox-exec")
  }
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
