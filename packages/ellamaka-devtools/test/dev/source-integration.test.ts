import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { localOntologySource, projectRepository, targetSource } from "../../src/dev/source"

function git(cwd: string, ...args: string[]) {
  const result = Bun.spawnSync(["git", "-C", cwd, ...args], {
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

function repository(path: string) {
  mkdirSync(path, { recursive: true })
  git(path, "init", "-b", "main")
  git(path, "commit", "--allow-empty", "-m", "Base")
}

test("linked worktrees share verified source space and reject another repository", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ellamaka-dev-source-")))
  try {
    const source = join(root, "ontology-fixture")
    const space = join(root, "owner")
    const project = join(space, "projects", "ellamaka")
    const worktree = join(root, "linked")
    const foreign = join(root, "foreign")
    repository(source)
    mkdirSync(join(source, "assembly", "archetypes"), { recursive: true })
    writeFileSync(join(source, "assembly", "archetypes", "coding.yaml"), "schema: fixture\n")
    git(source, "add", "--", "assembly")
    git(source, "commit", "-m", "Assembly")
    repository(project)
    repository(foreign)
    mkdirSync(join(space, ".wopal-space"))
    writeFileSync(join(space, ".wopal-space", "STRUCTURE.md"), "# Fixture\n")
    writeFileSync(join(space, ".wopal-space", "space-meta.json"), '{"source":{"ontology":"ontology-fixture"}}')
    git(source, "worktree", "add", "-b", "space/owner", join(space, ".wopal"))
    git(project, "worktree", "add", "--detach", worktree)
    const repo = projectRepository(worktree)
    expect(repo).toEqual({ checkout: worktree, common: join(project, ".git"), space })
    expect(projectRepository(project).space).toBe(space)
    expect(localOntologySource(repo)).toBe(source)
    expect(targetSource(repo, relative(foreign, worktree), foreign)).toEqual({
      worktree,
      branch: null,
      commit: git(project, "rev-parse", "HEAD"),
    })
    expect(() => targetSource(repo, foreign)).toThrow("registered worktree")
    expect(() => targetSource(repo, join(project, ".."))).toThrow()
    symlinkSync(worktree, join(root, "alias"))
    expect(targetSource(repo, join(root, "alias")).worktree).toBe(worktree)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("local ontology source and project ownership reject unregistered, shallow, sparse, and foreign repositories", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ellamaka-dev-source-reject-")))
  try {
    const source = join(root, "ontology-fixture")
    const space = join(root, "owner")
    const project = join(space, "projects", "ellamaka")
    const worktree = join(root, "linked")
    repository(source)
    mkdirSync(join(source, "assembly", "archetypes"), { recursive: true })
    writeFileSync(join(source, "assembly", "archetypes", "coding.yaml"), "schema: fixture\n")
    git(source, "add", "--", "assembly")
    git(source, "commit", "-m", "Assembly")
    repository(project)
    mkdirSync(join(space, ".wopal-space"))
    writeFileSync(join(space, ".wopal-space", "STRUCTURE.md"), "# Fixture\n")
    writeFileSync(join(space, ".wopal-space", "space-meta.json"), '{"source":{"ontology":"ontology-fixture"}}')
    git(source, "worktree", "add", "-b", "space/owner", join(space, ".wopal"))
    git(project, "worktree", "add", "--detach", worktree)
    expect(() => projectRepository(join(root, "unregistered"))).toThrow()
    const repo = projectRepository(worktree)
    const overlay = join(space, ".wopal")
    expect(() => projectRepository(source)).toThrow("owning WopalSpace")

    writeFileSync(join(space, ".wopal-space", "space-meta.json"), '{"source":{"ontology":"other-name"}}')
    expect(() => localOntologySource(repo)).toThrow("full local ontology source")
    writeFileSync(join(space, ".wopal-space", "space-meta.json"), "not json")
    expect(() => localOntologySource(repo)).toThrow()
    writeFileSync(join(space, ".wopal-space", "space-meta.json"), '{"source":{"ontology":"ontology-fixture"}}')

    git(source, "sparse-checkout", "init", "--no-cone")
    expect(() => localOntologySource(repo)).toThrow("full local ontology source")
    git(source, "sparse-checkout", "disable")

    const shallow = join(root, "shallow-onto")
    Bun.spawnSync(["git", "clone", "--depth", "1", "--no-local", `file://${source}`, shallow], {
      env: {
        PATH: process.env.PATH,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_TERMINAL_PROMPT: "0",
      },
    })
    git(shallow, "branch", "space/owner")
    git(shallow, "worktree", "add", join(space, ".wopal-alt"), "space/owner")
    writeFileSync(join(space, ".wopal-space", "space-meta.json"), '{"source":{"ontology":"shallow-onto"}}')
    expect(() => localOntologySource(repo)).toThrow("full local ontology source")
    writeFileSync(join(space, ".wopal-space", "space-meta.json"), '{"source":{"ontology":"ontology-fixture"}}')

    rmSync(join(source, "assembly", "archetypes", "coding.yaml"))
    git(source, "add", "-A")
    git(source, "commit", "-m", "Remove assembly")
    expect(() => localOntologySource(repo)).toThrow()
    expect(overlay).toBe(join(space, ".wopal"))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
