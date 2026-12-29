import type { BuildChannel } from "../channel-resolve"

export type EmbeddedWebUiBuildOptions = {
  cmd: string[]
  cwd: string
  env: Record<string, string | undefined>
  stdout: "pipe"
  stderr: "pipe"
}

// Spawn options for the App build that becomes the embedded Web UI. The App
// resolves its channel from ELLAMAKA_CHANNEL, while release builds derive it
// from the version shape; pass the binary's resolved channel explicitly.
export function embeddedWebUiBuildOptions(
  appDir: string,
  channel: BuildChannel,
  base: Record<string, string | undefined> = process.env,
): EmbeddedWebUiBuildOptions {
  return {
    cmd: ["bun", "run", "build"],
    cwd: appDir,
    env: { ...base, ELLAMAKA_CHANNEL: channel },
    stdout: "pipe",
    stderr: "pipe",
  }
}
