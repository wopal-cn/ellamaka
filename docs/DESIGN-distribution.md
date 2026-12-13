# Ellamaka — Distribution

> **Status**: Active
> **Updated**: 2026-12-13
> **Parent**: `./DESIGN.md`
> **Parent Architecture**: `../../../docs/products/wopal-space/DESIGN.md`
> **Parent Product**: `../../../docs/products/wopal-space/PRD.md`
> **Scope**: Independent product release topology for `ellamaka-cli` and `ellamaka-desktop`, SemVer & channel contracts, manifest v2 / ReleaseIdentity, R2 immutability, retention & withdrawal, DSH closure gating, and `@wopal/ellamaka-sdk` npm release separation

## Overview and Scope

Ellamaka distributes **Ellamaka CLI** (`ellamaka-cli`) and **Ellamaka Desktop** (`ellamaka-desktop`) as independent products with separate SemVer sequences, namespaced Git tags, CI workflows, Cloudflare R2 `latest` aliases, and rollback boundaries. Wopal CLI Product owns multi-component host inventory, installation, and repair, while `ellamaka upgrade` and Desktop's `electron-updater` handle per-product updates. Cross-product conventions (`WOPAL_HOME`, R2 root URLs, installer architecture) live in [../../../docs/products/wopal-space/DESIGN-distribution.md](../../../docs/products/wopal-space/DESIGN-distribution.md) and `.wopal/docs/DESIGN-distribution.md`.

- **CLI vs Desktop vs Sidecar**: CLI binaries ship Bun-compiled archives (`ellamaka` / `ellamaka.exe`); Desktop packages Electron plus an embedded Node runtime sidecar (`dist/node/`) without exposing a third public version sequence.
- **Canonical Artifact Host**: Cloudflare R2 (`https://download.coursedao.com/ellamaka/`) stores binaries and manifests exclusively; GitHub/Gitee Releases hold markdown download/checksum index pages only (`buildReleaseNotes`).

## Release Backbone and Version Identity

### Platform Matrix & Naming

`packages/ellamaka-release/src/cli/build.ts` builds 8 CLI targets (`darwin-{arm64,x64,x64-baseline}.tar.gz`, `linux-{arm64,x64,x64-baseline}.tar.gz`, `windows-{x64,x64-baseline}.zip`) with brand injection (`@wopal/ellamaka-brand`). `build.ts` accepts `--web-ui` values `["ellamaka-app", "none"]`.

### Build Interface

`build-env` (`packages/ellamaka-release/src/build-env.ts`) reads strictly three build environment variables:
- `ELLAMAKA_VERSION`: must match namespaced release tag version in release builds.
- `ELLAMAKA_RELEASE`: guards official workflow mode and blocks local tag/Release side effects.
- `ELLAMAKA_CHANNEL`: restricted to `{stable, beta, main, local}`.

`BINARY_NAME` (`"ellamaka"`) is a compile-time constant exported by `@wopal/ellamaka-brand` (not an env var), while `ELLAMAKA_BUILD_ID` is consumed only by Desktop packaging (`packages/ellamaka-desktop/scripts/prebuild.ts`, `electron-builder.config.ts`).

### DSH Runtime & Node Preparation

CLI archives omit Node assets; `CorePreparation.prepare()` provisions managed Node `24.21.0` on demand into `$WOPAL_HOME/dsh/runtime/node/<version>/<platform>-<arch>/bin/node` (downloads cached under `$WOPAL_HOME/dsh/cache/node/`) whenever `profiles.includes("web") && !usesElectronNode` (`packages/ellamaka-cordis/src/runtime/preparation.ts`), leaving `ellamaka run` untouched. Desktop runs DSH Web inside Electron's built-in Node 24 runtime without downloading external Node archives. `ellamaka uninstall` removes `Global.Path.{data,cache,config,state}`, the binary, and PATH entries without touching `$WOPAL_HOME/dsh` (unused `dsh/runtime/node` and `dsh/closures` directories are retained on disk and are not automatically cleaned up).

### SemVer Subset, OpenCode Policy, & Release Context

Releases follow standard SemVer 2.0 without `+build` metadata: CLI (`X.Y.Z` / `X.Y.Z-rc.N` both in `stable` feed), Desktop (`X.Y.Z` `stable`, `X.Y.Z-beta.N` `beta`). Selective fixes from `labs/ref-repos/opencode/` are reviewed manually and reflected in the Ellamaka commit. Each workflow checks out its exact tag and emits a single `release-context.json` consumed uniformly across build, manifest, notes, and upload steps.

## Release Workflow

### Tags and Channels

All tags are namespaced (`ellamaka-cli-vX.Y.Z[-rc.N]`, `ellamaka-desktop-vX.Y.Z[-beta.N]`); unscoped `vX.Y.Z` tags are forbidden. Every release workflow enforces `github.repository == 'wopal-cn/ellamaka'` and runs an anchor-match gate comparing the tag version against the target package's `package.json`.

### Build Channels

`packages/ellamaka-release/src/identity.ts` owns the closed 4-channel vocabulary (`stable`, `beta` for releases; `main`, `local` for dev/source builds) and `FEED_TO_CHANNEL` mapping (`prod` -> `stable`):

| Channel | CLI Upgrade & DB | Desktop Updater & App ID |
| --- | --- | --- |
| `stable` | Update checks enabled (`ellamaka.db`) | Updater enabled (`ellamaka-desktop/latest/`, `ai.ellamaka.desktop`) |
| `beta` | Not used by CLI | Enabled (`allowPrerelease`, `ellamaka-desktop/beta/latest/`, `ai.ellamaka.desktop.beta`) |
| `main` | Disabled (`ellamaka-main.db`) | Disabled (`ai.ellamaka.desktop.main`) |
| `local` | Disabled (`ellamaka-local.db`) | Disabled (`ai.ellamaka.desktop.local` dev dynamic) |

Note: CLI `packages/opencode/src/cli/upgrade.ts` must short-circuit `!isUpdateChannel(InstallationChannel)` before network calls; release bumping runs one-step via `scripts/release-cli.sh` / `scripts/release-desktop.sh` using remote successful tags via `version-line.ts`, refusing non-prerelease releases on non-`main` branches, rejecting lower/withdrawn versions, and sharing one repository concurrency group (`cancel-in-progress: false`) across CLI and Desktop workflows so shared `closureVersion` progression stays serialized.

## Interfaces and Contracts

### Canonical Manifest & Runtime Identity Surfaces

Schema v2 (`packages/ellamaka-release/src/manifest.ts`, `identity.ts`) outputs identical envelope fields for CLI and Desktop manifests (`checksumsUrl` + per-artifact `variant`, `ext`, `product`), currently retaining structured `upstream` metadata verified from repo lock state (`sources.opencode`):

```json
{
  "manifestSchemaVersion": 2,
  "version": "1.17.1",
  "releaseIdentity": {
    "schemaVersion": 2,
    "kind": "release",
    "product": "ellamaka-cli",
    "version": "1.17.1",
    "channel": "stable",
    "upstream": { "name": "opencode", "version": "...", "gitCommit": "<40-char-sha>" },
    "build": { "sourceTag": "ellamaka-cli-v1.17.1", "gitCommit": "<40-char-sha>", "builtAt": "...", "workflowRunId": "..." }
  },
  "artifacts": [{ "name": "...", "os": "...", "arch": "...", "variant": null, "ext": "...", "product": "cli", "url": "...", "sha256": "...", "size": 123456 }],
  "checksumsUrl": "https://download.coursedao.com/ellamaka/v1.17.1/checksums.txt"
}
```

- `version` must equal `releaseIdentity.version`. Official artifacts carry `kind: "release"` (`build.sourceTag`, `build.workflowRunId` required); local dev builds carry `kind: "development"` (must omit release-only fields and never publish to R2/latest).
- Runtime identity surfaces: CLI exposes read-only `ellamaka debug release-info --json --api-version 1`; Desktop embeds `release-identity.json` (`release-info.ts` exports `validateEmbeddedIdentity`, currently exercised in unit tests and not wired into Main startup); `$WOPAL_HOME/ellamaka/state/ellamaka-install.json` acts solely as non-authoritative provenance cache.

## Immutability, Retention, and Withdrawal

### Immutable Publication

Published versioned paths commit via **manifest-last**: upload staged artifacts -> verify checksums -> copy non-overwriting to versioned prefix -> write `manifest.json` last and read back. Failed attempts without committed `manifest.json` can clean staging artifacts and re-run (`workflow_dispatch` on existing tag commit or tag re-point before any manifest commit); committed versions are strictly immutable.

### Cleanup Contract

Cleanup builds a reference graph from live aliases (`latest` + updater feeds) before evaluating retention by pure SemVer descending:
- Both `publish-ellamaka-cli.yml` (`--keep-stable 2 --keep-rc 2`) and `publish-ellamaka-desktop.yml` (`--keep-stable 2 --keep-beta 2`) pass `--keep-stable 2` in automated post-release cleanup, while manual invocation of `cleanup/parse.ts` without flags defaults `--keep-stable` to `3`.
- Live alias targets, archived non-SemVer versions, and unrecognized/corrupt paths are fail-closed protected roots and abort cleanup rather than guessing deletions.

### Failed Attempt and Whole-Version Withdrawal

Removing a committed defective release (`scripts/withdraw-release.sh` -> `.github/workflows/cleanup-releases.yml` `withdraw` mode) requires: (1) committing the target version to `release/withdrawn-versions.json` (source of truth preventing reuse in `version-line.ts`), (2) specifying a same-channel healthy `--fallback` version, (3) restoring mutable `latest`/updater aliases + purging Cloudflare CDN, then (4) deleting the versioned R2 prefix, Release index pages, and product tag.

## Desktop Distribution, Install Contract, & Update Authorization

- **Desktop Packaging (`electron-builder.config.ts`)**: Generates macOS `.dmg`+`.zip`, Windows `.exe`, Linux `.AppImage`+`.deb`, plus channel feeds (`latest-mac.yml`, `latest.yml`, `latest-linux.yml`), ad-hoc signed in current baseline (full notarization/EV signing deferred).
- **Install & Isolation**: CLI installs to `$WOPAL_HOME/bin/ellamaka` (`.exe`); Desktop stable (`ai.ellamaka.desktop`, `ellamaka://`) and beta (`ai.ellamaka.desktop.beta`) install side-by-side sharing only `WOPAL_HOME` — on macOS both channels install to `/Applications/<AppName>.app` (installers remove any historical `~/Applications/<AppName>.app` copy), on Windows to `%LOCALAPPDATA%\Programs\ellamaka[-beta]`, and on Linux to `${XDG_DATA_HOME:-~/.local/share}/ellamaka[-beta]/<AppName>.AppImage` (`projects/wopal-cli/src/lib/desktop-platform.ts`).
- **Per-Component Authorization**: CLI upgrade, Desktop updater, and Wopal CLI multi-component installers verify each product's own manifest, checksums, channel, and `ReleaseIdentity` independently; CLI and Desktop SemVers impose no cross-product lockstep gate.
- **DSH Home Generation Oracle**: Published CLI and Desktop builds share sequential `closureVersion` tracked in `@wopal/ellamaka-cordis`; workflows reject missing history/tags or conflicting generation inputs (`DSH_HOME_GENERATION_CONFLICT`) before publishing, and switching to a higher `closureVersion` writes a Home backup first (retaining 3 recent backups).

## NPM Package Publication

### NPM Packages & Consumer Rules

| Package | Path | Contract |
| --- | --- | --- |
| `@wopal/wopalspace` | `packages/wopalspace` | Private workspace package; never published |
| `@wopal/ellamaka-sdk` | `packages/sdk/js` | Sole public SDK (`./http`, self-contained `./local`, `openapi.json`), independent SemVer |
| `@wopal/ellamaka-plugin` | `packages/plugin` | Public plugin author contract, independent SemVer that may advance separately from the SDK; fallback dep resolution notes `InstallationVersionBase` alignment gap |

### Registry Probes and Release Outcome

The publish plan decides per package by asking the registry whether `<name>@<version>` already exists. Both that probe and the published-tarball download force an online revalidation (`--prefer-online`): the host npm cache can predate a just-published version, and trusting it makes a released version look unpublished or a stale one look current. The post-release verification installs with a throwaway private cache for the same reason, and asserts the installed manifest version equals the requested one instead of assuming the install resolved it.

`release-npm.sh --no-watch` skips only the wait. When the triggered workflow has already finished, its conclusion decides the exit code; while it is still running, the script reports the release outcome as unverified and prints the `gh run watch` command rather than implying the packages reached the registry.

## Archived Version Compatibility

Readers recognize historical `X.Y.Z-N` / `X.Y.Z-N.rcM` records read-only, never allocating new tags in archived shapes, always keeping new SemVer lines strictly higher, and failing closed on cleanup. A binary without an embedded `ReleaseIdentity` falls back in `packages/opencode/src/cli/cmd/debug/release-info.ts` to `{ kind: "development", channel: "local", version: "0.0.0-dev" }` (or injected dev channel/version).

## Data and State Model

| State / Manifest | Location | Owner & Lifecycle |
| --- | --- | --- |
| Withdrawn registry | `release/withdrawn-versions.json` | Git-committed version blocklist preventing version reuse (`version-line.ts`, `cleanup.ts`) |
| Embedded product identity | Binary define / `release-identity.json` | Embedded per-build read-only `ReleaseIdentity` |
| Install provenance cache | `$WOPAL_HOME/ellamaka/state/ellamaka-install.json` | Non-authoritative local installation cache |
| DSH backups & closure lock | `$WOPAL_HOME/dsh/` (`closures/`, `home/`, backups) | CorePreparation & Cordis generation oracle (`closureVersion`) |

## Business Rules and Failure Boundaries

1. Committed `manifest.json` artifacts and product tags are immutable; defects require advancing version or executing same-channel whole-version withdrawal via `withdrawn-versions.json`.
2. Non-`main` branches allow prereleases only (`-rc.N` / `-beta.N`); stable tags reject unaligned `package.json` anchors and `DSH_HOME_GENERATION_CONFLICT` mismatches before building.
3. CLI and Desktop share one publish concurrency group to serialize `closureVersion` frontier advancement while keeping SemVer sequences, feeds, and rollbacks strictly independent.
4. Cleanup and withdrawal fail closed whenever live aliases cannot be verified, fallback versions cross channels or are withdrawn, or unknown/corrupt R2 objects appear.
5. `@wopal/ellamaka-sdk` releases remain decoupled from CLI/Desktop releases and bundle zero unpublished private npm dependencies.
