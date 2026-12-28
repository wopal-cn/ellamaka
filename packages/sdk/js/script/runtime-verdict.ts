/**
 * Verdict contract shared by the packaged verification entry and its test.
 *
 * Kept in its own module so the assertion can be exercised directly: a probe
 * result that omits or fails any capability must be rejected here.
 */
export function assertRuntimeProbe(label: string, stdout: string): void {
  const text = stdout.trim()
  let result: Record<string, unknown>
  try {
    result = JSON.parse(text.slice(text.lastIndexOf("\n") + 1))
  } catch {
    throw new Error(`${label} did not print a JSON verdict: ${stdout}`)
  }
  const check = (condition: boolean, message: string) => {
    if (!condition) throw new Error(`${label} ${message}: ${stdout}`)
  }
  check(result.created === "0c0d48ed-7292-491d-b4ce-0f881171cab1", "did not create the delivery node")
  check(result.plans === 1 && result.hasPlan === true, "did not link the active delivery")
  check(result.planDocument === true, "did not read the plan document")
  check(result.proposals === 1, "did not read the proposal")
  check(
    result.proposalVersion === "commit" || result.proposalVersion === "content",
    "did not read a proposal source version",
  )
  check(result.issued === 1, "did not read the controlled issue")
  check(result.issueTitle === "Controlled issue", "did not read the issue detail")
  check(result.matched === true, "did not match the node in df.status")
  check(result.spaces === 1, "legacy space.list smoke failed")
  check(result.ontologies === 1, "did not read the ontology list")
  check(result.preAborted === true, "did not reject a pre-aborted request with AbortError")
  check(result.inFlightAborted === true, "did not keep the Worker healthy after in-flight abort")
  check(result.setupRejected === "LOCAL_OPERATION_UNSUPPORTED", "did not reject Setup on local transport")
  check(result.issueError === "ISSUE_REMOTE_FAILED", "did not propagate controlled GitHub error")
  check(result.removed === 0, "did not remove the delivery")
  check(result.disposedRejected === "LocalClientDisposed", "did not reject requests after dispose")
}
