import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { githubLoginEnvironment, githubTokenCandidates } from "./github-credentials"

const execFileAsync = promisify(execFile)
export type GhRunner = (args: readonly string[], cwd: string) => Promise<string>
export const runGithubCli: GhRunner = async (args, cwd) => {
  const { stdout } = await execFileAsync("gh", [...args], {
    cwd,
    encoding: "utf8",
    timeout: 60_000,
    maxBuffer: 16 * 1024 * 1024,
    env: githubLoginEnvironment(),
  })
  return stdout
}
export function githubTokenHeaders(token: string): Record<string, string> {
  return { Authorization: "Bearer " + token, Accept: "application/vnd.github+json", "User-Agent": "wopal-ontology" }
}
export type GithubFailure = "auth" | "not-found" | "rate-limited" | "remote"
export class GithubRequestError extends Error {
  constructor(
    readonly kind: GithubFailure,
    message: string,
  ) {
    super(message)
    this.name = "GithubRequestError"
  }
}

/**
 * Classify one failed request from observable evidence only.
 *
 * The credential fallback must never rewrite the reason: a signed-in user who
 * asks for a missing issue must see "not found", not "authentication
 * unavailable", and an exhausted rate limit is a transient upstream condition,
 * not a permission problem.
 */
function classifyStatus(status: number, rateLimited: boolean): GithubRequestError {
  if (status === 404) return new GithubRequestError("not-found", "GitHub resource was not found")
  if (status === 403 && rateLimited) return new GithubRequestError("rate-limited", "GitHub rate limit was exhausted")
  if (status === 401 || status === 403) return new GithubRequestError("auth", "GitHub authentication is unavailable")
  return new GithubRequestError("remote", "GitHub request failed")
}

/** Recognize the status GitHub CLI reports for a failed request without leaking its raw output. */
function cliStatus(error: unknown): number | undefined {
  if (error === null || typeof error !== "object") return undefined
  const value: unknown = Reflect.get(error, "stderr") ?? Reflect.get(error, "message")
  if (typeof value !== "string") return undefined
  const match = value.match(/\b(?:HTTP|status code)[ :]*(\d{3})\b/i) ?? value.match(/\b(4\d{2}|5\d{2})\b/)
  return match ? Number(match[1]) : undefined
}
/** GitHub CLI reports rate limiting as a 403 whose body names the limit. */
function cliRateLimited(error: unknown): boolean {
  if (error === null || typeof error !== "object") return false
  const value: unknown = Reflect.get(error, "stderr") ?? Reflect.get(error, "message")
  return typeof value === "string" && /rate limit/i.test(value)
}
/**
 * GitHub CLI answers a request made without a login in prose, not with a status
 * code. Recognize that evidence so an unauthenticated user sees an
 * authentication error instead of a transport failure.
 */
function cliUnauthenticated(error: unknown): boolean {
  if (error === null || typeof error !== "object") return false
  const value: unknown = Reflect.get(error, "stderr") ?? Reflect.get(error, "message")
  if (typeof value !== "string") return false
  return (
    /^\s*(?:to get started with GitHub CLI, please run:\s*)?gh auth login\b/im.test(value) ||
    /^\s*you (?:are not|aren't) logged in ?to (?:any GitHub hosts|github\.com)\b/im.test(value) ||
    /^\s*(?:gh:\s*)?bad credentials\s*\.?\s*$/im.test(value)
  )
}

export function createGithubRequest(options: {
  wopalHome: string
  run?: GhRunner
  tokens?: () => readonly string[]
  fetcher?: (url: string, init?: RequestInit) => Promise<Response>
}) {
  const run = options.run ?? runGithubCli
  const tokens = options.tokens ?? (() => githubTokenCandidates(options.wopalHome))
  const fetcher = options.fetcher ?? fetch
  return async (path: string, cwd: string): Promise<unknown> => {
    if (!/^repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/issues(?:\/\d+|\?[^#]*)$/.test(path))
      throw new GithubRequestError("remote", "Invalid GitHub endpoint")
    let cli: GithubRequestError | undefined
    try {
      return JSON.parse(await run(["api", path], cwd))
    } catch (error) {
      // Keep the real failure category from the CLI before trying any fallback.
      const status = cliStatus(error)
      cli =
        status !== undefined
          ? classifyStatus(status, cliRateLimited(error))
          : cliUnauthenticated(error)
            ? new GithubRequestError("auth", "GitHub authentication is unavailable")
            : undefined
    }
    const candidates = tokens()
    if (!candidates.length) throw cli ?? new GithubRequestError("remote", "GitHub request failed")
    let fallback: GithubRequestError | undefined
    for (const token of candidates) {
      try {
        const response = await fetcher(`https://api.github.com/${path}`, { headers: githubTokenHeaders(token) })
        if (response.ok) return await response.json()
        fallback = classifyStatus(
          response.status,
          response.headers.get("x-ratelimit-remaining") === "0" || /rate limit/i.test(await safeText(response)),
        )
      } catch {
        fallback = new GithubRequestError("remote", "GitHub request failed")
      }
    }
    // A definite verdict from either path outranks a generic transport failure.
    if (cli?.kind === "not-found") throw cli
    if (fallback?.kind === "not-found") throw fallback
    if (fallback?.kind === "auth") throw fallback
    if (cli?.kind === "auth") throw cli
    throw fallback ?? cli ?? new GithubRequestError("remote", "GitHub request failed")
  }
}

/** Read a response body for classification without ever surfacing it to callers. */
async function safeText(response: Response): Promise<string> {
  try {
    return await response.text()
  } catch {
    return ""
  }
}
