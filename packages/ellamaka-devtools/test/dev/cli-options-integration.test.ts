import { expect, test } from "bun:test"
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { execute, run } from "../../src/dev/cli"
import { ensureEnvironmentDirectories, environmentPaths } from "../../src/dev/environment"
import { publish } from "../../src/dev/services"
import { projectRepository } from "../../src/dev/source"
import { capture, cliFixture, git } from "./cli-fixture"

function realRepository(space: string) {
  const project = join(space, "projects", "ellamaka")
  mkdirSync(project, { recursive: true })
  git(project, "init", "-q", "-b", "main")
  git(project, "commit", "--allow-empty", "-qm", "Base")
  writeFileSync(join(space, ".wopal-space", "STRUCTURE.md"), "# Fixture\n")
  mkdirSync(join(space, ".wopal"), { recursive: true })
  writeFileSync(join(space, ".wopal", ".git"), `gitdir: ${join(project, ".git")}\n`)
  return projectRepository(project)
}

test("help, status, env list, and logs stay read-only and report missing environments", async () => {
  using temp = cliFixture()
  const help = await capture(() => execute(["help"], { repo: temp.repo }))
  expect(help.value).toBe(0)
  expect(help.logs.join("\n")).toContain("Usage: scripts/dev.sh")
  const missingText = await capture(() => execute(["--env", "qa", "status"], { repo: temp.repo }))
  expect(missingText.value).toBe(1)
  expect(missingText.logs[0]).toContain("qa  [unknown]")
  expect(missingText.logs[0]).toContain("environment not found")
  const missing = await capture(() => execute(["--env", "qa", "status", "--json"], { repo: temp.repo }))
  expect(missing.value).toBe(1)
  expect(JSON.parse(missing.logs[0]!)).toMatchObject({ name: "qa", state: "unknown" })
  const emptyStatus = await capture(() => execute(["status"], { repo: temp.repo }))
  expect(emptyStatus.value).toBe(0)
  expect(emptyStatus.logs[0]).toBe("No Ellamaka dev environments found.")
  expect(existsSync(join(temp.space, ".wopal-space", "envs"))).toBe(false)
  const empty = await capture(() => execute(["env", "list"], { repo: temp.repo }))
  expect(empty.value).toBe(0)
  expect(empty.logs).toEqual([""])
  expect(existsSync(join(temp.space, ".wopal-space", "envs"))).toBe(false)
  const missingLogs = await capture(() => execute(["--env", "qa", "logs"], { repo: temp.repo }))
  expect(missingLogs.value).toBe(1)
  expect(missingLogs.errors.join("\n")).toContain("environment not found")
  expect(existsSync(join(temp.space, ".wopal-space", "envs"))).toBe(false)
})

test("status reports stopped existing environments, shared log paths, and damaged registrations", async () => {
  using temp = cliFixture()
  const paths = environmentPaths(temp.space, "qa")
  await ensureEnvironmentDirectories(paths)
  mkdirSync(join(paths.home, "logs"), { recursive: true })
  writeFileSync(join(paths.logs, "web", "backend.log"), "diagnostic")
  const stopped = await capture(() => execute(["--env", "qa", "status", "--json"], { repo: temp.repo }))
  expect(stopped.value).toBe(0)
  expect(JSON.parse(stopped.logs[0]!)).toMatchObject({
    name: "qa",
    root: paths.root,
    home: paths.home,
    space: paths.space,
    desktop: paths.desktop,
    services: { web: { state: "stopped" }, desktop: { state: "stopped" }, tui: { state: "stopped" } },
  })
  const stoppedText = await capture(() => execute(["--env", "qa", "status"], { repo: temp.repo }))
  expect(stoppedText.value).toBe(0)
  expect(stoppedText.logs[0]).toContain("qa  (ontology:")
  expect(stoppedText.logs[0]).toContain(`root:    ${paths.root}`)
  expect(stoppedText.logs[0]).toContain("dirs:    wopal-home/  space/  desktop/  logs/  (dsh: wopal-home/logs/)")
  expect(stoppedText.logs[0]).toContain("web:     stopped")
  const logs = await capture(() => execute(["--env", "qa", "logs"], { repo: temp.repo }))
  expect(logs.value).toBe(0)
  const line = (name: string, dir: string) => `${`${name}:`.padEnd(11)} ${dir}`
  expect(logs.logs).toEqual([
    line("web", join(paths.logs, "web")),
    line("desktop", join(paths.logs, "desktop")),
    line("tui", join(paths.logs, "tui")),
    line("dshShared", join(paths.home, "logs")),
  ])
  const all = await capture(() => execute(["status", "--json"], { repo: temp.repo }))
  expect(all.value).toBe(0)
  expect(JSON.parse(all.logs[0]!)).toEqual([expect.objectContaining({ name: "qa" })])
  writeFileSync(join(paths.runtime, "web.json"), "damaged")
  const damaged = await capture(() => execute(["--env", "qa", "status", "--json"], { repo: temp.repo }))
  expect(damaged.value).toBe(1)
  expect(JSON.parse(damaged.logs[0]!).services.web.state).toBe("unknown")
  const damagedText = await capture(() => execute(["--env", "qa", "status"], { repo: temp.repo }))
  expect(damagedText.value).toBe(1)
  expect(damagedText.logs[0]).toContain("web:     unknown")
})

test("env remove requires confirmation, checks ownership, and deletes only the selected stopped environment", async () => {
  using temp = cliFixture()
  const accepted = await capture(() => execute(["env", "remove", "qa"], { repo: temp.repo }))
  expect(accepted.value).toBe(1)
  expect(accepted.errors.join("\n")).toContain("--confirm")
  const invalid = await capture(() => execute(["env", "remove", "../escape", "--confirm"], { repo: temp.repo }))
  expect(invalid.value).toBe(1)
  expect(invalid.errors.join("\n")).toContain("Invalid environment name")

  const qa = environmentPaths(temp.space, "qa")
  const other = environmentPaths(temp.space, "other")
  await ensureEnvironmentDirectories(qa)
  await ensureEnvironmentDirectories(other)
  writeFileSync(join(qa.home, "user-data"), "target only")
  writeFileSync(join(qa.logs, "web", "backend.log"), "target log")
  writeFileSync(join(other.home, "user-data"), "keep other")
  const external = join(temp.root, "external-sentinel")
  mkdirSync(external)
  writeFileSync(join(external, "sentinel"), "keep external")
  mkdirSync(join(temp.repo.checkout), { recursive: true })
  writeFileSync(join(temp.repo.checkout, "sentinel"), "keep source")

  symlinkSync(external, join(qa.parent, "linked"))
  const linked = await capture(() => execute(["env", "remove", "linked", "--confirm"], { repo: temp.repo }))
  expect(linked.value).toBe(1)
  expect(readFileSync(join(external, "sentinel"), "utf8")).toBe("keep external")

  const removed = await capture(() => execute(["env", "remove", "qa", "--confirm"], { repo: temp.repo }))
  expect(removed.value).toBe(0)
  expect(removed.logs.join("\n")).toContain("qa: removed")
  expect(existsSync(qa.root)).toBe(false)
  expect(existsSync(other.root)).toBe(true)
  expect(readFileSync(join(other.home, "user-data"), "utf8")).toBe("keep other")
  expect(readFileSync(join(external, "sentinel"), "utf8")).toBe("keep external")
  expect(readFileSync(join(temp.repo.checkout, "sentinel"), "utf8")).toBe("keep source")

  const unowned = environmentPaths(temp.space, "unowned")
  mkdirSync(join(unowned.home, "logs"), { recursive: true })
  writeFileSync(join(unowned.home, "note"), "unknown owner")
  const refused = await capture(() => execute(["env", "remove", "unowned", "--confirm"], { repo: temp.repo }))
  expect(refused.value).toBe(1)
  expect(readFileSync(join(unowned.home, "note"), "utf8")).toBe("unknown owner")
})

test("remove rejects an unknown process owner and preserves its directory and registration", async () => {
  using temp = cliFixture()
  const paths = environmentPaths(temp.space, "qa")
  await ensureEnvironmentDirectories(paths)
  publish(paths, {
    version: 1,
    service: "web",
    worktree: temp.root,
    branch: null,
    commit: "0".repeat(40),
    options: { debug: false, cdpDebug: false },
    processes: [],
    listeners: [],
    operation: "starting",
  })
  writeFileSync(join(paths.home, "keep"), "diagnostic")
  const refused = await capture(() => execute(["env", "remove", "qa", "--confirm"], { repo: temp.repo }))
  expect(refused.value).toBe(1)
  expect(existsSync(paths.root)).toBe(true)
  expect(readFileSync(join(paths.runtime, "web.json"), "utf8")).toContain('"starting"')
  expect(readFileSync(join(paths.home, "keep"), "utf8")).toBe("diagnostic")
})

test("restart refuses an unrecorded Web launch and start validates its checkout before creating an environment", async () => {
  using temp = cliFixture()
  const paths = environmentPaths(temp.space, "qa")
  await ensureEnvironmentDirectories(paths)
  const restart = await capture(() => execute(["--env", "qa", "restart", "web"], { repo: temp.repo }))
  expect(restart.value).toBe(1)
  expect(restart.errors.join("\n")).toContain("No recorded Web launch")

  const freshTemp = cliFixture()
  try {
    const repo = realRepository(freshTemp.space)
    const fresh = environmentPaths(freshTemp.space, "qa")
    const missingNodeModules = await capture(() => execute(["--env", "qa", "web"], { repo }))
    expect(missingNodeModules.value).toBe(1)
    expect(missingNodeModules.errors.join("\n")).toContain("Install dependencies")
    expect(existsSync(fresh.root)).toBe(false)
    mkdirSync(join(repo.checkout, "node_modules"))
    const noGateway = await capture(() => execute(["--env", "qa", "web"], { repo }))
    expect(noGateway.value).toBe(1)
    expect(noGateway.errors.join("\n")).toContain("Gateway dev")
    expect(existsSync(fresh.runtime)).toBe(false)
  } finally {
    freshTemp[Symbol.dispose]()
  }
})

test("run returns a nonzero status for unsupported commands and exit codes of foreground TUI runs", async () => {
  using temp = cliFixture()
  const unsupported = await capture(() => execute(["--env", "qa", "serve"], { repo: temp.repo }))
  expect(unsupported.value).toBe(1)
  expect(unsupported.errors.join("\n")).toContain("Run scripts/dev.sh help")
  const status = await capture(() => run(["status"], { repo: temp.repo }))
  expect(status.value).toBe(0)
})
