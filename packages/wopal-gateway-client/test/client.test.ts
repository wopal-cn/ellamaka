import { expect, test } from "bun:test"
import {
  GatewayClient,
  GatewayError,
  normalizeGatewayURL,
  type GatewayConnection,
  type GatewayResponseRequest,
} from "../src"
import { scopedEnv } from "./fixture/process-env"
import catalog from "./fixture/catalog.json"
import upstreamManifest from "./fixture/upstream/manifest.json"
import upstreamCatalog from "./fixture/upstream/catalogs/models-aggregated.json"
import upstreamRawCatalog from "./fixture/upstream/catalogs/models-raw.json"
import { readFile } from "node:fs/promises"

async function withGateway(
  handle: (request: Request) => Response | Promise<Response>,
  run: (baseURL: string) => Promise<void>,
) {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: handle })
  try {
    await run(new URL("v1", server.url).href)
  } finally {
    await server.stop(true)
  }
}

test("preserves the published Gateway catalog and Responses wire samples", async () => {
  const sample = (file: string) => readFile(new URL(`fixture/upstream/${file}`, import.meta.url), "utf8")
  const requests = upstreamManifest.samples.filter((entry) => entry.category === "request")
  const responses = upstreamManifest.samples.filter((entry) => entry.category === "response")
  const streams = upstreamManifest.samples.filter((entry) => entry.category === "stream")
  const errors = upstreamManifest.samples.filter((entry) => entry.category === "error")
  const received: unknown[] = []
  let reply = await sample(responses[0]!.file)
  let contentType = "application/json"
  let status = 200
  await withGateway(
    async (request) => {
      const path = new URL(request.url).pathname
      if (path === "/v1/models") return Response.json(upstreamCatalog)
      if (path === "/v1/models/raw") return Response.json(upstreamRawCatalog)
      expect(path).toBe("/v1/responses")
      received.push(await request.json())
      return new Response(reply, { status, headers: { "Content-Type": contentType } })
    },
    async (baseURL) => {
      using client = new GatewayClient(async () => ({ baseURL, auth: "none" }))
      expect<unknown>((await client.refresh()).models).toEqual(upstreamCatalog.data)
      expect<unknown>(await client.rawModels()).toEqual(upstreamRawCatalog.data)
      const prepared = await client.prepare()
      for (const entry of requests) {
        const body = JSON.parse(await sample(entry.file)) as GatewayResponseRequest
        expect<unknown>(await prepared.response(body)).toMatchObject(JSON.parse(reply))
        expect(received.at(-1)).toEqual(body)
      }
      for (const entry of responses) {
        reply = await sample(entry.file)
        expect<unknown>(await prepared.response({ model: "sample-model", input: "test" })).toMatchObject(
          JSON.parse(reply),
        )
      }
      contentType = "text/event-stream"
      for (const entry of streams) {
        // Sample files end with one newline; HTTP SSE frames require a blank line.
        reply = (await sample(entry.file)).trimEnd() + "\n\n"
        const expected = reply
          .split("\n")
          .filter((line) => line.startsWith("data: ") && line !== "data: [DONE]")
          .map((line) => JSON.parse(line.slice(6)) as unknown)
        expect<unknown>(await Array.fromAsync(prepared.stream({ model: "sample-model", input: "test" }))).toEqual(
          expected,
        )
      }
      contentType = "application/json"
      for (const entry of errors) {
        reply = await sample(entry.file)
        status = Number(entry.file.split("/")[1]!.slice(0, 3))
        const code =
          entry.id === "err-unsupported-capability"
            ? "invalid_gateway_request"
            : entry.id === "err-model-route-unavailable"
              ? "model_route_unavailable"
              : "unsupported_reasoning_effort"
        await expect(prepared.response({ model: "sample-model", input: "test" })).rejects.toMatchObject({
          status,
          code,
        })
      }
    },
  )
})

test("canonicalizes the explicit API address and permits plain HTTP on loopback only", () => {
  expect(normalizeGatewayURL(" HTTPS://Example.test:443/v1/ ")).toBe("https://example.test/v1")
  expect(normalizeGatewayURL("http://[::1]:1234/v1/")).toBe("http://[::1]:1234/v1")
  expect(() => normalizeGatewayURL("http://example.test/v1")).toThrow(GatewayError)
  expect(() => normalizeGatewayURL("https://user:secret@example.test/v1")).toThrow(GatewayError)
  expect(() => normalizeGatewayURL("https://example.test/v1?key=secret")).toThrow(GatewayError)
})

test("uses explicit SDK settings for catalog, raw catalog and Responses HTTP requests", async () => {
  using _env = scopedEnv({
    OPENAI_API_KEY: "conflicting-key",
    OPENAI_BASE_URL: "http://127.0.0.1:1/v1",
    OPENAI_ORG_ID: "conflicting-org",
    OPENAI_PROJECT_ID: "conflicting-project",
    OPENAI_WEBHOOK_SECRET: "conflicting-webhook",
    OPENAI_LOG: "debug",
  })
  const received: Array<{
    path: string
    authorization: string | null
    organization: string | null
    project: string | null
  }> = []
  const requests: unknown[] = []
  const stream = await readFile(new URL("fixture/responses.sse", import.meta.url), "utf8")
  await withGateway(
    async (request) => {
      const path = new URL(request.url).pathname
      received.push({
        path,
        authorization: request.headers.get("authorization"),
        organization: request.headers.get("openai-organization"),
        project: request.headers.get("openai-project"),
      })
      if (path === "/v1/responses") {
        requests.push(await request.json())
        return new Response(stream, { headers: { "Content-Type": "text/event-stream" } })
      }
      if (path === "/v1/models/raw") {
        return Response.json({
          ...catalog,
          data: [{ ...catalog.data[0], id: "upstream/opaque:id", protocol: "openai-chat" }],
        })
      }
      return Response.json({
        ...catalog,
        future_catalog_field: { added: true },
        data: catalog.data.map((item) => ({
          ...item,
          future_model_field: true,
          output_modalities: ["text", "audio"],
          effort: { ...item.effort, future_effort_field: true },
          ...(item.capabilities
            ? {
                capabilities: {
                  ...item.capabilities,
                  prompt_cache_key: true,
                  future_capability: { modes: ["example"] },
                },
              }
            : {}),
        })),
      })
    },
    async (baseURL) => {
      let connection: GatewayConnection = { baseURL, auth: "none" }
      using client = new GatewayClient(async () => connection)
      const snapshot = await client.refresh()
      expect(snapshot.status).toBe("success")
      expect<unknown>(snapshot.models).toEqual(catalog.data)
      expect(snapshot.models[0]).not.toHaveProperty("wopal")
      expect(snapshot.models[0]).not.toHaveProperty("output_modalities")
      expect(snapshot.models[0]?.capabilities).toEqual({ compact: false, temperature: true, top_p: false })
      expect(snapshot.models[1]?.capabilities).toBeUndefined()
      expect(snapshot.models[1]?.input_modalities).toBeUndefined()
      expect(snapshot.models[1]?.context_window).toBeUndefined()
      expect(snapshot.models[1]?.max_output_tokens).toBeUndefined()
      expect<unknown>(await client.rawModels()).toEqual([
        { ...catalog.data[0], id: "upstream/opaque:id", protocol: "openai-chat" },
      ])
      connection = { baseURL, auth: "api-key", key: "explicit-key" }
      const prepared = await client.prepare()
      const events = await Array.fromAsync(
        prepared.stream({ model: "fixture-model", input: "hello", store: false, reasoning: { effort: "max" } }),
      )
      expect<unknown>(events).toEqual([
        {
          type: "response.output_item.added",
          output_index: 2,
          item: { id: "fixture-extra", type: "fixture.future_item", opaque: "kept" },
        },
        { type: "response.fixture_future", opaque: "kept" },
        {
          type: "response.completed",
          response: {
            id: "fixture-response",
            status: "completed",
            output: [],
            usage: {
              input_tokens: 30,
              input_tokens_details: { cached_tokens: 9 },
              output_tokens: 6,
              output_tokens_details: { reasoning_tokens: 2 },
              total_tokens: 36,
            },
          },
        },
      ])
      expect(requests).toEqual([
        { model: "fixture-model", input: "hello", store: false, reasoning: { effort: "max" }, stream: true },
      ])
    },
  )
  expect(received).toEqual([
    { path: "/v1/models", authorization: null, organization: null, project: null },
    { path: "/v1/models/raw", authorization: null, organization: null, project: null },
    { path: "/v1/models", authorization: "Bearer explicit-key", organization: null, project: null },
    { path: "/v1/responses", authorization: "Bearer explicit-key", organization: null, project: null },
  ])
})

test("coalesces refreshes, preserves stale data, and rejects invalid credentials", async () => {
  const started = Promise.withResolvers<void>()
  const unblock = Promise.withResolvers<void>()
  let count = 0
  let status = 200
  let empty = false
  const notifications: string[] = []
  await withGateway(
    async () => {
      ++count
      if (count === 1) {
        started.resolve()
        await unblock.promise
      }
      if (status !== 200) {
        return Response.json(
          { error: { code: "rate_limit_exceeded", message: "do not retain this" } },
          {
            status,
            headers: { "Retry-After": "2", "x-private": "do not retain this" },
          },
        )
      }
      return Response.json(empty ? { ...catalog, data: [] } : catalog)
    },
    async (baseURL) => {
      using client = new GatewayClient(async () => ({ baseURL, auth: "api-key", key: "fixture-key" }))
      const unsubscribe = client.subscribe((snapshot) => notifications.push(snapshot.status))
      try {
        const first = client.refresh()
        await started.promise
        const duplicate = client.refresh()
        unblock.resolve()
        expect(await first).toEqual(await duplicate)
        expect(count).toBe(1)
        await client.refresh()
        expect(notifications.filter((state) => state === "success")).toEqual(["success"])
        status = 429
        const stale = await client.refresh()
        expect(stale).toMatchObject({
          status: "stale",
          error: { status: 429, headers: { "retry-after": "2" } },
        })
        expect(stale.models).toHaveLength(2)
        expect(count).toBe(3)
        status = 401
        expect(await client.refresh()).toMatchObject({ status: "stale", models: catalog.data })
        await expect(client.prepare()).rejects.toMatchObject({ status: 401 })
        expect(count).toBe(4)
        status = 200
        empty = true
        expect(await client.refresh()).toMatchObject({ status: "success", models: [] })
      } finally {
        unblock.resolve()
        unsubscribe()
      }
    },
  )
})

test("drops a late directory result after the connection is cleared", async () => {
  const started = Promise.withResolvers<void>()
  const unblock = Promise.withResolvers<void>()
  await withGateway(
    async () => {
      started.resolve()
      await unblock.promise
      return Response.json(catalog)
    },
    async (baseURL) => {
      let connection: GatewayConnection | undefined = { baseURL, auth: "none" }
      using client = new GatewayClient(async () => connection)
      const previous = client.refresh()
      try {
        await started.promise
        connection = undefined
        expect(await client.refresh()).toMatchObject({ status: "unconfigured", models: [] })
      } finally {
        unblock.resolve()
      }
      expect(await previous).toMatchObject({ status: "unconfigured", models: [] })
      expect(client.snapshot).toMatchObject({ status: "unconfigured", models: [] })
    },
  )
})

test("reports a malformed catalog and a truncated Responses stream safely", async () => {
  const levels = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const
  let models: unknown = [{ id: 42, object: "model", effort: { supported_levels: levels } }]
  await withGateway(
    (request) =>
      new URL(request.url).pathname.endsWith("/responses")
        ? new Response('data: {"type":"response.created","response":{"id":"truncated"}}\n\n', {
            headers: { "Content-Type": "text/event-stream" },
          })
        : Response.json({ object: "list", data: models }),
    async (baseURL) => {
      using client = new GatewayClient(async () => ({ baseURL, auth: "none" }))
      expect(await client.refresh()).toMatchObject({
        status: "failed",
        error: { code: "invalid_catalog" },
        models: [],
      })

      const invalidCatalogs: unknown[] = [
        // Legacy wopal-only entry without top-level effort
        [
          {
            id: "legacy-model",
            object: "model",
            owned_by: "wopal",
            wopal: { context_window: 32000, reasoning: { efforts: levels } },
          },
        ],
        // Missing required effort field
        [{ id: "missing-effort", object: "model", owned_by: "wopal", context_window: 32000 }],
        // Partial levels
        [{ id: "short-effort", object: "model", effort: { supported_levels: ["high"] } }],
        // Reordered 7 levels
        [
          {
            id: "reordered-effort",
            object: "model",
            effort: { supported_levels: ["minimal", "none", "low", "medium", "high", "xhigh", "max"] },
          },
        ],
        // Duplicate IDs
        [
          { id: "dup", object: "model", effort: { supported_levels: levels } },
          { id: "dup", object: "model", effort: { supported_levels: levels } },
        ],
        // Invalid field types and bounds
        [{ id: "zero-context", object: "model", context_window: 0, effort: { supported_levels: levels } }],
        [{ id: "negative-output", object: "model", max_output_tokens: -10, effort: { supported_levels: levels } }],
        [{ id: "empty-modality", object: "model", input_modalities: [""], effort: { supported_levels: levels } }],
        [
          {
            id: "bad-capability",
            object: "model",
            effort: { supported_levels: levels },
            capabilities: { temperature: "yes" },
          },
        ],
      ]
      for (const invalid of invalidCatalogs) {
        models = invalid
        expect(await client.refresh()).toMatchObject({
          status: "failed",
          error: { code: "invalid_catalog" },
          models: [],
        })
        await expect(client.rawModels()).rejects.toMatchObject({ code: "invalid_catalog" })
      }

      models = catalog.data
      expect((await client.refresh()).status).toBe("success")

      // Incompatible refresh preserves last valid snapshot as stale
      models = invalidCatalogs[0]
      expect(await client.refresh()).toMatchObject({
        status: "stale",
        error: { code: "invalid_catalog" },
        models: catalog.data,
      })

      models = [
        {
          id: "empty-modalities",
          object: "model",
          owned_by: "wopal",
          input_modalities: [],
          effort: { supported_levels: levels },
          capabilities: { compact: false, temperature: false, top_p: false },
        },
        {
          id: "all-modalities",
          object: "model",
          owned_by: "wopal",
          input_modalities: ["text", "image", "file", "audio", "video", "pdf", "future-modality"],
          effort: { supported_levels: levels },
        },
      ]
      const preserved = await client.refresh()
      expect(preserved.status).toBe("success")
      expect(preserved.models[0]).toMatchObject({
        id: "empty-modalities",
        input_modalities: [],
        capabilities: { compact: false, temperature: false, top_p: false },
      })
      expect(preserved.models[0]?.context_window).toBeUndefined()
      expect(preserved.models[1]?.input_modalities).toEqual([
        "text",
        "image",
        "file",
        "audio",
        "video",
        "pdf",
        "future-modality",
      ])
      expect(preserved.models[1]?.capabilities).toBeUndefined()

      models = catalog.data
      expect((await client.refresh()).status).toBe("success")
      const prepared = await client.prepare()
      await expect(Array.fromAsync(prepared.stream({ model: "fixture-model", input: "test" }))).rejects.toMatchObject({
        code: "incomplete_stream",
      })
    },
  )
})
