---
name: ellamaka-cordis rules
description: ellamaka-cordis 长期有效的 DSH 桥接、运行时闭包、profile 与验证规则
maintenance: 仅在长期的桥接边界、DSH 闭包/profile 契约、命令或门禁发生变化时维护；不记录一次性任务、实现事实或事故历史。维护本文件须遵循 space-master 的 agent-rules 维护规范。
---

# Agent Development Rules

## Canonical References

- [项目规范](../../AGENTS.md)
- [DSH 基础设计](../../docs/DESIGN-dsh.md#dependency-closure-and-runtime-ownership)
- [DSH Web profile 设计](../../docs/DESIGN-dsh.md#web-profile)
- [Ellamaka tools profile 设计](../../docs/DESIGN-dsh.md#tool-container)
- [DSH 升级 SOP](../../docs/references/dsh-upgrade-sop.md)
- [DSH 迁移说明模板](../../docs/references/dsh-migration-guide-template.md)

## Architecture and Directories

ellamaka-cordis 是随 Ellamaka CLI 和 Desktop 分发的产品 DSH Bridge。它拥有 DSH import 边界，并负责适配 DSH 与宿主 Server/Runtime。

| 路径                         | 职责                                                      |
| ---------------------------- | --------------------------------------------------------- |
| src/hub.ts                   | Cordis context 边界和生命周期                             |
| src/dsh-web.ts               | 装配 web 与 ellamaka-tools 两个 profile                   |
| src/dsh-virtual-webserver.ts | 在 Ellamaka Server listener 上注册和分发 DSH 路由/upgrade |
| src/runtime/                 | 解析并物化产品运行时闭包                                  |
| src/plugins/                 | profile 声明、插件组合、安装和运行时更新                  |
| src/log-bridge.ts            | 将 Cordis 插件日志接入 Ellamaka 日志系统                  |
| generated/、script/          | 版本键控运行时 manifest 及发布/代际门禁脚本               |

请遵守这些归属事实：

- 所有 @deepseek-ai/cordis 运行时 import 都留在本包内。产品闭包提供运行时实例，不能用宿主上无关的副本替代。
- web 是 DSH UI/Session profile；ellamaka-tools 是无 Session 的工具 profile。不得把 DSH Session/agent loop provider 搬入 Ellamaka native tools。
- 监听 socket 归 Ellamaka Server。VirtualWebServer 注册并分发路由，不另起 listener。
- package.json dependencies 与 `dsh-home-generations.json` 是直接版本与代际输入；不得手改 `generated/dsh-runtime-manifest.json`，通过 `script/` 生成并检查。
- 闭包物化与 profile 插件操作统一使用随包交付的 `pnpm@11.28.5`（`{pnpm.mjs, worker.js}`）及托管 Node `24.22.3`（CLI）或 Electron 内置 Node（Desktop），不得依赖宿主机 `node` / `npm` / `pnpm`。
- Profile/插件变更走包内串行更新路径。失败时报告实际 Runtime 状态，不假定旧 profile 仍在运行。
- 触及 DSH Home 的测试和诊断必须注入临时 Home 与 install anchor。

## Development Commands

从 packages/ellamaka-cordis/ 运行。

| Scenario           | Command                                             | When               |
| ------------------ | --------------------------------------------------- | ------------------ |
| 全量测试           | bun test                                            | 全部 Cordis 测试   |
| 单元测试           | bun run test:unit                                   | 纯逻辑/模块测试    |
| 集成测试           | bun run test:integration                            | 真实 Cordis 装配   |
| 类型检查           | bun run typecheck                                   | 修改 TypeScript 后 |
| 重建 manifest      | bun script/generate-dsh-runtime-manifest.ts         | 闭包输入变化后     |
| 检查 manifest 漂移 | bun script/generate-dsh-runtime-manifest.ts --check | 交付前             |

## Implementation Rules

- DSH Bridge 边界留在本包；只适配已证实的宿主差异，不复制上游子系统或预判私有 API。
- Server 是 listener owner；显式注入选定的产品运行时和 profile。
- 串行化持久 profile 修改；取消或关闭时回收本包拥有的 worker/子进程。
- 使用 ctx.logger 输出稳定结构化消息；脱敏用户/配置/凭证值，并限制上游诊断长度。
- 通过真实产品闭包验证运行时解析和包宿主行为，仅源码解析测试不足以证明制品路径。
- Bridge 保持 additive：新桥以新文件或 wrapper 引入，删除即完整回滚；不为容纳新桥而重构 upstream 文件。
- 从异步侧桥接 Effect：长任务用 `Effect.forkIn(scope)(work)` 在 `Effect.scoped` 内持有，并经 `runtime.runFork(Fiber.interrupt(fiber))` 中断；禁止用 `runPromise` 驱动长任务。运行时不再导出顶层 `Effect.runFork`/`runPromise`/`runCallback`，一律经 `ManagedRuntime` 实例方法调用。`Effect.scope` 必须在 `Effect.scoped` 内获取，否则以空缺陷终止。异步本地实例上下文沿桥接链自然传播，但纯异步侧发起的轮次要显式捕获与恢复。清理按子先父后顺序执行，`forkIn(scope)` 的子任务级联清理。
- Bridge 不进 closure：只随 Ellamaka 产品发布，不作为独立 registry 包、也不声明为 `$WOPAL_HOME/dsh` 的依赖。

## DSH Home Generation and Upgrade

- 产品发布的每个 DSH 版本都必须在 `packages/ellamaka-cordis/dsh-home-generations.json` 中登记唯一的 `{ dshVersion, closureVersion, proposal }` 条目并关联已获批提案。
- 每次升级内置 DSH 都必须按 `docs/references/dsh-upgrade-sop.md` 执行，并严格依据 `docs/references/dsh-migration-guide-template.md` 产出唯一一份面向用户的共享迁移指南 `docs/dsh-migrations/dsh-<from>-to-<to>.md`（大白话用户可读、禁止写入内部实现或调试细节、统一备份路径 `$WOPAL_HOME/backups/dsh/`、含独立的升级后历史遗留与备份清理收尾步骤及精确官方参考链接），再接入 `packages/opencode/src/workbench/dsh-release-notice.ts`（同时保持复制给 Agent 的提示词为固定通用模板）。
- 任何能改变 `$WOPAL_HOME/dsh/home` 持久内容或目录结构的直接 writer 或间接 payload 源，都必须登记到 `src/runtime/home-generation.ts` 的 `DSH_HOME_GENERATION_INPUTS`。
- 新增 direct fs mutation 必须登记为 generation input，或在同一模块中带有原因的 exemption。
- DSH 升级只能从仓库根目录执行 `bun run dsh:upgrade <version>`。
- 内置 DSH 每次版本变更都必须执行 `docs/references/dsh-upgrade-sop.md` 的配套插件发布门禁，取得目标版本 Wopal Agents 制品、实境兼容验证和公共维护技能同步证据；证据不全不得完成升级发布。不得仅放宽兼容声明、自动安装用户插件或绕过 Home 保护。
- 交付前从仓库根目录执行 `bun packages/ellamaka-cordis/script/check-dsh-home-generation.ts`。

## Testing

- 本包行为变更继承父级 Testing Best Practices 及其 TDD 适用性规则。需要 TDD 时，在本次 metadata、installer、profile 或 container 行为的真实 owner 边界先定义失败行为，并在该边界保留回归覆盖。
- 纯 contract tests 保持确定性；真实 container/host 集成放入 integration suite。
- 通过真实宿主路径检查打包闭包解析和 Electron utility-process 行为，源码测试不能证明这些边界。
- 测试门禁分三层：CI 每晚/手动在 Linux 运行、发版前必须通过 Linux 关卡、本地 pre-commit 只做快检查不跑测试。

## User-Supplied Rules

（无）
