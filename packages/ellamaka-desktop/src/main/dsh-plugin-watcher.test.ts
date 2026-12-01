import { expect, test } from "bun:test"
import type { startDshPluginService } from "virtual:opencode-server"
import { startDshProfileWatcher } from "./dsh-plugin-watcher"

test.each([
  { mode: "official", toolsMounted: false, profiles: [], bindsWeb: false },
  { mode: "official", toolsMounted: true, profiles: ["ellamaka-tools"], bindsWeb: false },
  { mode: "adapter", toolsMounted: false, profiles: ["web"], bindsWeb: true },
  { mode: "adapter", toolsMounted: true, profiles: ["web", "ellamaka-tools"], bindsWeb: true },
] as const)(
  "selects the replay owner ($mode, tools: $toolsMounted)",
  async ({ mode, toolsMounted, profiles, bindsWeb }) => {
    const starts: string[][] = []
    const includeEntry = { id: "root", update: async () => {} }
    const watcher = { stop: async () => {}, replay: async () => ({ ok: true as const }) }
    let replay: ReturnType<typeof startDshPluginService>["replay"] | undefined
    const service = startDshProfileWatcher(
      {
        hmrMode: mode,
        includeEntry,
        pluginActivation: {
          bind: (next) => {
            replay = next
          },
        },
      },
      toolsMounted ? { includeEntry } : undefined,
      (containers) => {
        starts.push(containers.map(({ profile }) => profile))
        return watcher
      },
    )
    expect(starts).toEqual(profiles.length === 0 ? [] : [profiles])
    expect(service).toBe(profiles.length === 0 ? undefined : watcher)
    expect(await replay?.()).toEqual(bindsWeb ? { ok: true } : undefined)
  },
)
