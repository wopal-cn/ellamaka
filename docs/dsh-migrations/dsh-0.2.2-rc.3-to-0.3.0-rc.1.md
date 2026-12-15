# Ellamaka 内置 AI 助手（DSH）升级迁移指南（0.2.2-rc.3 → 0.3.0-rc.1）

> **先看结论**：新版 Ellamaka（CLI 与桌面端共用 `~/.wopal/dsh`）已将内置 AI 助手（DSH）升级为 `0.3.0-rc.1`（数据目录第 5 代 → 第 6 代）。
> **大多数用户什么都不用做**——打开新版时会自动完成升级。只有下面列出的少数自定义情况，才需要人工检查或调整；升级确认正常后，也可以顺手清理历史旧文件释放磁盘空间。

## 1. 什么情况才需要手动处理？

如果你从来没改过 DSH 配置文件、也没自己装过第三方 DSH 插件，也不急着清理旧文件，**直接关掉本说明即可**。

仅当你命中以下某一项时，才需要让 Agent 帮忙核对或处理：

1. **自动升级被拦住了**：打开新版后，状态栏提示 AI 助手升级失败或暂停保护（常见原因：自定义配置里存在旧版写法冲突）。
2. **手动改过 DSH 配置文件**：例如修改过 `cordis.patch.yml`（自定义 Web 组合、工具执行器、会话存储、PTC、模型或插件配置）。
3. **自己启用过 SQLite 会话数据库**：默认用的是 JSONL 文件（不需要转换）；只有你自己配过 SQLite 插件时，才需要备份数据库并删掉一个废弃参数（`frameEvents`）。
4. **自己安装过第三方 DSH 插件**：升级后个别第三方插件可能需要按官方插件升级指南适配。
5. **想清理升级后留下的历史旧文件与备份**：旧版依赖目录、旧版自带 Node 及其安装包、迁移备份目录（可选，往往能释放数 GB 空间）。

> 注：以前切到过 Git worktree 的历史会话，升级后如果工作目录不对，重新进入对应 worktree 即可。

## 2. 第一步：快速检查本机（只读，不要改任何文件）

本机数据目录默认为 `~/.wopal`（若设置过 `WOPAL_HOME` 环境变量或在桌面端选过其他目录，替换成实际路径，下文统称 `$WOPAL_HOME`）。

**请 Agent 只检查下面这几个位置，不要扫描无关目录，也不要在这一步提前打开文末的外链：**

1. **查看当前升级状态**：读取 `$WOPAL_HOME/dsh/state/current.json`（如果终端已装新版 `ellamaka` 命令，也可以顺便跑一条只读命令 `ellamaka dsh migration inspect --json`；没装命令就直接跳过）。
2. **检查有没有自定义配置或第三方插件**（存在才读，不存在就跳过）：
   - `$WOPAL_HOME/dsh/home/profiles/web/cordis.patch.yml` 和 `package.json`
   - `$WOPAL_HOME/dsh/home/profiles/ellamaka-tools/cordis.patch.yml` 和 `package.json`
   - `$WOPAL_HOME/dsh/home/cordis.patch.yml`
3. **盘点可清理的历史遗留与备份**（只列子目录/文件名和占用体积，不展开深层文件）：
   - `$WOPAL_HOME/dsh/closures/`（名字是 12 位字母数字的旧目录；保留 `0.3.0-rc.1`）
   - `$WOPAL_HOME/dsh/runtime/node/` 与 `$WOPAL_HOME/dsh/cache/node/`（旧版 `24.21.0` 目录与安装包压缩包）
   - `$WOPAL_HOME/backups/dsh/`（迁移备份目录）

**检查完后，先向用户汇报结果、拟执行的步骤和影响，等用户同意后再动手：**

- **情况 A：`current.json` 已经是 `{"closureVersion": 6}`（自动升级已完成）**
  - **不要**去跑下面第 3 节的离线迁移命令。
  - 如果上面几个配置都是空的/默认的，且没有装第三方插件 → 告诉用户“基础升级已自动完成，无需手动改配置”，并列出第 3 步盘点到的历史旧文件及占用大小，询问是否按第 4 节清理。
  - 如果查出有自定义配置或第三方插件 → 只对照文末第 6 节对应的官方说明，汇报需要调整的地方与影响；经用户确认处理完后，再按第 4 节询问是否清理历史旧文件与备份。
- **情况 B：`current.json` 还是 `{"closureVersion": 5}`，且没有命中第 1 节的问题**
  - 告诉用户直接打开新版 Ellamaka 就会自动完成升级，不需要改文件；等升级完成正常运行后，再按第 4 节清理历史旧文件。
- **情况 C：`current.json` 停在第 5 代并命中了第 1 节的问题，或者状态显示 `migrating`（升级中途卡住）**
  - 告诉用户具体卡在哪一项、需要退出哪些软件、会备份到哪里、要改哪些文件，等用户确认后再按第 3 节操作，完成后进入第 4 节清理历史遗留与备份。
- **如果状态损坏或不是第 5 / 第 6 代**：立即停止并告诉用户，不要硬改。

## 3. 第二步：离线手动迁移（仅情况 C 需要）

> 以下步骤必须**先彻底退出所有 Ellamaka 应用**（桌面端完全 Quit，终端里的 `ellamaka serve` / `web` / TUI 和 `dsh plugin` 全部关掉），且在迁移完成或撤回前**不要启动旧版 Ellamaka**。

### 3.1 标记进入迁移并备份

1. 用命令登记“开始手动迁移”（不要手工编辑 `current.json`）：
   ```bash
   ellamaka dsh migration begin-manual --from 5 --to 6 --migration-id dsh-0.2.2-rc.3-to-0.3.0-rc.1
   ```
2. 把即将修改的配置文件备份到 `$WOPAL_HOME/backups/dsh/`（只备份配置和 SQLite 数据库，不要复制 `closures/`、`store/`、`node_modules/` 或 JSONL 会话）：
   ```bash
   WOPAL_HOME="${WOPAL_HOME:-$HOME/.wopal}"
   BACKUP_DIR="$WOPAL_HOME/backups/dsh/manual-5-to-6-$(date +%Y%m%dT%H%M%S)"
   mkdir -p "$BACKUP_DIR"
   for rel in \
     home/cordis.patch.yml \
     home/profiles/web/cordis.patch.yml home/profiles/web/package.json \
     home/profiles/ellamaka-tools/cordis.patch.yml home/profiles/ellamaka-tools/package.json; do
     [ -f "$WOPAL_HOME/dsh/$rel" ] && mkdir -p "$BACKUP_DIR/$(dirname "$rel")" && cp -p "$WOPAL_HOME/dsh/$rel" "$BACKUP_DIR/$rel"
   done
   ```
   如果启用了 SQLite 会话库，再按配置里的真实路径把 `.segments/sessions.sqlite`（以及存在的 `-wal`、`-shm`）复制到 `$BACKUP_DIR/sqlite/`。把 `$BACKUP_DIR` 路径告诉用户后再改文件。

### 3.2 按命中项修改配置

- **工具执行器改名冲突**：配置文件里仍引用旧 `tool-executor-native`（`@deepseek-ai/dsh-tool-executor-native`）的，改为新版 `tool-registry-native`（`@deepseek-ai/dsh-tool-registry-native`），细节见文末官方指南。
- **自定义 Web / Session / PTC 配置**：按文末对应的官方升级指南调整（例如旧 `@deepseek-ai/dsh-session` 拆分、自定义 PTC 或已移除配置）；拿不准时先停下问用户，不要擅自删用户配置。
- **可选 SQLite 会话库**：确认已备份后，从配置中删除已废弃的 `frameEvents` 参数即可；数据库结构升级（v1 → v3）会在下一步打开新版 Ellamaka 时自动完成，不要手工建空库。
- **第三方插件**：按文末官方 `dsh-upgrade-plugin` 指南处理。

### 3.3 标记完成并打开新版收尾

1. 配置改完并检查无误后，运行：
   ```bash
   ellamaka dsh migration complete-manual --from 5 --to 6 --migration-id dsh-0.2.2-rc.3-to-0.3.0-rc.1
   ```
2. 打开新版 Ellamaka（CLI 或桌面端），等待 AI 助手启动完成。
3. 确认 `$WOPAL_HOME/dsh/state/current.json` 已变成 `{"closureVersion":6}`，且原有对话与功能正常。

## 4. 最后一步：清理历史遗留与旧备份（可选，须经用户同意）

在确认升级成功（`current.json` 已是 `{"closureVersion": 6}`）、新版对话与插件运行正常且不再需要旧版后，**Agent 先列出本机实际存在的待清理项及各自磁盘占用，获得用户明确同意后再执行删除**：

- **可以清理的历史垃圾与备份**：
  - **旧版依赖目录（closure）**：`$WOPAL_HOME/dsh/closures/` 下名字是 12 位字母数字的旧目录（往往占 1～2 GB；**务必保留 `0.3.0-rc.1/`**）。
  - **旧版自带 Node 与下载安装包**：`$WOPAL_HOME/dsh/runtime/node/24.21.0/` 与 `$WOPAL_HOME/dsh/cache/node/node-v24.21.0-*`（**务必保留 `runtime/node/24.22.3/`**；如果用户希望多省空间，已解压完成的 `$WOPAL_HOME/dsh/cache/node/` 压缩包也可一并清理）。
  - **升级迁移备份**：`$WOPAL_HOME/backups/dsh/` 下不再需要保留的本次或历史迁移备份（确认新版正常后，留着已无法用于降级，可放心询问用户是否清理）。
- **绝对不能删除**：
  - `$WOPAL_HOME/dsh/home/`（全部对话、配置和已装插件）
  - `$WOPAL_HOME/dsh/state/`（升级状态记录）
  - `$WOPAL_HOME/dsh/closures/0.3.0-rc.1/`、`$WOPAL_HOME/dsh/store/`、`$WOPAL_HOME/dsh/runtime/node/24.22.3/`、`$WOPAL_HOME/dsh/runtime/pnpm/`（当前新版运行依赖）

## 5. 如果中途出错，怎么撤回？

- **还没变成第 6 代时（仍在 `migrating` 状态）**，按顺序执行 4 步即可恢复原样：
  1. 让产品确认并撤回它做过的自动改动（如报错则停止并保留现场）：
     ```bash
     ellamaka dsh migration recover-auto --from 5 --to 6 --migration-id dsh-0.2.2-rc.3-to-0.3.0-rc.1
     ```
  2. 登记进入撤回状态：
     ```bash
     ellamaka dsh migration begin-withdraw --from 5 --to 6 --migration-id dsh-0.2.2-rc.3-to-0.3.0-rc.1
     ```
  3. 把 `$BACKUP_DIR` 里备份的文件覆盖还原回原位置（如果还原 SQLite 且备份里没有 `-wal`/`-shm`，先删掉目标目录残留的 `-wal`/`-shm`）。
  4. 核对还原无误后，恢复第 5 代状态：
     ```bash
     ellamaka dsh migration finish-withdraw --from 5 --to 6 --migration-id dsh-0.2.2-rc.3-to-0.3.0-rc.1
     ```
- **已经升级成第 6 代并正常使用之后**：**不能**通过改回 `current.json` 或还原配置文件来降级回旧版；如确实需要回退，必须由用户单独确认并离线恢复升级前的完整数据备份。

## 6. 官方参考文档（按需查阅）

> 只有在第 2 步查出命中的自定义配置或第三方插件时，才按需打开对应链接；普通检查不用逐个查看。

- **版本发布说明**：[0.2.2-rc.4](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.2-rc.4) · [0.2.2-rc.5](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.2-rc.5) · [0.3.0-rc.1](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.1)
- **数据格式与变更记录**：[Session 格式说明](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/docs/session-format-status.zh.md) · [全部持久化变更](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.3.0-rc.1/docs/persistence-changes) · [工作目录变更事件](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/docs/persistence-changes/2026-11-13-workspace-root-change.zh.md) · [操作卡片决策事件](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/docs/persistence-changes/2026-11-17-action-card-decision-event.zh.md) · [侧边会话头部](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/docs/persistence-changes/2026-11-20-side-session-origin.zh.md)
- **专题升级指南**：
  - [官方升级指南总览](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.3.0-rc.1/docs/upgrade-guide)
  - [工具执行器改名（tool-executor-native → tool-registry-native）](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/docs/upgrade-guide/v0.2.3-alpha.2/tool-registry-roots/guide.zh.md)
  - [SQLite 会话存储升级与移除 frameEvents](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/docs/upgrade-guide/v0.2.3-alpha.2/sqlite-event-rows/guide.zh.md)
  - [Session Store 包拆分（dsh-session → session-store / session-data-persisted）](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/docs/upgrade-guide/v0.2.3-alpha.3/session-store-package/guide.zh.md)
  - [第三方插件升级技能（dsh-upgrade-plugin）](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/packages/preset/agent-preset/skills/dsh-upgrade-plugin/SKILL.md)
