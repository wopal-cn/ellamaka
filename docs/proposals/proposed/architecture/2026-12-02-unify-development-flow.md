# WopalSpace 统一开发流程与公共 SDK

Status: proposed

- **Class**: architecture
- **Created**: 2026-12-02

## Problem

普通项目已有 Direct 实施能力，本体进化却仍依赖专有 Proposal 的路径、模板、Stage、Task、工作树及 Git 元数据。CLI 的提案受理、状态推进、工作分支发现、候选身份识别和归档均依赖旧格式；仅换模板无法完成一次真实进化。旧 Plan 状态机与 Python 脚本也各自管理工作区、审批、Task 进度及交付。共享 Space 基础业务已迁入 Ellamaka，Evolution 却明确是 CLI-owned 例外。本次统一迁入 private WopalSpace service，一次建设本体与普通项目共用能力并发布 SDK，CLI 后续只做适配；本体 Direct 是优先验证的真实场景，不另建临时机制。

## Design Basis

- [开发工作流总提案](../../../../../../docs/products/wopal-space/proposals/proposed/architecture/2026-11-20-development-governance.md) 规定跨项目目标、统一 Proposal、Flow Node 语义、四状态、授权及验收。
- [WopalSpace Application Domain](../../../DESIGN-wopalspace.md)、[Ellamaka SDK](../../../DESIGN-ellamaka-sdk.md)、[Distribution](../../../DESIGN-distribution.md)、[Ontology Sync](../../../DESIGN-wopalspace-ontology-sync.md) 是现行 service、统一 HttpApi/OpenAPI、local/HTTP transport、发布与 Git 安全边界。明确改变现行 Evolution 排除在 service 外的决定；Product 管理及未涉及的 Skill Lifecycle 不迁入。
- [CLI DESIGN](../../../../../../projects/wopal-cli/docs/DESIGN.md)、[CLI Evolution](../../../../../../projects/wopal-cli/docs/DESIGN-evolution.md)、[现行开发工作流](../../../../../../.wopal/docs/DESIGN-coding-workflow.md)、[Active Plan Graph](../../../../../../.wopal/skills/dev-flow/references/active-plan-graph.md) 提供原行为及迁移约束。旧 dev-flow 集成/清理测试 20 项通过仅证明旧行为；新 API、Graph、Git 恢复和 local/HTTP 路径需重新实证。本稿是已确认方向的初稿，不是批准实施规格。

## Proposal

### Ownership and scope

Ellamaka 内 private `@wopal/wopalspace` 是统一开发流程业务唯一 owner：Flow Graph、状态机、Proposal/Plan/Issue 的确定性管理和查询、普通项目及本体 Git 交付、稀疏安全提交、恢复逻辑均在该 service 实现。使用现有 Space 注册身份及宿主目录约束；Runtime 不反向依赖 WopalSpace。Public Platform HttpApi/OpenAPI 定义唯一 operation、输入输出、错误与作用域，生成并发布 `@wopal/ellamaka-sdk`。local Worker/RPC 与 HTTP 使用同源契约和实现，CLI 使用 SDK /local，不需要启动 HTTP Server；官方 Workbench 后续可经现有 SDK/App BFF 边界复用业务，不直接执行 CLI、不在 BFF 复制业务规则。SDK 不实现领域逻辑，private package 不独立发布；不新增 SDK、状态数据库、后台调度器、远程执行框架或 Workbench UI。

本提案只交付 Ellamaka 仓库（service、公共 API、SDK/Worker、发布和测试）。完整覆盖本体与普通项目 Direct、Plan/Task、Issue、Proposal 查询管理及必要 Git 事务。既有 CLI Evolution 与 Python dev-flow 是迁移输入而非第二长期 owner；可以复用经核验的底层操作，不整体翻译旧状态机。Agent 负责调查、设计、实施、评审协作与用户交互；service 负责确定性行为和门禁，不能代替用户决策。CLI 接入归[子提案 5](../../../../../../projects/wopal-cli/docs/proposals/proposed/architecture/2026-12-02-integrate-development-flow-sdk.md)，本体 Proposal/技能切换归[子提案 6](../../../../../../.wopal/docs/evolutions/enhance-proposal-flow.md)，普通项目技能及旧 Python 退出归[子提案 7](../../../../../../.wopal/docs/evolutions/refactor-dev-flow.md)。

### Flow Graph

目标路径为每空间的 `.wopal-space/flow-graph.json`，由原 `.wopal-space/plans/active-graph.json` 演进，保存本地持久化活动状态，不以每次状态变更提交 Git。旧文件是空间仓库跟踪文件，迁移须核对实际存量及调用者、明确处置旧文件和新文件的版本控制策略；不直接覆盖。切换不得产生两个同时可写的 Graph 权威。

Flow Node 表示一次独立验收和正式交付，不等于 Proposal 或 Plan。统一模型可关联获批 Proposal 或既定设计内明确授权的 Issue/工作请求；一个 Proposal 可有多个独立节点，同一次交付可关联多个 Plan。本期 service/SDK 完整覆盖普通项目与本体 Direct、Plan 关联和 Task 进度；既定设计内本体即时维护保留安全路径。Direct 不强制 Plan/Task、不编造进度。

节点保存稳定身份、标题、授权来源与批准版本、目标仓库和集成分支、实施工作区和 Git 基线、实际候选与正式交付身份、必要的评审/验证/集成授权证据及未完成操作的恢复信息；不复制 Proposal 正文或实施日志。数据结构保留 nodes、edges、groups：边只表达跨节点真实前置正式交付，禁止无效端点、自边、重复边和环；不得向已开始节点增加未满足前置。group 仅组织共同目标，不拥有状态或隐含依赖。本期覆盖实际 Plan 关联、任务进度、依赖及组管理所需接口；精确接口待讨论，不虚构复杂编排场景。

### State and operation surface

唯一实施状态为 `pending → implementing → validating → done`。pending 表示已明确授权但未开始；implementing 包含实施和自动化验证；validating 包含独立实施评审、用户验证及正式交付准备；done 要求用户验收、真实正式交付及必要文档收尾均完成。返工由 validating 返回 implementing；候选或授权改变使相关证据失效。评审、用户验证、集成授权和实际 Git 结果是不同事实，不是额外状态。

| 目标 CLI 命令（对应 service operation，具体 API 路径待定） | 职责 |
|---|---|
| create | 依据明确授权建立 pending 节点，不重复批准设计 |
| start | 准备工作区，开始实施；验证失败时复用此命令返工，保留现场并使失效证据不可用于交付 |
| validate | 进入评审与验证阶段，记录候选绑定的必要评审及用户验证结果；处理用户授权的验证视图进入/恢复及先集成后验证 |
| finish | 核对评审、用户验收、集成授权和实际候选，执行正式集成/封存、必要文档收尾的校验与安全清理；成功记录 done，满足退出条件时清理活动节点 |
| status | 只读查询节点、状态、Git 现场、阻塞原因及可执行下一步 |

不额外设置 submit/review/verify/rework/close/recover 生命周期命令；异常通过原命令安全重试和 status 诊断。validate 不是独立评审的替代品，用户验收与集成授权也不可由 Agent 推断。validate 内部仍保持独立评审通过后方可进行用户验证；用户选择先集成后验证时，显式集成授权可先于验证结果，未验收候选不得标为 done。finish 不擅自批准、生成设计正文或清除未完成状态。保留 human/machine 输出、非交互确认和稳定错误码约束。

### New ontology Proposal and authorization

普通项目沿用现行统一格式；新版路径为本体仓库 `docs/proposals/{lifecycle}/{class}/yyyy-mm-dd-<slug>.md`，遵循最新 dev-proposal 模板、类别、Status 及批准字段。明确获批且选择 direct 或 plan 的 Proposal 按所选方式进入对应路径；未批准、历史、拒绝、已实施或仅格式通过的记录不能建立执行授权。用户批准的 Proposal 单独提交到注册空间分支，作为创建工作区前的授权基线。service 校验必要的路径、格式、批准字段、来源版本与范围，用户授权由主控如实记录，不由格式检查生成。

取消新机制对旧 Stage、Task、Mode、Branch、Base Commit、Final Commit 字段和 docs/evolutions 路径的依赖；必要的实施信息归 Graph。Proposal 只保存设计及批准信息，可按实际装配设计保留 Assembly Intent。实施范围变化须由用户明确授权并更新 Proposal；service 校验版本一致性。完整验收后的 Proposal 迁入 implemented，保留文件名、更新 Decision/Consequences 与现状 DESIGN/GLOSSARY、修复入链，由文档技能/主控负责内容；service 负责验证正式候选与交付边界。部分交付不提前迁移。冻结历史不批量转换。

### Ontology operations

默认隔离工作树；用户明确选择可采用现有 quick 方式（Direct 是不拆 Plan，不等于 quick）。复用现有空间分支身份、稀疏隔离、精确冲突预检、装配选择、验证视图、候选 slot 和封存操作。本体专有技术由 DF 内部调用：start 准备工作区；validate 管理验证视图切换和经授权的先集成后验证；finish 正常集成及正式封存，不再要求 Agent 另行调用 evo accept/advance/switch/integrate/archive。

稀疏安全提交的独立入口为 `wopal space ontology commit`，既服务既定设计内即时维护，也服务实施中的本体工作区；明确解析真实目标，保留按名暂存、新资产物化、装配引用校验及未跟踪保护。与中央仓库 `wopal ontology` 区分；space sync、ontology sync 和上游贡献保持独立用户授权。旧 evo 命令族仅在迁移窗口保留，最终移除，不形成第二套长期流程。

候选 slot 保留原本体专用语义：只有注册空间分支顶部、固定 parent、未被其他 ref 包含且机械身份匹配的候选可以刷新或封存；不将此语义泛化为普通项目改写历史。旧实现依靠提案 Branch/Base Commit 和 Evolution-Proposal/Evolution-Working-Commit trailer；新机制改为 Graph 节点及实际 Git 候选的稳定身份，沿用 Git 可验证的 provenance，不要求在设计文档中写入实施字段。保留空间根仓库装配选择与本体仓库部分失败的分别核验和恢复。正式收尾不得改变用户实际接受的行为；影响验收对象的候选变化须重新核验，不以文档迁移掩盖变更。

### Consistency and migration

Graph 更新须原子并保护并发写入，真正冲突的仓库操作互斥。副作用前记录可恢复意图，副作用后核对实际 Git/文件状态；失败保留现场，不假装回滚已发生的副作用。重试不重复提交、集成或误用其他候选。清理前核验内容已正式交付、工作区无未保护变更，异常收尾可重试；done 节点在必要依赖和来源追溯已满足后退出，不建立历史 Graph 台账。具体恢复身份、原子写入/跨 Worker 与 Server 进程互斥、证据结构须通过隔离真实 Git 探针定案。HTTP/本机必须执行相同的安全约束，路径 confinement、注册仓库身份和宿主授权不能由调用者任意参数绕过。

Ellamaka 本提案由现有合法开发流程完成，先发布真实可消费的 SDK，不在当前真实空间启用新状态机。新旧流程不能控制同一工作。CLI 接入及本体技能依次切换前，核对旧 Graph、真实活跃 Plan、本体工作树/refs 和旧生命周期，优先完成存量旧工作；不能安全切换时拒绝或由用户明确授权转换，历史原样保留。切换窗口不得新增与新 Graph 并行的旧 Plan/旧进化权威；普通项目原 Direct 在技能接入前仍可用。其他空间有存量时不强制破坏性升级。旧 EVO CLI 代码的最终删除归 CLI 项目，在最后消费者退出后才能执行；子提案 5 必须明确兼容期与最终清理的独立交付边界，不以尚未发生的下游切换作为已完成事实。旧 Python 生命周期由子提案 7 退出。

### Ordinary project delivery and Plan consumption

普通项目 Direct 和 Plan 使用同一 Flow Graph、四状态及核心操作；授权来源为获批 Proposal 或既定设计内明确授权 Issue/工作请求，Plan 模式只在用户明确选择时使用，不二次批准设计。保留默认隔离、明确授权主分支直改、既有工作树、squash/保留历史、PR、精确候选及安全清理。普通项目的 Git 路径与本体专有候选 slot 分开，不改写已发布普通项目历史。多个 Plan 可归属一个独立验收/集成节点，Task 定义及写集归 Plan，稳定 Task 进度归 Graph；共享交付一次评审/验收/集成，跨节点依赖仅真实正式交付，group 仅组织。拒绝失效引用、非法边、重复进度及未满足前置启动，避免共享交付死锁。Issue 关联及关闭基于真实持久交付，保留现有 Issue 同步与失败语义，不由失败的状态写入触发关闭。

### Query and management

Issue、Plan、Proposal 可独立于实施存在，提供并列的确定性 service 查询与必要管理操作，不将未授权对象强塞入 Flow Graph。目标 CLI 为 `wopal space issue list/view`、`wopal space plan list/view`、`wopal space proposal list/view`、`wopal space df status`、`wopal space ontology commit`。Issue 以正确的空间 GitHub 仓库为权威，保留自动定位、项目标签、列表过滤、详情、创建/编辑/合并/关闭/删除等现有管理语义；Plan 以空间 Plan 文档为权威，支持定位、列表、详情、必要创建/编辑/结构校验及关联查询，实施进度从 Graph 关联；Proposal 以项目/本体真实版本化文档为权威，支持列表、详情及必要确定性路径、格式和授权校验，设计内容与批准仍由 Agent/用户拥有。查询可关联展示，不复制状态；只读 operation 不隐式修复、不改 refs、不激活 Runtime、不执行本地 Git fetch；Issue 的远端读取按既有授权和真实网络错误处理。查询范围、过滤参数、归档/历史展示、合并列表、管理操作的准确范围及 API 契约在讨论中锁定。遵守既有列表 `{items,total}`、稳定错误、路径及权限合同。

### Remaining design questions

上述 owner、SDK 架构、目标、命名、四状态、五个核心命令、并列查询管理命令集及实施顺序已确认。尚需在批准前讨论并以真实证据锁定：领域边界、公开 operation 与 schema、HTTP/local 安全和并发、节点身份/字段及授权版本的精确绑定、命令参数/确认/失败输出、validate 内的候选和证据契约、finish 文档收尾与封存顺序、Graph 锁与原子写入、Git 成功而状态写入失败时的识别和重试、旧 Graph 安全切换与节点退出条件。不得把这些重要选择交给实施者猜测；完成技术验证和规格补齐后再独立评审、请求正式批准。

## Acceptance criteria

1. 通过真实 SDK，从统一格式且获批的本体 Proposal 完成 create/start/validate/finish/status 的完整 Direct 闭环，不创建 Plan/Task、不写实施状态入 Proposal；覆盖隔离及明确授权的 quick，拒绝无批准、历史、无效来源或越权状态转换。
2. 四状态、评审与验证事实、候选绑定、用户验证与集成授权、正式交付结果各自可核对；返工复用 start；无独立 review/verify/rework 等冗余生命周期 operation，未完成收尾不得标为已交付。
3. 真实 Git/稀疏 fixture 验证本体验证切换及恢复、先集成后验证、候选刷新和封存、分支身份和固定 parent、其他 ref 保护、精确未跟踪/未提交保护及新资产装配；同步和上游贡献不自动执行。
4. 通过对应 ontology commit SDK operation 验证即时及实施中稀疏安全提交，范围明确、装配规则保持、错误目标和冲突无破坏；中央本体与空间工作树命令归属明确。
5. 真实 fixture 验证并发 Graph 更新、工作树准备失败、Git 成功后 Graph 写入失败、候选版本变化、目标分支推进和两仓库部分失败：安全恢复或明确拒绝，不重复集成、不误用证据、不清理他人工作。
6. 验证新版 Proposal 批准基线、完整验收后迁入 implemented、文档和链接收尾、冻结历史保持及部分交付不迁移；实际批准不由格式通过推断。
7. 验证旧 Graph 空状态切换及有活跃工作的拒绝/安全迁移，旧合法工作可完成，无同时写入的双重权威；状态退出和安全清理可验证；普通项目 Direct、Plan/Task、共享交付、PR、依赖与进度均使用同一机制。
8. Issue/Plan/Proposal 真实列表与详情、必要管理、正确仓库和路径、只读无副作用、权限/错误及状态关联验证通过；未批准对象可查询但不能启动实施。
9. Ellamaka 真实 service、HttpApi/OpenAPI、生成客户端、local Worker 与 HTTP 同源契约及实际 SDK 发布产物可验证；使用真实隔离 Git/文件和必要远端 fixture 检查结果及失败保护，完成项目质量门禁；CLI 与本体源文件不在本提案修改，现状 DESIGN 随交付同步。
