# Ellamaka SDK Local 传输支持纯内存 Worker 启动

Status: implemented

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

## Decision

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

## Consequences

- `@wopal/ellamaka-sdk@2.3.0`（tag `ellamaka-npm-v2.3.0-sdk`，run `52315235105`，landed commit `248451bc1f`）已发布至 `https://registry.npmjs.org/`，并通过 `verify:published -- --version 2.3.0`（干净消费者探针 + 零 sidecar SEA 探针、`sandbox-exec` 只读防写）。
- 发布包按 MINOR 兼容策略同时保留自包含纯 CJS `dist/local/worker.cjs`（零 `import.meta`、零构建机绝对路径、通过 `node --check`）与自包含可重定位 ESM `dist/local/worker.js`（单文件拷贝重命名 `worker.mjs` 回归通过），解压增量约 5.96 MB（tarball 约 2.66 MB）；待未来 MAJOR 再统一废弃 `dist/local/worker.js`。
- 本期 `sea-probe.ts` 完整只读阻断与 FIFO 取消验证范围覆盖 macOS/Linux；Windows 原生只读 SEA 验证入口保持显式失败关闭（待后续建立 Windows CI 时补齐验证夹具）。
- 下游 `projects/wopal-cli` 可精确锁定 `@wopal/ellamaka-sdk@2.3.0` 并通过其独立提案迁移至单文件 SEA 纯内存 `workerCode` 模式。
- 现行 [Ellamaka SDK 设计](../../../DESIGN-ellamaka-sdk.md)、[分发设计](../../../DESIGN-distribution.md) 与 `packages/sdk/js/README.md` 已同步更新。

## References

- 下游消费背景：[Wopal CLI 分发设计](../../../../../../projects/wopal-cli/docs/DESIGN-distribution.md)、[Wopal CLI 单文件 SEA 内嵌纯内存 Local Worker 提案](../../../../../../projects/wopal-cli/docs/proposals/implemented/architecture/2026-12-28-single-file-sea-embedded-worker.md)。
- 外部运行时规范：Node.js Single Executable Applications（`node:sea` `assets` / `getAsset`）与 `node:worker_threads`（`eval: true` 内存执行模式）。
