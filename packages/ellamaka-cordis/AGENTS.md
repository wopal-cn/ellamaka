---
name: ellamaka-cordis rules
description: Long-lived DSH bridge ownership, runtime closure, profile, and verification rules
maintenance: Maintain only when a long-lived bridge boundary, DSH closure/profile contract, command, or gate changes; never record one-off tasks, implementation facts, or incident history. Maintaining this file must follow the agent-rules maintenance specification in space-master.
---

# Agent Development Rules

## Canonical References

- [Project rules](../../AGENTS.md)
- [DSH foundation](../../docs/DESIGN-dsh.md#dependency-closure-and-runtime-ownership)
- [DSH Web profile](../../docs/DESIGN-dsh.md#web-profile)
- [Ellamaka tools profile](../../docs/DESIGN-dsh.md#tool-container)
- [DSH upgrade SOP](../../docs/references/dsh-upgrade-sop.md)
- [DSH migration guide template](../../docs/references/dsh-migration-guide-template.md)

## Architecture and Directories

ellamaka-cordis is the product's DSH bridge, embedded in Ellamaka CLI and Desktop. It owns the DSH import boundary and adapts DSH to the host Server/runtime.

| Path                         | Responsibility                                                             |
| ---------------------------- | -------------------------------------------------------------------------- |
| src/hub.ts                   | Cordis context boundary and lifecycle                                      |
| src/dsh-web.ts               | Assemble the web and ellamaka-tools profiles                               |
| src/dsh-virtual-webserver.ts | Register DSH routes/upgrades on the Ellamaka Server listener               |
| src/runtime/                 | Resolve and materialize the product runtime closure                        |
| src/plugins/                 | Profile declaration, plugin composition, installation, and runtime updates |
| src/log-bridge.ts            | Route Cordis plugin logs through Ellamaka logging                          |
| generated/ and script/       | Generated version-keyed runtime manifest and release/generation gates      |

Keep these ownership facts:

- All runtime imports of @deepseek-ai/cordis stay inside this package. The product closure supplies the runtime instance; an unrelated host copy is not a substitute.
- web is the DSH UI/session profile. ellamaka-tools is a session-free tool profile; do not move DSH Session/agent-loop providers into native Ellamaka tools.
- The Ellamaka Server owns the listening socket. VirtualWebServer registers and dispatches routes; it does not start a second listener.
- package.json dependencies and `dsh-home-generations.json` are the direct version and generation inputs. Never hand-edit `generated/dsh-runtime-manifest.json`; regenerate and verify it through `script/`.
- Closure materialization and profile plugin operations use the bundled `pnpm@11.28.5` (`{pnpm.mjs, worker.js}`) plus managed Node `24.22.3` (CLI) or Electron's bundled Node (Desktop); never depend on system `node`, `npm`, or `pnpm`.
- Plugin/profile changes share the package's serialized update path. On failure report the effective runtime outcome rather than assuming the previous profile stayed active.
- Tests and diagnostics that touch DSH Home use an injected temporary Home and install anchor.

## Development Commands

Run from packages/ellamaka-cordis/.

| Scenario             | Command                                             | When                        |
| -------------------- | --------------------------------------------------- | --------------------------- |
| Full tests           | bun test                                            | All Cordis tests            |
| Unit tests           | bun run test:unit                                   | Pure/module tests           |
| Integration tests    | bun run test:integration                            | Real Cordis composition     |
| Typecheck            | bun run typecheck                                   | After TypeScript changes    |
| Regenerate manifest  | bun script/generate-dsh-runtime-manifest.ts         | After closure input changes |
| Check manifest drift | bun script/generate-dsh-runtime-manifest.ts --check | Before delivery             |

## Implementation Rules

- Keep the DSH bridge boundary in this package. Adapt demonstrated host differences without copying upstream subsystems or predicting private APIs.
- Keep the Server as listener owner and inject the selected product runtime/profile explicitly.
- Serialize persistent profile mutations and collect owned worker/child processes on cancellation or shutdown.
- Use ctx.logger with stable structured messages; redact user/config/credential values and bound upstream diagnostics.
- Validate runtime resolution and package-host behavior through the real product closure, not only source resolution.
- Keep bridges additive: introduce a new bridge as a new file or wrapper so deleting it is a complete rollback; do not restructure upstream files to make room.
- Effect bridging from async code: hold long-running work with `Effect.forkIn(scope)(work)` inside `Effect.scoped` and interrupt it through `runtime.runFork(Fiber.interrupt(fiber))`; never drive long-running work with `runPromise`. Top-level `Effect.runFork` / `runPromise` / `runCallback` are not exported by the runtime — go through the `ManagedRuntime` instance. `Effect.scope` must be taken inside `Effect.scoped`, or the fiber dies with an empty defect. Async-local instance context propagates along the bridge chain but must be captured and restored for rounds started on a pure async side. Cleanup runs child-before-parent and `forkIn(scope)` children cascade.
- The Bridge stays out of the closure: it ships only with the Ellamaka product, is never published as a standalone registry package, and is never declared as a `$WOPAL_HOME/dsh` dependency.

## DSH Home Generation and Upgrade

- Every DSH version shipped by the product must have a unique `{ dshVersion, closureVersion, proposal }` entry in `packages/ellamaka-cordis/dsh-home-generations.json` pointing to an approved proposal.
- Every DSH upgrade must follow `docs/references/dsh-upgrade-sop.md` and produce one user-readable shared migration guide `docs/dsh-migrations/dsh-<from>-to-<to>.md` strictly from `docs/references/dsh-migration-guide-template.md` (plain user language, zero internal/debug details, `$WOPAL_HOME/backups/dsh/`, standalone post-upgrade cleanup step, and exact upstream links), then wire it into `packages/opencode/src/workbench/dsh-release-notice.ts` while keeping the copied Agent prompt a fixed, upgrade-agnostic template.
- Register every direct writer or indirect payload source that can change persisted content or directory structure under `$WOPAL_HOME/dsh/home` in `DSH_HOME_GENERATION_INPUTS` in `src/runtime/home-generation.ts`.
- Every new direct filesystem mutation must be registered as a generation input or carry a reasoned exemption in the same module.
- Upgrade DSH only with `bun run dsh:upgrade <version>` from the repository root.
- For every embedded DSH version change, enforce the companion-plugin release gate in `docs/references/dsh-upgrade-sop.md`: require the target-version Wopal Agents artifact, real compatibility verification, and public maintenance skill synchronization evidence before completing the upgrade release. Never merely widen compatibility declarations, automatically install user plugins, or bypass Home protection.
- Before delivery, run `bun packages/ellamaka-cordis/script/check-dsh-home-generation.ts` from the repository root.

## Testing

- Behavior changes in this package follow the parent Testing Best Practices and its TDD applicability rule. When TDD applies, define the failing behavior at the real metadata, installer, profile, or container boundary being changed and keep regression coverage there.
- Keep pure contract tests deterministic and put real container/host integration in the integration suite.
- Validate packaged closure resolution and Electron utility-process behavior through their host paths; source tests alone do not prove them.
- Run the test gate at three layers: nightly/manual CI on Linux, the required Linux pre-release gate, and a local pre-commit quick check that does not run tests.

## User-Supplied Rules

(None)
