---
name: ellamaka-brand package
description: Branding constants, WopalSpace detection, and installation path guard for the ellamaka fork
maintenance: Maintain only when a long-lived branding constant, detection rule, install guard, or build-injection boundary changes; never record one-off tasks or implementation facts. Maintaining this file must follow the agent-rules maintenance specification in space-master.
---

# Agent Development Rules

## Canonical References

- Parent Rules: `../../AGENTS.md`
- Brand Identity: [Brand and Release Packages](../../docs/DESIGN.md#brand-and-release-packages)
- Project Design: `../../docs/DESIGN.md`

## Architecture and Directories

This package is responsible for ellamaka's brand identity injection and WopalSpace detection. Upstream files reference brand constants via `import { BINARY_NAME } from "@wopal/ellamaka-brand/branding"` rather than hardcoding brand values in source.

| File                  | Responsibility                                                                                                     |
| --------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `branding.ts`         | Brand constants (`BINARY_NAME`, `CHANNEL_*`); changes require rebuild via `bun ../ellamaka-release/src/cli/build.ts` |
| `detect.ts`           | WopalSpace auto-detection: walks up from cwd looking for `.wopal/.git` worktree marker                            |
| `is-wopal-install.ts` | Installation path guard: checks whether `process.execPath` resides under `WOPAL_HOME/bin/`                        |
| `logo.ts`             | ellamaka ASCII logo                                                                                               |
| `test/`               | Package-level tests                                                                                               |

> Build/release tooling (branded CLI build, release identity, manifests,
> Gitee releases, cleanup, upstream lock, legacy inventory) moved to
> `../ellamaka-release`. See `../ellamaka-release/AGENTS.md`.

## Development Commands

| Scenario | Command                                                                                         |
| -------- | ----------------------------------------------------------------------------------------------- |
| Test     | `bun test` from `packages/ellamaka-brand`                                                       |
| Build    | `bun ../ellamaka-release/src/cli/build.ts --web-ui ellamaka-app` from `packages/ellamaka-brand` |

## Implementation Rules

- `branding.ts` is the single source of truth for brand constants; all brand value changes go here only.
- `detect.ts` detects WopalSpace by checking whether `.wopal/.git` is a regular file (worktree marker); stops at the home directory or filesystem root.
- `isWopalInstall()` uses the `WOPAL_HOME` environment variable (supports `~/` prefix); path-based check replaces channel-name prefix matching.
- `packages/ellamaka-release/src/cli/build.ts` is the sole build entry point; never run upstream build scripts directly. Build parameters are controlled via `--arch` and `--web-ui`.
- After adding brand constants or changing channel naming, update the `## Brand and Release Packages` section of `../../docs/DESIGN.md`.

## Testing

- Behavior changes in this package follow the parent Testing Best Practices and use TDD whenever its canonical applicability rule selects a RED cycle.
- Run `bun test` from `packages/ellamaka-brand`.
- After modifying `branding.ts`, run `branding.test.ts`; after modifying `detect.ts`, run `detect.test.ts`; after modifying `is-wopal-install.ts`, run `is-wopal-install.test.ts`.

## User-Supplied Rules

(None)
