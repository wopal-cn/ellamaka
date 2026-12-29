import { execFileSync } from "node:child_process"
import { lstatSync, readFileSync, realpathSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { readSetupState, spaceByName } from "@wopal/wopalspace"
import type { GitRunner } from "@wopal/wopalspace/space-assembly"
import { checkedOutRevision, inspectDevAssembly, switchDevAssembly } from "./ontology-switch"

type Environment = { home: string; space: string; runtime: string }
const spaceName = "dev-space"
const lockedBranch = "space/dev-space"

function directory(path: string) {
  return !!lstatSync(path, { throwIfNoEntry: false })?.isDirectory() && realpathSync(path) === path
}

function assertLayout(options: Environment, create: boolean) {
  const root = dirname(options.home)
  if (
    options.home !== join(root, "wopal-home") ||
    options.space !== join(root, "space") ||
    options.runtime !== join(root, "runtime") ||
    !directory(root) ||
    !directory(options.home) ||
    !directory(options.space) ||
    !directory(options.runtime)
  ) {
    throw new Error("Named development Home, Space and runtime must be canonical siblings")
  }
  const version: unknown = JSON.parse(readFileSync(join(root, ".ellamaka-dev.json"), "utf8"))
  if (
    !version ||
    typeof version !== "object" ||
    !("version" in version) ||
    version.version !== 1 ||
    !("root" in version) ||
    version.root !== root
  )
    throw new Error("Cannot confirm named development environment ownership")
  for (const path of [
    join(options.home, "ontologies"),
    join(options.home, "config"),
    join(options.space, ".wopal-space"),
    join(options.space, ".wopal"),
  ]) {
    if (lstatSync(path, { throwIfNoEntry: false }) && !directory(path))
      throw new Error(`Unrecognized development resource: ${path}`)
  }
  if (create) {
    for (const file of [
      join(options.home, "config", "settings.jsonc"),
      join(options.space, ".wopal-space", "space-meta.json"),
    ]) {
      const existing = lstatSync(file, { throwIfNoEntry: false })
      if (existing && (!existing.isFile() || realpathSync(file) !== file))
        throw new Error(`Invalid development data file: ${file}`)
    }
  }
}

function gitFor(home: string): GitRunner {
  return (cwd, args, input) =>
    execFileSync("git", ["--no-optional-locks", "-c", "core.hooksPath=/dev/null", ...args], {
      cwd,
      encoding: "utf8",
      timeout: 60_000,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...input,
        PATH: process.env.PATH,
        HOME: home,
        XDG_CONFIG_HOME: join(home, "config"),
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_TERMINAL_PROMPT: "0",
        GIT_ALLOW_PROTOCOL: "file",
        GIT_AUTHOR_NAME: "Ellamaka Dev",
        GIT_AUTHOR_EMAIL: "ellamaka-dev@localhost",
        GIT_COMMITTER_NAME: "Ellamaka Dev",
        GIT_COMMITTER_EMAIL: "ellamaka-dev@localhost",
      },
    }).trim()
}

function distinctClone(options: Environment, name: string, git: GitRunner, source?: string) {
  const repo = join(options.home, "ontologies", name)
  const dotgit = join(repo, ".git")
  if (
    basename(name) !== name ||
    !directory(repo) ||
    !directory(dotgit) ||
    git(repo, ["rev-parse", "--is-shallow-repository"]) !== "false" ||
    realpathSync(git(repo, ["rev-parse", "--path-format=absolute", "--git-common-dir"])) !== dotgit ||
    lstatSync(join(dotgit, "objects", "info", "alternates"), { throwIfNoEntry: false })
  ) {
    throw new Error("Development ontology must be an independent complete clone")
  }
  const origin = new URL(git(repo, ["config", "--get", "remote.origin.url"]))
  if (
    origin.protocol !== "file:" ||
    fileURLToPath(origin) === repo ||
    (source && realpathSync(fileURLToPath(origin)) !== realpathSync(source))
  ) {
    throw new Error("Development ontology origin is not the verified local source")
  }
  return repo
}

function assets(options: Environment, git: GitRunner, source?: string) {
  const space = spaceByName(options.home, spaceName)
  if (space.path !== options.space || space.type !== "coding" || space.branch !== lockedBranch || !space.ontology) {
    throw new Error("dev-space has not been registered for this named environment")
  }
  const repo = distinctClone(options, space.ontology, git, source)
  const overlay = join(options.space, ".wopal")
  if (
    !directory(overlay) ||
    realpathSync(git(overlay, ["rev-parse", "--path-format=absolute", "--git-common-dir"])) !== join(repo, ".git")
  ) {
    throw new Error("dev-space ontology worktree is absent or belongs to another repository")
  }
  return { repo, overlay }
}

export function inspectDevEnvironment(options: Environment): {
  ready: boolean
  branch?: string
  commit?: string
  reason?: string
} {
  try {
    assertLayout(options, false)
    const git = gitFor(options.home)
    const { repo, overlay } = assets(options, git)
    const actual = checkedOutRevision(overlay, git)
    const state = readSetupState(options.home)
    if (state.status !== "ok" || !state.state.completed)
      return { ...actual, ready: false, reason: "Setup is incomplete; run init" }
    return inspectDevAssembly({ ...options, repo, git })
  } catch (error) {
    return {
      ready: false,
      branch: undefined,
      commit: undefined,
      reason: error instanceof Error ? error.message : "Unable to verify named environment",
    }
  }
}

export async function initializeDevEnvironment(
  options: Environment & { source: string; configureGateway: () => Promise<void> },
) {
  assertLayout(options, true)
  const git = gitFor(options.home)
  const current = inspectDevEnvironment(options)
  if (current.ready) {
    await options.configureGateway()
    return
  }
  const overlay = join(options.space, ".wopal")
  if (directory(overlay) && checkedOutRevision(overlay, git).branch !== lockedBranch) {
    throw new Error("Restore space/dev-space before repairing initialization")
  }
  if (lstatSync(join(options.runtime, "ontology-switch.json"), { throwIfNoEntry: false }))
    throw new Error("Recover the interrupted ontology switch before init")
  const source = realpathSync(options.source)
  const name = basename(source)
  const home = options.home
  const sourceURL = pathToFileURL(source).href
  const state = readSetupState(home)
  if (state.status === "corrupt") throw new Error("Setup state is corrupt; repair it before retrying")
  const { createSetupClient } = await import("@wopal/ellamaka/wopal/dev-setup-client")
  const client = createSetupClient(home, options.space, git)
  const { ontology, space, setup } = client.wopalSpace
  const strict = { throwOnError: true } as const
  try {
    const spaces = await space.list(strict)
    const registered = spaces.data.items.find((item) => item.name === spaceName)
    if (
      registered &&
      (registered.path !== options.space ||
        registered.type !== "coding" ||
        registered.branch !== lockedBranch ||
        registered.facts.snapshot === "invalid" ||
        registered.ontology !== name)
    ) {
      throw new Error("Existing dev-space registration is damaged or belongs to another directory")
    }

    // Setup's existing ontology action installs through the real Ontology host
    // and seeds the Home. It is also the safe retry when cloning succeeded but
    // the Home seed did not. The local Setup host cannot authenticate externally.
    const { data: plan } = await setup.plan({ goals: ["ontology"] }, strict)
    if (plan.actions.some(({ actionId }) => actionId === "ontology")) {
      const { data: run } = await setup.execute(
        {
          planId: plan.planId,
          actionId: "ontology",
          input: { name, source: sourceURL, mode: "clone" },
        },
        strict,
      )
      if (run.status === "queued" || run.status === "running") {
        const { stream } = await setup.progress2.events(
          { runId: run.runId },
          {
            sseMaxRetryAttempts: 1,
          },
        )
        // Draining the stream waits for Setup's terminal state. The progress
        // result, not a particular SSE payload, decides whether init can proceed.
        for await (const _event of stream) {
          /* drain */
        }
      }
      const { data: result } = await setup.progress({ runId: run.runId }, strict)
      if (result.status !== "completed") throw new Error(result.error?.message ?? "Ontology Setup did not complete")
    } else {
      const { data: result } = await ontology.install({ name, source: sourceURL, mode: "clone" }, strict)
      if (result.mode !== "clone") throw new Error("Named development ontology requires clone mode")
    }
    const repo = distinctClone(options, name, git, source)
    git(repo, ["remote", "set-url", "--push", "origin", "disabled://ellamaka-dev-read-only"])
    if (!registered?.facts.worktree || registered.facts.snapshot !== "ok") {
      const { data: initialized } = await space.init(
        { name: spaceName, root: options.space, type: "coding", ontology: name },
        strict,
      )
      if (initialized.materialized.finalCondition === "invalid")
        throw new Error("dev-space materialization is incomplete")
    }
    await options.configureGateway()
    const { data: complete } = await setup.plan({ goals: ["foundation", "ontology", "space"] }, strict)
    await setup.complete({ planId: complete.planId }, strict)
  } finally {
    await client.dispose()
  }
}

export function switchDevOntology(options: Environment & { source: string }, branch: string) {
  assertLayout(options, true)
  const git = gitFor(options.home)
  const { repo } = assets(options, git, options.source)
  return switchDevAssembly({ ...options, repo, branch, git })
}
