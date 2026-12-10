# Ellamaka

> **Status**: Active
> **Updated**: 2026-12-10
> **Parent Architecture**: `../../../docs/products/wopal-space/DESIGN.md`
> **Parent Product**: `../../../docs/products/wopal-space/PRD.md`

## Role

ellamaka 是 OpenCode fork，是 WopalSpace 的底层执行引擎、Server host 与官方 GUI host。它拥有 Core/DSH、Agent、Session、PTY、Tool 和 Runtime 配置语义；private `@wopal/wopalspace` 拥有 Setup、Ontology、Space application 业务；`@wopal/ellamaka-app` 拥有官方 Onboarding/Workbench 产品体验及其 App BFF。Product 安装/update、Evolution 与 Skill Lifecycle 继续由 Wopal CLI 拥有。

领域依赖方向固定为 **WopalSpace → Ellamaka**：`ellamaka-core`、Session、Agent、PTY、Tool 等底层 Runtime domain 不反向 import WopalSpace。Server composition root 可以同时挂载 Public Platform API 与 Official App BFF；App BFF 可以组合 Runtime 和 private WopalSpace facts，但不改变底层 domain 的依赖方向。

对外只发布一个 platform service SDK：`@wopal/ellamaka-sdk`。它只承载可复用的 Runtime 与 WopalSpace public contract。官方 App 的 BFF contract 由 `@wopal/ellamaka-app` 私有拥有，不进入公开 SDK 或其 SemVer。

## Unified Capability Architecture

```text
                    Ellamaka Server host
                           │
          ┌────────────────┴────────────────┐
          │                                 │
          ▼                                 ▼
 Public Platform API                 Official App BFF
          │                                 │
   ┌──────┴──────┐                  @wopal/ellamaka-app
   ▼             ▼                    private client
Runtime     private @wopal/wopalspace
Session     Setup / Ontology / Space
Agent
PTY
Tool

Public Platform API -> @wopal/ellamaka-sdk -> third-party / Browser / Desktop
Wopal CLI Ontology/Space -> @wopal/ellamaka-sdk/local -> Worker -> app.fetch(Request)
Official App BFF -> ellamaka-app internal generated client only
```

同一个 Server 同时承载 Public Platform API 与 Official App BFF，但两者的发布边界独立：前者由 `@wopal/ellamaka-sdk` 从 HttpApi/OpenAPI 生成唯一的公开 client model，后者只给 `ellamaka-app` 生成私有 client。Browser 与 Desktop 对通用 Runtime/WopalSpace 能力走公开 SDK，官方 Onboarding/Workbench 的跨领域投影走私有 BFF client；private `@wopal/wopalspace` 不发布，Server composition 直接调用它，local SDK artifact 在构建时组装所需实现。

GUI Onboarding 与 Workbench 同属 `@wopal/ellamaka-app`，前者是配置阶段、后者是运行阶段；Setup 业务归 private WopalSpace，Workbench 的产品投影归 App BFF。基础 Runtime 与 WopalSpace application 都不调用 Wopal CLI subprocess：CLI 对基础 Ontology/Space 操作消费统一 SDK，同时自己实现 Product/Evolution/Skill/Plan 领域，Evolution 完整流程在 CLI 本机执行。

## Module Architecture

本节索引全部子模块设计及其代码归属前缀（`Source Carrier`），供跨模块排障与文档同步校验使用。

| Module                        | Responsibility                                                                | Source Carrier                                                                                                                                                                                                               | Sub-DESIGN                                                                 |
| ----------------------------- | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Core Runtime, Brand & Engine  | 原生会话、Agent、PTY、Tool、LLM 协议、插件装配、共享原语与品牌常量            | `packages/ellamaka-core/`, `packages/ellamaka-brand/`, `packages/opencode/src/`, `packages/ellamaka-llm/`, `packages/wopal-gateway-client/`, `packages/effect-drizzle-sqlite/`, `packages/http-recorder/`, `packages/ui/`                                               | `./DESIGN.md`                                                              |
| Config Consumption            | 三层配置合并、`wopal.pluginConfig` 整表交付与 `config-v2` 窄契约              | `packages/opencode/src/config/`, `packages/opencode/src/server/routes/instance/httpapi/groups/config.ts`, `packages/wopalspace/src/product-settings.ts`                                                                      | [DESIGN-config-engine.md](./DESIGN-config-engine.md)                       |
| Desktop Host & Sidecar        | Electron 主进程、Host Environment 解析、SidecarSupervisor 与桌面窗口生命周期  | `packages/ellamaka-desktop/`                                                                                                                                                                                                 | [DESIGN-desktop.md](./DESIGN-desktop.md)                                   |
| Release & Distribution        | CLI/Desktop 产品发布、SemVer、R2 manifest、不可变提交与清理                   | `packages/ellamaka-release/`, `packages/ellamaka-cli/`                                                                                                                                                                       | [DESIGN-distribution.md](./DESIGN-distribution.md)                         |
| DSH Base & Closure            | DSH 闭包物化、Home 版本锁与切代备份、ProfileRuntime 生命周期                  | `packages/ellamaka-cordis/src/runtime/`                                                                                                                                                                                      | [DESIGN-dsh-base.md](./DESIGN-dsh-base.md)                                 |
| DSH Web Profile               | DSH Web 容器、VirtualWebServer、插件供应链、声明式 preset 与 Gateway 适配     | `packages/ellamaka-cordis/src/dsh-web.ts`, `packages/ellamaka-cordis/src/dsh-virtual-webserver.ts`, `packages/ellamaka-cordis/src/plugins/`, `packages/dsh-llm-wopal-gateway/` | [DESIGN-dsh-web.md](./DESIGN-dsh-web.md)                                   |
| DSH Tool Container            | `ellamaka-tools` 无会话容器、内置 `dsh-adapter` 工具投影与沙箱边界            | `packages/ellamaka-cordis/src/dsh-adapter/`                                                                                                                                                                                  | [DESIGN-ellamaka-tools.md](./DESIGN-ellamaka-tools.md)                     |
| Public SDK & Plugin Contract  | `@wopal/ellamaka-sdk`（HTTP/local transport）与 `@wopal/ellamaka-plugin` 契约 | `packages/sdk/js/`, `packages/plugin/`, `packages/opencode/migration/20261129050933_session-settings/`, `packages/opencode/src/server/routes/instance/httpapi/groups/session.ts`, `packages/opencode/src/server/routes/instance/httpapi/handlers/session.ts`                                                                                                                                                                                       | [DESIGN-ellamaka-sdk.md](./DESIGN-ellamaka-sdk.md)                         |
| Instruction Loading           | 会话基线规范、目录级 `AGENTS.md` 挂载、修改前拦截与压缩后恢复                 | `packages/opencode/src/session/instruction.ts`, `packages/opencode/src/session/tools.ts`                                                                      | [DESIGN-instruction-loading.md](./DESIGN-instruction-loading.md)           |
| Logging Architecture          | 角色分域日志路由、保留修剪、`TRACE` 类别注册与脱敏边界                        | `packages/ellamaka-core/src/util/log.ts`, `packages/ellamaka-core/src/effect/logger.ts`, `packages/ellamaka-cordis/src/log-bridge.ts`, `packages/opencode/src/cli/log-level.ts`                                              | [DESIGN-logging.md](./DESIGN-logging.md)                                   |
| Onboarding & Setup            | `/onboarding` 初始化流程、`wopal setup` 启动器与 Home 绑定生命周期            | `packages/wopalspace/src/setup/`, `packages/ellamaka-app/src/pages/onboarding/`                                                                                                                                              | [DESIGN-onboarding.md](./DESIGN-onboarding.md)                             |
| Quality Gates                 | lint、格式化、CSS 门禁、测试隔离基座与 TISO 规则、收缩基线、提交钩子与夜间 CI 覆盖 | `packages/opencode/script/lint-gate/`, `packages/opencode/script/format/`, `packages/opencode/script/test-isolation/`, `packages/ellamaka-core/test/lib/`, `packages/ellamaka-app/script/check-test-order-isolation.ts`, `.oxlintrc.json`, `.prettierignore`, `.ci/oxlint-baseline.json`, `.ci/test-isolation-baseline.json`, `.husky/pre-commit`, `.github/workflows/ci.yml`, `packages/opencode/script/ci-local.sh` | [DESIGN-quality-gates.md](./DESIGN-quality-gates.md)                       |
| WopalSpace Application Domain | private `@wopal/wopalspace` 的 Setup、Ontology 与 Space 业务实现              | `packages/wopalspace/src/`                                                                                                                                                                                                   | [DESIGN-wopalspace.md](./DESIGN-wopalspace.md)                             |
| Ontology Synchronization      | Ontology source-chain 状态模型、同步事务与 history reconciliation             | `packages/wopalspace/src/ontology/sync.ts`                                                                                                                                                                                   | [DESIGN-wopalspace-ontology-sync.md](./DESIGN-wopalspace-ontology-sync.md) |
| Workbench UI & App BFF        | Official Workbench 工作台、Chat 时间线、会话模型选择、PTY 宽限重连与 App BFF  | `packages/ellamaka-app/src/pages/workbench/`, `packages/ellamaka-app/src/pages/session/`, `packages/ellamaka-app/src/context/local.tsx`, `packages/ellamaka-app/src/context/model-variant.ts`, `packages/opencode/src/server/routes/instance/httpapi/groups/workbench.ts`, `packages/ellamaka-app/src/components/settings-gateway.tsx`, `packages/ellamaka-app/src/components/prompt-input.tsx`, `packages/ellamaka-app/src/components/prompt-input/`, `packages/ellamaka-core/src/session-settings.ts`, `packages/opencode/src/cli/cmd/tui/` | [DESIGN-workbench.md](./DESIGN-workbench.md) |

## Brand and Release Packages

ellamaka 的品牌身份与构建发布分属两个包，沿运行时/构建期边界划分：

| 包                                                        | 职责                                                                                                                                                                                                                   | 消费方                                                                                              |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `@wopal/ellamaka-brand`（`packages/ellamaka-brand/`）     | 品牌真相源：branding 常量（BINARY_NAME、BINARY_TITLE、channel 常量、UI_UPSTREAM_URL）、logo/wordmark、TUI tips、WopalSpace 目录检测                                                                                    | opencode 运行时（全部走包路径 import）；`ellamaka-release` 构建期（读 BINARY_NAME/CHANNEL_RELEASE） |
| `@wopal/ellamaka-release`（`packages/ellamaka-release/`） | 构建与发布唯一枢纽：构建编排（`src/cli/build.ts`）、构建期版本/渠道解析（`src/build-env.ts`）、发布身份模型（`src/identity.ts`）、构建目标矩阵、release context、manifest、gitee、cleanup、inventory、release identity | 构建脚本与 CI workflow；`opencode` 的 release-info 命令运行时读取 identity 模型                     |

边界纪律：

- 运行时（opencode）只依赖 `ellamaka-brand`；对 `ellamaka-release` 的唯一运行时依赖是 `identity` 模型（`ellamaka debug release-info`），该模型是构建期与运行期共享的纯数据契约，位于 release 包是因为它的 schema 与 manifest/构建流水线同源演进。
- `ellamaka-release` 不被任何运行时热路径引用；它依赖 `ellamaka-brand`（构建期读品牌常量），方向单一，无环。
- 品牌常量消费一律走包路径 `@wopal/ellamaka-brand/branding` 等导出，禁止相对路径跨包引用。

## Brand Identity

产品可见身份全部由 `@wopal/ellamaka-brand` 定义，源码不硬编码品牌值。品牌常量（CLI 命令名、界面标题、channel、UI 代理域名）、logo 字模、wordmark 与 TUI tips 都在该包里；构建期如何注入、channel 与版本身份如何对应，见 [Distribution](./DESIGN-distribution.md)。

产品落到用户文件系统的名字也用品牌值：数据库为 `ellamaka.db`（按 channel 区分时带后缀），shell 启动文件里的 PATH 标记写 `# ellamaka`，卸载时凭这条标记识别本产品的 PATH 段，mDNS 默认域名 `ellamaka.local` 同样由品牌名派生。

少数路径保留上游 `opencode` 命名是有意的：`.opencode/` 是 OpenCode 兼容的能力扫描目录，`opencode.json` / `opencode.jsonc` 是非 WopalSpace 模式的兼容读取入口，`opencode-clipboard.png` 与 `ProviderID.opencode` 是内部标识。这两类之外，用户可见名称一律使用 ellamaka。

## Configuration Contract

Ellamaka 运行时包含两种模式：

- **非 WopalSpace**：当前 instance 没有 `wopalSpaceRoot`。配置入口由 WOPAL_HOME 所有，capability loading 保持 OpenCode-compatible 的目录发现和覆盖机制，并在末层叠加 WOPAL_HOME 全局能力。
- **WopalSpace**：当前 instance 的 `wopalSpaceRoot` 是空间根。当前 directory 可以是空间根或其任意子目录，配置和能力始终从这个根加载。

Workbench 管理的 General 与 WopalSpace Instance 共享同一套 `wopal.pluginConfig` 产品级基线。General/Assistant 的 `$WOPAL_HOME/general_tasks/...` Instance 合并 Ellamaka 内置插件默认值与 `$WOPAL_HOME/config/settings.jsonc`；WopalSpace Instance 在同一基线上再叠加 Space public / Space local 两层覆盖。其它 OpenCode-compatible 非 WopalSpace Instance 保持兼容配置链，不因 Workbench 的沙箱默认值改变行为。

WopalSpace 模式下配置加载优先级（低→高）：

| 层级                 | 来源                                                                          |
| -------------------- | ----------------------------------------------------------------------------- |
| Built-in defaults    | ellamaka 内置                                                                 |
| Global config        | `$WOPAL_HOME/config/settings.jsonc`                                           |
| Space settings       | `<space>/.wopal/config/settings.jsonc` → `ellamaka` 段与 `wopal.pluginConfig` |
| Space local settings | `<space>/.wopal/config/settings.local.jsonc`（私有覆盖）                      |
| Agent frontmatter    | `<space>/.wopal/agents/*.md`                                                  |
| Environment override | `ELLAMAKA_CONFIG_CONTENT`                                                     |

普通会话权限按同一优先链合并，最后匹配者生效。非 WopalSpace 模式只从 `$WOPAL_HOME/config/settings.jsonc` 读取全局产品配置，不读取 opencode XDG 全局配置；agents、commands、plugins、skills 与外部技能继续遵循 OpenCode-compatible 能力加载，并由 `$WOPAL_HOME` 提供最后一层全局覆盖。配置链环境变量统一使用 `ELLAMAKA_` 前缀，完整规则见 `../../../docs/products/wopal-space/DESIGN-config-settings.md`。

空间配置分为公开与私有两层：`config/settings.jsonc` 随 ontology 提交分发，承载公共默认值；`config/settings.local.jsonc` 为用户私有覆盖，不提交。两层通过 `mergeDeep` 合并，后者优先。

非 WopalSpace 模式下，能力扫描在 OpenCode 生态目录（`.opencode/`、`~/.opencode/`、`~/.config/opencode/`）之后叠加 `$WOPAL_HOME/` 全局能力，后者最后加载并覆盖同名能力。`$WOPAL_HOME/config/` 是纯配置目录，不参与能力扫描。

### Config Surface

Workbench 通过引擎的 HTTP 配置面读取生效配置，供权限选择器与产品设置使用。读面由引擎从自己的加载状态直接回答，不经过 CLI；既有的 `/config` 端点保持运行时视图不变。读写的完整契约（端点、`effective` 响应结构、唯一支持的写入键、沙箱采用判据以及 Desktop 启动前直读 `wopal.execution.shellEnv` 的边界）见 [Config Consumption](./DESIGN-config-engine.md#config-surface-and-bootstrap-consumption)。

### External Capability Directories

两个上游惯例目录的跨模式行为不同：

| 目录                          | 非 WopalSpace | WopalSpace | 依据                                  |
| ----------------------------- | ------------- | ---------- | ------------------------------------- |
| `.claude/`（含 `~/.claude/`） | 加载          | **不加载** | WopalSpace 模式为强制禁用触发条件之一 |
| `.agents/`（含 `~/.agents/`） | 加载          | **加载**   | 行业标准目录，所有模式常驻            |

`.agents` 在 WopalSpace 模式下的优先级与 `$WOPAL_HOME` 全局能力一致：空间 `<space>/.wopal/skills/` 的同名技能覆盖它。

ellamaka 为 `$WOPAL_HOME/` 与 `<space>/.wopal/` 下的本地插件自动安装其 `package.json` 声明的依赖，其他能力目录保持上游行为。机制细节见 [配置机制参考](./references/ellamaka-config-mechanism.md)。

## Space Detection Contract

ellamaka 按当前执行目录识别运行模式。检测逻辑由 `packages/ellamaka-brand/detect.ts` 提供，是纯目录检测，无副作用。

检测算法：

1. 从 cwd 向上逐级查找 `.wopal/.git`
2. `.wopal/.git` 是文件（非目录）→ ontology worktree 标记，返回该目录作为空间根
3. `.wopal/.git` 不存在或是目录 → 跳过，继续向上
4. 到达用户 home → 停止，返回 undefined（非 WopalSpace 模式）

空间根契约：

| 运行边界         | 检测来源                               | 所有权                  |
| ---------------- | -------------------------------------- | ----------------------- |
| CLI 单目录       | `detectWopalSpace(process.cwd())`      | 当前 CLI 进程           |
| Server / sidecar | `detectWopalSpace(instance.directory)` | 当前 directory instance |
| Plugin           | `PluginInput.wopalSpaceRoot`           | 当前 plugin instance    |

- 从空间根或其任意子目录进入都得到同一个 `wopalSpaceRoot`。
- 一个 sidecar 同时服务多个 directory instance。配置加载与插件创建各自从当前 directory 检测，空间根与空间内任意子目录得到同一个 root，非 WopalSpace instance 不继承其他空间状态。
- 插件通过可选 `PluginInput.wopalSpaceRoot` 拿到当前 instance 的空间根，字段缺失即非 WopalSpace；引擎其余运行时行为保持上游语义。
- CLI 入口把检测结果映射为 `WOPAL_SPACE` / `WOPAL_SPACE_ROOT` 供本进程使用。这是单进程兼容边界，不表达 sidecar 的当前空间，也不承担请求路由或插件上下文归属；sidecar 不从父进程继承空间状态，entry 中间件先清除继承变量再检测。
- `--disable-wopalspace` 关闭 CLI 检测入口，作为显式逃生舱。

## Ontology Loading Contract

| 加载面   | 来源                                             | 行为                                                   |
| -------- | ------------------------------------------------ | ------------------------------------------------------ |
| Commands | `.wopal/commands/`                               | 可覆盖内置命令                                         |
| Agents   | `.wopal/agents/`                                 | Markdown 定义 agent 身份与 frontmatter                 |
| Plugins  | `.wopal/plugins/`                                | 向 runtime 暴露 plugin tools                           |
| Settings | `.wopal/config/settings.jsonc`                   | `ellamaka` 字段配置 engine，`tui` 字段配置 TUI         |
| Skills   | `$WOPAL_HOME/skills/` → `<space>/.wopal/skills/` | 并发解析 + 按序合并，右侧优先                          |
| Rules    | `$WOPAL_HOME/rules/` → `<space>/.wopal/rules/`   | 目录扫描 `**/*.{md,mdc}`，空间层按相对路径覆盖全局同名 |

### TUI Configuration Loading

TUI 配置仅从 ellamaka 自身路径加载，不加载 `~/.config/opencode/tui.*`。全局 TUI 配置取自 `$WOPAL_HOME/config/settings.jsonc` 的 `tui` 字段；WopalSpace 模式下由 `<space>/.wopal/config/settings.jsonc` 的同名字段合并覆盖。主题扫描目录仅保留 `$WOPAL_HOME/config/`，跳过全部 `.opencode/` 目录。

WopalSpace 模式下 `/help` 由空间级 `commands/help.md` 接管，而非 TUI 内置 `DialogHelp`。ellamaka 的 TUI palette 命令（keymap 层）与服务端命令（`Command.Service`）是两套独立系统，`help.show` 的 `slashName` 在 WopalSpace 模式下置空，使 `/help` 落入服务端命令解析；其余 palette 命令不受影响。

### Plugin Deduplication

WopalSpace 模式下，`$WOPAL_HOME/`（全局 ontology）与 `<space>/.wopal/`（空间 ontology）可以包含同一插件，其文件路径不同但 runtime `id` 相同。按 file URL 去重无法识别这类重复，会导致插件被加载两次。

`deduplicateLoadedPluginsByRuntimeId()` 在插件模块加载完成后、执行 `server()` 之前按 runtime `id` 去重，同一 id 保留后加载（高优先级）的插件。去重发生在模块加载与执行之间的边界上，对 config 层零侵入。

## Capability Discovery Layer

引擎内部严格区分两个能力层次，两者读不同的方法，互不干扰：

| 层次         | 职责                      | 过滤权限                       | 代表方法                                                                                                                               |
| ------------ | ------------------------- | ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| 发现层       | "引擎加载了什么"          | 否，返回完整列表               | `Skill.all()`、`ToolRegistry.capabilityEntries()`、`MCP.capabilityEntries()`、`Rule.all()`                                             |
| 运行时过滤层 | "这个 agent 这次能用什么" | 是，按 agent 权限与 model 过滤 | `Skill.available(agent, sessionPermission)`、`ToolRegistry.tools({ agent, sessionPermission, ...model })`、会话执行时 `permission.ask` |

系统提示词生成、工具清单构建、执行授权全部走运行时过滤层。

发现层通过 HTTP API 与 SDK 向外部消费者暴露完整能力列表，供 wopal-cli 的 `wopal space capability list` 命令查询空间武器库。发现层端点只返回武器元数据（名称、描述、来源、路径），不传递工具的执行方法：

| 端点         | 发现层方法                                                     | 返回内容                                                                                                                                                                           |
| ------------ | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET `/skill` | `Skill.all()`                                                  | 全部已加载技能（name、description、location）                                                                                                                                      |
| GET `/rule`  | `Rule.all()`                                                   | 全部已发现规则（相对路径、description、keywords、agentScope）                                                                                                                      |
| GET `/tool`  | `ToolRegistry.capabilityEntries()` + `MCP.capabilityEntries()` | 全部注册工具（id、description、来源类型：builtin / custom / mcp），不含 execute；registry 侧保留 builtin / custom 来源标注，MCP 侧保留原始 service key 并输出与运行时一致的复合 id |

发现层端点不按 agent 权限过滤，不触碰运行时过滤层的任何方法。规则发现是引擎新增能力：扫描全局 `$WOPAL_HOME/rules/` 与空间 `<spaceRoot>/.wopal/rules/` 两层目录的 `**/*.{md,mdc}` 文件，空间层按相对路径覆盖全局同名，直接子目录名作为 agent 作用域。规则的运行时注入（按 agent 与用户提示匹配）仍由 wopal-plugin 负责，与发现层分离。

## Session Capability Contract

ellamaka 不引入第二套 Wopal 专属 capability/permission 系统。现有 config 与 agent frontmatter 继续形成静态权限基线；Session 记录已有的 `permission` 仍是通用、持久的 session-scoped overlay，按既有最后匹配者生效语义与 agent permission 合成。没有 session overlay 时行为与现状完全一致。

在持久规则之外，Plugin SDK 提供一个可选的 runtime permission rules 扩展：`experimental.permission.rules`。它只在一次 `ctx.ask()` 求值前运行，输入 `{ sessionID, agent, permission, patterns }`，插件可向 `output.rules` 追加临时规则。引擎按 `agent.permission → session.permission → plugin runtime rules` 合并后交给现有 evaluator，所以仍遵守最后的匹配者生效。

这个扩展的边界必须保持窄：规则只属于当前这次 ask，不写入 `session.permission`、不进入 project-wide approved pool，也不改变 Permission Service 的持久状态；没有插件实现时输出为空，行为与现状完全一致。它由 `SessionTools` 在构造 `ctx.ask()` ruleset 时消费，不需要 run loop 重读 Session，也不需要具体 Tool（包括 `skill`）认识插件。Wopal 目前只用它解决动态 Skill grant，不用它实现 Tool/Rule 动态权限。

Tool 的 schema visibility 与执行门禁、Skill 的 available/catalog 与执行门禁，继续只消费 `agent.permission + session.permission`；需要向模型表达运行时新增能力时，由插件通过 Runtime Context Contribution 追加临时 catalog。引擎保持通用权限内核，插件负责自己的动态能力事实。

## Instruction Loading Contract

每次模型请求都加载全局和当前会话目录的项目规范。Agent 通过原生或 DSH 的 `read` 读取更深目录的文件，以及用户附加本地文件时，会话层把该目录适用的 AGENTS.md 交给模型。Agent 使用 `write`、`edit`、`str_replace_editor` 修改文件前，先检查模型是否已经看到对应目录的规范；如果没有，就先提供规范并暂停本次修改。上下文压缩后，只要旧规范已不在模型可见的消息里，再次访问该目录时就重新加载。已加载的子目录规范不做文件变更监听。工具后端只负责读写文件，完整行为见 [项目规范加载设计](./DESIGN-instruction-loading.md)。

## Runtime Context Contribution

插件通过 `experimental.chat.messages.transform` 在每次正常模型请求转换前调整本次请求的消息。它可以在数组末尾追加普通文本或 `synthetic` TextPart，改动只影响本次请求；会话数据库仍由 Session 的消息写入流程管理。模型步数上限的 MAX_STEPS assistant guard 由引擎在转换后的消息末尾追加。

临时上下文由插件按当前会话事实重新生成，插件负责保留已有消息的内容和顺序，使动态内容只影响追加点之后的前缀。需要在 Chat 中展示并留痕的注入内容走 Session 消息写入流程存成 `synthetic` TextPart，由已有组件呈现；持久合成消息参与后续历史，临时 transform 追加的内容只用于本次请求。

动态上下文的业务含义、文本格式与状态重建归插件。动态 Skill 建议只在请求尾部发布被激活 Skill 的 `name` 和 `description`，让模型继续调用原生 `skill(name)` 取 SKILL.md、base directory 和资源文件，不要把 Skill body 或路径复制进注入。运行时 Skill 的实际 load allow 由 `experimental.permission.rules` 与插件自己的 Session Skill Overlay 同源生成，避免"看得到但加载不了"或"能加载但模型不知道"的双真相源。

## Upstream Reference Boundary

ellamaka 独立演进，`main` 就是定制稳定线，没有与上游合并的方向。OpenCode 只作只读参考与选择性代码来源：需要的安全修复或功能从 `labs/ref-repos/opencode/` 逐项评估后 cherry-pick 或手工移植，引入来源记录在 Git commit 里。Ellamaka release identity 只描述自身版本、channel、source commit 与构建；SDK 的公开兼容性由自身 SemVer 定义。

## Distribution

Ellamaka CLI 构建为多平台 standalone binary，Desktop 构建为原生安装包。两者使用独立 SemVer、tag、workflow 和 latest feed，并可独立安装/更新。Product 安装、补齐和跨产品 inventory 由 Wopal CLI 负责。DSH Home 由实际启动的产品按 closureVersion 检查，更新前先备份；旧版本不会打开已标记为更新的 Home。

构建入口：CI 中 `publish-ellamaka-cli.yml` 调用 `scripts/build.sh cli`（内部走 `packages/ellamaka-release/src/cli/build.ts`）并注入 env；本地开发使用 `packages/ellamaka-release/src/cli/build.ts` 包装脚本。

Onboarding 是 private `@wopal/wopalspace/setup` 的唯一用户形态，通过 `@wopal/ellamaka-sdk/http` 由统一 Server 承载。Browser 与 Desktop 共用 Application Startup Gate，依据 Home 锁定状态和 Setup facts 选择配置阶段或运行阶段；详细时序与失败处理见 [Onboarding](./DESIGN-onboarding.md#application-startup-gate)。`wopal setup` 只是启动/reuse `ellamaka serve` 并打开 `/onboarding` 的便利入口；不存在 Terminal Setup 向导，也不安装/更新产品。

详细 artifact contract 见 `docs/DESIGN-distribution.md`。

## Plugin SDK Distribution

Runtime 与 WopalSpace 的 public contract 统一走 `@wopal/ellamaka-sdk`，private `@wopal/wopalspace` 不发布，SDK 版本不镜像 CLI/Desktop 的 SemVer。`@wopal/ellamaka-plugin` 是既有的插件 author contract，可复用同一套 npm 发布设施，但它的兼容关系由插件契约自己定义，发布机制见 [Distribution](./DESIGN-distribution.md#npm-package-publication)。

插件契约在 OpenCode 原有类型上新增了七处可选扩展（结构化系统提示词元数据、`wopalSpaceRoot`、`serverFetch`、`chat.params.systemMetadata`、`tool.provider`、`ToolContext.extra`、`experimental.permission.rules`）。它们都是可选字段或新增 hook，是上游类型的超集：旧插件在新引擎上照常工作，新插件跑在旧引擎上不会得到对应能力，因此不属于受支持组合。每处扩展的输入输出与消费者矩阵归 [wopal-plugin 设计](../../../.wopal/docs/DESIGN-wopal-plugin.md) 与 [工具容器设计](./DESIGN-ellamaka-tools.md)。

SDK root 调用模型的 MAJOR 变化不会自动改变 `PluginInput.client`：注入 client 保留现有调用合同，由引擎薄适配到唯一 canonical client，类型、认证刷新与 Session/权限/事件调用需一起验证，边界见 [Plugin Client Compatibility](./DESIGN-ellamaka-sdk.md#plugin-client-compatibility)。插件声明 `@wopal/ellamaka-plugin` 依赖即可；运行时按 `InstallationVersion` 去掉 rc/beta 后的纯主版本做兜底 pin，保证插件拿到的契约层类型与引擎一致。

## State Ownership

`$WOPAL_HOME` 是唯一的本地根，路径本身由 WopalSpace 产品级契约定义：显式环境变量优先，macOS/Linux 默认 `~/.wopal`，Windows 默认 `%USERPROFILE%\\.wopal`。变量缺失时首次 Onboarding 可让用户确认一次，正常模式把选择持久化，开发模式只做 `WOPAL_DEV=1` 进程覆盖；确认后本次 Host 生命周期冻结该值。ellamaka 不维护第二份 Home 事实，临时目录放在系统临时目录下的 `ellamaka/`。

| 内容 | 位置 | 归属 |
| --- | --- | --- |
| 全局配置 | `$WOPAL_HOME/config/` | 配置文件与加载链；多键写入能力见 [Config Consumption](./DESIGN-config-engine.md) |
| 运行时数据 / 缓存 / 进程状态 | `$WOPAL_HOME/ellamaka/{data,cache,state}/` | ellamaka |
| Provider 凭证 | `$WOPAL_HOME/ellamaka/data/auth.json` | ellamaka；唯一持久凭证存储，见下文 |
| 空间 ontology | `<space>/.wopal/` | Space Ontology 拥有，ellamaka 只读取 |
| 空间运行态 | `<space>/.wopal-space/` | space runtime 拥有；wopal-plugin 按 instance root 写日志，引擎不拥有其目录结构 |

每个 directory instance 的当前空间由检测结果表达：`undefined` 表示非 WopalSpace，绝对路径表示 WopalSpace。`WOPAL_SPACE` / `WOPAL_SPACE_ROOT` 只服务单目录 CLI 的兼容边界，不表达 sidecar 的当前空间，也不承担请求路由或插件上下文归属。

### Provider Credential Storage

Provider 凭证只有一个持久存储：`$WOPAL_HOME/ellamaka/data/auth.json`，由 `packages/opencode/src/auth` 拥有，
`opencode providers login` 写入，`provider.ts` 在装配模型时读取。它就是用户「已经登录了哪些 provider」的唯一事实。

Provider/Model 可用目录和模型调用由 `packages/opencode/src/provider` 的 Runtime Provider 服务统一提供；
`packages/opencode/src/plugin` 通过公开插件接口补充运行时配置。Public Platform API 与 `@wopal/ellamaka-sdk`
投影这一运行时事实，不拥有独立的 Provider/Model 目录状态。

### Wopal Gateway

内置 `wopal` Provider 与共享 `@wopal/wopal-gateway-client`（[catalog.ts](../packages/wopal-gateway-client/src/catalog.ts)，详见[目录标准化适配决策](./proposals/implemented/architecture/2026-12-09-gateway-catalog-adaptation.md)）从 Gateway `GET /v1/models` 获取聚合模型目录，并支持通过 `GET /v1/models/raw` 读取物理模型（保留物理 ID 与可选 `protocol`）。目录条目直接在顶层公布 `id`、`object`、`owned_by`、必需的固定有序七档 `effort.supported_levels`（`none`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`），以及可选的 `context_window`、`max_output_tokens`、`input_modalities` 和 `capabilities`（`compact`、`temperature`、`top_p`）。客户端对已知字段结构、列表唯一 ID 与固定七档顺序执行严格校验，忽略新增扩展字段；缺少可选字段保持未知，明确 `false` 与明确空数组 `[]` 原样保留。缺少必需 `effort` 或字段类型无效的响应直接拒绝为 `invalid_catalog`，并在已有成功快照时保持最近有效快照（`stale`）与脱敏诊断。

原生 Runtime（[wopal-gateway.ts](../packages/opencode/src/provider/wopal-gateway.ts)）与 `@wopal/ellamaka-llm`（[gateway.ts](../packages/ellamaka-llm/src/gateway.ts)）消费同一共享模型对象，并以 `id` 作为模型显示名称：缺失容量保留为 `0`（请求侧省略默认上限），`input_modalities` 缺失时默认仅允许文本输入且关闭附件，明确 `[]` 时关闭文本与图片输入，仅当明确包含 `image` 时开启图片附件（`file`、`audio`、`video`、`pdf` 等其它模态保持关闭）。请求构造原样发送明确选中的有效思考档位并在 Default 省略 `reasoning.effort`；仅当 `capabilities.temperature` 或 `capabilities.top_p` 明确为 `true` 时发送对应采样参数；输出上限遵循 `request.maxOutputTokens ?? model.max_output_tokens`；存在有效非空 `sessionID` 时原样发送 `prompt_cache_key`（缺失或纯空白时省略）。连接、执行与回放边界沿用[双引擎接入决策](./proposals/implemented/architecture/2026-11-27-gateway-responses-client.md)，模型池能力与物理协议适配由 Gateway 负责。

全局设置保存连接地址和认证方式，Auth 服务保管绑定到该地址的 API key。Workbench 提供读取、候选测试、保存和清除操作。候选测试不写磁盘。通用凭据入口拒绝对归一化后的 `wopal` 写入和清除。

Public Provider API 的 `POST /provider/wopal/refresh` 只刷新已保存连接，并报告目录状态和脱敏诊断。模型继续从 Provider 查询获取。每个进程在同一 Home 内共用目录快照，CLI Web child 各自在收到请求时读取同一份持久连接。

原生 Runtime 在装配其他 Provider 的语言模型前将 `wopal` 请求交给 `@wopal/ellamaka-llm`。该包构造 Responses 请求和公共 `LLMEvent`。Session 保持会话历史、工具调度与权限所有权。当工具名仅因大小写无法匹配时，Session 可使用同名的已注册小写工具，继续校验参数和权限，并沿用原调用 ID。既有 Provider 的 AI SDK 路径复用相同事件契约。共享客户端保留包含缓存的输入用量，Session 保存互斥的普通输入和缓存明细，以便沿用现有会话数据和计价口径。

测试约束：任何测试都不得读写真实 `$WOPAL_HOME` 下的凭证文件；凭证相关的测试使用临时 Home 与注入的
credential service。测试隔离的完整规则见 [Quality Gates](./DESIGN-quality-gates.md)。

### 环境变量来源

Core `Global` 只负责 `WOPAL_HOME` 路径布局，不将 `.env` 文件写入 `process.env`；`process.env` 只表达真实进程启动环境与 shell 临时覆盖。`.env` 由 wopal-plugin 的 per-invocation loader 消费，优先级为：真实 process/shell env > 当前空间 `<wopalSpaceRoot>/.wopal/.env` > 全局 `$WOPAL_HOME/.env`。

### 系统管理配置

企业 MDM 场景下，系统管理配置域为 `ai.wopal.managed`，路径为 `/Library/Application Support/wopal`（macOS）、`%ProgramData%/wopal`（Windows）或 `/etc/wopal`（Linux）。

## Runtime API and SDK Contract

Ellamaka Server 同时承载 Public Platform API 与 Official App BFF。Public Platform API 组合可复用的 Runtime 与 WopalSpace contract，并生成 `@wopal/ellamaka-sdk` 的公开 OpenAPI/client/types；Official App BFF 拥有独立的 App 专用 schema/client，不进入公开 SDK。Server 的 `GET /doc` 展示两类接口并标明归属、用途和兼容性。

Workbench 的 Session Tree、creation locations、跨 Space 的 Session provision 等是官方 App projection/use case，由 App BFF 组合 Runtime facts 与 WopalSpace facts。可独立复用的 Space registry/projects/search/files 能力归 private `@wopal/wopalspace` 并进入 Public Platform API；可独立复用的 Session/status/metadata 能力归 Runtime public contract。

Browser/Desktop 对平台能力通过 `@wopal/ellamaka-sdk/http` 连接 Server，对官方 App BFF 使用 `ellamaka-app` 内部 client；Wopal CLI 对 Ontology/Space 等 trusted-local operations 通过 `@wopal/ellamaka-sdk/local` Worker transport 进入同一 WopalSpace handlers。Setup 通过 Server-hosted Web Onboarding 使用公开 WopalSpace Setup API。local 发布物 self-contained，不要求消费者安装 unpublished private package。

会话提示词请求的 `variant: "default"` 表示使用基础配置。Runtime 保留基础选项以及模型和 Agent 自身的选项，跳过命名档位的附加选项。调用方省略 `variant` 时，Runtime 可采用 Agent 为匹配模型配置的档位。见 [Runtime 档位解析](../packages/opencode/src/session/prompt.ts) 和 [模型请求选项](../packages/opencode/src/session/llm/request.ts)。

详细 SDK 契约见 [Ellamaka SDK](./DESIGN-ellamaka-sdk.md)，application 边界见 [WopalSpace Application Domain](./DESIGN-wopalspace.md)。

## Core Readiness and Preparation

Core Preparation 是 `@wopal/ellamaka-core` 的代码级 readiness service，回答的是**某个具体产品/build 或某个 Space instance 是否已具备自己需要的运行资源**，不表达整机是否 Ready。产品入口按自己携带的 descriptor 准备当前 build，某个 profile 的 PREPARING/DEGRADED 只影响该 profile。

统一状态、`inspect`/`prepare` 语义、进度事件、`/global/health` 的分 profile 状态、`ellamaka run` 的 native-only 约束，以及每个产品入口的 preparation/activation 分工，见 [Closure and Startup Lifecycle](./DESIGN-dsh-base.md#core-readiness-and-preparation)。

## Unified Reload and Lifecycle

运行时按可重载单元管理：`global`、`instance:<directory>`、`dsh:web`、`dsh:tools`。配置或 patch 变化走热重放，代码或包版本变化走冷重载（独立子进程重建对应单元），重载失败只降级该单元，不重启整个 sidecar。单元划分、隔离边界、触发定域与事件语义见 [Closure and Startup Lifecycle](./DESIGN-dsh-base.md#unified-reload-and-lifecycle)。

## DSH Dual-Core Integration

Ellamaka 与 DSH 是两个独立核心。DSH Web profile 拥有自己的界面、会话、账本与 agent-loop；Ellamaka 拥有自己的 Session、Agent、Tool 与 Workbench。两者可以由同一个 Runtime host 承载并共用公开监听端口，但生命周期、启用意图和运行状态分别表达。

`ellamaka-tools` 是两核之间的特例集成面：它是 DSH 提供的 session-free 工具 profile，由 Ellamaka 进程加载，并通过内置 `dsh-adapter` 将 `read`、`write`、`edit`、`bash` 等普通工具投影到 Ellamaka ToolRegistry。工具执行采用 Ellamaka 现有的 Session、权限和沙箱契约。DSH Web 不依赖这个投影；Ellamaka Native Tools 也不依赖 DSH Web。

DSH v0.2 由 Bridge 接入。$WOPAL_HOME/dsh/home 是唯一 Active Home。CLI/Desktop 使用同一 closureVersion；同版本可并发持有 shared Home lock。切换到较新版本前必须取得 exclusive Home lock 并完成 backup；旧版本面对更新 Home 时 fail closed。DSH closure 与 Home safety 由当前产品的 CorePreparation 统一执行，随后只准备和激活本次实际启用的 profile。基本 Home 版本保护见 [基础设计](./DESIGN-dsh-base.md)。

这个组合的边界只有三条，其余细节都在子设计里：

- **两个容器，一套监听端口。** Web 容器承载完整 DSH 界面（自带会话、账本、检查点与 agent 体系），工具容器只提供无会话的工具执行。同容器无法兼得：检查点插件会强制刷新调用方活动会话。两容器的职责、装配与端口分发见 [Web profile](./DESIGN-dsh-web.md) 与 [工具容器](./DESIGN-ellamaka-tools.md)。
- **两种会话域互不重叠。** 工具容器与 `dsh-adapter` 投影不创建 DSH 持久会话，Agent 身份、权限、工具日志与当前目录仍归 Ellamaka Session；DSH Web 自己的 `run_code` 由其独立会话生命周期管理。
- **Home 与 closure 只有一套。** `$WOPAL_HOME/dsh/home` 是唯一 Active Home，CLI 与 Desktop 用同一 `closureVersion`，切代前必须先备份并持排他锁。版本闸门、备份与失败恢复见 [基础设计](./DESIGN-dsh-base.md#closure-and-startup-lifecycle)。
- **插件安装属于产品自己的闭包。** `ellamaka dsh plugin` 的安装动词转发给当前构建固定的 DSH 闭包，因此该闭包必须先物化；缺失时直接报告闭包标识与期望目录，编译产品不退回按包名解析。供应链与命令面见 [Web profile](./DESIGN-dsh-web.md#cli-contract)。

## Web UI and ellamaka-app

### 定位

WopalSpace 需要统一 Web UI 作为 TUI 之外的第二种用户界面。`ellamaka-app`（`packages/ellamaka-app/`）同时承载配置阶段 `/onboarding` 与运行阶段 `/workbench`；两者属于同一个前端应用。

### 架构决策

`ellamaka-app` 通过复制上游 `packages/app` 获得，而非在既有原型上迭代。这一选择让定制代码与上游解耦：它复用现有基础设施（core/sdk/ui/i18n/terminal/theme），Web UI 形态随 ellamaka 独立演进。

### 详细规约

Workbench 的界面、视图模型、目录架构、能力适配规则以及与 `wopal-cli` 的协同见 [DESIGN-workbench.md](./DESIGN-workbench.md)。需要参考上游 UI 代码时，从 `labs/ref-repos/opencode/packages/app` 读取。

## Business Rules and Failure Boundaries

- **领域依赖单向性**：底层 Runtime（`ellamaka-core`、Session、Agent、PTY、Tool）禁止反向依赖 `@wopal/wopalspace` 或 `@wopal/ellamaka-app`；App BFF 只能在上层 Server composition 组合两者事实，且不得进入公开 `@wopal/ellamaka-sdk` exports。
- **多目录实例隔离**：Server/sidecar 必须按请求的 `directory` 检测 `wopalSpaceRoot`，禁止通过进程级环境变量表达当前空间；被动配置读取或 Workbench 树查询不隐式启动目录 Runtime。
- **能力发现与授权分离**：`GET /skill`、`GET /rule`、`GET /tool` 只返回全量发现列表，不做权限过滤；实际工具可见性与执行审批必须经运行时过滤层与 `permission.ask`（遵循 `agent.permission → session.permission → plugin runtime rules` 的 LAST-wins 顺序，显式收窄规则位于通配之后）。
- **现行认证安全基线**：Server 默认监听 loopback；配置 Server password 后 Runtime/Workbench API 与 `/dsh` 入口必须完成认证（DSH 使用独立的 signed HttpOnly cookie 与 Host/Origin 校验，无 token 入口请求直接拒绝）；PTY 等特殊连接可使用窄用途、短时 capability token。持有有效 Server credential 的调用方视为当前 host 的受信管理者，当前不建设 Space/Ontology 细粒度 ACL。
- **DSH 启停隔离与失败边界**：`ellamaka run` 永久保持 native-only，零 DSH 文件/网络/挂载副作用；`wopal.dsh.web.enabled=false` 且 `ELLAMAKA_DSH_TOOLS=0` 时完全跳过 DSH 准备；Tools profile 加载失败时保持 Native Tools，但 profile 已就绪且 Space 启用 `dsh-adapter` 后，单次工具调用或沙箱失败必须原样返回，禁止改用 Native Tools 重试。
- **生成 SDK 双文件一致性**：接口新增或变更字段后，必须成组重新生成并核对类型定义与运行时参数映射层，禁止手改生成物；缺少运行时映射会导致字段在编码时静默丢失。

---

## References

| 文档                                            | 引用目的                            |
| ----------------------------------------------- | ----------------------------------- |
| `../../../projects/wopal-cli/docs/DESIGN.md`    | wopal-cli 如何消费 ellamaka release |
