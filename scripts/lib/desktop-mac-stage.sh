#!/usr/bin/env bash
# scripts/lib/desktop-mac-stage.sh — 本机打包、验收并暂存 macOS Desktop 产物到临时草稿 Release。
#
# 由 scripts/release-desktop.sh 在 MAC_BUILD_MODE=local 时调用。暂存草稿标签固定为
# tmp-mac-<version>-assets，publish-ellamaka-desktop.yml 会自动识别该草稿、跳过
# macos-latest 托管构建、校验 sha256 与 release-identity 后并入正式发布，并在
# 发布全部成功后自动删除草稿。

stage_local_mac_desktop() {
  local repo_root="$1"
  local version="$2"
  local channel="$3"
  local tag="$4"
  local commit="$5"
  local desktop_dir="$repo_root/packages/ellamaka-desktop"
  local dist_dir="$desktop_dir/dist"
  local draft_tag="tmp-mac-${version}-assets"
  local prefix="ellamaka-desktop"
  [ "$channel" = "beta" ] && prefix="ellamaka-desktop-beta"

  [ "$(uname -s)" = "Darwin" ] || die "--mac-local 仅支持在 macOS 主机上运行；当前平台请使用 --mac-ci"
  command -v gh >/dev/null 2>&1 || die "未找到 gh CLI，无法上传 macOS 暂存草稿"
  gh auth status >/dev/null 2>&1 || die "gh CLI 未认证，无法上传 macOS 暂存草稿"

  local stage_tmp
  stage_tmp="$(mktemp -d)"
  # shellcheck disable=SC2064
  trap "rm -rf '$stage_tmp'; trap - RETURN" RETURN

  local ctx_path="$stage_tmp/release-context.json"
  local run_id="local-$(date -u +%Y%m%dT%H%M%SZ)"

  echo "→ [mac-local] 清理旧 macOS 打包产物..."
  rm -rf \
    "$dist_dir/ellamaka-desktop-mac-"* \
    "$dist_dir/ellamaka-desktop-beta-mac-"* \
    "$dist_dir/mac" \
    "$dist_dir/mac-arm64" \
    "$dist_dir/latest-mac.yml"

  echo "→ [mac-local] 生成 release-context.json (workflowRunId=$run_id)..."
  (
    cd "$repo_root"
    bun packages/ellamaka-release/src/cli/context.ts \
      --tag "$tag" \
      --git-commit "$commit" \
      --workflow-run-id "$run_id" \
      --output "$ctx_path"
  )

  echo "→ [mac-local] 构建 desktop (electron-vite)..."
  (
    cd "$desktop_dir"
    ELLAMAKA_CHANNEL="$channel" \
    ELLAMAKA_VERSION="$version" \
    ELLAMAKA_RELEASE="true" \
    ELLAMAKA_BUILD_ID="$commit" \
    ELLAMAKA_RELEASE_CONTEXT_PATH="$ctx_path" \
    NODE_OPTIONS="--max-old-space-size=4096" \
      bun run build
  )

  # Skip @electron/rebuild on local macOS: all native modules used by
  # ellamaka-desktop ship dual-arch Darwin prebuilds, and macOS upgrades can
  # drop the CLTools pkgutil receipt that node-gyp requires for cross-arch
  # rebuilds of optional transitive dependencies (e.g. msgpackr-extract).
  echo "→ [mac-local] 打包 macOS arm64 + x64 (electron-builder, -c.npmRebuild=false)..."
  (
    cd "$desktop_dir"
    ELLAMAKA_CHANNEL="$channel" \
    ELLAMAKA_VERSION="$version" \
    ELLAMAKA_RELEASE="true" \
    ELLAMAKA_BUILD_ID="$commit" \
    ELLAMAKA_RELEASE_CONTEXT_PATH="$ctx_path" \
      bun run package:mac --arm64 --x64 --publish never -c.npmRebuild=false
  )

  echo "→ [mac-local] 执行本地硬验收（文件、架构、签名、identity、latest-mac.yml）..."
  local -a mac_files=(
    "${prefix}-mac-arm64.dmg"
    "${prefix}-mac-arm64.dmg.blockmap"
    "${prefix}-mac-arm64.zip"
    "${prefix}-mac-arm64.zip.blockmap"
    "${prefix}-mac-x64.dmg"
    "${prefix}-mac-x64.dmg.blockmap"
    "${prefix}-mac-x64.zip"
    "${prefix}-mac-x64.zip.blockmap"
    "latest-mac.yml"
  )
  local f
  for f in "${mac_files[@]}"; do
    [ -s "$dist_dir/$f" ] || die "缺少 macOS 产物: $dist_dir/$f"
  done

  local arm_app x64_app arm_bin x64_bin
  arm_app="$(find "$dist_dir/mac-arm64" -maxdepth 1 -name '*.app' -print -quit)"
  x64_app="$(find "$dist_dir/mac" -maxdepth 1 -name '*.app' -print -quit)"
  [ -d "$arm_app" ] || die "未找到 mac-arm64 .app"
  [ -d "$x64_app" ] || die "未找到 mac (x64) .app"

  arm_bin="$(find "$arm_app/Contents/MacOS" -maxdepth 1 -type f -print -quit)"
  x64_bin="$(find "$x64_app/Contents/MacOS" -maxdepth 1 -type f -print -quit)"
  file "$arm_bin" | grep -q "arm64" || die "arm64 主程序架构异常: $(file "$arm_bin")"
  file "$x64_bin" | grep -q "x86_64" || die "x64 主程序架构异常: $(file "$x64_bin")"

  codesign --verify --deep --strict "$arm_app" || die "arm64 .app codesign 校验失败"
  codesign --verify --deep --strict "$x64_app" || die "x64 .app codesign 校验失败"

  ELECTRON_RUN_AS_NODE=1 "$arm_bin" -e "const p=require('$arm_app/Contents/Resources/app.asar/node_modules/@lydell/node-pty'); if (typeof p.spawn !== 'function') process.exit(1)" \
    || die "arm64 .app 无法加载 @lydell/node-pty"
  if /usr/bin/arch -x86_64 /usr/bin/true >/dev/null 2>&1; then
    ELECTRON_RUN_AS_NODE=1 "$x64_bin" -e "const p=require('$x64_app/Contents/Resources/app.asar/node_modules/@lydell/node-pty'); if (typeof p.spawn !== 'function') process.exit(1)" \
      || die "x64 .app 无法加载 @lydell/node-pty"
  fi

  local arm_id="$arm_app/Contents/Resources/release-identity.json"
  local x64_id="$x64_app/Contents/Resources/release-identity.json"
  cmp -s "$arm_id" "$x64_id" || die "arm64 与 x64 的 release-identity.json 不一致"
  node -e '
    const fs = require("fs");
    const id = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const [ver, chan, commit, tag] = process.argv.slice(2);
    const checks = [
      ["kind", id.kind, "release"],
      ["product", id.product, "ellamaka-desktop"],
      ["version", id.version, ver],
      ["channel", id.channel, chan],
      ["build.gitCommit", id.build && id.build.gitCommit, commit],
      ["build.sourceTag", id.build && id.build.sourceTag, tag],
    ];
    for (const [k, actual, expected] of checks) {
      if (actual !== expected) {
        console.error(`release-identity mismatch for ${k}: got ${actual}, expected ${expected}`);
        process.exit(1);
      }
    }
  ' "$arm_id" "$version" "$channel" "$commit" "$tag" || die "release-identity.json 校验失败"

  node -e '
    const fs = require("fs");
    const path = require("path");
    const crypto = require("crypto");
    const [distDir, version, prefix] = process.argv.slice(1);
    const yml = fs.readFileSync(path.join(distDir, "latest-mac.yml"), "utf8");
    if (!new RegExp(`^version:\\s*${version.replace(/\./g, "\\.")}$`, "m").test(yml)) {
      throw new Error("latest-mac.yml version mismatch");
    }
    const expectedFiles = [
      `${prefix}-mac-arm64.zip`,
      `${prefix}-mac-x64.zip`,
      `${prefix}-mac-arm64.dmg`,
      `${prefix}-mac-x64.dmg`,
    ];
    for (const name of expectedFiles) {
      const escaped = name.replace(/\./g, "\\.");
      const block = yml.match(new RegExp(`- url: ${escaped}\\r?\\n\\s+sha512: ([^\\s]+)\\r?\\n\\s+size: (\\d+)`));
      if (!block) throw new Error(`latest-mac.yml missing entry for ${name}`);
      const fullPath = path.join(distDir, name);
      const actualSize = fs.statSync(fullPath).size;
      const actualSha512 = crypto.createHash("sha512").update(fs.readFileSync(fullPath)).digest("base64");
      if (Number(block[2]) !== actualSize) throw new Error(`size mismatch for ${name}: ${block[2]} != ${actualSize}`);
      if (block[1] !== actualSha512) throw new Error(`sha512 mismatch for ${name}`);
    }
  ' "$dist_dir" "$version" "$prefix" || die "latest-mac.yml 校验失败"

  cp "$arm_id" "$stage_tmp/mac-identity.json"
  (cd "$dist_dir" && shasum -a 256 "${mac_files[@]}") > "$stage_tmp/mac-checksums.txt"

  echo "→ [mac-local] 清理同名旧草稿（如存在）..."
  local existing_ids id
  existing_ids="$(gh api "/repos/wopal-cn/ellamaka/releases?per_page=100" \
    --jq ".[] | select(.draft == true and .tag_name == \"${draft_tag}\") | .id" || true)"
  for id in $existing_ids; do
    [ -n "$id" ] || continue
    gh api -X DELETE "/repos/wopal-cn/ellamaka/releases/${id}" >/dev/null
    echo "  已删除旧草稿 release ${id}"
  done

  echo "→ [mac-local] 上传 9 个 macOS 产物 + 校验文件到临时草稿 ${draft_tag}..."
  local -a upload_args=()
  for f in "${mac_files[@]}"; do
    upload_args+=("$dist_dir/$f")
  done
  upload_args+=("$stage_tmp/mac-checksums.txt" "$stage_tmp/mac-identity.json")
  gh release create "$draft_tag" \
    --repo wopal-cn/ellamaka \
    --draft \
    --target "$commit" \
    --title "Temporary macOS ${version} build assets (auto-deleted after release)" \
    --notes "Temporary staging release holding locally built macOS arm64/x64 artifacts for ${tag}. Auto-deleted by publish-ellamaka-desktop.yml on success." \
    "${upload_args[@]}" >/dev/null
  echo "  已暂存至草稿 ${draft_tag}"
  rm -rf "$stage_tmp"
  trap - RETURN
}

has_staged_mac_draft() {
  local version="$1"
  local draft_tag="tmp-mac-${version}-assets"
  local found
  found="$(gh api "/repos/wopal-cn/ellamaka/releases?per_page=100" \
    --jq ".[] | select(.draft == true and .tag_name == \"${draft_tag}\") | .id" \
    | head -n 1 || true)"
  [ -n "$found" ]
}
