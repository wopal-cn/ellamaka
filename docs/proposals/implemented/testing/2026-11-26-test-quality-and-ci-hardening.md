# Test Quality, Gate Enforcement, and CI Coverage Hardening

Status: implemented

- **Class**: testing
- **Created**: 2026-11-26
- **Approved**: 2026-11-27 — Sam (愚佛)
- **Authorized scope**: Decisions 1–4 (`TISO010` static gate with `--seed-rule` and `--files` pre-commit hook, closing non-E2E CI coverage blind spots and reordering CI steps, unifying `home-preload` harness after clearing `ellamaka-core` env leaks, and zeroing out the `TISO010` baseline); excludes clearing legacy 615 isolation debt, running `bun test` in pre-commit, changing nightly/manual CI trigger policy, and cross-repo `.wopal` rule updates (tracked separately via `ontology-evolution`).
- **Delivery**: plan

## Problem

仓库原有测试隔离基座（`bun run check:test-isolation`）存在四个结构性缺口：

1. **源码文本匹配假测试反复产生并误伤重构**：测试直接读取产品源码做字符串/正则匹配，在逻辑损坏时不报警、在正常重构时碎裂，缺乏静态 AST 阻断。
2. **本地提交缺隔离门禁，CI 执行顺序失真**：秒级静态隔离检查未接入 `.husky/pre-commit`，新增违规要到夜间 CI 才暴露；且 `ci.yml` 与 `ci-local.sh` 先跑 `Test order isolation` 再跑常规 `Unit tests`，把普通断言回归包装成顺序隔离失败。
3. **夜间 CI 存在非 E2E 测试覆盖盲区**：多个 package 缺少 `test:ci`、`ellamaka-cordis` 存在未纳入 CI 的孤儿集成测试、根 `scripts/lib/*.test.ts` 未进 CI、`@wopal/ellamaka-sdk` 测试缺少构建前置。
4. **多包 `home-preload` 基座防护不对等**：仅 `packages/opencode/test/preload.ts` 具备仓库外 `TMPDIR`、`TISO101` 环境变量/`cwd` 泄漏硬守卫、Git 定位变量剥离与 `exit`/`ESRCH` 目录回收，`ellamaka-core` 与 `ellamaka-desktop` 仅重定向 `WOPAL_HOME`。

## Design Basis

- [DESIGN — Test Isolation](../../../DESIGN-testing-isolation.md)：进程隔离模型、包级 Home 基座、`TISO001`–`TISO010` / `TISO101`–`TISO102` 门禁语义、收缩基线与文件级 CI 覆盖门禁的现时契约。
- [DESIGN — Static Quality Gates](../../../DESIGN-quality-gates.md)：`.husky/pre-commit` 四项并行检查与 CI/本地副本双处同步的现时契约。
- [DESIGN — Distribution](../../../DESIGN-distribution.md)：CI 保持仅 nightly + manual 触发的产品成本约束（未改变）。
- [AGENTS.md](../../../../AGENTS.md)：仓库级测试隔离守则与按变更风险分档验证阶梯。

## Decision

### 1. `TISO010` 静态 AST 门禁、受限基线种子与 `pre-commit` 分层路由

- 在 `packages/opencode/script/test-isolation/` 上线规则 `TISO010`，通过 TypeScript AST 与词法作用域追踪识别测试文件读取仓库已追踪产品源码并流向文本匹配断言（`toContain`/`toMatch`/`indexOf`/`includes`/`match`/`matchAll`/`RegExp.test`）的模式；放行执行型（`Function`/VM/子进程）、AST 分析型、非源码契约文件（`.yml`/`.json`/`.md`）与无法静态解析的动态路径（失败开放），并保留精确单文件路径白名单机制（当前为空）。
- 在 `check.ts` 提供一次性受限种子选项 `--seed-rule <RuleId>`，仅当目标规则已注册可种子、未出现在持久化 `seededRules` 中、当前基线计数为 0、仓库无其他规则新增且未与 `--fix`/`--files` 混用时写入存量，守住日常 `--fix`「只许减不许增」底线。
- 在 `check.ts` 提供 `--files <path>...` 局部模式（仅运行文件级规则，跳过全仓 `TISO007` 与包级 `TISO009`，绝不改写基线；0 个适用文件时显式输出 `skipped`），并接入 `.husky/pre-commit` 三档路由：触及配置/preload/门禁脚本/代码类测试辅助与 fixture 或删除/重命名测试与基座文件时运行全量；仅改普通测试文件时运行 `--files`；业务代码与非代码 fixture 跳过。
- `TISO004` 补齐局部/顶层 `fetch` 遮蔽识别并拦截 `globalThis.fetch`；`TISO003`/`004`/`005`/`008` 的基线 `detail` 经 TypeScript 词法扫描器做格式无关归一化（完整保留字符串、模板与正则字面量内部字符）。

### 2. 全仓非 E2E 与 E2E 夜间 CI 覆盖补齐与顺序重排

- 为原先缺失 `test:ci` 的 6 个 package（`wopalspace`、`ellamaka-desktop`、`ellamaka-release`、`llm`、`sdk/js`、`ellamaka-brand`）补齐离线 `test:ci`，在 `turbo.json` 为 `@wopal/ellamaka-sdk` 声明 `build` 前置依赖；`ellamaka-cordis` 全包 61 个文件按沙箱依赖完整分派至 `checks` 与 `slow`；根 `scripts/lib/*.test.ts` 与 `opencode` / `ellamaka-app` E2E 套件一并纳入 `.github/workflows/ci.yml` 与 `packages/opencode/script/ci-local.sh`。
- 在 `packages/opencode/script/test-isolation/policy.test.ts` 建立文件级 CI 覆盖防漂移门禁，基于 `ci.yml` 无条件启用的入口校验全仓非 E2E 测试零漏跑。
- 在 `ci.yml` 与 `ci-local.sh` 两处将 `Unit tests` 与 `Root script tests` 移至 `Test order isolation` 之前，并由 `packages/ellamaka-release/test/ci-workflow.test.ts` 与 `ci-local-parity-integration.test.ts` 锁定顺序与双处一致性。

### 3. 三包共享 `home-preload` 隔离基座与 `TISO101` 守卫

- 将通用进程隔离原语统一收口至 `packages/ellamaka-core/test/lib/home-preload.ts`（配合同目录 `temp-root.ts`、`process-state-guard.ts`、`git-env.ts`），由 `opencode`、`ellamaka-core`、`ellamaka-desktop` 三个 `home-preload` 包复用；`TISO009` 同步支持校验被委托的共享安装 helper 的静态/动态导入顺序、无条件 `WOPAL_HOME` 赋值与 `afterAll` 清理。
- 先将 `ellamaka-core` 存量阻塞 `TISO101` 的环境改写迁至 `scopedEnv`，再统一启用硬守卫；`process-state-guard.ts` 诊断仅输出环境变量名与变更类型（`added`/`removed`/`changed`），不打印值以防密钥泄入测试与 CI 日志。

### 4. `TISO010` 存量债务清零

- 以 `--seed-rule TISO010` 实扫基线为唯一清单，按无价值删除、抽纯函数接缝改写为行为测试、拆分混合契约三类标准逐批清理，将全仓 `TISO010` 基线归零且 `TISO010_WHITELIST` 保持为空。

## Design Decisions

- **不放宽 `--fix`，单设永久锁定的 `--seed-rule <RuleId>`**：防止日常运行 `--fix` 将新引入的违规合法化；已种子规则永久写入 `seededRules`，清零后不可再次种子。
- **不将 TISO 规则迁移至 Oxlint**：`.oxlintrc.json` 按归属排除了上游继承目录 `packages/opencode/**`（覆盖近半数测试与过半历史隔离债务），且 Oxlint 缺少多数 TISO 规则的等价原生实现；保留统一 `test-isolation` 扫描器并原地修复局部 `fetch` 误报，避免双份配置、双份基线与保护面缩水。
- **不在 `ellamaka-core` 采用告警灰度启用 `TISO101`**：先清理 2 个测试文件的环境泄漏直接启用硬守卫，保证三包隔离语义对等。
- **不在 `.husky/pre-commit` 运行 `bun test`**：维持秒级静态拦截体验，减少 `--no-verify` 绕过诱因；完整测试回归留给夜间 CI 与交付前 `bun run ci:local`。

## Consequences

- **动态路径与间接数据流的静态盲区**：`TISO010` 对无法静态解析的动态读取路径采取失败开放策略，`TISO009` 仅追踪一层相对导入的共享安装 helper；超静态边界的假测试与隔离问题仍依赖代码审查（`df-implement-review` Q4）与独立进程集成测试兜底。
- **历史存量隔离债务继续长期存在**：本次交付不清理既有 `TISO001`–`TISO006` 历史基线（共 591 处），须依靠收缩基线与日常修改顺手迁移逐步偿还。
- **工作区与暂存区差异边界**：`.husky/pre-commit` 读取工作区而非 Git index，部分暂存文件仍可能出现判断偏差，须通过显式运行 `bun run format` / `bun run lint:fix` / `bun run check:test-isolation` 解决。
- **双处同步维护成本**：`packages/opencode/script/ci-local.sh` 仍是 `.github/workflows/ci.yml` 的手写副本，后续增删 CI 门禁或测试步骤时须同时维护两处并通过 parity 集成测试。
- **上游既有并发时序风险**：`packages/ellamaka-cordis` 的 `bun-hmr` 监听在满载并行下偶发丢首写事件属于产品既有时序缺陷，纳入全量 CI 后在极端并发负载下仍可能出现抖动，需后续单独排期修复。
