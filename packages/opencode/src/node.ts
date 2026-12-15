import { gatewayClient } from "@/gateway/connection"
import { bootDshWeb as bootWeb, type DshHostOptions } from "@wopal/ellamaka-cordis/dsh-web"
export { Config } from "@/config/config"
export { Server } from "./server/server"
export { bootstrap } from "./cli/bootstrap"
export * as Log from "@wopal/ellamaka-core/util/log"
export { Database } from "@/storage/db"
export { JsonMigration } from "@/storage/json-migration"

// DSH runtime wiring surface (DESIGN-dsh.md#dependency-closure-and-runtime-ownership): the unified Runtime
// Manager, the default embedded manifest, the install-anchor resolver, the
// closure module loader, and the web/tool container mount entry points. The
// Desktop sidecar consumes these through `virtual:opencode-server` (declared
// in `packages/ellamaka-desktop/src/main/env.d.ts`), so the Bridge ships
// compiled inside the sidecar bundle while the `@deepseek-ai/*` runtime is
// loaded at startup from the materialised closure.
export {
  acquireDshHomeRuntimeAccess,
  dshVersionForManifest,
  initializeDshRuntime,
  DEFAULT_DSH_RUNTIME_MANIFEST,
  resolveInstallAnchor,
  toDshLogLevel,
} from "@wopal/ellamaka-cordis/runtime"
export type { DshHomeRuntimeAccessResult, DshHomeRuntimeLease, DshLogLevel } from "@wopal/ellamaka-cordis/runtime"
export type { InstallAnchor } from "@wopal/ellamaka-cordis/runtime"
export { createDshRuntimeApi } from "@wopal/ellamaka-cordis/runtime/loader"
export type { DshRuntimeApi } from "@wopal/ellamaka-cordis/runtime/loader"
export { bootDshTools } from "@wopal/ellamaka-cordis/dsh-web"
export const bootDshWeb = (options: DshHostOptions) => bootWeb({ ...options, gateway: gatewayClient() })
export { trackDshToolsInitialization } from "@wopal/ellamaka-cordis/dsh-adapter/host"
export { readDshWebEnabled, resolveDshProfileIntent } from "@/config/wopal-product-settings"
export type { DshWebHost, DshToolsHost } from "@wopal/ellamaka-cordis/dsh-web"
export { startDshPluginService } from "@wopal/ellamaka-cordis/plugins/runtime"
export type {
  DshPluginContainer,
  DshPluginServiceHandle,
  DshPluginServiceOptions,
} from "@wopal/ellamaka-cordis/plugins/runtime"
// Unit-reload wiring (DESIGN.md#unified-reload--lifecycle): the trigger
// decision table and the `dsh:web` cold-rebuild lifecycle controller. The
// sidecar shares them with the CLI mount so every host scopes reloads and
// events identically.
export { restartRequiredForTools } from "@wopal/ellamaka-cordis/plugins/unit-trigger"
export type { UnitTriggerDecision } from "@wopal/ellamaka-cordis/plugins/unit-trigger"
export { DshWebColdReload } from "@wopal/ellamaka-cordis/runtime/web-cold-reload"
export type {
  ColdBuildCandidate,
  ColdRebuildBuilder,
  ColdRebuildContainer,
  ColdRebuildHandle,
} from "@wopal/ellamaka-cordis/runtime/web-cold-reload"
// The install-command decision table is shared with the CLI mount
// (`dsh-mount.ts`), so the Desktop sidecar resolves its launcher through the
// same rules instead of keeping a second, drifting copy. The sidecar is the
// one host that sets `allowEngineFallback`, because neither its `execPath`
// (Electron's helper) nor its `argv[1]` (this bundle) can run `dsh plugin`.
export { resolveInstallCommand } from "@wopal/ellamaka-cordis/plugins/install-command"
export type { InstallCommandProbe } from "@wopal/ellamaka-cordis/plugins/install-command"
// The sidecar publishes the mount-computed authenticated entry on the same
// process-singleton holder the CLI mount uses, so the `/workbench/dsh-url`
// endpoint answers with the launch-token URL in Desktop mode too.
export { setDshUrlGetter } from "@/workbench/dsh-url"
// The sidecar publishes the Runtime Manager's terminal status on the same
// process-singleton holder the CLI mount uses, so `/global/health` answers
// with a runtime fact in Desktop mode too.
export { setDshStatus } from "@/workbench/dsh-status"
export type { DshRuntimeStatus } from "@/workbench/dsh-status"
export { prepareDshHost, prepareDshProfiles, getCorePreparationHealth } from "@/core/preparation"

export { installDshMountController, ensureDshMounted } from "@/workbench/dsh-mount-registry"
export { setupCompleted } from "@/cli/cmd/dsh-mount-controller"
export { isWopalHomeLockedAtStartup } from "@wopal/ellamaka-core/wopal-home-env"
export { Global } from "@wopal/ellamaka-core/global"
