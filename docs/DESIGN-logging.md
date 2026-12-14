# Ellamaka — Logging Architecture

> **Status**: Active
> **Updated**: 2026-12-14
> **Parent**: `./DESIGN.md`
> **Parent Architecture**: `../../../docs/products/wopal-space/DESIGN.md`
> **Parent Product**: `../../../docs/products/wopal-space/PRD.md`
> **Scope**: 引擎日志的目录路由、文件生命周期、输出通道、级别与 Trace 策略、脱敏边界。

## Overview and Scope

Ellamaka 全部运行组件（CLI 角色、TUI 主进程与 worker、Desktop sidecar、DSH runtime 及插件记录）统一通过 `@wopal/ellamaka-core` 的 `Log` 接口落盘，构成唯一文件日志通道。常规进程由 CLI 入口在启动时一次性锁定目录与初始级别（Desktop sidecar 另受主进程调试开关动态调级控制），所有输出严格遵循脱敏与有界截断规则。

空间目录创建归属 `@wopal/wopalspace`，CLI 侧独立日志机制见 `wopal-cli` 设计，空间运行态 `wopal-plugin` 日志由其自身维护并遵循统一级别继承链；Desktop Host Environment 启动探测细节与 sidecar 生命周期见 [Desktop](./DESIGN-desktop.md)。Agent 写日志的具体编码规范集中在根目录 [AGENTS.md](../AGENTS.md)。

## Interfaces and Contracts

- **命令行与级别解析**：入口优先读取显式参数 `--log-level`（需与 `--trace <category>` 协同生效）与 `--print-logs`（仅镜像 stderr 不落盘），其次读取 `ELLAMAKA_LOG_LEVEL`、`$WOPAL_HOME/config/settings.jsonc` 中的 `wopal.logging.level`，默认回退 `INFO`，最终结果写回 `ELLAMAKA_LOG_LEVEL` 继承给子进程与 DSH / `wopal-plugin`；机器子命令 `generate` 与 `dsh` 在初始化日志前提前退出路由。
- **Desktop 运行期调级**：Desktop 主进程 `setDebugLogging` 可在运行期经由 `sidecar.setLogLevel` 将 sidecar 进程级日志在 `DEBUG`/`WARN` 之间切换并同步更新 `ELLAMAKA_LOG_LEVEL`。
- **Effect Logger Bridge**：Effect 代码通过 `EffectLogger.create(...).trace(category, message, extra)` 经 `Effect.logInfo` + annotation 路由到 `Log.trace`，防止 Effect 提前过滤子 Info 级别。

## Log Routing

### Role Scopes

| Role | Process Scope | Target Log Directory |
| --- | --- | --- |
| `serve` | `ellamaka serve`、`ellamaka web` | `$WOPAL_HOME/logs/` |
| `sidecar` | Desktop 内嵌服务 | `$WOPAL_HOME/logs/` |
| `tui` | `tui` 主进程与 worker、`attach`、`run` | 启动目录位于空间内 → `<space>/.wopal-space/logs/`，否则 `$WOPAL_HOME/logs/` |

### Space Detection

CLI 入口按当前启动工作目录调用 `detectWopalSpace` 查找 `.wopal/.git` 文件并把结果通过 `WOPAL_SPACE_ROOT` 传入 logger 与 worker；传入 `--disable-wopalspace` 时跳过空间检测直接落入全局域。运行期内 TUI 切换目录或重新 attach 不改变已绑定的日志文件目录。

### Overrides and Orthogonality

路径决策优先级（命中即停）：`dev` 显式调试目录 `WOPAL_DEBUG_LOG_DIR`（仅 `options.dev` 生效，供 `dev.sh` 与隔离测试输出） → 角色分域表 → 兜底 `$WOPAL_HOME/logs/`。日志级别（`TRACE < DEBUG < INFO < WARN < ERROR`）与 `--print-logs` 只控输出粒度与终端镜像，与目录决策完全正交。

## Output Channels, Trace, and Bounds

- **终端进度 vs 持久化文件**：`CorePreparationEvent` 进度流输出到 stderr 或专用 UI（不污染机器/模型 stdout，TTY 支持覆盖行，非 TTY 输出逐行阶段且长任务每 5s 发心跳），不受文件日志级别限制；文件日志采用惰性创建（无实际写入不新建文件），常规文件 `<role>-<YYYY-MM-DDTHHmmss>.log` 按目录保留最新 10 个时间戳文件并保护活跃写入文件，dev 通道固定写 `ellamaka-dev-<role>.log` 且不参与修剪。
- **`TRACE` 封闭类别与字段白名单**：`bus`、`permission`、`session`、`llm`、`plugin`、`io` 组成封闭集合；仅传 `--log-level TRACE` 而无 `--trace` 拒绝启动，未知类别直接报错并列出合法名称；单独运行无值的 `--trace` 列出可用类别。`--trace` 可指定白名单或 `all`/`*`（同时存在显式 `--log-level` 时以显式级别为准）。各高频类目仅允许写入安全标识字段：`bus` 仅记事件类型（`bus/index.ts`），`permission` 仅记 `action`/`permission`/`escalated`/`count`/`reply`（禁写 pattern、命令、路径、session id 或 pending 内容，`permission/index.ts`），`session` 仅记 `step`（`session/prompt.ts`），`llm` 仅记模型选择标识（`session/llm.ts`）。DSH 四级日志界限把宿主 `TRACE` 映射为 `DEBUG`。
- **Desktop Bootstrap 脱敏记录**：POSIX 登录 shell 候选探测失败（`account-shell`/`zsh`/`bash`/`sh`）逐次记脱敏 `WARN`（固定事件名、平台族、逻辑 shell 名、尝试序号、原因类别与耗时），全部失败回落继承环境时补一条 `degraded=true` 汇总 `WARN`；禁止记录环境变量明细、`PATH`、Home/shell 绝对路径或命令输出。
- **DSH 与 `wopal-plugin` 日志**：DSH 运行时遵循「首次物化/安装响亮（INFO）、缓存命中安静（DEBUG）」原则（`materializer.ts`、`manager.ts`），物化/依赖安装/降级与失败记 INFO/ERROR、阶段明细记 DEBUG；预期工具策略拒绝（如 read-before-edit、沙箱拒绝）压低为 `DEBUG`，仅非预期工具错误记 `WARN`，不可用能力记 `ERROR`，分别落盘于全局 `dsh-runtime.log` 与 `dsh-plugins-<profile>.log`（两 profile 均禁时零创建）；`wopal-plugin` 按 `WOPAL_PLUGIN_LOG_LEVEL > pluginConfig["wopal-plugin"].logLevel > ELLAMAKA_LOG_LEVEL > INFO` 解析，默认写同域 `wopal-plugin.log`。

## Data and State Model

| State | Location | Owner | Lifecycle & Rules |
| --- | --- | --- | --- |
| 常规与 dev 日志文件 | `$WOPAL_HOME/logs/` 或 `<space>/.wopal-space/logs/` | `@wopal/ellamaka-core` logger | 惰性创建，常规保留最新 10 份时间戳日志，dev 稳定文件不参与修剪 |
| DSH 独立运行时与插件日志 | `$WOPAL_HOME/logs/{dsh-runtime.log,dsh-plugins-<profile>.log}` | `ellamaka-cordis` log-bridge | 随实际启用的 profile 创建与有界滚动，遵循全局解析级别 |
| `wopal-plugin` 日志 | 由 `WOPAL_PLUGIN_LOG_FILE` 指定或同域 `wopal-plugin.log` | `wopal-plugin` | 与宿主目录路由同源，默认继承 `ELLAMAKA_LOG_LEVEL` |

## Business Rules and Failure Boundaries

- **敏感信息零落盘**：`requestBody`、`requestBodyValues`、`responseBody`、`messages`、`prompt`、`system`、`authorization`、`apiKey`、`token`、`password`、`secret`、`cookie` 等字段统一替换为 `[redacted]`；传输错误仅保留安全摘要与去 query 的 `url`；严禁写入凭证、工具参数、绝对 Home/Shell 路径与无界子进程输出。
- **有界长度与异常序列化**：单字段超过 `4096` 字符或单行超过 `16 KiB` 截断为 `…[truncated]`，BigInt 追加 `n`，循环引用标为 `[circular]`，不可序列化值标为 `[unserializable]`。
- **防噪声与防静默故障**：禁止将高频总线事件、SSE/WS 抖动、会话内容流或配置枚举写入文件日志；`catch` 块不得吞掉异常，非法配置级别回退 `INFO` 而不阻断启动，但未知 `--trace` 类别必须显式失败。

## References

| Document | Purpose |
| --- | --- |
| `../../../projects/wopal-cli/docs/DESIGN.md` | `wopal-cli` 空间感知日志路由模型与边界 |
| `../../../docs/products/wopal-space/DESIGN-config-settings.md` | `wopal.logging.level` 与 `ELLAMAKA_LOG_LEVEL` 统一定义 |
