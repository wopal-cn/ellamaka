import { readFile } from "node:fs/promises"

const DEFAULT_MODELS_URL = "https://models.opencode.ai"

// The catalog is a multi-megabyte download (~6.6 MB at the time of writing),
// and the network is routinely slower than a build-time deadline suggests.
// A too-tight budget silently downgrades the build to the committed snapshot:
// the build still succeeds, but its embedded provider list is whatever the
// snapshot held when someone last refreshed it. Match the runtime fetch
// budget in `@wopal/ellamaka-core/models-dev` (10s) so build-time and
// run-time agree on when the network counts as unavailable.
const DEFAULT_TIMEOUT_MS = 10_000

export { DEFAULT_TIMEOUT_MS }

type CatalogSource = "explicit" | "network" | "snapshot" | "empty"

type Response = {
  readonly ok: boolean
  readonly text: () => Promise<string>
}

export interface ModelCatalogResult {
  readonly data: string
  readonly source: CatalogSource
}

export interface LoadModelCatalogOptions {
  readonly explicitPath?: string
  readonly snapshotPath: string
  readonly sourceUrl?: string
  readonly release: boolean
  readonly fetch?: (url: string, options: { signal: AbortSignal }) => Promise<Response>
  readonly readFile?: (path: string) => Promise<string>
  readonly warn?: (message: string) => void
  readonly timeoutMs?: number
}

/**
 * The environment inputs the generator adapter reads for the catalog.
 *
 * Kept pure so the Ellamaka-namespaced mapping is provable without importing
 * the generator script itself (it runs top-level await and chdirs at import
 * time). Only the branded `ELLAMAKA_*` names are recognized; upstream names
 * resolve to `undefined` so a stale environment cannot smuggle a catalog in.
 */
export function catalogEnvironment(env: Record<string, string | undefined>): {
  explicitPath: string | undefined
  sourceUrl: string | undefined
} {
  return {
    explicitPath: env.ELLAMAKA_MODELS_API_JSON,
    sourceUrl: env.ELLAMAKA_MODELS_URL,
  }
}

/**
 * The build-time define key every bundling entry must set so the compiled
 * binary carries the inline catalog under the branded identifier. Centralised
 * so the build scripts and the runtime global
 * (`@wopal/ellamaka-core/models-dev`) cannot drift to a different identifier.
 */
export const MODELS_DEV_DEFINE_KEY = "ELLAMAKA_MODELS_DEV"

export function modelsDevDefine(modelsData: string): Record<string, string> {
  return { [MODELS_DEV_DEFINE_KEY]: modelsData }
}

function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === "object" && input !== null && !Array.isArray(input)
}

function isValidCatalog(input: unknown): input is Record<string, unknown> {
  // Keep this provider-record boundary aligned with ModelsDev. The catalog's
  // model fields evolve upstream independently, so validating the full model
  // schema here would reject valid newer snapshots.
  if (!isRecord(input)) return false
  const entries = Object.entries(input)
  if (entries.length === 0) return false

  return entries.every(
    ([id, provider]) =>
      isRecord(provider) &&
      provider.id === id &&
      typeof provider.name === "string" &&
      Array.isArray(provider.env) &&
      provider.env.every((item) => typeof item === "string") &&
      isRecord(provider.models) &&
      Object.keys(provider.models).length > 0 &&
      Object.values(provider.models).every(isRecord),
  )
}

function validCatalogText(text: string): string | undefined {
  try {
    return isValidCatalog(JSON.parse(text)) ? text : undefined
  } catch {
    return undefined
  }
}

async function loadValidFile(input: {
  readonly path: string | undefined
  readonly label: string
  readonly read: (path: string) => Promise<string>
  readonly warn: (message: string) => void
}) {
  const { path, label, read, warn } = input
  if (!path) return
  try {
    const catalog = validCatalogText(await read(path))
    if (!catalog) warn(`Ignoring invalid ${label} provider catalog`)
    return catalog
  } catch {
    warn(`Unable to read ${label} provider catalog`)
    return
  }
}

async function loadValidNetworkCatalog(input: {
  readonly sourceUrl: string
  readonly fetch: NonNullable<LoadModelCatalogOptions["fetch"]>
  readonly timeoutMs: number
  readonly warn: (message: string) => void
}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), input.timeoutMs)
  try {
    const base = input.sourceUrl.replace(/\/$/, "")
    const response = await input.fetch(`${base}/api.json`, { signal: controller.signal })
    if (!response.ok) {
      input.warn("Provider catalog endpoint returned a non-OK response; falling back to local snapshot")
      return
    }
    const catalog = validCatalogText(await response.text())
    if (!catalog) input.warn("Provider catalog endpoint returned invalid data; falling back to local snapshot")
    return catalog
  } catch {
    input.warn("Failed to fetch provider catalog; falling back to local snapshot")
    return
  } finally {
    clearTimeout(timer)
  }
}

export async function loadModelCatalog(options: LoadModelCatalogOptions): Promise<ModelCatalogResult> {
  const read = options.readFile ?? ((path: string) => readFile(path, "utf8"))
  const warn = options.warn ?? console.warn
  const explicit = await loadValidFile({
    path: options.explicitPath,
    label: "explicit",
    read,
    warn,
  })
  if (explicit) return { data: explicit, source: "explicit" }

  const network = await loadValidNetworkCatalog({
    sourceUrl: options.sourceUrl ?? DEFAULT_MODELS_URL,
    fetch: options.fetch ?? globalThis.fetch,
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    warn,
  })
  if (network) return { data: network, source: "network" }

  const snapshot = await loadValidFile({
    path: options.snapshotPath,
    label: "snapshot",
    read,
    warn,
  })
  if (snapshot) return { data: snapshot, source: "snapshot" }

  const message = "No valid provider catalog available for release build"
  if (options.release) throw new Error(message)
  warn(`${message}; continuing development build with an empty catalog`)
  return { data: "{}", source: "empty" }
}
