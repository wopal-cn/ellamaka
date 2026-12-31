import { spyOn } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

export function git(cwd: string, ...args: string[]) {
  const result = Bun.spawnSync(["git", "-c", "init.defaultBranch=main", "-C", cwd, ...args], {
    env: {
      PATH: process.env.PATH,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_AUTHOR_NAME: "Fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.test",
      GIT_COMMITTER_NAME: "Fixture",
      GIT_COMMITTER_EMAIL: "fixture@example.test",
    },
  })
  if (result.exitCode !== 0) throw new Error(result.stderr.toString())
  return result.stdout.toString().trim()
}

export function cliFixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ellamaka-dev-cli-")))
  const space = join(root, "space")
  mkdirSync(join(space, ".wopal-space"), { recursive: true })
  const repo = {
    space,
    common: join(space, "projects", "ellamaka", ".git"),
    checkout: join(space, "projects", "ellamaka"),
  }
  return { root, space, repo, [Symbol.dispose]: () => rmSync(root, { recursive: true, force: true }) }
}

export async function capture<T>(work: () => Promise<T>) {
  const logs: string[] = []
  const errors: string[] = []
  const log = spyOn(console, "log").mockImplementation((...args) => {
    logs.push(args.map(String).join(" "))
  })
  const error = spyOn(console, "error").mockImplementation((...args) => {
    errors.push(args.map(String).join(" "))
  })
  try {
    const value = await work()
    return { value, logs, errors }
  } finally {
    log.mockRestore()
    error.mockRestore()
  }
}
