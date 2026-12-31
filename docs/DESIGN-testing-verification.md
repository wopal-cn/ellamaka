# DESIGN — Testing and Verification

> **Status**: Active
> **Updated**: 2026-12-29
> **Parent**: `./DESIGN.md`
> **Parent Architecture**: `../../../docs/products/wopal-space/DESIGN.md`
> **Parent Product**: `../../../docs/products/wopal-space/PRD.md`
> **Scope**: 改动影响与验证选择、测试新增和隔离、质量门禁、CI 与交付证据。

## Overview and Scope

Ellamaka 的日常验证回答两个问题：**这次改动该跑什么，改了功能以后该补什么。** 日常使用实际改动所属包的测试和对应静态门禁；影响共享验证基础或范围无法局限时扩大验证。夜间 CI 与本地复刻用于全量检查，真实宿主、打包产物及用户主链路需要对应环境验证。新增违规必须导致非零退出，不允许仅输出提示后放行。

## Run the Right Checks

从任意目录调用目标 checkout 的 `scripts/ci/verify.sh --list`，查看命令、受支持的包/测试层级、全量项目与前置条件。Agent 按改动的行为和依赖选跑，先用 `--dry-run` 看计划再执行；入口不从 Git diff 推断业务场景。

| 改了什么 | 怎么验 |
| --- | --- |
| 只改普通设计文档 | 运行文档结构门禁 `python3 ../../.wopal/skills/dev-doc-master/scripts/verify-docset.py docs --main DESIGN.md --strict` 与 `git diff --check`；可执行示例和测试夹具变动按实际行为检查。 |
| 普通 TypeScript 功能或修复 | 运行所属包的 typecheck、适用 lint/format 门禁及最低成本的行为测试；多包调用边界需要验证真实协作。 |
| 单个测试文件或用例 | `scripts/ci/verify.sh run file <仓库相对路径> [--case '<suite > ... > name>']`；排查一条断言时只跑命中的用例。 |
| 单元、常规集成或端到端 | `scripts/ci/verify.sh run gate` 跑 L0 静态门禁；`run unit` 并行跑各包单测（L1）；`run integration` 跑默认开发沙箱可完整执行的常规集成（L2a）；`run system` 跑需要真实 PTY、系统沙箱或进程表的系统集成（L2b）；`run e2e` 跑端到端（L3）。用 `--package <包名>` 收窄到单个包；`gate` 不支持按包选跑。受支持的包和分层由 [根测试入口](../packages/ellamaka-devtools/src/run-tests-root.ts) 决定，不支持的显式组合报错。 |
| 测试、fixture、preload 或测试配置 | 先运行 `bun run check:test-isolation`，再运行包内和根入口适用测试，核对新增测试确实进入该层。 |
| 官方 App 私有 BFF 或浏览器交互 | App 的 `check:bff`、`check:workbench-boundaries` 及包内测试；浏览器主链路运行 `bun run --cwd packages/ellamaka-app test:e2e`（含 `e2e/regression/workbench-chat-reliability.spec.ts` 验证状态弹层稳定性与实时尾部迁移锚点），仅在需要 UI 真实交互证据时扩大覆盖。 |
| 共享验证基础、分层运行器、依赖或影响无法局限 | `scripts/ci/verify.sh full` 执行全量验证；`bun run ci:local` 复用全量定义并准备依赖与 Chromium。 |
| DSH、Desktop 原生宿主或发布路径 | DSH 升级运行 `generate-dsh-runtime-manifest.ts --check`、`check-dsh-home-generation.ts` 与 Cordis `test:contracts` / `test:tools` / `test:ci`；Desktop 与 CLI 打包、托管 Node / 内置 pnpm 闭包安装、跨进程冲突及迁移恢复在目标 OS 隔离 Home 上验证，mock 或静态检查不能代替。 |

`run` 按架构层直接选择：`gate`（L0）、`unit`（L1）、`integration`（L2a）、`system`（L2b）、`e2e`（L3）。不存在把多层打包成一个固定“快速验证”组的入口；Agent 按最小范围选跑：单文件 `run file`，单包 `run <层> --package`，跨包不带 `--package`，交付前再跑 `full`。`unit` 与 `integration` 的包间互相独立，可并行执行。`gate`、`e2e`、`check --package <包名> --layer <unit|integration|e2e>`、`check --file` 作为兼容别名保留，`--list` 只展示 `run` 形式。`--dry-run` 打印将执行的步骤与依赖关系后退出 0。

### Layer Execution Environments

`gate`、`unit`、`integration`、`e2e` 在本机默认沙箱按默认权限运行，不提权。`system` 需要真实进程表、PTY 或 OS 沙箱，按所需能力选执行环境：

| 组 | 所需能力 | 执行环境 |
| --- | --- | --- |
| `ellamaka-devtools:integration:processes` | 真实进程表（`process-inspection`） | 提供进程表的 Linux CI 或宿主 |
| `opencode:integration:pty` | 真实 PTY（`pty` 探针） | 提供 PTY 的环境，Linux CI 优先 |
| `opencode:integration:sandbox`、`ellamaka-cordis:integration:sandbox`、`dsh-tools` | OS 沙箱（`dsh-sandbox` 探针） | Linux：通过 `prepare-dsh-sandbox.sh` 真实探针的 CI；macOS：宿主权限下的 `sandbox-exec` |

`system` 里的每一组先试一下能不能做它要的事：能不能读系统进程列表（`process-inspection`）、能不能开一个真实终端会话（`pty`）、能不能启用真正的系统沙箱（`dsh-sandbox`）。在受限沙箱里这三件事会被拦住，试不成，只有这一组显示 `BLOCKED`（没跑成），其他组照常跑，整次验证也不因此算通过。这不是测试或代码的问题。要验证 `system` 只有两条路：提升到宿主权限在本机跑，或切到局域网 CI 机器（Spark）跑。默认走哪条还没定——等局域网 CI 补齐、用实测速度对比后再定。`system` 优先交给具备条件的已授权 LAN CI（首个目标为 Spark Linux/ARM64）；只有 macOS 才有的能力，在 macOS 本机上按组申请一次宿主权限。Linux 上跑过的结果不能顶替 macOS 或 Windows 的结果。

开发过程的局部测试与正式交付证据不是同一概念。根 `test:unit`、`test:integration`、`test:e2e` 分别选择 all；根 `test` 明确拒绝裸运行。根 `test:unit` 的包清单含 `ellamaka-release`，其 `test:unit` 以 `--path-ignore-patterns="**/*-integration.test.ts"` 只运行非集成测试（含从引擎脚本目录迁入的 `test/model-catalog.test.ts`）；release 不声明 integration/e2e 层。全部包 CI 使用各包 `test:ci`，范围不等同于根分层入口。

私有 `packages/ellamaka-devtools/` 承载开发编排、质量门禁、测试 runner 与契约生成；不进入产品运行时依赖或发布制品。其 unit 与 integration 可分别选择，不支持 e2e。两项根门禁自测委托包脚本并保留 Home preload；夜间 CI 与本地全量都在全部包测试之前执行门禁自测。指定报告根时，本包写入 `ellamaka-devtools/junit.xml`。

### Installed Desktop Diagnostics

macOS 已安装制品的调试入口是 [desktop-debug.sh](../scripts/desktop-debug.sh)，不替代源码开发入口 `dev.sh desktop`。脚本以 Main、Beta 或 prod（stable）对应的已安装应用为目标，固定回环地址 `127.0.0.1`，从 9222 或指定端口起有界顺延。运行中的应用须先正常退出；端口冲突不终止其他进程。仅在监听 PID、回环地址与 CDP 响应均验证通过时报告成功。`status` 查询实际进程和连接地址，不依赖 PID 文件。应用退出释放原生 CDP 端口，调试会话由 Agent 独立清理。该入口不改变打包版应用的默认启动行为。

脚本是 `scripts/` 下的便利工具，不配自动化测试：端口顺延、进程和监听归属判断、启动参数及失败处理经代码评审把关，脚本行为与真实安装版、CDP 客户端连接一并在获授权的目标 macOS 宿主上冒烟验证，覆盖启动、状态查询与失败路径。

## Named Development Environments

`scripts/dev.sh` 调用仓库内的[开发工具](../packages/ellamaka-devtools/src/dev/cli.ts)（[统一验证与隔离开发环境决策](./proposals/implemented/testing/2026-12-21-unify-verification-environments.md)）。工具管理命名环境的目录、初始化、进程与候选本体切换。初始化通过引擎仅供源码工具使用的 Setup 子路径，在进程内调用真实路由；锁定指定 Home，拒绝凭证写入，并在成功或失败后释放客户端。普通 Space 和本体操作仍由 [WopalSpace](./DESIGN-wopalspace.md) 提供，命名环境不是产品服务或公共 SDK 的资源类型。

服务监听端口沿用旧版偏好并自动顺延以隔离并发环境：Web 优先 `4096`（backend）、`3000`（frontend）、`4100`（doc，`--with-doc`）、`9222`（cdp）；Desktop 优先 `4097`（sidecar）、`5173`（renderer）、`9222`（cdp）。`web` 支持 `--backend-only`（跳过 Workbench，与 `--cdp-debug` 互斥）与 `--with-doc`（启动回环 Scalar API 文档）；`desktop` 默认每次重建 Sidecar 与图标，传 `--no-rebuild` 复用当前 worktree 已有构建；`tui` 支持 `-a`/`--attach` 连接本环境 `web` 后端（未启动时自动先启动 `web`；若 TUI 启动失败仅清理本次自动启动的 `web`，不影响原本已运行的 `web`；正常退出保留 `web`）及 `--cwd <dir>` 指定工作目录（默认本环境 `space/`）。占用时按端口递增探测最多 100 个端口，必要时回退临时端口，实际绑定仍以登记和 `strictPort` 核验为准。`status` 与 `web`/`desktop` 启动提示默认输出人类可读摘要，传 `--json` 输出结构化 JSON 供脚本消费。

命名环境进程继承调用者的 shell 环境（`HOME`、`PATH`、git、ssh 等），只注入 `WOPAL_HOME`、`DSH_HOME`、`WOPAL_DEV=1`、`WOPAL_DEBUG_LOG_DIR`，丢弃继承来的其他 `WOPAL_*`/`DSH_*`/`ELLAMAKA_*` 变量以及可绕过隔离 Home 的 `OPENCODE_DB`、`OPENCODE_CONFIG`、`OPENCODE_CONFIG_CONTENT`、`OPENCODE_CONFIG_DIR`、`OPENCODE_AUTH_CONTENT`、`OPENCODE_TEST_HOME`、`OPENCODE_TEST_MANAGED_CONFIG_DIR`，不另造操作系统主目录或临时目录。环境状态以 `runtime/<service>.json` 登记、进程身份与实际监听核验。前台 TUI 若在进程登记前退出，返回该子进程实际退出码，不登记已退出的 PID。`init`/`start`/`stop`/`restart`/`switch`/`remove` 变更期间通过短时 `Flock` 原子操作锁（瞬态 `.locks`，释放即移除）串行化，不跨服务运行期或 TUI 前台持有，并发冲突直接拒绝而不覆盖登记或误删资源。`stop`/`restart web` 先终止 watcher 再清理，`stop` 先请求正常退出并留出十余秒让 DSH 释放租约。Web 的 watcher 只监视后端运行时源码，开发工具的修改不触发重载；frontend 与 watcher 从该环境选定的 checkout 启动。

`init` 用经过校验的本机完整本体作为来源。工具通过现有 Ellamaka SDK 调用 Setup 和 Space 操作，在进程内派发请求，不监听端口、不启动 Runtime。Setup 安装独立的 `file://` clone 并写入 Home 基础配置；工具禁用 clone 的 origin push，然后以 `main` 为基线注册 `dev-space`，保存 Gateway dev 连接。Setup 核对 foundation、ontology 和 space 的实时事实后才完成；不探测外部认证，也不把初始化完成当作 Runtime 已就绪。中途失败保留已建资源，修正后可重试；重复初始化保留已有数据和候选分支。

`ontology switch` 要求全部服务停止。工具更新隔离 clone 的 `main`，检出明确的本地候选分支，并用领域通用装配计算调整当次稀疏范围与插件引用。`space/dev-space` 的引用和持久装配选择保持不变，切回该分支时恢复原装配。脏树、分叉及不兼容的装配会被拒绝；切换若中断，工具保留 `runtime/ontology-switch.json` 并阻止启动，等待用户重试原目标或切回注册分支。

## Add Verification with the Feature

功能、回归断言和必要的分层归属在同一次交付维护。按空间 Testing Best Practices，先从验收条件写可观察行为；适用 TDD 时先得到真实 RED 再实现。纯内部整理验证原契约，不制造无意义失败。

| 要证明的行为 | 在哪里补 |
| --- | --- |
| 独立规则、默认值、权限判定、状态转换 | 所属模块单元测试，注入依赖。 |
| 公共 HTTP/SDK、Git、文件落盘、跨模块协作 | 所属集成层使用真实边界、临时仓库和受控替身，验证返回与失败后的实际状态。 |
| Session、Onboarding、Workbench 用户交互 | 优先共享 App 的组件、状态及路由测试；用 Playwright 验证从根路径进入向导或工作台、定位会话及按 Panel 加载目录。Server 文档和 API 是否受密码保护由 HTTP 层验证。 |
| DSH 与 Desktop 宿主边界 | Cordis 闭包/工具合约测试，Desktop 主进程测试；实际系统沙箱、WebSocket、打包宿主及退出清理按目标环境补验。 |

新增或调整用例必须核对分层规则、包脚本、根 runner 与 CI 实际执行范围。不能用源文件字符串匹配冒充行为断言，不能以扩大超时、跳过用例或抬高基线替代修复。

## Interfaces and Contracts

根 package.json 向开发者、提交钩子及 CI 提供公共门禁命令：

```text
# 静态检查
bun run lint                                   # 全量 lint；新增、增长或过期基线退出 1
bun run lint:fix                               # 仅扣减已解决债务，出现增长则中止
bun run lint:init                              # 无历史基线的仓库一次性初始化
bun run lint:files <file>...                   # 局部检查，不重写基线
bun run test:lint-gate                         # lint 门禁单测
bun run format                                 # 对受跟踪格式化路径运行 prettier --write
bun run format:check                           # 对同一范围运行 prettier --check
bun run --cwd packages/ellamaka-app lint:css   # App CSS error 级检查

# 测试隔离与本地 CI
bun run check:test-isolation                         # AST、基线及 TISO007/TISO009
bun run check:test-isolation -- --fix                # 只扣减已解决债务
bun run check:test-isolation -- --seed-rule <RuleId> # 新规则受控一次性初始化
bun run check:test-isolation -- --files <path>...    # 暂存文件检查，跳过全量 TISO007/TISO009
bun run test:isolation-gate                          # 扫描器及 CI 策略一致性测试
bun run --cwd packages/ellamaka-app check:test-order-isolation  # 正序、倒序及配对检查
bun run ci:local                                     # 夜间 CI 完整本地复刻
```

调用约束：

- lint 与 prettier 经 git ls-files 枚举目标（lint-gate/check.ts、format/files.ts），保证 CI 与本地 .gitignore 范围一致；check:test-isolation 主动遍历 SCAN_ROOTS（packages、scripts），合并受跟踪与未跟踪文件（git ls-files --others --exclude-standard），使 TISO010 能发现新文件。
- 修改测试、fixture、preload 或测试配置必须通过 check:test-isolation。
- 测试临时文件使用 .wopal-space/.tmp/ 或包级隔离 fixture 的临时目录，并在 finally 清理，不得在仓库或 packages/*/.tmp 内产生残留。
- 禁止通过 --max-warnings、手改基线或字符串/环境变量混淆规避门禁；永久 preload 与负例 fixture 白名单只归扫描器 rules.ts。

## Static Code Checks

### Lint Scope and Rule Trade-offs

oxlint 覆盖自有包（ellamaka-*、llm、sdk、wopalspace、plugin、http-recorder、effect-drizzle-sqlite、wopal-gateway-client）及继承包中自有的 opencode/src/wopal/、opencode/src/workbench/。其余继承的 opencode/ui 路径、生成的 `**/gen/`、`**/*.gen.ts` 不进入全仓 lint；修改的继承代码仍须针对性测试与类型检查。测试文件保留 no-floating-promises、no-base-to-string、restrict-template-expressions、no-unused-vars 等行为检查，豁免 9 项噪声较高的风格规则。

.oxlintrc.json 中关闭三项高误报规则：

- typescript/no-unsafe-type-assertion：输入收窄由 TypeScript strict 与评审保证。
- typescript/consistent-return：TypeScript strict 联合类型推断覆盖缺失返回。
- typescript/unbound-method：Effect 静态构造器与 Solid 解构 use helper 误报较多。

### Formatting Scope

Prettier（semi:false、printWidth:120）覆盖自有 workspace 包、脚本及根配置。继承的 packages/opencode、packages/ui（含 wopal/、workbench/）、dist/、out/ 与 Markdown 均由 .prettierignore 排除；Markdown 仍参加暂存 gitleaks 检查。App CSS 由 stylelint 按 error 级严格检查。

## Coverage and Isolation

隔离以可控替身和独立环境为前提，不使用真实用户 Home、真实凭据、生产实例或模型服务。测试应等待可观察的事件或状态，并在失败路径确认资源清理；具体规则和检测能力如下。

### Browser Run Isolation

App `test:e2e` 每次创建自己的临时根、Vite 监听和受控 mock 原点。浏览器访问、前端连接与 `/dsh` 代理只指向当次资源；不借用外部 Runtime 或固定端口。未处理的后端请求由失败关闭的 mock 拦住并记为失败。并发运行各写自己的 HTML、JUnit、trace、截图和日志；报告命令须传入明确目录。Playwright 不自动重试，失败保留 trace。测试中断先退出所属浏览器和 Vite 进程组，再关闭 mock；清理失败不能报告成功。需要用真实 Chromium 复核双并发、端口 `5173` 占用及中断清理时，单独运行 `packages/ellamaka-app/script/verify-e2e-isolation.ts`（不纳入日常 `test:ci`）。

### Isolation Hierarchy

测试优先按以下顺序选择隔离方式：

1. 依赖注入：以 Layer.mock 或 factory 替换外部依赖，避免修改全局状态。
2. 进程内有范围的覆盖与恢复：spyOn + mock.restore()、包级 scopedEnv、假时钟或仓库之外的独立临时目录。禁止手写 try/finally 修改 process.env；Effect 默认 ConfigProvider 首次读取后缓存环境，需要每次读取时提供新 layer。
3. 独立子进程：无法可靠在进程内恢复的 mock.module、导入时读取环境、process.exit/process.chdir、信号处理器以及 electron-mock.ts 冲突均使用此方式。

### Package Home Isolation

TISO009 检查所有含测试的包使用以下配置之一：

- home-preload：opencode、ellamaka-core、ellamaka-desktop、ellamaka-cordis、ellamaka-devtools 经 [test].preload，在业务模块导入前调用共享 packages/ellamaka-core/test/lib/home-preload.ts。它每次运行在 Git 仓外创建一个带所有权标记的 run 临时根（`ellamaka-test-run-*`），TMPDIR 指向它，任何测试/夹具/子进程写进临时目录的内容都在这个根内，正常结束时由 `afterAll` 整体删除。若运行被强制杀死，下一次运行只回收带有效 PID 标记且确认进程已退出的根；标记缺失、无效或进程状态不明的根保留。它在根内分配独立 WOPAL_HOME、清除继承 Git 环境，快照 process.env/cwd 并在 afterEach/afterAll 检查与恢复泄漏（仅输出变化键名、不输出值），退出时同步清理 Home 与 run 根。
- no-global-paths：其余测试包及可达 helper 禁止读取真实 Global.Path.* 或使用默认真实 Home layer；通过 Global.layerWith(...) 或 mock 注入。

运行时哨兵验证：WOPAL_HOME 指向不存在的空路径时，全部包测试必须通过，且不创建或修改该路径。

### Isolation Rules and Gate Mapping

| Rule | Prevents | Detection / Scope |
| --- | --- | --- |
| TISO001 | 非白名单 mock.module | AST，明确文件白名单之外 |
| TISO002 | 直接修改 process.env/Bun.env | AST，要求包级 scopedEnv |
| TISO003 | 固定等待 sleep/delay/setTimeout/waitFor | AST，基线外检查 |
| TISO004 | 单测中的真实子进程、fs watcher、未被局部 mock 遮蔽的 globalThis.fetch | AST，integration/e2e 例外 |
| TISO005 | .only（始终禁止）、新增 .skip/.todo | AST |
| TISO006 | 硬编码 /tmp 或共享 Global.Path.* 写入 | AST |
| TISO007 | 已修复但仍存在的债务基线项 | 全仓与 .ci/test-isolation-baseline.json 比较 |
| TISO008 | 无控制的 test.concurrent/describe.concurrent | AST，cliIt.concurrent 独立进程 helper 例外 |
| TISO009 | 使用全局路径但 Home preload 时序不合法 | scan.ts 静态导入图与 bunfig.toml；必须在导入 Global/src 前顶层无条件设置 WOPAL_HOME（或 await 共享安装器），指向进程唯一 os.tmpdir() 路径，拒绝真实 Home、固定路径或 fallback；afterAll 必须 fs.rm/rmSync 清理 |
| TISO010 | 读产品 .ts/.js/.css/.sh 源文件后用 toContain/toMatch 冒充行为测试 | 静态源文件读取与字符串断言追踪，零基线；无法解析路径、Function/VM/子进程/TSC API 执行、fixtures/及测试文件不强制阻断 |
| TISO011 | 测试调用 mkdtemp/mkdtempSync 创建目录却未清理 | AST：同一测试文件内无 rm/rmSync/rmdir/rmdirSync 调用；零基线，包测试经 `test/lib/temp-dir.ts` 的 ownedTempDir 创建并 `afterAll(cleanupOwnedTempDirs)` 清理 |
| TISO101 | 测试间 process.env/cwd 泄漏 | home-preload 的 afterEach/afterAll 运行时检查 |
| TISO102 | 临时目录/git worktree 污染真实仓库 | TMPDIR 隔离及 afterAll 残留 worktree 检查 |

integration 分层由 packages/ellamaka-devtools/src/testing/run-tests.ts 的 `INTEGRATION_DIRS`、`-integration.test.ts(x)` / `-e2e.test.ts(x)` 后缀，以及各包 package.json 的 `test:integration` 脚本派生（`deriveIntegrationFiles`）共同决定，门禁不保留自己的复制品：opencode 目录根直接复用 runner 的常量，其他包的文件清单在扫描时从脚本派生。`--files` 局部模式与全量扫描使用同一套包级派生，同一文件的层判定不因入口而异。新增集成文件只需加进它将运行的脚本，扫描时自动归位；把它从脚本移除则立刻退回 unit 层并报出真实违规。前端还执行 check:test-order-isolation（正序、倒序、配对）。

## Shrink-Only Debt Baselines

.ci/oxlint-baseline.json 与 .ci/test-isolation-baseline.json 以 (file, rule, normalized_detail, count) 记账。

- 新键、count 增长、已解决却未扣减的较低 count 均退出 1。按键汇总计数意味着同一键同时 -1/+1 不可被基线差分发现（test-isolation/baseline.ts），须由语义评审弥补。
- lint 的基线缺失即失败，即使当前零诊断也不能通过；Git 历史中存在基线或无法证明从未存在（如浅克隆）时拒绝 lint:init。test-isolation 的缺失基线按空表比较，使已有债务全部显现。.ci/oxlint-baseline.json 保存 generatedWith.oxlint，工具升级改变诊断措辞时可能同时出现新增与过期项。
- lint:fix 与 check:test-isolation -- --fix 只扣减已解决项，存在新增违规时不写盘。
- `--seed-rule <RuleId>` 仅允许已注册规则（不含 TISO007），且不在 seededRules、当前零记录、无无关违规，同时不带 --fix/--files。TISO003/004/005/008 使用 lexer 忽略空白与注释，保留字符串/模板/正则字面量，避免仅格式变化触发基线漂移。

## Pre-Commit Hook and Nightly CI

### Pre-Commit Hook

.husky/pre-commit 并行运行 lint、format、test isolation、gitleaks（兼容 macOS bash 3.2 与 Linux dash），不运行产品测试、不修改 Git index。

- 暂存/删除 bunfig.toml、preload、packages/ellamaka-devtools/src/test-isolation/**、代码 fixture 或删除/重命名测试时，执行全量隔离检查。
- 普通暂存测试文件（*.test.*/*.spec.*）走快速 --files 检查，跳过全量 TISO007/TISO009；没有剩余文件时正常报告 skipped。
- 纯业务代码或文档变更跳过隔离扫描。

### Nightly CI and Local Parity

夜间与手动 CI 在 Linux 按 `checks`、`slow`、`e2e` 拆作业。三者与本地 `full` 消费同一套执行定义，文件级 CI 覆盖检查追踪各无条件作业执行的实际命令。`full` 包含 L0、门禁自身测试、DSH 冷进程回归、所有包的 `test:ci`、根脚本测试、顺序隔离、端到端和适用宿主的 DSH 工具检查。Turbo 强制执行任务；有缓存命中、无用例或缺包的输出不是新的通过证据。

验证入口按运行分配 OS Home、临时目录、缓存和包级 JUnit 路径。Linux CI 的系统沙箱准备留在慢作业；本地 Linux 入口只探测已准备宿主。macOS 需要真实 `sandbox-exec` 能力，探测失败报告 `BLOCKED` 和未执行项，由宿主权限决定能否继续，验证程序不另起脱离当前权限的进程。执行器拒绝部分通过与未登记跳过（Playwright 不允许 `skipped`/`failed`/`flaky`/`interrupted`/`did not run`；Bun/Turbo 不允许 `fail`/`todo` 及未在 `verify.ts` 显式登记的 `skip`，目前仅登记 `@wopal/ellamaka` 的 18 个既有跳过用例）；收到 `SIGINT`/`SIGTERM` 时对子进程组执行有界 `SIGTERM → SIGKILL` 并回收管道后以非零状态退出。

## Data and State Model

| Config / Artifact | Path | Owner & Contract |
| --- | --- | --- |
| Lint 债务表 | .ci/oxlint-baseline.json | ellamaka-devtools/src/lint-gate；提交 Git，仅 lint:fix 扣减 |
| 隔离债务表 | .ci/test-isolation-baseline.json | ellamaka-devtools/src/test-isolation；提交 Git，仅 --fix 扣减 |
| Lint 规则 | .oxlintrc.json | 仓库根配置 |
| 格式配置 | 根 package.json prettier 与 .prettierignore | semi:false、printWidth:120，排除继承包及 Markdown |
| CSS 规则 | packages/ellamaka-app/.stylelintrc.json | 前端 error 级 CSS 检查 |
| 隔离分层 | packages/ellamaka-devtools/src/testing/run-tests.ts（`INTEGRATION_DIRS`）、各包 package.json（`test:integration` 脚本）、文件后缀 | 门禁不存分层副本：opencode 目录根由 runner 常量派生，其余文件清单由包 manifest 在扫描时派生；派生损坏或与全量扫描不一致时，check:test-isolation 与 gate 自测会报出 |
| 隔离测试 Home | 外部临时根下的 pkg-pid-随机目录 | packages/ellamaka-core/test/lib/home-preload.ts |
| 环境变量 fixture | 各包 test/fixture/process-env.ts | opencode、ellamaka-core、ellamaka-cordis、ellamaka-release、ellamaka-desktop、sdk/js、wopal-gateway-client 的独占 scopedEnv |

## Delivery Evidence

记录候选与交付基线、运行环境、实际执行命令、测试结果和未验证项。入口区分 `PASS`、`FAIL`、`BLOCKED`、`N/A`；失败或阻断非零退出。未提交内容只作为调试证据。检查输出应能证明预期测试真实执行；门禁失败必须阻止交付，不能将零用例、静态检查通过或依赖缺失误报为行为测试通过。夜间与本地验证的步骤由实际脚本和策略测试核对；在 macOS 受限沙箱中不能可靠验证系统 sandbox 时，应在获授权的目标宿主另验，不借用真实用户环境。

同一候选且验证范围与环境未改变时可复用可信证据；候选或影响范围变化后补验受影响项。自动化结果不等于用户验收或授权发布。未运行的测试、真实 GUI、原生宿主和外部依赖行为必须明确标注。

## Business Rules and Failure Boundaries

1. opencode/ui 的全量 Prettier 与部分 lint 排除只限定检查范围，不免除变更代码的类型与行为验证。
2. pre-commit 读取工作区文件而非暂存 blob；部分暂存时须明确运行 format/lint:fix/check:test-isolation 后重新暂存。
3. 弱化断言、随意放大超时由语义评审发现；TISO005 机械阻断 .only 与新增 .skip/.todo。
4. 基线扣减命令发现任何新增违规时不覆盖磁盘状态。
