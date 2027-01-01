import { describe, expect, test } from "bun:test"
import { readFileSync } from "fs"
import { dirname, join, resolve } from "path"
import { fileURLToPath } from "url"
import { planLayer } from "../../ellamaka-devtools/src/run-tests-root"
import { jobSteps as verificationSteps } from "../../ellamaka-devtools/src/verify"
import { countOccurrences, expectStepOrder, getJob, jobSteps, parseWorkflow } from "./workflow-helpers"

const currentDir = dirname(fileURLToPath(import.meta.url))
const root = resolve(currentDir, "..", "..", "..")
const workflowDir = join(root, ".github", "workflows")

const ciText = readFileSync(join(workflowDir, "ci.yml"), "utf8")

const ci = parseWorkflow(ciText)

describe("ci workflow — trigger and runner contract", () => {
  test("runs nightly/by hand and never runs directly on push or pull request", () => {
    // CI minutes are limited by an explicit product decision: the nightly
    // suite and the manual run are the only entry points. Release packaging
    // has its own fixed safety gate instead of re-running this whole suite.
    expect(Object.keys(ci.on ?? {}).sort()).toEqual(["schedule", "workflow_dispatch"])
    const schedule = ci.on?.schedule
    expect(Array.isArray(schedule)).toBe(true)
    if (Array.isArray(schedule)) expect(schedule).toHaveLength(1)
    expect(ciText).toMatch(/- cron: "\d+ \d+ \* \* \*"/)
    expect(ciText).not.toMatch(/^\s{2}pull_request:/m)
    expect(ciText).not.toMatch(/^\s{2}push:/m)
  })

  test("declares Linux runners only — no macOS or Windows job", () => {
    const runners = Object.values(ci.jobs).map((job) => job["runs-on"])
    expect(runners.length).toBeGreaterThan(0)
    for (const runner of runners) expect(runner).toBe("ubuntu-24.04")
    expect(ciText).not.toMatch(/macos|windows/i)
  })

  test("nothing in the nightly workflow is allowed to fail without failing the run", () => {
    expect(ciText).not.toContain("continue-on-error")
    expect(ciText).not.toContain("|| true")
    expect(ciText).not.toContain("if: always()")
  })
})

// The release gate reads test:contracts, while nightly test:ci now runs the
// whole Cordis suite instead of a hardcoded 7-file list. These are the upgrade
// safety contracts both must keep reaching.
const cordisContractSuites = [
  "src/runtime/home-generation.test.ts",
  "src/runtime/home-guard.test.ts",
  "script/check-dsh-home-generation.test.ts",
  "script/upgrade-dsh.test.ts",
  "test/bun-subprocess.test.ts",
  "test/bun-subprocess-child.test.ts",
  "test/bun-subprocess-stdio-integration.test.ts",
]

const separateValueFlags = new Set(["--reporter", "--reporter-outfile", "--timeout", "--conditions", "--preload"])

/** Split a `bun test` command into the paths it runs and its ignore globs. */
function bunTestInvocation(command: string): { positionals: string[]; ignore: string[] } {
  const marker = command.indexOf("bun test")
  if (marker < 0) throw new Error("not a bun test command: " + command)
  const tokens = command.slice(marker + "bun test".length).match(/"[^"]*"|'[^']*'|\S+/g) ?? []
  const positionals: string[] = []
  const ignore: string[] = []
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]
    if (token === undefined) continue
    if (!token.startsWith("-")) {
      positionals.push(token.replace(/^['"]|['"]$/g, ""))
      continue
    }
    const [flag, inline] = token.split("=", 2) as [string, string | undefined]
    if (flag === "--path-ignore-patterns") {
      const value = inline ?? tokens[++index]?.replace(/^['"]|['"]$/g, "")
      if (value) ignore.push(value)
    } else if (inline === undefined && separateValueFlags.has(flag)) {
      index++
    }
  }
  return { positionals, ignore }
}

/**
 * Whether a whole-package `bun test` invocation reaches `file`: an explicit
 * positional must name it (or a parent directory), and it must not be ignored.
 */
function cordisTestCiCovers(command: string, file: string): boolean {
  const { positionals, ignore } = bunTestInvocation(command)
  if (ignore.some((glob) => new Bun.Glob(glob).match(file))) return false
  if (positionals.length === 0) return true
  return positionals.some((path) => file === path || file.startsWith(path.replace(/\/$/, "") + "/"))
}

describe("ci workflow — jobs", () => {
  test("nightly test:ci still covers every Cordis upgrade safety contract", () => {
    const pkg = JSON.parse(readFileSync(join(root, "packages/ellamaka-cordis/package.json"), "utf8"))
    expect(pkg.scripts["test:ci"]).toContain("--reporter=junit")
    expect(pkg.scripts["test:ci"]).toContain("ELLAMAKA_TEST_RESULTS_DIR:-test-results/unit")
    for (const suite of cordisContractSuites) {
      // The release gate consumes test:contracts ...
      expect(pkg.scripts["test:contracts"], `${suite} missing from test:contracts`).toContain(suite)
      // ... and nightly test:ci must still reach each contract file.
      expect(cordisTestCiCovers(pkg.scripts["test:ci"], suite), `${suite} not covered by test:ci`).toBe(true)
    }
  })

  test("checks job retains static gates, cold runs, package tests and order isolation", () => {
    expectStepOrder(getJob(ci, "checks"), "checks", ["bun install", "verify.sh job checks"])
    const steps = verificationSteps("checks").map(({ id }) => id)
    expect(steps).toEqual([
      "typecheck",
      "test-isolation",
      "isolation-gate-tests",
      ...Array.from({ length: 8 }, (_, i) => `dsh-grep-cold-${i + 1}`),
      "lint",
      "lint-gate-tests",
      "format-check",
      "css-check",
      "process-inspection",
      "pty",
      "package-ci",
      "root-script-tests",
      "test-order-isolation",
    ])
  })

  test("slow job probes the sandbox before the real DSH tool tests", () => {
    const job = getJob(ci, "slow")
    expect(job.strategy).toBeUndefined()
    expectStepOrder(job, "slow", ["bun install", "verify.sh job slow"])
    expect(verificationSteps("slow").map(({ id }) => id)).toEqual([
      "dsh-sandbox",
      "dsh-tools",
      "opencode:integration:sandbox",
    ])
    const step = jobSteps(job, "slow").find((item) => item.run?.includes("verify.sh job slow"))
    expect(step?.if).toBeUndefined()
    expect(step?.["continue-on-error"]).toBeUndefined()
  })

  test("e2e job prepares Chromium and uses all of the root runner's suites", () => {
    const job = getJob(ci, "e2e")
    expect(job.strategy).toBeUndefined()
    expectStepOrder(job, "e2e", ["bun install", "playwright install", "verify.sh job e2e"])
    const steps = jobSteps(job, "e2e")
    expect(steps.find((item) => item.run?.includes("playwright install"))?.run).toContain("--with-deps chromium")
    expect(verificationSteps("e2e").map(({ command, cwd }) => ({ command, cwd }))).toEqual(
      planLayer("e2e", "all").map(({ pkg, command }) => ({ command, cwd: `packages/${pkg}` })),
    )
    for (const step of steps) {
      expect(step.if).toBeUndefined()
      expect(step["continue-on-error"]).toBeUndefined()
    }
  })
})

const publishWorkflows = [
  { label: "CLI", file: "publish-ellamaka-cli.yml", buildJob: "build-and-release" },
  { label: "Desktop", file: "publish-ellamaka-desktop.yml", buildJob: "build-desktop" },
] as const

const gateSteps = [
  "scripts/ci/prepare-dsh-sandbox.sh",
  "generate-dsh-runtime-manifest.ts --check",
  "check-dsh-home-generation.ts",
  "bun run --cwd packages/ellamaka-cordis test:contracts",
  "bun run --cwd packages/ellamaka-cordis test:tools",
]

for (const target of publishWorkflows) {
  const text = readFileSync(join(workflowDir, target.file), "utf8")
  const workflow = parseWorkflow(text)

  describe(`publish-${target.label.toLowerCase()} workflow — release gate`, () => {
    test("shares one repository-level release concurrency group", () => {
      // Both products resolve the same generation frontier, so their whole
      // release lifecycles must serialize. Pending runs queue without
      // replacing each other.
      expect(workflow.concurrency).toEqual({
        group: "ellamaka-release",
        "cancel-in-progress": false,
        queue: "max",
      })
    })

    test("every release-path checkout fetches full history and tags", () => {
      // The generation check resolves published frontiers from tags and
      // immutable manifests; a shallow checkout cannot see them.
      for (const [name, job] of Object.entries(workflow.jobs)) {
        if (name === "cleanup" || job.uses) continue
        const checkouts = jobSteps(job, name).filter((step) => step.uses?.startsWith("actions/checkout@"))
        expect(checkouts.length).toBeGreaterThan(0)
        for (const step of checkouts) expect(step.with?.["fetch-depth"]).toBe(0)
      }
    })

    test("runs the release safety gate directly after version validation", () => {
      expect(workflow.jobs["quality-gate"]).toBeUndefined()
      expect(text).not.toContain("uses: ./.github/workflows/ci.yml")
      const gate = getJob(workflow, "release-gate")
      expect(gate.needs).toBe("version")
    })

    test("gate runs the safety checks in the fixed order on ubuntu-24.04", () => {
      const gate = getJob(workflow, "release-gate")
      expect(gate["runs-on"]).toBe("ubuntu-24.04")
      expect(gate.strategy).toBeUndefined()
      expectStepOrder(gate, "release-gate", gateSteps)
    })

    test("gate has no failure escape hatch", () => {
      const gate = getJob(workflow, "release-gate")
      const steps = jobSteps(gate, "release-gate")
      for (const step of steps) {
        expect(step["continue-on-error"]).toBeUndefined()
      }
      const scripts = steps.map((step) => step.run ?? "").join("\n")
      expect(scripts).not.toContain("|| true")
      expect(scripts).not.toContain("continue-on-error")
    })

    test("packaging waits for the gate and each release safety check runs exactly once", () => {
      const build = getJob(workflow, target.buildJob)
      expect(build.needs).toEqual(["version", "release-gate"])
      const buildRuns = jobSteps(build, target.buildJob)
        .map((step) => step.run ?? "")
        .join("\n")
      for (const step of gateSteps) {
        expect(countOccurrences(text, step)).toBe(1)
        expect(buildRuns).not.toContain(step)
      }
    })
  })
}
