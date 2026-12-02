# OpenCode Console 免费模型兼容性分析与待确认方案

日期：2026-12-01
性质：调查与方案讨论稿，非正式 Proposal，未批准实施。

## 目标
保留 Ellamaka 自有引擎与 Workbench，确认能否在服务方授权范围内使用 OpenCode Console 免费模型；不自动切换 Go 或产生费用。

## 已核实
- 官方 GitHub v2.4.3 发布于 2026-11-29（4e517ca）；GitHub Latest 标记仍指向维护线 v1.19.6，不能把它误认为最新 V2。空间参考仓 HEAD 4423f42836（2026-11-01）落后，未刷新参考仓。
- v1.19.6 provider 仍采用匿名 public key、过滤非零输入成本模型；v2.4.3 provider 插件仍保留该行为，同时引入账号设备授权、token 刷新、工作区远程配置同步及连接状态管理。OAuth 并不意味着第三方 fork 获得免费权限。
- Ellamaka HEAD 35445cd392：packages/opencode/src/provider/provider.ts 保留匿名逻辑；session/llm/request.ts 已有项目、会话、请求、客户端和 UA 字段，llm.ts 将 prepared.headers 传递到两条执行路径。UA 使用 Ellamaka InstallationVersion（构建时注入产品版本，缺失时为 local），不是独立上游兼容版本。最新 v1 额外提供通用 session/parent session 标识；这不是已证实的免费调用故障根因。源码准备的 headers 不等于实际网络最终请求，仍需隔离传输测试。
- 官方 Harnesses 文档明确免费聊天模型只可从 OpenCode 使用，第三方即使有 Console API key 也会被拒绝。Go/付费模型支持外部 harness。开源代码许可证不等于免费推理服务授权。
- 上一轮历史实测 429 FreeUsageLimitError / 403 RegionError 未重新运行，不能仅凭此断言出口 IP 耗尽，也不能证明版本检查是唯一原因。官方 issue #59027 记录 v2 失败而 v1 成功；#49944 记录最低版本错误；官方客户端也可能受额度或服务端判断影响。

## 追加调查与实测（2026-12-01）

- 官方维护者于 2026-10-26 在 #59387 明确说明 V1（0.x/1.x）不再支持免费模型；V1 provider 仍含免费模型逻辑不代表服务端继续接受请求。
- #49144 中，OpenCode 成员 Tarquinen 于 2026-10-20 明确回复免费模型限定自有客户端，第三方应用及直接 API 请求被有意拒绝。#28807 的 PawWork fork 曾请求官方接入路径，未获批准或公开注册方式。Go 订阅支持第三方调用 Go 模型，不因此获得 Console 免费模型的第三方接入资格。
- 当前机器安装的官方 CLI 版本为 v2.4.3。创建隔离 HOME、XDG 目录及空 Git 仓库，清空继承环境，写入合成测试配置（禁止工具、分享和自动更新）及合成 AGENTS.md，仅运行一次 `opencode run -m opencode/deepseek-v4.1-flash-free 'Reply with exactly OK. No tools.'`。不读取真实凭据，不传入项目内容，不使用真实会话。
- 实测退出码 1，CLI 返回 `Free usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going, or switch models.`。未取得原始 HTTP 响应，不能把 CLI 文案直接定性为特定状态码；匿名官方 V2 仍失败，证明仅升级引擎不足以解决当前测试环境的问题。尚未验证已登录的 Go 用户身份下的官方客户端。
- 当前 Console 公开目录仍列有 DeepSeek V4.1 Flash Free、MiMo-V2.6-Flash Free、Beam Free、Nemotron 等，GLM 5.3 Flash 的免费变体未列在当前免费清单。Beam Free 另有明确地域限制。目录可见性与推理资格不同。

## 用户成功实测与最新上游源码复核（2026-12-01）

- 用户报告升级后的 `opencode2` TUI 正常使用免费模型。工具确认本机 `opencode2 --version` 为 v2.4.3。之前隔离匿名 CLI 请求清除了原环境和登录状态，且调用形态不同，不能否定此次成功；未读取用户会话内容或凭据，尚无成功请求的具体 provider/model ID、连接类型或 HTTP 证据。
- 参考仓 `labs/ref-repos/opencode` 已从 4423f42836 同步至官方 `origin/dev` 的 c0f4b80323（2026-12-01），并取得 v2.4.3 标签 4e517ca498。一次并发 fetch 出现远端引用已更新的锁冲突，复查 HEAD、origin/dev 与远端公告提交一致；未跟踪的用户目录原样保留。
- v2.4.3 `packages/core/src/plugin/provider/opencode.ts` 同时保留无连接时的免费模型启用逻辑及 Console 账号设备授权、工作区配置获取与模型目录更新机制。`config/plugin/provider.ts` 将集成文档的 Provider 与该集成绑定；`model-resolver.ts` 使用选中连接的凭据解析模型执行配置。`session/model-request.ts` 使用新版 App 标识。Ellamaka 已有 `packages/opencode/src/account/account.ts` 的设备授权及旧 `/api/config` 工作区读取能力，并非完全没有 OAuth；但与 V2 的 Integration/ModelResolver 契约不同。上游 8bf0903016 还将 Go 接入统一到 OpenCode 连接体系。不要把旧接口的存在等同于新协议兼容。
- v2.4.3 的源码树不含旧 `packages/console` 服务端实现；公开客户端源码不能给出生产环境实际判定免费资格的完整规则。官方 #59387 仍明确 V1 停止免费支持，并说明外部客户端不能直接使用免费池。用户实测证明其官方 V2 环境可用，不证明 fork 已获得服务资格。
- 下一验证：在用户成功的官方会话中通过官方 UI 查看确切 provider/model ID 和 Console 连接状态（只记录脱敏元数据，不复用 token）；与 Ellamaka 的同模型、同授权条件进行对照。在服务方许可的前提下，优先评估复用现有 Account/Provider 边界，补齐新版工作区配置和认证解析能力，而非整体替换引擎。不修改身份标识以伪装官方客户端。不把 Go 模型的成功误判为 Console 免费模型成功。

## 推荐方案（尚未批准）
1. 已完成官方 v2.4.3 匿名短会话基线；与此前 Ellamaka 实测均失败，但不是同时、同凭据的严格对照。若用户通过官方客户端登录后仍失败，将版本、模型及脱敏错误提供给 Console 支持，确认免费资格。无需读取或复制账号凭据。
2. 若官方成功但 Ellamaka 失败，在隔离测试环境检查实际请求的模型路由、真实版本/客户端标识、会话 ID 传递、模型目录和错误解析；使用模拟 HTTP 服务与合成数据，不碰真实 Home。向 OpenCode 确认 fork 是否可获免费服务授权及所需接入协议。仅在授权和真实差异得到确认后，按最小改动修复兼容性；不伪造官方版本、身份，不把免费请求代理成官方请求。
3. 用户明确要求 Ellamaka 自身使用 Console 免费模型，不接受换客户端或付费替代作为达成目标。现有官方规则下尚无受支持的原生接入方案；需取得服务方对 Ellamaka fork 的明确授权及接入契约，才有依据实施。不自动回退 Go、不自动消费付费额度。
4. 独立处理错误显示：明确区分 403 地域/资格、429 免费额度及真实 Retry-After、传输断连；保留输入和会话状态，不把模型调用被拒误报为 Workbench 网络故障。是否需改变现有重试策略须在验证因果关系后确认。

## 验收
- 同一模型的可用性结论可由真实官方客户端和 Ellamaka 的对照结果证明，标注测试条件。
- 若原生接入获授权且实施：短会话、流式响应、工具调用、会话连续性真实验证；不修改其他 provider 行为；资格/地区/额度限制准确显示；不读取真实凭据、不隐式收费。
- 无授权或仍无法成功则明确标注受服务限制，不以 mock 成功宣称真实免费可用。

## 资料
- https://github.com/anomalyco/opencode/releases/tag/v2.4.3
- https://github.com/anomalyco/opencode/blob/v2.4.3/packages/core/src/plugin/provider/opencode.ts
- https://github.com/anomalyco/opencode/blob/v1.19.6/packages/opencode/src/session/llm/request.ts
- https://github.com/anomalyco/opencode/blob/v1.19.6/packages/opencode/src/provider/provider.ts
- https://opencode.ai/docs/console/harnesses/
- https://github.com/anomalyco/opencode/issues/59027
- https://github.com/anomalyco/opencode/issues/49944
- https://github.com/anomalyco/opencode/issues/59387
- https://github.com/anomalyco/opencode/issues/49144
- https://github.com/anomalyco/opencode/issues/28807
- https://opencode.ai/docs/console/models/
- https://opencode.ai/docs/console/go/

未执行：已登录官方客户端严格对照、Ellamaka fork 专项授权确认、正式 Proposal、代码修改。

