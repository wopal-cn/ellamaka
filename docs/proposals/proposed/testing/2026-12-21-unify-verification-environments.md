# Ellamaka 统一验证与隔离开发环境

Status: proposed

- **Class**: testing
- **Created**: 2026-12-21
- **Review**: PASS — 2026-12-21
- **Verification**: PENDING

## Problem

Ellamaka 已有静态门禁、分层测试与 CI，但验证命令分散，缺少统一执行入口。现有开发脚本仍默认使用真实用户环境，导致每次隔离验收需要重复搭建环境，尤其不利于跨 worktree 和本体插件的反复验证。当前开发脚本已经积累了长期使用的功能，直接替换其实现容易影响已有工作。

本提案在 Ellamaka 仓库内统一设计自动化验证与可长期复用的隔离开发环境，向空间内 Gateway、Bot 的使用方式靠拢。

## Design Basis

- [现行验证设计](../../../DESIGN-testing-verification.md)及[既有测试质量与 CI 决策](../../implemented/testing/2026-11-26-test-quality-and-ci-hardening.md)：保留已经有效的静态质量门禁、测试隔离规则及 CI 覆盖；调整验证入口和组织方式，不提前修改现时 DESIGN 或已实施记录。
- [Ellamaka 主设计](../../../DESIGN.md)及[工程守则](../../../../AGENTS.md)：保持 WOPAL_HOME、空间探测、插件加载和脚本与包的职责边界。
- [空间与 Setup](../../../DESIGN-wopalspace.md)、[配置](../../../DESIGN-config-engine.md)、[Desktop](../../../DESIGN-desktop.md)、[DSH](../../../DESIGN-dsh.md)：复用现有注册、装配、配置和跨进程保护契约。本次仅为命名开发入口新增固定 Home 及独立 Desktop 用户目录，不改变正式版和旧入口的 Home 选择、用户目录、Setup 或 DSH 迁移语义。
- [本体装配设计](../../../../../../.wopal/docs/DESIGN-assembly.md)与[本体分发设计](../../../../../../.wopal/docs/DESIGN-distribution.md)：保留独立能力池、注册空间分支和稀疏装配契约；候选检出是隔离环境内明确、暂时的验证操作。
- [空间测试规则](../../../../../../.wopal/rules/testing.md)：按改动影响选择最低成本的充分验证，自动化与真实环境验收分开。

## Proposal

### 自动化验证与隔离开发的职责

同一提案内设计 L0–L3 自动化验证的统一入口、显式选跑、现有门禁及 Playwright 隔离修正，以及 L4 固化隔离开发和验收环境。自动化测试使用每次独立的测试资源及受控替身，不使用日常 dev 环境或真实模型。需要真实模型的专项验证仍只使用确认免费的本地 spark-auto，不回退收费模型。

### 统一自动化验证入口

验证层级保持为 L0 静态检查、类型检查与质量门禁，L1 单元测试，L2 集成测试，L3 自动化端到端测试，L4 真实隔离开发环境验收。Agent 阅读提案验收条件、实际改动、依赖关系和相关业务契约，主动选择充分且成本合理的验证目标；程序负责执行明确选择的检查，不根据 Git diff 自动推断业务影响，不建立路径到业务场景或测试文件的映射表。影响范围无法局限、涉及共享验证基础或跨包契约时扩大到相应的多包检查或全量验证。技能说明选择原则及例子，现有空间测试规则和项目门禁仍然有效。

统一入口为 `scripts/ci/verify.sh`，薄壳调用可测试的执行逻辑：

| Command | Behavior |
| --- | --- |
| `--list` | 列出支持的命令、测试包及分层组合、全量检查内容和必要环境准备。 |
| `gate` | 执行现有 L0 全仓质量门禁，包括 lint、format:check、typecheck、CSS 及测试隔离检查；不自动修复或修改基线。 |
| `check --package <name> --layer <unit\|integration\|e2e>` | 执行显式指定的包和测试层级，支持现有 runner 的 all 语义；不隐式执行其他层级或 gate。 |
| `e2e` | 执行现有 Runtime 和 App 端到端测试，使用独立受控环境。 |
| `full` | 执行现有全量自动化检查，包括 gate、门禁自身测试、所有包的 test:ci、根脚本测试、测试顺序隔离、DSH 冷进程回归、端到端测试及适用宿主的 DSH 工具测试。 |

复用现有 Bun 包脚本、根分层 runner、Turbo 任务及 Playwright，不另建测试框架。包名和层级以实际支持的运行器和脚本为准；不支持的显式组合报错，不静默跳过或以零用例冒充通过。没有纳入根分层 runner 的包仍保留自身的测试入口与 test:ci 覆盖，不因引入统一入口减少既有测试。调试单文件或单用例直接使用现有包级命令，不增加统一入口的转发参数体系。执行输出应说明实际运行的命令、目标、候选身份、结果及未覆盖项；部分验证通过不代表全量通过，局部测试、未提交工作区调试与正式候选交付证据明确区分。保留现有提交钩子及密钥扫描，不增加基于交付基线自动决定场景的机制。

CI 夜间和手动任务与本地验证复用同一检查执行逻辑，允许 CI 按现有 checks、slow、e2e 作业拆分；保留现有 OS 专属准备、DSH 系统沙箱探测、依赖安装和全部有效覆盖。现有 `bun run ci:local` 保留为兼容入口，复用全量验证逻辑并承担所需环境准备，不再维护第二套检查清单；宿主不支持的检查明确标为未验证，不把跳过当作通过。禁止利用缓存结果、增加重试、跳过用例或放宽质量门禁制造通过。

执行契约：`--list` 仅读取实际支持的包、层级与全量检查定义；非法参数或缺失依赖不得返回成功。gate/check/e2e/full 在入口所属源码 checkout 内运行，使用明确的测试资源；检查失败为 FAIL，前置条件缺失或无法运行的必需检查为 BLOCKED，仅客观不适用的检查为 N/A 并说明原因。只有选定范围内所有必需检查完整执行并通过才返回 0，输出 PASS/FAIL/BLOCKED/N/A、实际执行项及 Not Verified；不得把未执行或缓存命中当作新通过证据。full 不含 L4 或历史审计；交付基线到候选的新增敏感内容仍按现有密钥扫描工具单独检查，不用 Git diff 推断验证场景。合入后按空间测试规则在实际集成提交运行 full，未通过不得收尾；可复用同一候选及相同环境的可信证据，不重复无意义验证。保留已有 Linux DSH 沙箱准备与 macOS 宿主探测，在适用宿主执行所需检查，不允许因执行环境缺少权限而把必需检查降为 N/A。

移除现有 ci:local 在 macOS 受限沙箱内通过 launchctl submit 自行脱离沙箱重跑的分支。verify.sh full 与兼容入口 bun run ci:local 复用同一宿主能力检查；所需系统沙箱无法建立时报告 BLOCKED、非零退出及缺失条件，由 Agent 按空间规则显式申请必要宿主权限，或由用户从正常终端执行。不使用 launchd 或其他进程启动方式规避当前执行权限，也不将真实宿主测试降为 mock、跳过或无沙箱运行；不影响无需该宿主能力的局部检查。

### 自动化测试运行隔离

保留现有 Home preload、TISO 规则、包级隔离夹具及运行器约束。修正 App Playwright 的固定端口、局部运行复用已有服务器及 CI 自动重试：每次运行分配独立临时资源和实际回环端口，禁止连接其他测试、日常开发或生产服务；前端使用本轮指定的实际测试地址，mock 路由及代理目标同源配置，不让未处理的请求回退到真实模型或其他 Runtime。仅需要浏览器受控替身的用例不为此启动真实后端。默认不复用现有服务器，CI 与本地均不自动重试失败用例。报告、JUnit、trace、截图及失败日志按运行独立保存，临时进程及资源按归属清理；报告入口读取本次明确的报告目录。失败保留诊断证据，不污染源码工作区或覆盖并发运行报告。保留现有 Playwright 和 Runtime E2E 的有效业务覆盖，验证共享端口占用及并发运行时仍各自隔离。

验证运行资源由当次执行所有，使用空间临时目录或现有测试夹具的仓外临时根，不放入日常 dev 环境；所有新增或受影响的结果目录按运行隔离。端口分配后以实际绑定及就绪事实为准，冲突时重新分配或明确失败，不接管占用者、不自动连到其他服务。浏览器保留失败 trace，即使 retries=0 也能取得诊断证据。启动真实子进程的测试使用独立进程组或生命周期范围，提供独立于被测 stop 的清理路径，结束时核实无残留，清理失败导致本轮失败。

### 命名隔离开发环境

新的 `scripts/dev.sh` 采用与空间其他项目一致的命名环境模式。环境状态独立于源码 checkout，保存于 `.wopal-space/envs/ellamaka/<name>/`，默认环境为 `dev`。隔离环境拥有独立 WOPAL_HOME 和测试空间，切换待验 worktree 不需要重建私有环境，也不污染真实用户 Home 与主空间本体。新环境默认接入 Wopal Gateway 项目的 `dev` 环境，而不是正式 Gateway。

环境目录固定为：

```text
.wopal-space/envs/ellamaka/<name>/
├── wopal-home/    # 共享配置、会话、数据库及 DSH
├── space/         # 独立测试空间
├── desktop/       # Electron userData
├── logs/          # 按服务存放开发日志
└── runtime/       # 进程身份、端口及源码归属登记
```

Web、Desktop 与 TUI 共享本环境的 WOPAL_HOME 和测试空间，各服务进程、日志及监听端口独立管理。服务监听端口自动分配，避免跨环境冲突；不引入额外的配置层或常驻状态管理器。

环境根由 Ellamaka 仓库的所属实际空间确定，而不是由调用者当前目录、待测空间或继承的 WOPAL_HOME 决定；同一项目所有已注册源码 worktree 解析到同一环境根。无法确认所属空间或目标路径归属时拒绝，不在任意目录自动建立环境。环境名沿用 Gateway 的合法名称规则：首字符为 ASCII 字母或数字，后续允许字母、数字、下划线、连字符；不能利用大小写别名或符号链接将两个名称指向同一环境，身份按实际路径核验。环境名仅是开发环境标识，每个环境的独立 Home 内使用相同的测试空间名 dev-space。

### 环境初始化

`dev.sh init` 显式初始化选定环境，不启动服务；首次执行 web、desktop 或 tui 时，如果环境尚未初始化，则自动完成相同的初始化流程。首次初始化创建独立目录、安装本机来源的完整本体 clone、装配测试空间、生成默认 Home 配置和 Gateway 开发连接，复用已有本体安装、Home seed 和空间装配能力。重复执行 init 只检查并补齐缺失的基础设施，不覆盖已有设置、会话及用户数据，不自动同步本体或切换分支。正常启动直接复用已初始化环境，不重复运行空间装配维护；初始化失败保留已完成的数据和诊断信息，修正问题后可安全重试。损坏或无法确认归属的已有数据不得被当作缺失资源覆盖。

普通开发环境的初始化目标为可直接进入已装配测试空间，而不是每次重新走交互式 Onboarding：先准备 Home 基础目录、安装 clone 并 seed 配置、创建并注册 coding 类型的 dev-space、写入目标 Gateway 连接，再通过现有 Setup 的实时事实及 completion 契约完成 foundation/ontology/space 必需目标；GitHub fork 和外部 Provider 认证不属于必需目标，不发起登录、不读取真实认证库或写入真实凭据。使用既有 Setup Host 依赖注入边界提供仅适用于本机 clone 的无外部认证上下文，不新增 Setup 公共 API，不直接手写 completed:true 绕过校验。DSH、数据库及其他 Runtime 资源仍由各宿主按既有准备契约初始化；Setup 完成不等于运行服务已就绪。初始化失败时保留部分结果并报告未完成项，不允许部分环境启动普通开发服务；重复 init 只处理缺失项且不执行会退出候选分支的修复动作。已初始化且候选装配完整时 init 只读核对并返回已初始化；需要修复基础设施时提示先恢复注册分支。

命名环境启动明确注入其 WOPAL_HOME、DSH_HOME 及目标测试空间，继承环境中冲突的生产 Home、模型凭据、Runtime 地址及路径覆盖不得污染目标。命名开发环境的 Home 从 Host 启动起锁定，即使尚未完成 Onboarding 也不能选择其他 Home 或写入真实用户 shell profile。复用现有 Home binding 和 Setup 状态契约，未完成的 Setup 仍按实际状态处理，不伪造已完成或复制生产认证；旧开发入口的可选择 Home 行为及正式版不变。专门验证 Onboarding 时另用独立自动化或明确准备的测试资源。涉及真实宿主能力的测试须在适用宿主验证，必要时由 Agent 明确申请所需提权，不由脚本隐式脱离安全沙箱。

固定 Home 的启动契约：新 dev.sh 启动的 Web、Desktop、TUI 均显式传入目标绝对 WOPAL_HOME、WOPAL_DEV=1 及 ELLAMAKA_DEV_HOME_LOCKED=1。WOPAL_DEV=1 继续表示开发态、禁止持久化用户 shell profile；ELLAMAKA_DEV_HOME_LOCKED=1 是仅用于本次进程启动的开发态布尔标记，不是用户配置项。当两标记同时为 1 且明确指定 Home 时，共享 isWopalHomeLockedAtStartup 不再以 Setup completed 作为锁定前提；缺失或无效的指定 Home 在启动时拒绝，不回退真实 Home。Home 绑定与 Setup readiness 仍分开判定，home.select 改选返回既有 SETUP_HOME_LOCKED。Desktop 的实际 Host 环境及 Sidecar 显式保留这组启动参数，不能被 login shell、shellEnv 策略或子进程配置覆盖；其他冲突生产变量按前述隔离边界处理。旧入口不注入锁定标记，正式打包入口不消费命名开发态专用标记；未使用新标记时保留原有 WOPAL_DEV/Home 语义。真实 Agent 从隔离环境发起命令仍使用该目标 Home，不修改启动它的外部 Agent 环境。

### Gateway 接入

首次初始化环境时只读获取 Wopal Gateway 命名环境 `dev` 的已持久化监听地址，按现有全局 Gateway 配置契约写入本环境 `wopal-home/config/settings.jsonc` 的 `wopal.gateway`。Gateway 首次初始化分配端口后通常持续复用，仅端口冲突或显式改端口时可能变化；Ellamaka 不为此建立每次启动动态发现或持续同步机制。已有连接配置不被重复初始化或启动覆盖；端口变化时通过现有 Gateway 设置界面更新。缺少可用开发环境地址时明确提示，不猜测生产地址、不代为启动 Gateway、不复制生产凭证。若需要认证，使用现有隔离 Home 的认证配置流程。真实模型专项验证必须核实当前连接及免费路由，不使用收费回退。

连接对象遵循既有 `{ baseURL: string, auth: "none" | "api-key" }` 契约。权威输入为所属真实空间的 `.wopal-space/envs/wopal-gateway/dev/wopal-home/gateway/config.json`，而不是仅在运行期间存在的 state.json 或当前进程继承的 Home。只读解析 listen.host、listen.port 及实际 JSON 字段 apiKey 是否非空（Gateway v2 配置使用 camelCase），不把原始配置、密钥或其他 Provider 字段输出、复制、持久化到 Ellamaka。apiKey 非空对应 api-key，否则 none；需要密钥时由用户在目标隔离 Home 的既有认证流程配置。baseURL 为明确的回环 HTTP 地址加 /v1（例如 http://127.0.0.1:54484/v1），使用现有 normalizeGatewayURL 契约，不使用 Codex 专用 /codex/v1。端口须为有效的已持久化监听端口；通配监听地址转换为对应回环地址（0.0.0.0 对应 127.0.0.1，IPv6 通配对应 [::1]），非本机回环且非通配的地址或非法端口不猜测替代值，报告配置问题。首次没有可验证的已持久化地址时初始化报告缺失项，修复后可重试；有合法持久化地址但 Gateway 暂未启动时允许环境初始化及非模型调试，明确报告连接不可用。后续使用已保存连接，不隐式更换地址；需要模型的验证须先核实连接确属目标 dev 实例且请求只能命中用户已确认免费路由，无法排除收费回退时不发送真实模型请求。

### 本体候选验证边界

本体能力验证只使用已提交的 Git 版本。待验证的本体能力变更须先提交，不设计未提交内容的复制、补丁叠加或实时插件源码覆盖机制。隔离环境内的本体仍为完整独立 Git 仓库，测试空间仍使用该仓库的真实稀疏装配 worktree，不把外部空间的 `.wopal` 或本体开发 worktree 直接作为注册本体仓库，不共享原仓库的 Git 元数据。

默认初始化遵循正常的空间装配模型：从本机完整来源仓库建立独立 clone，以其 `main` 为基线，创建测试空间自己的 `space/dev-space` 分支和 `space/.wopal` 稀疏 worktree；不默认采用真实空间的 `space/wopal-workspace` 分支。完整能力池始终保持正常的 main 语义，通过本机来源仓库同步更新，不需要将待测提交发布到 GitHub，不向来源仓库推送。

来源由项目所属真实空间的 .wopal 所关联的完整本体仓库确定，校验实际 Git common-dir、完整 main 及仓库身份，不以稀疏目录或开发 Agent 当前 Home 猜测来源。使用本机 file URL 的 clone 模式注册独立仓库，来源只作读取与 fetch，普通 origin push 禁用；不共享 Git 元数据。常规 ontology/space sync 仍按现有 clone 模式及空间维护语义操作隔离仓库，保留其中合法本地提交，冲突时报告并停止，不重写 main 或向生产本体贡献。切换本身不执行空间同步、不把候选提交合入 main。

通过 `scripts/dev.sh [--env <name>] ontology switch <branch>` 切换本体分支。明确请求验证本体开发分支时，先确认该环境全部服务已停止且本体工作树无未提交改动，再更新隔离能力池 main 并获取本机来源的候选分支，按来源已提交版本检出对应的本地待测分支（不移动注册空间分支或将 main 改为候选提交）。候选本地分支存在独有提交、未提交改动、文件碰撞或无法安全更新时拒绝覆盖，不强制重置；报告实际分支与提交。复用 WopalSpace 底层装配函数，以目标分支的提交树解析装配单及有效稀疏范围，结合原有 include/exclude 选择计算临时有效装配，不永久裁剪或改写空间元数据；根据前后装配管理的插件集合对齐本地插件引用，保留无关配置。不得调用会恢复注册分支的完整 space init 流程，不为此修改 Wopal CLI。

切换成功后按正常开发命令启动 Runtime 验证；结束后停止全部服务，通过同一命令 `ontology switch space/dev-space` 切回原注册分支并按其装配重新物化，保留原选择及环境用户数据。切换前后核实分支、提交及工作树状态；失败时安全恢复原装配或报告未恢复的具体问题，不允许以不完整装配启动。status 报告实际本体分支及提交，不另建候选验证模式或状态管理系统。具体运行时加载与异常恢复纳入实施验收。

switch 只接受来源仓库存在的分支或当前环境注册分支，不接受 main（已由完整仓库占用）、任意 commit/path 或歧义引用；返回注册分支时以原本地注册分支为目标，不用来源同名分支覆盖。对候选分支重复 switch 时只安全快进至已获取的来源提交，已同版本则校验装配；来源分支消失、分叉或工作树冲突时拒绝。先验证目标提交的装配定义、有效范围及插件引用；原始 include/exclude 保持不变，候选中失效的选择只在当次计算中忽略并报告，不迁移已有空间骨架或改写 schema 元数据。若候选需要不同空间类型或不可兼容的骨架迁移，则报告不适用于原地候选切换，另用独立验证资源。临时切换前写入环境 runtime 下最小的未完成操作记录（原分支/提交、目标分支/提交及前后装配管理的插件名），成功完成实际分支、稀疏范围和插件配置核验后清除；仅用于中断恢复，不是另一套本体状态。若失败且未恢复，status 报告具体未完成操作，启动拒绝；停止全部服务后可重试原目标或切回原注册分支，按现有状态重新验证，不覆盖用户改动，不保存额外的完整用户配置副本。

普通开发环境是否已初始化与当前是否检出注册分支是不同事实。候选切换成功后按实际检出的候选提交验证装配就绪，不以 space list 的注册 worktree 匹配标志否决已确认的候选，也不修改既有 Setup completed 状态。开发工具负责环境和进程编排；装配计算、插件对齐和 Git 约束继续由 WopalSpace 对应领域复用，通过包内明确的服务边界提供所需能力，不从其他包深导入领域内部实现或将业务逻辑复制到 Shell，不增加面向正式产品的 HTTP/SDK 接口。

正常开发使用既有空间与本体维护命令。临时验证期间项目开发与 Flow 管理仍可使用，空间装配维护暂停：`space init` 会修复工作树并退出候选分支，`space sync --confirm` 会拒绝分支不匹配，`space capability add/remove` 可能修改候选分支；`space list/status` 及同步预览的注册分支信息不能当作候选分支事实。使用 Git 和开发环境状态确认实际检出，不能将注册身份改写为候选分支。验证空间维护命令本身的写入行为时，使用正常注册分支或独立自动化测试资源。

### 项目专用开发调试技能

随本次交付在 Ellamaka 仓库内新增 `.agents/skills/ellamaka-dev/SKILL.md`，必要的细节按需放入同目录 references；不纳入通用本体能力池。项目 AGENTS.md 明确要求涉及 Ellamaka 开发环境操作、调试及验证时加载此技能。技能与开发脚本、验证入口同步维护，不复制通用开发流程技能的职责。

技能须明确区分执行任务的 Agent 所在环境与其验证目标：先核实目标环境名、源码 worktree、测试空间、绝对 WOPAL_HOME、CLI 可执行文件及版本、实际服务地址和日志路径，再执行对应操作。Agent 从真实空间发起验证时，不能依赖当前 shell 默认 Home、CLI 或 Runtime；从目标测试空间工作目录直接运行经核实的 CLI，使用命令级 `WOPAL_HOME=<目标环境绝对路径>/wopal-home` 环境变量，不改变真实 Agent 的全局环境。空间命令按 CLI 现有的工作目录或显式空间名选择目标空间，不以 WOPAL_SPACE_ROOT 替代空间解析。目标环境内运行的 Agent 子进程须继承隔离 Home；使用 CLI 前核对实际环境，避免登录 shell 等覆盖。直接复用 CLI 已有环境变量机制，不增加 dev.sh CLI 包装入口或另建 CLI 环境选择机制。`dev.sh status` 提供实际环境路径、源码及运行服务地址，技能说明 CLI 版本选择、命令示例和检查方法。日常空间维护使用现有 Wopal CLI；其内置 SDK 版本不等于当前待测 Ellamaka 源码，不能用 CLI 的本地 Worker 结果冒充候选 Runtime 的验证证据。查询候选 Runtime 实际加载的技能、规则和工具时，直接使用目标运行实例已有的 /skill、/rule、/tool 等 HTTP API（按现有目录路由和鉴权契约），不经可能另起已安装引擎的 space capability list，不伪造 Wopal 管理的服务登记；涉及 CLI/SDK 联调时按现有独立联调流程处理，不修改 CLI 项目。技能指导自动化显式选跑、服务管理、本体候选切换与恢复、空间维护命令适用边界、免费本地模型验证及验收证据收集，不以技能文字替代工具自身的环境隔离。

### 新旧开发入口过渡

将现有 `scripts/dev.sh` 改名为 `scripts/dev-legacy.sh`，保留原有功能供过渡期使用。新的 `scripts/dev.sh` 独立设计和实现命名隔离环境管理，不在原脚本上叠加另一套环境机制。可复用的既有启动和调试能力按实际职责收编，核心可测试逻辑放在所属 package，脚本入口保持薄壳。旧入口在新机制稳定前继续保留，不在本提案中删除；旧版 Scalar 文档、仅后端和 TUI attach 等特殊组合仍由旧入口提供，不逐项迁入。新入口保留必要的 `--debug` 和 Web/Desktop `--cdp-debug` 调试能力，实际端口由目标环境分配并报告，仅回环监听。同步迁移项目 README、scripts/README、项目及模块 AGENTS（含中文对应版本）、当前 DESIGN 及脚本测试中的开发入口引用，既有旧版行为测试指向实际旧入口，新增测试覆盖新入口，不扩大到其他项目。现有已安装 Desktop 调试入口不变。

### 开发命令

统一命令形式为 `scripts/dev.sh [--env <name>] [--worktree <path>] <command> [options]`；--worktree 仅用于启动与 restart web。启动入口采用 Ellamaka 自身的三个使用场景，不沿用旧入口的 `serve` 命名：

| Command | Behavior |
| --- | --- |
| `web` | 启动当前候选源码的 Web 前后端开发进程，前端 HMR，后端源码变更自动重新加载。 |
| `desktop` | 启动 Desktop 开发环境。 |
| `tui` | 启动 TUI 开发环境。 |
| `init` | 初始化选定隔离环境，不启动服务；重复执行仅安全补齐缺失基础设施。首次启动自动初始化。 |
| `ontology switch <branch>` | 在该环境全部服务停止后，同步完整能力池、切换测试空间本体分支并重新装配；切回 space/dev-space 恢复正常开发。 |
| `stop [web\|desktop\|tui]` | 停止选定环境内的指定服务；省略服务名时停止全部服务，保留持久状态。 |
| `stop all` | 与 `stop` 等价，仅停止选定环境的全部开发服务，保留该环境持久状态。 |
| `restart web` | 仅重启选定环境的 Web 前后端，保持其连接关系；不支持 `restart desktop`、`restart tui` 或 `restart all`。 |
| `status` | 默认列出所有 Ellamaka 命名隔离环境及其运行状态，包括已初始化但未运行的环境；支持 `--env <name>` 查看单个环境。 |
| `logs` | 仅列出选定环境各服务的日志路径，不实现日志查询、过滤或跟随。 |
| `env list` | 列出全部命名隔离环境。 |
| `env remove <name> --confirm` | 显式删除指定隔离环境的全部数据，要求该环境所有服务已停止。 |
| `help` | 显示实际命令、参数和使用示例，不改变环境。 |

除全局只读查询外，未指定 `--env` 的操作默认作用于 `dev` 环境；`env remove <name> --confirm` 以显式环境名为目标。`status` 是全局只读查询的明确例外，不初始化环境、不启动或停止任何进程。不提供跨所有命名环境批量停止的命令；`stop all` 不影响其他命名环境、生产进程、旧版入口启动的进程或其他项目。

全局参数放在命令前；env list/remove 不接受 --env，避免两个环境选择来源。--worktree 不适用于只读查询、初始化、删除或 stop。web/desktop/tui 启动支持 --debug，web/desktop 支持 --cdp-debug（启用时自动分配端口）；未声明的参数、旧 serve 命令及非法组合明确报错，提示实际支持的用法，不偷偷进入旧入口。管理命令非交互：成功退出 0，非法输入、资源归属无法确认、初始化/启动/停止/删除失败退出非零并报告目标及可执行恢复建议。status/env list/logs/help 不创建缺失环境；指定不存在环境的查询报未找到，stop 已停止的既有目标为幂等成功。日志和状态输出不得包含凭据。

### 环境删除

`env remove <name> --confirm` 必须显式指定合法环境名及确认参数，仅删除该命名环境下的 Home、测试空间、Desktop 数据、日志和运行登记等全部数据。要求全部服务已停止；有活跃进程或无法确认进程已停止时拒绝，不代为停止服务。删除路径必须确认为 Ellamaka 环境根目录下的指定真实子目录，不接受路径穿越、指向外部的符号链接或不属于目标环境的目录，不沿链接删除外部内容。删除期间防止同一环境并发启动，不影响源码 worktree、其他环境及生产数据。不额外设计备份、回收站或自动重建机制。

### 环境内服务管理

一个命名环境允许 Web、Desktop、TUI 并行运行，不能将启动模式设计成整个环境的互斥状态。环境级持久状态共享，各服务进程及其日志独立登记；必须支持按服务停止，不因停止某个服务影响其他服务。Desktop 关闭窗口和 TUI 正常退出等原生生命周期继续有效，不要求用户必须经脚本退出。保留既有 PID/进程身份校验经验，管理实际属于本环境的进程及其子进程，不按进程名称或端口盲目停止。沿用产品已有 DSH Home 并发及版本保护，不另建运行时协调系统。

Web 是唯一支持脚本重启的服务。Desktop 与 TUI 正常退出或按服务停止后，重新执行对应启动命令即可，不保存交互终端上下文、不设计自动恢复窗口的机制。

Web 后端与 Workbench 作为同一服务管理；启动需确认两端监听、健康检查和代理指向正确实例，成功后后台运行，前端 HMR 与后端自动重载保持环境身份及连接地址；若重载过程中后端未就绪则显示实际不可用状态。Desktop 后台运行，只有实际窗口/Sidecar 启动成功才报告就绪；TUI 保留前台交互及退出码，运行工作目录为目标测试空间而非源码目录。其他服务的业务工作目录或初始空间选择也以目标测试空间为准，源码模块及构建依赖从目标 checkout 解析。启动时若同服务已运行，不重复启动或隐式重启，报告当前事实；部分启动失败只清理本次创建的进程及监听，保留日志，不停止其他已运行服务。stop 先请求正常退出，再按可靠进程身份有界清理所属残留；身份不明或无法确认已退出时返回失败，保留登记。restart web 先按上述契约停止，再用原源码及原启动选项启动；失败不假报运行、不回退其他源码。

Web 后端采用进程级重新启动而不是进程内热替换：开发工具的 Web 启动入口创建一个随该 Web 服务存续的轻量 watcher，监视目标 checkout 内后端源码、其 workspace 源码依赖及影响后端启动的配置，使用标准文件监视能力合并连续变更，排除 .git、node_modules、构建输出、测试报告、隔离环境及日志等生成/状态目录。不新建通用守护进程或跨环境监督系统。watcher 管理当前 Web backend 子进程，复用现有 CLI serve 的信号清理契约；变更时串行执行停止旧 backend、等待其进程及所属子进程退出和端口释放、确认本实例 DSH 使用租约已释放、以同一 Home/空间/源码/实际端口启动新 backend、核验健康及更新登记。其他服务合法持有的共享 DSH 租约不属于待清理对象；不删除共享锁文件、不绕过产品已有版本保护。前端继续 HMR，代理地址不变，不因 backend 重载重启前端。过程中合并新变更，不能并发创建两个 backend；端口或旧实例身份、清理状态不能确认时停止重载并报告错误，不杀其他占用者、不悄悄改端口。新 backend 失败时保留 watcher 和诊断、标为异常，待下一次源码变更或用户显式 restart web 再尝试，不持续重试至通过。stop/restart web 优先关闭 watcher 的变更调度并等待当前重载停止，再按服务归属清理 watcher、backend 及 frontend，避免停止过程中 watcher 再拉起进程。文件监视、去重及进程细节留给实施，但上述生命周期与端口契约必须可验证。

### 运行登记与并发边界

运行登记由开发工具独占管理，保存于每个环境的 `runtime/<service>.json`，service 为 web、desktop、tui。版本 1 的逻辑字段如下；不另建全局登记库：

| Field | Type / meaning |
| --- | --- |
| version / service | number（1）/ string（web、desktop、tui） |
| worktree / branch / commit | string；真实源码绝对路径、启动时 Git 分支（detached 时为 null）、启动时提交 |
| options | object；实际 debug、cdpDebug 布尔选项，restart web 复用 |
| processes | array；每项 role:string、pid:number、startIdentity:string（可经宿主重新核验的进程启动身份），按需要记录进程组或管理范围标识 |
| listeners | array；每项 role:string、host:string（回环地址）、port:number（实际监听端口）；无监听为空数组 |
| operation | "starting"、"stopping" 或 null；仅表示未完成的管理操作 |

日志路径由环境根及服务归属推导，记录不保存认证密钥和完整进程环境。Home、测试空间及 Desktop 路径由环境根确定，空间注册和用户设置仍由原有权威文件持有。当前运行状态由登记与实际进程、监听和就绪事实计算，不另写一份长期状态真相。记录缺失、损坏或不支持的版本均不能被用作已停止的证明；未曾启动且无未完成操作的初始环境除外。候选切换的临时恢复记录为 `runtime/ontology-switch.json`，包含 version、from（branch/commit）、to（branch/commit）及按配置区段记录的前后受管理插件名集合，仅在切换未完成时存在。

web.json 的 processes 记录 watcher、backend、frontend 三种实际角色及其可核验的进程身份/所属范围；listeners 记录 backend、frontend 及启用时的调试监听。watcher 存续期间只更新本次 backend 的身份与就绪事实，重载从 operation=starting 开始，在旧实例退出、新实例就绪或明确失败后清除该操作标记；重载按同一环境生命周期互斥及操作登记契约串行协调，不能和 stop/restart 交叉发布登记或持锁互相等待。status 必须区分 watcher 存活但 backend 正在重载或启动失败的情况，不能凭 watcher PID 推断 Web 就绪。

同一环境的初始化、分支切换、服务启动/停止/重启、清理和删除等会修改共享状态的操作使用环境级短期互斥；保护从校验到发布登记的整个变更窗口，不能因环境删除再创建而绕过锁。锁不持有至 Web/Desktop/TUI 全部退出，不禁止同环境不同服务并行运行。不同命名环境不共享进程登记和端口；同一源码 worktree 内共享的 Sidecar 构建产物必须避免并发覆盖，不另建常驻协调器。启动前登记正在创建的所属资源，成功后原子发布实际身份；中断后按真实进程与残留登记检查，无法确认归属时拒绝破坏性操作。status 只读呈现未初始化/初始化不完整、停止、启动中、运行、停止中、异常或身份不明等实际情况及原因；状态损坏不等于已停止。原生退出后可从真实事实识别已停止，不依赖最后一次 stop 写入。

status 输出目标环境名、绝对环境根/Home/测试空间/日志路径、实际本体分支与提交、各服务状态及实际 worktree/分支/提交、可确认的进程身份、监听和调试连接地址；未运行或不可核实的字段明确为空或未知，不以默认端口补值。源码变更可通过 HMR 进入运行态，启动提交不等于正在执行的每行代码均来自该提交；验收记录实际候选及工作区状态。status 不修复文件或启动引擎。

同一命名环境内所有活跃服务必须来自同一源码 worktree。启动其他 worktree 的服务时，若环境内仍有原 worktree 的活跃服务则明确拒绝，提示原 worktree 和停止命令；不自动停止原服务。切换时先停止该环境全部服务，再从新 worktree 启动；环境持久状态继续复用。`status` 展示每个环境实际运行源码的 worktree 路径及分支，不能以调用脚本所在目录推断正在运行的源码。

### 源码 worktree 选择

启动命令支持全局参数 `--worktree <path>`，如 `scripts/dev.sh --env dev --worktree <path> web`。相对路径按调用者当前目录解析；省略参数时默认使用脚本所属 worktree。启动前校验目标实际存在且属于 Ellamaka 同一 Git 仓库的已注册 worktree，使用目标源码及其依赖，不创建、切换或删除 Git worktree，不引入独立绑定命令。`restart web` 重启该环境原有 Web 服务的源码，显式指定不同 worktree 时不得绕过停止全部服务后再启动的约束。

服务登记保存在命名环境内，不依赖源码目录存续；记录启动时真实 worktree 路径、分支和进程身份。`status` 与 `stop` 可从任一可用 Ellamaka worktree 调用，管理目标由环境名确定；原源码目录缺失时显示缺失状态，仍可基于可靠进程身份停止已登记的残留服务。身份无法确认时报告问题，不误杀无关进程。删除 worktree 前检查活跃开发进程属于未来空间级 `git-worktrees` 流程优化，不纳入本提案。

### 日志管理

命名环境内按服务归档开发日志（`logs/web/`、`logs/desktop/`、`logs/tui/`）。`logs` 仅打印各服务的日志路径，不增加查询、过滤、跟随或独立日志管理系统。`stop [web|desktop|tui|all] --clean-logs` 在确认目标服务已停止后清理其专属开发日志；不带参数时保留日志，不进行交互式清理询问。`stop all --clean-logs` 仅作用于选定环境。停止失败或进程身份无法确认时不得清理该服务日志，启动失败时保留诊断日志；不清除其他服务的日志、用户数据或共享持久状态。

沿用 Core 的 WOPAL_DEBUG_LOG_DIR 开发日志覆盖契约，各服务注入自己的绝对 logs/<service> 路径。仅在未打包、ELLAMAKA_DESKTOP_DEV=1 且使用上述命名环境固定 Home 启动契约的 Desktop，主进程 logging 初始化复用 WOPAL_DEBUG_LOG_DIR，将 Electron 主进程/渲染器的现有按运行归档放在 logs/desktop/electron/ 下；Sidecar 继续使用 Core logger 写入 logs/desktop/。独立的 Electron 子目录使既有日志轮转只处理 Electron 自己的归档，不误删 Sidecar 文件。命名环境缺失或无效的目标日志路径不得静默回退到真实用户目录；旧入口即使设置 WOPAL_DEBUG_LOG_DIR，仍保持原有 Electron 日志路径，打包态忽略新增的开发专用覆盖。DSH 跨服务共享的运行日志保持在本环境 wopal-home/logs/（既有 DSH 路由契约），logs/status 明确标示此共享诊断目录，但按服务 --clean-logs 只删除指定 logs/<service>，包括该服务的 Electron/Sidecar 专属日志，不删除共享 DSH 日志、Crashpad、用户数据或其他服务日志；整个环境 remove 仍删除全部目标环境数据。

### Desktop 开发态隔离

`dev.sh desktop` 向开发进程显式注入 `ELLAMAKA_DEV_USER_DATA=<环境绝对路径>/desktop`。仅未打包的 Desktop 开发模式消费该变量，校验目标为本环境独立目录，并在 Electron ready、日志与存储初始化、单实例锁获取及窗口创建前，通过 `app.setPath` 设置 `userData` 与 `sessionData`。无此参数的旧开发入口及正式打包版本保持现有按 App ID 分配 OS 用户数据的契约，不根据 WOPAL_HOME 自动重定向，不修改系统环境变量或建立软链接。渲染器 HMR、Sidecar 与可选 CDP 端口各自使用实际分配的端口，禁止硬编码 5173 等默认端口作为运行事实。验收须证明不同命名环境的 Desktop 实际并行运行、单实例锁互不干扰，以及用户数据、端口和正式版行为隔离。

新 Desktop 开发入口向 electron-vite 明确传入 ELLAMAKA_DEV_RENDERER_PORT（已选定的十进制端口），仅在命名开发启动时应用 renderer.server.host=127.0.0.1、port 为指定值、strictPort=true；无注入的旧入口保持现有默认行为，不影响打包构建。Sidecar 继续使用已有 ELLAMAKA_PORT 和 ELLAMAKA_DSH_PROXY_TARGET=http://127.0.0.1:<实际 Sidecar 端口>；CDP 使用已选定的独立回环端口。实际监听及代理目标必须核验与登记一致；分配后被其他进程抢占时明确启动失败并按本次启动契约清理，不允许 Vite 自动顺延造成地址漂移或沿用其他环境的端口。重试启动可重新分配空闲端口。

Desktop 保持原生退出语义；macOS 仅关闭窗口可能保留应用及 Sidecar，不能将窗口关闭误判为服务退出。

Desktop 每次启动确保 Sidecar 产物来自当前目标 worktree 的源码及依赖；复用现有 Electron、托管 pnpm、Sidecar 和图标准备流程，构建失败或无法确认产物归属时拒绝启动，不使用另一 worktree 或上次失败遗留的旧 Sidecar。可以安全复用已确认属于当前源码的产物，不引入跨 worktree 的制品缓存系统。Sidecar、主进程和渲染器日志归入目标 logs/desktop，诊断信息区分实际运行版本及构建失败，不泄露凭据。

本提案只改变 Ellamaka；Gateway 与 Bot 是参考对象，不获得跨项目修改授权。

## Acceptance criteria

- 统一 verify.sh 提供 --list、gate、显式 package/layer check、e2e、full；实际执行目标与命令选择相符，不支持的组合或无用例误选报错，不自动推断业务场景。验证输出如实列明运行、失败及未覆盖范围，不以局部通过宣称全量通过。
- CI 与本地 full 共用执行逻辑，保留现有静态门禁、门禁测试、所有包 test:ci、根脚本、DSH 冷进程、顺序隔离、端到端及适用宿主 DSH 工具测试覆盖；验证执行入口和既有覆盖的一致性，自动化不访问真实用户 Home、生产 Runtime 或真实模型。
- Playwright 并发测试及端口冲突场景使用独立回环端口、临时资源、mock 和报告目录，不复用日常开发服务、不自动重试掩盖失败；失败证据保留，所属进程及临时资源安全清理。
- 默认 `dev.sh` 使用命名隔离环境 `dev`；独立 WOPAL_HOME 和测试空间实际生效，切换候选源码时仍复用该环境，并保持真实用户状态不变。
- 显式 init 不启动服务，首次启动可自动初始化；重复 init 与后续启动保留已有配置、用户数据、本体分支及提交，不自动同步或切换；部分失败可安全重试，不覆盖损坏或归属不明的数据。
- 命名环境的 Web、Desktop、TUI 和实际 Agent 子进程固定使用隔离 Home 与目标空间，Onboarding 未完成时也不能切换到生产 Home，不写真实用户 shell profile；旧入口及正式版行为保持。
- 新环境默认连接 Gateway 的 `dev` 实例而非生产实例；真实模型验证仅在确认免费本地路由时执行。
- 首次初始化使用 Gateway `dev` 已持久化的地址，后续启动不覆盖已保存的连接配置；Gateway 未初始化或不可用时给出明确诊断，不启动或改写 Gateway、不回退生产连接。
- 本体候选验证以明确的已提交 Git 版本为输入，不引入未提交文件；测试空间的本体仓库与装配 worktree 均独立于生产本体。
- 默认测试空间使用其独有的 `space/dev-space` 分支，从独立本体的 `main` 装配；不默认使用真实空间的分支。
- 从本机来源同步独立能力池 main 并获取尚未推送的已提交候选分支；临时切换测试空间稀疏 worktree 到真实候选分支，实际 Runtime 加载候选能力，恢复后重新加载正常装配。来源仓库及注册空间分支不因候选切换而移动，用户数据和无关配置不丢失。
- `ontology switch` 在真实候选分支上按其装配单调整稀疏范围及插件引用，切回注册分支恢复原选择，不永久裁剪空间元数据；覆盖候选更新、分支切换与恢复、活跃服务拒绝、未提交改动和独有提交保护、装配失败及异常恢复，失败不得启动不完整装配。
- 项目专用 `.agents/skills/ellamaka-dev/` 与 AGENTS.md 触发规则随交付提供。验收覆盖从真实空间中的 Agent 操作隔离目标，以及隔离 Runtime 内的 Agent 调用 CLI，核对实际 CLI、Home、空间与 Runtime；验证期间避免误执行会退出候选视图或修改其装配的维护操作，不读写真实 Home 或连接错误 Runtime。
- 新旧开发入口在过渡期均可明确使用；原脚本现有功能保持，新的入口能独立管理隔离环境。
- 新入口支持必要调试参数，项目当前文档、守则及调用测试与新旧入口契约一致；候选 Runtime 能通过实际实例 API 查询所加载能力，不以已安装引擎或不同版本 CLI 的查询替代。
- Web、Desktop、TUI 均有明确的启动命令；Web 开发支持前端 HMR 与后端源码变更自动重载。
- `status` 默认完整展示全部命名环境及真实运行状态；指定环境可单独查询。`stop` 与 `stop all` 都仅停止选定环境的全部服务（默认 `dev`），不删除环境状态、不影响其他环境、其他项目或生产进程；不存在跨所有环境批量停止的入口。
- 同一个命名环境允许 Web、Desktop、TUI 并存并按服务管理；正常退出或停止单个服务不会停止其他服务，日志路径可按服务定位。
- `restart web` 仅重启 Web 前后端且重启后前端指向实际后端；其他重启目标明确拒绝，不停止任何服务。
- `status` 报告实际运行的源码 worktree 与分支；同一环境拒绝不同 worktree 的服务混合运行，全部停止后可从另一 worktree 启动且保留环境数据。
- 从主项目入口显式指定已注册的其他 Ellamaka worktree 能启动该候选源码；错误路径或其他仓库目标被拒绝。原源码目录缺失后仍可查询环境及安全停止其已登记服务。
- 停止服务默认保留日志，显式 `--clean-logs` 仅清理确认停止的目标服务日志；启动失败保留诊断证据，不清除其他环境及持久数据。
- 环境删除须有显式名称和 `--confirm`，仅在目标全部服务已确认停止时删除目标环境全部数据；缺少确认、非法路径、活跃或身份不明进程及并发启动等情形不得删除，其他环境、源码 worktree 与真实用户数据保持不变。
- 各命名环境使用约定的独立目录结构，Electron 用户数据实际位于 `desktop/`，端口无跨环境冲突，正式版用户数据路径保持不变。
- 两个命名环境的 Desktop 同时运行，实际使用各自的 userData、sessionData、单实例锁和渲染器端口；普通开发及正式打包入口不受开发态注入影响。
- Desktop 的 Sidecar 构建及启动来自目标 worktree，构建失败不启动旧产物，日志可定位；宿主专属验证须提供实际运行证据，不以 mock 代替。

### 可复用验证场景及执行归属

以下场景是上述验收条件的验证设计，不是新的业务场景选跑表。均由 Ellamaka 实施 Agent 建立或更新所属模块的版本化测试、夹具与可执行入口，独立实施评审核对实际执行及结果。既有用例能证明同一契约时复用，不重复建例；具体测试文件在实施时按项目现有规则归属。L0–L3 进入现有包级/根脚本 runner 及适用 full；L4 作为单独可重复执行的专项验证用例或步骤保存于项目开发验证资料，不进入日常 CI，不使用一次性临时脚本取代应沉淀的场景。

| 场景与层级 | 前置、操作及通过条件 | 验证资产与执行入口 |
| --- | --- | --- |
| V01 验证入口与证据（L1–L2） | 用受控命令执行器运行 list/gate/check/e2e/full，验证真实支持的组合、命令范围和退出码；注入未执行、零用例、失败及依赖缺失，不能得到 PASS；对照 CI 和本地实际检查集合，不漏已有用例。模拟 macOS 必需沙箱探测失败，full 和 ci:local 均 BLOCKED、非零退出且不提交 launchctl 或其他脱离当前权限的任务，局部不依赖宿主能力的检查仍可运行。 | 扩展现有 runner、CI parity 和质量门禁测试；归入 full，选跑使用所属包或根脚本入口。 |
| V02 测试资源隔离（L2–L3） | 两轮自动化并发并占用旧默认端口，以受控 mock 运行既有 App 主链路；各自监听、请求及报告归属正确；注入失败/中断，保留证据并验证所属进程退出，其他监听与 Home 哨兵不变。 | 更新 Playwright 夹具及运行入口；资源生命周期用低层集成测试覆盖，复用既有浏览器业务用例，不新增表层 UI E2E。 |
| V03 初始化与来源（L2） | 临时完整来源 Git 仓库和模拟 Gateway dev 配置；首次 init、首次启动、重复 init、部分失败重试，验证目录/注册/Setup 实时事实、独立 Git、配置、选择与数据不被覆盖，缺失来源或 Gateway 地址不假报完成，Gateway 停止时不回退生产。覆盖仅有持久配置、无运行 state、apiKey 缺失/非空、通配回环转换、非法地址/端口；核对实际 baseURL 的 /v1、auth 枚举及无明文密钥写入/输出，受控 HTTP 请求命中正确 /v1 路径。 | 新增开发环境管理集成测试，复用 WopalSpace 真实 Git/Setup 夹具；归入所属包 integration 或根脚本测试。 |
| V04 本体切换与恢复（L2） | 本地尚未推送的候选分支增加/删除技能和插件、独立 main 更新；实际 switch、再次快进、恢复，核对提交、稀疏范围、本地插件引用、原选择及无关数据，源仓与注册分支未移动；覆盖脏树、分叉、插件/范围失败及中断后重试、禁止不完整启动。 | 扩展 WopalSpace 装配集成测试和开发命令入口测试，使用临时真实 Git，不用 mock 代替 Git 结果；纳入 integration/full。 |
| V05 Home 和 CLI 隔离（L1–L2） | 注入与目标冲突的继承环境及登录 shell 返回值，验证 Host、Desktop Sidecar 及子进程实际使用目标 Home/空间；WOPAL_DEV=1 与 ELLAMAKA_DEV_HOME_LOCKED=1 在未完成 Setup 时也锁定 Home、home.select 返回 SETUP_HOME_LOCKED，启动缺失明确 Home 不回退，持久化路径的隔离 shell profile 哨兵不变，旧入口仅 WOPAL_DEV=1 的改选语义及正式版保持。 | 更新 Core、Setup Host、Desktop 环境和 Agent 子进程相关测试；按所属模块最低充分层执行。 |
| V06 服务生命周期及 worktree（L2） | 两个命名环境、两个同仓库临时源码 worktree，真实受控子进程验证启动/就绪、重复启动、端口冲突、Web restart、TUI 退出、按服务 stop；跨 worktree 混合拒绝、全部停止后切换、原源码缺失、PID 失效/登记损坏/部分启动失败时不误杀；实际状态及日志路径正确。实际修改后端源码触发 watcher：旧 backend 及其所属资源先退出、原端口复用、backend 身份更新、frontend 与其他服务不受影响；连续变更、重载失败、stop/restart 与重载竞争时不重复启动、不假报就绪、无残留，不误清理共享日志。 | 开发环境管理集成测试，受控轻量进程及真实文件/Git 资源；归入 integration 或根脚本测试，独立 teardown。 |
| V07 删除与并发（L2） | 对停止和运行环境执行 remove，缺少确认、非法路径、符号链接、未知进程、并发启动及失败清理均拒绝；确认停止后只删除目标，其他环境、源码及外部哨兵保留。 | 与 V06 共用环境夹具，验证真实文件及进程边界，纳入 full。 |
| V08 Desktop 构建和路径（L1–L2） | 模拟构建成功/失败和不匹配产物，验证实际选择及错误；核对开发态路径设置先于锁、日志和存储，打包态不消费注入。核对 Electron 主/渲染器日志与 Sidecar 日志实际路径、旧入口和打包态默认行为、按服务清理保留共享 DSH 日志；验证 renderer 端口注入、strictPort 与 Sidecar/CDP/代理目标的对应关系，实际端口冲突不静默漂移。 | 更新现有 Electron bootstrap、user-data、logging、sidecar、CDP 测试；不以源文件字符串匹配证明行为。 |
| V09 真实开发闭环（L4） | Agent 从真实开发空间运行目标 Web、Desktop、TUI，验证前端 HMR、后端重载后原端口/新进程身份/DSH 挂载及其他服务共享租约正确、同环境共存、跨环境并行及 Desktop 单实例锁、CDP、原生退出；实测两套 Desktop 渲染器、Sidecar、CDP 实际监听与登记一致，日志分别写入目标 logs/desktop，desktop/logs 无新开发日志，停止后按服务清理不删除共享 DSH 日志。切换本体候选后使用目标 Runtime API 及实际能力行为确认新能力生效，恢复后旧能力生效。核对隔离 Agent 实际命令环境、现有 CLI 版本及目标空间；正常状态验证空间与本体维护不影响来源。 | 保存项目内可重复的专项验收步骤及明确检查结果，使用 dev.sh 和实际宿主；Agent 执行，测试环境另行命名，不修改生产状态。 |
| V10 真实模型与使用体验（L4） | 需要实际 Agent 对话/工具执行才能证明的契约，先核实 Gateway dev、spark-auto 免费且无收费回退，取得用户对真实模型验证的授权，再验证目标调用和实际子进程 Home；条件缺失记 BLOCKED。用户仅验收实际使用体验及设计是否符合预期。 | 复用 V09 的专项验证入口和技能中的操作步骤；真实模型不纳入 CI，不留真实凭据或消息内容为夹具。 |

在交付时将新增验证入口、测试分层归属及复用场景同步到现行 DESIGN-testing-verification.md，日常实施以该设计为验证规则入口；ellamaka-dev 技能侧重操作说明并引用它，不形成两套规则。已有有效业务用例继续进入原 runner；必要的真实宿主验证不能以通过 mock 替代。逐场景记录候选、环境、执行结果和未验证项。

## References

- [Gateway 验证设计](../../../../../../projects/wopal-gateway/docs/DESIGN-testing-verification.md)：参考统一入口和自动化与命名开发环境的分工，不复制路径到业务场景映射表。
- [Wopal Bot 工程守则](../../../../../../projects/wopal-bot/AGENTS.md)：命名隔离环境和跨 worktree 使用方式。

## Review

- **Verdict**: PASS
- **Reviewed**: 2026-12-21（Round 2 Re-review）
- **Mode**: Business Proposal
- **Scope**: 修订后的提案全文（工作树未提交版本）及新增引用符号与契约的现行代码核查（`SETUP_HOME_LOCKED`、`normalizeGatewayURL`、Gateway v2 `config.json` `listen`/`apiKey`、Desktop `logging.ts`/`electron.vite.config.ts`、`ci-local.sh`）

### Re-review Summary (Round 2 — PASS)

初审提出的 3 项 Blocker 与 3 项 Warning 均已按最小必要原则补齐并完成代码事实复核，未引入新的设计冲突或过度抽象，验收场景 V01/V03/V05/V06/V08/V09 已同步覆盖全部新增契约：

1. **Home 锁定与 `WOPAL_DEV=1`（原 Blocker 1 — 已解决）**：明确注入 `WOPAL_DEV=1` + `ELLAMAKA_DEV_HOME_LOCKED=1`，保留 `persistWopalHomeEnv` 防写保护的同时令 `isWopalHomeLockedAtStartup` 在未完成 Setup 时亦锁定 Home，改选返回既有 `SETUP_HOME_LOCKED`（核实 `packages/wopalspace/src/setup/types.ts:42`）；旧入口与正式版保持不变。
2. **Desktop 日志归档与清理边界（原 Blocker 2 — 已解决）**：明确仅在未打包 + `ELLAMAKA_DESKTOP_DEV=1` + 命名环境固定 Home 契约下复用 `WOPAL_DEBUG_LOG_DIR`，将 Electron 主/渲染器按运行日志归入 `logs/desktop/electron/`（避免既有 7 天轮转误删 Sidecar 日志），Sidecar 日志归入 `logs/desktop/`，DSH 共享日志留在 `wopal-home/logs/` 不随按服务 `--clean-logs` 删除；旧入口与正式版不受影响。
3. **Web 后端自动重载与登记边界（原 Blocker 3 — 已解决）**：明确采用进程级轻量 watcher 串行重启 backend（先停旧 backend、等退出与端口释放及本实例 DSH 租约释放，再以同端口重启），保持前端 HMR 与代理地址不变，`runtime/web.json` 记录 `watcher`/`backend`/`frontend` 三角色及 `operation` 状态机，并与 `stop`/`restart` 互斥协调。
4. **Gateway `dev` 持久化配置与 `baseURL`（原 Warning 1 — 已解决）**：明确只读 `.wopal-space/envs/wopal-gateway/dev/wopal-home/gateway/config.json` 的 `listen.host`/`listen.port` 与 camelCase `apiKey` 非空判定（核实 `projects/wopal-gateway/internal/config/gateway_config_v2.go:197-198`），不复制明文密钥，`baseURL` 按现有 `normalizeGatewayURL`（核实 `packages/wopal-gateway-client/src/transport.ts:24`）规范化为回环 `/v1` 地址并处理通配地址转换。
5. **`ci:local` 移除隐式沙箱逃逸（原 Warning 2 — 已解决）**：明确移除 `launchctl submit` 逃逸分支，`verify.sh full` 与 `bun run ci:local` 在受限沙箱下统一返回 `BLOCKED` 与非零退出，由 Agent 按规则显式申请权限。
6. **Desktop 渲染器动态端口防漂移（原 Warning 3 — 已解决）**：明确仅命名开发态向 `electron-vite` 注入 `ELLAMAKA_DEV_RENDERER_PORT` 并启用 `host=127.0.0.1` + `strictPort=true`，同步注入 `ELLAMAKA_PORT` 与 `ELLAMAKA_DSH_PROXY_TARGET`，端口被占时快速失败不静默漂移。

### Prior Round Record (Round 1 — REVISE, 2026-12-21, Resolved)

以下为初审记录归档，对应项均已在 Round 2 确认关闭。

### Blockers

1. **命名环境 Home 锁定契约与现有 `WOPAL_DEV=1` 语义冲突**
   - **位置**：`Proposal -> 环境初始化`（第 81 行）；关联代码 `packages/ellamaka-core/src/wopal-home-env.ts:21-28,85`、`packages/opencode/src/wopal/setup-host.ts:116-135`、`packages/ellamaka-desktop/src/main/shell-env.ts:386`、`packages/ellamaka-desktop/src/main/sidecar.ts:209`。
   - **事实依据**：现有 `WOPAL_DEV=1` 同时控制两件事：(a) `isWopalHomeLockedAtStartup` 在 `WOPAL_DEV === "1"` 且 Setup 未完成时返回 `false`（允许旧开发入口改选 Home）；(b) `persistWopalHomeEnv` 仅在 `WOPAL_DEV === "1"` 时跳过写入用户 shell profile。提案要求命名环境在未完成 Setup 时也锁定 Home 且永不写入真实 shell profile，但未定义具体环境变量或绑定契约。
   - **实际影响**：若命名环境继续设 `WOPAL_DEV=1`，未完成 Setup 时 Home 会解锁；若不设 `WOPAL_DEV=1`，虽可锁定 Home，但 `SetupHomeBinding.mode` 变为 `normal` 且失去 `persistWopalHomeEnv` 的防写兜底保护。
   - **最小修正建议**：明确命名环境保留 `WOPAL_DEV=1`（守住 `persistWopalHomeEnv` 防写保护），并新增单一显式锁定标记（如 `WOPAL_HOME_LOCKED=1` 或 `ELLAMAKA_DEV_HOME_LOCKED=1`），使 `isWopalHomeLockedAtStartup` 在 `WOPAL_HOME` 非空且该标记为 `"1"` 时无条件返回 `true`，旧入口与正式版保持不变。
   - **验收方法**：V05 覆盖 `WOPAL_HOME` + 未完成 Setup + 锁定标记下 `isWopalHomeLockedAtStartup === true`、`homeSelect` 拒绝切换、`persistWopalHomeEnv` 不改写真实 shell profile 哨兵，且回归旧入口（仅 `WOPAL_DEV=1`）行为不变。

2. **Desktop 主进程与渲染器日志硬编码于 `<userData>/logs/`，缺少归入 `logs/desktop/` 的覆盖契约**
   - **位置**：`Proposal -> 日志管理`（第 182 行）、`Desktop 开发态隔离`（第 190 行）；关联代码 `packages/ellamaka-desktop/src/main/logging.ts:137-141`、`packages/ellamaka-core/src/util/log.ts:292`、`packages/ellamaka-desktop/src/main/onboarding-gate.ts:22-28`。
   - **事实依据**：`logging.ts:138` 硬编码 `join(app.getPath("userData"), "logs")`，使主进程和渲染器日志落盘于 `<env>/desktop/logs/<stamp>/`；`WOPAL_DEBUG_LOG_DIR` 仅被 `ellamaka-core`（Sidecar/Server）消费；Desktop 传入 Sidecar 的 DSH 日志路径目前固定为 `wopal-home/logs/`。提案未定义主进程/渲染器日志目录的开发态覆盖契约及打包态隔离规则。
   - **实际影响**：主进程与渲染器日志无法按提案归入 `logs/desktop/`，导致 `dev.sh logs` 遗漏日志且 `stop desktop --clean-logs` 无法清理，或迫使实施者自行发明未评审的环境变量。
   - **最小修正建议**：明确仅在未打包开发态（`!app.isPackaged && ELLAMAKA_DESKTOP_DEV === "1"`）下 `logging.ts` 消费显式开发日志目录变量（复用 `WOPAL_DEBUG_LOG_DIR` 或独立 `ELLAMAKA_DEV_LOG_DIR`）将主进程和渲染器日志写入 `logs/desktop/`，正式打包态忽略；并明确 DSH 共享日志归属（留在 `wopal-home/logs/` 不随 `stop desktop --clean-logs` 删除，或单独归档）。
   - **验收方法**：V08/V09 验证开发态 Sidecar、主进程、渲染器日志均写入 `<env>/logs/desktop/` 且 `desktop/logs/` 无新增日志，打包态忽略该变量，`stop desktop --clean-logs` 仅清理 `logs/desktop/`。

3. **Web 后端源码变更自动重载缺少实现机制与进程/端口/DSH 生命周期契约**
   - **位置**：`Proposal -> 开发命令`（第 123 行）、`环境内服务管理`（第 151 行）、`运行登记与并发边界`（第 155–165 行）；关联代码 `scripts/dev.sh:466`、`packages/opencode/src/cli/cmd/serve.ts`。
   - **事实依据**：现行 `scripts/dev.sh:466` 直接运行 `bun ... serve`，项目内尚无任何后端自动重载实现。提案要求后端源码变更自动重载并保持环境身份、固定监听端口及 `runtime/web.json` 进程身份可核验，但未说明重载机制与进程所有权边界。
   - **实际影响**：重载涉及 watcher 与子进程角色划分、`runtime/web.json` PID/PGID 登记与停止核验、以及旧实例释放端口和 DSH Home 租约（`acquireDshHomeRuntimeAccess`）的时序；不明确契约将导致实施阶段出现端口争用、DSH 租约冲突或 `stop web` 无法可靠核验进程。
   - **最小修正建议**：在提案中明确单一后端重载机制（例如由薄 watcher/supervisor 持有独立进程组并登记自身身份，变更时先优雅停止旧 backend 释放端口与 DSH 租约再在同端口重启，或先验证 `bun --watch` 在同端口及 DSH 租约下的兼容性），并写明 `runtime/web.json` 登记的进程角色与监视边界。
   - **验收方法**：V06 验证修改源码触发后端重载后原端口复用、环境身份与 `status` 一致、`stop web` 退出无残留；V09 验证实机重载下 DSH 挂载无租约冲突。

### Warnings

1. **Gateway `dev` 持久化地址与鉴权模式的数据源及 `baseURL` 格式未明确**
   - **位置**：`Proposal -> Gateway 接入`（第 85–87 行）；关联代码 `projects/wopal-gateway/internal/tooling/gatewaydev/environment.go:42-55,557-565,1559`、`packages/ellamaka-core/src/gateway-settings.ts:5-8`。
   - **事实依据**：Gateway `dev` 的 `state.json` 仅在运行后写入且不含 `auth`/`api_key` 字段；持久化监听地址（`listen.host`/`listen.port`）及是否启用 `api_key` 实际由 `.wopal-space/envs/wopal-gateway/dev/wopal-home/gateway/config.json` 持有。同时需明确写入 `wopal.gateway.baseURL` 是否包含 `/v1` 后缀。
   - **最小修正建议**：明确只读读取 `wopal-gateway/dev/wopal-home/gateway/config.json` 的监听字段和 `api_key` 非空布尔判定（绝不读取或复制明文密钥），并明确 `baseURL` 标准化格式以匹配现有 `GatewayClient` / `settings-gateway` 契约。
   - **验收方法**：V03 覆盖 Gateway 仅初始化未启动、已停止、无密钥与有密钥四类夹具，核对生成的 `{ baseURL, auth }` 且无明文密钥落盘。

2. **`ci:local` 现存 macOS `launchctl submit` 沙箱逃逸与反隐式提权原则存在张力**
   - **位置**：`Proposal -> 统一自动化验证入口`（第 46–48 行）、`环境初始化`（第 81 行）；关联代码 `packages/opencode/script/ci-local.sh:45-93`。
   - **事实依据**：现行 `ci-local.sh:45-93` 在 macOS 受限沙箱下通过 `launchctl submit` 隐式脱离沙箱执行 DSH 测试，与提案第 81 行“不由脚本隐式脱离安全沙箱”相冲突。
   - **最小修正建议**：在 `统一自动化验证入口` 明确说明移除 `launchctl submit` 隐式沙箱逃逸，受限沙箱下统一报告 `BLOCKED` 由 Agent 显式申请提权。
   - **验收方法**：V01 验证受限环境下 `verify.sh full` 与 `bun run ci:local` 不调用 `launchctl submit` 且明确返回 `BLOCKED`。

3. **Desktop 渲染器动态端口（`electron-vite`）建议补齐防静默漂移契约**
   - **位置**：`Proposal -> Desktop 开发态隔离`（第 186 行）；关联代码 `packages/ellamaka-desktop/electron.vite.config.ts:20,127-147`、`scripts/dev.sh:1400,1425`。
   - **事实依据**：`electron.vite.config.ts` 当前未配置 `renderer.server.port` 与 `strictPort: true`，直接并发启动存在 Vite 静默递增端口导致登记端口与实际端口不一致的风险。
   - **最小修正建议**：明确通过开发态环境变量或参数注入已分配渲染器端口并启用 `strictPort: true`，同步注入对应 `ELLAMAKA_PORT` / `ELLAMAKA_DSH_PROXY_TARGET`，无注入时旧入口保持默认行为。
   - **验收方法**：V08/V09 验证双 Desktop 并行端口隔离及端口被占时快速失败不静默漂移。

### Unverified

- 当前评审沙箱非登录 shell 缺少 `node` PATH，未实测 `electron-vite dev --help` CLI 参数形态（已通过 `electron.vite.config.ts` 与 `package.json` 核查配置边界）。
- `bun --watch` 与 DSH 租约/端口重绑定的实际运行时行为、双 Desktop 实机单实例锁隔离及免费 `spark-auto` 路由实测，属于实施阶段 V06/V09/V10 验收事项。
