# DSH 集成基础设计

> **Status**: Active
> **Updated**: 2026-12-02
> **Parent**: `./DESIGN.md`
> **Parent Architecture**: `../../../docs/products/wopal-space/DESIGN.md`
> **Parent Product**: `../../../docs/products/wopal-space/PRD.md`
> **Sibling DESIGNs**:
>
> - `./DESIGN-wopalspace.md` — WopalSpace Setup 对 CorePreparation 的上层消费边界
> - `./DESIGN-desktop.md` — Desktop sidecar 的 Host Environment 与启动边界
>
> **Scope**: DSH v0.2 的运行资源、固定 Home 基本防护、切代前备份与 profile 生命周期。

## Overview and Scope

DSH 是 Ellamaka 集成进来的第二个核心：它提供完整 Web 界面和工具执行能力，Ellamaka 负责把它固定成产品的一部分。这个模块就是那层固定——物化 DSH 依赖闭包、守住唯一的 DSH Home、切换版本前先备份，并按入口需要只准备本次真正启用的 profile。

最需要注意的一条：Home 只能有一个，且版本只能前进。较新的闭包取得所有权后，较旧的构建再也打不开它，没有任何降级或自动恢复路径。

本文只讲 Bridge（`@wopal/ellamaka-cordis`）内部的闭包、Home 与 profile 生命周期。Web 界面与插件供应链归 [Web profile](./DESIGN-dsh-web.md)，工具容器的装配与工具投影归 [工具容器](./DESIGN-ellamaka-tools.md)。

Bridge 就是 `@wopal/ellamaka-cordis` 包。它负责加载本产品固定的 DSH、准备共享 closure/Home、按入口需要独立挂载 `web` 与 `ellamaka-tools` profile、适配 Bun/Electron 执行差异，以及把 Tools profile 接到 Ellamaka。普通工具、Web PTC 程序执行和沙箱的底层能力由 DSH 提供；Ellamaka 只向 Native Agent 投影普通工具。

内部 dsh-adapter 也在这个包中；opencode 只注册插件和提供引擎回调，不保存另一份 DSH 适配代码。CLI 用 Bun，Desktop 用产品自带的 Electron utilityProcess，二者编译同一份 Bridge 源码。

## Runtime Ownership

基本安全边界保护唯一的 DSH Home，使较新的闭包取得所有权之后，较旧的闭包无法再打开它。

1. `$WOPAL_HOME/dsh/home` 是唯一的活动 Home。
2. Ellamaka 维护一个递增的 closureVersion，CLI 与 Desktop 构建共用。当锁定的 DSH 闭包或产品自有的 DSH 文件发生可能影响 Home 数据的变化时提升它。产品的 SemVer 与发布通道不用于判断 Home 兼容性。
3. 每个启用 DSH 的运行实例在使用 Home 期间持有共享 OS 锁。同一 closureVersion 可以在多个进程中并存。切换到较新版本必须取得同一把锁的排他形式，因此仍在运行的旧实例会阻止切换。
4. 较新版本写入 Home 之前，产品先完成备份，再记录新版本。备份或状态写入失败则禁止 DSH 激活。较旧版本面对标记了更新版本的 Home 时拒绝打开。
5. 一个小的持久 managed marker 记录 Ellamaka 已接管该 Home。既无 marker 也无版本状态的历史 Home，在操作员确认旧 DSH 进程已停止、持排他锁并完成备份之后，一次性接管。产品绝不自行接管无版本 Home。若 marker 存在但版本状态缺失，或任一元数据文件损坏，报告未知状态并拒绝写 Home。不得从 DSH 私有文件推断它的历史。
6. 若新版本可能已写入 Home 之后激活失败，保留备份并报告失败。不自动恢复 Home，也不启动旧闭包。
7. DSH 拥有自己的私有数据格式。Ellamaka 不建立兼容图、数据转换器、自动恢复流程或恢复命令。DSH 失败只降级 DSH，原生 Ellamaka 保持可用。
8. 真正启动 Runtime 的产品只准备自己的 DSH 资源。Setup 不扫描其他已安装产品，也不准备它们的 Home。

| 路径                                     | 用途                                                  |
| ---------------------------------------- | ----------------------------------------------------- |
| `$WOPAL_HOME/dsh/home`                   | 唯一的活动 Home                                       |
| `$WOPAL_HOME/dsh/closures/<fingerprint>` | 产品固定的 DSH 运行时，目录名取闭包内容指纹的前 12 位 |
| `$WOPAL_HOME/dsh/backups/<timestamp>`    | 版本切换前生成的副本                                  |
| `$WOPAL_HOME/dsh/state/current.json`     | 活动 closureVersion                                   |
| `$WOPAL_HOME/dsh/state/managed`          | 最小持久所有权标记，不含历史，也不含 DSH 私有 schema  |
| `$WOPAL_HOME/dsh/state/home.lock`        | 共享使用与排他版本切换                                |
| `$WOPAL_HOME/dsh/staging`                | 临时物化区                                            |

该锁把版本切换与正在运行的 DSH 进程串行化。运行状态只记录活动闭包版本，不描述 DSH 的私有数据 schema。

## Dependency Closure

### Release Boundary

`packages/ellamaka-cordis/package.json` 以 `@deepseek-ai/dsh` 作为官方 DSH 包的唯一版本入口。官方子包通过该入口的依赖树解析。此外，`package.json` 单独固定运行时桥接包 `node-addon-require-builtin`，供 Electron 官方 HMR 加载原生 realm bridge。

构建脚本从这两个直接依赖生成 `dsh-runtime-manifest.json`。Arborist 根据清单解析完整依赖树，生成 `dsh-runtime-lock.json`，记录顶层和嵌套依赖的确切版本。生成检查核对 `package.json`、清单指纹和锁中的直接依赖版本。

升级 DSH 由一条命令完成：`bun run dsh:upgrade <version>` 更新版本入口、重新生成 `bun.lock` 与两个运行时清单、提升 `closureVersion`，并运行工具容器的固定行为回归。命令可以重复执行：中途在某一步失败后重跑，得到同一个目标代数。目标版本低于当前钉住的版本时命令拒绝执行；`--dry-run` 只报告将要发生的改动。

升级的验收标准分别是 `ellamaka-tools` 普通工具回归通过，以及 `web` 使用官方 `ptc` preset 实际执行 `run_code` 并通过 Web 行为检查。官方配置和数据格式的升级行为由 DSH 拥有；出现真实不兼容时，依据对应发布说明和失败诊断做具体修正。Ellamaka 保留必要的宿主接线，不建设预测未来破坏性变更的装配转换层。

Ellamaka 源码维护一个递增的 `closureVersion`，CLI 与 Desktop 构建共用。当锁定的 DSH 闭包或产品自有 DSH 文件发生可能影响 Home 数据的变化时提升它。Home 兼容性仅由 `closureVersion` 判定，与 CLI/Desktop 的产品 SemVer 及发布通道解耦。

代际提升由一道只读检查保证。检查把 CLI 与 Desktop 的已提交 release 放进同一个 generation frontier：只有对应 immutable versioned manifest 存在且 ReleaseIdentity 与 namespaced tag、source commit 都一致的 release 才进入集合；只有 tag、没有有效 manifest 的发布尝试不算已提交 release。每个 release 从其源码读取 `closureVersion`，没有该字段的 release 记为 generation 0；frontier 取全部已提交 release 的最大 generation。仓库没有任何可确认的已提交 release 时检查失败，不把未知历史降级成 generation 0。

检查的 guarded fingerprint 由钉住的 DSH 版本和一份显式登记的 Home generation inputs 组成。generation inputs 是所有可能改变 `$WOPAL_HOME/dsh/home` 持久内容或目录结构的产品源码输入，包括直接执行文件写入的模块和被这些模块写入 Home 的间接 payload 源。比较历史 release 时使用**当前契约里的 input path 集合**投影到那个 release；某个 input 当时不存在时把稳定的 `absent` 标记计入 fingerprint，而不是把历史 release 判坏。这样新增或重命名 generation input 会自然改变 fingerprint，并要求提升 generation。当前 checkout 自己声明的 input path 若不存在则属于契约损坏，检查失败。

当前 fingerprint 与 frontier generation 的已提交 release 不一致时，当前 `closureVersion` 必须严格大于 frontier；一致时当前值不得低于 frontier。若多个正数 frontier release 使用同一 generation 却具有不同 fingerprint，该 generation 已经不能作为唯一兼容边界，检查以 `DSH_HOME_GENERATION_CONFLICT` 失败，新的发布必须先提升 generation 重新收敛。

generation inputs 由 `packages/ellamaka-cordis/src/runtime/home-generation.ts` 的导出常量单点维护。一个 AST 契约测试扫描 `src/` 下的生产 TypeScript（排除 `*.test.ts` 与测试 fixture）对 `node:fs`、`node:fs/promises`、`fs`、`fs/promises` 的文件系统调用：明确的只读 API 进入白名单，其余调用一律视为 mutation candidate；candidate 所在源码必须登记为 generation input，或登记为带原因的显式例外（只允许证明写入 Home 之外，或证明该写入不改变 generation 兼容语义）。named、aliased、namespace 与 default import 都要解析；未知 fs API 默认失败。该测试负责防止直接 mutation sink 漂移，不声称自动推导跨模块数据流或第三方库内部写入；通过既有 helper、payload 或第三方边界改变 Home 内容的源码仍按 generation-input 契约显式登记，长期规则见 `packages/ellamaka-cordis/AGENTS.md`。

### Materialization

在读写 Home 之前，先在 `$WOPAL_HOME/dsh/staging` 物化并校验产品固定的 DSH 依赖闭包，通过包完整性检查后再就位到 `$WOPAL_HOME/dsh/closures/<fingerprint>`。指纹相同的完整闭包直接复用。下载、解包或必需包校验失败时，在触碰 Home 之前终止准备。

入口先解析两个独立启用事实：`wopal.dsh.web.enabled` 决定是否需要 Web profile，`ELLAMAKA_DSH_TOOLS` 决定是否需要 `ellamaka-tools` profile。两者都关闭时，在 DSH 专属环境设置、文件访问、网络访问、物化与 profile 挂载之前短路。

### Loading and Status

从产品的 install anchor 解析 DSH 运行时 API，使 Bridge 与 DSH 包使用同一份已安装闭包。

每个 profile 独立使用同一组状态：

| 状态      | 含义                                                                         |
| --------- | ---------------------------------------------------------------------------- |
| disabled  | 该 profile 未被当前入口请求                                                  |
| preparing | 该 profile 所需的共享资源或自身装配仍在准备                                  |
| ready     | 该 profile 已通过加载与激活检查，可以发布自身能力                            |
| degraded  | 该 profile 本次加载不可用；另一个 profile 与原生 Ellamaka 按各自状态继续工作 |

Runtime health 分别暴露 `dsh.web` 与 `dsh.tools`，并携带稳定失败原因、当前构建的 closureVersion 与已记录的 Home 版本（可得时）。不要让消费方直接检查 Home 状态。只有在所请求的 profile 通过加载与激活检查之后，才发布对应路由、工具或句柄。

共享 closure/Home 准备失败只使当前请求的 DSH profile 进入 `degraded`，不阻断原生 Runtime 与模型会话。Web profile 加载失败只影响 DSH Web 界面；Tools profile 在**加载阶段**失败时，`dsh-adapter` 不启用，Ellamaka 继续提供 Native Tools。Tools profile 一旦发布 `ready` 且当前 Space 启用了 adapter，工具调用固定走 DSH；此后的 sandbox 拒绝、approval 拒绝、参数错误、超时或工具/provider 错误直接作为本次调用失败返回，绝不改用 Native Tool 重试。已发布的 Tools 容器随后失效时继续沿用 fail-closed 请求语义，宿主生命周期可以在明确的新加载周期中重新判定 profile 状态。

### Compiled Runtime

打包后的运行时必须通过 install anchor 从产品固定的闭包解析 DSH。要在真实 CLI 二进制与 Desktop sidecar 上验证该路径；仅源码层的包解析不足以证明。

Gateway 的 Host 插件跟随 Web profile 生命周期。CLI child 和 Desktop sidecar 各自读取 Ellamaka 全局连接，并从当前闭包解析 DSH LLM 接口。Gateway Web 装配变更随 Home generation 校验。

## Profile Runtime

### Declarations and Layers

profile 的 `package.json` 声明有序 `dsh.profile.bundles` 与外部插件 `dependencies`，是安装与激活的真相源。官方内置 bundle（`@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-web-app`）从外部安装闭包（`installAnchor`）加载，不在 `profile/package.json` 的 `dependencies` 中锁定版本，也不安装到 `profile/node_modules`。`profile/pnpm-workspace.yaml` 固定 `autoInstallPeers: false`，外部插件声明的 `@deepseek-ai/*` 对等依赖不写入 `profile/node_modules`，运行期统一路由到当前活动的 DSH 闭包。

两个 profile 分别拥有自己的装配。`web` 跟随官方 Web 模板与 bundle；`ellamaka-tools` 从空根以官方 YAML 声明所需插件和服务，其初始 bundle 列表不包含 `dsh-base`。tools 的配置与行为契约归工具容器设计，Web 的官方配置不成为 tools 的隐含依赖。

`cordis.patch.yml` 是用户补丁层；`cordis.yml` 是运行期合成根锚点（非用户配置文件）。完整配置按下列顺序求值：内置基础层 → bundle 层 → profile 补丁 → Home 补丁 → 宿主注入层。宿主注入层包括运行参数、Home 路径和宿主能力约束。一般用户配置保留覆盖能力；运行时不可执行的后端、无会话容器边界和禁用的 telemetry 由宿主约束保护。

ProfileRuntime 拥有 profile facts、完整补丁生成、包解析、root Include、mutation queue、验收与释放。启动、配置转储和重放共用同一生成过程，后续重放重新读取实际声明文件。

宿主复用官方 profile 文件格式与初始化原语：缺失的 Web profile 使用官方模板，缺失的 tools profile 使用产品最小装配声明。已有声明文件保持用户内容不变（若 `$DSH_HOME/cordis.patch.yml` 被意外清空为空白文本，准备阶段将其恢复为官方空数组模板 `[]`）。运行期 Include/EntryTree 通过当前公开的 `commit(change)` 与刷新机制维护已装配声明。宿主仍将 `profile/cordis.yml` 视为非用户持有的合成根，在准备阶段和每次 `mountProfile` 启动前重置为 `[]\n`，避免旧的装配根参与下一次合成。

### Boot Contract

DSH v0.2 使用 `createRuntimeResolution` 提供不可变的包映射，`auditStartupEntries` 提供启动审计，`prepareProfilePatches/reconcileProfilePatches` 提供版本兼容与激活诊断。

装配时注入 profileContext：name、dir、patchPath、installAnchor、cwd、home、startedBundles、overlays、telemetryDisabledEnv。overlays 包含必要的宿主约束，使原生设置与插件管理操作使用同一策略。

`loadProfile` 与 `prepareProfilePatches` 按 `includePrerelease: true` 校验每个 bundle 与插件行的 `peerDependencies`（同时支持 `profile/compatibility.json` 的精确版本豁免）。Web 当前模板的核心 bundle（`@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-web-app`）缺失或跳过时 Web 挂载直接失败；tools 的必需性由自身声明的服务与工具契约判定。用户或第三方扩展 bundle 因版本不兼容进入 `skippedBundles`（或补丁行进入 `skippedIncompatible`）时，宿主保留官方告警诊断；所需能力仍满足各 profile 的验收契约后才可发布 ready。

App Boot 审计后，宿主检查采用的必需服务和工具：`web` 检查核心 Web 服务与官方 `standard` preset 可解析、可绑定；用户保存的 `selectedDefault` 属于可选会话选择，不作为 Web 启动条件。用户 preset 缺失、版本不兼容或定义损坏时保留相应诊断，让 Web 界面继续提供插件管理和修复入口。`ellamaka-tools` 检查本平台全部采用工具均已实际注册到 `tools` 服务（详见 `./DESIGN-ellamaka-tools.md`）。插件等待服务的警告不能等同于完整挂载成功。

## Host Compatibility

### Host Environment Input

Desktop 的 WOPAL_HOME 来自 Main 启动时确定的产品根；sidecar 的 DSH_HOME 是同一根下的绝对 `dsh/home` 目录。该根与全局设置、Main 的 DSH 诊断路径、IPC Home 保持一致，sidecar 重启复用本次结果。详细启动顺序由 Desktop Host Environment 定义。

DSH Bridge 不拥有第二套 Desktop 宿主环境。它运行在当前 Ellamaka host 进程中，并把该进程环境作为 DSH 运行时的父环境来源：Desktop 入口由 Electron Main 把一次解析出的 Host Environment 显式传给 sidecar；CLI、TUI 与 `serve` 入口使用各自启动进程实际继承的环境。Web 与 `ellamaka-tools` profile 因此共享当前 host 的同一份上游环境事实，不各自重新执行 login-shell probe。

DSH 的 Browser Terminal、bash/pwsh tool 与其他走 `ctx.subprocess` 的本地子进程继续使用官方 subprocess seam。`subprocess-local` 以 DSH 的 `scrubbedParentEnv()` 构造 child base，再叠加调用方显式 env。官方规则保留 `PATH`、Home、locale 与 proxy 类环境，并过滤 credential-shaped ambient 名称与 ambient `DSH_*`；Ellamaka Bridge 不复制这套 scrubber，也不为了 Desktop Host Environment 绕过它。这样 Desktop 修复后的用户 `PATH` 会自然进入 DSH 执行链，而 DSH 自己的 child-env 安全语义保持由 DSH 版本拥有。

DSH 的 `shell-env` 插件是另一层概念：它为每次模型 shell 执行构造受管理的 `DSH_*` 运行时 overlay，例如 session/profile/Home 事实。它不是操作系统 login-shell 环境加载器，也不负责恢复 Desktop GUI 缺失的 `PATH`。Sandbox provider 消费最终 child env 并施加文件/进程执行限制，不重新初始化用户 shell 环境。

### Package Routing

带完整 resolution 的官方 PluginPackages 使用 Node 内部模块拦截器。Bun 使用官方支持的 metadata-only 模式，模块路由由 Bridge 拥有；Desktop 采用同一宿主解析契约。

首次启动自动接入 Bridge 的元数据资源解析，使用已选闭包与当前 profile 的 ESM 导出条件读取 package.json、locale 与受限图标，不执行插件代码。PluginPackages.metaOf 覆盖运行时/预设清单；PluginManager.listBundles 的公开子类适配覆盖官方可选 bundle 与已安装 bundle 清单。该子类由公开 EntryTree.import 路由接入，保留官方配置、Remote 方法标记、安装流程和兼容性诊断，不修改上游包、私有 Node 解析器或用户配置文件。

全新 home 的冷启动验收同时覆盖两类清单：官方资源的本地化字段正确、元数据错误为零、已启用全局插件和默认预设无失败或等待状态。缺少可选资源继续遵循官方契约；损坏元数据、图标越界及包版本不兼容保留真实诊断。API/token 等个人配置由用户自己维护，不以人工修补元数据作为首次启动前置。

Bridge 根据不可变运行时映射维护 `profiles/node_modules` 的官方解析层。插件实体与依赖位于当前 profile 的 node_modules，官方 peer 指向同一闭包。外来实体冲突产生诊断，宿主不覆盖用户的真实目录。

公开 EntryTree import 边界把裸包名解析为绝对模块 URL：官方包从闭包解析，外部包从当前 profile 解析。相对路径以所属声明文件为锚点，嵌套 group 使用相同规则。解析遵守 package exports 的 import/runtime 条件，缺失项明确失败。

Loader 的 internal 值保持真实。宿主不使用 Node 私有加载器模拟对象；第三方插件必须通过 Bun 兼容预检。

### Standard APIs

Bridge 按固定 DSH 闭包检查 Bun 与 Node 的公开宿主 API。Bun 已提供的接口直接使用；Web profile 在 Bun 宿主加载官方 PTC provider 时，若缺失 `node:module.stripTypeScriptTypes`，只在模块加载侧提供经过目标发布包验证的最小 strip-only 适配。该适配只属于 Web 的宿主模块兼容，普通 Tools profile 不加载 PTC provider。官方 Node Worker 的模块加载器、fd7 控制通道和 RPC 协议均保持原样。

模块和沙箱错误分类使用结构化 code/errno。Web PTC 宿主模块不兼容、Node 缺失或 Worker 失败时报告明确的 `dsh.web` 诊断；普通 Tools profile 的失败仍遵循既有 Native fallback 与已采用后 fail-closed 的区别。

### DSH Web PTC Node Worker

DSH Web 的 PTC 子进程使用符合所选 DSH 版本要求的 Node 24。CLI 不在 Bun 可执行文件中内置 Node；当 Web profile 启用时，现有 `CorePreparation.prepare(host)` 在 Onboarding 的可见准备阶段下载、校验并安置受管理 Node，已有安装则验证后复用。Setup 已完成的机器在启动 Web 的 host preparation 中执行同一检查。Desktop 使用 Electron 已携带的 Node 24，不另行下载。Bridge 通过官方 `launch: { kind: 'node-script', executable, bootstrapPath? }` 指向经验证的绝对路径与官方 bootstrap；不使用系统 PATH 或用户全局 Node 版本。

DSH subprocess 负责 fd7 控制通道、`createProcessRpc`、沙箱、超时、取消、输出预算与子进程清理。Bridge 只提供可信 Node 路径、运行时验证和 Electron 启动接线。Web PTC 仅通过受控的官方 `node-script` Node Worker 协议执行，不在 Bun 中模拟或改写 PTC 子进程；通用 Bun subprocess 能力继续保留。Node 缺失或运行校验失败时仅标记 Web PTC 不可用，普通 Native Agent 和 Tools profile 保持独立。

## Configuration Lifecycle

### Serialized Mutations

每个 profile 的 HMR 服务提供 `watchConfig(filename, refresh)` 与 `runExclusive(operation)`。`registerConfig` 使用同一套监听注册。宿主配置监听、configEditor、settings 和 pluginManager 共用一个队列。pluginManager 在事务里调用 `reconcileProfile(requiredIds)` 应用最新配置，并把指定条目能否激活纳入结果。

Electron Web 在 Node 内部加载器与原生 realm bridge 同时可用时挂载官方 HMR，覆盖模块替换和配置重放。启动验收通过且必需服务就绪后才提交 `appReady`。tools profile 与 Bun Web 使用 Bridge 适配器。

监听等待 ready，规范化路径并拒绝重复注册。Bun 使用 DSH 的精确路径监听。macOS 上，Bun 同时定期读取目标文件，从注册时的内容开始比较，连续两次读到同一份变化后才回放。文件事件与定期读取共用内容去重和事务队列，注销会关闭两者并等待已开始的回放。关闭后的队列拒绝新操作，也拒绝嵌套事务。

监听范围包括 profile manifest、profile 补丁与 Home 补丁。启动与回放按内置基础层、bundle 层、profile 补丁、Home 补丁、宿主注入层的顺序合并。各 profile 按文件内容变化触发重放。lastObservedInputs 与 lastAppliedGeneration 分别保存观察和成功状态，相同坏输入不会形成重复激活风暴。

### Activation and Recovery

配置激活在串行事务里保存上一份成功补丁，执行完整求值、兼容预检、重放和服务验收。官方 HMR 的前置校验若在修改 Include 前失败，直接返回错误。已修改的 Include 会恢复到原补丁，并在 Loader 稳定后复验。恢复或复验失败时记录并返回两个错误，当前挂载无法确认已恢复。

原生 reconcile 的失败诊断与宿主回滚是两个责任。配置队列对原生管理操作抛出的错误也执行恢复，确保 CLI 和 UI 使用一致的失败语义。

两种模式都能重放新增 bundle、启停和配置修改。官方 HMR 还可替换它能驱逐的 profile 模块。包路径变动（`package-moved`）、宿主模块或无法安全驱逐的模块需要重启。Bridge 适配器只重放配置，代码替换要靠新进程加载。闭包版本变更由产品启动边界承接。

Electron 使用产品内置 Node。宿主以官方 LocalSubprocessRuntime 的子类提供同一个公共 subprocess 服务，仅在控制通道、当前 Electron 可执行文件与官方 PTC bootstrap 三者同时匹配时恢复 `ELECTRON_RUN_AS_NODE=1`。控制协议、沙箱包装、进程所有权、取消及回收仍由 DSH 管理；用户不需要安装独立 Node。程序求值前清空环境变量。

Bun 在引擎和界面 preload 之前安装 Node diagnostic 兼容层，解决 `getSystemErrorMessage` 的命名导出初始化时序；Node 原生实现保持。该处理仅涉及公开 builtin 函数，不伪造 Loader internal 或私有 Node 接口。

Bun 的 Web PTC 宿主适配只处理公开模块加载接口的差异，程序执行交给 CorePreparation 准备的 Node 24 Worker；源码 CLI 与正式编译 CLI 使用相同官方 `node-script` 启动协议。Web 的真实 PTC 程序、fd7 通道、长输出、连续调用、取消、超时和回收必须在 macOS、Linux、Windows 的制品上验证；Node Worker 未通过验证时不得发布 Web PTC Ready。

## Core Readiness and Preparation

Core Preparation 是 `@wopal/ellamaka-core` 的代码级 readiness service。它不表达“整机 Ellamaka 是否 Ready”，而是回答**某个具体产品/build 或某个 Space instance 是否具备它自己需要的运行资源**。

统一状态为 `READY | NEEDS_PREPARATION | PREPARING | BUSY | DEGRADED`。`inspect` 只读 facts；`prepare` 对同一 target single-flight。

`host` 指当前运行产品的 build-bound target，不是整机全局状态。产品 identity 由宿主注入；调用方只选择目标，不指定内部 steps。产品入口注入 Cordis contributors，instance contributor 使用可独立运行的配置声明读取与依赖准备原语。

结果同时保留各 capability/step 的状态与稳定 reason，产品入口只激活已 Ready 的能力。进度使用 `CorePreparationEvent`，包含 run/target/step identity 和实际 phase；计量值只在底层可度量时出现。取消在安全检查点生效，已开始的持久提交完成或明确失败后才释放锁；订阅者断连不取消共享任务。

READY 是观察结果，不是 Home 使用许可；DSH Activation 必须重新检查当前 closureVersion，并持有 Home lock。

产品入口从自己的 Core Runtime Descriptor 取得 build identity、closureVersion 与所需 resources：

```text
ellamaka serve/web -> prepare current CLI build -> activate required DSH
Desktop sidecar    -> prepare embedded build    -> activate required DSH
TUI                -> prepare current build     -> activate entry-required capability
ellamaka run       -> native Core only; DSH branch permanently disabled
```

`wopal setup` 不调用 CorePreparation，也不读取其他产品 descriptor；它启动的 `ellamaka serve` 按正常产品启动路径准备当前 build。

Wopal-managed serve 的 Runtime health 回显启动时注入的 `managedInstanceId`，用于 CLI 核验进程所有权。身份由宿主启动配置绑定，普通 HTTP request 不能替换；health 的 DSH/Core detail 与该管理身份互不替代。

Space instance 只有在 `.wopal` 物化后才准备 path-plugin dependencies。`space.init` 主动准备；Runtime 第一次激活该 Space 时 `inspect(instance)` 并保留 fallback。Instance failure 只影响该 Space。

DSH Preparation 与 Runtime Activation 分离：CorePreparation 负责共享 closure/Home 与本次实际请求的 profile 准备；真正产品入口再独立执行 `mountDshWeb` / `mountDshTools`。Web profile 是否请求由全局 `wopal.dsh.web.enabled` 决定，Tools profile 是否请求只由进程环境 `ELLAMAKA_DSH_TOOLS` 决定。Server 不分成 Bootstrap/Full 两套 Runtime，某个 profile 的 PREPARING/DEGRADED 只影响该 profile。

`/global/health` 的 DSH 状态按 profile 分开表达：

```ts
dsh: {
  web: "disabled" | "preparing" | "ready" | "degraded"
  tools: "disabled" | "preparing" | "ready" | "degraded"
}
```

`web` 只描述 DSH Web profile 是否可以提供 Workbench 界面；`tools` 只描述 `ellamaka-tools` profile 是否已经成功加载并可以供 `dsh-adapter` 采用。单次工具执行的 sandbox deny、approval deny、参数错误、超时或 provider 错误都是调用结果，不改变 `tools` profile 的 ready 状态，也不得触发 Native Tool 重试。

独立 `ellamaka dsh init` 不属于目标态；DSH preparation 统一由真正需要 DSH 的产品入口按需完成。

## Closure and Startup Lifecycle

### Product Binding

每个 Ellamaka 产品构建携带自己的 closureVersion 与固定的 DSH lock。只有真正启动的产品参与 Home 访问。休眠的 CLI、stable Desktop 或 beta Desktop 安装不影响正在运行产品的准备。

由同一组闭包输入构建的 CLI 与 Desktop 使用同一版本。产品的发布版本或通道不决定使用不同的 Home 版本。

### Core State and Preparation Integration

Core Preparation 提供共享 DSH closure/Home 与按需 profile 步骤。产品入口先解析启用意图，再只准备自己需要的 profile：Web 由全局 `wopal.dsh.web.enabled` 决定，Tools 由当前进程的 `ELLAMAKA_DSH_TOOLS` 决定。两个 profile 都未请求时跳过全部 DSH 准备；任一 profile 被请求时，共享 closure/Home 只准备一次。

Home 检查与版本变化使用唯一的 Home 锁。进程只要可能访问 Home，就持有共享锁。版本变化必须取得排他锁，因此旧 DSH 进程仍在使用 Home 时无法进行。

### Home Version Check and Backup

在准备 profile 或激活 DSH 之前，在 Home 锁下比较产品版本与 `state/current.json`。有效的已记录版本始终优先于缺失的 marker：较旧运行时仍然拒绝它，较新运行时仍然需要正常的备份/切代。缺失 marker 不会重置 Home 版本：

| Home 状态                                      | 处理方式                                                                                  |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Home、marker 与 state 全都不存在               | 首次准备在激活 DSH 之前记录版本与 managed marker                                          |
| Home 存在，但既无 marker 也无版本状态          | 在操作员一次性确认旧 DSH 进程已停止、并持有排他锁之后，备份 Home，再记录当前版本与 marker |
| marker 存在但版本状态缺失，或元数据不可读/无效 | 报告未知状态，保留文件并拒绝写 Home                                                       |
| 版本状态有效但 marker 缺失                     | 保留已记录的版本；在激活前于排他锁下补齐 marker，不把 Home 当作无版本处理                 |
| 记录版本等于产品版本                           | 在共享锁下使用该 Home                                                                     |
| 记录版本新于产品版本                           | 拒绝访问；不降级，也不修改 Home                                                           |
| 产品版本更新                                   | 取得排他锁，备份当前 Home，更新记录版本，再准备产品自有文件并激活 DSH                     |

备份或元数据发布失败时，候选运行时得不到任何 Home 写权限。版本与 marker 使用原子文件写入发布；不完整的元数据会被报告，不会被自动清除或猜测。已有 managed Home 在版本更新失败时保留原有版本。备份是供人工恢复的副本，不是运行时目录；在可知时保留源 closureVersion 与 managed 元数据，无版本的历史来源则明确标为 unknown。Home 只保留最近 3 份切代备份，按备份目录名的时间前缀排序；本次新建立的备份始终保留，命名不符合产品规则的条目不计入也不删除。修剪在版本状态与 managed marker 都发布成功之后进行，修剪失败只记录一条受限诊断，不回滚已经完成的切代。无版本 Home 的首次接管属于离线升级边界：旧构建不持有这把新锁，因此仅取得锁并不能证明那些旧进程已经停止。Ellamaka 不校验也不翻译 DSH 私有数据格式。

无版本 Home 的接管是唯一需要操作员确认的 Home 变更。交互入口 TUI 与 Desktop 在本地应用旁呈现一次确认，并明确要求先停止旧的 Ellamaka/DSH 进程。非交互入口从不提示：它们通过 health 与准备结果报告 `DSH_HOME_LEGACY_ADOPTION_REQUIRED`，并指引操作员改用交互入口。确认后依次执行排他锁、以未知源版本备份、原子发布版本与 marker；任一步失败都不改动 Home。版本闸门保护所有参与本协议的构建。不感知该锁的构建仍在协议之外，因此不得对已接管的 Home 运行。

### Activation Failure and Manual Recovery

DSH 激活失败只降级 DSH。若新版本可能已经写入 Home，保留其记录版本并保留备份；不自动恢复数据，也不对它启动旧代码。

用户需要恢复备份时，必须先停止所有使用该 Home 的 Ellamaka/DSH 进程。恢复是人工离线文件操作，要把选定的 Home 副本连同与之匹配的已记录版本/managed 元数据一起还原；未知的历史版本不得猜测。本版本不提供恢复命令、自动恢复流程或恢复状态机。

### Preparation Progress Semantics

DSH 步骤发送 `@wopal/ellamaka-core` 的统一 `CorePreparationEvent`，不定义第二套 event type。`step` 分别为 `dsh.closure`、`dsh.home`、`dsh.profiles`；当 CLI 的 Web PTC 需要 Node 时，`dsh.closure` 的内部 `phase` 表达 node-download、node-integrity、node-ready 等准备进度，其他阶段仍可表达 materialize、integrity、home-version-check、backup、profile-seed、resolution/preflight 等细分。不新增独立的 Onboarding 安装器。

只有底层存在真实度量时才报告 current/total/unit。准备事件标明 Home version check、backup 和 profile 步骤，不暴露 Home 内容或 secret。各实际产品入口消费同一底层事件来源。

### Unified Entry Matrix

| 入口                     | Preparation                                                                                                                                                            | Runtime Activation                                                      |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `ellamaka serve` / `web` | Setup 未完成时由 Onboarding 触发 host preparation（Web 启用时同时准备受管理 Node）；Setup 已完成时按当前 CLI build descriptor 和实际启用 profile 检查/补齐 Node 与 DSH | Web/Tools 独立激活、独立状态；任一加载失败不撤销另一个                  |
| Desktop                  | Setup 未完成时由 Onboarding 触发 host preparation；已完成后读取当前 embedded sidecar descriptor，按实际启用的 profile 准备 DSH。Web PTC 直接使用 Electron Node         | Web/Tools 独立激活、独立状态；窗口不等待任一 profile                    |
| 默认 TUI                 | 无 Setup presentation，启动时兜底：读取当前 build descriptor，仅在 `ELLAMAKA_DSH_TOOLS` 允许时准备 Tools（不准备 Web）                                                 | Tools 加载成功后由 Space adapter 采用；加载失败时 Native Tools 保持可用 |
| `wopal setup`            | 自身不执行 DSH Preparation；它启动/reuse 的 `ellamaka serve` 按 `serve` 行处理当前 build                                                                               | 打开 Web Onboarding                                                     |
| `ellamaka run`           | 永久跳过 DSH 分支                                                                                                                                                      | 纯 Ellamaka Core；不探测、复用或挂载 DSH                                |
| `run --attach`           | 不创建本机 listener/目录 instance，不执行 CorePreparation 或 DSH 准备/挂载                                                                                             | 使用远端 Runtime                                                        |

Stable Desktop、Beta Desktop、external CLI 可以来自不同 release；真正运行谁，就由谁自己携带的 closureVersion 进入 Home version check。未运行的产品不参与准备。

`ellamaka run` 是固定的 DSH-disabled 入口，不执行 Home version check 或 DSH activation。即使机器上已有 DSH Home 或另一个进程已挂载 DSH，run 也不能复用、探测或挂载这些能力。

独立的 `ellamaka dsh init` 不属于目标态。closure/Home/profile preparation 统一由真正需要 DSH 的产品启动入口按需完成。

### Release Guidance

闭包版本变化在用户启动目标 Ellamaka 产品时处理。准备会在较新版本写入之前检查并备份 Home。若激活失败，备份保持为人工恢复材料；不尝试自动降级或恢复。

代际提升在合并前由只读检查判定，在打包前由发布关卡再次判定。发布关卡属于两个产品发布流程的组成部分，位于打包之前，内容依次为：准备并探测系统沙箱、检查引擎清单、检查完整依赖清单、执行代数检查、运行工具容器回归。任一步失败即中止发布，没有跳过或放行的分支。打包作业依赖这个关卡，不再各自重复清单检查。CLI 与 Desktop 的发布 workflow 还共享同一个 repository concurrency group，`cancel-in-progress: false` 且 `queue: max`，使一个 release 从 generation 检查到 immutable manifest 提交期间不会与另一个产品 release 并发，也不会用新的等待任务替换已有等待任务；后一个 release 因而总能看到前一个已经提交的 generation frontier。

仓库的测试门禁在三个位置运行，全部使用 Linux runner：每晚定时一次、手动一次、每次发布打包之前一次。日常提交只做静态检查与密钥扫描，不运行测试套件。

官方 adapter/preset/profile 自身必须在发布前修好并随产品发布，不能把产品代码修补责任推给用户 Agent。

### Commands and Ownership

| 组件                   | 职责                                                                                                                      |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Core Preparation       | `@wopal/ellamaka-core` 编排 contributors；API、single-flight、readiness、progress 归主 DESIGN 的 Core Readiness contract  |
| closure manager        | 固定 lock 的物化与 install-anchor 校验                                                                                    |
| Home version guard     | 唯一的共享/排他锁、closure 版本检查、较新版本写入前备份                                                                   |
| ProfileRuntime         | 产品自有 profile/plugin 的装配、审计、replay/release                                                                      |
| Runtime Activator      | 在持有共享 Home 锁的前提下激活已准备好的 profile                                                                          |
| internal dsh-adapter   | Tools profile `ready` 且当前 Space 配置采用时接入 Ellamaka；profile 加载失败时保持 Native Tools，已采用后的调用失败不回退 |
| Runtime startup caller | 未 READY 时调用 `CorePreparation.prepare(host)` 兜底；不复制 DSH mechanics                                                |

## Unified Reload and Lifecycle

后端把运行时单元的可重载能力统一为一个模型：一个 `ReloadController` 管理若干 `ReloadUnit`，每个单元独立用同一套生命周期协议重载。单元是由 Runtime host 管理的可重载边界：

| 单元                   | 状态源                                    | 重载含义                                                       |
| ---------------------- | ----------------------------------------- | -------------------------------------------------------------- |
| `global`               | 全局 config 与 provider                   | dispose 全部 instance 并重新 bootstrap，发出 `global.disposed` |
| `instance:<directory>` | 单目录 instance                           | `InstanceStore.reload`（dispose + bootstrap）                  |
| `dsh:web`              | web profile manifest / closure            | 重建 DSH web 容器                                              |
| `dsh:tools`            | ellamaka-tools profile manifest / closure | 重建 DSH 工具容器                                              |

**两级重载**：

- **Hot replay**：只重放配置/patch，不更换进程模块图。
- **Cold reload**：代码或包版本变化时，按 `drain → dispose → build → verify → publish → notify` 重建对应单元。这里的单元 revision 只用于重载事件，不是 DSH `closureVersion`。

**隔离边界**：Bridge 适配器进程内重挂载时复用同 URL 的已求值模块。冷重载通过新进程重置整个模块图。`dsh:web` 的 build 在独立可重启子进程中完成，宿主以 loopback HTTP 承接并稳定转发 `/dsh` 前缀。Desktop 复用 `utilityProcess`（现有 sidecar 已是同款）；bun standalone serve 以全新 bun 子进程承载 web 容器，宿主经 loopback 代理转发 `/dsh`：HTTP 走 `node:http` 请求代理；WebSocket upgrade 在宿主以 `ws` noServer 终结（Bun 对 `ws` 握手走原生通道），再以 Bun 原生 WebSocket 客户端拨子进程桥接帧——禁止在宿主 upgrade socket 上直接 `socket.write`（Bun 吞掉全部字节，oven-sh/bun#9882/#35325），也不得改用 `ws` 包客户端拨号（其握手依赖 `node:http` 的 upgrade 事件，Bun 不投递）。桥接必须保持两条不变量：拨号携带浏览器原始 Host/Cookie/Origin（子进程 DSH 见证 Host 派生 cookie 名并校验 cookie，改写为子进程 loopback authority 必然 401）；逐帧保持文本/二进制类型（RPC 在同一 socket 混发 JSON 文本与二进制，文本降级为二进制会被解码拒绝并断开）。子进程拒绝 upgrade 时不得先回浏览器 101——握手完成必须晚于上游接受，否则认证或后端失败会表现为永久重连。`dsh:tools` 是无会话的 per-call 执行，默认 in-process，必要时升级为同款隔离。Desktop Web 在满足内部加载器和原生桥条件时由官方 HMR 接管配置重放和可安全替换的 profile 模块。tools profile 使用 Bridge 适配器。

**触发定域**：按状态源变化定单元，不做固定组合——web profile 变 → `dsh:web`；tools profile 变 → `dsh:tools`。Web 使用官方 Web 配置；tools 从空根按标准声明装配自身插件，`dsh-base` 的配置变化只影响采用该 bundle 的 Web。共同输入只在确实被两个 profile 消费时影响两者。产品闭包变更由产品重启与 Home 协议接管；全局 provider/config 变 → `global` 与各 `instance:*`，不牵动 dsh。单元用 `invalidatedBy` 声明实际依赖边。

**发布与事件**：每个单元原子发布 entry/route 与自身 revision，事件携带 `unit` 与 `revision`。`global.disposed` 语义保持不变；DSH 单元重载只重建 Workbench 的 DSH iframe，不触发整个 sidecar 重启。

**一致性**：DSH closure 下载由 materialize.lock 保护；Home 版本切换由 DESIGN-dsh-base.md 的单一 Home lock 与切换前备份保护。Cold reload 不另建 Home 状态机。重载失败只降级对应单元。

## Persistent Data

当前 DSH native 配置落在 `$WOPAL_HOME/dsh/home/profiles/<profile>/cordis.patch.yml`；Settings/ConfigEditor/HMR/Loader 拥有字段校验、revision 与 native apply lifecycle。closure-change backup 只保存恢复副本和最小元数据，不成为配置读写来源。

用户 preset 采用目标 DSH 的标准 bundle 声明与官方 YAML 方言；来源的生成文件和实际配置都保留。用户插件使用 profile 的固定依赖声明；官方解析层按当前 closure 重建，第三方兼容性按实际包声明和 Loader 诊断检查。不兼容实体不能通过沿用 revision/source 链接继续执行。closure-change backup 不冻结用户自行修改的外部插件源码或外部服务；内部 adapter 的匹配由产品制品保证。

Ellamaka 的 `settings.jsonc` 和三层 `wopal.pluginConfig` 仍是内部 adapter 行为配置来源，不写入 DSH profile 代替它。职责与字段归 [工具容器设计](./DESIGN-ellamaka-tools.md#internal-adapter) 与 [配置消费](./DESIGN-config-engine.md#config-surface-and-bootstrap-consumption)。

Active Home 与 closure-change backup 按原敏感级别保存；失败信息只记录 backup 标识、相对路径和错误 code。用户编辑、复制配置或外部工具副作用不自动重放。

## Business Rules and Failure Boundaries

- **Home 代际门禁与备份前提**：切换到更高 `closureVersion` 必须取得排他 Home 锁并先完成备份；备份或状态写入失败时拒绝启动 DSH。记录版本新于当前产品版本时严格拒绝打开，无版本历史 Home 必须经交互入口人工确认一次后才可接管。
- **元数据异常失败关闭**：`managed` marker 与 `state/current.json` 状态冲突、损坏或不可读时必须报告未知状态并拒绝写入 Home，禁止猜测或自动恢复 DSH 私有数据。
- **配置激活回滚与故障隔离**：Profile 配置重放在修改 Include 后失败时恢复上一份成功补丁并校验原状态，恢复失败时返回原错误和恢复错误。DSH 准备或激活失败只降级对应 profile，不阻断原生 Ellamaka 会话；`ellamaka run` 永久跳过 DSH。

## References

| 资料                                                                 | 用途         |
| -------------------------------------------------------------------- | ------------ |
| `research/deepseek-harness-architecture-and-integration-research.md` | DSH 机制研究 |
