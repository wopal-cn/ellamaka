import { generateOpenApiJson as publicDocument } from "../cli/cmd/generate"
import { serverOpenApi as serverDocument, appBffOpenApi as appBffDocument } from "../server/routes/instance/httpapi/openapi"

type Contracts = typeof import("./dev-contracts-api.d.ts")

export const generateOpenApiJson: Contracts["generateOpenApiJson"] = publicDocument
export const serverOpenApi: Contracts["serverOpenApi"] = serverDocument
export const appBffOpenApi: Contracts["appBffOpenApi"] = appBffDocument

export const configSchema: Contracts["configSchema"] = async () => {
  const { Config } = await import("../config/config")
  return Config.Info
}

export const tuiSchema: Contracts["tuiSchema"] = async () => {
  const { TuiInfo } = await import("../cli/cmd/tui/config/tui-schema")
  return TuiInfo
}
