---
name: effect-drizzle-sqlite package rules
description: Vendored Drizzle Effect SQLite adapter rules for generic Drizzle + Effect + SQLite usage
maintenance: Maintain only when the vendored adapter's long-lived usage boundary, upstream-sync rule, or gate changes; never record one-off tasks or implementation facts. Maintaining this file must follow the agent-rules maintenance specification in space-master.
---

# Effect Drizzle SQLite

This package vendors a Drizzle Effect SQLite adapter for this repo.

Parent project rules in `../../AGENTS.md` remain in force; this file adds only adapter-specific constraints.

Parent Testing Best Practices remain in force. Observable adapter behavior changes use TDD whenever the canonical applicability rule selects a RED cycle; put the failing assertion at the Drizzle/Effect/SQLite contract boundary. Run `bun test` from this package for changed behavior and `bun run typecheck` after TypeScript changes.

- Keep this package generic: Drizzle + Effect + SQLite only.
- Do not add opencode-specific tables, paths, migrations, post-commit hooks, or domain storage APIs here.
- Runtime code should depend on generic `effect/unstable/sql/SqlClient`, not a specific SQLite driver.
- Concrete SQLite clients such as `@effect/sql-sqlite-bun` belong in tests or examples unless this package intentionally adds a driver-specific helper.
- Preserve Drizzle adapter naming and behavior where possible so this can be replaced by upstream `drizzle-orm/effect-sqlite` later.
- If touching copied Drizzle internals, compare with current `drizzle-orm@1.0.0-rc.2` declarations and runtime JS.
- If touching Effect APIs, verify against the Effect version pinned by the repository root catalog and that installed package's declarations/runtime source; do not depend on a developer-local reference checkout.

Useful entry points:

- `src/effect-sqlite/driver.ts`: creates the Effect-backed Drizzle database with `make` and `makeWithDefaults`.
- `src/effect-sqlite/session.ts`: adapts generic Effect `SqlClient` execution and transactions to Drizzle SQLite sessions.
- `src/sqlite-core/effect/*`: Effect-yieldable SQLite query builders.
- `src/internal/drizzle-utils.ts`: local typed shims for Drizzle runtime internals that RC2 does not expose in declarations.
- `examples/basic.ts`: minimal usage example with Bun SQLite.
