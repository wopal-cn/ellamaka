export function configureMacChromiumTempDirectory(
  platform: NodeJS.Platform,
  userData: string,
  env: NodeJS.ProcessEnv,
): void {
  if (platform === "darwin") env.MAC_CHROMIUM_TMPDIR = userData
}

export async function startOptionalNetLog(start: () => Promise<void>, warn: (error: unknown) => void): Promise<void> {
  try {
    await start()
  } catch (error) {
    warn(error)
  }
}
