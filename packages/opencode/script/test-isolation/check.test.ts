import { expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { resolveTempRoot } from "../../../ellamaka-core/test/lib/temp-root"
import { runCheckCli } from "./check"

const BASELINE = ".ci/test-isolation-baseline.json"

type Files = Record<string, string>

const TISO010_ENTRY = {
  rule: "TISO010",
  file: "packages/demo/src/read.test.ts",
  detail: "packages/demo/src/thing.ts",
  count: 1,
} as const

async function makeRepo(extra: Files = {}): Promise<string> {
  const root = await mkdtemp(path.join(resolveTempRoot(), "seed-rule-"))
  const files: Files = {
    "package.json": JSON.stringify({ name: "seed-root", private: true }),
    "packages/demo/package.json": JSON.stringify({ name: "@wopal/demo", scripts: { test: "bun test" } }),
    "packages/demo/src/thing.ts": "export const value = true\n",
    "packages/demo/src/read.test.ts": [
      'const source = await Bun.file(new URL("./thing.ts", import.meta.url)).text()',
      'expect(source).toContain("value")',
    ].join("\n"),
    [BASELINE]: JSON.stringify({ version: 1, entries: [] }, null, 2) + "\n",
    ...extra,
  }
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(root, relative)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, content)
  }
  return root
}

async function readBaseline(root: string): Promise<string> {
  return readFile(path.join(root, BASELINE), "utf8")
}

function baselineWith(entries: unknown[]): string {
  return JSON.stringify({ version: 1, entries }, null, 2) + "\n"
}

async function withRepo(run: (root: string) => Promise<void>, extra: Files = {}) {
  const root = await makeRepo(extra)
  try {
    await run(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test("--seed-rule appends the rule's existing violations exactly once", async () => {
  await withRepo(async (root) => {
    const result = await runCheckCli(["--seed-rule", "TISO010"], root)
    expect(result.exitCode).toBe(0)

    const seeded = JSON.parse(await readBaseline(root))
    expect(seeded.version).toBe(1)
    expect(seeded.seededRules).toEqual(["TISO010"])
    expect(seeded.entries).toEqual([TISO010_ENTRY])

    // A second seed of the same rule must fail without touching the file.
    const afterFirst = await readBaseline(root)
    const second = await runCheckCli(["--seed-rule", "TISO010"], root)
    expect(second.exitCode).toBe(1)
    expect(await readBaseline(root)).toBe(afterFirst)
  })
})

test("--seed-rule stays permanently locked after the rule's debt is paid down to zero", async () => {
  await withRepo(async (root) => {
    // 1. Seed TISO010 once.
    expect((await runCheckCli(["--seed-rule", "TISO010"], root)).exitCode).toBe(0)

    // 2. Fix the violation and shrink the baseline to zero via --fix.
    await writeFile(path.join(root, "packages/demo/src/read.test.ts"), "expect(1).toBe(1)\n")
    expect((await runCheckCli(["--fix"], root)).exitCode).toBe(0)
    const paidDown = JSON.parse(await readBaseline(root))
    expect(paidDown.entries).toEqual([])
    expect(paidDown.seededRules).toEqual(["TISO010"])

    // 3. Re-introduce a TISO010 violation and attempt to re-seed: must fail.
    await writeFile(
      path.join(root, "packages/demo/src/read.test.ts"),
      [
        'const source = await Bun.file(new URL("./thing.ts", import.meta.url)).text()',
        'expect(source).toContain("value")',
      ].join("\n"),
    )
    const beforeReseed = await readBaseline(root)
    const reseed = await runCheckCli(["--seed-rule", "TISO010"], root)
    expect(reseed.exitCode).toBe(1)
    expect(reseed.output).toContain("already seeded once")
    expect(await readBaseline(root)).toBe(beforeReseed)
  })
})

test("--seed-rule with zero initial violations still locks the rule against a second run", async () => {
  await withRepo(
    async (root) => {
      const first = await runCheckCli(["--seed-rule", "TISO010"], root)
      expect(first.exitCode).toBe(0)
      const afterFirst = await readBaseline(root)
      expect(JSON.parse(afterFirst).seededRules).toEqual(["TISO010"])

      const second = await runCheckCli(["--seed-rule", "TISO010"], root)
      expect(second.exitCode).toBe(1)
      expect(await readBaseline(root)).toBe(afterFirst)
    },
    { "packages/demo/src/read.test.ts": "expect(1).toBe(1)\n" },
  )
})

test("--seed-rule rejects a rule that already has baseline entries", async () => {
  await withRepo(
    async (root) => {
      const before = await readBaseline(root)
      const result = await runCheckCli(["--seed-rule", "TISO010"], root)
      expect(result.exitCode).toBe(1)
      expect(await readBaseline(root)).toBe(before)
    },
    { [BASELINE]: baselineWith([TISO010_ENTRY]) },
  )
})

test("--seed-rule rejects an unregistered rule", async () => {
  await withRepo(async (root) => {
    const before = await readBaseline(root)
    const result = await runCheckCli(["--seed-rule", "TISO999"], root)
    expect(result.exitCode).toBe(1)
    expect(await readBaseline(root)).toBe(before)
  })
})

test("--seed-rule refuses a meta rule that is not a seedable source rule", async () => {
  await withRepo(async (root) => {
    const before = await readBaseline(root)
    const result = await runCheckCli(["--seed-rule", "TISO007"], root)
    expect(result.exitCode).toBe(1)
    expect(await readBaseline(root)).toBe(before)
  })
})

test("--seed-rule rejects a seed when another rule gained a new violation", async () => {
  await withRepo(
    async (root) => {
      const before = await readBaseline(root)
      const result = await runCheckCli(["--seed-rule", "TISO010"], root)
      expect(result.exitCode).toBe(1)
      expect(await readBaseline(root)).toBe(before)
    },
    { "packages/demo/src/skip.test.ts": 'test.only("hidden", () => {})\n' },
  )
})

test("--seed-rule rejects mixing with --fix or --files", async () => {
  await withRepo(async (root) => {
    const before = await readBaseline(root)
    for (const extra of [
      ["--fix"],
      ["--files", "packages/demo/src/read.test.ts"],
    ]) {
      const result = await runCheckCli(["--seed-rule", "TISO010", ...extra], root)
      expect(result.exitCode, extra.join(" ")).toBe(1)
      expect(await readBaseline(root)).toBe(before)
    }
  })
})

test("--seed-rule preserves existing entries of other rules verbatim", async () => {
  const envEntry = {
    rule: "TISO002",
    file: "packages/demo/src/env.test.ts",
    detail: "process.env.WOPAL_X",
    count: 1,
  }
  await withRepo(
    async (root) => {
      const result = await runCheckCli(["--seed-rule", "TISO010"], root)
      expect(result.exitCode).toBe(0)

      const seeded = JSON.parse(await readBaseline(root))
      expect(seeded.entries[0]).toEqual(envEntry)
      expect(seeded.entries.filter((entry: { rule: string }) => entry.rule === "TISO010")).toEqual([TISO010_ENTRY])
    },
    {
      "packages/demo/src/env.test.ts": 'process.env.WOPAL_X = "1"\n',
      [BASELINE]: baselineWith([envEntry]),
    },
  )
})

test("--fix still refuses to grow the baseline", async () => {
  await withRepo(async (root) => {
    const before = await readBaseline(root)
    const result = await runCheckCli(["--fix"], root)
    expect(result.exitCode).toBe(1)
    expect(await readBaseline(root)).toBe(before)
  })
})

const TWO_SOURCE_READS = [
  'const first = await Bun.file(new URL("./thing.ts", import.meta.url)).text()',
  'expect(first).toContain("value")',
  'const second = await Bun.file(new URL("./thing.ts", import.meta.url)).text()',
  'expect(second).toContain("value")',
].join("\n")

const TWO_READ_ENTRY = {
  rule: "TISO010",
  file: "packages/demo/src/two.test.ts",
  detail: "packages/demo/src/thing.ts",
  count: 1,
} as const

test("--files blocks a new violation in a selected test file without touching the baseline", async () => {
  await withRepo(async (root) => {
    const before = await readBaseline(root)
    const result = await runCheckCli(["--files", "packages/demo/src/read.test.ts"], root)
    expect(result.exitCode).toBe(1)
    expect(result.output).toContain("TISO010")
    expect(result.output).toContain("packages/demo/src/read.test.ts")
    expect(await readBaseline(root)).toBe(before)
  })
})

test("--files allows a violation already recorded in the baseline", async () => {
  await withRepo(
    async (root) => {
      const before = await readBaseline(root)
      const result = await runCheckCli(["--files", "packages/demo/src/read.test.ts"], root)
      expect(result.exitCode).toBe(0)
      expect(result.output).not.toContain("NEW")
      expect(await readBaseline(root)).toBe(before)
    },
    { [BASELINE]: baselineWith([TISO010_ENTRY]) },
  )
})

test("--files blocks when a selected file exceeds its baseline count", async () => {
  await withRepo(
    async (root) => {
      const before = await readBaseline(root)
      const result = await runCheckCli(["--files", "packages/demo/src/two.test.ts"], root)
      expect(result.exitCode).toBe(1)
      expect(result.output).toContain("TISO010")
      expect(await readBaseline(root)).toBe(before)
    },
    {
      "packages/demo/src/two.test.ts": TWO_SOURCE_READS,
      [BASELINE]: baselineWith([TWO_READ_ENTRY]),
    },
  )
})

test("--files ignores stale baseline entries for files outside the selected set", async () => {
  const staleEntry = {
    rule: "TISO001",
    file: "packages/demo/src/other.test.ts",
    detail: "mock.module(x)",
    count: 1,
  }
  await withRepo(
    async (root) => {
      const before = await readBaseline(root)
      const result = await runCheckCli(["--files", "packages/demo/src/clean.test.ts"], root)
      expect(result.exitCode).toBe(0)
      expect(result.output).not.toContain("STALE")
      expect(result.output).not.toContain("TISO007")
      expect(await readBaseline(root)).toBe(before)
    },
    {
      "packages/demo/src/clean.test.ts": "expect(1).toBe(1)\n",
      [BASELINE]: baselineWith([staleEntry]),
    },
  )
})

test("--files ignores deleted and non-test paths", async () => {
  await withRepo(async (root) => {
    const before = await readBaseline(root)
    const result = await runCheckCli(
      ["--files", "packages/demo/src/missing.test.ts", "packages/demo/src/thing.ts"],
      root,
    )
    expect(result.exitCode).toBe(0)
    // Nothing was scanned, so the gate must say so instead of claiming the
    // selected files are clean: a false "satisfied" report would hide that
    // zero rules ran.
    expect(result.output).toContain("skipped")
    expect(result.output).not.toContain("all test isolation rules satisfied")
    expect(await readBaseline(root)).toBe(before)
  })
})

test("--files reports a fixture code file as skipped instead of satisfied", async () => {
  const helper = "packages/demo/test/fixtures/helper.ts"
  await withRepo(
    async (root) => {
      const before = await readBaseline(root)
      const result = await runCheckCli(["--files", helper], root)
      expect(result.exitCode).toBe(0)
      // `--files` runs file-level rules on test files only; a helper does not
      // match isTestFile(), so the honest report is "nothing applicable". The
      // helper's reachability is the full scan's package-level TISO009 job,
      // which is why the pre-commit hook routes such a file to the full scan.
      expect(result.output).toContain("0 applicable test files; skipped")
      expect(result.output).not.toContain("all test isolation rules satisfied")
      expect(await readBaseline(root)).toBe(before)
    },
    { [helper]: "export const helper = 1\n" },
  )
})

test("--files skips the package-level TISO009 rule that the full gate reports", async () => {
  const globalTest = [
    'import { Global } from "@wopal/ellamaka-core/global"',
    "void Global.Path.wopalHome",
  ].join("\n")
  await withRepo(
    async (root) => {
      const full = await runCheckCli([], root)
      expect(full.exitCode).toBe(1)
      expect(full.output).toContain("TISO009")

      const local = await runCheckCli(["--files", "packages/demo/src/global.test.ts"], root)
      expect(local.exitCode).toBe(0)
      expect(local.output).not.toContain("TISO009")
    },
    {
      "packages/demo/src/global.test.ts": globalTest,
      [BASELINE]: baselineWith([TISO010_ENTRY]),
    },
  )
})

test("--files cannot be combined with --fix", async () => {
  await withRepo(async (root) => {
    const before = await readBaseline(root)
    const result = await runCheckCli(["--files", "packages/demo/src/read.test.ts", "--fix"], root)
    expect(result.exitCode).toBe(1)
    expect(result.output).toContain("--files cannot be combined with --fix")
    expect(await readBaseline(root)).toBe(before)
  })
})

test("--files requires at least one path", async () => {
  await withRepo(async (root) => {
    const result = await runCheckCli(["--files"], root)
    expect(result.exitCode).toBe(1)
    expect(result.output).toContain("--files requires at least one path")
  })
})
// A file's layer must not depend on which entry point asks. `--files` briefly
// looked for the manifest in the file's own directory (`test/package.json`),
// found nothing, and reported every derived integration file as unit — nine
// false TISO004 violations that only appeared at commit time. Both entry points
// now converge on the same package-level discovery; this locks that in.
test("--files and the full scan reach the same layer verdict for a manifest-listed integration file", async () => {
  const integrationTest = 'Bun.spawn(["bun", "worker.ts"])\n'
  const files: Files = {
    "packages/demo/package.json": JSON.stringify({
      name: "@wopal/demo",
      scripts: { "test:integration": "bun test test/derived.test.ts" },
    }),
    "packages/demo/test/derived.test.ts": integrationTest,
    "packages/demo/test/unit.test.ts": integrationTest,
  }
  await withRepo(async (root) => {
    const full = await runCheckCli([], root)
    // Full scan: the manifest-listed file is integration (exempt), the plain
    // unit file is not.
    expect(full.output).toContain("TISO004  packages/demo/test/unit.test.ts")

    const local = await runCheckCli(["--files", "packages/demo/test/derived.test.ts"], root)
    expect(local.exitCode).toBe(0)
    expect(local.output).not.toContain("TISO004")

    const localUnit = await runCheckCli(["--files", "packages/demo/test/unit.test.ts"], root)
    expect(localUnit.exitCode).toBe(1)
    expect(localUnit.output).toContain("TISO004")
  }, files)
})
