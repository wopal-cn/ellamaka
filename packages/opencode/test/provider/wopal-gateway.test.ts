import { describe, expect, test } from "bun:test"
import { Effect, Stream } from "effect"
import { gatewayStream, responsesRequest } from "@wopal/ellamaka-llm"
import { reasoningEfforts, type GatewayCatalogSnapshot, type GatewayClient, type GatewayModel, type GatewayResponse } from "@wopal/wopal-gateway-client"
import { projectWopalGateway, wopalGatewayID } from "@/provider/wopal-gateway"

const effort = { supported_levels: [...reasoningEfforts] }

function gatewayModel(id: string, overrides: Partial<GatewayModel> = {}): GatewayModel {
  return {
    id,
    object: "model",
    owned_by: "wopal",
    effort,
    ...overrides,
  }
}

function snapshot(models: GatewayModel[]): GatewayCatalogSnapshot {
  return { status: "success", models, refreshedAt: 1 }
}

describe("projectWopalGateway", () => {
  test("returns undefined when unconfigured", () => {
    expect(projectWopalGateway({ status: "unconfigured", models: [] })).toBeUndefined()
  })

  test("projects capacity, fixed 7-level variants, and strict image-only attachments", () => {
    const projected = projectWopalGateway(
      snapshot([
        gatewayModel("full-multimodal", {
          context_window: 400000,
          max_output_tokens: 128000,
          input_modalities: ["text", "image"],
          capabilities: { compact: true, temperature: true, top_p: false },
        }),
        gatewayModel("unknown-all"),
        gatewayModel("explicit-empty", {
          input_modalities: [],
          capabilities: { compact: false, temperature: false, top_p: false },
        }),
        gatewayModel("unsupported-modalities", {
          input_modalities: ["text", "file", "audio", "video", "pdf", "future-3d"],
        }),
        gatewayModel("image-no-text", {
          input_modalities: ["image", "audio", "pdf"],
        }),
      ]),
    )

    expect(projected?.id).toBe(wopalGatewayID)

    const full = projected?.models["full-multimodal"]
    expect(full).toMatchObject({
      id: "full-multimodal",
      name: "full-multimodal",
      limit: { context: 400000, output: 128000 },
      capabilities: {
        temperature: true,
        reasoning: true,
        attachment: true,
        toolcall: true,
        input: { text: true, image: true, audio: false, video: false, pdf: false },
        output: { text: true, image: false, audio: false, video: false, pdf: false },
      },
      variants: Object.fromEntries(reasoningEfforts.map((level) => [level, { reasoningEffort: level }])),
    })

    const unknown = projected?.models["unknown-all"]
    expect(unknown).toMatchObject({
      name: "unknown-all",
      limit: { context: 0, output: 0 },
      capabilities: {
        temperature: false,
        reasoning: true,
        attachment: false,
        input: { text: true, image: false, audio: false, video: false, pdf: false },
      },
      variants: Object.fromEntries(reasoningEfforts.map((level) => [level, { reasoningEffort: level }])),
    })

    const empty = projected?.models["explicit-empty"]
    expect(empty?.capabilities.input).toEqual({
      text: false,
      image: false,
      audio: false,
      video: false,
      pdf: false,
    })
    expect(empty?.capabilities.attachment).toBe(false)
    expect(empty?.capabilities.temperature).toBe(false)

    const unsupported = projected?.models["unsupported-modalities"]
    expect(unsupported?.capabilities.input).toEqual({
      text: true,
      image: false,
      audio: false,
      video: false,
      pdf: false,
    })
    expect(unsupported?.capabilities.attachment).toBe(false)

    const imageOnly = projected?.models["image-no-text"]
    expect(imageOnly?.capabilities.input).toEqual({
      text: false,
      image: true,
      audio: false,
      video: false,
      pdf: false,
    })
    expect(imageOnly?.capabilities.attachment).toBe(true)
  })
})

describe("responsesRequest", () => {
  const baseRequest = {
    model: "gpt-5",
    system: ["System instructions"],
    history: [{ role: "user" as const, content: "Hello" }],
    temperature: 0.4,
    topP: 0.9,
  }

  test("sends prompt_cache_key for any non-blank sessionID regardless of model capabilities", () => {
    const unknownCaps = gatewayModel("unknown-caps")
    const falseCaps = gatewayModel("false-caps", {
      capabilities: { compact: true, temperature: false, top_p: false },
    })

    expect(responsesRequest({ ...baseRequest, sessionID: "ses_alpha" }, unknownCaps)).toMatchObject({
      prompt_cache_key: "ses_alpha",
      temperature: undefined,
      top_p: undefined,
    })
    expect(responsesRequest({ ...baseRequest, sessionID: "ses_beta" }, falseCaps)).toMatchObject({
      prompt_cache_key: "ses_beta",
      temperature: undefined,
      top_p: undefined,
    })
    expect(responsesRequest({ ...baseRequest }, unknownCaps).prompt_cache_key).toBeUndefined()
    expect(responsesRequest({ ...baseRequest, sessionID: "" }, unknownCaps).prompt_cache_key).toBeUndefined()
    expect(responsesRequest({ ...baseRequest, sessionID: "   \t\n" }, unknownCaps).prompt_cache_key).toBeUndefined()
  })

  test("gates temperature and top_p on explicit true capabilities and preserves output budget priority", () => {
    const enabled = gatewayModel("enabled", {
      max_output_tokens: 16000,
      capabilities: { compact: true, temperature: true, top_p: true },
    })

    const withDefaultBudget = responsesRequest(baseRequest, enabled)
    expect(withDefaultBudget).toMatchObject({
      temperature: 0.4,
      top_p: 0.9,
      max_output_tokens: 16000,
      store: false,
    })

    const withExplicitBudget = responsesRequest({ ...baseRequest, maxOutputTokens: 2048 }, enabled)
    expect(withExplicitBudget.max_output_tokens).toBe(2048)
    expect(withExplicitBudget).not.toHaveProperty("compact")
  })

  test("keeps wopal replay metadata envelope intact in streamed output", async () => {
    const model = gatewayModel("gpt-5")
    const item = {
      type: "message" as const,
      id: "msg_1",
      status: "completed" as const,
      role: "assistant" as const,
      content: [{ type: "output_text" as const, text: "hi", annotations: [] }],
    }
    const prepared: Awaited<ReturnType<GatewayClient["prepare"]>> = {
      scope: "scope-1",
      models: [model],
      response: async () => {
        throw new Error("unused")
      },
      stream: async function* () {
        yield {
          type: "response.completed",
          sequence_number: 0,
          response: {
            id: "resp_1",
            status: "completed",
            output: [item],
            usage: null,
          } as unknown as GatewayResponse,
        }
      },
    }

    const events = await Effect.runPromise(
      Stream.runCollect(gatewayStream(prepared, { ...baseRequest, sessionID: "ses_replay" })),
    )
    const textEnd = events.find((event) => event.type === "text-end")
    expect(textEnd).toMatchObject({
      type: "text-end",
      providerMetadata: { wopal: { scope: "scope-1", model: "gpt-5", item } },
    })
  })
})
