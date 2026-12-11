# DESIGN — DSH Tool Container

> **Status**: Active
> **Updated**: 2026-12-10
> **Parent**: `./DESIGN.md`
> **Parent Architecture**: `../../../docs/products/wopal-space/DESIGN.md`
> **Parent Product**: `../../../docs/products/wopal-space/PRD.md`
> **Scope**: DSH v0.2 无会话工具容器 `ellamaka-tools` 的独立装配、内置 `dsh-adapter` 投影、`sandbox_escalation` 审批与平台沙箱边界。

## Overview and Scope

`ellamaka-tools` 是从空 Cordis 根装配的无会话 DSH 工具执行容器。内置的 `dsh-adapter` 插件在运行时读取容器注册的原生工具并投影回 Ellamaka 的 `ToolRegistry`，提供文件读写、搜索、字符串编辑与平台 Shell 的 OS 级沙箱执行；而持久会话、Agent 身份、权限规则与消息历史始终由 Ellamaka 拥有。

最关键的设计边界是启停与失败隔离：`ELLAMAKA_DSH_TOOLS` 决定当前进程是否准备与加载工具容器（`0` 禁用）；Space 有效配置 `wopal.pluginConfig["dsh-adapter"].sandbox.enabled` 仅决定该实例是否采用该后端。Profile 禁用、加载失败或 `pluginConfig` 校验失败时保留 Native Tools；一旦容器 `ready` 且实例启用了 `dsh-adapter`，单次工具执行或沙箱失败必须直接返回，严禁静默转回原生工具重试。闭包物化与 Home 代际管理见 [DSH Base](./DESIGN-dsh-base.md)，目录指令加载契约见 [Instruction Loading](./DESIGN-instruction-loading.md)。

## Interfaces and Contracts

- **进程与实例双开关**：进程环境 `ELLAMAKA_DSH_TOOLS=0` 关闭整个进程的工具容器准备；General（`$WOPAL_HOME/general_tasks/...`）与 WopalSpace 实例的 `effective.pluginConfig["dsh-adapter"]` 控制是否采用，其它非 WopalSpace 且非 General 实例接收空 `{}` 而不启用内置 `dsh-adapter`（仅当 `dsh-adapter` 配置对象有效校验通过且 `sandbox.enabled === true` 时挂载 Hook，校验失败静默返回 `{}` 回落原生工具）。
- **工具投影表面**：通过 `@wopal/ellamaka-plugin` 公开的 `tool.provider` 钩子实时拉取容器 `live schemas` 并映射如下基础工具（不包含 PTC / `run_code` 或 `apply_patch`）：

| Capability | Projected Tools | Container Backend |
| --- | --- | --- |
| 文件与检索 | `read`、`write`、`edit`、`grep`、`glob` | `tool-fs`、`fs-search`、`fs-sandbox` |
| 字符串替换 | `str_replace_editor` | `tool-str-replace-editor`、`fs-sandbox` |
| 平台 Shell | `bash`（Windows 映射 `pwsh` 后端） | 平台 Shell Executor、OS sandbox |

## Internal Adapter

### Patch Layer Order and Plugin Installation

`ellamaka-tools` 按“代码内置基础声明 → bundle 补丁 → 用户 `$WOPAL_HOME/dsh/home/profiles/ellamaka-tools/cordis.patch.yml` → 宿主注入层”串行合成（不包含 `@deepseek-ai/dsh-base`，默认保持 `fs-observation-policy` 为 `disabled: true`，并在 `tools-profile.ts` 中对 `tool-bash` / `tool-pwsh` 固定 `enableRunInBackground: false` 以防无持久会话容器产生孤儿后台任务）：

- **代码基础声明不占用户补丁**：产品基础条目随二进制代码版本携带（读取用户补丁时内存中过滤历史注释标记块而不写盘），支持同机多版本共享同一 Home；用户可在自身 `cordis.patch.yml` 中按 entry id 整块替换条目 `config` 或开关（如替换 `sandbox`/`sandbox-policy`/`fs-sandbox` 三条内置行以安装 `@wopal/dsh-sandbox-roots` 并配置 `writableRoots`），缺失声明所依赖插件包时容器 fail-closed 报错拒绝启动。
- **插件安装分类**：追加型扩展直接执行 `ellamaka dsh plugin --profile ellamaka-tools add ...`；替换内置行型插件在安装后将 `dsh.profile.bundles` 保持为空并于用户 `cordis.patch.yml` 显式停用被替行再插入新行。

### Internal Adapter, Session Facade, and Concurrency

`packages/ellamaka-cordis/src/dsh-adapter/` 只依赖 `@wopal/ellamaka-plugin` 公开契约，通过进程级工具容器池与每会话最小事件外观（`header.cwd`、`header.id`、`seq`、冻结快照与批处理 `tools.execute`）驱动单次工具调用，同时对同会话非并发安全写操作（`edit`、`write`、`str_replace_editor` 非 `view`、与 `bash`）强制串行排队，保留只读工具并发能力。每次投影调用在进入容器执行前，必须先经 Ellamaka `ctx.ask` 权限门禁（覆盖 `bash` 命令模式、`grep`/`glob`、`read`/`edit`，以及目录/worktree 外路径的 `external_directory` 询问，`dsh-adapter/index.ts`）。实例存在同名外部插件配置时直接由内置 `dsh-adapter` 身份接管。

## Sandbox Enforcement and Escalation

- **模式配置与平台后端**：实例级 `sandbox.mode`（支持按消息 via `ToolContext.extra.sandboxMode` 切换 `read-only` / `workspace-write` / `full-access`，按 LAST-wins 折叠）在 macOS 映射为 `sandbox-exec`、Linux 映射为 `bubblewrap`/`Landlock`、Windows 映射为 ACL/restricted-token `pwsh`；当 enforcing backend 不可用时显式返回 `sandbox-unavailable`，禁止降级为无沙箱运行。
- **提权审批与 `sandbox_escalation` 边界**：Bridge 拦截容器 `approval/request` 并经当前会话 `ctx.ask` 弹窗询问用户（`escalation: "never"` 直接前置拒批）：

| User Reply | Ellamaka State | DSH Container Result |
| --- | --- | --- |
| 仅本次允许 | 不缓存持久化规则 | 返回 `allowed-once` |
| 总是允许 (`always`) | 写入进程内存会话态 `escalated` (`Map<sessionID, Set<pattern>>`)；绝不落入项目持久 `approved` 池，同会话后续调用自动放行并同步 UI 沙箱预设 | 当前调用返回 `allowed-once` |
| 拒绝 / 缺应答器 / 中止 | 按对应拒绝、unavailable 或原生中止处理 | `rejected` / unavailable / abort |

## Data and State Model

| State | Location | Owner | Lifecycle & Rules |
| --- | --- | --- | --- |
| Tools Profile 声明与用户补丁 | `$WOPAL_HOME/dsh/home/profiles/ellamaka-tools/{package.json,cordis.patch.yml}` | `ellamaka-cordis` / 用户 | 与 `web` 分离；缺少引用包或必需工具（`bash`/`read`/`write`/`edit`/`glob`/`grep`/`str_replace_editor`）时拒绝发布 `ready` |
| 会话级沙箱提权集合 | 进程内存 `Permission.escalated` | `packages/opencode/src/permission/` | 按 `sessionID` 隔离绑定，仅本会话内复用，不落盘、不跨 Space/Session/重启 |
| 实例级 `dsh-adapter` 配置 | `settings.jsonc` (`wopal.pluginConfig["dsh-adapter"]`) | Config / WopalSpace | 随 Instance 生命周期经 `PluginInput.pluginConfig` 交付 |

## Business Rules and Failure Boundaries

- **加载前回落 vs 采用后 Fail-Closed**：Tools profile 关闭或启动就绪前失败保留 Native Tools；就绪且实例启用后的一切执行报错、超时、沙箱或审批拒绝原样返回，严禁退回原生工具重跑或将工具调用错误改写为 profile 降级。
- **验证回归保护**：升级 DSH 版本时须实际执行文件读写、搜索、Shell 工作目录、字符串替换、沙箱拒绝、提权及取消回归测试；不加载 PTC Runtime。
- **提权持久化红线**：`sandbox_escalation` `"always"` 仅限当前运行时单会话内存生效，严禁写入项目持久化权限池、跨会话或跨空间复用。
