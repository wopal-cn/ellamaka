# Gateway 新模型目录与双引擎适配

Status: implemented

- **Class**: architecture
- **Created**: 2026-12-09
- **Approved**: 2026-12-09 — Sam
- **Authorized scope**: 本仓库侧一次性配套切换：改造共享 `@wopal/wopal-gateway-client` 目录解析为 Gateway 新版公开顶层字段（`context_window`、`max_output_tokens`、`input_modalities`、`effort.supported_levels`、可选 `capabilities`），删除旧 `wopal` 模型扩展解析与双格式兼容；改造原生 Runtime 与 DSH Provider 的模型信息投影、Responses 请求构造及调用方与样本；有有效会话 ID 时统一发送 `prompt_cache_key` 而不再受目录门禁控制；同步相关测试与交付后的现状 DESIGN。交付与 Gateway 新版目录提案配套、使用同一新版目录样本联合验证后切换。不修改 OpenCode 上游核心、DSH 核心、两个 Harness 的上下文/压缩/输出预算算法、模型发现刷新机制、UI 工作流、凭据生命周期与历史及工具缓存机制，不新增目录来源、持久化格式或协议层，不引入新依赖，不新增输出模态能力。
- **Delivery**: direct

## Problem

Ellamaka 原生 Runtime 与内置 DSH Provider 共用 Gateway 客户端，但当前解析和请求构造直接依赖模型条目的私有 `wopal` 扩展：容量、输入模态、思考档位及可选请求参数均通过该对象获取。同会话的 prompt_cache_key 也受目录布尔值控制。

Gateway 将以新的公开模型目录替换私有格式，并统一接受缓存键请求参数。旧客户端无法正确消费新目录，需要同步改造共享客户端及双引擎 Provider。产品尚未发布，只有单用户使用，因此直接配套切换，不保留旧目录解析或双格式兼容。

本决策部分替代[Wopal Gateway 客户端与双引擎统一接入](./2026-11-27-gateway-responses-client.md)的目录结构、字段演进和缓存键发送约定；连接、模型发现及执行架构保持不变。

## Design Basis

- [Native Runtime](../../../DESIGN-runtime.md#interfaces-and-contracts) 与 [Gateway 凭据存储](../../../DESIGN-config-engine.md#bootstrap-shellenv-and-global-gateway)、[Config Consumption](../../../DESIGN-config-engine.md)：保留共享连接、唯一凭据存储、Provider 服务、模型目录快照、显式刷新与现有配置生效规则。
- [双引擎统一接入决策](./2026-11-27-gateway-responses-client.md)：保留共享 OpenAI SDK、原生 Responses 事件、引擎独立生命周期、默认档位、历史和工具投影、授权、取消、错误、认证、连接与回放范围。
- [Gateway 客户端模型元数据协议标准化与兼容性完善](../../../../../../projects/wopal-gateway/docs/proposals/implemented/architecture/2026-12-09-client-model-metadata.md)：唯一的新公共目录和请求契约；客户端不另定义上游字段语义，不承担 Gateway 的物理协议转换。
- [DSH Web](../../../DESIGN-dsh.md#web-profile)、[DSH 基础设计](../../../DESIGN-dsh.md#dependency-closure-and-runtime-ownership)、[工具容器](../../../DESIGN-dsh.md#tool-container)：保持 DSH 闭包、Provider 接口、profile 装配及附件权限，不修改官方核心代码。
- [Prompt 缓存稳定性提案](../../proposed/architecture/2026-11-25-prompt-cache-stability.md)：本决策只取消目录缓存键门禁，不改造历史稳定性、工具增量激活及缓存算法。
- [质量门禁](../../../DESIGN-testing-verification.md)：依照现有测试隔离及产品入口验证约束。

## Decision

### 1. Shared Gateway Client

共享 `@wopal/wopal-gateway-client` 负责读取并校验 Gateway 新版 `GET /v1/models` 和 `GET /v1/models/raw`。两引擎消费同一解析结果。按照 Gateway 提案定义的顶层 `context_window`、`max_output_tokens`、`input_modalities`、`effort.supported_levels` 与可选 `capabilities` 解析；不再读取旧 `wopal` 模型扩展，不做双解析、旧字段回填、版本协商或客户端侧目录库补全。不新增输出模态字段，文本输出沿用引擎现有能力。

严格校验已知字段结构、列表唯一 ID、固定有序七档以及可选字段取值；未知的扩展字段仍可忽略。缺少可选事实表示未知，明确 false 与空数组不能当作未知或 true。新契约必需的 effort 缺失、旧格式仅有 wopal、已知字段类型无效等不符合新契约的响应，沿用现有 invalid_catalog 错误、最近有效快照和刷新失败语义，不将不兼容目录解释为容量未知的正常新目录。有效空列表保持既有空目录语义。模型名称使用 id；raw 仅作为诊断/管理目录，不混入常规可选模型。

连接、认证、超时、取消、SDK 重试、脱敏错误、候选连接测试、显式刷新和目录作用域保持原有契约；不新增模型目录来源、持久化格式或协议层。旧目录格式的移除仅指 API 模型元数据，不删除 Provider ID wopal、配置项或 replay metadata 的内部 wopal 命名。

### 2. Two Provider Adapters

原生 Runtime 与 DSH Provider 保留各自的引擎原生模型信息和 Responses 请求适配。改造范围覆盖共享目录解析、原生 Runtime 模型注册/能力投影、原生 Responses 请求构造、DSH Provider 模型信息及请求构造，以及上述职责的调用方和样本；不是只改请求构造。按新版目录更新字段来源，不修改两个 Harness 的上下文管理算法或默认预算策略。

| 目录信息 | Ellamaka 原生 Runtime | DSH Provider |
| --- | --- | --- |
| id | 既有模型 ID、显示名称 | 既有模型 ID、显示名称 |
| context_window | Model.limit.context | LlmResolvedModelInfo.context.contextWindow |
| max_output_tokens | Model.limit.output | 现有 defaultMaxTokens 映射 |
| input_modalities | 仅投影实际可发送的 text/image | 仅投影实际可发送的 text/image |
| effort.supported_levels | 现有 variants 与选择校验 | 原生 reasoning.efforts 与请求校验 |
| capabilities.temperature | 明确 true 才发送用户设定值 | 明确 true 才发送用户设定值 |
| capabilities.top_p | 明确 true 才发送用户设定值 | 现有 DSH 请求接口不消费，保持不发送 |
| capabilities.compact | 保留解析，不开启新的 Compact 路径 | 同左 |

容量缺失继续保持引擎现有未知值表达，不从目录库或模型名补齐。共享模型对象完整保留 Gateway 公布的输入模态；两个引擎只暴露自身真实可发送的 text/image。明确支持 image 时才投影图片附件能力；file、audio、video、pdf 及其他未知模态均不激活直接附件发送入口。现有文本内容处理不受影响。目录缺失 input_modalities 时保留共享层的未知状态，引擎按既有保守文本默认处理、不声明图片；明确空数组时不得回退为文本或图片支持。原生引擎的 audio/video/pdf 能力保持 false，attachment 仅随 image 启用；DSH 使用其原生 text/image 数组表达，明确空数组不改为 undefined。既有历史附件投影不扩展，不新增输出能力。

公开 `max_output_tokens` 是模型能力而非部署预算；此次只更换数据来源，保留已有 Provider 默认输出预算映射、显式 maxTokens/maxOutputTokens 的优先顺序与现有上下文压缩行为，不另发布默认预算或引入新预算算法。

固定七档依然由 Gateway 映射，客户端不猜测原生厂商支持程度。已有 Default 省略 reasoning.effort，保持 TUI、Workbench、DSH Web 的档位切换及失效选择恢复规则。禁止新增厂商私有 thinking 字段、上游协议选择或 developer 支持检测。DSH 的原有 systemPromptUpdate、工具列表、历史角色与附件投影机制不变，不按 DeepSeek 官方 Messages 的专有能力推断 Responses 能力；开发基于实际产品锁定的 DSH 版本，不把参考仓库升级合并进本提案。

### 3. Prompt Cache Key

两个 Provider 发起 Gateway Responses Create 时，有有效非空会话 ID 即原值发送 `prompt_cache_key`，不再检查模型元数据；无有效会话 ID 时省略。原生 Runtime 继续使用 `sessionID`，DSH Provider 继续使用 `options.sessionId`。一次性无会话调用不生成额外会话 ID 或缓存键。请求继续使用现有 `store:false` 与完整历史回放；工具排序、指令顺序、回放校验和稳定会话 ID 来源不变。

Gateway 根据其统一公共契约处理粘性路由及上游参数，客户端不关心物理模型是否接受缓存键。缓存键不承诺命中率，不新增客户端缓存、缓存保留时间、缓存统计或特殊上游请求头。DSH 原生官方 Provider 或 pi-ai 保持不变，内置 `wopal` Provider 继续用共享 Responses 客户端执行。

### 4. Paired Delivery

与 [Gateway 客户端模型元数据协议标准化与兼容性完善](../../../../../../projects/wopal-gateway/docs/proposals/implemented/architecture/2026-12-09-client-model-metadata.md)采用同一新版契约和样本完成配套一次性切换。旧客户端与新版 Gateway、或反向组合不在支持范围内，不保留旧目录兼容层。现有会话、凭据及连接配置保持兼容，不修改 OpenCode 上游核心、DSH 核心、两个 Harness 的压缩阈值或输出预算算法、模型发现刷新机制、UI 工作流、凭据生命周期、历史及工具缓存机制；不引入新依赖或共享协议生成服务。本决策已与[Wopal Gateway 客户端与双引擎统一接入](./2026-11-27-gateway-responses-client.md)完成双向部分替代标注。

## Design Decisions

- **一次性配套切换顶层目录**：单用户未发布产品允许客户端与 Gateway 同步切换至顶层目录结构并统一发送 `prompt_cache_key`，避免双格式兼容层长期滞留。
- **在 DSH 消费边界保守投影缺失模态**：锁定 `@deepseek-ai/dsh-llm` 将 `inputModalities === undefined` 视为不限制图片，因此共享客户端保留原始未知状态，由 DSH Provider 在缺失 `input_modalities` 时投影为 `["text"]` 守住保守文本默认。
- **双向部分替代**：本决策替代[Wopal Gateway 客户端与双引擎统一接入](./2026-11-27-gateway-responses-client.md)的 `wopal` 扩展目录解析、向后兼容字段演进及客户端缓存键能力门禁；统一连接配置、官方 SDK、双引擎适配结构、七档与 Default 规则及回放约束继续有效。

## Consequences

- **无双格式兼容的配套切换约束**：旧版 Ellamaka 与新版 Gateway、或新版 Ellamaka 与旧版 Gateway 不兼容；生产切换须两端配套并配合 Gateway 端历史容量核对，不提供运行时格式回退。
- **DSH 受限于上游包接口与默认模态判断**：锁定 `@deepseek-ai/dsh-llm` 仍不消费 `top_p` 且缺少选择器打开自动刷新回调，DSH 继续省略 `top_p` 并保留 `/refresh-models`；未来升级 DSH 核心时须复核其对 `inputModalities === undefined` 的处理逻辑。
- **本地样本副本仍需跨仓手工同步**：Ellamaka 单仓保存一份上游协议样本副本用于离线测试；后续 Gateway 扩充公共目录或 Responses 能力时仍须同步更新本仓样本。

## References

- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)，空间参考仓库 dsh-v0.2.3-alpha.4：核对 Responses 通用发现及原生模型能力接口；不将参考版本视为已集成版本。
- [OpenAI Responses Create](https://developers.openai.com/api/reference/resources/responses/methods/create)：请求字段及缓存键语义。
