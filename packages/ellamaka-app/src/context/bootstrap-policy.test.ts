import { describe, expect, test } from "bun:test"
import {
  isBareSurfacePath,
  isOnboardingPath,
  shouldBootstrapGlobalConfig,
  shouldBootstrapInstance,
} from "./bootstrap-policy"

/**
 * The app shell mounts three surfaces with different Server-resource contracts.
 * These are the routing rules the shell hands to the two bootstrap providers;
 * they are pure so the decision can be exercised without the provider tree.
 */
describe("bootstrap route policy", () => {
  test("recognises the Onboarding surface", () => {
    expect(isOnboardingPath("/onboarding")).toBe(true)
    expect(isOnboardingPath("/onboarding/home")).toBe(true)
    expect(isOnboardingPath("/workbench")).toBe(false)
    expect(isOnboardingPath("/")).toBe(false)
  })

  test("Workbench and Onboarding are bare surfaces that skip instance bootstrap", () => {
    expect(isBareSurfacePath("/workbench")).toBe(true)
    expect(isBareSurfacePath("/onboarding")).toBe(true)
    expect(shouldBootstrapInstance("/workbench")).toBe(false)
    expect(shouldBootstrapInstance("/onboarding")).toBe(false)
  })

  test("ordinary Space routes bootstrap the instance queries", () => {
    expect(isBareSurfacePath("/")).toBe(false)
    expect(shouldBootstrapInstance("/")).toBe(true)
    expect(shouldBootstrapInstance("/space/abc/session/def")).toBe(true)
  })

  test("global config stays disabled only on the pre-Home Onboarding surface", () => {
    expect(shouldBootstrapGlobalConfig("/onboarding")).toBe(false)
    expect(shouldBootstrapGlobalConfig("/workbench")).toBe(true)
    expect(shouldBootstrapGlobalConfig("/")).toBe(true)
  })
})
