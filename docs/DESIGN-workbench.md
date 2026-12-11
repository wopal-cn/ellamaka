# Ellamaka Workbench Design

> **Status**: Active
> **Updated**: 2026-12-10
> **Parent**: `./DESIGN.md`
> **Parent Architecture**: `../../../docs/products/wopal-space/DESIGN.md`
> **Parent Product**: `../../../docs/products/wopal-space/PRD.md`
> **Scope**: `@wopal/ellamaka-app` Workbench shell, Workspace/Panel keep-alive layout, View Registry, Chat presentation, PTY/Session/View stores, DSH surface, and diagnostic lifecycle

## Overview and Scope

Ellamaka Workbench (`packages/ellamaka-app/src/pages/workbench/`) is the primary multi-Space workspace served from the same Solid frontend package as `/onboarding`, rendered inside web browsers (`ellamaka web`/`serve`) and the Desktop Electron shell (`oc://renderer`). Users manage persistent Space tabs, split Panels (up to 3 per Space), switch between `tui`, `chat`, and `context` views per Panel, embed optional split terminals, browse Space files in a right-hand Inspector, and switch cleanly to the integrated DSH surface tab.

Cross-cutting contracts remain owned elsewhere: Onboarding & startup gating live in [DESIGN-onboarding.md](./DESIGN-onboarding.md), Desktop sidecar supervision and DSH proxies in [DESIGN-desktop.md](./DESIGN-desktop.md), DSH Web enablement and keep-alive surface activation in [DESIGN-dsh-web.md](./DESIGN-dsh-web.md), and Gateway catalog/effort projection in [DESIGN.md](./DESIGN.md).

## Shell Architecture and Routing

`AppInterface` (`packages/ellamaka-app/src/app.tsx`) hosts root providers (`ServerProvider`, `ServersProvider`, `ConnectionGate`, `ServerKey`, `QueryProvider`, `ServerSDKProvider`), gates routes via `StartupGate`, and mounts:
- `/startup` (initial redirect target), `/onboarding` (wizard surface), `/workbench` (multi-Space Workbench), `/` (home/legacy route), and `/:dir/session/:id?` (directory session route).
- `/workbench` and `/onboarding` are **bare routes** (`bootstrap-policy.ts`): they never pre-bootstrap global single-directory instance queries at app root. Instead, each mounted `Panel` acquires its own `WorkbenchPanelDirectoryProvider` scoped to that panel's normalized directory.
- **API composition**: Browser/Desktop clients read Platform + BFF endpoints over `@wopal/ellamaka-sdk` + `@/bff/gen`, while Workbench BFF calls (`workbench.dshUrl`, etc.) stay internal to `@wopal/ellamaka-app`.

## Panel Workspace, View Registry, and Layout

### Space Tabs and Panels

- Each open Space (including permanent `General` at `path: ""`, `id: "General"`) has an independent `SpaceWorkbenchState` (`panels: WorkbenchPanel[]`, `activePanelID: string`) stored in `view-store.tsx` / `workbench-store.ts`.
- A Space holds 1 to 3 horizontal Panels (`minWidth` drag clamping `280px`, proportional `flex` widths resettable on handle double-click).
- Each Panel tracks `slotState` (`"empty" | "bound"`), `boundSessionId`, `viewMode` (`"tui" | "chat" | "context"`), optional `splitTerminal` + `splitHeight`, and PTY hints (`tuiPtyId`, `termPtyId`, `splitPtyId`).
- Each Panel renders inside an independent `<ErrorBoundary>` (`PanelErrorFallback` in `workspace.tsx`) so one failing Panel never crashes sibling Panels or Spaces.

### View Registry (`view-registry.tsx`)

- `createViewRegistry()` builds an instance-scoped registry per `WorkbenchShell` (`ViewRegistryProvider`), avoiding import-order side effects and registering `ViewId.TUI` (`"tui"`), `ViewId.CHAT` (`"chat"`), and `ViewId.CONTEXT` (`"context"`):
  - `tui` (`requiresSession: true`): Interactive `Terminal` connected to the Panel's TUI PTY (`tui-attach.ts`), available once bound to a session (empty slots render `PanelLoader`; no bare sessionless TUI panel state exists).
  - `chat` (`requiresSession: true`): Native Workbench Chat timeline + dock composer (`PanelChat`), available once bound to a session.
  - `context` (`requiresSession: true`): Context inspector (`SessionContextTab`), rendered when bound to a non-draft session.
- Panel header view pills (`panel-header-views.ts`) allow one-click switching; `reconcileMountedViews` (`panel-mounted-views.ts`) keeps mounted view instances alive per Panel (`display: none` when inactive within the Panel) until slot closure or session change.
- Terminals attach via WebSocket (`terminal-websocket-url.ts`), use custom canvas sizing (`terminal-fit.ts` with 1px render compensation) with IME frame stability (`terminal-ime-frame.ts`) and scrollbar/scroll persistence, detect Ellamaka TUI mode strictly via `isEllamakaTitle && isAlternateBuffer` (`terminal-tui-mode.ts` — never alternate screen alone), and support split-bottom shell terminals (`panel-split-terminal.ts`).

### Space Keep-Alive and DSH Surface

- **Multi-Space DOM preservation**: Open Space tabs render concurrently in `Workspace` inside keep-alive containers (`visibility`/CSS hidden via `space-mount.ts` for background tabs) so switching tabs preserves DOM scroll offsets, terminal buffers, and active Chat render trees.
- **DSH keep-alive surface (`dsh-surface.tsx`)**: Renders as a sibling layer alongside Space content using `dshSurfaceStyle(visible)` (`display: "contents" | "none"`), preventing iframe reloads across tab switches. When `runtime.dshWebReady` becomes true, `DshSurface` fetches `sdk.bff.workbench.dshUrl()` (targeting `platform.dshProxyOrigin` on packaged `oc://` Desktop builds so WebSockets work, or `location.origin` in HTTP dev/web). When `runtime.dshWeb === "disabled"`, active DSH selection clears automatically; if a loaded same-origin iframe shows a 401 body (`createDsh401Healer`), `DshSurface` performs at most one per-episode URL refetch and reload.
- **Right Inspector (`inspector-panel.tsx`, `inspector-adapter.ts`)**: Shared drawer displaying Space file trees/files (`file-tree-panel.tsx`), diffs, and clamped persisted drawer width (`INSPECTOR_DEFAULT_WIDTH`), loading file contents live rather than persisting file payloads.

## Chat Timeline, Tool Blocks, and Navigation

Workbench Chat (`pages/session/workbench-chat-timeline.tsx`, `chat-blocks.tsx`, `chat-tool-blocks.tsx`, `chat-render.utils.ts`) projects persisted and streaming SDK messages into discrete blocks:

- **Turn and part separation**: User prompts (`UserMessageBlock`) separate user attachments (`file`, `agent`, `subtask`) from synthetic/shell-wrapped context injections (`<system-reminder>`, `<rules-context>`, `<memory-context>`, rendered separately via `ContextInjectionBlock` outside user bubbles) and structural `CompactionDivider` rows.
- **Specialized Assistant blocks**:
  - `NarrativeBlock`: Streamed Markdown via `WorkbenchMarkdown` (`markdown-incremental-dom.ts`, Mermaid, and KaTeX math rendering via `markdown-highlight.ts`); active streaming turns also render a trailing activity tail in `workbench-chat-timeline.tsx`.
  - `ReasoningBlock`: Collapsible reasoning trace (`visibleReasoningText`).
  - `ContextToolBlock`: Flat, individual blocks for `read`, `glob`, `grep`, `list` (and read-only `dsh` `str_replace_editor` `view` commands), never merged into opaque grouped summaries.
  - `ShellActivityBlock`: Collapsible command (`$ cmd`), copy button, ANSI-stripped stdout (`stripAnsi`), and error output for `bash`/`shell`.
  - `FileChangeBlock`: Handles `edit`, `write`, `apply_patch` (and mutating `str_replace_editor` commands `create`/`str_replace`/`insert`), showing relative paths, `+additions`/`-deletions` badges, inline diff renderer (`editRenderer`), or instruction-blocked status (`not-modified`) without opening Inspector jump overlays.
  - `SubagentActivityBlock`: Renders `task`/`wopal_task` invocations with tinted agent badge, task description subtitle, collapsible child `sessionId` tag, and `onSyncChild` expansion trigger.
  - `InteractionBlock` / `GenericToolBlock` / `TurnOutcome`: Inline permission/question summaries, capped key=value chips for unknown/MCP tools, and duration footers.
- **Exclusive Todo Dock**: `todowrite`/`todoread` parts are omitted from the timeline (`HIDDEN_TOOLS`) and displayed exclusively in `SessionTodoDock` above the composer.
- **Per-session composer sandbox**: `sandbox-control.ts` surfaces the tri-state selector (`read-only`, `workspace-write`, `full-access`) strictly when `variant === "dock"`, `runtime.dshTools === "ready"`, and Space `wopal.pluginConfig["dsh-adapter"].sandbox.enabled === true`. Selected mode stays in browser storage per session and overrides only that session's prompt payload.
- **Prompt navigation (`prompt-navigator.tsx`)**: Left `PromptRail` draws clickable message ticks (ignoring structural compaction/injection-only messages) with hover preview tooltips (`showPreview`), while the separate `PromptDirectoryTrigger` opens `PromptNavigationPopover` (`loadAndReveal` hydrates older history pages if `historyMore`) to search and jump cleanly across turns without sharing hit targets with ticks.

## Interfaces and Contracts

| Surface | Key Contract / Behavior |
| --- | --- |
| **Titlebar (`top-bar.tsx`)** | Displays open Space tabs (including pinned `General` + optional DSH tab), unread/activity badges, tab pin/close confirmation (`DialogCloseTab`; pinned tabs return `false` in `workbench-store.ts` and cannot be closed), and file-viewer drawer toggle |
| **Official App BFF (`httpapi/groups/workbench.ts`)** | Private Workbench projections (`session-tree`, `creation-locations`, `session-provision` with `requestID` idempotency, `dsh-url`) returning typed errors: `InvalidSpaceTarget` (400), `WorkbenchSpaceNotFound` (404), `WorkbenchRequestConflict` / `SessionDirectoryUnavailable` (409), `WorkbenchSpaceQueryError` (503) |
| **Sidebar (`sidebar.tsx`)** | Collapsible/resizable (`200–500px`, collapsed `44px`, `"sessions"` vs `"files"` rail nav), `SessionTree` per Space with drag-to-panel session binding, flyout drawer when collapsed |
| **Statusbar (`status-bar.tsx`)** | Left breadcrumb segments (`space / panel / session / path` via `status-bar-segments.ts`), center `StatusBarDiagnosticsCenter` popover (aggregated errors/warnings with retry handlers; idle `showDefaultHint` currently inactive), right server/status popovers |
| **Runtime Monitor (`workbench-runtime.tsx`)** | Combines `/global/health` HTTP checks (`dsh.web`, `dsh.tools`, `dshReasonCode`, `unauthorized`) + SSE `sdk.eventStatus` into `"online" \| "recovering" \| "degraded" \| "offline"` and pushes/clears statusbar diagnostics |
| **Singleton Tab Guard (`singleton-guard.tsx`)** | Acquires Web Lock `ellamaka-workbench-instance` (`ifAvailable: true`) on mount and blocks duplicate browser tabs cleanly when unavailable (allows launch when `navigator.locks` is absent) |

## State Management and Persistence

Workbench enforces strict single-owner separation across stores instead of a monolithic controller:

| Domain | Canonical Owner | Storage / Lifetime |
| --- | --- | --- |
| **Layout & Tabs (`view-store.tsx`, `workbench-store.ts`)** | `schemaVersion: 2` `PersistedWorkbench` (`display`, `spaces`, `tabs`, `activeTabPath`) | `Persist.global` (`opencode.global.dat` / `electron-store` IPC), persisted with dirty-flag & flush protections |
| **Server Session Projection (`session-store.tsx`)** | Event-synced server session titles, statuses, hierarchy, draft placeholders | Memory + Server SSE/HTTP resync |
| **Known Spaces (`space-store.tsx`)** | WopalSpace registry metadata & directory alias reconciliation (`reconcileSpacePath`) | `@wopal/ellamaka-sdk` queries |
| **PTY Runtime Registry (`pty-manager.tsx`)** | In-memory nested `Map<spacePath, Map<panelId, Record<PtyKind, string>>>` (`tui`, `term`, `split`) + `pendingEnsures` + `retiredScopes`/`retiredIds` | Memory-only (persisted hints live on `WorkbenchPanel`) |

Key lifecycle invariants:
- **Hydration gate (`allStoresReady`)**: `WorkbenchShell` evaluates `wb.ready() && !spaceStore.reconciling` before running cross-store cleanup/reconciliation so unhydrated defaults never wipe persisted Space layouts.
- **`PtyManager.ensure()` resolution**: Checks in-memory `activePtys`, awaits any in-flight `pendingEnsures`, probes backend via `sdk.client.pty.get({ ptyID })` when `existingPtyId` is present (falling through cleanly to `createFn()` if missing/errored), records each PTY's authoritative server `cwd` in `ptyDirectories` (`GET`/`DELETE` must route `x-opencode-directory` from `ptyDirectories` rather than `spacePath`, because `General` has `spacePath === ""`), and rejects retired aliases (`retiredScopes`) or retired IDs cleanly after space alias reconciliation (`transferSpace`).
- **TUI close & self-heal**: When a TUI PTY exits cleanly (`tui` termination), `registerDefaultViews` cleans up the in-memory `ptyManager` entry and switches the Panel cleanly or restores session view; Panel/Space closure calls `disposePanel`/`disposeSpace` (treating backend `404 PtyNotFoundError` as idempotent success).

## Key Interaction Flows

1. **Bind / open session**: Double-clicking a session in `SessionTree`, clicking a notification deep-link, or dropping onto a Panel either focuses an already-bound Panel (`findSessionBinding`), binds an empty slot (after cross-Space/overwrite confirmation when needed), or appends a new Panel up to the 3-panel cap.
2. **Switch Space tab**: `openTab` / `setActive` updates `activeTabPath`; `Workspace` reveals the target keep-alive Space without unmounting sibling Spaces or reloading `DshSurface`.
3. **Close Panel or Space Tab**: Closing a bound Panel unbinds/clears its PTY hints via `disposePanel`; closing a Space Tab (`DialogCloseTab`) triggers `actions.closeSpace` to dispose all Space PTYs (`disposeSpace`) and remove its tab (pinned tabs cannot be closed).
4. **External session deletion / archive**: When server events (`session.deleted` or archived) remove a bound session (`pages/workbench/index.tsx`), Workbench releases the Panel binding, disposes associated PTYs, and surfaces a status notice.
5. **DSH switching**: Selecting DSH toggles `wb.dshSelected`, hiding Space panels (`display: none`) and showing `DshSurface`; deselection restores the exact active Space & Panel state untouched.

## Data and State Model

Persisted keys under `Persist.global(...)` / `workbench.*`:
- Layout store: `schemaVersion: 2`, `tabs` (with `pinned` flag), `activeTabPath`, `spaces[path].panels[]` (`id`, `slotState`, `boundSessionId`, `viewMode`, `mode`, `directory`, `width`, `splitTerminal`, `tuiPtyId`, `termPtyId`, `splitPtyId`, `splitHeight`), `display` flags (`showTitlebar`, `showStatusbar`, `showSpaceRail`, `showFileViewer`).
- Auxiliary UI stores: `workbench.inspector` (surface tabs metadata, clamped width, expanded/pinned), `workbench.sidebarWidth`, `workbench.sidebarNav` (`"sessions" | "files"`).

## Business Rules and Failure Boundaries

1. Directory paths entering Panel providers pass through `sanitizeDirectory` and alias reconciliation (`reconcileSpacePath`); stale pre-migration scopes cannot resurrect retired PTYs (`retiredScopes`/`retiredIds`).
2. Only layout descriptors and persisted session/PTY IDs survive browser/app restarts; live file contents, model catalogs, and session messages are always re-fetched from the active Server generation.
3. Connection & auth failure boundaries are strictly differentiated (`pages/workbench/index.tsx`, `workbench-runtime.tsx`): SSE stalls (`degraded`) and degraded DSH tools surface non-blocking diagnostics in `StatusBarDiagnosticsCenter` (mutations allowed while `online | degraded`); full network drops (`offline`) set `inert` on the Workbench surface and mount a blocking `role="alertdialog" aria-modal="true"` reconnection overlay (auto-clearing on recovery) to prevent local state pollution; unauthorized responses (`401`) open the server recovery/re-selection dialog.
4. `WorkbenchSingletonGuard` permits only one active Workbench Web tab per origin when `navigator.locks` is available, preventing concurrent tabs from racing persisted layout writes.
