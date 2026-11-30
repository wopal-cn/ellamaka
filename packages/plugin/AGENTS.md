---
name: plugin package AGENT RULES
description: Plugin SDK package providing type definitions for server plugins (tools, hooks, auth) and TUI plugins (slots, routes, commands, theme)
maintenance: Maintain only when a long-lived plugin contract surface (tools, hooks, slots, routes, theme) or its type boundary changes; never record one-off tasks or implementation facts. Maintaining this file must follow the agent-rules maintenance specification in space-master.
---

# Agent Development Rules

## Canonical References

- Parent Rules: `../../AGENTS.md`
- DESIGN: `../../docs/DESIGN.md`

## Architecture and Directories

Type-only export package with no runtime logic. CLI loads `src/` directly via TypeScript; no build output is consumed.

| Directory         | Responsibility                                                                  |
| ----------------- | ------------------------------------------------------------------------------- |
| `src/index.ts`    | Server plugin API: `Plugin`, `Hooks`, `AuthHook`, `ProviderHook`, `PluginInput` |
| `src/tool.ts`     | `tool()` factory + `ToolContext` / `ToolResult`                                 |
| `src/tui.ts`      | TUI plugin API: `TuiPlugin`, `TuiPluginApi`, slot/route/dialog/theme types      |
| `src/shell.ts`    | `BunShell` type bindings for plugin shell access                                |
| `src/example*.ts` | Reference implementations, not tests                                            |

## Development Commands

| Scenario  | Command                                    | When               |
| --------- | ------------------------------------------ | ------------------ |
| Typecheck | `bun run typecheck` from `packages/plugin` | After type changes |

## Testing

Parent Testing Best Practices and TDD applicability remain in force. This package is type-only: behavior-bearing helpers use TDD when the canonical rule selects a RED cycle; declaration-only changes that cannot produce a meaningful failing runtime assertion are verified with the package typecheck and any owning contract tests rather than a fake RED.
