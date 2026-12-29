import { expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { resolveTempRoot } from "../../../ellamaka-core/test/lib/temp-root"

const packageRoot = path.resolve(import.meta.dir, "../../../opencode")

async function testProcess(root: string, filename: string, source: string, cwd = packageRoot) {
  const fixture = path.join(root, filename)
  await writeFile(fixture, source)
  return spawnSync(process.execPath, ["test", "--preload", "./test/preload.ts", fixture], {
    cwd,
    env: { ...process.env, TMPDIR: root },
    encoding: "utf8",
    timeout: 15_000,
  })
}

const owners = [
  { name: "opencode", cwd: packageRoot },
  { name: "ellamaka-devtools", cwd: path.resolve(import.meta.dir, "../..") },
]

test.each(owners)("$name preload removes its run root on early exit", async ({ cwd }) => {
  const root = await mkdtemp(path.join(resolveTempRoot(), "preload-exit-"))
  try {
    const child = await testProcess(
      root,
      "early-exit.test.ts",
      [
        'import { existsSync } from "node:fs"',
        'import path from "node:path"',
        'const tmp = process.env.TMPDIR ?? ""',
        'process.exit(path.basename(tmp).startsWith("ellamaka-test-run-") && existsSync(tmp) ? 23 : 24)',
      ].join("\n"),
      cwd,
    )
    expect(child.status, child.stderr || child.error?.message).toBe(23)
    const leftover = (await readdir(root)).filter((name) => name.startsWith("ellamaka-test-run-"))
    expect(leftover).toEqual([])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test.each(owners)("$name preload reaps only marked run roots abandoned by SIGKILL", async ({ cwd }) => {
  const root = await mkdtemp(path.join(resolveTempRoot(), "preload-kill-"))
  try {
    const killed = await testProcess(root, "killed.test.ts", 'process.kill(process.pid, "SIGKILL")\n', cwd)
    expect(killed.signal, killed.stderr || killed.error?.message).toBe("SIGKILL")
    const abandoned = (await readdir(root)).filter((name) => name.startsWith("ellamaka-test-run-"))
    expect(abandoned).toHaveLength(1)

    // A directory that only shares the run-root prefix is not ours.
    const foreign = path.join(root, "ellamaka-test-run-999999-foreign")
    await mkdir(foreign)
    await writeFile(path.join(foreign, "keep"), "untouched")

    // A correctly marked run root owned by a still-running PID is also owned
    // by someone else, even if it is in the same temporary root.
    const activeName = `ellamaka-test-run-${process.pid}-AbCd12`
    const active = path.join(root, activeName)
    await mkdir(active)
    await writeFile(path.join(active, ".ellamaka-test-run-owner"), String(process.pid))

    const next = await testProcess(root, "next.test.ts", "process.exit(23)\n", cwd)
    expect(next.status, next.stderr || next.error?.message).toBe(23)
    const roots = (await readdir(root)).filter((name) => name.startsWith("ellamaka-test-run-"))
    expect(roots.sort()).toEqual([path.basename(foreign), activeName].sort())
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
