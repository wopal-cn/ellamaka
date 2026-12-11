# DESIGN — Quality Gates

> **Status**: Active
> **Updated**: 2026-12-10
> **Parent**: `./DESIGN.md`
> **Parent Architecture**: `../../../docs/products/wopal-space/DESIGN.md`
> **Parent Product**: `../../../docs/products/wopal-space/PRD.md`
> **Scope**: Monorepo static checks (oxlint, Prettier, stylelint), test isolation rules (`TISO*`), shrink-only debt baselines, pre-commit hook routing, and nightly CI / `ci:local` parity

## Overview and Scope

Ellamaka enforces unified fail-closed quality gates across two axes: static defects/formatting drift (`oxlint`, `prettier`, `stylelint`) and test isolation/completeness (`check:test-isolation`, frontend order-isolation, and CI coverage verification). Every new violation exits non-zero rather than emitting unblocked warnings.

Nightly CI runs on schedule or manual dispatch (`.github/workflows/ci.yml`), while `.husky/pre-commit` enforces instant local checks and `bun run ci:local` mirrors CI locally before delivery. Module layout lives in [DESIGN.md](./DESIGN.md#module-architecture), operational command sequences in root `AGENTS.md`.

## Interfaces and Contracts

Root `package.json` exposes shared gate commands consumed by developers, pre-commit hooks, and CI:

```text
# Static code checks
bun run lint                                   # Full lint validation; new/increased/stale entries exit 1
bun run lint:fix                               # Shrinks resolved lint debt entries only; aborts on growth
bun run lint:init                              # One-time init for repos lacking baseline history
bun run lint:files <file>...                   # Scoped hook validation without rewriting baselines
bun run test:lint-gate                         # Lint gate unit tests
bun run format                                 # prettier --write on tracked formatted paths
bun run format:check                           # prettier --check on tracked formatted paths
bun run --cwd packages/ellamaka-app lint:css   # stylelint (error level) on ellamaka-app CSS

# Test isolation & local CI verification
bun run check:test-isolation                         # Full AST scan + baseline parity + TISO007/TISO009
bun run check:test-isolation -- --fix                # Shrinks resolved isolation debt only
bun run check:test-isolation -- --seed-rule <RuleId> # Controlled one-time baseline seeding for new rules
bun run check:test-isolation -- --files <path>...    # Staged file scan (skips full TISO007 & package TISO009)
bun run test:isolation-gate                          # Isolation scanner & CI policy parity tests
bun run --cwd packages/ellamaka-app check:test-order-isolation  # Forward/reverse/paired frontend order check
bun run ci:local                                     # Full local mirror of nightly CI
```

Caller contracts:
- Lint and Prettier enumerate targets via `git ls-files` (`lint-gate/check.ts`, `format/files.ts`) rather than directory walks to keep CI and local `.gitignore` behavior identical; `check:test-isolation` intentionally walks `SCAN_ROOTS = ["packages", "scripts"]` and unions tracked + untracked files (`git ls-files --others --exclude-standard`) so `TISO010` catches newly created untracked product files (`test-isolation/check.ts`).
- Any edit to tests, test fixtures, preloads, or test configs requires passing `bun run check:test-isolation`.
- Scratch files during tests must use `.wopal-space/.tmp/` or package-scoped fixture temp dirs cleaned in `finally` (never repo-root `.tmp` or `packages/*/.tmp`).
- Never suppress gates with `--max-warnings`, manual baseline edits, or string/env obfuscation. Explicit permanent preload/negative-fixture allowlists live only in scanner configuration (`rules.ts`).

## Static Code Checks

### Lint Scope and Rule Trade-offs

`oxlint` checks all owned packages (`ellamaka-*`, `llm`, `sdk`, `wopalspace`, `plugin`, `http-recorder`, `effect-drizzle-sqlite`, `wopal-gateway-client`) plus owned subdirectories inside inherited packages (`packages/opencode/src/wopal/`, `packages/opencode/src/workbench/`). Upstream-inherited `packages/opencode` and `packages/ui` paths remain excluded from full-repo lint (their changes still require targeted typecheck/test verification), as do generated `**/gen/` / `**/*.gen.ts` files and `poc/`. Test files retain behavioral checks (`no-floating-promises`, `no-base-to-string`, `restrict-template-expressions`, `no-unused-vars`) while omitting 9 noise-heavy style rules.

Three high-false-positive TypeScript lint rules remain intentionally disabled in `.oxlintrc.json`:
- `typescript/no-unsafe-type-assertion` (input narrowing reviewed under TS `strict` + review),
- `typescript/consistent-return` (TS `strict` union inference covers missing returns), and
- `typescript/unbound-method` (flagged Effect static constructors & Solid destructured `use` helpers).

### Formatting Scope

Prettier (`semi: false`, `printWidth: 120`) formats owned workspace packages, scripts, and root configs (`bun run format:check`). Inherited packages (`packages/opencode`, `packages/ui`, including `wopal/` & `workbench/` subdirs), generated outputs (`dist/`, `out/`), and all `*.md` documentation are excluded in `.prettierignore` (`*.md` remains covered by staged gitleaks checks). CSS linting applies strictly at `error` level to `packages/ellamaka-app`.

## Test Isolation and Runtime Harness

### Isolation Hierarchy

Tests choose isolation mechanisms in strict order of preference:
1. **Dependency Injection (preferred)**: Swap external services/layers (`Layer.mock`, factories) per test without mutating globals.
2. **Scoped In-Process Override + Restore**: Use `spyOn` + `mock.restore()`, package-local `scopedEnv` (`test/fixture/process-env.ts` — manual `try/finally` `process.env` edits are blocked), fake timers, or external temp directories outside Git worktrees. Effect's default `ConfigProvider` caches `process.env` on first read; supply fresh layers when per-call env reads are needed.
3. **Isolated Subprocess**: Required whenever state cannot restore cleanly in-process (`mock.module`, import-time env reads, `process.exit`, `process.chdir`, signal handlers, or conflicts with `electron-mock.ts`).

### Package Home Isolation

Every package containing tests uses one of two profiles verified by `TISO009`:
1. **`home-preload`** (`packages/opencode`, `packages/ellamaka-core`, `packages/ellamaka-desktop`): Configured via `[test].preload` using shared `packages/ellamaka-core/test/lib/home-preload.ts` before importing business modules. It redirects `TMPDIR` outside Git repos, reclaims dead-PID temp roots, allocates isolated `WOPAL_HOME`, clears inherited Git env vars, snapshots `process.env`/`cwd` to detect/restore leaks in `afterEach`/`afterAll` (printing changed keys only, never values), and cleans up temp roots + SQLite handles on exit.
2. **`no-global-paths`** (remaining test packages): Tests and reachable helpers must not read `Global.Path.*` or default real-Home layers (inject `Global.layerWith(...)` / mocks instead).

Runtime sentinel criterion: pointing `WOPAL_HOME` at an empty non-existent sentinel path must pass all package tests without creating or mutating that sentinel directory.

### Isolation Rules and Gate Mapping

| Rule | Prevents | Detection / Scope |
| --- | --- | --- |
| `TISO001` | Unlisted `mock.module` calls | AST scan outside explicit file allowlist |
| `TISO002` | Direct `process.env` / `Bun.env` mutation | AST scan requiring package `scopedEnv` |
| `TISO003` | Fixed waits (`sleep`/`delay`/`setTimeout`/`waitFor`) | AST scan outside baseline |
| `TISO004` | Real subprocesses / fs watchers / unshadowed `globalThis.fetch` in unit tests | AST scan outside integration/e2e suites (`local` shadowed mock `fetch` permitted) |
| `TISO005` | `.only` calls (always banned) or new `.skip`/`.todo` | AST scan |
| `TISO006` | Hardcoded `/tmp` or shared `Global.Path.*` writes | AST scan |
| `TISO007` | Stale baseline debt entries after fixes | Full-repo comparison against `.ci/test-isolation-baseline.json` |
| `TISO008` | Uncontrolled `test.concurrent` / `describe.concurrent` | AST scan (`cliIt.concurrent` per-process helper excepted) |
| `TISO009` | Global-path usage missing valid Home preload ordering | Static import-graph + `bunfig.toml` preload check (`scan.ts`): requires top-level unconditional `WOPAL_HOME` assignment (or awaited shared installer) inside repo targeting a process-unique `os.tmpdir()` dir (rejecting identity/fallback/real-home/fixed literals), no static/dynamic `Global/src` import before assignment, and `afterAll` `fs.rm`/`rmSync` cleanup |
| `TISO010` | Fake source-grep tests reading live `.ts`/`.js`/`.css`/`.sh` files (`toContain`/`toMatch`) | Static source-read + string-assertion tracking (zero baseline; deliberately fail-open on unresolvable paths, `Function`/VM/subprocess/TSC-API execution, and `fixtures/`/test files) |
| `TISO101` | Process `env` or `cwd` leakage across tests | Runtime enforcement in `home-preload` `afterEach`/`afterAll` |
| `TISO102` | Temp dir / `git worktree` pollution inside real repo | Runtime `TMPDIR` isolation + `afterAll` orphan worktree check |

Integration tiers derive dynamically from `packages/opencode/script/run-tests.ts`, `packages/ellamaka-cordis/package.json`, or `*-integration.test.ts(x)` / `*-e2e.test.ts(x)` suffixes (`policy.test.ts` enforces exact parity). Frontend tests additionally pass `check:test-order-isolation` (forward, reverse, paired runs).

## Shrink-Only Debt Baselines

`.ci/oxlint-baseline.json` and `.ci/test-isolation-baseline.json` track remaining historical debt keyed by `(file, rule, normalized_detail, count)`:
- Any new key, higher count, OR **stale lower count** (resolved debt not yet deducted) fails with exit code 1. Because baselines aggregate by count per key, a simultaneous `-1/+1` swap under the same key is invisible to the baseline diff (`test-isolation/baseline.ts`).
- Missing baseline semantics differ by gate: `lint` fails closed even with zero diagnostics and refuses `lint:init` whenever Git history has ever contained a baseline or cannot prove otherwise (e.g. shallow clones, `lint-gate/check.ts`); `check:test-isolation` compares against an empty baseline, surfacing all existing debt immediately (`test-isolation/check.ts`). `.ci/oxlint-baseline.json` records `generatedWith.oxlint`, so upstream wording changes can surface paired fresh + stale entries.
- `lint:fix` / `check:test-isolation -- --fix` deduct resolved entries only and abort without writing if any regression exists.
- `--seed-rule <RuleId>` adds new rules once only when registered (not `TISO007`), absent from permanent `seededRules`, currently at zero entries, with zero unrelated violations and no `--fix`/`--files` flags. `TISO003`/`004`/`005`/`008` strip trivia via lexer tokenization while preserving string/template/regex literals so formatting edits do not trigger false drift.

## Pre-Commit Hook and Nightly CI

### Pre-Commit Hook

`.husky/pre-commit` executes **lint, format, test isolation, and gitleaks** in parallel (compatible with macOS bash 3.2 and Linux dash; runs no tests and never mutates Git index):
- Full isolation scan triggers when staging/deleting `bunfig.toml`, preloads, `packages/opencode/script/test-isolation/**`, code fixtures, or deleting/renaming tests.
- Staged ordinary tests (`*.test.*`/`*.spec.*`) trigger fast `--files` checks (skipping `TISO007`/`TISO009`, outputting `skipped` cleanly if zero files remain).
- Pure business/doc changes skip isolation scanning cleanly at zero cost.

### Nightly CI and Local Parity

`.github/workflows/ci.yml` (nightly/manual Linux runner) and its local mirror `packages/opencode/script/ci-local.sh` are parity-tested (`ci-workflow.test.ts`, `ci-local-parity-integration.test.ts`). Both run static gates -> unit/integration tests (`bunx turbo run test:ci` + `scripts/lib/*.test.ts`) -> `check:test-order-isolation`, followed by E2E suites (`planLayer("e2e", "all")`: `opencode` + `ellamaka-app` Playwright with mocked transports only and zero `continue-on-error` fallbacks). `policy.test.ts` proves every non-E2E test file in the repository executes unconditionally in CI.

## Data and State Model

| Config / Artifact | Path | Owner & Contract |
| --- | --- | --- |
| Lint debt ledger | `.ci/oxlint-baseline.json` | `packages/opencode/script/lint-gate/` (committed; shrink-only via `lint:fix`) |
| Isolation debt ledger | `.ci/test-isolation-baseline.json` | `packages/opencode/script/test-isolation/` (committed; shrink-only via `--fix`) |
| Lint rules | `.oxlintrc.json` | Repo root configuration |
| Formatting config | Root `package.json` `prettier` field & `.prettierignore` | `semi: false`, `printWidth: 120`, excludes inherited packages & `*.md` |
| CSS rules | `packages/ellamaka-app/.stylelintrc.json` | Error-level frontend CSS enforcement |
| Isolation tiers & allowlist | `packages/opencode/script/test-isolation/rules.ts` | Audited against `run-tests.ts` by `policy.test.ts` |
| Isolated test Home root | `<external tempRoot>/<pkg>-<pid>-*/` | Managed by `packages/ellamaka-core/test/lib/home-preload.ts` |
| Env scope fixtures | `packages/{opencode,ellamaka-core,ellamaka-cordis,ellamaka-release,ellamaka-desktop,sdk/js,wopal-gateway-client}/test/fixture/process-env.ts` | Exclusive per-package `scopedEnv` test helper |

## Business Rules and Failure Boundaries

1. Exclusions of `packages/opencode` and `packages/ui` from global Prettier (and partial lint exclusion outside `src/wopal/` & `src/workbench/`) are scope boundaries rather than quality waivers — modified files in those packages still undergo targeted typechecking and behavioral tests.
2. `.husky/pre-commit` reads working-tree files rather than staged blobs, so partially staged files require running explicit `bun run format` / `lint:fix` / `check:test-isolation` before re-staging cleanly.
3. Weakened assertions or inflated timeouts in tests are caught by human/agent review (`TISO005` enforces `.only`/`.skip`/`.todo` strictly).
4. Baseline shrink commands (`lint:fix`, `--fix`) never overwrite disk state when any regression is detected.
