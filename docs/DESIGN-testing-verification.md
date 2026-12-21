# DESIGN — Testing and Verification

> **Status**: Active
> **Updated**: 2026-12-19
> **Parent**: `./DESIGN.md`
> **Parent Architecture**: `../../../docs/products/wopal-space/DESIGN.md`
> **Parent Product**: `../../../docs/products/wopal-space/PRD.md`
> **Scope**: 改动影响与验证选择、测试新增和隔离、质量门禁、CI 与交付证据。

## Overview and Scope

Ellamaka 的日常验证回答两个问题：**这次改动该跑什么，改了功能以后该补什么。** 日常使用实际改动所属包的测试和对应静态门禁；影响共享验证基础或范围无法局限时扩大验证。夜间 CI 与本地复刻用于全量检查，真实宿主、打包产物及用户主链路需要对应环境验证。新增违规必须导致非零退出，不允许仅输出提示后放行。

## Run the Right Checks

从仓库根目录选择适用命令。仓库当前使用 Bun 包脚本与根测试分层入口，而非 Gateway 的场景驱动 verify.sh；不把未实现的统一场景映射写成现有能力。

| 改了什么 | 怎么验 |
| --- | --- |
| 只改普通设计文档 | 运行文档结构门禁 `python3 ../../.wopal/skills/dev-doc-master/scripts/verify-docset.py docs --main DESIGN.md --strict` 与 `git diff --check`；可执行示例和测试夹具变动按实际行为检查。 |
| 普通 TypeScript 功能或修复 | 运行所属包的 typecheck、适用 lint/format 门禁及最低成本的行为测试；多包调用边界需要验证真实协作。 |
| 单元、集成或浏览器主链路 | `bun run packages/opencode/script/run-tests-root.ts --layer <unit|integration|e2e> --package <包名>`；受支持的包和分层由 [根测试入口](../packages/opencode/script/run-tests-root.ts) 决定。不支持的显式组合报错；all 仅运行支持该层的包。其它包使用自身 package.json 中的测试入口。 |
| 测试、fixture、preload 或测试配置 | 先运行 `bun run check:test-isolation`，再运行包内和根入口适用测试，核对新增测试确实进入该层。 |
| 官方 App 私有 BFF 或浏览器交互 | App 的 `check:bff`、`check:workbench-boundaries` 及包内测试；浏览器主链路运行 `bun run --cwd packages/ellamaka-app test:e2e`（含 `e2e/regression/workbench-chat-reliability.spec.ts` 验证状态弹层稳定性与实时尾部迁移锚点），仅在需要 UI 真实交互证据时扩大覆盖。 |
| 共享验证基础、分层运行器、依赖或影响无法局限 | `bun run ci:local` 复刻夜间 CI；检查相关门禁自身的测试和实际用例覆盖。 |
| DSH、Desktop 原生宿主或发布路径 | DSH 升级运行 `generate-dsh-runtime-manifest.ts --check`、`check-dsh-home-generation.ts` 与 Cordis `test:contracts` / `test:tools` / `test:ci`；Desktop 与 CLI 打包、托管 Node / 内置 pnpm 闭包安装、跨进程冲突及迁移恢复在目标 OS 隔离 Home 上验证，mock 或静态检查不能代替。 |

开发过程的局部测试与正式交付证据不是同一概念。根 `test:unit`、`test:integration`、`test:e2e` 分别选择 all；根 `test` 明确拒绝裸运行。全部包 CI 使用各包 `test:ci`，范围不等同于根分层入口。

### Installed Desktop Diagnostics

macOS 已安装制品的调试入口是 [desktop-debug.sh](../scripts/desktop-debug.sh)，不替代源码开发入口 `dev.sh desktop`。脚本以 Main、Beta 或 prod（stable）对应的已安装应用为目标，固定回环地址 `127.0.0.1`，从 9222 或指定端口起有界顺延。运行中的应用须先正常退出；端口冲突不终止其他进程。仅在监听 PID、回环地址与 CDP 响应均验证通过时报告成功。`status` 查询实际进程和连接地址，不依赖 PID 文件。应用退出释放原生 CDP 端口，调试会话由 Agent 独立清理。该入口不改变打包版应用的默认启动行为。

脚本是 `scripts/` 下的便利工具，不配自动化测试：端口顺延、进程和监听归属判断、启动参数及失败处理经代码评审把关，脚本行为与真实安装版、CDP 客户端连接一并在获授权的目标 macOS 宿主上冒烟验证，覆盖启动、状态查询与失败路径。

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

### Isolation Hierarchy

测试优先按以下顺序选择隔离方式：

1. 依赖注入：以 Layer.mock 或 factory 替换外部依赖，避免修改全局状态。
2. 进程内有范围的覆盖与恢复：spyOn + mock.restore()、包级 scopedEnv、假时钟或仓库之外的独立临时目录。禁止手写 try/finally 修改 process.env；Effect 默认 ConfigProvider 首次读取后缓存环境，需要每次读取时提供新 layer。
3. 独立子进程：无法可靠在进程内恢复的 mock.module、导入时读取环境、process.exit/process.chdir、信号处理器以及 electron-mock.ts 冲突均使用此方式。

### Package Home Isolation

TISO009 检查所有含测试的包使用以下配置之一：

- home-preload：opencode、ellamaka-core、ellamaka-desktop 经 [test].preload，在业务模块导入前调用共享 packages/ellamaka-core/test/lib/home-preload.ts。它将 TMPDIR 放在 Git 仓外，回收已退出 PID 的临时根，分配独立 WOPAL_HOME、清除继承 Git 环境，快照 process.env/cwd 并在 afterEach/afterAll 检查与恢复泄漏（仅输出变化键名、不输出值），退出时清理临时根与 SQLite 句柄。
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
| TISO101 | 测试间 process.env/cwd 泄漏 | home-preload 的 afterEach/afterAll 运行时检查 |
| TISO102 | 临时目录/git worktree 污染真实仓库 | TMPDIR 隔离及 afterAll 残留 worktree 检查 |

integration 分层由 opencode/script/run-tests.ts、ellamaka-cordis/package.json 或 `*-integration.test.ts(x)` / `*-e2e.test.ts(x)` 后缀动态决定，policy.test.ts 验证实际覆盖一致。前端还执行 check:test-order-isolation（正序、倒序、配对）。

## Shrink-Only Debt Baselines

.ci/oxlint-baseline.json 与 .ci/test-isolation-baseline.json 以 (file, rule, normalized_detail, count) 记账。

- 新键、count 增长、已解决却未扣减的较低 count 均退出 1。按键汇总计数意味着同一键同时 -1/+1 不可被基线差分发现（test-isolation/baseline.ts），须由语义评审弥补。
- lint 的基线缺失即失败，即使当前零诊断也不能通过；Git 历史中存在基线或无法证明从未存在（如浅克隆）时拒绝 lint:init。test-isolation 的缺失基线按空表比较，使已有债务全部显现。.ci/oxlint-baseline.json 保存 generatedWith.oxlint，工具升级改变诊断措辞时可能同时出现新增与过期项。
- lint:fix 与 check:test-isolation -- --fix 只扣减已解决项，存在新增违规时不写盘。
- `--seed-rule <RuleId>` 仅允许已注册规则（不含 TISO007），且不在 seededRules、当前零记录、无无关违规，同时不带 --fix/--files。TISO003/004/005/008 使用 lexer 忽略空白与注释，保留字符串/模板/正则字面量，避免仅格式变化触发基线漂移。

## Pre-Commit Hook and Nightly CI

### Pre-Commit Hook

.husky/pre-commit 并行运行 lint、format、test isolation、gitleaks（兼容 macOS bash 3.2 与 Linux dash），不运行测试、不修改 Git index。

- 暂存/删除 bunfig.toml、preload、packages/opencode/script/test-isolation/**、代码 fixture 或删除/重命名测试时，执行全量隔离检查。
- 普通暂存测试文件（*.test.*/*.spec.*）走快速 --files 检查，跳过全量 TISO007/TISO009；没有剩余文件时正常报告 skipped。
- 纯业务代码或文档变更跳过隔离扫描。

### Nightly CI and Local Parity

.github/workflows/ci.yml（夜间/手动 Linux runner）与 packages/opencode/script/ci-local.sh 通过 ci-workflow.test.ts、ci-local-parity-integration.test.ts 校验一致。两者依序执行静态门禁、单元/集成测试（bunx turbo run test:ci 与 scripts/lib/*.test.ts）、check:test-order-isolation、E2E（planLayer("e2e", "all")：opencode 与 ellamaka-app Playwright，使用 mock 传输，无 continue-on-error 兜底）。policy.test.ts 检查仓库所有非 E2E 测试文件都在 CI 无条件执行。

## Data and State Model

| Config / Artifact | Path | Owner & Contract |
| --- | --- | --- |
| Lint 债务表 | .ci/oxlint-baseline.json | opencode/script/lint-gate；提交 Git，仅 lint:fix 扣减 |
| 隔离债务表 | .ci/test-isolation-baseline.json | opencode/script/test-isolation；提交 Git，仅 --fix 扣减 |
| Lint 规则 | .oxlintrc.json | 仓库根配置 |
| 格式配置 | 根 package.json prettier 与 .prettierignore | semi:false、printWidth:120，排除继承包及 Markdown |
| CSS 规则 | packages/ellamaka-app/.stylelintrc.json | 前端 error 级 CSS 检查 |
| 隔离分层与白名单 | packages/opencode/script/test-isolation/rules.ts | policy.test.ts 对照 run-tests.ts 及 cordis test:integration（含 sqlite-migration-integration.test.ts） |
| 隔离测试 Home | 外部临时根下的 pkg-pid-随机目录 | packages/ellamaka-core/test/lib/home-preload.ts |
| 环境变量 fixture | 各包 test/fixture/process-env.ts | opencode、ellamaka-core、ellamaka-cordis、ellamaka-release、ellamaka-desktop、sdk/js、wopal-gateway-client 的独占 scopedEnv |

## Delivery Evidence

记录候选与交付基线、运行环境、实际执行命令、测试结果和未验证项。检查输出应能证明预期测试真实执行；门禁失败必须阻止交付，不能将零用例、静态检查通过或依赖缺失误报为行为测试通过。夜间与本地验证的步骤由实际脚本和策略测试核对；在 macOS 受限沙箱中不能可靠验证系统 sandbox 时，应在获授权的目标宿主另验，不借用真实用户环境。

同一候选且验证范围与环境未改变时可复用可信证据；候选或影响范围变化后补验受影响项。自动化结果不等于用户验收或授权发布。未运行的测试、真实 GUI、原生宿主和外部依赖行为必须明确标注。

## Business Rules and Failure Boundaries

1. opencode/ui 的全量 Prettier 与部分 lint 排除只限定检查范围，不免除变更代码的类型与行为验证。
2. pre-commit 读取工作区文件而非暂存 blob；部分暂存时须明确运行 format/lint:fix/check:test-isolation 后重新暂存。
3. 弱化断言、随意放大超时由语义评审发现；TISO005 机械阻断 .only 与新增 .skip/.todo。
4. 基线扣减命令发现任何新增违规时不覆盖磁盘状态。
