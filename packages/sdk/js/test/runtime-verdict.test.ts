import { describe, expect, test } from "bun:test"
import { assertRuntimeProbe } from "../script/runtime-verdict"

const passed = {
  created: "0c0d48ed-7292-491d-b4ce-0f881171cab1",
  plans: 1,
  hasPlan: true,
  planDocument: true,
  proposals: 1,
  proposalVersion: "content",
  issued: 1,
  issueTitle: "Controlled issue",
  issueError: "ISSUE_REMOTE_FAILED",
  matched: true,
  spaces: 1,
  ontologies: 1,
  setupRejected: "LOCAL_OPERATION_UNSUPPORTED",
  preAborted: true,
  inFlightAborted: true,
  removed: 0,
  disposedRejected: "LocalClientDisposed",
}
const verdict = (value: Record<string, unknown>) => JSON.stringify(value)

describe("runtime verdict", () => {
  test("accepts a complete result", () => {
    expect(() => assertRuntimeProbe("probe", verdict(passed))).not.toThrow()
  })

  test("rejects a failed Issue read even when everything else looks right", () => {
    // The exact shape a broken GitHub path produces: `issued: -1`.
    expect(() => assertRuntimeProbe("probe", verdict({ ...passed, issued: -1 }))).toThrow(/controlled issue/)
  })

  test("rejects a missing Issue title", () => {
    expect(() => assertRuntimeProbe("probe", verdict({ ...passed, issueTitle: null }))).toThrow(/issue detail/)
  })

  test("rejects a result that dropped the legacy smoke", () => {
    expect(() => assertRuntimeProbe("probe", verdict({ ...passed, spaces: -1 }))).toThrow(/space\.list/)
  })

  test("rejects an unreadable proposal version", () => {
    expect(() => assertRuntimeProbe("probe", verdict({ ...passed, proposalVersion: null }))).toThrow(/source version/)
  })

  test("rejects missing abort or dispose assertions", () => {
    expect(() => assertRuntimeProbe("probe", verdict({ ...passed, preAborted: false }))).toThrow(/pre-aborted/)
    expect(() => assertRuntimeProbe("probe", verdict({ ...passed, inFlightAborted: false }))).toThrow(/in-flight abort/)
    expect(() => assertRuntimeProbe("probe", verdict({ ...passed, disposedRejected: null }))).toThrow(/after dispose/)
  })

  test("rejects missing error propagation assertions", () => {
    expect(() => assertRuntimeProbe("probe", verdict({ ...passed, setupRejected: null }))).toThrow(/Setup/)
    expect(() => assertRuntimeProbe("probe", verdict({ ...passed, issueError: null }))).toThrow(/GitHub error/)
  })

  test("rejects output that is not a verdict at all", () => {
    expect(() => assertRuntimeProbe("probe", "plain text")).toThrow(/JSON verdict/)
  })
})
