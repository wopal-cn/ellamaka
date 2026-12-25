# DESIGN — Config Consumption

> **Status**: Active
> **Updated**: 2026-12-23
> **Parent**: `./DESIGN.md`
> **Parent Architecture**: `../../../docs/products/wopal-space/DESIGN.md`
> **Parent Product**: `../../../docs/products/wopal-space/PRD.md`
> **Scope**: Ellamaka 对多层配置的读取合并、`wopal.pluginConfig` 整表交付、`config-v2` 窄写面、启动前 `shellEnv` 读取及全局 Gateway 连接消费。

## Overview and Scope

Ellamaka 按固定顺序将产品内置默认层、用户全局配置以及 WopalSpace 空间配置合并为实例配置，通过 `pluginConfig` 整表交付给 Server 与 TUI 插件，并经 `config-v2` HTTP 接口暴露只读视图与唯一受控的 `wopal.dsh.web.enabled` 全局写面。

最为关键的约束是写入边界与环境读取隔离：`config-v2` 仅允许修改 `wopal.dsh.web.enabled` 并始终返回 `restart-required`；`wopal.gateway` 由应用专用管理接口持久化；Desktop 在启动 sidecar 前直读同一全局配置中的 `wopal.execution.shellEnv`。详情按层归属 [WopalSpace Application Domain](./DESIGN-wopalspace.md) 与 [DSH Base](./DESIGN-dsh.md#dependency-closure-and-runtime-ownership)（源码加载机理另见内部资料 [ellamaka-config-mechanism](./references/ellamaka-config-mechanism.md)）。

## Interfaces and Contracts

- **读取面 `GET /config-v2`**：挂载 Instance Context、Workspace Routing 与认证中间件；从引擎内存加载状态直接回答 `effective.ellamaka`（已执行 `$VAR` 替换，与 `/config` 同源）与 `effective.wopal`（包含全局 `dsh.web.enabled` 与当前实例合并后的 `pluginConfig` 原始配置镜像，`$VAR` 保留到消费插件内解析）。
- **窄写入面 `PATCH /config-v2`**：仅接受 `target: "global"`、`updates: [{ key: "wopal.dsh.web.enabled", value: boolean }]` 单条布尔更新；通过 `@wopal/wopalspace` 的受控 JSONC writer 原位修改，保留注释与未知字段并返回 `{ changed, apply: "restart-required" }`。
- **Gateway 管理面**：Workbench 应用管理接口通过 `@wopal/wopalspace` 更新全局 `wopal.gateway` 配置节点并联动 Auth 服务持久化凭据（先校验地址与拉取 `/v1/models`，设置写入失败时尝试恢复旧凭据，恢复成功返回 `could_not_save`，恢复也失败返回 `incomplete_save`；凭据写入失败直接返回 `could_not_save`。读取方拒绝使用与规范地址绑定不一致的凭据）。

## Layered Configuration Assembly

Workbench 管理的 General 实例与 WopalSpace 实例统一从产品内置默认层和用户全局层开始（低 → 高深合并），非 WopalSpace 且非 General 实例保留 OpenCode 兼容链且不继承 Workbench 沙箱默认值：

| Layer | Source | Mutability & Scope |
| --- | --- | --- |
| 产品默认层 | Ellamaka built-in | 只读内存基线，提供 `dsh-adapter.sandbox.enabled: true` 与 `mode: "workspace-write"` 等内存默认值 |
| 用户全局层 | `$WOPAL_HOME/config/settings.jsonc` | General 与全部 Space 共享；`config-v2` 与 `wopal.gateway` 的唯一落盘目标 |
| 空间公共层 | `<space>/.wopal/config/settings.jsonc` | 仅 WopalSpace 加载；本体分发产物，引擎只读并拒写 |
| 空间本地层 | `<space>/.wopal/config/settings.local.jsonc` | 仅 WopalSpace 加载；私有本机覆盖 |
| 运行时覆盖 | Agent frontmatter 与 `OPENCODE_CONFIG_CONTENT` | 按实例合并末端覆盖（详见 [Configuration Contract](./DESIGN.md#configuration-contract)） |

### Plugin Configuration Assembly

引擎在实例与 TUI 配置求值阶段按上述对应层级合并 `wopal.pluginConfig`（插件加载失败不改变已合并的配置态），并在装载时将整张生效表作为必选字段交付给双方插件接口：

- **Server 与 TUI 交付**：Server 通过 `PluginInput.pluginConfig`、TUI 通过 `TuiPluginApi.pluginConfig`（类型均为 `Record<string, Record<string, unknown>>`）交付整表；插件按自身键读取配置并校验，高于插件声明上的内联 `options`。
- **实例级差异规则**：General 目录（含探测失败但路径命中的 `general_tasks`）合并产品默认与用户全局层；非 WopalSpace 且非 General 实例的 `pluginConfig` 为空对象（维持兼容模式）。

## Bootstrap ShellEnv and Global Gateway

- **Desktop 启动前读取**：Desktop Main 按“显式继承环境变量 → shell 恢复值 → 默认 `~/.wopal`”确定唯一 `home`，直读 `<home>/config/settings.jsonc` 的 `wopal.execution.shellEnv`（支持 `inherit`/`allowlist`/`denylist`）并固定写回 `WOPAL_HOME` 供后续目录探测与 sidecar 启动/重启复用（详细边界见 [Desktop Host Environment](./DESIGN-desktop.md#desktop-host-environment)），不等待 Server 且不读取 `wopal.execution.execWritableRoots`。命名开发启动（未打包、`ELLAMAKA_DESKTOP_DEV=1`、`WOPAL_DEV=1` 且注入 `ELLAMAKA_DEV_USER_DATA`）跳过 shell 探测，直接以启动器校验过的绝对 `WOPAL_HOME` 为 `home` 并仍按同一 `shellEnv` 策略筛选继承环境；策略和 Shell 值不能覆盖该 Home 或启动时的 `HOME`/`ZDOTDIR`/`TMPDIR`/`XDG_*`，非法 Home 启动失败；打包版保持原有选择语义。
- **Workbench 沙箱判据**：仅当 `/global/health` 报告 `dsh.tools === "ready"` 且 `effective.wopal.pluginConfig["dsh-adapter"]?.sandbox?.enabled === true` 时提供 DSH 沙箱模式，默认取 `sandbox.mode`。
- **全局 Gateway 连接**：读取全局 `$WOPAL_HOME/config/settings.jsonc` 的 `wopal.gateway`（`baseURL` 仅限 HTTPS 或回环 HTTP，且仅从磁盘 Auth 凭证解析绑定匹配地址的密钥，忽略 `OPENCODE_AUTH_CONTENT` 及空间级覆盖）；保存时先校验并读取候选模型目录，然后在连接锁内协调 Auth 凭据与 JSONC 设置写入；清除连接同时移除设置和凭据。保存后进程内按需刷新，无需重启 Server。

## Data and State Model

| State | Location | Owner | Lifecycle & Rules |
| --- | --- | --- | --- |
| 用户全局产品设置 | `$WOPAL_HOME/config/settings.jsonc` | `@wopal/wopalspace` | 保留注释与未知字段写入；`wopal.dsh.web.enabled` 缺省 `true`，更改需重启生效 |
| 空间配置（公共/本地） | `<space>/.wopal/config/{settings,settings.local}.jsonc` | 本体分发 / 共享服务 | `settings.jsonc` 只读，禁止经引擎或管理接口修改 |
| 生效 `pluginConfig` 视图 | 进程内内存 | Config Engine / TUI Config | 随实例生命周期加载并整表传给插件 |

## Business Rules and Failure Boundaries

- **类型校验失败关闭**：合并阶段 `wopal.pluginConfig` 或其子节点若非纯对象（字符串、数组或 `null`），直接报错并指明文件路径与键名，禁止静默降级为默认值。
- **作用域拒写保护**：对空间公共配置文件、非 `global` target 或未注册的写入键发起 `PATCH /config-v2` 时拒绝写入并保持原文件逐字节不变。
- **状态生效边界**：`wopal.dsh.web.enabled` 磁盘更新返回 `restart-required`，Workbench 以 `/global/health.dsh.web` 为唯一运行时真值，不把配置写入伪装为已启动容器。
- **开发启动的 Home 锁定**：本地（`InstallationLocal`）Runtime 在 `WOPAL_DEV=1` 且显式指定 `WOPAL_HOME` 时，`isWopalHomeLockedAtStartup` 不依赖 Setup 完成状态即锁定该 Home，非规范绝对路径直接拒绝、不回退真实用户 Home。非本地或未显式指定 `WOPAL_HOME` 的开发启动保持原有选择语义（仅 Setup 完成后锁定）。

## References

| Document | Purpose |
| --- | --- |
| `../../../docs/products/wopal-space/DESIGN-config-settings.md` | WopalSpace 两级配置体系与 canonical settings 产品规约 |
| `../../../projects/wopal-cli/docs/DESIGN-config-cli.md` | Wopal CLI 配置呈现与 SDK 消费边界 |
| `../../../.wopal/docs/DESIGN-assembly.md` | 本体装配与空间 `settings.jsonc` 分发契约 |
