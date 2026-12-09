# WopalSpace 统一开发流程与公共 SDK

Status: proposed

- **Class**: architecture
- **Created**: 2026-12-02

## Problem

普通项目已有 Direct 实施能力，本体进化却仍依赖专有 Proposal 的路径、模板、Stage、Task、工作树及 Git 元数据。CLI 的提案受理、状态推进、工作分支发现、候选身份识别和归档均依赖旧格式；仅换模板无法完成一次真实进化。旧 Plan 状态机与 Python 脚本也各自管理工作区、审批、Task 进度及交付。共享 Space 基础业务已迁入 Ellamaka，Evolution 却明确是 CLI-owned 例外。本次将工作流交还技能，只迁移 Graph、统一查询和必要的 EVO 确定性操作；不把旧工作流引擎翻译成 TypeScript。

## Design Basis

- [开发工作流总提案](../../../../../../docs/products/wopal-space/proposals/proposed/architecture/2026-11-20-development-governance.md) 规定跨项目目标、统一 Proposal、Flow Node 语义、四状态、授权及验收。
- [WopalSpace Application Domain](../../../DESIGN-wopalspace.md)、[Ellamaka SDK](../../../DESIGN-ellamaka-sdk.md)、[Distribution](../../../DESIGN-distribution.md)、[Ontology Sync](../../../DESIGN-wopalspace-ontology-sync.md) 是现行 service、统一 HttpApi/OpenAPI、local/HTTP transport、发布与 Git 安全边界。明确改变现行 Evolution 排除在 service 外的决定；Product 管理及未涉及的 Skill Lifecycle 不迁入。
- [CLI DESIGN](../../../../../../projects/wopal-cli/docs/DESIGN.md)、[CLI Evolution](../../../../../../projects/wopal-cli/docs/DESIGN-evolution.md)、[现行开发工作流](../../../../../../.wopal/docs/DESIGN-coding-workflow.md)、[Active Plan Graph](../../../../../../.wopal/skills/dev-flow/references/active-plan-graph.md) 提供原行为及迁移约束。旧 dev-flow 集成/清理测试 20 项通过仅证明旧行为；新 API、Graph、Git 恢复和 local/HTTP 路径需重新实证。

## Proposal

### Scope and ownership

本提案交付可独立使用的 WopalSpace 开发业务能力及公开 SDK，供主 Agent、CLI 和未来应用调用。调用方可以在新旧开发流程尚未切换时，通过隔离 Space 独立验证业务操作，不依赖后续技能或 CLI 已完成。

| 业务所有者 | 职责 | 明确不负责 |
|---|---|---|
| DF（新增） | Flow Graph 的节点、依赖、组、进度、交付事实及一致性 | 工作流执行、Git、评审、用户授权核验、文档维护 |
| Issue（新增） | 注册普通项目的 GitHub Issue 只读查询 | Issue 创建、修改、关闭、历史迁移 |
| Plan（新增） | 空间 Plan/Task 文档只读查询 | Task 定义修改、Plan 状态机、实施编排 |
| Proposal（新增） | 项目、本体、产品 Proposal 只读查询 | 提案审批、文档生命周期写入 |
| Space（既有） | 本空间注册、装配及本体专有 Git 安全操作 | 普通项目 Git、流程状态与提案生命周期 |
| Ontology（既有） | 中央本体能力池及同步，保持既有贡献边界 | 空间开发流程与隔离交付编排 |

所有业务模块归现有 private `@wopal/wopalspace`；领域逻辑只存在于其 owning module。Issue、Plan、Proposal 不反向依赖 DF，关联展示由公开查询组合层完成。Agent 按 dev-flow 的 SOP 组织工作，df-proposal 管设计及文档生命周期，df-implement 管实施质量；原生 Git/gh、现有工作树工具和文档校验器继续承担普通操作。

### Public SDK and callers

沿用注册 Space 与可信宿主上下文，Runtime 不反向依赖 WopalSpace。Public Platform HttpApi/OpenAPI 定义唯一 operation、schema、错误，发布唯一 `@wopal/ellamaka-sdk`。调用路径为：

```text
CLI / 本机自动化 → SDK /local → Worker → 共同 HttpApi handler ┐
应用 / HTTP SDK  → Public Platform HTTP → 同一 handler       ├→ @wopal/wopalspace owning service
未来官方 App     → App BFF（官方应用专用组合）                 ┘
```

local Worker/RPC 与 HTTP 同源，不启动 HTTP Server；不从 private package 直接向消费者暴露接口。HTTP 认证与可信本机调用沿用现有 SDK/Server 边界；服务仍须核验注册 Space、真实资源归属、路径边界与凭据保护。调用方明确释放 local Worker；只读操作不激活 Runtime。程序化能力发现与契约唯一归 Public Platform SDK，不为 CLI 另建 registry、schema 或版本化机器协议。

不新增 SDK、状态数据库、后台调度、远程执行框架或 UI。Product 安装/生命周期、未涉及的 Skill Lifecycle 与当前 Setup、Product Settings、Runtime 边界不变。

15 项新增 operation 沿用现有 Public Platform `/wopal-space/spaces/:name` 资源作用域。下表路径均相对该前缀：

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
| Space 本体操作 | POST /ontology/worktrees/create | `wopalSpace.space.ontology.worktree.create` |
| Space 本体操作 | POST /ontology/worktrees/remove | `wopalSpace.space.ontology.worktree.remove` |
| Space 本体操作 | POST /ontology/commit | `wopalSpace.space.ontology.commit` |
| Space 本体操作 | POST /ontology/switch | `wopalSpace.space.ontology.switch` |
| Space 本体操作 | POST /ontology/integrate | `wopalSpace.space.ontology.integrate` |

GET 使用扁平 query（字符串及经 schema 解码的数值等），POST 使用 canonical Effect Schema payload；OpenAPI identifier 和生成 SDK 方法路径以上表为准。query 使用 planName/proposalName，不与 path 的 Space name 重名。现有 operation catalog、HttpApi handlers、OpenAPI 导出、generated client 同步注册；local Worker 复用同一 schema 与 handler，在 `wopalSpace.space` 暴露这些方法，路径沿用已允许的 spaces 前缀。生成客户端须验证扁平参数映射；不另实现 local 业务逻辑。同步更新本项目内适用的领域划分及工程规则，不以跨域 deep import 复用内部实现。

新增领域错误经现有 WopalSpaceErrors 映射，保留标准 code/message/suggestion 与脱敏规则，不要求为每个领域另建 HTTP 错误类型。无效输入、确认缺失、非法 locator/身份为 400；资源不存在为 404；权限不足或路径越界为 403；revision/HEAD 变化、依赖或状态转换冲突、身份歧义、脏区、候选保护、并发锁冲突为 409；损坏状态/文档、读取写入或远端操作失败及 SPACE_ONTOLOGY_PARTIAL_COMMIT 为 500（聚合查询仍使用约定的 failures，稳定领域 code 不丢失）。已有 operation 的错误与 preview/apply 契约保持不变；新增操作的错误分类在 owning contract 中与真实 HTTP/local 行为一致。

本提案只交付 Ellamaka 仓库。CLI 适配归[子提案 5](../../../../../../projects/wopal-cli/docs/proposals/proposed/architecture/2026-12-02-integrate-development-flow-sdk.md)，本体提案与技能过渡归[子提案 6](../../../../../../.wopal/docs/evolutions/enhance-proposal-flow.md)，统一 SOP 与普通项目切换归[子提案 7](../../../../../../.wopal/docs/evolutions/refactor-dev-flow.md)。不修改其他项目的源码、技能或现状 DESIGN。

## Flow Graph

### Domain model and state ownership

每空间唯一活动 Graph 存储为 `.wopal-space/flow-graph.json`，替代旧 `.wopal-space/plans/active-graph.json`。新文件是本地运行态，不纳入版本控制；锁和同目录原子替换临时文件使用 flow-graph.json.* 前缀。6 在首次启用前更新空间模板及实际空间忽略规则，SDK 不自行修改 .gitignore。独立初始化，不读取或转换旧 Graph 数据；旧跟踪文件在手工转换和安全切换后退出。

Flow Node 代表一次独立验收和正式交付，不等于 Proposal、Plan 或 Task。一个 Proposal 可关联多个节点；同仓库共享工作区、验收及集成的多个 Plan 归一个节点。跨仓库独立交付分别建节点；不假设跨仓库 Git 原子性。Graph 不承担历史数据库、自动调度或自动执行。

```text
Proposal / Issue / request  ──授权来源──→ Flow Node（一次交付）
Plan ──定义──→ Task             │
  └──关联（可多份）──────────────┤
                Task 实施进度 ←──┤
      评审 / 验收 / Git / 收尾事实 ←┘
Flow Node ──真实前置交付依赖──→ Flow Node
group ──组织共同目标──→ Flow Node（不产生依赖）
```

Proposal 的设计状态、Git 的实际提交及文档的 Task 定义仍各有权威来源；Graph 仅记录主控提供的实施事实及其引用。

Graph 文件为 `{schema:"wopal-flow-graph/v1",space,revision,nodes,edges,groups}`。revision 是整个快照的不透明字符串，每次成功改变数据产生新值，首次尚无文件时为 null；不为节点、边、组分别计数。节点 ID 由调用方生成稳定且不重用的 ID（UUID），一个 Proposal 可创建不同 ID 的多次交付。节点保存以下事实，不复制正文或过程日志：

| 字段 | 含义与约束 |
|---|---|
| id | 调用方提供的 UUID；节点存在期间唯一，删除后调用方不得重用 |
| projectId、title、delivery | 注册项目 ID、可读交付目标、direct 或 plan；projectId 和 delivery 创建后不改 |
| source | `{kind,locator}`；kind 为 proposal、issue 或 request，locator 使用下节规范定位串。kind 与定位串一致，创建后不改；本体仅 proposal，普通项目三类均可，plan 模式仅 proposal 或 issue；产品 Proposal 不可作为项目实施来源 |
| authorization | `{ref,version,scope}`；用户授权依据引用、不透明版本、可读范围摘要。Proposal 的版本必须对应已获批文件的实际内容版本，Issue/request 则对应本次明确授权；Agent 提供并核实，DF 不签发授权 |
| target | 正式交付目标 ref；若明确改变目标，须重新确认授权并使受影响候选与证据失效 |
| workspace | `{path,branch,baseCommit}`，实施位置（规范 POSIX Space 相对路径；禁止绝对路径、空段、`.`/`..`、反斜杠、尾斜杠）、实际工作分支、完整基线 SHA；pending 可未指定，进入 implementing 前必须明确。两个未完成节点不得同时占用同一实施工作区或同项目工作分支，不能仅凭不同节点 ID 绕过；仅记录身份，不创建、切换或认领 Git worktree |
| plans | 关联的 Plan ID 集合（同一项目，稳定文件 basename）；同一 Plan 至多属于一个未完成节点。Direct 为空；Plan 模式进入 implementing 前非空 |
| taskProgress | `[{planId,taskId,completed,evidenceRef?}]`，键为 planId + 稳定 Task ID；planId 必须在 plans 中，唯一且不重复。Direct 为空；Plan 模式进入 implementing 前非空。定义归 Plan，进度归 Graph，主控核对真实 Task 定义及变更；不得通过删减未完成的 Task/Plan 绕过 done 门禁（授权和定义完整性由主控核实，DF 只校验替换后的集合及引用一致性） |
| status | pending、implementing、validating、done；见状态转换合同 |
| candidate | `{kind:"commit"|"tree",oid,baseCommit}`；项目身份来自节点；实际验证的完整 Git commit/tree 与基线组成候选身份。未提交候选由主控用隔离临时 index 形成实际完整候选 tree，不推进 ref、不改用户 index |
| review | 独立评审的结论（通过或未通过）、实际 candidate、authorization.version、报告或证据引用；没有结果则缺失，不把 Agent 自述当独立评审 |
| acceptance | 用户验收结论（通过或未通过）、实际 candidate、authorization.version、验收依据引用；与 review 分开记录 |
| integrationAuthorization | 用户明确授权正式集成的依据引用、实际 candidate 和 authorization.version；先集成再验收必须明确授权该顺序，直接实施/无变化仍记录实际交付授权，不虚构一次 Git 合并 |
| deliveryResult | 实际交付结果及目标 ref，记录实际交付源版本（commit/tree 身份）、目标正式 commit 或明确无变更、已发生部分成功的事实及 Git/PR 证据引用；验收候选与实际交付源有差异时同时保留二者。不把准备好的候选或仅创建 PR 冒充已到达授权的正式交付边界 |
| closeout | 正式文档收尾及必要交付记录的证据引用；纯记录收尾导致源版本变化时记录验收候选、最终交付源版本及主控差异核对依据；无须改文档时记录实际核对依据 |

除创建所需身份、title、delivery、source、authorization、target、status 及空的 plans/taskProgress 集合外，尚未产生的实施事实不预填。候选与证据使用实际版本而不是时间戳、百分比或另一个递增计数。字段名与判别联合由 canonical SDK schema 定型；不为评审/验收/授权的正文复制历史记录。

Task 状态只表达已记录的实施进度。主控在 Plan 定义变更时同步 Task 引用，对语义已改变的 Task 重新核实并重置失效进度；DF 不扫描 Plan 正文或判定真实完成。授权范围内的正式任务调整由主控提供明确依据，不为此创建独立的 Task 状态机。

### Dependencies and groups

边为 `{from,to,reason}`，只表示真实前置交付；group 为 `{id,title,goal,members:[{nodeId,responsibility}]}`，一节点至多一组，无嵌套、无隐含依赖。

禁止悬挂端点、自边、重复边、环。未满足的边只能指向 pending 节点；进入 implementing 前入边生产者均须 done。

done 节点不可回退，移除时原子删除已满足的入/出边与组成员，空组退出；交付证据保留在真实 Git/正式文档中，不另建历史边或 tombstone。

未完成节点只可由明确放弃授权移除，仍有出边时拒绝；主控先取得依赖调整授权再显式删除边或放弃下游，不能以删除未完成节点自动放行。放弃不设 cancelled、不伪造 done、不回滚提交、不删产物。

### Lifecycle and evidence

状态仅 pending → implementing → validating → done；validating 可返回 implementing。Graph 只记录流程事实，不自动触发任何下游行为。

| 变更 | 必要事实及条件 | 状态影响 |
|---|---|---|
| create → pending | 合法注册项目、来源、授权、交付方式、目标及唯一 ID | 创建待实施记录，不创建工作树 |
| pending → implementing | 前置节点均已 done；具备实施位置与基线；Plan 模式至少一份 Plan 和一项 Task | 记录开始实施，不调用 Git |
| implementing → validating | 有实际候选版本（DF 校验）；主控已完成必要自动化验证（SOP 门禁，不增加 Graph 字段） | 等待独立评审和用户验收，不自动评审 |
| validating → implementing | 返工或候选发生变化 | 失效的评审、验收和集成授权不再有效；真实已落地 Git 事实保留 |
| validating → done | 候选及授权版本一致的评审通过、用户验收、集成授权、真实正式交付结果及必要收尾记录；仅 plan 模式要求关联的 Plan/Task 非空且全部完成 | 记录正式完成，依赖满足；不自动清理 |
| done → remove | 主控核实正式交付事实并明确请求 | 原子移除节点及已满足关联，不删 Git 或文档 |
| 未完成 → remove | 明确放弃授权，无仍需满足的出边 | 保留工作成果，不伪造 done |

source 与交付身份创建后不改；工作中发现必须走新 Proposal 时停止受影响实施，先取得批准，由主控按明确授权调整旧节点依赖并移除旧节点、创建新节点，保留现场和已发生交付证据。候选或授权变化使相应旧评审、验收和集成授权失效，不能原样带入新版本；主控在同一原子 patch 中清除失效字段或提供匹配新版本的真实证据，DF 拒绝保留不匹配的有效证据，不替主控自动产生新事实。已经发生的 Git 集成结果如实保留，不能用清空字段伪造未集成。done 不回退或重写交付事实。

默认验收后集成；明确授权的先集成验证可记录实际候选/已落地提交。`candidate` 锚定实际接受评审和验收的版本，不因纯文档记录收尾而替换。进入 done 时，DF 校验 review、acceptance、integrationAuthorization 均与 candidate 和 authorization.version 一致，并校验 deliveryResult 的正式结果、目标和交付源身份：交付源须与 candidate 一致，或 closeout 明确记录同一验收候选、最终交付源及纯记录收尾差异核对证据（两处版本须匹配）。主控核实完整 Git 差异、记录收尾是否确实无行为/授权范围变化、实际正式交付及评审覆盖；不能证明等价时更新候选并重验受影响证据。纯记录收尾无需重复验收或重新批准目标，但须纳入最终交付核对。直接在目标分支实施或确实无变化时，主控记录实际交付源及正式交付依据、无需额外集成的事实，不编造集成提交。

DF 的校验边界是注册 Space/项目身份、规范 locator 与路径语法、Graph 内部引用、状态和版本的一致性（DF_REFERENCE_INVALID 等）；仅复用已有项目发现/解析，不为校验证据访问 Git/GitHub 或解析 Plan/Proposal 正文。Agent 核对真实工作区和分支身份（含路径别名）、授权内的任务调整、用户批准、实际 Git 结果、完整 Task 定义、自动化验证及评审证据的真实性；不得把调用方提供的 evidence 当成 SDK 独立签发的批准。不在 DF 中增加 Git/文档/评审执行或第二套授权流程。

### Operations and consistency

| 公共 operation（CLI 对应） | 请求及行为 |
|---|---|
| df.create | `{id,projectId,title,source,authorization,delivery,target,plans?,expectedRevision,confirm}`；建立 pending。稳定 id 已存在且不可变创建身份一致时返回当前记录、alreadyExists=true，不再写入，即使首次响应丢失后 revision 已变化；身份冲突拒绝。ID 移除后不得重用，无法通过历史台账推断旧请求，主控先核实实际交付 |
| df.update | `{expectedRevision,changes,confirm}`；changes 为非空有类型的操作数组：node.patch（id + patch；可改字段为 title、authorization、target、workspace、plans、taskProgress、status、candidate、review、acceptance、integrationAuthorization、deliveryResult、closeout；可选事实以 null 清除，省略不变，集合以完整新值原子替换）、edge.add/remove（明确端点，删除未满足依赖须附授权依据）、group.set/remove（完整 group 或 id，实质组织变更附确认依据）。同一节点一次事务只 patch 一次；全量校验结果快照与合法状态转换，一次原子写入。不接受任意 JSON path 或整文件替换 |
| df.remove | `{id,expectedRevision,reason:"completed"|"abandoned",authorizationRef?,confirm}`；completed 仅 done；abandoned 仅未完成节点且须用户授权引用、无出边；原子移除合法关联，不删除文件/Git ref/Issue |
| df.status | 可选 nodeId/projectId/status 筛选；返回完整当前快照及匹配节点 ID、未满足前置 ID，不隐式修复或推进状态；未初始化返回 revision=null 的空快照 |

### Write semantics and recovery

各写操作须 confirm=true（显式执行请求，不代替用户批准），无确认拒绝且零写入。

成功返回实际完整快照、revision、操作结果；无变化保持 revision。过期 revision 返回 DF_REVISION_CONFLICT，调用方重读确认结果后重试；更新响应丢失时根据现有快照核对，禁止盲重发。重复创建使用上述 ID 判定；重复 remove 缺失返回 DF_NODE_NOT_FOUND，不从缺失推断曾经完成。 复用 ID 的检查依据原有不可变身份（id、projectId、source、delivery）；若已存在但目标/授权等可变事实与原请求不同，返回实际当前快照而不将其覆盖，调用方必须核对是否已推进或需要更新。

其他稳定错误区分 DF_CONFIRM_REQUIRED、DF_GRAPH_INVALID（损坏/不支持格式或 Space 不匹配）、DF_NODE_CONFLICT、DF_TRANSITION_INVALID、DF_DEPENDENCY_UNSATISFIED、DF_REFERENCE_INVALID、DF_LOCK_BUSY、DF_WRITE_FAILED；合法状态无变更失败时不修改快照。

跨进程写入复用文件排他锁，持锁重读并比较整体 revision，再校验、写同目录临时文件、原子替换完整快照。

读者只看到旧或新完整快照，失败不留部分写入；未知提交结果时重读，不假称回滚。锁残留不自动强占。

新文件不存在仅表示无可读取快照，已知旧 revision 的更新/移除不能把缺失当初始化；Agent 发现异常丢失须先核对真实工作，不盲目重建。

Graph 不执行 Git、评审、文档迁移、Issue 更新或清理；Git 成功而 Graph 写失败先核对实际结果再补记录，不重复集成。

典型调用序列（由主控执行，不是 SDK 内置工作流）：

| 场景 | 操作顺序 | 可观察结果 |
|---|---|---|
| 普通 Direct | create → 记录 workspace 与 implementing → 记录 candidate 与 validating → 记录验收及交付事实、done → remove | 无 Plan/Task；Git/文档由外部执行，Graph 只反映事实 |
| 普通或本体 Plan | create → 关联真实 Plan/Task → implementing → 按实际工作更新 Task → validating → done → remove | 多 Plan 共用一个交付节点，无独立 Plan 审批或进度表 |
| 跨项目依赖 | 创建相关节点 → 原子建立依赖 → 上游正式完成 → 下游实施 | 上游未 done 时下游不能进入 implementing；删除上游不能误放行 |
| Git 成功、Graph 写失败 | 主控核对实际 commit/文档及最新 revision → 补写已发生事实 | 不重复 Git 集成，不丢失原有节点 |
| 并发或丢失响应 | status 重读 → 核对既有结果与 revision → 仅重试尚未完成的变更 | 不覆盖另一调用方的进度，不凭缺失推定成功 |

## Read-only domain queries

### Query scopes and identity

Issue、Plan、Proposal 不依赖已有 Flow Node。普通项目身份复用 `space.projects.list` 的项目 ID（含 projects/ 前缀，如 `projects/ellamaka`、`projects/group/repo`）；本体使用保留 ID `.wopal`，通过注册 Space 解析其 Ontology 与空间分支，不加入普通项目扫描。空间根产品提案仅供上层设计查阅，Proposal 查询使用保留作用域 `product`（不是实施项目 ID），只扫描 `docs/products/<product>/proposals/`。不把产品伞形 Proposal 当成项目 Proposal。

| operation | 输入（共同 Space 名称在 path 中） | 返回与定位 |
|---|---|---|
| issue.list | projectId?、repository?、state=open（closed/all 可选）、cursor?、limit=50（1–100） | 普通项目自身 GitHub Issue，仓库身份、number、title、state、labels、updatedAt、url；跨项目聚合去重 |
| issue.view | projectId 或 repository（二者均给须一致）、number（正整数） | 同一真实 Issue 的上述字段及 body、createdAt、closedAt? |
| plan.list | projectId?、planName?、source?、offset=0、limit=50（1–100） | Plan ID、projectId、path、title、source、Task 数量；不返回旧 Status |
| plan.view | projectId、planName（稳定文件名，不含目录或 .md） | 同一 Plan 摘要及 document、tasks（稳定 ID 与标题）；可选当前 Graph 关联及进度 |
| proposal.list | projectId?（普通项目、.wopal 或 product）、productId?、class?、status?、lifecycle?（proposed/implemented/rejected/archived）、branch?、offset、limit（同上） | Proposal ID、projectId/产品作用域、path、title、class、status、delivery?、sourceVersion；普通项目/本体/产品默认分别扫描并聚合；lifecycle 由实际目录派生，区分 archived 与 implemented（均可具有 implemented Status） |
| proposal.view | proposalName（完整文件名 stem）、projectId 或 productId（二者组合见下）、branch? | 同一 Proposal 摘要、完整 document、sourceVersion；未批准 Proposal 也可读 |

### Issue query

Issue 的 GET query `repository` 为规范字符串 `<host>/<owner>/<repo>`（如 `github.com/owner/repo`），number 由 query 数值 schema 解码为正整数；JSON 结果的 repository 为完整 `{host,owner,repo}`。只接受从当前 Space 普通项目真实 Git remote 解析出的 GitHub 仓库（当前仅 github.com；其他 host 明确拒绝，不新增企业版适配）；优先使用明确 repository，未提供时解析 origin（没有 origin 且只有一个可辨识 GitHub 仓库则使用该仓库），其他多个不同仓库且无明确身份时拒绝；明确 repository 必须匹配该项目实际 remote。

HTTPS/SSH 同仓库归一，多个项目共享同仓库只读一次，返回其项目关联；跨仓库同号绝不合并。

复用宿主 GitHub 登录及现有凭据解析，优先共享已有 gh/token 请求基础设施而非跨域 deep import，不返回凭据、不接收任意 token；查询不修改 remote、标签、Issue 或本地文件，不回退空间根 repo。本体不作为 Issue 目标。GitHub PR 不计入 Issue；旧空间 Issue 原身份与历史原样保留，需手工转换的任务由 Agent 处理。

### Plan and Proposal query

Plan 按注册普通项目集合和本体保留 ID 扫描对应 `.wopal-space/plans/<project>/` 的直接文件及 `done/` 直接文件，不递归扫其他项目或 backlogs。普通项目目录按项目 ID 去掉 projects/ 前缀，本体使用 .wopal。新版 Plan 显式声明 `**Format**: wopal-plan/v1`，未声明该格式的历史文件跳过，不解析、不迁移；声明新版但内容非法的文件返回失败，未知新版版本明确报告不支持。

稳定 Plan ID 为 projectId + 文件 basename（不含 .md，移入 done 时保留名称），新版模板具有 Project ID、Source、Design Source；Task 标题采用 `### Task <id>: <title>`，ID 在同一 Plan 内唯一且不随重排改变。

Proposal 扫描各仓库 `docs/proposals/<lifecycle>/<class>/` 当前格式，遵守 df-proposal 文件名及 Status 合同；同一 ID 多份文件属于歧义，不任意择一。旧本体归档直接查阅原始文档。

Proposal 的 name 为完整 yyyy-mm-dd-<slug> 文件名 stem；规范定位串使用 `proposal:<projectId>:<name>`、`proposal:product:<productId>:<name>`、`issue:<host>/<owner>/<repo>#<number>`；产品定位仅用于查询，不作实施授权。普通 Direct 工作请求用 `request:<opaque-ref>`，不作为 Plan 来源。上述格式由 6、7 消费，不增加索引或状态字段。

Proposal 默认读取普通项目注册目录的当前工作树、本体注册空间分支（若实际检出验证分支，则以注册 ref 为准）；已物化且检出注册分支时可读取未提交草稿。

branch 只允许该项目实际存在且属于 Space 的隔离 worktree 分支；有实际 worktree 则读取其当前文件，未挂载但归属已核实的本体隔离分支及本体注册分支使用 Git tree/blob 读取，不改变稀疏范围；仅对 Git index 标明未物化的跟踪文件从选定 ref 读取；实际已删除或故意移走的工作树文件不从旧 HEAD 恢复。

sourceVersion 为 `{kind:"commit",ref,sha}`（已提交内容）或 `{kind:"content",sha256}`（工作树内容），不把未提交字节误报为 HEAD 版本。产品作用域读取空间根工作树，不接受 branch。仅给 productId 隐含 projectId=product；projectId=product 的 list 可省略 productId 聚合全部产品，view 必须给 productId；普通项目或 .wopal 与 productId 互斥，view 必须明确单一作用域。branch 仅在显式单一普通项目或 .wopal 作用域合法；lifecycle 按目录筛选，与 status 同给时取交集（lifecycle=implemented 不含 archived）。Plan 从根空间文档读取，不随 Proposal branch 切换。所有路径、worktree、Git ref 先经注册身份与真实路径校验；不跟随逃逸符号链接、不 fetch、不 checkout、不激活 Runtime。

### Pagination, errors and Graph association

Plan/Proposal 列表使用 `{items,total,offset,limit,hasMore,failures}`，total 统计成功读取范围内匹配条目，先解析稳定身份并排序再分页；同一权威实体的重复发现只计一次，多个不同文件占用同一 Plan/Proposal ID 则作为歧义报告（list 排除该身份并列入 failures，view 报错），不以去重任选一份。

Issue 使用 `{items,nextCursor,failures}`，nextCursor 为 null 表示遍历结束；按稳定仓库身份依次分页读取真实 Issue（排除 PR），复用现有 GitHub 凭据，限定每次请求返回条目及远端请求批量，不为精确 total 拉取整个历史；不承诺跨请求远端快照稳定，cursor 不匹配当前作用域或筛选时拒绝。 cursor 为无持久服务状态的分页定位信息，绑定规范化仓库范围与筛选，继续时从上次已处理位置开始；即使本页没有匹配 Issue（例如仅 PR 或已达远端请求上限），未遍历完仍返回 nextCursor，而不是误报结束。

空间聚合每个已访问失败仓库/项目或不可解析新版文档返回明确身份和稳定 error，不把失败伪装为空；未访问范围不声称已查询。单范围整体不可读或 view 缺失/歧义返回错误。Plan/Proposal 读取失败区分不存在、歧义、格式损坏及路径越界；Issue 区分仓库身份无效/歧义、认证/权限、远端读取失败及不存在。

Graph 关联由公开查询组合层读取一次 Graph 快照并按稳定身份关联（不让 Issue/Plan/Proposal 模块反向依赖 DF）；Graph 缺失时无关联，损坏时文档仍可查询、关联明确失败，不伪造 Task 进度。三类查询只读，不增加 CRUD 或历史兼容。 查询按 source locator 或 Plan ID 与节点匹配，不能用标题或数字碰撞匹配。一个 Proposal 的多个节点分别返回，Plan 的 Task 进度来自其唯一关联活动节点；没有关联表示无活动 Graph 记录，不等于未实施或未完成，历史由原始文档/Git/Issue 说明。

## Ontology operations

### Ownership and preserved behavior

本体是特殊项目：不使用 Issue；bug fix 与能力进化通过统一 Proposal。Fork 和 Clone 都允许在注册空间分支提交、集成并独立同步至本地 Ontology main。Clone 不向 origin 自动 push、不允许上游贡献；Fork 保持现有经授权的同步及贡献 PR。不得隐式转换拓扑或修改 remote。既有 space sync、ontology sync、贡献协议不进入 DF，也不随正式交付自动触发。

当前 EVO 已实现按名暂存、稀疏范围、新资产及装配意图检查、空间根仓库状态事务、验证视图、隔离分支、集成候选刷新、归档最终化和安全清理。复用这些实际机制及适用回归测试，优先提取去除旧 Stage/Mode/Task、旧提案路径和生命周期推进耦合，而不是全量重写。普通 Git 不纳入本体工具或 DF。

### Resource identity and preconditions

操作共同约束：请求通过 Space registry key 解析注册 space path、Ontology common dir 及唯一目标注册分支；不接收任意 repo/worktree 绝对路径。隔离身份为 `{branch,baseCommit}`，branch 使用当前注册空间独占命名空间 `ontology/<space>/<slug>`（space 为已注册名称，slug 为小写 ASCII 字母/数字起始、仅含小写字母/数字/连字符的合法单段 Git 名，长度遵循现行命名限制）；worktree 位置由 Space 的 `.worktrees/ontology-<slug>` 派生并由 Git worktree list 验证，拒绝大小写折叠后的路径/ref 冲突，不能通过路径绕过归属。

创建后由主控保存实际返回身份；现存分支仅在同一仓库、预期基线/分支及明确工作树身份均核实后显式复用，不读取 Proposal metadata 或 Graph 来推断目标。移除、复用和验证切换均要求该命名空间以及实际 Git common dir、branch/ref、基线可达性一致，不能仅凭目录名认领资源。

SHA 为完整 Git 对象 ID，不接受任意 revision 表达式。所有写操作要求 `confirm:true`，缺失/false 在写入前拒绝；不进行交互或自行授权。

### Operation contracts

| operation（CLI 归 space ontology） | 请求（Space 名称在 path 中） | 行为及返回 |
|---|---|---|
| space.ontology.worktree.create | branch、baseCommit、expectedSpaceHead、reuse=false、expectedBranchHead?、confirm | 首次创建要求 baseCommit === expectedSpaceHead 且等于实际注册空间 HEAD，从该提交创建独立分支和稀疏 worktree，继承当前安全范围。已有同名 ref/目录默认拒绝；reuse 与 expectedBranchHead 成对，明确提供现存 branch tip，核实基线可达、无 foreign worktree 或目录冲突，补齐安全范围。重复请求仅当身份/HEAD/范围一致时返回既有资源，失败仅撤销本次创建的资源。返回 branch、baseCommit、head、worktree（Space 相对路径）、是否已存在 |
| space.ontology.worktree.remove | branch、baseCommit、expectedBranchHead、deleteBranch=false、discardUnmerged=false（仅 deleteBranch=true 可用）、confirm | 仅移除本空间已核实的独立 worktree（不存在则返回未挂载），非强制；有 staged、unstaged、untracked、ignored 或子仓库独有内容、其他占用、身份不符则拒绝。可显式请求删除对应分支；若含未交付的独有提交，另需 `discardUnmerged:true` 的明确用户授权。已交付判定为该精确 expectedBranchHead 已被注册空间分支包含，或注册分支可达历史中存在合法 `Wopal-Delivery-Kind: final`、`Wopal-Working-Commit` 等于该 SHA、`Wopal-Delivery-Branch` 等于该源 ref 且基线匹配的正式 squash 交付；candidate 不算已交付，源分支后续独有提交也不被前次 final 覆盖。请求删除分支时先完成交付/放弃授权及其他占用检查，不满足则保留 worktree 与 ref；删除时比较精确 SHA，不隐式放弃 Graph 节点。清理半途失败准确返回实际移除事实及分支保留原因，成功返回 worktreeRemoved、branchRemoved、retainedBranch? |
| space.ontology.commit | target=space 或 `{branch,baseCommit}`、expectedHead、paths（非空命名路径数组）或 allTracked=true（二选一）、message、assembly?、confirm、resume? | space 必须检出注册分支；隔离目标只允许实际归属 worktree 或明确切入该分支的注册 worktree。按名暂存实际变化，allTracked 仅已跟踪变化，不包括未跟踪文件；显式新路径先验证路径安全与稀疏范围，按下节区分资产和普通内容。目标 index 已有 staged 修改即拒绝 SPACE_ONTOLOGY_DIRTY、零副作用；未选中的不相交 unstaged 修改原样保留，重叠冲突/无效路径拒绝。不为无变化制造提交；返回实际 contentCommit（无变化 null）、paths、assembly/stateCommit 及实际结果 |
| space.ontology.switch | branch、baseCommit、direction=enter/back（必填）、expectedSpaceHead、expectedBranchHead、confirm | enter 从注册分支到明确隔离分支；back 只从该隔离分支返回注册分支；目标已检出且身份匹配时无变化。进入前安全释放干净的隔离 worktree 的分支占用，切换范围取现有 patterns 与实际变更的安全并集；检查精确触及路径的 staged/unstaged/untracked/ignored 冲突。返回 currentBranch、head、releasedWorktree?；切回不隐式重建隔离 worktree，后续明确 create reuse。半途失败恢复本次变更且保留无关内容；无法恢复则报告实际分支/占用与恢复建议 |
| space.ontology.integrate | branch、baseCommit、sourceCommit、expectedSpaceHead、deliveryId、mode=final/candidate/refresh/finalize（默认 final）、candidateCommit?、message、assembly?、confirm、resume? | 目标永远是注册空间分支，源提交必须为核实的独立 branch tip；可从 branch ref 读取而不重建 worktree。final/candidate 首次提交；refresh/finalize 必须精确匹配 candidateCommit 与 expectedSpaceHead。以 baseCommit 为合并基线，首次以 expectedSpaceHead、刷新/最终化以旧候选唯一父提交为目标构造完整合并树（沿用可用的 Git merge-tree 或现有等效机制，不将候选自身作为合并目标），拒绝冲突、未提交的相关源改动、目标脏区及无效装配；只集成提交内容，主控事先提交最终文档收尾，不由工具迁移文件。返回实际 deliveryId、mode、contentCommit、sourceCommit、parent、paths、assembly、stateCommit 及实际结果；不清理源工作树或分支 |

### Assembly and sparse safety

`assembly` 为明确采用意图 `[{ref,scope:"space-local"|"type-default"}]`；默认空数组，无自动采用，新资产可只入共享池。复用现有 canonical capability ref、type-default manifest、space-meta 状态、稀疏扩宽、候选树中全部适用装配单校验及保护删除/重命名规则。

隔离 commit 不修改当前空间选择状态，assembly 必须为空；采用意图由 integrate 明确传入，quick/space commit 同一操作落实。源分支可按明确授权直接提交共享 manifest，集成时仍验证候选树；同一采用不重复写入。

候选刷新/最终化按实际树与显式采用意图重算 type-default，space-local 采用为幂等追加；省略前次采用不等于撤回既有有效选择，不猜测其归属或自动撤销。因明确授权的资产删除导致失效的选择，沿用既有装配安全规则处理；仍有效但需撤回的选择由主控在候选最终化后的独立维护操作明确处理，若影响用户验收则先核对并重新验证，不建立候选装配台账。

所有显式路径检查越界、链接、凭据、忽略规则和稀疏安全。保留目录（docs/、assembly/、config/、根文件）及已有资产内部新增文件属于普通内容，不要求新完整能力标识；隔离分支允许分步提交新资产。新能力正式进入注册空间分支（space commit 或 integrate）或显式采用时才验证其完整结构；既有资产保护及全部适用装配单引用校验不减弱。普通现有资产内部改动不额外改采用清单；未授权装配变化拒绝。每次操作在首次写入前检查全部影响路径、当前 refs、范围、index/装配版本；保全不相交的工作、按名暂存。清理不由集成自动触发。

### Partial failure and recovery

commit/integrate 完整成功返回 `outcome:"applied"|"unchanged"`、实际 contentCommit（无变化可为空）、stateCommit（无独立状态提交时为空）、branch/head、paths、assembly。

发生本体提交成功而根仓库装配文件/提交失败，沿用现有 SPACE_CAPABILITY_PARTIAL_COMMIT 的语义，通过标准 PublicError（SPACE_ONTOLOGY_PARTIAL_COMMIT，code/message/suggestion）报告实际已落地 ontology SHA、未完成步骤和恢复建议；不作为成功结果，不改公共 error envelope。

恢复复用现有两仓库提交恢复机制：可能改变根装配状态的操作前，主控保留根仓库实际基线 HEAD 和原请求；同一操作原参数加 `resume:{contentCommit,rootBaseCommit,currentStateDigest}`（已落地本体 SHA、原根仓库基线 SHA、当前磁盘 space-meta.json 原始字节的 SHA-256；无文件为 null）。这些事实可通过 Git/磁盘独立核对，不依赖错误文本或外部复制私有序列化逻辑。持锁核验目标实际 HEAD、原始请求与本体提交身份：commit 核对原 expectedHead 父提交、命名路径/变更及 message（含授权的装配变化）；integrate 核对源/base/branch/deliveryId/kind trailer、精确源与合并结果，首次父提交为原 expectedSpaceHead，refresh/finalize 父提交为原 candidate 的唯一父提交。以 rootBaseCommit 的真实已提交装配字节和本体结果树、原 assembly 意图在服务端重算预期状态，保留未知字段及既有序列化规则。当前摘要须匹配，rootBaseCommit 必须属于当前根仓库分支历史，根状态文件的已提交版本不得有独立于本次操作的变化，磁盘及 index 只可处于可证明的原始或本次预期状态；根仓库 HEAD 推进时只允许已核实不影响该状态文件的变化或本次状态提交，禁止覆盖后来状态、无关暂存或删除。补完尚缺的写入/限定路径根提交，不重建本体 commit；即使磁盘已是预期字节也要检查根提交是否完成，已完成返回 unchanged；重复恢复先重读当前摘要并复用原请求及 rootBaseCommit，不盲重发过期摘要。任一身份或基线无法证实则拒绝自动恢复。

响应丢失时先核对真实 Git 和装配事实；不能证明原请求、根基线、当前摘要或提交归属时停止并人工恢复，不从错误消息盲目重试，不另建事务记录。主控在恢复完成前不批准交付或发起同步；Git 已发生的事实不得抹去。回滚不完整时以标准错误报告实际可核验状态及人工处理建议。

其他预检、身份、冲突、锁或无副作用失败使用现有 PublicError；关键拒绝分别为 SPACE_ONTOLOGY_IDENTITY_INVALID、SPACE_ONTOLOGY_HEAD_CHANGED、SPACE_ONTOLOGY_DIRTY、SPACE_ONTOLOGY_CANDIDATE_PENDING、SPACE_ONTOLOGY_CANDIDATE_CONFLICT、SPACE_ONTOLOGY_LOCK_BUSY、SPACE_ONTOLOGY_CONFIRM_REQUIRED；沿用既有 sparse/assembly/metadata 错误。worktree/switch 半途未恢复亦须报告实际占用状态，不删除或覆盖他人工作。

### Candidate identity and formal delivery

候选的身份由 Git 保存，而不是 Graph、旧 Proposal 字段或额外候选数据库。集成提交保留稳定英文 subject，由工具在 commit trailer 中写入 `Wopal-Delivery-Id`（本次唯一交付 ID）、`Wopal-Delivery-Kind`（candidate 或 final）、`Wopal-Working-Commit`（精确来源 commit）、`Wopal-Delivery-Base`（源基线）及 `Wopal-Delivery-Branch`（精确独立源分支 ref）；这些键由工具生成，拒绝调用者在 message 中使用保留键的 trailer 形态行及伪造/重复声明。

默认验收后直接集成生成 final；先集成验证生成 candidate。候选刷新/最终化只允许在精确注册空间分支的 HEAD 是本交付 candidate、固定单父、deliveryId、原始 base 及精确源分支匹配（新 sourceCommit 可与前次 sourceCommit 相等，或以前次 sourceCommit 为祖先因返工推进；源历史非前进变化先停止并由主控安全核对，不覆盖候选）且没有其他本地/远端 ref 或其他 worktree HEAD 包含它时执行。

刷新及最终化生成同一 parent 的新提交，不把 candidate 作为 parent；final 永不改写。调用者明确提供预期源/目标 SHA、候选 SHA 和操作种类，ref 更新使用旧 SHA 比较更新。其他提交推进、其他引用、身份冲突或未知 Git 事实均拒绝并保留现场。

典型本体交付由主控组织，SDK 不拥有这些流程的状态：

| 场景 | 主控调用及协作 | Git 结果 |
|---|---|---|
| 默认隔离、验收后集成 | create worktree → 按名 commit → 独立评审和用户验收 → integrate(final) → 明确 remove | 注册空间分支只产生正式集成结果；清理独立授权 |
| 隔离验证视图 | create worktree → commit → switch(enter) → 验证 → switch(back)；必要时 create(reuse=true) 重新挂载 | 不把验证切换当集成，不改变注册分支历史；保留源分支和用户内容 |
| 明确先集成再验证 | create worktree → commit → integrate(candidate) → 验证；返工 commit + refresh → 验收及收尾 → finalize → 明确 remove | candidate 不进入正式同步历史；final 与 candidate 同父，源分支可保留 |
| 明确选择在注册空间分支实施 | commit(target=space) → 主控评审/验收/文档收尾 | 不创建隔离工作树、不虚构 integrate；主控在正式交付前不发起同步或贡献 |
| 受管操作部分失败 | 核对真实 refs、worktree、装配文件 → 按对应恢复合同明确重试 | 保留已提交事实与无关工作，不自动再提交或覆盖用户内容 |

### Synchronization safety

候选不属于可同步的正式历史。Space sync 检查将参与同步的双方 ref 可达历史；Ontology sync 检查将进入 local main 或推送的各来源历史；对相关 ref 的可达历史用 Git 原生筛选并精确解析实际 trailer（如 %(trailers)，不把正文 grep 当判定依据）；保留安全覆盖，不要求逐提交启动 Git 进程、不建立索引或缓存台账；非法或重复保留标记拒绝。检查不只针对 HEAD、当前文件内容或 Graph。

候选被后续提交覆盖、被其他分支引用或进入 merge ancestry 仍拒绝，不跳过候选继续同步其他提交；发现候选已进入 main 时禁止继续分发，报告实际 ref/SHA，交由主控安全处置，不自动改写历史。

贡献仍由技能和原生 Git/gh 管理，技能在选取提交及发布前核对候选标记，不把候选或其内容当正式交付。preview 零持久写入；apply 在本地合并、分支 ref 更新或推送前重验实际精确来源 SHA 和候选。未知远端提交先通过受控 fetch 更新远端跟踪事实并核对；若发现候选，停止本地 main/space 分支、index、工作树和装配推进及推送，如实报告已经发生的远端跟踪 ref 刷新。正常 final 可同步，拒绝信息指出具体 ref/SHA 供主控用现有 status/Git 定位。旧候选在切换前由 Agent 核对并安全处理，不实现旧格式识别器。

### Concurrent writes and verification-view protection

所有受管本体写操作（本体独立操作、space sync/init/capability、ontology sync/refresh 中触及同一 Git 仓库的写入）共享按真实 Git common dir 定位的跨进程排他锁；复用现有文件锁的独占创建和持有者校验，作为内部共享基础设施，不跨 domain deep import。

锁覆盖实际本地 refs/index/工作树/装配的读取、重验、写入及恢复；异步临界区须等待实际操作结束才释放，避免用同步回调提前释放或在 Worker 事件循环阻塞等待。

无副作用网络读取及插件安装等无关步骤在锁外，进入临界区重验预期状态。实际 Git fetch 只允许更新规范 remote-tracking refs（不自动更新 tag 或本地分支，异常 refspec 写入目标在 fetch 前拒绝），更新过程仍受同一写锁保护（Git 自身 ref 锁不保护跨 ref 的候选可达性检查）；限制网络等待与锁等待，超时/竞争明确失败并报告实际刷新事实，不自动抢锁。接受同一本体写操作在慢 fetch 时等待或返回 busy，不为并发性能增加临时 ref 协调协议。push 仅发布锁内核验的精确来源 SHA（而非可变化的分支名），遵守实际远端更新约束；若在锁外执行，仍不得发布后来推进的本地提交。

冲突返回可重试 busy，不定时强占，残留只在确认无持有者后手工处理。预览不创建锁或其他持久状态；apply 持锁重算。

普通受管写入不得推进含未最终化 candidate 的注册空间分支或从其派生新工作分支；允许该候选的显式刷新/最终化、由 Wopal-Delivery-Branch 精确定位的原隔离源分支返工与 worktree.create(reuse=true) 安全重新挂载。

space.init 检测 .wopal 处于合法验证分支或注册分支存在未最终化候选时拒绝 repair/relink 等破坏性操作，明确提示现状，不自动切回或备份重建；其他改变同一工作视图的写操作也须保护验证现场。

原生 Git 不受应用锁强制约束，主控禁止并行触碰同一资源；服务使用预期 SHA、工作树与装配快照重验及条件回滚，不能覆盖意外推进的 refs。两仓库部分失败按上述恢复合同处理，清理仅由主控明确要求后执行，保护其他 ref、未跟踪或子仓库内容。

## Delivery boundary and technical basis

4 以现行合法流程独立发布 SDK，不在当前空间切换 Graph；5 提供新 CLI 并移除旧 EVO 生命周期命令及独立 CLI Capability Protocol，6 使用保留的原有 CLI 版本完成自身最后一次旧交付，再启用新 Proposal 与本体 Direct（启用前完成运行态忽略规则）；7 使用新 CLI 补齐普通项目及 Plan 路径。

新 API 只接受新契约，不读取旧 Graph、不提供迁移/导入、历史格式解析或旧生命周期接口。`df.status` 在新 Graph 尚未创建时只返回空快照，不写文件；首次合法 `df.create` 创建新 Graph。损坏或不支持的现有新文件明确拒绝，保留原字节，不自动重建。

启用、停用旧消费者及手工转换由 Agent 按下游交付 SOP 负责，不另建迁移状态机；启用前核对共享本体的真实候选/refs、停止旧写入，不允许同一工作双权威。存量由 Agent 在新机制可用后按真实授权、Task、工作树/版本及有效证据手工登记；旧文件与工作成果原样保留直至安全转换。4 不以 5–7 已完成为发布条件。

关键可行性依据是现有 EVO 的真实 Git/稀疏实现（CLI `space-evo-working.ts`、`space-proposal.ts`、`space-evo-switch.ts`）及 WopalSpace 现有 `setup/lock.ts`、`space/snapshot.ts` 和公开 local Worker。

隔离 Git fixture 已验证候选标记在 HEAD、祖先及其他 ref 上可读、正式 sibling commit 不含候选祖先、旧 SHA 比较更新拒绝、只读扫描不改现场；两个进程复用现有文件锁验证同 revision 竞争只有一个写入成功。旧 EVO 候选/归档/部分失败恢复等关键 12 项回归在显式隔离 Git 身份后通过。

这些验证仅证明底层机制和复用路径，不等于新增 SDK 已实现或完整旧套件通过。具体错误映射、生成客户端、跨仓库恢复、真实 local/HTTP 及发布产物按以下验收覆盖；对现有未通过/尚未运行的测试如实定位并完成相关风险验证，不把文档检查当运行证据。

### Code implementation and design-document delivery

本提案的交付物是 Ellamaka 内真实可运行的代码、自动化测试、生成 SDK 和对应现状文档，不是仅完成接口声明或设计文档。按项目 AGENTS.md 与共享 testing.md、df-implement/df-implement-review 的质量契约执行：在 private WopalSpace 实现四个新增领域和本体安全操作，复用既有 Git、稀疏、装配及锁机制，接通真实 Public Platform HttpApi handlers、统一错误映射、operation catalog、OpenAPI、generated SDK client/types 和 self-contained local Worker；实际公开入口与业务实现同源，不以 mock、占位返回、手工编辑生成物或未发布 private dependency 充当交付。旧 CLI 和技能的删除、迁移及适配留给 5–7。实施覆盖全部 15 项接口和受影响既有 sync/init/capability 的安全回归，按 testing.md 选择能证实真实风险的最低成本验证层；发布验证以 clean-install 的 SDK 制品为准，CLI SEA 端到端消费由 5 验证。

同一正式交付在代码和验证结果确定后更新本项目 `DESIGN.md`（模块导航/职责）、`DESIGN-wopalspace.md`（业务域与操作契约）、`DESIGN-wopalspace-ontology-sync.md`（同步/锁与候选边界）、`DESIGN-ellamaka-sdk.md`（公开接口、错误、HTTP/local 及生成契约）、`DESIGN-distribution.md`（SDK 独立分发及业务归属）；按实际复杂度使用或扩展对应子 DESIGN，保持单一事实归属，相关 GLOSSARY（若存在且术语变化）及适用项目/模块 AGENTS.md 同步真实长期约束。只记录已经实现并验证的现状，不提前将 proposed 内容写为 Active，不更新其他项目现状 DESIGN。执行项目质量门禁、适用 docset/Proposal 校验与全交付基线 `--check-sync` 检查；独立实施评审须核查目标→代码/测试→现状 DESIGN/规约的双向一致性及真实证据，不能以结构校验代替行为验收。实际用户验收和完整交付后按 dev-proposal 合法迁移本提案；具体实施组织和任务安排待用户选择 Direct/Plan 后确定。

## Design Decisions

下列记录保留已经确定的高影响选择及理由；具体行为以各领域契约为准，不另建 ADR 或决策台账。

- **业务能力归 Ellamaka，CLI 只是 SDK 消费者。** 不把独立 CLI Capability Protocol 演进成第二套服务 API；否则每个调用入口都需同步业务定义、错误及版本。公开 HttpApi/OpenAPI 与 SDK 统一，HTTP 与 local 共享业务实现，CLI 和未来应用可以独立迭代。
- **Agent 和技能拥有流程，DF 只拥有 Graph。** 不移植旧 Python/EVO 状态机，不建设工作流引擎。Graph 的四状态、依赖和结构校验是事实一致性保护，不是自动审批或执行；用户的实际批准及主控的事实核验不能由机制代替。
- **以一次独立交付为节点，而不是以 Proposal、Plan 或 Task 为节点。** 设计可分次交付，多个 Plan 也可能共享同一 Git/验收边界；如果按 Plan 建交付节点，会重复验收或造成共享交付依赖死锁。Direct 同样可以记录交付，无须虚构 Plan。
- **活动 Graph 使用单文件、整体 revision 和原子变更。** 节点、依赖及组的有效性必须共同判断；独立记录 revision 或逐字段写入会留下中间不一致。当前仅需要空间本地活动记录，以现有文件机制解决竞争足够，不建设数据库或分布式协调。
- **统一查询而不复制领域写操作。** GitHub 已拥有 Issue；文档已拥有 Plan、Proposal 和 Task 定义；Git 已拥有提交历史。新的查询及 Graph 关联解决可见性问题，不引入重复 CRUD、索引权威或历史数据库。普通项目 Git 沿用原生工具。
- **保留本体专有安全操作，去除旧生命周期耦合。** 普通 Git 无法替代本体稀疏装配、验证切换、两仓库失败恢复等必要行为；整体重写会丢失已验证安全语义。只迁移必要确定性业务，提案与工作流仍由技能负责。
- **候选的权威身份归 Git，不归 Graph。** 仅凭活动 Graph 或 Proposal 状态不能防止未最终化提交从其他入口进入共享历史；Git 标记和精确 ref 检查可以保护实际提交链。候选替换仍受精确版本和其他引用约束，正式提交不改写；直接实施或原生 Git 的风险仍由用户授权和主控纪律约束。
- **不提供旧格式、状态或命令兼容层。** 新 Graph 独立初始化；历史和真实工作保全，仍需继续的任务由 Agent 手工核对并登记。这样避免维护双权威、迁移状态机和旧格式识别器；代价是启用前须进行一次明确的人工切换及现场核对。

## Acceptance criteria

1. 经真实 SDK 四个 DF 操作完成本体 Proposal 与普通项目 Direct/Plan 节点的记录闭环；模块无评审、Git、文档、Issue 写入或清理副作用，Direct 无虚构进度；状态、Task、边、组及来源一致，过期更新、非法转换和依赖拒绝不改 Graph。
2. 并发 Worker/HTTP 更新不丢进度，读到完整快照；done 节点安全退出，授权放弃不伪造交付、不放行未满足依赖、不删除产物。候选改变时旧证据不能作为同版本证据；Git 成功而 Graph 写失败可核对后补记录。 重复创建、显式字段清除、追加 Plan/Task、空 plan 拒绝进入 implementing/done、候选/授权变化和非法来源变更均有可观测回归；Graph 不被误提交。 验证证据引用与实际候选/授权版本的结构匹配、原子清除失效证据、Task 引用唯一性及关联一致性；Direct 无需虚构 Plan/Task、集成或文档改动。 验证验收候选与最终交付源相同、纯文档收尾有精确版本核对依据、来源不一致且缺少依据三种 done 场景；路径非规范形式拒绝，同规范工作区冲突，DF 不执行证据 Git/GitHub/Plan 正文查询，Task 合法调整不引入新状态机。
3. 项目 Issue list/view 定位真实项目 repo，跨仓库同号不混淆、无空间 repo 回退；本体不作为 Issue 来源；远端失败显式呈现。Plan/Proposal 查询真实文档与 Graph 关联、历史和歧义，所有查询只读，无新增 CRUD。 隔离 fixture 覆盖历史无格式标记文件跳过、新格式损坏报错、嵌套项目和多 product 同名、有限远端分页排除 PR、不支持 host、扁平 SDK 参数不冲突。 验证 repository 字符串 GET query 与结构化响应，lifecycle=implemented 排除 archived，作用域/branch 非法组合拒绝，重复文档身份不得去重吞掉歧义；有限分页在空匹配页/远端批量上限时仍返回有效 continuation。
4. 复用 EVO 的真实隔离 Git/稀疏 fixture 验证 worktree、commit、switch、integrate 及候选最终化：正常与显式先集成验证、拒绝错误 ref、候选已被引用/目标推进、未跟踪/脏区、新资产装配、两仓库部分失败及安全重试；不降级为裸 Git 合并或重复写入，不自动同步、贡献或清理。 验证候选返工删除文件、原隔离分支重新挂载、已有有效装配选择保全、部分失败标准错误及重复恢复；验证非法 slug/trailer、验证视图下 space.init 拒绝且现场不变。 正常 final squash 后无需 discardUnmerged 即可安全删源分支，只有 candidate 或新增未交付提交时拒绝；文档及已有能力内部文件正常提交、隔离分步新增能力、正式交付完整性检查、预暂存拒绝且保留无关未暂存修改。首次创建双基线不一致拒绝，finalize 允许相同 sourceCommit。部分失败 fixture 覆盖根状态未写及已写未提交两种结果、响应丢失后凭原请求/真实 Git 基线/磁盘摘要恢复、重读当前摘要后重复恢复 unchanged、并发修改状态或无法证明提交身份拒绝。
5. 真实 Git fixture 通过公开 space/ontology sync 的 preview/apply 验证 candidate 位于 HEAD、历史中间、其他分支或 merge ancestry 时拒绝；candidate 已进入 main 也不再分发，本地合并、推送及写入前拒绝，index、sparse、装配文件和用户内容保持不变（必要远端 fetch 的 ref 更新须受控并如实报告）。正常 final 可同步，正式化后不含 candidate 祖先；并发集成/同步竞争、过期 SHA、锁残留和其他 ref/worktree 引用均可观察且不改写他人历史。Fork/Clone 的本地进化与同步均可用，Clone 保留 local-only 提交且无上游 push/贡献；Fork 现有授权与同步语义不退化。普通项目 Git 不进入 SDK，不默认 push。 验证异步锁持有至真实写入结束、共享本体不同空间串行化、锁外无关步骤不覆盖已改变 refs。 验证慢 fetch 受控持锁、超时或 busy 安全退出并报告远端 tracking ref 事实，锁外纯读取不阻塞无关写操作，实际 push 使用已核验 SHA，后续分支推进不改变发布对象。
6. 真实 HTTP、local Worker、生成客户端与可发布 SDK 同源；注册空间约束、稳定错误、权限和无副作用查询符合既有合同。新 Graph 独立初始化，损坏或不支持的格式明确拒绝且零写入；旧文件不被新 API 读取、转换或覆盖。手工转换与新旧入口停用由技能/Agent 执行，不建立双权威。 15 项生成 method/identifier 与总表逐项相符，真实 HTTP/local 的 query 编解码、稳定 code/HTTP 状态映射、无 Runtime 激活、Worker 释放和 SDK clean-install 通过；不依赖后续 CLI 实现。
7. 按 Code implementation and design-document delivery 完成真实业务代码、受影响既有功能、HTTP/local/生成契约、自动化回归及可独立发布 SDK；项目质量门禁和完整交付评审通过。上述 Ellamaka 现状 DESIGN、适用 GLOSSARY/AGENTS.md 随真实交付同步更新，docset/Proposal 及全交付基线同步检查通过；不提前修改现状、不用文档代替代码验收；CLI 和本体源文件不纳入本提案写集。
