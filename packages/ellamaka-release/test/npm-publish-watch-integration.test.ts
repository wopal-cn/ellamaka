import { expect, test } from "bun:test"
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join, resolve } from "path"
import { spawnSync } from "child_process"

const root = resolve(import.meta.dir, "..", "..", "..")

/**
 * `--no-watch` may skip the wait but never the outcome. A run that already
 * finished must decide the exit code, and one still running must be reported
 * as unverified — announcing a pushed tag as released is what this guards.
 */
test.each([
  { state: "completed", conclusion: "success", code: 0, expected: /workflow .* succeeded/ },
  { state: "completed", conclusion: "failure", code: 1, expected: /concluded failure/ },
  { state: "in_progress", conclusion: "", code: 0, expected: /UNVERIFIED/ },
])("--no-watch reports a $state workflow as $conclusion", ({ state, conclusion, code, expected }) => {
  const temp = mkdtempSync(join(tmpdir(), "ellamaka-release-watch-"))
  const repo = join(temp, "repo")
  const bin = join(temp, "bin")
  mkdirSync(repo)
  mkdirSync(bin)
  const env = {
    ...process.env,
    HOME: temp,
    GIT_CONFIG_NOSYSTEM: "1",
    PATH: `${bin}:${process.env.PATH}`,
    CALL_LOG: join(temp, "calls"),
    GH_STATE: state,
    GH_CONCLUSION: conclusion,
  }
  const run = (cmd: string, args: string[], cwd = repo) => {
    const result = spawnSync(cmd, args, { cwd, env, encoding: "utf8" })
    if (result.status !== 0) throw new Error(`${cmd} ${args.join(" ")}: ${result.stderr}`)
    return result.stdout
  }
  try {
    for (const dir of ["scripts", "packages/sdk/js", "packages/plugin", "packages/ellamaka-release/src/cli"])
      mkdirSync(join(repo, dir), { recursive: true })
    copyFileSync(join(root, "scripts/release-npm.sh"), join(repo, "scripts/release-npm.sh"))
    symlinkSync(join(root, "node_modules"), join(repo, "node_modules"))
    writeFileSync(join(repo, "packages/sdk/js/package.json"), '{"name":"@wopal/ellamaka-sdk","version":"2.0.11"}\n')
    writeFileSync(join(repo, "packages/plugin/package.json"), '{"name":"@wopal/ellamaka-plugin","version":"2.0.8"}\n')
    writeFileSync(join(repo, "bun.lock"), "fixture\n")
    writeFileSync(join(bin, "bun"), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$CALL_LOG"\n', { mode: 0o755 })
    // Minimal gh double: `auth status` succeeds, `run list` returns one id, and
    // `run view` reports the state under test.
    writeFileSync(
      join(bin, "gh"),
      "#!/bin/sh\n" +
        'case "$1 $2" in\n' +
        '  "auth status") exit 0;;\n' +
        '  "run list") echo 12345; exit 0;;\n' +
        '  "run view") printf "%s\\t%s\\n" "$GH_STATE" "${GH_CONCLUSION:--}"; exit 0;;\n' +
        "esac\n" +
        "exit 0\n",
      { mode: 0o755 },
    )
    run("git", ["init", "--bare", join(temp, "remote.git")], temp)
    run("git", ["init", "-b", "main"])
    run("git", ["config", "user.name", "Test"])
    run("git", ["config", "user.email", "test@example.invalid"])
    run("git", ["add", "."])
    run("git", ["commit", "-m", "fixture"])
    run("git", ["remote", "add", "origin", join(temp, "remote.git")])
    run("git", ["push", "-u", "origin", "main"])

    const result = spawnSync(
      "bash",
      ["scripts/release-npm.sh", "--confirm", "--yes", "--no-watch", "--package", "@wopal/ellamaka-sdk"],
      { cwd: repo, env, encoding: "utf8" },
    )
    expect(result.status).toBe(code)
    expect(result.stdout + result.stderr).toMatch(expected)
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
})
