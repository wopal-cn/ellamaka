# 统一配置引擎、运行时配置生效与配置中心

Status: proposed

- **Class**: architecture
- **Created**: 2026-12-09

## Problem

> 本文合并 2026-09-17 提出的 Config Plane、Multi-Key Mutation and Settings Panel 与 2026-12-09 提出的沙箱可写目录及统一配置引擎设计，作为同一配置领域的唯一未批准提案。已确定的设计与原提案尚待定稿的扩展合同均在本文归属；待定事项及关键技术验证完成前，不进入审批或实施。

ellamaka 设置已有统一的 JSONC 文件和受保护写入服务，但运行时消费方式没有统一：Web 开关在启动时读取，Gateway 在模型发现及请求准备时反复读连接设置，新增沙箱可写目录原计划通过独立监听和 YAML 补丁投影触发 DSH HMR。继续逐项添加读取、监听、缓存和重载逻辑会造成职责重复、状态不一致和难以维护的运行时链路。

用户需要在 Workbench 设置中心或直接编辑配置文件后，以合理的成本让配置生效，并能区分已经保存、正在应用、已生效与需要重启；配置变化不应无谓中断其他 Agent、会话或工具。沙箱额外可写目录必须提供可编辑界面与真实的权限授予、撤销能力。同时，用户和 Agent 需要从同一配置中心了解全局与空间生效值及来源、修改可写配置、删除本地覆盖以恢复继承；Workbench 与 CLI 不应各自实现这些操作。

## Design Basis

- [产品配置设计](../../../../../../docs/products/wopal-space/DESIGN-config-settings.md)：提前落实统一 Config Plane 的基础能力；保留全局、空间公共、空间本地层的权属、合并及密钥边界。改变原先将配置核心、变更观察和生效合同整体延后的决定；合并原配置中心的完整读写、来源解释与继承恢复设计。原草案的全面 DSH 原生配置托管方向不纳入本次交付，仅统一产品共享配置事实。
- [Config Consumption](../../../DESIGN-config-engine.md) 与 [WopalSpace Application](../../../DESIGN-wopalspace.md)：沿用 ellamaka 设置唯一写入服务、Runtime 内存生效读面、实例作用域与公开 SDK。改变单布尔键写面及 Gateway 请求时读取连接配置的行为。
- [DSH Base](../../../DESIGN-dsh.md#dependency-closure-and-runtime-ownership)、[DSH Web](../../../DESIGN-dsh.md#web-profile)、[Tools Profile](../../../DESIGN-dsh.md#tool-container)：保留独立 profile、唯一 Home 代际保护、原生 HMR 与运行时重载单元；改变沙箱全局额外根的宿主输入，不程序化改写用户 YAML，不替换原生 HMR。
- [Workbench](../../../DESIGN-app.md#shell-architecture-and-routing)、[SDK](../../../DESIGN-ellamaka-sdk.md)、[Desktop](../../../DESIGN-desktop.md)：保持 UI 只经服务接口访问设置、公开契约由正式工具生成、启动前环境读取不依赖已运行 Server。
- [CLI 配置命令草案](../../../../../../projects/wopal-cli/docs/DESIGN-config-cli.md)：保留 CLI 作为 SDK 消费方、全局与空间本地写入及 schema 同源方向；其中未定稿的命令、keyPath、来源和生效规则须重新核对，不把草案直接作为实施授权。
- [Gateway 双引擎接入](../../implemented/architecture/2026-11-27-gateway-responses-client.md)：全局独占 URL、Auth 凭据所有权和 DSH 不另存连接的约束继续有效。
- [Gateway 目录标准化适配](../../implemented/architecture/2026-12-09-gateway-catalog-adaptation.md)：保留共享客户端、连接验证、地址绑定凭据、模型目录与业务事件契约；本次改变配置供给时机而非模型协议。

## Proposal

### Scope and Ownership

本提案统一拥有配置核心、运行时生效、全局与空间配置管理、公开配置 API 与设置中心的设计。首批明确的实际消费者包括 Gateway、DSH Web 开关和沙箱可写目录。统一的是产品配置的事实、校验、快照、变更观察、应用调度与结果，不是建立独立配置中心进程或重新实现引擎生命周期。旧提案的完整配置管理目标并入本提案，不另建同领域提案；其尚未确定的字段范围、来源语义与用户交互在后文列明。DSH 原生独有配置继续由 DSH 管理，本次只接入明确由产品拥有的共享事实与宿主开关。

| Owner | Responsibility |
| --- | --- |
| private @wopal/ellamaka-config | 完整产品配置 Schema 的唯一组合入口；公共配置解析、字段定义、默认值、作用域约束、合并、来源计算、进程内快照及观察原语；供启动入口及各宿主复用 |
| ellamaka-core | 通用基础设施（日志、进程、文件系统等）；按需消费 ellamaka-config，不再拥有重复的产品配置定义和读取规则 |
| private @wopal/wopalspace/config | 产品配置管理业务；复用受保护 JSONC writer，负责受管键写入、权限、校验和描述，经 SDK /http 与 /local 同源公开 |
| Runtime / Server 宿主 | 持有与当前 Home、作用域和生命周期对应的配置运行状态；装配消费者、调度应用、汇总结果并经现有总线通知 |
| Gateway Client | 消费宿主注入的连接快照；拥有模型目录刷新、缓存、请求与模型事件，不拥有产品配置文件 |
| ellamaka-cordis | 将受管产品事实转换为 DSH 宿主内存覆盖层；使用各 profile 已有的序列化 HMR、验证与清理 |
| Workbench | 经 SDK 查询配置、编辑受管键、解释来源和恢复继承、展示生效状态；不直接读写文件、不自行监听或调度重载 |
| Wopal CLI | 消费同一 SDK /local 配置操作；不成为领域写入 owner，不另建配置 schema、合并算法或 reload 机制 |

Runtime 不向上依赖 WopalSpace application，Bridge 不依赖产品写入服务。应用层和 Runtime 通过同一底层读取、字段定义及宿主注入契约协作，不复制默认值或校验规则。配置核心不承载具体业务网络调用、凭据明文、插件装配或 UI 状态。低层读取能力可在 Server 尚未启动时使用。

统一配置引擎管理整个产品配置体系，包括 `ellamaka`、`wopal`、`tui` 三段配置的共同读取、合并、字段定义、校验、受控写入与生效机制。通用编辑接口只允许修改领域 owner 明确注册并授权通用编辑的字段，不允许任意 JSON 路径写入。`spaces`、`ontologies` 注册表、装配生成的插件引用、Gateway 连接与凭据等具有独立业务规则的操作仍由对应领域服务拥有；ellamaka 设置持久化复用统一写入机制，不以通用编辑绕过专用校验或授权。DSH 自身原生插件配置继续归原生机制，产品托管事实的适配边界见下文。

配置领域的逻辑归属与 JSONC 物理分段分开：Ellamaka 拥有 Runtime、TUI、Workbench、Desktop 等内部模块的原生配置；WopalSpace 产品配置包含跨组件的 Gateway、执行环境、插件行为、日志、CLI、Bot 等配置事实。空间与本体注册、能力装配仍归其专用业务领域。TUI 是 Ellamaka 内部模块而非独立配置领域，但本次保持既有顶层 `ellamaka`、`tui`、`wopal`、`spaces`、`ontologies` 结构及 `ellamaka.plugin`、`tui.plugin` 装配地址，不因逻辑归属改变迁移文件或破坏兼容链。TUI 自身设置归 TUI 模块；Server/TUI 插件行为仍统一存于 `wopal.pluginConfig`。模块可维护所属 Schema 片段，由统一配置机制组合，不为每个片段创建独立配置领域、服务或注册框架。

已确定的全局受管产品配置观察和应用方案作为统一核心的首批闭环；空间本地受控写入、来源标注、恢复继承、Workbench 配置中心以及 Wopal CLI 完整 config 命令族均纳入本次提案的交付范围，按同一架构设计，不在其上叠加独立的空间监听、编辑器或 apply 协议。具体受管字段目录、空间级运行时生效范围、TUI 与插件消费策略仍须定稿。Shell 环境暂沿用启动读取和冻结，Bot 不在本次全面迁移；日志级别及其余字段不因统一核心自动获得热加载承诺。现有 CLI/Bot 与非 WopalSpace 兼容链不受破坏。

### Configuration Package and Schema Composition

在 Ellamaka monorepo 建立独立私有包 `@wopal/ellamaka-config`（`packages/ellamaka-config`），承载配置基础设施而非应用服务。它是配置相关依赖的底层，只依赖必要的基础库，不反向依赖 ellamaka-core、opencode、Workbench、Desktop、Cordis、WopalSpace 或公开 SDK。已有公共 Schema 原语和配置定义按实际依赖提取，避免循环依赖；日志、路径、宿主生命周期等能力由调用方提供必要上下文，不从配置包反向装配宿主。该包随产品及 SDK Local Worker 构建，不独立发布，不新增公共 SDK 或独立版本发布流程。

配置相关的目标依赖与调用方向如下（省略非配置依赖）：

```text
Workbench ── SDK /http ── Server Public Platform handlers ─┐
Wopal CLI ── SDK /local ── Local Worker handlers ──────────┤
                                                         ▼
                                            @wopal/wopalspace/config
                                                         │
opencode Runtime / TUI ──────────────────────────────────┤
ellamaka-core / Desktop 启动入口 ────────────────────────┤
                                                         ▼
                                            @wopal/ellamaka-config
                                     Schema / merge / snapshot / observe

Server / Runtime 宿主 ── 注入受管配置 ── ellamaka-cordis ── DSH HMR
```

配置包拥有完整通用配置 Schema 的唯一源码组合入口（可组织为 `schema/index.ts`），静态组合 Ellamaka Runtime、TUI 和 WopalSpace 产品配置片段，对应原有 `ellamaka`、`tui`、`wopal` 分段。片段内按需要拆分文件，由所属业务模块维护其语义，但实际共享定义位于配置包并由原消费者引用。新增定义优先使用项目既有 Effect Schema；现有 Zod 等有效领域定义按需复用或适配，不为形式统一复制校验或全面重写。标准 JSON Schema 是从同一源码定义生成的公开描述，不是第二份手写权威；配置管理元数据补充可编辑性、作用域、说明等信息，实际生效策略由消费方声明。数据结构描述不等于写权限。专用领域的 `spaces`、`ontologies` 等可由其原 owner 提供只读结构描述，不能因组合完整文件描述而将其变成通用可写字段。

内置 Schema 采用显式静态组合，不以运行时模块扫描或插件执行实现发现；扩展现有 Schema 生成机制，将同源描述及管理元数据通过公开 Config API、SDK HTTP/local 交付。离线描述与校验不得加载 Runtime、安装插件、挂载 DSH 或访问用户运行态。用户文件 Schema 描述 authored 输入形态，保留可选字段、引用及合法兼容写法；默认值在相应合并求值阶段应用，不在各配置层分别注入。运行时解析、转换和业务校验可强于 JSON Schema 描述，不能以生成的 JSON Schema 替代实际领域校验。独立插件 Schema 通过下述随包分发机制扩展当前作用域的配置描述，而不改变内置 Schema 源定义。

迁移采用渐进式提取：先以现有配置行为为基线，将共享定义与原有运行时辅助函数分离；原模块可通过兼容导出引用新定义，减少调用方变更。共性文件读写、合并、快照和观察逐步收敛，程序化写入继续复用同一受保护 writer，领域服务拥有写入授权与业务事务。保留 Runtime 和 TUI 各自的特殊合并、权限规则顺序、Agent 旧字段转换、变量替换、插件来源及路径解析、兼容文件和环境覆盖，以及启动期日志等既有行为；不因提取而重写全部加载系统。具体迁移顺序由交付安排确定，但行为兼容的提取必须先于依赖该提取的行为变更验证。配置文件键名、物理分段与用户已有数据不因建包迁移。

现有 Runtime Schema 与运行时辅助逻辑耦合，权限有顺序语义，SDK local 目标为 Node 自包含 Worker；直接整块搬迁可能引入循环依赖、改变配置行为或破坏构建。正式批准前验证至少一个涉及 Runtime/TUI Schema 依赖剥离的代表性提取，以及 Node Local Worker 引入新包后的实际打包和无 Runtime 激活能力；若无法保持底层依赖边界与原行为，回到设计修订，不以重复 Schema 或引入完整 Runtime 作为规避方式。

### Independent Plugin Configuration Schema

独立插件指不随 Ellamaka 核心一起构建、具有独立交付生命周期的 Server/TUI 插件，包括本体分发的 `wopal-plugin`、`tui-ellamaka`，也包括外部开发者的插件。插件行为配置仍归 `wopal.pluginConfig.<插件配置键>`；沿用全局、空间公共、空间本地合并与既有插件消费契约。插件安装声明仍由装配机制维护。DSH 原生插件不属于此扩展机制。

- 独立插件拥有自身行为配置的源定义、默认值及业务校验；随实际插件版本提供标准 JSON Schema 数据文件（`config.schema.json`）。已有 Zod 等定义生成该工件，不另手写一套重复的 Schema；未使用 Schema 库的插件保持同源校验与描述。描述应对应用户可填写的原始配置形态，不能将已解析密钥或运行时状态作为配置数据暴露。
- 统一配置管理服务沿用已有插件装配及解析关系确定当前 Home/空间可见的已安装插件、配置键和实际版本，将其 Schema 作为数据交给配置包，组合至内置描述的相应插件命名空间。配置包不依赖具体插件；HTTP 与 local 通过同一发现及组合规则访问描述，不为获取 Schema 执行插件入口、安装依赖、启动 Runtime、访问远程 Schema 或另建插件注册服务。
- 插件 Schema 仅描述自身命名空间；不得覆盖内置配置、其他插件、领域授权或密钥保护。通用编辑仅在 Schema 与实际版本匹配且字段满足受控编辑规则时开放；插件仍拥有最终业务校验与生效，Schema 存在不代表支持热加载。缺失、损坏、身份不明或版本冲突的 Schema 不得作为写入依据，不影响现有合法配置的保留和旧插件原有加载行为；返回明确的不可编辑原因，不删除未知字段。
- 本次以现有独立插件 `wopal-plugin` 和 `tui-ellamaka` 验证随包分发及 HTTP/local 同源发现、描述、校验和受控修改的完整链路；新增其他独立插件不要求修改或重新发布 Ellamaka 核心配置包。具体工件定位及全局编辑涉及多个空间不同插件版本时的处理，需结合现有装配关系与作用域合同定稿，不通过任意扫描或静默选取版本规避冲突。

### Configuration Facts and Mutation

- 沿用现有配置设计的两个用户可编辑作用域：用户全局设置（`$WOPAL_HOME/config/settings.jsonc`）与空间本地设置（`<space>/.wopal/config/settings.local.jsonc`）。所谓空间公共层是本体装配分发的空间默认配置（`<space>/.wopal/config/settings.jsonc`），仅参与现有继承链，不是第三个用户设置作用域；配置中心、CLI 与通用 API 均不得写入该分发物。既有配置合并、覆盖优先级、空间隔离及运行时覆盖规则保持不变，全局专属键不得被空间覆盖。空间本地恢复继承沿用删除本地覆盖、回落到上层有效值的规则。本提案统一这些既有机制的实现和消费，不重新设计继承体系。
- 已明确的首批受管键包括 `wopal.gateway`、`wopal.dsh.web.enabled`（默认 true）、`wopal.execution.execWritableRoots`（默认 []）。字段定义记录作用域、默认值、校验和授权写入口；生效策略由消费方及宿主确定，同一键可对不同消费者有不同策略。
- 所有程序化 ellamaka 设置写入复用现有受保护 writer：锁内重读、基于最新文件修改、校验后原子发布、保留注释和未知字段。整次写入校验失败不产生部分文件更新；同内容不重复落盘。手工编辑是合法来源，但不参与程序锁；读取和发布须处理原子替换、普通编辑和并发更新，不虚构跨进程事务。
- Gateway 专用管理操作仍拥有验证候选连接、Auth 凭据绑定、写入及补偿恢复；不经通用 PATCH 写入 API key，不将密钥放入 settings、配置事件、API 读面或日志。通用读面仅返回允许公开的连接信息；Gateway 管理入口复用共享写入。
- 现有 `/config-v2` 与 SDK 保持正式公开契约和原有实例有效配置视图，扩展受管键和生效状态。未知键、非法作用域、无权写入或无效值明确拒绝；不开放任意 JSON 路径编辑。既有专用业务操作不被通用配置 PATCH 绕过。

### Configuration Center and Inheritance

以下保留原配置中心提案已提出的功能合同，统一由上节的字段定义、写入服务与快照模型支撑；不得另建第二套 Config Plane。

产品提供两个配置管理入口：Workbench 图形化配置中心与 Wopal CLI 命令行配置中心。两者共用唯一 Public Platform Config API、同一 `@wopal/ellamaka-sdk` 生成契约及 private `@wopal/wopalspace/config` 业务实现；Workbench 经 HTTP transport，本机 CLI 经 trusted-local Worker transport，后者无需启动 Server 或 Runtime。配置 API 归公开平台，不归 App-private BFF；两种传输共享字段定义、DTO、校验、错误及授权写入规则，保留各自既有认证和宿主上下文边界。远程 CLI 可使用同一 HTTP SDK。local 操作没有运行宿主的实际 apply 证据时，只报告保存及已知生效策略，不声称已生效；运行宿主通过统一观察入口感知变更。Workbench 按用户需求选择常用设置的图形化展示范围，不要求为每个受管字段制作 UI；CLI 可经同一公开契约操作未提供专用界面的受管字段。两个入口不互相调用，不建立独立 SDK、schema 或配置业务实现。

- **配置发现与解释**：统一 `describe/read/mutate/observe` 语义；配置数据 schema 由领域 owner 定义，共享服务组合，HTTP 与 local SDK 同源交付。`GET /config-v2` 的目标读面包含 `effective.ellamaka`、`effective.wopal`、`effective.tui` 与逐叶键 `sources`，至少区分 `global`、`space`（公共默认）、`space-local`（本地覆写）。与当前 Runtime 实际值的区别须明确，不能把离线文件求值结果声称为已运行实例生效值。
- **配置写入与重置**：保留 `PATCH /config-v2` 的受控多键更新目标，支持 `target: "global" | "space"`；空间目标仅指已注册空间的 `settings.local.jsonc`。不存在写空间公共文件的目标，程序化写入或 reset 一律拒绝。`POST /config-v2/reset-key` 删除空间本地层指定覆盖键后回落到上层有效值；不复制上层值到本地层。全局独占键不得空间覆写、编辑或恢复继承。所有入口保持同一写入权限、校验、注释保留和事务边界。
- **Workbench 设置中心**：由 Workbench 主控统一图形设置导航，提供 ellamaka 设置下的全局设置、空间设置，以及进入 DSH 设置的导航入口。客户端偏好归全局设置下独立分组但保持原有存储归属，DSH 设置不是第三个产品配置作用域，也不在 ellamaka 设置窗口中嵌入 DSH 设置页面。对可继承的字段（含受管 `wopal.pluginConfig.*`）展示全局/空间默认/本地覆盖来源及恢复继承操作；空间中全局独占键不可编辑。用户能看到配置当前值、目标层和实际生效结果；专用 Gateway 管理仍承担连接验证、密钥保存和目录刷新。前端不自行计算另一套继承算法。
- **界面交付原则**：Workbench 面向常用配置提供按实际需求设计的专用编辑界面；不要求为每个受管字段制作界面，也不建设通用 Schema 自动表单生成系统。完整受管字段的发现、查询、修改及恢复继承由 CLI 和同源 SDK 覆盖，继续保留现有 JSONC 手工编辑能力。各入口遵循相同的字段权属、写入权限、继承规则与生效合同；没有专用界面的受管字段不因此失去管理能力。
- **CLI 与机器消费**：Workbench 经 `/http`，Wopal CLI 经 `/local` 使用同一 private `@wopal/wopalspace/config` 操作，local Worker 不为读写而强制启动 Runtime。本次同时交付 SDK 配置能力与 Wopal CLI 的完整 `wopal config` 命令族，沿用现有 [CLI 配置命令设计](../../../../../../projects/wopal-cli/docs/DESIGN-config-cli.md) 的命令、作用域、段名优先 keyPath、输入值解析及机器消费契约；其中 DSH 原生配置托管与一律热重载等旧草案表述以本提案已确定的管理和生效边界为准。注册表 `spaces.*`/`ontologies.*`、装配生成的插件引用继续由原领域操作维护，不能经通用配置写入绕过。密钥引用遵循现行产品 Secret 规则，不公开密钥明文。

### Unified Settings Navigation

统一的是图形设置入口和导航体验，而非两套引擎的配置机制或前端运行环境。Workbench 保有设置中心主控权；Workbench 与内嵌 DSH 的设置入口均可进入同一个逻辑设置中心。ellamaka 设置页面只在 Workbench 实现一套，复用现有客户端偏好和产品编辑组件，经现有 SDK 与统一配置服务交互。DSH 独有设置复用现有设置窗口、页面、插件和客户端服务，保持在现有 iframe 内运行，不移植 Cordis 客户端基础设施，不建设通用跨框架 UI 插件平台。

| 导航类别 | 页面归属及行为 |
| --- | --- |
| 全局设置 | 客户端偏好维持现有客户端存储与操作；产品全局配置包含全局独占键及可被空间继承的默认值，按字段权属提供专用编辑页面 |
| 空间设置 | 显式选择已注册空间，打开后绑定该空间身份；切换空间须明确操作，不随后台标签或会话变动改变写入目标；General 与 DSH 表面不被当作注册空间 |
| DSH 设置入口 | 一键关闭 ellamaka 设置窗口、切换至保活的 DSH 页面并直接打开 DSH 设置窗口；保留账户、通知、模型、Agent 预设、插件管理及原生扩展能力；产品共享事实通过 ellamaka 设置入口管理，不复制可写控件或持久化配置 |

Workbench 与 DSH 采用双向一键导航、两个独立设置窗口。保留两个产品现有的设置入口位置与操作习惯：ellamaka 设置继续由 Workbench 左侧 44px Activity Bar 最底部的设置齿轮打开（使用现有 WorkbenchSettingsButton），不迁移至顶部横栏；DSH 设置继续通过其左侧栏底部的账号／更多菜单进入。参见 [HTML 交互原型](2026-12-09-unified-config-engine-prototype.html)；原型仅用于评审设置窗口及其导航，不授权改造外围界面、现有入口位置及其他既有功能。原型中示例字段、数据及模拟状态不替代本文的领域合同。

- **ellamaka → DSH**：点击「DSH 设置」先处理未保存修改（保存、放弃或取消）；确认目标 DSH 实例可用后，切换至同一个保活 iframe，并通过受信导航桥请求打开 DSH 自己的设置窗口。无需再操作账号菜单，不创建第二个客户端或替代窗口。设置已打开时保持打开，不重复创建或切换关闭；默认进入 DSH 自身默认设置页，不要求外层指定任意页。
- **DSH → ellamaka**：轻量 UI 插件通过公开的 \`settings.section\` 注册「ellamaka 设置」入口，选择该入口即使用设置组件提供的 close 回调关闭 DSH 设置窗口并发送导航请求；外层通过现有窗口机制直接打开同一个 ellamaka 设置窗口，不再增加确认按钮。写入空间须显式选择，不从 DSH 会话推断。
- **设置打开接口**：DSH 设置组件 owner 提供窄范围、幂等的打开能力，复用 SettingsRoot 的既有 actions.open，不访问其他插件的私有 store。锁定版本缺少公开的外部打开接口，采用小型 owner 接口扩展与独立的 host 导航桥；上游正式等价接口可替代扩展。扩展随产品选定的 DSH 运行时依赖版本一同分发、校验和升级，纳入现有 closure 的生成及验证流程，版本或内容不匹配时禁止启用该扩展；不得改写用户 Home 中运行时包、依赖浏览器响应拦截或复制设置窗口。DSH 自己继续拥有窗口状态、页面、授权与 modal/onboarding 生命周期。
- **安全与失败语义**：双向桥只支持打开对应设置窗口的意图与结果，校验消息类型、精确 origin、当前 frame、Server 身份及请求代次；不向 DSH 授予通用宿主 SDK、凭据或任意 IPC 权限。实际窗口打开才报告成功；重复请求幂等，旧请求及迟到结果失效。首次使用引导、其他 modal 占用、未就绪、禁用、认证失效、重载及超时必须明确反馈，不强制关闭其他弹窗、不把切换 Tab 冒充成功。保留或恢复 ellamaka 设置及原目标；允许用户在条件恢复后重试，不为打开设置而启动 DSH。保留原有账号菜单、通知、引导、动态插件注册及 iframe 文档；两个设置入口均不刷新已有会话或误切写入空间。

界面导航的可行性依据见 [DSH 设置导航实证](../../../research/settings-navigation/README.md)：锁定版本的真实隔离 DSH Browser 实验已验证 owner 动作直接打开、公开 section/close 返回、首次引导阻断、重复打开幂等及错误来源拒绝；独立暂存的扩展组件也已通过正常加载打开窗口。该证据证明关键机制可行，不等于已实现完整产品。正式 Workbench Browser/Desktop 集成、运行时分发与异常路径按交付验收验证；不再以完整产品实现作为设计定稿前置条件。不采用私有 store、替换账号 launcher、DOM 点击、合成按键、同窗嵌入或通用跨框架加载器。

### CLI Configuration Commands

| 命令 | 用户可观察的结果 |
| --- | --- |
| `wopal config schema [segment]` | 查询可管理配置定义、类型、默认值、说明与约束；支持现有机器输出约定的 `--json` |
| `wopal config list` | 按当前空间、显式 `--space` 或 `--global` 查询相应配置及来源 |
| `wopal config get <keyPath>` | 查询配置值；`--explain` 解释各继承层及最终取值 |
| `wopal config set <keyPath> <value>` | 按既有 `--global`、`--space` 或当前空间目标执行受控写入，并反馈保存和已知生效状态 |
| `wopal config unset <keyPath>` | 删除空间本地覆盖，恢复上层有效值；沿用既有空间选择规则 |

CLI 负责命令解析、结果呈现与现有机器能力协议包装；配置 Schema、继承、业务校验、写入及实际应用均由共享服务和运行宿主负责。CLI 不重写配置文件、不调用另一个 CLI、不启动 Runtime 取得普通配置，也不把本地写入成功声称为实际运行生效。所有受管字段均可经已授权的 CLI 命令访问，不要求同步制作专用图形编辑器；受专用操作保护的配置不因此开放通用写入。机器能力使用现有 CLI capability 契约与版本纪律，SDK-backed 操作引用 owning SDK contract，不另建配置机器协议。

### DSH Native Configuration Ownership

本次统一配置引擎仅接入明确由 WopalSpace 产品拥有、供两个引擎或宿主共同消费的配置事实，以及产品自身的宿主开关。DSH 独有的设置与插件配置继续由 DSH 的原生配置文件、设置界面及 Settings/ConfigEditor/HMR/Loader 管理，不复制到产品 JSONC，不纳入通用 Config API 的编辑目录。DSH 原生配置的动态更新能力继续按原生契约运行；不因统一配置引擎而重新设计其内部配置系统或另建原生配置编辑入口。

| 配置事实 | 唯一配置归属与 DSH 消费 |
| --- | --- |
| Gateway 连接及凭据 | 产品全局连接及独立 Auth 契约；DSH 消费宿主注入的连接快照，不另存一份连接 |
| `wopal.execution.execWritableRoots` | 产品全局设置；DSH Web 与 Tools 使用后文规定的内存宿主覆盖及原生 HMR，不写入或派生 YAML |
| `wopal.dsh.web.enabled` | 产品宿主启动开关，不属于 DSH 原生插件配置 |
| DSH 独有的原生模型选择、Agent、MCP、插件参数等 | 保持 DSH 原有配置权属、编辑和生效机制，不建立对应的产品可写镜像 |

产品共享事实的适配由现有宿主与 Cordis Bridge 承担，复用原生 HMR 事务及校验，不另建通用投影层。对本次受管事实，ellamaka 设置仍是唯一可编辑的产品权威来源；DSH 内存适配不形成第二个持久化写入口。既有原生补丁的其余内容与独立授权保持不变，受管沙箱字段的覆盖与失败语义遵循 Sandbox Writable Roots 约束。将来确有新增共享事实时，须先确定其唯一配置归属与适配方式，再决定是否扩大受管范围；本次不授权全面接管 DSH 设置。

### Observation and Application

```text
Workbench / SDK mutation ── shared protected writer ─┐
Manual settings.jsonc edit ──────────────────────────┼→ canonical file
                                                     │
                       startup / watch / explicit refresh
                                                     ▼
               process-local validated configuration snapshot
                              │ effective changed keys
                              ▼
                   unified application dispatcher
                  ┌───────────┼────────────┐
              Gateway live   DSH HMR   restart-required
                  └───────────┼────────────┘
                   application result / existing events
```

每个运行宿主按 Home 与配置作用域拥有一份快照；首次启动加载并校验，监听就绪后再次对齐以覆盖启动空窗。每个进程同一配置文件只有一个产品配置观察入口；CLI Web 独立子进程与父进程各自拥有同一实现的本地快照，不能依赖另一进程内存事件必达。文件变更、程序保存完成及显式刷新均进入同一个重新读取与比较入口；通知可能合并，最终必须收敛最新有效文件。文件内容未造成受管字段有效值变化时，不触发消费者应用。消费者注册时取得当前快照，注销后无迟到调用；退出时先停止观察、等待在途工作清理，再释放消费者。

配置刷新与发布按作用域串行化；全局变更按有效差异影响实际消费该值的空间，空间变更不得污染其他空间的配置快照；未运行的空间不为观察或读配置而激活 Runtime。业务消费者应用按影响单元排序，同一单元的并发变更合并到最新目标，不允许迟到结果覆盖较新状态。不等待所有不相干的运行时操作才能读取当前配置。消费者复用原有事务与队列，不在配置引擎另建业务级 HMR 事务。普通请求从内存读取；启动、实际变更、用户明确刷新或业务管理操作的候选校验是磁盘读取入口。原生 DSH YAML、依赖和插件监听仍由 DSH 自己拥有，不把原生配置变更纳入产品文件的第二套监听。

| Strategy | Semantics |
| --- | --- |
| live | 更新消费者内存状态，后续操作使用新值 |
| reload | 调用受影响单元已有的热重载机制，验证实际结果 |
| restart-required | 新值已保存，当前宿主维持启动时生效值，提示重启对应服务 |

生效策略按 live → 自动局部 reload → restart-required 的优先顺序选择。保存后优先自动应用，无须用户额外操作；仅当存在明确的技术困难、安全风险或不合理的重构成本时，才接受对应宿主重启，并明确原因。仅更新实际受影响的消费者与空间；尽量保护在途模型请求、运行中会话及工具任务，在下一次适用操作或安全边界切换，而非以强制取消任务换取即时生效。安全策略的更新必须验证实际执行行为，尤其是授权撤销；不能将旧授权继续可用误报为撤销成功。同一字段可因消费者不同而采用不同策略，不由数据 Schema 一刀切指定。

策略与实际结果分开：配置快照 revision 标识已接受的配置，运行单元 revision 仍表示验证发布成功的重载；两者不得混用。每个受影响消费者报告对应目标 revision、实际已应用状态（applying/applied/restart-required/failed 或未运行），以及失败时可公开的诊断。旧结果不能把新 revision 标为已生效。配置与应用事件经现有 GlobalBus/公开事件通道传输；保留 `runtime.reloaded` 的既有成功语义和 Gateway 模型目录事件，不新建总线。前端订阅通知后重查权威读面，断连恢复同样重查。独立 Web 子进程通过现有受控宿主连接提供配置应用状态或由宿主查询；不可观测时明确报告尚未确认，不能把父进程状态冒充 Web 生效结果。

保存成功只表示 canonical 文件已发布；状态显示已保存、应用中、已生效、需重启、应用失败及部分生效。未启用 profile 不阻塞保存，下次启动读取最新有效配置。手工编辑语法损坏或受管字段类型非法时不发布错误快照，保留此前可确认的有效值并报告错误；没有上一份有效值时不得从损坏输入推断授权。可独立校验的合法字段不因其他业务应用失败被回写。合法配置应用失败不自动回写用户文件；保留真实运行态和失败原因，通过后续修改或显式重新应用收敛。禁止记录路径明文、凭据或完整配置载荷。

### Engine-specific Application Boundaries

两套引擎共用配置变化识别、应用调度与结果合同，保留各自的运行时生命周期：

- Native Runtime：`Config.get()` 当前读取实例级缓存，Agent、Provider、MCP、Tool Registry 等还拥有各自的派生状态。优先更新对应配置快照和派生服务，不能只刷新 Config 后即宣称其他服务已应用。`InstanceStore.reload` 会释放目录实例的 scoped state；SessionRunState 的清理会取消运行中的 runner。因此不将整实例重载用作普通配置变更的默认路径；仅在安全边界、确保不误取消其他任务时使用。重载完成及 revision 发布必须验证实际新实例成功，失败不得发成功事件。
- DSH/Cordis：复用原生动态配置（volatile 引用）、Settings/ConfigEditor 与 Profile HMR；原生默认模型及 MCP Manager 已有动态配置机制，但宿主接入、实际生效与状态保持仍需对应验证。按服务能力选择动态更新或局部重组，保留会话选择、显式授权、运行单元隔离和原生失败语义；官方返回 pending/restartReason 时按实际结果处理，不宣称已应用。
- 已确定的首批目标保持：Gateway 内存连接即时生效；DSH Web 启用开关重启生效；沙箱额外可写目录通过现有 HMR 局部更新，须先验证真实权限撤销及独立授权保持。未运行单元不因配置编辑启动。

### Gateway and Web Switch

Gateway 连接由宿主在初始加载、对应配置或绑定凭据实际变化、用户主动刷新及专用管理操作提交后更新内存连接。原生 Runtime 与同进程 DSH 使用同一注入客户端；独立 Web 子进程使用相同配置核心和 Auth 读取合同。候选连接的凭据与规范化地址匹配才可发布；缺失、不匹配或异常时不得把旧密钥发给新地址。保留专用管理验证与补偿语义；避免把两文件发布中间状态当成已验证连接，凭据单独变更也须触发一次连接对齐，且不公开密钥。新请求使用最新有效连接；在途请求保留其开始时的连接，过期目录刷新不得覆盖新连接目录。用户主动刷新模型时先对齐配置与凭据，再刷新目录；正常模型请求、discover/prepare 不读取 settings 或 Auth 文件。仅模型目录刷新不重载 DSH 或 Native Runtime。

`wopal.dsh.web.enabled` 仍为全局启动开关。保存后标记「需重启」，不动态挂载/卸载 Web Profile，不影响 Tools 或 dsh-adapter 空间采用。Workbench 按实际 health 展示 Iframe，重启前不能把保存值当成实际 Web 状态；若改回当前启动值，清除该项待重启提示。两 profile 都禁用时保持零 DSH 准备、文件及网络工作；`ellamaka run` 仍 native-only。

### Sandbox Writable Roots

Workbench 设置中心的全局设置下，服务器分组增加「执行」设置页：列表、手填目录输入及保存；显示原始路径拼写、解析后的软链目标、失效目录和实际应用状态，不增加目录浏览器。允许用户通过面板或手工 JSONC 编辑 `wopal.execution.execWritableRoots`。

| Input | Behavior |
| --- | --- |
| 空白 | 跳过 |
| ~ 或 ~/... | 按当前用户 Home 展开 |
| 非绝对路径、NUL、不存在、非目录、不可写 | 面板整表拒绝，定位条目和原因 |
| 软链 | 接受物理目标，保留用户原始拼写 |
| 相同物理目录 | 去重并保留首项拼写 |

面板交互保存使用严格校验；启动和外部文件更新逐条校验，跳过无效目录、报告诊断，不删除用户原文。整份 JSONC 损坏或字段类型非法不替换上一有效快照；冷启动无有效根时不授予该字段额外权限。读取界面可实时探测每条路径的存在/软链状态，此诊断读取不等于每次工具执行重读配置。

宿主在启动和 profile 重载时用同一内存输入提供已校验的物理目录集合。Bridge 复用现有 hostPatches 层：先求值原有 profile、Home 与内置补丁，再只覆盖有效 sandbox-policy 配置的 additionalWritableRoots，保留 mode、workspaceRoot、disabled 及其他字段；空数组明确撤销该 ellamaka 设置贡献的全局根。原有 disabled 不被重新启用。产品不改写任何用户 cordis.patch.yml，不建立 YAML 镜像、不增加投影队列、不硬编码另一套 DSH 默认值。受管字段以 settings 为唯一事实源，旧手工 additionalWritableRoots 不再具有独立授权意义；旧替换插件 @wopal/dsh-sandbox-roots 不兼容，原提案已明确由用户手工清理，不建设迁移器。DSH 原生配置的其他事实仍由原有配置层拥有。

配置调度通知 Web 与 Tools 各自既有 HMR 入口，在其事务内使用对应目标快照重组 profile；不得嵌套获取 HMR 独占锁。原生 YAML 引发的其他 HMR 也使用同一有效宿主输入，不可绕过失败处理读入未经校验的新值。未变化不重组。应用成功必须验证当前真实 sandboxPolicy 与工具调用使用新根；正在运行的单条命令及已启动进程保留原策略，已有会话下一次调用使用新策略。模式、会话独立授权与其他已授权根不因全局配置变化被重置；仅 workspace-write 消费额外根，read-only / danger-full-access 沿用上游语义。删除目录仅撤销本设置贡献的授权，工作区、平台临时根、其他已授权父目录与会话授权仍可能允许写入。物理父目录不自动授权指向其外部的软链目标。Windows 文件工具支持额外根，进程沙箱不承诺支持；macOS/Linux 文件及进程沙箱均验证。

失败时遵循 profile HMR 的实际回滚与验证结果；若回滚成功，旧权限可能仍在，UI 必须明确告知尚未撤销；回滚失败或官方 HMR 返回 restartReason/pending 时不得推断成功或回滚，应按实际观察报告失败、降级或需重启，并提示恢复方式。不得因 Tools 失败而悄悄退回未采用 DSH 的原生执行路径。对无法确认权限状态的容器，不宣称权限已更新。Web/Tools 各自报告生效，其他运行单元不受影响。

当前固定 DSH 版本将 extra roots 冻结在 SandboxPolicyService 内部，且会话独立注册保存在该服务实例中。因此正式批准前需要实证验证 hostPatches 重组是否保持独立授权及调用者正确获得新实例；若不成立，回到提案修订，不允许以丢失独立授权或私改上游内部字段替代。Bot Local Worker 对共享设置的保护路径校验及启动时冻结规则维持原设计，不额外扩展 Ellamaka 设置 UI 的保护路径策略。

### Public Contract

受管键元数据包含作用域和消费方生效策略；有效值与已保存值、应用状态分开表达，保留旧有效读面兼容语义。GET /config-v2 在上述完整读面目标下扩展可写目录原始字符串列表与逐条状态（raw、resolvedPath、isSymlink、exists），以及受管项的应用结果。PATCH /config-v2 接受已注册的受控设置更新（沙箱可写目录仅全局）；可写目录错误返回 INVALID_EXEC_WRITABLE_ROOT 与 index/path/reason（not-absolute、not-found、not-directory、not-writable、nul）；API 仅向有权用户返回必要的输入诊断，日志和事件不携带原始路径。保存响应明确 changed、保存结果和策略/状态，不保留依赖 YAML 的 PROJECTION_FAILED。原 Web 开关的 restart-required 合同保持；不允许通用端点绕过 Gateway 管理操作。接口调整通过 HttpApiGroup、OpenAPI 和 SDK 正式生成，并验证旧调用方兼容性。

### Design Questions to Settle Before Approval

本节是两份旧草案合并后的未决设计清单，不是实施时可任选的方案，也不是授权范围。下列事项定稿后应收回相应领域的目标合同与可验证验收标准，并删除本节：

1. 受管字段目录与界面范围：管理边界、领域逻辑归属与物理分段兼容、图形设置中心与 CLI 共用 API/SDK、独立配置包及内置 Schema 静态组合、独立插件 Schema 随包分发和离线组合方向已确定；Workbench 主控、两个独立设置窗口双向一键导航已确认，owner 打开机制已实证；不再讨论同窗嵌入或任意指定 DSH 设置页。CLI 完整受管字段覆盖、保留 JSONC 手工编辑，不建设通用 Schema 自动表单或跨框架 UI 插件平台。仍需确定本次交付的具体可编辑字段和页面目录，核对现有 Workbench 与 DSH 设置功能的保留和共享事实去重；同时明确插件 Schema 工件定位与跨空间版本冲突处理、编辑器 Schema 工件发布细节；插件声明与插件行为设置保持分离。
2. 配置作用域与来源：已确认沿用现有两个用户可编辑作用域、只读本体分发层、合并覆盖及空间本地恢复继承规则，不重新讨论其设计；仅需落实新增 API 的来源表达（含产品内置默认、运行时覆盖、数组/对象合并、TUI 及非空间实例）、文件求值与实际运行状态的区分，并核对空间目标解析、键路径、全局 reset、批量更新的具体接口合同与现有设计是否一致。
3. 配置运行时生效：已确认 live 优先、自动局部 reload 次之、必要时重启的策略顺序及会话、安全、空间隔离约束。按最终受管字段目录核对以下候选目标（不等于扩大全部字段的交付授权）：Native 默认模型/默认 Agent、日志级别、压缩与工具输出等优先在下一次适用操作更新；Agent 定义、指令、Skills/Commands、Provider、MCP、LSP/Formatter、权限与插件行为按实际消费边界刷新，保护显式会话选择和授权；插件代码/版本、监听端口、宿主启动环境等按局部重载可行性或启动边界确定。DSH 仅验证纳入产品管理的共享事实及宿主开关的消费与生效，其他原生字段保留原生动态配置、HMR 和启动边界，不扩展产品编辑面。TUI 按字段与组件实际消费方式确定。逐项确认实际生效策略、已有会话安全边界及验收，不把静态分析当成热加载实证。
4. DSH 原生配置管理边界已确定：本次仅统一产品共享事实及宿主开关，DSH 独有配置仍由原生机制管理，不再讨论全面托管、原生回写或双源编辑方案。剩余事项仅为已纳入的产品共享事实的适配与实际生效验证，归技术验证及相应字段合同。
5. CLI 与密钥：已确定完整 config 命令族及 local SDK 同时交付，沿用现有命令设计和机器能力协议，不再讨论是否实施 CLI。仍需核对 keyPath 转义、无空间上下文、全局 reset 的接口细节、密钥 `$VAR` 的解析与脱敏、装配默认值注入和 `configDefaults` 的实际归属；命令不得另造机器协议或依赖版本锁步。
6. 技术验证：现有 Runtime/TUI Schema 依赖剥离、原行为保持和 Node Local Worker 打包；现行 DSH hostPatches 与 HMR 的真实权限撤销、独立注册授权保持；跨进程配置应用结果的最小可行获取方式；Gateway settings/Auth 变更如何安全收敛。设置导航的 owner 打开机制与公开 section/close 返回路径已验证，扩展分发、正式 Browser/Desktop 集成、账户/通知/onboarding 保留及可信通信按第 16 项交付验收，不重复进行设计可行性研究。无法证明的行为不得列为已确定技术实现。

### Delivery Boundary

只保留一个配置领域 Proposal。统一目标及全部最终验收条件在本文拥有，实施可按独立交付边界由多个 Plan 组织。此前讨论的配置核心、已有消费者收敛和沙箱目录仍是实施划分的基础；完整配置中心、空间管理与 SDK 消费的新增范围明确后再决定 Plan 划分，不在此处维护阶段或进度。审批、Delivery 选择和实际 Plan 建立须遵循当前 dev-flow 与 dev-proposal 规范。全部授权范围交付并通过用户验收后才迁移本提案。同步受影响的产品配置设计、项目 present-state DESIGN 与长期规则；不提前把目标态写入 present-state DESIGN。清理被取代的请求级读取和独立产品配置机制，不删除 DSH 自身原生配置生命周期。

## Design Decisions

- 独立配置包而非扩张 ellamaka-core：配置定义、求值与观察已形成可由多个宿主复用的完整基础职责；通过私有底层包和渐进式提取限制依赖方向与兼容风险，不增加公开发布边界或按模块拆分多个配置包。
- 配置核心统一而非全产品一刀切热加载：Web 开关低频且宿主动态启停需要重构 Home 锁与插件生命周期，继续重启；Gateway 请求高频，改为内存消费；沙箱策略使用既有 HMR。
- 内存宿主覆盖替代 YAML 投影：消除第二份持久事实、YAML AST 编辑、双重文件监听与投影并发问题，保留其他用户补丁及 Home 代际保护。
- 完整配置管理与配置核心由同一提案拥有：配置中心、继承、来源和 HTTP/local 消费是统一架构的功能入口，不再作为另一份重复的基础设施提案；用实际消费者验证核心，而非先造完整通用平台。
- DSH 独有配置保留原生管理：只统一跨引擎的产品事实及宿主开关，避免同一事实的双源写入、重复设置界面和原生生命周期重构，降低改造风险。
- 设置导航融合而非跨框架插件迁移：Workbench 保持独立可用的 ellamaka 设置，DSH 设置留在已有客户端服务环境内，避免为了共享入口而引入双套前端运行基础设施及上游升级耦合。

## Acceptance criteria

Workbench 按最终确认的常用配置目录交付专用编辑界面；对于未提供专用界面的受管字段，以实际 CLI/SDK 操作验证同源发现、查询、授权写入和适用的恢复继承能力，并验证合法手工编辑经同一配置观察与应用机制收敛。验收不以自动生成全部字段的图形表单为条件。

1. 现有全局/空间配置合并、只读公共层和启动入口行为不退化；同一字段解析、默认值及校验不重复定义；Runtime 不反向依赖 WopalSpace application。现有写服务保留注释、未知字段和其他并发受保护写入；非法作用域、未知受管键及非法值不修改文件。
2. 通过真实文件监听验证原子替换、普通编辑、文件初次创建、启动监听空窗、重复事件、无关字段、并发保存和显式刷新；只对有效差异调度，最后应用最新 revision。损坏输入保留有效快照并可恢复，关闭后无迟到应用；不同 Home/作用域隔离。
3. 通过真实服务和 SDK 验证保存、生效、失败、部分生效、需重启状态与事件对应，失败不冒充成功；UI 重连重查，CLI 独立 Web 子进程生效状态与父进程状态分开。重载单元 revision 仅在实际验证成功时推进，不因无关变化推进；未启用 profile 不阻塞保存。
4. Gateway 正常模型请求和 discover/prepare 不读 settings/Auth 文件；面板保存、手工连接修改、仅凭据变更、主动刷新和断开连接均由统一入口对齐。验证真实 HTTP 模型发现/请求、地址绑定密钥、防止旧目录结果覆盖新连接、管理验证失败及补偿失败、在途请求隔离；原生 Runtime 与 DSH（同进程及独立子进程）均遵循新合同，未变更连接不重载 profile。
5. Web 开关保存后显示「需重启」，实际 health 和 Iframe 重启前不伪造；改回启动值解除提示；重启后按新值挂载或跳过，Tools/dsh-adapter 及 native-only 入口不受影响。
6. Workbench 执行页正确增删、显示原始拼写及物理目标；严格校验并定位错误，保持原配置注释；物理去重、失效条目提示、后台跳过无效项且保留原文、冷启动无有效授权的边界均可观察。真实 HTTP/生成 SDK 验证合法和错误响应。
7. 面板和手工编辑经统一监听使运行中的 Web、Tools 在既有会话下一次真实文件写工具及 macOS/Linux 真实 Shell 调用中授予、撤销独立测试目录；清空列表、外部软链目标、模式不变、独立注册授权保持、未启用 profile 后续启动均验证。Windows 文件工具验证，进程限制按上游说明。不能以配置字段变化或 mock 替代真实权限结果。
8. 原有 YAML 文件在保存和观察期间不被产品写入，未受管字段及 disabled 原样生效；原生 YAML HMR 与产品 HMR 并发仍按既有事务收敛，保持独立授权和权限边界。注入失败、成功回滚、回滚失败与官方 restartReason/pending 均以实际有效权限和 UI 状态验证，不误报撤销；Home generation 输入按现有规则检查。
9. 检查被替代的机制已移除，没有新增产品专用文件监听、业务级重复调度、独立配置进程或 YAML 投影；SDK 生成一致，项目隔离门禁、对应包单元/集成测试、真实宿主验证与现有质量门禁通过。所有测试使用隔离 WOPAL_HOME，不触碰用户运行配置。
10. HTTP 与 local SDK 通过同一公开 Config API 契约、生成 DTO/错误类型与配置服务完成受管全局/空间本地读、改、重置；以相同输入验证两种 transport 的业务结果一致，local 在未运行 Server/Runtime 时仍可读写且不伪造生效状态。公共层拒写、全局独占键拒绝空间覆盖；未注册字段及受专用领域操作保护的注册表、插件引用、凭据等不能被通用编辑绕过；多键非法提交不落盘，JSONC 注释和无关字段保留。真实读面覆盖 ellamaka/wopal/tui、逐叶来源与上层恢复，核对产品默认/运行时覆盖的最终合同；生成公开 SDK 与 local bundle 验证通过，不新增独立配置 SDK。
11. Workbench 设置中心可切换全局/空间、展示来源及继承、执行恢复继承、保护全局独占键；真实空间切换无配置串用，重置后显示正确来源与真实 apply 状态。通过实际 Wopal CLI 产品入口验证 `config schema/list/get --explain/set/unset` 完整命令族及既有机器输出契约，覆盖全局、当前空间、显式空间、缺失空间上下文、合法与非法值、未知键、专用字段拒写、空间本地恢复继承及 JSONC 保留；同一配置输入通过 CLI 与 Workbench/SDK 得到一致的业务结果。CLI 本地操作在 Server/Runtime 未启动时仍可执行，不另实现写入、合并、schema 与重载，不泄露密钥，不把保存成功冒充实际运行生效。实际字段范围及接口细节定稿后补足对应验证。
12. 验证 DSH 管理边界：通用配置 API/SDK 不开放 DSH 独有原生字段的写入，不生成对应的产品配置镜像；DSH 设置入口仍可按既有机制修改独有配置并实际生效，不因产品配置更新而被覆盖。Gateway、沙箱额外可写目录及 Web 开关分别按各自产品合同消费，产品写入不改写 DSH 用户 YAML、不建立第二个持久权威、不重复 HMR。原生与产品变更并发的隔离及失败恢复按第 4、5、7、8 项验证。
13. 配置包依赖图无反向宿主依赖或循环；Runtime、TUI、启动入口与配置管理服务复用同源定义及公共机制，原有兼容导出不形成第二套 Schema。比较迁移前后的代表性有效配置、权限规则顺序及实际判定、Agent 旧字段转换、数组合并、插件来源/路径、变量替换、非 WopalSpace 兼容链和启动期读取，除本提案明确改变的行为外保持一致；不迁移用户配置文件格式。生成的配置描述保留 authored 输入语义与受控编辑元数据，HTTP/local 同源，实际领域校验不退化。真实 Node Local Worker、SDK clean-install/SEA 及受影响产品构建通过，配置描述与离线读写不激活 Runtime 或 DSH；不新增公开配置包发布流程。
14. 使用实际分发的 wopal-plugin 与 tui-ellamaka Schema 工件验证：HTTP/local 按相同作用域获得同源描述，合法受管配置可修改，类型非法或越过自身命名空间、授权与密钥边界的修改拒绝且不落盘；缺失、损坏或版本不匹配的 Schema 不开放通用编辑，旧插件原有配置和消费行为保持。不同空间的插件描述不串用；新增或升级插件后按实际装配版本提供描述，无须重编 Ellamaka 核心配置包。离线查询不执行插件代码、不安装依赖、不启动 Runtime/DSH、不请求远程 Schema；插件实际校验与生效结果仍由消费方确认。跨空间版本冲突的验收按最终作用域合同补齐。
15. 按最终受管字段和消费单元的生效策略验证真实操作：live 与 reload 保存后自动应用，无须用户重启；受影响服务的新操作使用新配置，其他空间、无关服务及在途任务不因普通配置更新被取消或串用。Native 实际派生状态与配置快照一致，不能仅以 Config 读面变化证明生效；DSH 动态更新及 HMR 通过实际消费者验证。需等待安全边界时报告未完成状态；确需重启的字段给出理由及对应宿主范围；失败的重载不递增成功 revision、不发成功事件。权限更新保留独立授权并验证实际授予和撤销，沿用原有安全边界。具体字段的验收随目录和策略定稿补齐。
16. 在实际 Browser 与 Desktop 界面验证双向一键导航：点击 ellamaka 设置中的「DSH 设置」直接切换到现有 DSH iframe 并打开真实设置窗口，无额外账号菜单操作；点击 DSH 设置中的「ellamaka 设置」即经公开 section/close 返回外层设置窗口，无第二次确认。保留两侧现有左下角入口、原 iframe 文档及会话、现有账户/通知/动态注册与引导。重复请求不关闭或重复创建窗口；全局/空间目标明确、未保存修改按保存/放弃/取消处理、无空间上下文不误写。DSH 禁用、准备、故障、重载、认证失效、其他 modal 阻断和超时均反馈真实失败或不可用，保留或恢复 ellamaka 设置，不触发无关 Runtime 激活。验证消息类型、精确 origin、错误来源、旧 frame、旧 Server 与迟到结果拒绝，未扩大凭据与 IPC 权限；以实际窗口状态证明打开成功。扩展经选定运行时 closure 分发、版本/内容校验及升级验证，失败时停用扩展并保留原有入口；不得依赖私有 store、DOM 点击、合成按键或浏览器响应拦截。任意指定 DSH 设置页、同窗嵌入与通用跨框架加载器不属于本次验收范围。
