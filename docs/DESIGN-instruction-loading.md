# DESIGN — Instruction Loading

> **Status**: Active
> **Updated**: 2026-12-10
> **Parent**: `./DESIGN.md`
> **Parent Architecture**: `../../../docs/products/wopal-space/DESIGN.md`
> **Parent Product**: `../../../docs/products/wopal-space/PRD.md`
> **Scope**: Agent 读取、创建和修改项目文件时，如何获取适用的全局及目录级 `AGENTS.md` 规范并在压缩后恢复可见性。

## Overview and Scope

Agent 在读取或修改项目文件前，必须先获取目标目录适用的规则约束。本模块决定进程全局规范、工作区基线链与更深子目录规范何时注入模型上下文，并以**本次请求实际送入模型且完整可见的消息内容**作为是否已加载的唯一判据。

规则目录装配与优先级规则归主设计的 [External Capability Directories and Ontology Loading](./DESIGN.md#external-capability-directories-and-ontology-loading)，实际读写与执行工具权限归原工具及权限系统；本模块只在对话层于 `SessionTools` 和 `SessionPrompt` 入口协调规则查找、去重注入与修改前拦截。

## Interfaces and Contracts

- **`SessionTools` 门禁接入**：模型调用原生 `read` 或 DSH 投影 `read` / `str_replace_editor view` 成功读取文件后，自动附加沿目录树上行至会话目录的未加载规则正文；调用 `write`、`edit` 或 `str_replace_editor` 执行修改操作前，必须先核对目标目录的适用规则是否均在本次可见上下文中，缺失则暂停修改。
- **`SessionPrompt` 附件与基线接入**：构建请求 system prompt 时注入全局与基线目录规则，并处理用户在聊天中直接附加本地文件的规则查找与合成展示消息写入。

## Instruction Sources and Loading Lifecycle

| Source | Location | Condition & Priority |
| --- | --- | --- |
| 用户全局规范 | `$WOPAL_HOME/config/AGENTS.md`（或 `OPENCODE_CONFIG_DIR`） | 进程全局优先命中；存在时即止，不回退探测 `~/.claude/CLAUDE.md` |
| 用户全局 Claude | `~/.claude/CLAUDE.md` | 仅在非 WopalSpace 模式且未命中全局 `AGENTS.md` 时参与 |
| 工作区基线链 | 会话目录上行至 worktree 根的 `AGENTS.md` / `CONTEXT.md`（非 Space 模式含 `CLAUDE.md`） | 首个命中文件名族决定整条项目链使用的文件名 |
| 配置追加路径 | `ellamaka.instructions` | 支持相对 glob（从会话目录上行解析）、绝对路径与 `http(s)://` URL |

### Baseline and Directory Attachment

- **每次请求刷新基线**：每次模型请求构建 system prompt 时重新读取全局规则、`ellamaka.instructions` 与工作区基线链，并渲染为 `Instructions from: <path>`；同时写入一条 `ignored: true` 的合成展示消息（在同一用户轮次未变化时不重复追加，内容变动时原地更新，上下文压缩后下一次正常用户请求重新写入）。
- **按目录读取挂载**：`read` / `str_replace_editor view` 读取文件或聊天附加本地文件后，从目标真实路径所在目录（创建新文件时从最近存在父目录解析）向上至会话目录查找适用规则（跳过与自身同文件、目录列举及读取失败项），以 `<system-reminder>` 附在返回内容之后。
- **同批并行去重**：单轮并行发起的多条工具调用构成同一批次；同一份规则正文只在最先命中的结果中附加一次，同批其余结果记录“已由同批其他结果提供”，保持空 `metadata.loaded` 而不减少模型本轮可见信息。

### Before File Changes and Compaction Recovery

- **修改前拦截**：模型调用 `write`、`edit` 或 `str_replace_editor` 修改项目文件时，按**发起该批调用时已进入模型输入的历史上下文**检验：只要存在模型尚未见到的适用规则或规则文件存在却不可读，立即中止修改并返回规则正文（或加载失败说明）要求按规则重试；同批内刚由 `read` 产出的规则不豁免同批并行修改调用的事前拦截，被暂停操作不写盘也不触发文件修改事件。
- **压缩后重加载**：压缩摘要、截断后的旧消息或仅留有 `metadata.loaded` 路径标题而不含完整规则正文的历史消息，均不视为“已加载”；压缩移出可见窗口或切换恢复历史会话后，下一次读取自动重新附带规则，下一次修改自动先拦截并提供全文后再放行。子目录规则在会话内不监听磁盘热变更。

## Ownership and DSH Alignment

会话层统一拥有原生工具与 DSH 投影工具的目录规则供给与修改前拦截能力；`ellamaka-tools` 无会话容器通过 `tools-profile` 将 DSH 内置的 `dsh-fs-observation-policy` 设为 `disabled: true`，避免容器依赖不存在的 DSH Session（若用户在 `ellamaka-tools/cordis.patch.yml` 显式设为 `false` 则遵循对应策略）。

## Data and State Model

| State | Location | Owner | Lifecycle & Rules |
| --- | --- | --- | --- |
| `metadata.loaded` 路径记录 | 会话消息 / 工具结果元数据 | Session 层 | 仅记录本条结果附带正文的文件路径用于索引定位，不作为正文仍可见的证明 |
| 合成来源展示 Part | 会话消息（`ignored: true, synthetic: true`） | SessionPrompt | 仅作 UI 来源显示，不发往模型输入；按压缩边界及变更状态去重更新 |

## Business Rules and Failure Boundaries

- **可读优先，改前严格阻断**：普通文件读取伴随规则读取失败时照常返回文件内容并记录可诊断错误（不记为已加载）；文件修改遇到未知未见规则或规则文件不可读时必须暂停修改，禁止把读取失败视作无规则放行。
- **符号链接与工作区边界**：所有目录规则查找必须解析真实路径（`AppFileSystem.contains`），指向会话项目目录链之外或高于 worktree 根的符号链接禁止越界挂载或扩权；错误日志禁止携带文件正文或规则内容。
