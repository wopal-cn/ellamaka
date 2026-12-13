import { describe, expect, it } from "bun:test"
import { parsePlan, PlanError } from "../../../src/plan/parse"

const header = `# Example delivery\n\n- **Format**: wopal-plan/v1\n- **Project ID**: projects/app\n- **Source**: issue:github.com/owner/repo#1\n- **Design Source**: proposal reference\n\n## Implementation\n`
describe("plan v1 parsing", () => {
  it("extracts task identity and completion while ignoring fenced markers", () => {
    const document =
      header +
      "### Task alpha: First\n- [x] Done\n```md\n### Task fake: Fake\n- [x] Done\n```\n### Task beta: Second\n- [ ] Done\n"
    const result = parsePlan(document, "projects/app")
    expect(result.title).toBe("Example delivery")
    expect(result.tasks).toEqual([
      { id: "alpha", title: "First", completed: true },
      { id: "beta", title: "Second", completed: false },
    ])
    expect(result.taskSummary).toEqual({ total: 2, completed: 1 })
    expect(result.designSource).toBe("proposal reference")
  })
  it("accepts zero tasks and missing Done markers", () => {
    expect(parsePlan(header, "projects/app").taskSummary).toEqual({ total: 0, completed: 0 })
    expect(parsePlan(header + "### Task 1: Work\n", "projects/app").tasks[0]?.completed).toBe(false)
  })
  it("classifies legacy documents before inspecting task details", () => {
    try {
      parsePlan("# Old\n## Tasks\n### Task 1: Work\n- [x] Done\n- [ ] Done\n", "projects/app")
      throw new Error("expected failure")
    } catch (error) {
      expect((error as PlanError).code).toBe("PLAN_LEGACY_FORMAT_UNSUPPORTED")
    }
  })
  it("skips historical files before parsing unrelated legacy metadata", () => {
    try {
      parsePlan("# Old\n- **Source**: first\n- **Source**: second\n## Metadata\n", "projects/app")
      throw new Error("expected failure")
    } catch (error) {
      expect((error as PlanError).code).toBe("PLAN_LEGACY_FORMAT_UNSUPPORTED")
    }
  })
  it("rejects duplicate metadata, task IDs, Done marks and wrong project", () => {
    for (const text of [
      header.replace("## Implementation", "- **Source**: issue:github.com/a/b#2\n## Implementation"),
      header + "### Task 1: A\n### Task 1: B\n",
      header + "### Task 1: A\n- [ ] Done\n- [X] Done\n",
      header.replace("projects/app", "projects/other"),
    ])
      expect(() => parsePlan(text, "projects/app")).toThrow(PlanError)
  })
  it("distinguishes legacy and unsupported formats", () => {
    for (const [text, code] of [
      ["# Old\n## Metadata\n", "PLAN_LEGACY_FORMAT_UNSUPPORTED"],
      [header.replace("wopal-plan/v1", "wopal-plan/v2"), "PLAN_FORMAT_UNSUPPORTED"],
    ]) {
      try {
        parsePlan(text!, "projects/app")
        throw new Error("expected failure")
      } catch (error) {
        expect(String((error as PlanError).code)).toBe(code)
      }
    }
  })
})
