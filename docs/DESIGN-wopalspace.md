# WopalSpace Application Domain

> **Status**: Active
> **Updated**: 2026-12-23
> **Parent**: `./DESIGN.md`
> **Parent Architecture**: `../../../docs/products/wopal-space/DESIGN.md`
> **Parent Product**: `../../../docs/products/wopal-space/PRD.md`
> **Scope**: 私有 `@wopal/wopalspace` 应用领域，包括 Setup、Ontology、Space、开发流程记账、Issue/Plan/Proposal 只读查询及受控的产品设置写入。

## Overview and Scope

`@wopal/wopalspace` 是 Ellamaka 仓内私有应用层，将 WopalSpace 业务逻辑集中在同一处。Web Onboarding、Workbench 与 Wopal CLI（`@wopal/ellamaka-sdk/local`）共享同一套业务规则，不各自实现状态机。

| Domain | Ownership & Responsibility |
| --- | --- |
| `setup` | 首次启动 Home 锁定与准备、初始化检查、单任务 plan/execute/progress/cancel、`.setup` 恢复状态、GitHub/Provider 凭据写锁 |
| `ontology` | 本体安装（clone/fork）、注册、本地 Git 与来源链检查（inspect）、远端获取与 PR 查询（refresh）、隔离同步预览/执行、候选能力枚举 |
| `space` | Space 解析、列表、初始化与修复、`.wopal` sparse worktree 装配、受限文件浏览/搜索/扫描、同步、能力选择（include/exclude/archetype） |
| `df` | Flow Graph 交付节点记账：`.wopal-space/flow-graph.json` 领域校验、四个操作、单文件 revision、原子替换与仅 Graph 使用的跨进程锁（[决策](./proposals/implemented/architecture/2026-12-02-unify-development-flow.md)） |
| `issue` | 对注册项目远端执行只读 GitHub Issue 查询，复用包根凭据与请求设施 |
| `plan` | 解析、查询注册项目与 `.wopal` 中的 `wopal-plan/v1` Plan |
| `proposal` | 只读查询项目、本体和产品 Proposal，提供 commit/content 来源版本 |
| `product-settings` | 校验并写入 `$WOPAL_HOME/config/settings.jsonc` 的 `wopal.dsh.web.enabled` 与整个 `wopal.gateway` 对象 |

职责分界：Product 安装、修复与跨产品清单由 Wopal CLI Product 负责；本体演进的工作树、提案和贡献流程由 Wopal CLI 与 ontology-evolution 技能负责；任务进度、Git 执行、评审/审批、Issue/Plan/Proposal 写入由 Agent 和相应技能负责。Ellamaka Runtime 拥有 Session/Agent/PTY/Tool 与 DSH CorePreparation。应用层只提供明确的业务操作，不提供任意配置键修改、文件系统或 Shell 执行接口。

## Architecture

```text
                       @wopal/ellamaka-sdk
                         （统一公共接口）
                                │
             ┌──────────────────┴──────────────────┐
             ▼                                     ▼
     Ellamaka Runtime                     @wopal/wopalspace
 (Session/Agent/PTY/CorePrep)         (Setup/Ontology/Space/Settings)
             │                                     │
             └──────────────────┬──────────────────┘
                                ▼
                      Ellamaka Server Host
```

- `@wopal/wopalspace` 可直接调用 `@wopal/ellamaka-core` 基础服务，无须启动 CLI 子进程；底层 Runtime（ellamaka-core、session、agent、pty、tool）不反向依赖 WopalSpace。
- `packages/opencode` 在 Server 组合根装配两层，并提供官方 App BFF 的会话树与创建位置等投影。

## Public Operations

公共 HttpApi 端点由 `packages/opencode` 挂载、通过 Effect Schema 生成并由 `@wopal/ellamaka-sdk` 发布；传输契约见 [SDK](./DESIGN-ellamaka-sdk.md)。

### Compatibility Contract

- 注册键 `:name` 稳定，`displayName` 仅供展示。Setup/Ontology/Space/Plan/Proposal 列表使用 `{ items, total }`；Plan/Proposal 另含 `offset`/`limit`/`hasMore` 及聚合 `failures`；Issue 列表采用 `{ items, nextCursor, failures }` 游标分页。
- 六个开发流程关联查询从单份 Flow Graph 快照获得 `graphStatus: "ok" | "missing" | "corrupted"`、损坏时的可选 `graphError` 与各记录的 `activeDeliveries`。
- 统一 `PublicError`（`code`、`message`、可选且已脱敏的 `suggestion`）在 HttpApiEndpoint 直接映射，包括 `DF_*`、`ISSUE_*`、`PLAN_*`、`PROPOSAL_*` 错误码及相应 400/403/404/409/500 分类。
- 只读操作不创建 Runtime、不写注册表、不修复文件、不切换 Git 分支或更改 sparse 配置，也不隐式执行 Git fetch。Issue list/view 明确向注册项目对应的 GitHub 仓库发起只读请求，不修改 Issue 或 Git 仓库；其余本地查询不因查询而发起远端刷新。
- 每个写入事务在写前重新验证事实；preview/apply 共享决策逻辑；Space 路径必须经 realpath 限制在注册根内。Git 目标须校验，计划、事件、日志和错误均须脱敏。

### Product Settings

`settings-registry.ts` 与 `product-settings.ts` 提供受控 JSONC writer，原子更新 `$WOPAL_HOME/config/settings.jsonc`，保留注释和无关字段：

- `wopal.dsh.web.enabled`：通过公共 config-v2 写入布尔值，默认 true；Space 配置不能覆盖或写入，变更返回 `restart-required`。
- `wopal.gateway`：仅 Workbench 宿主管理接口整体修改连接对象并协调 Runtime Auth 凭据；`gateway_settings` 不进入通用 Config Plane。
- `wopal.execution.shellEnv`、`wopal.execution.execWritableRoots` 由用户直接维护全局 settings.jsonc，相关宿主入口读取，不提供任意写入端点。

## Interfaces and Contracts

### Setup Endpoints

| Operation | Method & Path | Semantics |
| --- | --- | --- |
| `setup.inspect` | `GET /wopal-space/setup/inspect` | 只读 Home/Ontology/Space/凭据事实与 `.setup/ellamaka.json` 恢复游标；Home 未锁定时仅返回启动阶段事实 |
| `setup.home.select` | `POST /wopal-space/setup/home` | 校验绝对路径（`SETUP_HOME_INVALID`）并在 plan/execute 前 CAS 锁定 Home；已锁定为 `SETUP_HOME_LOCKED`，持久化失败为 `SETUP_HOME_PERSIST_FAILED` 且保持未锁定；正常模式写 Shell 管理块，`WOPAL_DEV=1` 仅进程内生效 |
| `setup.plan` | `POST /wopal-space/setup/plan` | 对 foundation/github/ontology/space/provider 目标计算所需动作及事实 fingerprint |
| `setup.execute` | `POST /wopal-space/setup/runs` | 单宿主并发锁内执行单个动作（`SETUP_OPERATION_BUSY`）；验证计划与 fingerprint（`SETUP_PLAN_STALE` / `SETUP_PLAN_NOT_FOUND`） |
| `setup.progress` / `.events` | `GET .../runs/:runId` & `.../events` | 查询快照或按序号重放 SetupEvent，去除敏感内容；断开事件流不能视为执行成功 |
| `setup.cancel` | `POST .../runs/:runId/cancel` | 设置取消信号并等待原子 Git/文件操作完成提交或回滚，再返回 cancelled/failed/completed 真实状态；不提前发布终态 |
| `setup.complete` | `POST /wopal-space/setup/complete` | 按实时事实复核计划目标（未满足为 `SETUP_INCOMPLETE`），持久化 completed；写失败为 `SETUP_STATE_WRITE_FAILED` |

界面时序与恢复见 [Onboarding](./DESIGN-app.md#onboarding)。

### Ontology Endpoints

| Operation | Method & Path | Semantics |
| --- | --- | --- |
| `ontology.list` | `GET /wopal-space/ontologies` | 列出注册本体与本地仓库可读性，不 fetch |
| `ontology.install` | `POST /wopal-space/ontologies` | reuse/clone/fork 前验证拓扑与装配，之后提交注册信息 |
| `ontology.inspect` | `GET /wopal-space/ontologies/:name/status` | 本地检查 Git 仓、跟踪引用、工作树洁净度及方向性 FlowAnalysis，不访问网络 |
| `ontology.refresh` | `POST /wopal-space/ontologies/:name/refresh` | Git fetch、查询 PR/contributions 并返回最新本地 inspection |
| `ontology.sync` | `POST /wopal-space/ontologies/:name/sync` | confirm:false 隔离预览，confirm:true 事务执行，见 [同步设计](#ontology-synchronization) |
| `ontology.capability.list` | `GET .../ontologies/:name/capabilities` | 枚举候选本体能力，不做 Runtime 权限过滤 |

### Space Endpoints

| Operation | Method & Path | Semantics |
| --- | --- | --- |
| `space.resolve` / `.list` | `POST .../resolve` & `GET .../spaces` | 按 name 或受限目录解析，报告注册与磁盘差异，不隐式修复 |
| `space.init` | `POST /wopal-space/spaces` | 分类 create/reuse/relink/repair，检查快照与类型，物化 sparse worktree 和装配元数据；实例 Core Preparation 单独执行 |
| `space.projects.list` | `GET /wopal-space/spaces/:name/projects` | 枚举已注册 Space 根内的项目目录及 worktree 事实 |
| `space.files.list` / `.read` / `search` / `scan` | `GET .../files`、`.../files/content`、`.../search`、`POST .../scan` | 受 realpath 限制的只读浏览、搜索、仓库/worktree/AGENTS 扫描，不启动 Runtime |
| `space.status` / `space.sync` | `GET .../status` & `POST .../sync` | 报告装配/sparse/准备状态；安全同步共享本体（confirm:false 预览，confirm:true 执行） |
| `space.capability.add` / `.remove` | `POST/DELETE .../capabilities` | 预览/执行能力选择变化（--local 对应 Space include/exclude，否则 archetype 默认层），安全接纳未跟踪的 Space 资产；可选 `section`（开放字符串，默认 ellamaka）仅适用于 plugin，非 plugin 引用携带它返回 PublicError（`capabilitySpecInvalid`），定义见 `packages/wopalspace/src/space/capability.ts` |

### Development Flow and Query Endpoints

下表路径共用 `/wopal-space/spaces/:name` 前缀。

| Operation | Method & Path | Semantics |
| --- | --- | --- |
| `df.create` | `POST .../df/create` | 创建一个 pending 节点；相同重复请求返回当前快照与 alreadyExists，不可变身份冲突为 `DF_NODE_CONFLICT` |
| `df.update` | `POST .../df/update` | 在同一 revision 上原子应用非空 node.patch/edge.add/edge.remove/group.set/group.remove 联合；省略字段保留、显式 null 清除、planIds 整集合替换；不可 patch 的键令整个事务返回 `DF_REFERENCE_INVALID`，不部分应用 |
| `df.remove` | `POST .../df/remove` | 删除已 completed（仅 done）或 abandoned（无出边）节点，连同关联边与组成员关系 |
| `df.status` | `GET .../df/status` | 只读返回快照、匹配及未满足节点 ID；缺失文件表示 revision:null 的空快照 |
| `issue.list` / `.view` | `GET .../issues` & `.../issues/view` | 对注册项目远端执行只读 GitHub 请求，SSH/HTTPS 去重、排除 PR，游标绑定 scope 和筛选条件；错误保留真实类别（`ISSUE_NOT_FOUND`、`ISSUE_REPO_NOT_FOUND`、`ISSUE_AUTH_REQUIRED`、`ISSUE_REMOTE_FAILED`），不因备用凭据改变；代理认证失败为 ISSUE_REMOTE_FAILED 而非 ISSUE_AUTH_REQUIRED |
| `plan.list` / `.view` | `GET .../plans` & `.../plans/view` | 查询注册项目与 .wopal 中直接存放及 done/ 下的 wopal-plan/v1 文档；非该格式的文件在列表跳过，详情拒绝 |
| `proposal.list` / `.view` | `GET .../proposals` & `.../proposals/view` | 只读查询项目、本体、产品 Proposal，提供 commit/content 来源版本；显式分支仅接受已验证隔离 worktree；先按候选路径确认身份再解析，损坏兄弟文档不能隐藏重复身份；默认/全部产品查询保留成功项并逐 scope 返回 failures；显式项目、本体或 productId scope 返回稳定错误 |

三个写入操作 `df.create`、`df.update`、`df.remove` 使用 Graph 专属排他锁，重新读取并比较整个 revision，验证完整候选快照后原子替换文件。忙锁返回 `DF_LOCK_BUSY`，不强占。相同 revision 的冲突返回 `DF_REVISION_CONFLICT`。 `df.status` 仅读取完整快照。读取遇到并发原子替换、首次路径解析未命中时，重新解析随后看到的普通文件，仍拒绝悬空或越界链接。四个操作都不执行 Git、评审、Issue 或文档修改。

六个关联查询每次读取一份 Flow Graph 快照，附加 activeDeliveries（非 done 节点）与 graphStatus；Graph 损坏仍返回实体结果，并报告 graphStatus:corrupted 及 graphError。组合归 Server 边界，Issue/Plan/Proposal 领域不依赖 DF。

## Setup, Core Preparation, and Domain Semantics

### Setup Host Separation & Preparation

- Setup 恢复游标写入 `$WOPAL_HOME/.setup/ellamaka.json`，凭据写入 .env 和 ellamaka/data/auth.json 时使用跨进程锁；在本体安装与 fileHomeSeed 建立 Home 配置和 agents/skills/rules/commands 根之前，不写入 ellamaka/**。详见 [Home 初始化](#home-selection-and-lifecycle)。
- Core Preparation 按实际启动入口独立执行：serve/Desktop sidecar 在 Setup 完成后准备 DSH（global.runtime.prepare，状态 READY/NEEDS_PREPARATION/PREPARING/BUSY/DEGRADED）；space.init 在 .wopal 物化后执行实例准备；ellamaka run 保持 DSH 禁用（[DSH Base](./DESIGN-dsh.md#dependency-closure-and-runtime-ownership)）。实例准备失败或取消不回滚已物化的 Space。

### Ontology & Contribute

- ontology.refresh 汇总本地 contribute/*、远端跟踪分支与 worktree，按分支去重；PR 查询限定精确的 upstream 仓库、origin fork、head 分支和 main 目标，歧义时不猜测。
- 提案编写、PR 创建、评审更新与合入后清理通过 ontology-evolution 驱动原生 Git/gh；ontology.sync 负责收敛 squash/rebase 造成的祖先关系差异，不自动删除贡献分支或 worktree。

### Space Assembly & Capability Layers

Space 身份由注册表、根路径、`space/<name>` 分支、.wopal worktree 和 .wopal-space/space-meta.json 组成。能力装配按共享本体池、archetype 默认、Space include/exclude 三层决定。未跟踪能力文件在明确纳入 Space 分支前保留为用户工作区状态；涉及本体内容及 Space 元数据的跨仓修改先检查前提，再分别写入，部分提交失败报告各仓真实结果，不声称跨仓原子性。

已提交本体树可以使用已注册 Space 的选择计算稀疏范围和插件引用，不修改注册信息或选择。装配计算与插件对齐由 Space 领域复用；[Ellamaka 自身的开发环境](./DESIGN-testing-verification.md#named-development-environments)由项目工具管理。

## Setup Lifecycle

### Setup Ownership

`packages/wopalspace/src/setup/service.ts` 是安装事实、计划验证、单任务执行、凭据写入与恢复状态的唯一业务所有者。`packages/opencode/src/wopal/setup-host.ts` 将 Server 注入的 OntologyService、SpaceService 与 WopalHomeBinding 适配给 createSetupService，因此向导、Workbench 与 CLI 共用实际注册表。

### Product Boundary

Setup 准备 WOPAL_HOME、凭据、wopal-space-ontology、初始 Space 与可选 Provider 认证；引擎闭包就绪是单独的运行时事实。

- .setup 恢复记录只存 version:1、currentStep、steps、errors、completed、startedAt、updatedAt，不存凭据。Home 锁、磁盘文件、GitHub 认证、本体/Space 状态和 Provider 认证等实时事实决定哪些目标仍需执行。
- DSH Core Preparation 的 readiness 在导航时实时求值，不写入 .setup。
- 每个宿主进程同一时间只运行一个 setup.execute，竞争返回 SETUP_OPERATION_BUSY。

### Home Selection and Lifecycle

`SetupHomeBinding`（`packages/wopalspace/src/setup/home-binding.ts`）负责 Home 解析与锁定。

- Home 未在启动时锁定（isWopalHomeLockedAtStartup）时，setup.home.select 校验绝对路径（SETUP_HOME_INVALID），写入 Shell 管理块（`# >>> wopal home >>>`，WOPAL_DEV=1 时跳过），再执行 wopal.rebindHome(path) 与 process.env.DSH_HOME 更新。目录可写性随后在 foundation 目标校验，而非 select 阶段；持久化失败返回 SETUP_HOME_PERSIST_FAILED，Home 保持未锁定，不开始 Setup。
- 启动或 home.select 确认 Home 后，整个宿主生命周期不可改选（SETUP_HOME_LOCKED）。Foundation、GitHub、本体、Space、Core Preparation、Workbench 与子进程使用同一值；页面刷新、重新 inspect 或 Shell 环境变化均不重新选择。变更 Home 需修改持久 WOPAL_HOME 并重启宿主。
- fileFoundation 创建不存在的 Home 并校验可写性；fileHomeSeed 从 `<ontologyPath>/config/settings.jsonc` 读取 ellamaka 块，无损填补 Home 全局 settings.jsonc 的缺失键，并确保 agents/skills/rules/commands 四个共享能力目录存在。

### Space Instance Preparation

space 目标由 SetupHost 委托共享 SpaceService 的 `space.init({ name, root, type })`，创建 Space 目录、.wopal 本体 sparse worktree、初始设置基线与注册记录，验证后标记 Space 已满足。

### Setup Preconditions and Completion

- GitHub 身份按顺序探测：先移除进程继承的 GITHUB_TOKEN/GH_TOKEN 后执行本机 gh api user，避免过期环境 token 掩盖真实 gh 登录；其次验证继承 token（只读，不复制到 WOPAL_HOME）；最后验证 Home .env 中的 token。验证失败才继续下一来源，未经验证的 token 不视为已配置（github.ts、github-credentials.ts）。
- 只有本机 gh 登录可用时才提供并默认选择 fork（origin 为用户 fork，upstream 为 wopal-cn）；否则仅可选 clone。fork 的权限、组织策略、名称冲突或创建失败归 Ontology 步骤，依据实时事实重新计算可见步骤，不伪装认证失败，也不静默降级 clone。github 仅进入 fork 路径的计划（ontology-options.ts、setup-flow.ts）。
- setup.complete 只有 Home 可写、全局 settings.jsonc 含可用 ellamaka 块、本体可读、存在验证通过的装配/worktree Space 且请求的输入都处理完毕时才写 completed:true；否则为 SETUP_INCOMPLETE。运行时 readiness 与产品安装不计入 completed。setup.plan 根据实时事实生成 fingerprint，execute/complete 拒绝失效计划（SETUP_PLAN_STALE）。

### Setup Transport and Recovery

Ellamaka Server 挂载的 Setup 接口归公共 SDK 的 wopalSpace.setup.*；App 经 SetupClient 消费。

Setup HTTP 操作及错误由 [Setup Endpoints](#setup-endpoints) 统一定义。inspect 返回实时 SetupFacts、已满足 goals、state 与 fingerprint；plan 返回有序 actions；execute 运行后可通过 progress 轮询或按序号 SSE 重放 phase、脱敏 message 与终态快照。cancel 对已结束任务直接返回现有快照。Core Preparation 使用独立的 global.runtime.prepare 单任务控制器，返回 ready/degraded/disabled，详见 [DSH](./DESIGN-dsh.md#core-readiness-and-preparation)。

启用 Server auth 时，Onboarding 与 Workbench/WopalSpace API 共享 Basic/会话 cookie 认证；无独立向导账号或 Space IAM。GitHub/Provider token 直接传给加锁的 fileCredentials，不进入 .setup；事件、日志及 PublicError 经 redactSecret 脱敏。

- 实时磁盘、认证、本体、Space 事实优先于持久步骤标记；手动清理或中途失败后由 resolveSetupStep(facts) 恢复。损坏的 Setup 状态只报告事实，inspect 不修复；写入时保留损坏文件并返回 SETUP_STATE_WRITE_FAILED，需用户修复后重试。
- setup.execute/complete 验证计划存在及 fingerprint；失败分别为 SETUP_PLAN_NOT_FOUND/SETUP_PLAN_STALE。
- setGithubToken/setProviderKey 跨进程加锁；已有 .env 或 auth.json 损坏或不可读时返回 SETUP_HOME_CONFIG_FAILED，禁止覆盖不可解析的用户文件。

## Ontology Synchronization

本体仓库同时承载共享能力内容（装配规则见本体的 DESIGN-assembly.md）与 Git 协作历史。上游 PR 经 squash 或 rebase 合入时，`upstream/main` 的树可能与本地 main 一致，却没有对应的提交祖先关系。因此，同步必须独立判断内容差异和历史关系。

同步由 Ontology 领域实现，规定来源链、`historyState`/`contentState`/`requiredAction` 分类、隔离合并投影、执行事务及失败恢复。领域端点见 [Ontology Endpoints](#ontology-endpoints)。

### Source Chain

- Fork 模式（origin + upstream）：先将 `origin/main`（远端 fork）合入本地 main，再纳入 `upstream/main`（中心本体），最后向 `origin/main` 正常快进推送。贡献经独立主题分支向 upstream/main 发起 PR。
- Clone 模式（仅 origin）：`origin/main -> local main`，只读跟踪上游，不存在 fork 镜像或贡献段。

### Synchronization Invariants

Fork 同步完整成功必须同时满足五个 Git 祖先关系与内容约束，不依赖额外同步数据库或账本：

1. `upstream/main` 是本地 main 的祖先。
2. `origin/main` 与本地 main 指向同一提交 SHA。
3. 本地独有内容与提交保留在本地 main 中。
4. 本地 main 的 first-parent 链保留本地推进历史，远端来源以合并提交的第二父提交进入。
5. 引用未变化时重复同步，不生成新提交。

Clone 同步成功保证 `origin/main` 是本地 main 的祖先，并保留本地独有提交。

### Synchronization Interfaces and Contracts

`ontology.inspect` 只读检查本地引用与对象库，零网络访问。`ontology.refresh` 先 fetch 远端，再返回最新 inspection。某个远端 fetch 失败时，不丢弃本地事实，而是返回各远端 `ok | failed` 状态、诊断及 fetch 后 inspection，并以 `ONTOLOGY_REFRESH_FAILED` 标识当前显示的是本地事实（`packages/wopalspace/src/ontology/service.ts`、`types.ts`）。HTTP 与 /local 共享 DTO。

| Segment | kind | Mode | Purpose |
| --- | --- | --- | --- |
| origin/main -> local main | merge | Fork、Clone | 判断远端历史和内容是否待纳入本地 |
| upstream/main -> local main | merge | Fork | 判断中心上游内容合并或历史收敛需求 |
| local main -> origin/main | push | Fork | 判断能否快进推送或须先同步 |
| local main -> upstream/main | contribute | Fork | 仅在上游已成为本地祖先时计算准确的待贡献差异 |

### Synchronization Data and State Model

#### History and Content Classification

每段返回 `OntologyFlowAnalysis`：

- `historyState`：`"same" | "source-ancestor" | "target-ancestor" | "diverged" | "no-common-base" | "unavailable"`，另有 `sourceAhead`/`targetAhead` 提交数（无共同基点时为 null）。这两个数只描述提交祖先关系，不表示待合并文件数或贡献数（`packages/wopalspace/src/ontology/git.ts`）。
- `contentState`：`"aligned" | "changes" | "conflict" | "unknown"`。merge 段通过隔离的虚拟 merge-tree 判断，push 段直接比较树，contribute 段比较相对上游 merge-base 的三点差异。
- `requiredAction`：`"none" | "fast-forward" | "merge-content" | "reconcile-history" | "push" | "contribute" | "sync-first" | "blocked"`。

#### Decision Tables

Merge 段：

| historyState | contentState | requiredAction |
| --- | --- | --- |
| same / source-ancestor | aligned | none |
| target-ancestor | aligned / changes | fast-forward |
| diverged | aligned | reconcile-history |
| diverged | changes | merge-content |
| diverged | conflict | blocked |
| no-common-base / unavailable | unknown | blocked |

Push 段（local main -> origin/main）：相同提交为 none；origin 是本地祖先时为 push（即使树一致，仍需收敛镜像祖先关系）；本地落后或分叉时为 sync-first；无共同基点或不可用时为 blocked。

Contribute 段（local main -> upstream/main）：只有 upstream/main 已是本地祖先时，三点差异才能给出准确的 changes（contribute）或 aligned（none）。否则（例如上游 squash/rebase 合入后尚未同步），contentState 为 unknown，fileDiffs 与 conflictFiles 为空，requiredAction 为 sync-first。

### Sync Transaction and History Rules

#### Preview

`confirm: false` 在隔离的临时对象存储中运行，不修改本地/远端引用、index、worktree、FETCH_HEAD、原对象库或贡献工作树。多阶段预览将第二阶段（upstream/main）投影到第一阶段（origin/main）的候选提交上，而非原始 main。

#### Apply

`confirm: true` 在首次写入前重新校验注册身份、工作树洁净度及是否存在 merge/rebase/cherry-pick/revert 等进行中操作；先 fetch 所需远端，失败返回 `ONTOLOGY_SYNC_REFRESH_FAILED`（`packages/wopalspace/src/ontology/sync.ts`），不继续合并。

1. 以本地 main 建立隔离候选，先执行 origin/main 阶段，再在候选 HEAD 上执行 upstream/main 阶段（Fork 模式）。
2. 任一阶段冲突或受阻，丢弃候选，本地 main 不变。
3. 候选完整成功后，原子推进本地 main，再正常非 force push 至 origin/main。宿主当前在其他分支时，不切换用户 HEAD。

#### Formal Git History & Step Result Contract

- `skipped`、`fast-forwarded`、`pushed` 不产生合并提交。
- diverged 且内容有变的 `merged` 每阶段至多产生一个提交（`sync(ontology): integrate origin/main` 或 `sync(ontology): integrate upstream/main`）；内容一致的 `reconciled` 每阶段产生一个仅闭合祖先关系的提交（`sync(ontology): reconcile origin/main history` 或 `sync(ontology): reconcile upstream/main history`）。
- Origin 与 upstream 阶段分别成提交，不使用 octopus 合并或虚构凭据提交，也不将临时 worktree 名、分支、PID 或 UUID 写入提交说明。
- `SyncOutcome`/`SyncStep` 的状态为 `"skipped" | "fast-forwarded" | "merged" | "reconciled" | "pushed" | "conflict" | "failed"`。reconciled 显式携带 `fileDiffs: []`，展示为历史收敛而不是“合并 0 个文件”；非冲突失败须明确前序本地阶段是否已落地。

## Data and State Model

| State / Resource | Owner | Storage / Truth Rule |
| --- | --- | --- |
| `$WOPAL_HOME/.setup/ellamaka.json` | setup | 恢复游标（version:1、currentStep、steps、errors、completed、startedAt、updatedAt）；实时事实优先，不存凭据 |
| `$WOPAL_HOME/.env` 与 ellamaka/data/auth.json | fileCredentials | GITHUB_TOKEN / Provider API key（type:api、key）受锁原子写入，事件及日志脱敏 |
| `$WOPAL_HOME/config/settings.jsonc` | Host settings / product-settings | wopal.dsh.web.enabled、wopal.gateway、wopal.execution.* 的权威 JSONC；fileHomeSeed 首次从本体设置填补缺失键 |
| 本体注册表与仓库 | ontology | 本地注册 JSON 和实际 Git repo（origin/upstream） |
| Space 注册表与 `<space>/.wopal` | space | 注册信息、sparse worktree、.wopal-space/space-meta.json |
| `<space>/.wopal-space/flow-graph.json` | df | wopal-flow-graph/v1 单份交付快照，整体 revision、专属锁及 flow-graph.json.* 原子临时文件。SDK 只读写快照；主控按 dev-flow 在空间根仓库提交 Graph 正文，锁与临时文件不提交 |
| 用户共享能力根 | fileHomeSeed | `$WOPAL_HOME/{agents,skills,rules,commands}`，首次初始化确保存在 |
| Setup 活跃计划及运行缓存 | createSetupService | 内存单任务锁，plans 与已结束 runs 最多保留 MAX_RETAINED=64 项，支持活跃宿主短时重连 |

## Business Rules and Failure Boundaries

1. Setup、Ontology 与 Space 业务归 @wopal/wopalspace；Product 与 Evolution 仍归 Wopal CLI；Runtime 不反向依赖 WopalSpace。
2. Setup 写操作要求锁定 Home（SETUP_HOME_UNCONFIRMED）及有效 fingerprint（SETUP_PLAN_STALE）；锁定后不可重选（SETUP_HOME_LOCKED），持久化失败保持未锁定（SETUP_HOME_PERSIST_FAILED）；完成操作未满足目标或写盘失败分别返回 SETUP_INCOMPLETE、SETUP_STATE_WRITE_FAILED。
3. inspect/list/search/scan/status/capability.list 与同步预览不隐式 fetch、改 Git 或修复磁盘；Issue 查询只读访问 GitHub，其它本地查询不自动刷新远端。
4. 所有 Space 文件及项目操作经 realpath 阻止逃逸；.wopal-space 与 flow-graph.json 在读/替换前解析符号链接，Graph 越界或悬空链接为 DF_REFERENCE_INVALID；Proposal scope 根在执行 Git 前验证。错误、进度与快照不得泄露凭据。
5. 跨仓能力操作部分失败时分别报告真实提交结果，不破坏装配状态或删除用户未跟踪文件。
6. DF 只记账，Git 成功而 Graph 写失败时由调用方重读真实结果再补记，不重复集成。
7. DF 在完整候选快照上校验不可变身份、合法状态转换、评审范围变化时清理结论、done 锁定、direct 禁止 planIds、plan 在 implementing 前至少有一个 Plan；验证不修改存储快照。
8. Worktree 身份基于真实目录：普通文件、逃出 Space 根、项目或本体身份别名、活跃目录重叠、同一项目重复分支均不可接受；DF_REFERENCE_INVALID 用于无效引用。DF 只校验，不创建或切换 Git worktree。
9. 查询分别读取各权威领域并在 Server 组合边界关联，不能创建第二份项目/Plan/Proposal 权威信息，不获取 Git 写锁、不 fetch、不 checkout。单个 scope 无法扫描时报告自身失败，不中止聚合，也不能将无法读取当作文档不存在。
10. 内容一致与历史祖先关系独立，不能因树相同而把 reconcile-history 变成 none。
11. Fork 同步只有 upstream/main 已进入本地 main 祖先链，且 origin/main == 本地 main 时才完整成功。
12. 待贡献差异只在上游已进入本地祖先链后有效，否则返回 unknown/sync-first。
13. 同步禁止 reset、force push 或重写历史；远端并发更新导致 push 被拒时保留已安全落地的本地提交，并明确报告部分成功，供幂等重试。
14. inspect 与 preview 对宿主仓库零写入；apply 遇到脏工作树或进行中的 Git 操作时在事务修改前失败。
15. 冲突与失败不得触碰用户贡献分支或工作树；贡献清理另由其所有者处理。
