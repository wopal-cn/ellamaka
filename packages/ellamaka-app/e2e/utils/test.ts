import { test as base } from "@playwright/test"
import { readAppE2eEnvironment } from "./run-environment"

export const test = base.extend<{ localOnly: void }>({
  localOnly: [
    async ({ context }, use) => {
      const { webOrigin, serverOrigin } = readAppE2eEnvironment()
      const allowed = new Set([webOrigin, serverOrigin])
      await context.route("**/*", (route) => {
        if (!allowed.has(new URL(route.request().url()).origin)) return route.abort("blockedbyclient")
        return route.fallback()
      })
      await context.routeWebSocket("**/*", (route) => {
        const url = new URL(route.url())
        if (!allowed.has(`http://${url.host}`))
          return route.close({ code: 1008, reason: "not an owned loopback service" })
        route.connectToServer()
      })
      await use()
    },
    { auto: true },
  ],
})
