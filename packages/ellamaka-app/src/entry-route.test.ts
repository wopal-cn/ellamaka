import { describe, expect, test } from "bun:test"
import {
  classifyEntryPath,
  entryTarget,
  isRootEntryPath,
  rootEntrySearch,
  ONBOARDING_ENTRY_PATH,
  WORKBENCH_ENTRY_PATH,
} from "./entry-route"

describe("entry path classification", () => {
  test("only Onboarding and Workbench are stages", () => {
    expect(classifyEntryPath("/onboarding")).toBe("onboarding")
    expect(classifyEntryPath("/Onboarding/")).toBe("onboarding")
    expect(classifyEntryPath("/workbench")).toBe("workbench")
    expect(classifyEntryPath("/WORKBENCH")).toBe("workbench")
  })

  test("the root, the Desktop neutral route and retired directory routes are entries", () => {
    expect(classifyEntryPath("/")).toBe("entry")
    expect(classifyEntryPath("/startup")).toBe("entry")
    expect(classifyEntryPath("/onboarding/home")).toBe("entry")
    expect(classifyEntryPath("/onboarding-old")).toBe("entry")
    expect(classifyEntryPath("/workbench/anything")).toBe("entry")
    expect(classifyEntryPath("/workbench-old")).toBe("entry")
    expect(classifyEntryPath("/b64dir")).toBe("entry")
    expect(classifyEntryPath("/b64dir/session")).toBe("entry")
    expect(classifyEntryPath("/b64dir/session/ses_1")).toBe("entry")
  })
})

describe("entry target", () => {
  test("completed Setup lands on Workbench", () => {
    expect(entryTarget({ locked: true, completed: true })).toBe(WORKBENCH_ENTRY_PATH)
  })

  test("incomplete Setup keeps initialization first", () => {
    expect(entryTarget({ locked: true, completed: false })).toBe(ONBOARDING_ENTRY_PATH)
    expect(entryTarget({ locked: false, completed: true })).toBe(ONBOARDING_ENTRY_PATH)
    expect(entryTarget({ locked: false, completed: false })).toBe(ONBOARDING_ENTRY_PATH)
  })
})

describe("root entry query forwarding", () => {
  test("recognises only the exact root path", () => {
    expect(isRootEntryPath("/")).toBe(true)
    expect(isRootEntryPath("/startup")).toBe(false)
    expect(isRootEntryPath("/b64dir")).toBe(false)
  })

  test("forwards the session deep link unchanged", () => {
    expect(rootEntrySearch("?session=ses_1")).toBe("?session=ses_1")
    expect(rootEntrySearch("session=ses_1")).toBe("?session=ses_1")
  })

  test("keeps repeated session parameters so Workbench's own parser decides", () => {
    expect(rootEntrySearch("?session=a&session=b")).toBe("?session=a&session=b")
  })

  test("never propagates credentials or arbitrary parameters", () => {
    expect(rootEntrySearch("?auth_token=secret")).toBe("")
    expect(rootEntrySearch("?redirect=https://example.com")).toBe("")
    expect(rootEntrySearch("?session=ses_1&auth_token=secret")).toBe("?session=ses_1")
    expect(rootEntrySearch("")).toBe("")
  })
})
