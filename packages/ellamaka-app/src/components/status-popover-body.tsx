import { Button } from "@wopal/ui/button"
import { useDialog } from "@wopal/ui/context/dialog"
import { Icon } from "@wopal/ui/icon"
import { Switch } from "@wopal/ui/switch"
import { Tabs } from "@wopal/ui/tabs"
import { useMutation, useQueryClient } from "@tanstack/solid-query"
import { showToast } from "@wopal/ui/toast"
import { useLocation, useNavigate } from "@solidjs/router"
import {
  type Accessor,
  createMemo,
  createResource,
  createSignal,
  For,
  type JSXElement,
  onCleanup,
  Show,
} from "solid-js"
import { ServerHealthIndicator, ServerRow } from "@/components/server/server-row"
import { useLanguage } from "@/context/language"
import { useSDK } from "@/context/sdk"
import { ServerConnection, useServer } from "@/context/server"
import { useSync } from "@/context/sync"
import { type ServerHealth } from "@/utils/server-health"
import { useQueryOptions } from "@/context/server-sync"
import { pathKey } from "@/utils/path-key"
import { useServers } from "@/context/servers"
import { resolveServerHealthKey } from "@/utils/server-health"
import { serverSwitchRedirect } from "@/utils/server-switch-route"
import { sandboxControlConfig } from "./prompt-input/sandbox-control"
import { describeStatusPlugin, formatDshReason, statusPlugins } from "./status-plugins"

const pluginEmptyMessage = (value: string, file: string): JSXElement => {
  const parts = value.split(file)
  if (parts.length === 1) return value
  return (
    <>
      {parts[0]}
      <code class="bg-surface-raised-base px-1.5 py-0.5 rounded-sm text-text-base">{file}</code>
      {parts.slice(1).join(file)}
    </>
  )
}

const listServersByHealth = (
  list: ServerConnection.Any[],
  active: ServerConnection.Key | undefined,
  status: Record<ServerConnection.Key, ServerHealth | undefined>,
) => {
  if (!list.length) return list
  const order = new Map(list.map((url, index) => [url, index] as const))
  const rank = (value?: ServerHealth) => {
    if (value?.healthy === true) return 0
    if (value?.healthy === false) return 2
    return 1
  }

  return list.slice().sort((a, b) => {
    if (ServerConnection.key(a) === active) return -1
    if (ServerConnection.key(b) === active) return 1
    const diff = rank(status[ServerConnection.key(a)]) - rank(status[ServerConnection.key(b)])
    if (diff !== 0) return diff
    return (order.get(a) ?? 0) - (order.get(b) ?? 0)
  })
}

const useMcpToggleMutation = () => {
  const sync = useSync()
  const sdk = useSDK()
  const language = useLanguage()
  const queryClient = useQueryClient()
  const queryOptions = useQueryOptions()

  return useMutation(() => ({
    mutationFn: async (name: string) => {
      const status = sync.data.mcp[name]
      if (status?.status === "connected") {
        await sdk.client.mcp.disconnect({ name })
        return
      }
      if (status?.status === "needs_auth") {
        await sdk.client.mcp.auth.authenticate({ name })
        return
      }
      await sdk.client.mcp.connect({ name })
    },
    onSuccess: () => queryClient.refetchQueries(queryOptions.mcp(pathKey(sync.directory))),
    onError: (err) => {
      showToast({
        variant: "error",
        title: language.t("common.requestFailed"),
        description: err instanceof Error ? err.message : String(err),
      })
    },
  }))
}

type ServerStatusState = {
  servers: () => ServerConnection.Any[]
  healthOf: (key: ServerConnection.Key) => ServerHealth | undefined
  isActive: (key: ServerConnection.Key) => boolean
  onSelect: (key: ServerConnection.Key) => void
  ariaLabel: string
  serversLabel: string
  manageLabel: string
  onManage: () => void
}

export function StatusPopoverServerBody() {
  const servers = useServers()
  const server = useServer()
  const dialog = useDialog()
  const language = useLanguage()
  const location = useLocation()
  const navigate = useNavigate()

  let dialogRun = 0
  let dialogDead = false
  onCleanup(() => {
    dialogDead = true
    dialogRun += 1
  })

  const sortedServers = createMemo(() => listServersByHealth(servers.list(), server.key, servers.health))

  return (
    <ServerStatusPopoverView
      state={{
        servers: sortedServers,
        healthOf: (key) => servers.health[key],
        isActive: (key) => !!server.current && key === ServerConnection.key(server.current),
        onSelect: (key) => {
          const redirect = serverSwitchRedirect(location.pathname)
          if (redirect) navigate(redirect)
          queueMicrotask(() => server.setActive(key))
        },
        ariaLabel: language.t("status.popover.ariaLabel"),
        serversLabel: language.t("status.popover.tab.servers"),
        manageLabel: language.t("status.popover.action.manageServers"),
        onManage: () => {
          const run = ++dialogRun
          void import("./dialog-select-server").then((x) => {
            if (dialogDead || dialogRun !== run) return
            void dialog.show(() => <x.DialogSelectServer />)
          })
        },
      }}
    />
  )
}

function ServerStatusPopoverView(props: { state: ServerStatusState }) {
  return (
    <div class="flex items-center gap-1 w-[360px] rounded-xl shadow-[var(--shadow-lg-border-base)]">
      <Tabs
        aria-label={props.state.ariaLabel}
        class="tabs bg-background-strong rounded-xl overflow-hidden"
        data-component="tabs"
        data-active="servers"
        defaultValue="servers"
        variant="alt"
      >
        <Tabs.List data-slot="tablist" class="bg-transparent border-b-0 px-4 pt-2 pb-0 gap-4 h-10">
          <Tabs.Trigger value="servers" data-slot="tab" class="text-12-regular">
            {props.state.servers().length > 0 ? `${props.state.servers().length} ` : ""}
            {props.state.serversLabel}
          </Tabs.Trigger>
        </Tabs.List>
        <Tabs.Content value="servers">
          <ServerStatusList state={props.state} />
        </Tabs.Content>
      </Tabs>
    </div>
  )
}

function ServerStatusList(props: { state: ServerStatusState }) {
  return (
    <div class="flex flex-col px-2 pb-2">
      <div class="flex flex-col p-3 bg-background-base rounded-sm min-h-14">
        <For each={props.state.servers()}>
          {(conn) => {
            const key = ServerConnection.key(conn)
            const health = () => props.state.healthOf(key)
            const blocked = () => health()?.healthy === false
            const active = () => props.state.isActive(key)
            return (
              <button
                type="button"
                class="flex items-center gap-2 w-full h-8 pl-3 pr-1.5 py-1.5 rounded-md transition-colors text-left"
                classList={{
                  "hover:bg-surface-raised-base-hover": !blocked(),
                  "cursor-not-allowed": blocked(),
                }}
                aria-disabled={blocked()}
                onClick={() => {
                  if (blocked()) return
                  props.state.onSelect(key)
                }}
              >
                <ServerHealthIndicator health={health()} />
                <ServerRow
                  conn={conn}
                  dimmed={blocked()}
                  status={health()}
                  class="flex items-center gap-2 w-full min-w-0"
                  nameClass="text-14-regular text-text-base truncate"
                  versionClass="text-12-regular text-text-weak truncate"
                >
                  <div class="flex-1" />
                  <Show when={active()}>
                    <Icon name="check" size="small" class="text-icon-weak shrink-0" />
                  </Show>
                </ServerRow>
              </button>
            )
          }}
        </For>

        <Button variant="secondary" class="mt-3 self-start h-8 px-3 py-1.5" onClick={props.state.onManage}>
          {props.state.manageLabel}
        </Button>
      </div>
    </div>
  )
}

export function StatusPopoverBody(props: { shown: Accessor<boolean>; spaceRoot?: string }) {
  const sync = useSync()
  const sdk = useSDK()
  const servers = useServers()
  const server = useServer()
  const healthKey = () => resolveServerHealthKey(server.key, server.current)
  const dialog = useDialog()
  const language = useLanguage()
  const location = useLocation()
  const navigate = useNavigate()

  const fail = (err: unknown) => {
    showToast({
      variant: "error",
      title: language.t("common.requestFailed"),
      description: err instanceof Error ? err.message : String(err),
    })
  }

  const [tab, setTab] = createSignal("servers")

  let dialogRun = 0
  let dialogDead = false
  onCleanup(() => {
    dialogDead = true
    dialogRun += 1
  })
  const sortedServers = createMemo(() => listServersByHealth(servers.list(), server.key, servers.health))
  const toggleMcp = useMcpToggleMutation()
  const mcpNames = createMemo(() => Object.keys(sync.data.mcp ?? {}).sort((a, b) => a.localeCompare(b)))
  const mcpStatus = (name: string) => sync.data.mcp?.[name]?.status
  const mcpConnected = createMemo(() => mcpNames().filter((name) => mcpStatus(name) === "connected").length)
  const lspItems = createMemo(() => sync.data.lsp ?? [])
  const lspCount = createMemo(() => lspItems().length)
  const [effectiveConfig] = createResource(
    () => (props.shown() ? { directory: pathKey(sdk.directory), server: server.key } : undefined),
    (target) =>
      sdk
        .createClient({ directory: target.directory })
        .config.configGet()
        .then((response) => ({ ...target, effective: response.data?.effective }))
        .catch((error: unknown) => {
          fail(error)
          return undefined
        }),
  )
  const pluginsByKey = createMemo(() => {
    const entries = statusPlugins(
      sync.data.config.plugin,
      sandboxControlConfig(
        effectiveConfig()?.directory === pathKey(sdk.directory) && effectiveConfig()?.server === server.key
          ? effectiveConfig()?.effective
          : undefined,
      ).sandbox,
      server.key ? servers.health[healthKey()]?.dsh?.tools : undefined,
      server.key ? servers.health[healthKey()]?.dshReasonCode : undefined,
    )
    const map = new Map<string, ReturnType<typeof describeStatusPlugin> & { specifier: string }>()
    for (const plugin of entries) {
      map.set(plugin.name, {
        specifier: plugin.name,
        ...describeStatusPlugin(plugin, {
          spaceRoot: props.spaceRoot ?? sync.data.path.worktree,
          userHome: sync.data.path.home,
        }),
      })
    }
    return map
  })
  const pluginKeys = createMemo(() => Array.from(pluginsByKey().keys()), undefined, {
    equals: (a, b) => a.length === b.length && a.every((key, i) => key === b[i]),
  })
  const pluginCount = createMemo(() => pluginKeys().length)
  const pluginEmpty = createMemo(() => pluginEmptyMessage(language.t("dialog.plugins.empty"), "opencode.json"))

  return (
    <div class="flex items-center gap-1 w-[360px] rounded-xl shadow-[var(--shadow-lg-border-base)]">
      <Tabs
        aria-label={language.t("status.popover.ariaLabel")}
        class="tabs bg-background-strong rounded-xl overflow-hidden"
        data-component="tabs"
        data-active={tab()}
        value={tab()}
        onChange={setTab}
        variant="alt"
      >
        <Tabs.List data-slot="tablist" class="bg-transparent border-b-0 px-4 pt-2 pb-0 gap-4 h-10">
          <Tabs.Trigger value="servers" data-slot="tab" class="text-12-regular">
            {servers.list().length > 0 ? `${servers.list().length} ` : ""}
            {language.t("status.popover.tab.servers")}
          </Tabs.Trigger>
          <Tabs.Trigger value="mcp" data-slot="tab" class="text-12-regular">
            {mcpConnected() > 0 ? `${mcpConnected()} ` : ""}
            {language.t("status.popover.tab.mcp")}
          </Tabs.Trigger>
          <Tabs.Trigger value="lsp" data-slot="tab" class="text-12-regular">
            {lspCount() > 0 ? `${lspCount()} ` : ""}
            {language.t("status.popover.tab.lsp")}
          </Tabs.Trigger>
          <Tabs.Trigger value="plugins" data-slot="tab" class="text-12-regular">
            {pluginCount() > 0 ? `${pluginCount()} ` : ""}
            {language.t("status.popover.tab.plugins")}
          </Tabs.Trigger>
        </Tabs.List>

        <Tabs.Content value="servers">
          <div class="flex flex-col px-2 pb-2">
            <div class="flex flex-col p-3 bg-background-base rounded-sm min-h-14">
              <For each={sortedServers()}>
                {(s) => {
                  const key = ServerConnection.key(s)
                  const blocked = () => servers.health[key]?.healthy === false
                  return (
                    <button
                      type="button"
                      class="flex items-center gap-2 w-full h-8 pl-3 pr-1.5 py-1.5 rounded-md transition-colors text-left"
                      classList={{
                        "hover:bg-surface-raised-base-hover": !blocked(),
                        "cursor-not-allowed": blocked(),
                      }}
                      aria-disabled={blocked()}
                      onClick={() => {
                        if (blocked()) return
                        const redirect = serverSwitchRedirect(location.pathname)
                        if (redirect) navigate(redirect)
                        queueMicrotask(() => server.setActive(key))
                      }}
                    >
                      <ServerHealthIndicator health={servers.health[key]} />
                      <ServerRow
                        conn={s}
                        dimmed={blocked()}
                        status={servers.health[key]}
                        class="flex items-center gap-2 w-full min-w-0"
                        nameClass="text-14-regular text-text-base truncate"
                        versionClass="text-12-regular text-text-weak truncate"
                      >
                        <div class="flex-1" />
                        <Show when={server.current && key === ServerConnection.key(server.current)}>
                          <Icon name="check" size="small" class="text-icon-weak shrink-0" />
                        </Show>
                      </ServerRow>
                    </button>
                  )
                }}
              </For>

              <Button
                variant="secondary"
                class="mt-3 self-start h-8 px-3 py-1.5"
                onClick={() => {
                  const run = ++dialogRun
                  void import("./dialog-select-server").then((x) => {
                    if (dialogDead || dialogRun !== run) return
                    void dialog.show(() => <x.DialogSelectServer />)
                  })
                }}
              >
                {language.t("status.popover.action.manageServers")}
              </Button>
            </div>
          </div>
        </Tabs.Content>

        <Tabs.Content value="mcp">
          <div class="flex flex-col px-2 pb-2">
            <div class="flex flex-col p-3 bg-background-base rounded-sm min-h-14">
              <Show
                when={mcpNames().length > 0}
                fallback={
                  <div class="text-14-regular text-text-base text-center my-auto">{language.t("dialog.mcp.empty")}</div>
                }
              >
                <For each={mcpNames()}>
                  {(name) => {
                    const status = () => mcpStatus(name)
                    const enabled = () => status() === "connected"
                    return (
                      <button
                        type="button"
                        class="flex items-center gap-2 w-full min-h-8 pl-3 pr-2 py-1 rounded-md hover:bg-surface-raised-base-hover transition-colors text-left"
                        onClick={() => {
                          if (toggleMcp.isPending) return
                          toggleMcp.mutate(name)
                        }}
                        disabled={toggleMcp.isPending && toggleMcp.variables === name}
                      >
                        <div
                          classList={{
                            "size-1.5 rounded-full shrink-0": true,
                            "bg-icon-success-base": status() === "connected",
                            "bg-icon-critical-base": status() === "failed",
                            "bg-border-weak-base": status() === "disabled",
                            "bg-icon-warning-base":
                              status() === "needs_auth" || status() === "needs_client_registration",
                          }}
                        />
                        <span class="flex flex-col min-w-0 flex-1">
                          <span class="flex items-center gap-2 min-w-0">
                            <span class="text-14-regular text-text-base truncate">{name}</span>
                          </span>
                          <Show when={status() === "needs_auth"}>
                            <span class="text-11-regular text-text-weaker truncate">
                              {language.t("mcp.auth.clickToAuthenticate")}
                            </span>
                          </Show>
                        </span>
                        <div onClick={(event) => event.stopPropagation()}>
                          <Switch
                            checked={enabled()}
                            disabled={toggleMcp.isPending && toggleMcp.variables === name}
                            onChange={() => {
                              if (toggleMcp.isPending) return
                              toggleMcp.mutate(name)
                            }}
                          />
                        </div>
                      </button>
                    )
                  }}
                </For>
              </Show>
            </div>
          </div>
        </Tabs.Content>

        <Tabs.Content value="lsp">
          <div class="flex flex-col px-2 pb-2">
            <div class="flex flex-col p-3 bg-background-base rounded-sm min-h-14">
              <Show
                when={lspItems().length > 0}
                fallback={
                  <div class="text-14-regular text-text-base text-center my-auto">{language.t("dialog.lsp.empty")}</div>
                }
              >
                <For each={lspItems()}>
                  {(item) => (
                    <div class="flex items-center gap-2 w-full px-2 py-1">
                      <div
                        classList={{
                          "size-1.5 rounded-full shrink-0": true,
                          "bg-icon-success-base": item.status === "connected",
                          "bg-icon-critical-base": item.status === "error",
                        }}
                      />
                      <span class="text-14-regular text-text-base truncate">{item.name || item.id}</span>
                    </div>
                  )}
                </For>
              </Show>
            </div>
          </div>
        </Tabs.Content>

        <Tabs.Content value="plugins">
          <div class="flex flex-col px-2 pb-2">
            <div class="flex flex-col p-3 bg-background-base rounded-sm min-h-14">
              <Show
                when={pluginKeys().length > 0}
                fallback={<div class="text-14-regular text-text-base text-center my-auto">{pluginEmpty()}</div>}
              >
                <For each={pluginKeys()}>
                  {(key) => {
                    const plugin = () => pluginsByKey().get(key)
                    const degradedReason = () => {
                      const current = plugin()
                      return current?.degraded && current.reason
                        ? formatDshReason(language.t, current.reason)
                        : undefined
                    }
                    return (
                      <Show when={plugin()}>
                        {(current) => (
                          <div
                            class="flex flex-col w-full px-2 py-1.5"
                            data-status-plugin={current().name}
                            data-source={current().source}
                            title={degradedReason() ?? current().specifier}
                          >
                            <div class="flex min-w-0 items-center gap-2 w-full">
                              <div
                                classList={{
                                  "size-1.5 rounded-full shrink-0": true,
                                  "bg-icon-success-base": current().enabled !== false,
                                  "bg-icon-warning-base": current().enabled === false && current().degraded === true,
                                  "bg-border-weak-base": current().enabled === false && current().degraded !== true,
                                }}
                              />
                              <span class="min-w-0 flex-1 truncate text-14-regular text-text-base">
                                {current().name}
                              </span>
                              <Show when={current().enabled === false}>
                                <span
                                  class="shrink-0 text-12-regular text-text-weak"
                                  data-slot="status-plugin-disabled"
                                >
                                  {language.t("status.popover.plugin.disabled")}
                                </span>
                              </Show>
                              <span class="shrink-0 rounded-sm border border-border-weak-base bg-surface-raised-base px-1.5 py-0.5 text-12-regular text-text-weak">
                                {language.t(`status.popover.plugin.${current().source}`)}
                              </span>
                            </div>
                            <Show when={degradedReason()}>
                              {(reasonText) => (
                                <div
                                  class="pl-3.5 pt-0.5 text-12-regular text-text-weak truncate"
                                  data-slot="status-plugin-reason"
                                >
                                  {reasonText()}
                                </div>
                              )}
                            </Show>
                          </div>
                        )}
                      </Show>
                    )
                  }}
                </For>
              </Show>
            </div>
          </div>
        </Tabs.Content>
      </Tabs>
    </div>
  )
}
