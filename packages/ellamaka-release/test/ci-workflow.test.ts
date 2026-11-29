import { describe, expect, test } from "bun:test"
import { readFileSync } from "fs"
import { dirname, join, resolve } from "path"
import { fileURLToPath } from "url"
import { planLayer } from "../../opencode/script/run-tests-root"
import { countOccurrences, expectStepOrder, getJob, indexOfStep, jobSteps, parseWorkflow } from "./workflow-helpers"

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
    expect(pkg.scripts["test:ci"]).toContain("--reporter-outfile=test-results/unit/junit.xml")
    for (const suite of cordisContractSuites) {
      // The release gate consumes test:contracts ...
      expect(pkg.scripts["test:contracts"], `${suite} missing from test:contracts`).toContain(suite)
      // ... and nightly test:ci must still reach each contract file.
      expect(cordisTestCiCovers(pkg.scripts["test:ci"], suite), `${suite} not covered by test:ci`).toBe(true)
    }
  })

  test("checks job runs the packages' test:ci scripts before the order-isolation check", () => {
    // A plain assertion regression must fail in Unit tests, not be reported as
    // an order-isolation failure, so the order check runs after the suites.
    const job = getJob(ci, "checks")
    expectStepOrder(job, "checks", [
      "bun install",
      "bun run typecheck",
      "bun run lint",
      "turbo run test:ci",
      "check:test-order-isolation",
    ])
    expect(indexOfStep(job, "checks", "turbo run test:ci")).toBeLessThan(
      indexOfStep(job, "checks", "check:test-order-isolation"),
    )
  })

  test("checks job gates formatting and CSS between lint and the test suites", () => {
    // These two gates fail the run rather than printing: formatting rewrites
    // whole files and CSS has its own parser, so neither is covered by the
    // oxlint gate above them. Pinning the order keeps them from being dropped
    // silently and keeps the fast gates ahead of the slow suites.
    const job = getJob(ci, "checks")
    expectStepOrder(job, "checks", [
      "bun run lint",
      "bun run test:lint-gate",
      "bun run format:check",
      "bun run --cwd packages/ellamaka-app lint:css",
      "turbo run test:ci",
    ])
  })

  test("slow job probes the sandbox before the real DSH tool tests", () => {
    const job = getJob(ci, "slow")
    expect(job["runs-on"]).toBe("ubuntu-24.04")
    // The slow job must not become a multi-platform matrix.
    expect(job.strategy).toBeUndefined()
    expectStepOrder(job, "slow", [
      "scripts/ci/prepare-dsh-sandbox.sh",
      "bun run --cwd packages/ellamaka-cordis test:tools",
    ])
    const tools = jobSteps(job, "slow").find((step) => step.run?.includes("test:tools"))
    // A probe failure must not be routed around by a condition.
    expect(tools?.if).toBeUndefined()
    expect(tools?.["continue-on-error"]).toBeUndefined()
  })

  test("slow job is the only place the DSH tool tests run in the nightly workflow", () => {
    expect(countOccurrences(ciText, "test:tools")).toBe(1)
    expect(countOccurrences(ciText, "scripts/ci/prepare-dsh-sandbox.sh")).toBe(1)
  })

  test("e2e job installs the browser and runs both e2e suites from their own packages", () => {
    // The nightly suite has no browser by default, so the job must provision
    // chromium itself; a missing install fails at run time, not at review time.
    const job = getJob(ci, "e2e")
    expect(job["runs-on"]).toBe("ubuntu-24.04")
    expect(job.strategy).toBeUndefined()
    expectStepOrder(job, "e2e", [
      "bun install",
      "playwright install",
      "bun run --cwd packages/opencode test:e2e",
      "bun run --cwd packages/ellamaka-app test:e2e",
    ])
    const browser = jobSteps(job, "e2e").find((step) => step.run?.includes("playwright install"))
    // `--with-deps` is what makes chromium runnable on the clean runner.
    expect(browser?.run).toContain("--with-deps")
    expect(browser?.run).toContain("chromium")
  })

  test("e2e job is not allowed to skip or soften a failing suite", () => {
    // These suites protect user flows that no unit test can observe; a
    // tolerated failure is the same as not running them at all.
    expect(ciText).not.toContain("continue-on-error")
    for (const step of jobSteps(getJob(ci, "e2e"), "e2e")) {
      expect(step.if).toBeUndefined()
      expect(step["continue-on-error"]).toBeUndefined()
      expect(step.run ?? "").not.toContain("|| true")
      expect(step.run ?? "").not.toContain("--reporter=dot --passWithNoTests")
    }
  })

  test("every e2e suite the root runner plans is actually reachable from CI", () => {
    // planLayer is the single source of truth for which packages own an e2e
    // layer. A package added there but never invoked by the workflow would be
    // silently uncovered again, which is exactly the regression this job fixed.
    const planned = planLayer("e2e", "all")
    for (const entry of planned) {
      expect(ciText, `${entry.pkg} e2e layer is never invoked by CI`).toContain(
        `bun run --cwd packages/${entry.pkg} test:e2e`,
      )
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
  "generate-dsh-runtime-lock.ts --check",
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
