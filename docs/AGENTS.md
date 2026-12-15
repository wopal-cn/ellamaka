---
name: Ellamaka Documentation AGENT RULES
description: Documentation guardrails auto-injected whenever an agent reads or edits files under docs/
maintenance: Maintain only when the documentation standard, doc gate command, or a project-local doc convention changes; never copy dev-doc-master templates or guides verbatim here. Maintaining this file must follow the agent-rules maintenance specification in space-master.
---

# Documentation Agent Rules

Supplements `../AGENTS.md` with unbypassable documentation rules injected whenever any agent works inside `docs/`.

## Authority and Skill Routing

- Load **`dev-doc-master`** before creating, updating, module-splitting, or reviewing `DESIGN*.md` or `PRD*.md`.
- Load **`dev-proposal`** before creating, approving, moving, or archiving files under `proposals/{proposed,implemented,rejected,archived}/{class}/`.
- Even if a harness or subagent enters `docs/` without loading those skills, every rule below applies unconditionally.

## Non-Negotiable Documentation Rules

- **Present-state truth & active business rules**: `DESIGN.md` and `DESIGN-<module>.md` describe shipped, code/test-verified behavior only. Unbuilt plans belong in `proposals/proposed/<class>/yyyy-mm-dd-<slug>.md` (or `docs/TODO.md` for deferred backlog items). Fold active business rules, invariants, known limitations, and complete failure outcomes directly into `## Business Rules and Failure Boundaries` (never create standalone `BUSINESS_RULES.md`).
- **Anti-conflict layout**: Keep main `DESIGN.md` thin with a `## Module Architecture` table (`Source Carrier` path prefixes + sub-DESIGN links) and **zero `Sub-DESIGNs` or `Sibling DESIGNs` header enumerations**. Every `DESIGN-*.md` carries `Parent: ./DESIGN.md` and must be linked from main body outside `## References` (zero orphan sub-DESIGNs). During parallel work, edit only owned module sub-DESIGNs and report out-of-scope drift to the coordinator.
- **Universal coverage & human readability**: Sub-DESIGNs use fixed entry/exit anchors plus bespoke domain `##` sections covering actor/trigger, component sequence, `must`/`may`/`must not`, state side effects, and complete failure/rollback & recovery. Keep every `DESIGN*.md` heading in English and write concise prose; never copy file trees, full CLI/API tables, AI transcripts, or `WIP`/`deprecated` placeholders.
- **Fact-check honesty**: Verify commands, defaults, paths, and error codes against live code or executed runs; explicitly label any unverifiable claim as untested with its verification condition.

## Verification Gate

Run before reporting any documentation task done and require `RESULT: PASS`:

- Docs consistency: `python3 ../../../.wopal/skills/dev-doc-master/scripts/verify-docset.py . --main DESIGN.md --strict` (from `docs/`)
- Code + docs sync (when accompanying code changes): `python3 ../../.wopal/skills/dev-doc-master/scripts/verify-docset.py docs --main DESIGN.md --strict --check-sync --base origin/main` (from repository root)

## Project-Specific Documentation Conventions

- Keep main/sub-design links relative and verify file paths and section anchors after edits.
- Preserve historical research and archived proposals (`docs/research/`, `docs/proposals/{implemented,rejected,archived}/`); record one-time audit artifacts outside committed docs.
- Author user-facing DSH upgrade guides under `docs/dsh-migrations/dsh-<from>-to-<to>.md` strictly from `docs/references/dsh-upgrade-sop.md` and `docs/references/dsh-migration-guide-template.md` (plain user language, no internal/debug details, no hardcoded product release versions).

## User-Supplied Rules

(None)
