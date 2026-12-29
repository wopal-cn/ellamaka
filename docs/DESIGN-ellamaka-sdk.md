# Ellamaka SDK — Unified Public API and Client Transport

> **Status**: Active
> **Updated**: 2026-12-29
> **Parent**: `./DESIGN.md`
> **Parent Architecture**: `../../../docs/products/wopal-space/DESIGN.md`
> **Parent Product**: `../../../docs/products/wopal-space/PRD.md`
> **Scope**: `@wopal/ellamaka-sdk` 的公开 HttpApi 契约、OpenAPI 3.1 生成、v2 生成客户端、HTTP 与受信本地两种传输、插件客户端兼容，以及 npm 发布边界。

## Overview and Scope

SDK 生成入口执行同一 checkout 内 `ellamaka-devtools` 的 Public OpenAPI 生成器，复用引擎的公开 JSON 生成函数。发布打包核验独立生成完整 Server 文档，与 tarball 中的公开子集比较；两者不引入 devtools 发布依赖。

`@wopal/ellamaka-sdk` 是 Ellamaka 唯一对外发布的服务 SDK，以同一份生成的 `EllamakaClient` 契约同时覆盖 **Ellamaka Runtime** 接口（`global`、`session`、`pty`、`provider`、`event` 等）与 **WopalSpace** 接口（`wopalSpace.setup`、`wopalSpace.ontology`、`wopalSpace.space`，其下再含 `df`、`issue`、`plan`、`proposal` 子客户端）。官方 Workbench/Onboarding 专用的投影不属于公共 SDK，它们由 Server 内部的 **Official App BFF** 组合（`packages/ellamaka-app/src/bff/gen`）单独承载，也不进入公共 SDK 的 SemVer 承诺。

本文规定 SDK 与 BFF 的归属边界、canonical OpenAPI 3.1 的生成方式、全部公开入口、HTTP 与 `/local` Worker 两种传输、`PluginInput.client` 兼容、版本策略与发布约束。WopalSpace 端点的完整业务语义位于 [DESIGN-wopalspace.md](./DESIGN-wopalspace.md#public-operations)。

## Ownership Boundary

```text
Ellamaka Runtime schemas/services       private @wopal/wopalspace
              │                                 │
              └──────────────┬──────────────────┘
                             ▼
                 Public Platform HttpApi ──▶ OpenAPI 3.1 ──▶ @wopal/ellamaka-sdk
                                                               (generated client/types)

Runtime + WopalSpace facts ──▶ Official App BFF HttpApi ──▶ ellamaka-app private client
```

- 底层 Runtime 模块对 `@wopal/wopalspace` 保持零依赖。
- Server 组合根在同一个带认证的 HTTP 监听上同时挂载 Public Platform HttpApi 与 Official App BFF HttpApi，不通过 HTTP 或 SDK 回路回调自身。
- `@wopal/wopalspace` 保持私有、不发布；`@wopal/ellamaka-sdk/local` 把所需的应用层基础能力打包进一个自包含的 Worker 构建，供 Wopal CLI 使用。

## Canonical Contract, API Families, and BFF Boundary

### OpenCode Lineage & Client Consistency

Ellamaka 品牌符号（`EllamakaClient`、`createEllamakaClient`、`createEllamakaServer`、`createEllamakaTui`、`createEllamaka`）构成 canonical v2 表面，旧 OpenCode 符号只是纯别名，不再维护第二套生成代码。每个端点 schema 都源自 Effect `Schema` 与 `HttpApiEndpoint`/`HttpApiGroup` 定义，并据此全量重生成 `v2/gen/types.gen.ts`、`v2/gen/client/types.gen.ts`（`script/build.ts` 中打 `SseFn` 补丁）与 `v2/gen/sdk.gen.ts`，三者为全有或全无的整体。部分生成或过期生成会让运行时参数映射静默丢字段，既不报错也不写日志；因此每次 payload 变化都必须整份重生成（`./packages/sdk/js/script/build.ts`），并确认该字段同时出现在生成的类型与运行时参数映射中。

### API Families

| API Family | 归属方 | 发布范围 |
| --- | --- | --- |
| `global`、`health`、`control`、`session`、`message`、`agent`、`pty`、`provider`、`tool`、`event` | Ellamaka Runtime | 公共平台 SDK |
| `wopalSpace.setup`、`wopalSpace.ontology`、`wopalSpace.space`（含 `df`、`issue`、`plan`、`proposal`） | `@wopal/wopalspace` | 公共平台 SDK（`/http`；`/local` 不含 Setup/Runtime） |
| Workbench 树、创建位置、会话供给、DSH 嵌入 URL | `@wopal/ellamaka-app` BFF | 仅 App 私有（`GET /doc` 中标记为 internal，永不导出到 SDK） |

### Session Settings & Message Acceptance

会话在创建与部分更新时原子地持久化所选模型、按模型区分的 reasoning effort 级别以及按会话生效的沙箱偏好（`packages/opencode/src/session/session.ts`、`projectors.ts`、`httpapi/handlers/session.ts`）。`session.promptAsync` 在用户消息持久化落盘后即返回 `204`，助手生成过程异步进行，因此断连后可用幂等查询核对结果。`session.summarize`（`POST /session/{sessionID}/summarize`）中 `providerID` 与 `modelID` 为成对可选字段（`auto?: boolean` 保持原义）：两字段同时省略时由 Server 按目标会话继承模型、Agent 与档位，同时提供时保留显式模型优先级，仅提供其一或类型非法时返回 `400` 且无写入副作用；生成类型与 OpenAPI 契约通过 `./packages/sdk/js/script/build.ts` 同步。`provider.refreshWopal()`（`POST /provider/wopal/refresh`）暴露已保存 Gateway 目录的刷新状态与诊断信息，UI 层的连接探测仍留在 BFF/Workbench 层。

## Official App BFF Boundary

Official App BFF 承载 UI 专用组合（Session Tree 导航、创建位置、合并式会话创建、DSH iframe URL 获取），既不复制核心领域状态机，也不把可复用的 WopalSpace/Runtime 能力扣在公共 SDK 之外。运行中的 Server 在 `GET /doc` 下把两个表面并列暴露并清楚标记，由同一套 Server Basic/cookie 认证边界守护，而不是靠文档可见性来做隔离。

## Plugin Client Compatibility

`@wopal/ellamaka-plugin` 注入 `PluginInput.client`，保留向后兼容的 `{ path, query, body }` 操作包装形式，并直接适配到唯一一份 canonical 生成客户端之上（对已安装的旧插件仍保留不可枚举的 `_client.getConfig()`；新插件改用 `PluginInput.serverFetch`、`serverUrl` 与 `serverHeaders`）。没有网络监听的在进程内宿主上下文使用 `http://opencode.internal` 作为 `serverUrl`，经 `serverFetch` 派发，而不是硬编码端口或发起外部网络调用。

## Interfaces and Contracts

### Public Entrypoints

`packages/sdk/js/package.json` 发布 13 个显式入口，导入时不产生任何副作用：

| Entrypoint | 用途 |
| --- | --- |
| `.` | 核心公共 SDK 导出、生成客户端/类型与工厂函数 |
| `./http` | 指向已运行 Ellamaka Server 的轻量 HTTP/SSE/WS 连接器（`./v2/client`） |
| `./local` | 自包含的受信本地 WopalSpace Worker（`wopalSpace.ontology` / `wopalSpace.space`，含开发流程与只读查询操作） |
| `./client`、`./server` | V1/顶层客户端与服务端宿主生命周期辅助 |
| `./v2`、`./v2/client`、`./v2/server` | canonical v2 命名空间、客户端辅助与服务端宿主包装 |
| `./v2/gen/sdk`、`./v2/gen/types`、`./v2/gen/client` | 生成的 v2 SDK 操作、TypeScript 契约与客户端运行时原语 |
| `./openapi`、`./openapi.json` | canonical 公共平台 OpenAPI 3.1 文档（代码模块与原始 JSON） |

根导入永远不启动 Worker、不拉起 Server/DSH 运行时、也不探测用户目录。

### Transports & Discovery

- **HTTP 传输（`./http`）**：让浏览器 Workbench、Desktop Renderer 以及远程 CLI/Agent 连接到运行中的 Server（`http(s)` / `SSE` / `WS`）；调用方不能通过请求参数改写 Server 锁定的 `WOPAL_HOME` 或 DSH 闭包身份。Setup 只经 Web `/onboarding` 走 HTTP 执行；本地 TUI 线程通过内部 Worker RPC 派发 `app.fetch(Request)`，使用完全相同的生成形状。
- **本地 WopalSpace 传输（`./local`）**：在隔离的 Worker RPC 包装内暴露 WopalSpace 应用操作（`ontology.*`、`space.*`，含自包含本地实例依赖的准备），不监听 TCP，也不引入未发布的运行时 npm 依赖。Setup 与完整 Runtime 端点在 `/local` 上一律拒绝调用。`createEllamakaLocalClient` 支持互斥的 `workerPath?: URL`（磁盘文件模式）与 `workerCode?: string`（纯内存 `eval: true` 模式，拒绝空串或纯空白，供 Node SEA 通过 `node:sea` `getAsset` 内嵌加载）；两者均省略时默认加载包内纯 CommonJS 主产物 `dist/local/worker.cjs`。构建脚本（`packages/sdk/js/script/bundle-local-worker.ts`）同时产出双自包含文件：主产物 `dist/local/worker.cjs`（零残留 `import.meta`、零构建机绝对路径、通过 `node --check`）与兼容保留的独立可重定位 ESM 产物 `dist/local/worker.js`（确保 `2.x` MINOR 下仅提取并重命名该单文件的下游零破坏运行）。
- **契约发现**：运行中的 Server 暴露 `GET /doc`（公共平台 + 带标记的 App BFF）；npm 发布包内附带 `@wopal/ellamaka-sdk/openapi.json`（公共平台子集，与 `/doc` 保持一致）；源码树内的契约导出使冲突检查与客户端重生成可以干净地进行。
- **开发流程契约**：`df.*`、`issue.*`、`plan.*`、`proposal.*` 共十个操作。OpenAPI 分开表示字段可省略与显式 `null`，数值查询参数在 SDK 中传数字。三个写操作在 OpenAPI 中要求请求体，在生成 SDK 中要求对应字段；调用时仍把路径变量和请求体字段一起传入一个对象，SDK 负责拆开传输。模式与行为见 [WopalSpace 公开操作](./DESIGN-wopalspace.md#public-operations)。
- **调用说明**：这十个操作的文档包含字段含义与示例，以及按 HTTP 状态组织的业务错误码和恢复说明。请求无法解码时返回 400，响应体为 `{ name: "BadRequest", data: { message, kind } }`，没有执行写操作。SDK 默认把它放在 `result.error` 中；用 `"name" in error && error.name === "BadRequest"` 区分后读取 `error.data.message`。业务拒绝时按 `error.code` 分支，再读 `message` 或 `suggestion`。列表返回 HTTP 200 时仍要检查 `failures`；`graphStatus` 单独说明关联交付能否读取。

## Errors and Streaming

公开端点的稳定领域错误由各 HttpApiEndpoint 声明，生成客户端的错误联合必须与实际 HTTP 返回一致。Setup 与 CorePreparation 的长任务通过明确的事件 schema 报告进度，不包含凭据。Setup 取消是宿主运行任务的生命周期操作：等待其安全提交或回滚后再返回真实快照，不能通过杀 CLI 子进程模拟；详见 [Onboarding](./DESIGN-wopalspace.md#setup-transport-and-recovery)。

## Authentication, Versioning, and Publication

- **认证**：统一使用 Ellamaka Server 的单一宿主认证边界，跨 Runtime 与 WopalSpace 的 HTTP 路由一致生效，不另建按资源划分的 IAM，也不另建独立的 onboarding 认证栈。本地 Worker 传输假定调用方是受信宿主，同时保留路径约束与密钥脱敏。
- **版本**：`@wopal/ellamaka-sdk` 走一条独立的 SemVer 版本线（`PATCH` 为不破坏兼容的修复，`MINOR` 为向后兼容的新操作或可选字段，`MAJOR` 为路由/输入/认证的破坏性变更），与 Ellamaka CLI/Desktop/Wopal CLI 的产品版本以及 DSH 的 `closureVersion` 解耦。
- **发布与跨项目开发**：独立 npm 发布流水线校验零副作用导出、完整 `openapi.json`、编译后的 `/local` 双自包含产物（`dist/local/worker.cjs` 与 `dist/local/worker.js`，由 `packages/ellamaka-release/src/npm/smoke.ts` 核验）、`npm pack`，以及干净的外部安装（`packages/sdk/js/script/verify-local.ts` 的 `verify:local`）。`verify:local` 会先对打包产物执行 `node --check` 与零 `import.meta`/零构建机绝对路径静态检查，再在 Node 运行时下依次验证 `worker.cjs` 默认文件模式、显式 `workerPath`、`workerCode` 内存模式、从实际 tarball 仅提取 `dist/local/worker.js` 重命名为 `worker.mjs` 后的 `workerPath` 兼容回归，以及通过 `sea-config.json` `assets` 内嵌 `dist/local/worker.cjs` 并以 `getAsset` + `workerCode` 运行的零 sidecar 真实 Node SEA 可执行文件（`--experimental-sea-config` → `sea-prep.blob` → `postject` 注入 `NODE_SEA`）。各消费者执行同一段运行时探针并逐项断言：创建、三类查询（Plan 列表与详情、Proposal 列表与来源版本、Issue 列表与详情及受控远程错误）、`df.status` 关联、旧 `space.list` 与 `ontology.list` 冒烟、Setup `LOCAL_OPERATION_UNSUPPORTED` 拒绝、`AbortSignal` 预取消与传输中取消、移除及 `dispose()` 后拒绝。SEA 另在可写业务探针之外执行独立的只读真实 SEA 查询探针：针对实际执行身份对 `HOME`、`WOPAL_HOME`、异地二进制所在目录、`cwd`、平台有效临时目录（Unix `TMPDIR`）及只读 Space 目录施加 OS 写入阻断（macOS 优先 `sandbox-exec`，不可用时退回递归只读 `chmod` 并显式验证；Windows 只读 SEA 阻断验证入口目前尚未实现并失败关闭），并以同二进制的“临时写出再删除”反例证明可写对照下目录快照盲区与受控阻断真实生效（全部受保护路径均返回 `EACCES`/`EPERM`/`EROFS`）。同一轮运行还会把打包好的 tarball 安装到源码树之外，并针对该安装目录调用 `script/consumer-probe.ts`：从消费者自己的 `node_modules` 解析生成客户端，经本地 Worker 与真实 HTTP Server 驱动那十个开发流程/查询操作，断言完整的 Flow Graph 生命周期、活跃交付关联、非法 patch 整体拒绝且零写入，以及本地 Worker 与 HTTP 在同一份 Graph 上互不丢更新。两入口用同一 revision 并发提交，只有一方成功，另一方返回 `DF_REVISION_CONFLICT` 或 `DF_LOCK_BUSY`。落败方重读后只替换原请求的 revision 再重试；两端完整快照必须一致，并同时保留两次写入。`script/verify-published.ts` 对从 npm registry 安装的精确版本运行同一 `consumer-probe.ts` 与纯内存零 sidecar SEA 探针（均基于已安装的 registry 产物，不重建本地源码）。该入口用一次性私有 npm cache 并强制在线解析版本，再断言安装到的 manifest 版本等于请求版本：宿主机缓存可能早于本次发布，直接信任它会把刚发布的版本误判为不存在。
- **消费探针隔离**：探针为 Worker、HTTP、Node 和 SEA 构造白名单环境，仅继承可执行文件搜索路径，并将受控 `gh` 放在首位。`HOME`、`WOPAL_HOME` 和 `GH_CONFIG_DIR` 指向本轮临时目录。运行时之间只交接临时目录路径，不把宿主环境或凭据写入磁盘，也不访问真实 GitHub。
- **跨项目本地集成**：跨项目本地集成会构建发布形状的 SDK 叠加层，而不往 manifest 或 lockfile 里提交常驻的 `file:`/`link:` 依赖。

## Data and State Model

- SDK 产物是生成的无状态客户端与自包含 Worker 代码（`packages/sdk/js/dist/` + `openapi.json`），自身不携带任何持久化运行时数据库。
- 本地 Worker 每次调用都接收显式宿主上下文（`HostContext: { wopalHome, directory? }`），不在调用方之间缓存被改写过的全局状态。

SDK包的 `test:ci` 使用[验证入口分配的当次 JUnit 路径](DESIGN-testing-verification.md#nightly-ci-and-local-parity)；这不改变制品构建与发布验证边界。

## Business Rules and Failure Boundaries

1. `@wopal/ellamaka-sdk` 是唯一的外部平台 SDK；根导入执行零运行时副作用。
2. 公共 OpenAPI（`openapi.json`）与运行中 `GET /doc` 的公共平台子集一致；App BFF 的 schema 永不进入公共 SDK 导出或 SemVer 兼容承诺。
3. `/http` 与 `/local` 共享完全相同的生成 DTO 与错误联合（`SETUP_*`、`ONTOLOGY_*`、`SPACE_*`）；`/local` 在执行任何业务逻辑之前就干净地拒绝 Setup 与 Runtime 操作，且不打包任何未发布的私有运行时依赖。
4. `createEllamakaServer` / `createEllamakaTui` 宿主辅助把进程生命周期与传输、业务 schema 干净分离。
5. `PluginInput.client` 沿用旧包装参数，但背后由 canonical 生成操作支撑，不重新引入双套 DTO 定义；被移除的操作会显式失败，而不是伪装成功。
