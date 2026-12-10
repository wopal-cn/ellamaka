# WopalSpace 统一开发流程与公共 SDK

Status: approved

- **Class**: architecture
- **Created**: 2026-12-02
- **Approved**: 2026-12-10 — Sam
- **Authorized scope**: 在 Ellamaka 交付本提案规定的开发业务模块、公开接口和可发布 SDK；CLI、本体 Git 写操作及其他项目实施不在本提案范围内。
- **Delivery**: plan

## Problem

普通项目已有 Direct 实施能力，本体进化却仍依赖专有 Proposal 的路径、模板、Stage、Task、工作树及 Git 元数据。CLI 的提案受理、状态推进、工作分支发现和归档均依赖旧格式；仅换模板无法完成一次真实进化。旧 Plan 状态机与 Python 脚本也各自管理工作区、审批、Task 进度及交付。共享 Space 基础业务已迁入 Ellamaka，Evolution 却明确是 CLI-owned 例外。本次将工作流交还技能，只迁移交付记账 Graph 与统一只读查询；本体 Git 操作不进入 service，也不把旧工作流引擎或旧 Git 状态机翻译成 TypeScript。

## Design Basis

- [开发工作流总提案](../../../../../../docs/products/wopal-space/proposals/proposed/architecture/2026-11-20-development-governance.md) 规定跨项目目标、统一 Proposal、Flow Node 语义、四状态、授权及验收。
- [WopalSpace Application Domain](../../../DESIGN-wopalspace.md)、[Ellamaka SDK](../../../DESIGN-ellamaka-sdk.md)、[Distribution](../../../DESIGN-distribution.md)、[Ontology Sync](../../../DESIGN-wopalspace-ontology-sync.md) 是现行 service、统一 HttpApi/OpenAPI、local/HTTP transport、发布与 Git 安全边界。明确改变现行 Evolution 排除在 service 外的决定，并修订 `DESIGN-wopalspace.md` 中“列表结果统一为 `{ items, total }`”的通用约定（新增游标分页、聚合 `failures` 与 `graphStatus` 关联状态）；Product 管理及未涉及的 Skill Lifecycle 不迁入。本体 Git 写操作与稀疏安全仍由技能指导下的原生 Git 承担，不迁入 service。
- [CLI DESIGN](../../../../../../projects/wopal-cli/docs/DESIGN.md)、[CLI Evolution](../../../../../../projects/wopal-cli/docs/DESIGN-evolution.md)、[现行开发工作流](../../../../../../.wopal/docs/DESIGN-coding-workflow.md)、[Active Plan Graph](../../../../../../.wopal/skills/dev-flow/references/active-plan-graph.md) 提供原行为及迁移约束。旧 dev-flow 集成/清理测试 20 项通过仅证明旧行为；新 API、Graph 记账与 local/HTTP 路径需重新实证。

## Proposal

### Scope and ownership

本提案交付可独立使用的 WopalSpace 开发业务能力及公开 SDK，供主 Agent、CLI 和未来应用调用。调用方可以在新旧开发流程尚未切换时，通过隔离 Space 独立验证业务操作，不依赖后续技能或 CLI 已完成。

| 业务所有者 | 职责 | 明确不负责 |
|---|---|---|
| DF（新增） | Flow Graph 的交付节点、依赖、分组、状态里程碑与一致性 | 工作流执行、Task 进度、Git、评审、用户授权核验、文档维护 |
| Issue（新增） | 注册普通项目的 GitHub Issue 只读查询 | Issue 创建、修改、关闭、历史迁移 |
| Plan（新增） | 空间 Plan 文档及 Task 勾选进度的只读查询 | Task 定义修改、Plan 状态机、实施编排 |
| Proposal（新增） | 项目、本体、产品 Proposal 只读查询 | 提案审批、文档生命周期写入 |
| Space（既有） | 本空间注册、装配状态与本体能力选择的只读事实 | 本体 Git 写操作、普通项目 Git、流程状态与提案生命周期 |
| Ontology（既有） | 中央本体能力池及同步，保持既有贡献边界 | 空间开发流程与隔离交付编排 |

所有业务模块归现有 private `@wopal/wopalspace`；领域逻辑只存在于其 owning module。Issue、Plan、Proposal 不反向依赖 DF，关联展示由公开查询组合层完成。Agent 按 dev-flow 的 SOP 组织工作，df-proposal 管设计及文档生命周期，df-implement 管实施质量；原生 Git/gh、现有工作树工具和文档校验器继续承担普通操作。

### 本体 Git 操作不进入本提案

本体仓库的隔离工作树、提交、验证切换、集成与回退由主 Agent 在 `ontology-evolution` 技能指导下用原生 Git 完成，本提案不提供对应的写操作接口。理由是这些操作的结果依赖真实历史形状、稀疏范围与冲突内容：程序化封装无法穷举合法历史与异常分支，错误基线会在无冲突提示的情况下产出错误合并树，两仓库部分失败还会引入一套无法证明前提的恢复协议。把需要判断的合并留给 Agent 与用户拍板，把确定性的稀疏范围继承与身份校验留给技能脚本，比把整套 Git 状态机搬进 service 更简单也更可靠。

因此本提案明确不做：本体工作树创建/移除、本体提交、本体分支切换、本体集成、候选（candidate）与最终化两段式、Git 交付 trailer、跨仓库恢复（`resume`）协议，以及为这些写操作服务的跨进程文件锁。本体装配选择继续由现有 `wopal space capability add/remove` 承担，本提案不新增装配写入参数。同步与贡献前不再做候选标记检查，因为不再存在由 service 产出的候选提交。

本提案仍须保证本体与普通项目共用同一套交付记账：本体交付节点与普通项目节点使用相同的 `df.*` 操作与相同的状态转换，`ontology-evolution` 只在"用哪些 Git 手段达成这些状态"上与普通项目不同。

### Public SDK and callers

沿用注册 Space 与可信宿主上下文，Runtime 不反向依赖 WopalSpace。Public Platform HttpApi/OpenAPI 定义唯一 operation、schema、错误，发布唯一 `@wopal/ellamaka-sdk`。调用路径为：

```text
CLI / 本机自动化 → SDK /local → Worker → 共同 HttpApi handler ┐
应用 / HTTP SDK  → Public Platform HTTP → 同一 handler       ├→ @wopal/wopalspace owning service
未来官方 App     → App BFF（官方应用专用组合）                 ┘
```

local Worker/RPC 与 HTTP 同源，不启动 HTTP Server；不从 private package 直接向消费者暴露接口。HTTP 认证与可信本机调用沿用现有 SDK/Server 边界；服务仍须核验注册 Space、真实资源归属、路径边界与凭据保护。调用方明确释放 local Worker；只读操作不激活 Runtime。程序化能力发现与契约唯一归 Public Platform SDK，不为 CLI 另建 registry、schema 或版本化机器协议。

不新增 SDK、状态数据库、后台调度、远程执行框架或 UI。Product 安装/生命周期、未涉及的 Skill Lifecycle 与当前 Setup、Product Settings、Runtime 边界不变。

10 项新增 operation 沿用现有 Public Platform `/wopal-space/spaces/:name` 资源作用域。下表路径均相对该前缀：

| 领域 | HTTP method / path | OpenAPI identifier / generated SDK method |
|---|---|---|
| DF | POST /df/create | `wopalSpace.space.df.create` |
| DF | POST /df/update | `wopalSpace.space.df.update` |
| DF | POST /df/remove | `wopalSpace.space.df.remove` |
| DF | GET /df/status | `wopalSpace.space.df.status` |
| Issue | GET /issues | `wopalSpace.space.issue.list` |
| Issue | GET /issues/view | `wopalSpace.space.issue.view` |
| Plan | GET /plans | `wopalSpace.space.plan.list` |
| Plan | GET /plans/view | `wopalSpace.space.plan.view` |
| Proposal | GET /proposals | `wopalSpace.space.proposal.list` |
| Proposal | GET /proposals/view | `wopalSpace.space.proposal.view` |

GET 使用扁平 query（字符串及经 schema 解码的数值等），POST 使用 canonical Effect Schema payload；OpenAPI identifier 和生成 SDK 方法路径以上表为准。query 使用 planName/proposalName，不与 path 的 Space name 重名。现有 operation catalog、HttpApi handlers、OpenAPI 导出、generated client 同步注册；local Worker 复用同一 schema 与 handler 绑定，在 `wopalSpace.space` 暴露这些方法，路径沿用已允许的 spaces 前缀。OpenAPI 导出与代码生成在保持存量公开契约向后兼容（不触发非预期 MAJOR 变更）的前提下，为新增 10 项接口保留显式 `null` 类型（绕开历史 `stripOptionalNull` 全局剥离）、保留 GET 数值 query（`limit`、`offset`、`number`）的数值类型 schema，并使 POST 请求体维持单一顶层对象结构以支持 `paramsStructure: "flat"` 扁平参数映射。生成客户端须验证类型层与运行时参数映射层双文件一致；不另实现 local 业务逻辑。同步更新本项目内适用的领域划分及工程规则，GitHub `gh`/HTTP token 请求基础设施（含既有凭据解析）收口至包根共享模块，不以跨域 deep import 复用内部实现。

新增领域错误经现有 WopalSpaceErrors 映射，保留标准 code/message/suggestion 与脱敏规则，不要求为每个领域另建 HTTP 错误类型；同步在 `toApiError` 注册新领域错误类及错误码映射，并将未知兜底错误码 `WOPALSPACE_OPERATION_FAILED` 修正映射到 HTTP 500。`toApiError` 依赖错误码集合决定 HTTP 状态，因此每个新增稳定错误码都必须在 owning contract 中显式登记，不得落入默认分类。

DF 稳定错误码的 HTTP 映射为：`DF_CONFIRM_REQUIRED`、`DF_REFERENCE_INVALID` 为 400；`DF_GRAPH_INVALID`、`DF_NODE_CONFLICT`、`DF_TRANSITION_INVALID`、`DF_DEPENDENCY_UNSATISFIED`、`DF_WORKTREE_CONFLICT`、`DF_LOCK_BUSY` 为 409；`DF_NODE_NOT_FOUND` 为 404；`DF_REVISION_CONFLICT` 为 409；`DF_WRITE_FAILED` 为 500。`DF_LOCK_BUSY` 是 Graph 文件锁被占用，属于可重试冲突而非服务端故障，故为 409；`DF_WORKTREE_CONFLICT` 与 `DF_REFERENCE_INVALID` 分别对应工作区占用冲突与身份/路径无效。

三类只读查询的映射为：无效输入、确认缺失、非法 locator/身份、不支持的 Plan 格式为 400；资源不存在为 404；权限不足或路径越界为 403；身份歧义为 409；损坏状态/文档、读取写入或远端操作失败为 500（聚合查询仍使用约定的 failures，稳定领域 code 不丢失）。已有 operation 的错误与 preview/apply 契约保持不变；新增操作的错误分类在 owning contract 中与真实 HTTP/local 行为一致。

本提案只交付 Ellamaka 仓库。CLI 适配归[子提案 5](../../../../../../projects/wopal-cli/docs/proposals/proposed/architecture/2026-12-02-integrate-development-flow-sdk.md)，本体提案与技能过渡归[子提案 6](../../../../../../.wopal/docs/evolutions/enhance-proposal-flow.md)，统一 SOP 与普通项目切换归[子提案 7](../../../../../../.wopal/docs/evolutions/refactor-dev-flow.md)。不修改其他项目的源码、技能或现状 DESIGN。

## Flow Graph

### Domain model and state ownership

每空间唯一活动 Graph 存储为 `.wopal-space/flow-graph.json`，替代旧 `.wopal-space/plans/active-graph.json`。新文件是本地运行态，不纳入版本控制；锁和同目录原子替换临时文件使用 `flow-graph.json.*` 前缀。6 在首次启用前更新本体仓内的空间模板忽略规则，实际空间根 `.gitignore` 在切换前由主控核对更新，SDK 不自行修改 `.gitignore`。新 Graph 独立初始化，不读取或转换旧 Graph 数据；旧跟踪文件在手工转换和安全切换后退出。

Flow Node 代表一次独立验收和正式交付，不等于 Proposal、Plan 或 Task。一个 Proposal 可关联多个节点；同仓库共享工作区、验收及集成的多个 Plan 归一个节点。跨仓库独立交付分别建节点；不假设跨仓库 Git 原子性。Graph 不承担历史数据库、自动调度、自动执行或人工授权凭证存储。

```text
Proposal / Issue / request  ──来源定位──→ Flow Node（一次交付）
Plan（定义与勾选进度自持） ──关联（可多份）──┘
                                       ├──→ targetBranch / worktree
                                       └──→ 状态 / reviewCommit / 评审与验收 / delivery
Flow Node ──真实前置交付依赖──→ Flow Node
group ──纯展示目标分组──→ Flow Node（不产生依赖）
```

Proposal 的设计状态、Git 的实际提交与 Plan 文档的 Task 定义及勾选进度（`- [ ] Done` / `- [x] Done`）仍各自归属原权威来源；Graph 只记录交付节点级的轻量事实与里程碑状态。

Graph 文件为 `{schema:"wopal-flow-graph/v1",space,revision,nodes,edges,groups}`。revision 是整个快照的不透明字符串，每次成功改变数据产生新值，首次尚无文件时为 `null`；不为节点、边、组分别计数。节点 ID 由调用方生成稳定且不重用的 ID（UUID），一个 Proposal 可创建不同 ID 的多次交付。节点保存以下自解释字段，不复制正文、Task 进度或过程日志：

| 字段 | 含义与约束 |
|---|---|
| `id` | 调用方提供的 UUID；节点存在期间唯一，删除后调用方不得重用 |
| `title` | 可读交付目标；可更新 |
| `projectId` | 注册项目 ID（普通项目如 `projects/ellamaka`，本体保留 ID `.wopal`）；创建后不可改。DF 通过现有空间项目身份解析核验该 ID 指向唯一真实目录（realpath 归一），不执行 Git；两个不同 ID 解析到同一真实目录时视为同一身份并拒绝 `DF_REFERENCE_INVALID` |
| `workflowMode` | `"direct" \| "plan"`；表达实施模式，创建后不可改 |
| `source` | `{kind,locator}`；kind 为 `"proposal"`、`"issue"` 或 `"request"`，locator 遵守下节规范定位串（`proposal:<projectId>:<name>`、`issue:<host>/<owner>/<repo>#<number>` 或 `request:<opaque-ref>`）。kind 与 locator 一致，创建后不可改；本体仅 `"proposal"`，普通项目三类均可，`workflowMode="plan"` 仅 `"proposal"` 或 `"issue"`；产品 Proposal 不可作为项目实施来源。`kind="proposal"` 时 locator 内的 `<projectId>` 必须等于本节点 `projectId`，跨项目来源以 `DF_REFERENCE_INVALID` 拒绝（只做字符串身份校验，不访问 Git、不验证人工批准） |
| `planIds` | 关联的 Plan 文件稳定 basename 集合（不含 `.md`，同一项目）；同一 Plan 至多属于一个未完成节点。`workflowMode="direct"` 时恒为空数组 `[]`；`workflowMode="plan"` 进入 `implementing` 前至少包含 1 项 |
| `targetBranch` | string \| null；最终合并目标分支名（如 `"main"`、`"space/wopal-workspace"`）。`pending` 时可为 `null`，进入 `implementing` 前非空必填 |
| `worktree` | `{relativePath,branch,baseCommit} \| null`；`relativePath` 为规范 POSIX Space 相对路径，只允许两类实际工作目录：`.worktrees/<单层目录名>` 形式的隔离工作树，或本节点 `projectId` 对应的真实注册目录（本体为 `.wopal`，普通项目为该项目注册路径）。路径每一段只允许小写 ASCII `[a-z0-9._-]`，禁止绝对路径、空段、`.`/`..`、反斜杠、尾斜杠、大写字母；隔离工作树必须是 `.worktrees/` 下的单层目录，不得再向下嵌套。`branch` 为实际工作分支名，`baseCommit` 为 40 位完整 Git commit SHA。`pending` 时可为 `null`，进入 `implementing` 前完整必填。DF 对记录的路径做真实身份校验：realpath 归一后不得逃逸出 Space、不得经符号链接指向 Space 外；非隔离路径必须等于本节点 `projectId` 的真实注册目录（隔离路径不受此约束，但必须落在 `.worktrees/` 下）；两个未完成节点 realpath 归一后不得指向同一真实目录、不得互相包含，也不得占用同项目相同 `branch`；仅记录与校验身份，不创建、切换或认领 Git worktree。非隔离实施（直接在该项目注册目录实施）必须由用户明确授权，由技能把关，DF 只按上述规则校验路径，不推断授权 |
| `status` | `"pending" \| "implementing" \| "validating" \| "done"`；见状态转换合同 |
| `reviewCommit` | string \| null；40 位完整 Git commit SHA，锚定工作分支上提交给独立评审与用户验收的源提交；无代码变更时可为 `null`。DF 只校验 SHA 格式，不访问 Git、不核验该提交是否真实存在或属于哪个分支 |
| `reviewResult` | `{status:"passed"\|"failed",note?} \| null`；独立评审结论与可选简短备注或报告路径，未评审为 `null`；不把 Agent 自述当独立评审 |
| `userAcceptance` | `{status:"passed"\|"failed",note?} \| null`；用户验收结论与可选简短备注，未验收为 `null` |
| `delivery` | `{outcome:"merged"\|"pr"\|"no-change",landedCommit?,prUrl?,note?} \| null`；正式交付落地结果，进入 `done` 前为 `null`。`outcome="merged"` 必填 40 位 `landedCommit`；`outcome="pr"` 必填非空 `prUrl`（`landedCommit` 可选）；`outcome="no-change"` 时 `landedCommit` 为 `null` 或省略。DF 只校验字段形态，不访问 Git、不核验提交归属 |

除创建所需身份、`title`、`projectId`、`workflowMode`、`source`、`status` 及可选的 `targetBranch`/`planIds` 外，尚未产生的实施事实为 `null`（不预填）。用户在聊天中的审批、放行、改组及放弃授权由 `dev-flow` 技能与主控把关，不在 Graph 中虚构离线授权凭证字段。

### 范围与工作身份变化使既有结论失效

`reviewResult` 与 `userAcceptance` 是对"某一次具体交付范围"的结论。以下变更在 `validating` 阶段发生时，旧的评审与验收结论不再对应实际交付，必须在同一原子 patch 中一并清除为 `null`；保留任一旧结论即拒绝 `DF_TRANSITION_INVALID`（重新验证后由后续 patch 记录新结论）：

- `reviewCommit` 变化；
- `targetBranch` 变化；
- `planIds` 集合发生增删（仅顺序变化不失效）；
- `worktree.branch`、`worktree.baseCommit` 或 `worktree.relativePath` 变化。

退回 `implementing` 同样不得保留未清除的旧结论。`title` 变化不使结论失效。Plan 正文发生实质范围变化而 Graph 字段未变时，由技能 SOP 主动使旧结论失效，不在 Graph 中新增文档哈希或审批记录。`done` 后节点锁定，拒绝任何回退或修改。

### Dependencies and groups

`edges` 为 `{from,to,reason}`，只表示真实前置交付依赖（`reason` 非空）。`groups` 为 `{id,title,goal,members:[{nodeId,responsibility}]}`，作为纯归类展示容器，一节点至多属于一组，无嵌套、无隐含依赖。

禁止悬挂端点、自边、重复边、环。新增未满足的边只能指向 `pending` 节点；进入 `implementing` 前，所有入边前置节点均须 `done`。

`done` 节点不可回退，移除时原子删除已满足的入/出边与组成员，空组退出；交付证据保留在真实 Git/正式文档中，不另建历史边或 tombstone。

未完成节点可在主控取得用户放弃授权后移除（`reason:"abandoned"`），若仍有出边指向其他节点则拒绝（`DF_DEPENDENCY_UNSATISFIED`）；主控须先显式删除边或放弃下游，不能以删除未完成节点自动放行。放弃不设 `cancelled`、不伪造 `done`、不回滚提交、不删产物。

### Lifecycle and evidence

状态仅 `pending` → `implementing` → `validating` → `done`；`validating` 可退回 `implementing`。Graph 只记录流程事实，不自动触发任何下游行为。

| 变更 | 必要事实及条件 | 状态影响 |
|---|---|---|
| `create` → `pending` | 合法注册项目、`workflowMode`、`source`、`title` 及唯一 `id`（`direct` 模式 `planIds` 为空） | 创建待实施记录，不创建工作树 |
| `pending` → `implementing` | 入边前置节点均已 `done`；具备非空 `targetBranch` 与完整无冲突 `worktree`（隔离工作树或该节点 `projectId` 的真实注册目录）；`plan` 模式至少关联 1 项 `planIds` | 记录开始实施，不调用 Git |
| `implementing` → `validating` | 记录提测的 `reviewCommit`（40 位源分支 commit SHA，无代码变更时可为 `null`）；主控已完成必要自动化验证 | 等待独立评审和用户验收，不自动评审 |
| `validating` → `implementing` | 返工退回；结果快照中 `reviewResult` 与 `userAcceptance` 须清除为 `null` | 清除旧评审与旧验收结论，真实 Git 提交保留 |
| `validating` → `done` | `reviewResult.status==="passed"`、`userAcceptance.status==="passed"` 且存在合法 `delivery`（`plan` 模式要求 `planIds` 非空） | 记录正式完成，节点锁定、依赖满足；不自动清理 |
| `done` → `remove` | `reason:"completed"`；主控核实正式交付后显式移除 | 原子移除节点及已满足关联，不删 Git 或文档 |
| 未完成 → `remove` | `reason:"abandoned"`；无仍需满足的出边 | 保留工作成果，不伪造 `done` |

`projectId`、`workflowMode` 与 `source` 创建后不可改；工作中发现必须走新 Proposal 时停止受影响实施，先取得批准，由主控调整旧节点依赖并移除旧节点、创建新节点，保留现场和已发生交付证据。

默认验收后合并；经用户明确授权先合并后验收时，`reviewCommit` 仍锚定工作分支上的源提交，不记录合并产出的临时提交。合并冲突、基线判断与回退由主 Agent 按 `ontology-evolution` 或 `dev-flow` 的 Git 指导处理，DF 不参与。DF 只校验注册 Space/项目身份、规范 locator 与路径语法、路径真实身份（不逃逸、不嵌套、不与其他未完成节点指向同一真实目录）、SHA 格式（40 位 hex）、Graph 内部引用与上述状态转换条件；不访问 Git/GitHub、不解析 Plan/Proposal 正文、不签发用户批准。先合并后验收期间，普通同步授权不自动覆盖这些未验收内容，是否允许同步由用户明确决定。

### Operations and consistency

| 公共 operation（CLI 对应） | 请求及行为 | 成功响应 |
|---|---|---|
| `df.create` | `{id,projectId,title,workflowMode,source,targetBranch?,planIds?,expectedRevision,confirm}`；建立 `pending`。稳定 `id` 已存在且不可变创建身份（`id`、`projectId`、`workflowMode`、`source`）一致时返回当前完整快照与 `alreadyExists:true`，不再写入或覆盖既有字段（即使首次响应丢失后 `revision` 已变化）；身份冲突拒绝 `DF_NODE_CONFLICT`。ID 移除后不得重用 | `{graph, revision, nodeId, alreadyExists}`；`graph` 为完整快照，`nodeId` 为本次创建或已存在的节点 ID，`alreadyExists` 仅本操作出现且恒为 boolean |
| `df.update` | `{expectedRevision,changes,confirm}`；`changes` 为非空判别联合数组：`{op:"node.patch",id,patch}`（可改字段为 `title`、`targetBranch`、`worktree`、`planIds`、`status`、`reviewCommit`、`reviewResult`、`userAcceptance`、`delivery`；可选/可清空事实传 `null` 清除，省略不变，`planIds` 完整替换；同一节点一次事务只 patch 一次）、`{op:"edge.add",from,to,reason}`、`{op:"edge.remove",from,to}`、`{op:"group.set",group}`、`{op:"group.remove",id}`。全量校验结果快照与合法状态转换，一次原子写入；不接受任意 JSON path 或整文件替换 | `{graph, revision, changed}`；`changed` 为本次实际改变数据的 boolean，无变化时为 `false` 且 `revision` 不变 |
| `df.remove` | `{id,expectedRevision,reason:"completed"\|"abandoned",confirm}`；`completed` 仅允许 `done` 节点；`abandoned` 仅允许未完成节点且无出边；原子移除节点、关联边及分组成员，不删除文件/Git ref/Issue | `{graph, revision, removedNodeId}`；`removedNodeId` 为本次移除的节点 ID |
| `df.status` | 可选 `nodeId`/`projectId`/`status` 筛选；返回完整当前快照及匹配节点 ID、未满足前置 ID，不隐式修复或推进状态；未初始化返回 `revision:null` 的空快照 | `{graph, revision, matchedNodeIds, unsatisfiedNodeIds}`；`matchedNodeIds` 为按筛选命中的节点 ID 数组，`unsatisfiedNodeIds` 为命中节点中仍有未满足入边前置的节点 ID 数组；未初始化时 `graph` 为 `{schema,space,revision:null,nodes:[],edges:[],groups:[]}` 且两个数组均为空 |

四个操作的 `graph` 字段始终是同一份完整快照结构，CLI 与其他消费者直接透传，不另建 DTO。

### Write semantics and recovery

各写操作须 `confirm:true`（显式执行请求，不代替用户批准），`confirm` 缺失或为 `false` 时返回 `DF_CONFIRM_REQUIRED` 且零写入。

成功返回实际完整快照、`revision`、操作结果；无变化保持 `revision`。过期 `expectedRevision` 返回 `DF_REVISION_CONFLICT`，调用方重读确认结果后重试；更新响应丢失时根据现有快照核对，禁止盲重发。重复创建使用上述 ID 判定；重复 `remove` 缺失返回 `DF_NODE_NOT_FOUND`，不从缺失推断曾经完成。

其他稳定错误区分 `DF_CONFIRM_REQUIRED`、`DF_GRAPH_INVALID`（损坏/不支持格式或 Space 不匹配）、`DF_NODE_CONFLICT`、`DF_TRANSITION_INVALID`、`DF_DEPENDENCY_UNSATISFIED`、`DF_REFERENCE_INVALID`（非法 locator、跨项目 Proposal 来源、`projectId` 解析到非唯一真实目录、路径逃逸或与节点注册目录不一致）、`DF_WORKTREE_CONFLICT`（两个未完成节点 realpath 归一后指向同一真实目录、互相包含，或占用同项目同一 `branch`）、`DF_LOCK_BUSY`（Graph 文件锁被占用，可重试）、`DF_WRITE_FAILED`；合法状态无变更失败时不修改快照。

跨进程写入使用只服务 Graph 文件的排他锁，持锁重读并比较整体 `revision`，再校验、写同目录临时文件、原子替换完整快照。该锁只保护 `flow-graph.json` 的读写，不覆盖任何 Git 操作；本体与普通项目的 Git 写入不经过本锁。

读者只看到旧或新完整快照，失败不留部分写入；未知提交结果时重读，不假称回滚。锁残留不自动强占。

新文件不存在仅表示无可读取快照，已知旧 `revision` 的更新/移除不能把缺失当初始化；Agent 发现异常丢失须先核对真实工作，不盲目重建。

Graph 不执行 Git、评审、文档迁移、Issue 更新或清理；Git 成功而 Graph 写失败先核对实际结果再补记录，不重复集成。

典型调用序列（由主控执行，不是 SDK 内置工作流）：

| 场景 | 操作顺序 | 可观察结果 |
|---|---|---|
| 普通 Direct | `create` → 记录 `targetBranch`/`worktree` 与 `implementing` → 记录 `reviewCommit` 与 `validating` → 记录评审/验收/`delivery` 并 `done` → `remove` | 无 `planIds`；Git/文档由外部执行，Graph 只反映事实 |
| 普通或本体 Plan | `create` → 关联 `planIds` 与工作现场 → `implementing` → 实施并勾选 Plan Task → `validating` → `done` → `remove` | Task 勾选在 Plan 文件完成，多 Plan 共用一个交付节点 |
| 跨项目依赖 | 创建相关节点 → `edge.add` 建立依赖 → 上游 `done` → 下游 `implementing` | 上游未 `done` 时下游不能进入 `implementing`；删除上游不能误放行 |
| Git 成功、Graph 写失败 | 主控核对实际 commit/文档及最新 `revision` → 补写已发生事实 | 不重复 Git 集成，不丢失原有节点 |
| 并发或丢失响应 | `status` 重读 → 核对既有结果与 `revision` → 仅重试尚未完成的变更 | 不覆盖另一调用方的进度，不凭缺失推定成功 |

## Read-only domain queries

### Query scopes and identity

Issue、Plan、Proposal 不依赖已有 Flow Node。普通项目身份复用 `space.projects.list` 的项目 ID（含 projects/ 前缀，如 `projects/ellamaka`、`projects/group/repo`）；本体使用保留 ID `.wopal`，通过注册 Space 解析其 Ontology 与空间分支，不加入普通项目扫描。空间根产品提案仅供上层设计查阅，Proposal 查询使用保留作用域 `product`（不是实施项目 ID），只扫描 `docs/products/<product>/proposals/`。不把产品伞形 Proposal 当成项目 Proposal。

| operation（共同 Space 名称在 path 中） | 输入 | 返回与定位 |
|---|---|---|
| `issue.list` | `projectId?`、`repository?`、`state=open`（`closed`/`all` 可选）、`cursor?`、`limit=50`（1–100） | `{items,nextCursor,failures,graphStatus,graphError?}`；每项含仓库身份、关联 `projectIds`、`number`、`title`、`state`、`labels`、`updatedAt`、`url`、`activeDeliveries`；跨项目聚合去重 |
| `issue.view` | `projectId` 或 `repository`（二者均给须一致）、`number`（正整数） | 同一真实 Issue 上述字段及 `body`、`createdAt`、`closedAt?`、`activeDeliveries`、`graphStatus`、`graphError?` |
| `plan.list` | `projectId?`、`planName?`、`source?`、`offset=0`、`limit=50`（1–100） | `{items,total,offset,limit,hasMore,failures,graphStatus,graphError?}`；每项含 `planName`、`projectId`、`path`、`title`、`source`、`designSource?`、`taskSummary`（`{total,completed}`）、`activeDeliveries`；不返回旧 `Status` |
| `plan.view` | `projectId`、`planName`（稳定文件名，不含目录或 `.md`） | 同一 Plan 摘要及 `document`、`tasks`（`[{id,title,completed}]`）、`taskSummary`、`activeDeliveries`、`graphStatus`、`graphError?` |
| `proposal.list` | `projectId?`（普通项目、`.wopal` 或 `product`）、`productId?`、`class?`、`status?`、`lifecycle?`（`proposed`/`implemented`/`rejected`/`archived`）、`branch?`、`offset`、`limit`（同上） | `{items,total,offset,limit,hasMore,failures,graphStatus,graphError?}`；每项含 `proposalName`、`projectId?`、`productId?`、`path`、`title`、`class`、`status`、`lifecycle`、`delivery?`（来自 Proposal 头部 `Delivery`）、`sourceVersion`、`activeDeliveries`；普通项目/本体/产品默认分别扫描并聚合；`lifecycle` 由实际目录派生，区分 `archived` 与 `implemented` |
| `proposal.view` | `proposalName`（完整文件名 stem）、`projectId` 或 `productId`（二者组合见下）、`branch?` | 同一 Proposal 摘要、完整 `document`、`sourceVersion`、`activeDeliveries`、`graphStatus`、`graphError?`；未批准 Proposal 也可读 |

### Issue query

Issue 的 GET query `repository` 为规范字符串 `<host>/<owner>/<repo>`（如 `github.com/owner/repo`），number 由 query 数值 schema 解码为正整数；JSON 结果的 repository 为完整 `{host,owner,repo}`。只接受从当前 Space 普通项目真实 Git remote 解析出的 GitHub 仓库（当前仅 github.com；其他 host 明确拒绝，不新增企业版适配）；优先使用明确 repository，未提供时解析 origin（没有 origin 且只有一个可辨识 GitHub 仓库则使用该仓库），其他多个不同仓库且无明确身份时拒绝；明确 repository 必须匹配该项目实际 remote。

HTTPS/SSH 同仓库归一，多个项目共享同仓库只读一次，返回其项目关联；跨仓库同号绝不合并。

复用宿主 GitHub 登录及现有凭据解析，将目前分散的 `gh` CLI 与 HTTP token fallback 请求基础设施收口到包根共享模块（复用既有 `github-credentials.ts`）而非跨域 deep import；不返回凭据、不接收任意 token；查询不修改 remote、标签、Issue 或本地文件，不回退空间根 repo。本体不作为 Issue 目标。GitHub PR 不计入 Issue；旧空间 Issue 原身份与历史原样保留，需手工转换的任务由 Agent 处理。

### Plan and Proposal query

Plan 按注册普通项目集合和本体保留 ID 扫描对应 `.wopal-space/plans/<project>/` 的直接 `.md` 文件及直接子目录 `done/` 下的 `.md` 文件，不递归扫其他目录或 `backlogs/`。普通项目目录按项目 ID 去掉 `projects/` 前缀，本体使用 `.wopal`。Plan 复合身份由 `(projectId, planName)` 确定，`planName` 为文件 basename（不含 `.md`，移入 `done/` 时保留名称），与 `Flow Node` 的 `planIds` 对应。

新版 `wopal-plan/v1` 采用如下确定性 Markdown 语法（忽略围栏代码块 ```` ``` ```` / `~~~` 内的伪标记）：

- **标题**：首个一级标题 `# <title>` 作为 Plan `title`；缺失或为空返回 `PLAN_FORMAT_INVALID`。
- **头部元数据区**：紧随首个 `# <title>` 之后、第一个二级标题（`## `）之前，采用标准列表行 `- **<Key>**: <value>`。`Format`、`Project ID`、`Source`、`Design Source` 四个已知键各自最多出现一次，重复出现返回 `PLAN_FORMAT_INVALID`，解析器不得择一取值：
  - `- **Format**: wopal-plan/v1`：缺失 `Format` 行的历史旧版文件在 `plan.list` 中静默跳过、不计入 `failures` 且不迁移，在 `plan.view` 直接点查时明确拒绝 `PLAN_LEGACY_FORMAT_UNSUPPORTED`（400）；未知 `Format` 值返回 `PLAN_FORMAT_UNSUPPORTED`（400，`plan.list` 计入 `failures`）。
  - `- **Project ID**: <projectId>`（必填）：必须等于文件所在目录推导出的 `projectId`，不匹配返回 `PLAN_FORMAT_INVALID`。
  - `- **Source**: <locator>`（必填）：必须为合法的 `proposal:<projectId>:<name>` 或 `issue:<host>/<owner>/<repo>#<number>`（禁止 `proposal:product:...` 与 `request:...`），非法返回 `PLAN_FORMAT_INVALID`。`proposal:` 定位串中的 `<projectId>` 必须等于本文件 `Project ID`，跨项目来源返回 `PLAN_FORMAT_INVALID`；`projectId` 为 `.wopal` 时禁止 `issue:` 来源，违反返回 `PLAN_FORMAT_INVALID`。
  - `- **Design Source**: <ref>`（可选）：可省略或填写设计来源说明，不要求解析磁盘目标文件存在性。
- **Task 块与勾选进度**：匹配三级标题 `### Task <id>: <title>`，`<id>` 匹配 `/^[A-Za-z0-9][A-Za-z0-9_-]*$/`（大小写敏感，同一 Plan 内不得重复，重复返回 `PLAN_FORMAT_INVALID`）；允许 0 个 Task 的新版 Plan 正常返回；每个 Task 块内（至下一个同级或更高级标题前）精确匹配整行 `- [ ] Done` 或 `- [x] Done`（`x`/`X` 均视为已完成；缺省为 `completed:false`；同一 Task 块内出现多条 Done 标记返回 `PLAN_FORMAT_INVALID`）。解析输出 `tasks: [{id,title,completed}]` 及汇总 `taskSummary: {total,completed}`。

Proposal 扫描各仓库 `docs/proposals/<lifecycle>/<class>/` 当前格式，遵守 `dev-proposal`（待 6 更名 `df-proposal` 后沿用同一规格）文件名及 Status 合同；同一 ID 多份文件属于歧义，不任意择一。旧本体归档直接查阅原始文档。

Proposal 的 name 为完整 yyyy-mm-dd-<slug> 文件名 stem；规范定位串使用 `proposal:<projectId>:<name>`、`proposal:product:<productId>:<name>`、`issue:<host>/<owner>/<repo>#<number>`；产品定位仅用于查询，不作实施授权。普通 Direct 工作请求用 `request:<opaque-ref>`，不作为 Plan 来源。上述格式由 6、7 消费，不增加索引或状态字段。

Proposal 默认读取普通项目注册目录的当前工作树、本体注册空间分支（若实际检出验证分支，则以注册 ref 为准）；已物化且检出注册分支时可读取未提交草稿。

branch 只允许该项目实际存在且属于 Space 的隔离 worktree 分支；有实际 worktree 则读取其当前文件，未挂载但归属已核实的本体隔离分支及本体注册分支使用 Git tree/blob 读取，不改变稀疏范围；仅对 Git index 标明未物化的跟踪文件从选定 ref 读取；实际已删除或故意移走的工作树文件不从旧 HEAD 恢复。

sourceVersion 为 `{kind:"commit",ref,sha}`（已提交内容）或 `{kind:"content",sha256}`（工作树内容），不把未提交字节误报为 HEAD 版本。产品作用域读取空间根工作树，不接受 branch。仅给 productId 隐含 projectId=product；projectId=product 的 list 可省略 productId 聚合全部产品，view 必须给 productId；普通项目或 .wopal 与 productId 互斥，view 必须明确单一作用域。branch 仅在显式单一普通项目或 .wopal 作用域合法；lifecycle 按目录筛选，与 status 同给时取交集（lifecycle=implemented 不含 archived）。Plan 从根空间文档读取，不随 Proposal branch 切换。所有路径、worktree、Git ref 先经注册身份与真实路径校验；不跟随逃逸符号链接、不 fetch、不 checkout、不激活 Runtime。

### Pagination, errors and Graph association

Plan/Proposal 列表使用 `{items,total,offset,limit,hasMore,failures,graphStatus,graphError?}`，`total` 统计成功读取范围内匹配条目，先解析稳定身份并排序再分页；同一权威实体的重复发现只计一次，多个不同文件占用同一 `(projectId, planName)` 或 Proposal ID 则作为歧义报告（`list` 排除该身份并列入 `failures`，`view` 报错），不以去重任选一份。

Issue 使用 `{items,nextCursor,failures,graphStatus,graphError?}`，`nextCursor` 为 `null` 表示遍历结束；按稳定仓库身份依次分页读取真实 Issue（排除 PR），复用共享 GitHub 凭据与请求基础设施，限定每次请求返回条目及远端请求批量，不为精确 `total` 拉取整个历史；不承诺跨请求远端快照稳定，`cursor` 不匹配当前作用域或筛选时拒绝。`cursor` 为无持久服务状态的分页定位信息，绑定规范化仓库范围与筛选，继续时从上次已处理位置开始；即使本页没有匹配 Issue（例如仅 PR 或已达远端请求上限），未遍历完仍返回 `nextCursor`，而不是误报结束。

空间聚合 `failures[]` 条目统一为 `{scope:"project"|"product"|"repository"|"document",target,error:{code,message,suggestion?}}`，每个已访问失败仓库/项目或不可解析新版文档返回明确身份和稳定 error，不把失败伪装为空；未访问范围不声称已查询。单范围整体不可读或 `view` 缺失/歧义返回错误。三类只读查询的稳定错误码均经 `WopalSpaceErrors` 映射：

| 领域 | 400 | 403 | 404 | 409 | 500 |
|---|---|---|---|---|---|
| Issue | `ISSUE_SCOPE_INVALID` | `ISSUE_AUTH_REQUIRED` | `ISSUE_REPO_NOT_FOUND`、`ISSUE_NOT_FOUND` | `ISSUE_REPO_AMBIGUOUS` | `ISSUE_REMOTE_FAILED` |
| Plan | `PLAN_SCOPE_INVALID`、`PLAN_LEGACY_FORMAT_UNSUPPORTED`、`PLAN_FORMAT_UNSUPPORTED` | `PLAN_PATH_ESCAPE` | `PLAN_NOT_FOUND` | `PLAN_AMBIGUOUS` | `PLAN_FORMAT_INVALID` |
| Proposal | `PROPOSAL_SCOPE_INVALID` | `PROPOSAL_PATH_ESCAPE` | `PROPOSAL_NOT_FOUND` | `PROPOSAL_AMBIGUOUS` | `PROPOSAL_FORMAT_INVALID` |

全部 6 个只读查询（`issue`/`plan`/`proposal` 的 `list` 与 `view`）均由公开查询组合层读取一次本地 Graph 快照并关联活跃交付（不让 Issue/Plan/Proposal 模块反向依赖 DF）。每条返回记录附带 `activeDeliveries: [{id,title,status,workflowMode,targetBranch}]`，只包含 `status` 不为 `done` 的节点；`done` 节点已不属于活跃交付，仍可通过 `df.status` 查看。每个查询响应顶层统一返回 `graphStatus: "ok" | "missing" | "corrupted"`，仅当 `graphStatus==="corrupted"` 时附带 `graphError: {code,message,suggestion?}`。Graph 缺失时 `graphStatus="missing"`、`activeDeliveries=[]`；Graph 损坏时文档/Issue 本体照常返回，`graphStatus="corrupted"`、`activeDeliveries=[]` 并通过 `graphError` 明确报告关联失败（保留 `DF_GRAPH_INVALID` 语义）。三类查询只读，不增加 CRUD 或历史兼容；查询按规范 `source.locator`（Issue/Proposal）或 `(projectId, planName)`（Plan）与节点匹配，不能用标题或数字碰撞匹配。Product 作用域 Proposal 仅作查询，`activeDeliveries` 恒为空；一个 Proposal 的多个交付节点分别列出；没有关联表示当前无活跃 Graph 节点，不等于未实施或未完成。

## Ontology boundaries

本体是特殊项目：不使用 Issue；bug fix 与能力进化通过统一 Proposal。Fork 和 Clone 都允许在注册空间分支提交并独立同步至本地 Ontology main。Clone 不向 origin 自动 push、不允许上游贡献；Fork 保持现有经授权的同步及贡献 PR。不得隐式转换拓扑或修改 remote。既有 space sync、ontology sync、贡献协议与 `wopal space capability add/remove` 不进入 DF，也不随正式交付自动触发。

本体仓库的 Git 写操作不在本提案范围，由主 Agent 按 `ontology-evolution` 技能指导用原生 Git 完成；本提案只保证本体交付节点与普通项目节点使用同一套 `df.*` 操作与相同的状态转换条件。技能指导与"只建本体隔离工作树"脚本的设计归子提案 6。

### Graph 对本体的只读身份要求

DF 解析 `.wopal` 保留 ID 时通过注册 Space 定位其 Ontology 与注册空间分支，不加入普通项目扫描、不执行 Git、不读取稀疏范围、不创建或切换工作树。`worktree.relativePath` 对本体节点适用与普通项目相同的工作区契约：隔离实施为 `.worktrees/<单层目录名>`，经用户明确授权的非隔离实施为 `.wopal`（本体的真实注册目录）；每段为小写 `[a-z0-9._-]`，DF 只校验路径语法、真实身份与占用互斥，本体隔离工作树的实际创建与稀疏范围继承由技能脚本保证。

## Delivery boundary and technical basis

4 以现行合法流程独立发布 SDK，不在当前空间切换 Graph；5 提供新 CLI 并移除旧 EVO 生命周期命令及独立 CLI Capability Protocol；6 在本体侧建立 Proposal 统一格式、本体 Git 操作指导与只建隔离工作树的脚本，并接入公共交付 SOP；7 使用新 CLI 补齐普通项目及 Plan 路径。4 与 5 的交付不依赖 6、7 已完成。

新 API 只接受新契约，不读取旧 Graph、不提供迁移/导入、历史格式解析或旧生命周期接口。`df.status` 在新 Graph 尚未创建时只返回空快照，不写文件；首次合法 `df.create` 创建新 Graph。损坏或不支持的现有新文件明确拒绝，保留原字节，不自动重建。

启用、停用旧消费者及手工转换由 Agent 按下游交付 SOP 负责，不另建迁移状态机。存量由 Agent 在新机制可用后按真实授权、Task、工作树/版本及有效证据手工登记；旧文件与工作成果原样保留直至安全转换。

本提案只实现 Graph 记账与只读查询，不实现任何本体 Git 写操作，因此不迁移 CLI 的 `space-proposal.ts`、`space-evolution.ts`、`space-evo-archive.ts`、`space-evo-working.ts`、`space-evo-switch.ts` 与 `space-meta.ts` 的 Git/稀疏/候选/恢复逻辑，也不升级 `setup/lock.ts` 为跨进程异步锁。仍需复用的现有底座是 `space/projects.ts` 的项目身份解析、`github-credentials.ts` 的凭据解析与公开 local Worker 绑定；文件锁只服务 Graph 文件本身。装配选择继续由现有 `wopal space capability add/remove` 承担，本提案不新增装配写入参数、不修改 `space/snapshot.ts` 的装配状态事务。

现有 EVO 的 Git 安全语义由 6 的技能指导与脚本承接，不在本提案的代码交付范围内；本提案需验证的是 Graph 记账与只读查询在本体和普通项目上行为一致。

## Design Decisions

下列记录保留已经确定的高影响选择及理由；具体行为以各领域契约为准，不另建 ADR 或决策台账。

- **业务能力归 Ellamaka，CLI 只是 SDK 消费者。** 不把独立 CLI Capability Protocol 演进成第二套服务 API；否则每个调用入口都需同步业务定义、错误及版本。公开 HttpApi/OpenAPI 与 SDK 统一，HTTP 与 local 共享业务实现，CLI 和未来应用可以独立迭代。
- **Agent 和技能拥有流程，DF 只拥有交付节点级 Graph。** 不移植旧 Python/EVO 状态机，不建设工作流引擎，不要求在离线 JSON 中伪造人工授权凭证。Graph 的四状态、依赖、工作区互斥和变更失效校验是客观事实保护，流程授权与人工拍板由技能和主控承担。
- **以一次独立交付为节点，而不是以 Proposal、Plan 或 Task 为节点。** 设计可分次交付，多个 Plan 也可能共享同一 Git/验收边界；如果按 Plan 建交付节点，会重复验收或造成共享交付依赖死锁。Direct 同样可以记录交付，无须虚构 Plan。
- **Task 勾选进度留在 Plan 文档本身，不抄录进 Flow Graph。** Plan 已剥离审批与 Git 交付状态，Task 定义与 `- [x] Done` 勾选均留在单份 Plan Markdown 中作为唯一真相源，避免双写同步错位，查询由组合层统计呈现。
- **活动 Graph 使用单文件、整体 revision 和原子变更。** 节点、依赖及组的有效性必须共同判断；独立记录 revision 或逐字段写入会留下中间不一致。当前仅需要空间本地活动记录，以只服务 Graph 文件的排他锁解决竞争足够，不建设数据库或分布式协调。
- **统一查询而不复制领域写操作。** GitHub 已拥有 Issue；文档已拥有 Plan、Proposal 和 Task 定义；Git 已拥有提交历史。新的查询及 Graph 关联解决可见性问题，不引入重复 CRUD、索引权威或历史数据库。普通项目 Git 沿用原生工具。
- **本体 Git 操作不进 service，交给技能指导下的原生 Git。** 稀疏范围继承、合并基线、冲突与回退都依赖真实历史形状，程序化封装无法穷举合法分支：错误的合并基线会在没有冲突提示的情况下产出错误合并树，候选两段式会引入无退出口的中间状态，两仓库部分失败还需要一套前提无法保证的恢复协议。把这些交给 Agent 与用户拍板，只把确定性的稀疏范围继承与身份自检留给技能脚本，比在 service 内重写整套 Git 状态机更简单也更可靠。
- **装配选择沿用现有 `wopal space capability add/remove`。** 该命令已承担 `include` / `exclude` / type-default 装配变更并走共享服务，本提案不新增装配写入参数，也不修改 `space/snapshot.ts` 的状态事务。
- **工作区占用互斥由路径语法与真实身份校验共同保证。** `worktree.relativePath` 只允许 `.worktrees/<单层目录名>` 或该节点 `projectId` 的真实注册目录，每段为小写 `[a-z0-9._-]`，大小写折叠的别名与父子嵌套在语法上不可能出现；DF 再用 realpath 归一校验路径不逃逸、不指向同一真实目录、不与其他未完成节点互相包含，`projectId` 通过现有项目身份解析归一到真实目录。DF 只做身份校验，不创建、切换或认领 Git worktree，不承担工作树管理职责。
- **不提供旧格式、状态或命令兼容层。** 新 Graph 独立初始化；历史和真实工作保全，仍需继续的任务由 Agent 手工核对并登记。这样避免维护双权威、迁移状态机和旧格式识别器；代价是启用前须进行一次明确的人工切换及现场核对。

## Acceptance criteria

1. 经真实 SDK 四个 DF 操作完成本体 Proposal 与普通项目 Direct/Plan 节点的记录闭环；模块无评审、Git、文档、Issue 写入或清理副作用，Direct 无虚构 `planIds`；状态、`planIds`、依赖边、分组及 `source` 一致，过期 `expectedRevision`、非法状态转换和依赖拒绝不改 Graph。
2. 并发 Worker/HTTP 更新不丢进度，读到完整快照；`done` 节点安全锁定与移除，放弃移除（`reason:"abandoned"`）不伪造交付、不放行仍有未满足下游出边的依赖、不删除产物；Git 成功而 Graph 写失败可核对后补记录。 重复创建幂等、显式 `null` 清除字段、替换 `planIds`、非 `direct` 缺失 `planIds` 拒绝进入 `implementing`/`done`、非法变更不可变字段均具备可观测回归。 逐字段验证 `validating` 阶段发生 `reviewCommit`、`targetBranch`、`planIds` 集合增删、`worktree.branch`、`worktree.baseCommit`、`worktree.relativePath` 任一实质变化时，旧 `reviewResult` 与 `userAcceptance` 必须一并清除为 `null`，保留任一旧结论即以 `DF_TRANSITION_INVALID` 拒绝；仅改 `title` 或调整 Plan ID 顺序不失效；退回 `implementing` 同样不得保留旧结论。 跨项目 Proposal 来源（locator 内 projectId 与节点 projectId 不一致）以 `DF_REFERENCE_INVALID` 拒绝，同项目来源正确关联。 验证先合并后验收时 `reviewCommit` 锚定工作分支源提交且正常进入 `done`、常规合并/`pr`/`no-change` 三种 `delivery.outcome` 校验、非规范 `worktree.relativePath` 拒绝、同工作目录/同分支并发占用冲突；Ellamaka 自身受管 Git 写操作不误暂存或提交 `.wopal-space/flow-graph.json*`。
3. 项目 `issue.list`/`view` 定位真实项目 repo，跨仓库同号不混淆、无空间 repo 回退；本体不作为 Issue 来源；远端失败显式呈现。`plan`/`proposal` 查询真实文档与全量 6 个只读查询统一的 `activeDeliveries`、`graphStatus`/`graphError`（Graph 缺失与损坏时文档仍可读且明确提示关联失败），所有查询只读，无新增 CRUD。 隔离 fixture 覆盖 `wopal-plan/v1` 完整语法解析（元数据行、围栏代码块跳过、`Task <id>` 唯一性与 `- [x] Done` 统计 `taskSummary`）、0 Task 合法文档、历史无格式文件在 `list` 跳过且 `view` 报错 `PLAN_LEGACY_FORMAT_UNSUPPORTED`、元数据错误/重复 Task ID 报错 `PLAN_FORMAT_INVALID`、嵌套项目和多 product 同名、有限远端分页排除 PR、不支持 host、扁平 SDK 参数不冲突；验证 `repository` 字符串 GET query 与结构化响应，`lifecycle=implemented` 排除 `archived`，作用域/`branch` 非法组合拒绝，重复文档身份不得去重吞掉歧义，聚合 `failures[]` 与三类查询全部稳定错误码映射正确。
4. 本体节点与普通项目节点使用同一套 `df.*` 操作与相同状态转换条件；本体交付的 Git 事实由技能指导下的原生 Git 产生，service 不提供本体工作树、提交、切换、集成、候选、trailer 或恢复接口，也不升级跨进程异步锁。装配选择仍由现有 `wopal space capability add/remove` 承担且行为不变。
5. `worktree.relativePath` 只允许 `.worktrees/<单层目录名>` 或该节点 `projectId` 的真实注册目录，每段为小写 `[a-z0-9._-]`：大写路径、绝对路径、空段、`.`/`..`、反斜杠、尾斜杠、`.worktrees/` 下的多层嵌套均拒绝；普通项目与本体各验证隔离实施与非隔离实施四种场景均能完成四状态闭环，不虚构路径、不跳过 `implementing`、不降低互斥要求。 真实文件系统 fixture 覆盖：两个合法小写路径经符号链接指向同一真实目录、`.worktrees/` 内路径链接到 Space 外、两个工作区形成父子包含、仅大小写不同的两个路径、指向同一真实目录的两个不同 `projectId`、同项目同名 `branch` 的第二个未完成节点，均以 `DF_WORKTREE_CONFLICT` 或 `DF_REFERENCE_INVALID` 拒绝且不修改 Graph；两个真实独立目录仍可并行。
6. 真实 HTTP、local Worker、生成客户端与可发布 SDK 同源；注册空间约束、稳定错误、权限和无副作用查询符合既有合同（含未知异常兜底码 `WOPALSPACE_OPERATION_FAILED` → 500）。新 Graph 独立初始化，损坏或不支持的格式明确拒绝且零写入；旧文件不被新 API 读取、转换或覆盖。手工转换与新旧入口停用由技能/Agent 执行，不建立双权威。 10 项生成 method/identifier 与总表逐项相符，四个 DF 操作的成功响应字段与本提案一致且 `graph` 恒为同一份完整快照结构（空快照为 `revision:null` 与三个空数组），验证生成 SDK 类型层与运行时参数映射层双文件同时保留显式 `null` 字段、GET 数值 query 类型与单一顶层对象扁平化，且存量公开接口契约无破坏性变化；无 Runtime 激活、Worker 释放和 SDK clean-install 通过；不依赖后续 CLI 实现。
7. 按项目 AGENTS.md 与共享 testing.md 完成真实业务代码、自动化回归及可独立发布 SDK；项目质量门禁和完整交付评审通过。Ellamaka 现状 DESIGN（含 `DESIGN-wopalspace.md` 列表响应通则修订）、适用 GLOSSARY/AGENTS.md 随真实交付同步更新，docset/Proposal 及全交付基线同步检查通过；不提前修改现状、不用文档代替代码验收；CLI 和本体源文件不纳入本提案写集。
