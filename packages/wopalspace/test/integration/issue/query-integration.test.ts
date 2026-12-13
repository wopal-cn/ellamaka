import { afterEach, describe, expect, it } from "bun:test"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { createCompatibilityFixture, type CompatibilityFixture } from "../../fixtures/compatibility/git-space"
import { systemGit } from "../../../src/space"
import { createIssueQuery } from "../../../src/issue/query"

const fixtures: CompatibilityFixture[] = []
afterEach(() => {
  while (fixtures.length) fixtures.pop()?.dispose()
})
function fixture() {
  const value = createCompatibilityFixture(join(process.env.TMPDIR ?? "/tmp", "wopalspace-issue-"), "clone")
  fixtures.push(value)
  for (const [name, remote] of [
    ["first", "git@github.com:Owner/Repo.git"],
    ["second", "https://github.com/owner/repo.git"],
    ["third", "https://github.com/owner/other.git"],
  ]) {
    const path = join(value.space, "projects", name!)
    mkdirSync(path, { recursive: true })
    value.git(path, "init", "-q", "-b", "main")
    value.git(path, "remote", "add", "origin", remote!)
  }
  return value
}
const item = (number: number, pull = false) => ({
  number,
  title: `Issue ${number}`,
  state: "open",
  labels: [{ name: "bug" }],
  updated_at: "2026-01-01T00:00:00Z",
  html_url: `https://github.com/owner/repo/issues/${number}`,
  body: "body",
  created_at: "2025-01-01T00:00:00Z",
  ...(pull ? { pull_request: {} } : {}),
})

describe("registered GitHub Issue queries", () => {
  it("deduplicates equivalent remotes, preserves projects, and distinguishes repositories", async () => {
    const value = fixture()
    const calls: string[] = []
    const query = createIssueQuery({
      root: value.space,
      git: systemGit,
      request: async (path) => {
        calls.push(path)
        return path.includes("owner/other") ? [item(1)] : [item(1), item(2, true)]
      },
    })
    const result = await query.list({})
    expect(result.items).toHaveLength(2)
    expect(result.items.find((entry) => entry.repository.repo === "repo")?.projectIds).toEqual([
      "projects/first",
      "projects/second",
    ])
    expect(result.items.map((entry) => entry.number)).toEqual([1, 1])
    expect(calls).toHaveLength(2)
  })
  it("uses the only GitHub remote only when origin is absent", async () => {
    const value = fixture()
    const project = join(value.space, "projects", "first")
    value.git(project, "remote", "set-url", "origin", "https://gitlab.com/owner/repo.git")
    value.git(project, "remote", "add", "github", "https://github.com/owner/repo.git")
    const query = createIssueQuery({ root: value.space, git: systemGit, request: async () => [item(1)] })
    await expect(query.list({ projectId: "projects/first" })).rejects.toThrow()
  })

  it("reports malformed remote responses as aggregate failures", async () => {
    const value = fixture()
    const query = createIssueQuery({ root: value.space, git: systemGit, request: async () => ({ unexpected: true }) })
    const result = await query.list({})
    expect(result.items).toEqual([])
    expect(result.failures.map((entry) => entry.error.code)).toEqual(["ISSUE_REMOTE_FAILED", "ISSUE_REMOTE_FAILED"])
  })

  it("returns scoped failures without exposing underlying remote errors", async () => {
    const value = fixture()
    const query = createIssueQuery({
      root: value.space,
      git: systemGit,
      request: async () => {
        throw new Error("secret-token")
      },
    })
    const result = await query.list({})
    expect(result.items).toEqual([])
    expect(result.failures.map((failure) => failure.error.code)).toEqual(["ISSUE_REMOTE_FAILED", "ISSUE_REMOTE_FAILED"])
    expect(JSON.stringify(result)).not.toContain("secret-token")
    await expect(query.list({ projectId: "projects/first" })).rejects.toThrow()
  })

  it("continues past pages containing only pull requests and binds cursors to scope", async () => {
    const value = fixture()
    let pages = 0
    const query = createIssueQuery({
      root: value.space,
      git: systemGit,
      request: async (path) => {
        pages++
        return new URL(`https://example.test/${path}`).searchParams.get("page") === "1"
          ? Array.from({ length: 100 }, (_, n) => item(n + 1, true))
          : [item(123)]
      },
    })
    const first = await query.list({ projectId: "projects/first", limit: 1 })
    expect(first.items.map((entry) => entry.number)).toEqual([123])
    expect(pages).toBe(2)
    const multi = createIssueQuery({ root: value.space, git: systemGit, request: async () => [item(1), item(2)] })
    const page = await multi.list({ projectId: "projects/first", limit: 1 })
    expect(page.nextCursor).not.toBeNull()
    await expect(multi.list({ projectId: "projects/first", limit: 2, cursor: page.nextCursor! })).rejects.toThrow()
    const next = await multi.list({ projectId: "projects/first", limit: 1, cursor: page.nextCursor! })
    expect(next.items.map((entry) => entry.number)).toEqual([2])
  })

  it("returns a cursor after bounded all-pull-request pages", async () => {
    const value = fixture()
    let pages = 0
    const query = createIssueQuery({
      root: value.space,
      git: systemGit,
      request: async () => {
        pages++
        return Array.from({ length: 100 }, (_, n) => item(n + 1, true))
      },
    })
    const result = await query.list({ projectId: "projects/first" })
    expect(result.items).toEqual([])
    expect(result.nextCursor).not.toBeNull()
    expect(pages).toBe(5)
  })

  it("reads an explicit registered issue and rejects an unrelated repository", async () => {
    const value = fixture()
    const query = createIssueQuery({ root: value.space, git: systemGit, request: async () => item(42) })
    const detail = await query.view({ projectId: "projects/first", number: 42 })
    expect(detail.number).toBe(42)
    expect(detail.body).toBe("body")
    await expect(
      query.view({ projectId: "projects/first", repository: "github.com/owner/other", number: 42 }),
    ).rejects.toThrow()
    await expect(query.view({ projectId: ".wopal", number: 42 })).rejects.toThrow()
  })
})
