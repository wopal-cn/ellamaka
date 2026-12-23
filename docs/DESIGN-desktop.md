# ellamaka-desktop Design

> **Status**: Active
> **Updated**: 2026-12-23
> **Parent**: `./DESIGN.md`
> **Parent Architecture**: `../../../docs/products/wopal-space/DESIGN.md`
> **Parent Product**: `../../../docs/products/wopal-space/PRD.md`
> **Scope**: Electron Desktop 主进程、宿主环境初始化、SidecarSupervisor、IPC 白名单、DSH 代理与桌面生命周期。

## Overview and Scope

`packages/ellamaka-desktop` 提供 Ellamaka 的 Electron 桌面应用。它管理启动、单个受监督的 Server sidecar（`utilityProcess`）、隔离的 preload IPC、操作系统窗口/托盘/菜单、自动更新与 DSH 代理。Desktop 只负责桌面宿主及 sidecar 生命周期；Onboarding 和 Workbench 直接复用 `@wopal/ellamaka-app`。

## Package Positioning and Version Baseline

Desktop 是独立版本线的 Electron 应用，与 CLI 共享 App、UI、Core、WopalSpace 与 Release 包。渠道身份（`stable`、`beta`、`main`）由 `electron-builder.config.ts`、`src/main/user-data.ts` 管理，App ID 位于 `ai.ellamaka.desktop.*` 命名空间。`electron.vite.config.ts` 将 `@lydell/node-pty` 保持为 external（不按构建宿主机 `process.arch` 收窄），并在 `package.json` 的 `dependencies` 中打包其 wrapper，确保跨架构打包产物在目标平台按运行时架构加载对应预编译二进制。打包后的 Renderer 资源通过 `em://renderer` 加载；从 CLI 或 Finder/Dock 启动时使用同一套 `WOPAL_HOME` 解析规则。

## System Architecture

```text
Electron Main Process (index.ts)
 ├── Host Environment (shell-env.ts + onboarding-gate.ts) -> WOPAL_HOME + 过滤后的环境变量
 ├── SidecarSupervisor (sidecar-supervisor.ts + server.ts) -> utilityProcess (sidecar.ts)
 ├── Windows & Protocol (windows.ts + dsh-proxy.ts)        -> em://renderer + 127.0.0.1 HTTP/WS 代理
 └── Preload & IPC (preload/index.ts + ipc.ts)             -> 白名单通道
```

### Electron Main Process

主进程（`src/main/index.ts`）获取单实例锁，配置渠道 App ID 与 OS userData（`resolveUserDataPath`，按 App ID 隔离，不受 `WOPAL_HOME` 重定向）。设置 Chromium 启动参数、可选 netlog（`startOptionalNetLog` 失败不阻断启动）与 GPU 兼容措施（`gpu-detect.ts`），初始化 electron-log 与 Sentry。注册 `em://` 协议后执行一次性 `oc://renderer` → `em://renderer` `localStorage` 迁移（`migrateRendererOriginStorage`，仅打包版首启执行、只补缺失键、完成后立即卸载 `oc://` 且失败不阻断启动）与 IPC，再创建加载窗口、监督 sidecar 并通过 `window-show-guard.ts` 显示主窗口。macOS 窗口使用 `titleBarStyle: "hidden"`、`trafficLightPosition: { x: 12, y: 14 }`，Renderer 标题栏拖动区为 28px。

### Desktop Host Environment

Finder/Dock 启动通常缺少登录 Shell 环境变量。Desktop 在启动 sidecar 或注册 IPC 状态前调用 `resolveDesktopHostEnvironment`（`src/main/shell-env.ts`）一次，确定 Home 与环境：

1. POSIX 按候选 Shell（`account-shell`、`/bin/zsh`、`/bin/bash`、`/bin/sh`）以 `-ilc` 执行有边界的探测，通过帧标记解析输出；每次超时为 5000ms（`DEFAULT_TIMEOUT_MS`），输出上限 4 MiB（`MAX_PROBE_OUTPUT_BYTES`）。完成或超时后清理独立进程组；全部失败则使用继承环境并记录 `desktop.shell_env.degraded`。
2. Home 按 `inherited.WOPAL_HOME -> shell.WOPAL_HOME -> ~/.wopal` 决定，`bindDesktopProductRoot(home)` 经 `bindWopalHome(home)` 立即绑定 Core 的 `Global.Path`，并派生 DSH Home 与日志路径（`resolveDesktopProductPaths`）。
3. 直读 `<home>/config/settings.jsonc` 中的 `wopal.execution.shellEnv`，按 `inherit`、`allowlist` 或 `denylist` 筛选（支持末尾 `*` 前缀匹配）。剔除 `PWD`、`OLDPWD`、`SHLVL` 及探测标记，禁止探测结果覆盖已确定的 `WOPAL_HOME`。
4. 整份解析环境只存在内存中，不落盘。`createSidecarEnv` 捕获用户实验性 `OPENCODE_*` 开关，移除普通 `OPENCODE_*` 泄漏、`DEBUG` 和 Linux `LD_PRELOAD`，向子进程注入 `ELLAMAKA_SERVER_USERNAME: "ellamaka"`、随机运行期密码 `ELLAMAKA_SERVER_PASSWORD`、`OPENCODE_CLIENT: "ellamaka-desktop"`、`ELLAMAKA_DESKTOP_VERSION`、`OPENCODE_DISABLE_EMBEDDED_WEB_UI: "true"`、`OPENCODE_EXPERIMENTAL_ICON_DISCOVERY: "true"`、`OPENCODE_EXPERIMENTAL_FILEWATCHER: "true"`、`WOPAL_HOME`、`DSH_HOME`、`ELLAMAKA_DSH_PNPM_DIR`（打包态指向 `<resources>/pnpm`）与捕获的实验性开关。主进程 `process.env` 不写入 Server 密码。

### Preload & Renderer

`preload/index.ts` 经 `contextBridge.exposeInMainWorld` 暴露有限的 `window.api`（`nodeIntegration: false`、`contextIsolation: true`）。`src/renderer/index.tsx` 挂载共享 `AppInterface`，提供 Electron Platform 适配（文件选择、存储、链接、`dshProxyOrigin`、`saveRecentModel`、sidecar 状态订阅），处理 `sqlite-migration-progress`，将 `menu-command`、`deep-link` 转换为导航与动作。打包版从 `em://renderer` 加载，开发版从 electron-vite 的 `http://localhost:5173` 加载。

### Ellamaka Sidecar & DSH Mounting

`server.ts` 通过 Electron `utilityProcess.fork` 启动 `sidecar.ts`，参数为 `--experimental-strip-types --expose-internals --no-warnings`。stdout/stderr 转发有界（`createSidecarOutputForwarder` 每 10 秒 20 条，丢弃时给摘要）。

- 当 `needsJsonMigration()` 检测到 `$WOPAL_HOME/ellamaka/data/storage/` 下非空旧存储目录时，执行 `JsonMigration`，通过 `sqlite` 进度消息刷新 Main 的 60 秒启动停滞计时器（`SIDECAR_START_STALL_TIMEOUT`）。
- 在 `listenThenClearCredentials()` 中调用 `Server.listen`（`cors: ["em://renderer"]`）；ServerAuth 捕获 Basic 凭据，随后从环境删除凭据，用户 PTY 子进程不得继承。
- 在当前 utilityProcess 内安装 `DshMountController`。`parentPort.postMessage({ type: "ready" })` 发布后，若 `setupReady`（`locked && completed`）成立则在后台异步执行 `ensureDshMounted()`（记录失败日志而不触发 sidecar 退出）；Server `ready` 与主窗口启动不等待 DSH 准备或迁移。DSH 复用 Electron `44.11.6` 内置 Node `24.22.3` 与 `<resources>/pnpm` 打包的 `pnpm@11.28.5`。
- 遇到无版本 DSH Home 需接管时，经 IPC 发出 `dshLegacyAdoptionRequired`，主窗口存在后 Main 请求用户确认（`confirmDshLegacyAdoption`），再转交 `adoptLegacyDshHome`。

## State Ownership & PTY Lifecycle

- Desktop Main 拥有 OS 单实例与应用生命周期、SidecarSupervisor 状态和 `generation`、窗口尺寸、更新器状态、DSH 代理及 Electron 存储（`ellamaka.settings`、`default.dat`、`opencode.global.dat`）。
- Server 拥有 Space、会话、消息和 PTY 进程；Renderer 拥有布局与 PTY 重连提示，详见 [Workbench](./DESIGN-app.md#shell-architecture-and-routing)。
- 后端 PTY 的进程、重连宽限、显式删除与服务释放由 [Native Runtime](./DESIGN-runtime.md#pty-lifecycle) 定义；Desktop 负责 sidecar 生命周期和失效引用清理。
- macOS 关闭窗口时隐藏应用窗口而保留 sidecar。退出由 `quit-guard.ts` 判断是否需要确认（onboarding 或 sidecar 为 `ready`/`starting`/`restarting`），经 `stopSidecarThenQuit` 有界清理（1500ms，`terminalReason: "quit"`）。

## SidecarSupervisor State Machine

`src/main/sidecar-supervisor.ts` 将 `start`、`restart`、`stop` 串行化到 `operationQueue`：

- 状态：`"stopped" | "starting" | "ready" | "lost" | "restarting" | "failed"`。
- 终止原因：`"user" | "update" | "quit"`。设定原因后退出进入 `stopped`，不再触发自动重启。
- 意外失败进入 `lost`，`attempt += 1`。默认 `maxAttempts = 3`，`backoffMs = [1000, 2000, 5000]`；先累加再检查 `attempt >= maxAttempts`，因此第 1、2 次失败分别等待 1000ms、2000ms 后重试，第 3 次失败进入 `failed`。连续 ready 60 秒（`stableWindowMs`）重置 attempt；用户主动 `restart("user")` 清除终止原因和失败次数，成功后递增 generation。

## Sidecar Generation and PTY Recovery

每次新的 sidecar 成功就绪都会递增 `generation`。Renderer 通过 `SidecarRuntimeState` 与 ServerConnection 区分真实 Server 连接身份；固定选择键 `sidecar` 本身不代表连接代次。Workbench 在首次连接就绪时仅建立基线，不触发清理；当已知 Server 身份变为另一个非空身份时，`workbench-sidecar-cleanup.tsx` 调用 `WorkbenchActions.clearAllPtyForServerChange()`：

1. 遍历所有 Space 及 General 的面板，先将 TUI 视图切回 Chat，关闭 Split Terminal。
2. 清除 `tuiPtyId`、`termPtyId`、`splitPtyId`，再清理 PTY 管理器内存引用。
3. 显示一次性诊断提示，要求用户按需重新打开 TUI/Terminal。

| Scenario | Generation / Identity | PTY Behavior |
| --- | --- | --- |
| Sidecar 崩溃后重启 | 新就绪代次 | 清理失效的 PTY 引用及视图状态 |
| SSE 普通断线重连 | 不变 | 保留 PTY 引用，连接恢复时复用可用进程 |
| Renderer 刷新 | 不变 | 在 10 秒宽限内重新订阅可复用原 PTY |

Server 身份清理只处理失效的 PTY 与视图状态，不删除会话或草稿，不自动创建新的 PTY 假装恢复；用户按正常交互重新打开终端。

## Interfaces and Contracts

### IPC Allowlist & Preload Bridge

`src/main/ipc-channels.ts` 定义 IPC 白名单，由 `ipc.test.ts` 验证（`IPC_HANDLE_CHANNELS` 包含 36 个请求通道，`IPC_EVENT_CHANNELS` 包含 `loading-window-complete`、`open-link`、`show-notification`、`relaunch` 四个 Renderer → Main 监听通道；Main → Renderer 事件另经 preload 订阅，包括 `init-step`、`sqlite-migration-progress`、`menu-command`、`deep-link`）。`sidecar-state`、`notification-click`、`zoom-factor-changed` 经 `webContents.send` 推送。Renderer 只能经 preload 的具名接口调用，不能接触 ipcRenderer 或 Node 全局对象。

### DSH Origin Proxy Contract

打包版 `em://renderer` 无法直接满足 DSH `remote.mux` 的 WebSocket 要求。`windows.ts` 与 `dsh-proxy.ts` 提供共用 `setDshProxyTarget(sidecarUrl)` 的两个代理：

- `dshProxy` 通过 Node/undici `fetch(..., { redirect: "manual" })` 转发 `em://` 上的 `/dsh/*` 请求，保留 303 与 Set-Cookie 认证交换，在 Main 内存中维护 cookie，向 Renderer 返回前移除 Set-Cookie。
- `dshHttpProxy` 在 OS 分配的 `127.0.0.1:0` 监听 HTTP 与 WebSocket upgrade，由 `getDshHttpProxyOrigin()` 提供入口；Workbench iframe 使用标准 HTTP origin 维持同源 cookie 与 WS。主窗口经 `session.webRequest.onBeforeSendHeaders` 为发往该代理的 `http://`/`ws://` `/dsh/*` 请求附加进程级随机头 `x-ellamaka-dsh-proxy`，代理验证通过后剥离该头与跨站标记 `sec-fetch-site` 再转发至 sidecar（既允许 `em://renderer` iframe 跨协议导航通过 DSH `0.3.0-rc.1` 的 `webserver/authorize` 信任围栏，又拒绝外部浏览器直连）。

## Data and State Model

| Store / Artifact | Location | Owner & Contract |
| --- | --- | --- |
| Electron userData | OS AppData / `ai.ellamaka.desktop[.channel]` | Main 按渠道隔离，不随 WOPAL_HOME 变化 |
| Electron 存储 | userData 中的 `default.dat`、`opencode.global.dat`、`ellamaka.settings`、`ellamaka.recent.dat` | Renderer Persist 与 Main（migrate、quit-guard、apps） |
| 嵌入构建身份 | 打包资源（`release-info.ts`） | `getReleaseInfo()` 与 updater 策略 |
| Desktop 日志 | `$WOPAL_HOME/logs` / 可选 Chromium netlog | Main logger 与有界 sidecar 转发；可经 `exportDebugLogs` 导出 |

## Security Boundaries

- Sidecar 凭据仅存在 Main 内存、每次 spawn 的子进程环境及可信 Renderer 的 `getWindowConfig` IPC 交接中；Server.listen 后立即从子进程环境移除，不能被用户终端继承，也不得写入 Renderer 持久存储或日志。
- Renderer 启用 sandbox/contextIsolation，权限限于 `clipboard-sanitized-write` 与 `notifications`；preload 不开放任意 Node 能力。
- DSH 代理将会话 cookie 保存在 Main 内存中，不向 Renderer HTTP 响应透传 Set-Cookie。
- 各渠道品牌与 App ID 由 `user-data.ts`、`index.ts`、`electron-builder.config.ts` 定义；参见 [品牌](./DESIGN.md#brand-and-release-packages) 与 [分发](./DESIGN-distribution.md)。`validateEmbeddedIdentity` 在 `release-info.ts` 导出并有单测，Main 启动并未调用。

## Onboarding Startup Behavior

共享 App 的 `isOnboardingPath`/`StartupGate` 决定是否展示 /onboarding。Desktop Main 的 userData 独立于 Home，sidecar 消费已解析的 `host.home`；sidecar 的 `setupCompleted()` 决定自动 DSH 挂载是否可进行，不延迟 Server ready。

## Verification Contract

Desktop 单元/集成测试覆盖 shell-env、sidecar-supervisor、sidecar-env、sidecar-credentials、sidecar-core-preparation、dsh-proxy、quit-guard、migration-check、onboarding-gate、user-data、ipc、updater-policy、release-info、windows、home-preload-integration。CI 无需真实网络或 DMG；原生 GUI、Keychain、R2 更新下载及 Finder 冷启动仍需对应发布验收验证。

## Business Rules and Failure Boundaries

- Desktop 初始化必须先确定并绑定唯一 `WOPAL_HOME`，再注册 IPC 或启动 sidecar；shellEnv 策略不能覆盖此值。
- Sidecar ready 不等待 DSH；DSH 故障仅影响对应 DSH 能力状态，不触发 sidecar 重启。
- 显式终止原因取消待执行重试并使状态最终到达 `stopped`，退出清理有时间界限。
- IPC 通道变更必须同步 ipc-channels、preload 接口与白名单验证。
- main、beta、stable 的 userData、单实例锁、更新通道互相隔离。
