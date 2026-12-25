import { NodeServices } from "@effect/platform-node"
import { createEllamakaClient } from "@wopal/ellamaka-sdk/http"
import { createSetupHomeBinding } from "@wopal/wopalspace"
import type { GitRunner } from "@wopal/wopalspace/space-assembly"
import { Context, Layer, Option } from "effect"
import { HttpRouter, HttpServer } from "effect/unstable/http"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { resolve } from "node:path"
import { ServerAuth } from "@/server/auth"
import { wopalSpaceHandlers, wopalSpaceRootApi } from "@/server/routes/instance/httpapi/handlers/wopal-space"
import { authorizationLayer } from "@/server/routes/instance/httpapi/middleware/authorization"
import { schemaErrorLayer } from "@/server/routes/instance/httpapi/middleware/schema-error"
import { SetupHostService } from "@/wopal/setup-host"
import { WopalSpaceHostService } from "@/wopal/wopal-space-host"

/** The existing SDK and routes, dispatched in-process with no listening Server or Runtime. */
export function createSetupClient(home: string, space: string, git: GitRunner) {
  const host = WopalSpaceHostService.layerFor({
    host: { wopalHome: home, directory: space },
    spaceGit: git,
    ontologyGit: (cwd, args, env) => git(
      cwd,
      args[0] === "clone" ? ["clone", "--branch", "main", ...args.slice(1)] : args,
      env && Object.fromEntries(Object.entries(env).filter((item): item is [string, string] => item[1] !== undefined)),
    ),
    prepareInstance: false,
  })
  const rejectAuthentication = async () => ({ ok: false as const, reason: "Authentication is not part of project init" })
  const setup = SetupHostService.layerFor({
    homeBinding: () => createSetupHomeBinding({
      mode: "development", initialPath: home, source: "shell", locked: true,
      normalizePath: (path) => resolve(path),
      persist: async () => { throw new Error("Project init does not persist shell configuration") },
      apply: async () => { throw new Error("Project init cannot rebind Home") },
    }),
    github: {
      inspect: async () => ({ configured: false }),
      verify: async () => ({ valid: false, account: null }),
    },
    credentials: {
      providerIds: async () => [],
      setGithubToken: rejectAuthentication,
      setProviderKey: rejectAuthentication,
    },
  }).pipe(Layer.provide(host))
  const routes = HttpApiBuilder.layer(wopalSpaceRootApi).pipe(
    Layer.provide(wopalSpaceHandlers),
    Layer.provide([host, setup, schemaErrorLayer,
      authorizationLayer.pipe(Layer.provide(ServerAuth.Config.layer({ username: "ellamaka", password: Option.none() }))),
    ]),
    Layer.provideMerge(HttpServer.layerServices),
    Layer.provideMerge(NodeServices.layer),
  )
  const web = HttpRouter.toWebHandler(routes, { disableLogger: true })
  const context = Context.empty()
  const client = createEllamakaClient({
    baseUrl: "http://ellamaka-dev.invalid",
    fetch: Object.assign((input: RequestInfo | URL, init?: RequestInit) =>
      web.handler(input instanceof Request && init === undefined ? input : new Request(input, init), context), {
      preconnect: () => {},
    }),
  })
  return { wopalSpace: client.wopalSpace, dispose: web.dispose }
}
