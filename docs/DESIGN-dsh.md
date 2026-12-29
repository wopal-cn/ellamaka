# Ellamaka — DSH Integration

> **Status**: Active
> **Updated**: 2026-12-29
> **Parent**: `./DESIGN.md`
> **Parent Architecture**: `../../../docs/products/wopal-space/DESIGN.md`
> **Parent Product**: `../../../docs/products/wopal-space/PRD.md`
> **Scope**: DSH 依赖闭包、Home 代际保护、宿主与 ProfileRuntime、Web 会话容器、无会话工具容器、沙箱与审批。

## Overview and Scope

DSH 是 Ellamaka 内嵌的第二运行核心，通过 `@wopal/ellamaka-cordis` Bridge 固定随产品分发的 `@deepseek-ai/dsh` 版本。本模块负责通过内置托管 pnpm 物化并校验按版本键控的 DSH 依赖闭包、保护唯一 `$WOPAL_HOME/dsh/home`、在升代前原子备份，并按入口实际需要准备和挂载指定 profile（[DSH 升级与迁移决策](./proposals/implemented/architecture/2026-12-01-dsh-upgrade-migration.md)）。

最重要的一条红线是唯一 Home 单向升级：高 `closureVersion` 写入后低版本永久拒绝打开，没有任何自动降级路径；产品按各自入口开关只激活需要的 profile，避免无谓的准备或并发冲突。相关 Web 容器与工具容器契约分别归 [Web Profile](#web-profile) 与 [DSH Tool Container](#tool-container)（DSH 架构背景见内部调研 [deepseek-harness-architecture](./research/deepseek-harness-architecture-and-integration-research.md)）。

## Interfaces and Contracts

- **Bridge 导出与调用边界**：CLI（Bun）、Desktop sidecar（Electron `utilityProcess`）与 `opencode` 共用同一 `@wopal/ellamaka-cordis` Bridge 源码，外部宿主通过 `@wopal/ellamaka-core/preparation` 发起 `inspect` / `prepare`，不直接触碰 DSH Home 状态文件。
- **启用事实源**：`wopal.dsh.web.enabled`（用户全局设置）控制 Web profile，`ELLAMAKA_DSH_TOOLS` 控制 `ellamaka-tools` profile（`0` 禁用）；两者皆未请求时短路跳过一切 DSH 文件、锁与网络操作（`ellamaka run` 永久禁用 DSH）。

## Dependency Closure and Runtime Ownership

### Release Closure and Home Generation

CLI 与 Desktop 构建在打包前校验 DSH manifest；两个产品的构建入口由 `ellamaka-release` 持有，manifest 生成与代际门禁仍由 Cordis 管理。

- **固定版本入口与清单**：`packages/ellamaka-cordis/package.json` 固定 `@deepseek-ai/dsh`（当前 `0.3.0-rc.1`）与原生加载桥 `node-addon-require-builtin`；构建脚本生成 `packages/ellamaka-cordis/generated/dsh-runtime-manifest.json`（`schema: "ellamaka.dsh-runtime/v1"`，版本键控，无独立 Arborist lock 文件）。CLI 通过内嵌资源（`packages/opencode/src/core/embedded-pnpm.ts`）、Desktop 通过 `<resources>/pnpm/` 随包交付固定版本 **`pnpm@11.28.5`**（两件资源 `{pnpm.mjs, worker.js}`）。
- **代际登记与升级守卫**：`packages/ellamaka-cordis/dsh-home-generations.json` 记录每条已确认的 `{ dshVersion, closureVersion, proposal }` 映射（以 `0.2.2-rc.3` / 第 5 代为基线，当前 `0.3.0-rc.1` 对应第 6 代）。`bun run dsh:upgrade <version>` 更新依赖、`bun.lock` 与 manifest 并在确认升代时同步 `DSH_CLOSURE_VERSION`（支持 `--dry-run`，拒绝降级）。CI 发布与合入前只读检查（`check-dsh-home-generation.ts`）核对代际登记表、精确依赖版本、`DSH_CLOSURE_VERSION`、对应提案的 `Status: approved` 批准状态、已发布 CLI/Desktop 最高代际前沿，以及当前 DSH 版本对应的内嵌用户迁移指南（`docs/dsh-migrations/dsh-<from>-to-<to>.md` 是否已接入 `dsh-release-notice.ts`、符合模板结构且不含内部/调试泄漏）；普通源码与依赖更新不强制升代，缺失、重复、不一致、未批准、指南不合规或降代直接阻塞（同时保留 `home-generation.ts` 的 AST fs-mutation 登记守护）。

### Materialization, Cross-Process Usage Protection, and Home State Machine

闭包由内置 `pnpm@11.28.5` 写入共享内容存储 `$WOPAL_HOME/dsh/store/pnpm-store/`，并按版本键落盘到 `$WOPAL_HOME/dsh/closures/<dshVersion>/`（`nodeLinker: hoisted`、`autoInstallPeers: true`）。原地增量更新或修复前先删除 `.ellamaka-ready.json`，安装后校验 `pnpm-lock.yaml`、`.modules.yaml` 与平台完整度并原子重写就绪标记；中断后下次启动走完整校验与重装修复。

跨进程保护固定先获取 `$WOPAL_HOME/dsh/state/home.lock`，再获取版本级使用锁 `$WOPAL_HOME/dsh/locks/closure-<dshVersion>.lock`，并以 `$WOPAL_HOME/dsh/state/active-installation.json` 记录当前活跃安装版本：同代同版本允许多个进程共享并发；同代不同 DSH 版本竞争启动时拒绝后者（返回 `DSH_HOME_ACTIVE_VERSION_CONFLICT`），待前者全部退出后自动安全切换；正在使用的闭包版本锁阻止其他进程修复或覆盖（返回 `DSH_CLOSURE_IN_USE`）。所有会修改 Home 或使用安装的入口（含独立 `ellamaka dsh plugin` 写操作、旧插件存储转换与 `dsh official` 子进程）均遵守该保护并持有共享租约至子进程退出；`ellamaka dsh plugin list` 与 `ellamaka dsh migration inspect` 保持严格只读。

| Home State | Action |
| --- | --- |
| Home、marker 与 `state/current.json` 均不存在 | 首次激活前写入当前 `closureVersion` 与 `managed` 标记 |
| Home 存在，marker 与版本均缺失 | 仅由 TUI/Desktop 交互入口提示确认旧进程已停后持排他锁备份，再写版本与标记（非交互报 `DSH_HOME_LEGACY_ADOPTION_REQUIRED`） |
| 仅缺失 `managed` 标记但 `current.json` 有效 | 保留已记录版本，持排他锁补齐标记 |
| 仅存 marker 或元数据损坏 | 报 `DSH_HOME_VERSION_UNKNOWN` 并拒绝写入，禁止猜测 DSH 私有数据 |
| 记录版本等于当前产品版本 | 校核无活跃不同版本冲突后持共享锁挂载运行 |
| 记录版本新于当前产品版本 | 失败关闭（`DSH_HOME_NEWER_THAN_RUNTIME`）并拒绝访问 |
| 处于 `migrating` 记录（无 `closureVersion`，保留 `managed`） | 仅允许完全匹配 `fromGeneration`/`toGeneration`/`migrationId` 的产品在 `phase: "manual-complete"` 续跑自动步骤；`manual-pending`、`withdrawing` 或路径不匹配一律拒绝正常 DSH 启动与插件写入 |
| 产品版本高于记录版本 | 持排他锁完成备份（统一落盘到 `$WOPAL_HOME/backups/dsh/`；5→6 自动迁移仅备份实际改写的 Tools patch 与启用 SQLite 文件，定位为迁移中途回滚保险）、登记 `manual-complete`、执行并验证自动步骤（5→6 含 Tools `tool-executor-native` → `tool-registry-native` 转换与可选专用 Node SQLite v1→v3 迁移）全部通过后原子提交目标 `closureVersion` 并清理恢复标记（通用切代备份保留最近 3 份） |

命名开发 Web 在重载前先退出旧 backend 及其所属进程，再只读核对这些 PID 的 Home 和闭包使用租约。未确认释放时保留诊断、拒绝重启，不触碰其他服务合法持有的共享租约或锁文件。

离线人工迁移的状态切换通过单次短时排他 CLI `ellamaka dsh migration guide|inspect|begin-manual|complete-manual|recover-auto|begin-withdraw|finish-withdraw` 执行（`guide`/`inspect` 严格只读不取锁；状态切换复用 `home.lock` 原子写盘后立即释锁；人工步骤跨进程执行且不持续持锁）。自动迁移失败时按记录回滚或保留保护标记等待 `recover-auto` 确认，不提前提交目标代际；撤回时须先由产品确认自动改动已恢复，再经 `begin-withdraw` 登记 `withdrawing` 阻止误继续自动升代，人工恢复确认后再由 `finish-withdraw` 原子恢复原代际。准备工作、锁等待与迁移不阻断原生 Ellamaka 能力与 Server `listen`/`ready`。

每次内置 DSH 升级时，在仓库 `docs/dsh-migrations/dsh-<from>-to-<to>.md` 维护唯一一份面向用户与 Agent 的共享迁移指南（CLI 与 Desktop 共用，如 `dsh-0.2.2-rc.3-to-0.3.0-rc.1.md`，正文不硬编码产品发行号、不引用仓库内部文件），并直接静态内嵌到 CLI 与 Desktop 制品中：CLI 通过只读 `ellamaka dsh migration guide` 与 stderr 首次启动单次提示提供离线查看；App BFF `GET /workbench/dsh-notice` 返回内嵌 `guideMarkdown`、`guidePath` 与简短 `agentPrompt`，由 Workbench 按 DSH 版本与 Home 代际（与 CLI、各渠道打包版共享 `$WOPAL_HOME/state/dsh-release-notice.json`，兼容读取旧版带产品前缀的 `::<noticeId>` 记录）提示直至用户关闭时调用 `POST /workbench/dsh-notice/dismiss` 持久化去重（应用内弹窗查看指南；仅在点击“复制给 Agent”时通过 `POST /workbench/dsh-notice/guide-file` 按需将指南写到 `Global.Path.tmp` 并复制指向该路径的简短提示词，不依赖 GitHub 源码仓库链接，不根据 Home 猜测旧 DSH 版本，也不在 App UI 中提供人工迁移编排按钮）。

## Profile Runtime and Host Compatibility

### Profile Declaration, Assembly, and Watch

- **最小独立装配**：`web` 与 `ellamaka-tools` 各自拥有 `$WOPAL_HOME/dsh/home/profiles/<profile>/package.json`，共享外部 `installAnchor` 解析 `@deepseek-ai/*`（`pnpm-workspace.yaml` 禁装 peer）。合成根 `cordis.yml` 每次准备前重置为 `[]\n`，`cordis.patch.yml` 按“内置基础层 → bundle 层 → profile 用户补丁 → Home 补丁 → 宿主注入层”求值；`loadProfile` 与 `prepareProfilePatches` 按 `includePrerelease: true` 校验 `peerDependencies` 与 `compatibility.json` 豁免，跳过不兼容第三方包并记入 `skippedBundles`。
- **配置变更监听与恢复**：Electron Web 在条件满足时启用原生 HMR，监听 `[profile.patchPath, package.json, homePatchPath]`（去重状态由 `bun-hmr` 维护）；Bridge `startDshPluginService`（供 `ellamaka-tools` 等使用）监听 profile 目录中的 `package.json` 和 `cordis.patch.yml`，文件被原子替换后仍能收到变更通知。服务合并相邻通知，按内容串行重放；失败时保留上一份可用配置，等下一次实际变更再处理。包路径变更须重启。

配套角色插件 `@wopal/dsh-wopal-agents` 由本体独立分发，不属于产品闭包或自动安装项。其发布安装遵循本体分发设计；运行中由官方管理器重组并报告实际应用状态，不能用外部 CLI 直接写入正在使用的 Profile。每次内置 DSH 版本变更的交付须按 [DSH 升级 SOP](./references/dsh-upgrade-sop.md) 核验目标版本配套插件制品及本体维护技能的兼容证据，缺少证据不得完成升级发布。此为发布流程约束，不是运行时新增的自动安装、兼容检查或 CI 机制；任意第三方插件和历史会话不因此获得跨版本兼容保证。

### Package Routing and Metadata

DSH Web 宿主在加载 profile 前通过 [profile-resolution.ts](../packages/ellamaka-cordis/src/plugins/profile-resolution.ts) 与 [plugin-metadata.ts](../packages/ellamaka-cordis/src/plugins/plugin-metadata.ts) 接管裸包名解析（同时作为 `home-generation.ts` 的受护 generation input）：

- `projectRuntimePackages` 仅在 `installation` 作用域内向 `profiles/node_modules` 投影运行时包软链，遇到真实文件/目录时拒绝覆盖并抛 `Runtime projection conflicts with a real path`。
- `installProfileModuleRouting` 在 `EntryTree.prototype` 上拦截模块加载，导出路径逃逸包根时抛 `Package export escapes '<name>'`；`dsh-web.ts` 严禁启用绕过 `EntryTree.import` 的官方 `HostResolvedRootInclude`。
- `listBundles` / `metaOf` 解析插件元数据与本地化图标（图标须位于 manifest 目录内、为常规文件且 `<= 256 KiB`）。

### Host Environment, Node 24, and Standard APIs

- **宿主环境与子进程语义**：DSH 直接运行在当前 Ellamaka 宿主进程内并继承一次解析好的环境；CLI/TUI/`serve` 继承各自终端环境，Desktop sidecar 继承 Main 探测结果。本地命令通过官方 `ctx.subprocess`（`scrubbedParentEnv()` 保护凭证与环境隔离）与内置 `shell-env` 插件协同；Bun 宿主提供 `node:module.stripTypeScriptTypes`（Web PTC 所需）及 `getSystemErrorMessage` 兼容补丁。Web 挂载为 `ProfileContext.overlayPaths` 写入进程级临时叠加文件并在释放时清理，使官方 `dsh-hmr` 与 `dsh-config-editor` 重放时始终保留宿主补丁与 Home 隔离配置。
- **Node 24.22.3 与内置 pnpm 运行时**：Electron 使用内置 Node `24.22.3`（匹配凭证时设置 `ELECTRON_RUN_AS_NODE=1`）执行内置 `pnpm@11.28.5`、Web PTC Worker 与专用 SQLite 迁移进程；CLI 在 `CorePreparation` 阶段对所有启用 DSH 的入口（Web、仅 Tools 的 TUI、独立 `ellamaka dsh plugin`）按需下载校验托管 Node `24.22.3`（`nodeOwner.product` 记为 `"ellamaka-cli"`）并执行内嵌释放的 `pnpm@11.28.5`、PTC `node-script` fd7 RPC 与 SQLite 迁移进程，全链路不依赖宿主机安装 `node` / `npm` / `pnpm`。

## Core Readiness and Preparation

`@wopal/ellamaka-core/preparation` 负责按当前运行产品构建 descriptor 执行 single-flight 就绪准备与状态判定（`READY | NEEDS_PREPARATION | PREPARING | BUSY | DEGRADED`）。无独立 `ellamaka dsh init` 命令，按需由产品启动入口触发；`wopal setup` 自身不触发准备。

- **多入口行为**：`serve`/`web`、Desktop 与 TUI（仅按需 `tools`）触发当前自身构建的准备；`ellamaka run` 与 `run --attach` 完全跳过 DSH 准备与挂载。
- **进度事件与取消**：统一通过 `CorePreparationEvent` 发射阶段与 `phase`（含 `lock`、`materialize`、`closure.completed`、`home.prepare`、`home.completed`、`profiles.prepare`、`profiles.completed`、Node 阶段 `node.cache`/`node.download`/`node.install`/`node.completed` 及跳过状态 `skipped`/`DSH_DISABLED`）。`POST /global/runtime/prepare` 不传入客户端断连 signal，共享准备在后端持续完成；进程内传入 `options.signal` 的调用方可触发 `PREPARATION_CANCELLED` 中止。
- **`/global/health` 分离表达**：`dsh: { web, tools }` 独立报告 `disabled | preparing | ready | degraded` 与 `managedInstanceId`；CLI 与 Desktop 对 Tools 失败记 `"degraded"`；TUI 的 `dsh-mount`（`packages/opencode/src/cli/cmd/tui/dsh-mount.ts`）在 preparation 失败或 Home 访问被拒时记 `"degraded"`，仅当 preparation 返回 `"disabled"` 或容器挂载阶段抛出异常（完全退回原生工具）时记 `"disabled"`。

## Closure and Startup Lifecycle

### Unified Entry Matrix and Release Gate

| Entrypoint | Preparation Behavior | Activation Boundary |
| --- | --- | --- |
| `ellamaka serve` / `web` | `Server.listen` 与入口输出后异步触发当前 CLI 闭包、托管 Node `24.22.3` 与内置 `pnpm@11.28.5` 准备 | Server `listen`/`ready` 与原生 HTTP 不等待 DSH；Web/Tools 独立激活 |
| Desktop | 按嵌入 sidecar descriptor 异步准备 DSH（复用 Electron 内置 Node `24.22.3` 与 `<resources>/pnpm`） | Web/Tools 独立激活；不阻塞主窗口与原生 Workbench |
| 默认 TUI | 启动兜底在 `ELLAMAKA_DSH_TOOLS` 开启时准备 `tools` 闭包、托管 Node `24.22.3` 与内置 `pnpm@11.28.5` | 供 Space `dsh-adapter` 选用，准备失败或 Home 访问被拒记 `degraded`，挂载阶段异常记 `disabled`，两者均保留原生工具 |
| 独立 `ellamaka dsh plugin` | 写操作先核对 Home 代际/迁移/活跃版本冲突，再准备托管 Node `24.22.3`、内置 `pnpm@11.28.5` 与闭包，并持共享租约运行至官方子进程结束 | `list` 严格只读；迁移中、代际不兼容或版本冲突时拒绝修改且不触碰用户文件 |
| `ellamaka run` / `attach` | 跳过 DSH 准备 | 纯原生 Core 执行或远端连接 |

### Release Guidance

CI 发布前关卡（位于打包前，受共享仓库互斥并发组串行保护）按序执行 **5 步检查**：系统沙箱准备探针 → DSH runtime manifest 校验 → DSH Home generation 登记与提案批准校验（`check-dsh-home-generation.ts`）→ Upgrade safety contracts（`bun run --cwd packages/ellamaka-cordis test:contracts`）→ 工具容器测试（`test:tools`），任一失败立即中止。

## Unified Reload and Lifecycle

`packages/opencode/src/server/runtime-reload.ts` 定义重载单元词汇表 `RuntimeReloadUnit = "global" | "instance:<directory>" | "dsh:web" | "dsh:tools"`，为每个单元维护独立单调递增修订号（如 `dsh:web` 重载不得递增 `dsh:tools` 或 `instance:*` 修订号，失败重载不递增），并在验证发布后经全局总线发射 `global.disposed` 与 `runtime.reloaded` 事件（区分单元修订号与 Home `closureVersion`）：

- **Web 与工具重载形态**：CLI `dsh-mount` 可通过 `DshWebColdReload` 与 `spawnDetachedWebChild` 拉起独立 `dsh:web` 子进程承载容器（宿主经 `node:http` 与 `ws` `noServer` → Bun 原生 WebSocket 客户端桥接 `/dsh` 并保持原始 `Host`/`Cookie`/`Origin` 与文本/二进制帧类型，拒绝 upgrade 前不提前回 101）并在成功时广播 `runtime.reloaded("dsh:web")`；Desktop sidecar 当前在自身 `utilityProcess` 进程内直接挂载 `bootDshWeb`，不派生子进程冷重载；`dsh:tools` 保持进程内无会话执行。前端收到 `runtime.reloaded` 时刷新主 bootstrap 查询（`dsh-surface.tsx` 依赖 `serverHealthKey` 变化重算入口）。

## Web Profile

### Web Profile Scope

`web` profile 为 Workbench 提供嵌入式 DSH 对话与任务界面，包含独立会话、账本、检查点与 agent preset 体系。Ellamaka 只负责固定随包 DSH 版本并承担容器挂载、前缀分发、Home 备份与基础诊断；DSH 自身的配置、会话数据与版本兼容格式演化由 DSH 本身拥有，产品按需修复已知不兼容而不构建通用配置迁移引擎。

依赖闭包、唯一 Home 版本保护与 ProfileRuntime 基础生命期归 [DSH Base](#dependency-closure-and-runtime-ownership)；无会话工具执行归 [DSH Tool Container](#tool-container)；Workbench 外壳视图与布局归 [Workbench](./DESIGN-app.md#shell-architecture-and-routing)（DSH 调研背景见 [deepseek-harness-architecture](./research/deepseek-harness-architecture-and-integration-research.md)）。

### Web Interfaces and Contracts

#### CLI Contract

用户及管理动作经 `ellamaka dsh`（`packages/opencode/src/cli/cmd/dsh-cli.ts`）调用当前构建固定的 DSH 闭包，分为三类不混用的入口：
- **插件管理子命令**：`ellamaka dsh plugin --profile <name> <add|remove|install|enable|disable|list>`（前 3 项经 `dsh official` 转发官方 installer 并注入托管 Node + 内置 `pnpm@11.28.5`，后 3 项为 Ellamaka 扩展，其中 `list` 严格只读）；`dshRootFlagsBeforePlugin` 严格禁止将父级 flag（`--profile`/`--patch`/`--dump-config`/`--dump-default-config`）写在 `plugin` 子命令之前。
- **迁移状态机子命令**：`ellamaka dsh migration <inspect|begin-manual|complete-manual|recover-auto|begin-withdraw|finish-withdraw>`（`packages/opencode/src/cli/cmd/dsh-migration.ts`），供只读诊断与离线人工迁移单次短时持锁切换状态。
- **配置导出父级标志**：`ellamaka dsh --dump-config|--dump-default-config --profile <name> [--patch <file>]`（`--dump-default-config` 拒绝 `--patch`）。编译后运行在 `/$bunfs/` 时严格拒绝退回按包名解析，闭包未物化直接报错并指引 `ellamaka serve` 初始化。

#### Enablement

| Property | Owner & Rule |
| --- | --- |
| 配置来源 | 用户全局 `$WOPAL_HOME/config/settings.jsonc` 中的 `wopal.dsh.web.enabled`（默认 `true`，Space 覆盖不生效） |
| 写入与生效 | 仅经 `PATCH /config-v2` 修改并返回 `restart-required`；运行中容器不变，下次启动按 `/global/health.dsh.web` 反映新状态 |
| 作用域隔离 | 与 `ELLAMAKA_DSH_TOOLS`、Space `pluginConfig["dsh-adapter"]` 互相独立 |

#### Web Profile Hosting and Origins

- **Hosting Model**：Workbench 从 `/global/health.dsh.web` 读取运行态：`disabled` 时不显示 DSH Tab，`preparing` 显示准备态，`ready` 后加载 iframe，`degraded` 显示不可用诊断；当活跃 server 状态短暂清空切换时，当前 runtime 状态清空 `dshWeb` 会同步隐藏 DSH Tab。
- **Iframe 入口与同源推导**：`DshSurface` 在当前活跃 server 健康键（`resolveServerHealthKey`）变化时请求 `sdk.bff.workbench.dshUrl()` 获取含认证令牌的 `/dsh/?token=...` 入口，并等待 `runtime.dshWebReady` 为真后写入 `iframe.src`；仅当返回地址与活跃 server 同源（`localhost` / `127.0.0.1` / `[::1]` 归一化一致）时采用，否则回落 `<server url>/dsh/`（开发下经 Vite `/dsh` 同源代理并对齐 `Origin` 与 `Host`）。iframe 保持 keep-alive 且监听内部 401 自动重新拉取令牌重载。

### Plugin Supply Chain and Presets

- **单一内置 pnpm 供应链**：`$DSH_HOME/profiles/web/package.json` 声明 `dsh.profile.bundles`（默认 `@deepseek-ai/dsh-base` 与 `@deepseek-ai/dsh-web-app`）与第三方扩展 `dependencies`；`pnpm-workspace.yaml` 设 `autoInstallPeers: false` 以防落地多余 `@deepseek-ai/*`。Web 容器经 `profileContext.packageManager`、独立 `ellamaka dsh official` 经 `runCli({ packageManager })` 统一注入托管/Electron Node + 内置 `pnpm@11.28.5`（共享 `$WOPAL_HOME/dsh/store/pnpm-store`），不要求宿主机安装 `pnpm` 或 `npm`。
- **Bundle 兼容与声明式 Preset**：启动与重放按 `includePrerelease: true` 并结合 `compatibility.json` 豁免检查依赖兼容；核心内置 `@deepseek-ai/dsh-base`/`@deepseek-ai/dsh-web-app` 缺失则整体挂载失败（`degraded`），不兼容第三方包进入 `skippedBundles` 告警跳过而不阻塞 Web 启动。`@wopal/dsh-presets` 打包提供 `wopal`、`fae`、`rook` 三角色 preset；`ptc` preset 通过独立 Node `24.22.3` Worker 执行 `run_code`（`tool-fs` 保持 `applyPatch: false`），Browser Terminal 经 `ctx.subprocess.spawnTerminal()` 继承宿主修复后的环境并由 DSH `scrubbedParentEnv()` 隔离凭据，DSH 内部 `shell-env` 插件独立于 Ellamaka `shell.env` Hook。

### Web Surface

#### Single-Port Dispatch

DSH Web 与 Ellamaka 原生 HTTP API 共用单一监听端口：`mountDshWeb` 将 `VirtualWebServer` 注册的路由、静态回退与 WebSocket upgrade 通道通过 `Listener.mountNodeRoute({ prefix: "/dsh", auth: "self", ... })` 挂载。因挂载前缀绕过主 Server 的 Effect HTTP 认证栈，`node-route-mount.ts` 在挂载时强制要求显式声明 `auth: "self" | "public"`（缺失即抛 `TypeError`）；主 Server 剥离 `/dsh` 前缀后转发至 DSH 内部 `/api`、`/plugins` 原始路由，并在 host 销毁时显式清理全部 upgrade socket。

#### Browser Prefix Adaptation

`VirtualWebServer` 在 index 注入链尾部注入前缀适配脚本与绝对资源路径重写，将 `fetch`、`WebSocket`、`EventSource` 及动态 `script` 标签中的相对/同源绝对请求重映射到 `/dsh/*`，免疫 `<base href="/">` 逃逸并移除非必须 PWA manifest 链接。

#### Browser Authentication

DSH 使用原生 `@deepseek-ai/dsh-host-authentication-token` 与 `VirtualWebServer` 的路由准入契约（默认 `auth: "required"`，支持 `"anonymous"` / `"deny"`、`webserver/authorize` 鉴权回调、`webserver/request` 与 `webserver/upgrade` waterfall、subject-scoped `webserver/index-inject` 以及 `webserver/entry-url` 入口采集）：进程启动生成随机一次性令牌，`/dsh/?token=...` 验证通过后由官方 303 跳转（`VirtualWebServer` 重写根相对 `Location` 到 `/dsh`）签发 `HttpOnly; Path=/; SameSite=Strict` cookie；未认证请求返回 401/403/503。

#### Dual Trust Domains

Ellamaka Server 基础认证保护外层 token 下发端点（`/workbench/dsh-url`），DSH cookie 与 `connection.trustedHosts` 的 Host/Origin 校验保护内层 `/dsh/api` 与 WebSocket 通道；`webExtraPatches` 将可信来源写入 `connection` 补丁行，`provideCmdline` 同时传递 `--trusted-host`（默认仅允许回环，非回环由宿主 CORS 信任配置派生）。

### Wopal Gateway Provider

Web profile 通过 [dsh-llm-wopal-gateway](../packages/dsh-llm-wopal-gateway/src/index.ts) 注册 `wopal` LLM Adapter，与原生 Runtime 共用 `@wopal/wopal-gateway-client` 从全局连接读取顶层 `/v1/models` 目录契约（见[网关目录标准化适配决策](./proposals/implemented/architecture/2026-12-09-gateway-catalog-adaptation.md)）：

- **能力与输入投影**：`id` 作显示名；`context_window` 保持 `undefined` 缺省不猜零；`max_output_tokens` 映射为 `defaultMaxTokens`。`input_modalities` 仅筛选 `text` 与 `image`，**目录缺失 `input_modalities` 时保守投影为 `["text"]`**（确保 DSH Harness 拦截图片附件而不被 `undefined` 绕过），明确 `[]` 或无支持项保留 `[]`。
- **档位、参数与用量**：使用固定七档 `effort.supported_levels`，Provider Default 省略 `reasoning.effort`；输出上限取 `options.maxTokens ?? model.max_output_tokens`；仅在 `capabilities.temperature === true` 时发送 `temperature`（不发送 `top_p`）；有效非空 `options.sessionId` 作为 `prompt_cache_key` 透传；usage 分块仅在有限数值存在时输出 `totalTokens`/`cacheReadTokens`/`reasoningTokens`。`/refresh-models [--reset-effort]` 支持手动刷新目录并在空闲时重置档位选择。
- **网关失败映射与重试**：`failure()` 将 `GatewayError` 映射为 DSH `LlmError`（`aborted -> ABORTED`、`401|missing_credentials -> AUTH`、`429 -> RATE_LIMIT`、`413|context_length_exceeded -> CONTEXT_WINDOW_EXCEEDED`、`model_route_unavailable -> UNKNOWN_MODEL`、`gateway_timeout -> TIMEOUT`、`incomplete_stream -> STREAM_CLOSED`、`>=500 -> SERVER`、其余 HTTP 状态 `INVALID_REQUEST`、非网关错误 `TRANSPORT`），并解析 `retry-after-ms` / `Retry-After` 头为 `providerRetryAfterMs` 交由 DSH 原生重试。

## Tool Container

### Tool Container Scope

`ellamaka-tools` 是从空 Cordis 根装配的无会话 DSH 工具执行容器。内置的 `dsh-adapter` 插件在运行时读取容器注册的原生工具并投影回 Ellamaka 的 `ToolRegistry`，提供文件读写、搜索、字符串编辑与平台 Shell 的 OS 级沙箱执行；而持久会话、Agent 身份、权限规则与消息历史始终由 Ellamaka 拥有。

最关键的设计边界是启停与失败隔离：`ELLAMAKA_DSH_TOOLS` 决定当前进程是否准备与加载工具容器（`0` 禁用）；Space 有效配置 `wopal.pluginConfig["dsh-adapter"].sandbox.enabled` 仅决定该实例是否采用该后端。Profile 禁用、加载失败或 `pluginConfig` 校验失败时保留 Native Tools；一旦容器 `ready` 且实例启用了 `dsh-adapter`，单次工具执行或沙箱失败必须直接返回，严禁静默转回原生工具重试。闭包物化与 Home 代际管理见 [DSH Base](#dependency-closure-and-runtime-ownership)，目录指令加载契约见 [Instruction Loading](./DESIGN-runtime.md#instruction-loading)。

### Tool Interfaces and Contracts

- **进程与实例双开关**：进程环境 `ELLAMAKA_DSH_TOOLS=0` 关闭整个进程的工具容器准备；General（`$WOPAL_HOME/general_tasks/...`）与 WopalSpace 实例的 `effective.pluginConfig["dsh-adapter"]` 控制是否采用，General 与 Space 的内置默认值为 `sandbox.enabled: true`、`mode: "workspace-write"`，仅存在于内存配置；有效配置明确设为 `enabled: false` 时，该实例使用原生工具。其它非 WopalSpace 且非 General 实例接收空 `{}` 而不启用内置 `dsh-adapter`（仅当 `dsh-adapter` 配置对象有效校验通过且 `sandbox.enabled === true` 时挂载 Hook，校验失败静默返回 `{}` 回落原生工具）。
- **工具投影表面**：通过 `@wopal/ellamaka-plugin` 公开的 `tool.provider` 钩子实时调用 `tools.getAll()` 拉取容器注册工具并映射如下基础工具（`tool-registry-native` 提供原生注册表，`ToolsSessionDataService` 在内存中满足 `working-directory` → `sessionProjections` → `sessionData` 依赖而不挂载 `sessions`/`agents`，`tool-fs` 固定 `applyPatch: false`，不包含 PTC / `run_code` 或 `apply_patch`）：

| Capability | Projected Tools | Container Backend |
| --- | --- | --- |
| 文件与检索 | `read`、`write`、`edit`、`grep`、`glob` | `tool-fs`、`fs-search`、`fs-sandbox` |
| 字符串替换 | `str_replace_editor` | `tool-str-replace-editor`、`fs-sandbox` |
| 平台 Shell | `bash`（Windows 映射 `pwsh` 后端） | 平台 Shell Executor、OS sandbox |

### Internal Adapter

#### Patch Layer Order and Plugin Installation

`ellamaka-tools` 按“代码内置基础声明 → bundle 补丁 → 用户 `$WOPAL_HOME/dsh/home/profiles/ellamaka-tools/cordis.patch.yml` → 宿主注入层”串行合成（不包含 `@deepseek-ai/dsh-base`，默认保持 `fs-observation-policy` 为 `disabled: true`，并在 `tools-profile.ts` 中对 `tool-bash` / `tool-pwsh` 固定 `enableRunInBackground: false` 以防无持久会话容器产生孤儿后台任务）：

- **代码基础声明不占用户补丁**：产品基础条目随二进制代码版本携带（读取用户补丁时内存中过滤历史注释标记块而不写盘），支持同机多版本共享同一 Home；用户可在自身 `cordis.patch.yml` 中按 entry id 整块替换条目 `config` 或开关（如替换 `sandbox`/`sandbox-policy`/`fs-sandbox` 三条内置行以安装 `@wopal/dsh-sandbox-roots` 并配置 `writableRoots`），缺失声明所依赖插件包时容器 fail-closed 报错拒绝启动。
- **插件安装分类**：追加型扩展直接执行 `ellamaka dsh plugin --profile ellamaka-tools add ...`；替换内置行型插件在安装后将 `dsh.profile.bundles` 保持为空并于用户 `cordis.patch.yml` 显式停用被替行再插入新行。

#### Internal Adapter, Session Facade, and Concurrency

`packages/ellamaka-cordis/src/dsh-adapter/` 只依赖 `@wopal/ellamaka-plugin` 公开契约，通过进程级工具容器池与每会话最小事件外观（`header.cwd`、`header.id`、`seq`、冻结快照与批处理 `tools.execute`）驱动单次工具调用，同时对同会话非并发安全写操作（`edit`、`write`、`str_replace_editor` 非 `view`、与 `bash`）强制串行排队，保留只读工具并发能力。每次投影调用在进入容器执行前，必须先经 Ellamaka `ctx.ask` 权限门禁（覆盖 `bash` 命令模式、`grep`/`glob`、`read`/`edit`，以及目录/worktree 外路径的 `external_directory` 询问，`dsh-adapter/index.ts`）。实例存在同名外部插件配置时直接由内置 `dsh-adapter` 身份接管。

### Sandbox Enforcement and Escalation

- **模式配置与平台后端**：实例级 `sandbox.mode`（支持通过 `ToolContext.extra.sandboxMode` 按消息切换 `read-only` / `workspace-write` / `full-access`；选择追加 `sandbox/mode` 事件，按 LAST-wins 折叠，恢复默认也需显式追加模式，缺失字段沿用当前折叠值）在 macOS 映射为 `sandbox-exec`、Linux 映射为 `bubblewrap`/`Landlock`、Windows 映射为 ACL/restricted-token `pwsh`；当 enforcing backend 不可用时显式返回 `sandbox-unavailable`，禁止降级为无沙箱运行。
- **提权审批与 `sandbox_escalation` 边界**：Bridge 拦截容器 `approval/request` 并经当前会话 `ctx.ask` 弹窗询问用户（`escalation: "never"` 直接前置拒批）：

| User Reply | Ellamaka State | DSH Container Result |
| --- | --- | --- |
| 仅本次允许 | 不缓存持久化规则 | 返回 `allowed-once` |
| 总是允许 (`always`) | 写入进程内存会话态 `escalated` (`Map<sessionID, Set<pattern>>`)；绝不落入项目持久 `approved` 池，同会话后续调用自动放行并同步 UI 沙箱预设 | 当前调用返回 `allowed-once` |
| 拒绝 / 缺应答器 / 中止 | 按对应拒绝、unavailable 或原生中止处理 | `rejected` / unavailable / abort |

Workbench 的 Plugins 状态按当前实例是否真正采用后端展示：只有 Tools 为 `ready` 且有效沙箱配置启用时，内部 `dsh-adapter` 显示为启用；容器不可用或实例关闭时显示未启用。单次工具调用失败不改变采用状态（`status-plugins.ts`）。

## Data and State Model

| State | Location | Owner | Lifecycle & Rules |
| --- | --- | --- | --- |
| 运行时闭包、存储与版本锁 | `$WOPAL_HOME/dsh/{store/pnpm-store,closures/<dshVersion>,locks/{materialize-<ver>.lock,closure-<ver>.lock,plugins.lock}}` | `ellamaka-cordis` | 内置 `pnpm@11.28.5` 共享存储 + 版本键闭包目录；原地更新前清 `.ellamaka-ready.json`，校验完整后恢复 |
| 受管理 Node 与 pnpm 运行时 | `$WOPAL_HOME/dsh/{cache/node,runtime/node/24.22.3,runtime/pnpm/11.28.5}` | `managed-node` / `managed-pnpm` | CLI 全 DSH 入口使用托管 Node `24.22.3` 与内嵌释放的 `pnpm@11.28.5`；Desktop 使用 Electron 内置 Node 与 `<resources>/pnpm` |
| 唯一 Home、代际锁、活跃版本与迁移备份 | `$WOPAL_HOME/dsh/{home,state/{current.json,managed,home.lock,active-installation.json}}` 与 `$WOPAL_HOME/backups/dsh/` | `ellamaka-cordis` | 单向升代与 `migrating` 状态契约；先取 `home.lock` 再取 `closure-<ver>.lock`；5→6 自动迁移仅备份实际改写文件，通用切代备份保留最近 3 份 |

### Web State

| State | Location | Owner | Lifecycle & Rules |
| --- | --- | --- | --- |
| Web Profile 声明与依赖 | `$WOPAL_HOME/dsh/home/profiles/web/` (`package.json`, `cordis.patch.yml`, `cordis.yml`) | `ellamaka-cordis` / DSH `pluginManager` | 每次启动重置 `cordis.yml`；`node_modules` 禁存 `@deepseek-ai/*` |
| Web DSH 会话与检查点数据 | `$WOPAL_HOME/dsh/home/` | DSH Core | 由 DSH 自身生命周期与 `closureVersion` 切代备份保护 |
| Workbench DSH URL 认证入口槽 | 进程内内存单槽 (`workbench.dshUrl`) | `VirtualWebServer` / App BFF | 随 `dsh:web` 实例绑定，包含一次性换 cookie 令牌，不落盘 |

### Tool State

| State | Location | Owner | Lifecycle & Rules |
| --- | --- | --- | --- |
| Tools Profile 声明与用户补丁 | `$WOPAL_HOME/dsh/home/profiles/ellamaka-tools/{package.json,cordis.patch.yml}` | `ellamaka-cordis` / 用户 | 与 `web` 分离；缺少引用包或必需工具（`bash`/`read`/`write`/`edit`/`glob`/`grep`/`str_replace_editor`）时拒绝发布 `ready` |
| 会话级沙箱提权集合 | 进程内存 `Permission.escalated` | `packages/opencode/src/permission/` | 按 `sessionID` 隔离绑定，仅本会话内复用，不落盘、不跨 Space/Session/重启 |
| 实例级 `dsh-adapter` 配置 | `settings.jsonc` (`wopal.pluginConfig["dsh-adapter"]`) | Config / WopalSpace | 随 Instance 生命周期经 `PluginInput.pluginConfig` 交付 |

## Business Rules and Failure Boundaries

- **Home 代际门禁与备份前提**：升代前必须持有排他锁并完成备份；备份或状态写盘失败拒绝激活；记录版本新于当前程序时拒绝打开；无版本 Home 须交互确认停旧进程后再接管。
- **元数据异常失败关闭**：`managed` 标记与 `state/current.json` 矛盾、缺失或损坏时禁止猜测历史，直接报未知拒绝写 Home。
- **配置重放回滚与故障隔离**：Include 修改后激活失败尝试恢复上一份补丁并复验，双双失败保留双错；任一 DSH profile 故障或激活失败仅自身降级，不阻断原生 Ellamaka 会话与工具执行（已启用 `dsh-adapter` 后工具失败不退回原生重试）。

### Web Failure Boundaries

- **核心内置 Bundle 与工具缺失门禁**：`@deepseek-ai/dsh-base` 或 `@deepseek-ai/dsh-web-app` 缺失或不兼容导致挂载直接失败标为 `degraded`；内置 `pnpm@11.28.5` 或托管 Node 准备失败时拒绝执行插件安装。
- **编译态零回退包解析**：二进制制品下缺少已物化 DSH 闭包时严格报错并指引初始化，严禁尝试按模块名解析包路径。
- **单端口与进程异常收口**：Web 容器启动前子进程异常退出有界收集 stderr 并标记降级；`VirtualWebServer` 在销毁时强制关闭所有挂起 WebSocket。CLI 替换或关闭已就绪的 Web 子进程时，优先通过 stdin 请求正常退出，等子进程清理容器并释放使用租约；超过等待期限才强制终止。命名开发入口在替换整个 Web 后端时核对旧实例的租约，不清理其他宿主的共享租约。
- **跨进程并发与迁移保护边界**：`$WOPAL_HOME/dsh/state/home.lock` + `locks/closure-<dshVersion>.lock` + `state/active-installation.json` 允许同代同版本多进程共享并发，拒绝同代不同 DSH 版本并发启动与写操作（含独立 `ellamaka dsh plugin` 及官方子进程），并在 `migrating` 期间持续阻断正常入口；已发布的不识别新协议的早期二进制须在切换或迁移期间离线退出。

### Tool Failure Boundaries

- **加载前回落 vs 采用后 Fail-Closed**：Tools profile 关闭或启动就绪前失败保留 Native Tools；就绪且实例启用后的一切执行报错、超时、沙箱或审批拒绝原样返回，严禁退回原生工具重跑或将工具调用错误改写为 profile 降级。
- **验证回归保护**：升级 DSH 版本时须实际执行文件读写、搜索、Shell 工作目录、字符串替换、沙箱拒绝、提权及取消回归测试；不加载 PTC Runtime。
- **提权持久化红线**：`sandbox_escalation` `"always"` 仅限当前运行时单会话内存生效，严禁写入项目持久化权限池、跨会话或跨空间复用。
