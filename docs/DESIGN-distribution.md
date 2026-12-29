# Ellamaka — Distribution

> **Status**: Active
> **Updated**: 2026-12-29
> **Parent**: `./DESIGN.md`
> **Parent Architecture**: `../../../docs/products/wopal-space/DESIGN.md`
> **Parent Product**: `../../../docs/products/wopal-space/PRD.md`
> **Scope**: CLI 与 Desktop 独立发布体系、版本与渠道、manifest v2/ReleaseIdentity、R2 不可变发布、保留与撤回、DSH 闭包门禁、独立 npm 包发布。

## Overview and Scope

Ellamaka CLI（`ellamaka-cli`）和 Ellamaka Desktop（`ellamaka-desktop`）独立发布，分别拥有 SemVer 版本线、命名空间 Git tag、CI 工作流、Cloudflare R2 latest 别名及回退边界。Wopal CLI Product 负责多组件清单、安装与修复；`ellamaka upgrade` 和 Desktop 的 electron-updater 分别负责自身更新。跨产品 WOPAL_HOME、R2 根地址和安装架构遵循 [产品分发设计](../../../docs/products/wopal-space/DESIGN-distribution.md) 与本体分发契约。

CLI 分发 Bun 编译的 ellamaka/ellamaka.exe；Desktop 分发 Electron 与内嵌 Node sidecar（`dist/node/`），不产生第三条公开版本线。Cloudflare R2（`https://download.coursedao.com/ellamaka/`）是二进制与 manifest 的唯一正式宿主；GitHub/Gitee Release 仅展示下载与校验索引（`buildReleaseNotes`）。

## Release Backbone and Version Identity

### Platform Matrix & Naming

`packages/ellamaka-release/src/cli/build.ts` 使用品牌常量构建 8 个 CLI 目标：darwin-{arm64,x64,x64-baseline}.tar.gz、linux-{arm64,x64,x64-baseline}.tar.gz、windows-{x64,x64-baseline}.zip。`--web-ui` 接受 ellamaka-app 或 none。

### Build Interface

CLI 源码命令和正式发布复用 `ellamaka-release/src/cli/build.ts`，分别向引擎包和仓库的 `dist/` 输出。直接源码构建检查 DSH manifest，开发模式可重建过期文件；正式发布只校验。内嵌 Web UI 的 App 构建由 `src/build/embedded-web-ui.ts` 的 `embeddedWebUiBuildOptions` 启动，显式把二进制已解析的 `ELLAMAKA_CHANNEL` 传给 App 构建（保留其余环境），因此未显式设置渠道而由版本形状推导出 stable/beta 时，引擎与内嵌 App 使用同一渠道。Node 构建由同包的 `src/cli/build-node.ts` 负责，从入口所在 checkout 读取引擎源码、配置与迁移，输出 `packages/opencode/dist/node/`；发现 `bun:` import 即阻断 Desktop 构建。两者共用构建期模型目录装载逻辑，发布构建在无有效网络或快照目录时失败。

`packages/ellamaka-release/src/build-env.ts` 读取三项构建环境变量：

- `ELLAMAKA_VERSION`：发布构建时须匹配命名空间 tag 版本。
- `ELLAMAKA_RELEASE`：标识正式工作流模式，限制本地 tag/Release 副作用。
- `ELLAMAKA_CHANNEL`：仅 stable、beta、main、local。

`BINARY_NAME: "ellamaka"` 为品牌包导出的编译期常量，不是环境变量；`ELLAMAKA_BUILD_ID` 仅用于 Desktop 打包（prebuild.ts、electron-builder.config.ts）。

### DSH Runtime & Node Preparation

CLI 二进制内嵌固定版本 `pnpm@11.28.5`（`{pnpm.mjs, worker.js}`），压缩包不含 Node 资源；当任意启用 DSH 的 CLI 入口（Web、仅 Tools 的 TUI 或独立 `ellamaka dsh plugin`）在 `!usesElectronNode` 下准备 DSH 时，CorePreparation 按需准备托管 Node `24.22.3`，安装至 `$WOPAL_HOME/dsh/runtime/node/<version>/<platform>-<arch>/bin/node`，下载缓存位于 `$WOPAL_HOME/dsh/cache/node/`（`packages/ellamaka-cordis/src/runtime/preparation.ts`）。`ellamaka run` 不准备 DSH。Desktop 随 `<resources>/pnpm/` 打包同版本 `pnpm@11.28.5`，并直接复用 Electron 内嵌 Node `24.22.3`（`ELECTRON_RUN_AS_NODE=1`），不下载外部 Node 归档，也不依赖系统 `node` / `npm` / `pnpm`。

`ellamaka uninstall` 清理 Global.Path.{data,cache,config,state}、二进制与 PATH 条目，但保留 `$WOPAL_HOME/dsh`；未使用的 `dsh/runtime/node` 与 `dsh/closures` 目录由用户按迁移指南经授权自行清理。

### SemVer Subset, OpenCode Policy, & Release Context

版本使用标准 SemVer 2.0，禁止 +build 元数据。CLI 接受 X.Y.Z 与 X.Y.Z-rc.N（同属 stable feed）；Desktop 的 X.Y.Z 为 stable，X.Y.Z-beta.N 为 beta。上游 OpenCode 修复经人工审查选择性引入。各工作流 checkout 精确 tag，生成一份 release-context.json，供 build、manifest、notes 与上传步骤共同使用。

## Release Workflow

### Tags and Channels

tag 使用 ellamaka-cli-vX.Y.Z[-rc.N] 或 ellamaka-desktop-vX.Y.Z[-beta.N]，禁止无产品前缀的 vX.Y.Z。工作流校验 `github.repository == 'wopal-cn/ellamaka'`，并检查 tag 版本与目标 package.json 锚点一致。

### Build Channels

`packages/ellamaka-release/src/identity.ts` 定义 stable、beta（正式发布）与 main、local（开发/源码构建）及 FEED_TO_CHANNEL（prod -> stable）。

| Channel | CLI Upgrade & DB | Desktop Updater & App ID |
| --- | --- | --- |
| stable | 启用更新检查，ellamaka.db | 启用，ellamaka-desktop/latest/，ai.ellamaka.desktop |
| beta | CLI 不使用 | 启用 allowPrerelease，ellamaka-desktop/beta/latest/，ai.ellamaka.desktop.beta |
| main | 禁止更新，ellamaka-main.db | 禁止更新，ai.ellamaka.desktop.main |
| local | 禁止更新，ellamaka-local.db | 禁止更新，ai.ellamaka.desktop.local（开发动态身份） |

CLI upgrade 在网络调用前判断 `!isUpdateChannel(InstallationChannel)` 并提前返回。scripts/release-cli.sh 与 release-desktop.sh 通过 version-line.ts 根据远端成功 tag 确定版本，非 main 分支仅接受预发布，拒绝低于已发布版本或已撤回版本。CLI/Desktop 工作流共用仓库级并发组（`cancel-in-progress: false`），串行保护共同 closureVersion。

## Interfaces and Contracts

### Canonical Manifest & Runtime Identity Surfaces

Schema v2（`packages/ellamaka-release/src/manifest.ts`、identity.ts）为 CLI/Desktop 提供统一封装：checksumsUrl 与每个制品的 variant、ext、product 等字段；当前还包含由仓库锁状态验证的结构化 upstream 元数据（sources.opencode）。

```json
{
  "manifestSchemaVersion": 2,
  "version": "1.17.1",
  "releaseIdentity": {
    "schemaVersion": 2,
    "kind": "release",
    "product": "ellamaka-cli",
    "version": "1.17.1",
    "channel": "stable",
    "upstream": { "name": "opencode", "version": "...", "gitCommit": "<40-char-sha>" },
    "build": { "sourceTag": "ellamaka-cli-v1.17.1", "gitCommit": "<40-char-sha>", "builtAt": "...", "workflowRunId": "..." }
  },
  "artifacts": [{ "name": "...", "os": "...", "arch": "...", "variant": null, "ext": "...", "product": "cli", "url": "...", "sha256": "...", "size": 123456 }],
  "checksumsUrl": "https://download.coursedao.com/ellamaka/v1.17.1/checksums.txt"
}
```

- version 必须等于 releaseIdentity.version。正式产物的 kind 为 release，须含 build.sourceTag 与 build.workflowRunId；开发产物的 kind 为 development，不含发布专用字段，不得发布到 R2/latest。
- CLI 提供只读 `ellamaka debug release-info --json --api-version 1`；Desktop 内嵌 release-identity.json。release-info.ts 的 validateEmbeddedIdentity 有单测，但 Main 启动不调用它。`$WOPAL_HOME/ellamaka/state/ellamaka-install.json` 仅是非权威安装来源缓存。

## Immutability, Retention, and Withdrawal

### Immutable Publication

版本化路径采用 manifest-last 提交：先上传 staging 产物，校验 checksum，再以不覆盖方式复制到版本前缀，最后写 manifest.json 并读回。未提交 manifest.json 的失败尝试可清理 staging 后重试（在已有 tag 提交上 workflow_dispatch，或在任何 manifest 提交前调整 tag）；提交后的版本不可修改。

### Cleanup Contract

清理先根据 live alias（latest 与 updater feeds）建立引用图，再按纯 SemVer 降序执行保留策略。

- publish-ellamaka-cli.yml 使用 --keep-stable 2 --keep-rc 2；publish-ellamaka-desktop.yml 使用 --keep-stable 2 --keep-beta 2。手动 cleanup/parse.ts 未指定时 --keep-stable 默认为 3。
- 活跃别名目标、归档非 SemVer 版本、无法识别或损坏路径受保护；出现无法核实的对象时中止清理，不猜测删除目标。

### Failed Attempt and Whole-Version Withdrawal

撤回已提交的缺陷版本使用 scripts/withdraw-release.sh 与 cleanup-releases.yml 的 withdraw 模式：

1. 将目标版本记录到 release/withdrawn-versions.json（version-line.ts 据此禁止复用）。
2. 提供同渠道健康的 --fallback 版本。
3. 恢复可变 latest/updater 别名并清除 Cloudflare CDN 缓存。
4. 删除目标版本的 R2 前缀、Release 索引及产品 tag。

## Desktop Distribution, Install Contract, & Update Authorization

- Desktop 由 electron-builder.config.ts 打包 macOS dmg+zip、Windows exe、Linux AppImage+deb 及渠道 feed（latest-mac.yml、latest.yml、latest-linux.yml）。当前采用 ad-hoc 签名基线；`@lydell/node-pty` 作为 `dependencies` 保持 runtime 按目标架构解析。`scripts/release-desktop.sh` 在 macOS 上默认 `--mac-local`：先推分支不推 tag，本机以 `-c.npmRebuild=false` 打包并校验 `arm64 + x64`（含签名、双架构 `node-pty` 加载、`release-identity.json`、`latest-mac.yml`），连同 `mac-checksums.txt` 与 `mac-identity.json` 暂存至独立临时草稿 `tmp-mac-<version>-assets` 后再推 tag；`publish-ellamaka-desktop.yml` 自动探测草稿（或经 `workflow_dispatch` 的 `mac_source: auto|staged|ci` 指定），跳过 `macos-latest`，校验哈希与身份后并入发布，全部成功后自动删除草稿。所有 R2 工作流显式固定 `AWS_DEFAULT_REGION: auto` 与 `AWS_REGION: auto`。
- CLI 安装到 `$WOPAL_HOME/bin/ellamaka`（Windows .exe）。Desktop stable（`ai.ellamaka.desktop`、`ellamaka://`）与 beta（`ai.ellamaka.desktop.beta`）独立安装，共享 WOPAL_HOME；macOS 为 `/Applications/<AppName>.app`，安装器清理同名 `~/Applications` 中的副本；Windows 为 `%LOCALAPPDATA%\Programs\ellamaka[-beta]`；Linux 为 `${XDG_DATA_HOME:-~/.local/share}/ellamaka[-beta]/<AppName>.AppImage`。安装路径归 Wopal CLI 的 desktop-platform.ts。
- CLI upgrade、Desktop updater 和 Wopal CLI 多组件安装器独立验证各产品自身 manifest、checksum、渠道及 ReleaseIdentity，不将另一产品的版本或存在性作为授权条件。
- 正式 CLI/Desktop 共享 `ellamaka-cordis` 的单向 `closureVersion` 与仓库代际登记表 `packages/ellamaka-cordis/dsh-home-generations.json`。工作流在发布前执行 5 步门禁，拒绝缺少历史/tag、登记缺失/不一致、提案未获批或降代（`DSH_HOME_GENERATION_CONFLICT`）；每次内置 DSH 升级交付一份随制品静态内嵌的共享指南 `docs/dsh-migrations/dsh-<from>-to-<to>.md`（CLI 通过 `ellamaka dsh migration guide`、Workbench 通过应用内弹窗离线读取，不依赖外部 GitHub 仓库）。实际启动更高代际产品时先备份至 `$WOPAL_HOME/backups/dsh/` 并按状态机完成自动升级；Home 已记录更高代际或处于不匹配迁移状态时拒绝访问，详见 [DSH Base](./DESIGN-dsh.md#dependency-closure-and-runtime-ownership)。

## NPM Package Publication

### NPM Packages & Consumer Rules

| Package | Path | Contract |
| --- | --- | --- |
| @wopal/wopalspace | packages/wopalspace | 私有工作区包，不发布 |
| @wopal/ellamaka-sdk | packages/sdk/js | 唯一公共 SDK（./http、自包含 ./local、openapi.json），独立 SemVer |
| @wopal/ellamaka-plugin | packages/plugin | 公共插件作者契约，与 SDK 独立推进 SemVer；兼容依赖解析仍使用 InstallationVersionBase |

### Registry Probes and Release Outcome

发布计划逐包查询 registry，确认 `<name>@<version>` 是否已存在。存在性探针与发布后 tarball 下载均强制在线重新验证（--prefer-online），因为 npm 本地缓存可能滞后，不能把刚发布版本误判为不存在。发布前干净安装冒烟（`packages/ellamaka-release/src/npm/smoke.ts`）同时核验 `@wopal/ellamaka-sdk` 打包产物包含 `dist/local/worker.cjs` 与兼容保留的 `dist/local/worker.js`。发布后检查用一次性私有缓存安装，并断言安装后的 manifest 版本与请求一致。

`release-npm.sh --no-watch` 只跳过等待。如果触发的工作流已经结束，实际 conclusion 决定退出码；仍在运行时只报告发布结果尚未验证，并提供 gh run watch 命令，不声称已经发布到 registry。

## Archived Version Compatibility

读取端只读识别历史 X.Y.Z-N / X.Y.Z-N.rcM，新的 tag 使用正式 SemVer 并保持版本单调上升。清理无法核实的历史对象时失败关闭。没有内嵌 ReleaseIdentity 的二进制在 debug/release-info.ts 返回开发身份 `{ kind: "development", channel: "local", version: "0.0.0-dev" }` 或实际注入的开发渠道及版本。

## Data and State Model

| State / Manifest | Location | Owner & Lifecycle |
| --- | --- | --- |
| 撤回登记 | release/withdrawn-versions.json | Git 提交的版本禁用表，version-line.ts/cleanup.ts 防止复用 |
| 内嵌产品身份 | 二进制 define / release-identity.json | 每次构建内嵌的只读 ReleaseIdentity |
| 安装来源缓存 | `$WOPAL_HOME/ellamaka/state/ellamaka-install.json` | 非权威本地安装缓存 |
| DSH 备份及闭包锁 | `$WOPAL_HOME/dsh/`（closures、home）与 `$WOPAL_HOME/backups/dsh/` | CorePreparation/Cordis，按 closureVersion 保护 |

发布工具包的 `test:ci` 使用[验证入口分配的当次 JUnit 路径](DESIGN-testing-verification.md#nightly-ci-and-local-parity)；这不改变制品构建与发布验证边界。

## Business Rules and Failure Boundaries

1. manifest.json 已提交的制品和产品 tag 不可变；缺陷通过新版本或同渠道整版本撤回处理。
2. 非 main 分支仅允许 rc/beta 预发布。stable tag 在构建前检查 package.json 锚点及 DSH_HOME_GENERATION_CONFLICT。
3. CLI/Desktop 共享发布并发组以串行推进 closureVersion，但版本线、feed 与回退完全独立。
4. live alias 无法验证、fallback 跨渠道或已撤回、R2 对象未知或损坏时，清理/撤回必须中止。
5. SDK npm 发布与 CLI/Desktop 发布解耦，不打包未发布的私有 npm 运行依赖。
