import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { parse } from "jsonc-parser"
import { z } from "zod"

export const GatewaySettings = z.object({
  baseURL: z.string().min(1),
  auth: z.enum(["none", "api-key"]),
})
export type GatewaySettings = z.output<typeof GatewaySettings>

export function parseGatewaySettings(text: string): GatewaySettings | undefined {
  const errors: Parameters<typeof parse>[1] = []
  const settings = parse(text, errors, { allowTrailingComma: true, disallowComments: false }) as
    | {
        wopal?: { gateway?: unknown }
      }
    | undefined
  if (errors.length) throw new Error("settings.jsonc is not valid JSONC")
  if (settings?.wopal?.gateway === undefined) return
  const gateway = GatewaySettings.safeParse(settings.wopal.gateway)
  if (!gateway.success) throw new Error("Invalid global Gateway connection settings")
  return gateway.data
}

export async function readGatewaySettings(wopalHome: string): Promise<GatewaySettings | undefined> {
  try {
    return parseGatewaySettings(await readFile(join(wopalHome, "config", "settings.jsonc"), "utf8"))
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return
    throw error
  }
}
