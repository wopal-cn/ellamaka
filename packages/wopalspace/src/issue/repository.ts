export interface RepositoryIdentity {
  host: "github.com"
  owner: string
  repo: string
}

export function parseGitHubRemote(remote: string): RepositoryIdentity | undefined {
  let owner: string | undefined
  let repo: string | undefined
  const ssh = remote.match(/^git@github\.com:([^/]+)\/([^/]+)$/i)
  if (ssh) {
    owner = ssh[1]
    repo = ssh[2]
  } else {
    let url: URL
    try {
      url = new URL(remote)
    } catch {
      return undefined
    }
    if (
      url.hostname.toLowerCase() !== "github.com" ||
      !["https:", "ssh:"].includes(url.protocol) ||
      url.password ||
      (url.username && !(url.protocol === "ssh:" && url.username === "git")) ||
      url.port ||
      url.search ||
      url.hash
    )
      return undefined
    const match = url.pathname.match(/^\/([^/]+)\/([^/]+)\/?$/)
    owner = match?.[1]
    repo = match?.[2]
    if (remote.includes("/../") || remote.includes("/./")) return undefined
  }
  if (!owner || !repo) return undefined
  repo = repo.replace(/\.git$/i, "")
  if (!/^[a-z0-9][a-z0-9-]*$/i.test(owner) || !/^[a-z0-9_.-]+$/i.test(repo) || repo === "." || repo === "..")
    return undefined
  return { host: "github.com", owner: owner.toLowerCase(), repo: repo.toLowerCase() }
}
export function repositoryKey(repo: RepositoryIdentity): string {
  return `${repo.host}/${repo.owner}/${repo.repo}`
}
