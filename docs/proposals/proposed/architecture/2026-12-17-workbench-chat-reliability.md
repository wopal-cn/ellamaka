# Workbench 聊天可靠性与性能优化

Status: proposed

- **Class**: architecture
- **Created**: 2026-12-17
- **Review**: PASS — 2026-12-19
- **Verification**: PENDING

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

本提案只授权 Ellamaka 的变更：先修复会话执行参数继承和 Workbench 弹窗异常关闭，再优化聊天时间线。两项缺陷分别建立回归证据，性能改动以正确版本为对照，现有功能保持。Native Wopal Plugin 的必要配套修复由独立的[本体提案：插件目标会话参数继承](../../../../../../.wopal/docs/proposals/proposed/bug-fix/2026-12-19-plugin-session-inheritance.md)授权，本提案不修改本体。Ellamaka 先提供通过局部契约验证的 Runtime 候选版本，本体插件随后采用该契约；不要求 Ellamaka 提案先完成全量验收或归档；不变更 Gateway。两份提案各自评审、审批、实施和验收，真实插件通知链路在两个候选版本结合后联合验证（两项目各自的局部检查先行，联合证据形成后各自独立评审和验收），未通过前不得宣布完整解决 Wopal 通知导致的模型/档位错误。

当前产品尚未正式发布，Ellamaka 与 Native Wopal Plugin 按新继承契约一次性配套交付。新版插件与旧 Runtime 的混用不在支持范围内；不新增运行时版本门禁、能力标识或协商协议，不为该组合提供回退路径。现有显式调用参数及已有会话数据保持兼容，源码开发与候选制品使用实际配套版本完成联合验证，不以正式版本号为前置条件。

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

原生 prompt / promptAsync、命令、背景结果回注与插件通知采用同一解析契约。面向已有目标会话的纯通知/继续/回复在没有主动模型或角色变更意图时省略 agent、model、variant，由 Server 解析；不得靠 system-reminder 文本识别调用意图，不在 Server 识别 Wopal 插件专属通知。原生 task 工具的 injectBackgroundResult（tool/task.ts）当前显式传入 currentParent.agent ?? ctx.agent，须取消该覆盖；Workbench 沙箱模式提醒（prompt-input.tsx）和 TUI 工作区创建提醒（dialog-workspace-create.tsx）是另外两条既有 noReply:true 路径，须验证持久接受后的快照和不启动新生成的语义。旧客户端的显式参数仍优先，旧插件传入的过期显式模型不会被 Server 猜测纠正，因此本体修复是完整交付的必要依赖。手动 shell 占位消息保留同模型档位，不改变 shell 语义。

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
| V01 真实插件任务及档位 | 联合已通过各自局部契约验证的 Ellamaka 与 Native Wopal Plugin 候选版本，新建测试会话，使用确认免费的 spark-auto 执行多步任务并触发实际 Wopal Task 完成/进度通知及续接；结束后刷新会话；用已有受控 fixture 补足压缩恢复、不同模型等无法稳定安排的分支 | 插件通知不显式覆盖目标模型/角色；会话选择、已接受普通消息与模型请求档位一致，通知后不丢失；专用请求独立。不支持的档位由 T01–T03 证明；联合证据两份提案引用，未通过不得宣称完整修复 |
| V02 运行中操作弹窗 | 在任务持续回复时逐一打开服务器列表、诊断中心、模型/档位、沙箱等代表性弹层，切换页签、选项或焦点，观察聊天、会话树和状态健康数据确实有更新；再通过 Escape、外部点击或选择正常关闭 | 非预期关闭为零，弹窗内容、已选页签及有效焦点正常，可继续操作；正常关闭仍有效。记录原现场问题能否复现，不通过重新打开掩盖失败 |
| V03 长会话渲染及滚动 | 在长历史测试会话运行持续任务，观察底部跟随；向上阅读/加载历史、跳转用户消息、跨行选择复制、展开工具，等待新输出及不等高的完成前缀从视口上方迁移，记录首个可见帧及稳定后的锚点/底部间距，再返回底部 | 无空白、重复、缺行、可见跳动（首个可见帧及稳定后同锚点行内偏移或底部间距差不超过 2 CSS px）、强制回底或选区/展开状态丢失；稳定活动行的 DOM 不重挂载，已完成且可回收的内容进入虚拟历史，实际挂载历史 DOM 不随已完成前缀线性增长 |
| V04 并行及运行控制 | 至少两个面板运行或查看测试任务，切换 Space、Panel、Chat/TUI/Context；保留草稿、附件、终端状态；在活动任务中输入/排队，执行 Stop 后继续正常提交 | 后台任务和终端不因切换中断，草稿及队列保持，焦点和请求目录归属正确；Stop 实际取消任务并恢复正常操作，不重复提交；断线恢复、权限/问题等分支结合 T09 和必要的针对性补验 |
| V05 性能前后对比 | 优化前后在同一机器、相近构建及窗口条件下运行可比长会话/长任务，使用 CDP 记录 Renderer 主线程工作、DOM、JS heap 与操作响应；检查短会话、空闲和并行面板 | T06、T08 确定性指标达标；真实界面有可复核的工作量降低或交互改善，无可重复的明显性能退化及异常持续内存增长。记录版本、窗口、实际完成工作量；真实模型输出不同，不能将模型耗时差当作前端收益。结果不明确则复测或如实报告，不宣称未复现的严重卡顿已经消失 |

### 执行与交付

- 自动化优先使用已有测试入口，补充必要用例后执行相关包 typecheck、行为测试和适用静态门禁；App 使用 browser-condition unit、check:workbench-boundaries 及相关 Playwright 测试。修改测试后、运行包内测试前执行 check:test-isolation；完整 CI 按现行规则执行。
- 实机沿用 AGENTS.md 的 Manual Verification Entry Points（dev.sh desktop / CDP 或经授权的已安装制品调试入口），不建设新环境。使用独立测试会话与无破坏性目录，不影响正在使用的任务。真实模型只使用已确认免费本地路由的 spark-auto，确保子 Agent、摘要和标题等间接请求也不收费；无法确认则停止并报告。按已有规则完成原生 Windows UI 验证，未验证的平台不得报告通过。
- 先验证两个 Bug，再分别验证投影和尾部优化。保留测试结果、请求档位、必要截图/DOM 观察与 CDP 前后数据，使用现有工具或临时探针即可。独立实施评审逐项核对 T01–T09、V01–V05 的结果与未验证项；功能回归、确定性性能门槛失败或必要验证缺失不能报告完整通过。用户只需最终体验，不承担技术验证。同步所属 DESIGN，遵守现有交付规则。

## Review

- **Verdict**: PASS
- **Scope**: 独立复审（对照 Ellamaka 源码 HEAD `c41c17d9c4`、配套本体提案及本轮已确认设计决策）。
- **Basis**: 上一轮 2 项 Blocker 与 4 项 Warning 已全部核实解决，未引入新的设计缺陷、契约冲突或功能退化风险：
  - `SessionPrompt.command`、subtask 父子参数分离、`POST /session/{sessionID}/summarize` 成对可选模型与 400 无副作用拒绝、`SessionCompaction.create` 完整快照与手动摘要 marker 边界均已明确并纳入 T03。
  - 取消 `tool/task.ts` `injectBackgroundResult` 的显式 `agent` 覆盖，并同步覆盖 Workbench 沙箱提醒与 TUI 工作区创建提醒两条 `noReply:true` 入口（T01/T03）。
  - 与本体提案对齐一次性配套交付契约，移除版本门禁/协商复杂度。
  - 弹窗焦点保护已覆盖 `panel.tsx` 异步 `setTimeout(focusEditor)`；实时尾部展开状态明确复用既有 200 条有界 `chatExpansionState`（工具/reasoning/injection）；视口上方不等高前缀迁移的首帧锚点行为契约已纳入设计与 V03。
