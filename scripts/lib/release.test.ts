import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

// Unit tests for scripts/lib/release.sh helpers. The lib is sourced in a
// fresh bash subprocess per case (top-level `set -euo pipefail` + globals)
// so tests cannot pollute the bun process.

const REPO_ROOT = join(import.meta.dir, "../..")

/**
 * The single process boundary for every shell integration in this file.
 *
 * Environment and working directory are established *inside* the script (as
 * exports and `cd`), not through spawn options, so subprocess execution lives
 * at exactly one place. Each caller decides whether a non-zero exit is a
 * failure or the observation under test.
 */
function runBashRaw(script: string): { code: number; stdout: string; stderr: string } {
  const proc = Bun.spawnSync(["bash", "-c", script])
  return {
    code: proc.exitCode ?? 0,
    stdout: proc.stdout.toString(),
    stderr: proc.stderr.toString(),
  }
}

/** `export` lines for a set of shell variables, JSON-quoted for safety. */
function exportLines(env: Record<string, string>): string {
  return Object.entries(env)
    .map(([k, v]) => `export ${k}=${JSON.stringify(v)}`)
    .join("\n")
}

function runLib(snippet: string, env: Record<string, string>, cwd?: string): string {
  const script = `
    set -euo pipefail
    ${exportLines(env)}
    export REPO_ROOT=${JSON.stringify(REPO_ROOT)}
    ${cwd ? `cd ${JSON.stringify(cwd)}` : ""}
    source "$REPO_ROOT/scripts/lib/release.sh" >/dev/null 2>&1
    ${snippet}
  `
  const proc = runBashRaw(script)
  if (proc.code !== 0) {
    throw new Error(`lib snippet failed: ${proc.stderr.trim()}`)
  }
  return proc.stdout.trim()
}

/**
 * A PATH entry holding a `bun` stub, so `scripts/build.sh` can run its real
 * argument parsing and environment exports without building anything.
 *
 * The stub records every invocation's argv and, for the real build entry,
 * the `ELLAMAKA_CHANNEL` value it was launched with — that is exactly the
 * environment `packages/ellamaka-release/src/cli/build.ts` would receive.
 */
function makeBunStub(): { bin: string; capture: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "ellamaka-build-sh-"))
  const bin = join(dir, "bin")
  const capture = join(dir, "capture")
  mkdirSync(bin)
  mkdirSync(capture)
  writeFileSync(
    join(bin, "bun"),
    [
      "#!/bin/sh",
      'printf "CALL\\n" >> "$CAPTURE/argv"',
      'for a in "$@"; do printf "%s\\n" "$a" >> "$CAPTURE/argv"; done',
      'case "$*" in',
      '  *"build.ts"*) printf "%s" "${ELLAMAKA_CHANNEL-<unset>}" > "$CAPTURE/channel" ;;',
      "esac",
      "exit 0",
      "",
    ].join("\n"),
    { mode: 0o755 },
  )
  return {
    bin,
    capture,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  }
}

/** Parse the stub's recorded argv into one array per invocation. */
function parseInvocations(capture: string): string[][] {
  const calls: string[][] = []
  for (const line of readFileSync(join(capture, "argv"), "utf8").split("\n")) {
    if (line === "CALL") {
      calls.push([])
      continue
    }
    if (line === "") continue
    calls[calls.length - 1]?.push(line)
  }
  return calls
}

/**
 * Run the real `scripts/build.sh` with the `bun` stub on PATH.
 *
 * `cwd` is deliberately a throwaway directory for the generator-path case: the
 * build must resolve its own project root, not the caller's working directory.
 * PATH and cwd ride inside the script so this still funnels through the single
 * process boundary above.
 */
function runBuildSh(
  args: string[],
  env: Record<string, string>,
  cwd: string,
): {
  bin: string
  capture: string
  cleanup: () => void
} {
  const stub = makeBunStub()
  const script = `
    set -euo pipefail
    ${exportLines({ ...env, CAPTURE: stub.capture })}
    export REPO_ROOT=${JSON.stringify(REPO_ROOT)}
    export PATH=${JSON.stringify(`${stub.bin}:/usr/bin:/bin:/usr/sbin:/sbin`)}
    cd ${JSON.stringify(cwd)}
    exec bash "$REPO_ROOT/scripts/build.sh" ${args.map((arg) => JSON.stringify(arg)).join(" ")}
  `
  const proc = runBashRaw(script)
  if (proc.code !== 0) {
    stub.cleanup()
    throw new Error(`build.sh failed: ${proc.stderr.trim()}${proc.stdout.trim()}`)
  }
  return stub
}

describe("release.sh manifest_url", () => {
  test("CLI product resolves the ellamaka/ versioned path", () => {
    const url = runLib('manifest_url "2.0.5-rc.6"', { PRODUCT: "ellamaka-cli" })
    expect(url).toBe("https://download.coursedao.com/ellamaka/v2.0.5-rc.6/manifest.json")
  }, 120_000)

  test("desktop stable resolves the ellamaka-desktop/ versioned path", () => {
    const url = runLib('manifest_url "2.0.6"', { PRODUCT: "ellamaka-desktop", CHANNEL: "stable" })
    expect(url).toBe("https://download.coursedao.com/ellamaka-desktop/v2.0.6/manifest.json")
  }, 120_000)

  test("desktop beta resolves the ellamaka-desktop/beta/ versioned path", () => {
    const url = runLib('manifest_url "2.0.5-beta.1"', { PRODUCT: "ellamaka-desktop", CHANNEL: "beta" })
    expect(url).toBe("https://download.coursedao.com/ellamaka-desktop/beta/v2.0.5-beta.1/manifest.json")
  }, 120_000)

  test("desktop defaults to the stable root when CHANNEL is unset", () => {
    const url = runLib('manifest_url "2.0.6"', { PRODUCT: "ellamaka-desktop" })
    expect(url).toBe("https://download.coursedao.com/ellamaka-desktop/v2.0.6/manifest.json")
  }, 120_000)

  test("desktop accepts an explicit channel overriding the ambient CHANNEL", () => {
    const url = runLib('manifest_url "2.0.5-beta.2" "beta"', {
      PRODUCT: "ellamaka-desktop",
      CHANNEL: "stable",
    })
    expect(url).toBe("https://download.coursedao.com/ellamaka-desktop/beta/v2.0.5-beta.2/manifest.json")
  }, 120_000)
})

function withReleaseTags<T>(run: (root: string) => T): T {
  const root = mkdtempSync(join(tmpdir(), "ellamaka-release-tags-"))
  try {
    const result = runBashRaw(`
      set -euo pipefail
      ${exportLines({ TAG_FIXTURE: root })}
      unset GIT_DIR GIT_WORK_TREE GIT_COMMON_DIR GIT_INDEX_FILE
      git -C "$TAG_FIXTURE" init -q
      git -C "$TAG_FIXTURE" -c user.name=Fixture -c user.email=fixture@example.test \
        -c commit.gpgsign=false -c core.hooksPath=/dev/null commit --allow-empty -qm fixture
      for version in 2.0.0 2.1.0 2.1.0-beta.1 2.1.0-beta.2; do
        git -C "$TAG_FIXTURE" -c tag.gpgSign=false tag "ellamaka-desktop-v$version"
      done
    `)
    expect(result.code, result.stderr).toBe(0)
    return run(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

describe("release.sh cross-channel oracle", () => {
  test("beta records stay visible to highest_released_tag while a stable release runs", () => {
    const out = withReleaseTags((root) =>
      runLib(
        `
          export REPO_ROOT="$TAG_FIXTURE"
          curl() { case "$*" in *"/beta/v2.1.0-beta.1/"*) printf 200 ;; *) printf 404 ;; esac; }
          highest_released_tag ellamaka-desktop beta
        `,
        { PRODUCT: "ellamaka-desktop", CHANNEL: "stable", TAG_FIXTURE: root },
      ),
    )
    expect(out).toBe("2.1.0-beta.1")
  })

  test("stable records stay visible to highest_released_tag while a beta release runs", () => {
    const out = withReleaseTags((root) =>
      runLib(
        `
          export REPO_ROOT="$TAG_FIXTURE"
          curl() { case "$*" in *"/ellamaka-desktop/v2.0.0/"*) printf 200 ;; *) printf 404 ;; esac; }
          highest_released_tag ellamaka-desktop stable
        `,
        { PRODUCT: "ellamaka-desktop", CHANNEL: "beta", TAG_FIXTURE: root },
      ),
    )
    expect(out).toBe("2.0.0")
  })
})

describe("release.sh bump_commit_subject", () => {
  test("CLI rc carries the product and version without channel suffix", () => {
    const subject = runLib("bump_commit_subject", {
      PRODUCT: "ellamaka-cli",
      VERSION: "2.0.5-rc.6",
      CHANNEL_LABEL: "stable",
    })
    expect(subject).toBe("chore(release): bump ellamaka-cli to 2.0.5-rc.6")
  }, 120_000)

  test("desktop stable has no channel suffix", () => {
    const subject = runLib("bump_commit_subject", {
      PRODUCT: "ellamaka-desktop",
      VERSION: "2.0.6",
      CHANNEL_LABEL: "stable",
    })
    expect(subject).toBe("chore(release): bump ellamaka-desktop to 2.0.6")
  }, 120_000)

  test("desktop beta is annotated with the channel", () => {
    const subject = runLib("bump_commit_subject", {
      PRODUCT: "ellamaka-desktop",
      VERSION: "2.0.5-beta.1",
      CHANNEL_LABEL: "beta",
    })
    expect(subject).toBe("chore(release): bump ellamaka-desktop to 2.0.5-beta.1 (beta)")
  }, 120_000)
})

describe("build.sh release channel guard", () => {
  test("the CLI channel export is skipped in release mode", () => {
    // build-env (D-03) derives the release channel from the version shape and
    // fail-closes on contradiction; exporting the dev default ("main") broke
    // every CLI release build. Proven by launching the real build.sh and
    // reading the ELLAMAKA_CHANNEL its build entry actually received.
    const dev = runBuildSh(["cli"], {}, REPO_ROOT)
    try {
      expect(readFileSync(join(dev.capture, "channel"), "utf8")).toBe("main")
    } finally {
      dev.cleanup()
    }

    const release = runBuildSh(["cli"], { ELLAMAKA_RELEASE: "true" }, REPO_ROOT)
    try {
      expect(readFileSync(join(release.capture, "channel"), "utf8")).toBe("<unset>")
    } finally {
      release.cleanup()
    }
  }, 120_000)

  test("dsh closure generator resolves through PROJECT_ROOT", () => {
    // The generator locates its own package root, but bun resolves the script
    // argument against the caller's cwd: a repo-relative path failed every
    // invocation from outside the repo root. Run build.sh from a throwaway cwd
    // and check the argv the generator was actually launched with.
    const elsewhere = mkdtempSync(join(tmpdir(), "ellamaka-build-cwd-"))
    const build = runBuildSh(["cli"], {}, elsewhere)
    try {
      const invoked = parseInvocations(build.capture)
        .map((call) => call[0])
        .filter((script): script is string => typeof script === "string")
      const generators = invoked.filter((script) => script.includes("packages/ellamaka-cordis/script/"))
      expect(generators).toHaveLength(1)
      for (const script of generators) {
        expect(script.startsWith(join(REPO_ROOT, "packages/ellamaka-cordis/script/"))).toBe(true)
      }
    } finally {
      build.cleanup()
      rmSync(elsewhere, { recursive: true, force: true })
    }
  }, 120_000)
})

describe("release shell positional version", () => {
  test("both shells capture a positional [version] argument", () => {
    // usage 承诺 `[version]` 位置参数（lib 的显式版本链路：渠道自动推断 +
    // version-line 单调校验都依赖它）。desktop 壳曾漏接该分支，任何版本参数
    // 都被当"未知选项"拒绝。Admitting a positional version and rejecting a
    // second one proves the branch is real, without reading the shell text.
    for (const shell of ["scripts/release-cli.sh", "scripts/release-desktop.sh"]) {
      const result = runBashRaw(`exec bash ${JSON.stringify(join(REPO_ROOT, shell))} 2.0.6 2.0.7`)
      expect(result.stderr).toContain("重复的版本参数")
    }
  }, 120_000)
})

describe("product release npm separation", () => {
  /** A minimal repo tree the version bump can write to. */
  function makeReleaseTree(): { root: string; cleanup: () => void } {
    const root = mkdtempSync(join(tmpdir(), "ellamaka-release-tree-"))
    const manifests: Record<string, string> = {
      "package.json": "2.0.4",
      "packages/ellamaka-cli/package.json": "2.0.4",
      "packages/ellamaka-desktop/package.json": "2.0.4",
      "packages/ellamaka-core/package.json": "2.0.4",
      "packages/plugin/package.json": "1.7.0",
    }
    for (const [file, version] of Object.entries(manifests)) {
      const path = join(root, file)
      mkdirSync(join(path, ".."), { recursive: true })
      writeFileSync(path, JSON.stringify({ name: file, version }, null, 2) + "\n")
    }
    return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) }
  }

  function versionOf(root: string, file: string): string {
    const text = readFileSync(join(root, file), "utf8")
    return (JSON.parse(text) as { version: string }).version
  }

  test("the product bump mirrors internal packages but never the standalone npm plugin", () => {
    // Product releases write the product anchor and mirror the pure base into
    // root + internal workspace support packages. @wopal/ellamaka-plugin is a
    // public npm package with its own SemVer line, so it must stay untouched —
    // proven by running the real bump helper against a real tree.
    const tree = makeReleaseTree()
    try {
      runLib(`bump_package_versions "$TREE" "2.0.5" "2.0.5" "cli" "true"`, { TREE: tree.root })
      expect(versionOf(tree.root, "package.json")).toBe("2.0.5")
      expect(versionOf(tree.root, "packages/ellamaka-cli/package.json")).toBe("2.0.5")
      expect(versionOf(tree.root, "packages/ellamaka-core/package.json")).toBe("2.0.5")
      expect(versionOf(tree.root, "packages/plugin/package.json")).toBe("1.7.0")
      // The untouched product anchor stays at its pinned version.
      expect(versionOf(tree.root, "packages/ellamaka-desktop/package.json")).toBe("2.0.4")
    } finally {
      tree.cleanup()
    }
  })

  test("a bump without a root raise leaves the dependents line alone", () => {
    const tree = makeReleaseTree()
    try {
      runLib(`bump_package_versions "$TREE" "2.0.5-rc.1" "2.0.5" "cli" "false"`, { TREE: tree.root })
      expect(versionOf(tree.root, "packages/ellamaka-cli/package.json")).toBe("2.0.5-rc.1")
      expect(versionOf(tree.root, "package.json")).toBe("2.0.4")
      expect(versionOf(tree.root, "packages/ellamaka-core/package.json")).toBe("2.0.4")
    } finally {
      tree.cleanup()
    }
  })

  test("product release workflows do not own npm publishing", async () => {
    const cliWorkflow = await Bun.file(join(REPO_ROOT, ".github/workflows/publish-ellamaka-cli.yml")).text()
    const desktopWorkflow = await Bun.file(join(REPO_ROOT, ".github/workflows/publish-ellamaka-desktop.yml")).text()

    expect(cliWorkflow).not.toContain("publish-npm.ts")
    expect(desktopWorkflow).not.toContain("publish-npm.ts")
  })

  test("standalone npm release entry and workflow exist", async () => {
    expect(await Bun.file(join(REPO_ROOT, "scripts/release-npm.sh")).exists()).toBe(true)
    expect(await Bun.file(join(REPO_ROOT, ".github/workflows/publish-ellamaka-npm.yml")).exists()).toBe(true)
  })
})

describe("release.sh confirm model", () => {
  function runShell(snippet: string, env: Record<string, string>): { out: string; code: number } {
    const exports = Object.entries(env)
      .map(([k, v]) => `export ${k}=${JSON.stringify(v)}`)
      .join("\n")
    const script = `
      set -euo pipefail
      ${exports}
      export REPO_ROOT=${JSON.stringify(REPO_ROOT)}
      source "$REPO_ROOT/scripts/lib/release.sh" >/dev/null 2>&1
      ${snippet}
    `
    const proc = Bun.spawnSync(["bash", "-c", script])
    return { out: proc.stdout.toString().trim() + "\n" + proc.stderr.toString().trim(), code: proc.exitCode }
  }

  test("confirm_release_gate: --yes proceeds, non-interactive without --yes aborts", () => {
    // confirm_release_gate 的非交互 fail-closed 与 --yes 直通行 —— 发布前的
    // 最后人工门禁（对齐 wopal-cli bump-release）。stdout+stderr 合并断言。
    // 120s 超时：工作区在外置磁盘上，source lib 的 IO 耗时波动可达 7s+。
    const proceed = runShell(`confirm_release_gate; echo "rc=$?"`, {
      PRODUCT: "ellamaka-cli",
      VERSION: "2.0.9",
      ASSUME_YES: "true",
    })
    expect(proceed.code).toBe(0)
    expect(proceed.out).toContain("rc=0")

    const aborted = runShell(`confirm_release_gate; echo "rc=$?" </dev/null`, {
      PRODUCT: "ellamaka-cli",
      VERSION: "2.0.9",
      ASSUME_YES: "false",
    })
    expect(aborted.code).toBe(1)
    expect(aborted.out).toContain("非交互终端")
  }, 120_000)
})
