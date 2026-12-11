# Ellamaka — Unimplemented Design Backlog (`TODO`)

> **Status**: Backlog  
> **Updated**: 2026-12-10  
> **Scope**: 设计文档对齐期间剥离的“超前于当前代码、尚未实施”特性清单；供后续按需挑选并转化为正式 Proposal。  
> **Note**: 已确认的代码缺陷（Bug / 配置偏差 / 契约不一致）不列入本清单，统一登记在 Ellamaka 伞形 Bug Issue 中。

## 1. 品牌与配置环境变量统一（`DESIGN.md` / `DESIGN-config-engine.md`）

- [ ] **运行时配置注入环境变量去 `OPENCODE_` 化**：把当前仍在使用的 `OPENCODE_CONFIG_CONTENT`、`OPENCODE_CONFIG_DIR`、`OPENCODE_DISABLE_EMBEDDED_WEB_UI` 等环境变量逐步收敛为 `ELLAMAKA_*`（保留过渡期兼容与文档同步）。
- [ ] **mDNS 与内部存储标识统一**：将 `server/mdns.ts` 的默认广播域从 `opencode.local` 迁移为 `ellamaka.local`，并规划 `Persist` 全局存储文件（`opencode.global.dat` → `ellamaka.global.dat`）、`http://opencode.internal` 与兼容常量（`opencode-clipboard.png`、`ProviderID.opencode`）的渐进下线。
- [ ] **Home 共享能力装配清单（`base.yml`）**：目前 `fileHomeSeed` 仅确保 `$WOPAL_HOME/{agents,skills,rules,commands}` 空目录并写入初始 `settings.jsonc`；尚未实现面向多 Space 共享能力的 `base.yml` 装配规范。

## 2. Workbench Chat 与交互增强（`DESIGN-workbench.md`）

- [ ] **`ShellActivityBlock` 进程与目录摘要**：补齐运行态/完成态的 PID 与工作目录（`cwd`）元信息展示，以及大输出折叠/性能细化。
- [ ] **`FileChangeBlock` 行级跳转至 Inspector**：支持点击 diff 变更行或文件名直接联动右侧 Inspector 打开目标文件并定位到对应行号。
- [ ] **`SubagentActivityBlock` 子会话内嵌时间线与详情入口**：当前仅展开子会话 `sessionId` 标签并触发 `onSyncChild`；补充内嵌只读子任务时间线预览及 `Open Detail` 跳转到对应子会话面板的能力。
- [ ] **`StatusBar` 默认引导提示与淡出动效**：当前 `showDefaultHint` 在 `status-bar-diagnostics.tsx` 固定为 `false`；后续按需实现“首次空状态提示 + 定时/操作后淡出”行为。
- [ ] **Workbench DSH Tab 重连保留与 `PtyManager` 三态探测**：完善网络抖动使 `runtime.dshWeb` 暂为 `undefined` 时对 DSH 选择态的精确策略区分，并将 `ptyManager.ensure()` 从“失败即重建”细化为三态判定（`alive` / `not-found` / transient error）。

## 3. DSH 运行时重载与 Desktop 生命周期（`DESIGN-dsh-base.md` / `DESIGN-desktop.md`）

- [ ] **Unified `ReloadController` 与 Desktop Web 容器子进程隔离**：当前 `reload` 由 `runtime-reload.ts` 直接处理，CLI 使用 `dsh-mount` 子进程而 Desktop sidecar 在进程内挂载 Web 容器。后续引入统一 `ReloadController` 状态协调，并在 Desktop 侧评估子进程/冷切换隔离。
- [ ] **真实桌面与发布态端到端验收自动化**：补齐多窗口托盘/菜单交互、Finder 冷启动环境恢复、macOS Keychain 凭据链路以及 R2 live updater 全流程验收脚本或指南。
- [ ] **受管理 Node 与未引用 DSH 闭包自动清理**：`mayDeleteManagedNode` 目前仅有单测，无生产调用点，`ellamaka uninstall` 亦不触碰 `$WOPAL_HOME/dsh`；后续按引用计数实现安全的 `dsh/runtime/node` 与 `dsh/closures` 清理（仍保留 `$WOPAL_HOME/dsh/home`）。

## 4. 分发、身份与代码签名（`DESIGN-distribution.md`）

- [ ] **彻底剥离 Release Manifest Schema v2 中的 `upstream` 历史残留**：当前 `manifest.ts` 与 `identity.ts` 仍强校验并输出 `upstream`（`sources.opencode`）；待下游 `wopal-cli` 与历史兼容清理完成后移除该字段。
- [ ] **正式商业代码签名与公证接入**：当前 Desktop 为 ad-hoc 签名基线；后续接入 Apple Developer ID + `notarytool` 公证、Windows OV/EV 签名（`CSC_LINK` / `CSC_KEY_PASSWORD`）及 Linux GPG 签名流水线。

## 5. 工具边界与质量门禁长期演进（`DESIGN-ellamaka-tools.md` / `DESIGN-quality-gates.md`）

- [ ] **Space 级持久化沙箱提权策略**：目前 `sandbox_escalation: "always"` 仅绑定当前会话内存 `escalated` 表，跨会话不保留；如后续需要按 Space / 项目持久化，再单独建提案设计审计与回收边界。
- [ ] **继承代码包静态检查收编**：在 `.oxlintrc.json` 与 `.prettierignore` 排除的 `packages/opencode`、`packages/ui` 中，评估把更多自研子目录纳入只减不增基线门禁。
