import { afterEach, describe, expect, test } from "bun:test"
import { createComponent, createSignal, onCleanup, onMount } from "solid-js"
import { render } from "solid-js/web"
import { I18nProvider } from "@wopal/ui/context"
import { LanguageProvider } from "@/context/language"
import { PlatformProvider, type Platform } from "@/context/platform"
import { ServerConnection, ServerProvider } from "@/context/server"
import { ServerSDKProvider } from "@/context/server-sdk"
import { SessionStoreProvider, createSessionProjection, type Session } from "./session-store"
import { WorkbenchStateProvider, useWorkbenchState } from "./view-store"
import { WorkbenchActiveDirectoryProvider } from "./workbench-directory-provider"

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
  http: { url: "http://directory-test.invalid:49999" },
  displayName: "Test Server",
}

const makePlatform = (): Platform => ({
  platform: "web",
  openLink() {},
  async restart() {},
  back() {},
  forward() {},
  async notify() {},
  fetch: (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    if (url.includes("/event")) {
      // Never-closing empty SSE stream so ServerSDKProvider makes zero network calls
      const stream = new ReadableStream<Uint8Array>({ start() {} })
      return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } })
    }
    return new Response(JSON.stringify({ isWopalSpace: false }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })
  }) as typeof fetch,
})

const makeSession = (id: string, overrides: Partial<Session> = {}): Session => ({
  id,
  spaceName: "Space A",
  spacePath: "/spaces/alpha",
  projectPath: "/spaces/alpha",
  type: "chat",
  title: `Session ${id}`,
  directoryHealth: "healthy",
  createdAt: 100,
  lastActiveAt: 200,
  ...overrides,
})

describe("WorkbenchActiveDirectoryProvider lifecycle (T04)", () => {
  test("does not remount or close child popover state when a sibling session projection is inserted in the same space", async () => {
    let mounts = 0
    let unmounts = 0
    let popoverOpen: (() => boolean) | undefined
    let setPopoverOpen: ((value: boolean) => void) | undefined
    let wbRef: ReturnType<typeof useWorkbenchState> | undefined
    const projection = createSessionProjection()

    function Child() {
      const [open, setOpen] = createSignal(false)
      popoverOpen = open
      setPopoverOpen = setOpen
      onMount(() => {
        mounts += 1
      })
      onCleanup(() => {
        unmounts += 1
      })
      return document.createElement("div")
    }

    function Harness() {
      wbRef = useWorkbenchState()
      return createComponent(WorkbenchActiveDirectoryProvider, {
        fallback: document.createElement("span"),
        children: () => createComponent(Child, {}),
      })
    }

    const host = document.createElement("div")
    document.body.append(host)
    const dispose = render(
      () =>
        createComponent(I18nProvider, {
          value: { locale: () => "en", t: (key: string) => key },
          get children() {
            return createComponent(PlatformProvider, {
              value: makePlatform(),
              get children() {
                return createComponent(LanguageProvider, {
                  get children() {
                    return createComponent(ServerProvider, {
                      defaultServer: ServerConnection.key(testServer),
                      servers: [testServer],
                      get children() {
                        return createComponent(ServerSDKProvider, {
                          get children() {
                            return createComponent(WorkbenchStateProvider, {
                              get children() {
                                return createComponent(SessionStoreProvider, {
                                  projection,
                                  get children() {
                                    return createComponent(Harness, {})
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

    // Bind active Space A panel to session s1
    projection.writer.upsert(makeSession("s1"))
    wbRef!.openTab({ id: "Space A", name: "Space A", path: "/spaces/alpha", type: "space" })
    wbRef!.setActive("/spaces/alpha")
    const panelID = wbRef!.addPanel("/spaces/alpha")!
    wbRef!.setActivePanel("/spaces/alpha", panelID)
    wbRef!.bindSessionToPanel("/spaces/alpha", panelID, {
      id: "s1",
      directory: "/spaces/alpha",
      type: "chat",
    })
    await Promise.resolve()

    expect(mounts).toBe(1)
    expect(unmounts).toBe(0)
    setPopoverOpen!(true)
    expect(popoverOpen!()).toBe(true)

    // Inserting a sibling session into the exact same space must NOT remount the provider subtree
    projection.writer.upsert(makeSession("s2", { title: "New sibling" }))
    await Promise.resolve()

    expect(mounts).toBe(1)
    expect(unmounts).toBe(0)
    expect(popoverOpen!()).toBe(true)

    // Real session invalidation (directory mismatch) MUST fall back and unmount the subtree
    projection.writer.upsert(makeSession("s1", { projectPath: "/spaces/other" }))
    await Promise.resolve()

    expect(unmounts).toBe(1)
    expect(host.textContent).toBe("") // fallback span has empty text

    // Restoring matching directory remounts cleanly
    projection.writer.upsert(makeSession("s1", { projectPath: "/spaces/alpha" }))
    await Promise.resolve()

    expect(mounts).toBe(2)
    expect(unmounts).toBe(1)
  })
})
