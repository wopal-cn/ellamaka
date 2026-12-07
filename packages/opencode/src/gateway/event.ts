import { BusEvent } from "@/bus/bus-event"
import { Schema } from "effect"

export const GatewayModelsUpdated = BusEvent.define(
  "provider.wopal.models-updated",
  Schema.Struct({}),
)
