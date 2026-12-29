import { lstatSync, readFileSync, realpathSync } from "node:fs"
import { basename, dirname, isAbsolute, join, resolve } from "node:path"

export type Source = { worktree: string; branch: string | null; commit: string }
export type Repository = { common: string; space: string; checkout: string }

function git(cwd: string, args: readonly string[], allowedExitCodes: readonly number[] = [0]) {
  const result = Bun.spawnSync(["git", "--no-optional-locks", "-C", cwd, ...args], {
    env: {
      PATH: process.env.PATH,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_TERMINAL_PROMPT: "0",
    },
    stdout: "pipe",
    stderr: "pipe",
  })
  if (!allowedExitCodes.includes(result.exitCode)) {
    throw new Error(`Cannot confirm Git ${args[0]} in ${cwd}: exit ${result.exitCode}`)
  }
  return result.stdout.toString().trim()
}

function commonDir(checkout: string) {
  return realpathSync(git(checkout, ["rev-parse", "--path-format=absolute", "--git-common-dir"]))
}

function registeredWorktrees(checkout: string) {
  return git(checkout, ["worktree", "list", "--porcelain", "-z"])
    .split("\0")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length))
}

export function projectRepository(scriptCheckout: string): Repository {
  const checkout = realpathSync(scriptCheckout)
  const common = commonDir(checkout)
  const registeredRoot = dirname(common)
  const space = dirname(dirname(registeredRoot))
  if (
    basename(common) !== ".git" ||
    registeredRoot !== join(space, "projects", "ellamaka") ||
    !lstatSync(join(space, ".wopal-space", "STRUCTURE.md"), { throwIfNoEntry: false })?.isFile() ||
    !lstatSync(join(space, ".wopal", ".git"), { throwIfNoEntry: false })?.isFile() ||
    !registeredWorktrees(registeredRoot).includes(checkout)
  ) {
    throw new Error("Cannot confirm the owning WopalSpace of this registered Ellamaka checkout")
  }
  return { common, space, checkout }
}

export function targetSource(repo: Repository, path?: string, caller = process.cwd()): Source {
  const worktree = path ? realpathSync(resolve(caller, path)) : repo.checkout
  if (commonDir(worktree) !== repo.common || !registeredWorktrees(repo.checkout).includes(worktree)) {
    throw new Error(`Not a registered worktree of this Ellamaka repository: ${worktree}`)
  }
  const commit = git(worktree, ["rev-parse", "--verify", "HEAD^{commit}"])
  const branch = git(worktree, ["symbolic-ref", "--quiet", "--short", "HEAD"], [0, 1]) || null
  return { worktree, branch, commit }
}

export function localOntologySource(repo: Repository) {
  const overlay = join(repo.space, ".wopal")
  const common = commonDir(overlay)
  const checkout = dirname(common)
  const meta: unknown = JSON.parse(readFileSync(join(repo.space, ".wopal-space", "space-meta.json"), "utf8"))
  const source = meta && typeof meta === "object" && "source" in meta ? meta.source : undefined
  const name = source && typeof source === "object" && "ontology" in source ? source.ontology : undefined
  if (
    !isAbsolute(common) ||
    basename(common) !== ".git" ||
    typeof name !== "string" ||
    basename(checkout) !== name ||
    commonDir(checkout) !== common ||
    !registeredWorktrees(checkout).includes(overlay) ||
    git(checkout, ["rev-parse", "--is-shallow-repository"]) !== "false" ||
    git(checkout, ["config", "--bool", "--get", "core.sparseCheckout"], [0, 1]) === "true" ||
    !git(checkout, ["cat-file", "-t", "refs/heads/main:assembly/archetypes/coding.yaml"]).includes("blob")
  ) {
    throw new Error("Cannot confirm the full local ontology source and its main branch")
  }
  return checkout
}
