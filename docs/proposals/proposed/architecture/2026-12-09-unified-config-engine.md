# 统一配置引擎、运行时配置生效与配置中心

Status: proposed

- **Class**: architecture
- **Created**: 2026-12-09

## Problem

> 本文合并 2026-09-17 提出的 Config Plane、Multi-Key Mutation and Settings Panel 与 2026-12-09 提出的沙箱可写目录及统一配置引擎设计，作为同一配置领域的唯一未批准提案。已确定的设计与原提案尚待定稿的扩展合同均在本文归属；待定事项及关键技术验证完成前，不进入审批或实施。

Ellamaka 的产品设置已有统一的 JSONC 文件和受保护写入服务，但运行时消费方式没有统一：Web 开关在启动时读取，Gateway 在模型发现及请求准备时反复读连接设置，新增沙箱可写目录原计划通过独立监听和 YAML 补丁投影触发 DSH HMR。继续逐项添加读取、监听、缓存和重载逻辑会造成职责重复、状态不一致和难以维护的运行时链路。

用户需要在 Workbench 设置中心或直接编辑配置文件后，以合理的成本让配置生效，并能区分已经保存、正在应用、已生效与需要重启；配置变化不应无谓中断其他 Agent、会话或工具。沙箱额外可写目录必须提供可编辑界面与真实的权限授予、撤销能力。同时，用户和 Agent 需要从同一配置中心了解全局与空间生效值及来源、修改可写配置、删除本地覆盖以恢复继承；Workbench 与 CLI 不应各自实现这些操作。

## Design Basis

- [产品配置设计](../../../../../../docs/products/wopal-space/DESIGN-config-settings.md)：提前落实统一 Config Plane 的基础能力；保留全局、空间公共、空间本地层的权属、合并及密钥边界。改变原先将配置核心、变更观察和生效合同整体延后的决定；合并原配置中心的完整读写、来源解释、继承恢复与 DSH 原生配置管理议题，未冻结的扩展合同仍须在本文完成设计。
- [Config Consumption](../../../DESIGN-config-engine.md) 与 [WopalSpace Application](../../../DESIGN-wopalspace.md)：沿用产品设置唯一写入服务、Runtime 内存生效读面、实例作用域与公开 SDK。改变单布尔键写面及 Gateway 请求时读取连接配置的行为。
- [DSH Base](../../../DESIGN-dsh.md#dependency-closure-and-runtime-ownership)、[DSH Web](../../../DESIGN-dsh.md#web-profile)、[Tools Profile](../../../DESIGN-dsh.md#tool-container)：保留独立 profile、唯一 Home 代际保护、原生 HMR 与运行时重载单元；改变沙箱全局额外根的宿主输入，不程序化改写用户 YAML，不替换原生 HMR。
- [Workbench](../../../DESIGN-app.md#shell-architecture-and-routing)、[SDK](../../../DESIGN-ellamaka-sdk.md)、[Desktop](../../../DESIGN-desktop.md)：保持 UI 只经服务接口访问设置、公开契约由正式工具生成、启动前环境读取不依赖已运行 Server。
- [CLI 配置命令草案](../../../../../../projects/wopal-cli/docs/DESIGN-config-cli.md)：保留 CLI 作为 SDK 消费方、全局与空间本地写入及 schema 同源方向；其中未定稿的命令、keyPath、来源和生效规则须重新核对，不把草案直接作为实施授权。
- [Gateway 双引擎接入](../../implemented/architecture/2026-11-27-gateway-responses-client.md)：全局独占 URL、Auth 凭据所有权和 DSH 不另存连接的约束继续有效。
- [Gateway 目录标准化适配](../../implemented/architecture/2026-12-09-gateway-catalog-adaptation.md)：保留共享客户端、连接验证、地址绑定凭据、模型目录与业务事件契约；本次改变配置供给时机而非模型协议。

## Proposal

### Scope and Ownership

本提案统一拥有配置核心、运行时生效、全局与空间配置管理、公开配置 API 与设置中心的设计。首批明确的实际消费者包括 Gateway、DSH Web 开关和沙箱可写目录。统一的是产品配置的事实、校验、快照、变更观察、应用调度与结果，不是建立独立配置中心进程或重新实现引擎生命周期。旧提案的完整配置管理目标并入本提案，不另建同领域提案；其尚未确定的字段范围、来源语义、原生 DSH 托管与用户交互在后文列明。

| Owner | Responsibility |
| --- | --- |
| ellamaka-core | 可复用的产品配置解析、字段定义、作用域约束、进程内快照和观察原语；供启动入口及各宿主复用 |
| private @wopal/wopalspace/config | 产品配置管理业务；复用受保护 JSONC writer，负责受管键写入、权限、校验和描述，经 SDK /http 与 /local 同源公开 |
| Runtime / Server 宿主 | 持有与当前 Home、作用域和生命周期对应的配置运行状态；装配消费者、调度应用、汇总结果并经现有总线通知 |
| Gateway Client | 消费宿主注入的连接快照；拥有模型目录刷新、缓存、请求与模型事件，不拥有产品配置文件 |
| ellamaka-cordis | 将受管产品事实转换为 DSH 宿主内存覆盖层；使用各 profile 已有的序列化 HMR、验证与清理 |
| Workbench | 经 SDK 查询配置、编辑受管键、解释来源和恢复继承、展示生效状态；不直接读写文件、不自行监听或调度重载 |
| Wopal CLI | 消费同一 SDK /local 配置操作；不成为领域写入 owner，不另建配置 schema、合并算法或 reload 机制 |

Runtime 不向上依赖 WopalSpace application，Bridge 不依赖产品写入服务。应用层和 Runtime 通过同一底层读取、字段定义及宿主注入契约协作，不复制默认值或校验规则。配置核心不承载具体业务网络调用、凭据明文、插件装配或 UI 状态。低层读取能力可在 Server 尚未启动时使用。

统一配置引擎管理整个产品配置体系，包括 `ellamaka`、`wopal`、`tui` 三段配置的共同读取、合并、字段定义、校验、受控写入与生效机制。通用编辑接口只允许修改领域 owner 明确注册并授权通用编辑的字段，不允许任意 JSON 路径写入。`spaces`、`ontologies` 注册表、装配生成的插件引用、Gateway 连接与凭据等具有独立业务规则的操作仍由对应领域服务拥有；产品设置持久化复用统一写入机制，不以通用编辑绕过专用校验或授权。DSH 自身原生插件配置继续归原生机制，产品托管事实的适配边界见下文。

配置领域的逻辑归属与 JSONC 物理分段分开：Ellamaka 拥有 Runtime、TUI、Workbench、Desktop 等内部模块的原生配置；WopalSpace 产品配置包含跨组件的 Gateway、执行环境、插件行为、日志、CLI、Bot 等配置事实。空间与本体注册、能力装配仍归其专用业务领域。TUI 是 Ellamaka 内部模块而非独立配置领域，但本次保持既有顶层 `ellamaka`、`tui`、`wopal`、`spaces`、`ontologies` 结构及 `ellamaka.plugin`、`tui.plugin` 装配地址，不因逻辑归属改变迁移文件或破坏兼容链。TUI 自身设置归 TUI 模块；Server/TUI 插件行为仍统一存于 `wopal.pluginConfig`。模块可维护所属 Schema 片段，由统一配置机制组合，不为每个片段创建独立配置领域、服务或注册框架。

已确定的全局受管产品配置观察和应用方案作为统一核心的首批闭环；空间本地受控写入、来源标注、恢复继承和统一配置中心也是本提案的目标，按同一架构设计，不在其上叠加独立的空间监听、编辑器或 apply 协议。具体受管字段目录、空间级运行时生效范围、TUI 与插件消费策略、完整 CLI 命令交付范围及原生 DSH 托管策略仍须定稿。Shell 环境暂沿用启动读取和冻结，Bot 不在本次全面迁移；日志级别及其余字段不因统一核心自动获得热加载承诺。现有 CLI/Bot 与非 WopalSpace 兼容链不受破坏。

### Configuration Facts and Mutation

- 全局用户设置唯一事实源为 `$WOPAL_HOME/config/settings.jsonc`。空间公共层为本体分发的只读文件，空间本地层为私有覆盖；既有优先级和运行时覆盖规则不改变。全局专属键不得被空间覆盖。
- 已明确的首批受管键包括 `wopal.gateway`、`wopal.dsh.web.enabled`（默认 true）、`wopal.execution.execWritableRoots`（默认 []）。字段定义记录作用域、默认值、校验和授权写入口；生效策略由消费方及宿主确定，同一键可对不同消费者有不同策略。
- 所有程序化产品设置写入复用现有受保护 writer：锁内重读、基于最新文件修改、校验后原子发布、保留注释和未知字段。整次写入校验失败不产生部分文件更新；同内容不重复落盘。手工编辑是合法来源，但不参与程序锁；读取和发布须处理原子替换、普通编辑和并发更新，不虚构跨进程事务。
- Gateway 专用管理操作仍拥有验证候选连接、Auth 凭据绑定、写入及补偿恢复；不经通用 PATCH 写入 API key，不将密钥放入 settings、配置事件、API 读面或日志。通用读面仅返回允许公开的连接信息；Gateway 管理入口复用共享写入。
- 现有 `/config-v2` 与 SDK 保持正式公开契约和原有实例有效配置视图，扩展受管键和生效状态。未知键、非法作用域、无权写入或无效值明确拒绝；不开放任意 JSON 路径编辑。既有专用业务操作不被通用配置 PATCH 绕过。

### Configuration Center and Inheritance

以下保留原配置中心提案已提出的功能合同，统一由上节的字段定义、写入服务与快照模型支撑；不得另建第二套 Config Plane。

产品提供两个配置管理入口：Workbench 图形化配置中心与 Wopal CLI 命令行配置中心。两者共用唯一 Public Platform Config API、同一 `@wopal/ellamaka-sdk` 生成契约及 private `@wopal/wopalspace/config` 业务实现；Workbench 经 HTTP transport，本机 CLI 经 trusted-local Worker transport，后者无需启动 Server 或 Runtime。配置 API 归公开平台，不归 App-private BFF；两种传输共享字段定义、DTO、校验、错误及授权写入规则，保留各自既有认证和宿主上下文边界。远程 CLI 可使用同一 HTTP SDK。local 操作没有运行宿主的实际 apply 证据时，只报告保存及已知生效策略，不声称已生效；运行宿主通过统一观察入口感知变更。Workbench 按用户需求选择常用设置的图形化展示范围，不要求为每个受管字段制作 UI；CLI 可经同一公开契约操作未提供专用界面的受管字段。两个入口不互相调用，不建立独立 SDK、schema 或配置业务实现。

- **配置发现与解释**：统一 `describe/read/mutate/observe` 语义；配置数据 schema 由领域 owner 定义，共享服务组合，HTTP 与 local SDK 同源交付。`GET /config-v2` 的目标读面包含 `effective.ellamaka`、`effective.wopal`、`effective.tui` 与逐叶键 `sources`，至少区分 `global`、`space`（公共默认）、`space-local`（本地覆写）。与当前 Runtime 实际值的区别须明确，不能把离线文件求值结果声称为已运行实例生效值。
- **配置写入与重置**：保留 `PATCH /config-v2` 的受控多键更新目标，支持 `target: "global" | "space"`；空间目标仅指已注册空间的 `settings.local.jsonc`。不存在写空间公共文件的目标，程序化写入或 reset 一律拒绝。`POST /config-v2/reset-key` 删除空间本地层指定覆盖键后回落到上层有效值；不复制上层值到本地层。全局独占键不得空间覆写、编辑或恢复继承。所有入口保持同一写入权限、校验、注释保留和事务边界。
- **Workbench 设置中心**：目标提供「用户全局设置 | 空间设置」切换，对可继承的字段（含受管 `wopal.pluginConfig.*`）展示全局/空间默认/本地覆盖来源及恢复继承操作；空间中全局独占键不可编辑。用户能看到配置当前值、目标层和实际生效结果；专用 Gateway 管理仍承担连接验证、密钥保存和目录刷新。前端不自行计算另一套继承算法。
- **CLI 与机器消费**：Workbench 经 `/http`，Wopal CLI 经 `/local` 使用同一 private `@wopal/wopalspace/config` 操作，local Worker 不为读写而强制启动 Runtime。保留原 CLI 草案中的 schema、list、get/explain、set、unset 需求及段名优先 keyPath 方向；具体命令与交付范围、既有 CLI 协议迁移按下文待定事项收敛。注册表 `spaces.*`/`ontologies.*`、装配生成的插件引用继续由原领域操作维护，不能经通用配置写入绕过。密钥引用遵循现行产品 Secret 规则，不公开密钥明文。

### DSH Native Configuration Ownership

原提案提出的 `DshConfigProvider` 代表产品设置到 DSH 原生配置的适配职责，而不是第二个配置核心。统一生效调度应复用 DSH 官方 Settings、ConfigEditor、HMR.runExclusive、Loader 的适用能力；不要求 DSH 改读产品 JSONC，不复刻其校验、重载或事务。具体实现是否需要独立 provider 接口由实际受管事实决定，不为单字段预造通用投影层。

- 对已确定的产品共享事实（尤其 `execWritableRoots`），使用后文的内存宿主覆盖，不修改或派生持久 YAML。Web 开关不属于 DSH 原生插件配置。
- DSH 原生用户配置仍由其原有文件及官方编辑机制拥有；未纳入产品托管的字段不复制到 settings。若将来在本提案内纳入其他 DSH 原生配置事实，先按事实明确唯一 authored source、字段及 profile 定域、官方校验和应用、持久化是否必要，再确定适配方式。
- 原提案对原生直接编辑的三种选择（回写 canonical、显式高级 override、禁止通过产品入口直接写受管字段）尚未决议，不默认采用任何一种通用方案。若使用 native mutation，必须定稿冲突处理、revision、失败与恢复，并通过真实 DSH 原生生命周期验证；禁止同一事实拥有两个独立可写权威源。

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

依据配置频率、技术成本、影响范围、安全性和用户体验选择策略，而不是为免重启增加不合理复杂度。策略与实际结果分开：配置快照 revision 标识已接受的配置，运行单元 revision 仍表示验证发布成功的重载；两者不得混用。每个受影响消费者报告对应目标 revision、实际已应用状态（applying/applied/restart-required/failed 或未运行），以及失败时可公开的诊断。旧结果不能把新 revision 标为已生效。配置与应用事件经现有 GlobalBus/公开事件通道传输；保留 `runtime.reloaded` 的既有成功语义和 Gateway 模型目录事件，不新建总线。前端订阅通知后重查权威读面，断连恢复同样重查。独立 Web 子进程通过现有受控宿主连接提供配置应用状态或由宿主查询；不可观测时明确报告尚未确认，不能把父进程状态冒充 Web 生效结果。

保存成功只表示 canonical 文件已发布；状态显示已保存、应用中、已生效、需重启、应用失败及部分生效。未启用 profile 不阻塞保存，下次启动读取最新有效配置。手工编辑语法损坏或受管字段类型非法时不发布错误快照，保留此前可确认的有效值并报告错误；没有上一份有效值时不得从损坏输入推断授权。可独立校验的合法字段不因其他业务应用失败被回写。合法配置应用失败不自动回写用户文件；保留真实运行态和失败原因，通过后续修改或显式重新应用收敛。禁止记录路径明文、凭据或完整配置载荷。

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

宿主在启动和 profile 重载时用同一内存输入提供已校验的物理目录集合。Bridge 复用现有 hostPatches 层：先求值原有 profile、Home 与内置补丁，再只覆盖有效 sandbox-policy 配置的 additionalWritableRoots，保留 mode、workspaceRoot、disabled 及其他字段；空数组明确撤销该产品设置贡献的全局根。原有 disabled 不被重新启用。产品不改写任何用户 cordis.patch.yml，不建立 YAML 镜像、不增加投影队列、不硬编码另一套 DSH 默认值。受管字段以 settings 为唯一事实源，旧手工 additionalWritableRoots 不再具有独立授权意义；旧替换插件 @wopal/dsh-sandbox-roots 不兼容，原提案已明确由用户手工清理，不建设迁移器。DSH 原生配置的其他事实仍由原有配置层拥有。

配置调度通知 Web 与 Tools 各自既有 HMR 入口，在其事务内使用对应目标快照重组 profile；不得嵌套获取 HMR 独占锁。原生 YAML 引发的其他 HMR 也使用同一有效宿主输入，不可绕过失败处理读入未经校验的新值。未变化不重组。应用成功必须验证当前真实 sandboxPolicy 与工具调用使用新根；正在运行的单条命令及已启动进程保留原策略，已有会话下一次调用使用新策略。模式、会话独立授权与其他已授权根不因全局配置变化被重置；仅 workspace-write 消费额外根，read-only / danger-full-access 沿用上游语义。删除目录仅撤销本设置贡献的授权，工作区、平台临时根、其他已授权父目录与会话授权仍可能允许写入。物理父目录不自动授权指向其外部的软链目标。Windows 文件工具支持额外根，进程沙箱不承诺支持；macOS/Linux 文件及进程沙箱均验证。

失败时遵循 profile HMR 的实际回滚与验证结果；若回滚成功，旧权限可能仍在，UI 必须明确告知尚未撤销；回滚失败或官方 HMR 返回 restartReason/pending 时不得推断成功或回滚，应按实际观察报告失败、降级或需重启，并提示恢复方式。不得因 Tools 失败而悄悄退回未采用 DSH 的原生执行路径。对无法确认权限状态的容器，不宣称权限已更新。Web/Tools 各自报告生效，其他运行单元不受影响。

当前固定 DSH 版本将 extra roots 冻结在 SandboxPolicyService 内部，且会话独立注册保存在该服务实例中。因此正式批准前需要实证验证 hostPatches 重组是否保持独立授权及调用者正确获得新实例；若不成立，回到提案修订，不允许以丢失独立授权或私改上游内部字段替代。Bot Local Worker 对共享设置的保护路径校验及启动时冻结规则维持原设计，不额外扩展 Ellamaka 设置 UI 的保护路径策略。

### Public Contract

受管键元数据包含作用域和消费方生效策略；有效值与已保存值、应用状态分开表达，保留旧有效读面兼容语义。GET /config-v2 在上述完整读面目标下扩展可写目录原始字符串列表与逐条状态（raw、resolvedPath、isSymlink、exists），以及受管项的应用结果。PATCH /config-v2 接受已注册的受控设置更新（沙箱可写目录仅全局）；可写目录错误返回 INVALID_EXEC_WRITABLE_ROOT 与 index/path/reason（not-absolute、not-found、not-directory、not-writable、nul）；API 仅向有权用户返回必要的输入诊断，日志和事件不携带原始路径。保存响应明确 changed、保存结果和策略/状态，不保留依赖 YAML 的 PROJECTION_FAILED。原 Web 开关的 restart-required 合同保持；不允许通用端点绕过 Gateway 管理操作。接口调整通过 HttpApiGroup、OpenAPI 和 SDK 正式生成，并验证旧调用方兼容性。

### Design Questions to Settle Before Approval

本节是两份旧草案合并后的未决设计清单，不是实施时可任选的方案，也不是授权范围。下列事项定稿后应收回相应领域的目标合同与可验证验收标准，并删除本节：

1. 受管字段目录与界面范围：管理边界、领域逻辑归属与物理分段兼容、两个配置中心共用 API/SDK 已确定；仍需确定完整 Schema 的源定义及组合入口、现有 Schema 的依赖隔离与生成发布方式、本次交付的具体可编辑字段和 Workbench 展示项；插件声明与插件行为设置保持分离。
2. 配置作用域与来源：逐叶来源如何标注产品内置默认、运行时覆盖、数组/对象合并、TUI 及非空间实例；文件层求值和运行时实际值如何分别展示，避免来源标签误导；空间目标解析、键路径、全局 reset、批量更新的失败与错误合同。
3. 空间级运行时生效：哪些 `pluginConfig`、Native Runtime 和 TUI 字段可 live、reload 或需重启；如何保护已运行会话、未启动实例和多进程的真实状态。按照已确定的综合成本与体验原则逐项判断，不要求所有字段热加载。
4. DSH 原生配置：产品托管的具体字段与 profile、原生编辑和唯一事实源边界、适配是否需持久化、原生失败/回滚、离线读写能力。不得把已排除的沙箱 YAML 投影恢复为默认机制。
5. CLI 与密钥：原 CLI 草案中 config 命令族、schema 交付、keyPath 转义、无空间上下文、密钥 `$VAR` 的解析与脱敏、装配默认值注入和 `configDefaults` 边界，需核对当前 SDK 及领域归属；明确本提案交付的是 local SDK 合同还是还包含 CLI 命令实现，不能另造机器协议或依赖版本锁步。
6. 技术验证：现行 DSH hostPatches 与 HMR 的真实权限撤销、独立注册授权保持；跨进程配置应用结果的最小可行获取方式；Gateway settings/Auth 变更如何安全收敛。无法证明的行为不得列为已确定技术实现。

### Delivery Boundary

只保留一个配置领域 Proposal。统一目标及全部最终验收条件在本文拥有，实施可按独立交付边界由多个 Plan 组织。此前讨论的配置核心、已有消费者收敛和沙箱目录仍是实施划分的基础；完整配置中心、空间管理与 SDK 消费的新增范围明确后再决定 Plan 划分，不在此处维护阶段或进度。审批、Delivery 选择和实际 Plan 建立须遵循当前 dev-flow 与 dev-proposal 规范。全部授权范围交付并通过用户验收后才迁移本提案。同步受影响的产品配置设计、项目 present-state DESIGN 与长期规则；不提前把目标态写入 present-state DESIGN。清理被取代的请求级读取和独立产品配置机制，不删除 DSH 自身原生配置生命周期。

## Design Decisions

- 配置核心统一而非全产品一刀切热加载：Web 开关低频且宿主动态启停需要重构 Home 锁与插件生命周期，继续重启；Gateway 请求高频，改为内存消费；沙箱策略使用既有 HMR。
- 内存宿主覆盖替代 YAML 投影：消除第二份持久事实、YAML AST 编辑、双重文件监听与投影并发问题，保留其他用户补丁及 Home 代际保护。
- 完整配置管理与配置核心由同一提案拥有：配置中心、继承、来源和 HTTP/local 消费是统一架构的功能入口，不再作为另一份重复的基础设施提案；用实际消费者验证核心，而非先造完整通用平台。
- 不对全部 DSH 设置强推 JSONC：原生 Settings/ConfigEditor/HMR/Loader 仍拥有原生生命周期。双源自由编辑同一事实会造成竞争和来源漂移；纳入托管的每个事实必须先确定权属与编辑规则。

## Acceptance criteria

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
11. Workbench 设置中心可切换全局/空间、展示来源及继承、执行恢复继承、保护全局独占键；真实空间切换无配置串用，重置后显示正确来源与真实 apply 状态。CLI 消费同源 SDK，不另实现写入、合并、schema 与重载；最终命令和字段范围定稿后补齐对应验证。
12. 若纳入产品托管的其他 DSH 原生事实，真实原生校验、配置应用和失败恢复须符合最终唯一事实源合同；不重复 HMR、不因原生与产品入口交错写入产生双权威；根据已确定的字段、profile、离线行为及编辑政策补足可证伪验收。以上扩展验收须在待定事项定稿后具体化，当前不是批准实施依据。
