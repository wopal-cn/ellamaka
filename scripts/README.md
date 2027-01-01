# scripts — 构建、开发与发布脚本

本目录集中了 ellamaka 的构建、开发、发布与上游合并工具。所有脚本基于脚本自身位置解析项目根，因此**可在任意 worktree 内执行**，产物落在当前 worktree 的 `dist/` 等目录，不污染 main。

## 目录边界

本目录**只放面向用户使用的便利脚本**：构建、开发、发布、调试四类。

- 新增脚本必须在下表登记，并补齐对应小节说明（做什么、怎么调、有什么前提）。
- CI 门禁、测试检查器、跨包工具这类代码**不放这里**，放在拥有该能力的 package 内。
  开发、分层测试、隔离门禁与生成工具归 `packages/ellamaka-devtools/`；CLI 与 Node sidecar 构建归 `packages/ellamaka-release/`。
- `ci/` 与 `lib/` 是上述脚本的内部实现，不对外承诺接口。

## 脚本索引

| 脚本                  | 用途                                     |
| --------------------- | ---------------------------------------- |
| `build.sh`            | 构建 CLI / Desktop                       |
| `release-cli.sh`      | CLI 一步发布（推断 → bump → tag → push） |
| `release-desktop.sh`  | Desktop 一步发布                         |
| `release-npm.sh`      | SDK / Plugin 独立 npm 发布（预览 / `--confirm` 正式发布） |
| `withdraw-release.sh` | 整版撤回已发布版本                       |
| `dev.sh`              | 命名隔离开发环境（web / desktop / tui） |
| `dev-legacy.sh`       | 原有开发组合（serve / attach / Scalar 等） |
| `ci/verify.sh`        | 统一自动化验证入口 |
| `desktop-debug.sh`    | 已安装 macOS Desktop 原生 CDP 调试与状态查询 |
| `scalar-doc.ts`       | Scalar API 文档与调试                    |
| `dsh-migrate-home.sh` | DSH home 布局一次性迁移                  |

## 构建与发布

### `build.sh` — 编译 CLI / Desktop

```bash
./scripts/build.sh cli [options]      # 构建 CLI 二进制（本机跨平台）
./scripts/build.sh desktop [options]  # 构建 Electron 桌面应用
```

CLI 常用选项：

| 选项                           | 说明                                                                                                                           |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `--channel <main\|local>`      | 渠道（默认 `main`）。`main` → `ellamaka-main.db`；`local` → `ellamaka-local.db`；`stable`/`beta` → `ellamaka.db`（共享发布库） |
| `--version <ver>`              | 覆盖构建版本                                                                                                                   |
| `--platform <mac\|linux\|win>` | 目标平台（逗号分隔）                                                                                                           |
| `--arch <arm64\|x64>`          | 目标架构（逗号分隔）                                                                                                           |
| `--web-ui <value>`             | 内嵌 Web UI：`ellamaka-app`（默认）、`app`、`none`                                                                             |
| `--install`                    | 安装二进制（软链到 `~/.wopal/bin`）                                                                                            |
| `--verbose`                    | 显示完整子进程输出（vite 警告、生成器日志等）                                                                                  |

Desktop 平台策略：本机 mac + `--platform mac`（默认）→ 本地构建；`--platform linux\|win` → dispatch GitHub Actions CI 并下载产物。CI 构建仅接受 `--channel beta\|stable`（`main` 仅本地）。Desktop 同样支持 `--verbose`。

**输出契约**：构建进度全部走 stderr，stdout 保持干净。

每个 step 只报告真实诊断，不报告进度日志：`build` 只读 vite 的 stderr（`--logLevel warn`，stdout 的 prebuild/sidecar 进度不计入）；`package` 的 electron-builder 把各级别都写 stdout，因此以 `FORCE_COLOR=1` 运行并按颜色只取 warn/error。一个干净的构建不打印任何告警段落。默认最多列 20 条，`--verbose` 展开该步骤的完整原始输出。DSH 生成器通过 `--quiet` 静默成功消息，失败时仍打印错误到 stderr。

每个 step 无论成功还是失败都必须打印自己的结果行（`✓` / `✗ failed`），失败一律以非零退出码结束，不允许静默中断。`install` 的旧包清理属于收尾工作，失败时只打印 `⚠` 提示并保留结果行，不影响安装成功的判定。

### `release-cli.sh` / `release-desktop.sh` — 一步发布 CLI / Desktop 版本

```bash
./scripts/release-cli.sh [--patch|--minor|--major|--rc] [--confirm [-y]] [--dry-run] [--no-push] [--no-watch] [version]
./scripts/release-desktop.sh [--patch|--minor|--major|--beta] [--mac-local|--mac-ci] [--confirm [-y]] [--dry-run] [--no-push] [--no-watch] [version]
```

CLI 与 Desktop 各自按已成功发布的 namespaced tag 独立推进版本；产品 package.json 在发布动作内写目标版本。根 package.json 与产品内部 workspace 支持包只镜像两个产品现行 base 的较高者，`@wopal/ellamaka-sdk` / `@wopal/ellamaka-plugin` 明确排除，它们拥有独立 npm SemVer。

- `--patch`（默认）：候选未转正时转正现行 rc/beta base；否则 stable patch +1
- `--rc` / `--beta`：候选通道续发；无开放候选时从 stable 下一 patch 的 `.1` 起步
- `--minor` / `--major`：从该产品现行 base 升位开新线
- Desktop 无独立渠道参数：`--beta` 即 beta 渠道（发布到 `ellamaka-desktop/beta/`），缺席即 stable
- `--confirm`：正式执行（缺省即 `--dry-run` 仅打印计划）；非交互终端必须配合 `-y` / `--yes`
- Desktop macOS 构建策略：
  - `--mac-local`（macOS 主机默认）：先只推分支（不推 tag），本机编译打包 `arm64 + x64`（`-c.npmRebuild=false`）并执行硬验收（9 文件齐全、双架构 `file`、`codesign --verify --deep --strict`、双架构真实 `require('@lydell/node-pty')`、`release-identity.json`、`latest-mac.yml`），上传至临时草稿 `tmp-mac-<version>-assets`（含 `mac-checksums.txt` 与 `mac-identity.json`）后再推 tag；`publish-ellamaka-desktop.yml` 自动识别草稿、跳过 `macos-latest`、只构建 Win/Linux、校验并入发布，全部成功后自动删除草稿。前提：`gh auth status` 正常、`bun`/`node`/Rosetta（用于 `x64` 运行时校验）可用。
  - `--mac-ci`（非 macOS 主机默认）：所有平台（含 macOS）均交 GitHub 托管 runner 构建。
  - 失败重跑：本地失败时 tag 未推送，修好重跑即可；CI 失败会保留临时草稿，重跑同一命令直接复用该草稿；若有新修复提交，脚本会自动重推分支、重打并覆盖草稿、强推 tag。
  - 网页 `workflow_dispatch` 可选 `mac_source`：`auto`（默认，有草稿用草稿）、`staged`（强制要求草稿存在，不可与 `os: mac` 同选）、`ci`（强制 `macos-latest`）。

流程：推断 → bump 产品/必要的内部版本 → 提交 → namespaced tag → （Desktop `--mac-local`：推分支 → 本机打包验收并暂存草稿）→ 推 tag（触发对应 product workflow）→ watch → 自动历史清理（及删除临时草稿）。产品 workflow 不发布 npm 包，也不要求 npm 版本与产品版本一致。非 main 分支只允许 prerelease。目标 tag 已在远端时：有 manifest 拒绝（不可变），无 manifest 以该 tag 重发（幂等）。`--dry-run` 只打印发布计划不执行。

### `release-npm.sh` — 独立发布 SDK / Plugin npm 版本

```bash
./scripts/release-npm.sh [--package <name>]... [--patch|--minor|--major] [--dry-run] [--no-push] [--no-watch] [version]
./scripts/release-npm.sh --package @wopal/ellamaka-sdk --minor --dry-run                 # 预览目标版本、tag 与范围
./scripts/release-npm.sh --package @wopal/ellamaka-sdk --minor --confirm --yes           # 非交互终端正式发布
./scripts/release-npm.sh --package @wopal/ellamaka-sdk --minor --confirm                 # 交互终端人工确认后发布
```

`@wopal/ellamaka-sdk` 与 `@wopal/ellamaka-plugin` 各自使用 manifest 版本，默认选中两包，也可重复 `--package` 指定完整包名。两者版本不必相同：SDK 拥有独立版本线，Plugin 可单独前进。当前发布入口只开放 stable `X.Y.Z`；默认 `--patch`，单包可显式给版本。不带 `--confirm` 时一律按 `--dry-run` 只打印发布计划；`--confirm` 才会真正发布，其中非交互终端必须加 `--yes`，交互终端可用 `--confirm` 并人工确认。Plugin 依赖的 SDK 版本必须已经发布，或与 Plugin 同次发布；正式执行只允许 clean `main` 且必须与 `origin/main` 对齐。

流程：仅 bump 选中包 → npm publish preflight 与 clean-install → commit → 带包名和各自版本的 `ellamaka-npm-v...` tag → push → `publish-ellamaka-npm.yml`。独立 workflow 在 publish 前运行 publisher 回归测试、真实 pack，并在源码树外执行 clean-install smoke；npm OIDC trusted publisher 需授权该 workflow 文件。`--no-watch` 只跳过等待，不跳过结论：workflow 已完成则按其成败决定退出码，未完成则明确报告「发布结果未验证」并给出 `gh run watch` 命令。

### `withdraw-release.sh` — 整版撤回已发布版本

```bash
./scripts/withdraw-release.sh <cli|desktop> [--channel <stable|beta>] [version] [--dry-run]
```

按 [`docs/DESIGN-distribution.md` 整版撤回](./DESIGN-distribution.md#failed-attempt-and-whole-version-withdrawal) 规则撤回：登记到 `release/withdrawn-versions.json`，再 dispatch cleanup 的 withdraw 模式执行远端删除。版本默认取该渠道最新发布版本，fallback 为该渠道上一版本。

## 开发

### `dev.sh` — 命名隔离开发环境

```bash
./scripts/dev.sh --env local-check init
./scripts/dev.sh --env local-check web --with-doc
./scripts/dev.sh --env local-check web --backend-only
./scripts/dev.sh --env local-check tui --attach [--cwd <dir>]
./scripts/dev.sh --env local-check web --cdp-debug
./scripts/dev.sh --env local-check status
./scripts/dev.sh --env local-check stop all
```

默认环境为 `dev`。从本项目任一已注册工作树调用时，仍使用所属空间的同一环境目录。监听端口优先沿用旧版默认值并在冲突时自动顺延（Web：`4096`/`3000`/`4100`/`9222`；Desktop：`4097`/`5173`/`9222`）。`status` 和 `web`/`desktop` 启动提示默认输出可读摘要，需要 JSON 时加 `--json`。首次初始化需要 Gateway `dev` 的持久监听配置，不启动 Gateway 或复制密钥。它和正式版不共享 Home。命令、日志和候选本体的使用说明见 [项目开发调试技能](../.agents/skills/ellamaka-dev/SKILL.md)。

### `ci/verify.sh` — 自动化验证

用 `--list` 看各层和可选的包。按层直接选跑：`run gate` 静态门禁（L0）、`run unit` 单元测试（L1，各包并行）、`run integration` 常规集成（L2a）、`run system` 系统集成（L2b）、`run e2e` 端到端（L3）；加 `--package <name>` 收窄到单个包，`run file <path> [--case '<name>']` 跑单个测试文件或用例，`--dry-run` 先看步骤再跑，`full` 跑全量自动化。旧的 `gate`、`e2e`、`check --package <name> --layer <layer>`、`check --file` 仍可用。`bun run ci:local` 保留为全量验证兼容入口。实际环境验收不在全量自动化内，详见 [验证设计](../docs/DESIGN-testing-verification.md)。

看到 `ELEVATED_PERMISSION_REQUIRED`（需要提升权限，退出码 3）时，申请提示中列出的权限后重新执行同一命令。脚本不会自动提权。`BLOCKED`（2）表示还需排查工具或运行条件，`FAIL`（1）表示验证失败。

### `dev-legacy.sh` — 原有开发组合

```bash
./scripts/dev-legacy.sh <command> [options]
```

| 命令               | 说明                                 |
| ------------------ | ------------------------------------ |
| `tui`              | 启动 TUI（默认进程内后端）           |
| `serve`            | 启动 HTTP 后端 + Workbench           |
| `restart [target]` | 重启后端 / Workbench / 文档 / 全部   |
| `status`           | 显示运行中的开发实例（含 doc url）   |
| `desktop`          | 构建并启动 Electron 桌面应用（后台） |
| `stop [target]`    | 停止后端 / Workbench / 桌面 / 文档   |

常用选项：

```bash
./scripts/dev-legacy.sh serve                  # 后端 + Workbench
./scripts/dev-legacy.sh serve --with-doc       # 再加上 Scalar API 文档（4100，占用时自动顺延）
./scripts/dev-legacy.sh serve --backend-only --with-doc   # 只起后端 + 文档
```

`--with-doc` 默认关闭。文档进程的端口固定从 4100 起、被占用时自动 bump，起停和状态都走同一套 ledger：`status` 会打印 `doc url`，`stop doc` / `restart doc` 单独管理。

开发模式 channel 固定为 `local`（`ellamaka-local.db`）。`dev-legacy.sh desktop` 启动前会自动检查 Electron 二进制；若缺失或版本不匹配（如新建 worktree 仅执行了 `bun install`，因 Electron 44 已取消 `postinstall`），会自动执行 `node_modules/electron/install.js`（优先复用本机缓存）。

### `desktop-debug.sh` — 已安装 Desktop 调试

在 macOS 调试已安装的 Main、Beta 或生产版 Desktop，无需构建或修改 APP。需要 Bash、`ps`、`lsof`、`curl`、`python3`，从系统或用户 Applications 目录定位对应 APP；已运行的 APP 需先经用户确认正常退出（Cmd+Q）。

```bash
./scripts/desktop-debug.sh                 # Main，9222 起自动顺延
./scripts/desktop-debug.sh -c beta         # Beta
./scripts/desktop-debug.sh -c prod -p 9333 # 生产版，从 9333 起自动顺延
./scripts/desktop-debug.sh status          # 查询所有渠道
./scripts/desktop-debug.sh status -c main  # 查询 Main
```

只允许 `127.0.0.1` 监听；从起始端口依次检查最多 100 个端口（不超过 65535），不强杀占用者。成功时输出实际 PID、端口及连接命令，状态查询核对真实进程、监听地址、CDP 响应，不依赖 PID 文件。连接失败或无法验证本机监听时不报告成功。App 正常退出后端口释放；不提供强制停止选项。各次启动日志按 `main-20261217-143025.log`（频道-日期-时间，同秒冲突时追加序号）独立写入空间的 `.wopal-space/logs/desktop-debug/`（非空间时写入 `$WOPAL_HOME/logs/desktop-debug/`，默认 `~/.wopal`）。调试期间 CDP 无额外身份认证，本机其他进程也可能接入。

### `scalar-doc.ts` — Scalar API 文档与调试

日常开发直接用 `./scripts/dev-legacy.sh serve --with-doc`，不需要单独跑本脚本。需要脱离 dev-legacy.sh 独立调试时：

```bash
bun run scripts/scalar-doc.ts              # 启动并打开浏览器
bun run scripts/scalar-doc.ts --no-open    # 无头环境：只起服务
# SCALAR_PORT=8080 SCALAR_API=http://127.0.0.1:3000 bun run scripts/scalar-doc.ts
```

在独立端口提供 Scalar UI，并把 API 请求代理到 ellamaka，支持 "Try it out" 调试。

| 项           | 默认值                  | 覆盖方式      |
| ------------ | ----------------------- | ------------- |
| 监听主机     | `127.0.0.1`             | `SCALAR_HOST` |
| 文档端口     | `4100`                  | `SCALAR_PORT` |
| 代理目标     | `http://127.0.0.1:4096` | `SCALAR_API`  |
| 自动开浏览器 | 开启                    | `--no-open`   |

OpenAPI spec 在启动时直接从当前源码生成（`generatedOpenApi()`），不读取任何落盘快照，因此不会与代码漂移。需要导出 JSON 时直接取 `http://localhost:4100/api/doc.json`。

"Try it out" 会把请求转发给后端，先用 `./scripts/dev-legacy.sh serve` 起服务；后端没起时 UI 和 spec 仍可正常浏览。页面里的 Server 固定为文档服务自身，所有请求经同源代理转发，因此不受后端 CORS 限制。

## 迁移

### `dsh-migrate-home.sh` — DSH home 布局一次性迁移

```bash
./scripts/dsh-migrate-home.sh
```

把旧布局搬进 official-layout DSH home（`$WOPAL_HOME/dsh/state/` → `home/`，
`profiles/` → `home/profiles/`）。幂等：已完成则 no-op，中断后可续跑。
迁移前用 `lsof +D` 检查是否有 bun/node/ellamaka 进程占用旧目录，有则直接退出。

## 共享库

### `lib/version.sh` — 版本解析

被 `build.sh` / `dev-legacy.sh` / `release-cli.sh` / `release-desktop.sh` 等 source 的共享函数库：

- `resolve_build_version <product> <suffix>` — 解析构建版本（下一 patch + 后缀 + 时间戳）
- `current_version <cli|desktop|deps>` — 版本源读取（产品锚点 package.json 是唯一版本源）
- `highest_release_tag` — 发布版本最高 tag 查询（failed-attempt 判定用）

发布版本推断已迁移至 `packages/ellamaka-release/src/version-line.ts`（统一版本线模型），由 `scripts/lib/release.sh` 调用。

### `lib/desktop-mac-stage.sh` — Desktop macOS 本地打包与草稿暂存

被 `release-desktop.sh`（经 `lib/release.sh`）在 `--mac-local` 模式下调用：生成临时 `release-context.json`，以 `-c.npmRebuild=false` 打包 `arm64 + x64`，完成文件、架构、`codesign`、`@lydell/node-pty` 加载、`release-identity.json`、`latest-mac.yml` 强校验，再上传 9 个产物 + `mac-checksums.txt` + `mac-identity.json` 到临时草稿 `tmp-mac-<version>-assets`（`has_staged_mac_draft` 供重跑复用判定）。

### `lib/warn-report.awk` — 构建诊断过滤

被 `build.sh` 的 `report_diagnostics` 用于从单个 step 的原始输出里挑出"真实告警"：丢掉 `$ <command>` 回显、空行、vite 代码片段与 `[plugin vite:reporter]` 裸分隔行，路径转成项目相对路径。`colored=1` 时按 ANSI 颜色只保留 warn/error（用于 electron-builder 的 stdout）。契约由 `warn-report-integration.test.ts` 锁定。

## 推荐工作流

- **日常开发**：`dev.sh web` → 改代码 → `build.sh cli` 验证
- **发布**：`release-cli.sh --rc` / `release-desktop.sh --beta`（一步制：推断 → bump → tag → push 触发 workflow）
- **撤回**：`withdraw-release.sh <product>`
