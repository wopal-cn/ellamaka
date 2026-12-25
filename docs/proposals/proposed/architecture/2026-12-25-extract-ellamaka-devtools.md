# 拆分仓级开发与验证工具包 ellamaka-devtools

Status: proposed

- **Class**: architecture
- **Created**: 2026-12-25
- **Verification**: PENDING

## Problem

当前仓级开发编排与质量门禁脚本全部堆积在 `packages/opencode/script/` 下，包括 `lint-gate/`、`test-isolation/`、`format/`、`run-tests-root.*`、`ci-local.sh`，以及正在并入 `main` 的统一验证与隔离开发环境工具（`dev/` 与 `verify.*`）。这带来三个实际问题：

1. **包职责混淆**：`packages/opencode` 是核心引擎包（目标方向是持续瘦身），不应承载跨全仓的开发、测试编排、lint/format/隔离门禁与本地 CI 脚本；而 `packages/ellamaka-release` 明确只负责构建、发布标识、清单、清理与 npm 发布，混入日常开发工具同样会破坏职责边界。
2. **门禁盲区**：`.oxlintrc.json` 与 `.prettierignore` 排除了 `packages/opencode/**`（仅保留 `src/wopal/**` 与 `src/workbench/**`），导致仓级工具和门禁自身长期处于仓库级 lint 与格式化覆盖之外。
3. **隐式深层耦合**：`dev/setup-client.ts` 直接导入 `packages/opencode/src/` 下的 6 个内部模块（Auth、HttpApi handlers/middleware、Setup/WopalSpace host），其他包测试（`ellamaka-release`、`ellamaka-core`）也通过相对路径深入引用 `packages/opencode/script/`。

本提案将仓级开发与验证工具独立为私有工作区包 `packages/ellamaka-devtools`，使 `packages/opencode` 回归核心引擎职责、`packages/ellamaka-release` 保持纯发布职责，并让仓级工具自动纳入统一 lint、格式化、类型检查与测试隔离门禁。

## Design Basis

- [测试与验证设计](../../../DESIGN-testing-verification.md)：继续保持根测试分层入口、静态门禁、隔离规则（`home-preload` / `no-global-paths`）及 `.github/workflows/ci.yml` 与 `ci-local.sh` 对等契约，仅调整工具物理归属与引用路径。
- [发布与分发设计](../../../DESIGN-distribution.md)：`packages/ellamaka-release` 保持仅承载构建、版本标识、清单、清理、上游锁、库存与 npm 发布；本提案不向其迁入任何开发或验证工具。
- [测试质量与 CI 加固决策](../../implemented/testing/2026-11-26-test-quality-and-ci-hardening.md)：`TISO010` 及文件级 CI 覆盖防漂移门禁（`policy.test.ts`）的既定语义不变，随 `test-isolation/` 一并迁移。
- [统一验证与隔离开发环境决策](../../implemented/testing/2026-12-21-unify-verification-environments.md)：作为本提案的前置合并依赖——待该提案交付并合入 `main` 后，其引入的 `dev/`、`verify.ts`/`verify.test.ts` 及 `scripts/dev.sh`、`scripts/ci/verify.sh` 成为本提案搬迁输入。同时沿用其既有约束：开发工具通过包内明确服务边界复用领域能力，不深导入领域内部实现、不新增面向正式产品的 HTTP/SDK 接口、保持真实 shell 环境继承与短时瞬态操作锁。
- 既定静态检查范围：`.oxlintrc.json` 与 `.prettierignore` 仅排除继承的 `packages/opencode` 与 `packages/ui`（及生成产物），新建 `packages/ellamaka-devtools` 默认自动进入全仓 `oxlint` 与 `prettier` 检查。

## Proposal

新增私有工作区包 `packages/ellamaka-devtools`（包名 `@wopal/ellamaka-devtools`，`private: true`），作为全仓开发编排、统一验证、质量门禁与测试分层入口的唯一归属地。实施排期在[统一验证与隔离开发环境决策](../../implemented/testing/2026-12-21-unify-verification-environments.md)合入 `main` 之后，以一次完整迁移完成搬迁、解耦与引用更新，避免跨分支双份维护。

本提案明确排除以下变更，保持既有契约不变：

- 不修改 `packages/ellamaka-release` 的职责或源码（除更新其测试中指向 `run-tests-root`、`format/files.ts`、`test-isolation/*` 的路径引用）。
- 不改变 `scripts/dev.sh`、`scripts/ci/verify.sh` 及根 `package.json` 对外暴露的命令名、参数、退出码或语义。
- 不改变用户命名隔离环境（`.wopal-space/envs/ellamaka/dev`）的目录布局、`runtime/*.json` 格式或运行时行为；不修改真实用户环境。
- 不在本提案中淘汰 `scripts/dev-legacy.sh`（待旧模式迁移完成后另行处理）。
- 不新增面向正式产品的 HTTP、SDK 或 CLI 公共接口；不将 `@wopal/ellamaka-devtools` 引入任何产品包或打包产物。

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
  test/
    dev/                # 原 packages/opencode/script/dev/*.test.ts
    lint-gate/          # baseline.test.ts, baseline-integration.test.ts
    test-isolation/     # baseline.test.ts, check.test.ts, policy.test.ts, preload-exit-integration.test.ts, scan.test.ts
    run-tests-root.test.ts
    verify.test.ts
```

`package.json` 声明 `"exports": { "./*": "./src/*.ts" }` 以及脚本 `typecheck`（`tsgo --noEmit`）、`test` 与 `test:ci`（写入 `test-results/unit/junit.xml`）。

`packages/opencode/script/` 全量归属划分如下：

| 归属 | 条目 | 依据 |
| --- | --- | --- |
| 迁入 `packages/ellamaka-devtools` | `dev/`（除 `setup-client.ts`）、`verify.ts`、`verify.test.ts`、`run-tests-root.ts`、`run-tests-root.test.ts`、`lint-gate/`、`test-isolation/`、`format/`、`ci-local.sh` | 跨全仓开发编排、验证入口、测试分层与静态门禁 |
| 迁入 `packages/opencode/src/wopal/` | `dev/setup-client.ts` → `src/wopal/dev-setup-client.ts` | 唯一依赖 `opencode/src/` 内部 HTTP/Host 实现的进程内初始化客户端 |
| 保留在 `packages/opencode/script/` | `build.ts`、`build-node.ts`、`fix-node-pty.ts`、`postinstall.mjs`、`check-migrations.ts`、`generate.ts`、`generate-openapi.ts`、`generate-server-openapi.ts`、`generate-app-bff-openapi.ts`、`schema.ts`、`model-catalog.ts`、`model-catalog.test.ts`、`run-tests.ts`、`run-modes.test.ts`、`bench-test-suite.ts`、`profile-test-files.ts`、`httpapi-exercise.ts`、`httpapi-exercise-runner.ts`、`run-workspace-server`、`time.ts`、`trace-imports.ts` | 仅服务 `opencode` 包自身构建、安装、代码生成、单包测试分层、性能分析与上游本地调试 |

### Dependency Direction and In-Process Setup Boundary

1. **单向依赖，严禁成环**：`@wopal/ellamaka-devtools` 处于依赖图最顶层，可依赖 `@wopal/ellamaka-core`、`@wopal/wopalspace`、`@wopal/ellamaka-sdk`、`@wopal/wopal-gateway-client` 以及 `@wopal/ellamaka`（仅限下述单一导出）。任何产品包（含 `opencode`、`ellamaka-core`、`ellamaka-release`、`ellamaka-desktop`、`ellamaka-app`、`wopalspace`）的 `dependencies` 与 `devDependencies` 均不得引用 `@wopal/ellamaka-devtools`。
2. **`dev-setup-client` 窄接口边界**：
   - 将原 `dev/setup-client.ts` 迁为 `packages/opencode/src/wopal/dev-setup-client.ts`，复用 `packages/opencode/package.json` 既有 `"exports": { "./*": "./src/*.ts" }` 暴露为 `@wopal/ellamaka/wopal/dev-setup-client`。
   - 导出函数签名保持等价：`createSetupClient(home: string, space: string, git: GitRunner): { wopalSpace: EllamakaClient["wopalSpace"]; dispose: () => Promise<void> }`。
   - `packages/opencode/src/index.ts`、`src/node.ts` 等正式运行时与 CLI/Desktop 构建入口不得导入该模块；不新增任何公共 HTTP/SDK 路由。
   - `packages/ellamaka-devtools/src/dev/` 中不得存在任何 `@/` 或 `packages/opencode/src/` 深层导入。
3. **跨包测试消费方处理**：`packages/ellamaka-release/test/ci-workflow.test.ts`、`packages/ellamaka-release/test/ci-local-parity-integration.test.ts` 与 `packages/ellamaka-core/test/home-isolation-integration.test.ts` 将相对导入从 `../../opencode/script/...` 更新为 `../../ellamaka-devtools/src/...`，不向 `ellamaka-release` 或 `ellamaka-core` 的 `package.json` 添加对 `@wopal/ellamaka-devtools` 的依赖，避免与 `devtools -> ellamaka-core` 形成工作区依赖环。

### Root Entry Points, Quality Gates, and Path Resolution

1. **薄壳与根脚本路径更新**：
   - 根 `package.json` 的 `lint`、`lint:fix`、`lint:init`、`lint:files`、`format`、`format:check`、`check:test-isolation`、`ci:local`、`test:unit`、`test:integration`、`test:e2e`、`test:isolation-gate`、`test:lint-gate` 全部改指 `packages/ellamaka-devtools/` 下对应路径。
   - `scripts/dev.sh` 改为执行 `packages/ellamaka-devtools/src/dev/cli.ts`；`scripts/ci/verify.sh` 改为执行 `packages/ellamaka-devtools/src/verify.ts`。
   - `.husky/pre-commit` 中 `format/files.ts` 与 `test-isolation/*` 路径规则同步更新。
   - `turbo.json` 视 `packages/ellamaka-devtools` 依赖关系配置 `@wopal/ellamaka-devtools#test:ci` 前置任务（如依赖 `@wopal/ellamaka-sdk#build`）。
2. **路径深度与子进程定位**：
   - `run-tests-root.ts`、`verify.ts`、`test-isolation/check.ts`、`dev/cli.ts` 及搬迁后的测试夹具按新层级重新计算仓库根路径（优先复用 `findRepoRoot(import.meta.dir)`，或显式校准 `..` 层数）。
   - `src/dev/services.ts` 通过 `import.meta.dir` 启动同目录 `frontend.ts` 与 `watcher.ts`，`test/dev/` 中直接启动子进程的测试改为指向 `src/dev/frontend.ts`。
   - `test/test-isolation/policy.test.ts` 更新对 `packages/opencode/script/run-tests.ts` 的只读校验路径；`packages/opencode/script/run-modes.test.ts` 原先断言 `script/run-tests-root.test.ts`，改为断言保留在 `packages/opencode/script/` 下的测试文件（如 `script/run-modes.test.ts`）。
3. **自动纳入 Lint、Format 与隔离门禁**：
   - 不在 `.oxlintrc.json` 或 `.prettierignore` 中排除 `packages/ellamaka-devtools`。迁入文件若触发既有 lint 或格式化问题，在本次交付中直接修复，不抬高 `.ci/oxlint-baseline.json` 或 `.ci/test-isolation-baseline.json` 基线。
   - `packages/ellamaka-devtools` 优先满足 `no-global-paths`；若 `check:test-isolation` 静态可达性分析经 `@wopal/ellamaka/wopal/dev-setup-client` 追踪到 `Global` 导致要求 `home-preload`，则按扫描器契约为 `packages/ellamaka-devtools` 配置标准 `bunfig.toml` 复用 `packages/ellamaka-core/test/lib/home-preload.ts`，不添加扫描器豁免。
   - 所有迁移后的非 E2E 测试（含 `test/dev/*-integration.test.ts`）必须被无条件执行的 CI 入口（`turbo run test:ci` 等）覆盖，由 `policy.test.ts` 强制验证。若某测试依赖宿主条件无法在 `test:ci` 执行，须沿用 `run-tests-root` / CI 的既有分层归属规则，不得静默漏跑。
   - 失败语义不变：任一路径解析错误、缺少脚本、lint/format/隔离回归或测试未归属均须以非零退出阻断。
4. **文档与规则同步**：交付时同步 `AGENTS.md`、`AGENTS.zh-CN.md`、`packages/opencode/test/AGENTS.md`、`scripts/README.md` 与 `docs/DESIGN-testing-verification.md` 中的路径引用，并核对 `packages/ellamaka-release/test/precommit-hook-integration.test.ts` 等集成测试断言。

## Design Decisions

1. **新建 `packages/ellamaka-devtools`，不并入 `packages/ellamaka-release`**
   - 背景：仓级工具需要移出 `packages/opencode/script/`，候选落点为新建私有包或并入既有 `packages/ellamaka-release`。
   - 决定：新建 `@wopal/ellamaka-devtools`（`private: true`），包名在批准前可按用户偏好微调。
   - 理由：`ellamaka-release` 当前仅依赖 `@wopal/ellamaka-core` 和 `semver`，承担构建与发布安全边界；并入 `dev/`、Playwright 编排与门禁扫描器会引入无关依赖并模糊发布包审计范围。
2. **将 `setup-client.ts` 收口为 `@wopal/ellamaka/wopal/dev-setup-client` 单一导出，而非绕过 HTTP 路由**
   - 背景：`dev/ontology.ts` 初始化开发环境时通过 `setup-client.ts` 进程内调度真实 HTTP/SDK/Setup 路由，而 `setup-client.ts` 依赖 6 个 `opencode/src/` 内部模块。
   - 决定：把该文件移至 `packages/opencode/src/wopal/dev-setup-client.ts`，由 `@wopal/ellamaka` 既有 wildcard exports 提供单一窄接口。
   - 理由：既消除了 `devtools` 对 `opencode/src/` 内部文件的多点深导入，也保留了 `dev.sh init` 对真实 Setup/HTTP 路由契约的校验，且 `src/wopal/` 已受 `oxlint` 约束、不进入正式产品入口。
3. **跨包门禁测试保留相对导入，不声明 `ellamaka-devtools` 为 `devDependencies`**
   - 背景：`ellamaka-core` 与 `ellamaka-release` 的既有测试直接引用 `run-tests-root` 与 `test-isolation/{check,scan}`，而 `ellamaka-devtools` 本身依赖 `@wopal/ellamaka-core`。
   - 决定：上述 3 个测试文件仅更新相对路径为 `../../ellamaka-devtools/src/...`，不修改对应包的 `package.json` 依赖声明。
   - 理由：彻底避免 `ellamaka-core ↔ ellamaka-devtools` 工作区依赖环与 Turbo 调度环，变更面最小。

## Acceptance criteria

1. **包边界与迁移完整性（静态核查，Agent 执行，复用/核对 `packages/ellamaka-devtools` 与 `packages/opencode/script/`）**：
   - `packages/ellamaka-devtools/package.json` 声明 `"name": "@wopal/ellamaka-devtools"`、`"private": true`、`"type": "module"`、`typecheck`、`test`、`test:ci`。
   - 表列应迁入项全部位于 `packages/ellamaka-devtools/`，应保留项仍在 `packages/opencode/script/`，`packages/ellamaka-release/src/` 未新增任何开发或门禁逻辑。
   - `git diff` 确认未新增任何产品包对 `@wopal/ellamaka-devtools` 的依赖。
2. **耦合与打包隔离（静态与构建核查，Agent 执行）**：
   - `packages/ellamaka-devtools/` 下零 `@/` 或 `packages/opencode/src/` 深层导入；`dev/ontology.ts` 仅通过 `@wopal/ellamaka/wopal/dev-setup-client` 调用进程内 Setup 客户端。
   - `packages/opencode/src/index.ts`、`src/node.ts` 及 CLI/Desktop 构建产物不导入 `dev-setup-client.ts`；未新增公共 HTTP/SDK 接口。
3. **入口与引用一致性（静态搜索 + 命令校验，Agent 执行）**：
   - `scripts/dev.sh`、`scripts/ci/verify.sh`、根 `package.json`、`.husky/pre-commit` 及非历史文档（排除 `docs/proposals/archived/`、`docs/proposals/implemented/`、`docs/research/`）中不存在残留的 `packages/opencode/script/{dev,verify,lint-gate,test-isolation,format,run-tests-root,ci-local}` 活跃路径引用。
   - 执行 `./scripts/dev.sh help`、`./scripts/dev.sh tui -h`、`./scripts/dev.sh desktop -h` 及 `TEST_PLAN_OUTPUT=1 bun run test:unit` 均正常输出且退出码为 0。
4. **静态门禁与隔离契约（自动化门禁，Agent 执行，无豁免）**：
   - `.oxlintrc.json` 与 `.prettierignore` 未排除 `packages/ellamaka-devtools`。
   - `bun run typecheck`、`bun run lint`、`bun run format:check`、`bun run check:test-isolation` 全部退出 0，且 `.ci/oxlint-baseline.json` 与 `.ci/test-isolation-baseline.json` 未新增债务项。
5. **测试覆盖与 CI 对等（自动化测试，Agent 执行，更新既有门禁测试并新增包级 `test:ci`）**：
   - `bun run test:isolation-gate`（含 `policy.test.ts` 对 `packages/ellamaka-devtools` 与零漏跑非 E2E 测试的校验）、`bun run test:lint-gate`、`bun run --cwd packages/ellamaka-devtools test:ci` 全部通过。
   - 更新路径后的既有测试全部通过：`packages/opencode/script/run-modes.test.ts`、`packages/ellamaka-release/test/{ci-workflow.test.ts,ci-local-parity-integration.test.ts,precommit-hook-integration.test.ts}`、`packages/ellamaka-core/test/home-isolation-integration.test.ts`。
   - 经 `scripts/ci/verify.sh full`（或等价全量门禁）验证所有受影响包及 CI parity 通过。
6. **开发环境行为无回退（集成测试 + 隔离临时目录冒烟，Agent 执行，禁止触碰用户 `.wopal-space/envs/ellamaka/dev`）**：
   - 迁入 `packages/ellamaka-devtools/test/dev/` 的全部单元与宿主集成测试在系统临时目录下通过（含 `NODE_ENV=test` 下随机端口、真实 shell 继承、`--cwd`、`--no-rebuild`、子命令 `-h`、本体切换与恢复对照）。
   - 用户确认（人工复核）：仅需确认包名与目录归属符合预期，并授权合入与收口；无需重新手测已有未变更的用户流程。
7. **文档与规则校验（自动化门禁，Agent 执行）**：
   - 同步 `AGENTS.md`、`AGENTS.zh-CN.md`、`packages/opencode/test/AGENTS.md`、`scripts/README.md`、`docs/DESIGN-testing-verification.md` 后，`verify-docset.py docs --main DESIGN.md --strict`、`verify-proposals.py docs/proposals` 与 `git diff --check` 全部退出 0。
