# Workbench 聊天可靠性与性能优化

Status: approved

- **Class**: architecture
- **Created**: 2026-12-17
- **Review**: SKIPPED — 2026-12-19
- **Verification**: BLOCK — 2026-12-20
- **Approved**: 2026-12-19 — 愚佛（Sam）
- **Authorized scope**: Ellamaka 会话参数继承、Command/summarize 与原生续接契约、弹窗生命周期与焦点修复、聊天增量投影与活动尾部渲染优化及其验证和文档同步；排除本体插件、Gateway、Spark Server、DSH、无关重构与方案列明的非目标。
- **Delivery**: direct

## Problem

用户在 Workbench 选择模型与思考等级后，长任务中的后续模型请求可能丢失原等级；没有主动修改选择。已有会话设置持久化与模型目录校验没有阻止此问题。Agent 工作期间，用户打开右下角服务器列表或其他小弹窗后还会遇到非预期关闭，阻碍并行操作。长会话持续流式输出时还存在重复历史计算、活动轮次渲染内容累积及交互卡顿风险。目标是先保证会话执行和界面交互正确，再降低聊天主链路的计算和渲染成本，保持既有功能与交互体验不退化。

以 Ellamaka `0876022c68` 为调查基线：

- 真实 Session 服务隔离探针复用 `test/session/prompt.test.ts` 的 no-LLM fixture：创建已保存 `xhigh` 的会话，接受显式 `xhigh` 的用户消息，再通过 `SessionPrompt.prompt` 接受同模型、未传 variant 的系统提醒（noReply）。结果第一条消息为 `xhigh`、持久设置仍为 `xhigh`、新消息的 variant 却为 undefined，预期继承的断言失败。该测试只证明消息接受层，不是对生产网关请求的复现。正常执行循环从最新用户消息取 variant，Native Gateway 将其映射为 reasoning.effort。原生后台任务通知和 Wopal 插件进度/完成通知、上下文健康提醒及压缩恢复均有省略 variant 的入口，因此错误可绕过输入框出现。用户截图显示 13:11:23 后的多次请求不再显示 xhigh，但具体触发事件没有取得完整关联证据。
- 插件侧另有独立缺陷：Native Wopal Plugin 的 sendNotification 从事件缓存取 provider/model 并显式传入，未传 variant。实际插件函数隔离探针模拟目标会话的选择已为 B、缓存仍为 A，捕获到 body.model=A、无 variant；此为受控反例，不是生产现场记录。Server 无法区分这个显式 A 与正常调用者有意指定 A，因此必须保留显式参数优先，同时由本体配套修复取消不必要的显式覆盖。任务启动仍须区分新建子会话与已有会话的通知/回复。
- `chat-transcript.ts` 对全部已加载轮次重复生成投影并逐行计算 fingerprint；`workbench-chat-timeline.tsx` 的单一响应式 memo 将所有轮次纳入依赖。实际 SolidJS browser-condition Store 探针（200 个已完成轮次、1 个活动轮次，100 次推理文本增量）触发 100 次全量投影和 60,000 次历史 getParts 读取。另一纯投影探针（200 历史轮次、当前轮次 300 个 assistant 消息、每条 20 个可渲染文本片段）产生 400 个虚拟历史行、301 个直接渲染行，每次投影 902 次 getParts 调用；预热 30 次、采样 100 次的投影耗时中位数 0.484ms、P95 0.996ms。它们证明重复工作和直接渲染行数增长，不证明严重 GUI 卡顿的时间占比。
- 弹窗组件生命周期缺陷：`WorkbenchActiveDirectoryProvider` 通过 keyed Show 使用 target 对象身份作为 SDKProvider 的挂载边界，虽然 target 已含稳定业务 key，但 memo 返回新对象时并不按该 key 判断。使用实际 SolidJS、`createWorkbenchStore`、`createSessionProjection`、目录选择函数和同构 keyed Show 的隔离探针：打开局部弹窗状态后，修改主会话 title/lastActiveAt 未触发重挂载；向同一 Space 插入另一条会话投影后，业务 key 完全不变，挂载次数从 1 变为 2、卸载次数从 0 变为 1、打开状态从 true 变为 false。实际服务器列表位于该 Provider 内，局部 shown 初始为 false。生产 Workbench 收到 session.created 后会刷新会话树，但后端树过滤有 parentID 的子会话，不能据此断言每次子任务创建都会插入投影或关闭弹窗。此探针证实同目标重挂载路径，不是现场 SSE/GUI 复现。
- 弹窗焦点竞争：共享 `Popover` 监听 window focusin，焦点进入弹窗/trigger 之外会关闭；`startPanelPromptFocus` 的输入控件保护不包含普通弹窗按钮，`shouldSkipRestoreFocus` 对打开弹层的保护只覆盖部分 prompt 控件。实际 UI Popover 与实际自动聚焦函数的隔离 DOM 探针中，打开弹窗并聚焦列表按钮，恢复焦点检查返回 false，执行一个自动聚焦回调后编辑器取得焦点，Popover open 变成 false 并触发 onOpenChange(false)。证明错误的自动聚焦可以关闭普通弹窗，不证明每个 token 都触发该回调。实际消息流、会话/目录投影更新、连接恢复及延迟聚焦的触发关系还需真实浏览器回放定位。
- 此次改变的是聊天投影和活动轮次的渲染分区、消息接受时遗漏的档位继承规则、与上述弹窗缺陷直接相关的挂载身份和非用户触发的聚焦边界。不把 ResizeObserver 告警、隐藏面板、Stop 延迟或内存压力直接认定为此次卡顿的根因。

## Design Basis

- [WopalSpace 产品需求](../../../../../../docs/products/wopal-space/PRD.md) 与 [产品架构](../../../../../../docs/products/wopal-space/DESIGN.md)：维持官方工作台、运行时和空间能力的归属。
- [Ellamaka 主设计](../../../DESIGN.md)、[Native Runtime](../../../DESIGN-runtime.md)：Server 拥有会话、消息与模型执行；Runtime 不反向依赖应用层。
- [Official App](../../../DESIGN-app.md)：会话设置由 Server 统一持久保存，档位按 provider/model 区分，草稿暂存于客户端，已有会话迁移只补缺失字段；保持 Space/Panel keep-alive、会话导航、历史分页、聊天展示与工作台生命周期。保留虚拟历史与直接渲染实时尾部，但修正当前整个活动轮次无限累积于直接区的实现。
- [SDK](../../../DESIGN-ellamaka-sdk.md)：保留 session.settings 的现有结构、部分更新、promptAsync 持久接受与异步生成边界、幂等语义和生成客户端兼容性。
- [Desktop](../../../DESIGN-desktop.md) 与 [Testing and Verification](../../../DESIGN-testing-verification.md)：Browser/Desktop 共享 App；不修改原生宿主行为，使用既有隔离测试与原生 CDP 诊断入口。
- [Gateway 目录适配](../../implemented/architecture/2026-12-09-gateway-catalog-adaptation.md)：显式 default 在 Gateway 传输时省略 reasoning.effort，不支持的显式档位报错，目录错误不覆盖有效选择；缓存键、路由、工具和模型目录协议保持不变。

## Proposal

本提案只授权 Ellamaka 的变更：先修复会话执行参数继承和 Workbench 弹窗异常关闭，再优化聊天时间线。两项缺陷分别建立回归证据，性能改动以正确版本为对照，现有功能保持。Native Wopal Plugin 的必要配套修复由独立[本体提案](../../../../../../.wopal/docs/proposals/) `2026-12-19-plugin-session-inheritance` 授权，本提案不修改本体或 Gateway。Ellamaka 在独立工作树完成 T01–T09、V01–V05、实施评审、用户验收、合入验证与结项；不依赖插件候选版本或插件验收。完整 Wopal Plugin 通知链路在下游本体提案独立交付时验证；在其交付前只宣称 Ellamaka 范围内的修复完成，不宣称插件旧缓存覆盖缺陷已消除。

当前产品尚未正式发布，采用单向串行交付：先交付 Ellamaka，再基于其实际已交付版本交付 Native Wopal Plugin，无须等待正式发版。现有显式调用参数及已有会话数据保持兼容；旧插件可继续使用新 Runtime，但自身旧缓存覆盖缺陷留待本体修复。新版插件与旧 Runtime 混用不在支持范围内；不新增运行时版本门禁、能力标识、协商协议或该组合的回退路径。

### 会话模型与思考等级

区分三个事实，不增加一套持久记录：

- 会话选择：Server 的 Session.settings.model 和按 providerID/modelID 键保存的 variants，表示用户针对该会话的选择，供下一次主动提交使用；Session.agent 与已接受普通用户消息记录目标会话的 Agent。 variants 沿用 SessionSettings.variants?: Record<string, string>，键为 JSON.stringify([providerID, modelID])；settings.model?: { providerID: string; modelID: string }。Session.model 的模型 ID 字段为 id，与消息/设置中的 modelID 不同。
- 消息执行快照：已接受用户消息的 agent 和 model（含 variant），表示该消息及其延续执行的参数。前端待发送队列保留排队时明确选定的参数；Server 按实际接受顺序决定下一执行步骤的快照，不能把尚未接受的草稿当成执行事实。
- 实际请求：运行时从该次执行快照与专用请求用途得到有效模型和档位，Gateway adapter 仅映射已经确定的值，不从 UI 重新推断。

**公共 API 契约**：继续使用 POST /session/{sessionID}/message（session.prompt）与 POST /session/{sessionID}/prompt_async（session.promptAsync）；现有路由、鉴权、directory/workspace 作用域、请求 Schema、SDK 方法均不新增字段。parts 保持必填；agent?: string、model?: { providerID: string; modelID: string }、variant?: string、noReply?: boolean、messageID?: string 和其余既有字段仍在原位置。省略是未指定，不等同于显式 default；null 等无效类型仍由现有 Schema 拒绝。prompt 返回原 MessageV2.WithParts，promptAsync 返回 204（消息持久接受，不代表模型任务成功）；noReply:true 只接受消息，不启动新的生成循环。无效请求/接受失败遵循现有 400、目标不存在遵循 404；已接受后模型/档位不可用、调用失败通过现有会话/助手错误及事件链路报告，不承诺将异步生成失败改为 HTTP 400。显式不支持的 Wopal Gateway 档位不得静默降级。

保留现有 promptAsync 幂等边界：同 sessionID/messageID 且具有可核对的非 synthetic 文本 Part ID 的请求，可按既有持久接受确认/并发合并机制重试，已接受快照不重新解析；无此标识的通知不具备跨请求去重保证，不新增自动重试或宣称普遍 exactly-once。保留权限、工具限制及 sandboxMode 的既有语义。

Server 在接受消息时集中完成缺省档位解析，落盘前确定结果。调用者明确传入 variant 时优先（包括 default、none），不因历史或会话选择覆盖明确的单次请求。缺失 variant 时按最终确定的 providerID/modelID 查找同一模型的值，顺序如下：

| 场景 | 缺省档位来源 |
| --- | --- |
| 目标会话正在执行或重试，省略档位且最终模型与执行快照匹配 | 最新已接受、用于下一普通执行步骤的快照（不是任意较早的同模型消息）；快照没有档位才查该模型的会话选择 |
| 空闲会话，或显式选择的模型与当前执行模型不同 | 该模型的会话选择；没有选择时，仅在最近普通有效消息模型匹配时继承其档位 |
| 未命中上述来源 | 保留既有匹配模型的 Agent 配置档位和无配置时的默认行为 |

这里“没有档位”不是明确的 default。不得将历史数据中因投影而填充的默认值误认作用户显式选择；使用实际持久消息中的 variant 判断。不得跨 provider/model、会话或目录套用等级，不因未知目录或短暂连接故障写回 default。保存的选择不随系统提醒、历史消息回放、模型目录刷新或普通单次请求改变。只有明确的会话设置修改和现有 fillMissing 迁移路径能写入选择。

模型和 Agent 一并在消息接受层解析，沿用现有 prompt/promptAsync 可选的顶层 agent、model（providerID/modelID）、variant 字段，不新增接口字段。显式 model 优先；显式 agent 保留其配置模型优先级及现有权限校验。已有目标会话未传 agent 时，活动/重试使用下一普通执行步骤的 Agent 快照，空闲使用已记录的 Session.agent、缺失时取最近普通有效消息的 Agent；只有无可信目标 Agent 事实才走既有默认 Agent，已记录但不存在的 Agent 沿用原错误，不偷偷换角色。已有会话既未传 model 也未传 agent 时，活动/重试使用该执行快照的模型，空闲使用 Session.settings.model、缺失时取最近普通有效消息模型；没有可用消息时保留 Session.model 的 providerID/id 作为已有目标模型，再按现有初始会话默认规则；没有消息但已有会话选择时同样尊重选择。显式 model 且省略 agent 时仍使用目标 Agent；显式 agent 且无 model 时使用其配置模型（若无则按目标模型及原默认规则）。新建子会话保留显式 Agent 配置及独立模型，不继承父会话。普通有效消息指承载会话普通执行参数的已接受用户消息（含按本契约解析的续接消息及保留原快照的压缩 marker/恢复消息），不取专用摘要/标题模型或投影补出的 default。无目标事实的新会话维持现有默认解析。旧 Session.model.variant 可能来自投影填充，不单独作为显式档位来源；历史恢复使用原始持久消息而非 UI 推导值。不存在的会话或不支持的明确模型/档位按既有错误处理，不改用其他模型。

显式的会话设置更新只作用于此后接受的请求，不改写已接受消息、正在发出的模型请求、retry 和前端已排队的明确快照。自动回注在活动/重试时延续接受顺序中用于下一普通步骤的快照：例如 A/xhigh 正在执行，UI 改选 B/high 但尚未提交，通知仍为 A/xhigh；若用户已明确提交 B/high 且 Server 接受并按既有消息顺序成为下一步快照，则之后的通知为 B/high，已在途的 A 请求不变；空闲时通知采用保存选择 B/high。读、解析与提交执行快照在同一目标会话的短接受边界内保持一致，按既有 MessageV2.isAfter 的服务端 time.created、同毫秒 id 顺序决定最新普通消息，不以客户端响应到达顺序或压缩后数组位置取最新。并发设置更新按已提交的相容状态读取；不锁住模型生成、工具执行或跨会话请求，不新增持久副本。接受前失败不能使未完整接受的消息成为下一步执行快照，不能污染既有有效 Agent/模型/档位或保存选择；保留既有错误及恢复路径。保持 promptAsync 持久接受、幂等及失败边界。

原生 prompt / promptAsync、命令、背景结果回注与插件通知采用同一解析契约。面向已有目标会话的纯通知/继续/回复在没有主动模型或角色变更意图时省略 agent、model、variant，由 Server 解析；不得靠 system-reminder 文本识别调用意图，不在 Server 识别 Wopal 插件专属通知。原生 task 工具的 injectBackgroundResult（tool/task.ts）当前显式传入 currentParent.agent ?? ctx.agent，须取消该覆盖；Workbench 沙箱模式提醒（prompt-input.tsx）和 TUI 工作区创建提醒（dialog-workspace-create.tsx）是另外两条既有 noReply:true 路径，须验证持久接受后的快照和不启动新生成的语义。旧客户端的显式参数仍优先，旧插件传入的过期显式模型不会被 Server 猜测纠正，因此完整插件链路修复归下游本体提案，不构成本提案独立交付的前置条件。手动 shell 占位消息保留同模型档位，不改变 shell 语义。

**命令入口**：POST /session/{sessionID}/command 保留现有 CommandInput、返回值、模板、命令权限及 subtask 判定规则。普通命令的 Agent 优先级为命令配置 cmd.agent → 请求 input.agent → 目标会话继承规则；模型优先级保留 cmd.model → cmd.agent 明确配置的模型 → input.model，三者均缺失时按该请求显式 Agent 的配置（若有）和目标会话规则解析；variant 按最终模型走统一规则，显式 input.variant 优先。不把 currentModel()/defaultInfo() 的提前兜底当成显式参数传给 prompt，也不把尚未接受的 UI 选择当成活动快照。subtask 命令分开解析：子任务保持命令指定的 Agent、模型优先级和已有 subtask 判定，缺省模型按目标父会话当前执行参数确定，实际子会话仍按既有 TaskTool 规则以子 Agent 配置模型优先、缺失时用命令生成的任务模型，不改变子 Agent 自身配置的优先级；承载 SubtaskPart 的父用户消息只使用 input.agent/input.model/input.variant 或目标父会话继承值，不把命令专用子任务角色或模型写成父会话快照。父档位不跨模型或会话传给子任务。模板及命令准备不占用接受锁，最终解析与接受使用同一相容目标快照，保留既有错误、插件 hook 和事件边界。

**压缩入口**：POST /session/{sessionID}/summarize（session.summarize）保留路由、鉴权、作用域和 boolean 返回值；现有 providerID、modelID 改为成对可选，auto?: boolean 保持原义。两字段均省略（请求 JSON body 可为 {}；现有生成 SDK 的参数展开会剔除空 body，调用方可显式发送 auto:false 保留原默认语义）时由 Server 按目标会话活动/重试或空闲继承规则解析 Agent、模型和档位；两字段均明确提供时保留对该次压缩的显式模型优先级，按最终同模型解析档位；仅传其中一个或类型非法为 400，在任何压缩 marker 写入、回滚清理或生成启动之前拒绝，目标不存在维持 404。Agent 不从任意最后用户消息或默认 Agent 提前兜底，使用统一目标 Agent 解析规则。既有 Workbench/TUI 等显式模型调用保持有效；生成 SDK、OpenAPI 与 PluginClient 兼容映射同步可选契约，实际生成 SDK 与插件兼容入口在仅指定 sessionID/目标 ID 和 auto:false 时必须成功发送无模型字段的 JSON 请求；不修改通用 SDK 参数展开算法，不新增路由、variant 请求字段或插件侧查询。接受与执行失败沿用 summarize 的既有同步返回/错误事件边界，不改为 promptAsync 的 204。

SessionCompaction.create 内部契约接收完整的普通执行 model（providerID、modelID、variant?）及 Agent；自动压缩在 marker 中原样保存原执行快照（包含明确 default/none），手动压缩保存按本次请求解析的执行快照（显式模型只对本次压缩链有效，不更新 Session.settings，不把压缩专用 Agent/模型写成会话选择）。普通续接在空闲时优先采用保存选择；仅用于手动摘要、未继续普通执行的 marker 不得冒充最新普通用户提交覆盖已有普通消息的历史回退。auto:true 的原生继续使用 marker 中的普通执行快照；overflow replay 使用原被重放用户消息的完整快照，不重新解析 UI 选择。压缩 Agent 未切换模型时继承 marker 同模型档位；切换到另一 provider/model 时只用该专用 Agent 对该模型的有效配置，未配置则用该模型默认值。摘要请求实际传给 LLM 的 user.model 与 assistant 的 model/variant 必须一致反映专用请求，仅生成请求副本，不重写持久普通快照。插件在压缩结束、已进入 idle 后新发的恢复 promptAsync 属于空闲续接，按当前保存选择解析，不误作原生自动 replay。title/small 等专用请求保持原省略档位行为。不调整压缩触发阈值、历史选择算法、摘要内容或任务状态机。

Workbench 与 TUI 保持已有会话设置、草稿提升、提交前等待设置写入、每模型记忆、队列快照与明确 default 行为。两端显示的选择来自当前目标会话，而不是任意最后消息；仅修正本目标所需的显示/发送一致性，不增设前端持久副本。会话目录加载失败、目录暂时不可用、失效旧响应、断线或恢复不清除已保存值；对于 Wopal Gateway，不支持的明确档位沿用现有 unavailable/unsupported_reasoning_effort 反馈，用户改选后才能继续，不能静默降级。其他 Provider 保持现有能力与兼容性判断，不引入 Wopal Gateway 专用规则。

### 弹窗交互稳定性

弹窗的打开状态与所属用户交互生命周期绑定，不依赖聊天更新、会话投影对象引用、健康检查结果或其他无关数据的重新计算。保持原有 Popover、Select、菜单、Dialog 的交互、可访问性与正常关闭语义，不统一重写弹层组件库。

- Workbench 活动目录 Provider 按实际业务身份（现有 scope/panel/directory key）决定 SDKContext 及其子树生命周期；语义身份相同的投影重算不能销毁子树。面板目录 Provider 同样以其现有 panel/directory key 为边界。真实目标切换、目标失效或解除绑定仍按原规则重建/回退，并保留目录清理、校验、晚到响应隔离和按需启动 Runtime 的行为。不得通过固定首次对象、忽略真实目录变化、复用错误 SDK 或缓存已失效目录来保持弹窗。
- 服务器弹窗的内容更新与打开状态分离：同一目标的健康、MCP/LSP、插件和配置状态更新原位呈现，不能因状态对象或内容工厂更新而重建整棵弹窗内容；保留选中的页签和仍有效的用户焦点。列表变化仅更新相应条目；实际目标切换按既有导航语义处理。服务器选择、管理、连接/断开、错误反馈均保持现有功能。
- 收敛 Workbench Panel 激活重试、prompt ready、异步输入恢复及 panel.tsx 的 onClick 内延迟 setTimeout(focusEditor) 等聚焦路径，复用一处焦点保护判断，在实际 focus/selection 操作前重新检查目标仍有效、用户焦点与交互归属未转移；点击产生的延迟回调同样必须复核，不能只在排队前判断。用户正在操作或已打开的有效弹层（包括 portal 中的服务器状态、诊断、模型/档位、沙箱、选择器、菜单和 Dialog 等）、其他输入控件及文本选区拥有焦点优先权；保护打开但焦点暂在 trigger 或内容尚未挂载的弹层，不能以任意 aria-expanded 树节点或隐藏/已关闭节点误判。后台面板不得抢占前台焦点；延迟回调在用户操作、作用域变更、目标卸载后取消或失效，不在弹层关闭后自动补做过期聚焦。保留初次进入、用户主动激活 Panel/输入框以及用户完成模型选择后合法的焦点恢复；用户主动发起的新交互始终优先。
- 不通过屏蔽全局 focusin/pointerdown/Escape、强制保持所有弹窗 open、移除自动聚焦能力或把非模态弹窗改成模态来掩盖错误。正常点击外部、键盘关闭/导航、选项提交、触发器再次点击、真实目标移除和需要阻断操作的权限/问题/模态交互保持原行为；嵌套弹层和 portal 的交互按原有组件契约判断内外部。共享 UI 仅在实际证据证明组件自身缺陷且保持全部现有调用方兼容时作必要的局部修正，不增加全局弹层管理框架。
- 修复前复现上述两个缺陷并保留回归用例；用现有测试或真实 Workbench 持续回复场景检查弹窗关闭来源，区分组件重挂载、焦点转移及正常导航/断开。若发现其他关闭路径，仅在本次边界内修正；需要调整整体 Shell/连接/keep-alive 架构时停止并重新评审。

### 聊天时间线投影

Session 同步 Store 仍为消息与 Part 的唯一事实源。时间线仅维护自身生命周期内可丢弃的派生结构，不复制消息持久数据，不改变 SSE 接收、合并、消息接受和 Server 缓存协议。

将消息分组、轮次结构和单条 Part 内容更新分离。按现有稳定 message/turn/part ID 管理依赖，只有新增、删除、归属/排序变化、分页合并、撤销、会话切换等结构变化重建受影响的索引；普通流式文本增量只更新拥有该 Part 的内容渲染及确实受影响的局部轮次结构。推理首次变为可见、工具类型/状态变化、叙事 footer 位置变化等可改变行结构的事件仍正确触发该轮次更新。分区与导航索引只在对应结构变化时更新；不在单个 token 增量时遍历全部历史、重新生成所有行或 sweep 全历史 fingerprint。

未改变的轮次、行身份和结构保持稳定；改变的内容从当前 Store 读取，不能因缓存对象或 fingerprint 命中冻结内容。完整快照替换、延迟更新、压缩/裁剪、消息删除、同 ID 的 optimistic/confirmed 合并及历史页前插均能正确失效。保留用户消息/附件/注入、部分轮次合并、分段顺序、最终 Agent footer、reasoning 过滤、工具状态与错误的现有语义。投影缓存受已加载范围约束，移除的消息及切换/关闭会话的缓存释放，不改变现有加载历史范围。

### 长任务实时尾部

保留已使用的 Virtua 虚拟历史和独立实时尾部，不引入第二个虚拟列表或新的渲染框架。活动轮次中尚未完成、仍变化的助手消息直接渲染；首条用户消息在等待助手时仍直接显示。当此前连续的助手消息已经完成、没有 pending/running 工具且其渲染前缀稳定时，将该前缀（含对应用户行）安全纳入同一个虚拟历史，剩余活动尾部继续直接渲染；保持完整的行顺序，不重复、不丢失、不把整个当前轮次作为永不回收的 DOM。单个未完成助手消息的已有分段规则保留，不强行切换它的渲染归属。已完成历史的迟到纠正仍从 Store 更新并重新测量受影响行；不能丢弃晚到事件或以永远不变的快照替代历史。

迁移可行性补证：使用当前安装的 Virtua 0.49.1 的 `solid` 条件入口（项目补丁作用于 index.jsx，经现有 Solid 转换）、真实 Chromium，400 历史行与 301 直接行、60/90/120px 不等高、60px 视口底部的独立组件探针，将前 299 行追加到虚拟历史，直接行从 301 降到 2，活动行 DOM 引用不变，底部间距和锚点偏差均为 0；这仅证明该分区迁移和现有测量能力可用，不是 Workbench 实机验收。默认非 solid 入口没有补丁的 measure 方法，不以类型声明代替运行时能力；继续使用现有 App 构建入口与现有可用方法，不改依赖。

渲染归属迁移是显示优化，不影响数据、后端运行或用户导航：

- 使用现有稳定 row key 及现有虚拟器的测量/滚动能力保持视口锚点与行内偏移。视口上方不等高行迁移时，首个可见绘制帧即保持原锚点行内偏移或底部间距；测量尚未就绪或估算高度（当前 itemSize=60）不足以保持锚点时，先保留直接前缀，或在同一绘制前使用已有测量/滚动能力补偿，不得先出现 scrollTop 塌陷再事后纠正。底部跟随时保持底部；用户主动向上滚动时保持原内容位置，不能强制拉回底部。历史前插的 shift 语义不能误用于尾部追加；不以增加固定等待或逐帧强制滚动掩盖错误。
- 按现有投影行顺序选择最长可安全迁移的连续前缀；在首个仍可见、未稳定或受活跃选择、鼠标操作、焦点、展开交互保护的行之前停止，条件解除后继续回收。不得跳过前缀中的行而改变顺序。迁移不得替换仍在流式更新的 DOM。复用既有 chatExpansionState（sessionID + tool/type + callID/partID），现有工具块、ReasoningBlock 与 ContextInjectionBlock 已使用该状态。沿用 200 条有界容量和既有淘汰及默认展开策略，不另建每 Part 缓存、不批量写入默认值造成额外淘汰；在既有缓存有效范围内，迁移后保留用户展开选择，正在查看或交互的行仍受保护，超过容量时不得比普通虚拟回收更早丢失用户状态。不持久化 Server 事实。分区的 virtual 必须始终是全量有序 rows 的连续前缀，direct 为其连续后缀；多个活动轮次不能把较晚完成行越过较早活动/受保护行。进入 idle 或下一轮次时也不得强制迁移仍受保护的行。已迁移历史的迟到内容修订在虚拟区原位更新，不因单纯内容修订来回迁移；真正结构变更按原数据顺序重建受影响分区并保护视口。隐藏面板不使用不可见 DOM 的零尺寸更新测量，恢复可见后继续安全测量/回收。
- 保留当前用户可见的文本选择与复制、工具展开、子会话查看、历史补载、PromptRail/目录跳转、Home/PgUp/PgDn、重试/撤销/分叉和会话切换；控制滚动过程中保持原有跳转目标，避免跨 Panel 取错 DOM。移除渲染归属时清理仅属于被卸载行的观察器和回调。
- 保留现有 ResizeObserver、自适应滚动与 Virtua 补丁的行为，除迁移必需的精确锚点处理外不重写它们。现有依赖 Virtua 0.49.1 的实际类型提供 getItemOffset、getItemSize、measure、scrollTo、keepMounted；这些是可用的实现基础，不代表迁移已经获得浏览器实证。

该阶段先完成增量投影并单独验收，再实现受控的已完成前缀迁移。迁移前后使用真实浏览器验证锚点、选择和展开状态；若不能同时满足安全条件和性能验收，停止该阶段交付并返回提案评审，不允许删减功能、把潜在失败归入既有缺陷或无声明地把整项优化降级为未实施。

### 边界与性能验收条件

保留现有 Browser/Desktop 共用前端、面板数量及空间 keep-alive；隐藏面板可以从减少重复投影受益，但本次不改变隐藏/恢复策略，不冻结 Server 事件、不卸载整棵后台界面、不修改 PTY/TUI/DSH 生命周期、权限、Stop 的业务语义、模型上下文压缩策略和 Gateway/Spark Server。无关缺陷、依赖替换、全项目重构、全局 SSE 调度、Markdown 引擎重写和系统级内存治理不在此次范围。真实采样若表明另有主要瓶颈，另列证据与候选后续提案，不在本次交付中扩展。

优化前后复用已有的固定数据探针和 Desktop 调试入口进行对比：200 轮历史 + 100 次非结构性增量、200 轮历史 + 300 个助手消息，以及代表性的真实长任务与并行面板交互。固定数据用于确定性成本验证，真实任务用于界面体验和 CDP 性能观察；对比相同工作量或可比运行窗口，记录版本、条件与结果，必要时重复测量。无需建设专门的性能测试系统。

确定性指标为硬门槛：纯内容增量不读取或重建不变历史轮次（200 轮、100 次推理增量的历史读取从基线 60,000 降为 0；允许首次加载、显式结构变更读取）。300 个助手消息的 fixture 中，最后一条仍运行且只有一行、所有已完成前缀均位于视口外并可安全迁移时，直接区至多 2 行；前缀因可见或活跃交互而暂时保留时，验证保护解除后的回收。实际挂载历史行仅为视口、现有缓冲和必要保留项，不随已完成前缀线性增长。普通静态/短会话和其他面板不发生可重复的显著性能退化。实际浏览器的主线程工作与交互延迟要有可复核改善，Renderer 内存不得因迁移出现可重复的额外持续增长；若基线已低于采样精度，报告不可分辨并用确定性成本指标证明收益，而非编造提升比例。严重卡顿没有复现时不得声称其已经完全消失。

## Design Decisions

- 模型、Agent 和档位缺省解析归 Server 消息接受层。实际 Session 探针证明缺省档位丢失，插件探针证明旧缓存会被当作显式选择；只修插件遗漏通用入口，只修 Server 无法识别错误的显式覆盖。Server 保留明确覆盖语义，插件取消纯续接请求的覆盖；不建立双份继承逻辑。
- 弹窗修复选择稳定业务身份和用户交互焦点优先级，而不是禁止正常关闭。仅修复两个已证实的缺陷及真实回放确认的同类路径；不推断所有小弹窗都具有相同根因。
- 保留现有混合渲染结构，仅收窄重复计算和直接渲染范围。直接把所有活跃内容放回虚拟列表可能重现测量跳动和选区丢失；卸载隐藏面板会破坏既有 keep-alive。局部安全迁移以可验证的交互连续性为代价边界，交互期间允许暂时保留更多 DOM。

## Acceptance criteria

功能不退化是硬性门槛。实施 Agent 使用项目现有测试、开发运行入口和调试工具验证；独立评审 Agent 核查结果与证据。下列用例规定需要验证的行为，已有回归覆盖的直接复用，只补缺失的断言和场景，不要求每个用例单独建立测试文件。

### 自动化测试用例

| 编号 / 项目 | 操作与输入 | 预期结果 |
| --- | --- | --- |
| T01 执行参数继承（缺陷回归） | 实际 Session/HTTP fixture 保存 A/xhigh，接受明确 A/xhigh 后分别提交同模型显式 model、未传 variant 的旧式通知及无 agent/model/variant 的新式通知；实际 Workbench 沙箱提醒、TUI 工作区提醒的 noReply 请求使用现有入口或调用层 fixture；活动、重试、空闲、无历史但已有 Session.model 的旧会话、目标已有 Agent 但不同于默认 Agent 分别验证 | 普通执行继承目标 Agent、模型和档位，保存选择不变；捕获普通 Gateway 请求，reasoning.effort 与消息快照一致；无目标事实的新会话仍走默认规则 |
| T02 执行参数边界 | 明确 default/none、显式 model/agent/variant 覆盖；A/xhigh 活动时改选 B/high，分别在 B 尚未提交、已接受并成为下一步快照、空闲时通知；排队后改选、不同会话/模型、目录不可用、并发消息接受与设置更新、接受前失败、非法 Agent/档位 | 依设计分别得到 A/xhigh、B/high、B/high；在途快照不变，显式参数优先，不串模型/会话；default 仅传输时省略，none 保留；未接受失败不推进有效快照，错误不静默降级或错误写回 |
| T03 执行延续 | 复用 Runtime/HTTP fixture 驱动工具步骤、通知、重试、自动压缩/overflow replay、手动压缩与恢复；覆盖 shell、普通 command 省略及显式参数、命令配置覆盖与 subtask 父子角色/模型分离、原生 task 背景结果回注、两处 noReply 提醒、子 Agent、专用摘要/标题；summarize 两字段省略（原始 HTTP {} 和实际生成 SDK/PluginClient 传 auto:false）、显式同/异模型、仅传其一及无效类型、目标 Agent 与最后历史不同，覆盖活动/空闲选择变化、同/异模型的压缩 Agent、marker/继续/replay 持久档位与插件 idle 恢复；有/无幂等标识的 promptAsync、404/400/204 后异步失败 | 主任务延续对应快照，command 不提前兜底、不污染父子参数；summarize 省略模型采用目标会话，实际 SDK/兼容客户端请求不误发空 body 或模型字段、显式模型仍有效，非法组合 400 且无清理/marker/生成副作用；完整普通快照保留，同模型与不同模型摘要实际请求档位、user.model 与 assistant 记录符合契约，保存选择不被改写，手动摘要 marker 不覆盖普通历史回退；原生背景结果继承目标快照，noReply 不启动新生成；既有权限、取消和有标识幂等不变，无标识不盲重试，接受与执行失败正确区分 |
| T04 弹窗生命周期（缺陷回归） | 挂载实际活动目录 Provider 并打开弹窗，同目标插入/替换其他会话记录、刷新状态；再切换真实 Panel/目录或使目标失效 | 同业务身份时原 owner、打开状态和有效 SDK 不变；真实目标变化按原契约处理，迟到响应不污染新目标 |
| T05 弹窗焦点（缺陷回归） | 打开实际 Popover，分别聚焦 trigger、内容按钮及输入控件，执行待处理的 Panel/prompt 自动聚焦、异步输入恢复、panel onClick 已排队但未执行的 setTimeout(focusEditor)；切换或隐藏目标面板 | 不关闭有效弹窗、不抢焦点/选区，过期回调失效；用户主动进入输入框及合法焦点恢复仍有效，外部点击、Escape、选择提交正常关闭 |
| T06 增量计算与性能 | 复用实际 Solid Store 探针：200 轮已完成历史、1 个活动轮次，热身后连续写入 100 次推理文本增量；另更新一条历史 Part | 100 次增量均得到正确处理，不变历史读取由 60,000 降至 0；历史局部修订正确，其他历史行保持稳定 |
| T07 内容与失效 | 在既有 transcript/timeline fixture 更新文本、推理可见性、工具状态、footer，加入附件/系统消息；历史前插、同 ID 确认/迟到修订、删除、撤销、完整快照替换及会话切换 | 顺序、分类、内容、错误与导航符合原契约，无重复、丢失、过期内容；无跨会话缓存，关闭后释放派生资源 |
| T08 实时尾部规模 | 复用 200 轮历史 + 300 条 assistant 消息探针，最后一条为单行活动消息；分别测试已完成前缀可迁移与因可见/选区/工具交互暂不能迁移，以及多活动轮次、进入 idle/下一轮次仍受保护；覆盖工具、reasoning、injection 手动展开与既有 200 条缓存容量/淘汰边界 | 前缀均可安全迁移时直接区由 301 降至最多 2 行；virtual 为连续前缀、direct 为连续后缀，顺序正确且不重复，活动行身份不变；保护解除后继续回收，迟到工具输出仍正确更新；展开状态复用既有缓存，容量和回收行为不退化 |
| T09 现有回归 | 运行受影响的 Runtime、App、共享 UI 与 Workbench 既有测试，检查档位记忆、草稿/队列、权限/问题/todo、发送/Stop、目录隔离、断线恢复、显式关闭、Markdown/代码/diff/工具显示 | 原有行为断言通过；因授权设计变化需要调整内部结构断言时，保留等价或更强的行为保护，不跳过或弱化回归 |

T01、T04、T05 保留修复前失败、修复后通过的证据；T06、T08 记录优化前后的实际计数。优先复用 Session/HTTP/Gateway、model-variant、workbench-directory-provider、panel-prompt-focus、focus-guard、chat-transcript、workbench-chat-timeline 等已有测试。预期结果来自契约与独立测试数据，不以被测函数生成预期。

### 真实功能与性能验证用例

使用实际 Workbench 和现有 Desktop/CDP 调试入口；以下场景可复用同一个长任务及测试会话，不必每个场景重新创建任务。

| 编号 / 场景 | 操作 | 通过条件 |
| --- | --- | --- |
| V01 真实 Runtime 执行及档位 | 使用本项目实际开发入口的新建独立测试会话，使用确认免费的 spark-auto 执行多步任务、原生 task 背景结果回注及通过现有 SDK/HTTP 入口发送省略 agent/model/variant 的续接与 noReply 通知；结束后刷新会话。使用既有隔离测试环境或会话配置隔离旧插件的通知，不加载另一个项目的候选工作树；用 T01–T03 受控 fixture 补足压缩恢复、不同模型及不支持档位等分支 | 目标会话的已接受普通消息、实际模型请求与有效快照一致，原生通知及省略参数的调用不意外改变模型、角色或档位，noReply 不独立启动生成，专用请求保持独立，刷新后持久状态正确；实际 Wopal Plugin 链路由下游 P04 证明，不作为本提案验收前提 |
| V02 运行中操作弹窗 | 在任务持续回复时逐一打开服务器列表、诊断中心、模型/档位、沙箱等代表性弹层，切换页签、选项或焦点，观察聊天、会话树和状态健康数据确实有更新；再通过 Escape、外部点击或选择正常关闭 | 非预期关闭为零，弹窗内容、已选页签及有效焦点正常，可继续操作；正常关闭仍有效。记录原现场问题能否复现，不通过重新打开掩盖失败 |
| V03 长会话渲染及滚动 | 在长历史测试会话运行持续任务，观察底部跟随；向上阅读/加载历史、跳转用户消息、跨行选择复制、展开工具，等待新输出及不等高的完成前缀从视口上方迁移，记录首个可见帧及稳定后的锚点/底部间距，再返回底部 | 无空白、重复、缺行、可见跳动（首个可见帧及稳定后同锚点行内偏移或底部间距差不超过 2 CSS px）、强制回底或选区/展开状态丢失；稳定活动行的 DOM 不重挂载，已完成且可回收的内容进入虚拟历史，实际挂载历史 DOM 不随已完成前缀线性增长 |
| V04 并行及运行控制 | 至少两个面板运行或查看测试任务，切换 Space、Panel、Chat/TUI/Context；保留草稿、附件、终端状态；在活动任务中输入/排队，执行 Stop 后继续正常提交 | 后台任务和终端不因切换中断，草稿及队列保持，焦点和请求目录归属正确；Stop 实际取消任务并恢复正常操作，不重复提交；断线恢复、权限/问题等分支结合 T09 和必要的针对性补验 |
| V05 性能前后对比 | 优化前后在同一机器、相近构建及窗口条件下运行可比长会话/长任务，使用 CDP 记录 Renderer 主线程工作、DOM、JS heap 与操作响应；检查短会话、空闲和并行面板 | T06、T08 确定性指标达标；真实界面有可复核的工作量降低或交互改善，无可重复的明显性能退化及异常持续内存增长。记录版本、窗口、实际完成工作量；真实模型输出不同，不能将模型耗时差当作前端收益。结果不明确则复测或如实报告，不宣称未复现的严重卡顿已经消失 |

### 执行与交付

- 自动化优先使用已有测试入口，补充必要用例后执行相关包 typecheck、行为测试和适用静态门禁；App 使用 browser-condition unit、check:workbench-boundaries 及相关 Playwright 测试。修改测试后、运行包内测试前执行 check:test-isolation；完整 CI 按现行规则执行。
- 实机沿用 AGENTS.md 的 Manual Verification Entry Points（dev.sh desktop / CDP 或经授权的已安装制品调试入口），不建设新环境。使用独立测试会话与无破坏性目录，不影响正在使用的任务。真实模型只使用已确认免费本地路由的 spark-auto，确保子 Agent、摘要和标题等间接请求也不收费；无法确认则停止并报告。按已有规则完成原生 Windows UI 验证，未验证的平台不得报告通过。
- 先验证本项目两个 Bug，再分别验证投影和尾部优化。保留测试结果、请求档位、必要截图/DOM 观察与 CDP 前后数据，使用现有工具或临时探针即可。独立实施评审逐项核对 T01–T09、V01–V05 的结果与未验证项；功能回归、确定性性能门槛失败或必要验证缺失不能报告本项目完整通过。用户只需最终体验，不承担技术验证。同步所属 DESIGN，按现有交付规则独立结项；保存实际落地提交及可供下游使用的 Runtime/SDK 来源与验证证据，不要求下游插件参与本项目验收。

## Review and Verification

- **Verdict**: BLOCK
- **Findings**: 3 Blocker / 2 Warning
- **Reviewed version**: `7a45a77d8979c4f7f3e2ee3bf06850227285d3ac`；branch `workbench-chat-reliability`；增量基线 `f45478dc4a7532fb94c481be20884880e605582d`；delivery_base `b12ca6369079121d8e6b01fcd0e28c7d4a382416`。候选工作树检查时干净。Flow Graph 节点 `f6cfa6db-f8fb-4345-9a18-0b06ba866821`（按交接信息为 validating，reviewCommit 为第四轮基线；本轮未变更节点）。
- **Reviewed range**: `8a9f5fd665`、`1480526e1a`、`2bbb45238f`、`1876be5a49`、`2d0908bffb`、`4baebf87db`、`7a45a77d89`，39 文件（+1108/-158）。只评审本轮增量及直接影响，完整 delivery_base 用于文档门禁与 diff 检查；不重开第四轮已经关闭的 B-01–B-05、W-01/W-02。

### Review dimensions and results

| Dimension | Actual scope | Status / findings |
| --- | --- | --- |
| Code correctness | Virtua offset/jump/viewport 恢复、CSS、DSH 通知读写和 BFF、13 处 IME handler、Electron/pnpm 引导及弹窗布局 | findings / partially verified：W-03、W-04；真实浏览器、Desktop 引导与性能未独立验证 |
| Code quality | 改动路径及直接调用方、回归断言、输入法规则中英同步、测试隔离 | findings：B-07、B-08 |
| Delivery quality | 完整基线 DESIGN 门禁、AGENTS、锁文件与 patch、测试结果及当前候选身份 | findings / partially verified：B-06、B-07、B-08；候选全量 CI 未跑 |

### Blocker

#### B-06：所属 DESIGN 未同步，严格 docset 门禁实际失败（Delivery quality）

- Location: `docs/DESIGN-dsh.md:47`、`docs/DESIGN-app.md:133,135`、`docs/DESIGN.md:28`、`patches/virtua@0.49.1.patch`。
- Problem: 在精确候选上执行完整 delivery_base 的 strict + check-sync，exit 1 / RESULT: FAIL：`packages/opencode/src/workbench/dsh-release-notice.ts` 所属 DESIGN-dsh.md 未更新；Virtua patch 无所属映射，要求 main DESIGN 同步。前者不仅是机械门禁：DESIGN-dsh.md:47 及 DESIGN-app.md:133 仍描述按产品/DSH/Home 去重或只读投影，与新的跨产品 Home 状态和 POST dismiss 契约不符，而 DESIGN-app.md:135 已描述新契约。
- Required fix: 同步 DSH 所属设计与 App BFF 表述，按既有 Source Carrier 归属将 Virtua patch 与 App 虚拟滚动的实际契约对应，避免新增重复设计文档或使用不实 pure-refactor 豁免。
- Acceptance: 从完整 delivery_base 运行 strict + check-sync，RESULT PASS；核对文档中去重维度、状态所有者、dismiss 端点与实现一致。

#### B-07：新视口空白回归存在固定等待，且关键故障路径证据不足（Code quality / Delivery quality）

- Location: `packages/ellamaka-app/e2e/regression/workbench-chat-reliability.spec.ts:857–884,886–925,927–959`；`.wopal/rules/testing.md:91,100`。
- Problem: 新 E2E 在 929、940、943、956 四处使用 waitForTimeout(200) 猜测隐藏、滚动和尺寸更新完成，违反事件/状态同步规则。readViewportPaint 在整个 scroller 查找 data-row-key，可将仍可见的 live-tail 计入 paintedRows；virtPointerEvents 在 virtualizer 不存在时为 null，而 not.toBe("none") 仍通过。TUI 切换不验证 viewport 确实隐藏并恢复；上下边界没有验证实际 scrollTop 与边界，first/last button 的 click 本身可能触发自动滚动；未确认工具展开与尺寸变化已发生。顶部 poll 也可在旧的可见行尚未更新时满足。因而现有断言不足以证明无 wheel 时虚拟历史确实从初始 offset、隐藏恢复及边界无 scroll event 的故障中恢复；不等同于已复现候选实际空白。人工插入 file 节点的 computedStyle 检查仅证明 CSS 契约。
- Required fix: 保留现有 V03 断言，新增场景按真实可观察状态同步；明确 virtual history 容器存在、可见范围内预期的非空虚拟历史内容，验证隐藏及恢复、实际边界、目标工具展开及真实尺寸变化。避免 locator 自动滚动掩盖故障；不增加固定等待、重试或放宽断言。
- Acceptance: 提供能够区分故障实现与修复实现的 RED/受控反例或等价行为证据；精确新候选以 --repeat-each=3 --retries=0 重跑相关 E2E，确保无需 wheel，保留既有锚点/内容/交互断言。

#### B-08：新增真实 DialogProvider 回归在合法组合筛选中受既有 module mock 污染（Code quality / Delivery quality）

- Location: `packages/ellamaka-app/src/pages/workbench/parts/session-tree-dialogs.test.tsx:101–114,150–162`；直接影响 `packages/ellamaka-app/src/pages/session/workbench-chat-timeline.test.tsx:42–50,70–77`（既有）。
- Problem: 精确候选 App 全量 1290 pass / 0 fail，新增测试单文件 2/2 PASS；但包级 --test-name-pattern 筛选组合实际 31 pass / 2 fail，新增两项均因 dialog.getInput() 为 null 失败。最小复现：在 packages/ellamaka-app 执行 `bun test --conditions=browser src/pages/session/workbench-chat-timeline.test.tsx src/pages/workbench/parts/session-tree-dialogs.test.tsx --test-name-pattern 'DialogRenameSession IME handling' --force-exit`，0 pass / 2 fail / 46 filtered out，exit 1；仅运行后一个文件相同 pattern 则 2 pass / 0 fail。前者顶层 mock.module 将 useDialog().show 替换为空操作，仅在 afterAll 恢复，筛选时既有测试未执行，真实 DialogProvider 测试被污染。新增测试本身真实挂载 provider、以 microtask 同步，没有假 mock 或 setTimeout 轮询；问题是新验收测试与直接相关的既有测试基础设施不隔离，不是认定产品 IME 处理失败，也不扩大为清理全仓历史 mock 债务。静态 isolation gate 通过不能排除此运行时污染。
- Required fix: 在直接相关测试的 mock 生命周期/隔离边界内消除该依赖，让新增真实 Provider 用例在单独、组合、筛选及全量运行中都不受其他用例的 module mock 影响；不把 provider 替换为假实现，不以固定顺序或串行全仓掩盖。
- Acceptance: 复跑最小复现、单文件、包级筛选和 App 全量通过；保留 Enter/Escape、229、compositionstart/end 的现有行为断言，同时核对组合态不调用 preventDefault 与失焦后的正常 Escape。

### Warning

#### W-03：DSH dismiss 失败被静默当作本次进程已读（Code correctness）

- Location: `packages/ellamaka-app/src/pages/workbench/parts/status-bar.tsx:226–237`；`packages/opencode/src/workbench/dsh-release-notice.ts:153–157,174–184`。
- Problem: 用户关闭时先写 dismissedNoticeKeys，再 fire-and-forget POST，既不读取默认非 throw 的 HTTP 错误/响应结果，也吞掉 Promise rejection。GET 成功后连接中断或状态文件不可写，UI 本进程已读缓存仍会阻止同 key 再显示，后端未持久化，重启/其他客户端再次提示。suppressNoticeDismiss 只解决程序化 removeDiagnostic 同步触发 onDismiss 的问题（view-store.tsx:141–153），不能解决 POST 失败。服务端版本/Home key、旧产品前缀兼容及同 ID 幂等通过已有单测；未观察到正常成功路径问题。现有 httpapi-global 测试主要检查路由清单，status-bar 单测主要检查诊断构造回调，不证明真实 GET/POST 失败后收敛。
- Recommended fix / acceptance: 区分待确认与已持久化，按实际 POST 响应确认，失败后允许恢复/重试而非永久压住当前会话的通知；用现有测试边界覆盖 GET→dismiss→GET、写入失败/断连后恢复，以及静默移除不 POST。无需引入新的持久化体系。

#### W-04：Electron 引导检查仍有两个可误判 ready 的边界（Code correctness）

- Location: `scripts/dev.sh:1307–1318,1350–1359,1461–1469,1489–1503`；`packages/ellamaka-desktop/src/main/index.ts:272–274`。
- Problem: binary 检查只有 dist/version 和 package.json 同时存在才比较版本；缺 dist/version 但 path.txt 和可执行文件存在时直接返回成功，无法确认当前二进制版本。ready 日志检查已排除单纯 renderer banner，但仍将 electron-vite 的 starting electron app（spawn 返回后记录，应用尚可初始化失败）以及包含 server ready 的 awaiting server ready 当成功，可能在 sidecar 尚无 listener 时打印 Electron ready、记录 '-' 端口。后者是本轮声称改善 ready 判定时仍遗留的直接相关问题，并非声称新引入旧行为。已核对本机 electron-vite 实际入口及 Desktop 主进程日志顺序；未实机启动复现。pnpm 复制走现有包脚本、读取安装依赖中的 pnpm.mjs 和 worker.js；未发现新增联网行为。
- Recommended fix / acceptance: 缺版本元数据按未准备处理（保留显式有效 ELECTRON_EXEC_PATH）；仅以实际成功就绪信号或现有真实 listener 作为 ready，不把启动中日志当成功；用现有引导测试及隔离 Desktop smoke 核对缺版本、启动后失败和真正 ready，不新增重复管理机制。

### Verification results

以下为本轮独立执行，均在精确候选工作树（命令中相对路径按所在包或仓库根解析）：

| Check | Result |
| --- | --- |
| git rev-parse HEAD / status --short --branch / log / diff --stat | 精确 HEAD、分支、7 commits、39 files (+1108/-158)，干净 |
| git diff --check f45478dc4a..HEAD；git diff --check b12ca63690..HEAD | PASS / PASS |
| bash -n scripts/dev.sh | PASS |
| patch -d node_modules/virtua -p1 -R --dry-run < patches/virtua@0.49.1.patch | PASS（两个 patch 文件目标可干净反向应用，不实际反向修改） |
| bun install --frozen-lockfile --offline --dry-run | PASS，exit 0；锁文件及 patchedDependencies 同为 0.49.1，未执行真实安装 |
| python3 ../../.wopal/skills/dev-doc-master/scripts/verify-docset.py docs --main DESIGN.md --strict --check-sync --base b12ca6369079121d8e6b01fcd0e28c7d4a382416 | **FAIL / exit 1**，两条同步错误，B-06 |
| python3 ../../.wopal/skills/space-master/scripts/verify-agents.py packages/ellamaka-app/AGENTS.md --base b12ca6369079121d8e6b01fcd0e28c7d4a382416 | RESULT PASS |
| packages/opencode: bun test test/workbench/dsh-release-notice.test.ts test/server/httpapi-global.test.ts | 9 pass / 0 fail |
| packages/ellamaka-app: bun run test:unit --force-exit | 1290 pass / 0 fail |
| packages/ellamaka-app: bun run test:unit --force-exit --test-name-pattern 'DialogRenameSession IME handling\|PromptNavigator\|DSH status bar issue and message formatting\|diagnostics retry and DSH release notice' | **31 pass / 2 fail**，1257 filtered out，B-08（正则实际用竖线分隔，表格转义） |
| packages/ellamaka-app: bun test --conditions=browser src/pages/workbench/parts/session-tree-dialogs.test.tsx --force-exit | 2 pass / 0 fail |
| packages/ellamaka-app: bun test --conditions=browser src/pages/session/workbench-chat-timeline.test.tsx src/pages/workbench/parts/session-tree-dialogs.test.tsx --test-name-pattern 'DialogRenameSession IME handling' --force-exit | **0 pass / 2 fail**，46 filtered out；只保留 session-tree-dialogs 文件、相同 pattern 复跑 2 pass / 0 fail |
| packages/ui: bun run test | 31 pass / 0 fail |
| packages/ellamaka-app: bun run lint:css；bun run check:workbench-boundaries | PASS / PASS，0 tracked debt items |
| packages/ellamaka-app: bun run check:bff | PASS，9 app-private operations；实际重新生成并比较客户端，未改跟踪代码 |
| bun run check:test-isolation；bun run test:isolation-gate | PASS，796 files / 569 baselined / 0 new / 0 stale；95 pass / 0 fail |
| bun test --config /dev/null scripts/lib/dev-electron-bootstrap-integration.test.ts scripts/lib/dev-entry-url-integration.test.ts | BLOCKED（0 pass / 10 fail，沙箱中 source dev.sh:73 的 /bin/ps Operation not permitted；exit 126 或空 stdout）。最初不带 --config 的根目录调用按项目配置未发现测试，未计为通过。此环境失败不归为产品缺陷，也不将实施方 10/10 报告冒称独立通过。 |

静态核查及验证界限：Virtua 实际安装的 lib/solid/index.jsx 中 ACTION_SYNC_SCROLL 清理 flushed jump 且只触发 virtual state 更新，原生 scroll 相同 offset 时也允许清理未确认 jump；钳制无位移时主动同步，初始读取 scrollOffset、viewport ResizeObserver 恢复后同步，scroller/resizer 清理结构保留。静态未发现明确新增泄漏；不能据此证明真实浏览器、resize 竞争、长期性能无回归。CSS 作用域限聊天 timeline，移除 translateZ(0) 后仍有 isolation；可能改变嵌套布局/合成成本，需按影响范围复验。prompt navigator 的 50% + translateY(-50%)、max-height、可滚动列表与现有宽度约束在常规布局静态相容，25 项相关测试包含在 App 全量中；未实机测极短视口。DialogProvider 仅在组合态 Escape capture stopPropagation、不 preventDefault，focusout/end 重置并随 active scope 清理监听；其余变更 handler 有 flag/229 或既有 helper 保护，未发现明确新的非 IME Escape/Enter 误拦截；原生 IME、嵌套焦点切换未实机验证。AGENTS 中英文新增规则实质一致、机械校验通过。DSH 无效 Retry 已移除，DSH_PNPM_MISSING 中英文路径一致，BFF 生成契约通过。

### Other notes

- 实施方分批报告的 typecheck、E2E tsgo、Chromium 12 passed（3 次无重试）、bootstrap 10/10 等为交接证据，本轮未取得其原始日志做独立复核；不将其当独立运行结果。本轮未独立启动 Chromium/Electron、未运行全包 typecheck、未在候选上运行全量 bun run ci:local。因已经有明确 Blocker，且引导测试需要脱离当前沙箱，未申请本轮提权重跑；修复后在合规宿主环境补跑 bootstrap、当前 HEAD 完整 CI、E2E 与必要 typecheck。第三轮的 CI 不能视作新生产代码和 CI 变更后的完整通过。
- V01 真实 spark-auto：Not Verified（费用红线，未请求模型）；原生 Windows UI：Not Verified（无实机，用户授权不验）。V04 真实后端终止、V05 原有采样可追溯性及长期运行限制沿用；本次 patch/CSS 直接影响渲染，旧 V05 支持性证据不等于新 HEAD 性能验证，需对受影响场景补证，不重开其余已关闭项。
- 本轮原始评审只追加记录，未修改代码、仓库测试、DESIGN、AGENTS、Flow Graph 或其他文件，未提交或执行集成。经用户要求，将误写至主检出的记录纠正至本实施分支；上一轮裁决及处置依据保留在 Git 历史。此次归属纠正不改变受评候选版本、评审发现或验证证据。当前候选不得作为独立验收 PASS 推进；由 Coordinator 修复上述增量问题后定点复审。

### Coordinator Response (Round 5 Fixes)

- **修复提交**：`4de1ccfb597b10dc6bf66a0e6205254a4ea93ed1`（分支 `workbench-chat-reliability`，10 文件，+438 / -143），全部 3 个 Blocker 和 2 个 Warning 均已接受并完成最小修复。
- **B-06（已修复）**：同步 `docs/DESIGN-dsh.md`、`docs/DESIGN-app.md` 中 DSH 通知共享状态、旧产品前缀兼容与 `POST /workbench/dsh-notice/dismiss` 契约表述；在 `docs/DESIGN.md` 的 Official App & BFF 载体列补齐 `patches/virtua@0.49.1.patch`，并在 `docs/DESIGN-app.md` 补充虚拟视口同步与 `content-visibility: visible` 覆写说明。`verify-docset.py --strict --check-sync --base b12ca6369079121d8e6b01fcd0e28c7d4a382416` 返回 `RESULT: PASS`。
- **B-07（已修复）**：重写 `packages/ellamaka-app/e2e/regression/workbench-chat-reliability.spec.ts` 新增视口回归：
  - 将单轮大消息改为 16 轮已完成工具历史 + 1 轮尾部活动消息，使 `chat-virtual-history` 真正填满视口并持有可展开工具行；
  - 删除全部 4 处 `waitForTimeout(200)`；分离 `paintedVirtualRows`（仅统计 `chat-virtual-history` 内可见行）与 `paintedLiveTailRows`；
  - 为 `POST /pty` 提供 mock，消除未模拟 `/pty` 触发 `fallbackToChat` 导致 TUI 切换竞态的问题；校验切换后 `scrollerVisible` 真隐藏/真恢复；
  - 边界场景校验真实 `scrollTop`/`maxScrollTop` 及顶部重绘 `firstVirtualRowKey` 变化，通过 DOM `.click()` 展开视口内可见且折叠的虚拟历史工具按钮（不触发 Playwright 自动滚动遮盖），等待 `aria-expanded="true"` 与 `scrollHeight` 增长，并通过 `expectVirtuaInteractive()` 轮询等待 `virtPointerEvents` 离开 Virtua 正常的滚动防抖期、确认非空且非 `"none"`。
- **B-08（已修复）**：将 `packages/ellamaka-app/src/pages/session/workbench-chat-timeline.test.tsx` 中 5 个顶层 `mock.module(...)` 以及 `packages/ellamaka-app/src/pages/session/chat-blocks.test.tsx` 中 `@wopal/ui/context/dialog` 和 `@/context/language` 两个顶层 `mock.module(...)` 移入 `beforeAll(...)` 并保留 `...realDialogExports` / `...realLanguageExports`，消除 `--test-name-pattern` 组合筛选时的跨文件模块污染。
- **W-03（已修复）**：在 `packages/ellamaka-app/src/pages/workbench/parts/status-bar.tsx` 抽出 `createDshNoticeDismissController`，调用 `sdk.bff.workbench.dshNoticeDismiss({ throwOnError: true })` 并兼容非抛错错误响应对象；仅在后端确认成功后写入 `dismissedNoticeKeys`，静默移除跳过 POST，失败时递增 `noticeRetrySeq` 触发重试展示，避免本进程永久压住通知。补充单测覆盖静默移除、网络拒连、非抛错失败与重试成功。
- **W-04（已修复）**：`scripts/dev.sh` 的 `electron_binary_ready()` 现要求 `dist/version` 与 `package.json` 存在且非空版本一致（保留显式有效 `ELECTRON_EXEC_PATH` 覆写）；`desktop_log_state()` 排除 `"awaiting server ready"` 与单纯 `"starting electron app..."`；新增 `detect_desktop_sidecar_port()` 并在等待循环中支持以实际监听端口判定就绪。补充缺 `dist/version` 与 `"starting electron app..."`/`"awaiting server ready"`/`"server ready"` 用例。
- **验证证据（精确候选 `4de1ccfb597b10dc6bf66a0e6205254a4ea93ed1`）**：
  - 全量 `bun run ci:local`：`CI-LOCAL RESULT: PASS`（16/16，日志：`~/.gemini/antigravity/brain/169fc4d1-7c64-41e7-aeb0-a9ae9b0d1883/scratch/r5/ci-local.log`，首行 `HEAD=4de1ccfb597b10dc6bf66a0e6205254a4ea93ed1`），含 `typecheck`（15/15）、`test-isolation`（796 files / 569 baselined / 0 new / 0 stale）、`unit-tests`、`root-script-tests`（含 bootstrap 11/11）、`test-order-isolation`、`e2e-opencode`、`e2e-app`、`dsh-tools`（63/63）。
  - 变更前同等代码验证：`verify-docset.py --strict --check-sync --base b12ca6369079121d8e6b01fcd0e28c7d4a382416` `RESULT: PASS`；B-08 包级筛选 `34 pass / 0 fail`、三文件全量 `125 pass / 0 fail`；App 全量 `1291 pass / 0 fail`；`desktop-cdp.test.ts` `15 pass / 0 fail`；Playwright `workbench-chat-reliability.spec.ts --repeat-each=3 --retries=0` `12 passed (12.3s)`（随后仅对 spec 做 Prettier 格式化、对 `status-bar.tsx` 做 `Boolean(...)` → `?? false` lint 修正，并被上述精确 HEAD `ci:local` 覆盖）。
  - 未验证项维持如实记录：`V01` 真实 `spark-auto`（费用红线）、原生 Windows UI（无实机）。


### Round 6 Focused Re-review

- **Round 6 verdict**: BLOCK
- **Remaining findings**: 1 Blocker (B-07) / 1 Warning (W-04). B-06、B-08、W-03 已关闭；仅核对第五轮五项及修复直接影响，不重开早先已关闭事项。
- **Reviewed version**: `fc3bb9506e5ebd1afdf0fcb693bed556c6e5332a`，分支 `workbench-chat-reliability`，送审前工作区干净；代码候选 `4de1ccfb597b10dc6bf66a0e6205254a4ea93ed1`，之后只新增本 Proposal 的 Coordinator Response。完整 delivery_base 为 `b12ca6369079121d8e6b01fcd0e28c7d4a382416`；上一轮代码基线 `7a45a77d8979c4f7f3e2ee3bf06850227285d3ac`。实际修复 commit 以其父 `374140a8c5` 比较为 10 files / +438 / -143；第五轮代码基线到修复候选还包含此前两次评审归属纠正的 Proposal 文档提交，合计 11 files / +494 / -335，不是额外生产改动。

| Finding | Disposition | Independent basis |
| --- | --- | --- |
| B-06 | Closed | 完整 delivery_base 的 strict docset + check-sync 实跑 RESULT PASS；DSH ID、Home 状态文件、旧前缀兼容、BFF GET/POST、Virtua Source Carrier 与实现相符 |
| B-07 | Open — Blocker, narrowed | 新 E2E 实跑 12/12，原有 V03 保留；虚拟区可见行、TUI 隐藏恢复、边界和展开断言已改进，受控反例证明顶部 resize 路径可检出同步失效；但预滚动首次挂载没有发生，见下 |
| B-08 | Closed | 原最小复现 2/2、三文件组合 125/125、包级筛选 34/34，均独立通过；精确候选 CI 全量 App 1313/1313 含脚本测试、顺序隔离 PASS |
| W-03 | Closed | dismiss helper 失败不写本地已读，成功才标记，静默移除不 POST，失败触发诊断重新展示；真实服务持久化单测及筛选用例通过 |
| W-04 | Open — Warning, narrowed | 缺版本及启动中日志判断已修复；新 listener 快速放行仍可把无关进程监听端口当作 Electron ready，真实受控反例见下 |

#### B-06 — Closed

`docs/DESIGN-dsh.md:47`、`docs/DESIGN-app.md:99,133,135` 与 `docs/DESIGN.md:28` 已同步。服务端 `dsh-release-notice.ts:109,160–184` 的实际 ID 是 DSH 版本 + Home 代际，按 Home 的 state 文件共享，兼容旧产品前缀；实际 BFF `handlers/workbench.ts:41–55` GET 查询已读，POST dismiss 返回持久化结果。Virtua patch 归 Official App & BFF，作用为 scroll 同步与钳制恢复，聊天样式覆写在 App 的 index.css:173–176；无需额外 DESIGN。完整 strict check-sync 实跑通过，不使用 pure-refactor 豁免。

#### B-07 — Open (remaining pre-scrolled-mount verification)

- 已关闭第五轮四处固定等待、混计 live-tail、null pointerEvents 放行、未证实隐藏/边界/工具展开等问题。新 fixture 用 16 个已完成历史轮 + 当前活动轮，`workbench-chat-reliability.spec.ts:896–968,1003–1105` 按虚拟历史容器筛选相交行；TUI POST /pty mock 和 scrollerVisible 的真值转换明确；上下边界校验真实 offset；DOM click 不调用 Playwright locator 自动滚动，随后校验 aria-expanded、scrollHeight 变化及 pointerEvents。全 spec 无 waitForTimeout。原 V03 未改，独立真实 Chromium 3 workers、repeat-each=3、retries=0，四项各 3 次共 12/12 PASS（12.5s）。
- **剩余问题**：`workbench-chat-reliability.spec.ts:744–822,970–1031` 新 fixture 初始已经存在 16 个完成轮，`chat-transcript-incremental.ts:624–645` 将早于 live turn 的轮次放进 virtualRows，`workbench-chat-timeline.tsx:1061–1081` 据此先挂载 VirtualHistory；测试没有要求虚拟列表首次挂载时已经处于非零 scrollTop，也没有证明 completion 之后才满足的条件。用临时复制的原 spec 加只读 MutationObserver 和状态采样（不改仓库代码、测试或依赖）独立执行 1/1 PASS（5.1s）：首次 chat-virtual-history 出现时 scrollTop=0；beforeComplete 已有虚拟区、scrollTop=1590、6 个可见虚拟行、liveTailChildren=2，afterComplete 同为 1590/6/2，且未再次挂载。完成后的 <=2 和 virtualRows 可见断言在推送 idle 事件前就已成立。这不是预滚动首次挂载的证据。
- **受控反例**：同一临时 Chromium spec 通过 route.fetch/fulfill 仅在浏览器收到的 Virtua 模块内使 ACTION_SYNC_SCROLL case 立即 break，其他代码与断言不变。故障对照在顶部工具展开后的 scrollHeight 增长断言失败（2360 -> 2360，5s 超时）；正常候选 12/12 通过。由此确认新 E2E 对顶部尺寸更新失效有辨别力；不是候选自然失败，也不代表初始 offset 路径已被覆盖。
- **最小关闭条件**：补一项真实、可观察的预滚动首次挂载场景（可用原单轮长 live-tail fixture 或现有真实 Virtualizer 的针对性浏览器验证），明确在新虚拟区出现前已有非零 scrollTop，并等待实际迁移/完成事实后断言虚拟历史内容可见、offset/交互正常、无需 wheel；对这一子场景给出受控反例或等价证据。保留本次已经通过的 TUI、上下边界、V03 断言，不要求重写其余测试或产品代码。

#### B-08 — Closed

`workbench-chat-timeline.test.tsx:24–80` 把 5 个顶层 mock.module 移到 beforeAll，`chat-blocks.test.tsx:33–46` 同样移动 dialog/language mock；保留真实 exports 和 afterAll 恢复。独立重跑原两文件最小筛选 2 pass / 0 fail / 46 filtered；三文件全量 125 pass / 0 fail；原包级组合筛选 34 pass / 0 fail / 1257 filtered。既有真实 DialogProvider 测试及 isComposing、229、compositionstart/end 断言未削弱；源码 `packages/ui/src/context/dialog.tsx:64–86` 组合态只 stopPropagation，正常 Escape 才 preventDefault，focusout 清除组合态；rename handler 也在组合态直接返回。未冒称原生 IME 实机验证。精确候选 CI App 全量、test-order-isolation 均通过。

#### W-03 — Closed

`status-bar.tsx:138–174,264–310`：成功返回后才 markDismissed；throwOnError 与非抛错 error/response.ok=false 统一失败回调，pending 在 finally 释放，noticeRetrySeq 触发重建诊断并允许用户重新关闭，静默 remove 的同步 suppress 保护仍生效。实际 view-store removeDiagnostic 先移除再同步回调，重建诊断不会重复调用旧回调。新 controller 单测（包含成功、网络拒绝、非抛错 HTTP 失败、恢复与静默 no-op）在独立包级筛选中通过；服务端 DSH release notice 与 HttpApi 相关现有用例独立 9/9 PASS。GET/POST 持久化路径经源码及服务层真实磁盘 fixture 核对，未另外冒称完整端到端 UI+HTTP 故障注入。

#### W-04 — Open (remaining false-positive listener)

- `scripts/dev.sh:1307–1320,1351–1360` 的 dist/version 必备、非空一致和 override 分支已正确；starting electron app 与 awaiting server ready 不再被当作 ready，实际 server ready 才命中。精确候选 CI 原始日志中 7 个 bootstrap 用例及 4 个 dev-entry-url 用例全部通过。
- **剩余问题**：`scripts/dev.sh:1363–1370,1475–1482,1501–1511` 新增的 `detect_desktop_sidecar_port` 使用 `lsof -nP -p "$child_pids" -iTCP -sTCP:LISTEN`，缺少 -a。macOS lsof 本机手册明确默认对不同选择集 OR 而非 AND，因此会把不属于目标子进程的 loopback listener 纳入结果。原来此探测用于记录端口；本次把它提升为等待循环提前 break 的成功依据，导致 sidecar 没有监听也可显示 Electron ready、错误记录端口。后续 record_listener 的归属检查虽会拒绝无关 listener，却不会撤销 ready 或纠正 desktop 主记录。
- **独立受控反例**：仅提取候选原函数到临时 shell，不 source 全脚本；起短时目标父进程及不监听的 sleep 子进程，另用隔离 Python socket 创建非目标 loopback listener。实际调用原函数 exit 0、返回数字端口；以 lsof -a 独立核对目标子进程 LISTEN 数=0，返回端口所属监听进程不在目标子进程集合。只给对照函数加 -a 后不再返回数字端口。另直接比较真实 lsof 选择参数，原 OR 查询包含外部 fixture listener，AND 查询不包含。探针子进程和 socket 已清理；未启动真实 Electron 或接触用户正在使用的服务。
- **最小关闭条件**：端口探测只认可实际归属本次启动的 sidecar listener，修正 lsof 选择交集并避免把其他进程的监听当成 ready。沿用现有引导测试补目标无 listener + 外部 listener 不提前成功、目标正确 listener 成功的对照（以及已通过的日志/版本情形），无需新进程管理系统。

### Round 6 verification evidence

| Check | Result |
| --- | --- |
| Candidate identity, review branch, actual 10-file fix, HEAD follow-up scope, full/incremental git diff --check | PASS |
| python3 ../../.wopal/skills/dev-doc-master/scripts/verify-docset.py docs --main DESIGN.md --strict --check-sync --base b12ca6369079121d8e6b01fcd0e28c7d4a382416 | RESULT PASS, independent |
| bun run check:test-isolation (repo root) | 796 files / 569 baselined / 0 new / 0 stale, PASS |
| App original minimal two-file filter; three-file unfiltered; original package test-name-pattern combination | 2/2; 125/125; 34/34, all independent PASS |
| App session-tree-dialogs and dialog-custom-provider tests | 4/4, independent PASS |
| App Playwright workbench-chat-reliability.spec.ts --repeat-each=3 --retries=0 (CI=1, 3 workers, isolated port/output) | 12/12 PASS (12.5s), independent; no real model call |
| Temporary mount observation; browser-only sync action disabled contrast | Normal 1/1 PASS (5.1s), first mount offset 0; controlled fault 1 FAIL at top scrollHeight assertion, not a candidate failure |
| opencode DSH notice and global HttpApi tests | 9/9 PASS, independent |
| bash -n scripts/dev.sh; exact helper listener ownership probe | Syntax PASS; real foreign listener counterexample reproduced, W-04 |
| Root bootstrap + dev-entry-url integration tests | Independent invocation blocked by sandbox /bin/ps at dev.sh:73 (exit126, 0 pass/11 fail); verified exact-host CI original log 11/11 PASS for these files; not a product test failure |

Reused original implementation evidence: scratch/r5/ci-local.log first line HEAD=4de1ccfb597b10dc6bf66a0e6205254a4ea93ed1, verified actual summary 16/16 PASS, unit-tests 14 tasks uncached, App 1313 pass/0 fail including scripts, root-script-tests includes the above 11 passing cases, test-order-isolation PASS, Chromium e2e-app 47 passed (32.6s), dsh-tools 63/63. Only Proposal text changed after code candidate; no need to mechanically rerun full CI. Implementation's separate 12/12 repeated evidence independently confirmed at current HEAD; no claim of independently rerunning all 16 CI steps or actual Desktop. V01 real spark-auto and native Windows UI remain Not Verified; original V04 real backend stop and V05 current-production performance limits remain as previously recorded, not reopened in this focused re-review. Temporary probes used space tmp, not tracked project files. No fee-bearing model requests, no new worktree or branch.

This round is a targeted BLOCK, not a new full delivery review. Only append this record to the specified implementation worktree Proposal; preserve previous verdict, Coordinator Response and original prefix. Header Verification remains BLOCK (matching current review). No code, repository tests, DESIGN, AGENTS, Flow Graph, main checkout Proposal, commits, merge, push or migration changed by this reviewer. Resolve only the remaining B-07 subcase and W-04 listener ownership; verify targeted fixes, then ask user to arrange next focused review. No acceptance or integration authorization is implied.

### Coordinator Response (Round 6 Fixes)

- **修复提交**：`a08ad2ff4595e6f16b98623e580ac9a8150c50ea`（分支 `workbench-chat-reliability`，3 文件，+330 / -19），接受并关闭剩余 1 个 Blocker（B-07）和 1 个 Warning（W-04）。
- **W-04（已修复）**：
  - `scripts/dev.sh` 的 `detect_desktop_sidecar_port()` 为 `lsof` 补上 `-a`（AND 交集），避免 macOS `lsof` 默认 OR 把无关进程的本机监听端口误判为 sidecar ready；同时给 `pgrep -P` 与 `lsof` 管道补 `|| true`，防止在 `set -euo pipefail` 下“尚无子进程/尚无监听”直接退出 1 中断启动等待。
  - `scripts/lib/dev-electron-bootstrap-integration.test.ts` 新增真实 OS 级 `detect_desktop_sidecar_port` 对照用例：起外部隔离 `Bun.serve` loopback 监听 + 目标无监听子进程（断言返回空字符串、不命中外部端口），以及目标子进程真实监听 loopback 端口（断言精确命中目标子进程端口）。
- **B-07（已修复）**：
  - 保留原有 16 轮用例（TUI 隐藏/恢复、上下边界、顶部展开），并将 `clickVisibleVirtualToolTrigger` / `readToolTriggerState` 选择器收紧为 `button[data-slot='chat-tool-trigger']`（消除此前误命中空文本复制按钮的偶发 flake）；`expectVirtuaInteractive()` 改为引用盒捕获单次 `readViewportPaint()` 快照断言，避免 poll 与复读之间的竞态；顶部展开前补齐对称的 `expectVirtuaInteractive()`。
  - 新增独立子用例 `"virtual history stays painted on first mount when scroller is already pre-scrolled"`：16 轮数据（第 0 轮与第 15 轮 running），在 `addInitScript` 中用 `MutationObserver` 选住第 0 行阻断早期迁移并等待自动滚动至 `scrollTop > 500 && !hasVirtualHistory`；随后先提交第 0 轮完成事件、再清空选区，触发 `VirtualHistory` 在 `scrollTop > 500` 下一次性挂载并记录 `__vhLastMount`；全程**无任何 `scroller.scrollTop = ...` 赋值或 wheel 事件**，断言 `lastMount.scrollTop > 500`、`virtPointerEvents` 非空且非 `"none"`，且渲染范围直接落在预滚动视口附近（`/_(0[89]|1[0-5])/`）而非停在顶部第 0 轮。
- **验证证据（精确候选 `a08ad2ff4595e6f16b98623e580ac9a8150c50ea`）**：
  - `bash -n scripts/dev.sh` PASS；`dev-electron-bootstrap-integration.test.ts` + `dev-entry-url-integration.test.ts` 12 pass / 0 fail（38 expects）；`desktop-cdp.test.ts` 15 pass / 0 fail（29 expects）。
  - `check:test-isolation` 796 files / 569 baselined / 0 new / 0 stale；`prettier --check` 与 `tsgo -p e2e/tsconfig.json --noEmit` PASS。
  - Playwright `workbench-chat-reliability.spec.ts --repeat-each=3 --retries=0`：**15 passed (12.9s)**（0 flake，0 `waitForTimeout`）。
  - **受控反例（临时副本，未改仓库）**：仅禁用浏览器侧 Virtua 模块中的 `initialOffset`（改为 `0`）并移除 `onViewportObserve?.()` 后，新子用例在 `lastMount.scrollTop=1386`、`settled.scrollTop=1467` 下实际卡在 `["user:msg_u_pre_00", ..., "user:msg_u_pre_05"]` 并失败（`Expected: true, Received: false`）；保留补丁的候选在 `lastMount.scrollTop=1527`、`settled.scrollTop=1574` 下直接渲染 `["user:msg_u_pre_11", "assistant:msg_a_pre_11:prt_pre_t_11", "user:msg_u_pre_12"]` 并通过。（仅禁用 `initialOffset` 而保留 `onViewportObserve?.()` 时仍会由 ResizeObserver 触发 `$syncScroll` 兜底通过，说明两条预滚动同步路径均生效。）
  - 延续说明：本轮仅改 `scripts/dev.sh` 与两份测试文件，未改动生产 TS/CSS/DESIGN/AGENTS；`4de1ccfb59` 的全量 `ci:local`（16/16 PASS）及 `B-06`/`B-08`/`W-03` 关闭状态维持有效。`V01`（真实 `spark-auto`）和原生 Windows UI 仍保持 `Not Verified`。


### Round 7 Focused Re-review

- **Round 7 verdict**: REVISE (0 Blocker / 1 Warning)
- **Reviewed version**: `ea785b1bc26ef6c61b44dd587e3ed96ddd0cf3e7`, branch `workbench-chat-reliability`, clean before review; code candidate `a08ad2ff4595e6f16b98623e580ac9a8150c50ea`. Increment `fc3bb9506e..a08ad2ff45` confirmed 3 files / +330 / -19; subsequent commit only adds previous review and Coordinator Response in this Proposal. Delivery base `b12ca6369079121d8e6b01fcd0e28c7d4a382416`. Only B-07 pre-scrolled mount and W-04 listener readiness and their direct effects reviewed. No reopening closed items.

| Dimension | Actual scope | Status |
| --- | --- | --- |
| Code correctness | Desktop listener ownership and reserved-port exclusion | findings: W-04 |
| Code quality | scoped listener selection, test synchronization and selectors | passed in targeted scope |
| Delivery quality | B-07 browser regression, exact candidate and full-base document gate | passed in targeted scope; limits below |

#### B-07 — Closed

- `workbench-chat-reliability.spec.ts:1107–1356` uses actual renderer, 16-turn fixture with earliest running turn, real selection protection and completion event. Before release it waits for scrollTop > 500 and absent VirtualHistory; no test assignment of scroller.scrollTop or wheel event in this subcase. After completing turn 0 and releasing selection, MutationObserver records absent-to-present transition with scrollTop > 500. The existing 16-turn test now targets actual chat-tool-trigger, preserves atomic successful poll snapshot, and checks interactivity before top expansion; V03 remains intact.
- Independent exact-HEAD Chromium: CI=1, 3 workers, isolated port and output, full spec repeat-each=3 / retries=0: 15/15 PASS (13.9s). All five cases run three times, including existing V03 and both virtual-history cases; zero waitForTimeout in spec. E2E typecheck passed.
- Independent temporary copied-spec observation, normal patch: before release scrollTop=1723, hasVirtualHistory=false, liveTailChildren=32; recorded subsequent mount at 1527, settled offset 1574, virtPointerEvents=auto, mounted keys user:msg_u_pre_11, assistant:msg_a_pre_11:prt_pre_t_11, user:msg_u_pre_12. Normal probe 1/1 PASS. An earlier transient mount at offset 0 was observed before the protected unmounted state; the verified condition is the fresh mount from the pre-scrolled absent state, not a claim that the first-ever DOM insertion after page navigation was at nonzero offset.
- Controlled fault comparison (temporary browser route only, no repository test/code/dependency modification): set scroller initialOffset=0 and remove onViewportObserve?.() in the served Virtua module, injection confirmed. Before release offset 1568 and virtual history absent; mount offset 1386, settled offset 1467, virtPointerEvents=auto, but mounted keys remained at turns 00–05. The original new-case final key assertion failed (expected true, received false). This is a controlled RED, not a natural candidate failure. It discriminates the original synchronization failure; the original 16-turn case independently checks intersecting visible virtual rows during hide/recover and boundary resizing. At the sampled settled mount in the new case, paintedVirtualRows=0 even on the corrected path (the migrated prefix is above the viewport and live-tail remains); the new-case evidence establishes correct mounted range, not actual visible virtual-row pixels in that sample. Together the targeted behavioral evidence is sufficient for the remaining pre-scroll sync subcase; no additional product changes required.

#### W-04 — Open (foreign ownership fixed; directly related reserved listener false positive)

- `scripts/dev.sh:1363–1371` now uses lsof -nP -a -p and protects both no-result pipelines with || true. Independently ran exact function under set -euo pipefail with real isolated sockets and short-lived child processes: target child without listener + foreign loopback listener returned exit 0 / empty; no child returned exit 0 / empty; target child with real loopback listener returned its exact port. The old OR query comparison returned a numeric port with no target listener. The new repository regression covers foreign negative and owned positive; the previously reported external ownership defect is closed.
- Remaining directly related false-ready edge: `scripts/dev.sh:1367` filters reserved ports using grep -vE ":($reserved_ports)$" **before** extracting field 9. Actual macOS lsof output ends with "127.0.0.1:<port> (LISTEN)", not ":<port>". Thus an owned but explicitly reserved listener (e.g. Electron CDP debug port) still passes the exclusion. `cmd_desktop:1471–1485` supplies 5173 and optional cdp_port as reserved and uses any nonempty detection to break readiness wait; `packages/ellamaka-desktop/src/main/index.ts:406` configures the Electron debug port. In a CDP startup, this can declare ready before the sidecar listener exists and put the reserved port into the desktop ledger. This is a residual issue in the same readiness predicate, not a new unrelated review area or a claim that the AND fix failed. The reserved-port filter predates this patch; its use as readiness evidence is the reason it matters here.
- Independent actual socket probe: target child owned exactly one loopback listener, first supplied reserved=5173 and got the exact target port; then supplied reserved=5173|<that actual port> and still got the same port (exit 0). Actual lsof row ends in (LISTEN). A temporary comparison moving awk field extraction before the existing reserved exclusion returned exit 0 / empty for the reserved case. All fixture listeners and child processes cleaned up; no real Desktop or user service disturbed.
- Minimal correction: extract the address/port before matching the reserved list (or equivalent exact filter) and add a reserved-only owned listener negative to the existing regression, preserving positive owned and negative foreign cases. No new process management, port policy or architecture required. Warning can be fixed and verified or explicitly accepted by user under dev-flow; do not treat this REVISE as approval.

### Round 7 verification evidence

| Check | Result |
| --- | --- |
| Exact branch / HEAD / diff scope; full-base and incremental git diff --check; bash -n scripts/dev.sh | PASS |
| strict docset --check-sync --base b12ca6369079121d8e6b01fcd0e28c7d4a382416 | Independent RESULT PASS |
| check:test-isolation | Independent PASS: 796 files / 569 baselined / 0 new / 0 stale |
| tsgo -p e2e/tsconfig.json --noEmit | Independent PASS |
| Workbench reliability Chromium 3 workers, repeat-each=3, retries=0 | Independent 15/15 PASS (13.9s) |
| Temporary copied-spec mount observation and sync-disabled comparison | Normal 1/1 PASS (5.1s); injected fault failed intended row-key assertion |
| Actual helper listener ownership and reserved-port probes | Original foreign/no-child and owned cases PASS; reserved-only owned case FAIL (remaining W-04); corrected filter contrast PASS |

Prior exact 4de1ccfb59 CI 16/16 PASS was inspected in round 6; no production TS/CSS change this round, only the three scoped files, so use prior evidence for unaffected checks rather than claiming a full new-head CI run. Implementation reports root bootstrap/dev-entry 12/12, desktop-cdp 15/15 and formatting PASS; no separate round-6-fix log was located at the expected scratch/r6 location, so these are supplied results, not independently rerun or raw-log verified. Full root suite is known to require /bin/ps outside the current sandbox; the exact-function real socket probes directly verify this finding without full script sourcing or elevation. V01 real spark-auto and native Windows UI remain Not Verified; earlier V04/V05 verification limitations remain unchanged. No model charges or actual Desktop startup.

Append-only review requested by user: this latest verdict is REVISE; previous review body and header Verification: BLOCK are retained byte-for-byte by explicit append-only boundary, and therefore header still reflects the preceding round. Coordinator should align the current header/latest section when saving this review in Git; do not read old BLOCK as the new verdict. Only this implementation-branch Proposal is modified; main, production code, repository tests, DESIGN, AGENTS, Flow Graph, branches, and worktrees are untouched; reviewer does not commit, merge, push or authorize acceptance.
