# Ellamaka Runtime 领域模型精简与边界收敛（Workspace / Worktree / Project）

Status: proposed

- **Class**: simplification
- **Created**: 2026-12-18
- **Review**: PENDING
- **Verification**: PENDING

## Problem

Ellamaka 引擎从 OpenCode 继承了 `Workspace`、`Worktree` 与 `Project` 三个核心概念。随着 WopalSpace 独立演进，Ellamaka 已确立“底层 Runtime + 上层私有 `@wopal/wopalspace` + 官方 App BFF”的三层架构，但这三个历史概念仍完整残留在 `packages/opencode/` 中，不仅与 WopalSpace 空间侧概念正面撞车，还带来了高昂的维护负担、未受门控的破坏性 HTTP 暴露面以及严重的文档-代码漂移。

### 已核验的代码事实与现态漂移

1. **三概念的真实代码规模与分布**
   - **`Workspace`（实验性，会话级隔离与跨环境热迁移）**：核心位于 `packages/opencode/src/control-plane/`（共 1,423 行，其中 `workspace.ts` 占 1,077 行），内置仅有 `adapters/worktree.ts`（96 行）一个适配器；对外暴露 `groups/workspace.ts`（`/experimental/workspace/*` 共 7 个端点，141 行）与 `groups/sync.ts`（`/sync/start`、`/sync/replay`、`/sync/steal`、`/sync/history`，112 行）。TUI 侧有 `/warp` 与对话框入口（受 `OPENCODE_EXPERIMENTAL_WORKSPACES` 门控），App（Browser/Desktop）无任何创建或管理 UI。
   - **中间件全链路渗透**：`packages/opencode/src/server/routes/instance/httpapi/middleware/workspace-routing.ts`（250 行）挂载在几乎所有 Instance HTTP API 分组上，每个实例请求均解析 `?workspace=` 参数、查询 `Session.get(sessionID)`、并携带远程代理（`proxyRemote`）与同步围栏（`Fence.wait`）逻辑；`WorkspaceRoutingQueryFields`（`directory` + `workspace`）被摊平进所有实例端点的查询 Schema。
   - **`SyncEvent` 的双面耦合**：`packages/opencode/src/sync/index.ts` 中，`SyncEvent.run()` 负责执行本地 `projector(tx, ...)` 写入业务表并向 `Bus` / `GlobalBus` 发布事件，属于本地会话状态机的承重核心；而 `EventSequenceTable` / `EventTable` 持久化写入仅在 `experimentalWorkspaces` 开启时触发，`/sync/*` 路由及 `replay` / `replayAll` / `claim` 仅服务于远程 Workspace 同步。
   - **`Worktree`（实验性，引擎内建 Git 工作树）**：位于 `packages/opencode/src/worktree/index.ts`（620 行），在 `~/.wopal/ellamaka/data/worktree/<projectID>/<随机名>/` 下创建 `opencode/<随机名>` 分支并执行 `project.commands.start`；删除时直接执行 `git worktree remove --force` 与 `git branch -D`，无工作区洁净度核验、无用户确认、无集成状态校验。对外挂载于 `groups/experimental.ts` 的 4 个端点（`GET/POST/DELETE /experimental/worktree` 与 `POST /experimental/worktree/reset`）。
   - **`Project`（稳定，运行时目录与仓库锚点）**：核心位于 `packages/opencode/src/project/`（1,301 行，其中 `project.ts` 510 行、`vcs.ts` 432 行、`instance-store.ts` 202 行、`instance-context.ts` 24 行），通过 `ProjectV2.resolve` 识别 Git 仓库（`git-remote` 哈希优先 → `.git/opencode` 缓存 → git root；非 Git 目录归 `global` 且 `worktree = "/"`）。它承担三项真实运行时职责：会话归属（`session.project_id NOT NULL`）、文件权限边界（`containsPath` 判定 `ctx.directory` 与 `ctx.worktree`）与实例缓存键（`InstanceStore`）。同时，它携带了三类历史业务包袱：`sandboxes[]`（追踪引擎内建 worktree 目录）、`commands.start`（内建 worktree 启动脚本）和 `icon_*` / `discover()`（favicon 自动扫描）。
   - **高昂的测试维护负担**：与三概念直接相关的测试代码达 5,491 行，其中仅 `workspace*` 与 `worktree*` 相关测试就超过 3,900 行（包括 `workspace.test.ts` 1,679 行、`httpapi-workspace-routing.test.ts` 547 行、`httpapi-workspace.test.ts` 498 行、`worktree.test.ts` 361 行、`worktree-endpoint-repro.test.ts` 311 行等）。

2. **安全缺口、零使用与上游分叉**
   - **路由无 Flag 门控**：`OPENCODE_EXPERIMENTAL_WORKSPACES` 仅门控 `Workspace.startSync`、`SyncEvent` 事件表写入、部分会话列表分支及 TUI 入口；`/experimental/workspace/*`、`/experimental/worktree/*` 与 `/sync/*` 路由组均无任何 Flag 门控，默认关闭实验开关时仍可直接通过 HTTP 创建、重置或 `--force` 强删 Git 工作树与分支。
   - **生产环境零使用**：用户本机三个 Ellamaka 数据库（`ellamaka.db`、`ellamaka-main.db`、`ellamaka-local.db`）的 `workspace` 表均为 0 行、`session.workspace_id` 非空为 0 条；`~/.wopal/ellamaka/data/worktree/` 仅存 4 个空目录。
   - **上游已彻底分叉**：上游参考仓库（`labs/ref-repos/opencode/`）已将 Workspace 重构为全新的云端环境驱动模型并将 Worktree 提升为 `/api/worktree` 一等公民；Ellamaka 已停止跟踪上游演进（`upstream/main` 停在 2026-01-24），继续背负旧版实验代码没有任何上游复用价值。

3. **与 WopalSpace 空间侧的领域冲突与 App 残留耦合**
   - **概念三向撞车**：WopalSpace 的 `Space`（Agent 长期居所）与引擎 `Workspace`（会话临时迁移沙箱）重名；`SpaceProject`（`packages/wopalspace/src/space/projects.ts` 扫描 `projects/` 下的受管项目，承载 Flow Graph / Plan / Issue / `AGENTS.md`）与引擎 `Project`（自动向上探测 `.git` 的目录锚点）各算各的；空间侧 `.worktrees/<项目>-<分支>`（由 `git-worktrees` 技能与 `dev-flow` 治理，禁 `--force`、保留语义分支名）与引擎 `Worktree`（放 `~/.wopal/ellamaka/data/worktree/`、`opencode/*` 随机分支、删时 `--force` + `branch -D`）安全红线正面冲突。
   - **现态 Workbench 已跑通干净模式，但旧 App 仍残留 `project.sandboxes` 引用**：新版 Official App BFF（`packages/opencode/src/workbench/session-tree.ts`）已完全不依赖引擎 `Project`、`sandboxes` 或 `workspace_id`，仅按规范化 `directory` 路径包含关系将 Runtime `Session` 投影到 `Space / SpaceProject / Worktree`。但 `packages/ellamaka-app/src/` 仍有 5 处历史调用依赖 `sdk.project.list()`、`sdk.project.current()` 与 `project.sandboxes`（`context/global-sync/bootstrap.ts`、`context/layout.tsx`、`components/dialog-select-directory.tsx`、`components/dialog-select-file.tsx`、`components/prompt-input.tsx`）；`packages/plugin/src/` 也有 2 处 `workspaceID` 残留（`tui.ts`、`client-compat.ts`）。
   - **文档与代码脱节**：现态 `DESIGN-runtime.md` 与 `DESIGN-ellamaka-sdk.md` 均未记录 `Workspace` / `Worktree` / `Project` 的实际边界与路由暴露面，旧研究文档 `docs/research/opencode/opencode-project-worktree-workspace-architecture.md` 也已过时。

### 变更目标

在不破坏底层 Runtime 单向依赖约束（不反向依赖 WopalSpace）的前提下：
1. 彻底移除已废弃且存在安全缺口的引擎内建 `Workspace` 与 `Worktree` 子系统及其 HTTP/Sync/TUI 暴露面；
2. 将 `WorkspaceRoutingMiddleware` 收敛为纯粹的目录路由中间件；
3. 将引擎 `Project` 从“带沙箱、启动脚本和图标的业务实体”降级瘦身为纯粹的“运行时目录与仓库边界（Runtime Scope）”，与 `@wopal/wopalspace` 的 `SpaceProject` 划清上下游职责；
4. 清理 `ellamaka-app`、插件契约与公开 SDK 中的对应残留。

## Design Basis

本提案基于以下权威设计文档与生效约束：

- 产品总架构：[WopalSpace 总体架构设计](../../../../../../docs/products/wopal-space/DESIGN.md)（确定性单份实现原则、依赖方向 `WopalSpace -> Ellamaka Runtime`、统一公共 SDK 边界）。
- 项目主设计：[Ellamaka DESIGN](../../../DESIGN.md)（单向依赖铁律、按请求 `directory` 隔离实例、非 WopalSpace 兼容边界）。
- 运行时设计：[Native Runtime](../../../DESIGN-runtime.md)（Session/Tool/Instruction Loading 依赖 `worktree` 根做真实路径防越界判断）。
- 公开 SDK 契约：[Ellamaka SDK](../../../DESIGN-ellamaka-sdk.md)（独立 SemVer 策略、Public Platform API 与 App BFF 分界、全量重生成契约、被移除操作显式失败原则）。
- WopalSpace 领域设计：[WopalSpace Application Domain](../../../DESIGN-wopalspace.md)（`Space`、`SpaceProject`、`space.projects.list` 与 Flow Graph 对 `.worktrees/` 的只读事实边界）。
- 官方 App 设计：[Official App](../../../DESIGN-app.md)（Workbench 唯一正式 GUI 入口、Session Tree 基于规范化目录投影）。

### 继承的不变量

1. **单向依赖不可打破**：底层 Runtime（`ellamaka-core`、`packages/opencode` 核心会话与工具层）严禁反向依赖 `@wopal/wopalspace` 或 `@wopal/ellamaka-app`。
2. **多模式与 General 任务可用**：精简后，WopalSpace 模式、General 任务（`$WOPAL_HOME/general_tasks/...`）以及 `--disable-wopalspace` 非空间模式下的会话创建、目录权限边界（`containsPath`）、指令上行加载与实例缓存必须完整保持可用。
3. **本地会话状态机不受影响**：`SyncEvent.run()` 的本地 SQLite 投影与 `Bus` / `GlobalBus` 事件发布机制保持不变。
4. **SDK 一致性**：任何公开 HTTP 契约变更必须整组重生成 `@wopal/ellamaka-sdk`，不得手改生成物。

### 显式变更的既有行为与契约

1. 从公开 HTTP API 与 `@wopal/ellamaka-sdk` 中移除实验性 `/experimental/workspace/*`、`/experimental/worktree/*` 及 `/sync/*` 路由组与 `x-opencode-workspace` / `?workspace=` 路由契约。
2. 从 TUI 中移除 `/warp` 与 Workspace 创建/切换入口。
3. 收窄 `Project.Info` 契约：移除 `sandboxes`、`commands.start` 与自动 favicon 扫描（`discover`）；保留 `id`、`worktree`、`vcs`、`name`、`time` 及基础 `/project` 读取/Git 初始化能力。

## Proposal

### Target Three-Layer Domain Model

将当前混杂的领域词汇与职责严格收敛为单向三层模型，确保“一个词只表达一件事、一个事实只有一份实现”：

```text
[应用组合层：Official App BFF / Workbench]
  按规范化目录路径（realpath）将 Space / SpaceProject / Worktree 与 Runtime Session 组合投影
             │                                           │
             ▼                                           ▼
[业务领域层：@wopal/wopalspace]               [执行引擎层：Ellamaka Runtime]
  • Space（唯一“空间”概念）                     • Project / ExecutionScope（瘦身后的目录与 Git 边界）
  • SpaceProject（projects/* 受管项目）         • Session / Agent / PTY / Tool / Instruction
  • Worktree（.worktrees/* 只读发现与校验；     （零 Space 业务感知；零 Git worktree 创建/重置/删除权）
    创建与删除生命周期归 git-worktrees / dev-flow）
```

1. **词汇表清零歧义**：产品与引擎领域彻底淘汰 `Workspace` 一词；长期工作空间统一称 **Space**，受管代码仓库统一称 **SpaceProject**，并行开发工作树统一称 **Worktree**（且只认空间侧 `.worktrees/`）。
2. **Runtime 只认目录与仓库根**：无论会话运行在 Space 根目录、`projects/<name>`、`.worktrees/<project>-<branch>`，还是 General/普通单仓目录，对 Runtime 而言均为一个合法的 `directory` 及其解析出的 `Project`（仓库根锚点）。Runtime 不再拥有创建、重置或删除 Git worktree 的能力。
3. **跨域关联严格留在组合层**：Workbench 侧继续由 `workbench/session-tree.ts` 通过规范化 `directory` 路径包含关系将 `Session` 归类到 `Space / SpaceProject / Worktree`，不在 Runtime 注入 `spaceId`，也不在 WopalSpace 复制会话表。

### Removal of Legacy Workspace Subsystem and Sync HTTP Surface

1. **移除核心实现与适配器**：
   - 删除 `packages/opencode/src/control-plane/` 全部模块（`workspace.ts`、`workspace-adapter-runtime.ts`、`workspace-context.ts`、`workspace.sql.ts`、`adapters/*`、`dev/*`、`schema.ts`、`types.ts`、`util.ts`）。
   - 移除 `OPENCODE_EXPERIMENTAL_WORKSPACES`、`OPENCODE_WORKSPACE_ID` 运行时标志与 `WorkspaceRef` / `InstanceState.workspaceID`。
2. **移除 HTTP 路由与远端同步表面**：
   - 卸载并删除 `groups/workspace.ts`（`/experimental/workspace/*` 7 个端点）及对应 handlers。
   - 卸载并删除 `groups/sync.ts`（`/sync/start`、`/sync/replay`、`/sync/steal`、`/sync/history`）及对应 handlers，以及 `server/shared/fence.ts`、`middleware/proxy.ts` 中仅服务于远程 Workspace 代理的逻辑。
   - 保留 `packages/opencode/src/sync/index.ts` 中的 `SyncEvent.run()` 本地投影与总线发布能力；移除 `replay`、`replayAll`、`claim` 以及 `experimentalWorkspaces` 条件下的 `EventTable` / `EventSequenceTable` 写入分支。
3. **移除 TUI 与事件总线残留**：
   - 移除 TUI 中 `/warp` 命令、Workspace 创建/选择对话框以及 `dialog-session-list.tsx`、`context/sdk.tsx`、`prompt/index.tsx` 中受 `OPENCODE_EXPERIMENTAL_WORKSPACES` 控制的分支。
   - 从 `GlobalBus` 事件信封和 `Session.Info` 运行时契约中移除 `workspace` / `workspaceID` 字段。
4. **失败与边界行为**：
   - 外部调用方继续请求已移除的 `/experimental/workspace/*`、`/sync/*` 时，Server 按标准路由未匹配返回 `404`；携带 `?workspace=` 查询参数或 `x-opencode-workspace` 请求头时不再触发任何代理或数据库查询（按未知参数忽略或由严格 Schema 拒绝，与既有 HttpApi 约定保持一致）。

### Removal of Engine-Builtin Worktree Subsystem

1. **移除核心实现与路由**：
   - 删除 `packages/opencode/src/worktree/` 全部实现。
   - 从 `groups/experimental.ts` 中移除 `worktree`、`worktreeCreate`、`worktreeRemove`、`worktreeReset` 4 个端点（`/experimental/worktree` 与 `/experimental/worktree/reset`）以及 `WorktreeApiError` 契约，保留该分组中其余无关端点（`console`、`tool`、`session`、`resource`）。
2. **空间与非空间模式职责明确**：
   - WopalSpace 模式下，Git worktree 的创建、列表、安全移除与清理统一归空间侧 `git-worktrees` 技能与 `dev-flow` 流程；`@wopal/wopalspace` 仅做只读扫描与 Flow Graph 引用校验。
   - 非 WopalSpace 模式下，不再提供引擎内建的一键 `worktree` 管理接口，用户与 Agent 直接使用标准 Git 命令或外部工作流工具；在用户已手动创建的任意 Git worktree 目录中启动 Ellamaka 时，Runtime 仍能正常将其识别为合法 `directory` 与 Git 仓库边界并运行会话。

### Downgrading and Slimming Runtime Project into Execution Scope

`Project` 保留为底层 Runtime 的最小承重原语，但职责严格收窄为三项：**会话归属标识（`session.project_id`）、文件与指令边界（`containsPath` / 上行规则基线链根 `worktree`）、目录实例缓存锚点（`InstanceStore`）**。

1. **字段与能力瘦身**：
   - 从 `Project.Info`、`Project.Interface` 与 `/project/:projectID` 更新载荷中移除：`sandboxes`（及 `sandboxes()` / `addSandbox()` / `removeSandbox()`）、`commands.start`（内建 worktree 启动脚本）、`icon` 及 `discover()`（自动 favicon 扫描与 `experimentalIconDiscovery` 标志）。
   - 保留最小结构：`id`、`worktree`（仓库根路径或非 Git 时的 `"/"`）、`vcs`（`"git"` 可选）、`name`（可选）、`time`（`created` / `updated` / `initialized`）。
   - 保留 `GET /project`、`GET /project/current`、`POST /project/git/init`、`PATCH /project/:projectID`（仅更新 `name`），保证现有 CLI/SDK 与非空间模式基础读取/初始化兼容，同时避免在 `fromDirectory` 时对 `sandboxes` 执行无意义的磁盘存在性并发探测。
2. **权限与安全边界不变**：
   - `instance-context.ts` 的 `containsPath(filepath, ctx)` 逻辑保持不变：非 Git 目录 `worktree === "/"` 时仅放行 `ctx.directory` 内部，Git 仓库允许 `ctx.directory` 与 `ctx.worktree` 内部，防越界语义零退化。

### Routing Middleware, App Cleanup, SDK, and SQLite Migration Boundaries

1. **路由中间件收敛**：
   - 将 `WorkspaceRoutingMiddleware` 重构为 `DirectoryRoutingMiddleware`（提供 `DirectoryRouteContext: { readonly directory: string }`），仅负责按既有优先级解析本次请求的 `directory`（已存在会话的 `session.directory` → `?directory=` → `x-opencode-directory` → `process.cwd()`），彻底剥离 `Workspace.Service` 依赖、远程 HTTP/WebSocket 代理与 `Fence.wait`。
2. **Official App 残留清理**：
   - 清理 `packages/ellamaka-app/src/` 中 5 处对 `project.sandboxes` 的读取（`context/global-sync/bootstrap.ts`、`context/layout.tsx`、`components/dialog-select-directory.tsx`、`components/dialog-select-file.tsx`、`components/prompt-input.tsx`），改用规范化目录匹配或 Workbench/Space 既有的目录与项目列表事实，不再依赖引擎 `Project.sandboxes`。
3. **SDK 与插件契约边界**：
   - 整组重生成 `@wopal/ellamaka-sdk`（`./packages/sdk/js/script/build.ts`），从公开 OpenAPI 3.1 与生成客户端中移除 `experimental.workspace.*`、`worktree.*`、`sync.*` 及 `Project.Info` 已移除字段。
   - 清理 `packages/plugin/src/tui.ts` 与 `client-compat.ts` 中的 `workspaceID` 残留；若外部插件调用已移除操作，按 `DESIGN-ellamaka-sdk.md` 原则显式失败而非静默吞掉。
   - 因移除公开 SDK 中已发布的实验接口与 `Project` 可选字段，下一次发布 `@wopal/ellamaka-sdk` 时按独立 SemVer 策略评估版本升级（遵循 `DESIGN-ellamaka-sdk.md` 的版本边界，不耦合 CLI/Desktop 产品版本号）。
4. **SQLite 历史库安全兼容（避免破坏性升级）**：
   - 对现有用户本地 SQLite 数据库（如 `ellamaka.db`）采取**无损兼容优先**策略：应用层停止读写 `workspace` 表、`session.workspace_id` 列、`project.sandboxes` / `commands` / `icon_*` 列及 `event` / `event_sequence` 表；新建数据库 Schema 不再创建 `workspace` 表与上述废弃列，既有旧库通过向前兼容的 Drizzle 迁移平滑升级（在验证旧库零非空依赖或允许安全忽略旧列的前提下执行，确保用户升级后已有历史会话与消息零丢失、启动零报错）。

### Delivery Sequence and Open Decisions for Review

建议按三阶段推进（或由用户拍板是否合并为单一交付）：

1. **阶段 1（安全止血，最小风险）**：立即对 `/experimental/workspace/*`、`/experimental/worktree/*`、`/sync/*` 路由加回 Flag 门控（关闭时返回 404/403）或直接停止挂载，先堵住默认配置下可建删 Git 工作树的安全缺口。
2. **阶段 2（拔除废弃子系统）**：删除 `control-plane/`、`worktree/`、`/sync/*`、TUI `/warp`，收敛 `DirectoryRoutingMiddleware`，同步清理对应 ~3,900 行测试与 SDK/插件残留。
3. **阶段 3（`Project` 瘦身与 App 解耦）**：移除 `Project.sandboxes`、`commands.start`、`icon/discover`，清理 `ellamaka-app` 5 处引用，并同步更新 `DESIGN-runtime.md` 与 `DESIGN-ellamaka-sdk.md`。

**待讨论与评审确认的 3 个关键决策点（本提案当前采用推荐方案，供评审拍板）**：
- **D1 — 非 WopalSpace 单仓模式下的内建 Worktree**：本提案推荐一并删除引擎内建 `Worktree`；如果仍希望单仓非空间用户保留一键 worktree，则需改为保留精简版并重构其安全删除语义（禁 `--force` / 禁无确认删分支）。
- **D2 — `Project` 瘦身幅度**：本提案推荐保留最小 `Project` 表与 `/project` 基础只读 + `git/init` 接口；另一种更激进方案是连 `PATCH /project/:projectID` 与 `name` 字段也一并冻结为只读派生信息，不再持久化项目元数据。
- **D3 — SQLite 旧库清理策略**：本提案推荐“应用层彻底解耦 + 新库不建旧表列 + 旧库安全迁移不丢会话”；需确认是否允许在升级迁移中直接 `DROP TABLE workspace`（鉴于本地已实测 0 行），还是保守保留历史空表。

## Design Decisions

1. **保留瘦身后的 `Project`，而非彻底删除并改用 `SpaceProject`**
   - *背景与权衡*：直接用 `@wopal/wopalspace` 的 `SpaceProject` 替代引擎 `Project` 看似最彻底，但会直接违反 `DESIGN.md` 的单向依赖铁律（Runtime 禁止反向依赖 WopalSpace），且会导致 General 任务与 `--disable-wopalspace` 非空间模式失去会话归属与 `containsPath` 权限边界。
   - *最终选择*：保留最小化 `Project` 作为纯底层 Runtime Scope，剥离其业务与沙箱包袱；跨层项目视图统一由 Workbench BFF 按路径组合。
2. **删除 `/sync/*` HTTP 路由，但保留 `SyncEvent.run()` 本地事件投影**
   - *背景与权衡*：`packages/opencode/src/sync/index.ts` 虽然名字带 `sync` 且包含 `experimentalWorkspaces` 分支，但实查代码确认 `SyncEvent.run()` 承担了本地会话表的事务投影与总线发布，并非纯远程同步代码。
   - *最终选择*：只摘除远程同步 HTTP 端点（`/sync/*`）与 `EventTable` 远端同步分支，完整保留本地 `SyncEvent.run()` 机制，避免误伤核心会话持久化。
3. **不保留 `Project.sandboxes` 空数组兼容壳，直接清理 `ellamaka-app` 消费点**
   - *背景与权衡*：如果在服务端硬返回 `sandboxes: []` 假装兼容，会让前端 5 处旧代码继续以过时心智存在，形成隐性技术债。
   - *最终选择*：在同一次变更中直接清理 `ellamaka-app` 对 `project.sandboxes` 的 5 处引用，统一对齐到规范化目录与 Workbench/Space 事实。

## Acceptance criteria

以下验收标准按最低成本分层验证，自动化检查均由 Agent 执行，仅最后一项体验抽检留给用户确认：

1. **废弃路由与高危入口彻底关闭（集成测试 / HTTP 契约检查，Agent 执行）**
   - *检查内容*：向运行中的 Ellamaka Server 请求 `/experimental/workspace/*`、`/experimental/worktree`、`/experimental/worktree/reset`、`/sync/*`。
   - *通过标准*：全部返回 `404`（未挂载），且默认配置下不存在任何 HTTP 入口可执行 `git worktree remove --force` 或 `git branch -D`。
2. **目录路由与核心运行时不变量零退化（`packages/opencode` 单元与集成测试，Agent 执行）**
   - *检查内容*：在 WopalSpace 目录、空间内 `.worktrees/<project>-<branch>`、General 目录及非 Git 目录下，分别验证会话创建/读写、目录切换（`?directory=` / `x-opencode-directory`）、`containsPath` 越界拒绝与目录 `AGENTS.md` 上行加载。
   - *通过标准*：所有会话正常读写与广播事件（`SyncEvent.run()` 正常投影），非 Git 目录下 `worktree === "/"` 不放行外部路径，越界读写被权限系统正确拦截。
3. **`Project` 契约瘦身与旧库平滑兼容（单元与存储迁移测试，Agent 执行）**
   - *检查内容*：`GET /project`、`GET /project/current`、`POST /project/git/init` 返回结果，以及使用包含既有 `workspace` 表与 `session.workspace_id` / `project.sandboxes` 列的旧版 SQLite fixture 启动服务。
   - *通过标准*：返回结构不含 `sandboxes`、`commands`、`icon` 字段；旧版数据库升级启动零报错，已有历史会话与消息完整可读。
4. **SDK、App 与全仓门禁一致通过（全仓静态检查、SDK 验证与文档门禁，Agent 执行）**
   - *检查内容*：重生成 `@wopal/ellamaka-sdk` 并运行 `verify:local`，检查 `openapi.json` 不含已移除的 `experimental.workspace.*` / `worktree.*` / `sync.*` 操作；在仓库根运行 `bun run lint`、`bun run format:check`、`bun run typecheck`、`bun run check:test-isolation`、`bun run test:unit`、`bun run test:integration`，并运行 `verify-docset.py` 与 `verify-proposals.py`。
   - *通过标准*：所有门禁退出码为 `0`，且 `packages/ellamaka-app` 与 `packages/plugin` 中不再存在 `project.sandboxes` 或 `workspaceID` 编译/运行时引用。
5. **Workbench 与 TUI 日常工作流人工抽检（手动验证，用户执行）**
   - *检查内容*：通过 `./scripts/dev.sh serve` / `./scripts/dev.sh tui` 打开现有 Space、Space 内项目及 `.worktrees/` 下的活跃工作树会话。
   - *通过标准*：Workbench 左侧 Session Tree 正常展示 Space / Project / Worktree 分组与既有历史会话，TUI 无 `/warp` 残留且常规对话、工具调用无报错。

## References

- [上游 OpenCode 参考仓库](../../../../../../labs/ref-repos/opencode/)：用于对照确认上游已将 Workspace 重构为云端环境驱动并将 Worktree 升格为 `/api/worktree`，证实 Ellamaka 当前遗留实验实现已无上游同步复用价值。
- [空间侧 git-worktrees 技能规范](../../../../../../.wopal/skills/git-worktrees/SKILL.md)：定义 WopalSpace 在 `.worktrees/<项目>-<分支>` 下创建、核验与安全移除工作树的标准流程，作为与引擎内建 Worktree 对比的权威基准。
