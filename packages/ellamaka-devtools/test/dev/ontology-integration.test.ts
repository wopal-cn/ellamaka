import { expect, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createCompatibilityFixture } from "../../../wopalspace/test/fixtures/compatibility/git-space"
import { initializeDevEnvironment, inspectDevEnvironment, switchDevOntology } from "../../src/dev/ontology"
import { readSetupState, updateGatewaySettings } from "@wopal/wopalspace"

function fixture() {
  const owner = createCompatibilityFixture(realpathSync(tmpdir()))
  const root = join(realpathSync(owner.root), "qa")
  const home = join(root, "wopal-home")
  const space = join(root, "space")
  const runtime = join(root, "runtime")
  for (const dir of [home, space, runtime]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(root, ".ellamaka-dev.json"), JSON.stringify({ version: 1, root, name: "qa" }))
  const inputs = { home, space, runtime, source: realpathSync(owner.ontology) }
  const configure = () =>
    updateGatewaySettings(home, { baseURL: "http://127.0.0.1:54484/v1", auth: "none" }).then(() => {})
  return { owner, inputs, configure, [Symbol.dispose]: owner.dispose }
}

type Fixture = ReturnType<typeof fixture>

function ignoreLocalPluginSettings(owner: Fixture["owner"]) {
  const path = join(owner.ontology, ".gitignore")
  const current = readFileSync(path, "utf8")
  if (!current.includes("config/settings.local.jsonc")) {
    owner.write(owner.ontology, ".gitignore", current + "config/settings.local.jsonc\n")
    owner.git(owner.ontology, "add", ".gitignore")
    owner.git(owner.ontology, "commit", "-m", "ignore local plugin settings")
  }
}

function commitFiles(owner: Fixture["owner"], changes: Record<string, string | null>, message: string) {
  for (const [path, text] of Object.entries(changes)) {
    if (text === null) rmSync(join(owner.ontology, path), { recursive: true, force: true })
    else owner.write(owner.ontology, path, text)
  }
  owner.git(owner.ontology, "add", "--all")
  owner.git(owner.ontology, "commit", "-m", message)
  return owner.git(owner.ontology, "rev-parse", "HEAD")
}

const manifestWithAdditions = [
  "version: 1",
  "type: coding",
  "description: Mock engineering workspace",
  "agents:",
  "  - wopal.md",
  "skills:",
  "  - dev-flow",
  "  - new-skill",
  "rules:",
  "  - typescript.md",
  "commands:",
  "  - init.md",
  "  - wopal/memo.md",
  "plugins:",
  "  ellamaka:",
  "    - wopal-plugin",
  "    - new-plugin",
  "",
].join("\n")

const manifestWithSkill = [
  "version: 1",
  "type: coding",
  "description: Mock engineering workspace",
  "agents:",
  "  - wopal.md",
  "skills:",
  "  - dev-flow",
  "  - new-skill",
  "rules:",
  "  - typescript.md",
  "commands:",
  "  - init.md",
  "  - wopal/memo.md",
  "plugins:",
  "  ellamaka:",
  "    - wopal-plugin",
  "",
].join("\n")

const manifestAfterRemovals = [
  "version: 1",
  "type: coding",
  "description: Mock engineering workspace",
  "agents:",
  "  - wopal.md",
  "skills: []",
  "rules:",
  "  - typescript.md",
  "commands:",
  "  - init.md",
  "  - wopal/memo.md",
  "plugins:",
  "  ellamaka:",
  "    - wopal-plugin",
  "",
].join("\n")

const sparseList = (owner: Fixture["owner"], worktree: string) =>
  owner.git(worktree, "sparse-checkout", "list").split("\n").filter(Boolean)

test("retries actual Setup completion after a failed connection write without rewriting prior state", async () => {
  using env = fixture()
  const { owner, inputs, configure } = env
  const sourceMain = owner.git(owner.ontology, "rev-parse", "main")
  await expect(
    initializeDevEnvironment({
      ...inputs,
      configureGateway: async () => {
        throw new Error("Gateway file unavailable")
      },
    }),
  ).rejects.toThrow("Gateway file unavailable")
  expect(inspectDevEnvironment(inputs).ready).toBe(false)
  await initializeDevEnvironment({ ...inputs, configureGateway: configure })
  expect(inspectDevEnvironment(inputs)).toMatchObject({ branch: "space/dev-space", ready: true })
  expect(readSetupState(inputs.home)).toMatchObject({ status: "ok", state: { completed: true } })
  const data = join(inputs.home, "user-data")
  writeFileSync(data, "preserve me")
  const statePath = join(inputs.home, ".setup", "ellamaka.json")
  const setup = readFileSync(statePath, "utf8")
  await initializeDevEnvironment({ ...inputs, configureGateway: async () => {} })
  expect(readFileSync(data, "utf8")).toBe("preserve me")
  expect(readFileSync(statePath, "utf8")).toBe(setup)
  expect(owner.git(owner.ontology, "rev-parse", "main")).toBe(sourceMain)
  const clone = join(inputs.home, "ontologies", "test-onto")
  expect(owner.git(clone, "rev-parse", "main")).toBe(sourceMain)
  expect(owner.git(clone, "config", "--get", "remote.origin.pushurl")).toBe("disabled://ellamaka-dev-read-only")
  expect(existsSync(join(clone, ".git", "objects", "info", "alternates"))).toBe(false)
}, 30_000)

test("checks out a committed local branch and restores the unchanged registered branch", async () => {
  using env = fixture()
  const { owner, inputs, configure } = env
  await initializeDevEnvironment({ ...inputs, configureGateway: configure })
  const registered = inspectDevEnvironment(inputs)
  const meta = join(inputs.space, ".wopal-space", "space-meta.json")
  const persisted = readFileSync(meta, "utf8")
  const path = "rules/typescript.md"
  const working = join(inputs.space, ".wopal")
  const before = readFileSync(join(working, path), "utf8")
  const common = join(inputs.home, "ontologies", "test-onto")
  const main = owner.git(owner.ontology, "rev-parse", "main")
  const upstream = owner.commit(owner.ontology, "rules/source-main.md", "# Updated source main\n")
  owner.git(owner.ontology, "switch", "-c", "candidate", main)
  const first = owner.commit(owner.ontology, path, "# Candidate rule\n")
  expect(switchDevOntology(inputs, "candidate")).toMatchObject({ branch: "candidate", commit: first })
  expect(readFileSync(join(working, path), "utf8")).toBe("# Candidate rule\n")
  expect(inspectDevEnvironment(inputs)).toMatchObject({ ready: true, commit: first })
  const second = owner.commit(owner.ontology, path, "# Updated candidate rule\n")
  expect(switchDevOntology(inputs, "candidate").commit).toBe(second)
  writeFileSync(join(working, path), "uncommitted sentinel")
  expect(() => switchDevOntology(inputs, "space/dev-space")).toThrow("uncommitted changes")
  writeFileSync(join(working, path), "# Updated candidate rule\n")
  expect(switchDevOntology(inputs, "space/dev-space")).toMatchObject({
    branch: "space/dev-space",
    commit: registered.commit,
  })
  expect(readFileSync(join(working, path), "utf8")).toBe(before)
  expect(readFileSync(meta, "utf8")).toBe(persisted)
  expect(owner.git(common, "rev-parse", "main")).toBe(upstream)
  expect(owner.git(common, "rev-parse", "space/dev-space")).toBe(registered.commit!)
  expect(owner.git(owner.ontology, "rev-parse", "main")).toBe(upstream)
  expect(existsSync(join(inputs.runtime, "ontology-switch.json"))).toBe(false)
}, 30_000)

test("aligns candidate skill and plugin changes with the sparse range and restores the registered branch", async () => {
  using env = fixture()
  const { owner, inputs, configure } = env
  ignoreLocalPluginSettings(owner)
  const sourceMain = owner.git(owner.ontology, "rev-parse", "main")
  await initializeDevEnvironment({ ...inputs, configureGateway: configure })
  const registered = inspectDevEnvironment(inputs)
  expect(registered).toMatchObject({ branch: "space/dev-space", ready: true })
  const metaPath = join(inputs.space, ".wopal-space", "space-meta.json")
  const meta = readFileSync(metaPath, "utf8")
  const working = join(inputs.space, ".wopal")
  const localSettings = join(working, "config", "settings.local.jsonc")
  writeFileSync(localSettings, JSON.stringify({ other: { plugin: ["custom-plugin"] } }, null, 2) + "\n")
  const common = join(inputs.home, "ontologies", "test-onto")

  owner.git(owner.ontology, "switch", "-c", "candidate", "main")
  const added = commitFiles(
    owner,
    {
      "assembly/archetypes/coding.yaml": manifestWithAdditions,
      "skills/new-skill/SKILL.md": "# New skill\n",
      "plugins/new-plugin/index.ts": "export {}\n",
    },
    "add skill and plugin",
  )
  expect(switchDevOntology(inputs, "candidate")).toMatchObject({ branch: "candidate", commit: added })
  expect(sparseList(owner, working)).toEqual(expect.arrayContaining(["/skills/new-skill/", "/plugins/new-plugin/"]))
  expect(existsSync(join(working, "skills/new-skill/SKILL.md"))).toBe(true)
  expect(existsSync(join(working, "plugins/new-plugin/index.ts"))).toBe(true)
  const addedLocal = JSON.parse(readFileSync(localSettings, "utf8"))
  expect(addedLocal.ellamaka.plugin).toEqual(["../plugins/new-plugin"])
  expect(addedLocal.other.plugin).toEqual(["custom-plugin"])
  expect(readFileSync(metaPath, "utf8")).toBe(meta)
  expect(owner.git(common, "rev-parse", "space/dev-space")).toBe(registered.commit!)
  expect(owner.git(owner.ontology, "rev-parse", "main")).toBe(sourceMain)

  owner.git(owner.ontology, "switch", "main")
  const advancedMain = commitFiles(owner, { "rules/source-main.md": "# Source main advanced\n" }, "advance source main")
  expect(switchDevOntology(inputs, "candidate").commit).toBe(added)
  expect(owner.git(common, "rev-parse", "main")).toBe(advancedMain)
  expect(owner.git(owner.ontology, "rev-parse", "main")).toBe(advancedMain)
  expect(readFileSync(localSettings, "utf8")).toBe(JSON.stringify(addedLocal, null, 2) + "\n")
  owner.git(owner.ontology, "switch", "candidate")

  const removed = commitFiles(
    owner,
    {
      "assembly/archetypes/coding.yaml": manifestAfterRemovals,
      "skills/dev-flow/SKILL.md": null,
      "skills/new-skill/SKILL.md": null,
      "plugins/new-plugin/index.ts": null,
    },
    "remove declared skill and candidate plugin",
  )
  expect(switchDevOntology(inputs, "candidate")).toMatchObject({ branch: "candidate", commit: removed })
  expect(sparseList(owner, working)).not.toContain("/skills/dev-flow/")
  expect(sparseList(owner, working)).not.toContain("/skills/new-skill/")
  expect(sparseList(owner, working)).not.toContain("/plugins/new-plugin/")
  expect(existsSync(join(working, "skills/dev-flow/SKILL.md"))).toBe(false)
  expect(existsSync(join(working, "skills/new-skill/SKILL.md"))).toBe(false)
  expect(existsSync(join(working, "plugins/new-plugin/index.ts"))).toBe(false)
  expect(existsSync(join(working, "plugins/wopal-plugin/index.ts"))).toBe(true)
  const removedLocal = JSON.parse(readFileSync(localSettings, "utf8"))
  expect(JSON.stringify(removedLocal)).not.toContain("new-plugin")
  expect(removedLocal.other.plugin).toEqual(["custom-plugin"])
  expect(readFileSync(metaPath, "utf8")).toBe(meta)
  expect(owner.git(common, "rev-parse", "main")).toBe(advancedMain)
  expect(owner.git(common, "rev-parse", "space/dev-space")).toBe(registered.commit!)
  expect(existsSync(join(inputs.runtime, "ontology-switch.json"))).toBe(false)

  expect(switchDevOntology(inputs, "space/dev-space")).toMatchObject({
    branch: "space/dev-space",
    commit: registered.commit,
  })
  expect(sparseList(owner, working)).toEqual(expect.arrayContaining(["/skills/dev-flow/"]))
  expect(sparseList(owner, working)).not.toContain("/skills/new-skill/")
  expect(sparseList(owner, working)).not.toContain("/plugins/new-plugin/")
  expect(readFileSync(join(working, "skills/dev-flow/SKILL.md"), "utf8")).toBe("# dev-flow\n")
  expect(existsSync(join(working, "skills/new-skill/SKILL.md"))).toBe(false)
  expect(existsSync(join(working, "plugins/wopal-plugin/index.ts"))).toBe(true)
  const restoredLocal = JSON.parse(readFileSync(localSettings, "utf8"))
  expect(JSON.stringify(restoredLocal)).not.toContain("new-plugin")
  expect(restoredLocal.other.plugin).toEqual(["custom-plugin"])
  expect(readFileSync(metaPath, "utf8")).toBe(meta)
  expect(owner.git(common, "rev-parse", "main")).toBe(advancedMain)
  expect(owner.git(common, "rev-parse", "space/dev-space")).toBe(registered.commit!)
  expect(owner.git(common, "rev-parse", "candidate")).toBe(removed)
  expect(owner.git(owner.ontology, "rev-parse", "main")).toBe(advancedMain)
  expect(existsSync(join(inputs.runtime, "ontology-switch.json"))).toBe(false)
}, 30_000)

test("refuses to overwrite unique local candidate commits and diverged updates", async () => {
  using env = fixture()
  const { owner, inputs, configure } = env
  await initializeDevEnvironment({ ...inputs, configureGateway: configure })
  const registered = inspectDevEnvironment(inputs)
  const working = join(inputs.space, ".wopal")
  const common = join(inputs.home, "ontologies", "test-onto")
  const meta = readFileSync(join(inputs.space, ".wopal-space", "space-meta.json"), "utf8")

  owner.git(owner.ontology, "switch", "-c", "candidate", "main")
  const first = commitFiles(
    owner,
    {
      "assembly/archetypes/coding.yaml": manifestWithSkill,
      "skills/new-skill/SKILL.md": "# New skill\n",
    },
    "add candidate skill",
  )
  expect(switchDevOntology(inputs, "candidate").commit).toBe(first)
  writeFileSync(join(working, "rules/typescript.md"), "# Local unique\n")
  owner.git(working, "add", "rules/typescript.md")
  owner.git(working, "commit", "-m", "local unique candidate work")
  const localUnique = owner.git(working, "rev-parse", "HEAD")

  expect(() => switchDevOntology(inputs, "candidate")).toThrow("unique commits or has diverged")
  expect(owner.git(working, "rev-parse", "HEAD")).toBe(localUnique)
  expect(owner.git(common, "rev-parse", "candidate")).toBe(localUnique)
  expect(existsSync(join(inputs.runtime, "ontology-switch.json"))).toBe(false)
  expect(readFileSync(join(inputs.space, ".wopal-space", "space-meta.json"), "utf8")).toBe(meta)

  owner.git(owner.ontology, "switch", "candidate")
  const diverged = commitFiles(
    owner,
    { "skills/new-skill/SKILL.md": "# Updated candidate skill\n" },
    "advance candidate without local unique commit",
  )
  expect(() => switchDevOntology(inputs, "candidate")).toThrow("unique commits or has diverged")
  expect(owner.git(working, "rev-parse", "HEAD")).toBe(localUnique)
  expect(owner.git(owner.ontology, "rev-parse", "candidate")).toBe(diverged)
  expect(existsSync(join(inputs.runtime, "ontology-switch.json"))).toBe(false)

  expect(switchDevOntology(inputs, "space/dev-space")).toMatchObject({
    branch: "space/dev-space",
    commit: registered.commit,
  })
  expect(owner.git(common, "rev-parse", "candidate")).toBe(localUnique)
  expect(owner.git(common, "rev-parse", "space/dev-space")).toBe(registered.commit!)
  expect(readFileSync(join(working, "rules/typescript.md"), "utf8")).toBe("# typescript\n")
  expect(readFileSync(join(inputs.space, ".wopal-space", "space-meta.json"), "utf8")).toBe(meta)
  expect(existsSync(join(inputs.runtime, "ontology-switch.json"))).toBe(false)
}, 30_000)

test("rejects damaged local config and invalid assembly definitions without writing recovery state", async () => {
  using env = fixture()
  const { owner, inputs, configure } = env
  ignoreLocalPluginSettings(owner)
  await initializeDevEnvironment({ ...inputs, configureGateway: configure })
  const registered = inspectDevEnvironment(inputs)
  const working = join(inputs.space, ".wopal")
  const metaPath = join(inputs.space, ".wopal-space", "space-meta.json")
  const meta = readFileSync(metaPath, "utf8")
  const localSettings = join(working, "config", "settings.local.jsonc")
  writeFileSync(localSettings, '{ "ellamaka": ')
  const ruleBefore = readFileSync(join(working, "rules/typescript.md"), "utf8")

  owner.git(owner.ontology, "switch", "-c", "candidate", "main")
  commitFiles(
    owner,
    {
      "assembly/archetypes/coding.yaml": manifestWithAdditions,
      "skills/new-skill/SKILL.md": "# New skill\n",
      "plugins/new-plugin/index.ts": "export {}\n",
    },
    "candidate with additions",
  )
  expect(() => switchDevOntology(inputs, "candidate")).toThrow("Local plugin settings are damaged")
  expect(readFileSync(localSettings, "utf8")).toBe('{ "ellamaka": ')
  expect(inspectDevEnvironment(inputs)).toMatchObject({ branch: "space/dev-space", ready: true })
  expect(owner.git(working, "rev-parse", "HEAD")).toBe(registered.commit!)
  expect(existsSync(join(inputs.runtime, "ontology-switch.json"))).toBe(false)

  writeFileSync(localSettings, JSON.stringify({ other: { plugin: ["custom-plugin"] } }, null, 2) + "\n")
  owner.git(owner.ontology, "switch", "-c", "broken", "main")
  commitFiles(
    owner,
    { "assembly/archetypes/coding.yaml": manifestWithAdditions.replace("  - new-skill\n", "  - missing-skill\n") },
    "candidate with unresolved manifest reference",
  )
  expect(() => switchDevOntology(inputs, "broken")).toThrow(/Assembly tree cannot resolve|missing-skill/)
  expect(owner.git(working, "rev-parse", "HEAD")).toBe(registered.commit!)
  expect(readFileSync(join(working, "rules/typescript.md"), "utf8")).toBe(ruleBefore)
  expect(existsSync(join(inputs.runtime, "ontology-switch.json"))).toBe(false)
  expect(JSON.parse(readFileSync(localSettings, "utf8"))).toEqual({ other: { plugin: ["custom-plugin"] } })

  writeFileSync(metaPath, "{ invalid snapshot")
  expect(inspectDevEnvironment(inputs).ready).toBe(false)
  expect(inspectDevEnvironment(inputs).reason).toContain("invalid")
  expect(() => switchDevOntology(inputs, "space/dev-space")).toThrow("assembly state is invalid")
  writeFileSync(metaPath, meta)
  expect(inspectDevEnvironment(inputs)).toMatchObject({ branch: "space/dev-space", ready: true })
}, 30_000)

test("keeps an interrupted switch record blocking until retry, rejects corrupt records, and rejects an incomplete sparse view", async () => {
  using env = fixture()
  const { owner, inputs, configure } = env
  await initializeDevEnvironment({ ...inputs, configureGateway: configure })
  const registered = inspectDevEnvironment(inputs)
  const working = join(inputs.space, ".wopal")
  const pending = join(inputs.runtime, "ontology-switch.json")
  const meta = readFileSync(join(inputs.space, ".wopal-space", "space-meta.json"), "utf8")

  owner.git(owner.ontology, "switch", "-c", "candidate", "main")
  const candidate = commitFiles(
    owner,
    {
      "assembly/archetypes/coding.yaml": manifestWithSkill,
      "skills/new-skill/SKILL.md": "# New skill\n",
    },
    "candidate skill",
  )
  writeFileSync(
    pending,
    JSON.stringify(
      {
        version: 1,
        from: { branch: registered.branch, commit: registered.commit },
        to: { branch: "candidate", commit: candidate },
        plugins: { before: { ellamaka: ["wopal-plugin"] }, after: { ellamaka: ["wopal-plugin"] } },
      },
      null,
      2,
    ) + "\n",
  )
  expect(inspectDevEnvironment(inputs)).toMatchObject({
    branch: "space/dev-space",
    commit: registered.commit,
    ready: false,
  })
  expect(inspectDevEnvironment(inputs).reason).toContain("Interrupted ontology switch")
  await expect(initializeDevEnvironment({ ...inputs, configureGateway: configure })).rejects.toThrow(
    "Recover the interrupted ontology switch",
  )
  expect(() => switchDevOntology(inputs, "another-branch")).toThrow("Retry the recorded target")
  expect(existsSync(pending)).toBe(true)
  expect(owner.git(working, "rev-parse", "HEAD")).toBe(registered.commit!)

  expect(switchDevOntology(inputs, "candidate")).toMatchObject({ branch: "candidate", commit: candidate })
  expect(existsSync(pending)).toBe(false)
  expect(inspectDevEnvironment(inputs)).toMatchObject({ branch: "candidate", commit: candidate, ready: true })
  expect(readFileSync(join(inputs.space, ".wopal-space", "space-meta.json"), "utf8")).toBe(meta)

  writeFileSync(
    pending,
    JSON.stringify({
      version: 1,
      from: { branch: "candidate", commit: candidate },
      to: { branch: "space/dev-space", commit: registered.commit },
      plugins: { before: { ellamaka: ["wopal-plugin"] }, after: { ellamaka: ["wopal-plugin"] } },
    }) + "\n",
  )
  expect(switchDevOntology(inputs, "space/dev-space")).toMatchObject({
    branch: "space/dev-space",
    commit: registered.commit,
  })
  expect(existsSync(pending)).toBe(false)
  expect(inspectDevEnvironment(inputs).ready).toBe(true)

  writeFileSync(pending, "{ not json")
  expect(inspectDevEnvironment(inputs)).toMatchObject({
    branch: "space/dev-space",
    commit: registered.commit,
    ready: false,
  })
  expect(inspectDevEnvironment(inputs).reason).toContain("Unusable ontology recovery record")
  expect(() => switchDevOntology(inputs, "candidate")).toThrow("Unusable ontology recovery record")
  expect(owner.git(working, "rev-parse", "HEAD")).toBe(registered.commit!)
  rmSync(pending)
  expect(inspectDevEnvironment(inputs).ready).toBe(true)

  owner.git(working, "sparse-checkout", "set", "--no-cone", "/AGENTS.md")
  expect(inspectDevEnvironment(inputs).ready).toBe(false)
  expect(inspectDevEnvironment(inputs).reason).toContain("does not match the effective assembly")
  expect(switchDevOntology(inputs, "space/dev-space")).toMatchObject({
    branch: "space/dev-space",
    commit: registered.commit,
  })
  expect(inspectDevEnvironment(inputs)).toMatchObject({ branch: "space/dev-space", ready: true })
  expect(sparseList(owner, working)).toContain("/rules/typescript.md")
  expect(existsSync(join(working, "rules/typescript.md"))).toBe(true)
}, 30_000)

test("retains the recovery record when plugin alignment fails and completes the retry after repair", async () => {
  using env = fixture()
  const { owner, inputs, configure } = env
  ignoreLocalPluginSettings(owner)
  await initializeDevEnvironment({ ...inputs, configureGateway: configure })
  const registered = inspectDevEnvironment(inputs)
  const working = join(inputs.space, ".wopal")
  const pending = join(inputs.runtime, "ontology-switch.json")
  const configDir = join(working, "config")
  const localSettings = join(configDir, "settings.local.jsonc")

  owner.git(owner.ontology, "switch", "-c", "candidate", "main")
  const candidate = commitFiles(
    owner,
    {
      "assembly/archetypes/coding.yaml": manifestWithAdditions,
      "skills/new-skill/SKILL.md": "# New skill\n",
      "plugins/new-plugin/index.ts": "export {}\n",
    },
    "candidate with plugin",
  )
  chmodSync(configDir, 0o555)
  try {
    expect(() => switchDevOntology(inputs, "candidate")).toThrow("Failed to write space config")
  } finally {
    chmodSync(configDir, 0o755)
  }
  expect(existsSync(pending)).toBe(true)
  expect(inspectDevEnvironment(inputs)).toMatchObject({ branch: "candidate", commit: candidate, ready: false })
  expect(inspectDevEnvironment(inputs).reason).toContain("Interrupted ontology switch")
  expect(existsSync(localSettings)).toBe(false)
  await expect(initializeDevEnvironment({ ...inputs, configureGateway: configure })).rejects.toThrow(
    "Restore space/dev-space before repairing initialization",
  )

  expect(switchDevOntology(inputs, "candidate")).toMatchObject({ branch: "candidate", commit: candidate })
  expect(existsSync(pending)).toBe(false)
  expect(JSON.parse(readFileSync(localSettings, "utf8")).ellamaka.plugin).toEqual(["../plugins/new-plugin"])
  expect(inspectDevEnvironment(inputs)).toMatchObject({ branch: "candidate", ready: true })

  expect(switchDevOntology(inputs, "space/dev-space")).toMatchObject({
    branch: "space/dev-space",
    commit: registered.commit,
  })
  expect(existsSync(pending)).toBe(false)
  expect(JSON.stringify(JSON.parse(readFileSync(localSettings, "utf8")))).not.toContain("new-plugin")
  expect(inspectDevEnvironment(inputs)).toMatchObject({ branch: "space/dev-space", ready: true })
}, 30_000)
