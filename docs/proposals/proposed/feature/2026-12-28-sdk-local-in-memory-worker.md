# Ellamaka SDK Local 传输支持纯内存 Worker 启动

Status: approved

- **Class**: feature
- **Created**: 2026-12-28
- **Approved**: 2026-12-28 — Sam
- **Delivery**: direct
- **Review**: PASS — 2026-12-28
- **Verification**: PASS — 2026-12-28

## Problem

`@wopal/ellamaka-sdk/local` 当前把受信本地 WopalSpace Worker 打包为单个 ESM 文件（`dist/local/worker.js`），并且 `createEllamakaLocalClient` 只支持从磁盘路径（`workerPath?: URL` 或包内相对路径）加载该 Worker。

下游使用 Node Single Executable Application（SEA）分发的消费者（例如 `wopal-cli`）因此被迫在可执行文件旁额外携带约 5.7 MB 的外部 `worker.mjs` sidecar 目录。只要用户移动二进制、通过软链调用或安装/更新器漏拷 sidecar，就会触发 `LOCAL_WORKER_UNAVAILABLE`。然而该 Worker 全部由纯 JavaScript 组成，不包含任何原生 `.node` 扩展或外部动态库；在行业实践中，纯 JS Worker 应直接随单文件镜像驻留内存运行，而不是释放到磁盘目录。

本提案的目标是在 `@wopal/ellamaka-sdk/local` 中新增自包含 CommonJS Worker 产物 `dist/local/worker.cjs` 与向后兼容的内存启动选项 `workerCode?: string`，同时在 MINOR 生命周期内完整保留自包含可重定位的 `dist/local/worker.js`，使 Node SEA 消费者可以把 `worker.cjs` 内嵌进 SEA `assets` 并完全在内存中执行（Worker 源码不落盘、不创建或读取外置 Worker 脚本/缓存文件），同时不破坏既有单文件拷贝 `dist/local/worker.js` 的公开契约。

## Design Basis

- 适用权威设计：[Ellamaka SDK 设计](../../../DESIGN-ellamaka-sdk.md)、[测试验证设计](../../../DESIGN-testing-verification.md)、[统一开发流程与 SDK 提案](../../implemented/architecture/2026-12-02-unify-development-flow.md)。
- **明确扩展/改变的既有设计**：
  - 扩展 [Ellamaka SDK 设计](../../../DESIGN-ellamaka-sdk.md) 中 `./local` 传输的选项契约与构建产物布局：增加 `workerCode?: string` 与自包含纯 CommonJS 产物 `dist/local/worker.cjs`，并完整保留自包含可重定位 ESM 产物 `dist/local/worker.js` 以履行 MINOR 向后兼容契约。
  - 升级 `verify:local`、发布前 `smoke.ts` 与发布后 `verify:published` 校验链路：SEA 消费探针改为使用 Node SEA `assets` 内嵌 `dist/local/worker.cjs` 并通过 `workerCode` 零 sidecar 验证；发布前校验双产物布局，发布后核验已安装精确 registry 版本的 SEA 探针。
- **继承与保留的约束**：
  - 根导入与 `./local` 导入本身零副作用，不启动 Worker、不探测用户目录。
  - 发布包不携带任何未发布的私有运行时依赖（`@wopal/wopalspace`、`@wopal/ellamaka-core`、`@wopal/ellamaka-cordis` 等），且打包产物不泄漏构建机绝对路径。
  - 保持 Worker 线程隔离、显式 `wopalHome` / `directory` 上下文传递、不监听 TCP、Setup 与 Runtime 端点拒绝返回 `LOCAL_OPERATION_UNSUPPORTED`、完整 `AbortSignal` 与 `dispose()` 排空语义。
  - 对既有 `workerPath?: URL`（含单独拷贝并重命名 `dist/local/worker.js` 后执行）与无参默认调用保持 100% 向后兼容，按独立 SemVer **MINOR** 版本（`2.2.0` → `2.3.0`）发布。
  - 本提案仅授权修改 `projects/ellamaka` 仓库。

## Proposal

### 范围与边界

**纳入本提案**：

- 扩展 `EllamakaLocalOptions` 接口与参数互斥/非空校验，支持通过 `workerCode` 以内存模式启动 Worker。
- 改造 `packages/sdk/js/script/bundle-local-worker.ts`（及必要的 CJS 兼容源码/打包规则），输出符合纯 CommonJS 规范、零残留 `import.meta` 语法、零构建机绝对路径的 `dist/local/worker.cjs`，并同步继续产出完整自包含可重定位的 `dist/local/worker.js`。
- 补充单元/集成测试覆盖 Node 下文件模式、内存模式、参数校验以及从打包 tarball 单文件拷贝重命名 `dist/local/worker.js` 后的真实回归。
- 升级 `verify:local`、`verify:published` 与 `packages/ellamaka-release/src/npm/smoke.ts`，确保本地与发布后均基于真实安装产物验证纯内存 SEA 探针与双产物布局。
- 收尾同步 SDK README 与 [Ellamaka SDK 设计](../../../DESIGN-ellamaka-sdk.md)。

**明确排除**：

- 不取消 Worker 线程隔离（不改为宿主进程直调模式）。
- 不修改 OpenAPI、HttpApi 路由、领域 DTO、业务错误码或 HTTP 传输行为。
- 不跨仓修改 `projects/wopal-cli` 代码（下游在 SDK 正式发布后由其独立提案消费）。

### 公开接口契约

```ts
export interface EllamakaLocalOptions {
  wopalHome?: string
  directory?: string
  /** Absolute Worker asset URL for launchers that load the Worker from disk. */
  workerPath?: URL
  /** Self-contained CommonJS Worker source executed in memory with eval: true. */
  workerCode?: string
}
```

参数校验与启动分派规则（在创建 `Worker` 之前执行）：

| 输入组合 | 行为 |
| --- | --- |
| 同时传入 `workerPath` 与 `workerCode` | 立即 reject，抛出明确 `Error`（说明两者互斥），不启动 Worker |
| 传入 `workerCode` 且为空串或仅含空白字符 | 立即 reject，抛出明确 `Error`（说明 `workerCode` 不能为空），不启动 Worker |
| 仅传入有效 `workerCode` | 调用 `new Worker(options.workerCode, { eval: true, workerData })`；Worker 源码不落盘、不创建或读取外置 Worker 脚本或缓存文件（区别于正常领域业务状态读写与运行时自有缓存） |
| 仅传入 `workerPath` | 保持既有行为，调用 `new Worker(options.workerPath, { workerData })` |
| 两者均未传入 | 默认从包内加载：`new Worker(new URL("./local/worker.cjs", import.meta.url), { workerData })` |

`ready` 握手、请求/响应、`AbortSignal` 预取消与传输中取消、Worker 崩溃收敛以及 `dispose()` 排空语义在内存模式与文件模式下完全一致。

### 发布产物布局与纯 CJS 打包契约

- **双自包含产物（履行 MINOR 向后兼容）**：
  - **`dist/local/worker.cjs`**（新增主产物，`format: "cjs"`、`target: "node"`、`external: ["node:*"]`）：供默认无参加载与 SEA 内存 `workerCode`（`eval: true`）消费。
  - **`dist/local/worker.js`**（完整保留，自包含 ESM 产物）：继续履行既有 README 公开的“单文件可独立重定位资产”契约，确保未升级打包脚本的下游（如仅拷贝 `dist/local/worker.js` 并重命名为 `worker.mjs`）在 MINOR 升级后零破坏运行。
- **纯 CJS 语法与路径去敏硬性契约（解决 Node CJS / `eval: true` 兼容性）**：
  - `dist/local/worker.cjs` 中**禁止出现任何残留 `import.meta` 语法**（包括但不限于 `import.meta.url`、Effect `fromEnv` 中的 `import.meta?.env`、`ellamaka-core/src/npm.ts` 中的 `import.meta.resolve` 以及打包器生成的 `createRequire(import.meta.url)`），确保 `node --check dist/local/worker.cjs` 通过，且在 Node `eval: true` 下不会被误判为 ESM 而触发 `require is not defined` 或 `Cannot use 'import.meta' outside a module`。
  - 具体转换策略由 `bundle-local-worker.ts`（配合必要的 CJS 安全源码/插件替换）确定性执行：
    1. `import.meta.url`（如 `ellamaka-core/src/npm-config.ts`）：在 CJS 产物中改为运行时路径解析（优先 `typeof __filename === "string" ? pathToFileURL(__filename).href : pathToFileURL(process.execPath).href`），避免打包器将构建机源码路径固化进产物。
    2. `import.meta?.env`（Effect `fromEnv`）：通过打包器 `define` / AST 替换在 CJS 构建中折叠为 `undefined`（Node 环境下环境变量由 `globalThis?.process?.env` 提供）。
    3. `import.meta.resolve`（`ellamaka-core/src/npm.ts`）：在 CJS 构建中替换为基于 `require.resolve`（或 `createRequire`）的等效安全解析，并在失败时保持原 `none()` 语义。
    4. **禁止泄漏构建机绝对路径**：打包后静态扫描 `dist/local/worker.cjs`（及 `dist/local/worker.js`），确认不包含当前仓根目录、用户主目录（`os.homedir()`）或挂载卷的构建机绝对路径（含当前 `process.cwd()`），彻底消除依赖项（如 `node-gyp` / `@npmcli/*`）内联带入的构建机路径。

### 版本策略与跨项目交付边界

- `@wopal/ellamaka-sdk` 按独立 SemVer 发布 MINOR 版本（如 `2.3.0`）。
- 上游交付与验证在 `projects/ellamaka` 内独立闭合，不等待下游 `wopal-cli` 验收。
- 下游 `wopal-cli` 在本版本正式发布到 npm 并完成 `verify:published` 校验后，再精确锁定新版本消费 `workerCode`。

## Design Decisions

- **MINOR 期间保留双自包含产物（`worker.cjs` + `worker.js`），不以 1 行转发垫片破坏既有契约**：现有 README 已将 `dist/local/worker.js` 承诺为可单文件独立拷贝重定位的资产（下游 `wopal-cli/scripts/build-sea.mjs` 即只拷贝该单文件并重命名为 `worker.mjs`）。1 行转发垫片在单文件重定位后会因找不到相邻 `worker.cjs` 而直接失效，与 MINOR 向后兼容承诺冲突。因此在 `2.3.0` MINOR 中接受双份产物（npm tarball 增量约 1.5 MB gzip / ~5.7 MB 未压缩），保持 100% 兼容；待未来 MAJOR 版本再统一废弃 `dist/local/worker.js`。
- **保留 Worker 线程隔离，不改为宿主进程内直调**：直调需要全面审计 WopalSpace 内部所有 `process.env.WOPAL_HOME` 与 Effect 全局上下文假设；保留 Worker 线程只增约十几行代码、不破坏并发隔离契约，即可实现 Worker 源码纯内存执行、不写盘。

## Acceptance criteria

1. **纯 CJS 静态门禁、Node 三模式实测与参数边界测试**（Static + Unit / Integration，`projects/ellamaka/packages/sdk/js`，Agent 执行；新增/扩展 local Worker 测试用例）：
   - 对完整真实产物 `dist/local/worker.cjs` 执行静态与语法门禁：`node --check dist/local/worker.cjs` 通过；静态扫描确认零 `import.meta` 出现且零构建机绝对路径（不含当前仓根/用户路径）。
   - 在 **Node 运行时**（而非仅 Bun）下对完整真实 `dist/local/worker.cjs` 分别验证三种加载模式：① 文件模式（无参默认与显式 `workerPath` 指向 `worker.cjs`）、② 内存模式（读取源码传入 `workerCode` 经 `eval: true` 启动）、③ 真实 SEA 模式（见 AC2），均真实完成 `space` / `df` / `plan` / `proposal` / `issue` 核心请求、`AbortSignal` 取消、错误传递与 `dispose()`，并将可复现命令与结果纳入验证证据。
   - 同时传 `workerPath` 与 `workerCode`、或传空/纯空白 `workerCode` 时，在创建 Worker 前即明确 reject。
   - **旧单文件重定位真实回归**：从实际打包生成的 npm tarball（`npm pack` / `bun pm pack`）中**仅提取 `dist/local/worker.js`** 复制到全新隔离空目录并重命名为 `worker.mjs`，通过 `createEllamakaLocalClient({ workerPath })` 在 Node 下真实完成领域请求与 `dispose()`。
2. **零 sidecar SEA 端到端探针与防落盘验证**（Packaging / SEA，`projects/ellamaka/packages/sdk/js`，Agent 执行；更新 `script/verify-local.ts`）：
   - `verify:local` 构建的 SEA 探针通过 `sea-config.json` 的 `assets` 内嵌 `dist/local/worker.cjs`，运行时通过 `node:sea` `getAsset` 读取并传入 `workerCode`。
   - 仅将单个 SEA 可执行文件复制到不含任何 `local/` sidecar 的空目录运行，仍通过全部既有运行时探针断言（含创建、三类查询、`df.status`、`space.list`、移除）并干净退出，且包 manifest 无未发布私有运行时依赖。
   - **全路径防短暂落盘验证（含反例自证）**：保留现有可写 fixture 的业务变更探针（不把正常业务写入视为违约），并新增**独立的只读真实 SEA 查询探针**（不写业务状态）：针对实际执行身份，对全部相关路径——`HOME`、`WOPAL_HOME`、异地 SEA 二进制所在目录、`cwd` 及平台有效临时目录（Unix `TMPDIR`，Windows `TEMP`/`TMP`）——验证写入阻断实际生效（或采用等效 OS 文件写入观测），确认 Worker 源码不落盘、不创建或读取外置 `worker.*` 或缓存文件；并以**临时写出再删除的反例**（在可写校验对比下向上述路径写出临时文件后删除即退出）证明该门禁必然失败，而非仅检查 `chmod` 或结束时目录快照；明确区分正常领域业务写入与 Bun 探针自身运行时缓存。
3. **发布校验入口对齐与全量检查**（Build / Release Smoke，`projects/ellamaka/packages/sdk/js` & `projects/ellamaka/packages/ellamaka-release`，Agent 执行）：
   - 更新 `packages/sdk/js/script/verify-published.ts`：在干净临时目录安装指定精确 registry 版本后，基于**已安装的 registry 产物**（而非本地源码重建）同时执行 `consumer-probe.ts` 与纯内存 SEA 探针。
   - 更新 `packages/ellamaka-release/src/npm/smoke.ts`（发布前打包检查）：校验发布包中同时存在 `dist/local/worker.cjs` 与 `dist/local/worker.js`。
   - `typecheck`、`test:ci`、`build` 与 `verify:local` 全部通过。
4. **文档同步与发布核验**（Docs gate / Release，`projects/ellamaka`，Agent / 发布执行）：
   - 收尾迁移时同步 `DESIGN-ellamaka-sdk.md` 与 SDK README，并通过 `verify-docset.py` 校验。
   - 发版前执行 `smoke` 校验打包产物，发版至 npm 后执行 `verify:published` 确认已发布精确版本可被干净消费者与纯内存 SEA 探针正常消费（发布时动作，不阻塞实现审查）。

## Review and Verification

- **Verdict**: PASS
- **Reviewed commit**: `fa8e92aea810984f6a782dd37fdef3b75d9f3210`
- **Reviewed range**: 第四轮复审 `1f08f4040ed6f13e29c0dad43c9d3d9ba995562e..fa8e92aea810984f6a782dd37fdef3b75d9f3210`，总交付基线 `aba919ffbdec7f6557806a03562044fb67a9cab4`；`aa977b3a45` 仅归档第三轮评审记录；候选 HEAD 与 Flow Graph `a49fd79c-11db-4b13-8aab-05c03242c6a7` reviewCommit 一致，validating。
- **Findings**: 0 Blocker / 0 Warning

| Dimension | Actual scope | Status |
| --- | --- | --- |
| Code correctness | B-03 的启动、取消、后续请求、退出期限及正常路径回归 | 通过 |
| Code quality | FIFO 释放、Worker 超时终止、外层子进程期限、嵌套 finally 与环境恢复 | 通过 |
| Delivery quality | B-03 正反例、文档门禁及已授权验收范围 | 通过；完整 SEA 采用实施方证据，发布阶段验证待执行 |

### 问题关闭

- B-03 已关闭。启动通知、取消响应、取消后查询分别具备 4 秒失败期限，dispose 具备 2 秒期限并在异常时终止本次观测到的 Worker；Node/SEA 子进程具有 45 秒外层超时保护。集成测试的 FIFO、Worker、临时目录及环境恢复通过有界等待与嵌套 finally 收敛，dispose 后断言不再阻断清理。本轮没有修改 SDK 产品代码和取消契约。
- B-01、B-02、W-02 继承前轮独立评审关闭结论。本轮 SDK 构建、三种 Node 启动模式、集成测试及取消行为继续通过。
- W-01 继承第三轮用户明确接受的验收范围：本期 macOS/Linux 完整验证，Windows 原生验证入口失败关闭，待 Windows CI 建立后补齐；不等同于 Windows 产品功能已实测。原 AC2 正文不由评审 Agent 修改。

### Verification results

- 独立核对分支、HEAD、基线、Graph reviewCommit/status，读取完整增量差异（两验证代码文件及上轮评审记录），`git diff --check aba919ff..fa8e92ae` 通过。
- 独立执行 `bun run check:test-isolation`（814 文件，0 新增/0 过期）、SDK `bun run build`、`node --check dist/local/worker.cjs`、`bun --no-env-file test --timeout 30000`（29 pass / 0 fail，116 expect，8 文件）、`verify-docset.py docs --main DESIGN.md --strict --check-sync --base aba919ffbdec7f6557806a03562044fb67a9cab4` PASS。
- 独立以重新构建的 dist 副本、外部临时消费者 manifest 和真实 consumer-probe（local）运行实际 runNodeProbe 的 default/workerPath/workerCode 三模式，均通过。非实际 npm tarball 或 SEA 运行。
- 独立使用真实 Node、隔离 fixture 和临时生成探针复验三组故障注入：① 原受控 gh stub 提前失败、无启动通知，0.44 秒自行退出，inFlightAborted=false，assertRuntimeProbe 拒绝；② 仅丢弃 998 请求，6.50 秒以 exit 1 自行退出，报告启动超时及 dispose 超时；③ 受控 gh 真实进入 FIFO 门控后丢弃 abort 消息，5.17 秒以 exit 1 自行退出，报告取消响应超时。三个进程组均为空，无需触发独立 watchdog；本次临时目录已清理。③ 首次独立诊断夹具的 shell 转义错误导致提前退出，不作为有效反例，纠正夹具后重新执行得到上述结果。不修改候选源码、不访问真实 GitHub。
- 实施方报告同候选完整 verify:local（真实 tarball 五模式、macOS sandbox-exec 六目录防写与反例）、lint:files、prettier、SDK typecheck、test:ci、pre-commit 前置检查通过；本轮独立复验 SDK build/test/isolation 和文档及三组反例，未独立重复完整 SEA 与其余门禁。既往 MCP 沙箱内 sandbox-exec 受限，不为重复验证擅自提权。之前 3 项 gitleaks 外部下载 403 本轮未复验，不能记为通过。npm 发布及 verify:published 尚未执行，属于发布阶段动作。
- 结论为实施评审 PASS，不代用户验收、不推进 Graph、不提交、不合并、不发布。仅写回本提案评审记录。

## References

- 下游消费背景：[Wopal CLI 分发设计](../../../../../../projects/wopal-cli/docs/DESIGN-distribution.md)、[Wopal CLI 单文件 SEA 内嵌纯内存 Local Worker 提案](../../../../../../projects/wopal-cli/docs/proposals/proposed/architecture/2026-12-28-single-file-sea-embedded-worker.md)。
- 外部运行时规范：Node.js Single Executable Applications（`node:sea` `assets` / `getAsset`）与 `node:worker_threads`（`eval: true` 内存执行模式）。
