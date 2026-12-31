---
name: ellamaka-dev
description: Operate Ellamaka's named development environments, debug Web/Desktop/TUI, verify a candidate worktree or committed ontology branch, select automated checks, and run isolated host acceptance. Use this skill for work on Ellamaka dev.sh, verification tooling, or runtime diagnostics against development instances.
---

# Ellamaka development and verification

## Identify the target before acting

Distinguish this Agent's own environment from the Ellamaka instance being tested. From the candidate checkout run `scripts/dev.sh --env <name> status` (pass `--json` when parsing fields programmatically). Verify the absolute environment root, `wopal-home/`, test `space/`, source worktree, branch and commit. Resolve the actual listener and log paths from status/logs (ports prefer legacy defaults and auto-increment on conflict: web `4096`/`3000`/`4100`/`9222`, desktop `4097`/`5173`/`9222`). A start commit is not proof of a clean worktree after HMR; record `git status --short` against the source checkout when collecting candidate evidence.

For a Space/CLI check, resolve and verify the absolute CLI executable and its `--version`. Run the existing CLI from the target test-space directory; scope `WOPAL_HOME` to that command and do not export it in the invoking Agent:

```bash
( cd "$target_space" && WOPAL_HOME="$target_home" "$verified_cli" --version )
( cd "$target_space" && WOPAL_HOME="$target_home" "$verified_cli" space list )
```

Use the CLI's existing working-directory or named-space selection, not `WOPAL_SPACE_ROOT`. Verify the inherited target paths before running an Agent-issued command; do not let a login shell replace them. The installed CLI's SDK Worker can differ from candidate Runtime. Use the recorded candidate backend and its `/skill`, `/rule` and `/tool` endpoints for actual Runtime capability evidence, with the target directory and existing auth contract. Do not register a development process as a Wopal-managed service to make a CLI lookup work.

## Choose the minimum sufficient checks

Read [Testing and Verification](../../../docs/DESIGN-testing-verification.md). Use `scripts/ci/verify.sh --list` to discover runnable combinations. Pick the smallest layer that answers the question: `run gate` for static checks, `run unit` for unit tests, `run integration` (L2a routine) for a Runtime integration change, `run system` (L2b) only when the assertion needs real PTY, OS sandbox, or process-table capability, and `run e2e` for end-to-end. Narrow with `--package <name>` (for example `run integration --package opencode` or `run integration --package ellamaka-devtools`), or use `run file <path> [--case '<name>']` for one test file or case; add `--dry-run` to inspect the plan first. Use `full` for shared test infrastructure or broad cross-package changes; `bun run ci:local` is the local preparation/compatibility entry. Confirm expected cases actually executed and list omitted, blocked and inapplicable work separately. Routine automated checks must not depend on live named environments or real models.

## Operate the environment

`.wopal-space/envs/ellamaka/` is the user-managed named environment root (e.g. `dev`). Do not create unapproved temporary verification environments there, leave environments behind, or modify/delete user environments without explicit user authorization. Automated checks (L1–L3) use OS temp directories (`$TMPDIR` / `os.tmpdir()`) or scoped fixtures cleaned in `finally`. Because `scripts/dev.sh` currently allocates environments only under `.wopal-space/envs/ellamaka/`, get authorization before creating a temporary L4 `dev.sh` environment (or reuse an authorized one), keep scratch outputs in `.wopal-space/.tmp/` or `$TMPDIR`, and finish with `stop all` and authorized `env remove <name> --confirm`.

Use `scripts/dev.sh help` for valid arguments. Specify `--env <name>` for mutable operations, especially stop and log cleanup. Use `--worktree <path>` before a launch only after verifying it belongs to the same repository. Stop all services *in that environment* before changing source worktrees. Desktop and TUI exit normally: closing a window on macOS might leave the Desktop process and Sidecar running. `restart web` restarts only Web. Use `logs` to locate process and shared DSH logs; `stop <service> --clean-logs` touches only that service's stopped log directory.

For temporary ontology validation, stop that environment's services, then run `ontology switch <branch>` using a committed branch from the local source. Check status and query the actual Runtime after launch. Before ordinary Space assembly maintenance, stop services and restore `ontology switch space/dev-space`. In the candidate checkout, `space init` may exit the candidate branch, `space sync --confirm` may reject it, and capability writes may modify it; do not use those commands to test candidate loading. The `dev-legacy.sh` entry preserves the specialized pre-named commands and may use the invoking Home; it is not a safe substitute for an isolated check.

For real macOS/Linux host checks and candidate evidence, use [the V09–V10 runbook](references/host-acceptance.md). Do not use a model to probe availability. Actual model requests require separate permission plus confirmation that Gateway `dev` can only execute the free local `spark-auto` route. If this cannot be confirmed, record `BLOCKED` without sending a request.
