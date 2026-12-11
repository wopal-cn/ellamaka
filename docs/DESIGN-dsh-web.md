# DESIGN — DSH Web Profile

> **Status**: Active
> **Updated**: 2026-12-10
> **Parent**: `./DESIGN.md`
> **Parent Architecture**: `../../../docs/products/wopal-space/DESIGN.md`
> **Parent Product**: `../../../docs/products/wopal-space/PRD.md`
> **Scope**: DSH Web 容器的插件供应链、声明式 preset、单端口 `/dsh` 分发与认证、Workbench Iframe 嵌入及 Wopal Gateway 模型适配。

## Overview and Scope

`web` profile 为 Workbench 提供嵌入式 DSH 对话与任务界面，包含独立会话、账本、检查点与 agent preset 体系。Ellamaka 只负责固定随包 DSH 版本并承担容器挂载、前缀分发、Home 备份与基础诊断；DSH 自身的配置、会话数据与版本兼容格式演化由 DSH 本身拥有，产品按需修复已知不兼容而不构建通用配置迁移引擎。

依赖闭包、唯一 Home 版本保护与 ProfileRuntime 基础生命期归 [DSH Base](./DESIGN-dsh-base.md)；无会话工具执行归 [DSH Tool Container](./DESIGN-ellamaka-tools.md)；Workbench 外壳视图与布局归 [Workbench](./DESIGN-workbench.md)（DSH 调研背景见 [deepseek-harness-architecture](./research/deepseek-harness-architecture-and-integration-research.md)）。

## Interfaces and Contracts

### CLI Contract

用户及管理动作经 `ellamaka dsh`（`packages/opencode/src/cli/cmd/dsh-cli.ts`）调用当前构建固定的 DSH 闭包，分为两类不混用的入口：
- **插件管理子命令**：`ellamaka dsh plugin --profile <name> <add|remove|install|enable|disable|list>`（前 3 项转发官方 installer，后 3 项为 Ellamaka 扩展）；`dshRootFlagsBeforePlugin` 严格禁止将父级 flag（`--profile`/`--patch`/`--dump-config`/`--dump-default-config`）写在 `plugin` 子命令之前。
- **配置导出父级标志**：`ellamaka dsh --dump-config|--dump-default-config --profile <name> [--patch <file>]`（`--dump-default-config` 拒绝 `--patch`）。编译后运行在 `/$bunfs/` 时严格拒绝退回按包名解析，闭包未物化直接报错并指引 `ellamaka serve` 初始化。

### Enablement

| Property | Owner & Rule |
| --- | --- |
| 配置来源 | 用户全局 `$WOPAL_HOME/config/settings.jsonc` 中的 `wopal.dsh.web.enabled`（默认 `true`，Space 覆盖不生效） |
| 写入与生效 | 仅经 `PATCH /config-v2` 修改并返回 `restart-required`；运行中容器不变，下次启动按 `/global/health.dsh.web` 反映新状态 |
| 作用域隔离 | 与 `ELLAMAKA_DSH_TOOLS`、Space `pluginConfig["dsh-adapter"]` 互相独立 |

### Web Profile Hosting and Origins

- **Hosting Model**：Workbench 从 `/global/health.dsh.web` 读取运行态：`disabled` 时不显示 DSH Tab，`preparing` 显示准备态，`ready` 后加载 iframe，`degraded` 显示不可用诊断；当活跃 server 状态短暂清空切换时，当前 runtime 状态清空 `dshWeb` 会同步隐藏 DSH Tab。
- **Iframe 入口与同源推导**：`DshSurface` 在当前活跃 server 健康键（`resolveServerHealthKey`）变化时请求 `sdk.bff.workbench.dshUrl()` 获取含认证令牌的 `/dsh/?token=...` 入口，并等待 `runtime.dshWebReady` 为真后写入 `iframe.src`；仅当返回地址与活跃 server 同源（`localhost` / `127.0.0.1` / `[::1]` 归一化一致）时采用，否则回落 `<server url>/dsh/`（开发下经 Vite `/dsh` 同源代理并对齐 `Origin` 与 `Host`）。iframe 保持 keep-alive 且监听内部 401 自动重新拉取令牌重载。

## Plugin Supply Chain and Presets

- **单一 pnpm 供应链**：`$DSH_HOME/profiles/web/package.json` 声明 `dsh.profile.bundles`（默认 `@deepseek-ai/dsh-base` 与 `@deepseek-ai/dsh-web-app`）与第三方扩展 `dependencies`；`pnpm-workspace.yaml` 设 `autoInstallPeers: false` 以防落地多余 `@deepseek-ai/*`。Desktop 插件管理 worker（`desktop-worker.ts`）过滤 pnpm 专有标志后转发至 `ellamaka dsh plugin` → `official` 原生 `pnpm` 流水线执行，宿主机缺少 `pnpm` 时直接失败报错。
- **Bundle 兼容与声明式 Preset**：启动与重放按 `includePrerelease: true` 并结合 `compatibility.json` 豁免检查依赖兼容；核心内置 `@deepseek-ai/dsh-base`/`@deepseek-ai/dsh-web-app` 缺失则整体挂载失败（`degraded`），不兼容第三方包进入 `skippedBundles` 告警跳过而不阻塞 Web 启动。`@wopal/dsh-presets` 打包提供 `wopal`、`fae`、`rook` 三角色 preset；`ptc` preset 通过独立 Node 24 Worker 执行 `run_code`（`tool-fs` 保持 `applyPatch: false`），Browser Terminal 经 `ctx.subprocess.spawnTerminal()` 继承宿主修复后的环境并由 DSH `scrubbedParentEnv()` 隔离凭据，DSH 内部 `shell-env` 插件独立于 Ellamaka `shell.env` Hook。

## Web Surface

### Single-Port Dispatch

DSH Web 与 Ellamaka 原生 HTTP API 共用单一监听端口：`mountDshWeb` 将 `VirtualWebServer` 注册的路由、静态回退与 WebSocket upgrade 通道通过 `Listener.mountNodeRoute({ prefix: "/dsh", auth: "self", ... })` 挂载。因挂载前缀绕过主 Server 的 Effect HTTP 认证栈，`node-route-mount.ts` 在挂载时强制要求显式声明 `auth: "self" | "public"`（缺失即抛 `TypeError`）；主 Server 剥离 `/dsh` 前缀后转发至 DSH 内部 `/api`、`/plugins` 原始路由，并在 host 销毁时显式清理全部 upgrade socket。

### Browser Prefix Adaptation

`VirtualWebServer` 在 index 注入链尾部注入前缀适配脚本与绝对资源路径重写，将 `fetch`、`WebSocket`、`EventSource` 及动态 `script` 标签中的相对/同源绝对请求重映射到 `/dsh/*`，免疫 `<base href="/">` 逃逸并移除非必须 PWA manifest 链接。

### Browser Authentication

DSH 使用原生 `browser-auth`：进程启动生成随机一次性令牌，`/dsh/?token=...` 验证通过后由官方 303 `./` 跳转（VirtualWebServer 辅助重写根相对跳转）签发 `HttpOnly; Path=/; SameSite=Strict` cookie（默认 30 天）；`/api` 同时检验 Host/Origin（403）与 cookie（401）。

### Dual Trust Domains

Ellamaka Server 基础认证保护外层 token 下发端点（`/workbench/dsh-url`），DSH cookie 与 Host/Origin 检查保护内层 `/dsh/api` 与 WebSocket 通道；宿主默认绑定回环（当前 `dsh-web.ts` 的 `provideCmdline` 仅传 `--port`/`--no-open`，未向 `@deepseek-ai/dsh@0.2.2-rc.3` 注入 `--trusted-host`，因此运行时白名单仅允许回环）。

## Wopal Gateway Provider

Web profile 通过 [dsh-llm-wopal-gateway](../packages/dsh-llm-wopal-gateway/src/index.ts) 注册 `wopal` LLM Adapter，与原生 Runtime 共用 `@wopal/wopal-gateway-client` 从全局连接读取顶层 `/v1/models` 目录契约（见[网关目录标准化适配决策](./proposals/implemented/architecture/2026-12-09-gateway-catalog-adaptation.md)）：

- **能力与输入投影**：`id` 作显示名；`context_window` 保持 `undefined` 缺省不猜零；`max_output_tokens` 映射为 `defaultMaxTokens`。`input_modalities` 仅筛选 `text` 与 `image`，**目录缺失 `input_modalities` 时保守投影为 `["text"]`**（确保 DSH Harness 拦截图片附件而不被 `undefined` 绕过），明确 `[]` 或无支持项保留 `[]`。
- **档位、参数与用量**：使用固定七档 `effort.supported_levels`，Provider Default 省略 `reasoning.effort`；仅在 `capabilities.temperature === true` 时发送 `temperature`（不发送 `top_p`）；有效非空 `options.sessionId` 作为 `prompt_cache_key` 透传；usage 分块仅在有限数值存在时输出 `totalTokens`/`cacheReadTokens`/`reasoningTokens`。`/refresh-models [--reset-effort]` 支持手动刷新目录并在空闲时重置档位选择。
- **网关失败映射与重试**：`failure()` 将 `GatewayError` 映射为 DSH `LlmError`（`aborted -> ABORTED`、`401|missing_credentials -> AUTH`、`429 -> RATE_LIMIT`、`413|context_length_exceeded -> CONTEXT_WINDOW_EXCEEDED`、`model_route_unavailable -> UNKNOWN_MODEL`、`gateway_timeout -> TIMEOUT`、`incomplete_stream -> STREAM_CLOSED`、`>=500 -> SERVER`、其余 HTTP 状态 `INVALID_REQUEST`、非网关错误 `TRANSPORT`），并解析 `retry-after-ms` / `Retry-After` 头为 `providerRetryAfterMs` 交由 DSH 原生重试。

## Data and State Model

| State | Location | Owner | Lifecycle & Rules |
| --- | --- | --- | --- |
| Web Profile 声明与依赖 | `$WOPAL_HOME/dsh/home/profiles/web/` (`package.json`, `cordis.patch.yml`, `cordis.yml`) | `ellamaka-cordis` / DSH `pluginManager` | 每次启动重置 `cordis.yml`；`node_modules` 禁存 `@deepseek-ai/*` |
| Web DSH 会话与检查点数据 | `$WOPAL_HOME/dsh/home/` | DSH Core | 由 DSH 自身生命周期与 `closureVersion` 切代备份保护 |
| Workbench DSH URL 认证入口槽 | 进程内内存单槽 (`workbench.dshUrl`) | `VirtualWebServer` / App BFF | 随 `dsh:web` 实例绑定，包含一次性换 cookie 令牌，不落盘 |

## Business Rules and Failure Boundaries

- **核心内置 Bundle 与工具缺失门禁**：`@deepseek-ai/dsh-base` 或 `@deepseek-ai/dsh-web-app` 缺失或不兼容导致挂载直接失败标为 `degraded`；宿主机缺少 `pnpm` 时插件安装入口立即报错。
- **编译态零回退包解析**：二进制制品下缺少已物化 DSH 闭包时严格报错并指引初始化，严禁尝试按模块名解析包路径。
- **单端口与进程异常收口**：Web 容器启动前子进程异常退出有界收集 stderr 并标记降级；`VirtualWebServer` 在销毁时强制关闭所有挂起 WebSocket，防止监听器残留。
- **单实例并发边界（已知限制）**：`$WOPAL_HOME/dsh/state/home.lock` 仅提供同代共享/升代排他租约，刻意不做多实例 Home owner 选举或宿主级写锁；多进程同时操作同一 DSH Home 的一致性由上游约束与用户保持单 DSH 实例缓解。
