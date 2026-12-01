import { describe, expect, test } from "bun:test"
import { profileCapabilityPatches } from "../src/plugins/profile-capabilities"

const rows = [
  { id: "hmr" },
  { id: "subprocess" },
  { id: "deepseek-account" },
  { id: "ptc-runtime" },
  { id: "preset-standard", config: { plugins: [{ id: "workflow-ptc" }, { id: "keep" }] } },
]

describe("profile capability patches", () => {
  test("disables official HMR when the adapter is selected", () => {
    expect(profileCapabilityPatches("web", rows, false)).toContainEqual({ id: "hmr", disabled: true })
  })

  test("keeps official HMR when the Electron runtime supports it", () => {
    const patches = profileCapabilityPatches("web", rows, false, undefined, true)
    expect(patches.some((patch) => patch.id === "hmr")).toBe(false)
    expect(patches).toContainEqual({ id: "deepseek-account", disabled: true })
  })
})
