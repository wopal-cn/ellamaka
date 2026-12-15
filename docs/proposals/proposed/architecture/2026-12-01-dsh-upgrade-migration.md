# Ellamaka 内置 DSH 升级与 Home 迁移

Status: approved

- **Class**: architecture
- **Created**: 2026-12-01
- **Review**: PASS — 2026-12-14
- **Approved**: 2026-12-14 — Sam
- **Authorized scope**: 批准以托管 pnpm 与按 DSH 版本分目录取代逐包解包闭包安装、改用仓库代际记录 dsh-home-generations.json 判定升代、引入跨进程安装使用保护与升代迁移中状态契约、实现 Tools 自动迁移与首次启动版本/迁移说明入口、并将 CLI 与 Desktop 内置 DSH 从 0.2.2-rc.3 升级至 0.3.0-rc.1（Home 第 5 代升至第 6 代）及交付对应 Agent 迁移指南；不包含旧指纹目录自动复用或原地转换、通用配置或第三方存储迁移器、App 端人工迁移编排按钮，以及上游生态全量插件与会话兼容认证。
- **Delivery**: direct

## Problem

DSH 仍处于预览阶段，升级可能引入 Home 持久配置和数据的破坏性变更。Ellamaka 需要依据官方升级资料决定是否升代，并为用户及 Agent 提供适用于本产品的迁移说明。

现有发布检查把 DSH 版本和 Home 写入源码的指纹变化与代际绑定，导致同一个 DSH 版本也从第 4 代升到第 5 代。代际又参与闭包标识，普通代码或依赖变化可能触发整套依赖重复安装。当前安装器逐包解包，既不能增量更新，又安装不适用本机平台的可选包。本机两份同版本闭包各约 2.3 GiB。不同安装还会争用 Home 中的公共插件解析链接。

目标是使用标准包管理器降低安装和存储成本；以明确的 Home 代际保护共享数据；兼容的不同 DSH 版本可分时使用同一 Home；按标准 SOP 交付官方迁移说明在 Ellamaka 中的适配，不替上游承担完整生态的兼容验证。

本次交付同时将 CLI 与 Desktop 的内置 DSH 从 `0.2.2-rc.3` 升级至 `0.3.0-rc.1`，以真实版本升级验证本提案的安装及迁移机制。

## Design Basis

- [DSH 基础设计](../../../DESIGN-dsh.md#dependency-closure-and-runtime-ownership)定义活动 Home、固定运行时闭包、版本保护和切换前备份。本提案修改依赖安装方式、升代判定及迁移流程，沿用 Home 版本门禁和按能力降级的原则。
- [DSH 启动与准备](../../../DESIGN-dsh.md#closure-and-startup-lifecycle)与 [Desktop 启动行为](../../../DESIGN-desktop.md#onboarding-startup-behavior)定义各入口由实际启动的构建准备 DSH，以及原生 Runtime 与 DSH 的启动边界。Web 和 Tools 使用同一 Home 代际，并各自报告实际可用性。
- [Desktop 集成提案](../feature/2026-10-31-dsh-desktop-integration.md)讨论上游能力差异的审计。本提案确定 Home 持久化兼容、迁移和升代的决策流程。
- [DSH Web 设计](../../../DESIGN-dsh.md#web-profile)规定多个宿主直接挂载各自 profile。保留独立运行进程和官方插件管理，限制不同 DSH 安装同时访问 Home。DSH 仍拥有会话和插件的持久数据语义。
- [WopalSpace 产品设计](../../../../../../docs/products/wopal-space/DESIGN.md)与 [Ellamaka 分发设计](../../../DESIGN-distribution.md)将独立产品安装更新归产品管理方。运行中的 Ellamaka 只准备自己请求的 DSH profile，各发布通道独立发版。
- [分发设计的 DSH Runtime & Node Preparation](../../../DESIGN-distribution.md#dsh-runtime--node-preparation)原先仅在 CLI 启用 Web 时准备托管 Node；本提案将其扩大到所有实际使用 DSH 的 CLI 入口，包括仅启用 Tools 的 TUI 和独立 `ellamaka dsh plugin`。Desktop 沿用 Electron 内置 Node，`ellamaka run` 及无 DSH 的入口不准备 DSH。Server `listen`/`ready` 不等待 DSH，保留原生启动边界。

## Proposal

### 本次升级范围

CLI 与 Desktop 均固定使用 `@deepseek-ai/dsh@0.3.0-rc.1`，同步调整实际需要的依赖、Bridge、Web/Tools profile 装配和工具接口适配，保留现有 Ellamaka 功能及启动、权限边界。目标版本要求 Node.js 24.22.3 或兼容的更高受支持版本（官方另支持 26.13.1 起的版本）；CLI 托管 Node 从 24.21.0 升至满足要求的版本，Desktop 核对 Electron 内置 Node，必要时升级 Electron。覆盖新版 Cordis、Native/PTC 工具注册及现有插件接口所需的适配；不单独引入上游新增功能，第三方插件按官方兼容性要求处理。

### 本次升级兼容性与代际决定

依据升级 SOP，已核对本地官方源码标签 `dsh-v0.2.2-rc.3`（`38a6a5c965`）至 `dsh-v0.3.0-rc.1`（`bb6cdc3826`）的差异、rc.4/rc.5/rc.1 发布说明、其间 0.2.3 alpha 与 0.3.0 alpha 的 95 项新增或调整的中文升级指南条目，以及 16 份新增持久化类型记录。以下结论只针对这两个精确发行标签。

| 变更及官方依据 | 对 Ellamaka 的影响及处理 |
| --- | --- |
| Session 写入格式仍为 V4，但新增必需的 `workspace-root/change`、`action-cards/decision` 事件，旧读取器不认识时拒绝日志；新增 `origin: side` 的头部旧读取器也会拒绝。旧 `working-directory/change` 不再恢复目录移动。 | 默认 Web 的 JSONL 历史本身无需批量重写，但新版可产生旧版不能读取的数据；旧会话曾进入 worktree 时应重新确认目录，按官方方式重新进入。**这是 Home 升代的直接理由**，并非 API 变化或 V4 版本号变化。 |
| 可选 SQLite 存储由 schema 1 升至 3，首次打开时事务迁移，旧版拒绝新版数据库；移除 `frameEvents`。 | 官方 base bundle 两端都使用 `dshHomePath('sessions')` 下的 JSONL，来源标签不含官方 SQLite 包；仅实际自行配置此后端且存在相应旧库时适用 SQLite 指南，不对默认 Home 新增 SQLite 或转换 JSONL。 |
| Native/PTC 根注册器改名、`schemas()` 等旧 API 移除、Cordis Loader API 更新，文件编辑默认行为变化。 | 当前 `tools-profile.ts` 使用旧 Native 执行器，`dsh-adapter/index.ts` 与 `dsh-web.ts` 使用 `schemas()`。更新内置组合及 Bridge，使用新版根注册表查询实际工具定义，继续采用现有工具白名单和审批边界；明确设置 `tool-fs.applyPatch: false`（现有 Tools 不采用该工具），保留 edit/str_replace_editor 等原有采用能力。 |
| `dsh-session` 插件拆为 session-store 与 session-data-persisted；移除 agent-loop 的 `config.agents`；工作目录上下文插件拆分；PTC 默认 scoped REPL。 | Web 官方组合已提供新的 Session/data 与目录上下文行，Ellamaka 不重复插入；Tools 保持无 Session、无 Agent、无模型请求的容器边界，按实际服务依赖适配。自定义 Web/Tools 行按官方指南处理；现有明确的 PTC 配置保留，未指定时沿用目标版本官方默认，不强制用户切换。 |
| Web 的同名 bundle 包解析规则、React 19 客户端接口、pi-ai 目录、旧个性化推荐与会话导入 bundle 等变化。 | 官方 Web 默认组合随版本更新；用户自定义覆盖、模型及插件可能需要人工调整。保留现有用户选择，不擅自替换模型或升级第三方插件。官方 Desktop 自身更新渠道/settings 迁移不适用于 Ellamaka Desktop。 |

本次提议将 Home 从第 5 代升至第 6 代，路径标识为 `dsh-0.2.2-rc.3-to-0.3.0-rc.1`，随本提案审批确认。第 5 代与第 6 代不得正常共用 Home；即使仍为 V4，也不允许旧 App 在新版写入后直接接管。

按[本次共享迁移指南](../../../dsh-migrations/dsh-0.2.2-rc.3-to-0.3.0-rc.1.md)先检查两个 profile 的持久 patch、用户自定义组合和存储后端。默认配置走纯自动升代：将实际改写的 Tools patch 与代际记录备份至 `$WOPAL_HOME/backups/dsh/`，迁移已知的 `tool-executor-native` 行 ID/包名（若存在）到 `tool-registry-native`，保留行内启停和其余配置；不存在则不写盘。新旧行冲突、用户自定义替代实现或未识别的参数须转人工，不能覆盖。产品在正常挂载前验证有效配置及工具边界，原子登记第 6 代。默认 JSONL 不修改会话文件、不切换存储后端。

自定义 Web patch、预设、bundle 或 Tools 未知配置命中官方破坏性变更时，走先人工后自动的混合路径。仅实际存在的旧 SQLite 库需要额外备份数据库及 WAL/SHM，并在正常 Web 挂载前以目标官方存储提供方的 `start()` 在迁移专用进程中完成升级（临时采用 `recovery: report`，不允许损坏时创建空库替代原库）；验证 schema 3、会话数量及无恢复异常，再按本次路径提交目标代际。该分支不为历史第三方存储开发通用迁移器。未覆盖的自定义配置保持保护并报告，不阻塞原生功能。

### DSH 安装和 Closure

每个完整的内置 DSH 版本（含预发布后缀）对应一份独立安装，目录为 `$WOPAL_HOME/dsh/closures/<DSH版本>/`。产品版本、发行通道、Electron 版本、Home 代际及依赖指纹均不作为目录身份。各 App 声明精确的 DSH 版本及确有必要的额外依赖约束；其他依赖遵守官方包的版本范围。pnpm 在用户机器上安装并记录实际依赖锁，不要求所有机器的间接依赖与发布测试环境完全相同。

Ellamaka 随制品交付固定版本的 pnpm（实施期经用户确认的调整：所选 pnpm 11.28.5 的发行物为 `pnpm.mjs` 与 `worker.js` 两件资源，代替原定单文件 `pnpm.cjs`，二者须同目录交付），不要求用户预装 Node.js、npm、pnpm 或 Corepack。Desktop 通过 `packages/ellamaka-desktop/electron-builder.config.ts` 的 `extraResources` 放入应用资源目录 `pnpm/{pnpm.mjs,worker.js}`，以 Electron 内置 Node 执行；CLI 单文件二进制内嵌同一固定版本的 pnpm 两件资源，首次使用时释放到 `$WOPAL_HOME/dsh/runtime/pnpm/<版本>/`（含 `pnpm.mjs` 与 `worker.js`），以托管 Node 执行（含 Tools-only TUI 与独立插件命令）。包管理器由产品以明确的可执行路径和受控配置启动，使用统一的共享 store，避免受用户全局包管理器配置干扰；沿用产品明确支持的仓库、代理和认证设置，不为安装成功关闭供应链安全策略。基础依赖与官方 Profile 插件管理使用同一个 pnpm 工具和 store，插件操作继续通过官方接口，插件自己的依赖仍归目标 profile，不向基础 Closure 安装插件。基础依赖安装不擅自运行生命周期脚本，必要例外按实际官方要求验证。

正常启动时，已安装的 DSH 版本及必要约束满足当前 App、实际安装内容完整，则直接使用，不重新解析依赖、不下载。缺少安装、确需调整依赖或发现损坏时才调用 pnpm。允许同一个 DSH 版本的依赖在必要时增量更新，保留本地锁中仍满足要求的版本；不为每次依赖调整创建一个长期保留的新目录。确有不同约束的 App 在交替使用时可在无人使用该安装时调整依赖；不承诺永久保留过去的每种依赖组合。

pnpm 负责依赖解析、平台过滤、包复用和安装布局，Ellamaka 不再自行实现逐包下载解包。产品须检查实际安装内容与本地依赖锁、必要约束和适用平台一致，不能仅凭 pnpm 的成功退出、根依赖存在或缓存记录认定完整。修复优先利用共享 store；不能安全增量修复时重新准备安装，校验通过后才使用。安装、修复和替换受进程间保护，不改变正在使用的依赖；同版本目录原地增量更新前先清除就绪标记，再改写依赖，只有完整校验通过才重新登记就绪。更新失败或中断留下无就绪标记的目录，下次启动必须走完整校验与重装修复（可复用共享 store），不得直接加载现有 `node_modules`。不同 DSH 版本的目录互不覆盖。两个 DSH 功能均禁用的入口继续跳过全部 DSH 准备。

本次交付接受一次重新安装，直接使用新的版本目录，不为旧指纹目录开发识别、原地转换或自动复用机制。迁移说明包含一次清理已停用旧指纹目录的操作，由 Agent 在确认没有使用者后协助用户完成，并实际试走。共享 store 减少不同版本的重复存储；不承诺所有文件系统均具备相同的磁盘去重效果，不因清理可重装的程序包而删除 Home 数据。

### Home 代际及升级判定

Home 代际是产品发布时依据官方升级资料确定的兼容性声明，不是 DSH 版本号或依赖指纹，也不代表所有第三方插件和历史会话已经经过兼容性验证。

每次升级内置 DSH 前，按 [DSH 升级 SOP](../../../references/dsh-upgrade-sop.md) 查阅来源到目标之间的官方发布说明、变更记录和迁移指南。确认存在影响 Home 的破坏性变更则提出升代，否则保留代际。Agent 给出依据和迁移说明，项目负责人确认后按升级 Plan 实施，代际固化到发布制品。DSH 未升级时保留现有 Home 代际；普通 App/Electron/Bridge 更新、依赖调整和插件安装不触发升代，产品自己的改动应保持既有 Home 契约。

不再以源码或依赖指纹变化强制升代。仓库内 `packages/ellamaka-cordis/dsh-home-generations.json` 是已确认代际决定的最小机器可读记录，按 DSH 完整版本登记 `{dshVersion, closureVersion, proposal}`（`proposal` 为已批准升级提案的唯一文件名，随提案生命周期定位）。首次登记以升级前的 DSH `0.2.2-rc.3` 和第 5 代为基线，不追补历史第 4 代；本次 `0.3.0-rc.1` 及后续升级经项目负责人确认、提案获批后，在升级变更中追加对应记录；同版本不得改代际。`check-dsh-home-generation.ts` 读取该记录，核对精确 `@deepseek-ai/dsh` 版本、`DSH_CLOSURE_VERSION`、唯一记录及已批准或已实施提案，拒绝缺失、重复、未批准或不一致的决定；继续核对已发布版本及代际，禁止低于已发布最高代际。不能以指纹变化判定不兼容，也不要求同代不同版本的指纹相同。保留现有 Home 代际字段和保护锁。

App 声明的 Home 代际与磁盘记录相等，才允许正常使用；不相等即视为不兼容。全新 Home 按当前 App 的代际初始化。需要升代的旧 Home 只按本次已确认的迁移路径处理；比 App 更新的 Home 拒绝访问，原生功能继续使用。代际未知时不猜测、不自动改成当前值。单个会话或插件的实际兼容问题按 DSH 官方行为处理，不要求 Ellamaka 全面测试上游的插件、会话格式或所有版本组合。

### 正常启动和多个 App 同时运行

请求 DSH 的 App 先只读检查 Home 代际；不兼容且不能执行适用迁移时跳过依赖准备。允许继续时准备所需安装，在实际使用 Home 前受现有锁保护复查。Home 代际与当前运行的 DSH 安装是两个独立判断：

| 使用场景 | 产品行为 |
| --- | --- |
| Home 同代，使用同一 DSH 版本和满足各自要求的同一份安装 | 支持同时运行，各自保留运行进程和 profile 装配。 |
| Home 同代，使用不同 DSH 版本 | 不支持同时使用 DSH；先启动的实例继续使用，后启动的实例只限制 DSH，原生功能可用。前一个退出后，后一个重新启动即可使用原 Home，无需迁移。 |
| Home 同代，但现有依赖需要调整且仍有使用者 | 不修改运行中的安装；报告需要退出其他 App 后重试。 |
| Home 不同代 | 正常 DSH 启动不被允许；按当次说明完成适用升级，或提示升级 Ellamaka。 |

对正在使用 Home 的 DSH 版本和安装实施跨进程保护，确保竞争启动、切换、依赖更新或修复不会改写另一个仍在运行的实例所依赖的程序包及公共解析链接。允许同一安装的多个使用者；不同安装的切换必须等上一份的全部使用者退出。切换只调整必要的解析链接和启动产物，不改变代际或用户配置。用户提示使用普通语言，例如「另一个 Ellamaka 正在使用不同版本的 AI 助手。请退出另一个 Ellamaka 后重试。其他功能仍可使用。」不要求用户理解 Closure、宿主或依赖解析。

保留各进程独立的启动生成文件；相对引用仍按真实 profile 或原配置来源解析，官方管理服务仍绑定真实 profile。用户的持久配置、插件及其安装记录不随 App 启动而覆盖。对共享 profile 的插件安装继续使用官方锁，对同一个会话的写入使用官方保护。第三方插件和会话后端仍按官方支持范围使用。

所有使用 DSH 安装或修改 Home 的产品入口都遵守适用的 Home 代际、迁移状态和安装使用保护，包括不启动 Server 的 `ellamaka dsh plugin` 命令及其官方 CLI 子进程。安装、卸载、重装、启停和旧插件存储转换等操作在首次写入或使用安装前取得相应保护，并持续持有至操作及其子进程结束；不能取得保护时拒绝操作，不修改用户文件或安装。官方插件锁继续负责 profile 内的插件操作，不能替代 Home 与安装使用保护。确实只读、不触发写入且不使用 DSH 安装的检查仍可用于迁移诊断。

已经发布的旧 App 不识别新并发规则。首次切换新安装机制时退出使用旧机制的 App；不支持旧机制与新机制混合并行使用，不为未发布的历史开发构建新增兼容协议。旧版独立 CLI 插件操作可能不经过现有 Home 门禁，迁移和新旧机制切换期间须停止且不得再运行这些不受保护的命令；不承诺改造已经发布的旧二进制。保持已有代际门禁，避免把新规则宣称为对旧二进制也生效。

### Tools 自动迁移

Web 继续使用官方 Web profile；Tools 是 Ellamaka 自有的工具配置，由 `dsh-adapter` 采用，不读取 Web 会话。沿用 [Tools 设计](../../../DESIGN-dsh.md#tool-interfaces-and-contracts) 的能力采用规则。

每次升级内置 DSH 随产品交付 TypeScript 迁移脚本。脚本只处理明确知道的 Tools 产品配置及受支持用户参数；没有变更则直接返回。已是新写法时不重复修改；已知旧写法转换为等效设置，保留用户的启停、权限及含义；未知值、冲突和第三方插件不擅自覆盖。只改变内置默认值时无需修改用户文件。能在加载时完成的兼容转换不必写盘。

本机 Home 已确定且可以自动处理时，脚本在受影响的 DSH Tools/Web 挂载并发布 `ready` 之前完成并验证。DSH 准备、锁等待、备份及转换独立于 Server `listen`/`ready` 和原生启动；锁忙时按现有有界等待及降级规则报告 DSH 不可用，备份及转换不得阻塞原生 Server 的启动或请求处理。必要写入受现有排他保护；自动转换所需的备份和失败恢复由产品负责，不要求 Agent 参与。只有转换结果核对通过且 Home 允许正常访问时才启动 Tools。无法自动完成时报告原因，保留原生 OpenCode 和 Workbench。已就绪 Tools 的采用及已开始请求沿用现有规则。同代的 Web 人工操作不阻止已就绪 Tools；需要整份 Home 升代时遵守下节保护。

首次 Onboarding 尚未确定 Home 时允许先启动完成设置所需的 Server；确定 Home 后，同样在受影响的 DSH Tools/Web 挂载并发布 `ready` 之前完成准备和迁移。同代仅涉及 Tools 的转换只门禁 Tools；整份 Home 升代门禁两个 profile。

### 升代期间的保护和收尾

只在确需升代的迁移中使用现有 `state/current.json` 保存「迁移中」状态。`state/current.json` 正常记录为 `{"closureVersion": N}`；迁移中记录仅含 `{"status":"migrating","fromGeneration":N,"toGeneration":M,"migrationId":"<本次迁移路径标识>","phase":"manual-pending"}`，其中 N、M 为正整数且 M > N。`phase` 仅允许 `manual-pending`（人工未完成）、`manual-complete`（人工已完成并核对，纯自动迁移也使用此值）、`withdrawing`（撤回中）。三种迁移中记录均无 `closureVersion` 字段，保留独立的 managed 标记。`migrationId` 由产品与当次指南共享，唯一标识已确认的来源、目标及迁移路径；产品仅接受与自己随包交付的路径及两端代际完全匹配的记录，只在 `manual-complete` 阶段执行自动步骤，不推断旧 DSH 版本。字段缺失、非法或不匹配均保持拒绝正常访问。经过现有 Home 门禁的旧版将迁移中记录视为未知状态，新版将其视为未完成迁移，均拒绝正常 DSH 访问（含新版独立 CLI 插件操作）；锁回收、进程退出均不解除保护。

- 只需自动迁移：产品在现有排他保护下复查来源、确认无 DSH 使用者，保留原代际记录并原子登记 `manual-complete`，备份本次自动步骤涉及的不可重建文件后才写入不兼容内容；在 DSH Tools/Web 挂载并发布 `ready` 之前完成转换和验证，全部完成后原子登记正常目标代际。产品自动步骤仍由存活进程持现有排他保护，Server ready 不等待。
- 需要人工迁移（含 Tools 自动迁移）：新版先提供原生功能与指南。用户委托的单一 Agent 离线执行，退出相关使用者，保存原代际记录；通过一次短时 `home.lock` 排他操作复查原记录未变、无 DSH 使用者并原子登记 `manual-pending`，立即释放锁。登记后备份人工步骤涉及的文件，备份完整才允许不兼容写入；离线逐步执行指南授权的文件或专用迁移操作，不跨步骤持锁、不运行正常 DSH 入口，也不允许另一 Agent 并行迁移。核对人工结果后，通过另一次短时排他操作复查迁移路径与阶段、原子改为 `manual-complete`，立即释放锁。重启对应新版，产品在现有排他保护下核对路径和阶段，备份、完成并验证必要的自动步骤（无需转换则直接返回）；全部必需步骤完成后才原子写入 `{"closureVersion": M}` 并允许 DSH Tools/Web 挂载和发布 `ready`。人工未完成时不执行不兼容自动写入。
- 失败和中断：迁移中状态持续有效，人工未完成或备份未完成时按指南核对后续做或撤回。自动步骤中断时，产品先安全恢复或按已知规则完成，不能确认则保持迁移中并报告；产品负责自动步骤的备份与恢复。纯自动迁移失败且完整恢复时，产品在排他保护下恢复原代际记录。含人工步骤时，若发生自动写入，先由产品确认自动改动已恢复；Agent 再通过短时 `home.lock` 排他操作复查相同路径、阶段和恢复条件，原子改为 `withdrawing` 后立即释放锁，才可还原人工改动。`withdrawing` 不允许产品继续自动升代；撤回可中断后继续。确认全部恢复后，再短时持锁复查记录并原子恢复原 `{"closureVersion": N}` 记录；未确认恢复时保持 `withdrawing`（或尚未开始撤回时的迁移中状态），不启用 DSH。Agent 负责人工备份与恢复，不接管自动迁移内部恢复。

人工操作仍按发行说明离线执行，不增加 App 的开始、完成、撤回按钮或通用迁移管理器；人工迁移仅在单次原子状态切换（含锁内复查）时短暂持 `home.lock`，不在备份、逐步修改或恢复文件期间持续持锁。 每次状态切换由指南指定的单次操作进程复用现有锁协议及原子写入，锁忙或前置状态复查不通过即退出，不改记录及用户文件；不由 Agent 手工创建、删除锁文件。产品正常运行及自动写入仍遵守现有进程级保护。持久记录在人工操作期间与异常退出后继续阻止正常 DSH 启动及受门禁保护的独立 CLI 操作。未实现现有 Home 门禁的历史程序及不经过该门禁的旧版独立 CLI 命令不在此保护范围内，仍须遵守离线退出和禁止运行要求。迁移提示与发行指南明确说明该限制，直到迁移完成或完整撤回。

### 官方迁移说明及用户协作

每次内置 DSH 升级按 [升级 SOP](../../../references/dsh-upgrade-sop.md) 调查并将官方适用的升级说明转成针对 Ellamaka 的操作指南。指南面向负责协助用户的 Agent，说明适用条件、实际 Home、Web/Tools 区别、相关命令、必要的备份、迁移步骤、结果确认和失败回退。官方已有工具优先沿用；与 Ellamaka 无关的操作不照搬。按 [迁移说明模板](../../../references/dsh-migration-guide-template.md) 编写，与当次产品发布绑定。

新版 App 首次启动时，通过现有 Workbench 信息中心发布本版本的 DSH 升级说明及随产品内嵌的迁移指南，提供应用内弹窗查看说明和一键“复制给 Agent”入口（仅在用户点击复制时按需将内置指南写至 `Global.Path.tmp` 并复制指向该路径的简短提示词，要求 Agent 先只读分析并说明步骤与影响、等用户确认后再执行迁移）；CLI 首次启动提示运行 `ellamaka dsh migration guide` 查看内置指南。通知按产品 + DSH 版本 + Home 代际去重，不依赖外部 GitHub 源码仓库链接，也不根据 Home 记录猜测此前使用的是哪个 DSH 版本。是否需要迁移由 Agent 按指南检查本机确定；不适用时不改文件。

人工迁移由用户委托 Agent 按指南完成，不由 App 发起或编排。Agent 核对实际版本与配置，确认需要退出哪些 App，在用户授权后停止相关使用者，需要升代时按上节顺序先登记迁移中，再备份并执行人工步骤，核对后登记人工完成状态；同代人工操作仍先备份再执行。升代时重启新版，由产品完成剩余自动步骤并登记目标代际；失败按上节恢复顺序处理。同代的人工操作不改变代际。用户只需按说明委托 Agent，不要求自行理解版本与配置细节。

共享迁移指南源码保存在 `docs/dsh-migrations/dsh-<来源DSH版本>-to-<目标DSH版本>.md`（实施验收期经用户确认调整：CLI 与 Desktop 共用同一个 Home，合并为单一共享指南 `dsh-0.2.2-rc.3-to-0.3.0-rc.1.md`，删除 `docs/references/` 中的冗余草案，正文不硬编码产品发行号、不引用仓库内部文档，静态内嵌到 CLI 与 Desktop 制品中离线交付；所有 DSH 迁移备份统一存放在 `$WOPAL_HOME/backups/dsh/`）。跨版本升级按实际适用的官方步骤处理；指南未覆盖的来源或配置由 Agent 先报告，不推测或强行修改。Home 代际记录不承担安装目录索引或旧版本使用历史的职责。

### 交付时同步设计与规则

评审本提案时一并确认[升级 SOP](../../../references/dsh-upgrade-sop.md)和[迁移说明模板](../../../references/dsh-migration-guide-template.md)。实施验收后同步现状 DESIGN 和 Agent 规则，不在本提案阶段提前修改现状 DESIGN。

| 现有设计或规则 | 同步内容 |
| --- | --- |
| [主设计](../../../DESIGN.md)、[DSH 基础](../../../DESIGN-dsh.md#dependency-closure-and-runtime-ownership)、[分发](../../../DESIGN-distribution.md) | 版本目录、托管 pnpm、共享 store、完整性检查、Home 代际与发布检查、分时使用规则及 SOP。 |
| [Tools](../../../DESIGN-dsh.md#tool-container)、[DSH Web](../../../DESIGN-dsh.md#web-profile) | 自动迁移、官方插件安装、依赖解析和并发边界。 |
| [Desktop](../../../DESIGN-desktop.md)、[Onboarding](../../../DESIGN-app.md#onboarding)、[Workbench](../../../DESIGN-app.md#shell-architecture-and-routing) | 自动迁移时点、原生功能降级、首次启动的版本说明和 Agent 指南入口。 |
| 项目根与 Cordis 的 AGENTS.md | 升级前读取 SOP，按确认的代际决定升级；删除指纹变化强制升代的要求，保持实际 Home 写入保护。 |

## Acceptance criteria

1. 从无安装的隔离环境通过实际 CLI 和 Desktop 发行制品安装 DSH，用户不需预装 Node/npm/pnpm；核对 Desktop 资源内及 CLI 内嵌释放的固定版本 pnpm 与实际 Node 执行路径，覆盖 Tools-only TUI、独立插件命令及禁用 DSH 的入口；验证平台过滤、完整依赖检查、同版本复用、必要的增量更新、缺失间接包修复和共享 store。原地增量更新先清除就绪标记，强制中断后下次启动走完整校验与重装修复，失败或中断不启用不完整安装，运行中的安装不被修改。首次采用新目录接受重新安装，按指南实测旧指纹目录清理。
2. Workbench 和 CLI 使用托管 pnpm 经官方接口安装用户插件，插件依赖仍在目标 profile；基础安装及 Home 代际不变。验证官方插件版本不兼容提示和锁行为。通过新版实际独立 CLI 入口及其官方子进程验证：同代且安装满足要求时正常操作可用；不同代际、不同安装正在使用或迁移中时，普通 add/remove/install/enable/disable 及可能写入的旧插件存储转换在修改前被拒绝，用户配置、插件文件、公共解析链接及安装保持不变。覆盖独立 CLI 先开始、其他 App 后启动的竞争顺序，确认操作及其子进程退出前不会切换或修改其正在使用的安装；退出后按正常规则继续。
3. 验证使用同一安装的支持入口可并行运行；同代不同 DSH 版本竞争启动时拒绝后一个的 DSH，原生功能可用，两个启动顺序均成立。退出先启动实例后重新启动另一实例，沿用原 Home、不迁移、不重装健康依赖。不同代际的正常访问被拒绝，准备过程中 Home 改变时复查阻止误用。
4. 验证发布检查读取仓库代际记录，精确版本、代际、获批提案匹配；缺失、重复、不一致、未批准或低于已发布最高代际均拒绝；普通代码和依赖变化不强制升代，官方升级资料确定的破坏性 Home 变更才按确认决定升代。不要求全面双向兼容测试、插件兼容矩阵或逐会话验证。
5. 验证 Ellamaka 自己的 Tools 转换规则：旧字段转换、用户设置保留、重复启动、未知值和失败处理；正常启动和首次 Onboarding 确定 Home 后均在受影响的 DSH Tools/Web 挂载并发布 `ready` 前完成可自动迁移；模拟 Home 锁忙、备份慢或失败，确认 Server listen/ready 及时发布且原生请求能独立完成，不等待 DSH。验证代际保护及实际 Tools 启用，不把转换失败当成正常可用。使用隔离 Home 在首次不兼容写入后、完成前强制终止迁移进程，确认锁回收后经过现有 Home 门禁的旧版及新版正常 DSH 运行入口仍被拒绝；自动步骤恢复失败保持保护。
6. 按适用的官方迁移说明编写本次发布的 Agent 指南；用隔离 Home 实际试走指南中 Ellamaka 自己负责的操作、升代保护及失败后的恢复，不扩展为对上游生态的兼容认证。新版首次启动信息中心提供版本说明，指南不依赖推断旧 DSH 版本；人工迁移不增加 App 编排或确认按钮。原生功能在 DSH 不可用时仍可启动。覆盖纯自动、纯人工和自动与人工共同升代：人工未完成时不执行不兼容自动写入；人工完成后重启，自动步骤在 DSH Tools/Web 挂载并发布 `ready` 前完成；仅全部完成才登记正常目标代际；任一失败或中断均不得提前登记，撤回须先确认产品自动改动已恢复，再登记 `withdrawing`、恢复人工改动、最后恢复原代际；撤回中断不得触发自动升代。验证迁移中及锁回收后的新版独立 CLI 写入拒绝，核对指南明确禁止不受保护的旧版独立 CLI 操作，并实测单独进程短时持锁切换三种迁移阶段、人工步骤跨进程且无持锁仍拒绝正常入口；非法或路径不匹配记录不得触发自动升代。
7. 同步相关 DESIGN、Agent 规则与 SOP；核对正式指南链接及版本信息。真实发行制品的 Electron、支持平台、PTC、安装失败及并发保护按实际产品边界验收。
8. CLI 和 Desktop 实际发行制品均安装并运行精确的 DSH `0.3.0-rc.1`，核对实际 Node 版本满足目标要求，验证既有 Web、Tools、Bridge、PTC 和独立插件操作可用及原生启动边界不变；用隔离的 `0.2.2-rc.3` 第 5 代默认 JSONL Home 验证升到第 6 代、旧会话可读、旧版 DSH 被代际门禁拒绝、已知 Tools patch 转换及重复运行无额外写入。覆盖含旧/新行冲突的人工分支、未知配置的保护、实际支持的自定义 Web patch 与可选 SQLite schema 1→3 的定向隔离验证（备份、失败不替换原库、完成后才允许正常使用），交付对应 Agent 指南。代际决定和指南与实际目标制品一致。

## Review and Verification

- **Verdict**: PASS
- **Delivery candidate**: `feat/dsh-upgrade-migration` / `c1c9b2790e4d8607585719bea985a4c2a8ae17f6`；delivery_base=`d24a6880feaf079d84bb161df86ce09bc6510275`；复审范围 `951b411d7b..c1c9b2790e`（7 文件、337 行完整修复 diff）；Delivery: direct。
- **Findings**: 0 Blocker / 0 Warning。仅验证第二轮 B-02-R、B-07 与直接影响，两项均关闭；不代表全量制品验收或用户最终验收。

### Review dimensions and results

| 维度 | 实际检查范围 | 结果 |
| --- | --- | --- |
| Code correctness | state-only 标记恢复的排他保护、真实 5→6 转换和运行租约、提交失败恢复撤回、标记写失败、普通 managed/fresh Home、CLI/Desktop 通知与指南 | PASS（本轮范围）；B-02-R、B-07 已关闭 |
| Code quality | 修复 diff、既有 publishMarker/锁与迁移流程复用、通知生成和直接调用、两组回归断言的旧源码重放 | PASS（本轮范围）；未新增依赖或替代流程 |
| Delivery quality | Proposal 授权和 AC、DESIGN-app/DESIGN-dsh 与通知实现/注释、实际验证及文档门禁 | PASS（本轮范围）；B-06 已知基线按用户决定放行；制品/E2E 尚未验证 |

### Verification results

**B-02-R**：`packages/ellamaka-cordis/src/runtime/home-guard.ts:350-388` 在同一排他锁内读状态并在已匹配产品迁移分支中先调用 publishMarker；失败立即返回，不进入 runAutoMigration。本人使用真实 prepareDshHome/createAutoMigration5To6、隔离 Home 及仅针对写入点的故障注入验证：

| 场景 | 实际结果 |
| --- | --- |
| state-only gen5 正常迁移 | marker 恢复时 exclusive 锁存在；写入顺序 marker → migrating → gen6；Tools 转换后为 managed gen6，运行租约 ok，自动恢复标记已清除 |
| state-only gen5 最终提交失败 | 返回 DSH_HOME_STATE_WRITE_FAILED；识别为 migrating manual-complete，恢复标记存在；恢复前 begin-withdraw 拒绝；recover-auto 恢复原 Tools 字节，begin-withdraw → finish-withdraw 成功，最终 managed gen5，恢复标记清除 |
| managed 标记恢复失败 | 只尝试 marker 写入（锁存在），返回 DSH_HOME_STATE_WRITE_FAILED/homeVersion=5；state-only gen5 记录及 Tools 原始字节完全不变，无迁移恢复标记、无迁移备份；未启动不兼容写入 |
| 普通 managed gen5→6 | 正常转换，managed gen6，运行租约 ok |
| fresh gen6 | 正常初始化，managed gen6，运行租约 ok |

**B-07**：`docs/DESIGN-app.md:123,125`、`docs/DESIGN-dsh.md:47` 与 `packages/opencode/src/workbench/dsh-release-notice.ts:14,42-48,65-80,119-124` 已同步。去重 ID 由 product + DSH version + Home generation 构成；同代普通后续发行不重复通知。本人调用真实 resolveDshReleaseNotice 模拟 CLI 2.0.10→2.0.11、Desktop 2.0.9→2.0.10，确认各产品 ID/指南 URL 保持不变，summary 显示当前版本并标注原指南发行（CLI v2.0.10、Desktop v2.0.9），agentPrompt 同样明确标注，两个指南文件的发行信息与路径一致。静态追踪 App BFF 直接返回通知、Workbench 按 notice.id 持久去重、显示当前版本，打开指南使用 guideUrl、复制动作使用 agentPrompt；UI 链接按钮仍是通用的“查看升级说明”，不是独立的版本标签，指南正文及复制内容标明所属版本。未运行真实 GUI。

本人实际运行（macOS arm64，候选 worktree，隔离临时目录及 WOPAL_HOME）：

| 检查 | 结果 |
| --- | --- |
| Git HEAD/branch/status/diff --check | 与指定候选吻合；起始工作树干净；完整本轮 7 文件 diff 已审阅，diff --check 无报告 |
| Cordis migrations + home-guard + home-lock | 51 pass / 0 fail，3 文件 |
| opencode dsh-release-notice.test.ts | 2 pass / 0 fail |
| 独立 Home 探针 | 上述五个场景均 PASS |
| 独立通知探针 | CLI、Desktop 两组模拟均 PASS |
| App test:unit --force-exit src/pages/workbench/parts/status-bar.test.ts | exit 0；包脚本自带 ./src，实际运行范围并非仅指定文件；未独立核对末尾测试总数 |
| Home generation gate | PASS（8 个已发布 release、33 个失败尝试 tag 排除、published frontier=3） |
| verify-docset.py --strict --check-sync --base delivery_base | FAIL，仅历史跨仓库链接 B-06；全部代码同步映射通过，按用户授权不计交付 Blocker |
| verify-proposals.py | PASS（12 文件，历史跨仓库链接 warning） |

修复前后重放：在空间临时目录导出 951b411d7b 的相关 runtime 与 opencode 源码，使用 c1c9b2790e 的测试文件，复用候选依赖（opencode 的 workspace 依赖来自候选；被测通知文件确为旧源码），未改原工作树源码。旧通知首次重放因导出范围不足缺模块，补齐旧 opencode 源码后有效重放，以下均为真实断言失败而非加载错误。

| 变更用例 | 951b411d7b | c1c9b2790e |
| --- | --- | --- |
| migrations.test.ts B-02 | FAIL：实际 state-only gen6 而非 managed | PASS |
| migrations.test.ts B-02-R | FAIL：提交失败状态为 unknown 而非 migrating | PASS |
| dsh-release-notice.test.ts 变更的版本说明用例 | FAIL：缺少随原发行发布的指南标签（同文件未改的 stderr 用例 PASS） | PASS |

实施者提供的候选结果（未全部独立重跑）：lint gate、format、test-isolation、typecheck 15/15、Cordis test:ci 521 pass、test:integration 50 pass、opencode 定向 13 pass、ellamaka-app test:ci 1330 pass。上述提供结果与本人实际验证分开记录。

### Other notes

- B-06：`docs/proposals/implemented/architecture/2026-12-02-unify-development-flow.md:83` 历史跨仓库链接按用户确认放行；文档校验原始结果仍 FAIL，不宣称通过。更早代际通用升代、通用有效配置引擎及 SQLite 覆盖层识别按确认排除；W-01 两件 pnpm 资源已获授权且此前复核关闭。
- 本次未重新构建 CLI/Desktop 实际制品、未重跑打包 E2E；此前未完整验证的正常 official 子进程制品操作、原生跨平台、远端发布、真实历史会话/PTC/权限、强杀等验收范围仍未验证，不以本轮定向 PASS 代替最终制品验收。标记写失败由独立故障注入探针验证，实施者新增持久回归测试覆盖成功与最终提交失败两种场景，并非声称该故障分支已有独立持久测试。
- 仅替换本 Proposal 的 Review and Verification，保持 approved、原目标设计、授权范围及 AC 不变；不修改业务/测试代码、不操作主仓库、不合并、不归档、不替代用户最终验收。

## References

- [DSH Releases](https://github.com/deepseek-ai/deepseek-harness/releases)提供各版本的发布记录。
- [DSH 0.2.2-rc.4](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.2-rc.4)、[0.2.2-rc.5](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.2-rc.5)、[0.3.0-rc.1](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.1)是本次跨版本升级的官方发布依据；目标版本包含 Node 最低版本、Cordis、工具注册和 PTC 等变化。
- [DSH 安装包内容](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.3/apps/cli/README.zh.md#安装包内容)说明随官方 CLI 和 Desktop 附带的升级指南。
- [DSH 持久化变更记录](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.3/docs/persistence-changes/README.zh.md)说明上游如何记录持久化兼容性和迁移决定。
- [目标版本 Session 格式](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/docs/session-format-status.zh.md)、[工作目录事件](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/docs/persistence-changes/2026-11-13-workspace-root-change.zh.md)、[操作卡片事件](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/docs/persistence-changes/2026-11-17-action-card-decision-event.zh.md)、[侧边会话头部](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/docs/persistence-changes/2026-11-20-side-session-origin.zh.md)说明默认 V4 日志的实际向后不兼容。
- [目标版本官方升级指南目录](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.3.0-rc.1/docs/upgrade-guide)包含跨版本配置、运行时和 API 迁移；其中 [SQLite 存储迁移](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/docs/upgrade-guide/v0.2.3-alpha.2/sqlite-event-rows/guide.zh.md)、[工具根注册表](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/docs/upgrade-guide/v0.2.3-alpha.2/tool-registry-roots/guide.zh.md)及 [Session Store 拆分](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/docs/upgrade-guide/v0.2.3-alpha.3/session-store-package/guide.zh.md)直接影响本次迁移。
