# Gateway 新模型目录与双引擎适配

Status: proposed

- **Class**: architecture
- **Created**: 2026-12-09

## Problem

Ellamaka 原生 Runtime 与内置 DSH Provider 共用 Gateway 客户端，但当前解析和请求构造直接依赖模型条目的私有 `wopal` 扩展：容量、输入模态、思考档位及可选请求参数均通过该对象获取。同会话的 prompt_cache_key 也受目录布尔值控制。

Gateway 将以新的公开模型目录替换私有格式，并统一接受缓存键请求参数。旧客户端无法正确消费新目录，需要同步改造共享客户端及双引擎 Provider。产品尚未发布，只有单用户使用，因此直接配套切换，不保留旧目录解析或双格式兼容。

本提案部分替代[Wopal Gateway 客户端与双引擎统一接入](../../implemented/architecture/2026-11-27-gateway-responses-client.md)的目录结构、字段演进和缓存键发送约定；连接、模型发现及执行架构不变。

## Design Basis

- [Ellamaka DESIGN](../../../DESIGN.md#provider-credential-storage)、[Config Consumption](../../../DESIGN-config-engine.md)：保留共享连接、唯一凭据存储、Provider 服务、模型目录快照、显式刷新与现有配置生效规则。
- [双引擎统一接入决策](../../implemented/architecture/2026-11-27-gateway-responses-client.md)：保留共享 OpenAI SDK、原生 Responses 事件、引擎独立生命周期、默认档位、历史和工具投影、授权、取消、错误、认证、连接与回放范围。
- [Gateway 客户端模型元数据协议标准化与兼容性完善](../../../../../../projects/wopal-gateway/docs/proposals/proposed/architecture/2026-12-09-client-model-metadata.md)：唯一的新公共目录和请求契约，配套实施；客户端不另定义上游字段语义，不承担 Gateway 的物理协议转换。
- [DSH Web](../../../DESIGN-dsh-web.md)、[DSH 基础设计](../../../DESIGN-dsh-base.md)、[工具容器](../../../DESIGN-ellamaka-tools.md)：保持 DSH 闭包、Provider 接口、profile 装配及附件权限，不修改官方核心代码。
- [Prompt 缓存稳定性提案](./2026-11-25-prompt-cache-stability.md)：本提案只取消目录缓存键门禁，不改造历史稳定性、工具增量激活及缓存算法。
- [质量门禁](../../../DESIGN-quality-gates.md)：依照现有测试隔离及产品入口验证约束。

## Proposal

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

两个 Provider 发起 Gateway Responses Create 时，有有效非空会话 ID 就将原值作为 `prompt_cache_key`，不再检查模型元数据；无有效会话 ID 时省略。原生 Runtime 继续使用 sessionID，DSH Provider 继续使用 options.sessionId。一次性无会话调用不生成额外会话 ID 或缓存键。请求继续使用现有 store:false 与完整历史回放；工具排序、指令顺序、回放校验和稳定会话 ID 来源不变。

Gateway 根据其统一公共契约处理粘性路由及上游参数，客户端不关心物理模型是否接受缓存键。缓存键不能保证命中率，不新增客户端缓存、缓存保留时间、缓存统计或特殊上游请求头。无须改造 DSH 原生官方 Provider 或 pi-ai，内置 Wopal Provider 继续用共享 Responses 客户端执行。

### 4. Paired Delivery

与 Gateway 新目录提案并行实施，共享客户端和两个 Provider 的改造作为一个 Ellamaka 交付单元。使用 Gateway 唯一确定的新版目录样本和 Mock Gateway 验证真实入口及请求，再在隔离环境与新版 Gateway 联调；两者经用户验收且 Gateway 完成旧容量来源核对后配套切换。旧客户端与新版 Gateway、或反向组合不是受支持组合，不另写迁移层。若配套版本验证失败，继续使用最近有效的完整配套版本，不修改现有会话、凭据及连接配置。保留既有产品发布、隔离和质量门禁。DSH 版本升级、Prompt 缓存稳定性提案各自维持独立范围，重叠改动按交付协调，不以本提案授权升级核心依赖。

同步 Gateway 目录样本消费、Provider 测试及交付后的现状 DESIGN。不修改 OpenCode 上游核心、DSH 核心、两个 Harness 的压缩阈值或输出预算算法、模型发现刷新机制、UI 工作流、凭据生命周期、历史及工具缓存机制；不为暂未消费的元数据增加运行时功能。不引入新的依赖或共享协议生成服务。

## Acceptance criteria

1. 共享客户端通过直接 HTTP Mock Gateway 和同一新版协议样本验证普通/raw 模型目录：接受有效新格式、保留可选字段缺失及 false/空数组、忽略未知扩展、拒绝重复 ID、非法字段及仅含旧 wopal 的条目；不依赖 output_modalities。刷新失败沿用原有错误和快照规则，不产生第二份目录状态。
2. Ellamaka Runtime 和 DSH Provider 通过各自真实 Provider 入口获得相同模型、容量、七档选择及按实际能力收窄的原生输入模态；无容量时保持未知，模型新增/删除、失效档位恢复和 Default 行为保持原有约定。使用未知、明确空数组、text/image、file/audio/video/pdf 和未来模态的目录样本，验证共享信息完整、仅允许实际支持的图片附件入口、真实请求发送图片且未支持模态不被宣称可用，不新增附件协议。验证已保存的会话、Provider 选择、连接与凭据不需要迁移。
3. 通过 Mock Gateway 捕获两个 Provider 的实际 Responses 请求：有会话 ID 时，无论任何模型目录可选能力，均发送稳定 prompt_cache_key；不同会话的键保持区分，无会话 ID 时省略。使用相同输入验证原有温度、top_p 门禁及显式输出预算优先级，未添加新的 Compact 或厂商私有参数。
4. 保留旧有 SSE/工具/用量/错误/取消/回放边界及模型元数据缺失处理的回归。验证共享客户端、原生 Runtime、DSH Provider 以及产品 Host 装配链路；覆盖 Workbench、TUI、DSH Web 的实际模型选择与请求路径，不仅验证类型检查。
5. 两个项目使用同一新版契约和样本完成联合验证，相关文档与测试删除旧公共目录格式依赖；既有内部 wopal Provider 标识和回放元数据不受影响，两个 Harness 核心上下文算法未发生改动。项目质量门禁通过；真实模型调用由用户在隔离环境验收。

## Review

- **Verdict**: PASS
- Scope: Business Proposal，当前工作树（Ellamaka `a386720abe`、Gateway `eb1fdb6`、DSH 参考 `da0d984253`），针对上一轮全部问题及修订的直接影响联合复审。0 Blocker / 0 Warning。

上一轮问题全部关闭：

- W-01：§2、验收 2 明确共享层完整保留目录输入模态，原生及 DSH 只投影实际可发送的 text/image，未知采用保守文本默认、明确空数组不回退，非图片模态不激活直接附件入口。`packages/opencode/src/provider/wopal-gateway.ts:7-34` 与 `packages/opencode/src/session/llm/wopal-history.ts:25-31,62-72` 证明原生映射需收窄；`packages/dsh-llm-wopal-gateway/src/index.ts:27-43` 与产品锁定的 DSH `dsh-v0.2.2-rc.3` 标签 `packages/llm/llm/src/index.ts:1011,1120-1124` 证明可通过 Provider 投影实现（未知时应显式投影 text-only，不能依赖 undefined 自动禁止图片；空数组原样保留）。已有真实入口、未知/空及图片请求验收能够检出错误映射，无需修改 Harness 核心或新增附件协议。
- W-02：§1/2/4、验收 1/2/5 明确覆盖共享解析、原生模型注册、原生请求构造、DSH 信息与请求适配及调用方/样本；对应 `packages/wopal-gateway-client/src/catalog.ts`、`packages/opencode/src/provider/wopal-gateway.ts`、`packages/ellamaka-llm/src/gateway.ts`、`packages/dsh-llm-wopal-gateway/src/index.ts`。删除 output_modalities，统一 Gateway 样本，保留未知事实与旧格式拒绝、刷新失败及既有内部 wopal 身份和回放，明确不支持失配版本，配套失败保留完整有效版本。未引入新依赖或协议层。

联合结论：PASS。公共目录字段及缺失/空值语义、固定七档、缓存键发送、既有预算和上下文算法、一次性配套切换及 Gateway 历史容量核对前置条件均与 Gateway 修订稿一致；DSH 锁定版本、升级与 Prompt 缓存稳定性仍属独立范围。可按统一新版样本并行实施。此次为静态设计和源码复审，不代表未来实现、真实模型调用或联合运行时验收已经通过；未实施代码、变更配置或部署。

## References

- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)，空间参考仓库 dsh-v0.2.3-alpha.4：核对 Responses 通用发现及原生模型能力接口；不将参考版本视为已集成版本。
- [OpenAI Responses Create](https://developers.openai.com/api/reference/resources/responses/methods/create)：请求字段及缓存键语义。
