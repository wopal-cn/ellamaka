import { afterEach, describe, expect, test } from "bun:test"
import { QueryClient, QueryClientProvider } from "@tanstack/solid-query"
import { MemoryRouter, Route } from "@solidjs/router"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"
import { I18nProvider } from "@wopal/ui/context"
import { DialogProvider } from "@wopal/ui/context/dialog"
import { LanguageProvider } from "@/context/language"
import { PlatformProvider, type Platform } from "@/context/platform"
import { SDKProvider } from "@/context/sdk"
import { ServerConnection, ServerProvider } from "@/context/server"
import { ServerSDKProvider } from "@/context/server-sdk"
import { ServerSyncProvider, useQueryOptions, useServerSync } from "@/context/server-sync"
import { ServersProvider } from "@/context/servers"
import { pathKey } from "@/utils/path-key"
import { StatusBarStatusPopover } from "./status-popover"

const disposeFns: Array<() => void> = []

afterEach(() => {
  while (disposeFns.length > 0) {
    disposeFns.pop()?.()
  }
  document.body.replaceChildren()
  window.localStorage.clear()
})

const testServer: ServerConnection.Http = {
  type: "http",
  http: { url: "http://status-test.invalid:49998" },
  displayName: "Status Test Server",
}

const makePlatform = (healthState: { healthy: boolean; dshTools?: "ready" | "degraded" }): Platform => ({
  platform: "web",
  openLink() {},
  async restart() {},
  back() {},
  forward() {},
  async notify() {},
  fetch: (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    if (url.includes("/event")) {
      const stream = new ReadableStream<Uint8Array>({ start() {} })
      return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } })
    }
    if (url.includes("/global/health")) {
      return new Response(
        JSON.stringify({
          healthy: healthState.healthy,
          version: "1.0.0",
          ...(healthState.dshTools ? { dsh: { tools: healthState.dshTools } } : {}),
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )
    }
    if (
      url.includes("/session") ||
      url.includes("/permission") ||
      url.includes("/command") ||
      url.includes("/agent") ||
      url.includes("/project") ||
      url.includes("/question")
    ) {
      return new Response(JSON.stringify([]), { status: 200, headers: { "content-type": "application/json" } })
    }
    if (url.includes("/mcp")) {
      return new Response(JSON.stringify({}), { status: 200, headers: { "content-type": "application/json" } })
    }
    if (url.includes("/lsp")) {
      return new Response(JSON.stringify([]), { status: 200, headers: { "content-type": "application/json" } })
    }
    return new Response(JSON.stringify({}), { status: 200, headers: { "content-type": "application/json" } })
  }) as typeof fetch,
})

const flush = async (ticks = 5) => {
  for (let i = 0; i < ticks; i += 1) {
    await new Promise((resolve) => queueMicrotask(resolve))
  }
}

describe("StatusBarStatusPopover stability (T04)", () => {
  test("preserves open state, selected tab, and inner focus across MCP/LSP/plugin updates", async () => {
    const healthState = { healthy: true as boolean, dshTools: undefined as "ready" | "degraded" | undefined }
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    let serverSyncRef: ReturnType<typeof useServerSync> | undefined
    let queryOptionsRef: ReturnType<typeof useQueryOptions> | undefined

    function Harness() {
      serverSyncRef = useServerSync()
      queryOptionsRef = useQueryOptions()
      return createComponent(StatusBarStatusPopover, { spaceRoot: "/spaces/status" })
    }

    const host = document.createElement("div")
    document.body.append(host)

    const dispose = render(
      () =>
        createComponent(QueryClientProvider, {
          client: queryClient,
          get children() {
            return createComponent(I18nProvider, {
              value: { locale: () => "en", t: (key: string) => key },
              get children() {
                return createComponent(PlatformProvider, {
                  value: makePlatform(healthState),
                  get children() {
                    return createComponent(LanguageProvider, {
                      get children() {
                        return createComponent(DialogProvider, {
                          get children() {
                            return createComponent(ServerProvider, {
                              defaultServer: ServerConnection.key(testServer),
                              servers: [testServer],
                              get children() {
                                return createComponent(ServerSDKProvider, {
                                  get children() {
                                    return createComponent(ServersProvider, {
                                      get children() {
                                        return createComponent(ServerSyncProvider, {
                                          get children() {
                                            return createComponent(SDKProvider, {
                                              directory: "/spaces/status",
                                              get children() {
                                                return createComponent(MemoryRouter, {
                                                  children: createComponent(Route, {
                                                    path: "/",
                                                    component: Harness,
                                                  }),
                                                })
                                              },
                                            })
                                          },
                                        })
                                      },
                                    })
                                  },
                                })
                              },
                            })
                          },
                        })
                      },
                    })
                  },
                })
              },
            })
          },
        }),
      host,
    )
    disposeFns.push(dispose)

    await flush()
    const key = pathKey("/spaces/status")
    const [, setStore] = serverSyncRef!.child("/spaces/status", { bootstrap: false })
    queryClient.setQueryData(queryOptionsRef!.mcp(key).queryKey, { alpha: { status: "connected" } })
    queryClient.setQueryData(queryOptionsRef!.lsp(key).queryKey, [
      { id: "ts", name: "TypeScript", root: "/spaces/status", status: "connected" },
    ])
    setStore("config", "plugin", ["plugin-a"])
    await flush()

    const trigger = host.querySelector<HTMLButtonElement>("button[data-slot='popover-trigger']")
    expect(trigger).not.toBeNull()
    trigger!.click()
    await import("./status-popover-body")
    await flush(10)
    const mcpTab = document.querySelector<HTMLButtonElement>("[data-slot='tabs-trigger'][data-value='mcp']")
    expect(mcpTab).not.toBeNull()
    mcpTab!.click()
    await flush()

    const tabsRoot = document.querySelector("[data-component='tabs']")
    expect(tabsRoot?.getAttribute("data-active")).toBe("mcp")

    const mcpButton = document.querySelector<HTMLButtonElement>("[data-slot='tabs-content'] button")
    expect(mcpButton).not.toBeNull()
    mcpButton!.focus()
    expect(document.activeElement).toBe(mcpButton!)

    // Mutate MCP, LSP, and plugin state while popover is open & inner button is focused
    queryClient.setQueryData(queryOptionsRef!.mcp(key).queryKey, {
      alpha: { status: "failed", error: "boom" },
      beta: { status: "connected" },
    })
    queryClient.setQueryData(queryOptionsRef!.lsp(key).queryKey, [
      { id: "ts", name: "TypeScript", root: "/spaces/status", status: "error" },
    ])
    setStore("config", "plugin", ["plugin-a", "plugin-b"])
    await flush()

    expect(document.querySelector("[data-component='popover-content']")).not.toBeNull()
    expect(document.querySelector("[data-component='tabs']")?.getAttribute("data-active")).toBe("mcp")
    expect(document.activeElement).toBe(mcpButton!)
  })
})
