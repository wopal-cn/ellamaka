# Ellamaka — Config Consumption

> **Status**: Active
> **Updated**: 2026-12-02
> **Parent**: `./DESIGN.md`
> **Parent Architecture**: `../../../docs/products/wopal-space/DESIGN.md`
> **Parent Product**: `../../../docs/products/wopal-space/PRD.md`
> **Sibling DESIGNs**:
>
> - `../../../docs/products/wopal-space/DESIGN-config-settings.md` — 产品级两级配置体系与 canonical settings
> - `../../../projects/wopal-cli/docs/DESIGN-config-cli.md` — CLI 呈现与 SDK 消费
> - `../../../.wopal/docs/DESIGN-assembly.md` — 本体装配：空间 `settings.jsonc` 的分发契约
>
> **Scope**: Ellamaka 对三层 canonical settings 的读取合并、`wopal.pluginConfig` 整表交付、`config-v2` 窄写面及宿主机启动环境配置消费。

## Overview and Scope

Ellamaka 按固定顺序把产品内置默认值、用户全局配置、空间公共配置和空间本地配置合并成一份实例配置，交给 Server 插件和 TUI 插件，并通过 `config-v2` HTTP 接口对外给出只读视图，以及一个受控的 `wopal.dsh.web.enabled` 全局写面。

最需要注意的是写入边界：`config-v2` 只接受这一个 key 的全局布尔写入，其他写入路径一律拒绝，实现细节归 [WopalSpace Application Domain](./DESIGN-wopalspace.md)。

本文讲三层合并的优先级、`wopal.pluginConfig` 的整表交付与类型校验、`config-v2` 的窄读写面，以及宿主启动前直读全局 `wopal.execution.shellEnv` 的约束。DSH 原生 `cordis.patch.yml` 的生命周期归 [DSH 基础设计](./DESIGN-dsh-base.md)；完整多键写入与图形设置面板属于提案方向。

## Reading: Product Defaults + User Global + Space Override

Workbench General 与 WopalSpace Instance 从 Ellamaka 产品默认值和用户全局设置开始；WopalSpace Instance 再叠加空间覆盖（低 → 高）。其它 OpenCode-compatible 非 WopalSpace Instance 继续使用兼容配置链，不自动采用 Workbench 的内部沙箱默认值：

| 层级           | 来源                                        | 性质                                             |
| -------------- | ------------------------------------------- | ------------------------------------------------ |
| 产品默认层     | Ellamaka built-in                           | 不落盘，不占来源标签                             |
| 用户全局层     | `$WOPAL_HOME/config/settings.jsonc`         | Workbench General 与所有 Space 共享的用户默认值  |
| 空间层（公共） | `<空间>/.wopal/config/settings.jsonc`       | 仅 Space；只读，本体装配物化的默认值，随本体流转 |
| 空间层（本地） | `<空间>/.wopal/config/settings.local.jsonc` | 仅 Space；共享服务写，本机私有覆盖（Git 忽略）   |

之后叠加 agent frontmatter 与 `ELLAMAKA_CONFIG_CONTENT` 内联覆盖（见 [DESIGN.md](./DESIGN.md#configuration-contract)）。深合并，后加载者覆盖。

**空间公共层是只读的**：它是本体维护人员经 Git 分发的默认配置，引擎不写它，也不接受任何针对它的写入请求。

### Plugin Configuration Assembly

引擎按当前 Workbench Instance 的层级合并 `wopal.pluginConfig`，并将结果留在实例的内存配置状态中。General 合并产品默认与用户全局两层；Space 在同一基线上继续合并 public / local 两层。配置合并独立于插件装载：插件缺席或装载失败，不改变已经得到的生效配置。

插件装载时，引擎把整张生效表经 `PluginInput.pluginConfig`（fork `packages/plugin` 契约字段，类型 `Record<string, Record<string, unknown>>`）交给插件，插件按自身配置键自取条目；引擎不解析插件身份、不按身份切片。`pluginConfig` 对插件条目内联 options 的同名配置具有更高优先级；内联 options 保持原有兼容性。插件校验自己的行为配置，装载失败由插件装载链报告，不以默认配置掩盖失败。插件不读配置文件，只消费引擎交付的条目。

TUI 插件走同一契约的另一条装载链：TUI 配置链与 Server 使用相同的 General / Space 层级规则合并 `wopal.pluginConfig`，运行时装配 TUI 插件时把同一张生效表经 `TuiPluginApi.pluginConfig`（类型与 `PluginInput.pluginConfig` 一致）整表交付，TUI 插件按自身配置键自取并校验，同样不读配置文件。内联 mount options 保持为兼容 fallback，`pluginConfig` 优先。

`pluginConfig` 是两个契约类型上的必选字段。General task 目录在空间探测失败时仍保留产品默认与用户全局层；其它非 WopalSpace Instance 保持兼容空表语义。General/Space 没有任何显式 `wopal` 段时仍保留产品内置默认表。漏传会在类型检查阶段直接报错，避免运行时静默退回 `undefined`。

## Config Surface and Bootstrap Consumption

Workbench 经引擎 HTTP 配置面获取生效配置，供权限选择器与产品设置消费。读面由引擎从自己的加载状态直答，不经 CLI；既有 `/config` 端点维持 Ellamaka 运行时视图，不扩展。`config-v2` 的持久写入调用 private `@wopal/wopalspace` 的受控 settings writer，HTTP handler 不直接编辑 JSONC。

本机启动前必须使用的执行环境事实直接来自同一 canonical 全局文件 `$WOPAL_HOME/config/settings.jsonc`。Desktop Main 先按显式继承值、同次 shell 恢复值、产品默认目录的顺序确定本次产品根，再从该根读取 `wopal.execution.shellEnv`；普通变量按策略合成，WOPAL_HOME 作为产品启动参数固定写入。Main 的目录消费方和 sidecar 启动/重启显式复用同一结果，详细合同见 [Desktop Host Environment](./DESIGN-desktop.md#desktop-host-environment)；该 bootstrap read 不等待 Server 或 `config-v2`，也不创建 Desktop 私有配置源。`wopal.execution.execWritableRoots` 当前由需要本机 exec sandbox 的产品入口消费，Desktop Host Environment 聚合不读取它。

```typescript
// 读——引擎直接从自己的加载状态回答，不走 CLI
HttpApiEndpoint.get("configGet", "/config-v2", {
  query: WorkspaceRoutingQuery,
  success: described(ConfigV2ReadResponse, "Effective configuration read surface"),
})

HttpApiEndpoint.patch("configUpdate", "/config-v2", {
  query: WorkspaceRoutingQuery,
  payload: {
    target: "global",
    updates: [{ key: "wopal.dsh.web.enabled", value: boolean }],
  },
  success: { changed: boolean, apply: "restart-required" },
})
```

响应形状：

```jsonc
{
  "effective": {
    "ellamaka": {
      /* 实例合并后的引擎配置，与 /config 同源同值 */
    },
    "wopal": {
      "dsh": {
        "web": { "enabled": true },
      },
      "pluginConfig": {
        /* 三层合并后的插件行为配置表 */
      },
    },
  },
}
```

- 端点挂实例作用域中间件（Instance Context + Workspace Routing + Authorization），两种运行模式通用。`effective.wopal.dsh.web.enabled` 始终来自用户全局 `$WOPAL_HOME/config/settings.jsonc`，缺省为 `true`，不读取 Space override；`effective.wopal.pluginConfig` 继续按当前 Instance 的配置链求值：General 为“内置默认 + 用户全局”，Space 为“内置默认 + 用户全局 + Space public + Space local”，其它非 WopalSpace Instance 保持兼容链。
- `effective.ellamaka` 与 `/config` 同源同值（`$VAR` 已在加载时代换）；`effective.wopal.pluginConfig` 为配置文件镜像，`$VAR` 不代换，引用解析发生在消费方插件内部。
- `PATCH /config-v2` 当前只接受 `target="global"` 的 `wopal.dsh.web.enabled` 布尔写入。writer 保留 JSONC 注释、未知字段与其他 Wopal 配置；不支持的 key 或 Space target 明确拒绝。成功写入只改变下次 Server/sidecar 启动的 Web profile 意图，因此返回 `restart-required`。
- DSH Web Tab 的运行时显隐只认 `/global/health.dsh.web`，不直接把磁盘修改伪装成已生效 runtime 状态。Workbench Settings 可以在写入后提示并触发现有的 Local Server 重启入口。
- General 与 Space 使用同一套沙箱采用判据：沙箱选择器只在 `dsh.tools=ready` 且当前 Instance 的 `effective.wopal.pluginConfig["dsh-adapter"].sandbox.enabled === true` 时提供 DSH 模式；默认模式取 `sandbox.mode`。Tools profile 加载失败时使用 Native Tools，单次 DSH 工具调用失败不改变 profile 状态或触发 Native 重试。
- 更广泛的多 key、global/space mutation、来源标签、reset-key 与 DSH native 配置投影不属于当前 `config-v2` 窄写面。

## Global Gateway Connection

Workbench 的应用管理面读写 `$WOPAL_HOME/config/settings.jsonc` 的 `wopal.gateway`。这个对象保存 API 基础地址 `baseURL` 与认证方式 `auth`。设置缺失时没有 Gateway 连接。地址限定 HTTPS 或回环 HTTP。API key 存于 Auth 服务，`metadata.baseURL` 必须匹配规范化后的设置地址。全局以外的配置覆盖和 `OPENCODE_AUTH_CONTENT` 不参与连接解析。

保存操作先验证组合并读取模型目录，再协调凭据和 JSONC writer。writer 保留注释及其他字段。设置写入失败时尝试恢复先前凭据，恢复失败时返回未完成诊断。连接解析拒绝缺失或绑定地址不匹配的凭据。清除时移除设置与凭据。解析和目录刷新在进程内按需运行，无需重启 Server。

## Business Rules and Failure Boundaries

- **输入形状失败关闭**：合并阶段 `wopal.pluginConfig` 的值必须是对象，字符串、数组或 `null` 视为配置错误，合并失败并报出文件路径与键名；禁止静默跳过并退回默认值，以免掩盖配置语法错误。
- **只读与作用域拒绝**：对 Space 公共层 `<space>/.wopal/config/settings.jsonc`、非 `global` target 或未注册键名发起 `PATCH /config-v2` 写入时，受控 writer 必须明确拒绝并保持原文件逐字节不变。
- **热生效边界**：`wopal.dsh.web.enabled` 的磁盘修改不即时挂载或卸载运行中的 Web profile，必须重启 Server/sidecar 后在新生命周期生效；`wopal.pluginConfig` 仅在配置加载/重载周期向插件交付。

## References

| Document                                  | Purpose                                    |
| ----------------------------------------- | ------------------------------------------ |
| `references/ellamaka-config-mechanism.md` | 引擎配置加载与合并的现状机制（代码级参考） |
