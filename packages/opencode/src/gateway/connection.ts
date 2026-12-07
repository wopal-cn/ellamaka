import { GlobalBus } from "@/bus/global"
import { GatewayModelsUpdated } from "./event"
import { Auth } from "@/auth"
import { Global } from "@wopal/ellamaka-core/global"
import { readGatewaySettings, type GatewaySettings } from "@wopal/ellamaka-core/gateway-settings"
import {
  GatewayClient,
  GatewayError,
  normalizeGatewayURL,
  type GatewayConnection,
} from "@wopal/wopal-gateway-client"
import { Effect } from "effect"

export function gatewayCredential(settings: GatewaySettings, credential: Auth.Api | undefined) {
  if (settings.auth !== "api-key" || !credential?.metadata?.baseURL || !credential.key.trim()) return undefined
  let address: string
  try {
    address = normalizeGatewayURL(credential.metadata.baseURL)
  } catch {
    return undefined
  }
  return address === normalizeGatewayURL(settings.baseURL) ? credential : undefined
}

export async function readGatewayCredential() {
  return Effect.runPromise(Auth.Service.use((auth) => auth.getGatewayCredential()).pipe(Effect.provide(Auth.defaultLayer)))
}

export async function readGatewayConnection(home: string): Promise<GatewayConnection | undefined> {
  const settings = await readGatewaySettings(home)
  if (!settings) return
  const baseURL = normalizeGatewayURL(settings.baseURL)
  if (settings.auth === "none") return { baseURL, auth: "none" }
  const stored = gatewayCredential(settings, await readGatewayCredential())
  if (home !== Global.Path.wopalHome || !stored) throw new GatewayError("missing_credentials")
  return { baseURL, auth: "api-key", key: stored.key }
}

let runtime: { home: string; client: GatewayClient } | undefined

export function gatewayClient(): GatewayClient {
  const home = Global.Path.wopalHome
  if (runtime?.home !== home) {
    runtime?.client[Symbol.dispose]()
    const client = new GatewayClient(() => readGatewayConnection(home), home)
    client.subscribe(() => GlobalBus.emit("event", {
      directory: "global",
      payload: { type: GatewayModelsUpdated.type, properties: {} },
    }))
    runtime = { home, client }
  }
  return runtime.client
}

export function disposeGatewayClient() {
  runtime?.client[Symbol.dispose]()
  runtime = undefined
}
