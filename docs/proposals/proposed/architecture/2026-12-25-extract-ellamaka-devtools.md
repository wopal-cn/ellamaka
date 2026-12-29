# 拆分仓级开发与验证工具包 ellamaka-devtools

Status: approved

- **Class**: architecture
- **Created**: 2026-12-25
- **Verification**: PENDING
- **Review**: PASS — 2026-12-29
- **Approved**: 2026-12-29 — Sam
- **Delivery**: direct

## Problem

当前仓级开发编排与质量门禁脚本全部堆积在 `packages/opencode/script/` 下，包括 `lint-gate/`、`test-isolation/`、`format/`、`run-tests-root.*`、`ci-local.sh`，以及已并入 `main` 的统一验证与隔离开发环境工具（`dev/` 与 `verify.*`）。这带来三个实际问题：

1. **包职责混淆**：`packages/opencode` 是核心引擎包（目标方向是持续瘦身），不应承载跨全仓的开发、测试编排、lint/format/隔离门禁与本地 CI 脚本；而 `packages/ellamaka-release` 明确只负责构建、发布标识、清单、清理与 npm 发布，混入日常开发工具同样会破坏职责边界。
2. **门禁盲区**：`.oxlintrc.json` 与 `.prettierignore` 排除了 `packages/opencode/**`（仅保留 `src/wopal/**` 与 `src/workbench/**`），导致仓级工具和门禁自身长期处于仓库级 lint 与格式化覆盖之外。
3. **隐式深层耦合**：`dev/setup-client.ts` 直接导入 `packages/opencode/src/` 下的 6 个内部模块（Auth、HttpApi handlers/middleware、Setup/WopalSpace host），`ellamaka-release` 的 CI 策略测试也通过相对路径深入引用 `packages/opencode/script/`。

本提案一次性清理整个 `packages/opencode/script/`（当前 61 个跟踪文件，含 22 个测试文件），将开发、验证与生成工具独立为私有工作区包 `packages/ellamaka-devtools`，使 `packages/opencode` 回归核心引擎职责、`packages/ellamaka-release` 保持纯发布职责，并让仓级工具自动纳入统一 lint、格式化、类型检查与测试隔离门禁；构建逻辑统一归 release，清理无使用价值的上游工具。

## Design Basis

- [Ellamaka 主设计](../../../DESIGN.md)及[工程守则](../../../../AGENTS.md)：仓级工具属于 Testing and Verification，不改变 Runtime、Server Host、WopalSpace 与 App 的领域所有权或依赖方向。遵循空间[测试规则](../../../../../../.wopal/rules/testing.md)。
- [测试与验证设计](../../../DESIGN-testing-verification.md)：继续保持根测试分层入口、静态门禁、隔离规则（`home-preload` / `no-global-paths`）及 `.github/workflows/ci.yml` 与 `ci-local.sh` 对等契约，仅调整工具物理归属与引用路径。
- [发布与分发设计](../../../DESIGN-distribution.md)：`packages/ellamaka-release` 保持仅承载构建、版本标识、清单、清理、上游锁、库存与 npm 发布；本提案收口现有 CLI/Node 构建和构建期模型目录逻辑，不迁入日常开发、测试编排或通用契约生成工具。
- [测试质量与 CI 加固决策](../../implemented/testing/2026-11-26-test-quality-and-ci-hardening.md)：`TISO010` 及文件级 CI 覆盖防漂移门禁（`policy.test.ts`）的既定语义不变，随 `test-isolation/` 一并迁移。
- [统一验证与隔离开发环境决策](../../implemented/testing/2026-12-21-unify-verification-environments.md)：前置依赖已交付并合入 `main`（2026-12-25 验收通过），其引入的 `dev/`、`verify.ts`/`verify.test.ts` 及 `scripts/dev.sh`、`scripts/ci/verify.sh` 成为本提案搬迁输入。同时沿用其既有约束：开发工具通过包内明确服务边界复用领域能力，不深导入领域内部实现、不新增面向正式产品的 HTTP/SDK 接口、保持真实 shell 环境继承与短时瞬态操作锁。
- 既定静态检查范围：`.oxlintrc.json` 与 `.prettierignore` 仅排除继承的 `packages/opencode` 与 `packages/ui`（及生成产物），新建 `packages/ellamaka-devtools` 默认自动进入全仓 `oxlint` 与 `prettier` 检查。

## Proposal

新增私有工作区包 `packages/ellamaka-devtools`（包名 `@wopal/ellamaka-devtools`，`private: true`），作为全仓开发编排、统一验证、质量门禁、测试分层及契约生成工具的唯一归属地；构建期逻辑收口至现有 release 包。交付后 `packages/opencode/script/` 不存在，不另建替代杂项目录或第三个包。以一次完整交付完成搬迁、解耦与引用更新，不保留旧路径转发副本。开发者、Agent、本地验证和 CI 继续使用既有仓级入口；新 checkout 按原有 frozen-lockfile 安装流程解析新工作区包，不需要用户迁移已存在的命名环境或重新配置产品。

本提案明确排除以下变更，保持既有契约不变：

- 不扩大 `packages/ellamaka-release` 的职责：仅收口已有构建与发布能力及其测试，更新消费路径，不迁入日常开发工具、测试编排或接口生成。
- 保留 `scripts/dev.sh`、`scripts/ci/verify.sh` 及根 `package.json` 的既有命令、参数、退出码与语义；根测试及统一验证入口增加 `ellamaka-devtools` 包选择，`all` 仍按支持的层级完整执行。
- 不改变用户命名隔离环境（`.wopal-space/envs/ellamaka/dev`）的目录布局、`runtime/*.json` 格式或运行时行为；不修改真实用户环境。
- 不在本提案中淘汰 `scripts/dev-legacy.sh`（待旧模式迁移完成后另行处理），但同步更新其 Node 构建入口等活跃引用。
- 不新增面向正式产品的 HTTP、SDK 或 CLI 公共接口；不将 `@wopal/ellamaka-devtools` 引入任何产品运行时依赖或打包产物；源码 checkout 内的开发、构建和生成命令可以调用独立工具入口。

### Package Ownership and Layout

`packages/ellamaka-devtools` 采用与 `packages/ellamaka-release` 一致的目录约定：

```text
packages/ellamaka-devtools/
  package.json          # @wopal/ellamaka-devtools, private: true, type: module
  tsconfig.json         # extends ../../tsconfig.json, include: ["src", "test"]
  scripts/
    ci-local.sh         # 从 packages/opencode/script/ci-local.sh 迁入
  src/
    dev/                # 原 packages/opencode/script/dev/*.ts（不含测试与 setup-client.ts）
    format/files.ts     # 原 packages/opencode/script/format/files.ts
    lint-gate/check.ts  # 原 packages/opencode/script/lint-gate/check.ts
    test-isolation/     # check.ts, scan.ts, baseline.ts, rules.ts
    run-tests-root.ts   # 原 packages/opencode/script/run-tests-root.ts
    verify.ts           # 原 packages/opencode/script/verify.ts
    testing/            # opencode 分层 runner、诊断、迁移检查、HttpApi exercise 编排
    generate/           # Public/Server/App BFF OpenAPI 与配置 Schema 生成入口
  test/
    dev/                # 原 packages/opencode/script/dev/*.test.ts
    lint-gate/          # baseline.test.ts, baseline-integration.test.ts
    test-isolation/     # baseline.test.ts, check.test.ts, policy.test.ts, preload-exit-integration.test.ts, scan.test.ts
    run-tests-root.test.ts
    verify.test.ts
    testing/            # run-modes 等工具行为测试
```

`package.json` 声明 `"exports": { "./*": "./src/*.ts" }`，提供 `typecheck`（`tsgo --noEmit`）、`test`、`test:unit`、`test:integration`、`test:ci` 及供根门禁调用的包内测试入口。`test:ci` 按既有包约定输出 JUnit：默认 `test-results/unit/junit.xml`，设置 `ELLAMAKA_TEST_RESULTS_DIR` 时写入其 `ellamaka-devtools/junit.xml`，不与其他包或并行运行覆盖。新包直接声明实际使用的 workspace 及第三方依赖（例如 `zod`、`jsonc-parser`、`typescript`、`prettier`），同步 `bun.lock`；不能依赖偶然的 hoist 或原 opencode 私有 tsconfig。目录示意用于明确职责，内部文件拆分以实际实现为准。

原 `packages/opencode/script/` 的全部 61 个跟踪文件按下表处置（目标路径相对于 `packages/`）。原 39 个直接迁移文件及 1 个 Setup 客户端之外，剩余 21 个逐一收口。工具内部可按实现需要拆分，但不得改变职责归属。

| 原条目（均在 opencode/script/） | 目标路径或处理规则 |
| --- | --- |
| `dev/`（除 `setup-client.ts`）、`verify.ts`、`verify.test.ts`、`run-tests-root.ts`、`run-tests-root.test.ts`、`lint-gate/`、`test-isolation/`、`format/`、`ci-local.sh` | 按上方 devtools 布局迁移，测试进入对应 test/ |
| `dev/setup-client.ts` | `opencode/src/wopal/dev-setup-client.ts`，领域边界而非脚本 |
| `run-tests.ts`、`bench-test-suite.ts`、`profile-test-files.ts`、`httpapi-exercise.ts`、`httpapi-exercise-runner.ts`、`check-migrations.ts` | `ellamaka-devtools/src/testing/` |
| `run-modes.test.ts` | `ellamaka-devtools/test/testing/run-modes.test.ts` |
| `fix-node-pty.ts` | `ellamaka-devtools/src/dev/fix-node-pty.ts` |
| `generate-openapi.ts`、`generate-server-openapi.ts`、`generate-app-bff-openapi.ts`、`schema.ts` | `ellamaka-devtools/src/generate/` |
| `build.ts` | 合并至现有 `ellamaka-release/src/cli/build.ts`，删除重复 CLI 构建实现 |
| `build-node.ts` | `ellamaka-release/src/cli/build-node.ts` |
| `generate.ts`、`model-catalog.ts` | `ellamaka-release/src/build/`，构建期模型目录准备 |
| `model-catalog.test.ts` | `ellamaka-release/test/model-catalog.test.ts` |
| `postinstall.mjs` | 核实旧 npm 安装脚本未进入当前 manifest、制品、发布流程后删除；若仍有必要的安装行为，由 `ellamaka-release/src/npm/` 承接并按实际需要生成发布制品内安装入口 |
| `run-workspace-server` | 核实调试 workspace 能力无现行使用需求后删除并同步 README；若仍需保留，迁至 `ellamaka-devtools/src/dev/run-workspace-server.ts`，明确目标 checkout、临时数据及进程隔离 |
| `time.ts`、`trace-imports.ts` | 核实无活跃调用及有效用途后删除；若确有需求则迁至 `ellamaka-devtools/src/testing/`，去除原开发者机器绝对路径 |

删除依据实际 manifest、工作流、脚本、测试、文档及制品引用，不以无直接 import 判定；仍有必要的能力按表列归属保留，不得为清空目录而删除有效功能或测试。原 22 个脚本测试全部迁至工具所有者（devtools 21 个、release 1 个），保留原产品 `test/` 业务回归覆盖。原 `migration/`、业务 API/Schema、Runtime 源码及正式产品 CLI 命令不因目录清理迁出。

### Build and Contract Generation Ownership

- CLI 源码构建与正式 release 构建使用 release 包内同一构建实现。保持实际使用的开发/发布入口、参数、输出目录、退出码、构建常量、品牌、目标矩阵、制品布局、DSH manifest 新鲜度门禁及 release identity 约束。原 opencode manifest 的 build 命令委托 release 入口，必要的开发/发布差异在同一实现显式处理；未使用的上游制品机制经核实后清理。模型目录的网络/离线快照、超时和发布失败策略复用原实现，测试同步迁移。
- Node sidecar 构建由 release 负责，按明确的目标 opencode checkout 解析 tsconfig、入口、migration、模型目录、依赖及 dist/node/。Desktop predev、prebuild、dev 及其夹具、隔离 dev 和 legacy dev 的调用统一更新，保留 Node 制品不含 Bun-only import 的门禁。构建和安装不可修改非目标 checkout；失败传播非零状态。
- devtools 承担生成命令编排与输出加工，Public API、完整 Server API、私有 App BFF 和 Config/TUI Schema 仍由原领域定义提供，复用原生成逻辑，不复制定义、不新增产品 HTTP/SDK 接口。跨引擎访问使用拥有方最小窄接口（遵循下节类型边界）：复用现有 Public OpenAPI JSON 生成、Server OpenAPI 对象、App BFF 合并契约与 Config/TUI Schema；导出仅提供所需的 JSON 文档或 Schema 值，不暴露整个路由、服务或运行时。兼容的正式 CLI generate 命令保留。SDK/App 生成、BFF 漂移检查、release npm smoke、生成纯度测试从目标 checkout 显式执行 devtools 入口，保持 stdout JSON、文件参数、退出码、生成语义、无 Home 副作用及 Public/Server/BFF 隔离。
- fix-node-pty 由根 postinstall 显式执行 devtools 中只依赖安装期可用模块的入口，定位目标 opencode 包，保留权限修复及 Windows 跳过行为，不依赖已构建 SDK 或整包初始化。数据库迁移检查和 HTTP exercise 仍以 opencode 工作目录、配置与测试夹具执行；HTTP exercise 通过子进程执行目标 checkout 内已有 `test/server/httpapi-exercise/index`，保留模式、超时、进程组清理与缺失/跳过失败规则，避免直接 import 测试内部实现引入传递别名；仅搬迁工具入口。

### Dependency Direction and In-Process Setup Boundary

1. **单向依赖，严禁成环**：`@wopal/ellamaka-devtools` 处于依赖图最顶层，可依赖 `@wopal/ellamaka-core`、`@wopal/wopalspace`、`@wopal/ellamaka-sdk`、`@wopal/wopal-gateway-client` 以及 `@wopal/ellamaka`（仅限 Setup 和契约生成所需窄接口）。任何产品包（含 `opencode`、`ellamaka-core`、`ellamaka-release`、`ellamaka-desktop`、`ellamaka-app`、`wopalspace`）的 `dependencies` 与 `devDependencies` 均不得引用 `@wopal/ellamaka-devtools`。
2. **`dev-setup-client` 窄接口边界**：
   - 将原 `dev/setup-client.ts` 迁为 `packages/opencode/src/wopal/dev-setup-client.ts`，在 `packages/opencode/package.json` 的 exports 中增加显式子路径 `./wopal/dev-setup-client`，以 `types` 优先指向窄接口声明（如 `./src/wopal/dev-setup-client.d.ts`），`default` 指向 `./src/wopal/dev-setup-client.ts`。其余 wildcard 保持不变。
   - 导出函数签名保持等价：`createSetupClient(home: string, space: string, git: GitRunner): { wopalSpace: EllamakaClient["wopalSpace"]; dispose: () => Promise<void> }`。
   - `packages/opencode/src/index.ts`、`src/node.ts` 等正式运行时与 CLI/Desktop 构建入口不得导入该模块；不新增任何公共 HTTP/SDK 路由。
   - `packages/ellamaka-devtools/` 中不得存在任何 `@/` 或 `packages/opencode/src/` 深层导入。Setup 客户端保留真实路由、锁定指定 Home、拒绝认证写入、禁止绑定真实用户配置及 `dispose()` 资源释放语义；初始化成功与失败均释放本次客户端资源。
   - 窄接口在 devtools 的执行目录和类型检查上下文中必须可解析：opencode 的 `@/`、`#db` 等内部解析规则不能依赖启动目录偶然生效。经 tsgo/Bun 最小实验确认：源码直接导出导致传递 `@/` 类型解析失败，条件导出可隔离声明并保留 Bun 源码加载。声明仅引用可独立解析的公开类型；实现显式约束同一签名，由 opencode 类型检查和类型契约测试防止声明漂移。契约生成所需窄接口同样遵循该规则。不得大范围改写上游别名、不加全局 alias、运行时 shim 或类型检查豁免；以完整真实调用链验证，不以最小实验替代业务验证。
3. **跨包验证消费方处理**：`ellamaka-release` 的 `ci-workflow.test.ts` 与 `ci-local-parity-integration.test.ts` 更新 `planLayer`、`jobSteps`、`select` 及本地 CI shell 的引用，pre-commit 集成测试同步真实门禁路径与断言。测试只读验证允许相对引用仓级工具，不为此添加产品包 manifest 反向依赖；禁止产品运行时源码消费 devtools。仓库开发、安装、生成和发布入口允许按显式目标 checkout 路径执行独立工具进程（含 opencode manifest 委托、SDK/App 生成和 release npm smoke），不引入反向 manifest 依赖、跨包源码类型依赖或 Turbo 环。`ellamaka-core/test/home-isolation-integration.test.ts` 当前不引用迁移工具，无需改其路径，保留其隔离回归验证。
4. **保留测试规划的单一事实源**：opencode 单包 runner 及 `INTEGRATION_DIRS` / `planning` 整体迁至 devtools 的 `src/testing/run-tests.ts`；隔离扫描器、根 runner 与覆盖策略测试从同一事实源读取。opencode manifest 的四个分层命令委托该入口，runner 明确以目标 opencode checkout 的 `test/`、bunfig、preload、cwd 与原参数执行；移除旧 `script/` 测试发现分支，迁移用例由新所有者按原层级及 CI 执行。对其他包的集成用例仍由各自 `test:integration` 脚本派生。仓级测试允许引用 core/wopalspace 的既有测试夹具，不改变产品依赖方向。

### Root Entry Points, Quality Gates, and Path Resolution

1. **薄壳与根脚本路径更新**：
   - 根 `package.json` 的 `lint`、`lint:fix`、`lint:init`、`lint:files`、`format`、`format:check`、`check:test-isolation`、`ci:local`、`test:unit`、`test:integration`、`test:e2e`、`test:isolation-gate`、`test:lint-gate` 全部改指 `packages/ellamaka-devtools/` 下对应路径。
   - 根 `postinstall`、opencode manifest 的测试、构建、诊断入口与 SDK/App/Release/Desktop 实际调用均改为新归属，不保留旧路径转发。
   - `scripts/dev.sh` 改为执行 `packages/ellamaka-devtools/src/dev/cli.ts`；`scripts/ci/verify.sh` 改为执行 `packages/ellamaka-devtools/src/verify.ts`。
   - `.husky/pre-commit` 中 `format/files.ts` 与 `test-isolation/*` 路径规则同步更新。
   - `turbo.json` 为 devtools 的实际构建前置配置任务依赖（例如 SDK build），以冷 checkout 的 frozen-lockfile 安装后直接运行验证为准。不能依赖先运行 opencode 测试或另一个包留下的产物；不得引入 Turbo 调度环。
   - 根 `run-tests-root` 的包名解析、层级映射、帮助与 `all` 规划加入 `ellamaka-devtools`：unit 只执行单元用例，integration 执行显式归属的宿主/跨模块集成用例，不声明无用的 e2e 层；显式选择不支持的层非零退出。`verify.sh --list`、`check --package ellamaka-devtools --layer unit|integration` 复用同一规划。`test:integration` 的实际文件清单必须能被既有 `deriveIntegrationFiles` 解析，不另建层级副本。
   - 根 `test:isolation-gate`、`test:lint-gate` 保留为可独立运行的门禁自测入口，调用新包同一测试集合，CI `job checks` 和本地 `full` 保留先验门禁自测、后验 package-ci 的执行关系；若使用包内脚本委托，CI 文件级覆盖分析必须追踪实际执行的包脚本，不能仅以脚本名称或 manifest 存在判定覆盖。
2. **路径深度与子进程定位**：
   - `run-tests-root.ts`、`verify.ts`、`test-isolation/check.ts`、`dev/cli.ts` 及搬迁后的测试夹具按新层级重新计算仓库根路径（优先复用 `findRepoRoot(import.meta.dir)`，或显式校准 `..` 层数）。
   - `src/dev/services.ts` 通过 `import.meta.dir` 启动同目录 `frontend.ts` 与 `watcher.ts`，`test/dev/` 中直接启动子进程的测试改为指向 `src/dev/frontend.ts`。
   - `test/test-isolation/policy.test.ts` 更新为 devtools 内 runner 的单一规划契约；迁移后的 `run-modes.test.ts` 保留分层、后缀、参数、cwd、失败行为断言，删除已不存在的 script 扫描断言，改由根 runner 和 CI 策略证明新所有者执行迁移用例。
   - 同时校准从 `import.meta.dir` 推导的包根/仓根、shell 入口、fixture、生成的测试命令及其 cwd；命名环境仍按目标 checkout 解析源码，同一环境不能混用不同 checkout。移动后的 watcher、frontend 子进程必须使用目标 checkout 对应源码，禁止监视 devtools 变更触发产品 backend reload。
3. **自动纳入 Lint、Format 与隔离门禁**：
   - 不在 `.oxlintrc.json` 或 `.prettierignore` 中排除 `packages/ellamaka-devtools`。迁入文件若触发既有 lint 或格式化问题，在本次交付中直接修复，不抬高 `.ci/oxlint-baseline.json` 或 `.ci/test-isolation-baseline.json` 基线。
   - `packages/ellamaka-devtools` 优先满足 `no-global-paths`；如实际可达 `Global`，按扫描器契约配置包级 `bunfig.toml` 与 `test/preload.ts`，在导入前调用 core 的 `installHomePreload` 并建立 `guardProcessState`，采用本包独立前缀及必要运行时 preload。包级测试和根门禁入口均不得绕过所需 preload。原 `preload-exit-integration.test.ts` 通过子进程运行 opencode 的 `test/preload.ts` 验证退出和 SIGKILL 残留回收，搬迁后显式指定被验证的 opencode 包 cwd/preload；若新包采用 Home preload，同样覆盖新包入口的隔离和回收。
   - 门禁自身移入 `src/` 后仍按实际测试/工具职责检查，迁移所有旧文件名相关的合法规则引用、测试夹具、文件归属与基线检查。保留 TISO010 禁止通过读产品源码替代行为断言的语义；不为新包加整包豁免，不通过重新 seed 或改路径转移旧债。
   - 所有迁移后的非 E2E 测试（含 `test/dev/*-integration.test.ts`、迁入 release 的模型目录测试）必须被无条件执行的 CI 入口覆盖，由 `policy.test.ts` 强制验证。迁移前后以实际执行的文件集合建立旧路径到新路径的一一对应，检查 `test:unit`、`test:integration`、`test:ci`、两项根门禁自测及 CI parity；既有用例不得因目录变化漏跑、误分层或新增跳过。依赖真实宿主的既有检查保持原层和执行条件，缺前置条件明确 `BLOCKED` 非零退出。
   - 失败语义不变：任一路径解析错误、缺少脚本、lint/format/隔离回归或测试未归属均须以非零退出阻断。
4. **文档与规则同步**：交付时更新 `docs/DESIGN.md` 的 Testing and Verification Source Carrier 与 `docs/DESIGN-testing-verification.md` 的职责、入口、层级和路径；同步 `docs/DESIGN-distribution.md`、`docs/DESIGN-ellamaka-sdk.md` 与受影响的接口生成说明，以及项目双语 AGENTS、opencode 包及测试规则、release/Desktop/App/wopalspace 适用规则、`scripts/README.md`、项目开发技能及其他有效引用（含仓内现行 CI、脚本、测试）。历史决策仅按技能同步必要事实链接，不改写既有决策；未交付前不修改现行 DESIGN。

## Design Decisions

1. **开发工具与构建发布分属两个包，彻底移除引擎 script 目录**
   - 背景：仓级工具需要移出 `packages/opencode/script/`，候选落点为新建私有包或并入既有 `packages/ellamaka-release`。
   - 决定：新建 `@wopal/ellamaka-devtools`（`private: true`），与本提案标题一致。
   - 理由：`ellamaka-release` 当前仅依赖 `@wopal/ellamaka-core` 和 `semver`，承担构建与发布安全边界；并入 `dev/`、Playwright 编排与门禁扫描器会引入无关依赖并模糊发布包审计范围。反之，CLI/Node 构建与构建期模型目录属于 release 既定职责；合并重复实现而非在 devtools 再维护构建系统。
2. **将 `setup-client.ts` 收口为 `@wopal/ellamaka/wopal/dev-setup-client` 单一导出，而非绕过 HTTP 路由**
   - 背景：`dev/ontology.ts` 初始化开发环境时通过 `setup-client.ts` 进程内调度真实 HTTP/SDK/Setup 路由，而 `setup-client.ts` 依赖 6 个 `opencode/src/` 内部模块。
   - 决定：把该文件移至 `packages/opencode/src/wopal/dev-setup-client.ts`，由 `@wopal/ellamaka` 显式 types/default 条件导出提供单一窄接口。
   - 理由：既消除了 `devtools` 对 `opencode/src/` 内部文件的多点深导入，也保留了 `dev.sh init` 对真实 Setup/HTTP 路由契约的校验，且 `src/wopal/` 已受 `oxlint` 约束、不进入正式产品入口。
3. **跨包门禁测试保留相对导入，不声明 `ellamaka-devtools` 为 `devDependencies`**
   - 背景：`ellamaka-release` 的既有 CI 测试直接引用 `run-tests-root` 与 `verify`，而 `ellamaka-devtools` 依赖 `@wopal/ellamaka-core` 及 opencode（后者依赖 release）。
   - 决定：既有 CI 测试仅更新相对路径为新包对应路径，不修改产品包的 `package.json` 依赖声明。
   - 理由：避免工作区依赖环与 Turbo 调度环，同时保留仓级策略测试的现有调用方式。

## Acceptance criteria

1. **包边界与迁移完整性（静态核查，Agent 执行，复用/核对 `packages/ellamaka-devtools` 与 `packages/opencode/script/`）**：
   - `packages/ellamaka-devtools/package.json` 声明 `"name": "@wopal/ellamaka-devtools"`、`"private": true`、`"type": "module"`、`typecheck`、`test`、`test:ci`。
   - 对照实施基线的全部原跟踪文件（当前 61 个，若基线有变动一并纳入）逐项确认迁移、合并或有证据删除；`packages/opencode/script/` 不存在（含旧转发文件、空目录、未跟踪残留），不在引擎中创建同职责替代目录。当前基线的 22 个测试均归 devtools（21）或 release（1）且有实际执行覆盖；实施基线如有新增脚本测试也不得遗漏；release 未新增日常开发或门禁编排逻辑。删除项附实际消费与制品检查依据。
   - `git diff` 与实际 workspace 依赖图确认未新增任何产品包对 `@wopal/ellamaka-devtools` 的依赖或调度环；新包直接依赖均已声明，`bun install --frozen-lockfile` 在独立候选 checkout 成功。
2. **耦合与打包隔离（静态与构建核查，Agent 执行）**：
   - `packages/ellamaka-devtools/` 下零 `@/` 或 `packages/opencode/src/` 深层导入；`dev/ontology.ts` 仅通过 `@wopal/ellamaka/wopal/dev-setup-client` 调用进程内 Setup 客户端。
   - 从 devtools 的 cwd 运行实际 Setup 集成测试，证明窄接口可加载、真实路由行为与原实现相同，成功及失败后释放客户端，指定 Home 外无写入；新包及 opencode 类型检查通过；确认显式条件导出声明与实现签名一致，tsgo 从 devtools 独立解析且不穿透引擎内部别名，Bun 从 devtools 加载真实实现。契约生成窄接口同样验证。
   - 通过实际 CLI/Desktop 构建的依赖闭包或产物检查证明正式入口不包含 `dev-setup-client.ts` 或 devtools；私有包不进入 npm 发布清单或产品运行时依赖闭包，不新增公共 HTTP/SDK 接口。
3. **入口与引用一致性（静态搜索 + 命令校验，Agent 执行）**：
   - `scripts/dev.sh`、`scripts/ci/verify.sh`、根 `package.json`、`.husky/pre-commit` 及现行规则与使用文档（排除本提案的迁移说明、独立评审记录及历史文档）中不存在残留的 `packages/opencode/script/` 活跃引用；同时检查各包相对路径、manifest、CI、fixture、动态路径拼接及实际调用命令。根 postinstall、opencode 四层测试与构建命令、Desktop、SDK/App 与 npm smoke 的路径指向新归属。
   - 执行 `./scripts/dev.sh help`、`./scripts/dev.sh tui -h`、`./scripts/dev.sh desktop -h`、`./scripts/ci/verify.sh --list`，从仓根与其他 cwd 均正常输出并退出 0；`TEST_PLAN_OUTPUT=1 bun run test:unit` / `test:integration` 包含 devtools 对应层，`check --package ellamaka-devtools --layer e2e` 明确拒绝并非零退出。
4. **静态门禁与隔离契约（自动化门禁，Agent 执行，无豁免）**：
   - `.oxlintrc.json` 与 `.prettierignore` 未排除 `packages/ellamaka-devtools`。
   - `bun run typecheck`、`bun run lint`、`bun run format:check`、`bun run check:test-isolation` 全部退出 0，且 `.ci/oxlint-baseline.json` 与 `.ci/test-isolation-baseline.json` 未新增债务项。
5. **测试覆盖与 CI 对等（自动化测试，Agent 执行，更新既有门禁测试并新增包级 `test:ci`）**：
   - `bun run test:isolation-gate`（含 `policy.test.ts` 对 `packages/ellamaka-devtools` 与零漏跑非 E2E 测试的校验）、`bun run test:lint-gate`、`bun run --cwd packages/ellamaka-devtools test:ci` 全部通过。
   - 迁移后的 devtools `test/testing/run-modes.test.ts` 与 release `test/model-catalog.test.ts` 及更新路径后的既有测试全部通过：`packages/ellamaka-release/test/{ci-workflow.test.ts,ci-local-parity-integration.test.ts,precommit-hook-integration.test.ts}`、`packages/ellamaka-core/test/home-isolation-integration.test.ts`。
   - 复用根 runner、verify、门禁策略及 CI parity 测试，并增加 devtools 的层级归属、独立执行及缺失/失败用例阻断断言；按旧路径与新所有者比较迁移前后实际测试文件集合，验证 opencode 单包 runner 的 unit/integration/e2e/all 仍覆盖原业务测试，不以总数、零用例或缓存命中代替覆盖证据。JUnit 在统一验证指定目录下独立生成。
   - 共享验证基础影响全仓，按既有设计运行 `scripts/ci/verify.sh full`（若宿主不具备前置条件，记录 `BLOCKED` 并在获授权目标环境补验）；不得将未执行或部分通过报告为全量通过。
6. **开发环境行为无回退（集成测试 + 隔离临时目录冒烟，Agent 执行，禁止触碰用户 `.wopal-space/envs/ellamaka/dev`）**：
   - 迁入 `packages/ellamaka-devtools/test/dev/` 的全部单元与宿主集成测试在系统临时目录下通过（含 `NODE_ENV=test` 下随机端口、真实 shell 继承、`--cwd`、`--no-rebuild`、子命令 `-h`、本体切换与恢复对照）。
   - 复用环境初始化/重复 init、启动与停止、worktree 归属、失败清理、候选本体切换/恢复、watcher 的已有 L2 用例；使用临时夹具证明路径移动后实际启动命令、子进程和日志/登记归属正确，失败不污染真实 Home，不遗留本次资源。未改变的 GUI 与真实模型行为不新增人工回归要求；若实现改变实际宿主启动链路，按既有 L4 约定在用户授权的命名环境补验。
   - 用户验收仅确认开发工具职责边界及交付结果，无需代替 Agent 运行自动化检查。
7. **构建、安装及契约生成（自动化测试与实际制品核验，Agent 执行）**：
   - 通过现行 CLI 构建与发布验证入口、实际本机 CLI/Node sidecar 构建及 Desktop 构建消费链核查单一构建实现、版本/渠道/身份注入、DSH manifest、模型目录与迁移数据、目标输出和 Node-only 约束；保留已有发布目标矩阵测试、模型目录及制品门禁。不得实际发布、上传、改动真实用户环境；跨平台制品未实际构建时如实记录，按既有交付验证补验。
   - 冷 checkout 冻结依赖安装验证 root postinstall 能独立执行且权限修复正确；失败退出与原行为一致。测试诊断、HttpApi exercise 与数据库迁移检查使用目标包 cwd 及原参数；复用现有测试及最小隔离执行验证。
   - 实际运行 SDK/OpenAPI 和 App BFF 生成与检查、配置 Schema 生成（输出临时目录）及 release npm packed contract/smoke；复用 contract-export-purity 集成测试及正式 CLI generate 路径，确认生成内容与迁移前语义一致、公开/私有接口不串漏、Home 无写入、失败非零。不要求重复运行诊断工具的长时间性能采样；验证命令能启动、正确选择目标并传播失败即可。
8. **文档与规则校验（自动化门禁，Agent 执行）**：
   - 同步上述有效文档、规则及主设计 Source Carrier；使用 `verify-docset.py docs --main DESIGN.md --strict --check-sync --base origin/main`、`verify-proposals.py docs/proposals` 与 `git diff --check` 核验，通过后方可交付。
