# Legacy GUI Cleanup and Unified Entry

Status: approved

- **Class**: simplification
- **Created**: 2026-12-14
- **Review**: PASS — 2026-12-14
- **Approved**: 2026-12-14 — Sam
- **Authorized scope**: 批准以 Workbench 为唯一正式桌面工作界面，移除原 OpenCode 首页、目录会话页面及其独立 Layout、随之失去消费者的模块与 `poc/web/` 原型，并把根路径改为无业务状态的统一入口；不包含移动端路由或承载形态决定、不改变 Workbench/Onboarding/Server/SDK/DSH 既有契约、不放宽 `public-ui` 白名单。
- **Delivery**: direct

## Problem

Ellamaka 的正式 Browser/Desktop 工作界面已由 Workbench 承担，但 App 仍保留原 OpenCode 首页、目录会话页面及其独立 Layout，同时维护两套导航、Provider 装配、界面状态与部分测试。早期 `poc/web/` 已被标记废弃，仍留在仓库并有专门的工程检查排除规则。两类遗留代码增加阅读、修改和验证成本，且使产品入口职责不清。

本次目标是让 Workbench 成为唯一的正式桌面工作界面，清除已经退役的 GUI 与实验代码，保留现有产品功能及稳定的访问契约，并让根路径可以在未来承载其他用户渠道的入口职责。

## Design Basis

- [Ellamaka 主设计](../../../DESIGN.md)、[Official App](../../../DESIGN-app.md#shell-architecture-and-routing)：现有共享 Browser/Desktop App、Workbench Panel 按目录加载实例、公共 SDK 与私有 BFF 的分工仍然有效。本提案改变的是 `/` 和原目录会话页面的界面职责，以及服务两套 GUI 的装配逻辑；`/workbench` 与 `/onboarding` 的正式路由保持不变。
- [App 启动门禁](../../../DESIGN-app.md#application-startup-gate)、[Desktop](../../../DESIGN-desktop.md)、[SDK](../../../DESIGN-ellamaka-sdk.md)、[DSH Web](../../../DESIGN-dsh.md#web-profile)：保持 Setup 实时事实、认证、Server/sidecar 生命周期、DSH 独立界面及权限语义，保持底层 Runtime 不依赖 App。
- [Testing and Verification](../../../DESIGN-testing-verification.md)：沿用现有分层测试、隔离、收缩式质量基线及真实产品验证机制。
- [WopalSpace PRD](../../../../../../docs/products/wopal-space/PRD.md) 与 [产品架构](../../../../../../docs/products/wopal-space/DESIGN.md)：Workbench、Desktop、Mobile 是同一空间的不同用户渠道，共享会话与产品能力。
- [移动端伴侣 App 草案](../../../../../../docs/products/wopal-space/proposals/proposed/feature/2026-09-05-mobile-companion-app.md)：移动端面向收集、对话、进度、通知与审批及会话延续；承载形态、界面来源、连接方式和交付归属尚未确定。本提案只保持未来入口选择自由，不批准该草案的任何待定设计。

## Proposal

### Unified Application Entry

共享 App 的根路径是产品统一访问入口，不承载工作台、目录会话或其他具体业务界面的 Layout，不持有业务状态。Workbench 仍是已初始化用户的默认工作界面。

| GUI 路径 | 行为 |
| --- | --- |
| `/` | 先经现有 StartupGate 检查 Setup，再以替换历史记录的客户端导航进入 `/onboarding` 或 `/workbench`。 |
| `/startup` | 保留 Desktop 当前中立启动入口及既有跳转语义；初始化完成后进入 `/workbench`。 |
| `/onboarding` | 保留 Browser/Desktop 共用初始化向导及完成后的 Workbench 跳转。 |
| `/workbench` | 保留正式工作台与既有深度链接 `/workbench?session=ID`；正常直达不经根入口绕行。 |
| 原 `/:dir`、`/:dir/session/:id?` | 退役旧页面；已进入 GUI 时轻量回退至默认工作界面，不挂载旧 Layout 或按旧 URL 启动目录实例。旧目录 URL 不再承担目录选择或新建会话契约。 |

Setup 未锁定 Home 或未完成时，继续由现有门禁阻止进入 Workbench 并引导 Onboarding；检查失败显示重试，不自动使用其他 Home、不启动目录实例。离开 Onboarding 时仍重新检查 Setup。已完成 Setup 时，根入口的 `?session=ID` 原样交给 Workbench 的现有深链解析器；未完成 Setup 时沿用现有初始化优先语义，不另建待处理深链状态。Web 入口继续由现有认证处理先消费并清除 `auth_token`，跳转不得传播凭据或把任意查询参数解释为跳转地址。历史 Workbench 地址、已发出的 Workbench 通知及 CLI 输出地址不变；当前仍可触达的产品导航须全部指向正式界面或使用 Workbench 已有的操作能力。

客户端轻量回退仅适用于已进入 GUI 的场景（无密码访问、携带有效认证的请求或应用内导航），仍遵守 StartupGate。开启服务端密码认证（`ELLAMAKA_SERVER_PASSWORD`）时，未认证的直接 HTTP 请求访问非公开文档路径（含旧 `/:dir`、`/:dir/session/:id?`）继续由服务端返回 `401`，不加载 SPA、不触发客户端回退，不放宽 `public-ui` 白名单。

根路径及退役 GUI 的回退不得挂载旧 Layout、执行全局目录实例初始化或创建会话。未匹配的 GUI 路径不得覆盖 Server API、DSH 或静态资源的路由与错误处理。旧 OpenCode 专属地址不再承诺恢复原页面或旧页面独有的状态；用户仍能从 Workbench 找到其原有会话。若清理中发现某条旧地址仍被现行产品入口生成，必须先迁移生成方并保护其用户可观察的有效操作，不能用回首页代替该操作。

### Retire the Legacy GUI

移除原 OpenCode 首页、独立目录 Layout 和独立会话页面及其仅有的导航、视图切换、路由专属状态与 Provider。Browser/Desktop 不再存在可切换回旧 GUI 的入口。Workbench 内的会话创建、定位、切换、设置与其他已交付能力由其现有业务所有者继续负责，不因旧页面退役而失去入口。

会话错误通知点击及命令面板选中会话是仍在使用的产品入口，两者均迁移至 Workbench 既有会话定位能力，定位目标会话所属 Space/Panel，沿用现有目标不可访问及面板占用处理，不得通过旧路由的通用回退代替会话定位。无会话 ID 的错误通知进入正式工作界面，不虚构目标会话。

删除以实际可达依赖关系为依据：从正式 App、Workbench、Onboarding、Desktop、共享组件及现行测试的入口检查直接和传递引用，以及动态导入、路由、快捷键、资源和样式引用。旧页面目录内仍被 Workbench 或其他有效入口使用的 Chat 时间线、Composer、会话模型、文件查看、终端、权限、通知等模块及公共 Provider 继续保留；确有旧 Layout 依赖时仅解耦必要部分，并保持既有行为。目录或文件的历史来源不是删除依据，不为统一命名而进行大规模搬迁。

App 根组件仅装配正式界面需要的共享 Provider 与启动门禁；目录级上下文仍由 Workbench Panel 按自身目录持有，Onboarding 不提前查询未绑定 Home。保留现有 Server 切换、凭据变更后的 Provider 重建、错误恢复、SSE 订阅与按需目录实例语义。已有会话、消息、配置、草稿、Workbench 布局、PTY 重连提示及服务端资源的归属和持久化格式不变。旧界面专属本地状态停止使用，不主动清除用户已有存储。

### Retire POC and Its Residues

从产品仓库移除已经废弃的 `poc/web/` 原型（实验服务、PTY bridge、静态界面、独立依赖及确认属于实验的反馈记录等 Git 跟踪内容），不保留另一份可执行归档；历史代码由 Git 保留。核对 POC 中未被正式产品覆盖的移动端交互设想，将确有后续研究价值的发现报告给用户，不改变现有移动端草案，也不把原型功能当作本次应交付的移动端能力。归属不明、未跟踪文件或真实用户反馈须按空间删除保护另行处理，不随目录盲删。

同步移除专门为 POC 或退役 GUI 设置的 lint/format 排除、过时注释、无消费者的组件、样式、翻译、静态资源、脚本、依赖及测试。依赖、测试和质量基线只在证明确实失去消费者或验证对象时收缩；共享能力的覆盖不可随旧页面删除而消失。

### Preserve Product and Server Contracts

- 正式 Workbench 的 Space/General、Panel、Chat/TUI/Context、Inspector、分屏终端、模型与推理档位、权限审批、通知、DSH、连接诊断及布局恢复保持现有行为；不重写其 Store、Action 或资源生命周期。
- `ellamaka web`、`ellamaka serve`、Desktop 初始路由、Onboarding 完成入口及已发布 Workbench 深链继续使用现有正式地址。API 路径（包括 `/workbench/session-tree`、`/workbench/dsh-url`、`/workbench/settings/gateway`）、SDK/BFF 契约、生成客户端、Server 认证与公开静态文档的既有精确匹配范围不随 GUI 清理迁移或放宽。
- 不改变原生 CLI/TUI、Runtime、Session/PTY/Tool、WopalSpace 领域服务、DSH 核心与官方 Web 界面、公开 SDK 或通用 UI 基础库的产品职责。必要的依赖解耦限于清理范围，保持接口行为。
- 根入口不提前引入移动端视图、设备识别、UA 分流、跨端框架、新接口、推送或配对机制；未来 Mobile 可依据其独立提案决定是否扩展入口。现有公共会话能力保持与桌面 Layout 解耦，不为尚无消费者的未来功能保留死代码。

## Design Decisions

保留 `/workbench` 而非迁移至 `/`：路由迁移主要带来 URL 简洁这一有限收益，却会触及启动策略、认证刷新、通知链接、Server 切换及已有测试。由根入口跳转可实现相同的产品收敛目标，并保留移动端未来的入口选择；因此将清理风险限制在旧 GUI 及必要的入口适配。

保留 `/startup`：其是已存在的 Desktop 中立启动机制，与根路径职责可以共存；合并两者不会增加本次清理的核心价值，反而扩大 Desktop 生命周期回归范围。

## Acceptance criteria

1. Browser 访问 `/` 时，已完成 Setup 进入 `/workbench`，未完成 Setup 进入 `/onboarding`；Setup 查询失败可重试，不能绕过门禁。验证真实路由与 Provider 行为：入口及未完成 Setup 不激活目录 Runtime、不查询未绑定 Home；离开 Onboarding 重新检查，完成后正常进入工作台。Desktop 继续通过原 `/startup` 进入对应界面。
2. `/workbench` 及既有 `?session=ID` 链接能直接打开工作台；已完成 Setup 后访问 `/?session=ID`，同样由 Workbench 定位已有会话至对应 Space/Panel。分别验证点击带会话 ID 的错误通知、在命令面板选中会话，均定位实际目标会话而非仅打开默认工作台；无效或不可访问目标沿用现有失败处理，无会话 ID 的错误通知进入正式工作界面。产品导航不再进入已退役页面，其他有效的会话、设置及通知入口保持等价操作结果。旧目录地址仅在无密码访问、携带有效认证或应用内导航且已进入 GUI 时轻量回退，不创建会话或激活旧目录；带密码且未认证的直接 HTTP 请求返回 `401`，不触发 GUI 回退。
3. 通过真实 HTTP/浏览器入口验证无密码与带密码访问（包括现有 CLI 生成的认证 URL、根入口带认证参数、Workbench 刷新、认证失败与恢复）。开启 `ELLAMAKA_SERVER_PASSWORD` 后，未认证的直接 HTTP 请求访问非公开文档路径（包括旧目录及旧会话地址）返回 `401`；携带有效认证进入 GUI 后可按第 2 条回退。认证参数消费后不出现在后续 URL；`public-ui` 白名单保持不变，未认证请求不能访问受保护的 BFF/API；DSH 路由和认证继续正常。
4. Workbench 回归验证：Space/General、多 Panel、Chat/TUI/Context、模型与档位、工具展示、权限交互、通知、Inspector、终端及 DSH 保持可用。验证目录实例仍按 Panel 需求加载；Server 切换、断线恢复和凭据变更后的界面行为保持原契约。
5. 使用隔离 Home 和既有布局/会话测试数据验证升级后恢复：会话、消息、模型选择、草稿和布局可继续使用，刷新或短暂断线不等于主动删除 PTY，显式关闭仍按既有规则回收资源。不存在因清理触发的用户数据删除、持久化格式迁移或重复创建会话。
6. 仓库不再包含旧 GUI 页面实现、旧新界面切换机制或 Git 跟踪的 POC 原型；正式入口不存在对退役页面及其专属依赖的引用，仍有消费者的共享模块及有效测试得以保留。POC 与旧 GUI 专属工程配置、资源及无效依赖清理完成，既有质量门禁不被放宽。
7. 按现行验证设计选择最低充分层级：App 路由/组件及状态测试、Workbench boundary check、BFF 边界检查、Server HTTP/认证集成测试、既有 Workbench Playwright 回归及必要的主入口用例；如调整测试文件先运行测试隔离检查。交付前通过仓库 lint、format、typecheck、全量本地 CI 复刻及相应文档检查。验证真实 Browser 与 Desktop 构建产物及目标宿主主链路，Desktop 原生 Windows 验证按项目既有要求执行；未覆盖的环境不得报为通过。
8. 实施验证后同步受影响的现状 DESIGN、README、AGENTS 及其对应语言版本；历史文档不追溯修改。没有新增 Mobile 路由或提前决定承载形态，既有移动端草案仍保持独立且未获实施授权。

## Review and Verification

- **Verdict**: PASS (0 Blocker / 0 Warning)
- **Candidate**: `feature/legacy-gui-cleanup`，HEAD/定向复审基线 `00da7651d7f935cb488d6e1eaadef89aa8b07921`；当前未提交候选（排除提案记录）`git diff 00da7651d7 -- . ':!docs/proposals'` SHA-256 `b8d4b35ed1d98f50ccfcaf905af66c8923b3f2786e9147e55f528dcbc312f143`，与用户指定及 CI 日志一致。
- **Scope**: 仅 B-01 的终端退出与清理，特别是上一轮新旧 PTY 清理保护回归。B-02/W-01 保持前轮关闭，不重新评审；Issue #286、原 GUI 删除审计不在范围。

### Review dimensions and results

| Dimension | Actual scope | Status |
| --- | --- | --- |
| Code correctness | 旧 PTY 回收与新 PTY 退出、探测返回、显式关闭、保留活跃资源 | PASS |
| Code quality | 清理保护粒度、当前 PTY 身份核验及 Action/Manager 边界 | PASS |
| Delivery quality | 候选哈希、回归测试、CI 证据、DESIGN 同步及边界检查 | PASS |

B-01 已关闭：`workbench-actions.ts` 将回收保护限定为正在清理的 PTY ID，退出/恢复只处理面板当前匹配 ID，异步恢复探测结束后再次核验身份及代际。已确认替换的提交边界保持不变。新旧 PTY 不会因共享面板而相互阻断；正常 TUI 退出、权威 dead 的分屏恢复、活跃分屏保留、迟到旧回调、迟到探测及显式关闭均有回归覆盖。前轮三种中断场景保留，并改用 WebSocket 已连接及实际 DELETE 请求/响应同步。

### Verification results

**本轮独立执行（当前候选，macOS worktree）：**
- `bun run check:test-isolation` PASS（785 文件，587 既有基线，0 new/0 stale）。
- App `bun run test:unit --force-exit`：1267 pass、0 fail（153 文件）；确认新 PTY alive/dead、旧 PTY 迟到 ensure、显式 split close、迟到 liveness 等测试均实际执行通过。
- App 专项 Playwright：3/3 pass（7.5s），覆盖重新选择原会话、选择另一会话、移除 query。前轮曾超时的 select another 本次通过。
- 独立临时探针：使用实际 Workbench Store、Workbench Actions、生产 Store/PTY port 适配及 PtyManager，仅替换 SDK 后端；延迟旧 split DELETE，创建新的 split/TUI，验证旧退出 stale，活跃新 split unchanged，退出新 split committed 并清空 ID/关闭分屏，退出新 TUI committed 并回 Chat；最终只 DELETE 两个旧 ID，新会话绑定不变。1 pass，0 fail，16 断言。未修改交付源码。
- `check:workbench-boundaries`（0 tracked debt）、`verify-docset.py docs --main DESIGN.md --strict --check-sync --base main`、`git diff --check 00da7651d7` PASS。
- 查阅 `.wopal-space/.tmp/legacy-gui-pty-exit-ci.log`：HEAD、SHA-256 与候选一致，16 项 CI PASS，App E2E 43/43；未独立重跑全仓 CI。未验证真实宿主 PTY、打包 Browser/CLI、Desktop/Windows；不扩大定向复审范围。
- 评审不代替用户验收；提案仍 approved，不写 Verification 页头。未修改源码、未提交、未推送、未操作主工作区或 Desktop。
