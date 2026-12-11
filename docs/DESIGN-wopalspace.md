# WopalSpace Application Domain

> **Status**: Active
> **Updated**: 2026-12-10
> **Parent**: `./DESIGN.md`
> **Parent Architecture**: `../../../docs/products/wopal-space/DESIGN.md`
> **Parent Product**: `../../../docs/products/wopal-space/PRD.md`
> **Scope**: Internal `@wopal/wopalspace` application domain covering Setup, Ontology, Space, and narrow Product Settings mutations

## Overview and Scope

`@wopal/wopalspace` is Ellamaka's private monorepo application layer consolidating WopalSpace domain logic — **Setup**, **Ontology**, **Space**, and controlled **Product Settings** writes — so Web Onboarding, Workbench, and Wopal CLI (`@wopal/ellamaka-sdk/local`) share one set of rules rather than duplicating state machines.

| Domain | Ownership & Responsibility |
| --- | --- |
| `setup` | First-run Home lock/bootstrap, setup inspection, single-flight plan/execute/progress/cancel, `.setup` recovery state, GitHub/provider credential locking |
| `ontology` | Ontology install (`clone`/`fork`), registry, local Git/source-chain inspection (`inspect`), remote fetch/PR lookup (`refresh`), quarantined sync (`preview`/`apply`), and capability pool enumeration |
| `space` | Space resolution, listing, initialization/repair, `.wopal` sparse worktree assembly, sandboxed file queries/search/scan, sync, and capability selection (`include`/`exclude`/archetype) |
| `product-settings` | Schema-validated writes to `$WOPAL_HOME/config/settings.jsonc` (`wopal.dsh.web.enabled` toggle and whole-object `wopal.gateway` configuration updates) |

Non-goals explicitly excluded from `@wopal/wopalspace`:
- Product package installation, repair, and cross-product inventory (owned by Wopal CLI Product);
- Ontology evolution authoring/submission/worktree workflows (owned by Wopal CLI + `ontology-evolution` skills);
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
- Stable `:name` registry keys (`displayName` is presentation-only) and uniform `{ items, total }` lists;
- Uniform `PublicError` (`code`, `message`, optional redacted `suggestion`) mapped directly in `HttpApiEndpoint`;
- Zero mutation on read-only operations (`inspect`, `list`, `search`, `status`, `scan`, `plan`, `capability.list`) — zero implicit network fetches, runtime instances, file repairs, or registry writes;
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
| Setup active plan/run cache | `createSetupService` memory | Single in-flight lock + bounded `MAX_RETAINED = 64` history |

## Business Rules and Failure Boundaries

1. Setup, Ontology, and Space business rules reside solely in `@wopal/wopalspace`; Wopal CLI Product and Evolution workflows never re-implement or relocate into WopalSpace.
2. Core Runtime (`Session`/`Agent`/`PTY`/`Tool`) maintains zero reverse dependency on `@wopal/wopalspace`.
3. Every mutating setup action requires a locked Home (`SETUP_HOME_UNCONFIRMED` otherwise) and valid plan fingerprint (`SETUP_PLAN_STALE` on external drift); once locked, Home cannot be re-selected in-process (`SETUP_HOME_LOCKED`), failed persistence keeps Home unlocked (`SETUP_HOME_PERSIST_FAILED`), and `setup.complete` fails closed on unmet goals (`SETUP_INCOMPLETE`) or state-file write errors (`SETUP_STATE_WRITE_FAILED`).
4. Read-only operations (`inspect`, `list`, `search`, `scan`, `status`, `capability.list`, preview sync) never perform network fetches, Git mutations, or implicit repairs.
5. `realpath` confinement rejects any Space file/project escape beyond the registered Space root; secrets are scrubbed across all errors, progress streams, and state snapshots.
6. Multi-repo Space capability operations report independent commit outcomes transparently on partial failure without corrupting assembly state or deleting untracked user files.
