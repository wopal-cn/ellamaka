import type { GatewayInput } from "@wopal/ellamaka-llm"
import { GatewayError } from "@wopal/wopal-gateway-client"
import type { MessageV2 } from "../message-v2"

type Item = GatewayInput[number]

function replay<T extends "message" | "reasoning" | "function_call">(
  metadata: MessageV2.TextPart["metadata"],
  scope: string | undefined,
  model: string,
  type: T,
): Extract<Item, { type?: T }> | undefined {
  if (!scope || !metadata?.wopal || typeof metadata.wopal !== "object") return
  const record = metadata.wopal as { scope?: unknown; model?: unknown; item?: unknown }
  if (record.scope !== scope || record.model !== model || !record.item || typeof record.item !== "object") return
  if (!("type" in record.item) || record.item.type !== type) return
  return record.item as Extract<Item, { type?: T }>
}

export function gatewayHistory(
  messages: readonly MessageV2.WithParts[],
  model: string,
  scope?: string,
  options?: { stripMedia?: boolean; toolOutputMaxChars?: number },
): GatewayInput {
  const items: GatewayInput = []
  for (const { info, parts } of messages) {
    if (info.role === "user") {
      for (const part of parts) {
        if (part.type === "text" && !part.ignored && part.text) items.push({ role: "user", content: part.text })
        if (part.type !== "file" || part.mime === "text/plain" || part.mime === "application/x-directory") continue
        if (options?.stripMedia) continue
        if (!part.mime.startsWith("image/")) throw new GatewayError("invalid_gateway_request")
        items.push({ role: "user", content: [{ type: "input_image", image_url: part.url, detail: "auto" }] })
      }
      continue
    }

    for (const part of parts) {
      switch (part.type) {
        case "text": {
          if (!part.text || part.ignored) break
          const prior = replay(part.metadata, scope, model, "message")
          items.push(prior ?? { role: "assistant", content: part.text })
          break
        }
        case "reasoning": {
          const prior = replay(part.metadata, scope, model, "reasoning")
          if (prior && "encrypted_content" in prior && prior.encrypted_content) items.push(prior)
          break
        }
        case "tool": {
          if (part.state.status !== "completed" && part.state.status !== "error") break
          const prior = replay(part.metadata, scope, model, "function_call")
          items.push(prior ? { ...prior, name: part.tool } : {
            type: "function_call",
            call_id: part.callID,
            name: part.tool,
            arguments: JSON.stringify(part.state.input),
          })
          const raw = part.state.status === "error" ? part.state.error : part.state.output
          const limit = options?.toolOutputMaxChars
          const output = limit && raw.length > limit
            ? raw.slice(0, limit) + "\n[Tool output truncated for compaction]"
            : raw
          const images = part.state.status === "completed" && !options?.stripMedia
            ? part.state.attachments?.filter((file) => file.mime.startsWith("image/"))
            : undefined
          items.push({
            type: "function_call_output",
            call_id: part.callID,
            output: images?.length
              ? [{ type: "input_text", text: output }, ...images.map((image) => ({
                type: "input_image" as const, image_url: image.url, detail: "auto" as const,
              }))]
              : output,
          })
          break
        }
      }
    }
  }
  return items
}
