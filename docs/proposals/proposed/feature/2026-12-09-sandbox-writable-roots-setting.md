# 沙箱可写目录设置与免重启生效

Status: approved

- **Class**: feature
- **Created**: 2026-12-09
- **Approved**: 2026-12-09 — Sam
- **Authorized scope**: 在 Workbench 设置中心新增“执行”标签页与列表面板；把 `wopal.execution.execWritableRoots` 纳入受保护 writer 与 `/config-v2` 窄写面，新增读面逐条只读状态与结构化错误 schema；把该字段投影写入 `$WOPAL_HOME/dsh/home/cordis.patch.yml` 的 `sandbox-policy.config.additionalWritableRoots`；新增宿主对 `settings.jsonc` 该单字段的运行期监听并在启动准备阶段对齐投影；同步相应 DESIGN 与 `DSH_HOME_GENERATION_INPUTS` 登记。不实现通用 Config Plane、不推广到其它 DSH native 配置、不做历史补丁迁移、不兼容 profile 补丁层手工覆写的 `sandbox-policy`、不兼容 `@wopal/dsh-sandbox-roots`、不引入 Wopal Bot 保护路径校验、不做两阶段提交与跨进程 HMR 阻塞回传、不做目录浏览器。
- **Delivery**: direct

## Problem

沙箱可写目录（工作区与平台临时目录之外、允许沙箱写入的目录）目前只能手工编辑 DSH Home 层补丁 `$WOPAL_HOME/dsh/home/cordis.patch.yml`。虽然 Home 补丁本身已有 HMR 监听，但用户仍需手写物理绝对路径 YAML，没有界面可看可改：写错相对路径或含 NUL 会在策略构造阶段被拒，写错软链、不存在路径或非目录则推迟到工具执行时才报 `SANDBOX_INVALID_ROOT`。

这些目录代表用户意图，却落在派生的引擎补丁里，既与 `settings.jsonc` 脱节、难以统一备份，也让用户无从感知 web 与 ellamaka-tools 两个 profile 共用同一份配置。

目标：在 Workbench 设置中心提供“沙箱可写目录”编辑面。用户在界面增删保存，或直接手工编辑 `settings.jsonc` 的 `wopal.execution.execWritableRoots`，都会更新唯一的真相源并将结果投影写入 Home 补丁；再经既有 HMR 机制**异步热重载**到运行中的 web 与 ellamaka-tools 两个 profile——不需要重启、不需要新开会话，热重载完成后已打开会话的下一次工具调用即使用新目录。

## Design Basis

- [Config Consumption](../../../DESIGN-config-engine.md)：`PATCH /config-v2` 当前只接受 `target="global"` 的 `wopal.dsh.web.enabled` 布尔写入，成功返回 `restart-required`；多 key、来源标签、`reset-key`、DSH native 投影都不在当前窄写面内。本提案在这一写面上**新增第二个受管键**，不实现通用 Config Plane。
- [Product Settings](../../../DESIGN-wopalspace.md)：canonical 设置写入归 private `@wopal/wopalspace`，经 `updateSettingsEntry` 加锁、保留注释与未知字段、原子发布；Workbench 不直接读写配置文件。**现状明确写着这个受保护 writer 不负责修改 `wopal.execution.execWritableRoots`**，公开写面只接受已注册的布尔设置——本提案改变的就是这一条。
- [产品配置设置](../../../../../../docs/products/wopal-space/DESIGN-config-settings.md)：已冻结的窄范围 Wopal 产品设置包含 `wopal.execution.execWritableRoots`，缺省为空数组，由宿主展开 `~`、解析物理路径、校验目录存在并去重，再投影到 DSH `additionalWritableRoots`；用户可输入 `~` 开头路径。该字段当前由 Wopal Bot local execution 消费；本提案让它同时被 Ellamaka 消费。Phase 3 的通用 Config Plane 与 DSH native 配置投影仍不引入。
- [DSH 基础设计](../../../DESIGN-dsh-base.md)：`cordis.patch.yml` 是用户补丁层，完整配置顺序是内置基础层 → bundle 层 → profile 补丁 → Home 补丁 → 宿主注入层；Home 补丁是 web 与 ellamaka-tools 共同消费的层；普通全局配置变化不牵动 DSH 重载单元。
- [DSH 工具容器](../../../DESIGN-ellamaka-tools.md)：补丁覆盖是**整块替换 config**，不做深合并；官方 `dsh-base` 与 tools 内置层声明的 `sandbox-policy` 行都写 `mode: !!js process.env.DSH_PERMISSION_MODE ?? 'workspace-write'` 与 `workspaceRoot: !!js process.cwd()`。
- [Workbench](../../../DESIGN-workbench.md)：Workbench Settings 是 canonical setting 的编辑入口，只经 `config-v2` 读写，不自己保存状态。
- [SDK 契约](../../../DESIGN-ellamaka-sdk.md)：设置面板经 `@wopal/ellamaka-sdk/http` 消费 wopalspace 业务服务；公开 schema 变化走正式生成流程，不手改生成文件。

**改变的既有决定**：

1. `DESIGN-wopalspace.md` 现状写"受保护 writer 不负责 `execWritableRoots`"、"公开写面只接受已注册的布尔设置"。本提案把该键纳入受保护 writer 与 `/config-v2` 写面，写面因此不再只接受布尔键。
2. `DESIGN-config-engine.md` 现状写 `/config-v2` 单键窄写面、不投影 DSH native 配置。本提案新增这一个受管键，并在读面补充每条目录的最小只读状态、在写面触发 Home 补丁投影——**投影范围仅限这一个字段**，不推广到其它 DSH native 配置。
3. `DESIGN-ellamaka-tools.md` 把 `@wopal/dsh-sandbox-roots` 描述为"替换 sandbox 三行、`writableRoots` 写在用户 patch"的典型例子。本提案改用官方 `additionalWritableRoots`，该插件不再作为推荐做法；DESIGN 相关段落由实施交付同步。
4. `DESIGN-dsh-base.md` 的"Persistent Data"、Home 补丁所有权与触发定域：产品在 Home 补丁里托管 `sandbox-policy` 行的 `additionalWritableRoots`，在面板保存、运行期 `settings.jsonc` 单字段监听同步与启动准备阶段写入它。所有可修改 `$WOPAL_HOME/dsh/home` 内容的生产源码须登记进 `DSH_HOME_GENERATION_INPUTS`。运行期对 `settings.jsonc` 的监听仅比对 `wopal.execution.execWritableRoots` 这一个字段，其它全局配置变化仍不牵动 DSH 单元。

## Proposal

`settings.jsonc` 的 `wopal.execution.execWritableRoots` 是唯一的用户意图真相源，只有两条写入路径：用户在 Workbench 设置面板保存，或用户直接手工编辑 `settings.jsonc`。Home 补丁里的 `additionalWritableRoots` 是**派生投影**，随时可由 settings 重建，不承载用户意图。

### 数据流与职责

```text
路径 A（设置面板保存）:
  Workbench 面板 ─→ PATCH /config-v2 ─→ ① 整表规范化 + 严格校验
                                         ② 原子写 $WOPAL_HOME/config/settings.jsonc
                                         ③ 串行原子重建 Home 补丁投影 ─→ 返回 apply:"hot"

路径 B（手工编辑 settings.jsonc）:
  手工编辑保存 $WOPAL_HOME/config/settings.jsonc
      ─→ 宿主单字段文件监听（仅比对 wopal.execution.execWritableRoots；注册就绪时先幂等对齐一次）
      ─→ 字段未变直接跳过；字段变化则入队串行投影（队内重读最新 settings.jsonc，内容一致不重落盘）

路径 C（启动准备）:
  prepareDshProfiles（挂载 profile 前）─→ 调用同一投影写入函数对齐 Home 补丁

两条在线路径与启动路径共同落盘到:
  $WOPAL_HOME/dsh/home/cordis.patch.yml（sandbox-policy.config.additionalWritableRoots）
      │ 文件变化（运行期）
      ▼
  既有 profile Home 补丁 HMR 监听（web 与 ellamaka-tools 各自异步 reconcileProfile）
      ▼
  重载完成后的下一次工具调用解析到新的 additionalWritableRoots
```

职责边界：

- **Workbench** 只负责交互与展示，不直接读写 `settings.jsonc` 或补丁文件。
- **wopalspace 业务服务与投影写入模块** 独占规范化、校验、原子写 `settings.jsonc` 与串行原子写 Home 补丁；路径 A/B/C 复用同一投影函数。
- **DSH 宿主生命周期**（CLI/TUI/Desktop 挂载 DSH 时）负责启停 `settings.jsonc` 单字段监听：注册就绪时先触发一次幂等对齐以覆盖准备阶段到监听就绪之间的空窗；关闭时先停止接收新事件并等待当前在途投影写盘完成（drain），关闭后不再写盘；未启用任何 DSH profile 时不启动监听。
- **DSH 引擎** 只消费 Home 补丁，不感知设置面板或 `settings.jsonc` 的存在。

### 规范化与校验

对每一条输入按固定顺序处理。校验的目的只是拦住"引擎一定会拒绝"或"写了也没用"的条目，不限制用户配哪些目录：

| 输入情况 | 结果 |
|---|---|
| 空字符串或纯空白 | 跳过，不入库 |
| `~` 或 `~/...` 开头 | 按当前用户 home 展开为绝对路径 |
| 展开后不是绝对路径 | 拒绝：`请输入绝对路径或以 ~ 开头` |
| 含 NUL | 拒绝：`路径包含非法字符` |
| 展开后不存在 | 拒绝：`目录不存在` |
| 存在但不是目录 | 拒绝：`不是目录` |
| 解析符号链接后与输入拼写不同 | 接受；settings 保留用户拼写，投影写入物理路径；提示`已解析为实际路径` |
| 当前用户不可写（`W_OK` 失败） | 拒绝：`目录不可写` |
| 与已接受的条目物理路径相同 | 静默去重（保留先出现的一条） |

两条关键语义：

- **去重按物理路径，不按字符串。** 同一个目录常有软链路径与真实路径两种写法（或尾斜杠/大小写差异），按物理路径判重后合并为一条，保留先出现的拼写。
- **settings 存用户的写法，投影存物理路径。** `~` 拼写可跨机器复用；DSH 原生校验只接受物理绝对路径并拒绝软链授权，因此投影必须是 `realpath` 之后的物理路径。

两种入口的校验处理区分清楚：

- **Workbench 面板保存（交互写入口）**：整表严格校验。任一条目被拒则整次保存失败，面板就地标红对应条目与原因，不写 `settings.jsonc` 也不写 Home 补丁。
- **启动准备与手工编辑监听同步（后台同步入口）**：逐条执行同一规范化与物理校验。有效条目去重后写入投影；个别失效条目（如外置盘暂未挂载导致路径不存在，或手写非法项）从本次投影中跳过并记录结构化告警日志，**不修改 `settings.jsonc` 原文**（保守 fail-closed：跳过项不授权，也不因单条暂时失效而阻塞启动或令引擎后续每次工具调用都报 `SANDBOX_INVALID_ROOT`）。若整份 `settings.jsonc` JSONC 语法损坏或 `execWritableRoots` 字段类型不是字符串数组，则记录告警且不覆写 Home 补丁。

### 投影写入

投影目标是 `$WOPAL_HOME/dsh/home/cordis.patch.yml` 中 `sandbox-policy` 行的 `config.additionalWritableRoots` 字段。

- **YAML AST 编辑与 `!!js` 保留合同**：使用 `yaml` 库的 `parseDocument` 编辑文档，并配置与官方 `@deepseek-ai/dsh-config-editor` 一致的编辑期自定义标签（`tag:yaml.org,2002:js` 按原样字符串透传，**不使用**仅用于加载反序列化的 `DSH_PATCH_ENTRY_LIST_SCHEMA` 默认序列化，避免 `{ __jsExpr }` 被错误序列化为 `!!js "[object Object]"`）；新增 `!!js` 字段时构造显式携带 `tag:yaml.org,2002:js` 标签的标量节点。
- **非受管内容保留合同**：仅替换目标 `sandbox-policy` 行的 `config.additionalWritableRoots` 节点。文件头注释、其它补丁行，以及该行已有的 `mode`、`workspaceRoot`、`disabled` 等所有非受管字段与每个 `!!js` 表达式的原文语义均完整保留（允许 YAML 序列化对无关空白做规范化，不承诺逐字节空白一致；被替换数组内部的旧注释不保留）。
- **写前双验与原子落盘**：序列化后、落盘前，用与引擎一致的官方 entry-list 方言重新解析结果并同时校验：① 零解析错误；② 目标 `additionalWritableRoots` 与预期物理路径列表严格一致；③ 所有非受管行、非受管字段及每个 `!!js` 节点的 `__jsExpr` 原文与修改前完全一致。校验不通过则拒绝写盘并报 `PROJECTION_FAILED`。写盘通过同目录临时文件 + `fsync` + `rename` 原子替换，并在进程内经串行队列序列化；队列任务执行时**在队内重新读取当前最新的 `settings.jsonc`** 计算目标投影（不消费触发瞬间缓存的旧值），确保同一进程内面板保存与监听事件交错时最终始终收敛到最新的 canonical `settings.jsonc`，不会以旧值覆盖新值。
- **行定位与空列表规则**：
  - 定位顶层序列中非 `insert` 且 `id === "sandbox-policy"` 的行；存在多行同 id 时修改最后一行（后行覆盖前行）。
  - **该行已存在且已有 `config` 映射**：仅更新 `config.additionalWritableRoots`，不改动该行既有的 `mode`、`workspaceRoot`、`disabled` 或其它字段。
  - **该行不存在**：列表非空时将空流式数组模板（`[]`）转为块序列后追加一行，显式写入官方默认 `mode: !!js process.env.DSH_PERMISSION_MODE ?? 'workspace-write'`、`workspaceRoot: !!js process.cwd()` 与 `additionalWritableRoots`（补丁行整块替换 `config` 且官方 `mode` schema 默认为 `read-only`，漏写会将沙箱打回只读）；列表为空时不追加行，文件不动。
  - **该行存在但缺少 `config`（例如仅含 `disabled: true`）**：列表非空时为其补齐上述默认 `config` 字段并保留原有属性（不取消 `disabled`）；列表为空时不改动。
  - **列表为空且该行已有 `config`**：将 `additionalWritableRoots` 写成 `[]`。
- **托管前提（明确边界）**：`sandbox-policy` 的配置由 Home 补丁层统一托管。本功能**不扫描也不兼容** profile 补丁层（`web` / `ellamaka-tools`）中手工覆写的 `sandbox-policy`，**不擅自解除** `disabled: true`，也**不兼容**已弃用的替换型插件 `@wopal/dsh-sandbox-roots`（启用本功能前应移除旧插件）。
- **文件异常边界**：
  - 文件不存在或纯空白（沿用准备阶段既有空白自愈语义）：按官方空数组模板初始化后写入。
  - 文件存在且非空白、但 YAML 解析失败或非顶层数组：保存、监听同步与启动准备阶段**一律拒绝覆盖并报错**，不擅自修复或清空，避免破坏其它手写补丁。
- **幂等防回环**：若当前 Home 补丁解析出的 `additionalWritableRoots` 与目标物理路径列表完全一致，则跳过写盘，避免无谓触发 HMR 以及面板保存后被 `settings.jsonc` 监听二次写盘。

### 生效语义与权限边界

- **异步热重载口径**：`PATCH /config-v2` 同步完成「校验 → 原子写 `settings.jsonc` → 原子写 Home 补丁」后返回 `{ changed, apply: "hot" }`。`apply: "hot"` 表示该设置走热重载通道、无需重启，**不承诺返回瞬间各引擎已完成重载**。手工编辑 `settings.jsonc` 同理，由单字段监听器检测到变更并写完 Home 补丁后进入同一热重载通道。
- **生效时刻**：运行中的 `web` 与 `ellamaka-tools` 两个 profile 经各自既有的 Home 补丁 HMR 监听（含写入稳定窗口）异步执行 `reconcileProfile` 替换 `sandboxPolicy` 实例。每个活跃 profile 在其 HMR 完成重载后，已打开会话的**下一次**工具调用即生效（`sandboxPolicy.resolve()` 每次执行读取当前服务实例的全局根列表，仅 `mode` 按会话折叠）。保存返回到 HMR 完成之间的窗口内、以及已在执行中的单条命令，沿用旧快照。
- **重载异常、需重启结果与未启用 profile**：沿用既有异步 profile HMR 事务并按实际运行结果记录日志（遵循 `packages/ellamaka-cordis/AGENTS.md`，不假定所有异常后旧配置必然保持活跃）：
  - **`reconcileProfile` 抛异常且快照回滚成功**：容器恢复上一份有效配置并记录结构化告警日志（删掉目录的权限在下次重载成功或重启前不会撤销）。
  - **`reconcileProfile` 抛异常且快照回滚也失败**：抛出 `AggregateError` 并记录错误日志，不假定上一份有效配置仍处于活跃状态，容器视为降级/需重启，由重启后的准备阶段重新收敛。
  - **官方 Web HMR 非异常返回 `restartReason` 或非空 `pending`**：因官方流程先执行 `recomposeProfile` 再根据模块比较结果报告需重启，不会进入异常回滚，此时新配置可能已在当前容器生效并由监听记录需重启告警日志（在 adapter HMR 路径下返回 `restartReason`/`pending` 则按既有逻辑主动抛错进入上述异常回滚路径）。
  - 不建设跨进程 HMR 阻塞回传；面板反馈固定提示“已保存，正在应用（无需重启）”，不得承诺瞬时生效。某 profile 未启用（如 `wopal.dsh.web.enabled=false` 或 `ELLAMAKA_DSH_TOOLS=0`）时，保存与投影落盘正常完成不报错，未启用 profile 下次启动时读取最新投影。
- **权限叠加与平台边界**：
  - 仅 `workspace-write` 模式消费 `additionalWritableRoots`；`read-only` 下全部不可写，`danger-full-access` 下不构成写入限制（继承的 DSH 行为）。
  - 有效写入范围 = 工作区根 ∪ 平台临时目录 ∪ 全局 `additionalWritableRoots` ∪ 会话独立注册目录（`registerWritableRoot`）。从本设置删除某目录仅撤销本设置贡献的全局额外授权；若该目录仍落入工作区、平台临时目录、另一条已授权父目录或会话独立授权中，它依然可写。
  - DSH 按真实物理路径做包含判定：授权物理父目录覆盖其下普通子目录，但**不覆盖**指向父目录之外的符号链接子目录，这类外部软链子目录必须单独列入（投影写入其物理目标）。
  - macOS（Seatbelt）与 Linux（bwrap/Landlock）的文件工具与进程沙箱均消费额外根；Windows 仅文件工具消费额外根，进程沙箱忽略额外根（DSH 上游语义）。

### 启动收敛与失败行为

`prepareDshProfiles` 在挂载 profile 之前按 `settings.jsonc` 执行一次投影对齐。结合保存端与监听端，不同失败场景的确定结果如下：

| 场景 | 确定行为 |
|---|---|
| `settings.jsonc` 写入失败（JSONC 损坏、锁超时、I/O 失败） | 中止流程，不碰 Home 补丁；两者均保持原状，接口报错。 |
| `settings.jsonc` 写入成功，Home 补丁发布失败（补丁损坏、双验失败、I/O 失败） | 保留已提交的 `settings.jsonc`（不做两阶段回滚），运行中引擎沿用旧补丁权限；接口返回 `PROJECTION_FAILED` 并明示 `settingsSaved: true`。修复原因后再次保存或重启即可收敛。 |
| Home 补丁合法但投影过期、缺字段、缺失或纯空白 | 启动准备阶段自动按 `settings.jsonc` 重建投影（缺失/纯空白先按官方空模板初始化）。 |
| Home 补丁为非空白的语法损坏 YAML | 保存、监听与启动准备均拒绝覆盖并报错，由用户修复文件。 |
| `settings.jsonc` 整体 JSONC 损坏或字段类型非法 | 面板保存拒绝；监听与启动准备记录告警，不覆写 Home 补丁。 |
| 启动或监听时 `settings.jsonc` 个别目录不存在/失效 | 跳过失效条、仅投影有效目录并记录告警，不删 `settings.jsonc` 原文，不阻塞启动。 |

所有新增的可修改 `$WOPAL_HOME/dsh/home` 内容的生产源码（投影写入模块、保存调用路径、启动准备重建与监听同步入口）均按 `packages/ellamaka-cordis/AGENTS.md` 登记进 `DSH_HOME_GENERATION_INPUTS`。

### API 契约

沿用 `/config-v2` 的窄写面，新增这一个受管键与最小只读状态，不建通用 Config Plane；所有公开 schema 变更走 `HttpApiGroup` + OpenAPI + SDK 正式生成流程：

- **读（`GET /config-v2`）**：
  - `effective.wopal.execution.execWritableRoots`: `string[]`，返回 `settings.jsonc` 的原始拼写列表（缺省 `[]`）。
  - `effective.wopal.execution.execWritableRootsStatus`: 与上表按索引一一对应的实时探测状态数组，每项为 `{ raw: string, resolvedPath?: string, isSymlink: boolean, exists: boolean }`，供设置面板展示软链真实目标与失效目录标记；每次请求 `GET /config-v2` 时由服务端实时探测。
- **写（`PATCH /config-v2`）**：
  - 请求：`{ target: "global", updates: [{ key: "wopal.execution.execWritableRoots", value: string[] }] }`，`value` 为用户提交的原始字符串数组（服务端独占规范化与去重，客户端不预展开）。
  - 成功响应：`{ changed: boolean, apply: "hot" | "restart-required" }`。本键成功时返回 `"hot"`；既有 `wopal.dsh.web.enabled` 仍返回 `"restart-required"`，行为不变。
  - 失败响应：不再复用空的 `BadRequest({})`，返回结构化错误 schema：
    - 校验失败：`{ code: "INVALID_EXEC_WRITABLE_ROOT", errors: [{ index, path, reason }] }`，`reason` 取固定枚举（`not-absolute` / `not-found` / `not-directory` / `not-writable` / `nul`）。
    - 投影失败：`{ code: "PROJECTION_FAILED", stage, message, settingsSaved: boolean }`，明确报告失败阶段及 `settings.jsonc` 是否已持久化。

### 设置面板

位置：Workbench 设置弹窗（`DialogSettings`）的服务器分组下新增"执行"标签页，内容为可写目录列表 + 单行输入框。

- 列表每项显示 `execWritableRoots` 中的原始拼写（用户写的是 `~/...` 就显示 `~/...`，不擅自替换）；依据 `execWritableRootsStatus` 对软链条目附显解析后的物理路径，对 `exists: false` 条目标示"当前不存在"且**不自动删除**。
- 添加用手填输入框，**不做目录浏览器**：现有 `file.list` 被 `containsPath` 限制在项目目录内，列不出系统缓存目录。
- 校验拒绝时在对应条目就地标红原因，整表不提交；保存成功后提示"已保存，正在应用（无需重启）"并刷新读面状态，不承诺瞬时生效；返回 `PROJECTION_FAILED` 时明确提示设置已保存但投影未完成及失败原因。

## Design Decisions

- **settings 是唯一真相，Home 补丁是派生物**：Home 补丁承载 `!!js`、被引擎直接消费，不适合作为用户意图源；`settings.jsonc` 适合阅读、备份与跨机器复用，投影随时可由 settings 重算。
- **YAML AST 编辑透传 `!!js` + 写前双验**：沿用官方 `dsh-config-editor` 的 `yaml` `parseDocument` 自定义标签透传方案，既避免读取 schema 默认序列化破坏 `!!js`，也避免易碎的手写文本拼接；写前用官方方言重解析并深比对非受管字段与 `__jsExpr` 原文，确保零静默破坏。
- **单字段监听实现手工编辑热加载**：在既有 DSH 宿主生命周期上增加对 `settings.jsonc` 的轻量文件监听，仅提取比对 `wopal.execution.execWritableRoots`；其它全局配置变动不触发投影与 DSH 重载，既满足手工编辑免重启生效，又守住触发定域原则。
- **去重按物理路径**：同一目录常存在软链路径与真实路径两种写法，按物理路径去重既避免重复授权，也让用户输入自然通过。
- **明确不做的兼容与复杂度（未上线阶段的刻意裁剪）**：
  - **不做历史补丁迁移与低层 profile 补丁冲突扫描**：项目尚未上线、无存量用户，本机既有历史补丁手工清理；`sandbox-policy` 明确由 Home 层统一托管，不扫描也不兼容 profile 层手工覆写 `sandbox-policy`，不兼容已弃用的 `@wopal/dsh-sandbox-roots`（使用前直接移除旧插件）。
  - **不做两阶段提交与跨进程 HMR 阻塞回传**：单用户全局配置，沿用 `updateSettingsEntry` 文件锁与原子写；保存接口完成落盘即返回，异步 HMR 的异常回滚、回滚失败降级与非异常需重启结果均沿用既有 profile HMR 事务语义并按实际运行结果记录日志（不假定所有失败后旧配置必然保持活跃），界面诚实反馈状态。
  - **不引入 bot 的保护路径校验**：`execWritableRoots` 是共享字段，Wopal Bot 启动时会拒绝与自身 settings/状态目录重叠的条目。本提案按用户决策不加这层限制——若用户主动配入 bot 保护目录或其父目录，由 bot 启动时自行报错，属于已接受后果。

## Acceptance criteria

1. **唯一真相可写与读面状态**：在"执行"标签页增删并保存后，`settings.jsonc` 的 `wopal.execution.execWritableRoots` 更新为规范化结果，注释与无关字段保留；`GET /config-v2` 返回原始拼写及逐条准确的 `execWritableRootsStatus`（含软链 `resolvedPath` 与失效目录 `exists: false`，且不自动删除失效条）。
2. **投影正确且保住 `!!js` 与非受管内容**：覆盖空数组模板 `[]`、已有 flow/block 列表、已有自定义 `mode`/`workspaceRoot`、含复杂引号 `!!js` 表达式、含文件头注释与其它补丁行、以及 `disabled: true` 行。保存后用官方 entry-list 方言重新解析零错误，`additionalWritableRoots` 严格等于目标物理路径集合，所有非受管行、非受管字段及每个 `__jsExpr` 原文与修改前一致，文件头注释保留，`disabled` 未被擅自更改。
3. **面板保存免重启生效（含异步窗口、异常/需重启结果与平台边界）**：在 `workspace-write` 模式下，选取独立于工作区、平台临时目录、其它额外根与会话独立授权之外的测试目录。面板保存后**不重启、不新开会话**：① 人为延迟 HMR 时，界面仅提示"已保存，正在应用（无需重启）"，不宣称权限已更新；待 HMR 完成后，已打开会话在 web 与 ellamaka-tools 两个 profile 中的真实文件写工具（全部支持平台）与真实 Shell 工具（macOS/Linux；Windows 进程沙箱按正文平台边界忽略额外根）均可写入该目录；② 删除该目录并待 HMR 完成后，两个 profile 的对应真实文件写工具（全部支持平台）与 Shell 工具（macOS/Linux）均拒绝写入该目录；③ 分别覆盖三类 HMR 非正常结果：（a）重载抛异常且回滚成功时容器保持上一有效权限并记录告警；（b）快照回滚也失败时抛出 `AggregateError` 记录错误日志且不假定旧权限仍活跃；（c）配置已重新应用后官方 Web HMR 返回非异常 `restartReason` / `pending` 时按实际有效权限观察并记录需重启告警，不谎报已回滚；④ 某 profile 未启用时，保存照常落盘不报错。
4. **手工编辑 `settings.jsonc` 热生效与监听生命周期**：① 运行中的引擎不经 Workbench，直接编辑保存 `settings.jsonc` 的 `wopal.execution.execWritableRoots`，触发单字段监听重建 Home 补丁并经 HMR 使实际引擎权限变化（在 `workspace-write` 模式下用独立目录验证真实文件写工具及 macOS/Linux Shell 工具的增删）；仅修改 `settings.jsonc` 其它无关字段时，不重写 Home 补丁也不触发 DSH 重载；② 启动准备完成到监听注册就绪之间的空窗内修改 `settings.jsonc`，监听就绪后的幂等对齐补齐最新投影、不漏改；③ 面板保存新值与监听事件交错入队时，最终投影收敛到最新的 `settings.jsonc`、不被旧事件覆盖；④ 关闭监听并 drain 完成后再修改 `settings.jsonc`，不再产生任何 Home 补丁写入。
5. **校验、物理去重与软链子目录语义**：相对路径、不存在、非目录、含 NUL、不可写分别被保存接口整表拒绝且不写任何文件；同一物理目录的软链路径与真实路径被合并为一条，settings 保留先出现拼写、投影写入物理目标路径且引擎不报 `SANDBOX_INVALID_ROOT`；验证外部软链子目录场景——在 `workspace-write` 模式下仅授权物理父目录时，真实文件写工具（全部支持平台）与 Shell 工具（macOS/Linux）写入其下指向父目录之外的软链目标均被拒，将该软链目录加入设置并待 HMR 完成后可写。
6. **非 `workspace-write` 模式与空列表回退**：当 Home 补丁或 `DSH_PERMISSION_MODE` 设为 `read-only` / `danger-full-access` 时，保存不改变 `mode`（`read-only` 全拒、`danger-full-access` 不受限）；清空并保存后已有行投影为 `[]`，在 `workspace-write` 模式下独立目录恢复不可写（文件写工具跨平台、Shell 工具适用于 macOS/Linux），原本无该行时 Home 补丁不被改动。
7. **启动收敛与后台容错**：① Home 补丁合法但投影过期、缺字段、缺失或纯空白时，启动准备阶段按 `settings.jsonc` 重建正确投影；② 启动或监听同步遇到 `settings.jsonc` 个别目录暂时不存在时，跳过失效条、仅投影有效目录并记录告警，不删 `settings.jsonc` 原文且不阻塞启动；③ `settings.jsonc` 整体 JSONC 语法损坏或字段类型非法时，记录告警且不覆写 Home 补丁。
8. **部分失败与语法损坏补丁边界**：① `settings.jsonc` 写入失败时中止，不写 Home 补丁；② 注入 Home 补丁非空白语法损坏或写盘失败时，保留已提交的 `settings.jsonc`，不擅自覆盖损坏补丁，接口返回带 `settingsSaved: true` 的 `PROJECTION_FAILED` 且不谎报成功；修复后再次保存或重启即可收敛。
9. **API 契约与 SDK 一致性**：经真实 HTTP 与正式生成后的 SDK 验证：`GET /config-v2` 返回 `execWritableRoots` 与 `execWritableRootsStatus`；合法提交返回 `apply: "hot"`；逐条拒绝返回带 `index`/`path`/`reason` 的 `INVALID_EXEC_WRITABLE_ROOT`；投影失败返回 `PROJECTION_FAILED`；非法 `target` 与未知 key 被拒绝；既有 `wopal.dsh.web.enabled` 仍返回 `restart-required`。
10. **Home generation 登记门禁**：所有新增的可写入 `$WOPAL_HOME/dsh/home` 的生产源码均登记进 `DSH_HOME_GENERATION_INPUTS`，并通过仓库既有 generation 检查。

## References

- DeepSeek Harness 官方 `@deepseek-ai/dsh-sandbox-policy`（0.2.2-rc.3）：`additionalWritableRoots` 的声明、整块 config 替换语义、`mode` 的 schema 默认值（`read-only`），以及 `resolve()` 不按会话缓存全局根列表的行为。
- DeepSeek Harness 官方 `@deepseek-ai/dsh-sandbox`（0.2.2-rc.3）：`workspaceWritableRoots`/`writableRoots` 的物理路径校验（存在性、目录、拒绝软链）与"仅 `workspace-write` 消费额外根"的语义。
- DeepSeek Harness 官方 `@deepseek-ai/dsh-config-editor`（0.2.2-rc.3）与 `yaml` 库（项目现有依赖）：`parseDocument` 编辑期透传 `tag:yaml.org,2002:js` 原始字符串以完整保留 `!!js` 表达式，并配合官方 `entryListSchema` 做写前双验。
