import { describe, expect, test } from "bun:test"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { homedir, tmpdir } from "node:os"
import { isAbsolute, join, relative, sep } from "node:path"
import { spawnSync } from "node:child_process"
import { createRequire } from "node:module"
import { createServer, type Server } from "node:http"
import { once } from "node:events"
import { connect } from "node:net"
import { Context } from "@deepseek-ai/cordis"
import {
  AssistantStreamAccumulator,
  ReasoningEffortId,
  type ContentBlock,
  type GenerateOptions,
} from "@deepseek-ai/dsh-llm"
import { GatewayClient } from "@wopal/wopal-gateway-client"
import { bootDshWeb, mountDshWeb, mountDshTools, verifyDshPtcBinding } from "../src/dsh-web"
import { DSH_CLOSURE_VERSION } from "../src/runtime/closure-version"
import { prepareDshHome } from "../src/runtime/home-guard"
import { createDshRuntimeApi, createPackageDshRuntimeApi, type DshRuntimeApi } from "../src/runtime/loader"
import { inspectDshProfileResources } from "../src/runtime/profile-resources"
import { resolveDshLayout } from "../src/runtime/status"
import { TOOLS_PROFILE_BLOCK } from "../src/runtime/tools-profile"
import { appendBundle, readProfileManifest, withProfileManifestWrite } from "../src/plugins/profile-manifest"
import { prepareDshProfiles } from "./fixture/prepare-dsh-profiles"
import { scopedEnv } from "./fixture/process-env"

/** Read the tool names registered on a mounted container (typed guard, no `any`). */
function readToolNames(ctx: Context): string[] {
  const tools: unknown = ctx.get("tools")
  if (typeof tools !== "object" || tools === null || !("getAll" in tools) || typeof tools.getAll !== "function") {
    throw new Error("mounted container exposes no tools.getAll()")
  }
  return tools.getAll().map((schema: { name: string }) => schema.name)
}

/**
 * The service shapes this suite consumes, keyed by the cordis service name.
 * cordis types ctx.get() as any; declaring the shapes here keeps the contract in
 * one place and lets each read stay assertion-free (same intent as the checked
 * read in readToolNames above).
 */
type MountedServices = {
  tools: {
    getAll(): { name: string; parameters: { properties: Record<string, unknown> } }[]
    execute(exec: unknown): Promise<{ results: { callId: string; result: NativeToolResult }[] }>
  }
  sessions: { list(): unknown[] }
  fs: { sandboxMode?: string }
  shell: { sandboxMode?: string }
  approval: { request(req: unknown): Promise<string> }
  subprocess: OfficialSubprocess
  profileContext: {
    name: string
    dir: string
    packageManager?: { command: string; args: readonly string[]; env: Readonly<Record<string, string>> }
  }
  ptcRuntime: { language?: string; isolation?: string }
  agentPresets: { list(): Promise<{ id: string; broken?: unknown }[]> }
  attachments: {
    saveImage(input: {
      data: Uint8Array
      mediaType: "image/png"
      name?: string
    }): Promise<Extract<ContentBlock, { type: "image" }>["attachment"]>
  }
  sessionController: {
    create(input: { cwd?: string }): Promise<{ sessionId: string }>
    selectModel(input: { sessionId: string; provider: string; model: string }): Promise<unknown>
    prompt(
      input: {
        requestId: string
        sessionId: string
        mode: "queue" | "steer"
        content: readonly {
          type: "image"
          mediaType: "image/png"
          data: string
          name?: string
        }[]
      },
      signal: AbortSignal,
    ): Promise<{ accepted: true }>
    wait(input: { sessionId: string; timeoutMs?: number }, signal: AbortSignal): Promise<unknown>
  }
}

type NativeToolResult = {
  isError: boolean
  content?: { type: string; text?: string }[]
  error?: { info?: { code?: string } }
}

/** The actual RC.3 executor accepts a batch, while the test inspects one result. */
async function executeNativeTool(
  ctx: Context,
  callId: string,
  name: string,
  arguments_: Record<string, unknown>,
  agent: { session: unknown },
): Promise<NativeToolResult> {
  const batch = await service(ctx, "tools")!.execute({
    calls: [{ type: "tool-call", id: callId, name, arguments: JSON.stringify(arguments_) }],
    signal: new AbortController().signal,
    agent: { ...agent, ctx: { fiber: { assertActive: () => {} } } },
  })
  const result = batch.results.find((entry) => entry.callId === callId)?.result
  if (!result) throw new Error(`Native tool result missing: ${callId}`)
  return result
}

/**
 * Read one mounted service by name from the keyed shape map above.
 */
function service<K extends keyof MountedServices>(ctx: Context, name: K): MountedServices[K] | undefined {
  const value: MountedServices[K] | undefined = ctx.get(name)
  return value
}

/**
 * The official subprocess face the mounted tools profile publishes, narrowed
 * to the parts this suite observes. `@deepseek-ai/dsh-subprocess-local` is the
 * real provider behind it; nothing here is mocked.
 */
type OfficialSubprocess = {
  resolveExecutable(command: string, env?: Readonly<Record<string, string>>): Promise<string>
  spawn(spec: {
    argv: readonly string[]
    cwd: string
    stdio: { stdin: "ignore"; stdout: { maxBytes: number }; stderr: { maxBytes: number } }
    graceMs: number
    env?: Record<string, string>
  }): {
    done: Promise<{ exitCode: number | null; signal: string | null }>
    collected: {
      stdout?: { readFrom(offset: number): { text: string } }
      stderr?: { readFrom(offset: number): { text: string } }
    }
  }
}

/** Attach a VirtualWebServer to a raw server and return its base URL. */
async function attachAndListen(webServer: { attach(server: Server): void }) {
  const server = createServer()
  webServer.attach(server)
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  const port = typeof address === "object" && address ? address.port : 0
  return { server, baseUrl: `http://127.0.0.1:${port}` }
}

/**
 * Run the official browser-auth flow against a virtually mounted host: GET the
 * authenticated entry URL (the token exchange), assert the 303 and its
 * mount-prefixed Location, and return the minted signed cookie for follow-up
 * requests. `baseUrl + query` mirrors the Ellamaka listener mounting the
 * VirtualWebServer under /dsh — the mount strips the prefix, so the exchange
 * lands on the webserver's index as `/?token=...`.
 */
async function loginCookie(baseUrl: string, authenticatedPath: string): Promise<string> {
  const entry = new URL(authenticatedPath, "http://dsh.invalid")
  const res = await fetch(baseUrl + entry.search, { redirect: "manual" })
  expect(res.status).toBe(303)
  expect(new URL(res.headers.get("location")!, entry).pathname).toBe("/dsh/")
  const setCookie = res.headers.get("set-cookie")
  expect(setCookie).toBeDefined()
  expect(setCookie).toContain("HttpOnly")
  // Narrow for the type checker: an absent cookie already failed above.
  if (setCookie === null) throw new Error("browser auth did not set a cookie")
  return setCookie.split(";")[0]
}

/**
 * Run a browser script in an isolated VM with fake fetch/WebSocket/EventSource.
 */
function runInIsolatedVm(script: string, calls: { fetch: unknown[]; ws: unknown[]; es: unknown[] }) {
  const sandbox = {
    fetch: (...args: unknown[]) => {
      calls.fetch.push(args)
      return Promise.resolve({ ok: true })
    },
    // Constructible stand-ins: `new` works on a plain function, and these only
    // record the arguments the official adapter passes.
    WebSocket: function (...args: unknown[]) {
      calls.ws.push(args)
    },
    EventSource: function (...args: unknown[]) {
      calls.es.push(args)
    },
    console,
  }
  const vm = require("node:vm")
  vm.runInNewContext(script, sandbox)
  return sandbox
}

/**
 * A per-call session fake carrying the rc.1 session face the sandbox chain
 * reads: `snapshotEvents(fromSeq, toSeqExclusive)` for the sandbox-mode
 * projection (LAST-wins over the seeded `events`), plus `append` and the seq
 * accessors the audit-pair appends rely on. Mirrors the official tool-fs test
 * fake's shape.
 */
function makeSessionFake(id: string, cwd: string, seeded: { type: string; data: Record<string, unknown> }[] = []) {
  const events: { type: string; seq: number; time: number; data: Record<string, unknown> }[] = seeded.map(
    (record, index) => ({ type: record.type, seq: index, time: index, data: record.data ?? {} }),
  )
  return {
    header: { id, cwd },
    get seq() {
      return events.length
    },
    eventAt: (seq: number) => events[seq],
    snapshotEvents: (fromSeq = 0, toSeqExclusive = events.length) => events.slice(fromSeq, toSeqExclusive),
    append: (type: string, data: Record<string, unknown>) => {
      const event = { type, seq: events.length, time: events.length, data }
      events.push(event)
      return event
    },
    events,
  }
}

/**
 * Wrap the real runtime so one profile reports a selected bundle as skipped.
 * Everything except `loadProfile` delegates to the real closure, keeping the
 * test at the container boundary instead of mocking the skip semantics.
 */
function runtimeWithSkippedBundle(
  profileName: "web" | "ellamaka-tools",
  packageName: string,
  reason: string,
): DshRuntimeApi {
  const base = createPackageDshRuntimeApi()
  return {
    ...base,
    appBoot: {
      ...base.appBoot,
      loadProfile: (...args: Parameters<typeof base.appBoot.loadProfile>) => {
        const loaded = base.appBoot.loadProfile(...args)
        if (args[1] !== profileName) return loaded
        return {
          ...loaded,
          layers: loaded.layers.filter((layer) => layer.packageName !== packageName),
          skippedBundles: [
            ...loaded.skippedBundles.filter((bundle) => bundle.packageName !== packageName),
            { packageName, reason },
          ],
        }
      },
    },
  }
}

/**
 * Mount the dsh web engine virtually: the official web profile registers its
 * routes on a VirtualWebServer instead of a second listening socket (final
 * scheme, DESIGN-dsh.md#dependency-closure-and-runtime-ownership). Uses a temp DSH_HOME so the test never touches
 * the user's ~/.dsh.
 */
describe("dsh web engine", () => {
  test("the Web profile lists and executes the Wopal Gateway model through the closure LLM runtime", async () => {
    const wopalHome = mkdtempSync(join(tmpdir(), "dsh-gateway-host-"))
    const layout = resolveDshLayout(wopalHome)
    const home = layout.dshHome
    using _env = scopedEnv({ DSH_HOME: layout.homeDir })
    const efforts = ["none", "minimal", "low", "medium", "high", "xhigh", "max"]
    const tinyPngBytes = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
      "base64",
    )
    const sessionId = (value: string) => value as NonNullable<GenerateOptions["sessionId"]>
    let catalogData: unknown[] = [
      {
        object: "model",
        id: "local-test",
        owned_by: "wopal",
        context_window: 64000,
        max_output_tokens: 8000,
        input_modalities: ["text", "image"],
        effort: { supported_levels: efforts },
        capabilities: { compact: true, temperature: false, top_p: true },
      },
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
        id: "unsupported-only",
        owned_by: "wopal",
        input_modalities: ["audio", "file", "video", "pdf", "future-modality"],
        effort: { supported_levels: efforts },
      },
      {
        object: "model",
        id: "image-only",
        owned_by: "wopal",
        input_modalities: ["image"],
        effort: { supported_levels: efforts },
      },
      {
        object: "model",
        id: "temp-enabled",
        owned_by: "wopal",
        context_window: 128000,
        max_output_tokens: 16000,
        input_modalities: ["text"],
        effort: { supported_levels: efforts },
        capabilities: { compact: true, temperature: true, top_p: true },
      },
    ]
    let request: unknown
    let streamFailure: { type: "response.failed" | "error"; code: string } | undefined
    let rateLimited = false
    let responseUsage: Record<string, unknown> = {
      input_tokens: 10,
      input_tokens_details: { cached_tokens: 3 },
      output_tokens: 5,
      total_tokens: 15,
    }
    const gateway = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(input) {
        if (new URL(input.url).pathname === "/v1/models") {
          return Response.json({
            object: "list",
            data: catalogData,
          })
        }
        request = await input.json()
        if (rateLimited) {
          return Response.json(
            { error: { code: "rate_limit_exceeded" } },
            {
              status: 429,
              headers: { "Retry-After": "2" },
            },
          )
        }
        if (streamFailure) {
          const { type, code } = streamFailure
          const event =
            type === "error"
              ? { type, code, message: "private upstream diagnostic" }
              : { type, response: { error: { code, message: "private upstream diagnostic" } } }
          return new Response(`data: ${JSON.stringify(event)}\n\n`, {
            headers: { "Content-Type": "text/event-stream" },
          })
        }
        const item = {
          type: "message",
          id: "message-test",
          status: "completed",
          role: "assistant",
          content: [{ type: "output_text", text: "DSH Gateway reply", annotations: [] }],
        }
        return new Response(
          `data: ${JSON.stringify({
            type: "response.completed",
            response: {
              status: "completed",
              output: [item],
              usage: responseUsage,
            },
          })}\n\n`,
          { headers: { "Content-Type": "text/event-stream" } },
        )
      },
    })
    using client = new GatewayClient(async () => ({ baseURL: new URL("v1", gateway.url).href, auth: "none" }))
    const ctx = new Context()
    let host: Awaited<ReturnType<typeof mountDshWeb>> | undefined
    try {
      const generation = { wopalHome, closureVersion: DSH_CLOSURE_VERSION }
      expect(await prepareDshHome(generation)).toEqual({ ok: true, homeVersion: DSH_CLOSURE_VERSION, changed: true })
      prepareDshProfiles(home)
      const profiles = ["web", "ellamaka-tools"].map((name) => join(layout.profileDir, name))
      writeFileSync(join(layout.profileDir, "web", "cordis.patch.yml"), "# Existing Web profile patch\n[]\n")
      const files = [
        ...profiles.flatMap((profile) =>
          ["cordis.yml", "package.json", "cordis.patch.yml", "pnpm-workspace.yaml"].map((file) => join(profile, file)),
        ),
        layout.homeStateFile,
        layout.managedMarkerFile,
      ]
      const snapshot = () => ({
        content: files.map((file) => readFileSync(file)),
        entries: [layout.profileDir, ...profiles, layout.stateDir].map((dir) => readdirSync(dir).sort()),
      })

      const baseline = new Context()
      let baselineHost: Awaited<ReturnType<typeof mountDshWeb>> | undefined
      let before: ReturnType<typeof snapshot>
      try {
        baselineHost = await mountDshWeb(baseline, { home, port: 4097, disablePtcRuntime: true })
        expect(baseline.llm.listProviders().some((provider) => provider.id === "wopal")).toBe(false)
        before = snapshot()
      } finally {
        await baselineHost?.dispose()
        await baseline.fiber.dispose()
      }
      const stopped = snapshot()
      expect(await prepareDshHome(generation)).toEqual({ ok: true, homeVersion: DSH_CLOSURE_VERSION, changed: false })
      host = await mountDshWeb(ctx, { home, port: 4097, disablePtcRuntime: true, gateway: client })
      expect(ctx.llm.listProviders().some((provider) => provider.id === "wopal")).toBe(true)
      expect(snapshot()).toEqual(before)
      const advertised = await ctx.llm.listModels("wopal")
      expect(advertised).toContainEqual(
        expect.objectContaining({ id: "local-test", provider: "wopal", inputModalities: ["text", "image"] }),
      )
      expect(advertised.find((item) => item.id === "unknown-model")?.inputModalities).toEqual(["text"])
      expect(advertised.find((item) => item.id === "empty-modalities")?.inputModalities).toEqual([])
      expect(advertised.find((item) => item.id === "extra-modalities")?.inputModalities).toEqual(["text"])
      expect(advertised.find((item) => item.id === "unsupported-only")?.inputModalities).toEqual([])
      expect(advertised.find((item) => item.id === "image-only")?.inputModalities).toEqual(["image"])

      const model = await ctx.llm.resolveModelInfo("wopal", "local-test")
      expect(model).toMatchObject({
        id: "local-test",
        name: "local-test",
        context: { contextWindow: 64000 },
        defaultMaxTokens: 8000,
        inputModalities: ["text", "image"],
      })
      expect(model.reasoning?.efforts.map((level) => level.id)).toEqual(efforts)
      expect(model.reasoning?.defaultEffort).toBeUndefined()
      expect((await ctx.llm.resolveModelInfo("wopal", "empty-modalities")).inputModalities).toEqual([])
      expect((await ctx.llm.resolveModelInfo("wopal", "extra-modalities")).inputModalities).toEqual(["text"])
      expect((await ctx.llm.resolveModelInfo("wopal", "unsupported-only")).inputModalities).toEqual([])
      expect((await ctx.llm.resolveModelInfo("wopal", "image-only")).inputModalities).toEqual(["image"])
      expect((await ctx.llm.resolveModelInfo("wopal", "unknown-model")).inputModalities).toEqual(["text"])

      const prepared = await ctx.llm.prepareCall({ provider: "wopal", model: "local-test" })
      expect(prepared.config.reasoningEffort).toBeUndefined()
      const chunks = await Array.fromAsync(
        prepared.stream({
          ...prepared.config,
          system: "Use Gateway",
          messages: [{ role: "user", content: [{ type: "text", text: "Hello" }] }],
        }),
      )
      const accumulateChunks = (streamChunks: typeof chunks) => {
        const accumulator = new AssistantStreamAccumulator()
        for (const [idx, chunk] of streamChunks.entries()) {
          accumulator.push({ time: idx + 1, chunk })
        }
      }

      accumulateChunks(chunks)
      expect(chunks).toContainEqual({ type: "block-end", index: 0, block: { type: "text", text: "DSH Gateway reply" } })
      expect(chunks).toContainEqual({
        type: "usage",
        usage: { inputTokens: 7, outputTokens: 5, totalTokens: 15, cacheReadTokens: 3 },
      })
      const firstUsageChunk = chunks.find((chunk) => chunk.type === "usage")
      expect(firstUsageChunk?.type).toBe("usage")
      if (firstUsageChunk?.type === "usage") {
        expect("reasoningTokens" in firstUsageChunk.usage).toBe(false)
      }
      expect(request).toMatchObject({
        model: "local-test",
        instructions: "Use Gateway",
        max_output_tokens: 8000,
        reasoning: { summary: "auto" },
        include: ["reasoning.encrypted_content"],
        store: false,
      })
      expect(request).not.toHaveProperty("reasoning.effort")
      expect(request).not.toHaveProperty("prompt_cache_key")
      expect(request).not.toHaveProperty("temperature")
      expect(request).not.toHaveProperty("top_p")
      expect(request).not.toHaveProperty("compact")

      const collect = async (
        reasoningEffort?: string,
        opts: {
          model?: string
          sessionId?: NonNullable<GenerateOptions["sessionId"]>
          temperature?: number
          maxTokens?: number
          content?: GenerateOptions["messages"][number]["content"]
        } = {},
      ) => {
        const call = await ctx.llm.prepareCall({
          provider: "wopal",
          model: opts.model ?? "local-test",
          reasoningEffort: reasoningEffort === undefined ? undefined : ReasoningEffortId(reasoningEffort),
          temperature: opts.temperature,
          maxTokens: opts.maxTokens,
        })
        return Array.fromAsync(
          call.stream({
            ...call.config,
            sessionId: opts.sessionId,
            messages: [{ role: "user", content: opts.content ?? [{ type: "text", text: "Hello" }] }],
          }),
        )
      }

      // prompt_cache_key is sent uniformly when a non-blank sessionId exists, and temperature respects explicit true
      await collect(undefined, { sessionId: sessionId("   "), temperature: 0.4 })
      expect(request).not.toHaveProperty("prompt_cache_key")
      expect(request).not.toHaveProperty("temperature")

      await collect(undefined, { sessionId: sessionId("dsh-ses-a"), temperature: 0.4 })
      expect(request).toMatchObject({ prompt_cache_key: "dsh-ses-a", max_output_tokens: 8000 })
      expect(request).not.toHaveProperty("temperature")
      expect(request).not.toHaveProperty("top_p")

      await collect(undefined, { model: "empty-modalities", sessionId: sessionId("dsh-ses-b") })
      expect(request).toMatchObject({ model: "empty-modalities", prompt_cache_key: "dsh-ses-b" })
      expect(request).not.toHaveProperty("max_output_tokens")

      await collect(undefined, {
        model: "temp-enabled",
        sessionId: sessionId("dsh-ses-c"),
        temperature: 0.4,
        maxTokens: 2048,
      })
      expect(request).toMatchObject({
        model: "temp-enabled",
        prompt_cache_key: "dsh-ses-c",
        temperature: 0.4,
        max_output_tokens: 2048,
      })
      expect(request).not.toHaveProperty("top_p")
      expect(request).not.toHaveProperty("compact")

      const attachments = service(ctx, "attachments")
      expect(attachments).toBeDefined()
      const attachment = await attachments!.saveImage({
        data: tinyPngBytes,
        mediaType: "image/png",
        name: "pixel.png",
      })
      const hasInputImage = (payload: unknown) => {
        if (!payload || typeof payload !== "object" || !("input" in payload) || !Array.isArray(payload.input)) {
          return false
        }
        return payload.input.some(
          (entry) =>
            entry &&
            typeof entry === "object" &&
            Array.isArray(entry.content) &&
            entry.content.some(
              (part: unknown) => part && typeof part === "object" && "type" in part && part.type === "input_image",
            ),
        )
      }
      for (const [modelId, expectedModalities, expectsImage] of [
        ["unknown-model", ["text"], false],
        ["empty-modalities", [], false],
        ["temp-enabled", ["text"], false],
        ["unsupported-only", [], false],
        ["image-only", ["image"], true],
        ["local-test", ["text", "image"], true],
      ] as const) {
        expect((await ctx.llm.resolveModelInfo("wopal", modelId)).inputModalities).toEqual([...expectedModalities])
        request = undefined
        await collect(undefined, {
          model: modelId,
          sessionId: sessionId(`dsh-ses-img-${modelId}`),
          content: [
            { type: "image", attachment },
            { type: "text", text: "See image" },
          ],
        })
        expect(hasInputImage(request)).toBe(expectsImage)
        if (expectsImage) {
          expect(request).toMatchObject({
            model: modelId,
            prompt_cache_key: `dsh-ses-img-${modelId}`,
            input: [
              {
                role: "user",
                content: [
                  {
                    type: "input_image",
                    image_url: expect.stringMatching(new RegExp(`^data:${attachment.mediaType};base64,`)),
                    detail: "auto",
                  },
                  { type: "input_text", text: "See image" },
                ],
              },
            ],
          })
        } else {
          expect(JSON.stringify(request)).not.toContain('"input_image"')
        }
      }

      responseUsage = {
        input_tokens: 11739,
        output_tokens: 326,
        total_tokens: 12065,
        output_tokens_details: { reasoning_tokens: 169 },
      }
      const geminiShapeChunks = await collect()
      accumulateChunks(geminiShapeChunks)
      expect(geminiShapeChunks).toContainEqual({
        type: "usage",
        usage: { inputTokens: 11739, outputTokens: 326, totalTokens: 12065, reasoningTokens: 169 },
      })
      const geminiUsageChunk = geminiShapeChunks.find((chunk) => chunk.type === "usage")
      expect(geminiUsageChunk?.type).toBe("usage")
      if (geminiUsageChunk?.type === "usage") {
        expect("cacheReadTokens" in geminiUsageChunk.usage).toBe(false)
      }
      expect(await collect("max")).toContainEqual(expect.objectContaining({ type: "finish", reason: { kind: "stop" } }))
      expect(request).toMatchObject({ reasoning: { effort: "max", summary: "auto" } })

      // Legacy wopal-only catalog is rejected with invalid_catalog while keeping last valid snapshot
      catalogData = [{ object: "model", id: "local-test", wopal: { context_window: 64000, reasoning: { efforts } } }]
      expect(await client.refresh()).toMatchObject({ status: "stale", error: { code: "invalid_catalog" } })
      expect((await ctx.llm.resolveModelInfo("wopal", "local-test")).context).toEqual({ contextWindow: 64000 })

      // Minimal valid catalog retains unknown capacities/modalities while preserving fixed 7 levels
      catalogData = [{ object: "model", id: "local-test", owned_by: "wopal", effort: { supported_levels: efforts } }]
      expect((await client.refresh()).status).toBe("success")
      const unknownModel = await ctx.llm.resolveModelInfo("wopal", "local-test")
      expect(unknownModel.reasoning?.efforts.map((level) => level.id)).toEqual(efforts)
      expect(unknownModel.reasoning?.defaultEffort).toBeUndefined()
      expect(unknownModel.inputModalities).toEqual(["text"])
      expect(unknownModel.context).toBeUndefined()
      expect(unknownModel.defaultMaxTokens).toBeUndefined()
      expect(await collect()).toContainEqual(expect.objectContaining({ type: "finish", reason: { kind: "stop" } }))
      expect(request).not.toHaveProperty("reasoning.effort")

      for (const type of ["response.failed", "error"] as const) {
        for (const [code, expected, status] of [
          ["authentication_error", "AUTH", 401],
          ["rate_limit_exceeded", "RATE_LIMIT", 429],
          ["context_length_exceeded", "CONTEXT_WINDOW_EXCEEDED", 413],
          ["unknown_upstream_failure", "SERVER", 502],
        ] as const) {
          streamFailure = { type, code }
          expect(await collect()).toMatchObject([
            { type: "finish", reason: { kind: "error", failure: { code: expected, status } } },
          ])
        }
      }
      rateLimited = true
      expect(await collect()).toMatchObject([
        {
          type: "finish",
          reason: {
            kind: "error",
            failure: {
              code: "RATE_LIMIT",
              status: 429,
              providerRetryAfterMs: 2_000,
            },
          },
        },
      ])
      expect(snapshot()).toEqual(before)
      await host.dispose()
      host = undefined
      expect(snapshot()).toEqual(stopped)
      expect(existsSync(layout.backupsDir)).toBe(false)
      expect(existsSync(layout.closuresDir)).toBe(false)
    } finally {
      await host?.dispose()
      await ctx.fiber.dispose()
      await gateway.stop(true)
      rmSync(wopalHome, { recursive: true, force: true })
    }
  }, 30_000)

  test("Wopal Gateway model session prompt admission enforces input_modalities for images", async () => {
    const wopalHome = mkdtempSync(join(tmpdir(), "dsh-gateway-admission-"))
    const sessionCwd = mkdtempSync(join(tmpdir(), "dsh-session-admission-"))
    const layout = resolveDshLayout(wopalHome)
    const home = layout.dshHome
    using _env = scopedEnv({ DSH_HOME: layout.homeDir })
    const efforts = ["none", "minimal", "low", "medium", "high", "xhigh", "max"]
    const tinyPngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII="
    const catalogData = [
      { object: "model", id: "unknown-model", owned_by: "wopal", effort: { supported_levels: efforts } },
      {
        object: "model",
        id: "empty-modalities",
        owned_by: "wopal",
        input_modalities: [],
        effort: { supported_levels: efforts },
      },
      {
        object: "model",
        id: "text-only",
        owned_by: "wopal",
        input_modalities: ["text"],
        effort: { supported_levels: efforts },
      },
      {
        object: "model",
        id: "unsupported-only",
        owned_by: "wopal",
        input_modalities: ["audio", "file", "video", "pdf"],
        effort: { supported_levels: efforts },
      },
      {
        object: "model",
        id: "image-only",
        owned_by: "wopal",
        input_modalities: ["image"],
        effort: { supported_levels: efforts },
      },
      {
        object: "model",
        id: "text-image",
        owned_by: "wopal",
        input_modalities: ["text", "image"],
        effort: { supported_levels: efforts },
      },
    ]
    let request: unknown
    const gateway = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(input) {
        if (new URL(input.url).pathname === "/v1/models") {
          return Response.json({ object: "list", data: catalogData })
        }
        request = await input.json()
        return new Response(
          `data: ${JSON.stringify({
            type: "response.completed",
            response: {
              status: "completed",
              output: [
                {
                  type: "message",
                  id: "message-admission",
                  status: "completed",
                  role: "assistant",
                  content: [{ type: "output_text", text: "Admitted", annotations: [] }],
                },
              ],
              usage: { input_tokens: 4, output_tokens: 2, total_tokens: 6 },
            },
          })}\n\n`,
          { headers: { "Content-Type": "text/event-stream" } },
        )
      },
    })
    using client = new GatewayClient(async () => ({ baseURL: new URL("v1", gateway.url).href, auth: "none" }))
    const ctx = new Context()
    let host: Awaited<ReturnType<typeof mountDshWeb>> | undefined
    try {
      await prepareDshHome({ wopalHome, closureVersion: DSH_CLOSURE_VERSION })
      prepareDshProfiles(home)
      host = await mountDshWeb(ctx, { home, port: 4097, disablePtcRuntime: true, gateway: client })
      const sessions = service(ctx, "sessionController")
      expect(sessions).toBeDefined()
      for (const [modelId, expectedModalities, expectsImage] of [
        ["unknown-model", ["text"], false],
        ["empty-modalities", [], false],
        ["text-only", ["text"], false],
        ["unsupported-only", [], false],
        ["image-only", ["image"], true],
        ["text-image", ["text", "image"], true],
      ] as const) {
        expect((await ctx.llm.resolveModelInfo("wopal", modelId)).inputModalities).toEqual([...expectedModalities])
        const { sessionId: sid } = await sessions!.create({ cwd: sessionCwd })
        await sessions!.selectModel({ sessionId: sid, provider: "wopal", model: modelId })
        const submitImage = () =>
          sessions!.prompt(
            {
              requestId: `req-${modelId}`,
              sessionId: sid,
              mode: "queue",
              content: [{ type: "image", mediaType: "image/png", data: tinyPngBase64, name: "pixel.png" }],
            },
            new AbortController().signal,
          )
        if (expectsImage) {
          request = undefined
          expect(await submitImage()).toEqual({ accepted: true })
          await sessions!.wait({ sessionId: sid, timeoutMs: 5_000 }, new AbortController().signal)
          expect(JSON.stringify(request)).toContain('"input_image"')
        } else {
          await expect(submitImage()).rejects.toMatchObject({
            code: "session/attachment-invalid",
            details: { reason: "MODEL_DOES_NOT_SUPPORT_IMAGES" },
          })
        }
      }
    } finally {
      await host?.dispose()
      await ctx.fiber.dispose()
      await gateway.stop(true)
      rmSync(sessionCwd, { recursive: true, force: true })
      rmSync(wopalHome, { recursive: true, force: true })
    }
  }, 30_000)

  test("an unavailable saved default preset does not prevent the DSH Web shell from starting", async () => {
    const home = mkdtempSync(join(tmpdir(), "dsh-host-stale-preset-"))
    prepareDshProfiles(home)
    writeFileSync(
      join(home, "home", "profiles", "web", "cordis.patch.yml"),
      "- id: agent-preset-registry\n  config:\n    default: standard\n    selectedDefault: wopal\n",
    )
    const ctx = new Context()
    const host = await mountDshWeb(ctx, { home, port: 4097, disablePtcRuntime: true })
    try {
      expect(ctx.agentPresets.defaultId).toBe("wopal")
      expect((await ctx.agentPresets.list()).map((preset) => preset.id)).toContain("standard")
      await expect(ctx.agentPresets.acquireScope("wopal")).rejects.toThrow("Unknown agent preset: wopal")

      const { server, baseUrl } = await attachAndListen(host.webServer)
      try {
        const cookie = await loginCookie(baseUrl, host.authenticatedPath)
        const response = await fetch(`${baseUrl}/`, { headers: { cookie } })
        expect(response.status).toBe(200)
        expect(await response.text()).toContain("__DSH_BOOT__")
      } finally {
        server.close()
      }
    } finally {
      await host.dispose()
      await ctx.fiber.dispose()
    }
  }, 30_000)

  test("mountDshWeb activates the web profile without creating a listening socket", async () => {
    const home = mkdtempSync(join(tmpdir(), "dsh-host-"))
    const ctx = new Context()
    prepareDshProfiles(home)
    const host = await mountDshWeb(ctx, {
      home,
      port: 4097,
      disablePtcRuntime: true,
      ellamakaCommand: [process.execPath],
    })

    try {
      // The virtual host reports the Ellamaka public address and mount path.
      expect(host.mountPath).toBe("/dsh")
      expect(host.webServer.host).toBe("127.0.0.1")
      expect(host.webServer.port).toBe(4097)

      // The official web profile registered its routes on the VirtualWebServer.
      const { server, baseUrl } = await attachAndListen(host.webServer)
      try {
        // rc.1 browser-auth: a tokenless index request is 401; the launch-token
        // entry URL exchanges the token for a signed cookie (official flow).
        const unauth = await fetch(baseUrl + "/", { redirect: "manual" })
        expect(unauth.status).toBe(401)

        // The handle exposes the authenticated iframe entry path with a token.
        const entry = new URL(host.authenticatedPath, "http://dsh.invalid")
        expect(entry.pathname).toBe("/dsh/")
        expect(entry.searchParams.get("token")).toBeTruthy()

        const cookie = await loginCookie(baseUrl, host.authenticatedPath)

        // The minted cookie serves the index; static asset URLs carry /dsh and
        // the manifest link stays dropped.
        const root = await fetch(baseUrl + "/", { headers: { cookie } })
        expect(root.status).toBe(200)
        const html = await root.text()
        expect(html).toContain("__DSH_BOOT__")
        expect(html).toContain("/dsh/assets/")
        expect(html).toContain("/dsh/favicon.svg")
        expect(html).not.toContain("manifest.webmanifest")

        // The /api RPC channel routes through the virtual server once the
        // cookie rides along (the official Host/Origin fence + browserAuth).
        // rc.1 ships no host.describe (ApiProxy removed); the exact Fetch route
        // /api/session.export answers 400 on a missing sessionId — any server
        // answer other than 401/403/404 proves the authenticated path reaches
        // the route owner.
        const rpc = await fetch(baseUrl + "/api/session.export", { headers: { cookie } })
        expect(rpc.status).toBe(400)
      } finally {
        server.close()
      }

      // The SHIPPED agent-preset root is assembled, so the default `standard`
      // preset is discoverable.
      const presets = await ctx.agentPresets.list()
      expect(presets.map((p) => p.id)).toContain("standard")

      // Model input assembly must work through the official Web profile.
      // The DSH dev-context section reads webServer.getOrigin() while
      // composing the prompt; route-only HTTP tests cannot catch that seam.
      const presetScope = await ctx.agentPresets.acquireScope("standard")
      try {
        const assembled = await ctx.systemPrompt.assemble({ scope: presetScope.key })
        expect(assembled.tools.map((tool) => tool.name)).toContain("read")
        expect(assembled.tools.map((tool) => tool.name)).not.toContain("run_code")
      } finally {
        await presetScope[Symbol.asyncDispose]()
      }

      // 0.3.0-rc.1 replaces desktopProfiles/desktopPnpm with profileContext.packageManager
      // (bundled pnpm@11.28.5 + managed/Electron Node).
      const profileContext = service(ctx, "profileContext")
      expect(profileContext).toBeDefined()
      expect(profileContext!.name).toBe("web")
      expect(profileContext!.dir).toBe(join(home, "home", "profiles", "web"))
      expect(profileContext!.packageManager).toBeDefined()
      expect(typeof profileContext!.packageManager!.command).toBe("string")
      expect(profileContext!.packageManager!.args.length).toBeGreaterThan(0)

      // The market's post-install acknowledgement is served by the container
      // that owns the composition. With the web container in its own child
      // process the host cannot answer this bridge, so the mount binds it
      // itself — an unbound bridge would answer "watcher is unavailable" and
      // push the market onto its own temporary loader tree.
      const activation = await host.pluginActivation!.activate()
      expect(activation).toEqual({ ok: true })
    } finally {
      await host.dispose()
      await ctx.fiber.dispose()
    }
  }, 30_000)

  test("unprepared CLI Web fails closed rather than falling back to system Node or a Bun PTC child", async () => {
    if (!process.versions.bun) return

    const home = mkdtempSync(join(tmpdir(), "dsh-host-ptc-"))
    const req = createRequire(import.meta.url)
    const anchor = req.resolve("@deepseek-ai/dsh/package.json")
    const runtime = createDshRuntimeApi(anchor)
    const ctx = new runtime.cordis.Context()
    prepareDshProfiles(home)
    try {
      await expect(mountDshWeb(ctx, { home, port: 0, installAnchor: anchor, runtime })).rejects.toThrow(
        "DSH PTC readiness failed",
      )
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  test("PTC readiness rejects a successful binding when the worker is not sandbox-enforced", async () => {
    const runtime = {
      resolve: (request: unknown) => request,
      run: async () => ({ value: { ok: true, nonce: 7 } }),
    }
    const ctx = new Context()
    ctx.provide("ptcRuntime", runtime)
    try {
      await expect(verifyDshPtcBinding(ctx)).rejects.toThrow(/sandbox enforcement/)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  test("PTC readiness must actively cancel an admitted worker before publishing ready", async () => {
    let runs = 0
    let aborted = false
    const sandbox = { mode: "workspace-write", enforcement: "full", denied: false }
    const runtime = {
      resolve: (request: unknown) => request,
      run: async (request: {
        bindings: { functions: Record<string, (args: unknown) => Promise<unknown>> }[]
        signal?: AbortSignal
      }) => {
        runs++
        if (runs === 1) return { value: { ok: true, nonce: 7 }, sandbox }
        const ready = Object.values(request.bindings[0].functions)[0]
        if (!ready || !request.signal) throw new Error("cancellation readiness probe missing a binding or signal")
        await ready({ kind: "ellamaka-readiness", nonce: 7 })
        return await new Promise<{ error: { kind: "abort"; message: string }; sandbox: typeof sandbox }>((resolve) => {
          const onAbort = () => {
            aborted = true
            resolve({ error: { kind: "abort", message: "cancelled" }, sandbox })
          }
          if (request.signal!.aborted) onAbort()
          else request.signal!.addEventListener("abort", onAbort, { once: true })
        })
      },
    }
    const ctx = new Context()
    ctx.provide("ptcRuntime", runtime)
    try {
      await verifyDshPtcBinding(ctx)
      expect(runs).toBe(2)
      expect(aborted).toBe(true)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  test("PTC readiness adapts probe syntax to scoped-repl vs function-body programFormat", async () => {
    const sandbox = { mode: "workspace-write", enforcement: "full", denied: false }
    for (const [programFormat, expectReturn] of [
      ["scoped-repl", false],
      ["repl", false],
      ["script", false],
      ["function-body", true],
    ] as const) {
      const programs: string[] = []
      const runtime = {
        programFormat,
        resolve: (request: { program: string }) => {
          programs.push(request.program)
          return request
        },
        run: async (request: {
          bindings: { functions: Record<string, (args: unknown) => Promise<unknown>> }[]
          signal?: AbortSignal
        }) => {
          if (programs.length === 1) return { value: { ok: true, nonce: 7 }, sandbox }
          const ready = Object.values(request.bindings[0].functions)[0]
          await ready({ kind: "ellamaka-readiness", nonce: 7 })
          return await new Promise<{ error: { kind: "abort"; message: string }; sandbox: typeof sandbox }>(
            (resolve) => {
              const onAbort = () => resolve({ error: { kind: "abort", message: "cancelled" }, sandbox })
              if (request.signal!.aborted) onAbort()
              else request.signal!.addEventListener("abort", onAbort, { once: true })
            },
          )
        },
      }
      const ctx = new Context()
      ctx.provide("ptcRuntime", runtime)
      try {
        await verifyDshPtcBinding(ctx)
        expect(programs[0].startsWith("return ")).toBe(expectReturn)
        expect(programs[1].startsWith("return ")).toBe(false)
      } finally {
        await ctx.fiber.dispose()
      }
    }
  })

  test("a skipped extension bundle keeps web ready and emits a WARN diagnostic", async () => {
    const home = mkdtempSync(join(tmpdir(), "dsh-host-bundle-skip-"))
    const logDir = join(home, "logs")
    prepareDshProfiles(home)

    const profileDir = join(home, "home", "profiles", "web")
    const manifestPath = join(profileDir, "package.json")
    const patchPath = join(profileDir, "cordis.patch.yml")
    await withProfileManifestWrite(profileDir, (manifest) => appendBundle(manifest, "@example/incompatible-bundle"))
    expect(readProfileManifest(profileDir).bundles).toContain("@example/incompatible-bundle")
    const manifestBefore = readFileSync(manifestPath, "utf8")
    const patchBefore = readFileSync(patchPath, "utf8")

    const host = await bootDshWeb({
      home,
      port: 0,
      logDir,
      disablePtcRuntime: true,
      ellamakaCommand: [process.execPath],
    })
    try {
      expect(host.ctx.get("configEditor", false)).toBeDefined()
      expect(readFileSync(manifestPath, "utf8")).toBe(manifestBefore)
      expect(readFileSync(patchPath, "utf8")).toBe(patchBefore)

      const content = readFileSync(join(logDir, "dsh-plugins-web.log"), "utf8")
      expect(content).toContain("[WARN]")
      expect(content).toContain("@example/incompatible-bundle")
      expect(content).toContain("reason")
    } finally {
      await host.dispose()
    }
  }, 30_000)

  test("a skipped core bundle rejects web startup with its official reason", async () => {
    const home = mkdtempSync(join(tmpdir(), "dsh-host-core-skip-web-"))
    prepareDshProfiles(home)
    const ctx = new Context()
    const runtime = runtimeWithSkippedBundle("web", "@deepseek-ai/dsh-web-app", "test-incompatible")

    let error: unknown
    try {
      await mountDshWeb(ctx, { home, port: 0, runtime, disablePtcRuntime: true })
    } catch (caught) {
      error = caught
    }
    try {
      expect(error).toBeInstanceOf(Error)
      const message = error instanceof Error ? error.message : String(error)
      expect(message).toMatch(/DSH core bundles could not load/)
      expect(message).toContain("@deepseek-ai/dsh-web-app")
      expect(message).toContain("test-incompatible")
    } finally {
      await ctx.fiber.dispose()
    }
  }, 30_000)

  test("standalone tools stays usable when the unrelated base bundle is unavailable", async () => {
    const home = mkdtempSync(join(tmpdir(), "dsh-host-base-free-tools-"))
    prepareDshProfiles(home)
    const ctx = new Context()
    const runtime = runtimeWithSkippedBundle("ellamaka-tools", "@deepseek-ai/dsh-base", "test-incompatible")
    const host = await mountDshTools(ctx, { home, port: 0, runtime })
    try {
      expect(readToolNames(ctx)).toContain("bash")
      expect(ctx.get("sessions", false)).toBeUndefined()
    } finally {
      await host.dispose()
      await ctx.fiber.dispose()
    }
  }, 30_000)

  test("PTC binding failure rejects activation and cleans the candidate loader tree", async () => {
    const home = mkdtempSync(join(tmpdir(), "dsh-host-ptc-fail-"))
    prepareDshProfiles(home)
    writeFileSync(join(home, "home", "profiles", "web", "cordis.patch.yml"), "- { id: ptc-runtime, disabled: true }\n")
    const ctx = new Context()

    await expect(mountDshWeb(ctx, { home, port: 0 })).rejects.toThrow(/PTC runtime unavailable/)
    expect(ctx.get("webServer", false)).toBeUndefined()
    expect(ctx.get("loader", false)).toBeUndefined()
    await ctx.fiber.dispose()
  }, 30_000)

  test("mountDshWeb with an explicit installAnchor discovers presets from that closure", async () => {
    // Packaged-CLI scheme: the anchor lives in the materialised closure under
    // the dsh home, not in the module graph (DESIGN-dsh.md#dependency-closure-and-runtime-ownership). The preset
    // roster itself is bundled inside @deepseek-ai/dsh-agent-presets (rc.1);
    // this test pins that the mounted roster resolves from the mount's own
    // closure and carries the shipped `standard` preset.
    const home = mkdtempSync(join(tmpdir(), "dsh-host-anchor-"))
    const req = createRequire(import.meta.url)
    const anchor = req.resolve("@deepseek-ai/dsh/package.json")
    const ctx = new Context()
    prepareDshProfiles(home)
    const host = await mountDshWeb(ctx, { home, port: 4097, installAnchor: anchor, disablePtcRuntime: true })

    try {
      const presets = await ctx.agentPresets.list()
      const standard = presets.find((p) => p.id === "standard")
      expect(standard).toBeDefined()
      // rc.2 publishes declarations through the selected closure's registry.
      expect(standard!.broken).toBeUndefined()
      const lease = await ctx.agentPresets.acquireScope("standard")
      await lease[Symbol.asyncDispose]()
    } finally {
      await host.dispose()
      await ctx.fiber.dispose()
    }
  }, 30_000)

  test("bootDshWeb owns a fresh context and disposes it", async () => {
    const home = mkdtempSync(join(tmpdir(), "dsh-host-"))
    prepareDshProfiles(home)
    const host = await bootDshWeb({ home, port: 4097, disablePtcRuntime: true })

    try {
      expect(host.mountPath).toBe("/dsh")
      const { server, baseUrl } = await attachAndListen(host.webServer)
      try {
        const cookie = await loginCookie(baseUrl, host.authenticatedPath)
        const root = await fetch(baseUrl + "/", { headers: { cookie } })
        expect(root.status).toBe(200)
      } finally {
        server.close()
      }
    } finally {
      await host.dispose()
    }
  }, 30_000)

  test("mountDshWeb injects the iframe adapter as a real <script> node that executes", async () => {
    const home = mkdtempSync(join(tmpdir(), "dsh-host-"))
    const ctx = new Context()
    prepareDshProfiles(home)
    const host = await mountDshWeb(ctx, { home, port: 4097, disablePtcRuntime: true })

    try {
      const { server, baseUrl } = await attachAndListen(host.webServer)
      try {
        // The rendered index must carry the adapter inside a <script> node, not
        // as a bare text splice (a bare splice would not execute in a browser).
        const cookie = await loginCookie(baseUrl, host.authenticatedPath)
        const root = await fetch(baseUrl + "/", { headers: { cookie } })
        const html = await root.text()
        const adapterMatch = html.match(/<script>\(\(\) => \{\n  const prefix = "\/dsh"[\s\S]*?<\/script>/)
        expect(adapterMatch).not.toBeNull()
        const adapterBody = adapterMatch![0].replace(/^<script>/, "").replace(/<\/script>$/, "")
        expect(adapterBody).toContain('const prefix = "/dsh"')
        expect(adapterBody).toContain("globalThis.fetch")

        // Extract the adapter body and run it in an isolated VM with fake
        // fetch/WebSocket/EventSource, then drive the wrapped calls to prove
        // the injected script actually adapts same-origin URLs to /dsh.
        const calls = { fetch: [], ws: [], es: [] }
        runInIsolatedVm(
          adapterBody + `;fetch("/api/x"); new WebSocket("/api/events.mux"); new EventSource("/plugins/events");`,
          calls,
        )
        expect(calls.fetch[0][0]).toBe("/dsh/api/x")
        expect(calls.ws[0][0]).toBe("/dsh/api/events.mux")
        expect(calls.es[0][0]).toBe("/dsh/plugins/events")
      } finally {
        server.close()
      }
    } finally {
      await host.dispose()
      await ctx.fiber.dispose()
    }
  }, 30_000)

  test("mountDshWeb dispose closes upgrade sockets dispatched through the virtual webserver", async () => {
    const home = mkdtempSync(join(tmpdir(), "dsh-host-"))
    const ctx = new Context()
    prepareDshProfiles(home)
    const host = await mountDshWeb(ctx, { home, port: 4097, disablePtcRuntime: true })

    const { server } = await attachAndListen(host.webServer)
    const address = server.address()
    const port = typeof address === "object" && address !== null ? address.port : 0
    let socketClosed = false
    try {
      // rc.1 upgrade surface: the official mux lives at /api/remote.mux behind
      // browserAuth, so this test mounts its own upgrade route on the virtual
      // webserver — the invariant under test is "any socket dispatched through
      // the VirtualWebServer is closed on host dispose", not the official
      // route's protocol.
      host.webServer.registerUpgrade({
        path: "/test/events.mux",
        auth: "anonymous",
        handler: (req, socket) => {
          socket.once("close", () => {
            socketClosed = true
          })
        },
      })
      const socket = connect(port, "127.0.0.1")
      socket.once("close", () => {
        socketClosed = true
      })
      socket.write(
        "GET /test/events.mux HTTP/1.1\r\n" +
          "Host: 127.0.0.1\r\n" +
          "Connection: Upgrade\r\n" +
          "Upgrade: websocket\r\n" +
          "\r\n",
      )
      await once(socket, "connect")
      // Give the upgrade dispatch a tick to register the socket.
      await new Promise((r) => setTimeout(r, 20))
      expect(socketClosed).toBe(false)

      // Host dispose must close the upgraded socket (D-12 / DESIGN §2.1 item 10).
      // The VirtualWebServer is disposed FIRST in the handle's dispose chain,
      // so the socket close — the invariant under test — lands while the
      // loader teardown is still settling; await the close first, then the
      // full dispose.
      const disposePromise = host.dispose()
      await once(socket, "close")
      expect(socketClosed).toBe(true)
      await disposePromise
    } finally {
      server.close()
      await ctx.fiber.dispose()
    }
  }, 30_000)

  test("mountDshWeb writes dsh plugin logs to the per-profile log file", async () => {
    const home = mkdtempSync(join(tmpdir(), "dsh-host-"))
    const logDir = join(home, "logs")
    const logFile = join(logDir, "dsh-plugins-web.log")
    const ctx = new Context()
    let logLevel: "DEBUG" | "INFO" | "WARN" | "ERROR" = "WARN"
    prepareDshProfiles(home)
    const host = await mountDshWeb(ctx, {
      home,
      port: 4097,
      logDir,
      getLogLevel: () => logLevel,
      disablePtcRuntime: true,
    })

    try {
      // The dsh engine boots a webServer service; its startup logs should
      // land in the dedicated file via the registered Exporter.
      const { server, baseUrl } = await attachAndListen(host.webServer)
      try {
        const cookie = await loginCookie(baseUrl, host.authenticatedPath)
        const root = await fetch(baseUrl + "/", { headers: { cookie } })
        expect(root.status).toBe(200)
      } finally {
        server.close()
      }
      // Plugin logs are intentionally conservative by default. An engine may
      // emit high-rate INFO/DEBUG telemetry, so only warnings and errors land
      // in the dedicated file until the host explicitly raises its log level.
      ctx.logger("dsh-web-test").info("default-info probe")
      ctx.logger("dsh-web-test").warn("default-warn probe")
      // The Desktop debug toggle updates the same live threshold. It must
      // enable DSH diagnostics without a sidecar restart.
      logLevel = "DEBUG"
      ctx.logger("dsh-web-test").info("debug-enabled-info probe")
      // Give the async Exporter a tick to flush.
      await new Promise((r) => setTimeout(r, 200))
      const content = readFileSync(logFile, "utf-8")
      expect(content).not.toContain("default-info probe")
      expect(content).toContain("default-warn probe")
      expect(content).toContain("debug-enabled-info probe")
    } finally {
      await host.dispose()
      await ctx.fiber.dispose()
    }
  }, 30_000)

  test("mounts each profile into its own plugin log file with no cross-contamination", async () => {
    const home = mkdtempSync(join(tmpdir(), "dsh-host-split-"))
    const logDir = join(home, "logs")
    const webCtx = new Context()
    const toolsCtx = new Context()
    prepareDshProfiles(home)
    const webHost = await mountDshWeb(webCtx, {
      home,
      port: 4098,
      logDir,
      disablePtcRuntime: true,
    })

    try {
      prepareDshProfiles(home)
      const toolsHost = await mountDshTools(toolsCtx, { home, port: 0, logDir })
      try {
        webCtx.logger("web-probe").warn("web-only-probe")
        toolsCtx.logger("tools-probe").warn("tools-only-probe")
        // Give the async Exporter a tick to flush.
        await new Promise((r) => setTimeout(r, 200))
        const webLog = readFileSync(join(logDir, "dsh-plugins-web.log"), "utf-8")
        const toolsLog = readFileSync(join(logDir, "dsh-plugins-ellamaka-tools.log"), "utf-8")
        expect(webLog).toContain("web-only-probe")
        expect(webLog).not.toContain("tools-only-probe")
        expect(toolsLog).toContain("tools-only-probe")
        expect(toolsLog).not.toContain("web-only-probe")
      } finally {
        await toolsHost.dispose()
        await toolsCtx.fiber.dispose()
      }
    } finally {
      await webHost.dispose()
      await webCtx.fiber.dispose()
    }
  }, 30_000)
})

/**
 * Whether the OS sandbox backend is usable on this host. On macOS the
 * `workspace-write` mode runs bash under native `sandbox-exec`; in
 * unprivileged (nested-sandbox) environments `sandbox_apply` is denied with
 * `Operation not permitted` (exit 71), so the strict confinement assertions
 * cannot run there. A lightweight probe decides: exit 0 -> usable, anything
 * else -> the test must skip instead of misreporting an environment denial
 * as a product failure. Non-darwin hosts assume a usable backend (the probe
 * command is macOS-specific; Linux/Windows hosts run their own guards).
 */
function isOsSandboxAvailable(): boolean {
  if (process.platform !== "darwin") return true
  try {
    const res = spawnSync("sandbox-exec", ["-p", "(version 1)(allow default)", "true"])
    return res.status === 0
  } catch {
    return false
  }
}

/** Probed once per test process; `sandbox-exec` availability never flips mid-run. */
const osSandboxAvailable = isOsSandboxAvailable()

/**
 * Whether the TEST HARNESS itself may write into the probe directory.
 * `danger-full-access` runs bash unconfined, so the bash child inherits the
 * harness's filesystem posture: on hosts where the harness is itself
 * sandboxed (nested CI sandbox denies external writes with EPERM — the same
 * denial the child then reports), the unconfined external-write probe cannot
 * be exercised. The probe file is removed immediately.
 */
function testDirectoryWritable(directory: string): boolean {
  const probe = join(directory, `.dsh-web-writable-probe-${process.pid}-${crypto.randomUUID()}`)
  let created = false
  try {
    writeFileSync(probe, "probe")
    created = true
    return true
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !("code" in error) ||
      typeof error.code !== "string" ||
      !["EACCES", "EPERM", "EROFS"].includes(error.code)
    )
      throw error
    return false
  } finally {
    if (created) rmSync(probe)
  }
}

/**
 * Whether a path lies inside one of dsh's `workspace-write` writable roots.
 * Mirrors `writableRoots()` in `@deepseek-ai/dsh-sandbox`: the workspace root,
 * host `/tmp`, and `os.tmpdir()`, all canonicalized (on darwin `/tmp` IS
 * `/private/tmp`). The workspace root here is a `tmpdir()` child, so the
 * platform temp root covers it.
 */
function isInsideWorkspaceWriteRoot(path: string): boolean {
  const canonical = realpathSync.native(path)
  return ["/tmp", tmpdir()].some((root) => {
    const rel = relative(realpathSync.native(root), canonical)
    return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
  })
}

function sandboxDenialFixture() {
  // CI can put HOME below /tmp, which is intentionally writable in the sandbox.
  const parent = ["/var/tmp", homedir()].find(
    (directory) => existsSync(directory) && !isInsideWorkspaceWriteRoot(directory) && testDirectoryWritable(directory),
  )
  if (!parent) throw new Error("sandbox test requires a host-writable directory outside sandbox writable roots")
  const directory = mkdtempSync(join(parent, "dsh-tools-denied-"))
  return {
    target: join(directory, "must-not-exist.txt"),
    [Symbol.dispose]: () => rmSync(directory, { recursive: true, force: true }),
  }
}

/**
 * The tool-container profile: a dedicated dsh profile for ellamaka's direct
 * tool adoption. It initializes a user-editable profile entry whose patch
 * layer disables the agent-loop-only plugins, so tools execute with a
 * lightweight per-call context without live dsh sessions.
 */
describe("dsh tools profile", () => {
  test("mountDshTools resets a stale cordis.yml root anchor before mounting", async () => {
    const home = mkdtempSync(join(tmpdir(), "dsh-tools-root-reset-"))
    const ctx = new Context()
    prepareDshProfiles(home)

    const profileDir = join(home, "home", "profiles", "ellamaka-tools")
    const rootConfig = join(profileDir, "cordis.yml")
    // Simulate a previous run's loader write-back: a composed tree left behind.
    writeFileSync(rootConfig, "- { id: stale-plugin, name: '@example/composed-from-last-run' }\n")

    const host = await mountDshTools(ctx, { home, port: 0 })
    try {
      // The mount read the synthetic anchor, not the stale tree — a stale row
      // would fail the tools container's fail-closed activation audit — and
      // the anchor itself is the empty array the loader expects.
      expect(readFileSync(rootConfig, "utf8")).toBe("[]\n")
      // The mount itself is the proof: a stale composed row would fail the
      // tools container's fail-closed activation audit.
      expect(ctx.get("tools", false)).toBeDefined()
    } finally {
      await host.dispose()
      await ctx.fiber.dispose()
    }
  }, 60_000)

  test("mountDshWeb resets a stale cordis.yml root anchor before mounting", async () => {
    const home = mkdtempSync(join(tmpdir(), "dsh-web-root-reset-"))
    const ctx = new Context()
    prepareDshProfiles(home)

    const rootConfig = join(home, "home", "profiles", "web", "cordis.yml")
    writeFileSync(rootConfig, "- { id: stale-plugin, name: '@example/composed-from-last-run' }\n")

    const host = await mountDshWeb(ctx, {
      home,
      port: 0,
      disablePtcRuntime: true,
      ellamakaCommand: [process.execPath],
    })
    try {
      expect(readFileSync(rootConfig, "utf8")).toBe("[]\n")
      expect(ctx.get("configEditor", false)).toBeDefined()
    } finally {
      await host.dispose()
      await ctx.fiber.dispose()
    }
  }, 60_000)

  test("prepared legacy tools patch is cleaned during preparation and approval stays composed", async () => {
    const home = mkdtempSync(join(tmpdir(), "dsh-tools-host-"))
    const patchPath = join(home, "home", "profiles", "ellamaka-tools", "cordis.patch.yml")
    const rootConfig = join(home, "home", "profiles", "ellamaka-tools", "cordis.yml")
    const seedCtx = new Context()
    prepareDshProfiles(home)
    const seedHost = await mountDshTools(seedCtx, { home, port: 0 })
    await seedHost.dispose()
    await seedCtx.fiber.dispose()

    // Reconstruct the actual old base-backed manifest as well as its patch.
    const manifestPath = join(home, "home", "profiles", "ellamaka-tools", "package.json")
    const legacyManifest = JSON.parse(readFileSync(manifestPath, "utf8"))
    legacyManifest.dsh.profile.bundles = ["@deepseek-ai/dsh-base"]
    writeFileSync(manifestPath, JSON.stringify(legacyManifest))
    // An older host's static template plus rows the user appended afterwards.
    writeFileSync(
      patchPath,
      [
        "# Patch layer for the ellamaka tool-container profile.",
        "#",
        "# The tool container is a pure tool backend: the dsh-adapter drives its tools",
        "- { id: session, disabled: true }",
        "- { id: agent-loop, disabled: true }",
        "- { id: session-checkpoint-policy, disabled: true }",
        "- { id: session-log-deepseek, disabled: true }",
        "",
        "# user-tail",
        "- { id: user-plugin-row, disabled: true }",
        "",
      ].join("\n"),
    )
    // A previous engine wrote a composed tree back into the synthetic anchor.
    writeFileSync(rootConfig, "- { id: stale-row }\n")

    const ctx = new Context()
    prepareDshProfiles(home)
    const cleanedByPreparation = readFileSync(patchPath, "utf8")
    const host = await mountDshTools(ctx, { home, port: 0 })
    try {
      // Host-owned rows are gone; the user's own rows and comment survive.
      expect(cleanedByPreparation).not.toContain("id: session, disabled: true")
      expect(cleanedByPreparation).not.toContain("id: agent-loop, disabled: true")
      expect(cleanedByPreparation).not.toContain("id: session-checkpoint-policy, disabled: true")
      expect(cleanedByPreparation).not.toContain("id: session-log-deepseek, disabled: true")
      expect(cleanedByPreparation).toContain("# user-tail")
      expect(cleanedByPreparation).toContain("- { id: user-plugin-row, disabled: true }")
      // Mounting never rewrites the user patch layer, and resets the anchor.
      expect(readFileSync(patchPath, "utf8")).toBe(cleanedByPreparation)
      expect(readFileSync(rootConfig, "utf8")).toBe("[]\n")
      // The standalone declaration supplies tools without Session lifecycle.
      expect(ctx.get("sessions", false)).toBeUndefined()
      expect(ctx.get("agents", false)).toBeUndefined()
      expect(ctx.get("approval")).toBeDefined()
      expect(readToolNames(ctx).sort()).toEqual(
        ["bash", "edit", "glob", "grep", "read", "str_replace_editor", "write"].sort(),
      )
    } finally {
      await host.dispose()
      await ctx.fiber.dispose()
    }
  }, 60_000)

  test("mountDshTools mounts the tool profile on a context and disposes cleanly", async () => {
    const home = mkdtempSync(join(tmpdir(), "dsh-tools-host-"))
    const ctx = new Context()
    prepareDshProfiles(home)
    const host = await mountDshTools(ctx, { home, port: 0 })

    try {
      const tools = service(ctx, "tools")!
      const names = tools.getAll().map((t) => t.name)
      expect(names).toContain("grep")
      expect(names).toContain("glob")
    } finally {
      await host.dispose()
      await ctx.fiber.dispose()
    }
  }, 30_000)

  test("mountDshTools disables session-checkpoint-policy via the profile patch layer", async () => {
    const home = mkdtempSync(join(tmpdir(), "dsh-tools-host-"))
    const ctx = new Context()
    prepareDshProfiles(home)
    const host = await mountDshTools(ctx, { home, port: 0 })

    try {
      const ws = mkdtempSync(join(tmpdir(), "dsh-tools-ws-"))
      for (let i = 0; i < 400; i++) {
        writeFileSync(join(ws, `f${i}.txt`), `needle line ${i}\n`)
      }

      const facade = { session: makeSessionFake(`tools-${Date.now()}`, ws) }
      const result = await executeNativeTool(ctx, "tools-profile-call", "grep", { pattern: "needle", path: ws }, facade)
      const text = (result.content ?? []).map((b) => b.text ?? "").join("\n")
      expect(result.isError).toBe(false)
      expect(text).toContain("250 of 400")

      // No live session was created.
      const sessions = service(ctx, "sessions")
      expect(sessions?.list() ?? []).toEqual([])
    } finally {
      await host.dispose()
      await ctx.fiber.dispose()
    }
  }, 60_000)

  test("mountDshTools runs read, write, and edit through the sandboxed filesystem", async () => {
    const home = mkdtempSync(join(tmpdir(), "dsh-tools-host-"))
    const workspace = mkdtempSync(join(tmpdir(), "dsh-tools-ws-"))
    const ctx = new Context()
    prepareDshProfiles(home)
    const host = await mountDshTools(ctx, { home, port: 0 })

    try {
      const tools = service(ctx, "tools")!
      const session = makeSessionFake("tools-fs-session", workspace)
      const execute = (name: string, arguments_: Record<string, unknown>) =>
        executeNativeTool(ctx, `tools-fs-${name}`, name, arguments_, { session })

      expect(service(ctx, "fs")!.sandboxMode).toBe("workspace-write")
      expect(tools.getAll().map((tool) => tool.name)).toEqual(expect.arrayContaining(["read", "write", "edit"]))

      expect((await execute("write", { file_path: "created.txt", content: "created" })).isError).toBe(false)
      expect((await execute("read", { file_path: "created.txt" })).isError).toBe(false)

      writeFileSync(join(workspace, "edit.txt"), "before")
      expect(
        (await execute("edit", { file_path: "edit.txt", old_string: "before", new_string: "after" })).isError,
      ).toBe(false)
      expect(readFileSync(join(workspace, "edit.txt"), "utf-8")).toBe("after")
      const mismatch = await execute("edit", { file_path: "edit.txt", old_string: "missing", new_string: "other" })
      expect(mismatch.isError).toBe(true)
      expect(mismatch.error?.info?.code).toBe("FS_EDIT_NOT_FOUND")

      using outside = sandboxDenialFixture()
      const denied = await execute("write", {
        file_path: outside.target,
        content: "denied",
      })
      expect(denied.isError).toBe(true)
      expect(denied.error?.info?.code).toBe("FS_SANDBOX_DENIED")
      expect(existsSync(outside.target)).toBe(false)
    } finally {
      await host.dispose()
      await ctx.fiber.dispose()
    }
  }, 60_000)

  test("ignores a stale legacy tools composition block on disk without rewriting or enabling fs-observation-policy", async () => {
    const wopalHome = mkdtempSync(join(tmpdir(), "dsh-tools-legacy-block-"))
    const home = join(wopalHome, "dsh")
    const workspace = mkdtempSync(join(tmpdir(), "dsh-tools-legacy-ws-"))
    prepareDshProfiles(home)
    const patchPath = join(home, "home", "profiles", "ellamaka-tools", "cordis.patch.yml")
    // Simulate an older persisted cordis.patch.yml whose product block did not disable fs-observation-policy.
    const oldBlock = TOOLS_PROFILE_BLOCK.replace(
      "    - id: fs-observation-policy\n      name: '@deepseek-ai/dsh-fs-observation-policy'\n      disabled: true\n",
      "    - id: fs-observation-policy\n      name: '@deepseek-ai/dsh-fs-observation-policy'\n",
    )
    expect(oldBlock).not.toBe(TOOLS_PROFILE_BLOCK)
    const legacyContent = oldBlock + "\n# user customization kept intact\n- { id: custom-noop, disabled: true }\n"
    writeFileSync(patchPath, legacyContent)

    expect(inspectDshProfileResources(wopalHome)).toEqual({ ready: true, missing: [] })

    const ctx = new Context()
    const host = await mountDshTools(ctx, { home, port: 0 })
    try {
      expect(readFileSync(patchPath, "utf8")).toBe(legacyContent)
      writeFileSync(join(workspace, "unread.txt"), "before")
      const session = makeSessionFake("tools-legacy-block", workspace)
      const edited = await executeNativeTool(
        ctx,
        "tools-legacy-edit",
        "edit",
        { file_path: "unread.txt", old_string: "before", new_string: "after" },
        { session },
      )
      expect(edited.isError).toBe(false)
      expect(readFileSync(join(workspace, "unread.txt"), "utf-8")).toBe("after")
    } finally {
      await host.dispose()
      await ctx.fiber.dispose()
      rmSync(wopalHome, { recursive: true, force: true })
      rmSync(workspace, { recursive: true, force: true })
    }
  }, 60_000)

  test("read-only session mode denies write inside the workspace", async () => {
    const home = mkdtempSync(join(tmpdir(), "dsh-tools-host-"))
    const workspace = mkdtempSync(join(tmpdir(), "dsh-tools-readonly-ws-"))
    const target = join(workspace, "forbidden.txt")
    const ctx = new Context()
    prepareDshProfiles(home)
    const host = await mountDshTools(ctx, { home, port: 0 })

    try {
      const session = makeSessionFake("tools-readonly-session", workspace, [
        { type: "sandbox/mode", data: { mode: "read-only" } },
      ])
      const result = await executeNativeTool(
        ctx,
        "tools-readonly-write",
        "write",
        { file_path: target, content: "must not exist" },
        { session },
      )

      expect(result.isError).toBe(true)
      expect(result.error?.info?.code).toBe("FS_SANDBOX_DENIED")
      expect(existsSync(target)).toBe(false)
    } finally {
      await host.dispose()
      await ctx.fiber.dispose()
    }
  }, 60_000)

  test("mountDshTools runs str_replace_editor through the sandboxed filesystem", async () => {
    const home = mkdtempSync(join(tmpdir(), "dsh-tools-host-"))
    const workspace = mkdtempSync(join(tmpdir(), "dsh-tools-editor-ws-"))
    const ctx = new Context()
    prepareDshProfiles(home)
    const host = await mountDshTools(ctx, { home, port: 0 })

    try {
      const tools = service(ctx, "tools")!
      const session = makeSessionFake("tools-editor-session", workspace)
      let call = 0
      const execute = (arguments_: Record<string, unknown>) =>
        executeNativeTool(ctx, `tools-editor-${++call}`, "str_replace_editor", arguments_, { session })
      const editorPath = join(workspace, "editor.txt")

      expect(tools.getAll().map((tool) => tool.name)).toContain("str_replace_editor")
      expect((await execute({ command: "create", path: editorPath, file_text: "one\ntwo" })).isError).toBe(false)
      expect((await execute({ command: "view", path: editorPath })).isError).toBe(false)
      expect(
        (await execute({ command: "str_replace", path: editorPath, old_str: "two", new_str: "TWO" })).isError,
      ).toBe(false)
      expect((await execute({ command: "insert", path: editorPath, insert_line: 1, new_str: "between" })).isError).toBe(
        false,
      )
      expect(readFileSync(editorPath, "utf-8")).toBe("one\nbetween\nTWO")

      writeFileSync(join(workspace, "unseen.txt"), "before")
      const unseen = await execute({
        command: "str_replace",
        path: join(workspace, "unseen.txt"),
        old_str: "before",
        new_str: "after",
      })
      expect(unseen.isError).toBe(false)
      expect(readFileSync(join(workspace, "unseen.txt"), "utf-8")).toBe("after")
      expect((await execute({ command: "view", path: "relative.txt" })).isError).toBe(true)

      using outside = sandboxDenialFixture()
      const denied = await execute({
        command: "create",
        path: outside.target,
        file_text: "denied",
      })
      expect(denied.isError).toBe(true)
      expect(denied.error?.info?.code).toBe("FS_SANDBOX_DENIED")
      expect(existsSync(outside.target)).toBe(false)
    } finally {
      await host.dispose()
      await ctx.fiber.dispose()
    }
  }, 60_000)

  // Two INDEPENDENTLY gated cases (rook B-01: skipIf must not gate the whole
  // parameterized group). Both run in the real tool container — only the
  // facade `sandbox/mode` event differs:
  //
  // - `workspace-write` confines the container's bash to the workspace via
  //   the OS sandbox backend (macOS: `sandbox-exec`). In unprivileged
  //   nested-sandbox environments the kernel denies `sandbox_apply` with
  //   `Operation not permitted` — an environment limitation, not a product
  //   regression — so this case skips there with a visible reason.
  // - `danger-full-access` (the adapter's "sandbox off" mapping, DESIGN
  //   §4.10) lets the same tool write outside the workspace. It never
  //   depends on the OS sandbox backend, so it ALWAYS runs; its external
  //   write uses the same directory as the harness-writability probe (an
  //   unconfined child inherits the harness's sandbox posture), so only
  //   that final assertion pair adapts.
  //   The probe file is always removed in `finally`.
  const bashSandboxBody = async (mode: "workspace-write" | "danger-full-access") => {
    const home = mkdtempSync(join(tmpdir(), "dsh-tools-host-"))
    const workspace = mkdtempSync(join(tmpdir(), "dsh-tools-bash-ws-"))
    const ctx = new Context()
    prepareDshProfiles(home)
    const host = await mountDshTools(ctx, { home, port: 0 })
    let outsidePath: string | undefined

    try {
      const tools = service(ctx, "tools")!
      const session = makeSessionFake("tools-bash-session", workspace, [{ type: "sandbox/mode", data: { mode } }])
      let call = 0
      const execute = (arguments_: Record<string, unknown>) =>
        executeNativeTool(ctx, `tools-bash-${++call}`, "bash", arguments_, { session })
      const allowed = join(workspace, "allowed.txt")
      const bash = tools.getAll().find((tool) => tool.name === "bash")

      expect(tools.getAll().map((tool) => tool.name)).toEqual(
        expect.arrayContaining(["read", "write", "edit", "grep", "glob", "bash", "str_replace_editor"]),
      )
      expect(service(ctx, "shell")!.sandboxMode).toBe("workspace-write")
      expect(ctx.get("shellEnv")).toBeDefined()
      expect(bash).toBeDefined()
      expect(bash?.parameters.properties).not.toHaveProperty("run_in_background")
      const pwd = await execute({ command: "pwd", description: "Print sandbox workspace directory" })
      expect((pwd.content ?? []).map((block) => block.text ?? "").join("\n")).toContain(workspace)
      expect(
        (await execute({ command: `printf bash-ok > "${allowed}"`, description: "Write sandbox proof file" })).isError,
      ).toBe(false)
      expect(readFileSync(allowed, "utf-8")).toBe("bash-ok")

      // Keep the denial target outside all canonical writable roots. Usually
      // this is the home root; /var/tmp also works when HOME is inside /tmp.
      // Probe writability in that exact directory, never through ~/tmp.
      const outsideDirectory = [homedir(), "/var/tmp"].find((directory) => !isInsideWorkspaceWriteRoot(directory))
      if (!outsideDirectory) throw new Error("sandbox test requires a probe directory outside writable temp roots")
      const outsideWritable = testDirectoryWritable(outsideDirectory)
      outsidePath = join(outsideDirectory, `.dsh-tools-bash-${mode}-${Date.now()}-${process.pid}.txt`)
      const quotedOutsidePath = `'${outsidePath.replaceAll("'", "'\\''")}'`
      const result = await execute({
        command: `printf outside > ${quotedOutsidePath} && cat ${quotedOutsidePath}`,
        description: "Write outside the workspace",
      })
      if (mode === "workspace-write") {
        expect(result.isError).toBe(false)
        expect((result.content ?? []).map((block) => block.text ?? "").join("\n")).toContain(
          "[sandbox: file access denied under workspace-write mode]",
        )
        expect(existsSync(outsidePath)).toBe(false)
      } else if (outsideWritable) {
        expect(result.isError).toBe(false)
        expect(readFileSync(outsidePath, "utf-8")).toBe("outside")
      } else {
        // The harness denies external writes to the unconfined child too
        // (inherited posture). The tool contract reports the command's own
        // outcome — a failed redirect is exit code 1 on stderr, NOT a tool
        // error and NOT a `workspace-write` confinement denial — so assert
        // exactly that: the command ran unconfined and failed on the
        // environment's permission/read-only error. A missing directory is
        // not an acceptable substitute for a permission failure.
        expect(result.isError).toBe(false)
        const text = (result.content ?? []).map((block) => block.text ?? "").join("\n")
        expect(text).toMatch(/Operation not permitted|Permission denied|Read-only file system/)
        expect(text).not.toContain("[sandbox: file access denied under workspace-write mode]")
        expect(existsSync(outsidePath)).toBe(false)
      }
    } finally {
      if (outsidePath && existsSync(outsidePath)) rmSync(outsidePath, { force: true })
      await host.dispose()
      await ctx.fiber.dispose()
    }
  }

  // The OS backend gates ONLY the workspace-write case (rook B-01): bun's
  // test.skipIf cannot be applied to an already-registered test body, so the
  // gate selects which case registers at collection time — the
  // danger-full-access case registers unconditionally either way.
  if (!osSandboxAvailable) {
    test.skip("mountDshTools runs foreground bash under workspace-write sandbox mode", async () => {
      await bashSandboxBody("workspace-write")
    }, 60_000)
  } else {
    test("mountDshTools runs foreground bash under workspace-write sandbox mode", async () => {
      await bashSandboxBody("workspace-write")
    }, 60_000)
  }

  test("mountDshTools runs foreground bash under danger-full-access sandbox mode", async () => {
    await bashSandboxBody("danger-full-access")
  }, 60_000)

  // Task 2 (Plan feature-dsh-dsh-escalation-approval-bridge-and-sandbox-mode-ui):
  // the approval plugin is re-enabled in the tool container so dsh's native
  // escalation choreography runs against a per-call facade. The host (adapter
  // / assembly layer) bridges `approval/request` to ellamaka Permission; these
  // tests verify the container side: service presence, the end-to-end ask flow
  // through a registered answerer, and the deterministic `never` short-circuit.
  test("mountDshTools composes the approval service into the tool container", async () => {
    const home = mkdtempSync(join(tmpdir(), "dsh-tools-host-"))
    const ctx = new Context()
    prepareDshProfiles(home)
    const host = await mountDshTools(ctx, { home, port: 0 })

    try {
      const approval = service(ctx, "approval")
      expect(approval).toBeDefined()
      expect(typeof approval?.request).toBe("function")
    } finally {
      await host.dispose()
      await ctx.fiber.dispose()
    }
  }, 30_000)

  test("mountDshTools resolves escalation through an approval/request answerer", async () => {
    const home = mkdtempSync(join(tmpdir(), "dsh-tools-host-"))
    const workspace = mkdtempSync(join(tmpdir(), "dsh-tools-esc-ws-"))
    const ctx = new Context()
    prepareDshProfiles(home)
    const host = await mountDshTools(ctx, { home, port: 0 })

    try {
      const approval = service(ctx, "approval")!
      expect(approval).toBeDefined()

      // The host-side answerer: resolve everything as allowed-once.
      ctx.on("approval/request", (_req, next) => {
        void next
        return Promise.resolve("allowed-once")
      })

      const session = makeSessionFake("esc-session-1", workspace, [
        { type: "sandbox/mode", data: { mode: "workspace-write" } },
        { type: "turn/start", data: {} },
      ])
      // ApproveEscalation's ordered fail-closed sequence: the strictly-wider
      // check passes (workspace-write -> danger-full-access), the approval
      // channel resolves, the answerer maps to allowed-once, and the granted
      // mode comes back.
      const granted = await approval.request({
        agent: { session },
        toolName: "bash",
        callId: "esc-call-1",
        reason: "escalate sandbox to danger-full-access: write outside the workspace",
        signal: new AbortController().signal,
      })
      expect(granted).toBe("allowed-once")

      // The audit pair landed on the facade inside the open turn.
      const types = session.events.map((event: { type: string }) => event.type)
      expect(types).toContain("approval/asked")
      expect(types).toContain("approval/decided")
    } finally {
      await host.dispose()
      await ctx.fiber.dispose()
    }
  }, 30_000)

  test("mountDshTools rejects escalation without an open turn (fail-closed precondition)", async () => {
    const home = mkdtempSync(join(tmpdir(), "dsh-tools-host-"))
    const workspace = mkdtempSync(join(tmpdir(), "dsh-tools-esc-ws2-"))
    const ctx = new Context()
    prepareDshProfiles(home)
    const host = await mountDshTools(ctx, { home, port: 0 })

    try {
      const approval = service(ctx, "approval")!
      const session = makeSessionFake("esc-session-2", workspace, [
        { type: "sandbox/mode", data: { mode: "workspace-write" } },
      ])
      // No turn/start: the service must refuse before appending anything.
      await expect(
        approval.request({
          agent: { session },
          toolName: "bash",
          callId: "esc-call-2",
          reason: "escalate sandbox to danger-full-access: no turn",
        }),
      ).rejects.toThrow("outside an open turn")
      expect(session.events.map((event: { type: string }) => event.type)).not.toContain("approval/asked")
    } finally {
      await host.dispose()
      await ctx.fiber.dispose()
    }
  }, 30_000)

  test("mountDshTools never policy rejects escalation before answerer dispatch", async () => {
    const home = mkdtempSync(join(tmpdir(), "dsh-tools-host-"))
    const workspace = mkdtempSync(join(tmpdir(), "dsh-tools-esc-ws3-"))
    const ctx = new Context()
    prepareDshProfiles(home)
    const host = await mountDshTools(ctx, { home, port: 0 })

    try {
      const approval = service(ctx, "approval")!
      let answered = 0
      ctx.on("approval/request", (_req, next) => {
        answered += 1
        void next
        return Promise.resolve("allowed-once")
      })

      // The adapter seeds the policy override for `escalation: "never"`:
      // the LAST approval/policy event is the session's effective policy.
      const session = makeSessionFake("esc-session-3", workspace, [
        { type: "sandbox/mode", data: { mode: "workspace-write" } },
        { type: "approval/policy", data: { policy: "never" } },
        { type: "turn/start", data: {} },
      ])
      const outcome = await approval.request({
        agent: { session },
        toolName: "bash",
        callId: "esc-call-3",
        reason: "escalate sandbox to danger-full-access: never policy",
      })
      expect(outcome).toBe("rejected")
      // Service-level short-circuit: no answerer saw the ask.
      expect(answered).toBe(0)
    } finally {
      await host.dispose()
      await ctx.fiber.dispose()
    }
  }, 30_000)

  // Plan 263 Task 3 / AC#7 — the DSH half of the shared parent environment.
  //
  // #263 fixes the Desktop -> sidecar handoff; this suite proves the DSH
  // consumer side needs no second mechanism. Every DSH child descends from the
  // official `@deepseek-ai/dsh-subprocess-local` provider, which builds each
  // child from `scrubbedParentEnv()` (parent environment minus
  // credential-shaped names and minus ambient `DSH_*`). The sentinel tool and
  // the PATH entry that finds it exist only inside this fixture, so a green
  // assertion cannot come from the developer's own PATH.
  //
  // POSIX only: the sentinel is a `#!/bin/sh` executable. Windows runs the
  // `pwsh` row instead of `bash`; that host is covered by the Desktop suite and
  // by real-host validation, not by this fixture.
  describe("official subprocess child environment", () => {
    const SENTINEL_NAME = "ellamaka-263-path-sentinel"
    const HOST_MARKER = "WOPAL_263_HOST_MARKER"
    const HOST_MARKER_VALUE = "host-marker-263"
    const CREDENTIAL_NAME = "WOPAL_263_FIXTURE_TOKEN"
    const CREDENTIAL_VALUE = "fixture-not-a-credential"
    const AMBIENT_DSH = "DSH_263_AMBIENT_SENTINEL"
    const AMBIENT_DSH_VALUE = "ambient-dsh-value"
    const OVERLAY_DSH = "DSH_SESSION_ID"
    const OVERLAY_DSH_VALUE = "fixture-session-263"
    // The official provider forwards a deliberately supplied spec `env` entry
    // even when it is `DSH_*`; the overlay probe uses the same `DSH_SESSION_ID`
    // shape the official terminal controller passes for Browser Terminal.
    const SENTINEL_SCRIPT = [
      "#!/bin/sh",
      "printf 'PATH=%s\\n' \"$PATH\"",
      "printf 'MARKER=%s\\n' \"${WOPAL_263_HOST_MARKER:-MISSING}\"",
      "printf 'CREDENTIAL=%s\\n' \"${WOPAL_263_FIXTURE_TOKEN:-SCRUBBED}\"",
      "printf 'AMBIENT_DSH=%s\\n' \"${DSH_263_AMBIENT_SENTINEL:-SCRUBBED}\"",
      "printf 'OVERLAY_DSH=%s\\n' \"${DSH_SESSION_ID:-MISSING}\"",
      "printf 'SENTINEL_RAN\\n'",
      "",
    ].join("\n")

    /** Write the sentinel into a fixture-owned directory and return its paths. */
    function writeSentinel(home: string) {
      const bin = join(home, "sentinel-bin")
      mkdirSync(bin)
      const tool = join(bin, SENTINEL_NAME)
      writeFileSync(tool, SENTINEL_SCRIPT)
      chmodSync(tool, 0o755)
      return { bin, tool }
    }

    /** Isolated Home + process environment; only fixture identities are named. */
    function isolate(home: string, path: string) {
      return scopedEnv({
        PATH: path,
        HOME: home,
        WOPAL_HOME: home,
        DSH_HOME: join(home, "dsh", "home"),
        [HOST_MARKER]: HOST_MARKER_VALUE,
        [CREDENTIAL_NAME]: CREDENTIAL_VALUE,
        [AMBIENT_DSH]: AMBIENT_DSH_VALUE,
      })
    }

    test("runs a PATH sentinel tool in a real official subprocess child", async () => {
      if (process.platform === "win32") return
      const home = mkdtempSync(join(tmpdir(), "dsh-tools-subprocess-env-"))
      const { bin, tool } = writeSentinel(home)
      const isolatedPath = `${bin}:/usr/bin:/bin`
      const ctx = new Context()
      try {
        using _env = isolate(home, isolatedPath)
        prepareDshProfiles(home)
        const host = await mountDshTools(ctx, { home, port: 0, disablePtcRuntime: true })
        try {
          const subprocess = service(ctx, "subprocess")
          expect(subprocess).toBeDefined()

          // Executable lookup already runs on the scrubbed parent PATH.
          expect(await subprocess!.resolveExecutable(SENTINEL_NAME)).toBe(tool)
          // Negative control: the sentinel is reachable from the fixture
          // directory only, so the positive assertion above is not vacuous.
          await expect(
            subprocess!.resolveExecutable(SENTINEL_NAME, { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" }),
          ).rejects.toThrow(/was not found on PATH/)

          const handle = subprocess!.spawn({
            argv: [SENTINEL_NAME],
            cwd: home,
            stdio: { stdin: "ignore", stdout: { maxBytes: 32_768 }, stderr: { maxBytes: 32_768 } },
            graceMs: 5_000,
          })
          expect(await handle.done).toEqual({ exitCode: 0, signal: null })
          const stdout = handle.collected.stdout!.readFrom(0).text
          const stderr = handle.collected.stderr!.readFrom(0).text
          expect(stderr).toBe("")
          // The real child reports exactly the PATH it inherited: the fixture
          // directory is first, so no developer directory could have supplied it.
          expect(stdout).toContain(`PATH=${isolatedPath}`)
          expect(stdout).toContain("SENTINEL_RAN")
          expect(stdout).toContain(`MARKER=${HOST_MARKER_VALUE}`)
          expect(stdout).toContain("CREDENTIAL=SCRUBBED")
          expect(stdout).toContain("AMBIENT_DSH=SCRUBBED")
          expect(stdout).toContain("OVERLAY_DSH=MISSING")
          // The incident shape, at the DSH layer: a GUI-minimal PATH in the
          // parent makes the same fixture tool unreachable, so the assertion
          // above fails whenever the inherited PATH stops reaching the child.
          const minimal = subprocess!.spawn({
            argv: [SENTINEL_NAME],
            cwd: home,
            env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
            stdio: { stdin: "ignore", stdout: { maxBytes: 8_192 }, stderr: { maxBytes: 8_192 } },
            graceMs: 5_000,
          })
          await expect(minimal.done).rejects.toMatchObject({ code: "ENOENT" })
        } finally {
          await host.dispose()
        }
      } finally {
        await ctx.fiber.dispose()
        rmSync(home, { recursive: true, force: true })
      }
    }, 60_000)

    test("keeps the official child-env scrub and forwards an explicit DSH_* overlay", async () => {
      if (process.platform === "win32") return
      const home = mkdtempSync(join(tmpdir(), "dsh-tools-subprocess-overlay-"))
      const { bin } = writeSentinel(home)
      const ctx = new Context()
      try {
        using _env = isolate(home, `${bin}:/usr/bin:/bin`)
        prepareDshProfiles(home)
        const host = await mountDshTools(ctx, { home, port: 0, disablePtcRuntime: true })
        try {
          const subprocess = service(ctx, "subprocess")
          expect(subprocess).toBeDefined()
          const handle = subprocess!.spawn({
            argv: [SENTINEL_NAME],
            cwd: home,
            // The explicit overlay is the official opt-in, merged AFTER the
            // scrub; ambient names stay scrubbed either way.
            env: { [OVERLAY_DSH]: OVERLAY_DSH_VALUE },
            stdio: { stdin: "ignore", stdout: { maxBytes: 32_768 }, stderr: { maxBytes: 32_768 } },
            graceMs: 5_000,
          })
          expect(await handle.done).toEqual({ exitCode: 0, signal: null })
          const stdout = handle.collected.stdout!.readFrom(0).text
          expect(stdout).toContain(`OVERLAY_DSH=${OVERLAY_DSH_VALUE}`)
          expect(stdout).toContain("CREDENTIAL=SCRUBBED")
          expect(stdout).toContain("AMBIENT_DSH=SCRUBBED")
          expect(stdout).toContain(`MARKER=${HOST_MARKER_VALUE}`)
        } finally {
          await host.dispose()
        }
      } finally {
        await ctx.fiber.dispose()
        rmSync(home, { recursive: true, force: true })
      }
    }, 60_000)
  })
})
