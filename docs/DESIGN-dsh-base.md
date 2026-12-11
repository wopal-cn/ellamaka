# DESIGN — DSH Base and Closure

> **Status**: Active
> **Updated**: 2026-12-10
> **Parent**: `./DESIGN.md`
> **Parent Architecture**: `../../../docs/products/wopal-space/DESIGN.md`
> **Parent Product**: `../../../docs/products/wopal-space/PRD.md`
> **Scope**: DSH v0.2 运行资源闭包、唯一 Home 版本门禁与切代备份、ProfileRuntime 装配生命周期。

## Overview and Scope

DSH 是 Ellamaka 内嵌的第二运行核心，通过 `@wopal/ellamaka-cordis` Bridge 固定随产品分发的 `@deepseek-ai/dsh` 版本。本模块负责物化并校验 DSH 依赖闭包、保护唯一 `$WOPAL_HOME/dsh/home`、在升代前原子备份，并按入口实际需要准备和挂载指定 profile。

最重要的一条红线是唯一 Home 单向升级：高 `closureVersion` 写入后低版本永久拒绝打开，没有任何自动降级路径；产品按各自入口开关只激活需要的 profile，避免无谓的准备或并发冲突。相关 Web 容器与工具容器契约分别归 [Web Profile](./DESIGN-dsh-web.md) 与 [DSH Tool Container](./DESIGN-ellamaka-tools.md)（DSH 架构背景见内部调研 [deepseek-harness-architecture](./research/deepseek-harness-architecture-and-integration-research.md)）。

## Interfaces and Contracts

- **Bridge 导出与调用边界**：CLI（Bun）、Desktop sidecar（Electron `utilityProcess`）与 `opencode` 共用同一 `@wopal/ellamaka-cordis` Bridge 源码，外部宿主通过 `@wopal/ellamaka-core/preparation` 发起 `inspect` / `prepare`，不直接触碰 DSH Home 状态文件。
- **启用事实源**：`wopal.dsh.web.enabled`（用户全局设置）控制 Web profile，`ELLAMAKA_DSH_TOOLS` 控制 `ellamaka-tools` profile（`0` 禁用）；两者皆未请求时短路跳过一切 DSH 文件、锁与网络操作（`ellamaka run` 永久禁用 DSH）。

## Dependency Closure and Runtime Ownership

### Release Closure and Home Generation

- **固定版本入口与清单**：`packages/ellamaka-cordis/package.json` 固定 `@deepseek-ai/dsh` 与原生加载桥 `node-addon-require-builtin`；构建脚本生成 `packages/ellamaka-cordis/generated/dsh-runtime-manifest.json`（`schema: "ellamaka.dsh-runtime/v1"`）与 Arborist `dsh-runtime-lock.json`。
- **升级与代际守卫**：`bun run dsh:upgrade <version>` 原子更新依赖入口、重写 `bun.lock` 与两份清单、提升全局共享常量 `DSH_CLOSURE_VERSION` 并执行工具与 PTC 回归（支持 `--dry-run`，拒绝降级）。CI 发布与合入前只读检查把所有合法已提交 CLI/Desktop release 纳入同一 frontier，对比受护指纹（钉住版本 + `packages/ellamaka-cordis/src/runtime/home-generation.ts` 所登记与 AST fs-mutation 测试守护的 `generationInputs`）；指纹变化必须提升 `closureVersion`，发现同代多指纹即报 `DSH_HOME_GENERATION_CONFLICT` 阻塞。

### Materialization and Home Version Guard

物化阶段先校验安装闭包并解包到 `$WOPAL_HOME/dsh/staging`，完整性通过后再落盘到 `$WOPAL_HOME/dsh/closures/<12位指纹>`。所有 DSH Home 访问均经 `$WOPAL_HOME/dsh/state/home.lock` 协调（同代共享锁、升代排他锁）：

| Home State | Action |
| --- | --- |
| Home、marker 与 `state/current.json` 均不存在 | 首次激活前写入当前 `closureVersion` 与 `managed` 标记 |
| Home 存在，marker 与版本均缺失 | 仅由 TUI/Desktop 交互入口提示确认旧进程已停后持排他锁备份，再写版本与标记（非交互报 `DSH_HOME_LEGACY_ADOPTION_REQUIRED`） |
| 仅缺失 `managed` 标记但 `current.json` 有效 | 保留已记录版本，持排他锁补齐标记 |
| 仅存 marker 或元数据损坏 | 报未知状态并拒绝写入，禁止猜测 DSH 私有数据 |
| 记录版本等于当前产品版本 | 持共享锁挂载运行 |
| 记录版本新于当前产品版本 | 失败关闭并拒绝访问 |
| 产品版本高于记录版本 | 持排他锁完成备份并原子提交新版本后才激活（仅保留最近 3 份切代备份，提交后修剪） |

切代后若激活失败，保留备份供用户停进程后人工离线恢复；代码不设自动降级或恢复命令，失败只将对应 profile 标为 `degraded`，原生 Ellamaka 继续可用。

## Profile Runtime and Host Compatibility

### Profile Declaration, Assembly, and Watch

- **最小独立装配**：`web` 与 `ellamaka-tools` 各自拥有 `$WOPAL_HOME/dsh/home/profiles/<profile>/package.json`，共享外部 `installAnchor` 解析 `@deepseek-ai/*`（`pnpm-workspace.yaml` 禁装 peer）。合成根 `cordis.yml` 每次准备前重置为 `[]\n`，`cordis.patch.yml` 按“内置基础层 → bundle 层 → profile 用户补丁 → Home 补丁 → 宿主注入层”求值；`loadProfile` 与 `prepareProfilePatches` 按 `includePrerelease: true` 校验 `peerDependencies` 与 `compatibility.json` 豁免，跳过不兼容第三方包并记入 `skippedBundles`。
- **配置变更监听与恢复**：Electron Web 在条件满足时启用原生 HMR，监听 `[profile.patchPath, package.json, homePatchPath]`（去重状态由 `bun-hmr` 维护）；Bridge `startDshPluginService`（供 `ellamaka-tools` 等使用）监听 `[package.json, cordis.patch.yml]`（以 `lastHash`/`lastObservation` 串行重放，失败还原上一份补丁并复验；包路径变更须重启）。

### Package Routing and Metadata

DSH Web 宿主在加载 profile 前通过 [profile-resolution.ts](../packages/ellamaka-cordis/src/plugins/profile-resolution.ts) 与 [plugin-metadata.ts](../packages/ellamaka-cordis/src/plugins/plugin-metadata.ts) 接管裸包名解析（同时作为 `home-generation.ts` 的受护 generation input）：

- `projectRuntimePackages` 仅在 `installation` 作用域内向 `profiles/node_modules` 投影运行时包软链，遇到真实文件/目录时拒绝覆盖并抛 `Runtime projection conflicts with a real path`。
- `installProfileModuleRouting` 在 `EntryTree.prototype` 上拦截模块加载，导出路径逃逸包根时抛 `Package export escapes '<name>'`；`dsh-web.ts` 严禁启用绕过 `EntryTree.import` 的官方 `HostResolvedRootInclude`。
- `listBundles` / `metaOf` 解析插件元数据与本地化图标（图标须位于 manifest 目录内、为常规文件且 `<= 256 KiB`）。

### Host Environment, Node 24, and Standard APIs

- **宿主环境与子进程语义**：DSH 直接运行在当前 Ellamaka 宿主进程内并继承一次解析好的环境；CLI/TUI/`serve` 继承各自终端环境，Desktop sidecar 继承 Main 探测结果。本地命令通过官方 `ctx.subprocess`（`scrubbedParentEnv()` 保护凭证与环境隔离）与内置 `shell-env` 插件协同；Bun 宿主提供 `node:module.stripTypeScriptTypes`（Web PTC 所需）及 `getSystemErrorMessage` 兼容补丁。
- **Web PTC Node 24 Worker**：Electron 使用内置 Node 24（匹配凭证时设置 `ELECTRON_RUN_AS_NODE=1`）；CLI 在 `CorePreparation` 阶段下载校验 Node 24 至受管理目录（`nodeOwner.product` 记为 `"ellamaka-cli"`）并通过官方 `node-script` 协议经 fd7 RPC 执行。

## Core Readiness and Preparation

`@wopal/ellamaka-core/preparation` 负责按当前运行产品构建 descriptor 执行 single-flight 就绪准备与状态判定（`READY | NEEDS_PREPARATION | PREPARING | BUSY | DEGRADED`）。无独立 `ellamaka dsh init` 命令，按需由产品启动入口触发；`wopal setup` 自身不触发准备。

- **多入口行为**：`serve`/`web`、Desktop 与 TUI（仅按需 `tools`）触发当前自身构建的准备；`ellamaka run` 与 `run --attach` 完全跳过 DSH 准备与挂载。
- **进度事件与取消**：统一通过 `CorePreparationEvent` 发射阶段与 `phase`（含 `lock`、`materialize`、`closure.completed`、`home.prepare`、`home.completed`、`profiles.prepare`、`profiles.completed`、Node 阶段 `node.cache`/`node.download`/`node.install`/`node.completed` 及跳过状态 `skipped`/`DSH_DISABLED`）。`POST /global/runtime/prepare` 不传入客户端断连 signal，共享准备在后端持续完成；进程内传入 `options.signal` 的调用方可触发 `PREPARATION_CANCELLED` 中止。
- **`/global/health` 分离表达**：`dsh: { web, tools }` 独立报告 `disabled | preparing | ready | degraded` 与 `managedInstanceId`；CLI 与 Desktop 对 Tools 失败记 `"degraded"`；TUI 的 `dsh-mount`（`packages/opencode/src/cli/cmd/tui/dsh-mount.ts`）在 preparation 失败或 Home 访问被拒时记 `"degraded"`，仅当 preparation 返回 `"disabled"` 或容器挂载阶段抛出异常（完全退回原生工具）时记 `"disabled"`。

## Closure and Startup Lifecycle

### Unified Entry Matrix and Release Gate

| Entrypoint | Preparation Behavior | Activation Boundary |
| --- | --- | --- |
| `ellamaka serve` / `web` | Onboarding 或启动时按需准备当前 CLI 闭包与 Node | Web/Tools 独立激活；互不撤销 |
| Desktop | 按嵌入 sidecar descriptor 准备 DSH（复用 Electron Node） | Web/Tools 独立激活；不阻塞主窗口启动 |
| 默认 TUI | 启动兜底仅在 `ELLAMAKA_DSH_TOOLS` 开启时准备 `tools` | 供 Space `dsh-adapter` 选用，失败记 `disabled` 并保留原生工具 |
| `ellamaka run` / `attach` | 跳过 DSH 准备 | 纯原生 Core 执行或远端连接 |

### Release Guidance

CI 发布前关卡（位于打包前，受共享仓库互斥并发组串行保护）按序执行 **6 步检查**：系统沙箱准备探针 → DSH runtime manifest 校验 → DSH runtime lock 校验 → DSH Home generation 校验 → Upgrade safety contracts（`bun run --cwd packages/ellamaka-cordis test:contracts`）→ 工具容器测试（`test:tools`），任一失败立即中止。

## Unified Reload and Lifecycle

`packages/opencode/src/server/runtime-reload.ts` 定义重载单元词汇表 `RuntimeReloadUnit = "global" | "instance:<directory>" | "dsh:web" | "dsh:tools"`，为每个单元维护独立单调递增修订号（如 `dsh:web` 重载不得递增 `dsh:tools` 或 `instance:*` 修订号，失败重载不递增），并在验证发布后经全局总线发射 `global.disposed` 与 `runtime.reloaded` 事件（区分单元修订号与 Home `closureVersion`）：

- **Web 与工具重载形态**：CLI `dsh-mount` 可通过 `DshWebColdReload` 与 `spawnDetachedWebChild` 拉起独立 `dsh:web` 子进程承载容器（宿主经 `node:http` 与 `ws` `noServer` → Bun 原生 WebSocket 客户端桥接 `/dsh` 并保持原始 `Host`/`Cookie`/`Origin` 与文本/二进制帧类型，拒绝 upgrade 前不提前回 101）并在成功时广播 `runtime.reloaded("dsh:web")`；Desktop sidecar 当前在自身 `utilityProcess` 进程内直接挂载 `bootDshWeb`，不派生子进程冷重载；`dsh:tools` 保持进程内无会话执行。前端收到 `runtime.reloaded` 时刷新主 bootstrap 查询（`dsh-surface.tsx` 依赖 `serverHealthKey` 变化重算入口）。

## Data and State Model

| State | Location | Owner | Lifecycle & Rules |
| --- | --- | --- | --- |
| 运行时闭包与清单锁 | `$WOPAL_HOME/dsh/{staging,closures/<fingerprint>,locks/{materialize.lock,plugins.lock}}` | `ellamaka-cordis` | 指纹命中复用，校验完整后进驻；`packages/ellamaka-cordis/generated/` 存源码清单与锁 |
| 受管理 Node 运行时 | `$WOPAL_HOME/dsh/{cache/node,runtime/node}` | `managed-node` | CLI Web PTC 使用的 Node `24.21.0` 本地缓存与运行目录 |
| 唯一 Home 与代际锁 | `$WOPAL_HOME/dsh/{home,backups/<ts>,state/{current.json,managed,home.lock}}` | `ellamaka-cordis` | 单向升代锁保护，仅存最新 3 份切代备份；用户补丁落于 `home/profiles/<profile>/cordis.patch.yml` |

## Business Rules and Failure Boundaries

- **Home 代际门禁与备份前提**：升代前必须持有排他锁并完成备份；备份或状态写盘失败拒绝激活；记录版本新于当前程序时拒绝打开；无版本 Home 须交互确认停旧进程后再接管。
- **元数据异常失败关闭**：`managed` 标记与 `state/current.json` 矛盾、缺失或损坏时禁止猜测历史，直接报未知拒绝写 Home。
- **配置重放回滚与故障隔离**：Include 修改后激活失败尝试恢复上一份补丁并复验，双双失败保留双错；任一 DSH profile 故障或激活失败仅自身降级，不阻断原生 Ellamaka 会话与工具执行（已启用 `dsh-adapter` 后工具失败不退回原生重试）。
