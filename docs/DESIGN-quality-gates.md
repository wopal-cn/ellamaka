# DESIGN — Quality Gates

> **Status**: Active
> **Updated**: 2026-11-29
> **Parent**: `./DESIGN.md`
> **Parent Architecture**: `../../../docs/products/wopal-space/DESIGN.md`
> **Parent Product**: `../../../docs/products/wopal-space/PRD.md`
> **Scope**: 全仓代码静态检查（lint、格式化、CSS）、测试隔离门禁、本地提交钩子与夜间 CI 测试覆盖

## Overview and Scope

Ellamaka 用一套统一的质量门禁挡住两类常见问题：一是代码里的潜在缺陷与格式漂移（lint、Prettier、CSS），二是测试互相污染或漏跑（进程内状态泄漏、假测试、CI 漏覆盖）。每项检查只要出现新增违规就会以非 0 退出码直接失败，不再只打警告了事。

因为夜间 CI 按产品成本约束只在定时和手动触发时运行（详见 [Distribution](./DESIGN-distribution.md)），日常实时拦截由本地 `.husky/pre-commit` 承担，交付前由 `bun run ci:local` 做全量复核。

- **Owned Here**：lint / 格式化 / CSS 的检查范围与规则取舍、测试隔离策略与包级 Home 基座、TISO 门禁规则、只缩不扩的债务基线机制、提交钩子路由、夜间 CI 与本地副本的测试覆盖与执行顺序。
- **Handled Elsewhere**：跨项目通用测试原则与 TDD 判定归 WopalSpace 装配的 `testing.md`；Agent 日常开发命令与行为守则归根 [AGENTS.md](../AGENTS.md)；发布流水线与 CI 触发策略归 [Distribution](./DESIGN-distribution.md)。
- **Source Carrier**：`.oxlintrc.json`、`.prettierignore`、`packages/opencode/script/lint-gate/`、`packages/opencode/script/format/`、`packages/opencode/script/test-isolation/`、`packages/ellamaka-core/test/lib/`、`packages/ellamaka-app/script/check-test-order-isolation.ts`、`.ci/oxlint-baseline.json`、`.ci/test-isolation-baseline.json`、`.husky/pre-commit`、`.github/workflows/ci.yml`、`packages/opencode/script/ci-local.sh`。

## Usage and Interface Contracts

质量门禁通过仓库根 `package.json` 暴露统一命令，本地开发、提交钩子与 CI 共用同一套检查器：

```text
# 静态代码检查
bun run lint                                   # 全仓 lint 校验；新增违规、次数上升、stale 或缺少基线均退出码 1
bun run lint:fix                               # 只扣除已修掉的 lint 存量债；有新增或上升时拒绝写入
bun run lint:init                              # 仅在 Git 历史从未建过基线的仓库初始化一次
bun run lint:files <file>...                   # 仅校验指定文件的 lint（提交钩子用），不改写基线
bun run test:lint-gate                         # 运行 lint 门禁检查器自身单测
bun run format                                 # 对格式化范围内的已跟踪文件执行 prettier --write
bun run format:check                           # 对同一范围执行 prettier --check
bun run --cwd packages/ellamaka-app lint:css   # 检查前端 CSS 规则（stylelint error 级）

# 测试隔离与本地全量预检
bun run check:test-isolation                         # 全仓测试隔离静态扫描 + 基线校验
bun run check:test-isolation -- --fix                # 只扣除已修掉的隔离存量债；有新增或上升时拒绝写入
bun run check:test-isolation -- --seed-rule <RuleId> # 受限一次性新规则建账（见下方基线章节）
bun run check:test-isolation -- --files <path>...    # 局部文件模式（提交钩子用），跳过全仓 TISO007 与包级 TISO009
bun run test:isolation-gate                          # 运行测试隔离检查器与 CI 覆盖策略测试
bun run --cwd packages/ellamaka-app check:test-order-isolation  # 前端单测正序、倒序与成对顺序隔离回归
bun run ci:local                                     # 夜间 CI 的本地完整副本（交付前执行）
```

调用方约束：

- **`must`**：静态检查入口通过 `git ls-files` 获取已跟踪文件清单再交给工具，不依赖目录遍历，避免被上层目录的 `.gitignore` 影响导致本地与 CI 结果不一致。
- **`must`**：改动测试文件、测试辅助代码、preload 或测试配置后，在跑对应包测试前先在仓库根执行 `bun run check:test-isolation`。
- **`must`**：测试临时文件只能写入 `.wopal-space/.tmp/` 或包内作用域临时目录 fixture，并在 `finally` 中删除；禁止在仓库根 `.tmp` 或任何 `packages/*/.tmp` 创建目录。
- **`must not`**：禁止用 `--max-warnings=<N>` 数字预算代替精确基线；禁止手工调大基线文件里的条目或次数，也禁止靠改环境变量名、拆分字符串等方式绕过检查。
- **`may`**：提交钩子对排除范围之外的路径直接放行；极少数必须保留的固定 preload（如 `packages/ellamaka-desktop/electron-mock.ts`）或扫描器负样本（如 `packages/ellamaka-app/script/fixtures/src/leaky.test.ts`）通过精确单文件路径登记白名单，不记入债务基线。

## Static Code Checks

lint（`oxlint`）、格式化（`prettier`）与 CSS（`stylelint`）由不同工具承担，改动方式和风险不同，因此分别划定范围。

默认状态下这三类工具偏向“只打警告不阻断”，导致报告里塞满噪音、真 bug 被淹没。这里的取舍很直接：**新增违规一律失败，会引发运行时缺陷的存量清零，结构性误报的规则明确关闭。**

### Lint 范围与规则取舍

检查范围按代码归属划分，不按“好不好修”划分。排除意味着整个路径不进入检查，而不是关掉报错留着当噪音。

| 范围                                                                                                         | 是否检查                       | 理由                                                                         |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------ | ---------------------------------------------------------------------------- |
| 自有 package（`ellamaka-*`、`llm`、`sdk`、`wopalspace`、`plugin`、`http-recorder`、`effect-drizzle-sqlite`） | 检查                           | 本仓拥有并维护                                                               |
| `packages/opencode`、`packages/ui` 中的上游继承代码                                                          | 不检查                         | 上游文件只做最小定制，缺陷由上游维护                                         |
| `packages/opencode/src/wopal/`、`packages/opencode/src/workbench/`                                           | 检查                           | 位于上游包内但由本仓自研；lint 只读不改文件，纳入安全                        |
| 生成代码（`**/gen/`、`**/*.gen.ts`）                                                                         | 不检查                         | 下次生成会覆盖，应在生成器或源头修正                                         |
| `poc/`                                                                                                       | 不检查                         | 实验目录，生命周期单独决定                                                   |
| 测试代码                                                                                                     | 检查，关闭 9 条纯风格类型规则  | `no-floating-promises` 等在测试里同样指向真漏 await；仅豁免零运行时影响规则 |

明确停检的三条规则（停检是有意权衡，不代表类型检查已等价覆盖）：

| 规则                                  | 停检理由                                                                                        | 保留的替代保护                                                                |
| ------------------------------------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `typescript/no-unsafe-type-assertion` | 标记所有 `as` 断言；抽样均为外部输入的合法边界收窄，规则无法区分必要收窄与危险断言              | TypeScript `strict` 检查断言之外的类型一致性；代码评审关注新增 `as`           |
| `typescript/consistent-return`        | `strict` 下混合返回值已推断为 `T \| undefined`，规则只要求多写一句显式 `return undefined`       | 类型检查覆盖返回类型一致性；如需查漏 `return`，另行评估 `noImplicitReturns`   |
| `typescript/unbound-method`           | 抽样 20 条全为误报（Effect 静态方法、SolidJS 解构 `use`、显式 `.call(this)`）                   | 代码评审与测试覆盖；承认类实例方法脱离 `this` 的风险未被类型检查等价覆盖      |

测试路径额外关闭 9 条不影响运行时的类型风格规则（8 条 `no-unnecessary-*` / `no-redundant-*` / `no-duplicate-*` / `no-extraneous-class` 以及 `await-thenable`），保留 `no-floating-promises`、`no-base-to-string`、`restrict-template-expressions`、`no-unused-vars`。

### 格式化与 CSS 范围

格式化会重写整文件，因此范围比 lint 更窄：

| 范围                                                                                 | 是否检查 | 理由                                                                           |
| ------------------------------------------------------------------------------------ | -------- | ------------------------------------------------------------------------------ |
| 自有 package 与仓库根的自有配置、脚本                                                | 检查     | 本仓拥有并维护                                                                 |
| `packages/opencode`、`packages/ui` 整个 package（含 `src/wopal/`、`src/workbench/`） | 不检查   | 整文件重排会与上游制造大量合并冲突（`src/wopal/` 与 `src/workbench/` 仅跑 lint）|
| 生成代码、构建产物（`out/`、`dist/`、`release/` 下的生成清单）                       | 不检查   | 非手写文件，重排无意义                                                         |
| 测试代码                                                                             | 检查     | 测试同样由本仓维护                                                             |
| Markdown 文档（`*.md`）                                                              | 不检查   | 保留作者编排格式，提交钩子与 CI 共用该排除规则；密钥扫描仍覆盖暂存文档         |

CSS 检查仅覆盖 `packages/ellamaka-app`，规则统一设为 `error` 级，违规即失败。

## Test Isolation and Runtime Harness

同一个 Bun 测试进程里的所有测试文件共享同一份 `process.env`、模块缓存、文件系统路径和 Effect 单例。只要前一个测试改了全局状态却没彻底还原，就会污染后面的测试，表现为“单跑全绿、换个文件顺序就随机挂掉”。

### 三种隔离方式（按优先级选用）

1. **依赖注入（首选）**：把外部依赖做成可替换的服务或工厂（如 `Layer.mock(Service, { ... })`、`MCP.ClientFactoryService`）。替身只在当前用例或当前 Effect Layer 生效，不碰全局状态，也不受文件加载顺序影响。
2. **进程内有限覆盖与自动还原**：只用于修改后能彻底复原的状态——`spyOn` 配合 `mock.restore()`、调用时才读取的环境变量（必须通过各包 `test/fixture/process-env.ts` 的 `scopedEnv`，禁止在测试里手写 `try/finally`）、fake timers、落在任何 Git 仓库之外的独立临时目录，以及单个用例独占的 `globalThis` 槽位。
   - Effect `ConfigProvider` 默认层会在首次读取时缓存 `process.env`，事后再改环境变量无效；需要按调用读取环境配置时应显式构造新 provider。
3. **独立子进程**：当依赖在同进程里无法安全还原时，必须起独立子进程——例如测试 `mock.module` 本身、模块在 import 阶段就读取环境变量、`process.exit` / `process.chdir` / 信号处理、无法注入的第三方模块替换，或需要和固定 preload（如 `electron-mock.ts`）冲突的另一套全局替身。

### 包级 Home 隔离基座

仓库内每个含可执行测试文件的 package（无论测试位于 `test/`、`src/`、`script/` 还是嵌套包或 E2E 目录，按最近 `package.json` 归属）必须属于以下两类之一：

1. **`home-preload`**（当前为 `packages/opencode`、`packages/ellamaka-core`、`packages/ellamaka-desktop`）：在 `bunfig.toml` 的 `[test].preload` 中接入共享基座 `packages/ellamaka-core/test/lib/home-preload.ts`。它在任何业务模块读取 `Global.Path` 之前完成四件事：
   - 把 `TMPDIR` 重定向到所有 Git 仓库之外，防止测试里建临时 Git 仓库或跑 `git worktree add` 污染真实仓库的 `.git/worktrees`；
   - 清理之前异常退出（`SIGKILL` 等进程已不存在）遗留的带归属标记临时目录，再为当前进程创建独占的 `WOPAL_HOME` 并剥离 Git 定位环境变量；
   - 记录初始化完成后的 `process.env` 与 `cwd` 快照，在每个用例（`afterEach`）和文件（`afterAll`）结束后核对是否有泄漏——有泄漏先强制恢复再报错，且日志只打印环境变量名与变更类型（`added`/`removed`/`changed`），绝不打印变量值以防密钥泄露；
   - 测试正常结束或调用 `process.exit()` 时，执行包自定义的清理钩子（如关闭 SQLite 连接）并删除独占临时目录。
2. **`no-global-paths`**（其余测试包）：测试入口及沿导入链可达的辅助文件均不引用 `Global`、`Global.Path.*` 或绑定真实 Home 的 `defaultLayer`。一旦引入这类依赖，必须先升级为 `home-preload`，或改用 `Global.layerWith(...)` / `Layer.mock`。

**运行时验证标准**：把 `WOPAL_HOME` 指向一个不存在的空哨兵目录后运行该包真实测试命令，测试必须全绿，且结束后该哨兵目录未被创建、本机真实 Home 未被修改。三个 `home-preload` 包各自配有独立子进程集成测试验证目录逃逸、状态守卫与退出回收。

### 测试隔离规则与门禁对照

| 门禁    | 要拦的问题                         | 检查方式                                                                                             |
| ------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------- |
| TISO001 | 普通测试调用 `mock.module`         | AST 扫描，排除精确白名单文件后命中基线外记录即失败                                                   |
| TISO002 | 测试直接改写或删除环境变量         | AST 扫描 `process.env` / `Bun.env` 的赋值与 `delete`，要求改走包内 `scopedEnv`                       |
| TISO003 | 用固定等待替代同步信号             | AST 扫描 `sleep` / `delay` / `setTimeout` / `waitFor` / `Effect.sleep` 等等待调用                    |
| TISO004 | unit 层做真实外部 I/O              | AST 扫描非 integration 层的子进程、`fs.watch`、`@parcel/watcher`、未遮蔽的全局 `fetch`/`globalThis.fetch` |
| TISO005 | 提交 `.only` 或新增 `.skip`/`.todo` | AST 扫描 `.only`（一律禁止）与基线外新增的 `.skip`/`.todo`                                           |
| TISO006 | 直接写共享目录或固定 `/tmp`        | AST 扫描对 `Global.Path.*` 或写死 `/tmp` 路径的写入                                                  |
| TISO007 | 基线残留已修掉的过期条目           | 全仓对比当前违规数，任何基线条目计数高于当前实际次数即失败                                           |
| TISO008 | 普通测试直接开 Bun `.concurrent`   | AST 识别来自 `bun:test` 的 `.concurrent` 调用（含别名与命名空间导入）                                |
| TISO009 | 用了全局路径却缺少合规 Home preload | 扫描全仓测试与可达辅助文件，核对 `bunfig.toml`、测试脚本参数与 preload 在加载业务代码前完成重定向  |
| TISO010 | 读产品源码做字面匹配假测试         | AST 追踪测试读取已追踪产品源码文件并拿文本断言（`toContain`/`toMatch`/正则等）；当前基线与白名单均为 0 |
| TISO101 | `home-preload` 包泄漏 env 或 cwd   | 共享基座在三包的 `afterEach`/`afterAll` 强校验并还原，仅输出键名与变化类型                           |
| TISO102 | 临时目录或 worktree 污染真实仓库   | 共享基座把三包 `TMPDIR` 移出仓库；`opencode` 在 `afterAll` 查孤儿 worktree；策略测试锁定拒绝仓库内根 |

几处关键判定边界：

- **局部变量遮蔽的 `fetch`（`TISO004`）**：测试里用局部变量、参数、顶层声明或导入自行定义的模拟 `fetch` 会放行；但 `globalThis.fetch` 始终视为真实网络调用拦截。
- **并发测试例外（`TISO008`）**：禁止直接写 `test.concurrent` / `describe.concurrent`，允许单测内部并发操作自身独占资源。`packages/opencode/test/lib/cli-process.ts::cliIt.concurrent` 每次独占临时 Home、随机端口与子进程，属于审查通过的例外。
- **Preload 委托校验（`TISO009`）**：preload 文件委托给相对导入的共享安装函数时，扫描器要求在顶层无条件调用（异步函数必须 `await`），并对被调函数本体做同样严格的顺序检查——`WOPAL_HOME` 赋值前的动态 `import()` 一律拒绝，赋值之后放行，且必须包含 `afterAll` 清理。
- **假测试放行条件（`TISO010`）**：只拦“读取真实存在的仓库产品源码（`.ts`/`.tsx`/`.js`/`.jsx`/`.mjs`/`.cjs`/`.sh`/`.css`，排除 `fixtures/`、测试自身和 `.yml`/`.json`/`.md` 等非源码文件）+ 做字符串/正则匹配断言”。读源码后交给 `Function`/VM/子进程执行、用 TypeScript Compiler API 做 AST 结构分析、或路径无法静态解析的动态读取均放行。
- **Integration 分层同步**：`rules.ts` 中的集成测试目录与文件清单直接从 `packages/opencode/script/run-tests.ts` 和 `packages/ellamaka-cordis/package.json` 推导，并由 `policy.test.ts` 每次强校验一致；也可以用 `-integration.test.ts(x)` / `-e2e.test.ts(x)` 后缀标记分层。
- **前端顺序隔离回归**：`packages/ellamaka-app/script/check-test-order-isolation.ts` 用正序、倒序和共享状态的成对文件组合运行前端单测，拦住依赖特定文件顺序才能通过的隐藏污染。

## Shrink-Only Debt Baselines

lint（`.ci/oxlint-baseline.json`）与测试隔离（`.ci/test-isolation-baseline.json`）共用同一套“精确记账、只许减不许增”的债务账本机制，每条记录四个字段：文件路径、规则名、详情（诊断消息或规范化代码片段）、出现次数 `count`。

四条铁律缺一不可：

1. **新键失败**：出现账本里没有的「文件 + 规则 + 详情」组合 → 退出码 1。
2. **次数上升失败**：同一个键的当前出现次数高于账本记录 → 退出码 1。
3. **过期额度（stale）失败**：修掉违规后账本里的数字变大了 → 同样退出码 1，必须运行 `lint:fix` 或 `check:test-isolation -- --fix` 同步扣掉，防止日后在同一键里偷偷引入新违规去“顶替”老额度。
4. **fix 只缩不扩**：`lint:fix` 与 `--fix` 只要发现任何新键或次数上升，立刻拒绝写入、保持文件原样并退出码 1。

`lint:files` 也会检查所选文件的过期条目。删除某个产生存量诊断的调用或导入后，运行 `lint:fix` 扣除对应条目，局部 lint 才能通过。

补充边界：

- **基线文件缺失**：lint 门禁在文件缺失时一律失败，即便当前告警为 0；只能从 Git 历史恢复，只有历史上从未建过基线的仓库才能执行 `lint:init`（Git 探测失败或浅克隆无法证明时按“已建过”处理，拒绝初始化）。测试隔离门禁在文件缺失时按空基线对比，所有存量违规直接显式失败。
- **新 TISO 规则一次性建账（`--seed-rule <RuleId>`）**：上线新隔离规则时不放宽 `--fix`，而是用一次性种子命令入账，且同时满足五项前提才会写入并永久记入 `seededRules`：
  1. 目标规则已在 `RULES` 注册且可种子（排除 `TISO007`）；
  2. 目标规则未出现在持久化字段 `seededRules` 中（即使存量清零后也永久禁止再次种子，`--fix` 始终保留该字段）；
  3. 当前基线中该规则条目数为 0；
  4. 仓库内其他规则零新增违规；
  5. 未与 `--fix` 或 `--files` 混用。
- **精度与格式化稳定**：基线按聚合计数生效，因此一次提交里在同一键下“删一处、加一处”无法靠计数区分（这是为避免行号随排版漂移而接受的权衡）。`TISO003`/`004`/`005`/`008` 的代码片段在入账前经 TypeScript 词法扫描去掉 token 间空白、换行、注释与尾逗号，完整保留字符串/模板/正则字面量内部字符，避免无关排版调整触发误报；`oxlint` 基线记录工具版本号 `generatedWith`，升级工具导致报错文案变化时显式失败并按需审阅迁移。

## Pre-Commit Hook and Nightly CI

### 本地提交钩子（`.husky/pre-commit`）

提交钩子并行汇集四项独立检查：**lint、格式化、测试隔离、密钥扫描（gitleaks）**。任一项失败不会短路其余检查，但最终整体阻止提交。钩子兼容 macOS bash 3.2 与 Linux dash，不跑 `bun test`，也不自动改写 Git 暂存区。

测试隔离检查按暂存变更分三档路由，兼顾拦截精度与秒级体验：

| 档位 | 触发条件                                                                                                                                             | 执行命令                                                    |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| 全量 | 暂存或删除/重命名旧路径涉及 `bunfig.toml`、含 `preload` 路径、`packages/opencode/script/test-isolation/**`、代码类测试辅助/fixture，或删除/重命名测试文件 | `bun run check:test-isolation`                              |
| 局部 | 未命中全量，但暂存了普通测试文件（`*.test.*` / `*.spec.*`）                                                                                          | `bun run check:test-isolation -- --files <staged...>`       |
| 跳过 | 仅改普通业务代码、文档或非代码 fixture 数据                                                                                                          | 跳过（0 开销）                                              |

`--files` 局部模式只跑文件级规则，显式跳过全仓 `TISO007`（不受未暂存的过期基线干扰）与包级 `TISO009`，绝不改写基线；过滤后若无适用测试文件（0 个），显式输出 `skipped` 而非假报通过。

### 夜间 CI 与本地副本（`ci.yml` / `ci-local.sh`）

- **触发策略**：`.github/workflows/ci.yml` 仅在 nightly 定时与手动触发运行，不在 push/PR 触发；夜间 CI 负责兜底 `--no-verify` 绕过与环境漂移。`packages/opencode/script/ci-local.sh` 是它的本地手写副本，两处增删步骤必须同步维护，并由 `ci-workflow.test.ts` 与 `ci-local-parity-integration.test.ts` 锁定一致。
- **执行顺序**：两处都在静态门禁之后先跑全仓常规单测（`bunx turbo run test:ci`）与根目录脚本单测（`scripts/lib/*.test.ts`），最后再跑前端顺序隔离（`check:test-order-isolation`），避免把普通断言失败包装成顺序隔离故障。
- **全仓非 E2E 零漏跑门禁**：`packages/opencode/script/test-isolation/policy.test.ts` 实际解析 `ci.yml` 中无条件启用的测试入口与忽略规则，校验除 E2E 和负样本夹具外，全仓每个测试文件都有真实执行的 CI 归属（零豁免）。`@wopal/ellamaka-sdk` 及其下游 `@wopal/ellamaka-release` 的 `test:ci` 通过 `turbo.json` 声明 `build` 前置依赖，确保干净环境先编译再测试。
- **E2E 归属锁定**：`planLayer("e2e", "all")` 是 E2E 包归属的唯一来源，当前包含 `opencode`（`*-e2e.test.ts`）与 `ellamaka-app`（Playwright 套件）。两处入口都必须预先安装 Chromium 并逐包执行 `bun run test:e2e`，不得出现 `continue-on-error`、条件跳过或 `|| true`。E2E 只用 mock 传输，不依赖外网或真实密钥。

## Data and State Model

| 状态 / 配置        | 路径                                                                                             | 维护方                                            | 生命周期与规则                                                             |
| ------------------ | ------------------------------------------------------------------------------------------------ | ------------------------------------------------- | -------------------------------------------------------------------------- |
| lint 债务基线      | `.ci/oxlint-baseline.json`                                                                       | `packages/opencode/script/lint-gate/`             | 随代码提交；只经 `lint:fix` 收缩，不接受手工放大                           |
| 测试隔离债务基线   | `.ci/test-isolation-baseline.json`                                                               | `packages/opencode/script/test-isolation/`        | 随代码提交；日常仅 `--fix` 收缩，新规则首次建账仅经受限 `--seed-rule`      |
| lint 配置          | `.oxlintrc.json`                                                                                 | 仓库根                                            | 检查范围、停检规则与测试路径 override 的唯一来源                           |
| 格式化配置         | 根 `package.json` 的 `prettier` 字段、`.prettierignore`                                          | 仓库根                                            | 固定 `semi: false`、`printWidth: 120`，排除上游包与 `*.md`                 |
| CSS 规则           | `packages/ellamaka-app/.stylelintrc.json`                                                        | `packages/ellamaka-app`                           | 全部规则为 error 级，违规即失败                                            |
| 隔离分层与白名单   | `packages/opencode/script/test-isolation/rules.ts`                                               | `packages/opencode/script/test-isolation/`        | 与 `run-tests.ts` 及包 `package.json` 同步；由 `policy.test.ts` 强制对账   |
| 进程独占测试 Home  | `<repo外 tempRoot>/<pkg-prefix>-<pid>-*/`                                                        | `packages/ellamaka-core/test/lib/home-preload.ts` | 三包共享创建并写归属标记；正常由 `afterAll`/`exit` 删除，残留由后续按 PID 回收 |
| 进程状态基线快照   | 进程内存快照（`process.env`、`cwd`）                                                             | `packages/ellamaka-core/test/lib/home-preload.ts` | 三包测试初始化后捕获；`afterEach`/`afterAll` 校验并强制恢复后抛错          |
| 包级环境作用域助手 | `packages/{opencode,ellamaka-core,ellamaka-cordis,ellamaka-release}/test/fixture/process-env.ts` | 各所属 package                                    | 同包测试修改 `process.env` 的唯一入口                                      |

## Business Rules and Failure Boundaries

- **保护范围实话实说**：上游包 `packages/opencode` 与 `packages/ui` 中除 `src/wopal/`、`src/workbench/` 外的文件不在 lint 与格式化保护内；`home-preload` 仅保障 `WOPAL_HOME`、`TMPDIR` 与 Git worktree 隔离，无法证明未接入接缝的第三方库不会写其他宿主目录，评审时仍需留意。
- **部分暂存的已知限制**：`.husky/pre-commit` 读取工作区文件而非 Git index，同一个文件既有已暂存改动又有未暂存改动时可能漏检或误判。接受此限制，不让钩子自动改写暂存区；遇到问题时显式运行 `bun run format`、`bun run lint:fix` 或 `bun run check:test-isolation`。
- **删弱断言靠人工评审**：`.only` 与新增 `.skip`/`.todo` 由 `TISO005` 自动阻断；删除断言、放宽超时掩盖竞态等行为由代码评审人工把关，不启用高误报的 `expect` 计数规则。
- **失败输出与恢复**：
  - lint 失败时打印文件、规则、消息及「基线/当前」次数并区分新键、上升、过期；过期运行 `bun run lint:fix`，新违规直接修代码。
  - 格式化失败提示运行 `bun run format`；CSS 违规由 stylelint 直接报错。
  - 测试隔离失败时打印规则号、文件路径、行号（或过期条目）与修复建议；确认属于已修债务再运行 `bun run check:test-isolation -- --fix`，新增违规改用 DI、`scopedEnv` 或独立进程，绝不扩大基线。
  - `lint:fix` 或 `check:test-isolation -- --fix` 检测到放大时拒绝写入，基线文件逐字节保持不变。

## Key Decisions

| Decision                                | Summary & Rationale                                                                                                                                                  | Proposal                                                                                              |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| 静态隔离防线、三包共享基座与夜间 CI 加固 | 上线 `TISO010` 拦截源码字面匹配假测试并设一次性 `--seed-rule` 守住 `--fix` 只缩不扩；不迁移至 Oxlint 以免丢失上游包一半测试覆盖；三包统一复用共享 `home-preload` 并脱敏环境变量日志；补齐全仓非 E2E 与 E2E 夜间 CI 覆盖并前置常规单测。 | [2026-11-26-test-quality-and-ci-hardening](./proposals/implemented/testing/2026-11-26-test-quality-and-ci-hardening.md) |
