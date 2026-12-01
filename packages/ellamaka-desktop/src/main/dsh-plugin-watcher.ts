import type { DshPluginServiceOptions, startDshPluginService } from "virtual:opencode-server"

type Container = Omit<DshPluginServiceOptions["containers"][number], "profile">

type ProfileHost = Partial<Container> & {
  hmrMode?: "official" | "adapter"
  pluginActivation?: { bind(replay: ReturnType<typeof startDshPluginService>["replay"]): void }
}

export function startDshProfileWatcher(
  web: ProfileHost | undefined,
  tools: ProfileHost | undefined,
  start: (containers: DshPluginServiceOptions["containers"]) => ReturnType<typeof startDshPluginService>,
) {
  const containers: DshPluginServiceOptions["containers"] = []
  if (web?.includeEntry && web.hmrMode !== "official") {
    containers.push({ profile: "web", ctx: web.ctx, includeEntry: web.includeEntry, stackContext: web.stackContext })
  }
  if (tools?.includeEntry) {
    containers.push({
      profile: "ellamaka-tools",
      ctx: tools.ctx,
      includeEntry: tools.includeEntry,
      stackContext: tools.stackContext,
    })
  }
  if (containers.length === 0) return

  const service = start(containers)
  if (web?.includeEntry && web.hmrMode !== "official") web.pluginActivation?.bind(() => service.replay())
  return service
}
