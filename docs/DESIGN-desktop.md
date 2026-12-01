# ellamaka-desktop 设计

> **Status**: Active
> **Updated**: 2026-12-01
> **Parent**: `./DESIGN.md`
> **Parent Architecture**: `../../../docs/products/wopal-space/DESIGN.md`
> **Parent Product**: `../../../docs/products/wopal-space/PRD.md`
> **Sibling DESIGNs**:
>
> - `./DESIGN-wopalspace.md` — WopalSpace Setup 与 CorePreparation integration boundary
> - `./DESIGN-onboarding.md` — Renderer 使用的统一 WopalSpace Setup/Onboarding
> - `./DESIGN-ellamaka-sdk.md` — Renderer 的 Public Platform SDK 与 App-private BFF 边界
> - `./DESIGN-logging.md` — Desktop Host Environment bootstrap 的持久诊断与脱敏边界

## Overview and Scope

桌面端让用户在原生窗口里用 Workbench：Electron 主进程管理窗口和本地 sidecar，sidecar 统一管理 Web 与 Desktop 共用的一套 PTY 生命周期。

最需要注意的是生命周期分离：Renderer 刷新只重载界面，已有的终端和 TUI 继续跑；页面或窗口关闭后由 sidecar 在宽限期结束时回收 PTY；应用退出才终止全部子进程。

本文讲 `packages/ellamaka-desktop` 的架构、Host Environment 解析、SidecarSupervisor 与窗口生命周期。Workbench 界面本身归 [Workbench](./DESIGN-workbench.md)，DSH 侧的准备与激活归 [DSH 基础设计](./DESIGN-dsh-base.md)。

## Design Goals

`ellamaka-desktop` 提供稳定的本地桌面运行环境，使 Workbench 的界面生命周期与后台进程生命周期相互独立。Web 与 Desktop 共用 sidecar 的 PTY 断连宽限机制。

- Renderer 刷新只重载界面，已有 TUI 和 Terminal 继续运行。
- Panel 和 Space 主动关闭时立即释放对应 PTY；页面或窗口关闭后由 sidecar 在宽限期结束时回收 PTY。
- 应用退出时，系统终止全部 sidecar 和子进程。
- `ellamaka-app` 同时服务浏览器和桌面端，两种环境共享产品能力与 PTY 生命周期，并分别接入浏览器和 Electron 系统能力。
- 一次 Desktop build 内的桌面包、Engine sidecar、SDK 和 app 使用同一 Ellamaka source commit；OpenCode 只作为选择性 fix/功能的参考来源，不参与 Desktop release identity。

## Package Positioning and Version Baseline

### 包定位

| 包       | 路径                         | 角色                       | 修改规则             |
| -------- | ---------------------------- | -------------------------- | -------------------- |
| 品牌产品 | `packages/ellamaka-desktop/` | 可编辑的 Ellamaka 桌面应用 | 正常开发、修改、定制 |

需要参考 OpenCode 桌面实现时，从 `labs/ref-repos/opencode/packages/desktop` 读取。上游安全修复或兼容修复经评估后手工移植到 `packages/ellamaka-desktop/`。

### 独立复制模式

`packages/ellamaka-desktop` 与 `ellamaka-app` 采用相同的品牌包模式，集中承载 Ellamaka 桌面定制。

| 维度     | 上游 `packages/desktop`                         | `packages/ellamaka-desktop`        |
| -------- | ----------------------------------------------- | ---------------------------------- |
| 包路径   | 参考 `labs/ref-repos/opencode/packages/desktop` | `packages/ellamaka-desktop`        |
| 包名     | `@opencode-ai/desktop`                          | `@wopal/ellamaka-desktop`          |
| 桌面框架 | Electron                                        | Electron，版本由本包依赖与测试决定 |
| 渲染应用 | 参考 `labs/ref-repos/opencode/packages/app`     | `@wopal/ellamaka-app`              |
| 本地服务 | OpenCode node sidecar                           | Ellamaka/WopalSpace node sidecar   |
| 默认界面 | OpenCode 主界面                                 | Ellamaka Workbench `/workbench`    |

### Source 协同与产品版本

`ellamaka-desktop`、`ellamaka-app`、`packages/opencode` 和 JS SDK 在一次 Desktop build 内使用同一 Ellamaka source commit，避免跨源码快照组合。这个 source 一致性不等于产品版本锁步：`ellamaka-desktop` 与外部 `ellamaka-cli` 各自使用独立 SemVer 和 release tag。

Electron 安全修复、生命周期修复和平台兼容修复可以只发布 Desktop patch。共享 Engine/API 变化可能需要协调发布 CLI 与 Desktop；component 版本仍独立。External CLI 与 Desktop 没有 runtime 配对门禁。Host 即使一次选择 CLI + Desktop，也分别验证和提交两个 component；Dormant peer 不参与 Desktop runtime。

## System Architecture

```text
Electron Main Process
├── Window Manager
├── Host Environment Resolver
└── Sidecar Manager
          │ IPC
Electron Preload
          │ allowlisted desktop API
ellamaka-app Renderer
          │ HTTP / WebSocket
Ellamaka node sidecar
├── Native Runtime
│   ├── PTY Session Registry
│   ├── Disconnect Grace Reaper
│   └── PTY / Shell / MCP / LSP processes
└── DSH / Cordis
    ├── Web profile / Browser Terminal
    └── Tools profile / sandbox subprocesses
```

### Electron Main Process

Desktop 固定 Electron 44.11.6。开发依赖和 DSH 运行时闭包都固定 `node-addon-require-builtin` 0.1.10。官方 HMR 需要原生 realm bridge 和 Node 内部模块加载器同时可用。

Main 优先从剪贴板读取 PNG，其次读取 JPEG，向 Renderer 返回 PNG 字节和图片尺寸。剪贴板不可读取或没有可解码的图片时返回空值。右键菜单的「复制链接」通过 Electron 异步剪贴板接口写入纯文本 URL。

Main Process 是桌面应用与本地服务的所有者，负责：

- 创建和管理 BrowserWindow。
- 构造当前 Desktop 运行期唯一的 Host Environment，并显式传给 Ellamaka sidecar。
- 启动、监控和停止 Ellamaka sidecar。
- 执行桌面菜单、文件选择、系统通知、更新和深链接能力。
- 在应用退出时停止 sidecar，使 sidecar finalizer 释放全部 PTY。

### Desktop Host Environment

Desktop Main 为每次应用运行构造一次内存态 **Host Environment**。它代表 Desktop 作为当前登录用户启动本地开发工具时可见的基础环境，并作为 Ellamaka sidecar 的父环境来源。Host Environment 与 Electron Main 自身的 `process.env` 是两个不同概念：解析结果通过显式参数进入 sidecar 创建路径，Main 不依赖把解析结果整体写回进程全局环境来完成进程间传递。

```text
Electron inherited environment
            │
            ▼
   Inherited Environment
            │
    ┌───────┴────────┐
    │                │
 Windows        macOS / Linux
    │                │
    │          login-shell resolver
    │                │
    └───────┬────────┘
            ▼
  确定本次产品根
            │
    读取该根全局设置
            │
  策略合成 Host Environment
            │
            ▼
   createSidecarEnv(...)
            │
            ▼
      Ellamaka sidecar
            │
      Runtime / PTY / DSH
```

平台语义如下：

| 平台          | Host Environment 来源                                      | Shell probe                                                                      |
| ------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Windows       | Electron 从 Windows 登录会话继承的用户环境与系统环境       | 不运行 POSIX login shell；继承环境直接作为 Host Environment 基线                 |
| macOS / Linux | Electron inherited environment + 当前用户 login-shell 环境 | 运行一次有界的 login-shell resolution，以补齐 GUI 启动缺失的 PATH 与普通用户环境 |

POSIX resolver 按以下顺序尝试互不重复的候选 shell：操作系统账号记录中的 login shell、`/bin/zsh`、`/bin/bash`、`/bin/sh`。`$SHELL` 不决定首选候选，避免 GUI inherited environment 中的临时值替代账号真实 login shell。

每个候选使用 interactive login shell 读取环境，stdin 保持关闭，并在用户 Home 下执行。环境输出使用 NUL 分隔和前后 framing marker 提取，因此 shell rc 在 stdout 打印 banner 时不会污染变量解析。probe 注入只服务于读取过程的抑制变量，用于避免自动更新或 tmux autostart 等非终端行为阻塞；这些 probe-only/session-local 变量不进入最终 Host Environment。

每个候选拥有独立的有界 deadline。timeout、abort 或候选失败会终止该 probe 所有的进程组并继续下一个候选；显式 abort 结束本次 resolution。第一个成功候选生成 Shell Environment；全部候选失败时普通变量只使用 Inherited Environment，产品根使用继承值或默认目录，Desktop 继续启动，使环境恢复失败表现为可诊断的降级而不是应用启动失败。

Host Environment 表达当前登录用户实际可用的宿主环境事实。默认兼容模式不根据变量名猜测 Secret，也不维护 Ellamaka 自己的 credential denylist：

- Windows 保留登录会话继承的普通环境，并写入本次有效 `WOPAL_HOME`。
- POSIX 成功读取 login shell 后，默认以该 shell 的完整用户运行环境补齐 Host Environment；shell 的 `PATH` 是 Desktop 发现 `gh`、`pnpm`、`bun`、`python3`、`rg` 等用户工具的权威 PATH。
- Desktop/launcher 自己拥有的 sidecar 启动参数在创建 sidecar 时作为显式 overlay 提供；这一步不改变 Host Environment snapshot 本身，也不承担用户环境的 Secret 分类。
- Desktop 先按显式 inherited `WOPAL_HOME`、同次 shell 结果、产品默认目录的顺序确定绝对产品根，再读取该根的设置并合成普通环境。`WOPAL_HOME` 由产品根显式写入最终环境，保持独立于 mode/list 的导入集合。整个启动与 sidecar 重启复用同次结果。

Desktop 消费 WopalSpace 的全局本机执行配置域中的 shell 环境导入设置。配置只从 `$WOPAL_HOME/config/settings.jsonc` 读取，Space 配置不覆盖它：

```jsonc
{
  "wopal": {
    "execution": {
      "shellEnv": {
        "mode": "inherit",
        "list": [],
      },
    },
  },
}
```

`mode` 有三种语义：

- `inherit`：默认值。保留 Electron Inherited Environment，并导入完整 Shell Environment；`list` 不使用。
- `allowlist`：保留 Inherited Environment，只导入 `list` 匹配的 Shell Environment 变量。
- `denylist`：保留 Inherited Environment，导入除 `list` 匹配项之外的全部 Shell Environment 变量。

`list` 支持精确变量名和结尾为 `*` 的前缀匹配。空列表在 `allowlist` 下表示不额外导入 shell 变量，在 `denylist` 下等同于 `inherit`。被导入的 shell 变量覆盖 inherited 同名值；未导入的普通变量保持 inherited 值。`WOPAL_HOME` 始终使用本次确定的产品根，包括 allowlist=[] 或 denylist 包含 WOPAL_HOME 的情况。

`wopal.execution.shellEnv` 定义本机产品从 login shell 导入宿主变量的共同规则。Desktop 只消费这份规则，不定义第二套 Desktop 私有语义。`wopal.execution` 中的其他执行设置由需要它们的产品入口消费；Desktop 启动环境聚合只消费 `wopal.execution.shellEnv`。这个配置不改变项目 `.env` 的既有加载语义，也不替各 Runtime owner 定义 child-process credential policy。

完整 Host Environment 只存在于当前 Desktop 进程内存中，不序列化为 userData cache 或其他持久文件。若未来需要持久化某个恢复值，其设计使用明确 allowlist，并把该值作为独立配置处理，而不是保存完整环境快照。

Main 启动编排显式持有有效产品根和 Host Environment，并在每次 sidecar 创建或重启时传入。`createSidecarEnv` 的 `DSH_HOME`、Main 的 DSH bootstrap/诊断日志目录和 `registerIpcHandlers.homePath` 都从同一产品根派生。DSH_HOME 为绝对目录。Main 中已初始化的产品路径视图遵守现有 Home 绑定接口与生命周期约束，在相关消费方运行前与该根保持一致。普通 shell 环境保持显式输入，内部函数和参数组织由实现选择。

Native Ellamaka Runtime 与 DSH/Cordis 都运行在这个 sidecar 的父环境之上，因此 Desktop 不为两个核心分别执行第二套 login-shell probe，也不维护两份 Host Environment。Native PTY、Shell、MCP 与 LSP 从 sidecar 宿主环境按各自 Runtime 契约派生子进程；DSH Web 与 Tools profile 同样从该 sidecar 环境起步，并继续使用 DSH 官方 subprocess/environment 契约。DSH 当前的 `subprocess-local` 会在启动 Browser Terminal、shell/tool 子进程前应用自己的 `scrubbedParentEnv()`，再叠加调用方显式 env；其中 `PATH`、Home、locale 与 proxy 类环境继续传递，DSH 自己定义的 credential-shaped 与 `DSH_*` ambient 过滤语义保持由 DSH 拥有。Ellamaka Desktop 不在自身边界内复制、绕过或重写这套 DSH child-env policy。

Sandbox 只负责执行边界和资源限制；它消费调用方交给它的环境，不负责重新读取 login shell、构造 PATH 或初始化用户环境。Desktop Host Environment 因而只定义 Desktop → sidecar 的共同宿主基础环境。Native 与 DSH 下游的 child-env 差异由各自 Runtime owner 保持。

shell resolution 的持久诊断遵循 [`DESIGN-logging.md`](./DESIGN-logging.md) 的 Desktop Bootstrap Records：失败原因可诊断，完整环境、PATH 内容、shell/Home 路径、命令和子进程原始输出保持在日志之外。

### Preload

Preload 暴露最小化、可验证的桌面 IPC 接口。Renderer 通过该接口访问窗口、文件系统、菜单、更新和 sidecar 初始化能力。PTY 生命周期继续使用现有 HTTP 和 WebSocket 契约，Renderer 保持浏览器安全边界。

### ellamaka-app Renderer

Renderer 负责 Workbench 的布局、交互和终端连接。桌面构建使用 `ellamaka-app` 的：

- 根导出与 Provider。
- Vite 插件和 CSS。
- public 静态资源。
- i18n 字典。
- `/workbench` 路由。

Renderer 通过 `PlatformProvider` 获得 `platform: "desktop"`，用于文件选择、菜单、更新和系统集成。PTY 生命周期不按平台分叉，也不通过 User-Agent 推断运行环境。

`ellamaka-app` 在浏览器和 Electron 中使用相同的 PTY 创建、探测、重连和显式删除逻辑。Electron Renderer 只增加桌面平台适配，不维护独立的 PTY 所有权副本。

**桌面快捷键规约**：

- 桌面环境（Electron）中，`Cmd + W` 快捷键受受控拦截保护：允许关闭未钉住的临时 Space Tab 或当前选中的 Panel；**凡处于钉住 (Pinned) 状态的 Tab（包括 General 日常对话 Tab 及已 Pin 的物理 Space Tab）严禁通过 `Cmd + W` 误操作关闭**。

**macOS 窗口标题栏与红绿灯避让规约**：

- 在 macOS Desktop 环境中，`BrowserWindow` 设置 `titleBarStyle: "hidden"` 及 `trafficLightPosition: { x: 12, y: 14 }`。
- `ellamaka-app` 的 Topbar组件必须保持 `flex-col` 结构，将 28px 高度的拖拽占位区 (`workbench-macos-window-chrome`) 放在最上方，Logo 与交互元素放置于下方的 toolbar 容器中，严禁在全局重构中将顶栏平铺混叠导致视觉撞车。

### Ellamaka sidecar

Desktop sidecar 是 **随 Desktop 打包、由 Desktop 管生命周期的 Ellamaka Server host**。它使用与 `ellamaka serve` 相同的 Server composition，而不是另一种 Runtime 或另一套 Onboarding。

Electron Main 只负责 sidecar 的进程生命周期、随机本地端口、本地认证、重启与退出。Ellamaka Runtime 负责 HTTP/SSE/WebSocket、Session、PTY 与 Core activation；WopalSpace integration layer 在同一 Server composition 上挂载 Setup/Onboarding HTTP projection。

Electron Main 以 Host Environment 为基础创建 sidecar env，再叠加 Desktop 自己拥有的本地认证、产品控制值和 Engine 启动参数。Sidecar 因此获得与当前登录用户一致的基础运行环境，同时由 Main 保持 server credential 的最终所有权。

同一份 sidecar env 同时成为 Native Ellamaka Runtime 与 DSH/Cordis 的宿主父环境。只有 DSH Web 官方 PTC `run_code` 使用 Electron 内置 Node 24 Worker，通过受限 `ELECTRON_RUN_AS_NODE` 启动接线调用 DSH 官方 `node-script` 模式；Ellamaka Tools 容器仅提供普通工具，用户无需另装 Node。Native 与 DSH 不分别接收 Desktop IPC 环境副本，也不各自重新探测 login shell；任何 profile 或工具子进程只在这个共同父环境之上执行自己的既有 overlay / child-env 规则。

Sidecar 使用单一 Server Runtime 生命周期。Server listener、基础 Runtime 与 WopalSpace API 就绪后，sidecar 先报告 Server health；Desktop Main 随即创建并显示窗口。Renderer 通过共享 Application Startup Gate 判断 Setup 阶段。Setup 完成时，sidecar 检查自己的 embedded Core Runtime Descriptor，并通过 `CorePreparation` 在后台准备当前 Desktop build 需要的运行资源；Setup 未完成时，Onboarding 在 Space 之后触发可见的 host preparation。DSH Web 与 Tools 是两个独立 profile：Web 是否请求由全局 `wopal.dsh.web.enabled` 决定，Tools 是否请求由 sidecar 进程的 `ELLAMAKA_DSH_TOOLS` 决定。任一 profile 处于 `PREPARING/DEGRADED` 时只影响自身能力，不阻断已经可用的 native Runtime，也不延迟窗口出现。

Renderer 连接同一个 Server：Setup/Onboarding 与 Runtime/WopalSpace 平台能力通过 `@wopal/ellamaka-sdk/http`，Workbench 产品专用 projection/use case 通过 `ellamaka-app` 的 private BFF client。Desktop Main 不维护第二套 Setup 状态机，也不负责产品安装。

一个 sidecar 同时承载非 WopalSpace 与多个 WopalSpace directory instance。每个配置加载和插件创建按 directory 独立检测可选 `wopalSpaceRoot`。空间根与空间内任意子目录共享同一个值；非 WopalSpace instance 保持 OpenCode-compatible capability loading，并使用 WOPAL_HOME 全局配置与能力层。

PluginInput 使用 `wopalSpaceRoot` 接收当前 instance 的空间根。Instruction 使用 Config 的当前模式保持既有兼容行为。Sidecar 的 `process.env` 承载 Desktop Host Environment 与 sidecar-owned 启动参数，不表达当前空间，也不装载 `$WOPAL_HOME/.env` 或空间 `.env`；`.env` 由每次 plugin invocation 的 effective env loader 消费。Shell、PTY、MCP 与 LSP 从 sidecar 宿主环境继续按各自 Runtime owner 的契约派生子进程环境。

PTY Service 是 PTY 生命周期的权威所有者。最后一个 WebSocket subscriber 断开时，服务进入断连宽限期；同一 PTY 在宽限期内重新连接时继续运行，宽限期结束后仍未连接则自动终止。

### Desktop Server / Onboarding / Activation

```text
Electron Main
  -> resolve one Host Environment snapshot
  -> start packaged Ellamaka Server
  -> wait Server health (listener + native Runtime + WopalSpace API)
  -> create and show the window
  -> Renderer connects through public SDK + app-private BFF client
  -> shared Application Startup Gate reads WopalSpace Setup facts
       -> Home unlocked or Setup incomplete: /onboarding
       -> Setup complete: /workbench
sidecar (when Setup is complete, including transition after Onboarding)
  -> resolve DSH profile intent
       -> Web: $WOPAL_HOME/config/settings.jsonc -> wopal.dsh.web.enabled
       -> Tools: ELLAMAKA_DSH_TOOLS
  -> CorePreparation(current embedded build, requested profiles)
       -> shared closure/Home once
       -> prepare requested Web / Tools independently
  -> activate each prepared profile independently
       -> Web failure: keep native Runtime + Tools state unchanged
       -> Tools load failure: keep native Runtime/Native Tools + Web state unchanged
  -> Space materialized
       -> CorePreparation(instance(directory)) for plugin dependencies
```

DSH 的准备进度通过 `core.preparation` 送达 Renderer，profile 终态通过 `/global/health.dsh.web` 与 `/global/health.dsh.tools` 分开表达。Workbench 的 DSH Tab 只消费 `web` 状态，当前 Space 的 `dsh-adapter` 采用只消费 `tools` 状态与该 Space 的 pluginConfig。窗口与原生会话从不等待 DSH。

无版本 Home 的接管由 Desktop 入口在窗口可用之后确认一次。确认面是 Desktop 的窗口级对话框，不是 Onboarding 步骤；Setup 不驱动 CorePreparation。确认后由 sidecar 在排他锁下接管 Home，再挂载 DSH。拒绝则保持 DSH degraded，应用继续可用；Home 未被接管期间，下次启动会再次出现同一确认。

Core readiness 不是是否展示 Onboarding 的唯一条件。Renderer 依据 Setup state 和 machine facts 进入配置阶段或运行阶段。Desktop Main 不读取 `$WOPAL_HOME/.setup/ellamaka.json` 推断 Core，也不实现 closure materializer、Home backup 或 plugin dependency installer。

Desktop build 自己的 embedded Core Runtime Descriptor 决定 DSH manifest/fingerprint 与可用 resources；启动时的全局 Web setting 与 Tools 环境变量只决定本次需要激活哪些 profile。Renderer/request 不能覆盖 descriptor，也不能用 Space 配置启停进程级 profile。

### Product Inventory and Component Status

Desktop Main 只证明自身 embedded ReleaseIdentity、appId/channel、sidecar source 和 Core Runtime Descriptor 一致。External CLI、Wopal CLI 或另一个 Desktop channel 的版本不参与当前 sidecar 启动资格。

产品安装、补齐和更新继续由 Wopal CLI Product / 当前产品 updater 拥有。GUI Onboarding 不调用 private WopalSpace product service，也不安装 Wopal CLI 或 external Ellamaka CLI；需要时只展示当前事实与用户操作指引。

Desktop 自动更新只更新当前 Desktop/channel。

## State Ownership

桌面应用将持久化界面状态、临时运行时状态和后台进程分层管理。

| 状态                                                   | 权威所有者                       | 生命周期                                         |
| ------------------------------------------------------ | -------------------------------- | ------------------------------------------------ |
| Panel 布局、宽度、绑定 Session、directory、PTY ID 提示 | `ellamaka-app` / `localStorage`  | 跨刷新、跨应用启动                               |
| PTY session、subscriber、断连回收计时                  | Ellamaka sidecar                 | 当前 sidecar 运行期                              |
| PTY/TUI 操作系统进程                                   | Ellamaka sidecar                 | 当前 sidecar 运行期                              |
| Directory WopalSpace context                           | Ellamaka sidecar `InstanceState` | 当前 directory instance；空间根和子目录共享 root |
| Desktop Host Environment snapshot                      | Electron Main Process            | 当前 Desktop 运行期；仅内存                      |
| Sidecar 连接凭据                                       | Electron Main Process            | 当前应用进程                                     |

`localStorage` 继续负责 Workbench 布局，并将 PTY ID 作为重连提示保存。Sidecar 的 PTY Session Registry 是进程存活状态的真相源。Renderer 每次使用持久化 PTY ID 前都通过 `ptyManager.ensure()` 探测；2xx 表示存活并复用，明确 404 表示已回收并清除旧 ID，传输失败或非权威响应表示状态未知并保留旧 ID。只有 `dead` 结果才能触发 PTY 重建。

## PTY Disconnect Grace Model

每个 PTY Session 维护当前 WebSocket subscribers 和一个可取消的回收任务。默认断连宽限期为 10 秒。

| 状态      | 进入条件                                       | 行为                                         |
| --------- | ---------------------------------------------- | -------------------------------------------- |
| Connected | 至少一个 subscriber 已连接                     | PTY 正常运行，回收任务保持取消状态           |
| Grace     | PTY 创建后尚未连接，或最后一个 subscriber 断开 | PTY 继续运行并开始 10 秒倒计时               |
| Disposed  | 宽限期结束仍无 subscriber，或收到显式 DELETE   | 终止进程、关闭连接并从 Session Registry 删除 |

新连接进入时取消该 PTY 的回收任务。多个 subscribers 共享同一 PTY 时，只有最后一个连接断开才进入 Grace。

Workbench 对需要继续运行的隐藏 TUI 和收起的 Split Terminal 保持 subscriber 连接。普通视图切换只改变可见性，不让活跃 PTY 进入 Grace。

`directory` 与 Workbench `spacePath` 保持独立。所有 PTY 探测和显式删除请求使用 PTY 创建时的真实 directory。

## Lifecycle Behavior

### 创建 PTY

1. Renderer 请求 sidecar 创建 PTY。
2. Sidecar 返回 `ptyID`。
3. Renderer 将 PTY 绑定到 Panel。
4. Renderer 建立 PTY WebSocket 连接。
5. Sidecar 将连接加入该 PTY 的 subscribers，并取消可能存在的回收任务。

PTY 连接建立后，Renderer 刷新不会改变其后台进程所有权。

### Renderer 刷新

1. Workbench flush 当前布局。
2. 页面生命周期分支保留 PTY ID，不执行 `pagehide` 删除逻辑，也不显示浏览器离开警告。
3. Renderer 和 PTY WebSocket 连接被销毁。
4. Sidecar 在最后一个 subscriber 断开后进入 10 秒 Grace。
5. 新 Renderer 从 `localStorage` 读取布局和 PTY ID 提示。
6. Renderer 使用 `ptyID + directory` 探测已有 PTY。
7. 探测成功后重新建立 WebSocket 连接，sidecar 取消回收任务。
8. 已失效的 PTY 从布局缓存中清除，并按需创建新 PTY。

若第 6 步发生 `Failed to fetch`、超时或其他传输错误，Renderer 保留 PTY ID 和 Panel 布局并继续重连；不得在 sidecar 启动窗口内把未知状态误判为 PTY 已失效。

刷新前后复用同一个 PTY ID 和操作系统进程。

### Panel 或 Space 关闭

1. Renderer 使用真实 directory 请求 sidecar 终止 PTY。
2. Sidecar 确认终止。
3. Renderer 清除 Panel 的 PTY 绑定。

Space 关闭按相同流程处理该空间全部 Panel PTY。

### 桌面窗口关闭

1. BrowserWindow 销毁 Renderer，PTY WebSocket 随之断开。
2. Sidecar 将失去最后 subscriber 的 PTY 置为 Grace。
3. 窗口未恢复连接时，sidecar 在 10 秒宽限期结束后终止对应 PTY。

窗口关闭与浏览器 Tab 关闭共用同一套断连回收语义。Sidecar 通过 WebSocket subscriber 状态完成回收判定，Electron 保持轻量桌面外壳职责。

### 应用退出

1. Main Process 停止本地 sidecar。
2. Sidecar finalizer 终止 Session Registry 中的全部 PTY。
3. Main Process 终止 sidecar 子进程组。
4. Electron 应用退出。

Sidecar 停止是应用级兜底，确保未完成单项清理的进程随应用一起终止。

### Renderer 异常退出

Renderer 崩溃不会立即终止 PTY。Sidecar 将断开的 PTY 置为 Grace，使 Renderer 在宽限期内恢复并重新连接。超过宽限期仍未恢复的 PTY 自动回收。

## Web and Desktop Lifecycle

| 场景              | 浏览器 Workbench       | ellamaka-desktop        |
| ----------------- | ---------------------- | ----------------------- |
| Renderer/页面刷新 | 宽限期内重连并保留 PTY | 宽限期内重连并保留 PTY  |
| 浏览器 Tab 关闭   | 宽限期结束后回收 PTY   | 不适用                  |
| Panel/Space 关闭  | 立即终止对应 PTY       | 立即终止对应 PTY        |
| 桌面窗口关闭      | 不适用                 | 宽限期结束后回收 PTY    |
| 应用退出          | 不适用                 | 终止全部 PTY 和 sidecar |

两种环境共享 `PtyManager` 的创建、探测、重连和显式删除能力，也共享 sidecar 的断连宽限机制。Electron 只提供桌面外壳和 sidecar 生命周期。

## Sidecar Integration

桌面构建通过 `packages/opencode/script/build-node.ts` 生成 node runtime。Electron 构建将该 runtime 作为 Main Process 可加载的 sidecar 模块。

Sidecar 启动环境遵循 Ellamaka 路径和配置体系：

- 使用 `~/.wopal/` 下的配置、数据、缓存和状态目录。
- 加载 Ellamaka 品牌配置与 WopalSpace 能力。
- 挂载 Workbench App BFF 所需的 Session Tree / creation locations / Session provision / DSH embed private API。
- 保持 `x-opencode-directory`/directory query 的实例路由契约。
- 在 PTY 创建后启动首次连接宽限任务。
- 在 PTY 最后一个 subscriber 断开时启动 10 秒回收任务，在重新连接时取消任务。
- 在收到显式 PTY DELETE 或 Instance finalizer 执行时立即终止进程。
- 禁用 sidecar 自身的嵌入式 Web UI，由 Electron Renderer 提供界面。

Main Process 只检查 sidecar 的 Server health，确认 listener/认证可连接。Renderer 通过公开 SDK 读取 Setup plan 与 Runtime/Core 状态，并通过 app-private BFF client 取得 Workbench 产品投影，据此显示 GUI Onboarding 或 Workbench。

Sidecar 生命周期由 `SidecarSupervisor`（[SidecarSupervisor State Machine](#sidecarsupervisor-state-machine)）管理，提供自动重启、退避策略和状态广播。Main Process 不再直接调用 `spawnLocalServer`，而是通过 Supervisor 的 `start()`/`stop()`/`restart()` 接口控制 sidecar。

## Security Boundaries

- BrowserWindow 启用 context isolation，Renderer 不启用 Node integration。
- Preload 只暴露明确允许的 IPC 方法。
- Sidecar 只监听 loopback，并使用每次启动生成的认证凭据。
- 认证凭据由 Main Process 持有，不写入 `localStorage`。
- PTY 探测、重连和删除继续经过现有认证与 directory 路由边界。
- 应用退出由 Main Process 统一终止 sidecar 和子进程组。

## Brand and Desktop Identity

桌面应用使用 Ellamaka 独立身份：

- 产品名称、可执行文件名和安装包名称使用 Ellamaka。
- App ID、协议、用户数据目录和日志目录与 OpenCode 隔离。
- 图标、菜单、窗口标题、通知和更新界面使用 Ellamaka 品牌资源。
- Deep Link 使用 Ellamaka 自有协议并由 Main Process 路由到 Workbench。
- 更新源、签名和发布渠道由 Ellamaka 分发体系管理。

品牌值集中定义并由构建层消费，Renderer 和 Main Process 不分散硬编码用户可见品牌。

## Verification Contract

桌面实现满足以下行为：

1. Electron 启动后连接 packaged Ellamaka Server；Setup 已完成时进入 `/workbench`，未完成时进入统一 GUI Onboarding。DSH/Core 附加能力的 preparing/degraded 状态按能力显示，不把整个 Server 分成 Bootstrap/Full 两阶段。
2. 本地 sidecar 使用 Ellamaka/WopalSpace 配置启动。
3. TUI 和 Terminal 可以创建、输入、输出和调整尺寸。
4. Renderer 刷新后 PTY ID 和操作系统 PID 保持不变。
5. 刷新不会创建重复 PTY。
6. Panel 关闭后对应 PTY 进程消失。
7. Space 关闭后该空间全部 PTY 进程消失。
8. 浏览器 Tab 或桌面窗口关闭后，失去全部 subscribers 的 PTY 在宽限期结束时消失。
9. 应用退出后 sidecar 和全部子进程消失。
10. 多目录 Panel 的 PTY 删除始终路由到各自真实 directory。
11. Renderer 异常退出并恢复后能够重新连接仍然存在的 PTY。
12. 浏览器版 Workbench 与桌面版共享断连宽限和显式删除语义。
13. 多个 subscribers 连接同一 PTY 时，单个连接断开不会启动回收。
14. 显式 DELETE 不等待宽限期，立即终止 PTY。
15. PTY 创建后始终在宽限期内建立第一个 subscriber；连接未建立时自动回收。
16. TUI 视图隐藏或 Split Terminal 收起超过宽限期后，PTY 仍保持运行。

## Upstream Relationship

参考实现从 `labs/ref-repos/opencode/packages/desktop` 读取，按人工 review 选择性 cherry-pick 或移植：

- Electron 安全更新保持优先级，并通过完整桌面回归验证。
- bug fix 按依赖、接口和行为逐项移植。
- 需要的功能先按 Ellamaka Desktop/Engine contract 评估，再吸收必要部分，不进行整体上游合并。

包级 `AGENTS.md` 维护开发命令、测试方式、生命周期规则和上游参考规则。品牌差异与分发身份见 [Brand Identity](./DESIGN.md#brand-identity) 与 [Distribution](./DESIGN-distribution.md)，本文件维护桌面架构和运行时行为。

## SidecarSupervisor State Machine

`SidecarSupervisor`（`packages/ellamaka-desktop/src/main/sidecar-supervisor.ts`）是 Main Process 中 sidecar 运行时的真相源。它替代了 `server.ts` 中 `spawnLocalServer` 的一次性 Promise，提供完整的 sidecar 生命周期管理。

### 状态定义

| 状态         | 含义                                                    |
| ------------ | ------------------------------------------------------- |
| `starting`   | 正在启动 sidecar 进程，等待 Server health 通过          |
| `ready`      | Server 可连接；不表示所有附加能力 READY 或 Setup 已完成 |
| `lost`       | Sidecar 进程退出或启动失败，等待自动重试                |
| `restarting` | 正在执行自动重启（spawn 新进程）                        |
| `failed`     | 连续 3 次重启失败，停止自动重试                         |
| `stopped`    | 应用退出或用户主动停止，不触发自动重启                  |

### 状态转换

```
starting → ready     (spawn 成功 + Server health 通过)
starting → lost      (spawn 失败)
ready → lost         (sidecar 进程退出)
lost → restarting    (退避延迟后自动重试)
restarting → ready   (重启成功)
restarting → lost    (重启失败，继续重试)
restarting → failed  (连续 3 次失败)
failed → starting    (用户手动重试)
* → stopped          (应用退出 / 用户停止)
```

### 串行化

所有 `start()`、`restart()`、`stop()` 操作通过内部 Promise 链串行化。同一时刻最多一个 spawn 操作。并发调用自动合并到同一操作队列。

### Terminal Reason

用户主动停止、安装更新、应用退出时设置 terminal reason（`user`/`update`/`quit`）。terminal reason 设置后，sidecar 退出不触发自动重启。

### 接口

```ts
class SidecarSupervisor {
  getState(): SidecarRuntimeState
  subscribe(listener: (state: SidecarRuntimeState) => void): () => void
  start(): Promise<void>
  restart(reason: SidecarTerminalReason | "auto"): Promise<void>
  stop(reason: SidecarTerminalReason): Promise<void>
  waitForReady(): Promise<SidecarRuntimeState>
}
```

## IPC Allowlist and Preload

### 新增 IPC 通道

| 通道                | 方向                     | 用途                                |
| ------------------- | ------------------------ | ----------------------------------- |
| `get-sidecar-state` | Renderer → Main (invoke) | 获取当前 SidecarRuntimeState        |
| `restart-sidecar`   | Renderer → Main (invoke) | 用户手动重启 sidecar                |
| `sidecar-state`     | Main → Renderer (send)   | Supervisor 状态变化时广播到所有窗口 |

### Preload API

```ts
// ElectronAPI 新增方法
getSidecarState: () => Promise<SidecarRuntimeState>
onSidecarState: (cb: (state: SidecarRuntimeState) => void) => () => void
restartSidecar: () => Promise<void>
```

`onSidecarState` 返回 unsubscribe 函数，与现有 `onMenuCommand`、`onDeepLink` 等保持一致的取消订阅模式。

### awaitInitialization 兼容

`awaitInitialization` 只等待 SidecarSupervisor 进入 `ready`（Server 可连接），不表示 Setup 或 DSH 等附加能力已经 READY。Renderer 挂载后通过 `onSidecarState` 持续订阅 sidecar 生命周期，并通过 Onboarding/health API 获取 Core 与初始化状态。

### 凭据保护

`SidecarRuntimeState.connection` 包含 `password`。Preload 不写 `localStorage`，凭据只在 Main/Preload/Renderer 内存中传递。

## Restart Policy and Backoff

### 退避参数

| 参数             | 值           |
| ---------------- | ------------ |
| 退避序列         | 1s → 2s → 5s |
| 最大连续失败次数 | 3            |
| 稳定窗口         | 60s          |

### 退避行为

- Sidecar 退出后立即进入 `lost` 状态，attempt 计数 +1
- 按 `backoffMs[attempt-1]` 延迟后进入 `restarting`，spawn 新进程
- 重启成功 → `ready`，attempt 清零
- 重启失败 → `lost`，继续下一次退避
- 连续 3 次失败 → `failed`，停止自动重试
- Sidecar 稳定运行 60s 后 attempt 清零（稳定窗口重置）

### 用户手动重试

`failed` 状态下用户可通过 `restartSidecar()` 手动重试。手动重试重置 attempt 计数器，清除 terminal reason。

## Sidecar Generation and PTY Recovery

### generation 概念

每次 sidecar 成功 spawn（Server health 通过）时，`SidecarSupervisor` 的 generation 计数器 +1。generation 通过 `SidecarRuntimeState` 传递给 Renderer，并注入到 `ServerConnection.Sidecar.generation` 字段。

### sidecar 连接身份变化

Desktop 的选择键保持稳定别名 `sidecar`，不能用于判断 sidecar 是否重启。`ServerConnection.key(server.current)` 对实际 sidecar 连接使用 `{url}#gen{N}` 格式。Renderer 在 `lost` / `restarting` 期间保留最后一次 ready 连接及其 generation；只有新的 ready generation 到达后，Workbench 才观察到连接身份变化并触发连锁反应：

1. `workbench-sidecar-cleanup.tsx` 的 `createEffect` 监听到实际连接身份变化（跳过首次）
2. 调用 `WorkbenchActions.clearAllPtyForServerChange()`
3. 清空所有 Panel 的 `tuiPtyId`/`termPtyId`/`splitPtyId`
4. TUI 视图切回 Chat
5. Split Terminal 关闭
6. `ptyManager` 内存引用清理
7. 显示一次性诊断提示："Sidecar restarted — PTY sessions have been reset"

### 三种场景对比

| 场景             | generation 变化 | PTY 行为                                    |
| ---------------- | --------------- | ------------------------------------------- |
| Sidecar 崩溃重启 | 是              | 立即清理所有 PTY 状态，TUI→Chat，Split 关闭 |
| SSE 断线重连     | 否              | 保留 PTY，10s Grace 内重连复用              |
| Renderer 刷新    | 否              | 保留 PTY，10s Grace 内重连复用              |

### 不自动恢复

PTY 清理后不自动创建 Session 或 PTY 伪装恢复。用户点击 TUI/Terminal 后按正常 Action 创建新 PTY。Session 绑定和草稿保留。

## Onboarding Startup Behavior

Desktop 没有独立 Onboarding lifecycle，也没有独立 Onboarding backend。`ellamaka-app` 同时包含 `/onboarding` 与 `/workbench`。

```text
Desktop cold start
  -> start packaged Ellamaka Server
  -> show neutral startup surface while Renderer reads WopalSpace Setup facts through @wopal/ellamaka-sdk/http
       Setup incomplete -> /onboarding
       Setup complete   -> /workbench
  -> Setup incomplete: Onboarding runs host preparation after Space
  -> Setup complete: sidecar prepares and activates requested profiles
```

`$WOPAL_HOME/.setup/ellamaka.json` 由 private `@wopal/wopalspace/setup` 管理。Desktop Main 不拥有或清除该状态。某个 Space 的 plugin dependency 变化只影响该 instance。

### Startup Product Identity

Desktop 在 sidecar 前校验自身 `resources/release-identity.json` 的 product/version/channel 与 app/内嵌 sidecar 一致。基础 HTTP、Core 与 Onboarding 不因 external CLI 或 Wopal CLI 缺失而停止。

启动 DSH 前，packaged sidecar 的 Core Preparation 从自身 embedded build identity 读取 closureVersion；Renderer/Desktop Main 不传也不能覆盖它。其他 CLI/Desktop 安装只有在自己真正启动时才参与 Home version check。多个 release 可以留在同一台机器上，旧版本不会在较新版本已接管 Home 后继续打开它。

自动更新继续校验当前 Desktop channel 的 target identity/平台/SemVer。更新后的 DSH Home 版本检查与备份由 Runtime 独立执行。

## Business Rules and Failure Boundaries

- **网络日志降级**：macOS 上 Chromium 使用应用数据目录创建网络日志临时文件。网络日志启动失败时，Desktop 记录错误并继续启动 sidecar 和窗口。
- **Host Environment 降级与零持久化**：POSIX login-shell 全部候选失败时，普通变量降级为 Electron 继承环境、`WOPAL_HOME` 按继承值或默认路径确定，应用正常启动且不持久化完整环境变量快照到磁盘。
- **Sidecar 启动与连续失败止损**：`SidecarSupervisor` 对 `start()`、`restart()`、`stop()` 串行排队；连续 3 次重启失败进入 `failed` 终态停止自动重试，必须由用户显式触发 `restartSidecar()` 重置计数；设置了 `user`/`update`/`quit` 终态原因后退出不触发重启。
- **Transport 异常不误杀 PTY**：`ptyManager.ensure()` 遇到网络超时或传输失败时保持 `unknown` 状态并保留原 PTY ID；仅收到明确 404 或观测到新 sidecar `generation` 变化后才清除旧 PTY 绑定并触发状态复位提示。
- **桌面窗口关闭保护**：处于钉住（Pinned）状态的 Tab 禁止通过 `Cmd + W` 关闭。
