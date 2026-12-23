#!/usr/bin/env bash
set -euo pipefail

SCRIPT="$(basename "$0")"

# 参数解析在 source lib/release.sh 之前执行，而 lib 中的 die 定义在 source
# 后才生效——这里先提供一个同语义的最小实现（source 后会被 lib 同名函数覆盖），
# 避免解析错误路径崩溃成 "die: command not found" 的误导性报错。
die() {
  printf '错误: %b\n' "$*" >&2
  exit 1
}

# 设置引擎上下文后进入共享发布主流程
SUBCOMMAND="desktop"
PRODUCT="ellamaka-desktop"
LABEL="Desktop"
WORKFLOW="publish-ellamaka-desktop.yml"
PRERELEASE_KIND="beta"
ALLOWED_BUMPS="--patch --minor --major --beta"

# Desktop 单开关模型：--beta = beta 渠道 + beta bump；缺席即 stable 渠道。
AUTO_BUMP="stable"
CHANNEL="stable"
CONFIRM=false
DRY_RUN=false
NO_PUSH=false
NO_WATCH=false
NO_CLEANUP=""
ASSUME_YES=false
VERSION=""
REMOTE="origin"
# macOS 构建默认在 macOS 主机本地完成并暂存草稿（避免 GitHub macOS runner 排队超时）；
# 非 macOS 主机自动退回 GitHub 托管构建，也可显式传 --mac-local / --mac-ci。
if [ "$(uname -s)" = "Darwin" ]; then
  MAC_BUILD_MODE="local"
else
  MAC_BUILD_MODE="ci"
fi

usage() {
  cat <<EOF
$SCRIPT — 发布 Desktop 版本：版本推断 → bump → 提交 → tag → push（tag 触发 workflow）→ watch

发布模型（docs/DISTRIBUTION.md §3.2/§4.1）：cli 与 desktop 各自独立序列，
以已成功发布的 git tag 记录为版本推进唯一依据（无版本线/锚点）。本产品
package.json 发布时写目标版本，根 + 内部包统一镜像两产品较高 base；公开 SDK/Plugin npm 包保持独立版本。

用法:
  $SCRIPT [选项] [--] [version]

Bump 类型:
  --beta      beta 发布：同 base 已有 -beta.N 则 N+1（2.0.5-beta.1 →
              2.0.5-beta.2）；base 已转正则下一 patch 的 -beta.1（2.0.4 已发
              → 2.0.5-beta.1）
  --patch     stable 发布：无已发正式版时转正现行 beta 候选，否则已发正式版 +1
              （2.0.4 → 2.0.5）
  --minor     现行 base minor +1（2.0.5 → 2.1.0），开新线
  --major     现行 base major +1（2.0.5 → 3.0.0），开新线
  （默认 --patch）

选项:
  --confirm    执行发布（默认只打印计划；执行前交互终端还会 y/N 确认）
  --dry-run    显式预览（默认行为，兼容写法；与 --confirm 互斥）
  --no-push    bump 并提交 + 本地 tag，但不 push（留待人工检查）
  --no-watch   不 watch workflow 运行结果
  --no-cleanup（已废弃：清理由 publish workflow 的 cleanup job 负责）
  --mac-local  在本机打包并验收 macOS arm64+x64，暂存草稿后交 CI 构建 Win/Linux 并发布（macOS 主机默认）
  --mac-ci     所有平台（含 macOS）均交 GitHub 托管 runner 构建
  -y, --yes    跳过交互确认（--confirm 的非交互场景必须显式给出；工作区有
               未提交变更时也直接继续）
  -h, --help   显示本帮助

渠道规则：
  --beta 给出 → beta 渠道（发布到 ellamaka-desktop/beta/，版本必须为 X.Y.Z-beta.N）
  缺席     → stable 渠道（发布到 ellamaka-desktop/，版本必须为纯 X.Y.Z）
  渠道与版本号的匹配由版本推断自动保证，无需（也无法）手工指定 --channel。

分支渠道约束（branch-channel policy）：
  main 分支可发布全部版本；非 main 分支（poc-* 等）只允许 prerelease ——
  Desktop X.Y.Z-beta.N，且 prerelease base 必须高于已发布 stable 的最高版本。

re-release（幂等）：目标 tag 已在远端存在时——
  tag 有有效 R2 manifest → 拒绝（发布不可变），请用更高版本号；
  tag 无 manifest（failed attempt）→ 以该 tag 重新 dispatch workflow，不重复 bump。

示例:
  $SCRIPT --beta                    # 预览：2.0.4 已发 → 2.0.5-beta.1；已有 2.0.5-beta.1 → 2.0.5-beta.2
  $SCRIPT --beta --confirm          # 执行上述发布
  $SCRIPT --patch --confirm -y      # 自动化执行（跳过 y/N，工作区脏也继续）
  $SCRIPT --dry-run                 # 显式预览（同默认）
EOF
  exit 0
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    -h|--help) usage ;;
    --confirm) CONFIRM=true; shift ;;
    --dry-run) DRY_RUN=true; shift ;;
    --no-push) NO_PUSH=true; shift ;;
    --no-watch) NO_WATCH=true; shift ;;
    --no-cleanup) shift ;; # 已废弃，占位兼容
    --mac-local) MAC_BUILD_MODE="local"; shift ;;
    --mac-ci) MAC_BUILD_MODE="ci"; shift ;;
    -y|--yes) ASSUME_YES=true; shift ;;
    --beta) AUTO_BUMP="beta"; CHANNEL="beta"; shift ;;
    --patch) AUTO_BUMP="stable"; CHANNEL="stable"; shift ;;
    --minor) AUTO_BUMP="minor"; CHANNEL="stable"; shift ;;
    --major) AUTO_BUMP="major"; CHANNEL="stable"; shift ;;
    --rc) die "Desktop 没有 rc 渠道；候选请用 --beta" ;;
    --channel) die "release-desktop.sh 不接受 --channel：--beta 即 beta 渠道，缺席即 stable" ;;
    *)
      [ -z "$VERSION" ] || die "重复的版本参数: ${VERSION} 与 $1"
      VERSION="$1"
      shift
      ;;
  esac
done

$CONFIRM && $DRY_RUN && die "--confirm 与 --dry-run 互斥：去掉 --dry-run 即为执行模式"
# 语义映射：confirm 模型下 DRY_RUN=非 confirm（lib 的所有 $DRY_RUN 判定沿用）
$CONFIRM || DRY_RUN=true

# 显式版本参数的渠道自动推断（beta.N → beta，纯 X.Y.Z → stable）
if [ -n "$VERSION" ]; then
  if [[ "$VERSION" =~ -beta\.[0-9]+$ ]]; then
    CHANNEL="beta"
  fi
fi

SCRIPT_DIR="$(cd "$(dirname "$(realpath "$0")")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
source "$REPO_ROOT/scripts/lib/release.sh"
source "$REPO_ROOT/scripts/lib/desktop-mac-stage.sh"

# 显式版本走 stable 通道推断（version-line 只做 base 一致性校验）
if [ -n "$VERSION" ]; then
  AUTO_BUMP="stable"
fi

CHANNEL_LABEL="$CHANNEL"
run_release
