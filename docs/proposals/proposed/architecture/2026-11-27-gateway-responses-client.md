# Wopal Gateway 客户端与双引擎统一接入

Status: approved

- **Class**: architecture
- **Created**: 2026-11-27
- **Approved**: 2026-12-02 — Sam
- **Authorized scope**: 在 Ellamaka 内交付本提案的 Workbench、TUI、DSH Web 及 CLI／Desktop 产品闭包，使用 Mock Gateway 和协议样本开发验证，真实 Gateway 联调在上游交付后完成，Wopal Gateway 项目及其上游能力实现不在交付范围内。
- **Delivery**: direct

## Problem

Ellamaka 原生 Runtime 与 DSH Web 是两个独立的 Agent 引擎，但都需要通过 Wopal Gateway 使用模型。当前两边各自配置连接、模型清单、上下文窗口、输入模态和推理档位，Gateway 增删模型后仍需人工同步，配置容易漂移。

原生 Runtime 默认通过 AI SDK `streamText()` 与 `@ai-sdk/openai` 3.0.53 调用模型。该协议实现缺少部分 Responses 新字段及 Item 类型，并按 OpenAI 模型名前缀判断推理能力，可能静默丢弃非 OpenAI 命名模型的 `reasoning.effort`。DSH 的 pi-ai 路径虽已支持更多 Responses 特性，但两条路径仍各自承担协议适配工作。

Ellamaka 另有实验性 `@wopal/llm` 执行路径，默认不启用。它包含多厂商协议、传输、认证与工具执行等约 8700 行 TypeScript 源码，和 Gateway 的职责大量重叠；其 `LLMEvent`、Usage 等类型又被当前正式执行路径使用，不能直接整包删除。继续扩展该包或为 Gateway 新增 AI SDK Adapter 都会增加未来精简的成本。

目标是只配置一次 Gateway URL 和 API Key（按 Gateway 访问策略需要），两个引擎自动发现模型及能力，运行期间无需重启即可发现并选用新增模型；同时让新的原生 LLM 路径独立于旧 Provider、AI SDK 和旧实验性执行机制。

## Design Basis

- [Ellamaka DESIGN](../../../DESIGN.md#provider-credential-storage)：沿用唯一 Home、现有凭据存储、Runtime Provider 服务与 API 投影的职责；变更内置 `wopal` 的模型来源和执行路径，不改变会话、工具、权限的归属。双引擎生命周期仍独立。
- [Config Consumption](../../../DESIGN-config-engine.md)：沿用 canonical settings 与受控全局写入；本提案扩展其写面，不允许空间配置覆盖 Gateway 连接。Runtime 不得向上依赖 private WopalSpace service，由宿主装配连接能力。
- [DSH Web](../../../DESIGN-dsh-web.md)、[DSH 基础设计](../../../DESIGN-dsh-base.md)、[工具容器](../../../DESIGN-ellamaka-tools.md)：遵守唯一 DSH 闭包、插件装配、profile 生命周期及凭据边界；不把 LLM 调用放进 session-free Tools profile。
- [Gateway 客户端模型目录提案](../../../../../wopal-gateway/docs/proposals/proposed/feature/2026-11-27-client-model-catalog.md) 是模型元数据、标准推理档位及协议样本的上游契约，尚未交付。本提案依赖其实现，不在客户端自行补全上游能力。
- [Prompt 缓存稳定性提案](./2026-11-25-prompt-cache-stability.md) 的前缀稳定目标与 Responses 请求组装须兼容；不在本提案中实现独立的 prompt 缓存改造。
- [Gateway DSH Provider 插件提案](../../../../../wopal-gateway/docs/proposals/proposed/architecture/2026-11-11-dsh-provider-plugin.md) 的 DSH 插件接入职责由本提案承接，模型目录字段归 Gateway 模型目录提案；Devin Proxy 不受影响。

## Proposal

### 1. 模块职责与依赖

所有上游渠道、路由、协议转换、可执行模型能力和厂商参数映射由 Wopal Gateway 负责。客户端只使用 OpenAI Responses API，不在 Gateway 路径中引入 AI SDK 或 pi-ai 多 Provider 抽象。

```text
Ellamaka 原生 Runtime                 DSH Web Runtime
        │                                   │
@wopal/ellamaka-llm              @wopal/dsh-llm-wopal-gateway
        └───────────────┬───────────────────┘
                        ▼
            @wopal/wopal-gateway-client
                        │
                  官方 openai SDK
                        │
                   Wopal Gateway
```

三个新包位于 Ellamaka monorepo，均为私有 workspace package，随产品交付，不新建仓库、不独立发布 npm 包：

| 目录 | 包名 | 职责 |
| --- | --- | --- |
| `packages/wopal-gateway-client/` | `@wopal/wopal-gateway-client` | 连接、目录获取与按需刷新、Responses 原生请求和事件 |
| `packages/ellamaka-llm/` | `@wopal/ellamaka-llm` | 原生引擎所需的 LLM 数据类型、Gateway 执行及事件适配 |
| `packages/dsh-llm-wopal-gateway/` | `@wopal/dsh-llm-wopal-gateway` | DSH LlmAdapter 与模型目录、更新通知适配 |

共享客户端使用 TypeScript、官方 SDK 和标准 Promise、AsyncIterable、AbortSignal，保持框架无关，不依赖 Effect、Cordis 或引擎，不自行读写磁盘。原生 LLM 包采用项目现有 Effect / Stream / Schema 体系，独立于 opencode、旧 `@wopal/llm`、AI SDK 和 DSH；DSH 适配使用官方插件契约和标准异步接口，不依赖 Effect、AI SDK、pi-ai 或原生 LLM 包，对 `@deepseek-ai/*` 仅类型导入，运行时所需对象由 Bridge 从唯一闭包装配。两个引擎的会话、Agent Loop、工具执行、权限、持久化和 telemetry 仍由各自引擎拥有。原生 Runtime 保留 Provider 注册、会话及工具衔接所需的最小调用入口，DSH 装配仍归 ellamaka-cordis。合理的辅助依赖遵守项目工程规范，不另设绝对依赖白名单。

### 2. 一份连接配置

内置 Provider ID 在两个引擎中均为 `wopal`，表示 Wopal Gateway 的聚合模型入口；不得与物理渠道 `wopal-ai`（Chat Completions 兼容渠道）或旧手写 Provider `wopal-gateway` 混用。

用户只在 Ellamaka Workbench 的 Provider 管理界面管理 Gateway 连接，填写 URL 和可选 API Key，支持测试、保存和清除连接。Workbench、TUI 与 DSH Web 共用这一配置，不录入模型清单、模型能力、推理档位或渠道私有参数。TUI 和 DSH 不另建连接配置表单或配置存储。

连接表单和 Provider 图标适配由 `ellamaka-app` 拥有，复用现有控件，不修改只读 `packages/ui`；首期不改造 Onboarding。Gateway 连接管理由现有授权的应用管理面提供整体读取、候选测试、保存、清除操作。模型按需刷新在 Runtime 现有 Public Provider API 面新增一个 `wopal` 专用操作，Workbench 和 TUI 共用该能力，不另建公开 SDK 连接管理域。通用 `PUT /auth/:providerID`、`DELETE /auth/:providerID` 对归一化后为 `wopal` 的身份明确拒绝并保持配置与凭据不变；通用 `config-v2` 写面不开放 `wopal.gateway` 的拆分写入。连接凭据的更新和清除只能经上述联合校验的受控管理操作，其他 Provider 的既有认证操作不变。

```jsonc
{
  "wopal": {
    "gateway": {
      "baseURL": "http://127.0.0.1:11435/v1",
      "auth": "api-key"
    }
  }
}
```

`wopal.gateway` 仅从全局 `$WOPAL_HOME/config/settings.jsonc` 读取，不参与 Space、Agent 或其他配置覆盖。配置对象存在时，`baseURL` 为明确的 API 基础地址，`auth` 为 `"none" | "api-key"`；缺少整个配置对象即未启用，无单独 `enabled` 字段。远程地址使用 HTTPS，本机回环允许 HTTP。由现有产品设置模块负责受控写入，保留 JSONC 注释与其他字段。

API Key 由现有 Auth.Service 保管，复用 `$WOPAL_HOME/ellamaka/data/auth.json` 的 `Api` 结构：

```json
{
  "wopal": {
    "type": "api",
    "key": "<API_KEY>",
    "metadata": { "baseURL": "http://127.0.0.1:11435/v1" }
  }
}
```

- `auth: "api-key"` 时，仅使用地址与当前连接一致的 `wopal` 凭据；缺失或不匹配时明确拒绝调用。`auth: "none"` 时不发送任何 API Key。地址比较使用一致的规范化方式。Key 不进入普通配置、日志、客户端可读响应、DSH profile 或子进程启动参数和环境。`wopal` 不受 `OPENCODE_AUTH_CONTENT` 等隐式环境覆盖，不扫描环境变量自动启用。
- 宿主复用现有全局设置只读能力与凭据服务，在各进程装配连接读取能力，供原生 Runtime、TUI、`ellamaka run` 及 DSH Web 使用；Runtime 不向上依赖 private WopalSpace service，DSH 插件不自行读写配置或凭据文件。连接写入复用现有管理授权与受控 writer，仅补充必要的 Gateway 专用操作，不另建配置系统。
- 测试连接只验证候选地址与明确选择的凭据并读取目录，零持久化；复用已保存 key 仅限同一地址。保存按 URL 与认证方式、凭据的完整组合校验；地址改变须明确提供新地址对应凭据或选择无凭据，不自动复用旧 key。成功后后续模型发现与请求无需重启即可使用新连接；在途请求保持开始时的连接。保存失败保留原有效连接或明确报告未完成状态，读取到不完整组合时拒绝使用，不将部分写入作为有效连接。清除连接移除配置与关联凭据，切换到无凭据时清除旧 key。
- URL、凭据或启用状态变化时清除旧连接的目录和相关缓存，拒绝旧请求晚到的结果；不同 Home、连接和凭据作用域的数据不得混用。凭据清除后不得继续使用旧 key。

### 3. 模型目录与按需动态发现

Gateway 是 `wopal` 的唯一模型事实源。客户端使用 `GET /v1/models` 的 `wopal` 扩展获取当前聚合模型 ID、名称、上下文窗口、最大输出长度、输入模态、可执行能力及支持的标准推理档位和默认档位。缺失信息表示未知，按上游契约采用保守限制，不将未知能力标为支持。不得根据模型名称、Models.dev、环境变量或本地手写清单补出模型与档位；用户仍可选择模型及其已公布的档位。

共享客户端同时具备读取 `GET /v1/models/raw` 的能力，使用 Gateway 提供的物理模型标识和元数据，不自行拼接路由 ID。首期两个引擎的模型选择器只使用聚合目录；物理模型选择 UI 和实际物理路由调用不属于首期范围。目录端点选择不得要求另配 URL 或 API Key。

同一进程内、同一连接作用域共享目录快照及刷新状态，包括多个 directory instance；CLI 的 DSH Web child 等独立进程各自装配 Gateway Client、读取同一全局配置与凭据并持有自己的目录缓存。每次按需刷新及新模型请求开始前通过宿主能力重新获取当前连接，检测连接变化后使旧快照失效；新连接按需发现，无须重启。不同进程不要求目录同时更新，也不建设 IPC、回环同步服务、专用 token 或跨进程推送。目录使用完整快照替换；同一进程的并发刷新合并为一次请求，旧连接代次的结果不得覆盖当前快照。模型列表、元数据、连接状态、刷新时间仅为运行时信息，不持久化目录。

Public Provider API 新增 `POST /provider/wopal/refresh`，沿用 Provider 面现有授权、实例及工作区路由约束。该操作仅刷新当前已保存连接的目录，不接收候选地址或凭据，不写配置；返回刷新结果及目录可用状态（成功、过期、失败或未配置）和安全诊断，模型数据仍由既有 Provider 查询投影。TUI 通过 Public SDK 调用，Workbench 复用同一 Public 操作（应用管理面如需刷新也复用该能力）；DSH Host 命令直接调用其所在进程的共享客户端刷新，不经过新增跨进程通道。刷新操作遵循下述缓存及通知规则。

| 触发条件 | 行为 |
| --- | --- |
| 首次连接或首次发现新连接 | 获取目录，发布结果 |
| 打开 Workbench / TUI 模型选择器或 Workbench Provider/连接管理界面 | 发起按需刷新；已有目录可先显示，刷新结束替换 |
| 打开 DSH Web 模型选择器 | 复用原生缓存，不要求自动刷新（锁定版本无公开打开回调） |
| 用户主动刷新 | Workbench、TUI 提供刷新操作；DSH Web 使用 `/refresh-models` 命令 |
| 正常对话及界面持续打开不操作 | 不启动后台定时轮询，不保证实时推送 |

同一进程的消费者复用目录变化通知，只在目录或可用状态实际变化时发布；独立进程在自身刷新或新请求时读取当前连接，不承诺同步更新。刷新失败保留当前连接最后一次成功的目录并明确标记过期/连接异常，允许用户使用未被明确判定失效的模型和档位继续尝试推理；首次失败无可用模型并显示原因；恢复后按需刷新自动替换。认证失败不得继续使用已知失效的凭据。成功返回空目录表示无可用模型，清空可选项，已配置的 `wopal` Provider 保持可见。

模型新增、删除或元数据变化在一次成功刷新后反映到选择器、模型解析及后续请求中。已选中的模型或档位被移除时，保留历史会话及选择标识，明确提示重新选择，禁止静默切换或发送已知不支持的档位；正在执行的请求继续按其开始时的快照运行。请求时发现模型或档位已失效，报告 Gateway 错误并触发目录重新读取，不自动替换模型或重放已执行的工具。

推理档位按 Gateway 公布的可选集合映射。聚合模型成员没有共同档位、或未公布可选档位时，仍可调用模型；缺省请求不发送 `reasoning.effort`，由 Gateway 决定默认策略。没有可选档位不等同于模型没有推理能力。

| 界面 | 有可选档位 | 无可选档位 |
| --- | --- | --- |
| Workbench | 复用 `variants` 与现有档位控件，提供 Default 和公布的档位 | 正常会话隐藏档位控件，使用默认策略 |
| TUI | 复用 DialogModel、DialogVariant 与现有切换命令，提供 Default 和公布的档位 | 正常会话仅使用默认策略，不提供虚构档位 |
| DSH Web | 复用原生 `reasoning.efforts`，映射已公布的 `defaultEffort`，没有公布默认值时沿用 Provider Default | 不投影 `reasoning` 对象，不输出空 `efforts`；原生界面不提供档位选择 |

Workbench/TUI 的 Default 不显式发送档位；DSH 已由原生机制选择或补入有效的 `defaultEffort` 时按其实际选择发送。三个界面均须允许用户明确恢复失效选择（含目录只剩当前一个模型且所有可选档位下架），无须修改历史记录。Workbench/TUI 修正现有静默回退并提供重新选择或恢复 Default 的入口；DSH 使用公开 Host 命令 `/refresh-models --reset-effort`，先成功刷新目录，再对当前会话仍可用的 `wopal` 模型显式恢复省略档位的完整选择，复用原生 SessionController 的模型校验与持久选择接口，遵守会话写授权与忙碌状态约束；失败提示原因而不改变选择。普通刷新不自动清除档位。DSH 0.2.2-rc.3 的 `Agent.model.current()`、`SessionController.selectModel()` 与 `Agent.model.select()` 已提供所需语义，仍须实际验证命令和 UI 投影闭环。无需切换其他模型或修改官方前端。

### 4. 共享 Responses 客户端

直接使用官方 `openai` SDK 的 Responses 类型、请求发送及 SSE 流式解析。共享客户端提供原生 Responses 请求/响应/事件，保留 Item ID、output index、call ID、终止信息及 usage，不再定义第三套通用消息或事件协议。不手写 HTTP/SSE 客户端，不承担 Agent 工具执行、会话持久化、上下文压缩或厂商适配。

目录扩展按 Gateway 契约校验；连接的认证、超时、取消和错误处理统一实现。调用者提供标准 Responses 字段和经契约许可的扩展字段，客户端不得因不认识而静默删除；未知响应事件和 Item 保留在原生事件/响应边界。引擎只执行已经支持的语义，未知能力不承诺跨会话无损回放，也不将未知事件误判为成功完成。

SDK 构造显式提供 `baseURL`、认证参数和 `maxRetries: 0`，禁用环境默认组织、项目、webhook 与日志配置；无凭据模式不得发送 Authorization（包括 SDK 占位 key）。SDK 重试关闭，由引擎现有重试策略负责；SDK 日志不得泄漏请求、响应、密钥或模型内容。以实际 HTTP 请求验证 keyless、有 key、环境隔离、取消及重试次数，不把某个 SDK 内部实现细节当作长期接口。客户端保留 HTTP 状态、Gateway 错误码、重试所需安全响应头、取消及流式失败语义；错误诊断必须脱敏，不记录原始正文或凭据。

使用 Gateway 的标准 `reasoning.effort`，依据目录判断可用档位，不基于模型名做白名单，不发送 `enable_thinking` 等渠道私有字段。首期使用 `store: false` 与完整可重建历史，不依赖 Gateway 保存 response ID 状态；按 Gateway 支持矩阵请求 `include: ["reasoning.encrypted_content"]` 和 `reasoning.summary: "auto"`，同模型、同连接的加密 reasoning 和相关 Item ID 按协议样本回放，跨模型/连接仅保留可移植内容，不复用私有回放数据。

双引擎适配遵循以下映射契约：

| 语义 | 映射 |
| --- | --- |
| Usage | 共享边界保留 Responses 原生 inclusive input_tokens 与 cached_tokens 等明细；Ellamaka 保持含缓存的输入 token 口径；DSH 映射为互斥的普通输入、缓存读取/写入及输出字段，不重复计算缓存 token，不把未知用量当成已知零值 |
| System 与历史 | 引擎提供的请求级 system 指令（含 DSH one-shot `GenerateOptions.system`）按原顺序确定性拼接为 Responses `instructions`；历史中的 system/developer Item 仍按历史位置投影，避免重复注入；保留历史角色、工具调用/结果及附件语义 |
| 缓存 | 同会话使用稳定 `prompt_cache_key`（Gateway 支持时）、工具名称按确定性的非 locale 规则排序，保留现有指令顺序及历史；不在本提案实现历史不可变、工具增量激活或厂商专用缓存策略，相关变更归 Prompt 缓存稳定性提案 |
| Structured output | 保留 Ellamaka 现有 StructuredOutput 函数工具与 required tool choice、结果校验契约；一次性 Agent 配置生成也使用单个结构化结果函数工具，读取并校验参数作为返回值，不执行真实工具或开启新 Agent Loop；不依赖所有 Route 支持可选的 `text.format` |
| DSH 附件与请求归属 | 通过官方附件服务及访问校验将允许发送的图片解析成 Responses 图片输入，复用 `attributionHeaders()`，每次调用通过 `prepareCall` 固定模型元数据、连接及适配器，按模型和连接作用域验证 ReplayEnvelope |

共享客户端直接依赖的 SDK 版本按现有依赖锁定规则固定并在 Bun、Node 和打包产物验证，不强制升级其他 Provider 或 pi-ai 的传递依赖。Gateway 维护版本化协议样本与支持矩阵，Ellamaka 仓保存经过锁定的对应版本样本副本及来源标识，独立 CI 直接验证本仓样本，不依赖相邻源码仓库或新增发布服务；样本版本与 `wopal.contract` 对照，兼容性未经验证的目录版本应明确诊断，不静默以旧模型清单兜底。协议新增能力是否能够被 Agent 使用取决于引擎已有语义和支持矩阵，而非仅 SDK 类型是否存在。

### 5. 原生引擎执行与旧机制退出

`@wopal/ellamaka-llm` 作为未来唯一的原生 LLM 执行层。它接收引擎提供的规范化消息、工具定义、模型及生成选项和取消信号，调用共享客户端，并把 Responses 事件转换为现有 Session Processor 消费的 `LLMEvent` 语义。保留已有 text/reasoning/tool/usage/finish/error、工具执行权限、取消、重试及历史兼容契约，不复制 Agent Loop 或权限服务。

利用现有 Session LLM service 的执行分流入口，针对内置 `wopal` 直接走新包，必须在旧 AI SDK language model 装配和厂商专用变换之前分流。不需要实验开关，不调用 `streamText()`，也不经过旧 `@wopal/llm` 的路由执行；失败不自动降级到其他 Provider。原生引擎的消息与工具衔接保留现有 Session 语义，但新包的输入类型不引用 AI SDK 类型。工具执行由现有授权链承接，模型返回的 tool call 不是执行授权。

原生 Runtime 的 Session LLM/工具衔接层拥有单步工具调度：消费完整工具调用，复用现有工具注册、参数校验、权限检查和执行能力，按既有会话契约产生工具执行及结果/错误事件，并由原有 Agent Loop 将结果与 call ID 配对进入后续请求。保留并行工具、取消、工具名修复与无效工具诊断语义。`ellamaka-llm` 只组装 LLM 请求和转换事件，既不执行工具，也不复制多步工具循环或权限服务；DSH 继续使用其自身工具执行机制。

`wopal` 的消息投影直接消费原生会话数据或无 AI SDK 依赖的规范输入，绕过 ProviderTransform 与按 `model.api.npm` 判断工具结果多模态能力的旧逻辑，保留工具结果图片与调用配对。凡现有运行入口实际选择 `wopal`（含辅助生成、小模型任务及 `Agent.generate()`），均不实例化 AI SDK language model；一次性 Agent 配置生成复用新执行路径的结构化生成能力，保留现有 GeneratedAgent 校验与失败语义，不新增独立工具循环。其他 Provider 原有行为不变。

错误适配接入现有会话错误、重试与压缩机制：401/认证失败映射鉴权错误；429 与可重试 5xx 保留状态及 Retry-After 等必要信息，由现有重试策略处理；413 或明确 `context_length_exceeded` 映射上下文溢出；取消映射中止，其他 API/流错误保留安全错误码和可重试性。`404/model_route_unavailable` 和 `400/unsupported_reasoning_effort` 触发目录刷新并阻止自动替换选择。复用既有错误语义，不为 SDK 单独再造一套重试或错误体系；中途失败不得重复已完成的工具副作用。DSH 映射到唯一闭包内的原生 LlmError 等错误契约，保留其重试与取消语义。

将正式路径仍消费的 `LLMEvent`、Usage、ProviderMetadata、FinishReason、ToolResultValue 等必要类型及运行时语义迁入新包，兼容已有 Session 数据；旧 AI SDK 适配也消费迁移后的公共语义，避免形成两套长期事件定义。旧实验性 Native LLM 路径不作为过渡或回退：本次在引用迁移并通过正式路径回归后，移除其专用开关、适配和旧 `packages/llm` 包及仅属于该路径的测试/依赖，检查全仓引用并修复受影响的非冻结文档链接；不以直接删除包作为接入前置条件，也不将清理扩大至其他仍在使用的 Provider。

Runtime Provider 服务继续拥有可用模型的 API 投影；`wopal` 独立注册并动态投影当前连接快照，不进入旧 Provider 的静态目录，也不依赖 Models.dev、环境变量扫描、Zen 自动加载、硬编码模型能力和 SDK 工厂。list/getProvider/getModel 与默认模型解析使用当前目录；空目录不导致默认模型解析异常。目录变化时局部更新对应 Provider 状态，经现有 Server 事件机制使 Workbench/TUI 重取相关 Provider 查询（包括活跃 directory）；不重建整个 Runtime、会话或 TUI。Workbench 连接表单和两种原生模型选择界面沿用现有交互，内置 `wopal` 不暴露旧 Provider 的复杂模型配置。

本提案不整体重构原生 Agent、Tool、MCP 或 Provider 管理系统。其他现有 Provider（含旧手写 `wopal-gateway`）及其正常执行路径暂时保留，不自动迁移或删除用户配置。后续独立精简提案负责移除旧 Provider、环境变量自动启用、Zen、Models.dev 等遗留机制，迁移其余 AI SDK 类型与工具依赖，最终移除 AI SDK。新 `wopal` 路径的依赖方向必须允许上述清理不改动共享客户端或 DSH 插件。

### 6. DSH Web 插件

`@wopal/dsh-llm-wopal-gateway` 直接实现锁定版本 DSH 的 `LlmAdapter`，通过公开注册机制拥有独立 `wopal` route。复用 DSH 自身 Agent、工具、会话和选择器，不修改 Agent Loop，不替换其他 Provider 的 pi-ai 插件，也不使用 pi-ai 作为过渡实现。

- `listModels()`、`resolveModel()` / `resolveModelInfo()` 从共享目录映射模型、能力与推理档位；同次目录投影尽量使用同一快照，不为每个模型重复请求 Gateway。 `stream()` 将 DSH 的消息及工具转为 Responses 请求并将原生流映射为 `StreamChunk`，保证会话回放、工具、usage、取消及错误语义。
- 当前安装的 DSH 0.2.2-rc.3 已提供 `llm/models-updated` 通知，经 remote events 转发到 ModelDirectoryResolver，使模型目录和会话选择器重新加载。首期通过公开 Host 命令注册机制提供 `/refresh-models`，读取最新连接、刷新目录并反馈结果，变化时发出原生事件；事件引起的目录重读只消费快照，不循环触发刷新。锁定版本的选择器打开时复用 Host generation 缓存，待官方提供适用公开接口再考虑自动刷新，不修改 DSH 前端源码。
- 插件为随产品发布的纯 Host 插件，由 ellamaka-cordis 仅在 `web` profile 内置装配，不装配到无会话的 `ellamaka-tools` profile。无需用户手动安装、DSH 独立连接表单或自有 client bundle。运行期 DSH 依赖由 Bridge 从宿主锁定的唯一闭包解析并装配，避免打包第二份 DSH 基础包。用户 `cordis.patch.yml`、官方 `cordis.yml` 和 profile 依赖声明保持现有生命周期和用户内容，不写入连接凭据或手工模型列表；原有外部插件管理不变。DSH 未启用时不准备或启动 DSH 资源。
- 复用既有 Home generation 与闭包升级/备份规则；装配修改涉及 generation input 时同步按规则更新版本并通过现有门禁，不通过搬移文件规避检查。

## Design Decisions

- **直接使用官方 SDK，而非 AI SDK Adapter 或 pi-ai。** 两个 Agent 引擎已有各自的会话和工具抽象，Gateway 已承担多厂商协议。额外的多 Provider 抽象会产生重复职责及协议滞后；引擎特定的消息和事件转换仍然不可省略。DSH 现有 pi-ai 已支持包括 custom tool、additional tools 在内的部分新能力，但这不是让 Gateway 依赖它的理由。
- **新建 ellamaka-llm，而非继续扩展旧 LLM 包。** 旧执行机制的多厂商传输、协议和运行时复杂性不适合目标架构；必要事件和数据契约迁移比复制整个实现更容易保持会话兼容并减少依赖。旧 AI SDK 路径仅为仍保留的 Provider 服务。
- **共享配置与代码，而非强制共享跨进程状态。** 同进程合并刷新，独立进程允许各自请求目录，避免为低频模型发现建设 IPC、推送和同步机制。Workbench/TUI 打开选择器或主动刷新时发现变化；DSH 0.2.2-rc.3 复用原生选择器及 Host 刷新命令，不为界面一致性引入前端 fork 或独立插件 bundle。
- **协议原生与引擎语义分离。** Gateway 和 SDK 支持某字段不等于两个 Agent 引擎已支持其业务语义；首期只承诺既有能力和明确支持矩阵中的映射。适配错误、SDK/Bun 兼容及 DSH 扩展接口升级仍需维护，以样本、真实双引擎回归和产品闭包验证约束风险。

## Acceptance criteria

1. 在隔离 Home 中，仅通过 Workbench 的统一 Gateway 设置提供 URL 及按需 API Key，Workbench、TUI、DSH Web 无任何手写模型条目即可显示并选择 `wopal` 聚合模型及已知元数据、推理档位；未知能力不被虚构。检查约定的全局配置 Schema、`Auth("wopal")` 地址绑定、无凭据模式与 Space/环境覆盖拒绝；DSH profile、子进程启动参数/环境及客户端可读响应不含 key。直接经通用 `PUT /auth/:providerID` 尝试写入 `wopal` 凭据（含地址匹配、地址不匹配及缺失 metadata.baseURL）、经 `DELETE` 尝试清除以及经 `config-v2` 尝试单独改写 Gateway 配置，均明确拒绝且原配置、凭据与有效连接保持不变；受控管理操作及其他 Provider 的通用 auth 操作仍正常。独立构造缺失地址绑定或地址不匹配的持久凭据，验证两个引擎的目录与推理请求均不使用该凭据。
2. 使用受控 Gateway 动态改变模型集合和元数据：Workbench/TUI 打开选择器或主动刷新时调用 Public Provider API 的 `POST /provider/wopal/refresh`，Workbench 连接管理入口复用该操作；DSH Web 执行 `/refresh-models` 调用本进程刷新能力。验证新增模型、删除下架模型、更新窗口及档位，并完成新模型调用，无需重启；DSH 打开选择器时不要求自动刷新。Public 刷新入口遵守授权、不接受候选地址或凭据、不修改持久配置；成功空列表清空可选项且已配置 Provider 可见，失败返回对应可用状态和安全诊断；无变化不重复通知，不存在常驻轮询。客户端能读取 raw 目录并保留 Gateway 原始物理 ID，首期选择器仅展示聚合目录。
3. 同一进程多个消费者并发刷新同一连接时合并请求；在真实 CLI Web child 与 Desktop 两种拓扑验证共享配置、独立进程缓存及按需读取，无跨进程同步服务。模拟慢请求、切换地址或 key、连接清除、关闭宿主和连接失败：旧响应不覆盖新状态；不同连接不混用缓存和凭据；失败保留当前连接最后一次成功目录并提示过期，未明确失效的选择仍可尝试推理，恢复后刷新成功。测试连接零落盘；保存、清除和失败状态遵守权限、地址绑定及凭据隔离；新连接的后续调用无需重启，部分写入和已知无效凭据不得用于请求。
4. Workbench、TUI、DSH Web 分别验证有共同档位、单档位、无共同档位及未知档位的选择和正常发送；无可选档位时不虚构档位且缺省请求省略 `reasoning.effort`。在已有会话选择的模型或档位被删除后保留历史选择并诊断，禁止静默切换或发送已知失效选择；用户可以明确恢复有效选择，即使仅剩当前一个模型且所有档位下架也能恢复默认策略。目录刷新不主动中断正在执行的请求，Gateway 拒绝失效模型时不重复已执行的工具。
5. 原生 Runtime 的 `wopal` 请求在未开启实验开关时经 `@wopal/ellamaka-llm` 直接到共享客户端，不实例化旧 SDK language model、不调用 `streamText()` 或旧实验执行；新包不引用 AI SDK、pi-ai 或旧 LLM 包。迁移后的事件、usage 和 metadata 与现有 Session Processor、旧 Provider 路径及已保存会话兼容；不存在因新增 Gateway 而自动启用其他 Provider 的行为。
6. 在两个引擎真实会话路径上验证纯文本、多轮、并行工具、读写文件工具及权限拒绝、子 Agent、图片输入、非 OpenAI 命名模型切换推理档位、同模型加密 reasoning/Item ID 回放、usage、取消、中途断流及错误。原生 Runtime 在不调用 AI SDK 或旧 LLM 工具运行时的情况下完成单步工具调度、权限检查、无效工具处理、结果/错误事件与 call ID 配对，原有 Agent Loop 正常继续；新 LLM 包不执行工具。实际发往 Gateway 的请求携带所选标准 `reasoning.effort`，无渠道私有参数；不支持的语义明确拒绝而非伪装成功。
7. 共享客户端与两个适配通过 Gateway 当前协议样本和支持矩阵测试，版本不匹配有明确诊断，样本版本变化未完成对应验证时一致性测试失败。扩展请求字段在允许范围内原样发送、未知响应 Item 在原生边界保留；不虚报引擎已支持未知语义。
8. DSH 实际锁定版本的 Web profile 中，纯 Host Gateway 插件自动装配并与原有 pi-ai Provider 共存，`/refresh-models` 可用、目录更新通过原生事件传达至选择器且不形成通知循环；不修改官方前端源码、不新增独立 client bundle。`ellamaka-tools` 不加载 Gateway 插件；用户 profile 补丁及原有 Provider 配置不被改写；DSH 禁用时原生 Gateway 仍可独立工作。
9. 真实 CLI/Desktop 产品闭包验证三个私有包可解析、官方 SDK 能在目标 Bun/Node 环境运行、DSH 基础包只有一个有效版本；无需独立 npm 发布。其他 Provider 的原有行为和现有回归不受影响。交付时按实际实现同步 Provider、配置、DSH 及分发相关现状 DESIGN。
10. 使用隔离环境设置冲突的 `OPENAI_*` / `OPENCODE_AUTH_CONTENT`，验证目录和 Responses 请求仅使用明确配置，keyless 无 Authorization、组织/项目等隐式鉴权头不泄漏，SDK 不自行重试；验证原生与 DSH 的错误、取消、重试（429/Retry-After、5xx）、鉴权（401）、上下文溢出（413/明确错误码）及失效模型/档位的行为，不重复工具副作用。
11. 纯 `wopal` 环境验证工具图片、DSH 附件授权、one-shot system、Agent.generate 及现有结构化输出、usage 缓存口径、attribution headers、稳定请求前缀与跨连接/模型回放边界。DSH 实际运行 `/refresh-models --reset-effort` 验证单模型恢复，失败不改变会话选择；原生 UI 无静默回退。Workbench 表单改动不进入 `packages/ui` 或 Onboarding。
12. 完成公共事件/类型迁移后确认旧实验性开关、专属运行时与 `packages/llm` 的引用和依赖均退出，其他 Provider 回归通过；锁定样本可在 Ellamaka 单仓独立运行；DSH Home generation 门禁及唯一闭包错误类型识别通过。
