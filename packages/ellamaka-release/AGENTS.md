---
name: ellamaka-release package
description: Centralized build/release tooling for the ellamaka fork (identity, build, manifests, Gitee, cleanup, upstream lock, legacy inventory)
maintenance: Maintain only when a long-lived release/release-identity boundary, workflow rule, or manifest contract changes; never record one-off release incidents or version bumps. Maintaining this file must follow the agent-rules maintenance specification in space-master.
---

# Agent Development Rules

## Canonical References

- Parent Rules: `../../AGENTS.md`
- Distribution / release contract: `../../docs/DESIGN-distribution.md`

## Purpose

`@wopal/ellamaka-release` concentrates ALL build and release logic that
previously lived in `packages/ellamaka/` and `scripts/*.mjs`. Workflows and
operator scripts invoke the thin CLI entries under `src/cli/` via
`bun packages/ellamaka-release/src/cli/*.ts`; libraries live in `src/` and
are importable as `@wopal/ellamaka-release/<module>` (workspace resolution,
exports `{"./*": "./src/*.ts"}`).

## Module Layout

| Module           | Path                                                | Responsibility                                                                                                                                                                                                                                              |
| ---------------- | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| identity         | `src/identity.ts`                                   | Single source of truth for the release identity model (parse/build/release identity, channels, namespaced tags, legacy versions, upstream lock validation, migration floor, SemVer compare). The ONLY copy — build-time, runtime, and scripts all share it. |
| build targets    | `src/build-targets.ts`                              | Build target matrix (per-OS/arch).                                                                                                                                                                                                                          |
| build identity   | `src/build-identity.ts`                             | Build-time identity injection helper.                                                                                                                                                                                                                       |
| embedded Web UI  | `src/build/embedded-web-ui.ts`                      | Spawn options for the embedded App build; passes the binary's resolved build channel as `ELLAMAKA_CHANNEL` while keeping the inherited environment.                                                                                                         |
| context          | `src/context.ts`                                    | Build release context (serialize/parse).                                                                                                                                                                                                                    |
| manifest         | `src/manifest.ts`                                   | Release manifest generation (`manifest.json`, checksums, release notes).                                                                                                                                                                                    |
| gitee            | `src/gitee.ts`                                      | Gitee release creation.                                                                                                                                                                                                                                     |
| cleanup core     | `src/cleanup/core.ts`                               | Product-agnostic cleanup kernel: reference graph, retention planning, withdrawal planning (protection model, [Cleanup Contract](../../docs/DESIGN-distribution.md#cleanup-contract)).                                                                       |
| cleanup products | `src/cleanup/products.ts`                           | Product difference = config (`ellamaka-cli` / `ellamaka-desktop` channels, R2 roots, alias names, restore strategy).                                                                                                                                        |
| upstream lock    | `src/upstream-lock.ts`                              | The ONLY writer of `release/upstreams.lock.json` (operator-run).                                                                                                                                                                                            |
| inventory        | `src/inventory.ts`                                  | Read-only legacy inventory capture ([Archived Version Compatibility](../../docs/DESIGN-distribution.md#archived-version-compatibility)).                                                                                                                                                |
| npm plan         | `src/npm/plan.ts`                                   | Selected-package plan: each package uses its own manifest version, SDK before Plugin, immutable versions skipped only when the registry contents match this build.                                                                                          |
| npm contract     | `src/npm/contract.ts`                               | Packed-artifact gate: the tarball `openapi.json` must equal the public subset of `GET /doc`, App BFF stays Server-only, and no dependency may be unpublished.                                                                                               |
| npm publish      | `src/npm/{execute,verify,smoke,content,exports}.ts` | Build/pack/publish primitives, skip verification, clean-install smoke, canonical tarball digest and publish-time `exports` rewrite.                                                                                                                         |

## CLI Entries (`src/cli/`)

Thin entry points: parse argv → call library → exit code. Invoked as
`bun packages/ellamaka-release/src/cli/<name>.ts ...`. Do not import these
into other modules (they carry top-level CLI side effects).

| Entry              | Purpose                                                                                                                                           |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `build.ts`         | Branded CLI build for source and release commands.                                                                                                                                |
| `build-node.ts` | Build the selected checkout’s Node sidecar for Desktop; reject any emitted Bun-only import. |
| `context.ts`       | Generate `release-context.json`.                                                                                                                  |
| `manifest.ts`      | Generate release manifest from archives.                                                                                                          |
| `gitee.ts`         | Create Gitee release.                                                                                                                             |
| `cleanup.ts`       | Release cleanup (retention / withdraw), `--product ellamaka-cli\|ellamaka-desktop`.                                                               |
| `upstream-lock.ts` | Update upstream lock (`engine --version X.Y.Z [--dry-run]`).                                                                                      |
| `inventory.ts`     | Legacy inventory capture (`--dry-run` / `--output`).                                                                                              |
| `publish-npm.ts`   | Publish explicitly selected SDK/Plugin packages at their own manifest versions, with SDK first.                                                   |
| `verify-npm.ts`    | Build/pack selected npm packages, verify the packed contract and manifest, then run a source-tree-external clean-install smoke before publishing. |

## Development Commands

| Scenario    | Command                                                             |
| ----------- | ------------------------------------------------------------------- |
| Tests       | `bun test` (from `packages/ellamaka-release`)                       |
| Unit tests  | `bun run test:unit` (from `packages/ellamaka-release`; excludes `*-integration.test.ts`, the root unit layer) |
| Single test | `bun test test/<module>.test.ts` (from `packages/ellamaka-release`) |

## Testing Rules

- Behavior changes in this package follow the parent Testing Best Practices and use TDD whenever its canonical applicability rule selects a RED cycle; define the failing behavior at the release contract being changed rather than mirroring source-file structure.
- Keep focused regression tests under `test/` for the release contracts they protect; test names should identify the owning release concern rather than mirror the source tree mechanically.
- The cleanup kernel (`src/cleanup/core.ts`) MUST stay product-agnostic and
  is covered by `test/cleanup-core.test.ts`; product differences are tested
  in `test/cleanup-products.test.ts`.
- Migration-only modules (identity, manifest, gitee, inventory, etc.) keep
  their original contract tests as regression guards.
- Desktop macOS local staging (`scripts/lib/desktop-mac-stage.sh`) and
  `publish-ellamaka-desktop.yml` share the `tmp-mac-<version>-assets` draft
  contract (`mac-checksums.txt`, `mac-identity.json`, `mac_source`); keep
  `test/workflow-desktop.test.ts` and `test/release-scripts-integration.test.ts`
  in sync when changing it. All R2 workflows pin `AWS_DEFAULT_REGION: auto`.
- After any TypeScript change, run typecheck at repo root
  (`bun run typecheck`) to keep the package type-clean.
