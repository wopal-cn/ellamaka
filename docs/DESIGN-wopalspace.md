# WopalSpace Application Domain

> **Status**: Active
> **Updated**: 2026-12-13
> **Parent**: `./DESIGN.md`
> **Parent Architecture**: `../../../docs/products/wopal-space/DESIGN.md`
> **Parent Product**: `../../../docs/products/wopal-space/PRD.md`
> **Scope**: Internal `@wopal/wopalspace` application domain covering Setup, Ontology, Space, development-flow accounting, read-only Issue/Plan/Proposal queries, and narrow Product Settings mutations

## Overview and Scope

`@wopal/wopalspace` is Ellamaka's private monorepo application layer consolidating WopalSpace domain logic — **Setup**, **Ontology**, **Space**, and controlled **Product Settings** writes — so Web Onboarding, Workbench, and Wopal CLI (`@wopal/ellamaka-sdk/local`) share one set of rules rather than duplicating state machines.

| Domain | Ownership & Responsibility |
| --- | --- |
| `setup` | First-run Home lock/bootstrap, setup inspection, single-flight plan/execute/progress/cancel, `.setup` recovery state, GitHub/provider credential locking |
| `ontology` | Ontology install (`clone`/`fork`), registry, local Git/source-chain inspection (`inspect`), remote fetch/PR lookup (`refresh`), quarantined sync (`preview`/`apply`), and capability pool enumeration |
| `space` | Space resolution, listing, initialization/repair, `.wopal` sparse worktree assembly, sandboxed file queries/search/scan, sync, and capability selection (`include`/`exclude`/archetype) |
| `df` | Flow Graph delivery-node accounting: `.wopal-space/flow-graph.json` domain validation, four operations, single-file revision, atomic replace, and a Graph-only cross-process lock ([decision](./proposals/implemented/architecture/2026-12-02-unify-development-flow.md)) |
| `issue` | Read-only GitHub Issue queries over registered project remotes, with shared credential/request infrastructure at the package root |
| `plan` | Read-only `wopal-plan/v1` Plan document parsing and query over registered projects and `.wopal` |
| `proposal` | Read-only project, ontology, and product Proposal queries with commit/content source versions |
| `product-settings` | Schema-validated writes to `$WOPAL_HOME/config/settings.jsonc` (`wopal.dsh.web.enabled` toggle and whole-object `wopal.gateway` configuration updates) |

Non-goals explicitly excluded from `@wopal/wopalspace`:
- Product package installation, repair, and cross-product inventory (owned by Wopal CLI Product);
- Ontology evolution authoring/submission/worktree workflows (owned by Wopal CLI + `ontology-evolution` skills);
- Development-workflow execution: Task progress, Git operations, review/approval automation, Issue/Plan/Proposal writes, and history migration stay with the Agent and the skills;
- Ellamaka Runtime internals (`Session`, `Agent`, `PTY`, `Tool`, `CorePreparation` DSH mechanics);
- Arbitrary multi-key Config Plane editing or unrestricted filesystem/shell execution APIs.

## Architecture

```text
                       @wopal/ellamaka-sdk
                       (one public surface)
                                │
             ┌──────────────────┴──────────────────┐
             ▼                                     ▼
     Ellamaka Runtime                     @wopal/wopalspace
 (Session/Agent/PTY/CorePrep)         (Setup/Ontology/Space/Settings)
             │                                     │
             └──────────────────┬──────────────────┘
                                ▼
                      Ellamaka Server Host
```

- `@wopal/wopalspace` may call `@wopal/ellamaka-core` service primitives directly (never via CLI subprocesses); lower Runtime modules (`ellamaka-core`, `session`, `agent`, `pty`, `tool`) carry zero reverse dependency on `@wopal/wopalspace`.
- `packages/opencode` composes both layers at the Server root and hosts Official App BFF projections (e.g., Session Tree, creation locations).

## Public Operations

`@wopal/ellamaka-sdk` publishes all HttpApi endpoints generated from Effect schemas mounted by `packages/opencode`; detailed transport rules live in [DESIGN-ellamaka-sdk.md](./DESIGN-ellamaka-sdk.md).

### Compatibility Contract

WopalSpace public operations uphold:
- Stable `:name` registry keys (`displayName` is presentation-only); Setup/Ontology/Space/Plan/Proposal lists keep `{ items, total }`, Plan/Proposal add `offset`/`limit`/`hasMore` plus aggregate `failures`, and Issue lists use `{ items, nextCursor, failures }` cursor pagination;
- Six development-flow queries attach `graphStatus` (`ok` | `missing` | `corrupted`), an optional `graphError` when corrupted, and `activeDeliveries` per record, all read from one Flow Graph snapshot;
- Uniform `PublicError` (`code`, `message`, optional redacted `suggestion`) mapped directly in `HttpApiEndpoint`, including `DF_*`, `ISSUE_*`, `PLAN_*`, and `PROPOSAL_*` codes with the proposal's 400/403/404/409/500 classification;
- Zero mutation on read-only operations (`inspect`, `list`, `search`, `status`, `scan`, `plan`, `capability.list`, all six query operations) — zero implicit network fetches, runtime instances, file repairs, registry writes, Git checkouts, or sparse changes;
- Pre-write fact re-validation across every mutating transaction, preview/apply parity, realpath confinement inside registered Space roots, Git target validation, and strict secret redaction across plans, events, logs, and errors.

### Product Settings

`@wopal/wopalspace` exposes a narrow JSONC-preserving writer (`packages/wopalspace/src/settings-registry.ts` and `product-settings.ts`) updating `$WOPAL_HOME/config/settings.jsonc` atomically while preserving comments and unrelated keys:
- `wopal.dsh.web.enabled`: boolean registered through `config-v2` public writes (Space `settings.jsonc` / `settings.local.jsonc` cannot override or write it; defaults `true`; changes return `restart-required`).
- `wopal.gateway`: whole-object gateway connection settings updated exclusively via Workbench host management endpoints alongside Runtime Auth writes (`gateway_settings` does not enter general Config Plane).
- `wopal.execution.shellEnv` and `wopal.execution.execWritableRoots` remain authored directly in `$WOPAL_HOME/config/settings.jsonc` and read by host entrypoints without writer mutation endpoints.

## Interfaces and Contracts

### Setup Endpoints

| Operation | Method & Path | Semantics |
| --- | --- | --- |
| `setup.inspect` | `GET /wopal-space/setup/inspect` | Reads live Home/Ontology/Space/credential facts + `.setup/ellamaka.json` cursor without writes; returns bootstrap Home state only when unlocked |
| `setup.home.select` | `POST /wopal-space/setup/home` | Validates absolute path (`SETUP_HOME_INVALID`) & CAS-locks `WOPAL_HOME` before plan/execute (`SETUP_HOME_LOCKED` if already locked; `SETUP_HOME_PERSIST_FAILED` leaves Home unlocked on persistence error; normal mode persists user shell block, `WOPAL_DEV=1` is process-only) |
| `setup.plan` | `POST /wopal-space/setup/plan` | Computes required actions & fact `fingerprint` for requested `SetupGoal[]` (`foundation`, `github`, `ontology`, `space`, `provider`) |
| `setup.execute` | `POST /wopal-space/setup/runs` | Executes one action inside single-host concurrency lock (`SETUP_OPERATION_BUSY`); verifies `fingerprint` (`SETUP_PLAN_STALE` / `SETUP_PLAN_NOT_FOUND`) |
| `setup.progress` / `.events` | `GET .../runs/:runId` & `.../events` | Reads snapshot or streams monotonic SSE `SetupEvent` records (secrets scrubbed) |
| `setup.cancel` | `POST .../runs/:runId/cancel` | Aborts active run at the next safe atomic boundary |
| `setup.complete` | `POST /wopal-space/setup/complete` | Re-verifies plan goals against live facts (`SETUP_INCOMPLETE` if unmet) and writes `completed: true` (`SETUP_STATE_WRITE_FAILED` on write error) |

Detailed onboarding UI sequencing and recovery rules live in [DESIGN-onboarding.md](./DESIGN-onboarding.md).

### Ontology Endpoints

| Operation | Method & Path | Semantics |
| --- | --- | --- |
| `ontology.list` | `GET /wopal-space/ontologies` | Lists registered ontologies and local repository readability without fetching |
| `ontology.install` | `POST /wopal-space/ontologies` | Validates topology & assembly (`reuse`, `clone`, or `fork` mode) before registry commit |
| `ontology.inspect` | `GET /wopal-space/ontologies/:name/status` | Inspects local Git repo, tracking refs, worktree cleanliness, and directional `FlowAnalysis` segments (no network calls) |
| `ontology.refresh` | `POST /wopal-space/ontologies/:name/refresh` | Fetches remote refs (`git`), queries GitHub PRs (`pr` / `contributions`), and returns updated local `inspection` |
| `ontology.sync` | `POST /wopal-space/ontologies/:name/sync` | Executes quarantined preview (`confirm: false`) or transactional apply (`confirm: true`) per [DESIGN-wopalspace-ontology-sync.md](./DESIGN-wopalspace-ontology-sync.md) |
| `ontology.capability.list` | `GET .../ontologies/:name/capabilities` | Enumerates candidate ontology capabilities without Runtime filtering |

### Space Endpoints

| Operation | Method & Path | Semantics |
| --- | --- | --- |
| `space.resolve` / `.list` | `POST .../resolve` & `GET .../spaces` | Resolves by `:name` or confined directory; reports registry vs disk mismatches without implicit repair |
| `space.init` | `POST /wopal-space/spaces` | Classifies `create \| reuse \| relink \| repair`, validates snapshot/type, materializes `.wopal` sparse worktree + assembly meta, then triggers instance Core Preparation separately |
| `space.projects.list` | `GET /wopal-space/spaces/:name/projects` | Enumerates project directories & worktree facts under registered Space root |
| `space.files.list` / `.read` / `search` / `scan` | `GET .../files`, `.../files/content`, `.../search`, `POST .../scan` | Read-only realpath-confined file browsing, search, and repo/worktree/AGENTS scanning without starting Runtime |
| `space.status` / `space.sync` | `GET .../status` & `POST .../sync` | Reports live assembly/sparse/preparation facts; syncs shared ontology updates safely (`confirm: false` preview, `confirm: true` apply) |
| `space.capability.add` / `.remove` | `POST\|DELETE .../capabilities` | Previews or applies capability assembly changes (`--local` Space `include`/`exclude` vs archetype defaults; adopts untracked Space assets cleanly). Optional `section` (open string, default `"ellamaka"`) applies exclusively to `plugin` selections and fails with `PublicError` (`capabilitySpecInvalid`) on non-plugin refs (`packages/wopalspace/src/space/capability.ts`). |

### Development Flow and Query Endpoints

All paths share the `/wopal-space/spaces/:name` prefix.

| Operation | Method & Path | Semantics |
| --- | --- | --- |
| `df.create` | `POST .../df/create` | Creates one `pending` delivery node; an identical repeated create returns the current snapshot with `alreadyExists`, and an immutable-identity clash is `DF_NODE_CONFLICT` |
| `df.update` | `POST .../df/update` | Applies the non-empty `node.patch`/`edge.add`/`edge.remove`/`group.set`/`group.remove` union atomically against one revision; omitting a field keeps it, explicit `null` clears it, `planIds` replaces as a whole set; a patch carrying a non-patchable key rejects the whole transaction with `DF_REFERENCE_INVALID` instead of applying the remaining fields |
| `df.remove` | `POST .../df/remove` | Removes a `completed` (done-only) or `abandoned` (no outgoing-edge) node with its incident edges and group membership |
| `df.status` | `GET .../df/status` | Returns the current snapshot plus matched and unsatisfied node ids; a missing file is an empty snapshot with `revision: null` |
| `issue.list` / `.view` | `GET .../issues` & `.../issues/view` | Read-only GitHub Issue queries over registered project remotes, deduplicated across SSH/HTTPS; PRs excluded; cursor bound to scope and filters; failures keep their real category (`ISSUE_NOT_FOUND`, `ISSUE_REPO_NOT_FOUND`, `ISSUE_AUTH_REQUIRED`, `ISSUE_REMOTE_FAILED`) regardless of whether a fallback credential exists; proxy authentication failures are `ISSUE_REMOTE_FAILED`, not `ISSUE_AUTH_REQUIRED` |
| `plan.list` / `.view` | `GET .../plans` & `.../plans/view` | Read-only `wopal-plan/v1` documents from registered projects and `.wopal` direct files plus `done/`; legacy files are skipped in list and rejected on view |
| `proposal.list` / `.view` | `GET .../proposals` & `.../proposals/view` | Read-only project, ontology, and product Proposals with `commit`/`content` source versions; explicit branches only from verified isolated worktrees; identity is decided from candidate paths before any document is parsed, so a corrupt sibling cannot hide a duplicate identity; the default and all-products queries keep successful items and report each unavailable scope in `failures`; an explicit project, ontology, or `productId` scope returns its stable error |

The four `df.*` operations are the only writes in this group. They take a Graph-only exclusive lock, re-read and compare the whole `revision`, validate the complete candidate snapshot, and atomically replace the file; a busy lock is `DF_LOCK_BUSY` and is never force-taken. No operation touches Git, reviews, Issues, or documents.

Six query operations read one Flow Graph snapshot per call and attach `activeDeliveries` (non-`done` nodes) plus `graphStatus`; a corrupted graph still returns entity results with `graphStatus: "corrupted"` and `graphError`. The composition layer lives at the Server boundary, so Issue/Plan/Proposal never depend on DF.


## Setup, Core Preparation, and Domain Semantics

### Setup Host Separation & Preparation

- Setup writes only `$WOPAL_HOME/.setup/ellamaka.json` (plus `$WOPAL_HOME/.env` / `ellamaka/data/auth.json` under cross-process locks), never writing `$WOPAL_HOME/ellamaka/**` before Ontology install and `fileHomeSeed` establish Home config and capability roots (`agents/`, `skills/`, `rules/`, `commands/`). See [DESIGN-onboarding.md#home-selection-and-lifecycle](./DESIGN-onboarding.md#home-selection-and-lifecycle).
- **Core Preparation (`@wopal/ellamaka-core`)** runs separately per active entry: `ellamaka serve`/Desktop sidecar defer DSH activation until Setup completion and prepare via `global.runtime.prepare()` (`READY | NEEDS_PREPARATION | PREPARING | BUSY | DEGRADED`); `space.init` runs `CorePreparation.prepare(instance(spaceRoot))` after `.wopal` materialization; `ellamaka run` keeps DSH disabled (`dsh-base`: [DESIGN-dsh-base.md](./DESIGN-dsh-base.md)). Space materialization never rolls back if instance preparation fails or cancels.

### Ontology & Contribute

- `ontology.refresh` combines local `contribute/*` branches, remote tracking branches, and worktrees cleanly (deduplicated per branch), scoping PR queries to the exact `upstream` repo, `origin` fork, head branch, and `main` target without guessing when ambiguous.
- Authoring, PR creation, review updates, and post-merge cleanup remain native Git/`gh` workflows driven by `ontology-evolution`; `ontology.sync` reconciles merged squash/rebase ancestry cleanly without deleting contribution branches or worktrees automatically.

### Space Assembly & Capability Layers

Space identity rests on the Space registry, root path, `space/<name>` branch, `.wopal/` worktree, and `.wopal-space/space-meta.json`. Capability composition combines three ordered layers: the shared Ontology pool, archetype defaults, and per-Space `include`/`exclude` overrides. Untracked capability files remain working-tree state until explicitly adopted into the Space branch, and multi-repo mutations (Ontology content vs Space metadata) pre-check invariants before writing and report partial commit outcomes transparently without claiming cross-repo atomicity.

## Data and State Model

| State / Resource | Owner | Storage / Truth Rule |
| --- | --- | --- |
| `$WOPAL_HOME/.setup/ellamaka.json` | `@wopal/wopalspace/setup` | Recovery cursor (`version: 1`, `currentStep`, `completed`); live facts always win |
| `$WOPAL_HOME/.env` & `ellamaka/data/auth.json` | `fileCredentials` | Locked atomic writes for `GITHUB_TOKEN` & API keys |
| `$WOPAL_HOME/config/settings.jsonc` | Host settings + `product-settings` | Canonical JSONC for `wopal.dsh.web.enabled`, `wopal.gateway`, `wopal.execution.*` |
| Ontology registry & repo | `@wopal/wopalspace/ontology` | Local registry JSON + actual Git repo (`origin` / `upstream`) |
| Space registry & `<space>/.wopal` | `@wopal/wopalspace/space` | Space registry + sparse worktree + `.wopal-space/space-meta.json` |
| `<space>/.wopal-space/flow-graph.json` | `@wopal/wopalspace/df` | Single local runtime snapshot (`wopal-flow-graph/v1`); whole-snapshot `revision`, Graph-only lock and atomic temp files under `flow-graph.json.*`; not committed to Git |
| Setup active plan/run cache | `createSetupService` memory | Single in-flight lock + bounded `MAX_RETAINED = 64` history |

## Business Rules and Failure Boundaries

1. Setup, Ontology, and Space business rules reside solely in `@wopal/wopalspace`; Wopal CLI Product and Evolution workflows never re-implement or relocate into WopalSpace.
2. Core Runtime (`Session`/`Agent`/`PTY`/`Tool`) maintains zero reverse dependency on `@wopal/wopalspace`.
3. Every mutating setup action requires a locked Home (`SETUP_HOME_UNCONFIRMED` otherwise) and valid plan fingerprint (`SETUP_PLAN_STALE` on external drift); once locked, Home cannot be re-selected in-process (`SETUP_HOME_LOCKED`), failed persistence keeps Home unlocked (`SETUP_HOME_PERSIST_FAILED`), and `setup.complete` fails closed on unmet goals (`SETUP_INCOMPLETE`) or state-file write errors (`SETUP_STATE_WRITE_FAILED`).
4. Read-only operations (`inspect`, `list`, `search`, `scan`, `status`, `capability.list`, preview sync) never perform network fetches, Git mutations, or implicit repairs.
5. `realpath` confinement rejects any Space file/project escape beyond the registered Space root; `.wopal-space` and `flow-graph.json` are resolved through symlinks before any read or replace, a graph location outside the Space and a dangling graph symlink are both `DF_REFERENCE_INVALID`, and a Proposal scope root is validated before any Git call; secrets are scrubbed across all errors, progress streams, and state snapshots.
6. Multi-repo Space capability operations report independent commit outcomes transparently on partial failure without corrupting assembly state or deleting untracked user files.
7. DF marks delivery facts only. It never executes Git, review, correction, or cleanup; a Git success followed by a Graph write failure is reconciled by the caller after rereading the real result, never by re-integrating.
8. DF state rules are enforced on the complete candidate snapshot: immutable identity, legal transitions, cleared conclusions whenever reviewed scope changes, `done` lock, `direct` forbidding plan ids, and `plan` requiring at least one before `implementing`; validation never mutates a stored snapshot.
9. Worktree identity is a real-path fact: the reference must resolve to a real directory (a regular file is `DF_REFERENCE_INVALID`), with no escape from the Space root, no project or ontology identity alias, no overlapping active directories, and no same-project duplicate branch; DF validates only and never creates or switches a Git worktree.
10. Query operations read authoritative owners separately and link them at the Server composition boundary; they never create a second project/plan/proposal authority, take a Git lock, fetch, or check out. One unscannable scope reports its own failure instead of aborting the aggregation, and an unscannable scope is never reported as a missing document.
