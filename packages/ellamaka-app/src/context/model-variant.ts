type AgentModel = {
  providerID: string
  modelID: string
}

type Agent = {
  model?: AgentModel
  variant?: string
}

type Model = AgentModel & {
  variants?: Record<string, unknown>
}

type VariantInput = {
  variants: string[]
  selected: string | undefined
  history?: string
  configured: string | undefined
}

export function getConfiguredAgentVariant(input: { agent: Agent | undefined; model: Model | undefined }) {
  if (!input.agent?.variant) return undefined
  if (!input.agent.model) return undefined
  if (!input.model?.variants) return undefined
  if (input.agent.model.providerID !== input.model.providerID) return undefined
  if (input.agent.model.modelID !== input.model.modelID) return undefined
  if (!(input.agent.variant in input.model.variants)) return undefined
  return input.agent.variant
}

export function resolveModelVariant(input: VariantInput) {
  if (input.selected !== undefined) {
    return input.variants.includes(input.selected) ? input.selected : "default"
  }
  if (input.history === "default" || (input.history && input.variants.includes(input.history))) return input.history
  if (input.configured && input.variants.includes(input.configured)) return input.configured
  return input.variants.length > 0 ? "default" : undefined
}

export function cycleModelVariant(variants: string[], current: string | undefined) {
  const index = current === undefined ? -1 : variants.indexOf(current)
  return variants[index + 1]
}
