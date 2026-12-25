# Ellamaka 统一验证与隔离开发环境

Status: implemented

- **Class**: testing
- **Created**: 2026-12-21
- **Approved**: 2026-12-22 — Sam
- **Delivery**: direct
- **Review**: PASS — 2026-12-21
- **Verification**: PASS — 2026-12-25

## Problem

Ellamaka 已有静态门禁、分层测试与 CI，但验证命令分散，缺少统一执行入口；原有开发脚本默认使用真实用户环境，导致每次隔离验收需要重复搭建环境，不利于跨 worktree 与本体插件的反复验证，同时旧脚本积累了长期使用的功能，直接替换容易影响既有工作。本决策在 Ellamaka 仓库内统一自动化验证与可复用的命名隔离开发环境，向空间内 Gateway、Bot 的使用方式靠拢。

## Design Basis

- [现行验证设计](../../../DESIGN-testing-verification.md)及[既有测试质量与 CI 决策](./2026-11-26-test-quality-and-ci-hardening.md)：保留既有静态质量门禁、测试隔离规则及 CI 覆盖；既有测试质量与 CI 决策全部继续有效，不被本决策替代。
- [Ellamaka 主设计](../../../DESIGN.md)及[工程守则](../../../../AGENTS.md)：保持 `WOPAL_HOME`、空间探测、插件加载与脚本/包的职责边界。
- [空间与 Setup](../../../DESIGN-wopalspace.md)、[配置](../../../DESIGN-config-engine.md)、[Desktop](../../../DESIGN-desktop.md)、[DSH](../../../DESIGN-dsh.md)：复用既有注册、装配、配置与跨进程保护契约；仅改变命名开发入口及本地开发显式 `WOPAL_HOME` 锁定规则，打包版与未显式指定 `WOPAL_HOME` 的开发启动保持原有行为。
- [本体装配设计](../../../../../../.wopal/docs/DESIGN-assembly.md)与[本体分发设计](../../../../../../.wopal/docs/DESIGN-distribution.md)：保留独立能力池、注册空间分支与稀疏装配契约；候选检出是隔离环境内明确、暂时的验证操作。
- [空间测试规则](../../../../../../.wopal/rules/testing.md)：按改动影响选择最低成本的充分验证，自动化与真实环境验收分开。

## Decision

本决策仅变更 Ellamaka 仓库：不修改 Gateway、Bot、Wopal CLI 或生产本体，不新增面向正式产品的 HTTP/SDK/CLI 包装或自动业务场景推断。

### 统一自动化验证入口

验证层级保持 L0 静态与质量门禁、L1 单元、L2 集成、L3 自动化端到端、L4 真实隔离开发环境验收。程序只执行显式指定的检查，不从 Git diff 自动推断业务场景。统一入口 `scripts/ci/verify.sh` 调用 `packages/opencode/script/verify.ts`：

| Command | Behavior |
| --- | --- |
| `--list` | 列出支持的命令、测试包及分层组合、全量检查内容与必要环境准备。 |
| `gate` | 执行全仓 L0 门禁（`lint`、`format:check`、`typecheck`、CSS、`check:test-isolation`），不自动修复或修改基线。 |
| `check --package <name> --layer <unit\|integration\|e2e>` | 执行显式指定的包和层级，支持根 runner 的 `all` 语义；不支持的组合非零退出。 |
| `e2e` | 执行 Runtime 与 App 端到端套件，使用独立受控环境。 |
| `full` | 执行全量自动化检查（`gate`、门禁测试、所有包 `test:ci`、根脚本测试、测试顺序隔离、DSH 冷进程回归、E2E 及适用宿主的 DSH 工具测试）。 |

检查结果区分 `PASS` / `FAIL` / `BLOCKED` / `N/A`，仅选定范围内所有必需检查实际执行并通过时退出 0。`bun run ci:local` 保留为兼容入口并复用同一全量定义，移除 macOS 沙箱内通过 `launchctl submit` 脱离沙箱重跑的分支；必需系统沙箱无法建立时直接返回 `BLOCKED` 并退出非零。

### 自动化测试运行隔离

App Playwright 每次运行分配独立临时资源与回环端口，同源配置 mock 路由及代理目标，禁止连接日常开发或生产服务；默认不复用现有服务器，本地与 CI 均不自动重试，报告、JUnit、trace 与失败截图按运行独立保存，结束时按归属清理并核实无残留。测试子进程使用仓外临时根。

### 命名隔离开发环境与目录

`scripts/dev.sh` 管理保存于 `.wopal-space/envs/ellamaka/<name>/`（默认 `dev`）的命名隔离环境，独立于源码 checkout，所有已注册 Ellamaka worktree 解析到同一环境根。环境名首字符为 ASCII 字母或数字，后续允许字母、数字、下划线与连字符，拒绝大小写别名与符号链接路径。

```text
.wopal-space/envs/ellamaka/<name>/
├── wopal-home/    # 共享配置、会话、数据库及 DSH（共享诊断位于 wopal-home/logs/）
├── space/         # 独立测试空间（space/dev-space）
├── desktop/       # Electron userData / sessionData
├── logs/          # 按服务存放开发日志（web / desktop / tui）
└── runtime/       # 进程身份、端口、源码归属登记与临时恢复记录
```

### 环境初始化、固定 Home 与环境隔离

- `dev.sh init` 仅初始化基础设施，不启动服务；首次启动服务时自动执行相同初始化。初始化通过进程内调用 Ellamaka SDK 与 Setup/Space 路由建立独立 `file://` 本体 clone（禁用 `origin` push）、以 `main` 为基线创建 `space/dev-space`、写入只读读取自 `.wopal-space/envs/wopal-gateway/dev/wopal-home/gateway/config.json` 的回环 `/v1` Gateway 连接（不含密钥明文），并完成 `foundation`/`ontology`/`space` 实时校验。重复 `init` 幂等，不覆盖已有设置、数据或候选分支。
- 命名环境进程继承调用者的真实 shell 环境（`HOME`、`PATH`、git、ssh 等），不另造操作系统主目录；仅注入 `WOPAL_DEV=1`、`WOPAL_HOME`、`DSH_HOME`、`WOPAL_DEBUG_LOG_DIR`，并丢弃继承的其他 `WOPAL_*`、`DSH_*`、`ELLAMAKA_*` 以及可绕过隔离 Home 的 `OPENCODE_DB`、`OPENCODE_CONFIG`、`OPENCODE_CONFIG_CONTENT`、`OPENCODE_CONFIG_DIR`、`OPENCODE_AUTH_CONTENT`、`OPENCODE_TEST_HOME`、`OPENCODE_TEST_MANAGED_CONFIG_DIR`。Desktop 宿主环境与 `createSidecarEnv` 两层均执行相同剔除。
- 本地（`InstallationLocal`）Runtime 在 `WOPAL_DEV=1` 且显式传入 `WOPAL_HOME` 时，不依赖 Setup 完成状态即锁定该 Home，非规范绝对路径直接拒绝、不回退真实用户 Home，且 `WOPAL_DEV=1` 禁止持久化用户 shell profile。普通本地开发 Desktop（未打包且仅设 `WOPAL_DEV=1`）在登录 shell 合并时保留 `WOPAL_DEV=1`，验证显式 `WOPAL_HOME`；未显式传入且 shell 也未提供 `WOPAL_HOME` 时不写入 `env.WOPAL_HOME` 或 Sidecar 环境，维持未完成 Setup 前可选。打包版保持原有行为。

### 本体候选验证与项目开发技能

- `ontology switch <branch>` 要求全部服务停止，仅接受来源仓库已提交的分支或当前本地注册分支 `space/dev-space`（拒绝 `main`、脏树、分叉及不兼容装配）。复用 WopalSpace 通用装配函数按目标提交树重算稀疏范围与插件引用，不移动源仓或注册分支、不修改持久选择；切换期间通过 `runtime/ontology-switch.json` 保护中断恢复，失败禁止启动不完整装配。
- 仓内提供 `.agents/skills/ellamaka-dev/SKILL.md` 及 `AGENTS.md` 触发规则，明确执行环境与目标隔离环境的区分、`WOPAL_HOME` 命令级指定、CLI 版本边界与 `/skill` `/rule` `/tool` 运行实例查询方式。

### 服务管理、并发控制与 Desktop 隔离

- 统一命令：`scripts/dev.sh [--env <name>] [--worktree <path>] <web|desktop|tui|init|ontology switch|stop|restart web|status|logs|env list|env remove --confirm|help>`。`status` 与启动输出默认人类可读摘要，传 `--json` 输出结构化 JSON；子命令支持 `-h`/`--help`。
- 端口沿用旧版偏好并有界顺延：Web 优先 `4096`（backend）、`3000`（frontend）、`4100`（doc，`--with-doc`）、`9222`（cdp）；Desktop 优先 `4097`（sidecar）、`5173`（renderer）、`9222`（cdp）。`NODE_ENV === "test"` 时默认使用随机端口避免测试抢占开发端口。
- `web` 支持 `--backend-only`（与 `--cdp-debug` 互斥）与 `--with-doc`；内置轻量 watcher 仅监视后端运行时源码及其 workspace 依赖（排除 `script/`、测试与文档文件），变更时串行重载 backend 并保留 frontend；`stop`/`restart web` 先终止 watcher 再清理，`stop` 留出宽限期让 DSH 释放租约。
- `desktop` 经 `ELLAMAKA_DEV_USER_DATA`、`ELLAMAKA_DEV_SPACE`、`WOPAL_DEBUG_LOG_DIR` 与可选 `ELLAMAKA_DEV_READY_FILE` 在 Electron ready、存储、日志与单实例锁之前完成规范路径校验与隔离；`electron-vite` 通过 `ELLAMAKA_DEV_RENDERER_PORT` 启用回环 `strictPort`；默认每次重建 Sidecar 与图标，传 `--no-rebuild` 复用当前 worktree 已验证的既有产物（缺失/软链/非法产物拒绝启动）；`desktop-builds/` 在每次启动前与 `stop desktop` 时清理。
- `tui` 保留前台交互与退出码，支持 `-a`/`--attach`（Web 未启动时自动启动；若 TUI 启动失败仅清理本次自动启动的 Web 并保留日志，不影响已运行 Web；正常退出保留 Web）与 `--cwd <dir>`（默认本环境 `space/`）。
- 开发工具不设跨运行期或常驻的环境级锁：管理操作（`init`/`start`/`stop`/`restart`/`switch`/`remove`）仅在变更期间通过短时 `Flock` 原子操作锁（瞬态 `.locks`，经 `entry()` 规范目录校验，释放即移除）串行化，不跨服务运行期或 TUI 前台持有，并发冲突直接拒绝而不覆盖登记或误删资源。同一环境允许不同服务并行运行，但禁止不同源码 worktree 混合运行。
- 日志按服务存放于 `logs/<service>/`；`stop --clean-logs` 仅清理确认停止的服务专属日志，不删除共享 `wopal-home/logs/`；`env remove <name> --confirm` 校验所有权与停止状态后仅删除目标真实目录。
- 原脚本保留为 `scripts/dev-legacy.sh` 供过渡期使用，已有已安装 Desktop 调试入口 `scripts/desktop-debug.sh` 不变。

## Design Decisions

1. **采用统一入口与显式选跑，不根据 Git diff 自动推断业务场景**：脚本仅负责可靠执行明确选择的目标并如实报告 `PASS`/`FAIL`/`BLOCKED`/`N/A`，避免隐式映射表陈旧或漏测导致假通过。
2. **保留真实 shell 环境并仅剔除产品隔离覆盖变量，不另造伪 OS Home**：伪 `HOME`/`runtime/os` 会导致 DSH `local-spill-store` 警告与数百 MB 重复缓存，并破坏用户正常的 git/ssh 工具链；只剔除 `WOPAL_*`/`DSH_*`/`ELLAMAKA_*` 及 7 项会绕过隔离 Home 的 `OPENCODE_*` 变量即可兼顾隔离与可用性。
3. **短时瞬态操作锁替代常驻环境锁与 `SIGUSR2` 协调**：常驻锁与 watcher 互抢容易引发死锁或丢失变更，而完全无锁会导致并发 `start`/`stop`/`remove` 覆盖登记或误删 `desktop-builds`。瞬态 `Flock` 操作锁仅包住变更临界区、释放即清理，兼顾并发安全与低复杂度。
4. **移除 `ELLAMAKA_DEV_HOME_LOCKED` 专用标记**：改由 `InstallationLocal` + `WOPAL_DEV=1` + 显式规范 `WOPAL_HOME` 统一判定，减少冗余环境变量，并通过 Desktop `homeExplicit` 保留普通本地开发未传 `WOPAL_HOME` 时的可选语义。
5. **过渡期保留 `scripts/dev-legacy.sh`**：在不破坏旧版专属用法的前提下推进新入口独立演进，待剩余能力迁移完成后再淘汰旧脚本。

## Consequences

- 仓级开发与验证工具（`dev/`、`verify.*`、`run-tests-root.*`、`lint-gate/`、`test-isolation/`、`format/`、`ci-local.sh`）目前仍位于 `packages/opencode/script/`，处于 `.oxlintrc.json` 与 `.prettierignore` 排除范围之内，且 `dev/setup-client.ts` 直接导入 `packages/opencode/src/` 内部模块；后续拆分由独立架构提案处理。
- `scripts/dev-legacy.sh` 暂留过渡期专属模式（非隔离真实 Home、自定义 `--port`/`--app-port`、`restart backend|frontend|doc`、`stop --everywhere`、`tui -ns`），在完全迁移前需同时维护新旧入口说明。
- `packages/opencode/src/server/server.ts` 中显式 `port: 0` 仍优先尝试 `4096`（既有契约），仅在 `dev.sh` 测试模式（`NODE_ENV === "test"`）下通过默认随机端口避免测试抢占默认开发端口。
- 真实模型验证（V10）依赖已确认免费的本地 `spark-auto` 路由与用户显式授权，不纳入常规 CI；正式打包版原生启动、跨架构打包、真实双 Electron GUI 交互与 Linux 宿主探针需在对应目标平台按需验证。

## References

- [Gateway 验证设计](../../../../../../projects/wopal-gateway/docs/DESIGN-testing-verification.md)：参考统一入口和自动化与命名开发环境的分工，不复制路径到业务场景映射表。
- [Wopal Bot 工程守则](../../../../../../projects/wopal-bot/AGENTS.md)：命名隔离环境和跨 worktree 使用方式。
