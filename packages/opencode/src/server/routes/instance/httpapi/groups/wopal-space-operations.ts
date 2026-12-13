import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/unstable/httpapi"
import { described } from "./metadata"

// ===========================================================================
// Public errors are shared with the trusted-local Worker composition.
// ===========================================================================

export {
  WopalSpaceConflictError,
  WopalSpaceForbiddenError,
  WopalSpaceNotFoundError,
  WopalSpaceOperationError,
  WopalSpaceRequestError,
  WopalSpaceErrors,
} from "../wopal-space-errors"
import { WopalSpaceErrors } from "../wopal-space-errors"

// ===========================================================================
// Shared domain result schemas
// ===========================================================================

const Mode = Schema.Literals(["fork", "clone"])

const RepositoryFacts = Schema.Struct({
  available: Schema.Boolean,
  readable: Schema.Boolean,
  branch: Schema.optional(Schema.String),
  head: Schema.optional(Schema.String),
  dirty: Schema.Boolean,
  changes: Schema.Array(Schema.String),
  branches: Schema.Array(Schema.String),
  diagnostic: Schema.optional(Schema.String),
})

const FileDiff = Schema.Struct({
  path: Schema.String,
  status: Schema.Literals(["added", "modified", "deleted"]),
})

const FlowAnalysis = Schema.Struct({
  label: Schema.String,
  fromBranch: Schema.String,
  toBranch: Schema.String,
  kind: Schema.Literals(["merge", "push", "contribute"]),
  historyState: Schema.Literals([
    "same",
    "source-ancestor",
    "target-ancestor",
    "diverged",
    "no-common-base",
    "unavailable",
  ]),
  sourceAhead: Schema.NullOr(Schema.Number),
  targetAhead: Schema.NullOr(Schema.Number),
  contentState: Schema.Literals(["aligned", "changes", "conflict", "unknown"]),
  fileDiffs: Schema.Array(FileDiff),
  conflictFiles: Schema.Array(Schema.String),
  requiredAction: Schema.Literals([
    "none",
    "fast-forward",
    "merge-content",
    "reconcile-history",
    "push",
    "contribute",
    "sync-first",
    "blocked",
  ]),
})

const OntologySpaceReference = Schema.Struct({
  name: Schema.String,
  path: Schema.String,
  branch: Schema.String,
  type: Schema.String,
  ontology: Schema.String,
})

const OntologySummary = Schema.Struct({
  name: Schema.String,
  mode: Mode,
  path: Schema.String,
  remote: Schema.String,
  upstream: Schema.optional(Schema.String),
  available: Schema.Boolean,
  repo: RepositoryFacts,
  spaces: Schema.Array(OntologySpaceReference),
})

const OntologyListResult = Schema.Struct({
  items: Schema.Array(OntologySummary),
  total: Schema.Number,
})

const OntologyInspectResult = Schema.Struct({
  name: Schema.String,
  mode: Mode,
  path: Schema.String,
  remote: Schema.String,
  available: Schema.Boolean,
  spaces: Schema.Array(OntologySpaceReference),
  repo: RepositoryFacts,
  localRepo: Schema.String,
  remoteRepo: Schema.String,
  upstreamRepo: Schema.optional(Schema.String),
  repository: RepositoryFacts,
  downstream: Schema.Array(FlowAnalysis),
  upstream: Schema.Array(FlowAnalysis),
})

const ContributionPullRequest = Schema.Struct({
  number: Schema.Number,
  url: Schema.String,
  state: Schema.Literals(["open", "merged", "closed"]),
  headSha: Schema.optional(Schema.String),
  headMatchesBranch: Schema.Boolean,
})

const ContributionEntry = Schema.Struct({
  branch: Schema.String,
  origins: Schema.Array(Schema.Literals(["local", "remote"])),
  worktreePath: Schema.optional(Schema.String),
  localHead: Schema.optional(Schema.String),
  remoteHead: Schema.optional(Schema.String),
  pr: Schema.optional(ContributionPullRequest),
  prLookup: Schema.Literals(["found", "missing", "failed"]),
  diagnostic: Schema.optional(Schema.String),
})

const RefreshPhase = Schema.Struct({
  status: Schema.Literals(["ok", "failed", "unavailable"]),
  ok: Schema.Boolean,
  diagnostics: Schema.Array(Schema.String),
  error: Schema.optional(
    Schema.Struct({
      code: Schema.String,
      message: Schema.String,
      suggestion: Schema.optional(Schema.String),
    }),
  ),
})

const RefreshResult = Schema.Struct({
  git: Schema.Struct({
    status: Schema.Literals(["ok", "failed", "unavailable"]),
    ok: Schema.Boolean,
    diagnostics: Schema.Array(Schema.String),
    error: Schema.optional(
      Schema.Struct({
        code: Schema.String,
        message: Schema.String,
        suggestion: Schema.optional(Schema.String),
      }),
    ),
    remotes: Schema.Record(
      Schema.String,
      Schema.Struct({ status: Schema.Literals(["ok", "failed"]), error: Schema.optional(Schema.String) }),
    ),
  }),
  pr: RefreshPhase,
  contributions: Schema.Array(ContributionEntry),
  inspection: OntologyInspectResult,
})

const InstallResult = Schema.Struct({
  name: Schema.String,
  mode: Mode,
  path: Schema.String,
  remote: Schema.String,
  upstream: Schema.String,
  status: Schema.Literals(["created", "reused", "upgraded"]),
})

const SyncStep = Schema.Struct({
  step: Schema.String,
  action: Schema.Literals(["skipped", "fast-forwarded", "merged", "reconciled", "pushed", "conflict", "failed"]),
  fileDiffs: Schema.optional(Schema.Array(FileDiff)),
  conflictFiles: Schema.optional(Schema.Array(Schema.String)),
  summary: Schema.optional(Schema.String),
})

const OntologySyncResult = Schema.Struct({
  steps: Schema.Array(SyncStep),
  pushed: Schema.Boolean,
  pushErrors: Schema.optional(Schema.Array(Schema.Struct({ branch: Schema.String, message: Schema.String }))),
})

const OntologyCapabilityResult = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      kind: Schema.Literals(["agents", "skills", "rules", "commands", "plugins"]),
      name: Schema.String,
      description: Schema.String,
    }),
  ),
  total: Schema.Number,
})

const RegisteredSpace = Schema.Struct({
  name: Schema.String,
  displayName: Schema.String,
  path: Schema.String,
  ontology: Schema.optional(Schema.String),
  branch: Schema.String,
  type: Schema.String,
  createdAt: Schema.optional(Schema.String),
})

const SpaceFacts = Schema.Struct({
  present: Schema.Boolean,
  snapshot: Schema.Literals(["ok", "missing", "invalid"]),
  worktree: Schema.Boolean,
  mismatch: Schema.Array(Schema.String),
})

const SpaceListResult = Schema.Struct({
  items: Schema.Array(Schema.Struct({ ...RegisteredSpace.fields, facts: SpaceFacts })),
  total: Schema.Number,
})

const SpaceResolveResult = Schema.Struct({
  name: Schema.String,
  path: Schema.String,
  space: RegisteredSpace,
  source: Schema.Literals(["name", "directory"]),
})

const SpaceFilesListResult = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      path: Schema.String,
      absolute: Schema.String,
      type: Schema.Literals(["file", "directory"]),
      ignored: Schema.Boolean,
    }),
  ),
  total: Schema.Number,
})

const SpaceFileContent = Schema.Struct({
  type: Schema.Literals(["text", "binary"]),
  content: Schema.String,
  encoding: Schema.optional(Schema.Literal("base64")),
  mimeType: Schema.optional(Schema.String),
})

// --- Development flow and read-only query schemas ---------------------------

function documented<S extends Schema.Top>(schema: S, description: string, example?: S["Type"]): S {
  return schema.annotate({ description, ...(example !== undefined ? { examples: [example] } : {}) }) as S
}

const demoNode = "403be602-07be-4084-95e7-dcaae416a314"
const demoRevision = "720ca8b1-8c06-4597-8e5d-81ff9b36fc7e"
const demoCommit = "54df5aa78f16d63882fd995ac55f87cf880754ba"
const demoProject = "projects/app"
const demoPlan = "2026-12-02-add-export"
const demoIssue = "issue:github.com/acme/app#42"
const flowSpace = { name: documented(Schema.String, "Registered Space name, not a filesystem path.", "demo-space") }
const flowId = documented(Schema.String, "UUID identifying one delivery in this Space.", demoNode)
const flowTitle = documented(Schema.String, "Human-readable title of the delivery.", "Add CSV export")
const projectId = documented(
  Schema.String,
  "Registered project ID such as projects/app, or .wopal for the ontology.",
  demoProject,
)
const issueProjectId = documented(
  Schema.String,
  "Registered project ID such as projects/app; .wopal is not supported for Issue queries.",
  demoProject,
)
const targetBranch = documented(Schema.NullOr(Schema.String), "Delivery target branch; null until selected.", "main")
const planIds = documented(Schema.Array(Schema.String), "Linked Plan names without .md; empty for direct delivery.", [
  demoPlan,
])
const workflowMode = documented(
  Schema.Literals(["direct", "plan"]),
  "Whether this delivery is direct or governed by a Plan.",
  "plan",
)
const graphRevision = documented(
  Schema.NullOr(Schema.String),
  "Opaque revision of the returned snapshot; null before the Graph exists.",
  demoRevision,
)
const expectedRevision = documented(
  Schema.NullOr(Schema.String),
  "Revision from df.status or the last successful write; null only for an uninitialized Graph.",
  demoRevision,
)
const confirmWrite = documented(Schema.Boolean, "Must be true to write; false is rejected and is not a preview.", true)
const reviewCommit = documented(
  Schema.NullOr(Schema.String),
  "Exact commit under review, or null before review starts.",
  demoCommit,
)
const FlowStatus = documented(
  Schema.Literals(["pending", "implementing", "validating", "done"]),
  "Current delivery stage.",
  "pending",
)
const FlowSource = documented(
  Schema.Struct({
    kind: documented(
      Schema.Literals(["proposal", "issue", "request"]),
      "Source category; .wopal requires proposal and Plan deliveries cannot use request.",
      "issue",
    ),
    locator: documented(
      Schema.String,
      "Source identity: proposal:<projectId>:<proposalName>, issue:github.com/<owner>/<repo>#<number>, or request:<id>.",
      demoIssue,
    ),
  }),
  "Immutable authority for the delivery.",
)
const FlowResult = Schema.Struct({
  status: documented(Schema.Literals(["passed", "failed"]), "Recorded verdict.", "passed"),
  note: documented(
    Schema.optionalKey(Schema.String),
    "Optional explanation or evidence reference.",
    "Export checks passed",
  ),
})
const FlowWorktree = Schema.Struct({
  relativePath: documented(
    Schema.String,
    "Space-relative path of the registered project or its isolated worktree.",
    ".worktrees/app-add-export",
  ),
  branch: documented(Schema.String, "Branch checked out in this worktree.", "app-add-export"),
  baseCommit: documented(Schema.String, "Git object ID used as the delivery baseline.", demoCommit),
})
const FlowDelivery = Schema.Struct({
  outcome: documented(Schema.Literals(["merged", "pr", "no-change"]), "How the delivery concluded.", "merged"),
  landedCommit: documented(
    Schema.optionalKey(Schema.NullOr(Schema.String)),
    "Landed Git commit SHA (40 hex characters). Required for merged, optional or null for pr, and omitted or null for no-change.",
    demoCommit,
  ),
  prUrl: documented(
    Schema.optionalKey(Schema.String),
    "Pull request URL; required for a pr outcome.",
    "https://github.com/acme/app/pull/43",
  ),
  note: documented(
    Schema.optionalKey(Schema.String),
    "Optional explanation of the delivery outcome.",
    "Merged to main",
  ),
})
const worktree = documented(Schema.NullOr(FlowWorktree), "Worktree identity; null before assignment.")
const reviewResult = documented(Schema.NullOr(FlowResult), "Review verdict, or null when not recorded.")
const userAcceptance = documented(Schema.NullOr(FlowResult), "User acceptance verdict, or null when not recorded.")
const delivery = documented(Schema.NullOr(FlowDelivery), "Final delivery outcome, or null before it is recorded.")
const FlowNode = Schema.Struct({
  id: flowId,
  title: flowTitle,
  projectId,
  workflowMode,
  source: FlowSource,
  planIds,
  targetBranch,
  worktree,
  status: FlowStatus,
  reviewCommit,
  reviewResult,
  userAcceptance,
  delivery,
})
const edgeFrom = documented(Schema.String, "UUID of the prerequisite delivery.", demoNode)
const edgeTo = documented(
  Schema.String,
  "UUID of the delivery that depends on the prerequisite.",
  "45df47d8-7199-48d7-8aa2-ccb4e3adc6cb",
)
const edgeReason = documented(Schema.String, "Why the dependent delivery must wait.", "Needs the export schema")
const groupId = documented(Schema.String, "Group identifier within this Graph.", "export-release")
const FlowGroup = Schema.Struct({
  id: groupId,
  title: documented(Schema.String, "Display title of the group.", "Export release"),
  goal: documented(Schema.String, "Shared outcome of the member deliveries.", "Ship CSV export"),
  members: documented(
    Schema.Array(
      Schema.Struct({
        nodeId: flowId,
        responsibility: documented(
          Schema.String,
          "What this member contributes to the group goal.",
          "Implement the export API",
        ),
      }),
    ),
    "Deliveries in the group; membership does not imply any dependency edge.",
  ),
})
const FlowGraph = documented(
  Schema.Struct({
    schema: documented(Schema.Literal("wopal-flow-graph/v1"), "Graph format identifier."),
    space: flowSpace.name,
    revision: graphRevision,
    nodes: documented(Schema.Array(FlowNode), "All delivery nodes, independent of any status query filter."),
    edges: documented(
      Schema.Array(Schema.Struct({ from: edgeFrom, to: edgeTo, reason: edgeReason })),
      "Directed prerequisite links.",
    ),
    groups: documented(Schema.Array(FlowGroup), "Named delivery groups."),
  }),
  "Complete Graph snapshot for the registered Space.",
  {
    schema: "wopal-flow-graph/v1",
    space: "demo-space",
    revision: demoRevision,
    edges: [],
    groups: [],
    nodes: [
      {
        id: demoNode,
        title: "Add CSV export",
        projectId: demoProject,
        workflowMode: "plan",
        source: { kind: "issue", locator: demoIssue },
        planIds: [],
        targetBranch: null,
        worktree: null,
        status: "pending",
        reviewCommit: null,
        reviewResult: null,
        userAcceptance: null,
        delivery: null,
      },
    ],
  },
)
/**
 * A node patch carries only mutable fields. StructWithRest preserves unknown
 * keys so the domain rejects the transaction instead of silently dropping them.
 */
const FlowPatch = documented(
  Schema.StructWithRest(
    Schema.Struct({
      title: documented(
        Schema.optionalKey(flowTitle),
        "Replacement title; omit to leave unchanged.",
        "Add downloadable CSV export",
      ),
      targetBranch: documented(
        Schema.optionalKey(targetBranch),
        "Set or clear the target branch; omit to leave unchanged.",
      ),
      worktree: documented(Schema.optionalKey(worktree), "Set or clear worktree identity; omit to leave unchanged."),
      planIds: documented(Schema.optionalKey(planIds), "Replace the full linked Plan list; omit to leave unchanged."),
      status: documented(Schema.optionalKey(FlowStatus), "New delivery stage; must follow the allowed transitions."),
      reviewCommit: documented(
        Schema.optionalKey(reviewCommit),
        "Set or clear the reviewed commit; omit to leave unchanged.",
      ),
      reviewResult: documented(
        Schema.optionalKey(reviewResult),
        "Set or clear the review verdict; omit to leave unchanged.",
      ),
      userAcceptance: documented(
        Schema.optionalKey(userAcceptance),
        "Set or clear the acceptance verdict; omit to leave unchanged.",
      ),
      delivery: documented(Schema.optionalKey(delivery), "Set or clear the final outcome; omit to leave unchanged."),
    }),
    [Schema.Record(Schema.String, Schema.Unknown)],
  ),
  "Mutable node fields. Omitted fields are unchanged; explicit null clears only nullable fields.",
)
const FlowChange = Schema.Union([
  Schema.Struct({
    op: documented(Schema.Literal("node.patch"), "Change mutable fields on one existing delivery."),
    id: flowId,
    patch: FlowPatch,
  }),
  Schema.Struct({
    op: documented(Schema.Literal("edge.add"), "Add a prerequisite edge."),
    from: edgeFrom,
    to: edgeTo,
    reason: edgeReason,
  }),
  Schema.Struct({
    op: documented(Schema.Literal("edge.remove"), "Remove an existing prerequisite edge."),
    from: edgeFrom,
    to: edgeTo,
  }),
  Schema.Struct({
    op: documented(Schema.Literal("group.set"), "Create a group or replace its full contents by ID."),
    group: documented(FlowGroup, "Complete group definition, including every member."),
  }),
  Schema.Struct({
    op: documented(Schema.Literal("group.remove"), "Remove a group without removing its deliveries."),
    id: groupId,
  }),
])
const FlowCreateResult = Schema.Struct({
  graph: FlowGraph,
  revision: graphRevision,
  nodeId: flowId,
  alreadyExists: documented(
    Schema.Boolean,
    "True when the immutable identity already existed and nothing was written.",
    false,
  ),
})
const FlowUpdateResult = Schema.Struct({
  graph: FlowGraph,
  revision: graphRevision,
  changed: documented(Schema.Boolean, "True when the patch changed the Graph and produced a new revision.", true),
})
const FlowRemoveResult = documented(
  Schema.Struct({
    graph: FlowGraph,
    revision: graphRevision,
    removedNodeId: documented(Schema.String, "UUID of the removed delivery.", demoNode),
  }),
  "Graph after the delivery was removed.",
  {
    graph: {
      schema: "wopal-flow-graph/v1",
      space: "demo-space",
      revision: demoRevision,
      nodes: [],
      edges: [],
      groups: [],
    },
    revision: demoRevision,
    removedNodeId: demoNode,
  },
)
const FlowStatusResult = Schema.Struct({
  graph: FlowGraph,
  revision: graphRevision,
  matchedNodeIds: documented(Schema.Array(Schema.String), "UUIDs of deliveries matching every supplied filter.", [
    demoNode,
  ]),
  unsatisfiedNodeIds: documented(
    Schema.Array(Schema.String),
    "Matched deliveries with at least one prerequisite not yet done.",
  ),
})
const GraphError = Schema.Struct({
  code: documented(Schema.String, "Stable code for the reported failure.", "DF_GRAPH_INVALID"),
  message: documented(Schema.String, "Human-readable diagnostic, not a branching key.", "Flow Graph could not be read"),
  suggestion: documented(
    Schema.optionalKey(Schema.String),
    "Optional recovery hint.",
    "Check the Graph in the registered Space",
  ),
})
const ActiveDelivery = Schema.Struct({
  id: flowId,
  title: flowTitle,
  status: FlowStatus,
  workflowMode,
  targetBranch,
})
const QueryFailure = Schema.Struct({
  scope: documented(
    Schema.Literals(["project", "product", "repository", "document"]),
    "Kind of scope that could not be read.",
    "repository",
  ),
  target: documented(Schema.String, "Identifier or Space-relative path of the failed scope.", "github.com/acme/app"),
  error: documented(GraphError, "Failure for this scope; other results remain usable."),
})
const GraphEnvelope = {
  graphStatus: documented(
    Schema.Literals(["ok", "missing", "corrupted"]),
    "Whether delivery links could be resolved; missing or corrupted leaves entity results unlinked.",
    "ok",
  ),
  graphError: documented(Schema.optionalKey(GraphError), "Diagnostic when the Graph could not be read."),
}
const repositoryKey = documented(
  Schema.String,
  "Registered GitHub repository identity as github.com/<owner>/<repo>, without a scheme.",
  "github.com/acme/app",
)
const RepositoryIdentity = Schema.Struct({
  host: documented(Schema.Literal("github.com"), "GitHub host for this repository."),
  owner: documented(Schema.String, "GitHub account or organization owning the repository.", "acme"),
  repo: documented(Schema.String, "GitHub repository name.", "app"),
})
const activeDeliveries = documented(
  Schema.Array(ActiveDelivery),
  "Non-done Flow Graph deliveries linked to this entity.",
)
const issueTitle = "Add CSV export"
const issueSummaryExample = {
  repository: { host: "github.com" as const, owner: "acme", repo: "app" },
  projectIds: [demoProject],
  number: 42,
  title: issueTitle,
  state: "open",
  labels: ["enhancement"],
  updatedAt: "2026-12-02T10:00:00Z",
  url: "https://github.com/acme/app/issues/42",
  activeDeliveries: [],
}
const IssueSummary = documented(
  Schema.Struct({
    repository: documented(RepositoryIdentity, "Canonical repository that owns the Issue."),
    projectIds: documented(Schema.Array(Schema.String), "Registered projects that resolve to this repository.", [
      demoProject,
    ]),
    number: documented(Schema.Int, "Issue number within the repository.", 42),
    title: documented(Schema.String, "Issue title from GitHub.", issueTitle),
    state: documented(Schema.String, "Current GitHub Issue state.", "open"),
    labels: documented(Schema.Array(Schema.String), "GitHub label names.", ["enhancement"]),
    updatedAt: documented(Schema.String, "Last update timestamp reported by GitHub.", "2026-12-02T10:00:00Z"),
    url: documented(Schema.String, "Browser URL of the GitHub Issue.", issueSummaryExample.url),
    activeDeliveries,
  }),
  "One GitHub Issue, excluding pull requests.",
  issueSummaryExample,
)
const IssueDetail = Schema.Struct({
  ...IssueSummary.fields,
  body: documented(Schema.String, "Issue body as Markdown.", "Add a CSV export to the reports page."),
  createdAt: documented(Schema.String, "Creation timestamp reported by GitHub.", "2026-12-02T09:00:00Z"),
  closedAt: documented(Schema.optionalKey(Schema.NullOr(Schema.String)), "Closure timestamp, or null if still open."),
  ...GraphEnvelope,
})
const failures = documented(
  Schema.Array(QueryFailure),
  "Per-scope failures returned alongside successful items; inspect even on HTTP 200.",
)
const IssueListResult = Schema.Struct({
  items: documented(Schema.Array(IssueSummary), "Issue page across deduplicated GitHub repositories.", [
    issueSummaryExample,
  ]),
  nextCursor: documented(
    Schema.NullOr(Schema.String),
    "Opaque cursor for the same scope, filters, and page size; null when exhausted.",
    null,
  ),
  failures,
  ...GraphEnvelope,
})
const planName = documented(Schema.String, "Plan filename stem without .md.", demoPlan)
const taskSummary = documented(
  Schema.Struct({
    total: documented(Schema.Int, "Number of declared Tasks.", 1),
    completed: documented(Schema.Int, "Number of Tasks marked Done.", 0),
  }),
  "Progress read from the Plan document, not from the Flow Graph.",
)
const planTaskExample = { id: "1", title: "Implement export", completed: false }
const PlanTask = Schema.Struct({
  id: documented(Schema.String, "Task identifier in the Plan heading.", "1"),
  title: documented(Schema.String, "Task title from the document.", planTaskExample.title),
  completed: documented(Schema.Boolean, "True when the Task's Done checkbox is checked.", false),
})
const PlanSummary = Schema.Struct({
  planName,
  projectId,
  path: documented(
    Schema.String,
    "Space-relative path of the Plan Markdown document.",
    `.wopal-space/plans/app/${demoPlan}.md`,
  ),
  title: documented(Schema.String, "Top-level Plan heading.", issueTitle),
  source: documented(Schema.String, "Exact Issue or Proposal locator declared in the Plan.", demoIssue),
  designSource: documented(
    Schema.optionalKey(Schema.String),
    "Design Source value, when declared by the Plan.",
    "docs/DESIGN-export.md",
  ),
  taskSummary,
  activeDeliveries,
})
const PlanDetail = Schema.Struct({
  ...PlanSummary.fields,
  document: documented(
    Schema.String,
    "Complete Plan Markdown text.",
    `# Add CSV export\n\n- **Format**: wopal-plan/v1\n- **Project ID**: ${demoProject}\n- **Source**: ${demoIssue}\n\n## Tasks\n\n### Task 1: Implement export\n\n- [ ] Done`,
  ),
  tasks: documented(Schema.Array(PlanTask), "Tasks parsed in document order.", [planTaskExample]),
  ...GraphEnvelope,
})
const PageFields = {
  total: documented(Schema.Int, "Count of successfully read items matching the filters before pagination.", 0),
  offset: documented(Schema.Int, "Zero-based offset applied to these results.", 0),
  limit: documented(Schema.Int, "Applied page size.", 50),
  hasMore: documented(Schema.Boolean, "True if more matching items remain after this page.", false),
  failures,
  ...GraphEnvelope,
}
const PlanListResult = Schema.Struct({
  items: documented(Schema.Array(PlanSummary), "Plan summaries in project and Plan name order."),
  ...PageFields,
})
const ProposalSourceVersion = documented(
  Schema.Union([
    Schema.Struct({
      kind: documented(Schema.Literal("commit"), "Version from a resolved Git commit."),
      ref: documented(Schema.String, "Git ref selected for this read.", "app-add-export"),
      sha: documented(Schema.String, "Resolved commit SHA.", demoCommit),
    }),
    Schema.Struct({
      kind: documented(Schema.Literal("content"), "Version derived from worktree document contents."),
      sha256: documented(Schema.String, "SHA-256 digest of the exact document bytes."),
    }),
  ]),
  "Version of the bytes returned: a Git commit or a content digest.",
)
const proposalName = documented(Schema.String, "Proposal filename stem including its date, without .md.", demoPlan)
const productId = documented(Schema.String, "Product directory ID under docs/products.", "reporting")
const proposalProjectId = documented(
  Schema.String,
  "Project ID or .wopal; use product to select the product scope.",
  demoProject,
)
const proposalClass = documented(Schema.String, "Proposal class, such as feature or architecture.", "feature")
const proposalStatus = documented(
  Schema.String,
  "Status declared in the Proposal header, not a workflow stage.",
  "approved",
)
const proposalLifecycle = documented(
  Schema.Literals(["proposed", "implemented", "rejected", "archived"]),
  "Lifecycle directory holding the Proposal.",
  "proposed",
)
const ProposalSummary = Schema.Struct({
  proposalName,
  projectId: documented(Schema.optionalKey(proposalProjectId), "Owning project scope when present."),
  productId: documented(Schema.optionalKey(productId), "Owning product ID for product proposals."),
  path: documented(
    Schema.String,
    "Space-relative path of the Proposal Markdown document.",
    `projects/app/docs/proposals/proposed/feature/${demoPlan}.md`,
  ),
  title: documented(Schema.String, "Top-level Proposal heading.", issueTitle),
  class: proposalClass,
  status: proposalStatus,
  lifecycle: proposalLifecycle,
  delivery: documented(
    Schema.optionalKey(Schema.String),
    "Delivery mode declared in the Proposal, when present.",
    "plan",
  ),
  sourceVersion: ProposalSourceVersion,
  activeDeliveries,
})
const ProposalDetail = Schema.Struct({
  ...ProposalSummary.fields,
  document: documented(
    Schema.String,
    "Complete Proposal Markdown text.",
    "# Add CSV export\n\nStatus: approved\nClass: feature\nDelivery: plan\n\n## Proposal\n\nAdd a CSV export to reports.",
  ),
  ...GraphEnvelope,
})
const ProposalListResult = Schema.Struct({
  items: documented(Schema.Array(ProposalSummary), "Proposal summaries ordered by scope and Proposal name."),
  ...PageFields,
})

function numericQuery(description: string, example: number) {
  return Schema.NumberFromString.pipe(Schema.annotateEncoded({ description, examples: [String(example)] }))
}
const pageSize = numericQuery("Maximum items per page, 1–100; defaults to 50.", 50)
const pageOffset = numericQuery("Zero-based offset; defaults to 0.", 0)
const proposalBranch = documented(
  Schema.String,
  "Optional Git branch for one project or .wopal; a non-default ref must identify an owned isolated worktree.",
  "app-add-export",
)
const graphAssociation =
  "A missing or unreadable Flow Graph leaves activeDeliveries empty and is reported separately in graphStatus (and graphError for read failures)."
type ErrorNotes = Record<number, Record<string, string>>
const graphReadErrors: ErrorNotes = {
  400: { DF_REFERENCE_INVALID: "The Graph location is inaccessible or escapes the Space." },
  409: { DF_GRAPH_INVALID: "The existing Graph cannot be read or is invalid; inspect it before attempting a write." },
}
const graphWriteErrors: ErrorNotes = {
  400: {
    DF_CONFIRM_REQUIRED: "confirm must be true.",
    DF_REFERENCE_INVALID: "A field, path or Graph reference is invalid.",
  },
  409: {
    DF_GRAPH_INVALID: graphReadErrors[409].DF_GRAPH_INVALID,
    DF_REVISION_CONFLICT: "The revision is stale; reread status before retrying.",
    DF_LOCK_BUSY: "Another writer owns the lock; retry against a fresh snapshot.",
  },
  500: { DF_WRITE_FAILED: "The Graph could not be saved or locked." },
}
const issueErrors: ErrorNotes = {
  400: { ISSUE_SCOPE_INVALID: "The requested scope, filters, cursor or Issue number are invalid." },
  403: { ISSUE_AUTH_REQUIRED: "The host needs working GitHub credentials for the requested repository." },
  404: { ISSUE_REPO_NOT_FOUND: "The project or its GitHub repository cannot be resolved." },
  409: { ISSUE_REPO_AMBIGUOUS: "The project does not resolve to a unique GitHub repository; specify a repository." },
  500: { ISSUE_REMOTE_FAILED: "The GitHub request failed or returned invalid data." },
}
const planErrors: ErrorNotes = {
  400: { PLAN_SCOPE_INVALID: "Project, Plan name or pagination is invalid." },
  403: { PLAN_PATH_ESCAPE: "The Plan path cannot be accessed inside its registered scope." },
  500: { PLAN_FORMAT_INVALID: "The selected Plan document or directory could not be read or parsed." },
}
const proposalErrors: ErrorNotes = {
  400: { PROPOSAL_SCOPE_INVALID: "Scope, branch, Proposal name or filters are invalid." },
  403: { PROPOSAL_PATH_ESCAPE: "The requested Proposal path escapes its permitted scope." },
  500: { PROPOSAL_FORMAT_INVALID: "The requested Proposal or branch content could not be read or parsed." },
}
function flowOperation(id: string, summary: string, description: string, ...notes: ErrorNotes[]) {
  return OpenApi.annotations({
    identifier: `wopalSpace.space.${id}`,
    summary,
    description,
    transform: (operation) => {
      const errors = [
        {
          400: { BadRequest: "Request decoding failed; inspect data.message." },
          404: { SPACE_NOT_FOUND: "No Space is registered under this name." },
          500: { WOPALSPACE_OPERATION_FAILED: "The host operation could not be completed." },
        },
        ...notes,
      ]
      for (const [status, response] of Object.entries(operation.responses ?? {})) {
        const codes = Object.fromEntries(
          errors.flatMap((item: ErrorNotes) => Object.entries(item[Number(status)] ?? {})),
        )
        const entries = Object.entries(codes)
        if (entries.length && response && typeof response === "object" && "description" in response)
          response.description = entries.map(([code, meaning]) => `- \`${code}\`: ${meaning}`).join("\n")
      }
      return operation
    },
  })
}

const SpaceProjectsResult = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      path: Schema.String,
      worktrees: Schema.Array(Schema.Struct({ path: Schema.String, branch: Schema.optional(Schema.String) })),
    }),
  ),
  total: Schema.Number,
})

const SpaceSearchResult = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      path: Schema.String,
      type: Schema.Literals(["dir", "repo", "file"]),
    }),
  ),
  total: Schema.Number,
  offset: Schema.Number,
  limit: Schema.Number,
  hasMore: Schema.Boolean,
})

const Description = Schema.Struct({
  text: Schema.String,
  source: Schema.Literals([
    "agents.frontmatter.description",
    "agents.first_paragraph",
    "readme.first_paragraph",
    "package.metadata.description",
  ]),
  confidence: Schema.Literals(["high", "medium"]),
  truncated: Schema.optional(Schema.Boolean),
  sourcePath: Schema.optional(Schema.String),
})

const SpaceScanResult = Schema.Struct({
  space: Schema.Struct({ name: Schema.String, path: Schema.String }),
  repositories: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      level: Schema.Literal("repo"),
      type: Schema.Literals(["repo", "worktree"]),
      remote: Schema.optional(Schema.String),
      ref: Schema.optional(Schema.String),
      description: Schema.optional(Schema.NullOr(Description)),
      agentsFile: Schema.optional(Schema.String),
    }),
  ),
  agentRules: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      role: Schema.Literal("module-rules"),
      repo: Schema.String,
      description: Schema.optional(Schema.NullOr(Description)),
      agentsFile: Schema.optional(Schema.String),
    }),
  ),
})

const SpaceSyncCommit = Schema.Struct({ sha: Schema.String, subject: Schema.String })

const PreparationFacts = Schema.Struct({
  status: Schema.Literals(["ready", "needs-preparation", "preparing", "busy", "degraded", "unknown"]),
  diagnostic: Schema.optional(Schema.String),
})

/** A complete worktree asset a caller can adopt through `space.capability.add`. */
const SpaceCapabilityCandidate = Schema.Struct({
  reference: Schema.String,
  path: Schema.String,
  kind: Schema.String,
  source: Schema.Literal("worktree"),
})

const SpaceStatusResult = Schema.Struct({
  space: Schema.Struct({
    name: Schema.String,
    path: Schema.String,
    branch: Schema.String,
    type: Schema.String,
  }),
  sync: Schema.Struct({
    contributions: Schema.Array(SpaceSyncCommit),
    behindCount: Schema.Number,
    behindCommits: Schema.Array(SpaceSyncCommit),
    mergePrediction: Schema.Literals(["clean", "conflict"]),
    conflictFiles: Schema.Array(Schema.String),
  }),
  assembly: Schema.Struct({
    schema: Schema.String,
    ontology: Schema.String,
    sparseConsistent: Schema.NullOr(Schema.Boolean),
    sparseViolations: Schema.Array(
      Schema.Struct({ path: Schema.String, form: Schema.Literals(["stranded", "drifted"]) }),
    ),
    defaults: Schema.Array(Schema.String),
    legacy: Schema.optional(
      Schema.Struct({
        version: Schema.Literal(2),
        privateCount: Schema.Number,
        writable: Schema.Boolean,
      }),
    ),
  }),
  selection: Schema.Struct({
    include: Schema.Array(Schema.String),
    exclude: Schema.Array(Schema.String),
  }),
  candidates: Schema.Array(SpaceCapabilityCandidate),
  unregistered: Schema.Array(Schema.String),
  rootState: Schema.optional(
    Schema.Struct({
      tracked: Schema.Boolean,
      pendingChanges: Schema.Boolean,
      lastCommit: Schema.optional(SpaceSyncCommit),
    }),
  ),
  remote: Schema.optional(Schema.Struct({ ahead: Schema.Number, behind: Schema.Number })),
  dirtyCount: Schema.Number,
  preparation: PreparationFacts,
})

const SpaceSyncResult = Schema.Struct({
  confirm: Schema.Boolean,
  strayFiles: Schema.Array(Schema.String),
  contributions: Schema.Array(SpaceSyncCommit),
  mainAhead: Schema.Number,
  mainHead: Schema.String,
  sparsePatterns: Schema.Array(Schema.String),
  shadowedPaths: Schema.Array(Schema.String),
  protectedPaths: Schema.Array(Schema.String),
  conflicts: Schema.Struct({ upstream: Schema.Array(Schema.String), stray: Schema.Array(Schema.String) }),
  prunedSelections: Schema.Array(Schema.String),
  pluginConfigDrift: Schema.Array(
    Schema.Struct({ section: Schema.String, added: Schema.Array(Schema.String), removed: Schema.Array(Schema.String) }),
  ),
  uncommittedChanges: Schema.Array(Schema.String),
})

const SpaceReconcileStep = Schema.Struct({
  step: Schema.Literals([
    "ontology",
    "assembly",
    "worktree",
    "materialize",
    "config",
    "range",
    "snapshot",
    "git",
    "register",
  ]),
  status: Schema.Literals(["created", "repaired", "reused", "skipped", "updated"]),
  detail: Schema.String,
})

const SpaceInitResult = Schema.Struct({
  space: RegisteredSpace,
  materialized: Schema.Struct({
    condition: Schema.Literals([
      "create",
      "noop",
      "repair-worktree",
      "repair-registry",
      "repair-both",
      "relink",
      "invalid",
    ]),
    finalCondition: Schema.Literals([
      "create",
      "noop",
      "repair-worktree",
      "repair-registry",
      "repair-both",
      "relink",
      "invalid",
    ]),
    type: Schema.String,
    branch: Schema.String,
    steps: Schema.Array(SpaceReconcileStep),
    prunedSelections: Schema.Array(Schema.String),
  }),
  preparation: Schema.Union([
    Schema.Struct({
      status: Schema.Literal("ready"),
      prepared: Schema.Boolean,
      detail: Schema.optional(Schema.String),
    }),
    Schema.Struct({
      status: Schema.Literal("failed"),
      error: Schema.Struct({
        code: Schema.String,
        message: Schema.String,
        suggestion: Schema.optional(Schema.String),
      }),
    }),
    Schema.Struct({ status: Schema.Literal("cancelled") }),
    Schema.Struct({ status: Schema.Literal("skipped"), reason: Schema.String }),
  ]),
})

const CapabilityResult = Schema.Struct({
  confirm: Schema.Boolean,
  operation: Schema.Literals(["add", "remove"]),
  local: Schema.Boolean,
  type: Schema.String,
  items: Schema.Array(
    Schema.Struct({
      reference: Schema.String,
      capabilityPath: Schema.String,
      selection: Schema.Literals(["include", "exclude", "none"]),
      warnings: Schema.Array(Schema.String),
    }),
  ),
  stateCommit: Schema.optional(Schema.String),
  ontologyCommit: Schema.optional(Schema.String),
  syncPending: Schema.Boolean,
  capabilities: Schema.Struct({
    agents: Schema.Array(Schema.String),
    skills: Schema.Array(Schema.String),
    rules: Schema.Array(Schema.String),
    commands: Schema.Array(Schema.String),
    plugins: Schema.Array(Schema.String),
    paths: Schema.Array(Schema.String),
  }),
})

// ===========================================================================
// Setup domain result schemas
// ===========================================================================

const SetupGoal = Schema.Literals(["foundation", "github", "ontology", "space", "provider"])

const SetupRunStatus = Schema.Literals(["queued", "running", "completed", "failed", "cancelled"])

const SetupError = Schema.Struct({
  code: Schema.String,
  message: Schema.String,
  suggestion: Schema.optional(Schema.String),
})

const SetupStateFacts = Schema.Struct({
  status: Schema.Literals(["absent", "ok", "corrupt"]),
  path: Schema.String,
  completed: Schema.Boolean,
  currentStep: Schema.String,
  steps: Schema.Record(Schema.String, Schema.String),
  diagnostic: Schema.optional(Schema.String),
})

const SetupHomeBinding = Schema.Struct({
  mode: Schema.Literals(["normal", "development"]),
  source: Schema.Literals(["shell", "default", "selected"]),
  path: Schema.String,
  locked: Schema.Boolean,
  selectable: Schema.Boolean,
  persisted: Schema.Boolean,
})

const SetupInspectResult = Schema.Struct({
  home: Schema.Struct({
    path: Schema.String,
    binding: SetupHomeBinding,
    writable: Schema.Boolean,
    foundation: Schema.Struct({ ready: Schema.Boolean, missing: Schema.Array(Schema.String) }),
    settings: Schema.Struct({
      present: Schema.Boolean,
      valid: Schema.Boolean,
      ellamaka: Schema.Struct({ present: Schema.Boolean, valid: Schema.Boolean }),
    }),
    capabilities: Schema.Struct({ ready: Schema.Boolean, missing: Schema.Array(Schema.String) }),
  }),
  ontology: Schema.Struct({
    status: Schema.Literals(["ready", "missing", "broken"]),
    items: Schema.Array(
      Schema.Struct({ name: Schema.String, path: Schema.String, mode: Schema.Literals(["fork", "clone"]) }),
    ),
    diagnostic: Schema.optional(Schema.String),
  }),
  space: Schema.Struct({
    status: Schema.Literals(["ready", "missing", "unprepared"]),
    items: Schema.Array(Schema.Struct({ name: Schema.String, path: Schema.String, verified: Schema.Boolean })),
    availableTypes: Schema.Array(Schema.Struct({ type: Schema.String, description: Schema.NullOr(Schema.String) })),
    diagnostic: Schema.optional(Schema.String),
  }),
  credentials: Schema.Struct({
    github: Schema.Struct({
      configured: Schema.Boolean,
      source: Schema.optional(Schema.String),
      account: Schema.optional(Schema.String),
    }),
    providers: Schema.Array(Schema.String),
  }),
  state: SetupStateFacts,
  goals: Schema.Array(SetupGoal),
  fingerprint: Schema.String,
})

const SetupHomeSelectResult = SetupHomeBinding

const SetupAction = Schema.Struct({
  actionId: SetupGoal,
  goal: SetupGoal,
  requiresInput: Schema.Boolean,
  dependsOn: Schema.Array(SetupGoal),
})

const SetupPlanResult = Schema.Struct({
  planId: Schema.String,
  goals: Schema.Array(SetupGoal),
  actions: Schema.Array(SetupAction),
  fingerprint: Schema.String,
  createdAt: Schema.String,
})

const SetupRunSnapshot = Schema.Struct({
  runId: Schema.String,
  planId: Schema.String,
  actionId: SetupGoal,
  goal: SetupGoal,
  status: SetupRunStatus,
  sequence: Schema.Number,
  startedAt: Schema.String,
  updatedAt: Schema.String,
  result: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  error: Schema.optional(SetupError),
})

const SetupCompleteResult = Schema.Struct({
  completed: Schema.Literal(true),
  planId: Schema.String,
  completedAt: Schema.String,
})

// ===========================================================================
// Paths
// ===========================================================================

const Paths = {
  ontologies: "/wopal-space/ontologies",
  ontologyStatus: "/wopal-space/ontologies/:name/status",
  ontologyRefresh: "/wopal-space/ontologies/:name/refresh",
  ontologySync: "/wopal-space/ontologies/:name/sync",
  ontologyCapabilities: "/wopal-space/ontologies/:name/capabilities",
  spaces: "/wopal-space/spaces",
  spaceResolve: "/wopal-space/spaces/resolve",
  spaceProjects: "/wopal-space/spaces/:name/projects",
  spaceFiles: "/wopal-space/spaces/:name/files",
  spaceFileContent: "/wopal-space/spaces/:name/files/content",
  spaceSearch: "/wopal-space/spaces/:name/search",
  spaceScan: "/wopal-space/spaces/:name/scan",
  spaceStatus: "/wopal-space/spaces/:name/status",
  spaceSync: "/wopal-space/spaces/:name/sync",
  spaceCapabilities: "/wopal-space/spaces/:name/capabilities",
  setupInspect: "/wopal-space/setup/inspect",
  setupHome: "/wopal-space/setup/home",
  setupPlan: "/wopal-space/setup/plan",
  setupRuns: "/wopal-space/setup/runs",
  setupRun: "/wopal-space/setup/runs/:runId",
  setupRunEvents: "/wopal-space/setup/runs/:runId/events",
  setupRunCancel: "/wopal-space/setup/runs/:runId/cancel",
  setupComplete: "/wopal-space/setup/complete",
  dfCreate: "/wopal-space/spaces/:name/df/create",
  dfUpdate: "/wopal-space/spaces/:name/df/update",
  dfRemove: "/wopal-space/spaces/:name/df/remove",
  dfStatus: "/wopal-space/spaces/:name/df/status",
  issues: "/wopal-space/spaces/:name/issues",
  issuesView: "/wopal-space/spaces/:name/issues/view",
  plans: "/wopal-space/spaces/:name/plans",
  plansView: "/wopal-space/spaces/:name/plans/view",
  proposals: "/wopal-space/spaces/:name/proposals",
  proposalsView: "/wopal-space/spaces/:name/proposals/view",
} as const

// ===========================================================================
// Public Platform WopalSpace group
//
// One HttpApi group so every operation shares one tag (and therefore one
// generated client namespace), one OpenAPI surface and one auth middleware.
// ===========================================================================

export const WopalSpaceOperations = HttpApiGroup.make("wopal-space")
  .add(
    HttpApiEndpoint.get("listOntologies", Paths.ontologies, {
      success: described(OntologyListResult, "Registered ontologies"),
      error: WopalSpaceErrors,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "wopalSpace.ontology.list",
        summary: "List registered ontologies",
        description: "Reads the local ontology registry and repository facts. No network access.",
      }),
    ),
    HttpApiEndpoint.post("installOntology", Paths.ontologies, {
      payload: Schema.Struct({
        name: Schema.String,
        source: Schema.optional(Schema.String),
        mode: Schema.optional(Mode),
        fork: Schema.optional(Schema.Boolean),
      }),
      success: described(InstallResult, "Installed or reused ontology"),
      error: WopalSpaceErrors,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "wopalSpace.ontology.install",
        summary: "Install or reuse an ontology",
        description: "Clones or forks the requested ontology into this host and registers it.",
      }),
    ),
    HttpApiEndpoint.get("inspectOntology", Paths.ontologyStatus, {
      params: { name: Schema.String },
      success: described(OntologyInspectResult, "Local ontology facts"),
      error: WopalSpaceErrors,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "wopalSpace.ontology.inspect",
        summary: "Inspect an ontology",
        description: "Read-only local inspection of repository, remote topology and divergence. Does not fetch.",
      }),
    ),
    HttpApiEndpoint.post("refreshOntology", Paths.ontologyRefresh, {
      params: { name: Schema.String },
      success: described(RefreshResult, "Refresh result"),
      error: WopalSpaceErrors,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "wopalSpace.ontology.refresh",
        summary: "Refresh an ontology",
        description: "Fetches remote refs and queries contribution PR status, reporting Git and PR results separately.",
      }),
    ),
    HttpApiEndpoint.post("syncOntology", Paths.ontologySync, {
      params: { name: Schema.String },
      payload: Schema.Struct({ confirm: Schema.Boolean }),
      success: described(OntologySyncResult, "Ontology sync result"),
      error: WopalSpaceErrors,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "wopalSpace.ontology.sync",
        summary: "Sync an ontology",
        description: "confirm=false previews with zero writes; confirm=true re-validates and applies.",
      }),
    ),
    HttpApiEndpoint.get("ontologyCapabilities", Paths.ontologyCapabilities, {
      params: { name: Schema.String },
      query: Schema.Struct({ kind: Schema.optional(Schema.String) }),
      success: described(OntologyCapabilityResult, "Ontology capability pool"),
      error: WopalSpaceErrors,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "wopalSpace.ontology.capability.list",
        summary: "List ontology capabilities",
        description: "Returns the ontology's full capability pool without Runtime permission filtering.",
      }),
    ),
    HttpApiEndpoint.post("resolveSpace", Paths.spaceResolve, {
      payload: Schema.Struct({ name: Schema.optional(Schema.String), directory: Schema.optional(Schema.String) }),
      success: described(SpaceResolveResult, "Resolved Space"),
      error: WopalSpaceErrors,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "wopalSpace.space.resolve",
        summary: "Resolve a registered Space",
        description: "Resolves by stable name or by a server-side directory inside a registered root.",
      }),
    ),
    HttpApiEndpoint.get("listSpaces", Paths.spaces, {
      success: described(SpaceListResult, "Registered Spaces"),
      error: WopalSpaceErrors,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "wopalSpace.space.list",
        summary: "List registered Spaces",
        description: "Reads the local Space registry with read-only disk facts. No Runtime bootstrap.",
      }),
    ),
    HttpApiEndpoint.post("initSpace", Paths.spaces, {
      payload: Schema.Struct({
        name: Schema.String,
        root: Schema.optional(Schema.String),
        ontology: Schema.optional(Schema.String),
        type: Schema.optional(Schema.String),
        displayName: Schema.optional(Schema.String),
      }),
      success: described(SpaceInitResult, "Initialized Space"),
      error: WopalSpaceErrors,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "wopalSpace.space.init",
        summary: "Initialize or reconcile a Space",
        description:
          "Materializes and registers the Space, preserving user content, then reports instance preparation separately.",
      }),
    ),
    HttpApiEndpoint.get("spaceProjects", Paths.spaceProjects, {
      params: { name: Schema.String },
      success: described(SpaceProjectsResult, "Registered projects"),
      error: WopalSpaceErrors,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "wopalSpace.space.projects.list",
        summary: "List Space projects",
        description: "Read-only project and worktree facts under the registered root.",
      }),
    ),
    HttpApiEndpoint.get("spaceFiles", Paths.spaceFiles, {
      params: { name: Schema.String },
      query: Schema.Struct({ path: Schema.optional(Schema.String) }),
      success: described(SpaceFilesListResult, "Controlled Space directory listing"),
      error: WopalSpaceErrors,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "wopalSpace.space.files.list",
        summary: "List Space files",
        description:
          "Lists a relative directory inside the registered root. Traversal and symlink escapes are rejected.",
      }),
    ),
    HttpApiEndpoint.get("spaceFileContent", Paths.spaceFileContent, {
      params: { name: Schema.String },
      query: Schema.Struct({ path: Schema.String }),
      success: described(SpaceFileContent, "Controlled Space file content"),
      error: WopalSpaceErrors,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "wopalSpace.space.files.read",
        summary: "Read a Space file",
        description: "Reads a relative file inside the registered root. Traversal and symlink escapes are rejected.",
      }),
    ),
    HttpApiEndpoint.get("searchSpace", Paths.spaceSearch, {
      params: { name: Schema.String },
      query: Schema.Struct({
        query: Schema.optional(Schema.String),
        type: Schema.optional(Schema.Literals(["dir", "repo", "file"])),
        limit: Schema.optional(Schema.NumberFromString),
        offset: Schema.optional(Schema.NumberFromString),
      }),
      success: described(SpaceSearchResult, "Space search results"),
      error: WopalSpaceErrors,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "wopalSpace.space.search",
        summary: "Search a Space",
        description: "Search controlled repo/dir/file candidates inside the registered root.",
      }),
    ),
    HttpApiEndpoint.post("scanSpace", Paths.spaceScan, {
      params: { name: Schema.String },
      success: described(SpaceScanResult, "Space scan facts"),
      error: WopalSpaceErrors,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "wopalSpace.space.scan",
        summary: "Scan a Space",
        description: "Read-only scan of repositories and AGENTS rules. Does not start a Runtime.",
      }),
    ),
    HttpApiEndpoint.get("spaceStatus", Paths.spaceStatus, {
      params: { name: Schema.String },
      success: described(SpaceStatusResult, "Space status"),
      error: WopalSpaceErrors,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "wopalSpace.space.status",
        summary: "Read Space status",
        description: "Git, assembly, selection, sparse and preparation facts for the registered Space.",
      }),
    ),
    HttpApiEndpoint.post("syncSpace", Paths.spaceSync, {
      params: { name: Schema.String },
      payload: Schema.Struct({ confirm: Schema.Boolean }),
      success: described(SpaceSyncResult, "Space sync result"),
      error: WopalSpaceErrors,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "wopalSpace.space.sync",
        summary: "Sync a Space",
        description: "confirm=false previews with zero writes; confirm=true re-validates and applies.",
      }),
    ),
    HttpApiEndpoint.post("addSpaceCapabilities", Paths.spaceCapabilities, {
      params: { name: Schema.String },
      payload: Schema.Struct({
        references: Schema.Array(Schema.String),
        local: Schema.optional(Schema.Boolean),
        section: Schema.optional(Schema.String),
        confirm: Schema.Boolean,
      }),
      success: described(CapabilityResult, "Space capability selection result"),
      error: WopalSpaceErrors,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "wopalSpace.space.capability.add",
        summary: "Add Space capabilities",
        description: "Adds shared or local capability selections with the same preview/apply decision.",
      }),
    ),
    HttpApiEndpoint.delete("removeSpaceCapabilities", Paths.spaceCapabilities, {
      params: { name: Schema.String },
      payload: Schema.Struct({
        references: Schema.Array(Schema.String),
        local: Schema.optional(Schema.Boolean),
        section: Schema.optional(Schema.String),
        confirm: Schema.Boolean,
      }),
      success: described(CapabilityResult, "Space capability selection result"),
      error: WopalSpaceErrors,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "wopalSpace.space.capability.remove",
        summary: "Remove Space capabilities",
        description: "Removes capability selections with the same preview/apply decision.",
      }),
    ),
    HttpApiEndpoint.get("setupInspect", Paths.setupInspect, {
      success: described(SetupInspectResult, "Live setup facts"),
      error: WopalSpaceErrors,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "wopalSpace.setup.inspect",
        summary: "Inspect setup facts",
        description:
          "Reads Home, ontology, Space and credential facts with the persisted recovery position. Performs no writes; a corrupt state file is reported as-is.",
      }),
    ),
    HttpApiEndpoint.post("setupHomeSelect", Paths.setupHome, {
      payload: Schema.Struct({ path: Schema.String }),
      success: described(SetupHomeSelectResult, "Locked Host Home"),
      error: WopalSpaceErrors,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "wopalSpace.setup.home.select",
        summary: "Confirm the Host Home",
        description:
          "Selects WOPAL_HOME only while the Onboarding host is unlocked. Normal mode persists the user environment; development mode is process-only.",
      }),
    ),
    HttpApiEndpoint.post("setupPlan", Paths.setupPlan, {
      payload: Schema.Struct({ goals: Schema.Array(SetupGoal) }),
      success: described(SetupPlanResult, "Pending setup actions"),
      error: WopalSpaceErrors,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "wopalSpace.setup.plan",
        summary: "Plan setup actions",
        description:
          "Compares the requested goals with live facts and returns the actions still needed. Writes no business resource and copies no credential.",
      }),
    ),
    HttpApiEndpoint.post("setupExecute", Paths.setupRuns, {
      payload: Schema.Struct({
        planId: Schema.String,
        actionId: SetupGoal,
        input: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
      }),
      success: described(SetupRunSnapshot, "Started setup run"),
      error: WopalSpaceErrors,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "wopalSpace.setup.execute",
        summary: "Execute one setup action",
        description:
          "Revalidates the plan facts, then runs the single pending action on this host. Secrets are accepted only here and never echoed back.",
      }),
    ),
    HttpApiEndpoint.get("setupProgress", Paths.setupRun, {
      params: { runId: Schema.String },
      success: described(SetupRunSnapshot, "Setup run snapshot"),
      error: WopalSpaceErrors,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "wopalSpace.setup.progress",
        summary: "Read setup progress",
        description: "Returns the current snapshot of one run, including its last emitted sequence.",
      }),
    ),
    HttpApiEndpoint.get("setupProgressEvents", Paths.setupRunEvents, {
      params: { runId: Schema.String },
      query: Schema.Struct({ after: Schema.optional(Schema.NumberFromString) }),
      success: Schema.String.pipe(HttpApiSchema.asText({ contentType: "text/event-stream" })),
      error: WopalSpaceErrors,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "wopalSpace.setup.progress.events",
        summary: "Stream setup progress",
        description:
          "Server-sent events with a monotonic sequence. Reconnecting with after=N replays only newer events; missing events are never reported as success.",
      }),
    ),
    HttpApiEndpoint.post("setupCancel", Paths.setupRunCancel, {
      params: { runId: Schema.String },
      success: described(SetupRunSnapshot, "Setup run after cancellation"),
      error: WopalSpaceErrors,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "wopalSpace.setup.cancel",
        summary: "Cancel a setup run",
        description:
          "Requests cancellation and waits for the action's safe commit or cleanup boundary before returning the real run state.",
      }),
    ),
    HttpApiEndpoint.post("setupComplete", Paths.setupComplete, {
      payload: Schema.Struct({ planId: Schema.String }),
      success: described(SetupCompleteResult, "Setup completed"),
      error: WopalSpaceErrors,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "wopalSpace.setup.complete",
        summary: "Complete setup",
        description:
          "Re-reads application facts, verifies the goals the user requested, then persists completed. Runtime, DSH and product inventory are not completion gates.",
      }),
    ),
    // --- Development flow, Issue, Plan, Proposal ---------------------------

    HttpApiEndpoint.post("dfCreate", Paths.dfCreate, {
      params: flowSpace,
      payload: Schema.Struct({
        id: flowId,
        projectId,
        title: flowTitle,
        workflowMode,
        source: FlowSource,
        targetBranch: documented(
          Schema.optionalKey(targetBranch),
          "Optional initial target branch; omitted or null means not selected yet.",
        ),
        planIds: documented(
          Schema.optionalKey(planIds),
          "Optional initial Plan links; direct delivery cannot link Plans.",
        ),
        expectedRevision: documented(
          expectedRevision,
          "Current revision from df.status; use null only to create the first node.",
          null,
        ),
        confirm: confirmWrite,
      }),
      success: described(FlowCreateResult, "Flow node created or already present"),
      error: WopalSpaceErrors,
    }).annotateMerge(
      flowOperation(
        "df.create",
        "Create a flow node",
        "Creates a pending delivery node; does not create a Git worktree or run any workflow. A confirmed repeat with the same UUID, project, workflow mode and source returns alreadyExists with the current snapshot without writing or requiring a matching revision.",
        {
          409: {
            DF_NODE_CONFLICT:
              "The UUID is bound to a different immutable identity, or a Plan is already linked to an active delivery in the same project.",
            DF_WORKTREE_CONFLICT:
              "Existing active deliveries conflict on a worktree or branch. A new node does not claim a worktree.",
          },
        },
        graphWriteErrors,
      ),
    ),
    HttpApiEndpoint.post("dfUpdate", Paths.dfUpdate, {
      params: flowSpace,
      payload: Schema.Struct({
        expectedRevision,
        changes: documented(
          Schema.Array(FlowChange),
          "Non-empty atomic batch of node, edge or group changes; each node can be patched once.",
          [{ op: "node.patch", id: demoNode, patch: { title: "Add downloadable CSV export" } }],
        ),
        confirm: confirmWrite,
      }),
      success: described(FlowUpdateResult, "Flow graph after the change"),
      error: WopalSpaceErrors,
    }).annotateMerge(
      flowOperation(
        "df.update",
        "Update the flow graph",
        "Applies all changes against one revision or writes nothing. Move pending → implementing → validating → done, or return validating to implementing. Implementing and later need a target branch and complete worktree identity, plus at least one Plan ID for plan mode. Record the reviewed commit on entering validating (null for no code change). On return to implementing or a validation-scope change, clear both conclusions. Done needs passed review and acceptance plus a valid delivery outcome; done nodes cannot be changed. The Graph records facts and performs no Git operations.",
        {
          404: { DF_NODE_NOT_FOUND: "The patch names a missing node." },
          409: {
            DF_NODE_CONFLICT:
              "One node is patched twice in the batch, or a Plan is already linked to an active delivery in the same project.",
            DF_TRANSITION_INVALID: "The state transition or its required evidence is invalid.",
            DF_DEPENDENCY_UNSATISFIED: "A dependent node cannot advance before its prerequisites are done.",
            DF_WORKTREE_CONFLICT: "Another delivery occupies the same worktree or branch.",
          },
        },
        graphWriteErrors,
      ),
    ),
    HttpApiEndpoint.post("dfRemove", Paths.dfRemove, {
      params: flowSpace,
      payload: Schema.Struct({
        id: flowId,
        expectedRevision,
        reason: documented(
          Schema.Literals(["completed", "abandoned"]),
          "Use completed for a done node, or abandoned for an active node without dependants.",
          "abandoned",
        ),
        confirm: confirmWrite,
      }),
      success: described(FlowRemoveResult, "Flow graph after removal"),
      error: WopalSpaceErrors,
    }).annotateMerge(
      flowOperation(
        "df.remove",
        "Remove a flow node",
        "Removes the node, its incident edges and group membership; drops groups left empty. Does not delete Git branches, worktrees, Plans or other artifacts.",
        {
          404: { DF_NODE_NOT_FOUND: "No node with the supplied UUID exists." },
          409: {
            DF_TRANSITION_INVALID: "The removal reason does not match the node stage.",
            DF_DEPENDENCY_UNSATISFIED: "An abandoned node still has dependants.",
          },
        },
        graphWriteErrors,
      ),
    ),
    HttpApiEndpoint.get("dfStatus", Paths.dfStatus, {
      params: flowSpace,
      query: Schema.Struct({
        nodeId: Schema.optionalKey(flowId),
        projectId: Schema.optionalKey(projectId),
        status: Schema.optionalKey(FlowStatus),
      }),
      success: described(FlowStatusResult, "Current flow graph"),
      error: WopalSpaceErrors,
    }).annotateMerge(
      flowOperation(
        "df.status",
        "Read flow status",
        "Returns the full Graph. Filters narrow matchedNodeIds and unsatisfiedNodeIds, not graph.nodes. An absent Graph returns an empty snapshot with revision null. Use the returned revision before writing.",
        graphReadErrors,
      ),
    ),
    HttpApiEndpoint.get("listIssues", Paths.issues, {
      params: flowSpace,
      query: Schema.Struct({
        projectId: Schema.optionalKey(issueProjectId),
        repository: Schema.optionalKey(repositoryKey),
        state: Schema.optionalKey(
          documented(Schema.Literals(["open", "closed", "all"]), "Issue state filter; defaults to open.", "open"),
        ),
        cursor: Schema.optionalKey(
          documented(
            Schema.String,
            "Opaque nextCursor from the previous response; repeat the same scope, state and limit.",
            "eyJrZXkiOiJ7XCJyZXBvc2l0b3JpZXNcIjpbXCJnaXRodWIuY29tL2FjbWUvYXBwXCJdLFwicHJvamVjdElkXCI6bnVsbCxcInN0YXRlXCI6XCJvcGVuXCIsXCJsaW1pdFwiOjUwfSIsImluZGV4IjowLCJwYWdlIjoxLCJvZmZzZXQiOjUwfQ",
          ),
        ),
        limit: Schema.optionalKey(pageSize),
      }),
      success: described(IssueListResult, "Registered GitHub issues"),
      error: WopalSpaceErrors,
    }).annotateMerge(
      flowOperation(
        "issue.list",
        "List project issues",
        "Reads GitHub Issues (not pull requests) across registered projects and deduplicates repositories. With no scope filter, repository failures are in failures[] alongside successful items. Follow nextCursor until null, even if a page has fewer items than limit. " +
          graphAssociation,
        issueErrors,
      ),
    ),
    HttpApiEndpoint.get("viewIssue", Paths.issuesView, {
      params: flowSpace,
      query: Schema.Struct({
        projectId: Schema.optionalKey(issueProjectId),
        repository: Schema.optionalKey(repositoryKey),
        number: numericQuery("Positive GitHub Issue number within the selected repository.", 42),
      }),
      success: described(IssueDetail, "One issue"),
      error: WopalSpaceErrors,
    }).annotateMerge(
      flowOperation(
        "issue.view",
        "Read one issue",
        "Supply a projectId or repository (or both if they match) and the Issue number. The scope must resolve to one registered GitHub repository. " +
          graphAssociation,
        issueErrors,
        {
          404: { ISSUE_NOT_FOUND: "No Issue with that number exists in the selected repository." },
        },
      ),
    ),
    HttpApiEndpoint.get("listPlans", Paths.plans, {
      params: flowSpace,
      query: Schema.Struct({
        projectId: Schema.optionalKey(projectId),
        planName: Schema.optionalKey(planName),
        source: Schema.optionalKey(PlanSummary.fields.source),
        offset: Schema.optionalKey(pageOffset),
        limit: Schema.optionalKey(pageSize),
      }),
      success: described(PlanListResult, "Plan documents"),
      error: WopalSpaceErrors,
    }).annotateMerge(
      flowOperation(
        "plan.list",
        "List plan documents",
        "Reads wopal-plan/v1 documents in registered project and ontology Plan directories, including done. Legacy Plans are skipped. Document failures (including duplicate identities) and directory failures in aggregate queries appear in failures[] alongside successful items. " +
          graphAssociation,
        planErrors,
      ),
    ),
    HttpApiEndpoint.get("viewPlan", Paths.plansView, {
      params: flowSpace,
      query: Schema.Struct({ projectId, planName }),
      success: described(PlanDetail, "One plan document"),
      error: WopalSpaceErrors,
    }).annotateMerge(
      flowOperation(
        "plan.view",
        "Read one plan",
        "Reads a wopal-plan/v1 document by project ID and filename stem; returns the Markdown, Task details and progress from the file. " +
          graphAssociation,
        planErrors,
        {
          400: {
            PLAN_LEGACY_FORMAT_UNSUPPORTED: "The selected file does not declare a versioned Plan format.",
            PLAN_FORMAT_UNSUPPORTED: "The declared Plan format is not supported.",
          },
          404: { PLAN_NOT_FOUND: "No matching Plan file exists." },
          409: { PLAN_AMBIGUOUS: "The Plan identity exists in both active and done directories." },
        },
      ),
    ),
    HttpApiEndpoint.get("listProposals", Paths.proposals, {
      params: flowSpace,
      query: Schema.Struct({
        projectId: Schema.optionalKey(proposalProjectId),
        productId: Schema.optionalKey(productId),
        class: Schema.optionalKey(proposalClass),
        status: Schema.optionalKey(proposalStatus),
        lifecycle: Schema.optionalKey(proposalLifecycle),
        branch: Schema.optionalKey(proposalBranch),
        offset: Schema.optionalKey(pageOffset),
        limit: Schema.optionalKey(pageSize),
      }),
      success: described(ProposalListResult, "Proposal documents"),
      error: WopalSpaceErrors,
    }).annotateMerge(
      flowOperation(
        "proposal.list",
        "List proposals",
        "Reads project, ontology and product proposals without fetching or checking out. Omit scope for all proposals; projectId=product without productId selects all products. In aggregate queries a failed scope is reported in failures[]; in a single scope it is an HTTP error. A bad or duplicate document stays in failures[]. " +
          graphAssociation,
        proposalErrors,
      ),
    ),
    HttpApiEndpoint.get("viewProposal", Paths.proposalsView, {
      params: flowSpace,
      query: Schema.Struct({
        projectId: Schema.optionalKey(proposalProjectId),
        productId: Schema.optionalKey(productId),
        proposalName,
        branch: Schema.optionalKey(proposalBranch),
      }),
      success: described(ProposalDetail, "One proposal"),
      error: WopalSpaceErrors,
    }).annotateMerge(
      flowOperation(
        "proposal.view",
        "Read one proposal",
        "Select one project (or .wopal) or one product and pass the dated Proposal filename stem. Returns the Markdown and its sourceVersion: a resolved Git commit for ref reads or the content digest for a worktree read. " +
          graphAssociation,
        proposalErrors,
        {
          404: { PROPOSAL_NOT_FOUND: "No matching Proposal exists in the selected scope." },
          409: { PROPOSAL_AMBIGUOUS: "More than one document has this Proposal identity." },
        },
      ),
    ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "wopal-space",
      description: "WopalSpace ontology and Space operations (Public Platform contract).",
    }),
  )
