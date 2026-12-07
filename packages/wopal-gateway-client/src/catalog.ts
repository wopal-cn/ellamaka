import { z } from "zod"
import { GatewayError } from "./error.js"

export const reasoningEfforts = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const
export type GatewayReasoningEffort = (typeof reasoningEfforts)[number]

const reasoning = z.object({
  efforts: z
    .array(z.enum(reasoningEfforts))
    .length(reasoningEfforts.length)
    .refine((efforts) => new Set(efforts).size === efforts.length),
})

const model = z.object({
  id: z.string().min(1),
  object: z.literal("model"),
  owned_by: z.string().optional(),
  protocol: z.string().optional(),
  wopal: z
    .object({
      name: z.string().min(1).optional(),
      context_window: z.number().int().positive().optional(),
      max_output_tokens: z.number().int().positive().optional(),
      input_modalities: z.array(z.string()).optional(),
      capabilities: z
        .object({
          compact: z.boolean().optional(),
          temperature: z.boolean().optional(),
          top_p: z.boolean().optional(),
          prompt_cache_key: z.boolean().optional(),
        })
        .optional(),
      reasoning: reasoning.optional(),
    })
    .optional(),
})

const catalog = z.object({
  object: z.literal("list"),
  data: z.array(model),
})

export type GatewayModel = z.output<typeof model>

export function parseCatalog(body: unknown): readonly GatewayModel[] {
  const parsed = catalog.safeParse(body)
  if (!parsed.success || new Set(parsed.data.data.map((item) => item.id)).size !== parsed.data.data.length) {
    throw new GatewayError("invalid_catalog")
  }
  return parsed.data.data
}
