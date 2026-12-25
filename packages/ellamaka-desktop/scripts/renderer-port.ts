/**
 * Named development renderer port injection. The named development launcher
 * passes an already allocated decimal loopback port in
 * `ELLAMAKA_DEV_RENDERER_PORT`; only a named development launch applies it as
 * `renderer.server.host=127.0.0.1`, `port` and `strictPort=true`. Without the
 * named-launch markers (other dev entry, packaged build) electron-vite keeps
 * its existing default server behavior, even if the variable is present.
 */
export function resolveDevRendererServer(
  env: Record<string, string | undefined> = process.env,
  named = false,
): { host: "127.0.0.1"; port: number; strictPort: true } | undefined {
  if (!named) return undefined
  const raw = env.ELLAMAKA_DEV_RENDERER_PORT
  if (raw === undefined || raw === "") return undefined
  if (!/^[1-9][0-9]*$/.test(raw)) {
    throw new Error(`Invalid ELLAMAKA_DEV_RENDERER_PORT: ${JSON.stringify(raw)} (expected a decimal TCP port)`)
  }
  const port = Number(raw)
  if (!Number.isInteger(port) || port > 65535) {
    throw new Error(`Invalid ELLAMAKA_DEV_RENDERER_PORT: ${JSON.stringify(raw)} (expected 1-65535)`)
  }
  return { host: "127.0.0.1", port, strictPort: true }
}
