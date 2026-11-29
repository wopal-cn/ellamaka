/**
 * Electron's remote-debugging (CDP) switch, resolved as a pure decision so the
 * gating and the port default are directly assertable without launching a GUI.
 *
 * Dev builds enable it by exporting `ELLAMAKA_DESKTOP_CDP=1`; the port comes
 * from `ELLAMAKA_DESKTOP_CDP_PORT` and defaults to Electron's own 9222. The
 * packaged app never opens the port, whatever the environment says.
 */
export type DesktopCdpEnv = Record<string, string | undefined>

export const DEFAULT_DESKTOP_CDP_PORT = "9222"

export function desktopCdpEnabled(isPackaged: boolean, env: DesktopCdpEnv): boolean {
  return !isPackaged && env.ELLAMAKA_DESKTOP_CDP === "1"
}

export function resolveDesktopCdpPort(env: DesktopCdpEnv): string {
  return env.ELLAMAKA_DESKTOP_CDP_PORT ?? DEFAULT_DESKTOP_CDP_PORT
}
