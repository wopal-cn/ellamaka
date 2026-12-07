import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/unstable/httpapi"
import { Authorization } from "../middleware/authorization"

const GatewayAuth = Schema.Literals(["none", "api-key"])
export const GatewayCandidatePayload = Schema.Struct({
  baseURL: Schema.String,
  auth: GatewayAuth,
  key: Schema.optional(Schema.String),
  useSavedKey: Schema.optional(Schema.Boolean),
})

const GatewayConnectionState = Schema.Struct({
  configured: Schema.Boolean,
  baseURL: Schema.optional(Schema.String),
  auth: Schema.optional(GatewayAuth),
  hasKey: Schema.Boolean,
})

export class GatewayManagementApiError extends Schema.TaggedErrorClass<GatewayManagementApiError>()(
  "GatewayManagementError",
  { code: Schema.String, message: Schema.String },
  { httpApiStatus: 400 },
) {}

const settings = "/workbench/settings/gateway"
export const GatewayManagementApi = HttpApi.make("gateway-management").add(
  HttpApiGroup.make("gateway-management")
    .add(
      HttpApiEndpoint.get("get", settings, {
        success: GatewayConnectionState,
        error: GatewayManagementApiError,
      }).annotateMerge(OpenApi.annotations({
        identifier: "gateway.get",
        summary: "Read the Gateway connection",
        description: "Read the saved global Gateway connection state without returning its credential.",
      })),
      HttpApiEndpoint.post("test", `${settings}/test`, {
        payload: GatewayCandidatePayload,
        success: Schema.Struct({ modelCount: Schema.Number }),
        error: GatewayManagementApiError,
      }).annotateMerge(OpenApi.annotations({
        identifier: "gateway.test",
        summary: "Test a Gateway connection candidate",
        description: "Validate a candidate connection and return its catalog size without persisting configuration or credentials.",
      })),
      HttpApiEndpoint.put("save", settings, {
        payload: GatewayCandidatePayload,
        success: GatewayConnectionState,
        error: GatewayManagementApiError,
      }).annotateMerge(OpenApi.annotations({
        identifier: "gateway.save",
        summary: "Save a tested Gateway connection",
        description: "Validate and persist the global Gateway connection and its associated credential without returning the credential.",
      })),
      HttpApiEndpoint.delete("clear", settings, {
        success: GatewayConnectionState,
        error: GatewayManagementApiError,
      }).annotateMerge(OpenApi.annotations({
        identifier: "gateway.clear",
        summary: "Clear the Gateway connection",
        description: "Remove the saved global Gateway connection and its associated credential.",
      })),
    )
    .middleware(Authorization),
)
