interface ImportMetaEnv {
  readonly ELLAMAKA_CHANNEL: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

declare module "virtual:opencode-server" {
  export const ensureDshMounted: () => Promise<boolean>
  export const installDshMountController: (
    controller: { ensure(): Promise<boolean>; current(): undefined; dispose(): Promise<void> },
    setupReady: boolean,
  ) => void
  export const setupCompleted: (wopalHome?: string) => boolean
  export const isWopalHomeLockedAtStartup: typeof import("@wopal/ellamaka-core/wopal-home-env").isWopalHomeLockedAtStartup
  export const Global: typeof import("@wopal/ellamaka-core/global").Global
  export namespace Server {
    export const listen: typeof import("../../../opencode/dist/types/src/node").Server.listen
    export type Listener = import("../../../opencode/dist/types/src/node").Server.Listener
  }
  export namespace Config {
    export const get: typeof import("../../../opencode/dist/types/src/node").Config.get
    export type Info = import("../../../opencode/dist/types/src/node").Config.Info
  }
  export namespace Log {
    export const init: typeof import("@wopal/ellamaka-core/util/log").Log.init
    export const setLevel: typeof import("@wopal/ellamaka-core/util/log").Log.setLevel
    export const resolveEffectiveLevel: typeof import("@wopal/ellamaka-core/util/log").Log.resolveEffectiveLevel
    export const create: typeof import("@wopal/ellamaka-core/util/log").Log.create
    export type Logger = import("@wopal/ellamaka-core/util/log").Log.Logger
    export type Level = import("@wopal/ellamaka-core/util/log").Log.Level
  }
  export namespace Database {
    export const getPath: typeof import("../../../opencode/dist/types/src/node").Database.getPath
    export const Client: typeof import("../../../opencode/dist/types/src/node").Database.Client
  }
  export namespace JsonMigration {
    export type Progress = import("../../../opencode/dist/types/src/node").JsonMigration.Progress
    export const run: typeof import("../../../opencode/dist/types/src/node").JsonMigration.run
  }
  export const bootstrap: typeof import("../../../opencode/dist/types/src/node").bootstrap

  /**
   * The DSH runtime wiring surface (DESIGN-dsh.md#dependency-closure-and-runtime-ownership), re-exported as flat
   * symbols by the opencode `node.ts` and consumed by the sidecar to drive the
   * unified Runtime Manager and mount the web/tool containers. Typed
   * structurally so the desktop package needs no `@wopal/ellamaka-cordis`
   * dependency; the value side is compiled into the sidecar bundle.
   */
  export type DshRuntimeStatus = "disabled" | "preparing" | "ready" | "degraded"

  export interface DshRuntimeManifest {
    schema: "ellamaka.dsh-runtime/v1"
    closureVersion: number
    bridgeAbi: number
    dependencies: Record<string, string>
    fingerprint?: string
  }

  export interface DshInstallAnchor {
    path: string
    genId: string
  }

  export interface DshHostPreparationOptions {
    wopalHome: string
    runtimeLogFile: string
    logLevel?: "DEBUG" | "INFO" | "WARN" | "ERROR"
    print?: boolean
    env?: Record<string, string | undefined>
    legacyAdoptionConfirmed?: boolean
    profiles?: readonly ("web" | "ellamaka-tools")[]
    pnpmDir?: string
  }

  export const prepareDshHost: (options: DshHostPreparationOptions) => Promise<{
    status: "disabled" | "prepared" | "degraded"
    preparation?: { reason?: string }
  }>
  export const prepareDshProfiles: (options: DshHostPreparationOptions) => Promise<{
    web: { status: "disabled" | "prepared" | "degraded"; preparation?: { reason?: string } }
    tools: { status: "disabled" | "prepared" | "degraded"; preparation?: { reason?: string } }
  }>
  export interface DshHomeRuntimeLease {
    readonly mode: "shared"
    release(): Promise<void>
  }
  export type DshHomeRuntimeAccessResult =
    | { ok: true; homeVersion: number; lease: DshHomeRuntimeLease }
    | { ok: false; reason: string; homeVersion?: number }
  export const acquireDshHomeRuntimeAccess: (options: {
    wopalHome: string
    closureVersion: number
    dshVersion?: string
    lockTimeoutMs?: number
  }) => Promise<DshHomeRuntimeAccessResult>
  export const dshVersionForManifest: (manifest: DshRuntimeManifest) => string

  /** The four levels DSH understands; the host TRACE maps down to DEBUG. */
  export type DshLogLevel = "DEBUG" | "INFO" | "WARN" | "ERROR"
  export const toDshLogLevel: (level: string | undefined) => DshLogLevel
  export const DEFAULT_DSH_RUNTIME_MANIFEST: DshRuntimeManifest
  export const resolveDshProfileIntent: (
    wopalHome: string,
    env?: Record<string, string | undefined>,
  ) => Promise<{
    web: boolean
    tools: boolean
    profiles: readonly ("web" | "ellamaka-tools")[]
  }>
  export const resolveInstallAnchor: (wopalHome: string, manifest: DshRuntimeManifest) => DshInstallAnchor
  export const createDshRuntimeApi: (installAnchor: string) => DshRuntimeApi

  /**
   * The install-command decision table shared with the CLI mount
   * (`dsh-mount.ts`). Typed structurally for the same reason as the rest of
   * this surface: the desktop package declares no `@wopal/ellamaka-cordis`
   * dependency, while the value is compiled into the sidecar bundle.
   */
  export interface InstallCommandProbe {
    argv: readonly string[]
    execPath: string
    isBun: boolean
    env: Record<string, string | undefined>
    allowEngineFallback?: boolean
  }
  export const resolveInstallCommand: (probe: InstallCommandProbe) => string[] | undefined

  /** The six official DSH runtime modules resolved from the closure. */
  export interface DshRuntimeApi {
    cordis: unknown
    pluginLoader: unknown
    appBoot: unknown
    cmdline: unknown
    launchEnv: unknown
    hostWebserver: unknown
  }

  export interface DshWebHostOptions {
    home?: string
    port: number
    installAnchor?: string
    /** Plugin-log directory; each profile derives `dsh-plugins-<profile>.log`. */
    logDir?: string
    logLevel?: "DEBUG" | "INFO" | "WARN" | "ERROR"
    getLogLevel?: () => "DEBUG" | "INFO" | "WARN" | "ERROR"
    runtime?: DshRuntimeApi
    pnpmDir?: string
    disableCodeRuntime?: boolean
    /**
     * Launch command the dshmarket install worker re-spawns for `dsh plugin`
     * operations (A3 desktopPnpm). Omitting it leaves the market on its
     * CLI-spawn fallback (official `dsh` CLI, pnpm installer).
     */
    ellamakaCommand?: readonly string[]
  }

  export interface DshWebHost {
    mountPath: "/dsh"
    /** The rc.1 browser-auth launch-token entry path (`/dsh/?token=...`). */
    readonly authenticatedPath: string
    webServer: {
      request(req: unknown, res: unknown): void
      upgrade(req: unknown, socket: unknown, head: unknown): void
    }
    ctx: unknown
    includeEntry: DshPluginIncludeEntry
    stackContext: unknown
    pluginActivation?: {
      bind(replay: () => Promise<{ ok: true } | { ok: false; error: string }>): void
    }
    hmrMode?: "official" | "adapter"
    dispose(): Promise<void>
  }

  export interface DshToolsHost {
    ctx: unknown
    includeEntry: DshPluginIncludeEntry
    stackContext: unknown
    hmrMode?: "official" | "adapter"
    dispose(): Promise<void>
  }

  /** The include entry handle the Plugin Runtime Service replays patches on. */
  export interface DshPluginIncludeEntry {
    id: string
    update(options: unknown): Promise<void>
  }

  export interface DshPluginServiceOptions {
    home: string
    containers: Array<{
      profile: string
      ctx?: unknown
      includeEntry: DshPluginIncludeEntry
      stackContext?: unknown
    }>
    logger?: {
      info(message: string, extra?: Record<string, unknown>): void
      warn(message: string, extra?: Record<string, unknown>): void
      error(message: string, extra?: Record<string, unknown>): void
    }
    intervalMs?: number
  }

  export const bootDshWeb: (opts: DshWebHostOptions) => Promise<DshWebHost>
  export const bootDshTools: (opts: DshWebHostOptions) => Promise<DshToolsHost>
  export const trackDshToolsInitialization: <T>(work: Promise<T>) => Promise<T>
  export const startDshPluginService: (options: DshPluginServiceOptions) => {
    replay(): Promise<{ ok: true } | { ok: false; error: string }>
    stop(): Promise<void>
  }
  /** Publish the DSH runtime terminal status for `/global/health`. */
  export const setDshStatus: (profile: "web" | "tools", status: DshRuntimeStatus, reason?: string) => void
  /** Publish (or clear with `() => undefined`) the authenticated entry getter. */
  export const setDshUrlGetter: (get: () => string | undefined) => void
}
