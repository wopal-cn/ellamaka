# Onboarding & Setup

> **Status**: Active
> **Updated**: 2026-12-10
> **Parent**: `./DESIGN.md`
> **Parent Architecture**: `../../../docs/products/wopal-space/DESIGN.md`
> **Parent Product**: `../../../docs/products/wopal-space/PRD.md`
> **Scope**: First-run initialization gate, `@wopal/ellamaka-app` `/onboarding` wizard, `@wopal/wopalspace/setup` host service, Home binding, and pre-Workbench Core Preparation

## Overview and Scope

Ellamaka ships unified first-run initialization inside `@wopal/ellamaka-app` (`/onboarding`), backed by `@wopal/wopalspace/setup` mounted on the single Ellamaka Server (`@opencode/SetupHost`). Server-hosted entrypoints (`ellamaka serve`, `ellamaka web`, and Electron Desktop sidecar) share this server-side setup fact evaluation and recovery file (`$WOPAL_HOME/.setup/ellamaka.json`); native CLI commands (`ellamaka` TUI and `ellamaka run`) do not read Setup state (`packages/opencode/src/index.ts` `SERVER_COMMANDS = {"serve", "web"}`) — TUI falls back to preparing the Tools profile directly while `ellamaka run` stays permanently DSH-disabled.

This document specifies present-state frontend ownership, startup gating, Home resolution and lock semantics, setup execution flow, Core Preparation timing relative to Space initialization, and authentication/failure boundaries. Server transport details live in [DESIGN-ellamaka-sdk.md](./DESIGN-ellamaka-sdk.md), domain implementation in [DESIGN-wopalspace.md](./DESIGN-wopalspace.md), and Desktop sidecar coordination in [DESIGN-desktop.md](./DESIGN-desktop.md).

## Frontend Ownership

GUI Onboarding and Setup live in `@wopal/ellamaka-app` (`packages/ellamaka-app/src/pages/onboarding/`), built over the shared UI primitives (`@wopal/ui`) and rendered inside the same Solid router (`AppInterface`) as Workbench (`/workbench`) and single-directory session views.

- **Single frontend implementation**: Browser (`ellamaka serve` / `web`) and Electron Desktop render the identical `/onboarding` route from one codebase rather than maintaining separate Desktop-only wizard views.
- **Bootstrap isolation**: Route policy (`packages/ellamaka-app/src/context/bootstrap-policy.ts`) classifies `/onboarding` as a bare pre-Home surface so global config (`shouldBootstrapGlobalConfig`) and directory-scoped instance queries (`shouldBootstrapInstance`) do not run before Setup completes Home initialization.

## Application Startup Gate

At renderer startup, `StartupGate` (`packages/ellamaka-app/src/startup-gate.tsx`) queries `sdk.client.wopalSpace.setup.inspect()` (receiving `{ locked, completed }` facts derived from server-side setup state and Home lock):

- **Blocked entry**: When `!locked || !completed`, routes outside `/onboarding` redirect to `/onboarding`, blocking access to `/workbench` and session views until initialization finishes.
- **Completed entry**: When `locked && completed`, accessing `/startup` redirects to `/workbench`; leaving `/onboarding` triggers a fresh `inspect()` re-evaluation before unlocking main UI children.
- **Standalone inspection fallback**: Failures while reading setup state display an explicit retry UI rather than silently bypassing Setup or falling back to an unlocked default Home.

## Setup Ownership

`@wopal/wopalspace/setup` (`packages/wopalspace/src/setup/service.ts`) is the sole owner of installation facts, plan validation, single-flight action execution, credential writes, and recovery state persistence (`$WOPAL_HOME/.setup`). `@opencode/SetupHost` (`packages/opencode/src/wopal/setup-host.ts`) adapts Server-injected `OntologyService`, `SpaceService`, and `WopalHomeBinding` into `createSetupService` so Onboarding reuses the exact same Ontology and Space registries as Workbench and CLI.

## Product Boundary

Setup prepares shared product foundations (`WOPAL_HOME`, credentials, `wopal-space-ontology`, initial Space instance, and optional AI provider auth), while engine/runtime closure readiness stays decoupled:

- **Persisted setup vs. live facts**: `$WOPAL_HOME/.setup` stores only `version: 1`, `currentStep`, `steps`, `errors`, `completed`, `startedAt`, and `updatedAt`. Credentials never enter `.setup`; live machine facts (Home lock, files on disk, GitHub auth, Ontology/Space status, provider auth) always govern which goal still requires execution.
- **Runtime gate non-persistence**: DSH Core Preparation readiness (`runtime-preparation`) is evaluated at runtime during navigation and never persisted into `.setup`.
- **Single in-flight lock**: Only one `setup.execute` action runs per host process; concurrent execute requests fail with `SETUP_OPERATION_BUSY`.

## Home Selection and Lifecycle

`SetupHomeBinding` (`packages/wopalspace/src/setup/home-binding.ts`) resolves `WOPAL_HOME` and determines whether it is locked:

- **Pre-lock selection**: When `WOPAL_HOME` is not yet locked at startup (`isWopalHomeLockedAtStartup`), `setup.home.select` (`packages/opencode/src/wopal/setup-host.ts`) validates that the path is absolute (`SETUP_HOME_INVALID`), persists the user shell managed block (`# >>> wopal home >>>`, skipped when `WOPAL_DEV=1`), and applies `wopal.rebindHome(path)` + `process.env.DSH_HOME` (directory writability is verified subsequently as a `foundation` fact, not during `select`). If persistence fails (`SETUP_HOME_PERSIST_FAILED`), Home stays unlocked and Setup does not start.
- **Locked root & host-lifetime immutability**: Once confirmed (either at startup or via `setup.home.select`), Home is immutable for the lifetime of that Ellamaka Host (`SETUP_HOME_LOCKED` on re-select). Foundation, GitHub, Ontology, Space, Core Preparation, Workbench, and child processes consume the same locked value; page reloads, re-inspects, or shell env changes never re-resolve Home (changing Home requires updating persistent `WOPAL_HOME` and restarting the Host).
- **Core foundations**: `fileFoundation` creates `WOPAL_HOME` if absent and checks writability; `fileHomeSeed` reads `<ontologyPath>/config/settings.jsonc` (`ellamaka` block), fills missing keys under `$WOPAL_HOME/config/settings.jsonc` non-destructively, and ensures the four empty capability roots `agents/`, `skills/`, `rules/`, and `commands/` exist.

## Initialization Flow

`ONBOARDING_STEPS` (`packages/ellamaka-app/src/pages/onboarding/step-controller.ts`) organizes onboarding into four UI phases and seven sequential steps:

| Phase | Step ID | Setup Goal / Action | Notes |
| --- | --- | --- | --- |
| 1. Working Root | `system-check` | `foundation` | Confirm / bind `WOPAL_HOME` |
| 2. Prerequisites | `github-auth` | `github` | Optional / skippable (`clone` mode skips; `fork` checks `gh` auth / token) |
| 2. Prerequisites | `ontology-setup` | `ontology` | Install `wopal-space-ontology` (`fork` or `clone`) & seed Home settings/roots |
| 3. Space & Runtime | `create-space` | `space` | Create initial Space (`isOptionalStep` becomes skippable when verified spaces exist) |
| 3. Space & Runtime | `runtime-preparation` | `prepareRuntime()` | Triggers `POST /global/runtime/prepare` (gated before `ai-provider`/`done`) |
| 3. Space & Runtime | `ai-provider` | `provider` | Optional API key / provider auth step |
| 4. Launch | `done` | `setup.complete` | Revalidates plan fingerprint, marks `completed: true`, opens `/workbench` |

- **GitHub identity probe & credential hygiene (`packages/wopalspace/src/setup/github.ts`, `github-credentials.ts`)**: Probes strictly in order (1) local `gh api user` with `GITHUB_TOKEN`/`GH_TOKEN` stripped so stale shell tokens cannot mask real `gh` login, (2) inherited process `GITHUB_TOKEN`/`GH_TOKEN` (read-only, never copied into `$WOPAL_HOME`), and (3) `$WOPAL_HOME/.env` token. Verification failure falls through to the next source; an unverified token line in `.env` does not count as configured.
- **Fork vs. clone & fork failure recovery (`ontology-options.ts`, `setup-flow.ts`)**: `fork` (origin = user fork, upstream = `wopal-cn`) is offered and defaulted only when local `gh` login is available; otherwise only `clone` is selectable. Fork failures (permissions, org policy, naming conflict, creation failure) belong to the Ontology step, re-derive visible steps from live facts (stale fork failures must never masquerade as auth failures), and never silently downgrade to `clone`; `github` enters the plan only on the `fork` path.
- **Minimum `completed` definition & plan freshness**: `setup.complete` writes `completed: true` only when Home foundation is valid/writable, `$WOPAL_HOME/config/settings.jsonc` contains a usable `ellamaka` block, Ontology is readable, a verified assembly/worktree Space exists, and requested setup inputs have been handled (`SETUP_INCOMPLETE` otherwise). Runtime readiness and product installation never enter `completed`. Plan creation (`setup.plan`) generates a `fingerprint` from live facts, and both `setup.execute` and `setup.complete` reject stale plans (`SETUP_PLAN_STALE`).

## Core Preparation Timing

Onboarding explicitly sequences host runtime preparation after initial Space creation:

1. **Space precedes runtime preparation**: Creating the first Space completes before `runtime-preparation` runs, keeping `create-space` unblocked even if closure downloads take time or fail cleanly to `degraded`.
2. **Foreground visibility during Onboarding**: `OnboardingRoot` calls `sdk.global.runtime.prepare()` interactively on `runtime-preparation`, streaming/displaying progress rather than hiding first-run DSH closure preparation behind Workbench startup.
3. **Fallback & idempotency**: `POST /global/runtime/prepare` is idempotent on `@wopal/ellamaka-core` — already-`READY` closures return immediately, and non-Onboarding headless/direct launches invoke the same single-flight controller on startup (see [DESIGN-dsh-base.md](./DESIGN-dsh-base.md#core-readiness-and-preparation)).
4. **Independent completion state**: Setup completion (`completed: true` in `.setup`) unlocks Workbench even if DSH reports `degraded` or `disabled`, ensuring native Ellamaka functionality remains usable.

## Space Instance Preparation

During the `space` goal, `@opencode/SetupHost` delegates `space.init({ name, root, type })` to the shared `SpaceService`, creating the Space directory, `.wopal` ontology sparse worktree, initial `.wopal` settings baseline, and Space registry entry before marking the Space verified.

## Interfaces and Contracts

All setup endpoints are served under `@wopal/ellamaka-sdk` `wopalSpace.setup.*` routes mounted on the Ellamaka Server and consume `SetupClient` in `@wopal/ellamaka-app`:

| Operation | Mechanism | Contract |
| --- | --- | --- |
| `setup.inspect` | Sync query | Returns live `SetupFacts`, satisfied `goals`, `state`, and `fingerprint` |
| `setup.home.select` | Sync mutation | Validates & binds `WOPAL_HOME` when not yet startup-locked |
| `setup.plan` | Sync mutation | Computes ordered `actions` & `fingerprint` for requested `SetupGoal[]` |
| `setup.execute` | Async run + SSE | Starts one goal action (`foundation`/`github`/`ontology`/`space`/`provider`); rejects concurrent runs with `SETUP_OPERATION_BUSY` |
| `setup.progress` / `.events` | Poll + SSE replay | Streams progress events (`sequence`, `phase`, redacted `message`) and terminal snapshot |
| `setup.cancel` | Sync signal | Signals `AbortController` on active setup run |
| `setup.complete` | Sync mutation | Verifies plan goals satisfied, writes `.setup` `completed: true` |
| `global.runtime.prepare` | Sync / single-flight | Prepares host DSH runtime closure (`ready`, `degraded`, or `disabled`) |

## Data and State Model

| Artifact / State | Owner | Persistence & Contents |
| --- | --- | --- |
| `$WOPAL_HOME/.setup` | `@wopal/wopalspace/setup` | Recovery cursor (`version: 1`, `currentStep`, `steps`, `errors`, `completed`, timestamps) |
| `$WOPAL_HOME/.env` | `fileCredentials` | `GITHUB_TOKEN` (atomic locked write, redacted in logs/events) |
| `$WOPAL_HOME/ellamaka/data/auth.json` | `fileCredentials` | Provider API keys (`{ type: "api", key }`, cross-process locked atomic write) |
| `$WOPAL_HOME/config/settings.jsonc` | `fileHomeSeed` + Settings | Seeded from `<ontologyPath>/config/settings.jsonc` `ellamaka` block on first install |
| `$WOPAL_HOME/{agents,skills,rules,commands}` | `fileHomeSeed` | User-owned shared capability root directories |

In-memory `plans` and finished `runs` maps inside `createSetupService` retain at most `MAX_RETAINED = 64` entries for short-lived reconnects inside the active host process.

## Authentication

Onboarding shares the single Ellamaka Server authentication boundary (`Basic` / session cookie when Server auth is enabled) with Workbench and WopalSpace APIs, without introducing separate onboarding credentials or per-Space IAM. Secret tokens submitted for GitHub or AI providers are passed directly to `fileCredentials` under file locks, excluded from `.setup`, and scrubbed via `redactSecret` from all progress events, logs, and `PublicError` responses.

## Business Rules and Failure Boundaries

1. `StartupGate` strictly blocks access to `/workbench` and directory session routes whenever `!locked || !completed`; inspection errors show an explicit retry view instead of bypassing Setup.
2. Live filesystem, auth, Ontology, and Space facts always outrank persisted `.setup` step markers; manual cleanup or partial interruption resumes cleanly at `resolveSetupStep(facts)`.
3. Every `setup.execute` / `setup.complete` verifies plan existence and fingerprint freshness, failing closed with `SETUP_PLAN_NOT_FOUND` or `SETUP_PLAN_STALE` on external drift.
4. Credential writes (`setGithubToken`, `setProviderKey`) lock target files across processes and fail closed if existing `.env` or `auth.json` is corrupt or unreadable (`SETUP_HOME_CONFIG_FAILED`), never overwriting unparseable user files.
5. `runtime-preparation` failure (`degraded`) reports diagnostics without blocking user completion of Setup or native Workbench access.
