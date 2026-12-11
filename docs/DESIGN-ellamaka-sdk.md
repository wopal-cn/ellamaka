# Ellamaka SDK — Unified Public API and Client Transport

> **Status**: Active
> **Updated**: 2026-12-10
> **Parent**: `./DESIGN.md`
> **Parent Architecture**: `../../../docs/products/wopal-space/DESIGN.md`
> **Parent Product**: `../../../docs/products/wopal-space/PRD.md`
> **Scope**: `@wopal/ellamaka-sdk` public HttpApi contract, OpenAPI 3.1 generation, generated v2 client, HTTP/trusted-local transports, Plugin client compatibility, and npm publication boundaries

## Overview and Scope

`@wopal/ellamaka-sdk` is Ellamaka's sole public service SDK, providing a single generated `EllamakaClient` contract over both **Ellamaka Runtime** APIs (`global`, `session`, `pty`, `provider`, `event`, etc.) and **WopalSpace** APIs (`wopalSpace.setup`, `wopalSpace.ontology`, `wopalSpace.space`). Official Workbench/Onboarding-specific projections live in a separate **Official App BFF** composition inside the Server (`packages/ellamaka-app/src/bff/gen`) and are excluded from the public SDK and its SemVer.

This document specifies SDK/BFF ownership boundaries, canonical OpenAPI 3.1 generation, all public entrypoints, HTTP vs `/local` Worker transports, `PluginInput.client` compatibility, versioning, and publication constraints. Complete WopalSpace endpoint business semantics reside in [DESIGN-wopalspace.md](./DESIGN-wopalspace.md#public-operations).

## Ownership Boundary

```text
Ellamaka Runtime schemas/services       private @wopal/wopalspace
              │                                 │
              └──────────────┬──────────────────┘
                             ▼
                 Public Platform HttpApi ──▶ OpenAPI 3.1 ──▶ @wopal/ellamaka-sdk
                                                               (generated client/types)

Runtime + WopalSpace facts ──▶ Official App BFF HttpApi ──▶ ellamaka-app private client
```

- Lower Runtime modules carry zero dependency on `@wopal/wopalspace`.
- Server composition mounts both Public Platform HttpApi and Official App BFF HttpApi on one authenticated HTTP listener without calling back into itself over HTTP/SDK loops.
- `@wopal/wopalspace` stays private and unpublished; `@wopal/ellamaka-sdk/local` bundles required application primitives into a self-contained Worker build for Wopal CLI.

## Canonical Contract, API Families, and BFF Boundary

### OpenCode Lineage & Client Consistency

Ellamaka branded symbols (`EllamakaClient`, `createEllamakaClient`, `createEllamakaServer`, `createEllamakaTui`, `createEllamaka`) form the canonical v2 surface (legacy OpenCode symbols remain pure aliases without a second generated codebase). Every endpoint schema originates from Effect `Schema` + `HttpApiEndpoint`/`HttpApiGroup` definitions, regenerating `v2/gen/types.gen.ts`, `v2/gen/client/types.gen.ts` (SseFn patch in `script/build.ts`), and `v2/gen/sdk.gen.ts` all-or-nothing. Partial or stale regeneration causes silent field drops in runtime parameter mapping with no error or log; verify every payload change by full regeneration (`./packages/sdk/js/script/build.ts`) and confirming the field appears in both generated types and runtime mappers.

### API Families

| API Family | Canonical Owner | Publication Scope |
| --- | --- | --- |
| `global`, `health`, `control`, `session`, `message`, `agent`, `pty`, `provider`, `tool`, `event` | Ellamaka Runtime | Public Platform SDK |
| `wopalSpace.setup`, `wopalSpace.ontology`, `wopalSpace.space` | `@wopal/wopalspace` | Public Platform SDK (`/http`; `/local` excludes Setup/Runtime) |
| Workbench tree, creation locations, session provision, DSH embed URL | `@wopal/ellamaka-app` BFF | App-private only (`GET /doc` tagged internal, never exported in SDK) |

### Session Settings & Message Acceptance

Sessions persist selected model, per-model reasoning effort levels, and per-session sandbox preferences atomically on creation and partial update (`packages/opencode/src/session/session.ts`, `projectors.ts`, `httpapi/handlers/session.ts`). `session.promptAsync` returns `204` after durable user message storage while assistant generation runs asynchronously, allowing idempotent lookup verification on disconnect. `provider.refreshWopal()` (`POST /provider/wopal/refresh`) exposes saved Gateway catalog refresh status/diagnostics while leaving UI connection probing to the BFF/Workbench layer.

## Official App BFF Boundary

Official App BFF serves UI-specific compositions (Session Tree navigation, creation locations, combined session creation, DSH iframe URL retrieval) without duplicating core domain state machines or holding reusable WopalSpace/Runtime capabilities hostage from the public SDK. Running Servers expose both surfaces under `GET /doc` clearly tagged, enforced by the same Server Basic/cookie authentication boundary rather than documentation visibility.

## Plugin Client Compatibility

`@wopal/ellamaka-plugin` injects `PluginInput.client`, preserving backward-compatible `{ path, query, body }` operation wrappers adapted directly onto the single canonical generated client (retaining non-enumerable `_client.getConfig()` for installed legacy plugins while new plugins use `PluginInput.serverFetch`, `serverUrl`, and `serverHeaders`). In-process host contexts without a network listener pass `http://opencode.internal` as `serverUrl`, dispatching via `serverFetch` rather than hardcoded ports or external network calls.

## Interfaces and Contracts

### Public Entrypoints

`packages/sdk/js/package.json` publishes 13 explicit entrypoints without import-time side effects:

| Entrypoint | Purpose |
| --- | --- |
| `.` | Core public SDK exports, generated client/types, factories |
| `./http` | Thin HTTP/SSE/WS connector targeting an existing Ellamaka Server (`./v2/client`) |
| `./local` | Self-contained trusted-local WopalSpace Worker (`wopalSpace.ontology` / `wopalSpace.space`) |
| `./client`, `./server` | V1/top-level client & server host lifecycle helpers |
| `./v2`, `./v2/client`, `./v2/server` | Canonical v2 namespace, client helpers, and server host wrapper |
| `./v2/gen/sdk`, `./v2/gen/types`, `./v2/gen/client` | Generated v2 SDK operations, TypeScript contracts, and client runtime primitives |
| `./openapi`, `./openapi.json` | Canonical Public Platform OpenAPI 3.1 document (code module and raw JSON) |

Root imports never start a Worker, launch Server/DSH runtimes, or probe user directories.

### Transports & Discovery

- **HTTP Transport (`./http`)**: Connects browser Workbench, Desktop Renderer, and remote CLI/agents to a live Server (`http(s)` / `SSE` / `WS`); callers cannot override Server-locked `WOPAL_HOME` or DSH closure identity via request parameters. Setup runs exclusively via Web `/onboarding` over HTTP, and local TUI threads dispatch `app.fetch(Request)` across internal Worker RPCs using identical generated shapes.
- **Local WopalSpace Transport (`./local`)**: Exposes WopalSpace application operations (`ontology.*`, `space.*` including self-contained local instance dependency preparation) inside an isolated Worker RPC wrapper without TCP listeners or unpublished runtime npm dependencies. Setup and full Runtime endpoints reject calls on `/local`.
- **Contract Discovery**: Running Servers expose `GET /doc` (Public Platform + tagged App BFF), npm releases bundle `@wopal/ellamaka-sdk/openapi.json` (Public Platform subset canonicalized to match `/doc`), and source-tree contract exports enable conflict checking and client regeneration cleanly.

## Authentication, Versioning, and Publication

- **Authentication**: Uses Ellamaka Server's single host authentication boundary cleanly across Runtime and WopalSpace HTTP routes, without separate per-resource IAM or an independent onboarding auth stack. Local Worker transport assumes trusted host invocation while preserving path confinement and secret redaction.
- **Versioning**: `@wopal/ellamaka-sdk` follows one independent SemVer line (`PATCH` non-breaking fixes, `MINOR` backward-compatible operations/optional fields, `MAJOR` breaking route/input/auth changes), decoupled from Ellamaka CLI/Desktop/Wopal CLI product versions and DSH `closureVersion`.
- **Publication & Cross-Project Dev**: Independent npm release pipeline verifies side-effect-free exports, full `openapi.json`, compiled `/local` self-contained bundle, `npm pack`, and clean external install (`verify:local` in `packages/sdk/js/script/verify-local.ts`), which builds and executes both a clean Node consumer and a real Node Single Executable Application (`--experimental-sea-config` -> `sea-prep.blob` -> `postject` `NODE_SEA`), failing release on any non-zero exit or unexpected output. Cross-project local integration builds publish-shaped SDK overlays without committing permanent `file:`/`link:` dependencies to manifests or lockfiles.

## Data and State Model

- SDK artifacts are stateless generated clients and self-contained Worker code (`packages/sdk/js/dist/` + `openapi.json`), carrying zero persistent runtime databases of their own.
- Local Worker invocations accept explicit host context (`HostContext: { wopalHome, directory? }`) per invocation without caching mutated global state across callers.

## Business Rules and Failure Boundaries

1. `@wopal/ellamaka-sdk` is the sole external platform SDK; root imports execute zero runtime side effects.
2. Public OpenAPI (`openapi.json`) matches the Public Platform subset of live `GET /doc`; App BFF schemas never enter public SDK exports or SemVer compatibility commitments.
3. `/http` and `/local` share identical generated DTOs/error unions (`SETUP_*`, `ONTOLOGY_*`, `SPACE_*`); `/local` rejects Setup and Runtime operations cleanly before business execution and bundles zero unpublished private runtime dependencies.
4. `createEllamakaServer` / `createEllamakaTui` host helpers separate process lifecycle cleanly from transport and business schemas.
5. `PluginInput.client` preserves legacy wrapper parameters backed by canonical generated operations rather than reintroducing dual DTO definitions; removed operations fail explicitly rather than faking success.
