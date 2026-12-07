import { Auth } from "@/auth"
import { gatewayClient, gatewayCredential, readGatewayCredential } from "@/gateway/connection"
import { Global } from "@wopal/ellamaka-core/global"
import { readGatewaySettings, type GatewaySettings } from "@wopal/ellamaka-core/gateway-settings"
import { Flock } from "@wopal/ellamaka-core/util/flock"
import { GatewayClient, GatewayError, normalizeGatewayURL, type GatewayConnection } from "@wopal/wopal-gateway-client"
import { updateGatewaySettings } from "@wopal/wopalspace"
import { Effect } from "effect"

export interface GatewayCandidate {
  baseURL: string
  auth: GatewaySettings["auth"]
  key?: string
  useSavedKey?: boolean
}

export class GatewayManagementError extends Error {
  override readonly name = "GatewayManagementError"

  constructor(readonly code: "could_not_save" | "incomplete_save") {
    super(code === "could_not_save"
      ? "The Gateway connection could not be saved"
      : "The Gateway connection update is incomplete. Check the saved connection before using it.")
  }
}

function setCredential(credential: Auth.Api | undefined) {
  return Effect.runPromise(
    Auth.Service.use((auth) => auth.setGatewayCredential(credential)).pipe(Effect.provide(Auth.defaultLayer)),
  )
}

async function candidate(input: GatewayCandidate): Promise<GatewayConnection> {
  const baseURL = normalizeGatewayURL(input.baseURL)
  if (input.auth === "none") return { baseURL, auth: "none" }
  const base = { baseURL, auth: "api-key" as const }
  if (input.useSavedKey) {
    if (input.key !== undefined) throw new GatewayError("missing_credentials")
    const credential = gatewayCredential(base, await readGatewayCredential())
    if (credential) return { ...base, key: credential.key }
  } else if (input.key?.trim() && !/[\r\n]/.test(input.key)) {
    return { ...base, key: input.key.trim() }
  }
  throw new GatewayError("missing_credentials")
}

async function verify(connection: GatewayConnection) {
  using client = new GatewayClient(async () => connection)
  const result = await client.refresh()
  if (result.status !== "success") throw result.error ?? new GatewayError("gateway_unavailable")
  return { modelCount: result.models.length }
}

export async function gatewayConnectionState() {
  const settings = await readGatewaySettings(Global.Path.wopalHome)
  if (!settings) return { configured: false, hasKey: false }
  return {
    configured: true,
    baseURL: normalizeGatewayURL(settings.baseURL),
    auth: settings.auth,
    hasKey: Boolean(gatewayCredential(settings, await readGatewayCredential())),
  }
}

export async function testGatewayConnection(input: GatewayCandidate) {
  return verify(await candidate(input))
}

async function persist(wopalHome: string, connection: GatewayConnection | undefined) {
  const previous = await readGatewayCredential()
  const settings = connection && { baseURL: connection.baseURL, auth: connection.auth }
  const credential = connection?.auth === "api-key"
    ? new Auth.Api({ type: "api", key: connection.key, metadata: { baseURL: connection.baseURL } })
    : undefined
  try {
    await setCredential(credential)
  } catch {
    throw new GatewayManagementError("could_not_save")
  }
  try {
    await updateGatewaySettings(wopalHome, settings)
  } catch {
    try {
      await setCredential(previous)
    } catch {
      // Readers reject a credential bound to a different URL even if rollback failed.
      throw new GatewayManagementError("incomplete_save")
    }
    throw new GatewayManagementError("could_not_save")
  }
}

export async function saveGatewayConnection(input: GatewayCandidate | undefined) {
  const home = Global.Path.wopalHome
  await Flock.withLock("ellamaka-gateway-connection", async () => {
    const connection = input && await candidate(input)
    if (connection) await verify(connection)
    await persist(home, connection)
  })
  await gatewayClient().discover()
  return gatewayConnectionState()
}
