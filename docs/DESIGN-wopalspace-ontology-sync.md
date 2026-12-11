# WopalSpace Ontology Synchronization

> **Status**: Active
> **Updated**: 2026-12-10
> **Parent**: `./DESIGN.md`
> **Parent Architecture**: `../../../docs/products/wopal-space/DESIGN.md`
> **Parent Product**: `../../../docs/products/wopal-space/PRD.md`
> **Scope**: `@wopal/wopalspace` Ontology source-chain state model, quarantined preview/apply transactions, history reconciliation, formal Git history, and retry semantics

## Overview and Scope

The Ontology repository carries both shared capability content (assembly rules defined in `.wopal/docs/DESIGN-assembly.md`) and Git collaboration history (`origin/main` fork and `upstream/main` central source). Because upstream pull requests often land via GitHub squash or rebase merges, upstream trees can match `local main` without sharing commit ancestry.

This document specifies the directional source-chain model, synchronization invariants, `historyState`/`contentState`/`requiredAction` classification, quarantined merge projection, transactional apply rules, and failure recovery owned by `@wopal/wopalspace` (domain endpoints live in [DESIGN-wopalspace.md](./DESIGN-wopalspace.md)).

## Source Chain

- **Fork mode (`origin` + `upstream`)**: `upstream/main` (central ontology) feeds into `local main` after integrating `origin/main` (remote fork mirror), then `local main` pushes fast-forward back to `origin/main`; contributions flow via topic branches to `upstream/main`.
- **Clone mode (`origin` only)**: `origin/main -> local main` tracks the upstream source read-only without a fork mirror or upstream contribution segment.

## Synchronization Invariants

Successful **Fork sync** guarantees all five invariants purely via Git ancestry (with zero external sync databases or ledger files):
1. `upstream/main` is an ancestor of `local main`.
2. `origin/main` equals `local main` at the same commit SHA.
3. Local-only content and commits remain preserved on `local main`.
4. `local main`'s first-parent chain preserves local progression (remote sources enter as merge commit secondary parents).
5. Repeating sync on unchanged refs produces zero new commits.

Successful **Clone sync** guarantees `origin/main` is an ancestor of `local main` while preserving local-only commits.

## Interfaces and Contracts

`ontology.inspect` evaluates local refs and object databases read-only (zero network access); `ontology.refresh` fetches remote refs first and returns updated `inspection` — if a remote fetch fails, `refresh` preserves local facts rather than discarding them, returning per-remote `ok | failed` status, diagnostics, post-fetch `inspection`, and an `ONTOLOGY_REFRESH_FAILED` marker indicating local facts are shown (`packages/wopalspace/src/ontology/service.ts`, `types.ts`). Both HTTP and `/local` transports share identical DTOs.

| Segment | `kind` | Mode | Purpose |
| --- | --- | --- | --- |
| `origin/main -> local main` | `merge` | Fork, Clone | Detects remote history/content awaiting local intake |
| `upstream/main -> local main` | `merge` | Fork | Detects central upstream content merges or history reconciliation |
| `local main -> origin/main` | `push` | Fork | Determines whether fast-forward fork push or `sync-first` is needed |
| `local main -> upstream/main` | `contribute` | Fork | Computes authoritative unlanded diff once `upstream/main` is a `local main` ancestor |

## Data and State Model

### History and Content Classification

Each segment returns `OntologyFlowAnalysis`:
- `historyState`: `"same" | "source-ancestor" | "target-ancestor" | "diverged" | "no-common-base" | "unavailable"` plus `sourceAhead` / `targetAhead` counts (`null` without common base). `sourceAhead`/`targetAhead` describe commit ancestry shape only — never pending file diff counts or contribution counts (`packages/wopalspace/src/ontology/git.ts`).
- `contentState`: `"aligned" | "changes" | "conflict" | "unknown"` (evaluated via quarantined virtual `merge-tree` for `merge` segments, direct tree diff for `push`, and three-dot diff relative to upstream merge-base for `contribute`).
- `requiredAction`: `"none" | "fast-forward" | "merge-content" | "reconcile-history" | "push" | "contribute" | "sync-first" | "blocked"`.

### Decision Tables

**Merge segments** (`merge` kind):

| `historyState` | `contentState` | `requiredAction` |
| --- | --- | --- |
| `same` / `source-ancestor` | `aligned` | `none` |
| `target-ancestor` | `aligned` / `changes` | `fast-forward` |
| `diverged` | `aligned` | `reconcile-history` |
| `diverged` | `changes` | `merge-content` |
| `diverged` | `conflict` | `blocked` |
| `no-common-base` / `unavailable` | `unknown` | `blocked` |

**Push segment** (`local main -> origin/main`): `none` when `same`, `push` when origin is ancestor (even if trees match, closing mirror ancestry), `sync-first` when diverged or behind `origin/main`, `blocked` when no common base/unavailable.

**Contribute segment** (`local main -> upstream/main`): Only when `upstream/main` is already a `local main` ancestor does three-dot diff compute authoritative `changes` (`contribute`) or `aligned` (`none`). While `upstream/main` is not yet an ancestor (common after squash/rebase PR merges), `contentState` returns `"unknown"`, `fileDiffs` & `conflictFiles` are empty, and `requiredAction` returns `"sync-first"`.

## Sync Transaction and History Rules

### Preview (`confirm: false`)

Runs inside quarantined temporary object storage without touching local refs, remote refs, index, worktree, `FETCH_HEAD`, object DB, or contribution worktrees. Multi-stage previews project Stage 2 (`upstream/main`) directly atop Stage 1's (`origin/main`) projected candidate commit rather than stale `main`.

### Apply (`confirm: true`)

Re-validates registry identity, dirty state, and absence of in-progress Git operations (`merge`/`rebase`/`cherry-pick`/`revert`) before first write, pre-fetches all required remotes failing closed with `ONTOLOGY_SYNC_REFRESH_FAILED` on fetch error (`packages/wopalspace/src/ontology/sync.ts`), and runs inside an isolated candidate transaction:
1. Build candidate from `local main`, apply Stage 1 (`origin/main` merge decision), then apply Stage 2 (`upstream/main` merge decision on candidate HEAD for Fork mode).
2. Any conflict/block aborts cleanly and discards the candidate (`local main` untouched).
3. Atomically advance `local main` to candidate HEAD, then execute normal non-force push to `origin/main`. If another branch is checked out in host repo, `main` advances in candidate without switching user HEAD.

### Formal Git History & Step Result Contract

- `skipped` / `fast-forwarded` / `pushed`: create zero merge commits.
- Diverged `merged` creates at most one commit per stage (`sync(ontology): integrate origin/main` or `sync(ontology): integrate upstream/main`); tree-preserving diverged `reconciled` creates one ancestry-closing commit per stage (`sync(ontology): reconcile origin/main history` or `sync(ontology): reconcile upstream/main history`).
- Origin and upstream stages remain separate commits (never merged into multi-parent octopus records or synthetic receipt commits, and never embedding temp worktree names, branch names, PIDs, or UUIDs).
- `SyncOutcome` / `SyncStep` exposes `"skipped" | "fast-forwarded" | "merged" | "reconciled" | "pushed" | "conflict" | "failed"`; `reconciled` steps explicitly carry `fileDiffs: []` (rendered as history reconciliation, never `"0 files merged"`), and non-conflict `failed` steps must also report whether prior local merge stages already landed.

## Business Rules and Failure Boundaries

1. Content alignment and history ancestry are independent facts; interfaces expose both cleanly and never collapse `reconcile-history` into `none` purely from tree equality.
2. Fork sync succeeds completely only when `upstream/main` is in `local main` ancestry and `origin/main == local main`.
3. Pending contribution diffs (`local main -> upstream/main`) claim authority only after `upstream/main` enters `local main` ancestry; otherwise return `contentState: "unknown"` and `requiredAction: "sync-first"`.
4. Sync strictly forbids `reset`, force push, or history rewriting; remote push rejections after concurrent updates leave safe local commits intact and surface explicit partial success for idempotent retry.
5. Inspect and preview remain zero-write on host repos; dirty worktrees or in-progress Git ops fail closed before transaction mutation.
6. Conflict or failure aborts cleanly without touching user contribution branches or worktrees, whose cleanup belongs outside sync.
