import { describe, expect, test } from "bun:test"
import { readFileSync } from "fs"
import { dirname, join, resolve } from "path"
import { fileURLToPath } from "url"
import { planLayer } from "../../opencode/script/run-tests-root"
import { parseWorkflow } from "./workflow-helpers"

// This file is an integration-layer test because it spawns the real
// `ci-local.sh` in a subprocess. `ci-local.sh` is the hand-written local copy of
// the workflow steps, and the two entries must agree on which suites they
// execute — "it passed locally" and "it passed in CI" have to mean the same
// thing, which is exactly the assumption that let the e2e gap stay invisible.

const currentDir = dirname(fileURLToPath(import.meta.url))
const root = resolve(currentDir, "..", "..", "..")
const ciLocalPath = join(root, "packages", "opencode", "script", "ci-local.sh")
const ciWorkflowPath = join(root, ".github", "workflows", "ci.yml")

/** The steps the local CI replica actually runs, from its own step list. */
function localCiSteps(): string[] {
  const result = Bun.spawnSync(["bash", ciLocalPath, "--print-steps"], { stdout: "pipe", stderr: "pipe" })
  if (result.exitCode !== 0) {
    throw new Error(`ci-local.sh --print-steps failed: ${result.stderr.toString()}`)
  }
  return result.stdout
    .toString()
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}

describe("local CI replica — parity with the nightly workflow", () => {
  test("runs an e2e step for every suite the workflow runs", () => {
    const steps = localCiSteps()
    const ciText = readFileSync(ciWorkflowPath, "utf8")
    const workflow = parseWorkflow(ciText)
    expect(workflow.jobs["e2e"]).toBeDefined()

    expect(steps).toContain("e2e-browser-install")
    for (const entry of planLayer("e2e", "all")) {
      const suffix = entry.pkg.replace("ellamaka-", "")
      expect(steps, `${entry.pkg} e2e step missing from ci-local.sh`).toContain(`e2e-${suffix}`)
      expect(ciText, `${entry.pkg} e2e invocation missing from ci.yml`).toContain(
        `bun run --cwd packages/${entry.pkg} test:e2e`,
      )
    }
  })

  test("installs the browser before running any browser suite", () => {
    // Ordering is the contract: a suite started before the browser exists fails
    // with a confusing "executable doesn't exist" error instead of a real one.
    const steps = localCiSteps()
    const install = steps.indexOf("e2e-browser-install")
    expect(install).toBeGreaterThan(-1)
    for (const [index, step] of steps.entries()) {
      if (!step.startsWith("e2e-") || step === "e2e-browser-install") continue
      expect(index, `${step} runs before the browser install`).toBeGreaterThan(install)
    }
  })
})
