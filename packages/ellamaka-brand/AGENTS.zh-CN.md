---
name: ellamaka-brand package
description: Branding constants, WopalSpace detection, and installation path guard for the ellamaka fork
maintenance: 仅在长期有效的品牌常量、检测规则、安装守卫或构建注入边界发生变化时维护；不记录一次性任务或实现事实。维护本文件须遵循 space-master 的 agent-rules 维护规范。
---

# Agent Development Rules

## Canonical References

- Parent Rules: `../../AGENTS.md`
- Brand Identity: [Brand and Release Packages](../../docs/DESIGN.md#brand-and-release-packages)
- Project Design: `../../docs/DESIGN.md`

## Architecture and Directories

此包负责 ellamaka 的品牌标识注入与 WopalSpace 检测。上游文件通过 `import { BINARY_NAME } from "@wopal/ellamaka-brand/branding"` 引用品牌常量，不在源码中硬编码品牌值。

| 文件                  | 职责                                                                                               |
| --------------------- | -------------------------------------------------------------------------------------------------- |
| `branding.ts`         | 品牌常量（`BINARY_NAME`、`CHANNEL_*`），修改后需 `bun ../ellamaka-release/src/cli/build.ts` 重新构建 |
| `detect.ts`           | WopalSpace 自动检测：从 cwd 向上查找 `.wopal/.git` worktree marker                                |
| `is-wopal-install.ts` | 安装路径判断：检查 `process.execPath` 是否在 `WOPAL_HOME/bin/` 下                                 |
| `logo.ts`             | ellamaka ASCII 字模                                                                               |
| `test/`               | 包级测试                                                                                          |

> 构建/发布工具（品牌化 CLI 构建、release identity、manifest、Gitee、cleanup、upstream lock、legacy inventory）已迁移至 `../ellamaka-release`，见 `../ellamaka-release/AGENTS.md`。

## Development Commands

| 场景  | 命令                                                                                            |
| ----- | ----------------------------------------------------------------------------------------------- |
| Test  | `bun test` from `packages/ellamaka-brand`                                                       |
| Build | `bun ../ellamaka-release/src/cli/build.ts --web-ui ellamaka-app` from `packages/ellamaka-brand` |

## Implementation Rules

- `branding.ts` 是品牌常量唯一真相源；所有品牌值变更只改此文件。
- `detect.ts` 通过检测 `.wopal/.git` 是否为普通文件（worktree marker）判断 WopalSpace，停止条件为 home 目录或文件系统根。
- `isWopalInstall()` 使用 `WOPAL_HOME` 环境变量（支持 `~/` 前缀），路径判断替代 channel 名前缀判断。
- `packages/ellamaka-release/src/cli/build.ts` 是唯一构建入口，禁止直接运行上游构建脚本；构建参数通过 `--arch` 和 `--web-ui` 控制。
- 新增品牌常量或修改 channel 命名后，同步更新 `../../docs/DESIGN.md` 的 `## Brand and Release Packages` 章节。

## Testing

- 本包行为变更继承父级 Testing Best Practices；canonical TDD 适用性规则判定需要 RED 循环时必须使用 TDD。
- 从 `packages/ellamaka-brand` 运行 `bun test`。
- 修改 `branding.ts` 后运行 `branding.test.ts`；修改 `detect.ts` 后运行 `detect.test.ts`；修改 `is-wopal-install.ts` 后运行 `is-wopal-install.test.ts`。

## User-Supplied Rules

（暂无）
