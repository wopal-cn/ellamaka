import { describe, expect, it } from "bun:test"
import { parseGitHubRemote } from "../../../src/issue/repository"

describe("GitHub repository identity", () => {
  it("normalizes supported SSH and HTTPS URLs to the same identity", () => {
    expect(parseGitHubRemote("git@github.com:Owner/Repo.git")).toEqual({
      host: "github.com",
      owner: "owner",
      repo: "repo",
    })
    expect(parseGitHubRemote("https://github.com/Owner/Repo.git")).toEqual({
      host: "github.com",
      owner: "owner",
      repo: "repo",
    })
    expect(parseGitHubRemote("ssh://git@github.com/Owner/Repo")).toEqual({
      host: "github.com",
      owner: "owner",
      repo: "repo",
    })
  })
  it("rejects other hosts, embedded credentials and malformed paths", () => {
    for (const remote of [
      "https://github.com.evil.test/a/b",
      "https://user:secret@github.com/a/b",
      "https://gitlab.com/a/b",
      "https://github.com/a/b/c",
      "https://github.com/a/../b",
    ])
      expect(parseGitHubRemote(remote)).toBeUndefined()
  })
})
