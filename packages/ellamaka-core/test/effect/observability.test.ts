import { describe, expect, test } from "bun:test"
import { resource } from "@wopal/ellamaka-core/effect/observability"
import { scopedEnv } from "../fixture/process-env"

// `resource()` lazily fills OPENCODE_RUN_ID / OPENCODE_PROCESS_ROLE through
// ensureProcessMetadata (the real CLI sets them at startup). Own them in the same
// scope as the OTEL keys so the lazy init is restored instead of leaking.
const processIdentity = { OPENCODE_RUN_ID: undefined, OPENCODE_PROCESS_ROLE: undefined }

describe("resource", () => {
  test("parses and decodes OTEL resource attributes", () => {
    using _env = scopedEnv({
      ...processIdentity,
      OTEL_RESOURCE_ATTRIBUTES:
        "service.namespace=anomalyco,team=platform%2Cobservability,label=hello%3Dworld,key%2Fname=value%20here",
    })

    expect(resource().attributes).toMatchObject({
      "service.namespace": "anomalyco",
      team: "platform,observability",
      label: "hello=world",
      "key/name": "value here",
    })
  })

  test("drops OTEL resource attributes when any entry is invalid", () => {
    using _env = scopedEnv({ ...processIdentity, OTEL_RESOURCE_ATTRIBUTES: "service.namespace=anomalyco,broken" })

    expect(resource().attributes["service.namespace"]).toBeUndefined()
    expect(resource().attributes["opencode.client"]).toBeDefined()
  })

  test("keeps built-in attributes when env values conflict", () => {
    using _env = scopedEnv({
      ...processIdentity,
      OPENCODE_CLIENT: "cli",
      OTEL_RESOURCE_ATTRIBUTES: "opencode.client=web,service.instance.id=override,service.namespace=anomalyco",
    })

    expect(resource().attributes).toMatchObject({
      "opencode.client": "cli",
      "service.namespace": "anomalyco",
    })
    expect(resource().attributes["service.instance.id"]).not.toBe("override")
  })
})
