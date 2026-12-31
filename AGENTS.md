---
name: Ellamaka AGENT RULES
description: Long-lived architecture boundaries, implementation, logging, release, and verification rules for Ellamaka
maintenance: Maintain only when a long-lived agent work boundary, command, or gate changes; never record one-off tasks, implementation facts, or incident history. Maintaining this file must follow the agent-rules maintenance specification in space-master.
---

# Agent Development Rules

## Canonical References

- [DESIGN](docs/DESIGN.md) is the authority for present-state behavior and detailed architecture contracts; read sub-designs as the task requires — the document index lives in DESIGN.md.
- Docs rules: [docs/AGENTS.md](docs/AGENTS.md).
- For every changed package or subdirectory, also follow its nearest `AGENTS.md`; local rules refine this project rulebook and never replace the parent Testing/TDD, safety, logging, or review requirements.
- This file keeps the stable rules an agent must follow while implementing and verifying; detailed data models, flows, and APIs stay in their owning DESIGN, but a rule is not dropped here merely because a DESIGN also describes it.

## Architecture and Directories

Ellamaka combines Runtime, a Server composition host, the private WopalSpace application service, and the official App BFF. The Server may mount Public Platform API and App-private BFF on one host; lower-level Runtime does not depend on either WopalSpace or the App BFF. Browser/Desktop use the public SDK for platform capabilities and an app-private generated client for official App projections, while Wopal CLI owns Product management. The architectural boundaries are in DESIGN; this filesystem map lists only paths that currently exist.

| Path                                                                                                                         | Module responsibility                                                                                                                                                                                | Local rules                           |
| ---------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| packages/ellamaka-core/                                                                                                      | Shared product primitives for paths, processes, files, and logging                                                                                                                                   | —                                     |
| packages/opencode/src/cli/                                                                                                   | Ellamaka CLI entry, command routing, and TUI startup                                                                                                                                                 | ./packages/opencode/AGENTS.md         |
| packages/opencode/src/config/, packages/opencode/src/plugin/                                                                 | Configuration evaluation and plugin assembly                                                                                                                                                         | ./packages/opencode/AGENTS.md         |
| packages/opencode/src/server/                                                                                                | Server composition, Root/Instance APIs, HTTP and event connections; WopalSpace handler integration is under routes/instance/httpapi/                                                                 | ./packages/opencode/AGENTS.md         |
| packages/opencode/src/session/, packages/opencode/src/agent/, packages/opencode/src/permission/, packages/opencode/src/tool/ | Runtime sessions, agents, permission evaluation, and tool execution                                                                                                                                  | ./packages/opencode/AGENTS.md         |
| packages/opencode/src/workbench/                                                                                             | Server-side Workbench composition of Runtime and Space data                                                                                                                                          | ./packages/opencode/AGENTS.md         |
| packages/ellamaka-cordis/                                                                                                    | DSH closure loading, Cordis lifecycle, and profile bridge                                                                                                                                            | ./packages/ellamaka-cordis/AGENTS.md  |
| packages/sdk/js/                                                                                                             | Public Runtime/WopalSpace contracts and generated client                                                                                                                                             | —                                     |
| packages/ellamaka-app/                                                                                                       | Shared Browser/Desktop Onboarding and Workbench UI plus ownership of the Official App BFF contract/client                                                                                            | ./packages/ellamaka-app/AGENTS.md     |
| packages/ellamaka-desktop/                                                                                                   | Electron shell and Server sidecar lifecycle                                                                                                                                                          | ./packages/ellamaka-desktop/AGENTS.md |
| packages/ellamaka-brand/                                                                                                     | Brand constants, WopalSpace marker detection, and Wopal installation path guard                                                                                                                      | ./packages/ellamaka-brand/AGENTS.md   |
| packages/ellamaka-release/                                                                                                   | CLI/Desktop product builds, identity, and release                                                                                                                                                    | ./packages/ellamaka-release/AGENTS.md |
| packages/ellamaka-devtools/ | Repository development, verification, test orchestration and contract generation; product packages must not depend on @wopal/ellamaka-devtools | — |
| packages/effect-drizzle-sqlite/                                                                                              | Vendored generic Drizzle + Effect + SQLite adapter                                                                                                                                                   | ./packages/effect-drizzle-sqlite/AGENTS.md |
| packages/wopalspace/                                                                                                         | Private WopalSpace application service: Setup, Ontology, and base Space business, exposed only through the Public Platform SDK                                                                       | ./packages/wopalspace/AGENTS.md       |
| packages/plugin/                                                                                                             | Public plugin contract (`@wopal/ellamaka-plugin`)                                                                                                                                                    | ./packages/plugin/AGENTS.md           |
| scripts/                                                                                                                     | User-facing convenience scripts only: build, dev, release, debug. Every script must be registered in `scripts/README.md`. CI gates, test harnesses, and other tooling belong to the package that owns them. Scripts are thin conveniences verified by code review and manual smoke on the target platform, not by automated suites; logic needing automated tests belongs in the owning package. | —                                     |

Keep these boundaries in mind when choosing an owner:

- Space configuration and Runtime instances are scoped by request directory; process environment does not select the current Space for a multi-directory Server.
- Capability discovery is not Agent execution authorization. Reading configuration or passively querying Workbench facts does not activate a directory Runtime.
- The Ellamaka build that actually starts a Runtime prepares its own runtime resources. It does not scan or prewarm other installed products. ellamaka run remains native-only with DSH disabled.

- For Ellamaka development-environment operation, debugging, or verification, load [ellamaka-dev](.agents/skills/ellamaka-dev/SKILL.md) and verify the target Home, Space, source checkout, and actual listeners.

## Development Commands

| Scenario                   | Command                                                          | When                                              |
| -------------------------- | ---------------------------------------------------------------- | ------------------------------------------------- |
| Lint                       | bun run lint                                                     | After code changes                                |
| Format check               | bun run format:check                                             | After changing any formattable file               |
| CSS check                  | bun run --cwd packages/ellamaka-app lint:css                     | After CSS changes                                 |
| Full typecheck             | bun run typecheck                                                | After TypeScript changes                          |
| Test isolation gate        | bun run check:test-isolation                                     | After any test/fixture/preload/test-config change |
| Cross-package unit tests   | bun run test:unit                                                | Repo-wide unit orchestration                      |
| Cross-package integration  | bun run test:integration                                         | Repo-wide integration orchestration               |
| Cross-package e2e          | bun run test:e2e                                                 | Repo-wide e2e orchestration                       |
| opencode unit tests        | bun run test:unit (from packages/opencode/)                      | Runtime unit tests                                |
| opencode integration tests | bun run test:integration (from packages/opencode/)               | Server or cross-module changes                    |
| App unit tests             | bun run test:unit --force-exit (from packages/ellamaka-app/)     | Frontend behavior changes                         |
| App boundary check         | bun run check:workbench-boundaries (from packages/ellamaka-app/) | Workbench changes                                 |
| Desktop tests              | bun run test (from packages/ellamaka-desktop/)                   | Desktop main/renderer changes                     |
| Development entry          | ./scripts/dev.sh help                                            | GUI, TUI, and Server integration                  |
| Full local verification   | scripts/ci/verify.sh full                                                 | Local pre-flight for nightly CI                   |

Run package-local tests from their owning package. Repository-root test commands are reserved for the explicit cross-package orchestration and repository-wide gates listed above; see package rules and script help for the full matrix and artifact checks.

Run the smallest layer that proves the change with `scripts/ci/verify.sh --list`; `bun run ci:local` is the compatibility entry that prepares dependencies and Chromium. See [Verification Layers and Execution Environments](#verification-layers-and-execution-environments).

## Quality Gates

| Gate                | Command                                                                                          | Blocks work when                                 |
| ------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------ |
| Format / lint       | `bun run lint`, `bun run format:check`                                                           | new diagnostic, baseline change, or bad format   |
| Type check          | `bun run typecheck`                                                                              | type error                                       |
| Unit tests          | `bun run test:unit`                                                                              | any failure                                      |
| Integration tests   | `bun run test:integration`                                                                       | any failure                                      |
| End-to-end tests    | `bun run test:e2e`                                                                               | any failure                                      |
| Test isolation      | `bun run check:test-isolation`                                                                   | new violation                                    |
| Build / package        | `./scripts/build.sh cli`, `./scripts/build.sh desktop`                                                                           | build or packaging failure                       |
| Doc sync / consistency | `python3 ../../.wopal/skills/dev-doc-master/scripts/verify-docset.py docs --main DESIGN.md --strict --check-sync --base origin/main` | DESIGN drifts from verified behavior or links break |
| Agent rules            | `python3 ../../.wopal/skills/space-master/scripts/verify-agents.py AGENTS.md --base origin/main`                                 | an `AGENTS.md` in the diff fails the check       |

Widen verification to the risk boundary instead of running the whole suite after every edit. Every change still needs the layer that can prove it; only the scope changes, and the full local replica runs once before delivery:

| Change scope                                                   | Verify with                                                                                       |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| One file, no cross-module contract change                      | `scripts/ci/verify.sh run file <path>`, `bun run lint:files <files>`, `bun run check:test-isolation -- --files <files>` |
| Several files inside one package                               | the package's `test:ci`, `bun run lint`, `bun run format:check`                                   |
| Cross-package change or a changed type contract                | the above plus `bun run typecheck`                                                                |
| Test harness, preload, gate script, CI config, or a dependency | `bun run check:test-isolation`, `bun run test:isolation-gate`                                     |
| Before delivery, merge, or a multi-package change              | `scripts/ci/verify.sh full`                                                                                |

## Implementation Rules

- Present-state DESIGN sync (unbypassable): read `docs/DESIGN.md` and the owning `docs/DESIGN-<module>.md` before changing module contracts. Whenever observable behavior, public interfaces, config defaults, active business rules, or failure outcomes change, load `dev-doc-master` in the same change, sync the owning sub-DESIGN per `docs/AGENTS.md`, and run the doc consistency check recorded there; skip DESIGN edits on pure internal refactors. During parallel work, edit only authorized module sub-DESIGNs and report cross-module drift to the coordinator instead of touching shared `docs/DESIGN.md`.

- Server handlers adapt transport and invoke domain services; cross-domain composition belongs at the Server boundary. Runtime must not depend upward on WopalSpace. For cross-package work, also follow the nearest AGENT rules in each changed package.
- Preserve directory-instance scope when passing configuration and plugin context. After permission changes, verify the effective merged result; discovery lists are not authorization results.
- Changes to cross-package loading, resource resolution, or packaging require validation through the real product artifact, not only source checks.
- Give async work and child processes a clear owner. Cancellation and shutdown must wait for cleanup of owned resources.
- Use isolated Home, profiles, repositories, and credentials for validation; never mutate a user's live runtime state. Isolation is selected by `WOPAL_HOME` (e.g. `WOPAL_HOME=/path/to/tmp/home`), not by `HOME` — setting `HOME` alone does not redirect the product; before launching any real process, verify from its early output that every printed path points inside the isolated Home.
- Customization boundary (upstream-inherited files outside `packages/ui`): put new capabilities in new files and keep upstream files to minimal import and call-injection points; guard customization branches with early returns so they do not overlap upstream mainline; prefer callback/closure injection over exposing upstream Service types; extract shared helpers instead of copying large upstream flows; do not perform unrelated formatting, import reordering, or dependency/object-key reordering on upstream files; do not add merge-strategy drivers to `.gitattributes` — resolve conflicts explicitly, file by file.
- UI ownership: `packages/ui` is a product-maintained general-purpose UI foundation; fix defects and extend reusable capabilities while preserving compatibility for existing callers. Business components, business state, and business flows belong in `packages/ellamaka-app`, even when reused across pages.
- DSH and Bridge: never run `pnpm install` or `bun install` at the `$WOPAL_HOME` root (pnpm climbs to the workspace root and destroys the Bun-managed dependency topology); while the engine runs, no write outside the engine process may touch `$WOPAL_HOME/dsh/home/profiles/` (even a same-content "idempotent" write races the engine); `wopal.dsh.web.enabled` is the global-only Web profile switch, `ELLAMAKA_DSH_TOOLS` is the process-level Tools profile switch, and per-Space `wopal.pluginConfig.dsh-adapter.sandbox.enabled` selects adoption without starting or stopping the profile; the Bridge ships only with the Ellamaka product — never published standalone and never a `$WOPAL_HOME/dsh` dependency; the tool container creates no dsh session and receives only the minimal per-call context; plugins install once and activate per profile, never two versions in one process.
- WopalSpace integration boundary: Setup, Ontology, and base Space business are implemented once in the private WopalSpace service and exposed through the Public Platform SDK. Product management, Evolution, and Skill lifecycle remain Wopal CLI-owned. Ellamaka does not depend on Wopal CLI command handling, a shared schema package, or a minimum CLI version. Session provisioning accepts only registered Spaces and safe relative directories; a failed directory never deletes the Session.
- API and SDK: define the domain owner and Root/Instance scope first, and go through `HttpApiGroup`. Reusable Runtime/WopalSpace operations belong to the Public Platform contract and public SDK; official App-only projections/use cases belong to the App BFF private contract and must not enter public `/doc` or SDK exports. Regeneration is all-or-nothing for each contract — after a payload change, rerun its generator and verify type plus runtime parameter mapping. Never hand-edit generated files.
- Permission rules: agent frontmatter declares no `"*": allow`-style wildcards, only explicit narrowings; evaluation is LAST-wins, so an explicit rule must sit after the wildcard. After a change, verify the merged rule order on a live instance via `GET /agent`.
- Release discipline: the release build entry is the only bundling point for the CLI binary; introduce no Wopal CLI version floor or release-order dependency. CLI and Desktop update independently. Public `@wopal/ellamaka-sdk` / `@wopal/ellamaka-plugin` npm releases have their own SemVer and dedicated workflow; CLI/Desktop product releases never bump or publish those npm packages. Desktop releases run via `./scripts/release-desktop.sh --patch|--minor|--major|--beta [--confirm [-y]]` (defaults to dry-run; non-interactive requires `--confirm -y`): on macOS it defaults to `--mac-local` (pushes the branch before the tag, packs `arm64 + x64` locally with `-c.npmRebuild=false`, runs arch/`codesign`/`@lydell/node-pty`/identity/`latest-mac.yml` gates, stages assets to draft `tmp-mac-<version>-assets` with `mac-checksums.txt` and `mac-identity.json`, then pushes the tag); `publish-ellamaka-desktop.yml` auto-detects that draft, skips `macos-latest`, verifies checksums and identity, and deletes the draft only after full success (`--mac-ci` forces hosted macOS; `workflow_dispatch` accepts `mac_source: auto|staged|ci`, and `os: mac` cannot combine with `staged`). Never name a staging draft `ellamaka-desktop-v*`. Keep `@lydell/node-pty` in `packages/ellamaka-desktop/package.json` `dependencies` and externalized without narrowing to host `process.arch`. Every workflow calling Cloudflare R2 must set `AWS_DEFAULT_REGION: auto` and `AWS_REGION: auto`. Desktop UI changes must be validated on native Windows (a macOS build is not sufficient). Release workflows use only Node 24-native official actions — inspect `runs.using === "node24"` before adding or upgrading one. Committed releases are immutable; whole-version withdrawal follows DESIGN-distribution.
- Logging: ellamaka-core's structured logger owns routing and redaction; plugins log only through built-in `ctx.logger` (no `console.log`, no hand-built logger). Must log: lifecycle changes, errors and exceptions (including degraded paths), key decisions. Must not log: per-item records inside loops, routine success-path steps, information derivable from context. Aggregate a loop into one summary; carry context in structured fields rather than concatenating into the message; never swallow an exception in a `catch`. Default level INFO, DEBUG for diagnosis, TRACE selected explicitly per category. No log may carry credentials, prompt/message bodies, tool arguments, commands, paths, or unbounded child output. Level, routing, and file details live in DESIGN-logging.
- Debugging: widen output with `--log-level` / `--trace <category>` rather than adding temporary records to the code; an explicit `--log-level` overrides `--trace` promotion. Log locations (role-scoped directories, dev scope, DSH files) are in DESIGN-logging.
- Startup and progress: report only stages actually performed; show counts or percentages only when a real total exists; long phases emit heartbeat. Progress goes to stderr or a dedicated UI so machine stdout stays clean. When `wopal.dsh.web.enabled=false` and `ELLAMAKA_DSH_TOOLS=0`, report skipped DSH preparation and perform zero DSH file/network/mount work. A Tools profile load failure may leave Native Tools available; once Tools is ready and a Space adopts `dsh-adapter`, sandbox/tool execution failures stay failures and must never retry through Native Tools.
- Build script output: `scripts/build.sh` routes all progress to stderr so stdout stays machine-clean; `--verbose` expands captured subprocess output (vite warnings, generator logs). Each Desktop step reports only real diagnostics, never progress: `build` reads vite's stderr alone, and `package` runs electron-builder with `FORCE_COLOR=1` because it writes every level to stdout and only colour separates warn/error. A clean step prints no warning block. The DSH manifest generator accepts `--quiet` to suppress success messages. The CLI build entry (`build.ts`) captures vite output and reports only a warning count unless `ELLAMAKA_BUILD_VERBOSE=1`.

## Testing

- All test-related work follows the assembled WopalSpace `testing.md` rule (**Testing Best Practices**), including TDD applicability, test value, lowest-cost layering, determinism, isolation, async synchronization, resource ownership, concurrency, flaky-test root-cause proof, and verification cost. Behavior changes use TDD whenever that canonical rule says a RED cycle is appropriate; this project section adds only Ellamaka-specific commands and constraints.
- Validate runtime closures, host integrations, and packaged artifacts through the corresponding real product path; state which limits remain after static checks.
- Reserve manual verification for GUI or native-host behavior that automated package/host checks cannot observe.
- Real-model verification and debugging: call a real model only when necessary, using the free, locally deployed `spark-auto` model through the Wopal Gateway. Confirm that the route targets the free local deployment before calling it; never fall back to a paid model. If the model is unavailable or the route cannot be confirmed, stop real-model calls and report why; do not switch to a paid model. Routine automated tests still use isolated fixtures and controlled doubles.
- Quality gates are real failures, not reports: `bun run lint` compares every diagnostic against `.ci/oxlint-baseline.json` and fails on a new key, a grown count, a retired (stale) entry, or a missing baseline file — see `docs/DESIGN-testing-verification.md`. The baseline may only shrink: fix a diagnostic, then run `bun run lint:fix` to deduct it; never raise a count or add an entry by hand. A missing baseline is restored from the commit that carried it; only a repository that never recorded one in its Git history uses `bun run lint:init`, which refuses when the file exists in the working tree or anywhere in reachable history (and fails closed when a shallow clone cannot prove either way). Use `bun run lint:files <files>` while iterating on a subset.
- Formatting is gated by `bun run format:check` over the file set `bun run format` writes (`packages/ellamaka-devtools/src/format/files.ts` derives it from `git ls-files` plus `.prettierignore`). `packages/opencode`, `packages/ui`, and generated code are outside the repository-wide formatting scope; `src/wopal/` and `src/workbench/` are lint-only. Run `bun run format` rather than formatting by hand.
- The pre-commit hook runs the same lint and formatting judgements on the staged files plus the secret scan, and each check runs even when an earlier one fails. It reads the working tree, not the index: a partially staged file can be judged on content other than what is being committed. That gap is accepted; the fix is an explicit `bun run format` / `bun run lint:fix`, not a hook that rewrites the index.
- Derived facts do not get a second copy. A package's integration test files are read from its own `package.json` `test:integration` script at scan time (`deriveIntegrationFiles`), so there is no gate-owned list to keep in sync. When a new file's layer must be known, add it to the script it already runs under; never to a parallel list.
- TypeScript changes must typecheck. Package-local tests run from the owning package; repo-root runs are only the explicit cross-package orchestration or repository-wide gates above.

### Verification Layers and Execution Environments

- **One entry**: `scripts/ci/verify.sh`, one command per layer — `run gate` (static checks), `run unit` (unit tests), `run integration` (routine integration), `run system` (system integration), `run e2e` (end-to-end). `--package <name>` limits it to one package (not for `gate`); `run file <path> [--case '<name>']` runs a single file or case; `--list` shows what each layer covers, `--dry-run` prints the steps without running them.
- **Only the layer that is enough**: one file or case → `run file`; one package → `run <layer> --package <pkg>`; cross-package work, shared test infrastructure, or delivery/merge → `full`.
- **Four layers run here directly**: `gate`, `unit`, `integration`, and `e2e` need no extra permission on this machine.
- **Why `system` often cannot run here**: this layer needs real system abilities — reading the machine's process list, opening a real terminal session, and enabling the real OS sandbox. An ordinary-permission program is not allowed to do those three things, so running it here prints `BLOCKED` (meaning: did not run). That has nothing to do with whether the test or code is right; this machine just does not allow it right now, so do not go ask for elevated permission for it.
- **Where `system` runs**: abilities Linux also has go to the authorized LAN CI (Spark); abilities only macOS has are requested from the macOS host once per group. Changing the machine changes neither what runs nor what counts as passed; a pass on Linux does not count as macOS or Windows verification.
- **Report**: say which code was run (a clean commit, or explicitly a debug snapshot), on which machine, with what permission, what ran, and what did not run.

### Test Isolation Rules

These rules apply repository-wide. `bun run check:test-isolation` checks statically detectable violations;
behavioral tests and implementation review verify the remaining obligations.
The reasoning, the three isolation models, and the full rule-to-gate map live in
[docs/DESIGN-testing-verification.md](docs/DESIGN-testing-verification.md).

- Keep scratch files out of the repository tree. A test that needs a throwaway file or directory writes it to
  `.wopal-space/.tmp/` or the owning package's scoped temp fixture and removes it in a `finally` block; never call
  `mkdir` on a `<package>/.tmp` (or any other path inside a package). Automated, pre-commit, and agent-driven runs all
  run inside the same checkout, so a leftover directory silently pollutes every later scan. `policy.test.ts` fails
  when any `packages/*/.tmp` directory exists.
- Replace a dependency by **injection**, not by process-wide replacement. Ordinary test files must not
  call `mock.module`: Bun module mocks are process-wide, are not undone by `mock.restore()`, and apply to
  bindings that were already imported, so they leak into every test file loaded later. Give the product a
  seam instead (a service, a factory, `Layer.mock`) and let the test supply the double.
- Never write or delete `process.env` directly in a `*.test.*` file. Use the owning package's
  `test/fixture/process-env.ts::scopedEnv` helper; canonical helpers exist in `opencode`, `ellamaka-core`, and
  `ellamaka-cordis`. If another package needs environment mutation, add the same package-local non-test fixture
  first instead of hand-writing restoration in the test. Do not overlap these process-global scopes in concurrent
  tests. A library that reads `process.env` at import time needs dependency injection or a separate process.
- Every change to a test, fixture, preload, or test configuration must run `bun run check:test-isolation` from the
  repository root **before** package tests. The baseline is a debt ledger, not an allowance to copy or rename:
  touched baselined code must migrate to the compliant pattern, and renaming an env key/API does not transfer the
  old allowance. Run `bun run check:test-isolation -- --fix` only after there are zero new violations; it may only
  remove stale debt, never record new debt.
- A test that creates a directory with `mkdtemp`/`mkdtempSync` owns it and must remove it in the same file
  (TISO011). Use `packages/ellamaka-core/test/lib/temp-dir.ts`: `ownedTempDir(prefix)` creates the directory and
  `afterAll(cleanupOwnedTempDirs)` at module top level removes everything the file created. The per-run TMPDIR
  root reclaims strays at run end, but the test still owns its directory while the run is alive.
- Gate a probe in the same place you act on it. When a test decides between branches by testing an
  environment (writability, mount, sandbox root), the real operation must use that same directory or
  resource, so a symlink, mount, or overlay cannot make the decision and the action disagree. Sandbox
  denial probes must resolve outside every writable root; select a valid target rather than weakening
  the denial assertion. Absence of an error does not prove success: verify output or resulting state.
- When changing test layers or entry points, compare the executed files and preserve existing CI coverage.
- Cross-runtime or host subprocess tests must cover inherited stream semantics, pipe backpressure, and
  cancellation cleanup. A successful small-output command does not prove the process boundary correct.

### Manual Verification Entry Points

Use an explicitly named environment for acceptance. Get actual endpoints and log paths through `./scripts/dev.sh --env <name> status` and `logs`.

| Entry | Command |
| --- | --- |
| Desktop CDP | `./scripts/dev.sh --env <name> desktop --cdp-debug` |
| Workbench | `./scripts/dev.sh --env <name> web` |
| TUI | `./scripts/dev.sh --env <name> tui` |
| Stop the selected environment | `./scripts/dev.sh --env <name> stop all` |

- Use an explicitly named environment under `.wopal-space/envs/ellamaka/` only with user authorization — that root holds user-managed environments (such as `dev`). Agents MUST NOT place unapproved temporary verification environments there, leave test environments behind, or modify/remove existing user environments without explicit authorization.
- Automated tests (L1–L3) use OS temp directories (`$TMPDIR` / `os.tmpdir()`, cleaned by macOS on reboot or after idle age) or scoped temp fixtures and delete them in `finally`. Because `scripts/dev.sh` currently only manages environments under `.wopal-space/envs/ellamaka/`, obtain explicit authorization before creating a temporary `dev.sh` environment for L4 host verification (or reuse an authorized one), and remove it with `stop all` + `env remove <name> --confirm` after verification ends.
- Connect with `agent-browser --session <name> connect <port>` using the recorded CDP port. The specialized `dev-legacy.sh` commands are not a substitute for isolated acceptance.
- To verify an installed Desktop APP, agents must enable native CDP with `./scripts/desktop-debug.sh` and check the actual port with `./scripts/desktop-debug.sh status`; listen only on `127.0.0.1`, never kill unrelated port owners or quit a running APP without user authorization.
- Agents debugging with agent-browser must use a separate named session; on success, failure, or cancellation, finish with `agent-browser --session <name> close` and verify that this session and its owned processes are cleaned up. Do not leave processes behind or close other sessions or unrelated processes.
- A Plan's User Validation must reference this table and give a command the user can copy and run directly; generic wording such as "start the app" is not acceptable.

## Code Review Rules

Use the assembled `df-implement-review` skill for code-change review and `df-proposal-review` for Plan/proposal review. Report only defects introduced by the current diff with a concrete trigger, affected behavior, and evidence; omit pre-existing problems, style preferences, and checks already mechanically guaranteed by CI.

Subdirectory `AGENTS.md` files inherit this review process and add only their local checkpoints. In particular, verify that changes preserve Ellamaka ownership boundaries, generated contract/client consistency, code ↔ tests ↔ owning `docs/DESIGN-<module>.md` synchronization on observable contract changes, the canonical Testing/TDD inheritance chain, the owning package's test runner/layer rules, and any real host or packaged-artifact validation required by the changed boundary.

For public API changes, read the generated documentation as a caller: check that examples state their prerequisites, fields explain their business meaning, and failures tell callers how to recover.

## User-Supplied Rules

- Regenerate the JS SDK with `./packages/sdk/js/script/build.ts`.
- The default branch is `main` and is the review baseline.
- Diff against `main` or `origin/main`; read upstream reference code from `labs/ref-repos/opencode/`.
- Execute clearly authorized requests directly. Ask only when key information is missing, a real safety risk exists, or an irreversible boundary applies.
