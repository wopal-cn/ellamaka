import { describe, expect, test } from "bun:test"
import { cycleModelVariant, getConfiguredAgentVariant, resolveModelVariant } from "./model-variant"

describe("model variant", () => {
  test("resolves configured agent variant when model matches", () => {
    const value = getConfiguredAgentVariant({
      agent: {
        model: { providerID: "openai", modelID: "gpt-5.2" },
        variant: "xhigh",
      },
      model: {
        providerID: "openai",
        modelID: "gpt-5.2",
        variants: { low: {}, high: {}, xhigh: {} },
      },
    })

    expect(value).toBe("xhigh")
  })

  test("ignores configured variant when model does not match", () => {
    const value = getConfiguredAgentVariant({
      agent: {
        model: { providerID: "openai", modelID: "gpt-5.2" },
        variant: "xhigh",
      },
      model: {
        providerID: "anthropic",
        modelID: "claude-sonnet-4",
        variants: { low: {}, high: {}, xhigh: {} },
      },
    })

    expect(value).toBeUndefined()
  })

  test("prefers selected variant over configured variant", () => {
    const value = resolveModelVariant({
      variants: ["low", "high", "xhigh"],
      selected: "high",
      history: "low",
      configured: "xhigh",
    })

    expect(value).toBe("high")
  })

  test("lets an explicit default override the configured variant", () => {
    const value = resolveModelVariant({
      variants: ["low", "high", "xhigh"],
      selected: "default",
      history: "high",
      configured: "xhigh",
    })

    expect(value).toBe("default")
  })

  test("uses default while a chosen variant is unavailable", () => {
    const value = resolveModelVariant({
      variants: ["low", "high"],
      selected: "xhigh",
      history: "low",
      configured: "high",
    })
    expect(value).toBe("default")
  })

  test("uses supported history when no variant was chosen for this model", () => {
    const value = resolveModelVariant({
      variants: ["low", "high", "xhigh"],
      selected: undefined,
      history: "low",
      configured: "high",
    })
    expect(value).toBe("low")
  })

  test("cycles to the next variant, then to default", () => {
    const variants = ["low", "high", "xhigh"]
    expect(cycleModelVariant(variants, "high")).toBe("xhigh")
    expect(cycleModelVariant(variants, "xhigh")).toBeUndefined()
  })

  test("cycles from default to the first variant", () => {
    expect(cycleModelVariant(["low", "high", "xhigh"], "default")).toBe("low")
  })
})
