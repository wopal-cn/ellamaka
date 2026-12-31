---
name: Ellamaka AGENT RULES
description: Ellamaka 长期有效的架构边界、实施、日志与验证规则
maintenance: 仅当长期有效的 Agent 工作边界、命令或门禁改变时维护；不记录一次性任务、实现事实或故障记录。维护本文件须遵循 space-master 的 agent-rules 维护规范。
---

# Agent Development Rules

## Canonical References

- [DESIGN](docs/DESIGN.md) 是现态行为与详细架构契约的权威来源；子设计按任务需要阅读，完整索引由 DESIGN.md 维护。
- 文档规则：[docs/AGENTS.md](docs/AGENTS.md)。
- 改动任何 package 或子目录时，都必须同时遵循距离该路径最近的 `AGENTS.md`；下级规范只细化本项目规则，不能替代父级 Testing/TDD、安全、日志或评审要求。
- 本文件保留实施与验证时必须照做的稳定规则；详细数据模型、流程和接口以对应 DESIGN 为准，但本文件的规则不因 DESIGN 有描述而省略。

## Architecture and Directories

Ellamaka 由 Runtime、Server 组合宿主、private WopalSpace 应用服务和官方 App BFF 组成。Server 可在同一宿主挂载 Public Platform API 与 App-private BFF；底层 Runtime 不依赖 WopalSpace 或 App BFF。Browser/Desktop 的平台能力通过公开 SDK，官方 App 投影通过 app-private generated client；Wopal CLI 拥有 Product 管理。架构边界见 DESIGN；当前 filesystem map 只列已存在路径。

| 路径                                                                                                                         | 模块职责                                                                                                                           | 本地规则                              |
| ---------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| packages/ellamaka-core/                                                                                                      | 共享产品原语，包括路径、进程、文件与日志能力                                                                                       | —                                     |
| packages/opencode/src/cli/                                                                                                   | Ellamaka CLI 入口、命令路由和 TUI 启动                                                                                             | ./packages/opencode/AGENTS.md         |
| packages/opencode/src/config/、packages/opencode/src/plugin/                                                                 | 配置求值与插件装配                                                                                                                 | ./packages/opencode/AGENTS.md         |
| packages/opencode/src/server/                                                                                                | Server 组合、Root/Instance API、HTTP 与事件连接；WopalSpace handler 集成位于 routes/instance/httpapi/                              | ./packages/opencode/AGENTS.md         |
| packages/opencode/src/session/、packages/opencode/src/agent/、packages/opencode/src/permission/、packages/opencode/src/tool/ | Runtime 会话、Agent、权限评估与工具执行                                                                                            | ./packages/opencode/AGENTS.md         |
| packages/opencode/src/workbench/                                                                                             | Server 侧 Workbench 组合，连接 Runtime 与 Space 数据                                                                               | ./packages/opencode/AGENTS.md         |
| packages/ellamaka-cordis/                                                                                                    | DSH 闭包加载、Cordis 生命周期与 profile Bridge                                                                                     | ./packages/ellamaka-cordis/AGENTS.md  |
| packages/sdk/js/                                                                                                             | 公开 Runtime/WopalSpace contract 与生成 client                                                                                     | —                                     |
| packages/ellamaka-app/                                                                                                       | Browser/Desktop 共用的 Onboarding/Workbench 界面，以及 Official App BFF contract/client 的 owner                                   | ./packages/ellamaka-app/AGENTS.md     |
| packages/ellamaka-desktop/                                                                                                   | Electron 原生壳层与 Server sidecar 生命周期                                                                                        | ./packages/ellamaka-desktop/AGENTS.md |
| packages/ellamaka-brand/                                                                                                     | 品牌常量、WopalSpace 标记检测与 Wopal 安装路径守卫                                                                                 | ./packages/ellamaka-brand/AGENTS.md   |
| packages/ellamaka-release/                                                                                                   | CLI/Desktop 产品构建、identity 与发布                                                                                              | ./packages/ellamaka-release/AGENTS.md |
| packages/ellamaka-devtools/ | 仓级开发、验证、测试编排和契约生成；产品包不得依赖 @wopal/ellamaka-devtools | — |
| packages/effect-drizzle-sqlite/                                                                                              | 通用 Drizzle + Effect + SQLite 适配器                                                                                              | ./packages/effect-drizzle-sqlite/AGENTS.md |
| packages/wopalspace/                                                                                                         | private WopalSpace 应用服务：Setup、Ontology 与基础 Space 业务，对外只经 Public Platform SDK 暴露                                  | ./packages/wopalspace/AGENTS.md       |
| packages/plugin/                                                                                                             | 公开插件 contract（`@wopal/ellamaka-plugin`）                                                                                      | ./packages/plugin/AGENTS.md           |
| scripts/                                                                                                                     | 只放面向用户的便利脚本：构建、开发、发布、调试。每个脚本必须在 `scripts/README.md` 登记。CI 门禁、测试工具等代码归属于拥有它的 package。脚本是轻量便利工具，经代码评审与目标平台手动冒烟验证，不配自动化测试；需要自动化测试的逻辑归所属 package 的代码。 | —                                     |

快速判断边界时保留以下事实：

- Space 配置和 Runtime instance 按请求 directory 隔离；进程级环境变量不代表多目录 Server 的当前 Space。
- 能力发现不等于 Agent 执行授权；配置读取或被动 Workbench 查询也不等于启动目录 Runtime。
- 当前实际启动 Runtime 的 Ellamaka build 负责准备自己的运行资源，不扫描或预热机器上的其他产品；ellamaka run 保持 native-only，DSH 关闭。

- 涉及 Ellamaka 开发环境操作、调试或验证时，加载 [ellamaka-dev](.agents/skills/ellamaka-dev/SKILL.md)，先确认目标 Home、空间、源码工作树和实际监听地址。

## Development Commands

| Scenario                   | Command                                                         | When                                    |
| -------------------------- | --------------------------------------------------------------- | --------------------------------------- |
| Lint                       | bun run lint                                                    | 修改代码后                              |
| 格式化检查                 | bun run format:check                                            | 修改任何可格式化文件后                  |
| CSS 检查                   | bun run --cwd packages/ellamaka-app lint:css                    | 修改 CSS 后                             |
| Full typecheck             | bun run typecheck                                               | TypeScript 改动后                       |
| Test isolation gate        | bun run check:test-isolation                                    | 修改任何测试/fixture/preload/测试配置后 |
| Cross-package unit tests   | bun run test:unit                                               | 全仓 unit 编排                          |
| Cross-package integration  | bun run test:integration                                        | 全仓 integration 编排                   |
| Cross-package e2e          | bun run test:e2e                                                | 全仓 e2e 编排                           |
| opencode unit tests        | bun run test:unit（在 packages/opencode/）                      | Runtime 单元测试                        |
| opencode integration tests | bun run test:integration（在 packages/opencode/）               | Server/跨模块集成变化                   |
| App unit tests             | bun run test:unit --force-exit（在 packages/ellamaka-app/）     | 前端逻辑变化                            |
| App boundary check         | bun run check:workbench-boundaries（在 packages/ellamaka-app/） | Workbench 目录变化                      |
| Desktop tests              | bun run test（在 packages/ellamaka-desktop/）                   | Desktop 主进程/渲染器变化               |
| Development entry          | ./scripts/dev.sh help                                           | GUI、TUI、Server 联调                   |
| 本地 CI 复刻（macOS）      | scripts/ci/verify.sh full                                                | 依赖 nightly CI 前的本地验证            |

包内测试从所属 package 执行；仓库根只用于上表明确列出的跨包编排与全仓门禁。完整命令和制品验证方式看各包规范与脚本 help。

用 `scripts/ci/verify.sh --list` 选能证明本次改动的最小层；`bun run ci:local` 是准备依赖和浏览器的兼容命令。详见 [验证分层与执行环境](#verification-layers-and-execution-environments)。

## Quality Gates

| 门禁          | 命令                                                                                             | 阻断条件                            |
| ------------- | ------------------------------------------------------------------------------------------------ | ----------------------------------- |
| 格式与 lint   | `bun run lint`、`bun run format:check`                                                           | 新增诊断、baseline 变动或格式不符   |
| 类型检查      | `bun run typecheck`                                                                              | 类型错误                            |
| 单元测试      | `bun run test:unit`                                                                              | 任一失败                            |
| 集成测试      | `bun run test:integration`                                                                       | 任一失败                            |
| 端到端测试    | `bun run test:e2e`                                                                               | 任一失败                            |
| 测试隔离      | `bun run check:test-isolation`                                                                   | 新增违规                            |
| 构建与打包    | `./scripts/build.sh cli`、`./scripts/build.sh desktop`                                                                               | 构建或打包失败                      |
| 文档一致性    | `python3 ../../.wopal/skills/dev-doc-master/scripts/verify-docset.py docs --main DESIGN.md --strict --check-sync --base origin/main` | DESIGN 与已验证行为漂移或链接失效   |
| 守则一致性    | `python3 ../../.wopal/skills/space-master/scripts/verify-agents.py AGENTS.md --base origin/main`                                     | diff 中任一 `AGENTS.md` 校验失败    |

验证范围按风险边界放大，不要每次改动都跑全量套件。每次变更仍必须跑能证明它的那一层，变的只是范围；完整本地副本在交付前跑一次：

| 变更范围                                   | 验证方式                                                                                      |
| ------------------------------------------ | --------------------------------------------------------------------------------------------- |
| 单文件、无跨模块契约变化                   | 该文件的测试（`scripts/ci/verify.sh run file <path>`）、`bun run lint:files <files>`、`bun run check:test-isolation -- --files <files>` |
| 同一包内多个文件                           | 该包的 `test:ci`、`bun run lint`、`bun run format:check`                                      |
| 跨包改动或类型契约变化                     | 以上再加 `bun run typecheck`                                                                  |
| 测试基座、preload、门禁脚本、CI 配置或依赖 | `bun run check:test-isolation`、`bun run test:isolation-gate`                                 |
| 交付前、合并前或多包联动                   | `scripts/ci/verify.sh full`                                                                            |

## Implementation Rules

- Present-state DESIGN 同步（不可绕过）：改模块契约前先读 `docs/DESIGN.md` 与所属 `docs/DESIGN-<module>.md`。凡可观察行为、公开接口、配置默认值、生效业务规则或失败结果发生变化，必须在同一次变更内加载 `dev-doc-master`、按 `docs/AGENTS.md` 同步所属子设计，并运行其中记录的文档一致性检查；纯内部重构不改 DESIGN。并行开发时只改被授权的模块子设计，跨模块漂移上报协调者，不擅自改共享的 `docs/DESIGN.md`。
- Server handler 只负责传输适配和领域调用；跨域组合放在 Server composition，不能让 Runtime 向上依赖 WopalSpace。跨包实施同时遵循改动 package 最近的 AGENT 规则。
- 遵循 directory instance 边界传递配置和插件上下文。变更配置或权限规则后核对实际合并结果，不用能力发现列表代替授权结果。
- 跨包动态加载、资源解析或打包行为必须验证真实产品制品，源码态检查不能替代宿主验证。
- 明确异步任务与子进程的 owner；取消和退出必须等待 owner 所拥有资源完成清理。
- 临时验证使用隔离 Home、profile、仓库和凭证；不得改写用户真实运行环境。隔离 Home 由 `WOPAL_HOME` 选择（如 `WOPAL_HOME=/path/to/tmp/home`），不是 `HOME`——只设 `HOME` 不会重定向产品路径；启动任何真实进程前，先从其早期输出核对所打印路径全部落在隔离 Home 内。
- 定制边界（针对 `packages/ui` 之外继承自 upstream 的文件）：新能力优先放新文件，upstream 文件只保留最少的 import 与调用注入点；定制分支用早返回 guard，避免与主线重叠；需要 upstream 内部能力时优先 callback/闭包注入，不暴露 upstream Service 类型；复用逻辑抽共享 helper，不复制大段 upstream 流程；不得对 upstream 文件做无关格式化、import 重排、依赖或对象键重排；`.gitattributes` 不添加 merge 策略驱动，冲突显式逐文件解决。
- UI 职责边界：`packages/ui` 是产品维护的通用 UI 基础库，允许修复缺陷和扩展可复用能力，保持既有调用方兼容；业务组件、业务状态和业务流程归 `packages/ellamaka-app`，即使跨页面复用也不进入基础库。
- DSH 与 Bridge：`$WOPAL_HOME` 根目录禁止 `pnpm install` / `bun install`（pnpm 会爬到 workspace 根，摧毁 Bun 管理的依赖拓扑）；引擎运行期间，进程外的任何写操作都不得触碰 `$WOPAL_HOME/dsh/home/profiles/`（连"内容相同"的幂等写也会与引擎竞态）；`wopal.dsh.web.enabled` 是仅全局生效的 Web profile 开关，`ELLAMAKA_DSH_TOOLS` 是进程级 Tools profile 开关，Space 的 `wopal.pluginConfig.dsh-adapter.sandbox.enabled` 只决定是否采用该 backend，不启停 profile；Bridge 只随 Ellamaka 产品发布，不单独发包、也不作为 `$WOPAL_HOME/dsh` 的依赖；tool container 不创建 dsh session，只传每次调用所需的最小上下文；插件"安装一次、按 profile 激活"，同一进程不并行两个版本。
- WopalSpace 集成边界：Setup、Ontology 与基础 Space 业务只在 private WopalSpace 服务内实现一次，并通过 Public Platform SDK 暴露；Product 管理、Evolution、Skill 生命周期与调度继续由 Wopal CLI 拥有。Ellamaka 不依赖 Wopal CLI 的命令处理、共享 schema 包或最低 CLI 版本。Session provisioning 只接受已注册 Space 与安全的相对目录，目录失败不删除 Session。
- 接口与 SDK：新端点先定领域 owner 与 Root/Instance 归属，走 `HttpApiGroup`。可复用 Runtime/WopalSpace operation 进入 Public Platform contract/公开 SDK；只服务官方 App 的 projection/use case 进入 App BFF 私有 contract，不得进入公开 `/doc` 或 SDK exports。每份 contract 的重生成都必须“全有全无”，同时核对类型和运行时参数映射；生成物一律不手改。
- 权限规则：agent frontmatter 不声明 `"*": allow` 一类通配，只写显式收窄；合并求值是 LAST-wins，显式规则必须排在通配之后。改完用 `GET /agent` 复核合并后的实际规则顺序。能力发现列表不等于授权结果。
- 发布纪律：release build 入口是 CLI 二进制的唯一打包点；不引入 Wopal CLI 版本下限或发布顺序依赖。CLI 与 Desktop 独立更新；公开 `@wopal/ellamaka-sdk` / `@wopal/ellamaka-plugin` npm 包拥有独立 SemVer 与独立 workflow，CLI/Desktop 产品发布不得 bump 或发布这些 npm 包。Desktop 发布入口为 `./scripts/release-desktop.sh --patch|--minor|--major|--beta [--confirm [-y]]`（默认 dry-run，非交互须加 `--confirm -y`）：macOS 上默认 `--mac-local`（先推分支不推 tag，本机以 `-c.npmRebuild=false` 打包 `arm64 + x64` 并校验架构/`codesign`/`@lydell/node-pty`/identity/`latest-mac.yml`，连同 `mac-checksums.txt` 与 `mac-identity.json` 暂存草稿 `tmp-mac-<version>-assets` 后再推 tag）；`publish-ellamaka-desktop.yml` 自动识别草稿、跳过 `macos-latest`、校验哈希与身份，全部成功后才删草稿（`--mac-ci` 强制托管构建；`workflow_dispatch` 支持 `mac_source: auto|staged|ci`，`os: mac` 禁与 `staged` 同选）。暂存草稿禁止命名为 `ellamaka-desktop-v*`。`@lydell/node-pty` 须留在 `packages/ellamaka-desktop/package.json` 的 `dependencies` 并保持 externalize（不得按宿主机 `process.arch` 写死）。所有访问 Cloudflare R2 的 workflow 必须设置 `AWS_DEFAULT_REGION: auto` 与 `AWS_REGION: auto`。Desktop UI 改动必须在原生 Windows 上验证（macOS 构建不算数）；release workflow 只用 Node 24-native 官方 action，新增/升级 action 前检查其 `runs.using === "node24"`；已提交发布不可变，整版撤回流程见 DESIGN-distribution。
- 日志：由 ellamaka-core 的结构化 logger 统一路由和脱敏，插件只用内置 `ctx.logger`（不 `console.log`、不自建 logger）。必须记：生命周期变化、错误与异常（含降级路径）、关键决策。不得记：循环内逐条、成功路径例行、可从上下文推出的信息。循环要聚合成一条摘要；上下文放结构化字段而非拼进消息；`catch` 不得吞异常。默认 INFO，DEBUG 用于诊断，TRACE 按类别显式开启。任何日志都不得记录凭证、prompt/消息正文、工具参数、命令、路径或无界子进程输出。分级、路由与文件细则见 DESIGN-logging。
- 排障：放大日志用 `--log-level` / `--trace <category>`，不要往代码里加临时日志；显式 `--log-level` 覆盖 `--trace` 提升。日志定位（角色分域目录、dev scope、DSH 文件）见 DESIGN-logging。
- 启动与进度：只报告真实执行的阶段，有真实总量才给计数/百分比，长阶段发心跳；进度走 stderr 或专用 UI，机器 stdout 保持纯净。`wopal.dsh.web.enabled=false` 且 `ELLAMAKA_DSH_TOOLS=0` 时报告跳过 DSH preparation，并保持零 DSH 文件/网络/mount 副作用。Tools profile 加载失败可以保留 Native Tools；一旦 Tools 已 ready 且当前 Space 采用 `dsh-adapter`，沙箱或工具执行失败必须原样失败，严禁改用 Native Tools 重试。
- 构建脚本输出：`scripts/build.sh` 所有进度走 stderr，stdout 保持机器可读；`--verbose` 展开捕获的子进程输出（vite 警告、生成器日志）。Desktop 每个 step 只报告真实诊断、不报告进度：`build` 只读 vite 的 stderr；`package` 以 `FORCE_COLOR=1` 运行 electron-builder，因为它把各级别都写 stdout、只有颜色能区分 warn/error。干净的 step 不打印告警段。DSH manifest 生成器接受 `--quiet` 静默成功消息。CLI 构建入口（`build.ts`）捕获 vite 输出，仅在 `ELLAMAKA_BUILD_VERBOSE=1` 时展开，否则只报告警告计数。

## Testing

- 所有测试相关工作统一遵循 WopalSpace 装配的 `testing.md` 规则（**测试最佳实践**），包括 TDD 适用性判定、测试价值、最低成本分层、确定性与隔离、异步同步、资源 owner、并发边界、flaky 根因证明和验证成本。凡 canonical 规则判定适合 RED 循环的行为变更都必须走 TDD；本项目规范只补充 Ellamaka 特有命令与约束。
- 修改平台宿主、运行时闭包或发布制品时，在对应真实平台/制品路径验证；说明静态检查未覆盖的边界。
- 手动验证只用于 package/host 自动化检查无法观察的 GUI 或原生宿主行为。
- 真实模型验证与调试：仅在确有必要时调用真实模型，使用 Wopal 网关中的本地免费模型 `spark-auto`；调用前确认路由指向免费本地部署，禁止回退到收费模型。如果该模型不可用或无法确认路由，停止真实模型调用并报告原因，不得自行改用收费模型。常规自动化测试仍使用隔离 fixture 与受控替身。
- 质量门禁是真实失败，不是打印：`bun run lint` 把每条诊断与 `.ci/oxlint-baseline.json` 逐键比较，出现新键、同键次数上升、已修复却未扣除（stale）或基线文件缺失都失败，详见 `docs/DESIGN-testing-verification.md`。基线只能收缩——修掉一条诊断后运行 `bun run lint:fix` 扣除，禁止手工抬高次数或新增条目。基线文件缺失时从记录它的提交恢复；只有 Git 历史上从未建立过基线的仓库才用 `bun run lint:init` 初始化——工作区或可访问历史中已有该文件时拒绝，浅克隆无法判断时同样拒绝（失败关闭）。迭代局部改动时用 `bun run lint:files <files>`。
- 格式化由 `bun run format:check` 门禁，检查集合与 `bun run format` 写入的集合由 `packages/ellamaka-devtools/src/format/files.ts` 从 `git ls-files` 与 `.prettierignore` 推导。`packages/opencode`、`packages/ui`、生成代码当前不在全量格式化范围；`src/wopal/` 与 `src/workbench/` 只做 lint。需要格式化时运行 `bun run format`，不要手工排版。
- 提交钩子对暂存文件运行同一套 lint 与格式化判定，并执行密钥扫描；任一项失败时其余检查仍会执行。钩子读工作区内容而非索引：部分暂存的文件可能按与提交内容不同的版本判定。该缺口是已接受的取舍，修复路径是显式运行 `bun run format` / `bun run lint:fix`，不接受改写索引的钩子。
- 派生事实不存第二份。某包的集成测试文件在扫描时从其自身 `package.json` 的 `test:integration` 脚本读出（`deriveIntegrationFiles`），门禁不保留自己的清单来同步。需要让新文件的分层被识别时，把它加进它本来就该跑的脚本里，而不是另建一份平行清单。
- 改 TypeScript 必须 typecheck 通过。包内测试从所属 package 运行；仓库根只运行上表明确列出的跨包编排或全仓门禁。

### Verification Layers and Execution Environments

- **一个入口**：`scripts/ci/verify.sh` 按层跑 —— `run gate`（静态检查）、`run unit`（单元测试）、`run integration`（常规集成）、`run system`（系统集成）、`run e2e`（端到端）。加 `--package <name>` 只跑某个包（`gate` 不支持），`run file <path> [--case '<name>']` 只跑一个文件或用例；`--list` 看每层包含哪些包，`--dry-run` 只看要跑什么、不真跑。
- **只跑够用的那一层**：改一个文件或一条用例 → `run file`；改一个包 → `run <layer> --package <pkg>`；改跨包的、动公共测试设施、交付或合并前 → `full`。
- **在本机直接能跑的四层**：`gate`、`unit`、`integration`、`e2e` 跑就行，不需要额外权限。
- **`system` 为什么本机常常跑不了**：这一组要用系统真本事——读整台电脑的进程列表、开一个真的终端会话、启用真正的系统沙箱。普通权限的程序做不到这三件事（系统不允许），所以本机跑它会显示 `BLOCKED`（意思就是没跑成）。这跟测试写得对不对、代码有没有问题无关，只是这台电脑现在不让跑，不要为了它去找人开权限。
- **`system` 去哪跑**：这些本事 Linux 也有的，交给已授权的局域网 CI（Spark）；只有 macOS 才有的，在本机按组申请一次宿主权限。换地方跑，跑的内容和怎样算过都不变；在 Linux 上跑通不能当成 macOS 或 Windows 已经验过。
- **报告**：写清跑的是哪份代码（干净提交，或明确标为调试快照）、在哪台机器、什么权限、跑了哪些、哪些没跑成。

### Test Isolation Rules

以下规则全仓适用；`bun run check:test-isolation` 检查其中可静态识别的违规，其余由行为测试与实施评审验证。
原理、三种隔离模型、规则到门禁的完整对照见
[docs/DESIGN-testing-verification.md](docs/DESIGN-testing-verification.md)。

- 临时文件不许落在仓库目录里。测试需要临时文件或目录时，写到 `.wopal-space/.tmp/` 或所属 package 自带的
  scoped 临时目录 fixture，并在 `finally` 里删除；禁止对 `<package>/.tmp`（或 package 内任何路径）执行 `mkdir`。
  自动化、pre-commit 和 agent 操作都跑在同一份 checkout 上，残留目录会污染之后每一次扫描。
  只要存在任何 `packages/*/.tmp` 目录，`policy.test.ts` 就会失败。
- 替换依赖要用**依赖注入**，不要用进程级替换。普通测试文件禁止调用 `mock.module`：Bun 的模块替换是进程级的，
  `mock.restore()` 不撤销它，且对已经 import 的绑定也生效，会泄漏给之后加载的每个测试文件。
  正确做法是给产品加一个接缝（service、factory、`Layer.mock`），由测试注入替身。
- `*.test.*` 文件禁止直接写入或删除 `process.env`。统一使用所属 package 的
  `test/fixture/process-env.ts::scopedEnv`；当前 `opencode`、`ellamaka-core`、`ellamaka-cordis` 都有该 helper。
  其他 package 若需要修改环境变量，先新增同样的 package-local 非测试 fixture，禁止在测试里手写恢复逻辑；
  这些进程级 scope 不得在并发测试中重叠。若依赖在 import 时读取 `process.env`，必须改用依赖注入或独立进程。
- 任何改动测试、fixture、preload 或测试配置的工作，都必须先在仓库根运行 `bun run check:test-isolation`，
  通过后再跑所属 package 测试。baseline 是技术债账本，不是可复制/改名继承的豁免：碰到已有 baseline 债务时必须
  顺手迁移为合规写法，环境变量名或 API 改名也不能继承旧额度。只有在“零新增违规”后才运行
  `bun run check:test-isolation -- --fix`，它只能删除 stale 债务，严禁记录新债务。
- 使用 `mkdtemp`/`mkdtempSync` 的测试须在同一文件清理目录（TISO011）。用 `packages/ellamaka-core/test/lib/temp-dir.ts` 的 `ownedTempDir(prefix)` 创建目录，并在模块顶层注册 `afterAll(cleanupOwnedTempDirs)`。每次运行的 TMPDIR 会在结束时回收残留，但运转中的临时目录仍归测试负责。
- 环境门禁与实际操作必须同址。测试若先探测环境（可否写入、挂载状态、沙箱允许根）再据此选择分支，
  真实操作必须落在同一个目录或资源上，避免软链、挂载、叠加层让判断与操作不一致。
  沙箱拒绝探针规范化后必须位于所有允许写入根之外；选用符合前提的目标，不能削弱拒绝断言。
  没有错误不代表成功，必须验证输出或最终状态。
- 调整测试分层或入口必须核对实际执行文件，保持原有 CI 覆盖。
- 跨运行时或宿主的子进程测试要覆盖流继承、管道背压及取消回收；小输出命令成功不足以证明进程边界正确。

### Manual Verification Entry Points

开发验收使用明确命名的环境。先通过 `./scripts/dev.sh --env <name> status` 与 `logs` 获取真实地址和日志路径。

| 入口 | 命令 |
| --- | --- |
| Desktop CDP | `./scripts/dev.sh --env <name> desktop --cdp-debug` |
| Workbench | `./scripts/dev.sh --env <name> web` |
| TUI | `./scripts/dev.sh --env <name> tui` |
| 停止指定环境 | `./scripts/dev.sh --env <name> stop all` |

- `.wopal-space/envs/ellamaka/` 是由用户授权管理的命名隔离环境目录（例如 `dev`）。未经用户明确授权，Agent 禁止在该目录下创建临时验证环境、遗留测试环境，或修改、删除已有用户环境。
- 自动化测试（L1–L3）使用操作系统临时目录（`$TMPDIR` / `os.tmpdir()`，macOS 下会在重启或长期闲置后由系统清理）或包级隔离临时夹具，并在 `finally` 中清理。因 `scripts/dev.sh` 目前仅在 `.wopal-space/envs/ellamaka/` 下分配命名环境，L4 宿主验收若确需临时 `dev.sh` 环境，须先获用户授权（或复用已授权环境），并在验证结束后执行 `stop all` 与 `env remove <name> --confirm` 清理。
- 使用实际登记的 CDP 端口运行 `agent-browser --session <name> connect <port>`。旧的特殊组合走 `dev-legacy.sh`，不得用其默认 Home 冒充隔离验收。
- 验证已安装的 Desktop APP 时，Agent 必须使用 `./scripts/desktop-debug.sh` 开启原生 CDP，并通过 `./scripts/desktop-debug.sh status` 核对实际端口；只允许 `127.0.0.1` 监听，不得杀掉占用端口的其他进程或未经用户授权退出正在运行的 APP。
- Agent 使用 agent-browser 调试时必须使用独立的命名会话；无论成功、失败还是取消，结束调试都要执行 `agent-browser --session <name> close`，核实本次会话及其创建的进程已清理，不得遗留进程，也不得关闭其他会话或无关进程。
- Plan 的 User Validation 必须引用本表并给出用户可直接复制运行的命令；"启动应用"这类泛化措辞不可接受。

## Code Review Rules

代码变更评审使用空间已装配的 `df-implement-review`；Plan / 提案评审使用 `df-proposal-review`。只报告当前 diff 引入、具有明确触发条件、受影响行为和证据的缺陷；不要把既有问题、风格偏好或已经由 CI 机械保证的事项当成评审缺陷。

下级 `AGENTS.md` 继承本评审流程，只补充本地专项检查。至少核对：Ellamaka owner 边界没有被打破；generated contract/client 保持一致；可观察契约变更时代码 ↔ 测试 ↔ 所属 `docs/DESIGN-<module>.md` 保持同步；canonical Testing/TDD 继承链仍然可见；使用的是所属 package 的正确测试 runner/层级；改动边界要求的真实宿主或制品验证没有被源码态检查替代。

公开 API 有改动时，从调用方角度读生成的文档：检查示例是否写清前置条件、字段是否说明业务含义、失败后是否知道怎么处理。

## User-Supplied Rules

- JS SDK 重新生成：`./packages/sdk/js/script/build.ts`。
- 默认分支为 `main`，以它为审查基线。
- diff 使用 `main` 或 `origin/main`；上游参考代码从工作区 `labs/ref-repos/opencode/` 读取。
- 清楚授权的请求直接执行；只在关键信息缺失、真实安全风险或不可逆操作边界确认。
