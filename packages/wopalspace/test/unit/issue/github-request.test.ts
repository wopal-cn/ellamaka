import { describe, expect, it } from "bun:test"
import { createGithubRequest, GithubRequestError } from "../../../src/github-request"

describe("shared GitHub request", () => {
  it("uses gh first and returns parsed data", async () => {
    const request = createGithubRequest({ wopalHome: "/unused", run: async () => '{"number":7}', tokens: () => [] })
    expect(await request("repos/owner/repo/issues/7", "/isolated")).toEqual({ number: 7 })
  })
  it("uses token fallback without exposing credentials", async () => {
    const request = createGithubRequest({
      wopalHome: "/unused",
      run: async () => {
        throw new Error("unavailable")
      },
      tokens: () => ["private-token"],
      fetcher: async (_url, init) => {
        expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer private-token")
        return Response.json({ number: 7 })
      },
    })
    expect(await request("repos/owner/repo/issues/7", "/isolated")).toEqual({ number: 7 })
    const failure = createGithubRequest({
      wopalHome: "/unused",
      run: async () => {
        throw new Error("private-token")
      },
      tokens: () => ["private-token"],
      fetcher: async () => new Response("private-token", { status: 401 }),
    })
    try {
      await failure("repos/owner/repo/issues/7", "/isolated")
      throw new Error("expected failure")
    } catch (error) {
      expect(error).toBeInstanceOf(GithubRequestError)
      expect(String(error)).not.toContain("private-token")
    }
  })
})

describe("shared GitHub failure classification", () => {
  const failing = (status: number | undefined, options: { tokens?: readonly string[]; body?: string } = {}) =>
    createGithubRequest({
      wopalHome: "/unused",
      run: async () => {
        const error = new Error("gh failed")
        if (status !== undefined) Object.assign(error, { stderr: `HTTP ${status}: ${options.body ?? "error"}` })
        throw error
      },
      tokens: () => options.tokens ?? [],
      fetcher: async () => new Response(options.body ?? "error", { status: status ?? 500 }),
    })

  it("keeps a not-found verdict when no fallback credential exists", async () => {
    const request = failing(404)
    await expect(request("repos/owner/repo/issues/9", "/isolated")).rejects.toMatchObject({ kind: "not-found" })
  })

  it("does not report authentication failure for a missing issue", async () => {
    const request = failing(404, { tokens: ["token"] })
    await expect(request("repos/owner/repo/issues/9", "/isolated")).rejects.toMatchObject({ kind: "not-found" })
  })

  it("separates authentication from a transport failure", async () => {
    await expect(failing(401, { tokens: ["token"] })("repos/o/r/issues/1", "/i")).rejects.toMatchObject({
      kind: "auth",
    })
    await expect(failing(502, { tokens: ["token"] })("repos/o/r/issues/1", "/i")).rejects.toMatchObject({
      kind: "remote",
    })
  })

  it("classifies an exhausted rate limit as a transient remote failure", async () => {
    const request = createGithubRequest({
      wopalHome: "/unused",
      run: async () => {
        throw Object.assign(new Error("gh failed"), { stderr: "HTTP 403: API rate limit exceeded" })
      },
      tokens: () => ["token"],
      fetcher: async () =>
        Response.json(
          { message: "API rate limit exceeded" },
          { status: 403, headers: { "x-ratelimit-remaining": "0" } },
        ),
    })
    await expect(request("repos/o/r/issues/1", "/i")).rejects.toMatchObject({ kind: "rate-limited" })
  })
})

describe("shared GitHub unauthenticated CLI", () => {
  const prose = (text: string, tokens: readonly string[] = []) =>
    createGithubRequest({
      wopalHome: "/unused",
      run: async () => {
        throw Object.assign(new Error("gh failed"), { stderr: text })
      },
      tokens: () => tokens,
      fetcher: async () => new Response("error", { status: 500 }),
    })

  it("classifies a CLI login prompt as authentication failure", async () => {
    for (const text of [
      "To get started with GitHub CLI, please run: gh auth login",
      "You are not logged into any GitHub hosts. To log in, run: gh auth login",
      "gh: Bad credentials",
    ]) {
      await expect(prose(text)("repos/o/r/issues/1", "/i")).rejects.toMatchObject({ kind: "auth" })
    }
  })

  it("keeps a genuine network failure as a remote error", async () => {
    const request = prose("error connecting to api.github.com: dial tcp: lookup failed")
    await expect(request("repos/o/r/issues/1", "/i")).rejects.toMatchObject({ kind: "remote" })
  })

  it("keeps proxy authentication as a transport failure, with or without a status", async () => {
    for (const text of [
      'Get "https://api.github.com/repos/owner/repo/issues/1": Proxy Authentication Required',
      "HTTP 407: Proxy Authentication Required",
    ]) {
      await expect(prose(text)("repos/o/r/issues/1", "/i")).rejects.toMatchObject({ kind: "remote" })
    }
  })

  it("keeps unauthenticated and network failures as distinct kinds", async () => {
    const auth = await kindOf(prose("gh auth login is required"))
    const remote = await kindOf(prose("network is unreachable"))
    expect(auth).toBe("auth")
    expect(remote).toBe("remote")
  })
})

/** Failure kind of one controlled request. */
async function kindOf(request: (path: string, cwd: string) => Promise<unknown>): Promise<string | undefined> {
  try {
    await request("repos/owner/repo/issues/1", "/i")
    return undefined
  } catch (error) {
    return (error as { kind?: string }).kind
  }
}
