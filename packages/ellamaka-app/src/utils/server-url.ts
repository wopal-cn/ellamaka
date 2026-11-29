/**
 * Server URL resolution for the browser entry.
 *
 * Extracted from `entry.tsx` so the routing/branding rules are exercised
 * directly instead of by matching the entry file's text: the web build reads
 * its backend origin from the ELLAMAKA-branded Vite env vars in dev and from
 * `location.origin` in production.
 */
export type ServerUrlInput = {
  /** `location.hostname` of the hosting page. */
  hostname: string
  /** Vite dev mode. */
  dev: boolean
  /** `import.meta.env.VITE_ELLAMAKA_SERVER_HOST`, if set. */
  envHost?: string
  /** `import.meta.env.VITE_ELLAMAKA_SERVER_PORT`, if set. */
  envPort?: string
  /** `location.origin`, used by the production build. */
  origin: string
}

/** Hosts still served by the legacy localhost backend. */
const LEGACY_HOST_SUFFIX = "opencode.ai"
const LEGACY_ORIGIN = "http://localhost:4096"

const DEV_HOST_FALLBACK = "localhost"
const DEV_PORT_FALLBACK = "4096"

export function resolveServerUrl(input: ServerUrlInput): string {
  if (input.hostname.includes(LEGACY_HOST_SUFFIX)) return LEGACY_ORIGIN
  if (input.dev) {
    return `http://${input.envHost ?? DEV_HOST_FALLBACK}:${input.envPort ?? DEV_PORT_FALLBACK}`
  }
  return input.origin
}
