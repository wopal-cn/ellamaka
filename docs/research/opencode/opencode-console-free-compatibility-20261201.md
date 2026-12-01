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

## 推荐方案（尚未批准）
1. 先做同机、同网络、相同免费模型、短新会话的官方 v2.4.3 与 Ellamaka 对照。用户自行通过官方客户端完成登录与测试；Agent 不读取真实凭据，不使用原会话内容，记录状态码、错误类型、版本、重试时间，不记录密钥或消息正文。匿名/授权状态保持可比。官方失败时优先找 Console 支持，不改客户端身份、不轮换出口绕过额度。
2. 若官方成功但 Ellamaka 失败，在隔离测试环境检查实际请求的模型路由、真实版本/客户端标识、会话 ID 传递、模型目录和错误解析；使用模拟 HTTP 服务与合成数据，不碰真实 Home。向 OpenCode 确认 fork 是否可获免费服务授权及所需接入协议。仅在授权和真实差异得到确认后，按最小改动修复兼容性；不伪造官方版本、身份，不把免费请求代理成官方请求。
3. 若服务方不允许 fork 直接使用免费池，则无法承诺在旧引擎中直接使用。保留 Ellamaka 引擎；用户可在 Workbench 的普通终端独立运行真实官方 OpenCode 客户端（不是转发推理 API），待官方确认 fork 支持后再考虑原生接入。不自动回退 Go、不自动消费付费额度。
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

未执行：真实官方客户端对照、服务方资格确认、正式 Proposal、代码修改。交接文件已按用户确认通过 trash 移除并验证原路径不存在。

