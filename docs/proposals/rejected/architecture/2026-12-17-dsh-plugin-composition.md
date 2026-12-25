# DSH 插件体系重构与智能体角色装配

Status: rejected — 插件归属与产品统一 Package 方案已由本体 DSH Wopal Agents 提案替代，有效角色入口设计已纳入本体提案。

- **Class**: architecture
- **Created**: 2026-12-17

## Problem

Ellamaka 已内嵌 DSH Web 运行核心，但自有 Gateway 适配器独立维护 Package，本体的 `@wopal/dsh-presets` 又在 profile 中以外部 bundle 快照安装。升级 DSH 时，宿主、适配器与预设各自维护兼容性和发布输入，容易出现版本与配置失配。现有 Wopal 压缩模型在预设中写死 `wopal-ai/deepseek-v4.1-flash`；Gateway Adapter 实际注册的 provider 为 `wopal`，造成正常会话可用而压缩失败。用户不能在插件内独立维护这些模型选择。

用户只与主控 Wopal 对话，Fae 与 Rook 是 Wopal 按职责调用的实施、评审角色。三者必须具备独立的 Persona、技能、工具装配和模型策略，而不是仅在任务描述中临时指定角色。当前三个 Preset 在主会话选择器平级暴露，辅助角色成为多余入口。

本提案统一 Ellamaka 自有 DSH 插件工程，交付一个可独立配置的 Wopal 智能体插件，解决角色入口、模型设置及 DSH 版本协同问题。

## Design Basis

- [Ellamaka DESIGN](../../../DESIGN.md)：保持 Native Runtime、WopalSpace 应用服务、DSH Host、App BFF 的现有依赖方向；DSH 原生界面由 DSH 插件扩展，Workbench 不复制其设置。
- [DSH Integration](../../../DESIGN-dsh.md)：保持唯一 DSH Home、版本键控 Closure、官方 Profile 装配和持锁更新、Web/Tools 生命周期隔离及 Gateway 目录契约。调整 Web 的自有插件供应链和角色定义所有权；不改变官方 DSH 会话存储格式、认证、沙箱及 Tools 容器。
- [DSH 升级与迁移决策](../../implemented/architecture/2026-12-01-dsh-upgrade-migration.md)：保留依赖闭包、代际保护、备份、兼容性与发布门禁；统一 Package 后同步原适配器的版本输入及检查载体。
- [Testing and Verification](../../../DESIGN-testing-verification.md)：按风险选取纯逻辑、真实组合、Web 与产品制品层的最小充分验证，隔离 Home。
- [WopalSpace 产品架构](../../../../../../docs/products/wopal-space/DESIGN.md) 与 [本体 DESIGN](../../../../../../.wopal/docs/DESIGN.md)、[DSH Bundles and Profile Boundary](../../../../../../.wopal/docs/DESIGN-distribution.md)：本体仍拥有 Native Agent 与空间能力资产；本提案将 Ellamaka 内嵌 DSH 的专用角色实现及自有插件程序归产品维护。已有本体 DSH bundle 仍是独立外部能力资产，其源码退役须另经本体提案授权，不由本提案修改。

## Proposal

### Package and Runtime Ownership

新增私有 workspace Package `packages/dsh-plugins/`（`@wopal/dsh-plugins`），统一 Ellamaka 自有 DSH 插件的依赖、DSH 版本约束、类型检查、构建、资源和测试。将既有 `dsh-llm-wopal-gateway` 实现迁入其中的 Gateway 模块，保持适配器注册 ID、模型目录、请求行为和连接事实不变。新增 Wopal Agents 模块。两者是独立插件能力，不因工程 Package 合并而绑定启动或卸载；Gateway 继续由 Bridge 程序化注入，不依赖 Wopal Agents 启用。

Bridge 仍拥有 DSH Host、ProfileRuntime、闭包、安装及重载。自有插件 Package 只消费当前产品锁定的 DSH API；不得创建第二份 Cordis/DSH 服务实例。Package 使用独立 Host 子路径导出和一个包级浏览器 `./client` 构建入口；DSH client loader 按 package.json 的 `dsh.client` 元数据加载。只有 Wopal Agents 的活动 Loader 行触发该 Client 入口，Gateway 的程序化挂载不触发该 UI。未来同 Package 中的 Client 能力由该入口按活动配置贡献各自 Slot，不重复安装 Client runtime。产品真实制品必须携带 Host、Client 构建产物、资源及角色声明；不得依赖源码目录、工作区软链或在线下载自有插件源代码。

Wopal Agents 随产品版本交付，作为 Web profile 可独立启用的产品提供扩展，经既有受控插件供应链装配；不得由 App BFF 或外部脚本直接写正在运行的 profile。Tools profile 与 Native 不加载 Wopal Agents。第三方 DSH 插件仍由现有官方插件管理器安装，不迁入此 Package。

### Role Composition

Wopal Agents 以声明式 DSH 角色定义装配三个固定身份，保留既有 preset ID `wopal`、`fae`、`rook`，不另造 Agent runtime 或通用角色转换器。每个角色的 DSH 专用 Persona、工具插件列表、技能来源与能力范围独立声明并随产品版本维护；声明是角色组成唯一事实源。Native 的 `.wopal/agents/` 不作为 DSH Persona 来源，不解析、过滤、翻译或运行时复制 Native Agent Markdown。通用且兼容的空间技能继续按当前会话 cwd 通过官方 Skill Provider 使用；DSH 专用技能可随包提供，不复制通用技能资产。

| 角色 | 职责 | 能力原则 |
| --- | --- | --- |
| Wopal | 主控、理解需求、方案决策、委派和最终验收 | 主会话交互、规划、文件与终端、技能、子智能体协作 |
| Fae | 按明确任务实施、构建、测试与修复 | 实施所需文件、搜索、终端和技能；不提供用户提问、规划及自主委派能力 |
| Rook | 独立设计/实施评审和验证 | 评审所需读取、搜索、验证、按评审契约写报告；不承担实施修复、不向用户提问、不委派 |

角色的技能装配通过 DSH scoped Skill Registry 与 Provider 定义；公共根是否纳入及角色允许的技能集合由角色声明决定。目录发现与按名加载必须一致，不允许仅隐藏目录条目却通过 skill 工具加载被排除的技能。工具通过各 Preset 的 Cordis 组合与作用域提供，不靠 Persona 声称禁用工具；宿主共享工具不得绕过角色能力收敛。角色能力装配不是文件系统安全边界，实际写入、shell、网络及执行宿主的授权仍由 DSH Sandbox/Permission 与 Ellamaka Host 决定；Rook 的不实施约束不等于绝对只读沙箱。未知技能、缺失工具依赖或能力装配错误须显示角色诊断，不以扩大全量技能/工具的方式恢复。

Wopal 用 DSH 官方 `spawn` 的 `agentPreset` 与 `allowedAgentPresets` 定向创建 Fae/Rook，保留原有具名委派工具及官方通信、恢复和完成通知。先注册 Fae、Rook，再注册 Wopal；全局注册表保留三个身份，禁止重复注册。普通官方 Subagent/Fork 能力维持现有语义。Agent Team 是可选的会话级共享任务板，不替换 WopalSpace 的 Issue/Plan/Task，默认沿用 DSH 的关闭状态；不引入两套任务状态同步。若用户开启 Team，仍使用同一官方子智能体树。

### Primary Session Entry

Wopal 是本插件唯一面向用户的主会话选择项；Fae、Rook 在新会话与可切换 Preset 的会话选择器、默认 Preset 选择操作中不出现，不影响其他官方或第三方 Preset。保留管理诊断和历史会话的真实身份显示，内部角色在子智能体面板仍可查看。该限制是 Web UI 的产品入口语义，而非新的 Host 安全权限；不宣称阻止第三方 API 按 ID 创建根会话。

DSH 0.3.0-rc.1 的 PresetDefinition 不包含 hidden/subagentOnly 字段；官方 `agentPresets/list` 返回完整 roster，默认选择器仅过滤 broken 条目。使用官方 UI Slots 的 priority shadowing，在 Wopal Agents 启用期间对以下选择入口提供窄适配，而非修改 DSH 源码、DOM/CSS 遮掩或过滤全局注册表：
- `conversation.hero.agentPreset`（新会话）；
- `conversation.input.left` 的 `agent-preset`（尚可切换的会话）；
- `settings.section` 的 `agent-presets`（默认项管理）。

适配入口仅从选择候选中排除本插件的 Fae/Rook；保留 DSH 原有默认项、staged selection、会话锁定、加载/失败、Coding/Developer Tools gate、Creator 入口及其他插件的同槽控件和管理能力。历史身份标签不被覆盖。选择入口调用官方 Session/Preset/Settings Remote，不另建会话或默认项状态源。插件释放时撤销其 Slot 注册，官方入口自动恢复；不能匹配目标 Slot 契约时报告兼容失败，不将不可见角色假装为加载失败。安装迁移时如果旧默认指向 Fae/Rook，显式修正为 Wopal；已有会话保持记录的角色。

此方案的最小可行性依据为当前版本的 SlotCore `entriesOfSlot()` 对同一 single/list cell 按 priority 选择唯一贡献者；在参考源码上执行 Bun 隔离纯逻辑探针，已验证 priority=-1 覆盖默认优先级、相邻 list entry 不受影响、dispose 恢复原生贡献者。完整 Web 界面与选择状态尚未实现，须经下列验收验证。

### Plugin Configuration

在 DSH 插件页 Wopal Agents 的组合包详情注册官方 `plugins.bundle.config`，用 DSH 本地风格展示三角色与能力摘要、模型配置、上下文压缩设置。此阶段角色 Persona、技能和工具的编辑面为产品声明文件；用户界面提供能力摘要和模型/压缩设置，不引入任意代码、插件或权限编辑器。

用户模型选择使用 DSH Host 的实时模型目录及 provider/model 精确 ID，不另维护模型列表或保存凭据。页面显示加载、空目录、提供方错误、保存失败、未保存和已保存状态；校验成对路由、模型可用性及推理档位。用户无权或目录不可用时不写配置。

- Wopal 主智能体拥有插件专属默认模型，支持「跟随 DSH Web Profile 默认模型」（默认）或「指定模型」。新建 Wopal 主会话的有效路由优先级为：用户对该会话显式选择的模型 > Wopal 专属默认模型 > DSH 官方 `agentDefaultModel.currentSelection()`。在配置页修改或清除 Wopal 默认值只影响 Wopal 的默认选择，不写官方全局默认值，不影响其他 Preset。已开始的会话保留其已选或已使用模型，仍可通过原生 composer 或 `/model` 手动切换；该原生交互自身的官方默认值保存行为保持不变。
- Fae、Rook 分别支持「跟随委派者模型」或「指定模型」。指定时用对应具名 spawn 工具的 `agentOptions` 路由；跟随时不写显式路由，保留父路由继承语义。角色固定默认不被模型在工具参数里擅自改写。
- 上下文压缩支持「跟随对话模型」（默认，两个官方参数均为空）或「指定压缩模型」（成对 provider/model）。复用 `dsh-compaction-basic`、`dsh-command-compact`、原有裁剪策略及上下文阈值，不重写压缩算法。仅对启用了压缩的本插件角色生效，不覆盖官方/第三方 Preset 压缩配置。

Wopal Agents 的三个角色默认模型及压缩选择保存在一个可配置的 Host Loader 行中，作为 Web Profile 内该插件的用户配置覆盖，而非包内固化数据、浏览器缓存或本体文件。由 Host 使用 DSH Config Editor 的受控 profile patch 写入与重放；普通 Config 更改产生新角色组合代际。产品声明不被用户配置完整复制到 patch，避免固化未来的 Persona、技能和工具更新；Host 根据声明及用户模型配置装配三个角色。保存先校验，再由编辑器应用；只有三个角色的新组合激活并通过诊断才报告成功，失败恢复上一份可用配置和组合，保留草稿及明确错误。

Wopal 专属默认值由 Host 在新会话初始化及尚未开始的会话最终选择 Wopal 时应用，而非修改全局默认服务。复用官方 Agent 模型选择能力，必须在首次模型请求准备前完成，且不能覆盖用户显式选择；空白会话在首次请求前从 Wopal 切换为其他 Preset 时，不得遗留插件自动应用的模型作为其他 Preset 的默认值。源码已确认 `agent/created`、`agent-preset/selected` 生命周期及 `agent.model.select()` 会话级选择接口，但后者会记录持久模型选择，尚无现成的 per-Preset default API；因此需要验证如何区分插件自动默认与用户显式选择，以及空白会话重选时的清理。不得调用会同时保存全局默认值的 Session Controller `selectModel()` 来实现插件自动默认，不使用已废弃的 `agent/request` 改写路由。独立评审须核实可行的最小接入方案，未证实前不得将其视为已通过的技术验证。

DSH 已经绑定的运行中 Agent 保留其组合代际，不能在执行过程中换掉工具、Persona 或静态压缩配置。Wopal 默认模型只用于尚无显式选择的新主会话；Fae/Rook 模型及压缩变更在采用新组合的会话中生效。已有会话如仍绑定旧组合，待当前任务和子智能体安全结束后，经 DSH 正常卸载内存 Agent 并重新打开原会话，使用相同 Preset ID 的当前定义恢复；若当前宿主没有可确认的单会话卸载入口，则通过正常重启 DSH Web 运行环境后重新打开原会话完成，不要求新建会话或删除历史。配置页明确区分「已保存」与「当前会话仍使用旧配置」，告知上述生效方式；单纯刷新浏览器不视为已切换组合，保存不主动中断任何活动 Agent。被删除或失效的显式模型保留其 ID、提示重新选择；Wopal 新会话、委派或压缩请求返回对应错误，不默默切换其他付费模型。

### Supply Chain, Migration and Documentation

采用产品已有版本升级与闭包验证流程：统一 Package 的 DSH 开发依赖精确对齐 Bridge 固定版本；更新 `dsh:upgrade`、manifest/generation 检查、发布构建与测试门禁，使 Gateway 和 Wopal Agents 都随当前产品 DSH 版本验证。新增影响 Home 内容/布局的写入输入按照既有 Home generation 协议登记并进行实际变更判断；不得绕过唯一 Home 单向代际规则。产品自有插件及上游 DSH 兼容失败不能污染 Native 或 Tools；报告 Web/插件的真实可用状态。

从旧 `@wopal/dsh-presets` 迁移时，用户确认替换后，由 DSH Host 的现有受控供应链撤销旧 bundle 并启用新组合；同一 profile 不并存两个注册相同 ID 的 bundle。保留用户历史 Session、凭据、附件、第三方插件及有效显式用户选择；旧包内硬编码的压缩路由不迁为用户选择。无显式用户压缩配置时采用跟随对话模型。无法确定用户意图的旧覆盖保留备份并报告，不擅自猜测模型 ID。对已有旧 ID 会话冷恢复、迁移失败回退旧 bundle/配置、重启重复迁移和旧包不在场的新安装分别验证。旧 bundle 源码清理属于本体后续提案，既有官方桌面版的外部安装不在本提案中迁移。

交付验证后新增 `docs/DESIGN-dsh-plugins.md`，独立记录自有插件 Package、角色组成、配置界面与持久化、入口、供应链及失败边界；更新主 DESIGN Module Architecture 的 Source Carrier，DSH Integration 子设计保留宿主、闭包和 Profile 契约并链接插件模块。同步旧 Gateway 路径引用、必要的目录守则、升级 SOP 和受影响的已实施决策中的事实；设计改变按 Proposal supersession 处理。实施前不修改现状 DESIGN。

## Design Decisions

- 统一工程 Package 而非一个不可分的运行时插件：DSH 版本、依赖、构建和测试统一维护，模块仍各自挂载。客户端采用包级单入口，避免给每个功能额外创建顶级 Package。
- Native 与 DSH 的角色定位一致但实现各自维护：两种引擎的工具名称、权限和系统上下文不同，自动转换 Persona 或 Frontmatter 会引入不可靠的语义过滤和跨引擎依赖。
- 角色用官方 Preset 隔离能力、用官方 Slot 优先级收敛主会话入口；当前 DSH 没有内部角色可见性字段。代价是每次升级必须验证这三个选择 Slot 的行为兼容性；不将自有插件扩张为 DSH UI 分支。
- 模型偏好与角色声明分离：Wopal、Fae、Rook 及压缩模型均有独立的插件配置；Wopal 未配置时才继承 DSH 用户默认，不反向写入全局默认。以现有代际隔离规则保持运行中会话一致性，不宣称静态配置立即影响所有旧会话。

## Acceptance criteria

1. **工程与制品**：仓库只有一个自有 DSH 插件 workspace Package，Gateway 和 Wopal Agents 具备独立装配入口；版本升级脚本、closure/manifest/代际检查与发布门禁全部通过。真实 CLI Web 与 Desktop 制品无需工作区源码加载 Host/Client/资源；Tools 和 Native 不加载 Wopal Agents，Gateway 原路由回归通过。
2. **角色与协作**：真实 Wopal 会话委派 Fae、Rook，子级使用各自 Persona、可用技能、实际工具与路由；验证技能目录和按名加载的一致性、工具不越界、宿主审批仍执行、官方发现/通信/完成/恢复有效。普通 spawn/fork 行为和可选 Agent Team 不回归；不修改 Issue/Plan/Task 状态契约。
3. **入口**：真实 DSH Web 的新会话、可切换会话及默认 Preset 入口只展示本插件的 Wopal；其他 Preset 可用，内部 Fae/Rook 仍能正常委派、管理诊断与历史显示。错误状态、键盘导航、staged selection、锁定会话、Creator、Developer/Coding Tools gate 和相邻控件行为保持；禁用扩展后官方 Slot 恢复。至少覆盖对应 Slot 的自动化测试及真实 Web 验证。
4. **配置**：从插件详情页使用当前 Host 模型目录，分别保存 Wopal/Fae/Rook 模型、压缩跟随及指定；关闭/重启仍正确读取。验证 Wopal 指定模型只影响未显式选模型的新 Wopal 主会话，清除后跟随 DSH 默认，Standard 等其他 Preset 及官方全局默认保持不变；用户显式选择优先、空白会话切换 Preset 不串用自动默认、已有对话模型不被改写。验证模型目录空、失效 ID、半个路由、保存拒绝、组合诊断失败、重复保存、未保存草稿等，失败不写出部分生效的角色组合，不泄露凭据。
5. **压缩与生效**：隔离 Home 中通过真实 `/compact` 及自动压缩验证跟随与指定路线均生成可用摘要；证明不再引用旧硬编码 `wopal-ai`。运行中的旧代际不被中断；页面准确提示保存和当前会话生效状态；新会话及卸载内存 Agent 后重新打开的原会话使用保存后的角色组合，历史记录不变。验证刷新网页不被误报为生效、正常重启后原会话恢复及失效模型错误无无声回退。
6. **迁移**：隔离真实 Home 验证干净安装、旧 bundle 替换、旧历史三角色恢复、用户显式有效配置、旧硬编码清除、失败回退与重复执行，不重复注册，不丢会话、凭据、附件及第三方插件；旧源包不被未经授权删除。按现有升级 SOP 验证 Home 代际和跨进程保护。
7. **文档与兼容性**：同步经验证的主/子 DESIGN、升级门禁及事实链接，项目文档/Proposal 检查通过；以锁定 DSH 版本的真实制品和 Web 实际交互为准，不将源码检查或纯 Slot 探针等同于完整功能验收。

## References

- [DSH Agent Preset Registry](../../../../../../labs/ref-repos/deepseek-harness/packages/preset/agent-preset-registry/README.zh.md)：声明、角色作用域、组合代际及恢复；按 `dsh-v0.3.0-rc.1` tag 核对。
- [DSH Subagent tool](../../../../../../labs/ref-repos/deepseek-harness/packages/subagent/tool-subagent/README.zh.md)：具名委派、独立 Preset 与 AgentOptions。
- [DSH UI Slots](../../../../../../labs/ref-repos/deepseek-harness/packages/client/ui-slots/README.zh.md)、[Agent Preset UI](../../../../../../labs/ref-repos/deepseek-harness/packages/client/ui-agent-preset/README.zh.md)：选择入口与 Slot 优先级兼容性依据。
- [DSH Client Modules](../../../../../../labs/ref-repos/deepseek-harness/packages/client/modules/README.zh.md)、[Plugin Manager UI](../../../../../../labs/ref-repos/deepseek-harness/packages/client/ui-plugin-manager/README.zh.md)：包级 Client 构建与配置 Slot。
- [DSH Config Editor](../../../../../../labs/ref-repos/deepseek-harness/packages/boot/config-editor/README.zh.md)、[Agent Default Model](../../../../../../labs/ref-repos/deepseek-harness/packages/core/agent-default-model/README.zh.md)、[Compaction Basic](../../../../../../labs/ref-repos/deepseek-harness/packages/compaction/compaction-basic/README.zh.md)：配置保存、主模型与压缩行为。
