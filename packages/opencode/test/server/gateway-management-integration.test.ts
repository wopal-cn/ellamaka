import { expect, test } from "bun:test"
import { createServer } from "node:http"
import { once } from "node:events"
import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { Global } from "@wopal/ellamaka-core/global"
import { disposeGatewayClient } from "../../src/gateway/connection"
import { Server } from "../../src/server/server"
import type { MessageV2 } from "../../src/session/message-v2"
import { tmpdir } from "../fixture/fixture"

const efforts = ["none", "minimal", "low", "medium", "high", "xhigh", "max"]
const tinyPng =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII="

type FixtureCatalogEntry = {
  object: string
  id: string
  owned_by?: string
  context_window?: number
  max_output_tokens?: number
  input_modalities?: string[]
  effort?: { supported_levels: readonly string[] }
  capabilities?: { compact?: boolean; temperature?: boolean; top_p?: boolean }
  wopal?: unknown
}

test("Workbench manages the address-bound Gateway connection used by native Session tools", async () => {
  const requests: Array<string | undefined> = []
  const fixtureModels: FixtureCatalogEntry[] = [{
    object: "model",
    id: "fixture",
    owned_by: "wopal",
    context_window: 32000,
    max_output_tokens: 4000,
    input_modalities: ["text", "image"],
    effort: { supported_levels: efforts },
    capabilities: { compact: false, temperature: false, top_p: false },
  }]
  let models: FixtureCatalogEntry[] = fixtureModels
  const modelRequests: unknown[] = []
  let toolBatch: Array<{ id: string; name: string; args: Record<string, string> }> | undefined
  let failToolBatch = false
  const gateway = createServer(async (request, response) => {
    if (request.url === "/v1/responses") {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(Buffer.from(chunk))
      modelRequests.push(JSON.parse(Buffer.concat(chunks).toString("utf8")))
      const item = {
        type: "message", id: "msg_fixture", status: "completed", role: "assistant",
        content: [{ type: "output_text", text: "Hello from the Gateway", annotations: [] }],
      }
      const tools = toolBatch?.map(({ id, name, args }) => ({
        type: "function_call", id: `fc_${id}`, call_id: id,
        name, arguments: JSON.stringify(args), status: "completed",
      }))
      toolBatch = undefined
      const responseError = failToolBatch ? { code: "unsupported_reasoning_effort", message: "Fixture failure" } : null
      failToolBatch = false
      const output = {
        id: "resp_fixture", status: responseError ? "failed" : "completed", output: tools ?? [item],
        error: responseError, incomplete_details: null, usage: {
          input_tokens: 8, output_tokens: 4, total_tokens: 12,
          input_tokens_details: { cached_tokens: 2 }, output_tokens_details: { reasoning_tokens: 1 },
        },
      }
      response.writeHead(200, { "Content-Type": "text/event-stream" })
      const events = tools
        ? tools.map((item, output_index) => ({ type: "response.output_item.added", item, output_index }))
        : [{ type: "response.output_text.delta", item_id: "msg_fixture", output_index: 0, content_index: 0, delta: "Hello from the Gateway" }]
      const terminal = { type: responseError ? "response.failed" : "response.completed", response: output }
      response.end([...events, terminal].map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""))
      return
    }
    requests.push(request.headers.authorization)
    response.setHeader("Content-Type", "application/json")
    response.end(JSON.stringify({
      object: "list",
      data: models,
    }))
  })
  const listening = once(gateway, "listening")
  gateway.listen(0, "127.0.0.1")
  const file = join(Global.Path.wopalHome, "config", "settings.jsonc")
  const authFile = join(Global.Path.data, "auth.json")
  const previous = await readFile(file).catch(() => undefined)
  const oldAuth = await readFile(authFile).catch(() => undefined)
  const original = '{\n  // retain comment\n  "wopal": { "unrelated": true }\n}\n'
  try {
    await listening
    const address = gateway.address()
    if (!address || typeof address === "string") throw new Error("Mock Gateway did not bind TCP")
    const baseURL = `http://127.0.0.1:${address.port}/v1`
    const app = Server.Default().app
    const settings = "/workbench/settings/gateway"
    const key = "fixture-persisted-key"
    const candidate = { baseURL, auth: "api-key", key }
    const write = (endpoint: string, method: "POST" | "PUT" | "PATCH", payload: unknown) =>
      app.request(endpoint, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      })
    await writeFile(file, original)
    disposeGatewayClient()

    const tested = await write(`${settings}/test`, "POST", candidate)
    expect(tested.status).toBe(200)
    expect(await tested.json()).toEqual({ modelCount: 1 })
    expect(await readFile(file, "utf8")).toBe(original)
    expect(await readFile(authFile).catch(() => undefined)).toEqual(oldAuth)

    const saved = await write(settings, "PUT", candidate)
    expect(saved.status).toBe(200)
    expect(await saved.json()).toEqual({ configured: true, baseURL, auth: "api-key", hasKey: true })
    const savedSettings = await readFile(file, "utf8")
    expect(savedSettings).toContain("// retain comment")
    expect(savedSettings).not.toContain(key)
    const savedAuth = await readFile(authFile, "utf8")
    expect(JSON.parse(savedAuth).wopal).toEqual({ type: "api", key, metadata: { baseURL } })

    const badCandidate = await write(`${settings}/test`, "POST", {
      auth: "api-key",
      baseURL: baseURL + "/different",
      useSavedKey: true,
    })
    expect(badCandidate.status).toBe(400)
    expect(await badCandidate.text()).not.toContain(key)

    for (const id of ["wopal", "wopal%2F"]) {
      for (const metadata of [{ baseURL }, { baseURL: baseURL + "/different" }, undefined]) {
        const blocked = await write(`/auth/${id}`, "PUT", { type: "api", key: "fixture-blocked-key", metadata })
        expect(blocked.status).toBe(400)
      }
      const deleted = await app.request(`/auth/${id}`, { method: "DELETE" })
      expect(deleted.status).toBe(400)
    }
    const forbiddenConfig = await write("/config-v2", "PATCH", {
      target: "global",
      updates: [{ key: "wopal.gateway", value: { auth: "none", baseURL } }],
    })
    expect(forbiddenConfig.status).toBe(400)
    const forbiddenRefresh = await write("/provider/wopal/refresh", "POST", candidate)
    expect(forbiddenRefresh.status).toBe(400)
    expect(await readFile(file, "utf8")).toBe(savedSettings)
    expect(await readFile(authFile, "utf8")).toBe(savedAuth)

    const refresh = await app.request("/provider/wopal/refresh", { method: "POST" })
    expect(refresh.status).toBe(200)
    expect(await refresh.json()).toMatchObject({ status: "success" })
    expect(requests).toEqual(Array(4).fill(`Bearer ${key}`))
    const connected = await app.request("/provider")
    expect(connected.status).toBe(200)
    const offered = await connected.json()
    expect(offered.all.find((provider: { id: string }) => provider.id === "wopal")).toMatchObject({
      id: "wopal",
      models: {
        fixture: {
          limit: { context: 32000, output: 4000 },
          capabilities: {
            attachment: true,
            reasoning: true,
            temperature: false,
            input: { text: true, image: true, audio: false, video: false, pdf: false },
          },
          variants: Object.fromEntries(efforts.map((level) => [level, { reasoningEffort: level }])),
        },
      },
    })
    expect(JSON.stringify(offered)).not.toContain(key)

    models = []
    const emptyRefresh = await app.request("/provider/wopal/refresh", { method: "POST" })
    expect(await emptyRefresh.json()).toMatchObject({ status: "success" })
    const empty = await (await app.request("/provider")).json()
    expect(empty.all.find((provider: { id: string }) => provider.id === "wopal")).toMatchObject({ models: {} })
    expect(empty.default.wopal).toBeUndefined()

    models = fixtureModels
    const keyless = await write(settings, "PUT", { auth: "none", baseURL })
    expect(keyless.status).toBe(200)
    expect(await keyless.json()).toEqual({ configured: true, baseURL, auth: "none", hasKey: false })
    expect(JSON.parse(await readFile(authFile, "utf8")).wopal).toBeUndefined()
    expect(requests.slice(-2)).toEqual([undefined, undefined])

    await using project = await tmpdir({
      git: true,
      init: async (dir) => {
        const agentsDir = join(dir, ".opencode", "agents")
        await mkdir(agentsDir, { recursive: true })
        await writeFile(
          join(agentsDir, "sampling.md"),
          "---\nmode: primary\ntemperature: 0.5\ntop_p: 0.9\n---\nSampling agent.\n",
        )
      },
    })
    const directory = `?directory=${encodeURIComponent(project.path)}`
    const session = await write(`/session${directory}`, "POST", { title: "Gateway fixture" })
    expect(session.status).toBe(200)
    const { id } = await session.json()
    const prompt = await write(`/session/${id}/message${directory}`, "POST", {
      model: { providerID: "wopal", modelID: "fixture" },
      variant: "max",
      parts: [{ type: "text", text: "Say hello" }],
    })
    expect(prompt.status).toBe(200)
    const reply = await prompt.json()
    expect(reply.parts.find((part: { type: string }) => part.type === "text")).toMatchObject({
      text: "Hello from the Gateway",
    })
    expect(reply.info).toMatchObject({
      providerID: "wopal",
      modelID: "fixture",
      tokens: { total: 12, input: 6, output: 3, reasoning: 1, cache: { read: 2, write: 0 } },
    })
    expect(modelRequests).toHaveLength(1)
    expect(modelRequests[0]).toMatchObject({
      model: "fixture",
      input: [{ role: "user", content: "Say hello" }],
      store: false,
      stream: true,
      reasoning: { effort: "max", summary: "auto" },
      prompt_cache_key: id,
    })
    expect(modelRequests[0]).not.toHaveProperty("compact")

    const inputFile = join(project.path, "fixture.txt")
    const allowedFile = join(project.path, "allowed.txt")
    const deniedFile = join(project.path, "denied.txt")
    await writeFile(inputFile, "Gateway fixture contents")
    const toolSession = await write(`/session${directory}`, "POST", {
      title: "Gateway tools",
      permission: [{ permission: "edit", pattern: "denied.txt", action: "deny" }],
    })
    expect(toolSession.status).toBe(200)
    const { id: toolSessionID } = await toolSession.json()
    const toolEndpoint = `/session/${toolSessionID}/message${directory}`
    const send = (text: string) => write(toolEndpoint, "POST", {
      model: { providerID: "wopal", modelID: "fixture" },
      variant: "default",
      parts: [{ type: "text", text }],
    })
    const persistedTools = async () => {
      const response = await app.request(toolEndpoint)
      expect(response.status).toBe(200)
      const messages: MessageV2.WithParts[] = await response.json()
      return messages.flatMap((message) => message.parts.filter((part) => part.type === "tool"))
    }

    toolBatch = [
      { id: "call_read", name: "Read", args: { filePath: inputFile } },
      { id: "call_write", name: "write", args: { filePath: allowedFile, content: "written once" } },
      { id: "call_unknown", name: "unknown_fixture_tool", args: {} },
    ]
    expect((await send("Run the fixture tools")).status).toBe(200)
    expect(await persistedTools()).toEqual(expect.arrayContaining([
      expect.objectContaining({ callID: "call_read", tool: "read", state: expect.objectContaining({ status: "completed", output: expect.stringContaining("Gateway fixture contents") }) }),
      expect.objectContaining({ callID: "call_write", tool: "write", state: expect.objectContaining({ status: "completed" }) }),
      expect.objectContaining({ callID: "call_unknown", state: expect.objectContaining({ status: "error", error: expect.stringContaining("Unknown or unavailable tool") }) }),
    ]))
    expect(await readFile(allowedFile, "utf8")).toBe("written once")
    expect(modelRequests).toHaveLength(3)
    expect(modelRequests[1]).toMatchObject({ reasoning: { summary: "auto" }, prompt_cache_key: toolSessionID })
    expect(toolSessionID).not.toBe(id)
    expect(modelRequests[1]).not.toHaveProperty("reasoning.effort")
    expect(modelRequests[2]).toMatchObject({
      input: expect.arrayContaining([
        expect.objectContaining({ type: "function_call", call_id: "call_read", name: "read" }),
        ...["call_read", "call_write", "call_unknown"].map((call_id) =>
          expect.objectContaining({ type: "function_call_output", call_id }),
        ),
      ]),
    })

    toolBatch = [{ id: "call_denied", name: "write", args: { filePath: deniedFile, content: "never written" } }]
    expect((await send("Try the denied write")).status).toBe(200)
    expect(await persistedTools()).toContainEqual(expect.objectContaining({
      callID: "call_denied", tool: "write", state: expect.objectContaining({
        status: "error", error: expect.stringMatching(/reject|denied/i),
      }),
    }))
    expect(await Bun.file(deniedFile).exists()).toBe(false)
    await writeFile(allowedFile, "keep this after failure")
    toolBatch = [{ id: "call_unfinished", name: "write", args: { filePath: allowedFile, content: "must not run" } }]
    failToolBatch = true
    expect((await send("Fail before invoking the tool")).status).toBe(200)
    expect(await readFile(allowedFile, "utf8")).toBe("keep this after failure")
    const tools = await persistedTools()
    expect(tools.filter((part) => part.callID === "call_write")).toHaveLength(1)
    expect(tools.find((part) => part.callID === "call_unfinished")?.state.status).not.toBe("completed")

    // Legacy wopal-only catalog without top-level effort is rejected while retaining last valid snapshot
    models = [{ object: "model", id: "fixture", wopal: { context_window: 32000, reasoning: { efforts } } }]
    expect(await (await app.request("/provider/wopal/refresh", { method: "POST" })).json()).toMatchObject({
      status: "stale",
      diagnostic: { code: "invalid_catalog" },
    })
    const retainedAfterLegacy = await (await app.request("/provider")).json()
    expect(retainedAfterLegacy.all.find((provider: { id: string }) => provider.id === "wopal").models.fixture).toMatchObject({
      limit: { context: 32000, output: 4000 },
    })

    // Multi-model catalog verifies top-level modalities, capacities, capabilities gating, and prompt_cache_key
    models = [
      ...fixtureModels,
      {
        object: "model",
        id: "unknown-model",
        owned_by: "wopal",
        effort: { supported_levels: efforts },
      },
      {
        object: "model",
        id: "empty-modalities",
        owned_by: "wopal",
        input_modalities: [],
        effort: { supported_levels: efforts },
        capabilities: { compact: false, temperature: false, top_p: false },
      },
      {
        object: "model",
        id: "extra-modalities",
        owned_by: "wopal",
        input_modalities: ["text", "file", "audio", "video", "pdf", "future-modality"],
        effort: { supported_levels: efforts },
      },
      {
        object: "model",
        id: "temp-enabled",
        owned_by: "wopal",
        context_window: 64000,
        max_output_tokens: 8000,
        input_modalities: ["text"],
        effort: { supported_levels: efforts },
        capabilities: { compact: true, temperature: true, top_p: true },
      },
      {
        object: "model",
        id: "top-p-only",
        owned_by: "wopal",
        context_window: 64000,
        max_output_tokens: 8000,
        input_modalities: ["text"],
        effort: { supported_levels: efforts },
        capabilities: { compact: false, temperature: false, top_p: true },
      },
    ]
    expect(await (await app.request("/provider/wopal/refresh", { method: "POST" })).json()).toMatchObject({
      status: "success",
    })
    const multiCatalog = (await (await app.request("/provider")).json()).all.find(
      (provider: { id: string }) => provider.id === "wopal",
    )
    expect(multiCatalog.models["unknown-model"]).toMatchObject({
      name: "unknown-model",
      limit: { context: 0, output: 0 },
      capabilities: {
        attachment: false,
        temperature: false,
        reasoning: true,
        input: { text: true, image: false, audio: false, video: false, pdf: false },
      },
      variants: Object.fromEntries(efforts.map((level) => [level, { reasoningEffort: level }])),
    })
    expect(multiCatalog.models["empty-modalities"]).toMatchObject({
      capabilities: {
        attachment: false,
        temperature: false,
        input: { text: false, image: false, audio: false, video: false, pdf: false },
      },
    })
    expect(multiCatalog.models["extra-modalities"]).toMatchObject({
      capabilities: {
        attachment: false,
        input: { text: true, image: false, audio: false, video: false, pdf: false },
      },
    })
    expect(multiCatalog.models["temp-enabled"]).toMatchObject({
      limit: { context: 64000, output: 8000 },
      capabilities: {
        attachment: false,
        temperature: true,
        input: { text: true, image: false, audio: false, video: false, pdf: false },
      },
    })

    const imagePrompt = await write(`/session/${id}/message${directory}`, "POST", {
      model: { providerID: "wopal", modelID: "fixture" },
      parts: [
        { type: "file", mime: "image/png", filename: "pixel.png", url: tinyPng },
        { type: "text", text: "Describe image" },
      ],
    })
    expect(imagePrompt.status).toBe(200)
    expect(modelRequests.at(-1)).toMatchObject({
      model: "fixture",
      prompt_cache_key: id,
      input: expect.arrayContaining([
        { role: "user", content: [{ type: "input_image", image_url: tinyPng, detail: "auto" }] },
        { role: "user", content: "Describe image" },
      ]),
    })

    expect(
      (
        await write(toolEndpoint, "POST", {
          model: { providerID: "wopal", modelID: "fixture" },
          agent: "title",
          parts: [{ type: "text", text: "Blocked temperature" }],
        })
      ).status,
    ).toBe(200)
    expect(modelRequests.at(-1)).toMatchObject({
      model: "fixture",
      max_output_tokens: 4000,
      prompt_cache_key: toolSessionID,
    })
    expect(modelRequests.at(-1)).not.toHaveProperty("temperature")

    expect(
      (
        await write(toolEndpoint, "POST", {
          model: { providerID: "wopal", modelID: "temp-enabled" },
          agent: "title",
          parts: [{ type: "text", text: "Allowed temperature" }],
        })
      ).status,
    ).toBe(200)
    expect(modelRequests.at(-1)).toMatchObject({
      model: "temp-enabled",
      temperature: 0.5,
      max_output_tokens: 8000,
      prompt_cache_key: toolSessionID,
    })
    expect(modelRequests.at(-1)).not.toHaveProperty("compact")

    expect(
      (
        await write(toolEndpoint, "POST", {
          model: { providerID: "wopal", modelID: "unknown-model" },
          parts: [{ type: "text", text: "Unknown caps call" }],
        })
      ).status,
    ).toBe(200)
    expect(modelRequests.at(-1)).toMatchObject({
      model: "unknown-model",
      prompt_cache_key: toolSessionID,
    })
    expect(modelRequests.at(-1)).not.toHaveProperty("max_output_tokens")
    expect(modelRequests.at(-1)).not.toHaveProperty("temperature")
    expect(modelRequests.at(-1)).not.toHaveProperty("top_p")

    for (const [modelID, expectTemp, expectTopP] of [
      ["fixture", false, false],
      ["temp-enabled", true, true],
      ["top-p-only", false, true],
      ["unknown-model", false, false],
    ] as const) {
      expect(
        (
          await write(toolEndpoint, "POST", {
            model: { providerID: "wopal", modelID },
            agent: "sampling",
            parts: [{ type: "text", text: `Sampling probe ${modelID}` }],
          })
        ).status,
      ).toBe(200)
      const sampled = modelRequests.at(-1)
      expect(sampled).toMatchObject({ model: modelID, prompt_cache_key: toolSessionID })
      if (expectTemp) expect(sampled).toMatchObject({ temperature: 0.5 })
      else expect(sampled).not.toHaveProperty("temperature")
      if (expectTopP) expect(sampled).toMatchObject({ top_p: 0.9 })
      else expect(sampled).not.toHaveProperty("top_p")
    }

    models = [{ object: "model", id: "fixture", owned_by: "wopal", effort: { supported_levels: efforts } }]
    expect(await (await app.request("/provider/wopal/refresh", { method: "POST" })).json()).toMatchObject({
      status: "success",
    })
    const withoutMetadata = await (await app.request("/provider")).json()
    expect(withoutMetadata.all.find((provider: { id: string }) => provider.id === "wopal").models.fixture).toMatchObject({
      name: "fixture",
      limit: { context: 0, output: 0 },
      capabilities: {
        attachment: false,
        temperature: false,
        reasoning: true,
        input: { text: true, image: false, audio: false, video: false, pdf: false },
      },
      variants: Object.fromEntries(efforts.map((level) => [level, { reasoningEffort: level }])),
    })
    expect((await send("Keep generating without optional metadata")).status).toBe(200)
    expect(modelRequests.at(-1)).toMatchObject({ reasoning: { summary: "auto" }, prompt_cache_key: toolSessionID })
    expect(modelRequests.at(-1)).not.toHaveProperty("reasoning.effort")

    const clear = await app.request(settings, { method: "DELETE" })
    expect(clear.status).toBe(200)
    expect(await clear.json()).toEqual({ configured: false, hasKey: false })
    expect(await readFile(file, "utf8")).not.toContain('"gateway"')
    expect(await readFile(file, "utf8")).toContain("// retain comment")
    const unconfigured = await app.request("/provider/wopal/refresh", { method: "POST" })
    expect(await unconfigured.json()).toMatchObject({ status: "unconfigured" })
  } finally {
    disposeGatewayClient()
    gateway.closeAllConnections()
    await new Promise<void>((resolve, reject) => gateway.close((error) => error ? reject(error) : resolve()))
    if (previous) await writeFile(file, previous)
    else await rm(file, { force: true })
    if (oldAuth) await writeFile(authFile, oldAuth)
    else await rm(authFile, { force: true })
  }
})
