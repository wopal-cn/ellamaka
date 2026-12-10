# Web profile 设计

> **Status**: Active
> **Updated**: 2026-12-10
> **Parent**: `./DESIGN.md`
> **Parent Architecture**: `../../../docs/products/wopal-space/DESIGN.md`
> **Parent Product**: `../../../docs/products/wopal-space/PRD.md`
> **Sibling DESIGNs**:
>
> - `./DESIGN-dsh-base.md` — DSH 集成基础、依赖闭包与 Profile 生命周期
> - `./DESIGN-ellamaka-tools.md` — 工具容器 profile 的装配与投影
> - `./DESIGN-workbench.md` — Workbench 工作台设计

## Overview and Scope

`web` profile 让用户在 Workbench 里用到 DSH 的完整界面：独立会话、账本、检查点与 agent 配置体系。它由产品随包固定版本提供，用户和空间只能通过官方补丁与插件机制扩展。

最需要注意的是升级边界：官方拥有自己的配置、会话数据和格式转换，Ellamaka 只拥有宿主挂载、Home 备份与运行诊断。出现破坏性变更时保留诊断让人工修正，不猜官方未来会怎么改。

本文定义 Web 的插件供应链、声明式 preset 与界面承载。闭包、Home 与 profile 生命周期归 [DSH 基础设计](./DESIGN-dsh-base.md)。

`web` profile 承载 DSH 的完整界面与会话。宿主基座、Home、包解析与配置队列由 [DSH 基础设计](./DESIGN-dsh-base.md) 拥有，本文定义 Web 的插件供应链、声明式 preset 和界面承载。

## Upgrade Ownership

Web 使用当前固定 DSH 版本的官方 Web profile 配置和 bundle 默认值，用户与空间扩展通过官方补丁和插件机制配置。官方拥有自身配置、会话数据和升级时的自动格式处理；Ellamaka 拥有宿主挂载、Home 备份与运行诊断。

升级后的验收是实际启动并检查 Web 运行。若官方能够直接处理已有配置，就沿用该结果；若出现破坏性变更，保留诊断，依据对应版本发布说明手动修正配置。产品不推测官方未来配置变更，也不增加一套自动转换规则。Web 的工具和默认行为跟随官方；Ellamaka tools 的最小装配与固定工具回归独立维护。

## Plugin Supply Chain

`web/package.json` 是插件依赖与激活的唯一真相源：`dsh.profile.bundles` 保存有序 bundle 包名列表（默认包含 `@deepseek-ai/dsh-base` 与 `@deepseek-ai/dsh-web-app`，只写包名不锁版本），`dependencies` 仅保存用户或空间额外安装的外部扩展包（registry 版本，或本地目录的 `file:` 路径）。用户补丁 `cordis.patch.yml` 按 entry id 保存配置和启停。

官方内置 bundle 始终从宿主当前固定的外部 DSH 闭包（`installAnchor`）解析，不写入 `web/package.json` 的 `dependencies`，也不安装进 `web/node_modules`。`web/pnpm-workspace.yaml` 固定设置 `autoInstallPeers: false`：外部插件将 `@deepseek-ai/*` 声明为 `peerDependencies`，安装时只在 `web/node_modules` 落地插件实体及其自身的第三方 `dependencies`，绝不在 profile 内保存任何版本的 `@deepseek-ai/*` 基础包。运行期所有 `@deepseek-ai/*` 导入由宿主解析路由统一指向当前唯一的 DSH 闭包（`profiles/node_modules` 兜底层仅为裸包名的父级回退提供同源链接）。安装由官方 `pluginManager` 与其 pnpm 唯一负责：本地目录一律以 `file:` 声明——它把包快照复制进 profile 并安装其第三方依赖。

pnpm 是宿主前置条件，与官方 DSH 一致：产品既不随包分发 pnpm，也不代为安装；缺失时在安装入口直接报告，不留到官方安装器以裸退出码失败。

```text
$DSH_HOME/profiles/
├── node_modules/                 # 官方依赖解析兜底层（指向当前闭包）
└── web/
    ├── package.json              # bundles 列表与外部插件 dependencies
    ├── pnpm-workspace.yaml       # autoInstallPeers: false
    ├── node_modules/             # 外部插件实体及其第三方依赖（不含 @deepseek-ai/*）
    ├── cordis.yml                # 运行期合成根锚点（每次挂载前重置为 []）
    ├── cordis.patch.yml          # 用户补丁层
    └── .plugin-manager/          # 官方管理操作状态和有界日志
```

### Installation Contract

Web 注入完整的 profileContext，settings、configEditor 和原生 pluginManager 由此获得 profile 的路径和配置事实。

原生 pluginManager 拥有界面协议、检查、进度、取消、应用结果与安装执行（pnpm）。Ellamaka 不注入 profileContext.packageManager，因此只有一套安装器、一份声明语义和一份 lockfile；`ellamaka dsh plugin` 只做转发，DSH_HOME 指向本产品的 home。

| 操作                | 宿主语义                                                   |
| ------------------- | ---------------------------------------------------------- |
| config get registry | 返回宿主 registry 配置或选择结果                           |
| view / JSON         | 查询 registry 元数据，返回包身份、版本、说明与 bundle 信息 |
| add                 | registry 包或本地目录快照，经 Bun 安装流水线               |
| remove              | 移除当前 profile 的实体与声明                              |
| install             | 按该 profile 的精确依赖重装                                |

worker 将已知 reporter、registry 和 fetch 参数映射为支持的语义；未知参数、未采用的来源与 build-script 执行请求在写入前拒绝。界面的检查与实际执行使用同一来源能力策略。

CLI 的 host-wide 操作与原生管理服务的 current-profile 操作使用明确作用域。current-profile 操作保持其他 profile 的声明与实体。命令形状仍由 Ellamaka dsh CLI 契约拥有，安装执行共用同一流水线。

### CLI Contract

用户命令由 Ellamaka 的 dsh 适配入口解析，安装结果与 Web 管理服务共用同一声明事实。

| 命令面                            | 契约                                                  |
| --------------------------------- | ----------------------------------------------------- |
| plugin add / remove / install     | 精确声明、受控安装和明确作用域                        |
| plugin enable / disable / list    | 用户补丁启停与已装清单                                |
| dump-config / dump-default-config | 实际完整层或仅 bundle 层；显式 patch 缺失时报配置错误 |

plugin 的 profile 选项归子命令；根级选项出现在 plugin 之前时遵循现有冲突语义。程序启动由 serve/web/TUI/Desktop 产品入口拥有，用户插件安装不转发到外部包管理工具。

安装动词（add/remove/install）转发给当前构建自己固定的 DSH 闭包，因此该闭包必须先物化。闭包缺失时直接报告缺失的闭包标识与期望目录，并指引用当前构建跑一次 `ellamaka serve` 完成物化；编译产品不退回按包名解析——其模块位于 Bun 内存文件系统，按名解析必然失败，只会把真实原因掩盖成模块缺失。源码启动仍是有效例外，它可以解析工作区依赖。

同一进程中的包名对应单一有效版本。安装协调器维护版本一致性，current-profile 操作控制依赖声明和激活；请求替换有效版本时协调受影响 profile，并返回 restart-required，避免两份不同版本同时执行。

### Bundles and Compatibility

`bundle.patch` 支持一个文件或有序文件数组，语法与配置求值采用官方 schema。声明提交前检查包身份、peer 范围、Bun 私有 API 依赖和隔离挂载结果。

启动与重放时，`loadProfile` 与 `prepareProfilePatches` 按 `includePrerelease: true` 校验每个 bundle 与插件行的 `peerDependencies`（同时读取 `web/compatibility.json` 中的精确版本风险豁免）：

- **核心内置 bundle 门禁**：`@deepseek-ai/dsh-base` 与 `@deepseek-ai/dsh-web-app` 是 `web` 容器成立的必需内置 bundle，缺失或跳过时挂载直接失败。
- **外部扩展与第三方插件兼容**：声明兼容版本范围（如 `^0.2.2-rc.3`）的外部插件在 DSH 升级后自动在新闭包下继续运行；因锁死旧版本且未配置豁免而进入 `skippedBundles`（或补丁行进入 `skippedIncompatible`）的第三方插件保留磁盘实体和声明，宿主输出包名、版本要求与当前 runtime 版本的告警诊断并跳过该插件，保持 `web` 容器与其余兼容插件正常启动。

新 bundle、配置修改和启停可以重放。Desktop Web 的官方 HMR 可替换能安全驱逐的 profile 模块。包路径变动、宿主模块或待重启的模块变更会向插件市场报告需要重启。Bridge 适配器只重放配置，使用已有模块缓存。文件监听与原生管理操作共用所属 profile 的串行事务和失败恢复。

Web 在启动和热更新时读取 profile 补丁和共享 Home 补丁，再应用宿主注入层。插件管理器应用配置时，用同一套合并规则验证本次操作要求激活的条目。

### Failure and Cancellation

解析、下载与预检失败保留正式声明。取消结束 worker 的受控进程范围，安装结果区分 failed、cancelled、applied 和 restart-required。应用失败恢复上一份成功运行状态，磁盘输入的拒绝诊断与运行状态分别表达。

主容器的生命周期由宿主拥有。插件管理报告需要重启的结果，产品入口承接用户发起的重新启动。

## Declarative Presets

Web 的 preset 目录由 agent-preset 声明与 agent-preset-registry 服务组成。声明是普通 bundle 插件行，包含 id、展示元数据和 plugins；官方 Web bundle 提供 standard、ptc、minimal、cordis 的定义。

用户 preset 与 shipped preset 的覆盖通过声明 id 表达。用户默认值保存在 agent-preset-registry.selectedDefault，preset 查看、选择与新任务默认值设置由 DSH Web 原生界面和管理接口负责。

声明更新产生新的 revision，已有 Agent 保留使用中的 revision，新绑定使用当前定义。无法导入、等待不可用服务或泄漏全局服务的定义按原生 broken-definition 语义提供诊断。宿主以官方 `standard` preset 和核心 Web 服务完成启动验收；用户保存的 `selectedDefault` 不可用时，Web 仍可进入插件管理并查看诊断。进入具体会话时由官方服务按实际 preset 可用性决定能否执行。

已有用户 preset/配置的适配遵循对应 DSH release guide，保留原始数据；Ellamaka 不建设通用格式转换事务。插件和 ontology 的分发产物使用标准声明 bundle。

### Runtime Capability Policy

Web 采用 DSH 当前闭包的官方 Agent preset、Tool Executor 和 PTC Runtime。`ptc` preset 的 `@deepseek-ai/dsh-tool-executor-ptc` 只在其作用域提供 `run_code`，Native preset 保留直接调用普通工具的能力。`workflow-ptc` 等用户声明遵循自身官方启停配置。`tool-fs` 的 `applyPatch` 默认明确为 `false`；Ellamaka 不替用户开启 `apply_patch`。

CLI 的 Web profile 使用 `CorePreparation` 在 Onboarding 或已完成 Setup 后的 host preparation 中准备的私有 Node 24；CLI Bun 可执行文件不携带 Node 资产。Desktop 直接使用 Electron 内置 Node 24。两种入口都通过官方 `node-script` 运行 PTC，保留 fd7/RPC 官方协议，不改写 `process.js`。在 Bun 宿主装配 DSH Web 时，只为目标版本确实缺失的 Node 模块导出提供最小宿主加载适配，不在 Bun 中模拟 PTC Worker。Web 的 PTC Ready 检查执行真实受限程序、binding、取消和沙箱验证；失败标记 Web PTC 不可用，独立的 Ellamaka Tools 不受影响。

宿主能力补丁在每次完整配置生成中应用，原生管理操作也消费该补丁。用户自建声明引用不可用服务时保留具体诊断；官方 PTC 的工具 SDK 说明、Agent 提示词与执行生命周期均由 DSH Web 自己管理。

### Browser Terminal Environment

Web profile 的 Browser Terminal 由官方 `terminal-controller` 选择当前 Agent execution provider，再调用 `ctx.subprocess.spawnTerminal()`。在 Ellamaka Desktop 中，这个 provider 所在进程就是承载 DSH/Cordis 的 Ellamaka sidecar，因此它首先看到 Desktop 已解析并传入 sidecar 的 Host Environment，不需要 Web profile 自己再运行 login-shell probe。

sidecar 的 WOPAL_HOME 与 DSH_HOME 来自同一本次产品根；Browser Terminal 使用 provider 所在 sidecar 的父环境。环境可达性的验证观测实际终端子进程，确认其能执行仅位于恢复 PATH 中的测试工具。

本地 provider 随后按 DSH 官方 child-env 契约处理 terminal：以 `scrubbedParentEnv()` 为基线，再叠加 terminal 显式环境（例如当前 `DSH_SESSION_ID` 与终端类型）。`PATH` 保留，因此 Desktop Host Environment 修复的 CLI 查找能力同时覆盖 DSH Browser Terminal；credential-shaped ambient 名称与 ambient `DSH_*` 的过滤继续属于 DSH subprocess policy。Ellamaka 不在 Web profile 外再加第二套过滤或环境恢复逻辑。

Web profile 中名为 `shell-env` 的 DSH 插件管理受信任的 `DSH_*` per-execution overlay，与 Ellamaka/OpenCode 插件协议里的 `shell.env` Hook 不是同一个接口。前者服务 DSH 模型 shell 的 session/profile/Home 等运行时事实；后者是 Ellamaka Native Runtime 在 PTY/Shell 执行前允许插件追加环境的扩展点。两者都不替代 Desktop Host Environment bootstrap。

## Web Surface

Web 插件通过 VirtualWebServer 的官方 handler 与 `resource(Request, peer)` 路由注册 HTTP、动态模块、静态 fallback 和 upgrade 通道。Bridge 提供 `registerFallback({ resource })`、`readResource`、`protocol`、`getOrigin` 和带 peer 的 `renderIndex/collectIndexInjections`；全部请求继续由 Ellamaka 的单个 Server 监听器在 `/dsh` 前缀分发。宿主按目标版本的官方命令行 `--trusted-host` 接口设置 Host 信任白名单，保持原有 Cookie/Origin 与 iframe 认证边界，不使用已移除的 `trustedHosts` runtime 配置。

原生 pluginManager 的客户端和服务端位于同一 profile，数据、进度和结果经官方连接通道传输。Workbench 消费同源的认证入口与挂载状态，运行时挂载失败显示不可用状态。Web 子进程只在核心服务成功挂载后发布 Ready；Ready 前发生启动失败时返回非零退出码，宿主有界收集子进程 stderr 后记录故障并标记降级，不能把异常退出当作正常关闭。

### 单端口分发

dsh 的 Web 路由与 ellamaka 原生路由共用 ellamaka 的监听端口：

1. ellamaka Server 提供受控 Node 路由挂载点，保存前缀与 HTTP/upgrade handler。
2. `VirtualWebServer` 持有 dsh 官方插件注册的路由与 upgrade socket，暴露分发能力。
3. `mountDshWeb` 返回的 webServer 经 `Listener.mountNodeRoute({ prefix: "/dsh", ... })` 挂到主 listener。
4. 主服务器剥离 `/dsh` 前缀后，`VirtualWebServer` 看到的是官方 `/api`、`/plugins` 原始路径。

调用方获得 register 与 dispose 能力，不获得原始 `node:http.Server`。upgrade socket 由 `VirtualWebServer` 持有，在 host dispose 与主 listener 停止时销毁，补足 Node `closeAllConnections()` 不覆盖 WebSocket 的行为。

`/dsh` 保持前缀挂载而不升根。这让 dsh 成为前缀自治的独立表面：它内部硬编码的 `/api` 与引擎自己的 API 命名空间不冲突，桌面壳的代理判据与认证的信任域边界都以这个前缀为准。

### 浏览器前缀适配

dsh 前端在隔离 iframe 内加载。`VirtualWebServer` 在 index 注入链末尾注入适配脚本，把 dsh 浏览器的传输映射到 `/dsh/*`：

- `fetch`（字符串、`Request`、`URL` 对象）、`WebSocket`、`EventSource`
- `document.createElement("script")` 动态加载的插件 bundle
- 覆盖相对路径与同源绝对 URL；外部 URL 与已带 `/dsh` 的 URL 保持不变

静态资源使用文档相对路径（`./assets/*`），官方靠注入 `<base href="/">` 锚定根。index 变换把根绝对与相对 URL 一并绝对化到 `/dsh` 前缀，免疫 base 标签逃逸，并移除 iframe 不需要的 PWA manifest 链接。

### 浏览器认证

dsh 的 Web 面使用官方 `browser-auth`。进程持有启动令牌，浏览器首次访问 index 必须携带令牌换取一张绑定授权的签名 cookie（HttpOnly、Path=/、SameSite=Strict、默认 30 天）。`/api` 通道叠加主机与来源信任校验（403）和 cookie 认证（401）两层栅栏，静态资源公开。

集成使用官方代码，不自造会话机制：

- **认证入口**：`mountDshWeb` 从官方 connection 服务现算认证路径（`/dsh/?token=...`），令牌不持久化。
- **出站跳转改写**：官方令牌交换的 303 响应使用相对 Location `./`，浏览器按当前 `/dsh/` 请求解析，保持挂载前缀；VirtualWebServer 也将根相对跳转改写到该前缀。
- **下发通道**：serve 端把入口地址发布到模块级单槽，经 `GET /workbench/dsh-url` 由已认证的 workbench API 现答。令牌只经 ellamaka 的已认证面下发。
- **前端消费**：`DshSurface` 经 SDK 取地址，来源与活跃 server 一致才采用，否则回落 `<server>/dsh/` 派生。同源判定把回环别名归一化（localhost、127.0.0.1、[::1] 同主机同端口视为同源）。
- **开发拓扑**：cookie 是 SameSite=Strict，Vite 开发端口到后端端口的跨站 iframe 带不上 cookie。开发配置把 `/dsh` 代理到后端，使 iframe 与 cookie 同源。代理同时把 Origin 头对齐目标来源，因为官方信任栅栏要求 Origin 与 Host 一致。

### 认证的双信任域

ellamaka 的基础认证与 dsh 的 browser-auth 各守各的门。基础认证守外层，即令牌的分发面；cookie 守内层，即 dsh 自己的 `/api` 通道与 index。

iframe 内运行的是 dsh 自己的前端代码，它的请求不携带 ellamaka 前端的认证凭证，因此内层必须有一张 dsh 自己认可的凭证。用户感知上是统一的：一次外层登录，令牌与 cookie 在后台流转。

这个边界由四项机制固化：

- **信任跟随跨域决策**：dsh 的主机信任列表从宿主跨域信任决策派生（服务器跨域配置与命令行参数合并后的来源列表），经 profile 补丁层注入。非回环主机必须命中该列表。默认空列表的行为不变，只信任回环地址。认证机制本身仍归官方实现。
- **iframe 失效自愈**：前端探测 iframe 内的 401 响应，命中即重取入口地址并重载，令牌地址重载即重新换取 cookie。
- **挂载认证显式声明**：路由挂载点强制声明认证策略（自带完整认证或明确公开），不允许默认无认证。
- **升级与请求共享认证路径**：WebSocket 握手与 `/api` 请求经同一道认证，由官方实现守卫，宿主不设独立认证。

## Wopal Preset Bundle

Wopal 的角色 preset 由 ontology 的 `dsh/agents-presets/` 提供，包名为 `@wopal/dsh-presets`。它是声明式 bundle，包含 wopal、fae、rook 三个 preset 与随包技能；不承载 Ellamaka 内部 adapter、工具安装器或另一套工具可见性插件。

```text
dsh/agents-presets/
├── package.json              # @wopal/dsh-presets；dsh.bundle.patch 数组与兼容 peerDependencies 范围
├── wopal/
│   ├── preset.patch.yml      # 手工维护的声明唯一真相源
│   └── skills/               # 随包技能
├── fae/preset.patch.yml      # 执行者声明
└── rook/preset.patch.yml     # 审查者声明
```

`dsh.bundle.patch` 依次加载 fae、rook、wopal 三个角色的 `preset.patch.yml`。每个补丁插入官方 `agent-preset` 声明，包含稳定 id、展示元数据与 plugins；注册、绑定和 revision 由 DSH 原生 preset 服务管理。工具、技能与 persona 使用对应 preset 中的官方插件行配置。`@wopal/dsh-presets` 及本体仓库的 DSH 插件（`dsh/plugins/*`）在 `package.json` 中同时声明兼容的 `engines.dsh` 与 `peerDependencies` 范围，由当前 DSH 版本判定兼容性。

安装通过标准插件供应链将包快照放入 `web` profile 的 `node_modules`，并记录依赖与 bundle 声明。源码中的包为私有本地 bundle，三个 `preset.patch.yml` 由本体维护。安装的是独立快照，因此源码变更或运行时版本升级后，由插件管理流程重新安装兼容版本；兼容检查与加载使用目标产品固定的 DSH 闭包。用户覆盖固定保存在核心 Active Home 的 profile 补丁中，包更新不覆盖该用户层；DSH 原生 preset revision 只表达 preset 自身版本，不参与 Ellamaka Home `closureVersion` 判断，也不作为配置编辑目标。

DSH 版本升级的兼容性验收必须同时覆盖目标版本的官方 breaking changes、既有 Home 中已安装 bundle 的 `engines.dsh`/`peerDependencies`、本地 `file:` 源包与实际安装快照的版本及声明差异、用户 `selectedDefault` 指向缺失/损坏 preset，以及扩展插件被兼容性策略跳过的情形。不能仅以全新 Home 的 Web Ready 推断升级对已有用户无破坏。可选扩展不兼容时保留原始数据和诊断、拒绝不安全的版本豁免而允许核心 Web 启动；核心服务或安全执行条件不成立时仍明确降级。插件管理器的安装成功、bundle 启用登记、实际 preset 注册/绑定、Web 可视界面和失败时诊断必须分别验证。安装源与快照不一致时通过标准插件管理流程处理，不静默覆写用户 `node_modules` 或 profile 补丁。

自定义 DSH tools 与 MCP 按各自标准 DSH 插件/bundle 挂载；此 preset bundle 不承担所有动态能力的总包职责。Ellamaka 通过工具容器消费外部能力，其内部 adapter 契约归 [工具容器设计](./DESIGN-ellamaka-tools.md)。

## Team Collaboration

直接采用 DSH 官方组队能力，不新建机制。

- **招人**：主 agent 运行时经子代理工具招人；大规模并行用工作流工具。
- **队员装备**：队员自动加入队长的配置单，继承队长的工具、技能与空间规则，天然知道这个空间的守则。角色差异由任务书（名称、描述、提示词）与目录规则表达。
- **协作纪律**：消息往来、任务分派、完成上报是引擎内建能力；协作规范写入主 agent 人格。
- **按角色配置装备**：官方招人接口不含配置单字段，按角色挂载不同配置单由自定义招人提供者在需要独立工具集时扩展。

## Preset and Profile Distribution

配置单与 profile 在 WopalSpace 体系下按职责边界分层维护与装配：

1. **能力包与 Profile 职责分离**：本体仓库（`dsh/`）仅维护跨版本的声明式预设包（`dsh/agents-presets`）与扩展插件包（`dsh/plugins/*`），不维护 `web` 或 `ellamaka-tools` 的 profile 基线目录。
2. **Profile 初始化**：CorePreparation（`dsh.profiles` 步骤）在固定核心 Home `$WOPAL_HOME/dsh/home/profiles/<profile>/` 使用官方文件格式准备 profile：Web 使用官方模板，tools 使用产品最小插件声明。每次准备与启动前将合成根锚点 `cordis.yml` 重置为 `[]\n`。已有用户声明文件保持不变。
3. **预设与插件安装**：插件管理入口在用户启用相关增强时，通过官方 `pluginManager` 流水线将本体仓库提供的 `@wopal/dsh-presets` 及扩展插件以 `file:` 本地包快照方式安装到 `web` profile，保持本地目录物理独立。
4. **准备与激活**：`serve`、Desktop 与默认 TUI 共用 CorePreparation；`ellamaka run` 固定跳过 DSH。Runtime 使用统一 `closureVersion` 检查固定核心 Home，较新版本写入前先备份；Home lock 防止版本切换与运行中的 DSH 并发。Web 与 Tools 只按各自启用事实请求 profile；两者都关闭时整个 DSH 分支跳过。细节归 [DSH 基础设计](./DESIGN-dsh-base.md#closure-and-startup-lifecycle)。

## Core Profile Hosting

核心 Web 与工具由同一产品 Runtime host 拥有；Web 冷重建遵循主设计的 Unified Reload，tools 默认在宿主进程内。两个 profile 使用各自 Cordis context，工具容器保持 session-free，不作为独立的用户空间。

多个 `serve`、Desktop、TUI 与纯 native `run` 同时存在是 Core 产品要求；`run` 不参与 DSH profile 挂载或 Home 使用。同一 closureVersion 下，各入口按自身正常职责直接挂载所需的官方 profile；Ellamaka 不选举 Home owner、不建立 single-owner hosting、不通过 proxy 共享 Web profile，也不为 `web` / `ellamaka-tools` 增加宿主级 writer lock。部分 DSH plugin/backend 可能尚未提供完整的跨进程一致性保证，因此多个 DSH-enabled 实例共享同一 Home 仍存在上游并发风险；该风险与直接运行多个官方 DSH 实例相同，是当前接受的已知限制。用户希望避免该风险时，可自行只保留一个实际启用 DSH profile 的实例；Web 与 Tools 分别使用各自的启用事实关闭。

**核心容器由同一 Runtime host 拥有**。Web 与 tools 使用独立 Cordis context；Web 的冷重建可使用受管子进程，tools 保持 session-free backend。它们与用户独立启动的实验进程是不同生命周期边界，不通过共享 Web Home owner 解决上游并发问题。

## Workbench Integration

### Enablement

DSH Web 是独立于 Ellamaka Native Assistant 的用户界面核心。是否为当前 Server/sidecar 启动 Web profile 由 Wopal 全局设置 `wopal.dsh.web.enabled` 决定：

```jsonc
{
  "wopal": {
    "dsh": {
      "web": { "enabled": true },
    },
  },
}
```

该键只从 `$WOPAL_HOME/config/settings.jsonc` 读取，默认值为 `true`。Space 的 `settings.jsonc` / `settings.local.jsonc` 不覆盖这个值，因为同一个 Server/sidecar 只承载一个 Web profile。Workbench Settings 通过统一 `config-v2` 设置接口修改这个全局事实；首个版本返回 `restart-required`，运行中的 Web profile 不因磁盘值变化被即时挂载或卸载。重启后，Runtime health 的 `dsh.web` 反映新的生效状态。

这个开关只管理 Web profile。`ellamaka-tools` profile 由 Ellamaka 进程自己的环境开关管理，Space 是否采用 DSH 沙箱工具由 `wopal.pluginConfig.dsh-adapter` 决定；三者互不代替。

### Hosting Model

DSH iframe 在 [Workbench](./DESIGN-workbench.md) 中拥有独立的固定 DSH Tab，不再替换 General/Assistant 内容。Runtime 的 `dsh.web` 是这个 Tab 的运行时事实：`disabled` 时不显示 DSH Tab；`preparing` 时 Tab 已存在并显示启动状态；`ready` 后加载完整 DSH iframe；`degraded` 时保留 DSH Tab 并显示不可用/诊断状态。

- DSH Tab 与原生工作区相互独立。用户切换 Tab 只改变可见性，不把一个表面自动替换成另一个。
- Web profile 启用时，Workbench 从首次得到 `preparing`/`ready`/`degraded` 意图起稳定保留 DSH Tab；sidecar 重启的中间未知状态不把它闪退成 Assistant。
- iframe 只在当前 sidecar generation 的 `dsh.web=ready` 后请求受控入口并设置有效 `src`。新 generation 未 ready 前不请求新的入口，也不通过 `/dsh/` fallback 抢跑。
- iframe 首次成功加载后保持 keep-alive；Tab 切换不重载 DSH 会话。sidecar generation 变化后，等新 generation `ready` 再更新入口。
- iframe 覆盖内容区，DSH 自带侧栏。

### Iframe Origin Derivation

iframe 的来源地址优先取认证入口，回落 `<server url>/dsh/` 派生，不写死相对路径。

原因是开发模式下前端与后端分别监听不同端口，相对 `/dsh/` 在开发页面会解析到前端来源。开发下经代理指向页面来源的 `/dsh/`，Desktop 与生产指向后端来源，两侧都命中挂载点。

## Wopal Gateway Provider

Web profile 的 Host 通过 Bridge（[dsh-llm-wopal-gateway](../packages/dsh-llm-wopal-gateway/src/index.ts)）从当前 DSH 闭包装配 `wopal` LLM adapter（目录与缓存键适配契约见[目录标准化适配决策](./proposals/implemented/architecture/2026-12-09-gateway-catalog-adaptation.md)）。它与既有 Provider 一起使用原生选择器和会话工具机制。模型目录与原生 Runtime 共用 `@wopal/wopal-gateway-client` 从 Ellamaka 全局连接读取的顶层目录结果，模型、档位和请求连接由 `prepareCall` 固定。Host 的模型列表变化通过 `llm/models-updated` 通知选择器。

适配器以 `id` 作为模型显示名称，`context_window` 映射为 `context.contextWindow`（缺失保持 `undefined`），`max_output_tokens` 映射为 `defaultMaxTokens`。输入模态 `inputModalities` 仅投影 DSH 可发送的 `text` 与 `image`：目录缺失 `input_modalities` 时保守投影为 `["text"]`（DSH 核心将 `undefined` 视作未声明模态限制，不会拦截或降级图片），明确 `[]` 或过滤后为空时保留 `[]`。思考档位使用 Gateway 发布的固定有序七档 `effort.supported_levels`，Provider Default 保持未设置并省略 `reasoning.effort`，明确选中的有效档位原样发送。Responses 请求仅在 `capabilities.temperature === true` 时发送 `temperature`（不发送 `top_p`），输出上限遵循 `options.maxTokens ?? model.max_output_tokens`，存在有效非空 `options.sessionId` 时将原值作为 `prompt_cache_key` 发送（无有效会话 ID 时省略），并保留可选摘要与加密回放内容选项。

Responses 流内失败按错误码区分鉴权、限流、上下文溢出和通用上游失败。适配器将安全诊断和可用的重试等待时间交给 DSH 的原生错误处理。

`/refresh-models` 按需刷新当前进程的目录。`--reset-effort` 在刷新成功且当前会话空闲、模型仍可用时，通过原生 SessionController 提交省略档位的选择。刷新失败或无法提交选择时返回诊断。工具 profile 的 LLM 请求职责留在原生 Runtime。

## Business Rules and Failure Boundaries

- **核心内置 Bundle 与服务门禁**：`@deepseek-ai/dsh-base` 与 `@deepseek-ai/dsh-web-app` 缺失或版本不兼容跳过时，`web` 容器挂载直接失败进入 `degraded`；第三方扩展不兼容时保留磁盘声明与诊断并跳过该插件，不阻断核心 Web 启动。
- **单一闭合依赖来源**：`web/pnpm-workspace.yaml` 固定 `autoInstallPeers: false`，禁止把 `@deepseek-ai/*` 写入 `web/node_modules`；`pnpm` 缺失时在安装入口直接报错。
- **Web Tab 与 iframe 稳定边界**：`wopal.dsh.web.enabled` 仅从用户全局配置读取且修改后需重启生效；sidecar 未 `ready` 前不请求 `dshEntry` 或抢跑加载 `/dsh/`，子进程异常退出时有界收集 stderr 并标为 `degraded`。

## References

| 文档                                                                 | 引用目的     |
| -------------------------------------------------------------------- | ------------ |
| `research/deepseek-harness-architecture-and-integration-research.md` | DSH 全景调研 |
