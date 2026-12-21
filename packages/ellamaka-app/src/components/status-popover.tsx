import { Button } from "@wopal/ui/button"
import { Icon } from "@wopal/ui/icon"
import { IconButtonV2 } from "@wopal/ui/v2/components/icon-button-v2.jsx"
import { Icon as IconV2 } from "@wopal/ui/v2/components/icon.jsx"
import { Popover } from "@wopal/ui/popover"
import { useQueryClient } from "@tanstack/solid-query"
import { Suspense, createEffect, createMemo, createSignal, lazy, onCleanup, Show, type JSX } from "solid-js"
import { reconcile } from "solid-js/store"
import { useLanguage } from "@/context/language"
import { useSDK } from "@/context/sdk"
import { useServer } from "@/context/server"
import { useQueryOptions, useServerSync } from "@/context/server-sync"
import { useSync } from "@/context/sync"
import { useServers } from "@/context/servers"
import { resolveServerHealthKey } from "@/utils/server-health"
import { pathKey } from "@/utils/path-key"
import { resolveStatusPopoverIssue } from "./status-plugins"

const Body = lazy(() => import("./status-popover-body").then((x) => ({ default: x.StatusPopoverBody })))
const ServerBody = lazy(() => import("./status-popover-body").then((x) => ({ default: x.StatusPopoverServerBody })))

export function StatusPopover() {
  const language = useLanguage()
  const server = useServer()
  const servers = useServers()
  const sync = useSync()
  const healthKey = () => resolveServerHealthKey(server.key, server.current)
  const [shown, setShown] = createSignal(false)
  const dshTools = () => servers.health[healthKey()]?.dsh?.tools
  const ready = createMemo(
    () => servers.health[healthKey()]?.healthy === false || sync.data.mcp_ready || dshTools() === "degraded",
  )
  const issue = createMemo(() => resolveStatusPopoverIssue(sync.data.mcp, dshTools()))
  const serverHealthy = () => servers.health[healthKey()]?.healthy === true
  const healthy = createMemo(() => serverHealthy() && !issue())

  return (
    <Popover
      open={shown()}
      onOpenChange={setShown}
      triggerAs={Button}
      triggerProps={{
        variant: "ghost",
        class: "titlebar-icon w-8 h-6 p-0 box-border",
        "aria-label": language.t("status.popover.trigger"),
        style: { scale: 1 },
      }}
      trigger={
        <div class="relative size-4">
          <div class="badge-mask-tight size-4 flex items-center justify-center">
            <Icon name={shown() ? "status-active" : "status"} size="small" />
          </div>
          <div
            classList={{
              "absolute -top-px -right-px size-1.5 rounded-full": true,
              "bg-icon-success-base": ready() && healthy(),
              "bg-icon-warning-base": ready() && serverHealthy() && issue() === "warning",
              "bg-icon-critical-base": serverHealthy() || (ready() && serverHealthy() && issue() === "critical"),
              "bg-border-weak-base": serverHealthy() || !ready(),
            }}
          />
        </div>
      }
      class="[&_[data-slot=popover-body]]:p-0 w-[360px] max-w-[calc(100vw-40px)] bg-transparent border-0 shadow-none rounded-xl"
      gutter={4}
      placement="bottom-end"
      shift={-168}
    >
      <Show when={shown()}>
        <Suspense
          fallback={
            <div class="w-[360px] h-14 rounded-xl bg-background-strong shadow-[var(--shadow-lg-border-base)]" />
          }
        >
          <Body shown={shown} />
        </Suspense>
      </Show>
    </Popover>
  )
}

export function StatusPopoverV2(props: { scope?: "server" }) {
  if (props.scope === "server") return <ServerStatusPopover />
  return <DirectoryStatusPopover />
}

function DirectoryStatusPopover() {
  const language = useLanguage()
  const server = useServer()
  const servers = useServers()
  const sync = useSync()
  const healthKey = () => resolveServerHealthKey(server.key, server.current)
  const [shown, setShown] = createSignal(false)
  const serverHealth = () => servers.health[healthKey()]?.healthy
  const dshTools = () => servers.health[healthKey()]?.dsh?.tools
  const ready = createMemo(() => serverHealth() === false || sync.data.mcp_ready || dshTools() === "degraded")
  const issue = createMemo(() => resolveStatusPopoverIssue(sync.data.mcp, dshTools()))
  const healthy = createMemo(() => serverHealth() === true && !issue())
  const state = createMemo<StatusPopoverState>(() => ({
    shown: shown(),
    ready: ready(),
    healthy: healthy(),
    serverHealth: serverHealth(),
    issue: issue(),
    label: language.t("status.popover.trigger"),
    onOpenChange: setShown,
  }))

  return (
    <StatusPopoverView state={state()}>
      <StatusPopoverBody shown={shown()}>
        <Body shown={shown} />
      </StatusPopoverBody>
    </StatusPopoverView>
  )
}

function ServerStatusPopover(props: { statusBar?: boolean }) {
  const language = useLanguage()
  const server = useServer()
  const servers = useServers()
  const healthKey = () => resolveServerHealthKey(server.key, server.current)
  const [shown, setShown] = createSignal(false)
  const serverHealth = () => servers.health[healthKey()]?.healthy
  const issue = createMemo(() =>
    servers.health[healthKey()]?.dsh?.tools === "degraded" ? ("warning" as const) : undefined,
  )
  const state = createMemo<StatusPopoverState>(() => ({
    shown: shown(),
    ready: serverHealth() !== undefined,
    healthy: serverHealth() === true && !issue(),
    serverHealth: serverHealth(),
    ...(issue() ? { issue: issue() } : {}),
    label: language.t("status.popover.trigger"),
    onOpenChange: setShown,
  }))

  const body = (
    <StatusPopoverBody shown={shown()}>
      <ServerBody />
    </StatusPopoverBody>
  )

  return props.statusBar ? (
    <StatusBarStatusPopoverView state={state()}>{body}</StatusBarStatusPopoverView>
  ) : (
    <StatusPopoverView state={state()}>{body}</StatusPopoverView>
  )
}

export function StatusBarServerStatusPopover() {
  return <ServerStatusPopover statusBar />
}

type StatusPopoverState = {
  shown: boolean
  ready: boolean
  healthy: boolean
  serverHealth: boolean | undefined
  issue?: "critical" | "warning"
  label: string
  onOpenChange: (value: boolean) => void
}

function StatusPopoverBody(props: { shown: boolean; children: JSX.Element }) {
  return (
    <Show when={props.shown}>
      <Suspense
        fallback={<div class="w-[360px] h-14 rounded-xl bg-background-strong shadow-[var(--shadow-lg-border-base)]" />}
      >
        {props.children}
      </Suspense>
    </Show>
  )
}

function StatusPopoverView(props: { state: StatusPopoverState; children: JSX.Element }) {
  const statusDotClass = () => ({
    "absolute rounded-full": true,
    "bg-icon-success-base": props.state.ready && props.state.healthy,
    "bg-icon-warning-base": props.state.ready && props.state.serverHealth === true && props.state.issue === "warning",
    "bg-icon-critical-base":
      props.state.serverHealth === false ||
      (props.state.ready && props.state.serverHealth === true && props.state.issue === "critical"),
    "bg-border-weak-base": props.state.serverHealth === undefined || !props.state.ready,
  })

  const popoverProps = {
    class:
      "[&_[data-slot=popover-body]]:p-0 w-[360px] max-w-[calc(100vw-40px)] bg-transparent border-0 shadow-none rounded-xl",
    gutter: 4,
    placement: "bottom-end" as const,
    shift: -168,
  }

  return (
    <Popover
      open={props.state.shown}
      onOpenChange={props.state.onOpenChange}
      triggerAs={IconButtonV2}
      triggerProps={{
        variant: "ghost-muted",
        size: "large",
        class: "!w-9 shrink-0",
        state: props.state.shown ? "pressed" : undefined,
        "aria-label": props.state.label,
      }}
      trigger={
        <div class="relative size-4">
          <IconV2 name={props.state.shown ? "status-active" : "status"} />
          <div
            classList={statusDotClass()}
            class="-top-1 -right-1 size-2 border border-[var(--v2-background-bg-deep)]"
          />
        </div>
      }
      {...popoverProps}
    >
      {props.children}
    </Popover>
  )
}

export function StatusBarStatusPopover(props: { spaceRoot?: string }) {
  const language = useLanguage()
  const server = useServer()
  const servers = useServers()
  const sdk = useSDK()
  const sync = useSync()
  const serverSync = useServerSync()
  const queryClient = useQueryClient()
  const queryOptions = useQueryOptions()
  const healthKey = () => resolveServerHealthKey(server.key, server.current)
  const [shown, setShown] = createSignal(false)
  const serverHealth = () => servers.health[healthKey()]?.healthy
  const dshTools = () => servers.health[healthKey()]?.dsh?.tools
  const ready = createMemo(() => serverHealth() === false || sync.data.mcp_ready || dshTools() === "degraded")
  const issue = createMemo(() => resolveStatusPopoverIssue(sync.data.mcp, dshTools()))
  const healthy = createMemo(() => serverHealth() === true && !issue())

  createEffect(() => {
    const directory = sdk.directory
    if (!directory) return
    const [, setStore] = serverSync.child(directory, { bootstrap: false })
    let cancelled = false
    onCleanup(() => {
      cancelled = true
    })

    void Promise.allSettled([
      sdk.client.config.get().then((result) => {
        if (cancelled || !result.data) return
        setStore("config", reconcile(result.data, { merge: false }))
      }),
      queryClient.fetchQuery(queryOptions.path(pathKey(directory))),
      queryClient.fetchQuery(queryOptions.mcp(pathKey(directory))),
      queryClient.fetchQuery(queryOptions.lsp(pathKey(directory))),
    ])
  })

  const state = createMemo<StatusPopoverState>(() => ({
    shown: shown(),
    ready: ready(),
    healthy: healthy(),
    serverHealth: serverHealth(),
    issue: issue(),
    label: language.t("status.popover.trigger"),
    onOpenChange: setShown,
  }))

  return (
    <StatusBarStatusPopoverView state={state()}>
      <StatusPopoverBody shown={shown()}>
        <Body shown={shown} spaceRoot={props.spaceRoot} />
      </StatusPopoverBody>
    </StatusBarStatusPopoverView>
  )
}

function StatusBarStatusPopoverView(props: { state: StatusPopoverState; children: JSX.Element }) {
  const statusDotClass = () => ({
    "absolute rounded-full": true,
    "bg-icon-success-base": props.state.ready && props.state.healthy,
    "bg-icon-warning-base": props.state.ready && props.state.serverHealth === true && props.state.issue === "warning",
    "bg-icon-critical-base":
      props.state.serverHealth === false ||
      (props.state.ready && props.state.serverHealth === true && props.state.issue === "critical"),
    "bg-border-weak-base": props.state.serverHealth === undefined || !props.state.ready,
  })

  const popoverProps = {
    class:
      "[&_[data-slot=popover-body]]:p-0 w-[360px] max-w-[calc(100vw-40px)] bg-transparent border-0 shadow-none rounded-xl",
    gutter: 6,
    placement: "top-end" as const,
    shift: -168,
  }

  return (
    <Popover
      open={props.state.shown}
      onOpenChange={props.state.onOpenChange}
      triggerAs="button"
      triggerProps={{
        class:
          "relative flex items-center justify-center size-5 shrink-0 rounded hover:bg-v2-overlay-simple-overlay-hover text-v2-text-text-muted hover:text-v2-text-text-base transition-colors duration-150 focus-visible:outline-none",
        classList: {
          "bg-[var(--v2-overlay-simple-overlay-pressed)] text-[var(--v2-text-text-base)]": props.state.shown,
        },
        "aria-label": props.state.label,
      }}
      trigger={
        <div class="relative size-3.5 flex items-center justify-center">
          <IconV2 name={props.state.shown ? "status-active" : "status"} class="size-3.5" />
          <div
            classList={statusDotClass()}
            class="-top-0.5 -right-0.5 size-1.5 border border-[var(--v2-background-bg-deep)]"
          />
        </div>
      }
      {...popoverProps}
    >
      {props.children}
    </Popover>
  )
}
