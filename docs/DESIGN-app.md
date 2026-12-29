# Ellamaka — Official App

> **Status**: Active
> **Updated**: 2026-12-29
> **Parent**: `./DESIGN.md`
> **Parent Architecture**: `../../../docs/products/wopal-space/DESIGN.md`
> **Parent Product**: `../../../docs/products/wopal-space/PRD.md`
> **Scope**: 共享 Browser/Desktop 前端、Onboarding、Workbench、会话投影、布局与私有 App BFF。

## Overview and Scope

Ellamaka Workbench 是用户管理多个 Space 和会话的唯一正式桌面工作界面（[清理与统一入口决策](./proposals/implemented/simplification/2026-12-14-legacy-gui-cleanup.md)）。浏览器（`ellamaka web`/`serve`）与 Electron Desktop（`em://renderer`）共享 `@wopal/ellamaka-app` 的 Solid 前端。用户可以打开持久化的 Space 标签、在每个 Space 中并排使用最多三个面板、切换 TUI/Chat/Context 视图、打开分屏终端，通过右侧 Inspector 查看文件，并切换至独立的 DSH 界面。

初始化归 [Onboarding](#onboarding)，Sidecar 监督与 DSH 代理归 [Desktop](./DESIGN-desktop.md)，DSH Web 启用与宿主归 [DSH Web](./DESIGN-dsh.md#web-profile)，网关模型目录契约归 [Native Runtime](./DESIGN-runtime.md#interfaces-and-contracts)。

Ellamaka 在 `@wopal/ellamaka-app` 的 /onboarding 路由提供统一初始化向导，由挂载于 Ellamaka Server 的 `@wopal/wopalspace/setup`（宿主适配为 `@opencode/SetupHost`）提供业务能力。serve、web 与 Electron Desktop sidecar 共享服务端 Setup 实时事实及恢复文件 `$WOPAL_HOME/.setup/ellamaka.json`。

原生 CLI（ellamaka TUI、ellamaka run）不读取 Setup 状态（`packages/opencode/src/index.ts` 中 SERVER_COMMANDS 为 serve/web）：TUI 直接按需准备 Tools profile；ellamaka run 始终禁用 DSH。传输契约见 [SDK](./DESIGN-ellamaka-sdk.md)，领域实现见 [WopalSpace](./DESIGN-wopalspace.md#setup-lifecycle)，Desktop 协作见 [Desktop](./DESIGN-desktop.md)。

## Onboarding

GUI Onboarding 归 `packages/ellamaka-app/src/pages/onboarding/`，复用 `@wopal/ui` 基础组件及 AppInterface 路由。Browser 与 Desktop 使用同一个向导，而非维护两套初始化界面。

向导通过 Setup API 读取和绑定 Home；应用根组件在向导中不查询全局配置或启动目录实例。

### Application Startup Gate

Renderer 启动时，`StartupGate`（`packages/ellamaka-app/src/startup-gate.tsx`）调用 `sdk.client.wopalSpace.setup.inspect()`，读取由服务端事实计算的 locked 与 completed：

- Setup 未锁定 Home 或未完成时，引导用户进入 `/onboarding`；Workbench 在两个条件都满足后才挂载。
- 离开 `/onboarding` 时重新检查 Setup。检查失败时显示重试按钮，不绕过门禁，也不擅自选择未锁定的默认 Home。
- 根路径、Desktop 的 `/startup` 和未匹配的 GUI 路径只负责跳转。门禁用替换历史记录的客户端导航进入向导或 Workbench；跳转前不挂载业务界面、不启动目录实例、不创建会话。

### Initialization Flow

`ONBOARDING_STEPS`（`packages/ellamaka-app/src/pages/onboarding/step-controller.ts`）将向导分为四阶段、七个顺序步骤：

| Phase | Step ID | Setup Goal / Action | Notes |
| --- | --- | --- | --- |
| 1. 工作根 | system-check | foundation | 确认并绑定 WOPAL_HOME |
| 2. 前置条件 | github-auth | github | 可跳过；clone 模式跳过，fork 检查 gh 认证/token |
| 2. 前置条件 | ontology-setup | ontology | fork/clone 安装本体并初始化 Home 设置与能力根 |
| 3. Space 与运行时 | create-space | space | 创建初始 Space；已有验证通过的 Space 时可跳过 |
| 3. Space 与运行时 | runtime-preparation | prepareRuntime() | 调用 POST /global/runtime/prepare，先于 ai-provider/done |
| 3. Space 与运行时 | ai-provider | provider | 可选 Provider/API key 认证 |
| 4. 启动 | done | setup.complete | 重新验证计划 fingerprint、记录 completed:true、打开 /workbench |

服务端的 Home 绑定、认证来源、计划执行与恢复见 [Setup Lifecycle](./DESIGN-wopalspace.md#setup-lifecycle)。

### Core Preparation Timing

1. 先完成首个 Space，再进行 runtime-preparation。闭包下载耗时或准备降级不会阻止 create-space。
2. OnboardingRoot 在 runtime-preparation 交互调用 `sdk.global.runtime.prepare()` 并展示进度，不将首次闭包准备隐藏在 Workbench 启动中。
3. POST /global/runtime/prepare 由 CorePreparation 单任务控制器执行，已经 READY 时立即返回。非 Onboarding 的直接/无头启动也使用该控制器（[DSH Base](./DESIGN-dsh.md#core-readiness-and-preparation)）。
4. Setup 的 completed:true 可在 DSH degraded/disabled 时开放 Workbench，原生能力仍可使用。

### Authentication

Onboarding 和 Workbench 共用 Server 认证，凭据与 Setup 恢复记录的边界见 [Setup Transport and Recovery](./DESIGN-wopalspace.md#setup-transport-and-recovery)。

## Shell Architecture and Routing

`AppInterface`（`packages/ellamaka-app/src/app.tsx`）装配根 Provider（`ServerProvider`、`ServersProvider`、`ConnectionGate`、`ServerKey`、`QueryProvider`、`ServerSDKProvider`），经 `StartupGate` 控制路由：

- `/onboarding` 是初始化向导，`/workbench` 是工作台；已完成 Setup 的用户可直接打开 `/workbench`，无需经过根路径。只有 Workbench 挂载后才允许根组件读取全局配置。每个 Panel 通过 `WorkbenchPanelDirectoryProvider` 按自身规范化目录获取实例上下文。
- Browser 在启动路由前消费并清除 `auth_token`。Setup 完成时，根路径只把 `session` 查询参数交给 `/workbench` 的深链解析器；Setup 未完成则进入向导，不记录待处理深链。桌面入口由 Desktop 壳层启动，仍经过同一门禁。
- 客户端的默认回退只适用于已加载 App 的请求。开启 Server 密码时，公开 GUI 文档仍精确匹配 `GET /` 与 `GET /workbench`；向旧目录地址发起未认证的 HTTP 请求会收到 `401`。App 不接管 Server API、DSH 或静态资源的路由和错误处理。
- Browser/Desktop 经公共 `@wopal/ellamaka-sdk` 访问平台能力，经 `@/bff/gen` 访问官方 App 专用投影（例如 `workbench.dshUrl`）；BFF 契约归 App 私有。

## Panel Workspace, View Registry, and Layout

### Space Tabs and Panels

- 每个打开的 Space（包括永久 General，持久布局键为 `path: ""`、`id: "General"`）拥有独立的 `SpaceWorkbenchState`（`panels: WorkbenchPanel[]`、`activePanelID`），由 `view-store.tsx` / `workbench-store.ts` 管理。业务操作通过明确的 SpaceScope 区分 General 与注册空间，不能把空路径等同于任意操作的空间身份。
- 每个 Space 容纳 1–3 个横向 Panel，拖动宽度下限为 280px；双击分隔手柄恢复比例宽度。
- Panel 保存 `slotState: "empty" | "bound"`、`boundSessionId`、`viewMode: "tui" | "chat" | "context"`、`splitTerminal`、`splitHeight` 与三个 PTY 重连提示 ID。
- 每个 Panel 有独立的 `ErrorBoundary`（`workspace.tsx` 中的 `PanelErrorFallback`），单面板故障不会使其它 Panel 或 Space 崩溃。

### View Registry

`ViewRegistryProvider` 为每个 `WorkbenchShell` 创建独立注册表（`view-registry.tsx`），避免依赖模块导入顺序。TUI、Chat、Context 均声明 `requiresSession: true`：

- `tui` 连接当前 Panel 的 TUI PTY（`tui-attach.ts`）；空槽显示 `PanelLoader`，不启动无会话 TUI。
- `chat` 展示 `PanelChat` 的时间线与底部输入区；`context` 在绑定非草稿会话时显示 `SessionContextTab`。
- 通过面板标题栏的视图按钮切换（`panel-header-views.ts`）；`reconcileMountedViews` 保留已挂载视图，非活跃视图隐藏，关闭槽或更换会话时才释放。
- Terminal 经 WebSocket 连接（`terminal-websocket-url.ts`），`terminal-fit.ts` 提供 Canvas 尺寸与 1px 补偿，`terminal-ime-frame.ts` 稳定中文输入法预编辑帧；保留滚动位置。TUI 判定须同时满足 Ellamaka 标题与 alternate buffer（`terminal-tui-mode.ts`）。分屏底部的 Shell 终端归 `panel-split-terminal.ts`。

### Space Keep-Alive and DSH Surface

- `Workspace` 同时保留已打开 Space 的 DOM，通过 `space-mount.ts` 隐藏后台空间；切换标签不会重建 Chat、终端缓冲区或滚动状态。
- `DshSurface` 是独立于 Space 的同级界面（`dsh-surface.tsx`），通过 `dshSurfaceStyle` 控制 `display: "contents" | "none"`。当 `runtime.dshWebReady` 成立时请求 `sdk.bff.workbench.dshUrl()`；Desktop 打包版使用 `platform.dshProxyOrigin`，HTTP 开发/Web 使用同源入口。DSH 明确为 `disabled` 时清除选择；同源 iframe 返回 401 时，`createDsh401Healer` 对每次故障最多重新获取 URL 并重载一次。
- 右侧 Inspector（`inspector-panel.tsx`、`inspector-adapter.ts`）负责空间文件树、文件和 diff，持久化抽屉宽度等布局（默认 `INSPECTOR_DEFAULT_WIDTH = 480`），文件正文实时读取。

## Chat Timeline, Tool Blocks, and Navigation

Chat（`pages/session/workbench-chat-timeline.tsx`、`chat-transcript.ts`、`chat-transcript-incremental.ts`、`live-tail-migration.ts`、`chat-blocks.tsx`、`chat-tool-blocks.tsx`、`chat-render.utils.ts`）将服务端持久消息与流式消息映射为以下内容：

- **三层增量投影**：`createIncrementalTranscriptProjection` 将结构分组（零 `getParts` 读取，含乱序 `[assistant, user]` 合并）、每轮/每助手/每 Part 的 `createRoot` 细粒度响应节点（推理可见性与 `metaPartID` 布尔守卫 + 数组引用失效处理完整快照替换）与浅比较输出 `virtualRows`/`directRows` 分离；流式文本/推理增量不读取或重建未变更历史轮次，会话切换或卸载时释放全部派生 root。
- **受控实时尾部迁移与虚拟视口同步**：`createLiveTailMigration` 以单游标 `splitKey` 与单一 `partition` memo 维持 `virtual`（连续前缀）与 `direct`（连续后缀）的有序分区；同会话内 `splitKey` 因删除、撤销或重新分段而丢失时，仅保留原 `virtual` 中已存在的 key 在虚拟区，其余存活/改名/新增行继续受 `reconcile` 保护而不退回 `baseDirectRows`。仅在 `historyShift === false`、容器可见、无拖拽/选区/焦点/瞬态弹层且工具已完成时，将严格位于视口上方的连续前缀迁入 Virtua；进入 `idle` 或下一轮次不强行迁移受保护行，保护解除后自动回收，并在同步渲染前补偿锚点或底部位置。`LiveTranscriptTail` 通过 `<For each={keys()}>` 按稳定 row key 持有渲染 owner，移除前缀时未迁移的后缀行 DOM 与选区/焦点不重挂载。`patches/virtua@0.49.1.patch` 补充了 `ACTION_SYNC_SCROLL`、边界钳制下 `_flushedJump` 防死锁、初始 `scrollOffset` 读取与 `display: none` 恢复后的 viewport 重同步，并在 `[data-component="chat-timeline"]` 内对嵌套节点覆写 `content-visibility: visible`（配合移除 `transform: "translateZ(0)"`），防止视口无滚轮操作时持续空白。
- **展开状态与导航**：`useToolOpen` 仅将用户显式切换写入有界 `chatExpansionState`（200 条容量），避免挂载默认值批量淘汰手动状态。`PromptNavigator` 的轨道刻度仅依赖用户消息及其自身 Parts，关闭目录时不对历史助手消息执行 `getParts` 读取；目录项与悬停预览按需懒计算。
- 用户消息将文件、Agent、子任务附件与合成上下文注入分开；`ContextInjectionBlock` 在用户气泡外展示 `<system-reminder>`、`<rules-context>`、`<memory-context>` 等内容，`CompactionDivider` 表达压缩边界。
- `NarrativeBlock` 通过 `WorkbenchMarkdown` 增量呈现 Markdown、Mermaid 和 KaTeX；活跃轮次显示尾部活动状态。 `ReasoningBlock` 可折叠推理内容（`visibleReasoningText`）。
- `ContextToolBlock` 分别展示 `read`、`glob`、`grep`、`list` 与 DSH 只读 `str_replace_editor view`，不合并成无法追查的摘要。
- `ShellActivityBlock` 展示可折叠命令、复制入口、去 ANSI 的 stdout 与错误；`FileChangeBlock` 展示 `edit`、`write`、`apply_patch`、修改型 `str_replace_editor` 的相对路径、增删行、内联 diff 或指令拦截的 `not-modified` 状态。
- `SubagentActivityBlock` 展示 `task`/`wopal_task` 的 Agent 标识、任务描述与可折叠子会话 ID；展开触发 `onSyncChild`。`InteractionBlock`、`GenericToolBlock`、`TurnOutcome` 分别处理权限/提问摘要、未知工具的有界字段与轮次时长。
- `todowrite`/`todoread` 由 `HIDDEN_TOOLS` 从时间线过滤，仅在输入区上方的 `SessionTodoDock` 呈现。
- 左侧 `PromptRail` 的刻度供跳转和悬停预览，排除纯压缩/注入消息。独立 `PromptDirectoryTrigger` 打开 `PromptNavigationPopover` 搜索历史；存在 `historyMore` 时由 `loadAndReveal` 补载再定位。

## Popover Lifecycle and Focus Guards

- **目录 Provider 身份稳定性**：`WorkbenchActiveDirectoryProvider` 与 `WorkbenchPanelDirectoryProvider`（`workbench-directory-provider.tsx`）对目标 memo 应用语义等价比较（`scope`/`panelID`/`directory` key），同一目标的兄弟会话插入或无关投影更新不卸载/重挂载 `SDKProvider` 子树与子弹层；真实目录变化或会话失效仍按原契约重建/回退。
- **状态弹层原位更新**：`status-popover.tsx` 将状态对象与稳定的内容 `children` 解耦，并为 `config.get()` 增加取消保护；`status-popover-body.tsx` 使用受控 `<Tabs value={tab()} onChange={setTab}>`，服务器与插件列表原地读取响应式状态，健康/MCP/LSP/插件更新不关闭弹层、不重置页签、不丢失有效焦点。
- **统一焦点守卫**：`components/prompt-input/focus-guard.ts` 集中导出 `isElementVisibleForFocus`（含祖先 `display:none` 检查）、`hasActiveOverlay`、`hasExpandedSelection` 与 `shouldSkipRestoreFocus`（含编辑器外展开选区保护），覆盖 `@wopal/ui` 弹层表面与展开态弹层触发器，排除普通树/折叠节点与隐藏/关闭/inert 节点。`panel-prompt-focus.ts`、`panel.tsx`、`prompt-input.tsx` 与 `submit.ts`（通过 `canRestoreFocus` 检查当前归属）的激活重试、ready 回调、点击延迟聚焦（`schedulePanelClickFocus`）与输入恢复均复用该守卫，并在卸载、鼠标按下、作用域切换或守卫命中时取消/失效过期聚焦。

## Session Model and Reasoning Effort

会话的模型、各模型的推理档位和沙箱偏好由服务端会话设置统一保存。Chat 与 TUI 读取同一份设置（[Chat 选择](../packages/ellamaka-app/src/context/local.tsx)、[TUI 选择](../packages/opencode/src/cli/cmd/tui/context/local.tsx)）；草稿在首次创建会话前保留本地选择，创建时提交设置。已有 Chat 会话如果还有本地选择，使用 `fillMissing: true` 补齐服务端空项，成功后清除本地对应字段，不能覆盖已保存选择。

档位按模型键保存，切换模型不应清除另一模型的档位。实际发送使用本轮选中的模型与档位；`default` 对应省略显式推理档位。网关目录与模型能力由 [主设计](./DESIGN.md#interfaces-and-contracts) 规定；UI 的设置与目录是不同状态，不应把目录查询失败当作用户主动修改选择。

## Chat Sandbox and Follow-ups

- Dock 输入区仅在 `runtime.dshTools === "ready"` 且当前 Space 的 `wopal.pluginConfig["dsh-adapter"].sandbox.enabled === true` 时提供 `read-only`、`workspace-write`、`full-access` 选择（`sandbox-control.ts`）。已创建会话经 `session.update` 保存 `sandboxMode`，TUI 的沙箱设置写同一服务端字段；草稿才使用本地设置。显式切换可以清除已有会话提权状态，具体权限语义归 [工具容器](./DESIGN-dsh.md#tool-container)。
- 忙碌的普通会话可排队后续消息；队列在忙碌、正在发送、暂停、头部失败、子会话或 Composer 被阻断时不自动发送（`panel-chat-followup.ts`）。
- 用户点击立即发送时，若当前会话忙碌，先等待 `session.abort` 完成，再调用 `sendFollowupDraft`；整个过程中发送 mutation 保持 pending，避免队列重复发送。失败记录对应消息 ID、展示错误并保留队列项，成功后才移除该项（`panel-chat.tsx`）。
- 服务端消息接受与异步生成的边界见 [SDK](./DESIGN-ellamaka-sdk.md#session-settings--message-acceptance)，不能把传输异常直接当作用户消息未保存。

## Interfaces and Contracts

`generate:bff` 与 `check:bff` 从目标 checkout 运行 `ellamaka-devtools` 的私有 BFF 生成器；该入口消费引擎的合并契约文档，不向公开 SDK 生成私有操作。

| Surface | Key Contract / Behavior |
| --- | --- |
| Titlebar（`top-bar.tsx`） | 显示 Space/General/DSH 标签、未读及活动标识、固定/关闭确认、文件抽屉；固定标签不可关闭 |
| Official App BFF（`httpapi/groups/workbench.ts`） | 私有 `session-tree`、`creation-locations`、`session-provision`（`requestID` 幂等）、`dsh-url`、按 DSH 版本 + Home 代际去重（共享 `$WOPAL_HOME/state/dsh-release-notice.json`，兼容旧产品前缀记录）的 `GET /workbench/dsh-notice`、`POST /workbench/dsh-notice/dismiss` 及按需写出临时指南文件的 `POST /workbench/dsh-notice/guide-file`；错误为 `InvalidSpaceTarget`（400）、`WorkbenchSpaceNotFound`（404）、`WorkbenchRequestConflict` / `SessionDirectoryUnavailable`（409）、`WorkbenchSpaceQueryError`（503） |
| Sidebar（`sidebar.tsx`） | 可折叠、调整宽度 200–500px，折叠宽 44px；会话/文件导航、会话拖放、折叠时浮出抽屉 |
| Statusbar（`status-bar.tsx`） | 左侧 Space/Panel/Session/path 路径；中间 `StatusBarDiagnosticsCenter` 汇总错误、警告、重试与首次启动的 DSH 发行升级说明（应用内弹窗展示随产品内嵌的迁移指南 Markdown；仅在点击“复制给 Agent”时通过 `POST /workbench/dsh-notice/guide-file` 按需将指南写至 `Global.Path.tmp` 并复制指向该路径的简短提示词；已读状态统一持久化在 `$WOPAL_HOME/state/dsh-release-notice.json`，按 DSH 版本 + Home 代际去重，由 CLI、各渠道打包版与开发环境共享，关闭时调用 `POST /workbench/dsh-notice/dismiss`，不依赖外部 GitHub 链接，不提供人工迁移编排按钮；`showDefaultHint` 固定为 false；`dsh-tools-status` 仅展示降级原因，不提供仅轮询健康检查的伪重试按钮）；右侧 Server/状态弹层 |
| Runtime Monitor（`workbench-runtime.tsx`） | 综合 `/global/health`（`dsh.web`、`dsh.tools`、`dshReasonCode`、认证状态）与 SSE `sdk.eventStatus`，区分 `online`、`recovering`、`degraded`、`offline` 并更新诊断 |
| Singleton Tab Guard（`singleton-guard.tsx`） | 支持 Web Locks 时尝试获取 `ellamaka-workbench-instance`（`ifAvailable: true`），重复标签被阻止；浏览器不支持时允许进入 |

## State Management and Persistence

| Domain | Canonical Owner | Storage / Lifetime |
| --- | --- | --- |
| 布局与标签 | `view-store.tsx`、`workbench-store.ts` | `PersistedWorkbench`（`schemaVersion: 2`），经 `Persist.global` 保存（Desktop 使用 electron-store IPC），包含 dirty/flush 保护 |
| Server 会话投影 | `session-store.tsx` | 内存，SSE/HTTP 同步会话标题、状态、层级与草稿占位 |
| Space 注册信息 | `space-store.tsx` | 公共 SDK 查询，目录别名经 `reconcileSpacePath` 归并 |
| PTY 运行时注册表 | `pty-manager.tsx` | 内存按 Space/Panel/kind 存活跃 ID（`tui`、`term`、`split`）、`pendingEnsures`、`retiredScopes`/`retiredIds`；持久布局只存提示 ID |

关键协作规则：

- `allStoresReady` 以 `wb.ready() && !spaceStore.reconciling` 为条件，在水合结束前不执行跨 Store 清理和归并，避免默认空状态覆盖磁盘布局。
- `PtyManager.ensure()` 先查活跃缓存、再复用在途 `pendingEnsures`；有旧 ID 时调用 `sdk.client.pty.get`，查询抛错则进入创建流程。记录 PTY 的实际请求目录 `ptyDirectories`，GET/DELETE 使用相应目录而非 General 的空 Space 路径。别名归并后的旧结果不可恢复旧布局缓存。
- TUI 正常退出时清除 PTY 引用并切换面板视图；显式关闭 Panel 或 Space 通过 `disposePanel`/`disposeSpace` 释放后端 PTY，404 `PtyNotFoundError` 视为幂等成功。
- Server 身份变化的跨面板清理归 [Desktop](./DESIGN-desktop.md#sidecar-generation-and-pty-recovery)，而普通连接断开与刷新不等于用户主动删除资源。

## Key Interaction Flows

1. `/workbench?session=ID`、带会话 ID 的错误通知及命令面板的会话选择共用当前 Workbench 的定位流程。入口通过私有 session tree 查询会话归属；最后一次请求优先，链接参数变更或移除时撤销对应定位。`revealSession` 复用原有 Panel，或在目标工作区绑定空槽、增开 Panel（最多三个）；成功后显示实际归属的 Space 或 General，即使此前在 DSH。面板已满则询问是否替换指定 Panel。提交前取消、请求失效或目标绑定已改变时，保留原绑定和终端。提交时一起更新绑定、清除旧 PTY 引用并关闭分屏终端，然后回收原绑定的 PTY。回收期间的新定位按当前绑定处理，旧请求不会回滚替换、切回原目标或消费新链接。找不到会话、目录不可用或空间未登记时显示提示，不创建会话。没有会话 ID 的错误通知直接打开 Workbench。
2. 切换 Space 标签由 `openTab`/`setActive` 更新 `activeTabPath`，不卸载兄弟 Space 或重载 DSH iframe。
3. 关闭绑定面板时通过 `disposePanel` 解绑并清理 PTY；关闭 Space 标签经 `DialogCloseTab` 和 `actions.closeSpace` 释放该 Space 的全部 PTY（`disposeSpace`），再移除标签，固定标签不可关闭。
4. Server 事件通知会话删除或归档时，Workbench 解除相关绑定、释放 PTY，并展示状态通知。
5. 选择 DSH 时设置 `wb.dshSelected` 隐藏 Space、显示 DSH；返回 Space 时恢复原活跃标签和面板。

## Data and State Model

`Persist.global` 下的 `workbench.*` 保存布局及 UI 偏好：`schemaVersion: 2`、标签与 `pinned`、`activeTabPath`、各 Space 的 `panels[]`（`id`、`slotState`、`boundSessionId`、`viewMode`、`mode`、`directory`、`width`、分屏状态与 PTY 提示 ID），以及 `display` 的标题栏/状态栏/Space rail/文件查看器开关。辅助状态包括 `workbench.inspector`、`workbench.sidebarWidth`、`workbench.sidebarNav: "sessions" | "files"`。

会话与模型、消息、文件内容等 Server 事实通过服务端查询和事件获取；本地草稿与布局不构成第二份服务端持久记录。

App 的浏览器主链路通过包级 `test:e2e` 启动独立 Vite 和同轮 mock，浏览器不连接已有 Runtime。资源、证据和失败处理见 [验证设计](DESIGN-testing-verification.md#browser-run-isolation)。

## Business Rules and Failure Boundaries

- Panel 目录经 `sanitizeDirectory` 与 `reconcileSpacePath` 处理；旧 Space 别名和已退休 PTY ID 不得重新污染布局。 清理保护按 PTY ID 生效：只拦正在回收的终端，其他终端的退出与恢复照常处理。恢复探测结束后仍须匹配面板当前的 PTY ID，才能清除引用。迟到的创建结果与清理响应不覆盖新绑定的终端。PTY 删除失败沿用现有诊断处理，不恢复已解绑的引用。
- 连接失败与认证失败区分处理：SSE 停滞（`degraded`）和 DSH Tools 降级显示非阻塞诊断，`online | degraded` 可执行修改；完全离线（`offline`）时 Workbench 置 `inert` 并显示带 `role="alertdialog"`、`aria-modal="true"` 的阻塞重连界面，恢复后自动解除；401 打开 Server 恢复/重选对话框。
- 重复 Workbench 标签在支持 `navigator.locks` 的浏览器中按 origin 互斥，保护持久布局。

### Onboarding Failure Boundaries

Setup 门禁与重试见 [Application Startup Gate](#application-startup-gate)。Runtime preparation 降级时展示诊断，仍可完成 Setup 并使用原生 Workbench。
