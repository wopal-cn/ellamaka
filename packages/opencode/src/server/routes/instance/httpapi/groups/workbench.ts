import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/unstable/httpapi"
import { Authorization } from "../middleware/authorization"
import { described } from "./metadata"

const GeneralTarget = Schema.Struct({ type: Schema.Literal("general") })
const SpacePathTarget = Schema.Struct({
  type: Schema.Literal("space"),
  spacePath: Schema.String,
  directory: Schema.optional(Schema.String),
})
const LegacySpaceTarget = Schema.Struct({
  type: Schema.Literal("space"),
  space: Schema.String,
  directory: Schema.optional(Schema.String),
})

export const CreateSessionPayload = Schema.Struct({
  requestID: Schema.String,
  target: Schema.Union([GeneralTarget, SpacePathTarget, LegacySpaceTarget]),
  title: Schema.optional(Schema.String),
  agent: Schema.optional(Schema.String),
})

const DirectoryHealth = Schema.Literals(["healthy", "missing", "unavailable"])
const WorkbenchSessionResponse = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  directory: Schema.String,
  directoryHealth: DirectoryHealth,
  agent: Schema.optional(Schema.String),
  timeCreated: Schema.Number,
  timeUpdated: Schema.Number,
})

// BFF DTOs use plain strings for session identity so the app-private client
// keeps a readable wire type; the Runtime remains the identity owner.

const WorkbenchTreeSession = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  directory: Schema.String,
  relativePath: Schema.optional(Schema.String),
  marker: Schema.Literals(["", "directory", "worktree"]),
  branch: Schema.optional(Schema.String),
  directoryHealth: DirectoryHealth,
  timeCreated: Schema.Number,
  timeUpdated: Schema.Number,
})
const WorkbenchTreeLocation = Schema.Struct({
  key: Schema.String,
  kind: Schema.Literals(["general-directory", "general-date", "space-root", "project"]),
  name: Schema.String,
  path: Schema.String,
  sessionCount: Schema.Number,
  sessions: Schema.Array(WorkbenchTreeSession),
})
const WorkbenchSessionTreeResponse = Schema.Struct({
  scopes: Schema.Array(
    Schema.Struct({
      key: Schema.String,
      kind: Schema.Literals(["general", "space"]),
      name: Schema.String,
      path: Schema.String,
      sessionCount: Schema.Number,
      truncated: Schema.Boolean,
      locations: Schema.Array(WorkbenchTreeLocation),
    }),
  ),
})
const WorkbenchLocationsResponse = Schema.Struct({
  scopePath: Schema.String,
  items: Schema.Array(
    Schema.Struct({
      key: Schema.String,
      kind: Schema.Literals(["space-root", "project", "recent", "search"]),
      name: Schema.String,
      path: Schema.String,
      relativeDirectory: Schema.String,
      lastUsedAt: Schema.optional(Schema.Number),
    }),
  ),
})

export class WorkbenchSpaceNotFoundError extends Schema.TaggedErrorClass<WorkbenchSpaceNotFoundError>()(
  "WorkbenchSpaceNotFound",
  { message: Schema.String, spacePath: Schema.String },
  { httpApiStatus: 404 },
) {}
export class InvalidSpaceTargetError extends Schema.TaggedErrorClass<InvalidSpaceTargetError>()(
  "InvalidSpaceTarget",
  { message: Schema.String, detail: Schema.optional(Schema.String) },
  { httpApiStatus: 400 },
) {}
export class SessionDirectoryUnavailableError extends Schema.TaggedErrorClass<SessionDirectoryUnavailableError>()(
  "SessionDirectoryUnavailable",
  { message: Schema.String, directory: Schema.String },
  { httpApiStatus: 409 },
) {}
export class WorkbenchRequestConflictError extends Schema.TaggedErrorClass<WorkbenchRequestConflictError>()(
  "WorkbenchRequestConflict",
  { message: Schema.String, requestID: Schema.String },
  { httpApiStatus: 409 },
) {}
/** The private WopalSpace query behind this projection failed. */
export class WorkbenchSpaceQueryError extends Schema.TaggedErrorClass<WorkbenchSpaceQueryError>()(
  "WorkbenchSpaceQueryError",
  { code: Schema.String, message: Schema.String, suggestion: Schema.optional(Schema.String) },
  { httpApiStatus: 503 },
) {}

const WorkbenchDshUrlResponse = Schema.Struct({
  url: Schema.optional(Schema.String),
})

const WorkbenchDshNotice = Schema.Struct({
  id: Schema.String,
  product: Schema.Literals(["ellamaka-cli", "ellamaka-desktop"]),
  releaseVersion: Schema.String,
  dshVersion: Schema.String,
  homeGeneration: Schema.Number,
  guideCommand: Schema.String,
  guidePath: Schema.String,
  guideMarkdown: Schema.String,
  summary: Schema.String,
  agentPrompt: Schema.String,
})

const WorkbenchDshNoticeResponse = Schema.Struct({
  notice: Schema.optional(WorkbenchDshNotice),
})

const WorkbenchDshNoticeGuideFileResponse = Schema.Struct({
  path: Schema.String,
})

const WorkbenchDshNoticeDismissResponse = Schema.Struct({
  id: Schema.String,
  dismissed: Schema.Boolean,
})

export const WorkbenchPaths = {
  sessions: "/workbench/sessions",
  sessionTree: "/workbench/session-tree",
  locations: "/workbench/locations",
  dshUrl: "/workbench/dsh-url",
  dshNotice: "/workbench/dsh-notice",
  dshNoticeGuideFile: "/workbench/dsh-notice/guide-file",
  dshNoticeDismiss: "/workbench/dsh-notice/dismiss",
} as const

const WorkbenchErrors = [
  WorkbenchSpaceNotFoundError,
  InvalidSpaceTargetError,
  SessionDirectoryUnavailableError,
  WorkbenchRequestConflictError,
  WorkbenchSpaceQueryError,
] as const

// Official App BFF: private ids keep this group out of the Public Platform
// SDK composition; the complete Server /doc identifies it as App-specific.
export const WorkbenchApi = HttpApi.make("app-bff-root").add(
  HttpApiGroup.make("workbench")
    .add(
      HttpApiEndpoint.get("dshUrl", WorkbenchPaths.dshUrl, {
        success: described(WorkbenchDshUrlResponse, "Authenticated DSH iframe entry URL"),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "workbench.dshUrl",
          summary: "Resolve the authenticated DSH iframe entry",
          description:
            "Returns the launch-token iframe URL for the mounted dsh web engine, or url: undefined when the engine is disabled or not yet mounted.",
        }),
      ),
    )
    .add(
      HttpApiEndpoint.get("dshNotice", WorkbenchPaths.dshNotice, {
        success: described(WorkbenchDshNoticeResponse, "Current release DSH upgrade/migration notice"),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "workbench.dshNotice",
          summary: "Read the DSH upgrade and migration notice for this release",
          description:
            "Returns DSH upgrade notice metadata and the bundled Agent migration guide until dismissed in $WOPAL_HOME/state/dsh-release-notice.json, without writing files, relying on external repository URLs, or guessing prior Home versions.",
        }),
      ),
    )
    .add(
      HttpApiEndpoint.post("dshNoticeGuideFile", WorkbenchPaths.dshNoticeGuideFile, {
        success: described(WorkbenchDshNoticeGuideFileResponse, "On-demand temporary migration guide file path"),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "workbench.dshNoticeGuideFile",
          summary: "Materialize the bundled DSH migration guide into the temp directory on demand",
          description:
            "Called only when the user copies the migration prompt for an Agent so the Agent can read the bundled Markdown from the Ellamaka temp directory without touching DSH Home.",
        }),
      ),
    )
    .add(
      HttpApiEndpoint.post("dshNoticeDismiss", WorkbenchPaths.dshNoticeDismiss, {
        success: described(WorkbenchDshNoticeDismissResponse, "Persisted DSH release notice dismissal result"),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "workbench.dshNoticeDismiss",
          summary: "Dismiss the current DSH upgrade notice for this WOPAL_HOME",
          description:
            "Records the current DSH version + Home generation notice ID in $WOPAL_HOME/state/dsh-release-notice.json so CLI and all Desktop channels using the same WOPAL_HOME do not re-show it.",
        }),
      ),
    )
    .annotateMerge(
      OpenApi.annotations({
        title: "workbench",
        description:
          "Workbench private App BFF routes: session creation, session tree, creation locations and the DSH entry.",
      }),
    )
    .middleware(Authorization),
)
export const WorkbenchInstanceApi = HttpApi.make("app-bff-instance").add(
  HttpApiGroup.make("workbench-instance")
    .add(
      HttpApiEndpoint.post("createSession", WorkbenchPaths.sessions, {
        payload: CreateSessionPayload,
        success: described(WorkbenchSessionResponse, "Created Workbench session"),
        error: WorkbenchErrors,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "workbench.createSession",
          summary: "Create an idempotent Workbench session",
          description:
            "Creates a General or registered-Space session. New clients use target.spacePath; legacy target.space remains supported for one release.",
        }),
      ),
      HttpApiEndpoint.get("sessionTree", WorkbenchPaths.sessionTree, {
        query: Schema.Struct({
          limitPerScope: Schema.optional(
            Schema.NumberFromString.check(
              Schema.isInt(),
              Schema.isGreaterThanOrEqualTo(1),
              Schema.isLessThanOrEqualTo(500),
            ),
          ),
        }),
        success: described(WorkbenchSessionTreeResponse, "Workbench session tree"),
        error: [WorkbenchSpaceQueryError],
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "workbench.sessionTree",
          summary: "List sessions as Scope, location, session",
          description: "Returns General first, registered Spaces even when empty, and only active root sessions.",
        }),
      ),
      HttpApiEndpoint.get("locations", WorkbenchPaths.locations, {
        query: Schema.Struct({ spacePath: Schema.String, query: Schema.optional(Schema.String) }),
        success: described(WorkbenchLocationsResponse, "Controlled Workbench creation locations"),
        error: [WorkbenchSpaceNotFoundError, WorkbenchSpaceQueryError],
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "workbench.locations",
          summary: "List controlled locations inside a Space",
          description:
            "Candidates are Space root, registered projects, recent session directories, and the directory-search capability; arbitrary filesystem browsing is not exposed.",
        }),
      ),
    )
    .annotateMerge(OpenApi.annotations({ title: "workbench-instance", description: "Workbench instance routes." }))
    .middleware(Authorization),
)
