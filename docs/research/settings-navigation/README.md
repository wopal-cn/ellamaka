# DSH Settings Navigation Feasibility

2026-12-14；Ellamaka HEAD `c4a52beb24`；实际安装 DSH `0.2.2-rc.3`，Bun `1.4.4`，Playwright `1.59.1`，macOS arm64。使用真实 `mountDshWeb`、产品的 profile 准备 fixture、浏览器原生认证流程及独立临时 Home，通过 Playwright Chromium 操作实际 DSH 页面。外层是最小测试宿主，不是正式 Workbench；未启动用户服务、未修改产品源码或用户配置。

## Results

| Probe | Result | Evidence |
| --- | --- | --- |
| Public slot | PASS | 真实 DSH 插件包注册 `settings.section`，原生账户菜单 Settings 打开设置，引导正常完成，插件页面的原生 `close` 回调关闭设置，postMessage 进入外层测试设置；返回原 frame |
| Cross-origin direct open | Exploratory PASS after onboarding | 不同 HTTP origin；实际原生 Models 导航、外层指定 Models、原生 close、原 document marker 保留，双方拒绝非目标 frame 消息；保留原生账户菜单 |
| Direct open during onboarding | FAIL | 探索性直接打开原生设置使设置 overlay 挡住首次使用引导 Continue，Playwright 点击超时；不能绕过原生弹窗生命周期 |
| Packaged Desktop / actual Workbench | Not verified | HTTP 双 origin 不是 Electron `oc://renderer` 代理拓扑；未集成实际 Workbench 状态、认证刷新与 Server 切换 |

实际通过输出（cross-origin）：

```text
PASS native settings modal opens
PASS original native Models navigation
PASS real plugin section -> parent settings; native close
PASS wrong source cannot open native settings
PASS cross-origin parent -> real native Models section via pinned store probe
PASS original iframe and document retained across round trip
PASS wrong source cannot open parent settings
PASS native Account menu and onboarding preserved before bridge
```

## Boundary

`settings.section` 是原生公开扩展点；`SettingsSectionOwnerProps.close` 为原生窗口提供的关闭回调。当前 `settings.launcher` 是 single slot，已由账户插件注册，不能无损替换；其 `openSettings(sectionId)` 回调只由原生 shell 注入 launcher occupant。公开 Shortcuts 服务没有任意命令 invoke。跨 origin 探索性脚本通过 `slots.entriesOfSlot('sidebar.settings')[0].store.create()` 取得锁定版本恰好复用的 shell instance 并调用 `openSection`；StoreHandle.create 文档明确限定 framework machinery/tests，不能作为产品跨插件接口。它仅证明指定页动作与通信在当前版本可运行，不证明正式接口可维护。

可依赖的技术方向是保留真实 native launcher、settings.section 与已有 iframe；在 DSH 原生设置中提供产品设置入口，从 Workbench 进入保活 DSH 表面后由原生入口打开设置。若需要外层一键打开指定原生页，必须先验证原生 owner 提供的稳定导航接口及 onboarding/modal arbitration；不采用探索性 store 访问、合成按键或 DOM 点击作为正式机制。实际 Workbench Browser/Desktop 的导航、错误隔离、禁用态和焦点恢复须分别验证。

## Follow-up: direct opening through the settings owner (2026-12-14)

The earlier two-step fallback is not the desired UX. Rechecked the installed DSH 0.2.2-rc.3 owner source: `SettingsRoot` already receives its own `actions.open/openSection`, while the public single launcher slot is occupied by AccountMenu. The public notification slot is also single and account-specific; the public Shortcuts service exposes registration and presentation, not a generic command invocation. The native desktop command registry is not an embedding API for a Web iframe.

New isolated Chromium probe: [owner-navigation-probe.ts](owner-navigation-probe.ts). The test intercepts only the real settings-owner client bundle response and inserts a scoped listener inside the existing SettingsRoot component, with the real owner actions and onboarding state. This is a temporary browser-response modification, not a shipped API or a patch to installed packages. The parent and child use distinct HTTP origins; the bridge validates origin and source. The return route uses the original public `settings.section` and close callback. No private store discovery, synthetic input, replacement launcher, or user configuration modification.

Observed exit code 0:

- PASS external open is blocked during actual first-run onboarding; the existing Continue action remains usable.
- PASS the original sidebar account menu opens settings normally.
- PASS a direct external request opens the real DSH Settings dialog and preserves the same iframe document.
- PASS repeating the open request does not close or duplicate the window.
- PASS the original close callback and return navigation are preserved.
- PASS a forged sibling-frame message is rejected.

Confirmed target direction (see proposal): expose a narrow, owner-controlled, idempotent settings-open interface and connect it to the existing trusted DSH bridge. Prefer upstream support; if unavailable, a small explicitly version-pinned owner patch is a possible alternative, with upgrade checks. The production interface must distinguish ready/opened, blocked by onboarding or another modal, unavailable and stale frame/Server context; verify the actual open outcome, rather than equating request acceptance with success. The probe's listener and response interception are NOT the proposed production delivery mechanism. The actual Workbench Browser/Desktop embedding, identity/revision handling, complete modal lifecycle, failure recovery, and delivery/upgrade mechanism are still unverified. The one-click navigation direction was subsequently confirmed by the user; implementation and delivery approval remain separate.

To reproduce, use the isolated command below with `owner-navigation-probe.ts` instead of the public-slot script and a new temporary directory. The script requires the currently pinned owner bundle; the probe deliberately fails if its insertion marker or route no longer matches.

补充加载实验：将锁定版本的设置组件复制到隔离 profile，在该副本加入 owner 打开逻辑，使用实际 DSH 加载机制启动；未使用浏览器响应拦截。观察到首次引导阻断、原账号菜单打开、直接打开、重复调用及返回均通过。该次实验最后的来源拒绝检查因测试目标端口设置错误而中止，Desktop HTTP 代理也未实际经过；不把它计为完整通过。来源拒绝的可行性证据来自前述已完成的 owner-navigation-probe。此补充只验证组件可正常加载和执行，不证明产品 closure 分发或正式 Desktop 集成已经完成。

本次设计结论以提案为准：双向一键导航。前文两步回退是早期研究结论，不再作为正常路径；实际产品集成及打包验证属于实施验收。

## Reproduction

两份脚本保留实测内容，不能进入产品构建或日常测试门禁。依赖项目当前已安装 DSH/Playwright 及本机 Chromium，需为每次执行建立新目录。由空间根执行，浏览器安装目录通过环境变量指定；不得指向真实用户 Home。

```sh
repo="$PWD/projects/ellamaka"
p="$(mktemp -d "$PWD/.wopal-space/.tmp/settings-nav.XXXXXX")"
mkdir -p "$p/os-home" "$p/tmp" "$p/wopal" "$p/cache"
env HOME="$p/os-home" WOPAL_HOME="$p/wopal" \
  XDG_CONFIG_HOME="$p/os-home/config" XDG_CACHE_HOME="$p/cache" \
  XDG_DATA_HOME="$p/os-home/data" XDG_STATE_HOME="$p/os-home/state" \
  TMPDIR="$p/tmp" PROBE_REPO="$repo" PROBE_DIR="$p" \
  PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:?set installed browser path}" \
  bun "$repo/docs/research/settings-navigation/public-slot-probe.ts"
# To explore the version-specific private-store path, use a fresh p and
# direct-open-exploratory-probe.ts instead. Never use it in production.
```
