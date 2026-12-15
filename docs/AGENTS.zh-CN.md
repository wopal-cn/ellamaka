---
name: Ellamaka Documentation AGENT RULES
description: 进入 docs/ 目录读取或编辑文档时自动注入的文档治理护栏规则
maintenance: 仅在文档规范、文档门禁命令或项目本地文档约定发生变化时维护；禁止照搬 dev-doc-master 模板或长篇指南。维护本文件须遵循 space-master 的 agent-rules 维护规范。
---

# Documentation Agent Rules

本文件补充 `../AGENTS.md`，在任意 Agent 进入 `docs/` 目录工作时作为不可绕过的文档规则自动注入。

## Authority and Skill Routing

- 创建、更新、模块拆分或审查 `DESIGN*.md`、`PRD*.md` 前必须加载 **`dev-doc-master`**。
- 创建、批准、迁移或归档 `proposals/{proposed,implemented,rejected,archived}/{class}/` 下的提案前必须加载 **`dev-proposal`**。
- 即使运行环境或子代理在未加载上述技能的情况下进入 `docs/`，以下所有规则依然无条件生效。

## Non-Negotiable Documentation Rules

- **现态真相与生效业务规则**：`DESIGN.md` 与 `DESIGN-<module>.md` 只描述已交付并经代码/测试验证的现态行为。未实施的方案归属 `proposals/proposed/<class>/yyyy-mm-dd-<slug>.md`（延期功能清单可归属 `docs/TODO.md`）。将生效业务规则、不变量、已知限制与完整失败结果直接收敛到 `## Business Rules and Failure Boundaries`（禁止另建独立的 `BUSINESS_RULES.md`）。
- **防冲突布局**：保持主文档 `DESIGN.md` 精简，维护 `## Module Architecture` 表格（含 `Source Carrier` 路径前缀与子设计链接），**禁止在头部罗列 `Sub-DESIGNs` 或 `Sibling DESIGNs`**。每份 `DESIGN-*.md` 必须声明 `Parent: ./DESIGN.md` 并从主文档 `## References` 之外的正文链接（零孤儿子设计）。并行工作时只修改已授权模块的子设计，跨模块漂移上报协调者。
- **全景覆盖与可读性**：子设计使用固定入口/出口锚点与领域 `##` 章节，覆盖触发者/事件、组件顺序、`must`/`may`/`must not` 约束、状态副作用以及完整失败/回滚与恢复路径。所有 `DESIGN*.md` 标题使用英文、正文简明精准；禁止照搬文件树、完整 CLI/API 枚举表、AI 推理过程或 `WIP`/`deprecated` 占位词。
- **事实核对诚实**：命令、默认值、路径与错误码必须对照实时代码或实际运行结果核实；无法验证的声明必须显式标注为未验证并给出验证条件。

## Verification Gate

在汇报任何文档任务完成前执行并要求输出 `RESULT: PASS`：

- 文档集一致性：`python3 ../../../.wopal/skills/dev-doc-master/scripts/verify-docset.py . --main DESIGN.md --strict`（在 `docs/` 下执行）
- 代码与文档同步（伴随代码改动时）：`python3 ../../.wopal/skills/dev-doc-master/scripts/verify-docset.py docs --main DESIGN.md --strict --check-sync --base origin/main`（在仓库根执行）

## Project-Specific Documentation Conventions

- 主/子设计间始终使用相对链接，编辑后核对文件路径与章节锚点。
- 保留历史研究与已结案提案（`docs/research/`、`docs/proposals/{implemented,rejected,archived}/`）；一次性审计证据放隔离临时目录，不提交进正式文档。
- `docs/dsh-migrations/dsh-<from>-to-<to>.md` 下的用户向 DSH 升级迁移指南必须严格按 `docs/references/dsh-upgrade-sop.md` 与 `docs/references/dsh-migration-guide-template.md` 编写（大白话用户可读、禁止写入内部实现或调试细节、禁止硬编码产品发行版本号）。

## User-Supplied Rules

（无）
