# Ellamaka — Native Runtime

> **Status**: Active
> **Updated**: 2026-12-29
> **Parent**: `./DESIGN.md`
> **Parent Architecture**: `../../../docs/products/wopal-space/DESIGN.md`
> **Parent Product**: `../../../docs/products/wopal-space/PRD.md`
> **Scope**: 原生 Session、Agent、Tool、LLM、能力发现与授权、目录指令加载及网关适配。

## Overview and Scope

原生 Runtime 承载 Ellamaka 的会话、Agent、工具调度、权限与模型执行。服务端拥有会话与消息事实；WopalSpace 应用服务和官方 App BFF 在宿主组合，不能被底层 Runtime 反向依赖。CLI 启动入口（`serve`/`web`/TUI）保持原生启动与 `Server.listen` 非阻塞于 DSH 锁、备份或迁移，并仅向 `stderr` 单次提示当版 DSH 升级指南链接（`ELLAMAKA_DSH_TOOLS=0` 时静默）。DSH 容器及配置引擎分别见 [DSH](./DESIGN-dsh.md) 与 [Config Consumption](./DESIGN-config-engine.md)。

## Capability Discovery and Runtime Contracts

- **发现层 vs 过滤层**：`GET /skill`（`Skill.all()`）、`GET /rule`（`Rule.all()`）与 `GET /tool`（`ToolRegistry.capabilityEntries()` + `MCP.capabilityEntries()`）返回未按权限过滤的全量兵器元数据（不含 `execute` 函数），供 CLI `wopal space capability list` 消费；模型推理时的提示词、工具可见性与审批全走运行时过滤层。
- **运行时权限与动态规则**：工具 schema 与 Skill 可用列表按 Agent 权限、持久 Session permission 和模型过滤；发现接口不能用来判断执行授权。`experimental.permission.rules` 只在每次 `ctx.ask()` 前触发，输入为 `{ sessionID, agent, permission, patterns }`，插件可向 `output.rules` 追加临时规则。`SessionTools` 按 `agent.permission → session.permission → plugin runtime rules` 合并并交给现有权限求值，最后匹配的规则生效。临时规则不写入持久 Session permission，不作为项目级批准缓存，也不替代工具原有执行门禁。源码见 [SessionTools](../packages/opencode/src/session/tools.ts)。
- **会话权限与指令加载**：[Instruction Loading](#instruction-loading) 保证模型在编辑修改前看到并保留当前消息流可见的目录 `AGENTS.md`。插件可经 `experimental.chat.messages.transform` 为当次请求尾部补充动态文本或向会话写入 `synthetic` TextPart；但 `experimental.chat.system.transform` 声明的 `systemMetadata` 当前仅在 `prompt.ts`/`agent.ts` 构造，主请求链路（`llm/request.ts`、`wopal-runtime.ts`）尚未透传该字段。
- **SDK 扩展表面与生成契约**：`@wopal/ellamaka-plugin` 的 `PluginInput` 新增 `wopalSpaceRoot`、`serverFetch`、`serverHeaders` 与必选字段 `pluginConfig`，钩子新增 `experimental.chat.system.transform`（`systemMetadata`）、`tool.provider`、`ToolContext.extra` 与 `experimental.permission.rules`（发布与打包流程见 [Distribution](./DESIGN-distribution.md#npm-package-publication)，当前插件兼容层兜底依赖仍按 CLI `InstallationVersionBase` 解析而与插件包 `2.1.1` 版本线分立）。[Public SDK & Contract](./DESIGN-ellamaka-sdk.md) 定义统一 OpenAPI 3.1 (`/doc`) 与双端传输边界。

## Interfaces and Contracts

源码工具通过引擎的 `./wopal/dev-contracts` 和 `./wopal/dev-setup-client` 子路径消费契约文档与进程内 Setup 客户端；正式 Runtime 入口不加载这些开发工具模块。

- **Global Gateway 连接消费**：全局 `wopal.gateway` 保存规范地址与认证配置，API Key 存于 Auth 存储（过滤环境注入，按规范地址校验绑定）。Native（`wopal-gateway.ts` / `ellamaka-llm`）与 DSH（`dsh-llm-wopal-gateway`）共用 `@wopal/wopal-gateway-client` 消费 `/v1/models` 顶层字段（允许 `owned_by` 可选，必需 `id`/`object`/七档 `effort`、`capabilities` 严格三态）：Native 未知容量置 `0`、支持 `capabilities.top_p`/`temperature`、DSH 未知容量保留 `undefined`、未知输入模态按 `["text"]` 保守禁传图片；`POST /provider/wopal/refresh` 手动刷新快照且在刷新失败保留可用旧快照；`variant: "default"` 不发送 `reasoning.effort`；两者均传有效会话 ID 为 `prompt_cache_key` 并保留小写工具名 fallback。共享客户端还可读取 `/v1/models/raw`，保留物理模型 ID 和可选 `protocol`。目录条目 `object` 必须为 `model`，`id` 非空且唯一；固定有序档位为 `none`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`。无效目录返回 `invalid_catalog`，不替换有效快照；Native Responses 请求输出上限取 `request.maxOutputTokens ?? model.max_output_tokens`，模型不存在返回 `model_route_unavailable`（404），显式档位不受支持返回 `unsupported_reasoning_effort`（400）。参数与目录校验见 [catalog.ts](../packages/wopal-gateway-client/src/catalog.ts) 和 [gateway.ts](../packages/ellamaka-llm/src/gateway.ts)。详见 [Gateway Catalog Adaptation](./proposals/implemented/architecture/2026-12-09-gateway-catalog-adaptation.md) 与 [DESIGN-dsh.md](./DESIGN-dsh.md#wopal-gateway-provider)。
- **Server CORS 放行**：[cors.ts](../packages/opencode/src/server/cors.ts) 放行本地回环、打包 Desktop `em://renderer` 及历史 `oc://renderer`（兼容旧版 Desktop 连接新版服务）与显式传入的 `cors` 列表。

## Execution Parameter Inheritance and Compaction Contracts

原生消息接受层由 [execution-params.ts](../packages/opencode/src/session/execution-params.ts)（`SessionExecutionParams`）统一解析普通执行的 Agent、模型与推理档位，并由 [prompt.ts](../packages/opencode/src/session/prompt.ts) 中的按会话引用计数 `acceptLock` 串行化消息接受（含 `revert.cleanup` 与 `AgentSwitched`/`ModelSwitched` 事件）；`Session.setSettings` 不加该锁，接受时直接读取已提交且相容的会话设置快照：

- **缺省继承与显式优先**：`resolveExecutionParams` 按当前会话活动/重试快照或空闲保存选择解析目标 Agent、模型与 `variant`；显式传入参数优先，同模型缺省 `variant` 时保留已保存档位（含显式 `default`/`none`），跨模型切换时仅采用新模型的有效配置而不串档位。`AgentSwitched` / `ModelSwitched` 事件在持久化成功后发布，`onBeforePersist` 在写入新用户消息前执行 `revert.cleanup`；`findLatestOrdinaryUser` 排除仅用于手动摘要的 `auto: false` 压缩 marker，并遵守 `revert.partID` 边界。
- **命令、子任务、Shell 与后台结果**：`command` 区分普通命令与 subtask 参数，外部准备与 `command.execute.before` 在锁外执行；当 `cmd.agent` 与 `input.agent` 均省略时，锁内接受快照再次校验 `primary`/`subagent` 模式是否变化，若已切换则在写入消息前发布 `Session.Event.Error` 并安全失败（不重跑 hook）；未显式指定 `agent` 时 `SubtaskPart.agent` 对齐 `parentResolved.agent.name`；`handleSubtask` 保留同模型档位守卫；`shellImpl` 复用统一解析。原生 [task.ts](../packages/opencode/src/tool/task.ts) 的 `injectBackgroundResult` 省略 `agent`/`model`/`variant`，直接由 Server 按目标会话继承；`noReply: true` 通知不触发新生成。
- **压缩与 `summarize` 契约**：`POST /session/{sessionID}/summarize`（[session.ts](../packages/opencode/src/server/routes/instance/httpapi/groups/session.ts)、[handlers/session.ts](../packages/opencode/src/server/routes/instance/httpapi/handlers/session.ts)）保持路由与返回值，`providerID` 与 `modelID` 改为成对可选；均省略时按目标会话继承，仅传其一或类型非法在写入 marker/清理回滚前返回 `400`。[compaction.ts](../packages/opencode/src/session/compaction.ts) 在请求副本中保留同模型档位或切换至压缩 Agent 有效档位，并在 `replayMsg`/`continueMsg` 中保留 `sandboxMode` 与原快照。

### Named Development Shells

命名开发入口固定的 `WOPAL_HOME` 在 Setup 完成前也有效。使用这组启动参数的本地 Runtime 若没有明确的绝对 Home，则在准备 Runtime 前退出。原生 Shell 工具、会话命令和 PTY 使用宿主指定的 Home 和 DSH Home；Shell 插件或子进程参数中的环境覆盖不能更改这两个路径。支持的 Shell 以不读取用户启动配置的方式启动，`BASH_ENV` 和 `ENV` 不传给子进程。正式 CLI 和未注入固定 Home 标记的开发入口维持原来的 Shell 启动行为。

## PTY Lifecycle

后端 PTY（[pty/index.ts](../packages/opencode/src/pty/index.ts)）使用 `Connected -> Grace -> Disposed` 模型，`DEFAULT_GRACE_MS = 10_000`。新建 PTY 开启 reaper 等待首个订阅者；最后一个 WebSocket 客户端断开后进入 10 秒宽限，期间重新订阅取消计时。显式 DELETE（Panel/Space 关闭）跳过宽限立即清理；Service 释放时以 SIGKILL 清理剩余 PTY。

## Instruction Loading

### Instruction Scope

Agent 在读取或修改项目文件前，必须先获取目标目录适用的规则约束。本模块决定进程全局规范、工作区基线链与更深子目录规范何时注入模型上下文，并以**本次请求实际送入模型且完整可见的消息内容**作为是否已加载的唯一判据。

规则目录装配与优先级规则归主设计的 [External Capability Directories and Ontology Loading](./DESIGN.md#external-capability-directories-and-ontology-loading)，实际读写与执行工具权限归原工具及权限系统；本模块只在对话层于 `SessionTools` 和 `SessionPrompt` 入口协调规则查找、去重注入与修改前拦截。

### Instruction Interfaces and Contracts

- **`SessionTools` 门禁接入**：模型调用原生 `read` 或 DSH 投影 `read` / `str_replace_editor view` 成功读取文件后，自动附加沿目录树上行至会话目录的未加载规则正文；调用 `write`、`edit` 或 `str_replace_editor` 执行修改操作前，必须先核对目标目录的适用规则是否均在本次可见上下文中，缺失则暂停修改。
- **`SessionPrompt` 附件与基线接入**：构建请求 system prompt 时注入全局与基线目录规则，并处理用户在聊天中直接附加本地文件的规则查找与合成展示消息写入。

### Instruction Sources and Loading Lifecycle

| Source | Location | Condition & Priority |
| --- | --- | --- |
| 用户全局规范 | `$WOPAL_HOME/config/AGENTS.md`（或 `OPENCODE_CONFIG_DIR`） | 进程全局优先命中；存在时即止，不回退探测 `~/.claude/CLAUDE.md` |
| 用户全局 Claude | `~/.claude/CLAUDE.md` | 仅在非 WopalSpace 模式且未命中全局 `AGENTS.md` 时参与 |
| 工作区基线链 | 会话目录上行至 worktree 根的 `AGENTS.md` / `CONTEXT.md`（非 Space 模式含 `CLAUDE.md`） | 首个命中文件名族决定整条项目链使用的文件名 |
| 配置追加路径 | `ellamaka.instructions` | 支持相对 glob（从会话目录上行解析）、绝对路径与 `http(s)://` URL |

#### Baseline and Directory Attachment

- **每次请求刷新基线**：每次模型请求构建 system prompt 时重新读取全局规则、`ellamaka.instructions` 与工作区基线链，并渲染为 `Instructions from: <path>`；同时写入一条 `ignored: true` 的合成展示消息（在同一用户轮次未变化时不重复追加，内容变动时原地更新，上下文压缩后下一次正常用户请求重新写入）。
- **按目录读取挂载**：`read` / `str_replace_editor view` 读取文件或聊天附加本地文件后，从目标真实路径所在目录（创建新文件时从最近存在父目录解析）向上至会话目录查找适用规则（跳过与自身同文件、目录列举及读取失败项），以 `<system-reminder>` 附在返回内容之后。
- **同批并行去重**：单轮并行发起的多条工具调用构成同一批次；同一份规则正文只在最先命中的结果中附加一次，同批其余结果记录“已由同批其他结果提供”，保持空 `metadata.loaded` 而不减少模型本轮可见信息。

#### Before File Changes and Compaction Recovery

- **修改前拦截**：模型调用 `write`、`edit` 或 `str_replace_editor` 修改项目文件时，按**发起该批调用时已进入模型输入的历史上下文**检验：只要存在模型尚未见到的适用规则或规则文件存在却不可读，立即中止修改并返回规则正文（或加载失败说明）要求按规则重试；同批内刚由 `read` 产出的规则不豁免同批并行修改调用的事前拦截，被暂停操作不写盘也不触发文件修改事件。
- **压缩后重加载**：压缩摘要、截断后的旧消息或仅留有 `metadata.loaded` 路径标题而不含完整规则正文的历史消息，均不视为“已加载”；压缩移出可见窗口或切换恢复历史会话后，下一次读取自动重新附带规则，下一次修改自动先拦截并提供全文后再放行。子目录规则在会话内不监听磁盘热变更。

### Ownership and DSH Alignment

会话层统一拥有原生工具与 DSH 投影工具的目录规则供给与修改前拦截能力；`ellamaka-tools` 无会话容器通过 `tools-profile` 将 DSH 内置的 `dsh-fs-observation-policy` 设为 `disabled: true`，避免容器依赖不存在的 DSH Session（若用户在 `ellamaka-tools/cordis.patch.yml` 显式设为 `false` 则遵循对应策略）。

## Data and State Model

| State | Location | Owner | Lifecycle & Rules |
| --- | --- | --- | --- |
| `metadata.loaded` 路径记录 | 会话消息 / 工具结果元数据 | Session 层 | 仅记录本条结果附带正文的文件路径用于索引定位，不作为正文仍可见的证明 |
| 合成来源展示 Part | 会话消息（`ignored: true, synthetic: true`） | SessionPrompt | 仅作 UI 来源显示，不发往模型输入；按压缩边界及变更状态去重更新 |

运行时相关包的自动化 `test:ci` 继续执行各自原有用例。统一验证入口为当前运行分配各包 JUnit 路径，具体见 [验证设计](DESIGN-testing-verification.md#nightly-ci-and-local-parity)；路径不改变运行时配置。

## Business Rules and Failure Boundaries

- **可读优先，改前严格阻断**：普通文件读取伴随规则读取失败时照常返回文件内容并记录可诊断错误（不记为已加载）；文件修改遇到未知未见规则或规则文件不可读时必须暂停修改，禁止把读取失败视作无规则放行。
- **符号链接与工作区边界**：所有目录规则查找必须解析真实路径（`AppFileSystem.contains`），指向会话项目目录链之外或高于 worktree 根的符号链接禁止越界挂载或扩权；Shell 命令与外部 MCP 工具的文件操作走各自的授权路径，不经过这里的会话文件工具拦截。错误日志禁止携带文件正文或规则内容。

- 能力发现不能作为执行授权；工具与权限评估按 Agent、Session 与临时规则合并。底层 Runtime 禁止反向依赖 WopalSpace 应用服务与 App BFF。
