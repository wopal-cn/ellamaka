# Ellamaka

> **Status**: Active
> **Updated**: 2026-12-23
> **Parent Architecture**: `../../../docs/products/wopal-space/DESIGN.md`
> **Parent Product**: `../../../docs/products/wopal-space/PRD.md`

## Project Role

Ellamaka 是 WopalSpace 的底层执行引擎、Server Host 与官方 GUI Host，围绕 OpenCode 定制演进。它拥有 Core/DSH 双核心宿主、Agent、Session、PTY、Tool 与运行时配置语义；同仓内 private `@wopal/wopalspace` 拥有 Setup、Ontology、Space 应用服务，以及开发流程记账与只读 Issue/Plan/Proposal 查询，`@wopal/ellamaka-app` 拥有 `/onboarding` 与 `/workbench` 界面及其私有 App BFF；Product 安装升级、Evolution 与 Skill 生命周期由 Wopal CLI 拥有。

依赖方向固定为 **WopalSpace → Ellamaka**：底层 Runtime domain（`ellamaka-core`、Session、Agent、PTY、Tool）不反向引入 WopalSpace 或 App BFF。对外仅发布一个平台服务 SDK（`@wopal/ellamaka-sdk`）与一个插件契约包（`@wopal/ellamaka-plugin`），私有 App BFF 契约只供 `@wopal/ellamaka-app` 内部生成客户端消费。

## Capability Scope

- **双模式配置与能力加载**：依据目录树上行探测 `.wopal/.git` 文件标识自动识别 WopalSpace 与非 WopalSpace 模式（`--disable-wopalspace` 强制回退），按空间隔离实例运行状态。
- **双核心与扩展插件**：提供原生 Session/Tool/LLM 引擎（通过 `wopal-gateway-client` 消费 Wopal Gateway `/v1`），同时可选挂载 DSH Web 容器与无会话工具容器，并对插件暴露 `@wopal/ellamaka-plugin` 扩展钩子。
- **多端交付与质检**：提供 CLI、TUI、HTTP/local SDK、Electron Desktop 壳层与 Browser Workbench，并由仓库级 Oxlint/Prettier/Test-Isolation 门禁守护工程质量。

## Module Architecture

| Module | Responsibility | Source Carrier | Sub-DESIGN |
| --- | --- | --- | --- |
| Native Runtime | 原生会话、Agent、PTY、Tool、LLM、能力发现、指令加载与品牌基础 | `packages/ellamaka-core/`, `packages/ellamaka-brand/`, `packages/opencode/src/`, `packages/ellamaka-llm/`, `packages/wopal-gateway-client/`, `packages/effect-drizzle-sqlite/`, `packages/http-recorder/`, `packages/opencode/src/pty/`, `packages/opencode/src/permission/index.ts`, `packages/opencode/src/cli/cmd/tui/`, `packages/ellamaka-core/src/session-settings.ts`, `packages/opencode/src/session/instruction.ts`, `packages/opencode/src/session/tools.ts` | [DESIGN-runtime.md](./DESIGN-runtime.md) |
| Config Consumption | 三层配置合并、`wopal.pluginConfig` 整表交付、`config-v2` 与 Gateway 连接持久化 | `packages/opencode/src/config/`, `packages/opencode/src/server/routes/instance/httpapi/groups/config.ts`, `packages/wopalspace/src/product-settings.ts`, `packages/ellamaka-desktop/src/main/shell-env.ts`, `packages/ellamaka-core/src/gateway-settings.ts`, `packages/opencode/src/wopal/gateway-management.ts` | [DESIGN-config-engine.md](./DESIGN-config-engine.md) |
| Desktop Host & Sidecar | Electron 主进程、Host Environment 解析、SidecarSupervisor、共享 PTY 宽限生命周期与桌面窗口 | `packages/ellamaka-desktop/` | [DESIGN-desktop.md](./DESIGN-desktop.md) |
| Release & Distribution | CLI/Desktop 产品发布、SemVer、R2 manifest、不可变提交与清理 | `packages/ellamaka-release/`, `packages/ellamaka-cli/`, `.github/workflows/publish-ellamaka-cli.yml`, `.github/workflows/publish-ellamaka-desktop.yml`, `.github/workflows/cleanup-releases.yml` | [DESIGN-distribution.md](./DESIGN-distribution.md) |
| DSH Integration | 统一 DSH Bridge、闭包、Home、Web 与无会话 Tools、沙箱与权限 | `packages/ellamaka-cordis/src/runtime/`, `packages/ellamaka-cordis/package.json`, `packages/ellamaka-cordis/generated/`, `packages/ellamaka-cordis/script/`, `packages/ellamaka-cordis/dsh-home-generations.json`, `packages/ellamaka-cordis/src/index.ts`, `packages/ellamaka-cordis/src/hub.ts`, `packages/opencode/src/core/preparation.ts`, `packages/opencode/src/core/embedded-pnpm.ts`, `packages/opencode/src/cli/cmd/dsh-mount*.ts`, `packages/opencode/src/cli/cmd/dsh-official.ts`, `packages/opencode/src/cli/cmd/dsh-migration.ts`, `packages/opencode/src/cli/cmd/dsh-dump-config.ts`, `packages/opencode/src/cli/cmd/dsh-web-child*.ts`, `packages/opencode/src/workbench/dsh-release-notice.ts`, `packages/ellamaka-cordis/src/dsh-web.ts`, `packages/ellamaka-cordis/src/dsh-virtual-webserver.ts`, `packages/ellamaka-cordis/src/plugins/`, `packages/dsh-llm-wopal-gateway/`, `packages/opencode/src/cli/cmd/dsh-plugin.ts`, `packages/ellamaka-desktop/src/main/dsh-plugin-watcher.ts`, `packages/ellamaka-cordis/src/dsh-adapter/`, `packages/ellamaka-cordis/src/runtime/tools-profile.ts`, `packages/ellamaka-cordis/src/runtime/profile-resources.ts` | [DESIGN-dsh.md](./DESIGN-dsh.md) |
| Public SDK & Plugin Contract | `@wopal/ellamaka-sdk`（HTTP/local transport）与 `@wopal/ellamaka-plugin` 契约 | `packages/sdk/js/`, `packages/plugin/`, `packages/opencode/migration/20261129050933_session-settings/`, `packages/opencode/src/server/routes/instance/httpapi/groups/session.ts`, `packages/opencode/src/server/routes/instance/httpapi/handlers/session.ts` | [DESIGN-ellamaka-sdk.md](./DESIGN-ellamaka-sdk.md) |
| Logging Architecture | 角色分域日志路由、保留修剪、`TRACE` 类别注册与脱敏边界 | `packages/ellamaka-core/src/util/log.ts`, `packages/ellamaka-core/src/effect/logger.ts`, `packages/ellamaka-cordis/src/log-bridge.ts`, `packages/opencode/src/cli/log-level.ts` | [DESIGN-logging.md](./DESIGN-logging.md) |
| Official App & BFF | 共享 Browser/Desktop 入口、Onboarding、Workbench 与 App 私有 BFF | `packages/ellamaka-app/src/pages/onboarding/`, `packages/ellamaka-app/src/startup-gate.tsx`, `packages/ellamaka-app/src/entry-route.ts`, `packages/ellamaka-app/src/pages/workbench/`, `packages/ellamaka-app/src/pages/session/`, `packages/ellamaka-app/src/context/local.tsx`, `packages/ellamaka-app/src/context/model-variant.ts`, `packages/opencode/src/server/routes/instance/httpapi/groups/workbench.ts`, `packages/ellamaka-app/src/components/settings-gateway.tsx`, `packages/ellamaka-app/src/components/prompt-input.tsx`, `packages/ellamaka-app/src/components/prompt-input/`, `packages/ellamaka-app/`, `packages/ui/`, `patches/virtua@0.49.1.patch` | [DESIGN-app.md](./DESIGN-app.md) |
| Testing and Verification | 统一验证、命名隔离开发环境、分层测试、隔离门禁与 CI | `scripts/dev.sh`, `scripts/dev-legacy.sh`, `scripts/ci/verify.sh`, `scripts/desktop-debug.sh`, `packages/opencode/script/verify.ts`, `packages/opencode/script/dev/`, `packages/opencode/script/lint-gate/`, `packages/opencode/script/format/`, `packages/opencode/script/test-isolation/`, `packages/ellamaka-core/test/lib/`, `**/bunfig.toml`, `packages/ellamaka-app/script/check-test-order-isolation.ts`, `.oxlintrc.json`, `.prettierignore`, `.ci/oxlint-baseline.json`, `.ci/test-isolation-baseline.json`, `.husky/pre-commit`, `.github/workflows/ci.yml`, `packages/opencode/script/ci-local.sh`, `packages/opencode/script/run-tests-root.ts`, `packages/opencode/script/run-tests.ts` | [DESIGN-testing-verification.md](./DESIGN-testing-verification.md) |
| WopalSpace Application Domain | private `@wopal/wopalspace` 的 Setup、Ontology（含来源链与同步事务）、Space 业务实现，以及开发流程与只读查询 | `packages/wopalspace/src/`, `packages/opencode/src/wopal/setup-host.ts`, `packages/opencode/src/wopal/wopal-space-host.ts`, `packages/opencode/src/server/routes/instance/httpapi/handlers/wopal-space.ts` | [DESIGN-wopalspace.md](./DESIGN-wopalspace.md) |

### Inter-Module Collaboration and Core Flows

```text
                    Ellamaka Server Host
                             │
            ┌────────────────┴────────────────┐
            ▼                                 ▼
   Public Platform API                 Official App BFF
   (Runtime + WopalSpace)              (App 私有工作台投影)
            │                                 │
  @wopal/ellamaka-sdk              @wopal/ellamaka-app
   /http (Web/Desktop)               internal BFF client
   /local (Wopal CLI Worker)
```

Server 组合根在同一监听进程挂载 Public Platform API 与 Official App BFF（两套 OpenAPI 边界独立，详细分层见 [DESIGN-ellamaka-sdk.md](./DESIGN-ellamaka-sdk.md)）。Browser 与 Desktop 共用 `@wopal/ellamaka-sdk/http` 与私有 BFF；Wopal CLI 的 Ontology/Space 操作消费 `@wopal/ellamaka-sdk/local` Worker。独立演进以 `main` 为主线，OpenCode 安全修补或特性从工作区 `labs/ref-repos/opencode/` 手工审校引入。

## Brand and Release Packages

| Package | Responsibility | Consumers |
| --- | --- | --- |
| `@wopal/ellamaka-brand` | 品牌常量（`BINARY_NAME`、`BINARY_TITLE`、`VERSION_PREFIX`、`CHANNEL_RELEASE`/`DEV`、`UI_UPSTREAM_URL: null`）、logo/wordmark、TUI tips 与纯目录空间探测（`detect.ts`） | `opencode` 运行时通过包导出消费；`ellamaka-release` 构建期读取品牌常量 |
| `@wopal/ellamaka-release` | 构建编排（`src/cli/build.ts`）、渠道解析、发布身份模型（`src/identity.ts`）、manifest 生成与清理 | CI workflow、`scripts/build.sh`；`opencode` 仅经 `debug release-info` 消费身份结构 |

本地 SQLite 存储按通道落为 `ellamaka.db`（`stable`/`beta`）或 `ellamaka-<channel>.db`，shell PATH 注释标识 `# ellamaka`。`.opencode/`（非 WopalSpace 能力扫描）与 `opencode-clipboard.png` / `ProviderID.opencode` 保留兼容标识；Server mDNS 广播（`server/mdns.ts`）默认服务域名当前仍为 `opencode.local`。

## Space Detection and Configuration Contract

### Space Detection Contract

`packages/ellamaka-brand/detect.ts` 从 `cwd` 向上查找 `.wopal/.git`：仅当其为**文件**（ontology worktree 标记）时返回所在目录为 `wopalSpaceRoot`，触及用户 Home 目录即停止（返回 `undefined`）。

- **实例隔离**：CLI 映射 `WOPAL_SPACE`/`WOPAL_SPACE_ROOT` 供单进程命令消费（支持 `--disable-wopalspace` 关闭），而 Server/sidecar 中间件先清除继承环境变量，再按每次请求的 `directory` 独立探测空间根；插件通过 `PluginInput.wopalSpaceRoot` 获取自身空间归属。

### Configuration Contract

General（`$WOPAL_HOME/general_tasks/...`）与 WopalSpace 实例共享 `wopal.pluginConfig` 基线与统一引擎配置加载；其它非 WopalSpace 实例保持 OpenCode 兼容插件配置与沙箱契约（配置消费与 `config-v2` 详则见 [Config Consumption](./DESIGN-config-engine.md#layered-configuration-assembly)）：

| Priority (Low → High) | Source | Notes |
| --- | --- | --- |
| 内置默认 | `ellamaka` built-in | 含 `wopal.pluginConfig["dsh-adapter"].sandbox` 默认值 |
| 用户全局 | `$WOPAL_HOME/config/settings.jsonc` | 所有 General 与 Space 实例共享的全局设置 |
| 空间公共 / 本地 | `<space>/.wopal/config/{settings,settings.local}.jsonc` | 仅 WopalSpace 加载；public 只读，local 私有覆盖（另有 `settings.json` 兼容） |
| 显式文件与前端覆盖 | `OPENCODE_CONFIG`、Agent frontmatter、`OPENCODE_CONFIG_CONTENT`、`OPENCODE_PERMISSION` | 兼容环境变量沿用 `OPENCODE_*` 前缀；系统托管配置位于 `managedDir/opencode.json[c]` |

非 WopalSpace 模式从 `$WOPAL_HOME/config/settings.jsonc` 读取全局产品设置，同时经 `OPENCODE_CONFIG`、capability directories（仅扫描 `command`/`agent`/`mode`/`plugin` 能力而不自动加载目录下 `opencode.json[c]`）与 `OPENCODE_CONFIG_CONTENT` 解析配置。本地插件依赖安装（安装 `plugin/*/package.json` 依赖）目前仅在 `spaceRoot` 存在时对 `[wopalHome, spaceRoot/.wopal]` 执行，非 WopalSpace 模式仅通过 `prepareCompatibilityDirectory` 准备 `@wopal/ellamaka-plugin` 兼容依赖。

### External Capability Directories and Ontology Loading

- **外部目录策略**：WopalSpace 模式下禁用 `.claude/`，保留 `.agents/`（空间 `<space>/.wopal/skills/` 优先级高于全局与 `.agents/`）；非 WopalSpace 模式依次加载 `.opencode/`、`~/.opencode/`、`~/.config/opencode/` 并最后叠加 `$WOPAL_HOME/` 全局能力。
- **本体资产映射**：`.wopal/commands/`（可覆盖内置命令，WopalSpace 下将 TUI `/help` 让渡给服务端命令）、`.wopal/agents/`、`.wopal/plugins/`、`settings.jsonc`、`skills/`（全局与空间合并）、`rules/`（`packages/opencode/src/rule/` 扫描 `**/*.{md,mdc}`）。加载后在执行 `server()` 前由 `deduplicateLoadedPluginsByRuntimeId()` 按后加载优先原则按 runtime ID 去重。
- **TUI 配置与主题**：仅在启用 WopalSpace 模式时将目录级 TUI 配置列表收窄为 `[Global.Path.config]` 并结合 `<space>/.wopal/config/{settings.jsonc,settings.json,settings.local.jsonc}`；非 WopalSpace 模式仍迁移扫描 `~/.config/opencode/` 与 `OPENCODE_TUI_CONFIG` / 项目 `tui.json[c]`。自定义主题扫描除 `Global.Path.config` 与 `.wopal/config/themes` 外，仍沿用 `.opencode/themes` 上行扫描。

## Capability Discovery and Runtime Contracts

能力发现接口与运行时权限过滤严格分离。原生会话、工具、动态授权规则、目录指令加载与插件调用边界详见 [Native Runtime](./DESIGN-runtime.md#capability-discovery-and-runtime-contracts)。

## Technical Stack Choices

| Domain | Choice | Rationale | Boundary |
| --- | --- | --- | --- |
| Runtime & language | Bun + TypeScript + Effect | 统一 CLI、HTTP Server、SDK 与包脚本技术栈 | 编译制品经 `/$bunfs` 运行，禁止退回包名解析内部依赖 |
| Persistence | SQLite + Drizzle + JSONC | 会话与指标用结构化库，设置保留用户注释 | 配置写入口经受控 JSONC writer，不破坏未涉字段 |
| Web & Desktop UI | SolidJS (`ellamaka-app`) + Electron (`ellamaka-desktop`) | 共享前端代码覆盖浏览器与桌面窗口 | 主进程管理生命周期与受控 IPC，Render 用 SDK/BFF |
| Model Routing | `@wopal/wopal-gateway-client` + `@wopal/ellamaka-llm` + `dsh-llm-wopal-gateway` | 原生与 DSH 共用同源网关目录契约与适配器 | 客户端保守处理未知容量/模态，不替网关猜测能力 |

## Interfaces and Contracts

- **Global Gateway 连接消费**：Native 与 DSH 共用网关目录和连接事实；模型执行、参数与错误契约见 [Native Runtime](./DESIGN-runtime.md#interfaces-and-contracts) 和 [DSH Web](./DESIGN-dsh.md#wopal-gateway-provider)。
- **Onboarding & Setup**：`/onboarding` 由 `@wopal/wopalspace/setup` 驱动并挂载在同一 Server 上（`wopal setup` 仅负责启动与打开网页入口），详细时序见 [Onboarding](./DESIGN-app.md#application-startup-gate)。
- **Web UI (`ellamaka-app`)**：同时承载配置期 `/onboarding` 与运行期 `/workbench`，源码演进基于工作区只读参考 `labs/ref-repos/opencode/packages/app` 独立维护，前端界面规范见 [DESIGN-app.md](./DESIGN-app.md#shell-architecture-and-routing)。

## Core Readiness and Preparation

`@wopal/ellamaka-core` 提供 single-flight 级别状态检查（`inspect`）与资源准备（`prepare`），`READY | NEEDS_PREPARATION | PREPARING | BUSY | DEGRADED` 状态通过 `CorePreparationEvent` 上报，且 `/global/health` 独立报告 `dsh.web` 与 `dsh.tools` 激活态；运行时单元变更经 `runtime-reload.ts` 与 `global.disposed` / `runtime.reloaded` 广播（CLI `dsh-mount` 支持独立 web 子进程冷启动，Desktop sidecar 当前在进程内挂载 Web 容器）。详细信息与 DSH 四条跨核心边界（独立 Web 与无会话 Tools 容器、互不重叠会话域、共享唯一 `$WOPAL_HOME/dsh/home` 与 `closureVersion` 门禁、严格从当前闭包解析插件且 `ellamaka run` 永禁 DSH）见 [DSH Base](./DESIGN-dsh.md#core-readiness-and-preparation)、[DSH Web](./DESIGN-dsh.md#cli-contract) 与 [DSH Tools](./DESIGN-dsh.md#tool-container)。

## Data and State Model

| State | Location | Owner | Lifecycle & Rules |
| --- | --- | --- | --- |
| 用户全局产品配置 | `$WOPAL_HOME/config/settings.jsonc` | `@wopal/wopalspace` / Config | 保存 `wopal.*` 与用户默认；WopalSpace 公共配置只读，私有覆盖落 `settings.local.jsonc` |
| 主数据库与 Auth | `$WOPAL_HOME` 存储目录 | `ellamaka-core` / Auth | 按 release channel 区分库名；Gateway 凭据仅走 Auth 服务写入 |
| DSH 闭包、唯一 Home 与备份 | `$WOPAL_HOME/dsh/{store,closures,home,state}` 与 `$WOPAL_HOME/backups/dsh/` | `ellamaka-cordis` | 内置 `pnpm@11.28.5` 共享存储 + 版本键闭包、单向升代、迁移回滚备份与 `migrating` 状态保护 |
| 日志与测试基线 | `$WOPAL_HOME/logs/` / `<space>/.wopal-space/logs/` | `ellamaka-core` logger | 角色分域、有界轮转、严格脱敏；质量门禁见 [DESIGN-testing-verification.md](./DESIGN-testing-verification.md) |

## Business Rules and Failure Boundaries

- **领域依赖单向性**：底层 Runtime（`ellamaka-core`、Session、Agent、PTY、Tool）禁止反向依赖 `@wopal/wopalspace` 或 `@wopal/ellamaka-app`；App BFF 只能在 Server composition 组合事实，不得进入公开 `@wopal/ellamaka-sdk` exports。
- **多目录实例隔离**：Server/sidecar 按每次请求的 `directory` 独立探测 `wopalSpaceRoot` 并清空继承变量；被动读取配置或查询树不隐式启动目录实例。
- **能力发现与授权分离**：`GET /skill`、`GET /rule`、`GET /tool` 只返回全量发现列表，不过滤权限；工具与权限评估始终走运行时过滤与 `agent → session → plugin` 的 LAST-wins 规则合并。
- **认证与 DSH 失败边界**：Server 默认监听回环，配置密码后 `/dsh` 使用独立签名 HttpOnly cookie 与 Origin/Host 校验；`ellamaka run` 永远保持 native-only，Tools profile 加载失败保留 Native Tools，一旦 `dsh-adapter` 生效后工具失败直接返回而不转回原生重试。
- **生成 SDK 一致性**：公共接口与 BFF 变更后必须整组重新生成并校验类型与运行时参数映射层，禁止手改生成物。

## References

| Document | Purpose |
| --- | --- |
| `../../../projects/wopal-cli/docs/DESIGN.md` | `wopal-cli` 对 `ellamaka` 发布与局部 SDK 的消费契约 |
