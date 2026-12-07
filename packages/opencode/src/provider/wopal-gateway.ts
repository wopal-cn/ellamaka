import type { GatewayCatalogSnapshot, GatewayModel } from "@wopal/wopal-gateway-client"
import type { Info, Model } from "./provider"
import { ModelID, ProviderID } from "./schema"

export const wopalGatewayID = ProviderID.make("wopal")

function projectModel(model: GatewayModel): Model {
  const meta = model.wopal
  const inputs = new Set(meta?.input_modalities)
  const input = {
    text: inputs.has("text") || meta?.input_modalities === undefined,
    audio: inputs.has("audio"),
    image: inputs.has("image"),
    video: inputs.has("video"),
    pdf: inputs.has("pdf"),
  }
  return {
    id: ModelID.make(model.id),
    providerID: wopalGatewayID,
    api: { id: model.id, url: "", npm: "@wopal/wopal-gateway-client" },
    name: meta?.name ?? model.id,
    capabilities: {
      temperature: meta?.capabilities?.temperature === true,
      reasoning: meta?.reasoning !== undefined,
      attachment: input.image || input.pdf || input.audio || input.video,
      toolcall: true,
      input,
      output: { text: true, image: false, audio: false, video: false, pdf: false },
      interleaved: false,
    },
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: meta?.context_window ?? 0, output: meta?.max_output_tokens ?? 0 },
    status: "active",
    options: {},
    headers: {},
    release_date: "",
    variants: Object.fromEntries(meta?.reasoning?.efforts.map((effort) => [effort, { reasoningEffort: effort }]) ?? []),
  }
}

export function projectWopalGateway(snapshot: GatewayCatalogSnapshot): Info | undefined {
  if (snapshot.status === "unconfigured") return
  return {
    id: wopalGatewayID,
    name: "Wopal Gateway",
    source: "custom",
    env: [],
    options: {},
    models: Object.fromEntries(snapshot.models.map((model) => [model.id, projectModel(model)])),
  }
}
