/**
 * Run environment injected by `script/e2e-runner.ts`.
 *
 * The App Playwright suite must never fall back to fixed dev ports, a real
 * backend, or a shared report directory. Every consumer validates the complete
 * runner-owned environment and fails closed when it is absent.
 */
export type AppE2eEnvironment = {
  readonly runId: string
  readonly webOrigin: string
  readonly serverOrigin: string
  readonly serverHost: string
  readonly serverPort: string
  readonly reportDir: string
  readonly outputDir: string
  readonly artifactDir: string
}

function requireValue(name: string): string {
  const value = process.env[name]
  if (!value) {
    throw new Error(
      `Missing ${name}: run the App Playwright suite through \`bun run --cwd packages/ellamaka-app test:e2e\` (script/e2e-runner.ts). Direct Playwright execution is refused because it lacks owned resources.`,
    )
  }
  return value
}

function loopbackOrigin(name: string, value: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error(`${name} must be a valid loopback HTTP origin, received: ${value}`)
  }
  if (
    url.protocol !== "http:" ||
    url.hostname !== "127.0.0.1" ||
    !url.port ||
    url.pathname !== "/" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error(`${name} must be an ephemeral loopback http://127.0.0.1:<port> origin, received: ${value}`)
  }
  return url.origin
}

export function readAppE2eEnvironment(): AppE2eEnvironment {
  const runId = requireValue("ELLAMAKA_E2E_RUN_ID")
  const webOrigin = loopbackOrigin("ELLAMAKA_E2E_WEB_ORIGIN", requireValue("ELLAMAKA_E2E_WEB_ORIGIN"))
  const serverOrigin = loopbackOrigin("ELLAMAKA_E2E_SERVER_ORIGIN", requireValue("ELLAMAKA_E2E_SERVER_ORIGIN"))
  const serverHost = requireValue("PLAYWRIGHT_SERVER_HOST")
  const serverPort = requireValue("PLAYWRIGHT_SERVER_PORT")
  const reportDir = requireValue("ELLAMAKA_E2E_REPORT_DIR")
  const outputDir = requireValue("ELLAMAKA_E2E_OUTPUT_DIR")
  const artifactDir = requireValue("ELLAMAKA_E2E_ARTIFACT_DIR")
  if (webOrigin === serverOrigin) {
    throw new Error("ELLAMAKA_E2E_WEB_ORIGIN and ELLAMAKA_E2E_SERVER_ORIGIN must be distinct resources")
  }
  if (serverHost !== "127.0.0.1" || new URL(serverOrigin).port !== serverPort) {
    throw new Error("PLAYWRIGHT_SERVER_HOST/PORT must match the injected loopback server origin")
  }
  return { runId, webOrigin, serverOrigin, serverHost, serverPort, reportDir, outputDir, artifactDir }
}
