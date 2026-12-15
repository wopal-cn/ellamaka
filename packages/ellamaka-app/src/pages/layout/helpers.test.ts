import { describe, expect, test } from "bun:test"
import { displayName } from "./helpers"

describe("project display name", () => {
  test("formats fallback project display name", () => {
    expect(displayName({ worktree: "/tmp/app" })).toBe("app")
    expect(displayName({ worktree: "/tmp/app", name: "My App" })).toBe("My App")
  })
})
