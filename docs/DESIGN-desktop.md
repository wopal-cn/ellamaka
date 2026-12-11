# ellamaka-desktop Design

> **Status**: Active
> **Updated**: 2026-12-10
> **Parent**: `./DESIGN.md`
> **Parent Architecture**: `../../../docs/products/wopal-space/DESIGN.md`
> **Parent Product**: `../../../docs/products/wopal-space/PRD.md`
> **Scope**: Electron Desktop main process, Host Environment bootstrap, SidecarSupervisor, IPC allowlist, DSH proxies, and Desktop lifecycle

## Overview and Scope

`packages/ellamaka-desktop` packages the Electron Desktop shell for Ellamaka, managing application startup, a single managed `@wopal/ellamaka-core` server sidecar (`utilityProcess`), isolated `preload` IPC, OS window/tray/menu integration, auto-updates, and privileged-origin proxies for DSH. Desktop owns only desktop host hosting and sidecar supervision; it renders `@wopal/ellamaka-app` directly for all Onboarding and Workbench UI.

## Package Positioning and Version Baseline

`packages/ellamaka-desktop` is independently versioned under `ai.ellamaka.desktop.*` channel identities (`stable`, `beta`, `main`) configured in `electron-builder.config.ts` and `src/main/user-data.ts`:

- **Separate Electron app package**: Lives alongside CLI packages while sharing `@wopal/ellamaka-app`, `@wopal/ui`, `@wopal/ellamaka-core`, `@wopal/wopalspace`, and `@wopal/ellamaka-release`.
- **Workspace coordination**: Uses monorepo workspace dependencies (`@wopal/ellamaka-app`, `@wopal/ellamaka-sdk`, `@wopal/wopalspace`) while packaged builds bundle renderer assets under `oc://renderer` and resolve `WOPAL_HOME` uniformly across CLI and Finder/Dock launches.

## System Architecture

```text
Electron Main Process (index.ts)
 ├── Host Environment (shell-env.ts + onboarding-gate.ts) -> single WOPAL_HOME + filtered env
 ├── SidecarSupervisor (sidecar-supervisor.ts + server.ts) -> utilityProcess (sidecar.ts)
 ├── Windows & Protocol (windows.ts + dsh-proxy.ts)        -> oc://renderer + 127.0.0.1 HTTP/WS proxy
 └── Preload & IPC (preload/index.ts + ipc.ts)             -> allowlisted channels only
```

### Electron Main Process

Main process (`src/main/index.ts`) runs the single-instance lock, configures channel `appId` and OS `userData` paths (`resolveUserDataPath` — strictly separated by `appId`, never redirected by `WOPAL_HOME`), applies startup Chromium flags/netlog (`startup-netlog.ts`, where `startOptionalNetLog` failures are non-fatal and never block launch; GPU mitigation `gpu-detect.ts`), initializes `electron-log` (`logging.ts`) and Sentry crash reporting, runs legacy Tauri `.dat` store migration (`migrate.ts`) when unmigrated, registers `oc://` protocol & IPC handlers, applies macOS chrome avoidance (`src/main/window-chrome.ts`: `titleBarStyle: "hidden"`, `trafficLightPosition: { x: 12, y: 14 }` paired with renderer `28px` drag bar in `top-bar.tsx`), creates the loading window (`loading.tsx`), and supervises the sidecar before showing the main window (`window-show-guard.ts`).

### Desktop Host Environment

Because GUI launches from Finder/Dock lack shell RC variables, `resolveDesktopHostEnvironment` (`src/main/shell-env.ts`) resolves host `WOPAL_HOME` and filtered environment variables once per launch before spawning the sidecar or registering IPC state:

1. **Bounded login-shell probe**: On POSIX (macOS/Linux), executes candidates (`account-shell`, `/bin/zsh`, `/bin/bash`, `/bin/sh`) with `-ilc` framed markers (`DEFAULT_TIMEOUT_MS = 5000`, `MAX_PROBE_OUTPUT_BYTES = 4MB`), killing the detached process group on completion or timeout and falling back to inherited env on failure (`desktop.shell_env.degraded`).
2. **Single authoritative Home**: Resolves `home` in strict precedence `inherited.WOPAL_HOME -> shell.WOPAL_HOME -> ~/.wopal`, binds `bindDesktopProductRoot(home)` via `bindWopalHome(home)` so `@wopal/ellamaka-core/global` `Global.Path` matches immediately, and derives `dshHome` (`$WOPAL_HOME/dsh/home`), `dshLogDir`, and `dshRuntimeLogFile` (`resolveDesktopProductPaths`).
3. **Configurable `shellEnv` policy**: Reads `<home>/config/settings.jsonc` -> `wopal.execution.shellEnv` directly (`inherit`, `allowlist`, `denylist` with trailing `*` prefix match), strips probe-only vars (`PWD`, `OLDPWD`, `SHLVL`, probe flags) and never lets shell probes overwrite Desktop's resolved `WOPAL_HOME`.
4. **Sidecar-only env forwarding (memory-only)**: `resolveDesktopHostEnvironment` builds the resolved host environment strictly in memory and never persists a full environment snapshot to disk. `createSidecarEnv` (`src/main/server.ts`) captures user experimental `OPENCODE_*` switches (`sidecar-credentials.ts`), strips `OPENCODE_*` base leakage + `DEBUG` + Linux `LD_PRELOAD`, sets `ELLAMAKA_SERVER_USERNAME` (`"ellamaka"`), random per-run `ELLAMAKA_SERVER_PASSWORD`, `OPENCODE_CLIENT: "ellamaka-desktop"`, `OPENCODE_DISABLE_EMBEDDED_WEB_UI: "true"`, `OPENCODE_EXPERIMENTAL_ICON_DISCOVERY: "true"`, `OPENCODE_EXPERIMENTAL_FILEWATCHER: "true"`, `WOPAL_HOME`, and `DSH_HOME`, then injects captured experimental flags only into the sidecar child process — keeping Main `process.env` free of server passwords.

### Preload & Renderer

`preload/index.ts` exposes a narrow `window.api` bridge over `contextBridge.exposeInMainWorld` (`nodeIntegration: false`, `contextIsolation: true`). Renderer (`src/renderer/index.tsx`) mounts `@wopal/ellamaka-app`'s `AppInterface`, wraps it with Electron `Platform` adapters (dialog pickers, store, links, `dshProxyOrigin`, `saveRecentModel`, sidecar state subscription), handles `sqlite-migration-progress`, and maps global `menu-command` & `deep-link` events into navigation/actions. Packaged builds serve renderer assets from `oc://renderer`; dev builds load `electron-vite` (`http://localhost:5173`).

### Ellamaka Sidecar & DSH Mounting

`server.ts` spawns `sidecar.ts` via Electron `utilityProcess.fork` with `--experimental-strip-types --expose-internals --no-warnings` and bounded stdout/stderr forwarding (`createSidecarOutputForwarder`: 20 messages per 10s window + drop summary). Inside the sidecar (`sidecar.ts`):

- Runs `JsonMigration` if `needsJsonMigration()` detects non-empty legacy storage subdirectories under `$WOPAL_HOME/ellamaka/data/storage/`, emitting `sqlite` progress messages to refresh Main's 60s startup stall timer (`SIDECAR_START_STALL_TIMEOUT`).
- Starts `Server.listen` (`cors: ["oc://renderer"]`) under `listenThenClearCredentials()` so `ServerAuth` captures Basic credentials in process config and deletes them from `process.env` before user PTY children spawn.
- Installs an in-process `DshMountController` (note: Desktop mounts DSH in-process via `initializeDsh`, not an external `dsh-mount` subprocess) and calls `ensureDshMounted()` asynchronously when `setupReady` (`locked && completed`) holds — so window/native Server readiness (`type: "ready"`) never blocks on DSH preparation.
- Emits `dshLegacyAdoptionRequired` over utility-process IPC when unversioned DSH Home adoption is needed; Main prompts the user once mainWindow exists (`confirmDshLegacyAdoption`) and forwards approval (`adoptLegacyDshHome`).

## State Ownership & PTY Lifecycle

- **Desktop Main owns**: single-instance OS lifecycle, `SidecarSupervisor` process state & `generation`, window bounds (`electron-window-state`), auto-updater state, DSH reverse proxies (`dshProxy` on `oc://` + `dshHttpProxy` HTTP/WS server on `127.0.0.1:0`), and electron-store persistence (`ellamaka.settings`, `default.dat`, `opencode.global.dat`).
- **Ellamaka Server & Renderer own**: Space registry, sessions, messages, PTY processes (`tty`/`split`), and panel/view layout (`Persist`).
- **Shared PTY grace lifecycle ([pty/index.ts](../packages/opencode/src/pty/index.ts))**: Backend PTYs follow a 3-state `Connected -> Grace -> Disposed` model with `DEFAULT_GRACE_MS = 10_000`. A newly created PTY starts a reaper (`startReaper`) until its first subscriber attaches; when the last WebSocket subscriber disconnects, it enters the 10s grace window and cancels the timer if a client reconnects within grace (preserving terminals across renderer reloads). Explicit `DELETE` (`pty.remove` via `disposePanel`/`disposeSpace`) bypasses grace for immediate `teardown`, and service finalization tears down remaining PTYs with `SIGKILL`.
- **Desktop window & quit lifecycle**: Closing a window triggers macOS hide-on-close while keeping the sidecar running; quitting triggers `quit-guard.ts` confirmation (`shouldConfirmQuit` true during `onboarding` or `ready`/`starting`/`restarting` sidecar) followed by bounded 1500ms `stopSidecarThenQuit` cleanup (`terminalReason: "quit"`).

## SidecarSupervisor State Machine

`SidecarSupervisor` (`src/main/sidecar-supervisor.ts`) serializes all lifecycle mutations (`start`, `restart`, `stop`) onto a single `operationQueue` chain:

- **States**: `"stopped" | "starting" | "ready" | "lost" | "restarting" | "failed"`.
- **Terminal reasons**: `"user" | "update" | "quit"`. Any exit when `terminalReason` is set transitions to `"stopped"` and suppresses auto-restart.
- **Restart & Backoff**: Unexpected failure enters `"lost"` (`attempt += 1`). Default `maxAttempts = 3` and `backoffMs = [1000, 2000, 5000]`. Because the failure counter increments before checking `attempt >= maxAttempts`, automatic retries run for attempts 1 and 2 (scheduling 1000ms and 2000ms timers) and enter `"failed"` on attempt 3. Sustained `"ready"` operation for `stableWindowMs = 60000` resets `attempt = 0`. Manual `restart("user")` resets `attempt = 0`, clears `terminalReason`, and increments `generation` cleanly on recovery.
- **Sidecar Generation**: Each `ready` spawn records `generation`; renderer tracks generation changes via `ServerConnection` / `WorkbenchRuntime` without blindly reattaching stale PTYs from a dead process.

## Interfaces and Contracts

### IPC Allowlist & Preload Bridge

`src/main/ipc-channels.ts` defines the strict allowlist verified by `ipc.test.ts` (36 `ipcMain.handle` channels in `IPC_HANDLE_CHANNELS` + `open-link`, `show-notification`, `relaunch`, `loading-window-complete` listeners, and 4 main->renderer `IPC_EVENT_CHANNELS`: `init-step`, `sqlite-migration-progress`, `menu-command`, `deep-link`; `sidecar-state`, `notification-click`, and `zoom-factor-changed` are pushed via `webContents.send`). Every renderer capability exposed via `preload/index.ts` routes exclusively through named channels without exposing `ipcRenderer` or Node globals.

### DSH Origin Proxy Contract

Packaged Desktop renders on `oc://renderer`, where Chromium rejects WebSocket connections needed by DSH's `remote.mux` realtime channel. `windows.ts` and `dsh-proxy.ts` therefore bridge DSH through two proxies sharing `setDshProxyTarget(sidecarUrl)`:
- `dshProxy` handles `/dsh/*` requests over `oc://` via Node/undici `fetch(..., { redirect: "manual" })` to preserve `303 + Set-Cookie` auth exchange responses (unlike Electron `net.fetch`) and stores cookies in Main memory, stripping `Set-Cookie` before returning to the renderer.
- `dshHttpProxy` listens on OS-assigned `http://127.0.0.1:<port>` (`getDshHttpProxyOrigin()`) with HTTP + WebSocket upgrade forwarding so the Workbench `DshSurface` iframe runs under a standard `http:` origin with working same-origin cookies and WebSockets.

## Data and State Model

| Store / Artifact | Location | Owner & Contract |
| --- | --- | --- |
| Electron `userData` | OS AppData / `ai.ellamaka.desktop[.channel]` | Electron Main (`user-data.ts`); decoupled from `WOPAL_HOME` |
| Electron stores | `electron-store` in `userData` (`default.dat`, `opencode.global.dat`, `ellamaka.settings`, `ellamaka.recent.dat`) | Renderer `Persist` + Main (`migrate.ts`, `quit-guard.ts`, `apps.ts`) |
| Embedded build identity | Packaged resources (`release-info.ts`) | Used by `getReleaseInfo()` and updater policy (`updater-policy.ts`, `updater.ts`) |
| Desktop logs | `$WOPAL_HOME/logs` (`logging.ts`) / Chromium netlog (`startup-netlog.ts`) | Main logger + bounded sidecar relay; exportable via `exportDebugLogs` |

## Security Boundaries

1. **Process & Credential Isolation**: Server auth passwords exist only in Main memory, the per-spawn `createSidecarEnv` passed to the utility process, and Main's IPC `getWindowConfig` handoff to the trusted renderer — cleared from `process.env` immediately after `Server.listen` so neither Main children nor user terminal PTYs inherit them.
2. **Renderer Isolation**: Sandbox/contextIsolation enabled (`preload/index.ts` exposes fixed APIs only); permissions restricted to `clipboard-sanitized-write` and `notifications`.
3. **DSH Cookie Containment**: `dshProxy` / `dshHttpProxy` hold DSH session cookies solely in Main process memory and strip `Set-Cookie` from renderer-facing HTTP responses.
4. **Desktop Identity & Brand Separation**: Channel product names (`Ellamaka`, `Ellamaka Beta`, `Ellamaka Main`) and App IDs live in `user-data.ts`, `index.ts`, and `electron-builder.config.ts`; shared brand constants live in [Brand Identity](./DESIGN.md#brand-and-release-packages) and channel release contracts in [Distribution](./DESIGN-distribution.md). Electron `getReleaseInfo().validateEmbeddedIdentity` is exported in `release-info.ts` and exercised in unit tests (`release-info.test.ts`), and is not invoked during Main startup.

## Onboarding Startup Behavior

On Desktop launch, `isOnboardingPath` / `StartupGate` inside `@wopal/ellamaka-app` governs whether `/onboarding` renders; Desktop Main remains Home-independent for `userData` while feeding resolved `host.home` into `sidecar.ts`. `setupCompleted()` determines `setupReady` inside `sidecar.ts` to gate automatic `ensureDshMounted()` during startup without delaying Server `ready`.

## Verification Contract

`packages/ellamaka-desktop` enforces automated unit/integration contracts under `bun test` (`shell-env`, `sidecar-supervisor`, `sidecar-env`, `sidecar-credentials`, `sidecar-core-preparation`, `dsh-proxy`, `quit-guard`, `migration-check`, `onboarding-gate`, `user-data`, `ipc`, `updater-policy`, `release-info`, `windows`, `home-preload-integration`) without requiring live network or packaged DMG installers in CI. Manual desktop UI flows (macOS keychain, real auto-updater R2 downloads, Finder cold launches) are verified separately during release acceptance.

## Business Rules and Failure Boundaries

1. `WOPAL_HOME` must resolve once at Desktop bootstrap (`resolveDesktopHostEnvironment`) and bind via `bindDesktopProductRoot` before spawning the sidecar or registering IPC handlers; `shellEnv` filters can never override `WOPAL_HOME`.
2. Sidecar `ready` signaling must never wait on DSH initialization; DSH failures degrade DSH status (`disabled`/`degraded`) without triggering sidecar restarts.
3. Terminal stop reasons (`"user"`, `"update"`, `"quit"`) cancel pending retry timers and guarantee a `"stopped"` end state with bounded shutdown timeout on app quit.
4. All IPC channel additions require matching updates to `ipc-channels.ts`, `preload/index.ts`, `preload/types.ts`, and `ipc.test.ts` allowlist assertions.
5. Cross-channel isolation (`main` / `beta` / `stable`) keeps `userData` directories, single-instance locks, and update channels mutually non-overlapping.
