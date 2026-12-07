import {
  GatewayManagementError,
  gatewayConnectionState,
  saveGatewayConnection,
  testGatewayConnection,
} from "@/wopal/gateway-management"
import { GatewayError } from "@wopal/wopal-gateway-client"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { AppBffRootApi } from "../api"
import { GatewayManagementApiError } from "../groups/gateway-management"

function operation<A>(run: () => Promise<A>) {
  return Effect.tryPromise({
    try: run,
    catch: (error) => new GatewayManagementApiError(
      error instanceof GatewayError || error instanceof GatewayManagementError
        ? { code: error.code, message: error.message }
        : { code: "connection_operation_failed", message: "The Gateway connection operation failed" },
    ),
  })
}

export const gatewayManagementHandlers = HttpApiBuilder.group(AppBffRootApi, "gateway-management", (handlers) =>
  handlers
    .handle("get", () => operation(gatewayConnectionState))
    .handle("test", ({ payload }) => operation(() => testGatewayConnection(payload)))
    .handle("save", ({ payload }) => operation(() => saveGatewayConnection(payload)))
    .handle("clear", () => operation(() => saveGatewayConnection(undefined))),
)
