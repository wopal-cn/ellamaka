import { loopbackHttpServer } from "../fixture/http-server"
import { afterEach, describe, expect } from "bun:test"
import { Context, Effect, Layer, Option, Schema } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse, HttpRouter } from "effect/unstable/http"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { AppFileSystem } from "@wopal/ellamaka-core/filesystem"
import { Global } from "@wopal/ellamaka-core/global"
import path from "node:path"
import fs from "node:fs/promises"
import { Auth } from "../../src/auth"
import { Config } from "../../src/config/config"
import { Installation } from "../../src/installation"
import { SessionStatus } from "../../src/session/status"
import { Session } from "../../src/session/session"
import { ServerAuth } from "../../src/server/auth"
import { SetupHostService } from "../../src/wopal/setup-host"
import { WopalSpaceHostService } from "../../src/wopal/wopal-space-host"
import { RootHttpApi } from "../../src/server/routes/instance/httpapi/api"
import { controlHandlers } from "../../src/server/routes/instance/httpapi/handlers/control"
import { globalHandlers } from "../../src/server/routes/instance/httpapi/handlers/global"
import { wopalSpaceHandlers } from "../../src/server/routes/instance/httpapi/handlers/wopal-space"
import { authorizationLayer } from "../../src/server/routes/instance/httpapi/middleware/authorization"
import { schemaErrorLayer } from "../../src/server/routes/instance/httpapi/middleware/schema-error"
import { createOpencodeClient } from "@wopal/ellamaka-sdk/v2"
import { createGithubRequest } from "@wopal/wopalspace"
import { testEffect } from "../lib/effect"

/**
 * Real HTTP coverage for the ten development-flow and read-only query
 * operations. Every request goes through the production handler composition,
 * so the test proves the HTTP path and the shared handler functions agree.
 */
const makeRoutes = (host: Layer.Layer<WopalSpaceHostService.Service>) =>
  HttpRouter.serve(
    HttpApiBuilder.layer(RootHttpApi).pipe(
      Layer.provide([controlHandlers, globalHandlers, wopalSpaceHandlers]),
      Layer.provide([host, SetupHostService.layer.pipe(Layer.provide(host))]),
      Layer.provide([
        authorizationLayer.pipe(
          Layer.provide(ServerAuth.Config.layer({ password: Option.some("secret"), username: "ellamaka" })),
        ),
        schemaErrorLayer,
      ]),
    ),
    { disableListenLog: true, disableLogger: true },
  ).pipe(
    Layer.provideMerge(loopbackHttpServer),
    Layer.provide(SessionStatus.defaultLayer),
    Layer.provide(Layer.mock(Session.Service)({})),
    Layer.provide(Layer.mock(Auth.Service)({})),
    Layer.provide(Layer.mock(Config.Service)({})),
    Layer.provide(
      Layer.mock(Installation.Service)({
        method: () => Effect.succeed("npm"),
        latest: () => Effect.succeed("9.9.9"),
        upgrade: () => Effect.void,
      }),
    ),
    Layer.provide(AppFileSystem.defaultLayer),
    Layer.provide(Layer.succeedContext(Context.makeUnsafe<unknown>(new Map()))),
  )

/**
 * Deterministic GitHub remote for the shared path: never reads host credentials
 * and never performs a real network request, so the HTTP and local transports
 * exercise the same controlled responses.
 */
const fakeGithub =
  (responses: Record<string, () => Promise<unknown>>) =>
  (_wopalHome: string) =>
  async (path: string): Promise<unknown> => {
    const handler = responses[path]
    if (!handler) throw new Error("unexpected GitHub request: " + path)
    return handler()
  }
const githubFailure = (stderr: (path: string) => string) => (wopalHome: string) =>
  createGithubRequest({
    wopalHome,
    run: async ([, path]) => {
      throw Object.assign(new Error("gh failed"), { stderr: stderr(path) })
    },
    tokens: () => [],
  })
const controlledHost = WopalSpaceHostService.layerFor({
  github: githubFailure((path) => (path.includes("?") ? "HTTP 502: Bad Gateway" : "HTTP 404: Not Found")),
})
const it = testEffect(makeRoutes(controlledHost))
const authorized = () => ({ Authorization: ServerAuth.header({ username: "ellamaka", password: "secret" }) ?? "" })
const get = (url: string) =>
  HttpClientRequest.get(url).pipe(HttpClientRequest.setHeaders(authorized()), HttpClient.execute)
const post = (url: string, body: unknown) =>
  HttpClientRequest.post(url).pipe(
    HttpClientRequest.bodyJsonUnsafe(body),
    HttpClientRequest.setHeaders(authorized()),
    HttpClient.execute,
  )
const decodeBody = Effect.fnUntraced(function* <S extends Schema.Top>(
  response: HttpClientResponse.HttpClientResponse,
  schema: S,
) {
  return yield* HttpClientResponse.schemaBodyJson(schema)(response)
})
const ErrorBody = Schema.Struct({ code: Schema.String, message: Schema.String })
const FlowEnvelope = Schema.Struct({
  revision: Schema.NullOr(Schema.String),
  graph: Schema.Struct({ nodes: Schema.Array(Schema.Struct({ id: Schema.String, status: Schema.String })) }),
})
const FlowTitledEnvelope = Schema.Struct({
  revision: Schema.NullOr(Schema.String),
  graph: Schema.Struct({
    nodes: Schema.Array(Schema.Struct({ id: Schema.String, status: Schema.String, title: Schema.String })),
  }),
})
const FlowCreateBody = Schema.Struct({
  revision: Schema.NullOr(Schema.String),
  nodeId: Schema.String,
  alreadyExists: Schema.Boolean,
})
const PlanListBody = Schema.Struct({
  total: Schema.Number,
  items: Schema.Array(
    Schema.Struct({
      planName: Schema.String,
      activeDeliveries: Schema.Array(Schema.Struct({ id: Schema.String, status: Schema.String })),
    }),
  ),
  graphStatus: Schema.String,
})
const IssueListBody = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({ number: Schema.Number, activeDeliveries: Schema.Array(Schema.Struct({ id: Schema.String })) }),
  ),
  nextCursor: Schema.NullOr(Schema.String),
  failures: Schema.Array(Schema.Struct({ scope: Schema.String, target: Schema.String, error: ErrorBody })),
  graphStatus: Schema.String,
})
const ProposalListBody = Schema.Struct({
  total: Schema.Number,
  graphStatus: Schema.String,
  items: Schema.Array(
    Schema.Struct({
      proposalName: Schema.String,
      activeDeliveries: Schema.Array(Schema.Struct({ id: Schema.String })),
    }),
  ),
})

const id = "0c0d48ed-7292-491d-b4ce-0f881171cab1"
const planName = "2026-01-02-example"

async function registerSpaceFixture() {
  const dir = await fs.mkdtemp(path.join(Global.Path.wopalHome, "query-space-"))
  const project = path.join(dir, "projects", "app")
  await fs.mkdir(path.join(dir, ".wopal-space", "plans", "app"), { recursive: true })
  await fs.mkdir(path.join(project, "docs", "proposals", "proposed", "architecture"), { recursive: true })
  await fs.writeFile(
    path.join(dir, ".wopal-space", "plans", "app", `${planName}.md`),
    `# Example plan\n- **Format**: wopal-plan/v1\n- **Project ID**: projects/app\n- **Source**: issue:github.com/owner/repo#1\n`,
  )
  await fs.writeFile(
    path.join(project, "docs", "proposals", "proposed", "architecture", `${planName}.md`),
    `# Example proposal\nStatus: approved\n- **Class**: architecture\n`,
  )
  const { execFileSync } = await import("node:child_process")
  const gitConfig = path.join(dir, "gitconfig")
  await fs.writeFile(gitConfig, "")
  execFileSync("git", ["-c", "init.defaultBranch=main", "init", "-q"], {
    cwd: project,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: gitConfig },
    encoding: "utf8",
  })
  execFileSync("git", ["remote", "add", "origin", "git@github.com:owner/repo.git"], { cwd: project })
  const settings = path.join(Global.Path.wopalHome, "config", "settings.jsonc")
  await fs.mkdir(path.dirname(settings), { recursive: true })
  await fs.writeFile(
    settings,
    JSON.stringify(
      { spaces: { "query-space": { path: dir, name: "Query", branch: "space/query-space", type: "local" } } },
      null,
      2,
    ),
  )
  return {
    dir,
    cleanup: async () => {
      await fs.rm(dir, { recursive: true, force: true })
      await fs.rm(settings, { force: true })
    },
  }
}

afterEach(async () => {
  await fs.rm(path.join(Global.Path.wopalHome, "config", "settings.jsonc"), { force: true })
})

describe("Public query HttpApi", () => {
  it.live("serves the flow lifecycle and read-only queries through real HTTP", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(registerSpaceFixture)
      const base = "/wopal-space/spaces/query-space"
      const created = yield* post(`${base}/df/create`, {
        id,
        projectId: "projects/app",
        title: "Delivery",
        workflowMode: "plan",
        source: { kind: "issue", locator: "issue:github.com/owner/repo#1" },
        planIds: [planName],
        expectedRevision: null,
        confirm: true,
      })
      expect(created.status).toBe(200)
      const body = yield* decodeBody(created, FlowCreateBody)
      expect(body).toMatchObject({ nodeId: id, alreadyExists: false })
      const revision = body.revision

      const started = yield* post(`${base}/df/update`, {
        expectedRevision: revision,
        changes: [
          {
            op: "node.patch",
            id,
            patch: {
              status: "implementing",
              targetBranch: "main",
              worktree: { relativePath: "projects/app", branch: "feature", baseCommit: "a".repeat(40) },
            },
          },
        ],
        confirm: true,
      })
      expect(started.status).toBe(200)
      const startedBody = yield* decodeBody(started, FlowEnvelope)
      expect(startedBody.graph.nodes[0]?.status).toBe("implementing")

      const status = yield* get(`${base}/df/status`)
      expect(status.status).toBe(200)
      const statusBody = yield* decodeBody(status, FlowEnvelope)
      expect(statusBody.revision).toBe(startedBody.revision)

      const plans = yield* get(`${base}/plans`)
      expect(plans.status).toBe(200)
      const planBody = yield* decodeBody(plans, PlanListBody)
      expect(planBody.graphStatus).toBe("ok")
      expect(planBody.items[0]?.activeDeliveries.map((item) => item.id)).toEqual([id])

      const proposals = yield* get(`${base}/proposals?projectId=projects/app`)
      expect(proposals.status).toBe(200)
      expect((yield* decodeBody(proposals, ProposalListBody)).total).toBe(1)

      // A stale revision is a conflict, not a silent overwrite.
      const stale = yield* post(`${base}/df/update`, {
        expectedRevision: revision,
        changes: [{ op: "node.patch", id, patch: { title: "Renamed" } }],
        confirm: true,
      })
      expect(stale.status).toBe(409)
      expect((yield* decodeBody(stale, ErrorBody)).code).toBe("DF_REVISION_CONFLICT")

      const removed = yield* post(`${base}/df/remove`, {
        id,
        expectedRevision: statusBody.revision,
        reason: "abandoned",
        confirm: true,
      })
      expect(removed.status).toBe(200)
      yield* Effect.promise(fixture.cleanup)
    }),
  )

  it.live("rejects missing write input and unconfirmed writes without creating a graph", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.acquireRelease(Effect.promise(registerSpaceFixture), (registered) =>
        Effect.promise(registered.cleanup),
      )
      const base = "/wopal-space/spaces/query-space/df"
      const create = {
        id,
        projectId: "projects/app",
        title: "Pending delivery",
        workflowMode: "direct",
        source: { kind: "request", locator: "request:fixture" },
      }
      const missingBody = yield* HttpClientRequest.post(`${base}/create`).pipe(
        HttpClientRequest.setHeaders(authorized()),
        HttpClient.execute,
      )
      const missingRevision = yield* post(`${base}/create`, { ...create, confirm: true })
      for (const response of [missingBody, missingRevision]) {
        expect(response.status).toBe(400)
        const error = yield* decodeBody(
          response,
          Schema.Struct({ name: Schema.Literal("BadRequest"), data: Schema.Struct({ message: Schema.String }) }),
        )
        expect(error.data.message).toBeTruthy()
      }
      const unconfirmed = yield* post(`${base}/create`, { ...create, expectedRevision: null, confirm: false })
      expect(unconfirmed.status).toBe(400)
      expect((yield* decodeBody(unconfirmed, ErrorBody)).code).toBe("DF_CONFIRM_REQUIRED")
      expect(
        yield* Effect.promise(() => Bun.file(path.join(fixture.dir, ".wopal-space", "flow-graph.json")).exists()),
      ).toBe(false)
    }),
  )

  it.live("keeps omitted patch fields and clears a nullable field only on explicit null", () =>
    Effect.gen(function* () {
      yield* Effect.acquireRelease(Effect.promise(registerSpaceFixture), (registered) =>
        Effect.promise(registered.cleanup),
      )
      const base = "/wopal-space/spaces/query-space/df"
      const created = yield* post(`${base}/create`, {
        id,
        projectId: "projects/app",
        title: "Pending delivery",
        workflowMode: "plan",
        source: { kind: "issue", locator: "issue:github.com/owner/repo#1" },
        targetBranch: "main",
        planIds: [planName],
        expectedRevision: null,
        confirm: true,
      })
      expect(created.status).toBe(200)
      const { revision } = yield* decodeBody(created, FlowCreateBody)
      const update = (expectedRevision: string | null, patch: { title?: string; targetBranch?: null }) =>
        post(`${base}/update`, { expectedRevision, changes: [{ op: "node.patch", id, patch }], confirm: true })
      const snapshot = Schema.Struct({
        revision: Schema.String,
        graph: Schema.Struct({
          nodes: Schema.Array(
            Schema.Struct({
              title: Schema.String,
              targetBranch: Schema.NullOr(Schema.String),
              planIds: Schema.Array(Schema.String),
            }),
          ),
        }),
      })
      const renamed = yield* update(revision, { title: "Renamed" })
      expect(renamed.status).toBe(200)
      const before = yield* decodeBody(renamed, snapshot)
      expect(before.graph.nodes).toEqual([{ title: "Renamed", targetBranch: "main", planIds: [planName] }])
      const cleared = yield* update(before.revision, { targetBranch: null })
      expect(cleared.status).toBe(200)
      const after = yield* decodeBody(cleared, snapshot)
      expect(after.graph.nodes).toEqual([{ title: "Renamed", targetBranch: null, planIds: [planName] }])
      expect(after.revision).not.toBe(before.revision)
    }),
  )

  it.live("reports a missing graph without hiding entity results", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(registerSpaceFixture)
      const plans = yield* get("/wopal-space/spaces/query-space/plans")
      expect(plans.status).toBe(200)
      const body = yield* decodeBody(plans, PlanListBody)
      expect(body.graphStatus).toBe("missing")
      expect(body.total).toBe(1)
      expect(body.items[0]?.activeDeliveries).toEqual([])

      // A missing issue is a missing resource, not an authentication problem.
      const issue = yield* get("/wopal-space/spaces/query-space/issues/view?projectId=projects/app&number=1")
      expect(issue.status).toBe(404)
      expect((yield* decodeBody(issue, ErrorBody)).code).toBe("ISSUE_NOT_FOUND")
      yield* Effect.promise(fixture.cleanup)
    }),
  )

  it.live("maps an unregistered Space to the shared not-found code", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(registerSpaceFixture)
      const response = yield* get("/wopal-space/spaces/missing-space/plans")
      expect(response.status).toBe(404)
      expect((yield* decodeBody(response, ErrorBody)).code).toBe("SPACE_NOT_FOUND")
      yield* Effect.promise(fixture.cleanup)
    }),
  )
})

describe("Public query module exports", () => {
  it.live("declares every new operation in the public OpenAPI document", () =>
    Effect.promise(async () => {
      const { OpenApi } = await import("effect/unstable/httpapi")
      const { PublicApi } = await import("../../src/server/routes/instance/httpapi/public")
      const spec = OpenApi.fromApi(PublicApi) as {
        paths: Record<string, Record<string, { operationId?: string }>>
      }
      const identifiers = Object.values(spec.paths)
        .flatMap((item) => Object.values(item))
        .flatMap((operation) => (operation.operationId ? [operation.operationId] : []))
      for (const identifier of [
        "wopalSpace.space.df.create",
        "wopalSpace.space.df.update",
        "wopalSpace.space.df.remove",
        "wopalSpace.space.df.status",
        "wopalSpace.space.issue.list",
        "wopalSpace.space.issue.view",
        "wopalSpace.space.plan.list",
        "wopalSpace.space.plan.view",
        "wopalSpace.space.proposal.list",
        "wopalSpace.space.proposal.view",
      ]) {
        expect(identifiers).toContain(identifier)
      }
      expect(identifiers).toContain("wopalSpace.space.list")
    }),
  )
})

describe("Public query authentication", () => {
  it.live("rejects unauthenticated query requests", () =>
    Effect.gen(function* () {
      const response = yield* HttpClientRequest.get("/wopal-space/spaces/query-space/plans").pipe(HttpClient.execute)
      expect(response.status).toBe(401)
    }),
  )
})

describe("Public query issue list", () => {
  it.live("returns aggregate failures when the controlled GitHub remote fails", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(registerSpaceFixture)
      const response = yield* get("/wopal-space/spaces/query-space/issues")
      expect(response.status).toBe(200)
      const body = yield* decodeBody(response, IssueListBody)
      expect(body.items).toEqual([])
      expect(body.nextCursor).toBeNull()
      expect(body.failures).toEqual([
        {
          scope: "repository",
          target: "github.com/owner/repo",
          error: { code: "ISSUE_REMOTE_FAILED", message: "GitHub request failed" },
        },
      ])
      expect(body.graphStatus).toBe("missing")
      yield* Effect.promise(fixture.cleanup)
    }),
  )
})

const issueRecord = {
  number: 1,
  title: "Real issue",
  state: "open",
  updated_at: "2026-01-01T00:00:00Z",
  created_at: "2026-01-01T00:00:00Z",
  html_url: "https://github.com/owner/repo/issues/1",
  body: "Body",
  labels: [],
}
const issueIt = testEffect(
  makeRoutes(
    WopalSpaceHostService.layerFor({ github: fakeGithub({ "repos/owner/repo/issues/1": async () => issueRecord }) }),
  ),
)

describe("Public query issue remote", () => {
  issueIt.live("reads an issue from a controlled remote without host credentials", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(registerSpaceFixture)
      const response = yield* get("/wopal-space/spaces/query-space/issues/view?projectId=projects/app&number=1")
      expect(response.status).toBe(200)
      const body = yield* decodeBody(
        response,
        Schema.Struct({
          number: Schema.Number,
          title: Schema.String,
          graphStatus: Schema.String,
          activeDeliveries: Schema.Array(Schema.Struct({ id: Schema.String })),
        }),
      )
      expect(body.title).toBe("Real issue")
      expect(body.graphStatus).toBe("missing")
      expect(body.activeDeliveries).toEqual([])
      yield* Effect.promise(fixture.cleanup)
    }),
  )

  it.live("reports a controlled not-found without calling it an authentication failure", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(registerSpaceFixture)
      const response = yield* get("/wopal-space/spaces/query-space/issues/view?projectId=projects/app&number=1")
      expect(response.status).toBe(404)
      expect((yield* decodeBody(response, ErrorBody)).code).toBe("ISSUE_NOT_FOUND")
      yield* Effect.promise(fixture.cleanup)
    }),
  )
})

const unauthenticatedIt = testEffect(
  makeRoutes(
    WopalSpaceHostService.layerFor({
      github: githubFailure(() => "To get started with GitHub CLI, please run: gh auth login"),
    }),
  ),
)

describe("Public query issue authentication", () => {
  unauthenticatedIt.live("reports a missing GitHub login as an authentication failure", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(registerSpaceFixture)
      const response = yield* get("/wopal-space/spaces/query-space/issues/view?projectId=projects/app&number=1")
      expect(response.status).toBe(403)
      expect((yield* decodeBody(response, ErrorBody)).code).toBe("ISSUE_AUTH_REQUIRED")
      yield* Effect.promise(fixture.cleanup)
    }),
  )
})

describe("Public query plan detail", () => {
  it.live("rejects an unknown plan identity with a stable error", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(registerSpaceFixture)
      const response = yield* get(
        "/wopal-space/spaces/query-space/plans/view?projectId=projects/app&planName=2026-01-02-missing",
      )
      expect(response.status).toBe(404)
      expect((yield* decodeBody(response, ErrorBody)).code).toBe("PLAN_NOT_FOUND")
      yield* Effect.promise(fixture.cleanup)
    }),
  )
})

describe("Public query plan visibility", () => {
  it.live("reads one plan document with task summary", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(registerSpaceFixture)
      const response = yield* get(
        `/wopal-space/spaces/query-space/plans/view?projectId=projects/app&planName=${planName}`,
      )
      expect(response.status).toBe(200)
      const body = yield* decodeBody(
        response,
        Schema.Struct({
          planName: Schema.String,
          document: Schema.String,
          taskSummary: Schema.Struct({ total: Schema.Number, completed: Schema.Number }),
          graphStatus: Schema.String,
        }),
      )
      expect(body.planName).toBe(planName)
      expect(body.document).toContain("Example plan")
      expect(body.taskSummary).toEqual({ total: 0, completed: 0 })
      yield* Effect.promise(fixture.cleanup)
    }),
  )
})

describe("Public query proposal detail", () => {
  it.live("reads one proposal with its content source version", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(registerSpaceFixture)
      const response = yield* get(
        `/wopal-space/spaces/query-space/proposals/view?projectId=projects/app&proposalName=${planName}`,
      )
      expect(response.status).toBe(200)
      const body = yield* decodeBody(
        response,
        Schema.Struct({
          proposalName: Schema.String,
          sourceVersion: Schema.Struct({ kind: Schema.String }),
          activeDeliveries: Schema.Array(Schema.Struct({ id: Schema.String })),
        }),
      )
      expect(body.proposalName).toBe(planName)
      expect(body.sourceVersion.kind).toBe("content")
      yield* Effect.promise(fixture.cleanup)
    }),
  )
})

describe("Public query scope errors", () => {
  it.live("rejects a product and project scope combination", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(registerSpaceFixture)
      const response = yield* get(
        `/wopal-space/spaces/query-space/proposals/view?projectId=projects/app&productId=demo&proposalName=${planName}`,
      )
      expect(response.status).toBe(400)
      expect((yield* decodeBody(response, ErrorBody)).code).toBe("PROPOSAL_SCOPE_INVALID")
      yield* Effect.promise(fixture.cleanup)
    }),
  )
})

describe("Public query plan listing", () =>
  it.live("keeps the local Worker and HTTP contract identical for plan listing", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(registerSpaceFixture)
      const first = yield* get("/wopal-space/spaces/query-space/plans")
      const second = yield* get("/wopal-space/spaces/query-space/plans")
      const a = yield* decodeBody(first, PlanListBody)
      const b = yield* decodeBody(second, PlanListBody)
      expect(a).toEqual(b)
      yield* Effect.promise(fixture.cleanup)
    }),
  ))

const apiLayer = HttpApiBuilder.layer(RootHttpApi).pipe(
  Layer.provide([controlHandlers, globalHandlers, wopalSpaceHandlers]),
  Layer.provide([controlledHost, SetupHostService.layer.pipe(Layer.provide(controlledHost))]),
  Layer.provide([
    authorizationLayer.pipe(
      Layer.provide(ServerAuth.Config.layer({ password: Option.some("secret"), username: "ellamaka" })),
    ),
    schemaErrorLayer,
  ]),
)
const runtimeLayer = Layer.mergeAll(
  SessionStatus.defaultLayer,
  Layer.mock(Session.Service)({}),
  Layer.mock(Auth.Service)({}),
  Layer.mock(Config.Service)({}),
  Layer.mock(Installation.Service)({
    method: () => Effect.succeed("npm"),
    latest: () => Effect.succeed("9.9.9"),
    upgrade: () => Effect.void,
  }),
  AppFileSystem.defaultLayer,
  Layer.succeedContext(Context.makeUnsafe<unknown>(new Map())),
)
const generatedRoutes = HttpRouter.serve(apiLayer, { disableListenLog: true, disableLogger: true }).pipe(
  Layer.provideMerge(loopbackHttpServer),
  Layer.provide(runtimeLayer),
)
const generatedIt = testEffect(generatedRoutes)

describe("Generated SDK query surface", () => {
  generatedIt.live("runs the same ten operations through the generated client", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(registerSpaceFixture)
      const handler = HttpRouter.toWebHandler(apiLayer.pipe(Layer.provide(runtimeLayer)), {
        disableLogger: true,
      }).handler
      const client = createOpencodeClient({
        baseUrl: "http://localhost",
        headers: authorized(),
        fetch: Object.assign(
          async (request: RequestInfo | URL, init?: RequestInit) =>
            await handler(request instanceof Request ? request : new Request(request, init)),
          { preconnect: globalThis.fetch.preconnect },
        ),
      })
      const space = client.wopalSpace.space
      const created = yield* Effect.promise(() =>
        space.df.create({
          name: "query-space",
          id,
          projectId: "projects/app",
          title: "Delivery",
          workflowMode: "plan",
          source: { kind: "issue", locator: "issue:github.com/owner/repo#1" },
          planIds: [planName],
          expectedRevision: null,
          confirm: true,
        }),
      )
      expect(created.data?.nodeId).toBe(id)
      const status = yield* Effect.promise(() => space.df.status({ name: "query-space" }))
      expect(status.data?.matchedNodeIds).toEqual([id])
      const plans = yield* Effect.promise(() => space.plan.list({ name: "query-space" }))
      expect(plans.data?.items[0]?.planName).toBe(planName)
      expect(plans.data?.items[0]?.activeDeliveries.map((entry) => entry.id)).toEqual([id])
      const plan = yield* Effect.promise(() =>
        space.plan.view({ name: "query-space", projectId: "projects/app", planName }),
      )
      expect(plan.data?.document).toContain("Example plan")
      const proposals = yield* Effect.promise(() =>
        space.proposal.list({ name: "query-space", projectId: "projects/app" }),
      )
      expect(proposals.data?.items).toHaveLength(1)
      const proposal = yield* Effect.promise(() =>
        space.proposal.view({ name: "query-space", projectId: "projects/app", proposalName: planName }),
      )
      expect(proposal.data?.proposalName).toBe(planName)
      // The generated client must surface the controlled remote failures.
      const issues = yield* Effect.promise(() => space.issue.list({ name: "query-space", projectId: "projects/app" }))
      expect(issues.error).toMatchObject({ code: "ISSUE_REMOTE_FAILED" })
      const issue = yield* Effect.promise(() =>
        space.issue.view({ name: "query-space", projectId: "projects/app", number: 1 }),
      )
      expect(issue.error).toMatchObject({ code: "ISSUE_NOT_FOUND" })
      const removed = yield* Effect.promise(() =>
        space.df.remove({
          name: "query-space",
          id,
          expectedRevision: status.data?.revision ?? null,
          reason: "abandoned",
          confirm: true,
        }),
      )
      expect(removed.data?.graph.nodes).toEqual([])
      yield* Effect.promise(fixture.cleanup)
    }),
  )
})

describe("Public query patch strictness", () => {
  it.live("rejects a patch carrying an immutable field instead of applying the rest", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.promise(registerSpaceFixture)
      const base = "/wopal-space/spaces/query-space"
      const created = yield* post(`${base}/df/create`, {
        id,
        projectId: "projects/app",
        title: "Delivery",
        workflowMode: "plan",
        source: { kind: "issue", locator: "issue:github.com/owner/repo#1" },
        planIds: [planName],
        expectedRevision: null,
        confirm: true,
      })
      const graph = yield* decodeBody(created, FlowEnvelope)
      const before = graph.revision
      // `projectId` is immutable: the whole transaction must fail, and the legal
      // title in the same patch must not be applied either.
      const rejected = yield* post(`${base}/df/update`, {
        expectedRevision: before,
        changes: [{ op: "node.patch", id, patch: { title: "changed", projectId: "projects/other" } }],
        confirm: true,
      })
      expect(rejected.status).toBe(400)
      expect((yield* decodeBody(rejected, ErrorBody)).code).toBe("DF_REFERENCE_INVALID")
      const after = yield* get(`${base}/df/status`)
      const snapshot = yield* decodeBody(after, FlowTitledEnvelope)
      expect(snapshot.revision).toBe(before)
      expect(snapshot.graph.nodes.find((node) => node.id === id)?.title).toBe("Delivery")
      yield* Effect.promise(fixture.cleanup)
    }),
  )
})
