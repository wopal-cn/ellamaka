import { afterAll, describe, expect, test } from "bun:test"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

// Release shells and the shared engine, exercised for real.
//
// Every case runs the actual `scripts/*.sh` entry in a throwaway repository
// whose `git`, `curl` and `gh` are stubs on PATH. That is what makes these
// assertions about behavior: the subject is the script's exit code and output
// for a given remote state, not a string inside the script. Dry-run paths stop
// before any mutation, so nothing outside the temp tree is touched.

const root = join(import.meta.dir, "..", "..", "..")
const nodeBin = Bun.which("node")
const nodeDir = nodeBin ? dirname(nodeBin) : "/usr/local/bin"
const bunBin = Bun.which("bun")
const bunDir = bunBin ? dirname(bunBin) : "/usr/local/bin"
const scratch = mkdtempSync(join(tmpdir(), "ellamaka-release-scripts-"))

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true })
})

/** Tags the stubbed git reports for each product. */
type RemoteState = {
  cliTags?: string[]
  desktopTags?: string[]
  /** Branch name `git rev-parse --abbrev-ref HEAD` reports. */
  branch?: string
}

function makeRepo(withdrawn: Record<string, string[]> = {}, state: RemoteState = {}) {
  const repo = mkdtempSync(join(scratch, "repo-"))
  const bin = join(repo, "bin")
  mkdirSync(bin)
  mkdirSync(join(repo, "release"))
  cpSync(join(root, "scripts", "lib"), join(repo, "scripts", "lib"), { recursive: true })
  for (const entry of ["withdraw-release.sh", "release-cli.sh", "release-desktop.sh"]) {
    cpSync(join(root, "scripts", entry), join(repo, "scripts", entry))
  }
  writeFileSync(
    join(repo, "release", "withdrawn-versions.json"),
    JSON.stringify({ schemaVersion: 1, products: withdrawn }, null, 2) + "\n",
  )
  // Legacy inventory is required by the shared engine's migration floor.
  writeFileSync(
    join(repo, "release", "legacy-inventory.json"),
    JSON.stringify({ source: "live", products: {} }, null, 2) + "\n",
  )
  // The engine imports the release CLI and reads version anchors, so the real
  // package tree and root manifest are linked read-only into the temp repo.
  symlinkSync(join(root, "packages"), join(repo, "packages"), "dir")
  symlinkSync(join(root, "package.json"), join(repo, "package.json"))

  const cliRefs = (state.cliTags ?? []).map((version) => `refs/tags/ellamaka-cli-v${version}`)
  const desktopRefs = (state.desktopTags ?? []).map((version) => `refs/tags/ellamaka-desktop-v${version}`)
  const cliLocal = (state.cliTags ?? []).map((version) => `ellamaka-cli-v${version}`)
  const desktopLocal = (state.desktopTags ?? []).map((version) => `ellamaka-desktop-v${version}`)
  const printf = (lines: string[]) =>
    lines.length === 0 ? ":" : `printf '%s\\n' ${lines.map((l) => JSON.stringify(l)).join(" ")}`
  writeFileSync(
    join(bin, "git"),
    [
      "#!/bin/sh",
      'case "$*" in',
      `  *ls-remote*) ${printf([...cliRefs, ...desktopRefs])} ;;`,
      // Local tags back highest_released_tag's candidate list.
      `  *"tag -l"*) ${printf([...cliLocal, ...desktopLocal])} ;;`,
      '  *"remote get-url"*) echo "https://github.com/wopal-cn/ellamaka.git" ;;',
      `  *"rev-parse --abbrev-ref"*) echo ${JSON.stringify(state.branch ?? "main")} ;;`,
      '  *"status --porcelain"*) : ;;',
      "  *) : ;;",
      "esac",
      "exit 0",
      "",
    ].join("\n"),
    { mode: 0o755 },
  )
  // Every manifest probe reports HTTP 200 (the version is published), which
  // both curl call shapes read: `-w %{http_code}` stdout and the exit code.
  writeFileSync(join(bin, "curl"), "#!/bin/sh\nprintf 200\nexit 0\n", { mode: 0o755 })
  // No gh: the scripts must degrade to an explicit manual-dispatch note.
  writeFileSync(join(bin, "gh"), "#!/bin/sh\nexit 1\n", { mode: 0o755 })

  const run = (script: string, args: string[]) => {
    const proc = Bun.spawnSync({
      cmd: ["bash", join(repo, "scripts", script), ...args],
      cwd: repo,
      env: { ...process.env, PATH: `${bin}:${bunDir}:${nodeDir}:/usr/bin:/bin`, HOME: repo },
    })
    return {
      code: proc.exitCode ?? 0,
      out: `${proc.stdout.toString()}${proc.stderr.toString()}`,
    }
  }
  return { repo, run }
}

describe("withdraw-release.sh argument guards", () => {
  test("refuses to withdraw both products in one run", () => {
    const { run } = makeRepo()
    const result = run("withdraw-release.sh", ["cli", "desktop"])
    expect(result.code).not.toBe(0)
    expect(result.out).toContain("不能同时")
  })

  test("requires an explicit channel for the multi-channel desktop product", () => {
    const { run } = makeRepo()
    const result = run("withdraw-release.sh", ["desktop"])
    expect(result.code).not.toBe(0)
    expect(result.out).toContain("必须用 --channel")
  })

  test("cli only has the stable channel", () => {
    const { run } = makeRepo()
    const result = run("withdraw-release.sh", ["cli", "--channel", "beta"])
    expect(result.code).not.toBe(0)
    expect(result.out).toContain("cli 只有 stable")
  })

  test("rejects an invalid version shape", () => {
    const { run } = makeRepo()
    const result = run("withdraw-release.sh", ["cli", "nope"])
    expect(result.code).not.toBe(0)
    expect(result.out).toContain("版本号格式无效")
  })

  test("rejects a version whose channel contradicts --channel", () => {
    const { run } = makeRepo()
    const betaForStable = run("withdraw-release.sh", ["desktop", "--channel", "stable", "2.0.5-beta.1"])
    expect(betaForStable.code).not.toBe(0)
    expect(betaForStable.out).toContain("与 --channel stable 不一致")

    const stableForBeta = run("withdraw-release.sh", ["desktop", "--channel", "beta", "2.0.5"])
    expect(stableForBeta.code).not.toBe(0)
    expect(stableForBeta.out).toContain("与 --channel beta 不一致")
  })
})

describe("withdraw-release.sh withdrawal planning", () => {
  test("dry-run resolves the channel's latest plus its previous version and mutates nothing", () => {
    const { run, repo } = makeRepo({}, { desktopTags: ["2.0.5", "2.0.6", "2.0.5-beta.1", "2.0.5-beta.2"] })
    const before = readFileSync(join(repo, "release", "withdrawn-versions.json"), "utf8")
    const result = run("withdraw-release.sh", ["desktop", "--channel", "beta", "--dry-run"])

    expect(result.code).toBe(0)
    // Latest of the beta line, and the previous beta as the derived fallback.
    expect(result.out).toContain("默认撤回最新发布版本: v2.0.5-beta.2")
    expect(result.out).toContain("fallback 自动取同渠道上一版本: v2.0.5-beta.1")
    expect(result.out).toContain("[DRY RUN] 不 dispatch")
    expect(result.out).toContain("mode=withdraw")
    // The registry file is not written on a dry run.
    expect(readFileSync(join(repo, "release", "withdrawn-versions.json"), "utf8")).toBe(before)
  })

  test("dry-run resolves versions within a single channel (stable ignores beta tags)", () => {
    const { run } = makeRepo({}, { desktopTags: ["2.0.5", "2.0.6", "2.0.7-beta.1", "2.0.7-beta.2"] })
    const result = run("withdraw-release.sh", ["desktop", "--channel", "stable", "--dry-run"])
    expect(result.code).toBe(0)
    expect(result.out).toContain("默认撤回最新发布版本: v2.0.6")
    expect(result.out).not.toContain("2.0.7-beta")
  })

  test("refuses a fallback that is itself withdrawn (fail-closed)", () => {
    const { run } = makeRepo(
      { "ellamaka-desktop": ["2.0.5-beta.1"] },
      { desktopTags: ["2.0.5-beta.1", "2.0.5-beta.2"] },
    )
    const result = run("withdraw-release.sh", ["desktop", "--channel", "beta", "--dry-run"])
    expect(result.code).not.toBe(0)
    expect(result.out).toContain("本身已被撤回")
  })

  test("treats an already-withdrawn version as idempotent, not an error", () => {
    const { run } = makeRepo({ "ellamaka-cli": ["2.0.0"] }, { cliTags: ["2.0.0", "2.0.1"] })
    const result = run("withdraw-release.sh", ["cli", "2.0.0"])
    // The script stops before any mutation and names the already-recorded state.
    expect(result.out).toContain("已在 withdrawn-versions.json 中登记")
    expect(result.out).toContain("无需重复撤回")
  })

  test("matches namespaced product tags (a bare <product>-v* prefix finds nothing)", () => {
    // Only namespaced tags exist; resolution succeeding proves the script
    // queries `ellamaka-<product>-v*`, not `<product>-v*`.
    const { run } = makeRepo({}, { cliTags: ["2.0.4", "2.0.5"] })
    const result = run("withdraw-release.sh", ["cli", "--dry-run"])
    expect(result.code).toBe(0)
    expect(result.out).toContain("默认撤回最新发布版本: v2.0.5")
  })

  test("refuses when the channel has no published version", () => {
    const { run } = makeRepo({}, { cliTags: [] })
    const result = run("withdraw-release.sh", ["cli", "--dry-run"])
    expect(result.code).not.toBe(0)
    expect(result.out).toContain("无法撤回")
  })
})

describe("release shells reject the wrong channel vocabulary", () => {
  test("release-desktop.sh refuses --channel and --rc", () => {
    const { run } = makeRepo()
    const channel = run("release-desktop.sh", ["--channel", "beta"])
    expect(channel.code).not.toBe(0)
    expect(channel.out).toContain("不接受 --channel")

    const rc = run("release-desktop.sh", ["--rc"])
    expect(rc.code).not.toBe(0)
    expect(rc.out).toContain("Desktop 没有 rc 渠道")
  })

  test("release-cli.sh refuses --beta", () => {
    const { run } = makeRepo()
    const result = run("release-cli.sh", ["--beta"])
    expect(result.code).not.toBe(0)
    expect(result.out).toContain("CLI 只支持")
  })

  test("both shells capture a positional version and reject a second one", () => {
    const { run } = makeRepo()
    for (const script of ["release-cli.sh", "release-desktop.sh"]) {
      const result = run(script, ["2.0.6", "2.0.7"])
      expect(result.out, script).toContain("重复的版本参数")
    }
  })
})

describe("release engine drives the namespaced tag push", () => {
  test("the plan names the namespaced tag and its tag-push workflow", () => {
    const { run } = makeRepo({}, { cliTags: ["2.0.4"] })
    const result = run("release-cli.sh", ["--rc"])
    expect(result.code).toBe(0)
    // Namespaced tag, not a bare v-prefixed one.
    expect(result.out).toMatch(/tag:\s+ellamaka-cli-v\d+\.\d+\.\d+-rc\.\d+/)
    // The tag push triggers the product workflow.
    expect(result.out).toContain("publish-ellamaka-cli.yml")
  })

  test("--beta selects the beta channel for the desktop product", () => {
    const { run } = makeRepo({}, { desktopTags: ["2.0.4"] })
    const result = run("release-desktop.sh", ["--beta"])
    expect(result.code).toBe(0)
    expect(result.out).toContain("ellamaka-desktop-v")
    expect(result.out).toMatch(/-beta\.\d+/)
    expect(result.out).toContain("publish-ellamaka-desktop.yml")
  })

  test("release-desktop.sh reports --mac-local and --mac-ci modes in dry-run plan", () => {
    const { run } = makeRepo({}, { desktopTags: ["2.0.4"] })
    const localPlan = run("release-desktop.sh", ["--patch", "--mac-local"])
    expect(localPlan.code).toBe(0)
    expect(localPlan.out).toContain("macOS:     local")
    expect(localPlan.out).toContain("tmp-mac-")

    const ciPlan = run("release-desktop.sh", ["--patch", "--mac-ci"])
    expect(ciPlan.code).toBe(0)
    expect(ciPlan.out).toContain("macOS:     ci")
  })
})
