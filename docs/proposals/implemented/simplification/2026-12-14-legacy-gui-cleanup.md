# Legacy GUI Cleanup and Unified Entry

Status: implemented

- **Class**: simplification
- **Created**: 2026-12-14
- **Approved**: 2026-12-14 — Sam
- **Authorized scope**: 批准以 Workbench 为唯一正式桌面工作界面，移除原 OpenCode 首页、目录会话页面及其独立 Layout、随之失去消费者的模块与 `poc/web/` 原型，并把根路径改为无业务状态的统一入口；不包含移动端路由或承载形态决定、不改变 Workbench/Onboarding/Server/SDK/DSH 既有契约、不放宽 `public-ui` 白名单。
- **Delivery**: direct

## Problem

Ellamaka 的正式 Browser/Desktop 工作界面已由 Workbench 承担，但 App 仍保留原 OpenCode 首页、目录会话页面及其独立 Layout，同时维护两套导航、Provider 装配、界面状态与部分测试。早期 `poc/web/` 已被标记废弃，仍留在仓库并有专门的工程检查排除规则。两类遗留代码增加阅读、修改和验证成本，且使产品入口职责不清。

本次目标是让 Workbench 成为唯一的正式桌面工作界面，清除已经退役的 GUI 与实验代码，保留现有产品功能及稳定的访问契约，并让根路径可以在未来承载其他用户渠道的入口职责。

## Design Basis

- [Ellamaka 主设计](../../../DESIGN.md)、[Official App](../../../DESIGN-app.md#shell-architecture-and-routing)：现有共享 Browser/Desktop App、Workbench Panel 按目录加载实例、公共 SDK 与私有 BFF 的分工仍然有效。本决策改变的是 `/` 和原目录会话页面的界面职责，以及服务两套 GUI 的装配逻辑；`/workbench` 与 `/onboarding` 的正式路由保持不变。
- [App 启动门禁](../../../DESIGN-app.md#application-startup-gate)、[Desktop](../../../DESIGN-desktop.md)、[SDK](../../../DESIGN-ellamaka-sdk.md)、[DSH Web](../../../DESIGN-dsh.md#web-profile)：保持 Setup 实时事实、认证、Server/sidecar 生命周期、DSH 独立界面及权限语义，保持底层 Runtime 不依赖 App。
- [Testing and Verification](../../../DESIGN-testing-verification.md)：沿用现有分层测试、隔离、收缩式质量基线及真实产品验证机制。
- [WopalSpace PRD](../../../../../../docs/products/wopal-space/PRD.md) 与 [产品架构](../../../../../../docs/products/wopal-space/DESIGN.md)：Workbench、Desktop、Mobile 是同一空间的不同用户渠道，共享会话与产品能力。
- [移动端伴侣 App 草案](../../../../../../docs/products/wopal-space/proposals/proposed/feature/2026-09-05-mobile-companion-app.md)：移动端面向收集、对话、进度、通知与审批及会话延续；承载形态、界面来源、连接方式和交付归属尚未确定。本决策只保持未来入口选择自由，不批准该草案的任何待定设计。

## Decision

### Unified Application Entry

共享 App 的根路径是产品统一访问入口，不承载工作台、目录会话或其他具体业务界面的 Layout，不持有业务状态。Workbench 仍是已初始化用户的默认工作界面。

| GUI 路径 | 行为 |
| --- | --- |
| `/` | 先经现有 StartupGate 检查 Setup，再以替换历史记录的客户端导航进入 `/onboarding` 或 `/workbench`。 |
| `/startup` | 保留 Desktop 当前中立启动入口及既有跳转语义；初始化完成后进入 `/workbench`。 |
| `/onboarding` | 保留 Browser/Desktop 共用初始化向导及完成后的 Workbench 跳转。 |
| `/workbench` | 保留正式工作台与既有深度链接 `/workbench?session=ID`；正常直达不经根入口绕行。 |
| 原 `/:dir`、`/:dir/session/:id?` | 不再挂载旧页面；已进入 GUI 时轻量回退至默认工作界面，不按旧 URL 启动目录实例。旧目录 URL 不承担目录选择或新建会话契约。 |

Setup 未锁定 Home 或未完成时，由现有门禁阻止进入 Workbench 并引导 Onboarding；检查失败显示重试，不自动使用其他 Home、不启动目录实例。离开 Onboarding 时重新检查 Setup。已完成 Setup 时，根入口的 `?session=ID` 原样交给 Workbench 的现有深链解析器；未完成 Setup 时以初始化优先，不建立待处理深链状态。Web 入口继续由现有认证处理先消费并清除 `auth_token`，跳转不得传播凭据或把任意查询参数解释为跳转地址。历史 Workbench 地址、已发出的 Workbench 通知及 CLI 输出地址保持不变；产品导航指向正式界面或使用 Workbench 已有的操作能力。

客户端轻量回退仅适用于已进入 GUI 的场景（无密码访问、携带有效认证的请求或应用内导航），仍遵守 StartupGate。开启服务端密码认证（`ELLAMAKA_SERVER_PASSWORD`）时，未认证的直接 HTTP 请求访问非公开文档路径（含旧 `/:dir`、`/:dir/session/:id?`）由服务端返回 `401`，不加载 SPA、不触发客户端回退，`public-ui` 白名单保持原范围。

根路径及旧 GUI 地址的回退不挂载旧 Layout、不执行全局目录实例初始化，也不创建会话。未匹配的 GUI 路径不覆盖 Server API、DSH 或静态资源的路由与错误处理。旧 OpenCode 专属地址不承诺恢复原页面或旧页面独有的状态；用户仍能从 Workbench 找到其原有会话。现行产品入口已迁移为先定位生成方，没有用回首页代替会话定位。

### Retire the Legacy GUI

原 OpenCode 首页、独立目录 Layout 和独立会话页面及其仅有的导航、视图切换、路由专属状态与 Provider 已移除。Browser/Desktop 不存在可切换回旧 GUI 的入口。Workbench 内的会话创建、定位、切换、设置与其他已交付能力由其现有业务所有者继续负责。

会话错误通知点击及命令面板选中会话使用 Workbench 既有会话定位能力，定位目标会话所属 Space/Panel，沿用现有目标不可访问及面板占用处理，不通过旧路由通用回退代替。无会话 ID 的错误通知进入正式工作界面，不虚构目标会话。

删除范围以正式 App、Workbench、Onboarding、Desktop、共享组件及现行测试的实际可达依赖为准，覆盖直接与传递引用以及动态导入、路由、快捷键、资源和样式引用。仍被 Workbench 或其他有效入口使用的 Chat 时间线、Composer、会话模型、文件查看、终端、权限、通知等模块及公共 Provider 继续保留，只解耦旧 Layout 的必要依赖。

App 根组件只装配正式界面需要的共享 Provider 与启动门禁；目录级上下文由 Workbench Panel 按自身目录持有，Onboarding 不提前查询未绑定 Home。Server 切换、凭据变更后的 Provider 重建、错误恢复、SSE 订阅与按需目录实例语义保持不变。已有会话、消息、配置、草稿、Workbench 布局、PTY 重连提示及服务端资源的归属和持久化格式保持不变；旧界面专属本地状态停止使用，不主动清除用户已有存储。

### Retire POC and Its Residues

`poc/web/` 原型（实验服务、PTY bridge、静态界面、独立依赖及确认属于实验的反馈记录等 Git 跟踪内容）已从产品仓库移除，不保留另一份可执行归档；历史代码由 Git 保留。POC 中未被正式产品覆盖的移动端交互设想仍作为后续研究输入，不改变现有移动端草案，也不作为本次交付的移动端能力。归属不明的文件、未跟踪文件或真实用户反馈按空间删除保护另行处理。

为 POC 或旧 GUI 设置的 lint/format 排除、无消费者的组件、样式、翻译、静态资源、脚本、依赖及测试已一并清理。依赖、测试和质量基线只在证明确实失去消费者或验证对象时收缩，共享能力的覆盖随旧页面删除得到保留。

### Preserve Product and Server Contracts

- 正式 Workbench 的 Space/General、Panel、Chat/TUI/Context、Inspector、分屏终端、模型与推理档位、权限审批、通知、DSH、连接诊断及布局恢复保持原行为。
- `ellamaka web`、`ellamaka serve`、Desktop 初始路由、Onboarding 完成入口及已发布 Workbench 深链继续使用既有正式地址。API 路径（包括 `/workbench/session-tree`、`/workbench/dsh-url`、`/workbench/settings/gateway`）、SDK/BFF 契约、生成客户端、Server 认证与公开静态文档的既有精确匹配范围保持不变。
- 原生 CLI/TUI、Runtime、Session/PTY/Tool、WopalSpace 领域服务、DSH 核心与官方 Web 界面、公开 SDK 或通用 UI 基础库的产品职责保持不变；依赖解耦限于清理范围，接口行为保持一致。
- 根入口不引入移动端视图、设备识别、UA 分流、跨端框架、新接口、推送或配对机制；未来 Mobile 可依据其独立提案决定是否扩展入口。公共会话能力保持与桌面 Layout 解耦，不为尚无消费者的未来功能保留死代码。

## Design Decisions

保留 `/workbench` 而非迁移至 `/`：路由迁移主要带来 URL 简洁这一有限收益，却会触及启动策略、认证刷新、通知链接、Server 切换及已有测试。由根入口跳转可实现相同的产品收敛目标，并保留移动端未来的入口选择；清理风险因此限制在旧 GUI 及必要的入口适配。

保留 `/startup`：其是已存在的 Desktop 中立启动机制，与根路径职责可以共存；合并两者不增加本次清理的核心价值，反而扩大 Desktop 生命周期回归范围。

## Consequences

- **移动端入口仍待独立决策**：根入口只承担 Setup 门禁与转到正式界面；未来 Mobile 的承载形态、入口、认证与设备机制仍由独立提案决定，不在本次清理范围内。
- **旧目录 URL 不再恢复原页面**：旧 OpenCode 专属地址退化为正式界面回退；依赖旧目录选择、新建会话或旧页面专属状态的链接或外部习惯需要迁移到 Workbench 的对应操作。
- **`ellamaka://` 深链尚未接入 Workbench**：Desktop 深链暂保持现状，后续由独立 Issue 跟踪；本次清理不承诺旧深链产生新的界面定位行为。
- **用户本地旧界面状态不主动清除**：旧界面专属本地状态停止使用但保留在本地存储中；后续若需要回收，应由独立的数据清理决策处理。
