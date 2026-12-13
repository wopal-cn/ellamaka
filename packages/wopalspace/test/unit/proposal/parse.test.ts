import { describe, expect, it } from "bun:test"
import { parseProposal } from "../../../src/proposal/parse"

describe("proposal document identity", () => {
  it("reads title, status and delivery from the header", () => {
    expect(
      parseProposal(
        "# Proposal\n\nStatus: approved\n\n- **Class**: architecture\n- **Delivery**: plan\n\n## Problem\nbody\n",
        "architecture",
      ),
    ).toEqual({ title: "Proposal", status: "approved", class: "architecture", delivery: "plan" })
  })
  it("rejects conflicting class and missing or duplicate status", () => {
    for (const text of [
      "# Proposal\n\n## Problem\n",
      "# Proposal\nStatus: approved\nStatus: draft\n",
      "# Proposal\nStatus: approved\n- **Class**: feature\n",
    ])
      expect(() => parseProposal(text, "architecture")).toThrow()
  })
})
