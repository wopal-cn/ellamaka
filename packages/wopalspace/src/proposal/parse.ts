export type ProposalErrorCode =
  | "PROPOSAL_SCOPE_INVALID"
  | "PROPOSAL_PATH_ESCAPE"
  | "PROPOSAL_NOT_FOUND"
  | "PROPOSAL_AMBIGUOUS"
  | "PROPOSAL_FORMAT_INVALID"
export class ProposalError extends Error {
  constructor(
    readonly code: ProposalErrorCode,
    message: string,
  ) {
    super(message)
    this.name = "ProposalError"
  }
}
export function parseProposal(
  document: string,
  proposalClass: string,
): { title: string; status: string; class: string; delivery?: string } {
  const lines = document.split(/\r?\n/)
  let title: string | undefined,
    status: string | undefined,
    declaredClass: string | undefined,
    delivery: string | undefined,
    fence: string | undefined
  for (const line of lines) {
    const marker = line.match(/^\s{0,3}(`{3,}|~{3,})/)
    if (fence) {
      if (marker?.[1]?.[0] === fence) fence = undefined
      continue
    }
    if (marker) {
      fence = marker[1]?.[0]
      continue
    }
    if (!title) {
      title = line.match(/^#\s+(.+?)\s*$/)?.[1]
      continue
    }
    if (/^##\s/.test(line)) break
    const state = line.match(/^Status:\s*(\S.*?)\s*$/)
    if (state) {
      if (status !== undefined) throw new ProposalError("PROPOSAL_FORMAT_INVALID", "Duplicate proposal status")
      status = state[1]
    }
    const meta = line.match(/^- \*\*(Class|Delivery)\*\*:\s*(.*?)\s*$/)
    if (meta?.[1] === "Class") {
      if (declaredClass !== undefined) throw new ProposalError("PROPOSAL_FORMAT_INVALID", "Duplicate proposal class")
      declaredClass = meta[2]
    }
    if (meta?.[1] === "Delivery") {
      if (delivery !== undefined) throw new ProposalError("PROPOSAL_FORMAT_INVALID", "Duplicate proposal delivery")
      delivery = meta[2]
    }
  }
  if (!title || !status || (declaredClass !== undefined && declaredClass !== proposalClass))
    throw new ProposalError("PROPOSAL_FORMAT_INVALID", "Invalid proposal header")
  return { title, status, class: proposalClass, ...(delivery ? { delivery } : {}) }
}
