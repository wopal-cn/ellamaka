# DSH 0.2.2-rc.3 → 0.3.0-rc.1 迁移说明（发布前草案）

依据[升级 SOP](./dsh-upgrade-sop.md)及[本次升级提案](../proposals/proposed/architecture/2026-12-01-dsh-upgrade-migration.md)。本稿确定迁移范围与步骤，待提案批准、实现及隔离验收后，按 CLI/Desktop 的实际发行版本生成正式指南；以下状态切换及专用迁移操作是待交付契约，不是当前已存在的命令。

## 1. 适用版本和影响

- 来源：内置 DSH 0.2.2-rc.3、Home 第 5 代；目标：CLI/Desktop 内置 DSH 0.3.0-rc.1、Home 第 6 代（待提案批准）。路径标识：`dsh-0.2.2-rc.3-to-0.3.0-rc.1`。
- 官方依据：[rc.4](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.2-rc.4)、[rc.5](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.2-rc.5)、[rc.1](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.1) 发布说明、[升级指南](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.3.0-rc.1/docs/upgrade-guide)及[持久化变更记录](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.3.0-rc.1/docs/persistence-changes)。
- 默认 JSONL 会话仍为 V4，无需批量转换；新版写入的必需事件及侧边会话头部不能由旧版可靠读取。曾经移动到 worktree 的旧会话应重新核对工作目录，必要时重新进入 worktree。
- 默认配置无需人工迁移。只有命中下表中的自定义配置或外部存储变更时才需要 Agent 参与。

## 2. 先核对本机

核对实际 App、内置版本和 Home；只读检查 `$WOPAL_HOME/dsh/state/current.json`、`$WOPAL_HOME/dsh/home/profiles/{web,ellamaka-tools}/cordis.patch.yml`（存在才检查）、实际启用的 bundle/插件、自定义预设和引用的组合文件、实际 Session 存储提供方及根目录。默认 JSONL 根为 `$WOPAL_HOME/dsh/home/sessions`，不能按默认路径猜测自定义数据库位置。不能调用会触发加载或隐式写入的旧插件命令；未覆盖的来源及无法识别的配置先报告。

## 3. 备份和准备

默认路径由新版产品处理；需要人工迁移时，经用户授权停止所有使用同一 Home 的 App 和独立 DSH CLI 操作，保存原代际记录，通过提案规定的单次短时排他操作登记迁移中状态：

```json
{"status":"migrating","fromGeneration":5,"toGeneration":6,"migrationId":"dsh-0.2.2-rc.3-to-0.3.0-rc.1","phase":"manual-pending"}
```

立即释放 `home.lock`，再备份实际将改动的用户配置与数据。保留 managed 标记，迁移记录不含 `closureVersion`。人工步骤跨进程执行，无需持续持锁；迁移期间不得启动正常 DSH 入口或不受门禁保护的旧版独立命令。产品自动步骤另行备份自己的改动。

## 4. 按顺序迁移

| 条件 | 操作 | 核对结果 |
| --- | --- | --- |
| 默认 Web 与 Tools，或 Tools 仅有可识别的旧注册器覆盖 | 由产品更新内置组合，自动将 Tools patch 中的 `tool-executor-native` ID/旧包名改为 `tool-registry-native` / `@deepseek-ai/dsh-tool-registry-native`，保留用户启停及配置；无旧行不写盘。 | 有效配置只使用新版注册器，用户配置保留，原有工具及权限不变；重复启动无额外写入。 |
| 自定义 Web patch 或 Tools 存在冲突/自定义替代 | 按实际引用调整 Native/PTC 执行器 ID/包名；仅当自定义组合仍挂载旧 `@deepseek-ai/dsh-session` 时改为 `@deepseek-ai/dsh-session-store`（保留 ID），需要创建/恢复 Agent 的组合才补 `@deepseek-ai/dsh-session-data-persisted`；移除旧 `agent-loop.config.agents` 前必须有等效的新建/恢复插件。自定义有 Session 的组合按官方指南补 working-directory-context。对同名 bundle 覆盖使用官方显式替代方法。默认 Web 行由官方组合提供，不重复添加。 | 无旧行及冲突；既有 Agent 和权限语义可验证。没有等效实现或不能判定时停止，不删除用户行。 |
| 用户明确自定义 PTC、工具、模型或旧 bundle | 按命中的官方指南迁移旧注册器配置、PTC 自定义 bootstrap 协议 5→6、工具接口及包选择；现有显式 per-call 设置保留。移除已退役 bundle 的旧启用项前保留用户选择并迁移到对应 Web 设置。目录已移除的模型由用户决定替代；不自行换模型。 | 实际配置加载、原有能力及选择得到验证。第三方插件按 [dsh-upgrade-plugin](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/packages/preset/agent-preset/skills/dsh-upgrade-plugin/SKILL.md) 处理，不修改 registry 安装副本或强行放宽兼容限制。 |
| 用户另行配置了旧 SQLite Session 库 | 停止使用该库的进程，备份实际 `<root>/.segments/sessions.sqlite`、存在的 `-wal`、`-shm` 及受影响配置；删除该提供方的旧 `frameEvents` 参数。人工准备完成后，产品迁移专用进程在受保护的自动步骤中使用目标官方 SQLite 提供方 `start()` 执行 schema 升级，临时采用 `recovery: report`，不以空库替换失败的原库。默认 JSONL 不做此操作。 | 产品迁移专用进程在原子写入 `{"closureVersion": 6}` 之前完成校验：`PRAGMA user_version` 返回 3、会话数符合预期且无迁移/恢复异常。升级或校验失败时，产品不提交第 6 代并报告原因；Agent 按 §5 进入 `withdrawing`，核对或还原数据库备份。产品提交第 6 代后，可使用 `sqlite3 <实际数据库> "PRAGMA user_version; SELECT count(*) FROM session_summary;"` 人工复核 schema 和会话数；此复核不触发 `withdrawing`，后续恢复遵循 §5 已发布第 6 代的规则。 |

人工步骤完成后，通过单次短时排他操作将同一迁移记录的 `phase` 改为 `manual-complete` 并释放锁；纯自动路径由产品直接登记该阶段。新版在 DSH Tools/Web 挂载及发布 ready 前完成自动步骤及验证，最后原子写入 `{"closureVersion":6}`。Server ready、原生功能不等待这些工作。

验证现有会话可读、工作目录正确、Tools 及 Web 的原有功能正常。遇到第三方插件独立兼容问题，按官方提示处理，不以全生态验证为升代条件。确认旧指纹安装目录不再使用后可经授权清理可重装的程序包，保留 Home 用户数据。

## 5. 失败时怎么撤回

未完成迁移时先由产品确认自动部分已恢复；Agent 单次短时持锁复查路径与阶段，改为 `withdrawing`，释放锁后还原人工修改的配置与数据库备份。确认全部恢复后，单次短时持锁原子恢复原 `{"closureVersion":5}` 记录。任何恢复未确认时保持迁移中；撤回中断不得触发自动升代。

第 6 代已发布并正常使用后，不允许仅修改代际记录回退旧版；如果用户需要退回升级前数据，必须另行确认并恢复升级前完整备份，且明确升级后的新会话及修改不会被合并。正式指南须给出已验证的状态切换、备份、恢复及检查命令。
