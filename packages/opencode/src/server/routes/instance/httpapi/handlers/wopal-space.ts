import { Effect } from "effect"
import * as Stream from "effect/Stream"
import { HttpServerResponse } from "effect/unstable/http"
import * as Sse from "effect/unstable/encoding/Sse"
import { HttpApi, HttpApiBuilder } from "effect/unstable/httpapi"
import { type SetupGoal } from "@wopal/wopalspace"
import { InstanceHttpApi, RootHttpApi } from "../api"
import { WopalSpaceApi } from "../groups/wopal-space"
import { SchemaErrorMiddleware } from "../middleware/schema-error"
import { toApiError, type ApiError } from "../wopal-space-errors"
import { Config } from "@/config/config"
import { WopalSpaceHostService } from "@/wopal/wopal-space-host"
import { SetupHostService } from "@/wopal/setup-host"
import { createQueryHandlers } from "./wopal-space-query"
import { completeDshSetup } from "@/workbench/dsh-mount-registry"

/** Run a synchronous domain operation as an Effect with public error mapping. */
function attempt<A>(run: () => A): Effect.Effect<A, ApiError> {
  return Effect.try({ try: run, catch: toApiError })
}

/** Run an asynchronous domain operation as an Effect with public error mapping. */
function attemptAsync<A>(run: () => Promise<A>): Effect.Effect<A, ApiError> {
  return Effect.tryPromise({ try: run, catch: toApiError })
}

// ---------------------------------------------------------------------------
// Ontology
// ---------------------------------------------------------------------------

export const wopalSpaceRootApi = HttpApi.make(RootHttpApi.identifier)
  .addHttpApi(WopalSpaceApi)
  .middleware(SchemaErrorMiddleware)
export const wopalSpaceHandlers = HttpApiBuilder.group(wopalSpaceRootApi, "wopal-space", (handlers) =>
  Effect.gen(function* () {
    const host = yield* WopalSpaceHostService.Service
    const setup = yield* SetupHostService.Service
    const query = createQueryHandlers(host.queries)

    const listOntologies = Effect.fn("WopalSpaceHttpApi.ontology.list")(function* () {
      return yield* attemptAsync(() => host.ontology.list())
    })

    const installOntology = Effect.fn("WopalSpaceHttpApi.ontology.install")(function* (ctx: {
      payload: { name: string; source?: string; mode?: "fork" | "clone"; fork?: boolean }
    }) {
      return yield* attemptAsync(() => host.ontology.install(ctx.payload))
    })

    const inspectOntology = Effect.fn("WopalSpaceHttpApi.ontology.inspect")(function* (ctx: {
      params: { name: string }
    }) {
      return yield* attemptAsync(() => host.ontology.inspect(ctx.params.name))
    })

    const refreshOntology = Effect.fn("WopalSpaceHttpApi.ontology.refresh")(function* (ctx: {
      params: { name: string }
    }) {
      return yield* attemptAsync(() => host.ontology.refresh(ctx.params.name))
    })

    const syncOntology = Effect.fn("WopalSpaceHttpApi.ontology.sync")(function* (ctx: {
      params: { name: string }
      payload: { confirm: boolean }
    }) {
      return yield* attemptAsync(() => host.ontology.sync(ctx.params.name, { confirm: ctx.payload.confirm }))
    })

    const ontologyCapabilities = Effect.fn("WopalSpaceHttpApi.ontology.capabilities")(function* (ctx: {
      params: { name: string }
      query: { kind?: string }
    }) {
      return yield* attemptAsync(() =>
        host.ontology.capabilityList(ctx.params.name, ctx.query.kind ? { kind: ctx.query.kind } : undefined),
      )
    })

    // --- Space -------------------------------------------------------------

    const resolveSpace = Effect.fn("WopalSpaceHttpApi.space.resolve")(function* (ctx: {
      payload: { name?: string; directory?: string }
    }) {
      return yield* attempt(() => host.space.resolve(ctx.payload))
    })

    const listSpaces = Effect.fn("WopalSpaceHttpApi.space.list")(function* () {
      return yield* attempt(() => host.space.list())
    })

    const initSpace = Effect.fn("WopalSpaceHttpApi.space.init")(function* (ctx: {
      payload: { name: string; root?: string; ontology?: string; type?: string; displayName?: string }
    }) {
      return yield* attemptAsync(() => host.space.init(ctx.payload))
    })

    const spaceProjects = Effect.fn("WopalSpaceHttpApi.space.projects")(function* (ctx: { params: { name: string } }) {
      return yield* attempt(() => host.space.projectsList(ctx.params.name))
    })

    const spaceFiles = Effect.fn("WopalSpaceHttpApi.space.files")(function* (ctx: {
      params: { name: string }
      query: { path?: string }
    }) {
      return yield* attempt(() => host.space.filesList(ctx.params.name, ctx.query.path))
    })

    const spaceFileContent = Effect.fn("WopalSpaceHttpApi.space.fileContent")(function* (ctx: {
      params: { name: string }
      query: { path: string }
    }) {
      return yield* attempt(() => host.space.filesRead(ctx.params.name, ctx.query.path))
    })

    const searchSpace = Effect.fn("WopalSpaceHttpApi.space.search")(function* (ctx: {
      params: { name: string }
      query: { query?: string; type?: "dir" | "repo" | "file"; limit?: number; offset?: number }
    }) {
      return yield* attempt(() =>
        host.space.search(ctx.params.name, {
          ...(ctx.query.query !== undefined ? { query: ctx.query.query } : {}),
          ...(ctx.query.type !== undefined ? { type: ctx.query.type } : {}),
          ...(ctx.query.limit !== undefined ? { limit: ctx.query.limit } : {}),
          ...(ctx.query.offset !== undefined ? { offset: ctx.query.offset } : {}),
        }),
      )
    })

    const scanSpace = Effect.fn("WopalSpaceHttpApi.space.scan")(function* (ctx: { params: { name: string } }) {
      return yield* attempt(() => host.space.scan(ctx.params.name))
    })

    const spaceStatus = Effect.fn("WopalSpaceHttpApi.space.status")(function* (ctx: { params: { name: string } }) {
      return yield* attemptAsync(() => host.space.status(ctx.params.name))
    })

    const syncSpace = Effect.fn("WopalSpaceHttpApi.space.sync")(function* (ctx: {
      params: { name: string }
      payload: { confirm: boolean }
    }) {
      return yield* attemptAsync(() => host.space.sync(ctx.params.name, { confirm: ctx.payload.confirm }))
    })

    const capabilityPayload = (ctx: {
      payload: { readonly references: readonly string[]; local?: boolean; section?: string; confirm: boolean }
    }) => ({
      references: ctx.payload.references,
      ...(ctx.payload.local !== undefined ? { local: ctx.payload.local } : {}),
      ...(ctx.payload.section !== undefined ? { section: ctx.payload.section } : {}),
      confirm: ctx.payload.confirm,
    })

    const addSpaceCapabilities = Effect.fn("WopalSpaceHttpApi.space.capabilityAdd")(function* (ctx: {
      params: { name: string }
      payload: { readonly references: readonly string[]; local?: boolean; section?: string; confirm: boolean }
    }) {
      return yield* attemptAsync(() => host.space.capabilityAdd(ctx.params.name, capabilityPayload(ctx)))
    })

    const removeSpaceCapabilities = Effect.fn("WopalSpaceHttpApi.space.capabilityRemove")(function* (ctx: {
      params: { name: string }
      payload: { readonly references: readonly string[]; local?: boolean; section?: string; confirm: boolean }
    }) {
      return yield* attemptAsync(() => host.space.capabilityRemove(ctx.params.name, capabilityPayload(ctx)))
    })

    // --- Setup -------------------------------------------------------------

    const setupInspect = Effect.fn("WopalSpaceHttpApi.setup.inspect")(function* () {
      return yield* attemptAsync(() => setup.inspect())
    })

    const setupHomeSelect = Effect.fn("WopalSpaceHttpApi.setup.home.select")(function* (ctx: {
      payload: { readonly path: string }
    }) {
      return yield* attemptAsync(() => setup.homeSelect({ path: ctx.payload.path }))
    })

    const setupPlan = Effect.fn("WopalSpaceHttpApi.setup.plan")(function* (ctx: {
      payload: { readonly goals: readonly SetupGoal[] }
    }) {
      return yield* attemptAsync(() => setup.plan({ goals: ctx.payload.goals }))
    })

    const setupExecute = Effect.fn("WopalSpaceHttpApi.setup.execute")(function* (ctx: {
      payload: {
        readonly planId: string
        readonly actionId: SetupGoal
        readonly input?: Readonly<Record<string, unknown>>
      }
    }) {
      return yield* attemptAsync(() =>
        setup.execute({
          planId: ctx.payload.planId,
          actionId: ctx.payload.actionId,
          ...(ctx.payload.input ? { input: ctx.payload.input } : {}),
        }),
      )
    })

    const setupProgress = Effect.fn("WopalSpaceHttpApi.setup.progress")(function* (ctx: {
      params: { readonly runId: string }
    }) {
      return yield* attemptAsync(() => setup.progress(ctx.params.runId))
    })

    const setupCancel = Effect.fn("WopalSpaceHttpApi.setup.cancel")(function* (ctx: {
      params: { readonly runId: string }
    }) {
      return yield* attemptAsync(() => setup.cancel(ctx.params.runId))
    })

    const setupComplete = Effect.fn("WopalSpaceHttpApi.setup.complete")(function* (ctx: {
      payload: { readonly planId: string }
    }) {
      const result = yield* attemptAsync(() => setup.complete({ planId: ctx.payload.planId }))
      completeDshSetup()
      return result
    })

    /**
     * SSE progress.
     *
     * The run is resolved before the stream opens, so an unknown run is a typed
     * 404 instead of an empty stream. Events carry a monotonic sequence and the
     * after query replays only newer ones; a client that missed events still
     * reads the terminal snapshot through GET progress.
     */
    const setupProgressEvents = Effect.fn("WopalSpaceHttpApi.setup.progressEvents")(function* (ctx: {
      params: { readonly runId: string }
      query: { readonly after?: number }
    }) {
      const { runId } = ctx.params
      yield* attemptAsync(() => setup.progress(runId))
      const events = setup.progressEvents({ runId, after: ctx.query.after ?? 0 })
      return HttpServerResponse.stream(
        Stream.fromAsyncIterable(events, (error) => toApiError(error)).pipe(
          Stream.map(
            (event): Sse.Event => ({
              _tag: "Event",
              event: "message",
              id: String(event.sequence),
              data: JSON.stringify(event),
            }),
          ),
          Stream.pipeThroughChannel(Sse.encode()),
          Stream.encodeText,
        ),
        {
          contentType: "text/event-stream",
          headers: {
            "Cache-Control": "no-cache, no-transform",
            "X-Accel-Buffering": "no",
            "X-Content-Type-Options": "nosniff",
          },
        },
      )
    })

    // --- Development flow and read-only queries ----------------------------

    const dfCreate = Effect.fn("WopalSpaceHttpApi.df.create")(function* (ctx: {
      params: { name: string }
      payload: Parameters<typeof query.dfCreate>[1]
    }) {
      return yield* attempt(() => query.dfCreate(ctx.params.name, ctx.payload))
    })

    const dfUpdate = Effect.fn("WopalSpaceHttpApi.df.update")(function* (ctx: {
      params: { name: string }
      payload: Parameters<typeof query.dfUpdate>[1]
    }) {
      return yield* attempt(() => query.dfUpdate(ctx.params.name, ctx.payload))
    })

    const dfRemove = Effect.fn("WopalSpaceHttpApi.df.remove")(function* (ctx: {
      params: { name: string }
      payload: Parameters<typeof query.dfRemove>[1]
    }) {
      return yield* attempt(() => query.dfRemove(ctx.params.name, ctx.payload))
    })

    const dfStatus = Effect.fn("WopalSpaceHttpApi.df.status")(function* (ctx: {
      params: { name: string }
      query: Parameters<typeof query.dfStatus>[1]
    }) {
      return yield* attempt(() => query.dfStatus(ctx.params.name, ctx.query))
    })

    const listIssues = Effect.fn("WopalSpaceHttpApi.issue.list")(function* (ctx: {
      params: { name: string }
      query: Parameters<typeof query.listIssues>[1]
    }) {
      return yield* attemptAsync(() => query.listIssues(ctx.params.name, ctx.query))
    })

    const viewIssue = Effect.fn("WopalSpaceHttpApi.issue.view")(function* (ctx: {
      params: { name: string }
      query: Parameters<typeof query.viewIssue>[1]
    }) {
      return yield* attemptAsync(() => query.viewIssue(ctx.params.name, ctx.query))
    })

    const listPlans = Effect.fn("WopalSpaceHttpApi.plan.list")(function* (ctx: {
      params: { name: string }
      query: Parameters<typeof query.listPlans>[1]
    }) {
      return yield* attempt(() => query.listPlans(ctx.params.name, ctx.query))
    })

    const viewPlan = Effect.fn("WopalSpaceHttpApi.plan.view")(function* (ctx: {
      params: { name: string }
      query: Parameters<typeof query.viewPlan>[1]
    }) {
      return yield* attempt(() => query.viewPlan(ctx.params.name, ctx.query))
    })

    const listProposals = Effect.fn("WopalSpaceHttpApi.proposal.list")(function* (ctx: {
      params: { name: string }
      query: Parameters<typeof query.listProposals>[1]
    }) {
      return yield* attempt(() => query.listProposals(ctx.params.name, ctx.query))
    })

    const viewProposal = Effect.fn("WopalSpaceHttpApi.proposal.view")(function* (ctx: {
      params: { name: string }
      query: Parameters<typeof query.viewProposal>[1]
    }) {
      return yield* attempt(() => query.viewProposal(ctx.params.name, ctx.query))
    })

    return handlers
      .handle("listOntologies", listOntologies)
      .handle("installOntology", installOntology)
      .handle("inspectOntology", inspectOntology)
      .handle("refreshOntology", refreshOntology)
      .handle("syncOntology", syncOntology)
      .handle("ontologyCapabilities", ontologyCapabilities)
      .handle("resolveSpace", resolveSpace)
      .handle("listSpaces", listSpaces)
      .handle("initSpace", initSpace)
      .handle("spaceProjects", spaceProjects)
      .handle("spaceFiles", spaceFiles)
      .handle("spaceFileContent", spaceFileContent)
      .handle("searchSpace", searchSpace)
      .handle("scanSpace", scanSpace)
      .handle("spaceStatus", spaceStatus)
      .handle("syncSpace", syncSpace)
      .handle("addSpaceCapabilities", addSpaceCapabilities)
      .handle("removeSpaceCapabilities", removeSpaceCapabilities)
      .handle("dfCreate", dfCreate)
      .handle("dfUpdate", dfUpdate)
      .handle("dfRemove", dfRemove)
      .handle("dfStatus", dfStatus)
      .handle("listIssues", listIssues)
      .handle("viewIssue", viewIssue)
      .handle("listPlans", listPlans)
      .handle("viewPlan", viewPlan)
      .handle("listProposals", listProposals)
      .handle("viewProposal", viewProposal)
      .handle("setupInspect", setupInspect)
      .handle("setupHomeSelect", setupHomeSelect)
      .handle("setupPlan", setupPlan)
      .handle("setupExecute", setupExecute)
      .handle("setupProgress", setupProgress)
      .handleRaw("setupProgressEvents", setupProgressEvents)
      .handle("setupCancel", setupCancel)
      .handle("setupComplete", setupComplete)
  }),
)

// ---------------------------------------------------------------------------
// Instance mode
// ---------------------------------------------------------------------------

export const wopalSpaceInstanceHandlers = HttpApiBuilder.group(InstanceHttpApi, "wopal-space-mode", (handlers) =>
  Effect.gen(function* () {
    const config = yield* Config.Service

    const mode = Effect.fn("WopalSpaceHttpApi.mode")(function* () {
      const isWopal = yield* config.isWopalSpace()
      return { isWopalSpace: isWopal }
    })

    return handlers.handle("mode", mode)
  }),
)
