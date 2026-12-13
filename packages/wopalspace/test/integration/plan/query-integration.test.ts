import { afterEach, describe, expect, it } from "bun:test"
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createCompatibilityFixture, type CompatibilityFixture } from "../../fixtures/compatibility/git-space"
import { createPlanQuery } from "../../../src/plan/query"

const fixtures: CompatibilityFixture[] = []
afterEach(() => {
  while (fixtures.length) fixtures.pop()?.dispose()
})
function fixture() {
  const value = createCompatibilityFixture(join(process.env.TMPDIR ?? "/tmp", "wopalspace-plan-"), "clone")
  fixtures.push(value)
  for (const name of ["app", "group/nested"]) {
    const project = join(value.space, "projects", name)
    mkdirSync(project, { recursive: true })
    value.git(project, "init", "-q", "-b", "main")
  }
  return value
}
function document(projectId: string, title: string) {
  return `# ${title}\n- **Format**: wopal-plan/v1\n- **Project ID**: ${projectId}\n- **Source**: issue:github.com/owner/repo#1\n\n## Tasks\n### Task first: Work\n- [x] Done\n`
}
function put(root: string, project: string, name: string, body: string, done = false) {
  const directory = join(root, ".wopal-space/plans", project, ...(done ? ["done"] : []))
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, `${name}.md`), body)
}
describe("plan document queries", () => {
  it("queries direct and done documents for nested projects, filtering and paging", () => {
    const value = fixture()
    put(value.space, "app", "first", document("projects/app", "First"))
    put(value.space, "group/nested", "second", document("projects/group/nested", "Second"), true)
    put(value.space, "app", "legacy", "# Old\n## Metadata\n")
    const query = createPlanQuery({ root: value.space })
    const list = query.list({ limit: 1 })
    expect(list.total).toBe(2)
    expect(list.items).toHaveLength(1)
    expect(list.hasMore).toBe(true)
    expect(list.failures).toEqual([])
    const page = query.list({ offset: 1, limit: 1 })
    expect(page.items[0]?.projectId).toBe("projects/group/nested")
    const detail = query.view({ projectId: "projects/group/nested", planName: "second" })
    expect(detail.tasks).toEqual([{ id: "first", title: "Work", completed: true }])
    expect(detail.document).toContain("Second")
    expect(() => query.view({ projectId: "projects/app", planName: "legacy" })).toThrow()
  })
  it("reports unsupported new format and ambiguous identities even when one document is malformed", () => {
    const value = fixture()
    put(value.space, "app", "same", document("projects/app", "Good"))
    put(value.space, "app", "same", document("projects/app", "New").replace("wopal-plan/v1", "wopal-plan/v2"), true)
    const query = createPlanQuery({ root: value.space })
    const result = query.list({ projectId: "projects/app" })
    expect(result.items).toEqual([])
    expect(result.failures.map((item) => item.error.code)).toContain("PLAN_AMBIGUOUS")
    expect(() => query.view({ projectId: "projects/app", planName: "same" })).toThrow()
  })

  it("rejects a plan document symlink to another project inside the Space", () => {
    const value = fixture()
    put(value.space, "group/nested", "other", document("projects/group/nested", "Other"))
    const directory = join(value.space, ".wopal-space/plans/app")
    mkdirSync(directory, { recursive: true })
    symlinkSync(join(value.space, ".wopal-space/plans/group/nested/other.md"), join(directory, "alias.md"))
    const query = createPlanQuery({ root: value.space })
    expect(() => query.view({ projectId: "projects/app", planName: "alias" })).toThrow()
    expect(query.list({}).failures.map((item) => item.error.code)).toContain("PLAN_PATH_ESCAPE")
  })
  it("reports duplicate identities and prevents symlink escape", () => {
    const value = fixture()
    put(value.space, "app", "same", document("projects/app", "First"))
    put(value.space, "app", "same", document("projects/app", "Second"), true)
    const directory = join(value.space, ".wopal-space/plans/app")
    writeFileSync(join(value.root, "outside.md"), document("projects/app", "Outside"))
    symlinkSync(join(value.root, "outside.md"), join(directory, "escape.md"))
    const query = createPlanQuery({ root: value.space })
    expect(() => query.view({ projectId: "projects/app", planName: "same" })).toThrow()
    expect(() => query.view({ projectId: "projects/app", planName: "escape" })).toThrow()
    expect(() => query.view({ projectId: "projects/app", planName: "../escape" })).toThrow()
    const list = query.list({})
    expect(list.items).toEqual([])
    expect(list.failures.map((item) => item.error.code)).toContain("PLAN_AMBIGUOUS")
  })
})
