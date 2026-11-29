import { afterEach, describe, expect, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"

describe("desktop renderer router", () => {
  let registered = false

  afterEach(async () => {
    if (registered) {
      await GlobalRegistrator.unregister()
      registered = false
    }
  })

  test("mounts DesktopRouter on the neutral /startup route before StartupGate chooses a stage", async () => {
    GlobalRegistrator.register()
    registered = true

    const [{ Route, useLocation }, { DesktopRouter, createDesktopHistory }] = await Promise.all([
      import("@solidjs/router"),
      import("./desktop-router"),
    ])

    // Verify both the history factory and the mounted DesktopRouter itself start at /startup.
    expect(createDesktopHistory().get()).toBe("/startup")

    let initialPathname = ""
    let rootForwarded = false
    const Probe = () => {
      initialPathname = useLocation().pathname
      return null
    }
    const RootShell = (props: { children?: unknown }) => {
      rootForwarded = true
      return props.children as never
    }

    const host = document.createElement("div")
    document.body.appendChild(host)
    const dispose = render(
      () =>
        createComponent(DesktopRouter, {
          root: RootShell,
          get children() {
            return createComponent(Route, { path: "*", component: Probe })
          },
        }),
      host,
    )
    try {
      expect(rootForwarded).toBe(true)
      expect(initialPathname).toBe("/startup")
    } finally {
      dispose()
      host.remove()
    }
  })
})
