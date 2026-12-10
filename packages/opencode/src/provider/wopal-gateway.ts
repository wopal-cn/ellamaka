import type { GatewayCatalogSnapshot, GatewayModel } from "@wopal/wopal-gateway-client"
import type { Info, Model } from "./provider"
import { ModelID, ProviderID } from "./schema"

export const wopalGatewayID = ProviderID.make("wopal")

function projectModel(model: GatewayModel): Model {
  const modalities = model.input_modalities
  const input = {
    text: modalities === undefined ? true : modalities.includes("text"),
    audio: false,
    image: modalities?.includes("image") ?? false,
    video: false,
    pdf: false,
  }
  return {
    id: ModelID.make(model.id),
    providerID: wopalGatewayID,
    api: { id: model.id, url: "", npm: "@wopal/wopal-gateway-client" },
    name: model.id,
    capabilities: {
      temperature: model.capabilities?.temperature === true,
      reasoning: model.effort.supported_levels.length > 0,
      attachment: input.image,
      toolcall: true,
      input,
      output: { text: true, image: false, audio: false, video: false, pdf: false },
      interleaved: false,
    },
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: model.context_window ?? 0, output: model.max_output_tokens ?? 0 },
    status: "active",
    options: {},
    headers: {},
    release_date: "",
    variants: Object.fromEntries(model.effort.supported_levels.map((level) => [level, { reasoningEffort: level }])),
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
