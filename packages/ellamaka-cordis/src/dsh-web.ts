import { createGatewayHostPlugin } from "@wopal/dsh-llm-wopal-gateway"
import type { GatewayClient } from "@wopal/wopal-gateway-client"
/**
 * Mount a dsh profile onto an existing cordis context (single container).
 *
 * The host replays the dsh `boot()` sequence on the caller's context instead
 * of creating a second container. Two entry points share one core:
 *
 * - {@link mountDshWeb} loads the `web` profile (dsh-base + dsh-web-app) and
 *   binds the dsh NATIVE webserver to a second loopback port — the surface
 *   the Workbench iframe embeds. The port is chosen by the caller (explicit,
 *   or `0` for an OS-assigned port).
 * - {@link mountDshTools} loads the standalone minimal `ellamaka-tools`
 *   profile with NO webserver — the pure tool
 *   backend the dsh-adapter drives with a lightweight per-call context.
 *
 * dsh source is untouched and community plugins keep working.
 *
 * @module @wopal/ellamaka-cordis/dsh-web
 */
import type { Context } from "@deepseek-ai/cordis"
import { AsyncLocalStorage } from "node:async_hooks"
import { isDeepStrictEqual } from "node:util"
import { dirname, join } from "node:path"
import { homedir, tmpdir } from "node:os"
import { existsSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { createRequire } from "node:module"
import { pathToFileURL } from "node:url"
import { stringify as stringifyYaml } from "yaml"
import { createCordisLogExporter, type EllamakaLogLevel } from "./log-bridge.js"
import { createDshLogWriter, dshPluginLogFileName } from "./runtime/log.js"
import { VirtualWebServer, DSH_MOUNT_PREFIX } from "./dsh-virtual-webserver.js"
import { createPackageDshRuntimeApi, type DshRuntimeApi } from "./runtime/loader.js"
import {
  composeFullPatchStack,
  readUserPatchLayer,
  resolveUserBundleNames,
  type DshPluginStackContext,
} from "./plugins/compose.js"
import { createBunHmr } from "./plugins/bun-hmr.js"
import { installProfileModuleRouting, projectRuntimePackages } from "./plugins/profile-resolution.js"
import { profileCapabilityPatches } from "./plugins/profile-capabilities.js"
import { createProfilePackages, createProfilePluginManager } from "./plugins/plugin-metadata.js"
import { installElectronSubprocess } from "./runtime/electron-subprocess.js"
import { installBunNodeModuleCompatibility } from "./runtime/bun-node-module.js"
import { installBunSubprocessCompatibility } from "./runtime/bun-subprocess.js"
import { managedNodePaths } from "./runtime/managed-node.js"
import { buildManagedPnpmInvocation, prepareManagedPnpm, type ProfilePnpmInvocation } from "./runtime/managed-pnpm.js"
import type { DshPluginContainer } from "./plugins/runtime.js"
import { dshHomeDirOf } from "./runtime/status.js"
import { TOOLS_BUILTIN_LAYER_NAME, toolsBasePatches } from "./runtime/tools-profile.js"
import { TOOLS_PROFILE_NAME, WEB_PROFILE_NAME, assertDshProfileResourcesReady } from "./runtime/profile-resources.js"
import { applicableHomePatches, webExtraPatches, toolsExtraPatches } from "./diagnostics/dump-config.js"
import type { Entry } from "@deepseek-ai/cordis-plugin-loader"
import type { PatchOptions } from "@deepseek-ai/cordis-plugin-include"

const require = createRequire(import.meta.url)

/**
 * Shipped agent-preset composition (rc.1): the preset roster is owned by the
 * official `agent-presets` row in the dsh-web-app bundle — `default: standard`,
 * the shipped set bundled inside `@deepseek-ai/dsh-agent-presets`
 * (`includeShippedRoot`), and the harness-home user root derived from the
 * `dshHomePath` service this mount provides (pointed at `home/`). rc.2-era
 * hosts assembled an anchor-relative `config/agent-presets` root by hand; rc.1
 * removed that directory and the host-side assembly with it.
 */

/**
 * Prepare profile bundle layers for mounting.
 *
 * The `web` profile runs `dsh-client-modules`, `dsh-config-editor`, and
 * (under Electron) official `dsh-hmr`, all of which read bare package names
 * from `readProfilePatches` and key `ClientModuleRegistry.sources` by
 * `(baseUrl, entry.options.name)`. Keeping bare specifiers on `web` keeps
 * boot and every later HMR / config-editor reconciliation aligned while
 * `installProfileModuleRouting` handles module resolution on both Electron
 * and Bun. Non-web profiles (`ellamaka-tools`) retain the `file://` rewrite.
 */
export function prepareProfileBundleLayers(
  profileName: string,
  layers: readonly { packageName: string; patches: unknown[] }[],
  options: { installAnchor: string; dshRoot: string },
): { packageName: string; patches: unknown[] }[] {
  const plain = layers.map((layer) => ({
    packageName: layer.packageName,
    patches: structuredClone(layer.patches),
  }))
  if (profileName === WEB_PROFILE_NAME) return plain
  return resolveUserBundleNames(plain, {
    installAnchor: options.installAnchor,
    dshRoot: options.dshRoot,
    profile: profileName,
  }) as { packageName: string; patches: unknown[] }[]
}

/** Electron HMR needs the internal loader plus the native realm bridge. */
export function supportsOfficialHmr(
  installAnchor: string,
  electronVersion: string | undefined = process.versions.electron,
  makeRequire: (anchor: string) => (id: string) => unknown = createRequire,
): boolean {
  if (!electronVersion) return false
  try {
    const load = makeRequire(installAnchor)
    const addon = load("node-addon-require-builtin") as {
      requireBuiltin(id: string): { internalBinding?: unknown } | undefined
    }
    if (typeof addon.requireBuiltin("internal/bootstrap/realm")?.internalBinding !== "function") return false
    const loader = load("@deepseek-ai/cordis-plugin-loader") as typeof import("@deepseek-ai/cordis-plugin-loader")
    return loader.ModuleLoader.fromInternal() !== undefined
  } catch {
    return false
  }
}

/** Launcher-owned readiness for the official HMR service. */
export function createAppReady() {
  let ready = false
  const listeners = new Set<() => void>()
  return {
    service: {
      onReady(listener: () => void) {
        if (ready) {
          listener()
          return () => {}
        }
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      },
    },
    commit() {
      if (ready) return
      ready = true
      listeners.forEach((listener) => listener())
      listeners.clear()
    },
  }
}

/** Wrap the official HMR service so Ellamaka validation and rollback stay authoritative. */
export function createValidatedHmr(
  Base: typeof import("@deepseek-ai/dsh-hmr").default,
  ctx: Context,
  rootConfig: string,
  validate: () => Promise<void>,
): typeof Base {
  return class extends Base {
    private readonly transaction = new AsyncLocalStorage<{ active: boolean }>()

    override runExclusive<T>(operation: () => Promise<T>): Promise<T> {
      return super.runExclusive(async () => {
        const scope = { active: true }
        try {
          return await this.transaction.run(scope, operation)
        } finally {
          scope.active = false
        }
      })
    }

    override async reconcileProfile(requiredIds: readonly string[] = []) {
      if (!this.transaction.getStore()?.active) {
        throw new Error("HMR profile reconciliation must run inside runExclusive")
      }
      const configPath = pathToFileURL(rootConfig).href
      const include = [...ctx.loader.entries()].find(
        (entry) => entry.options.name === "cordis:include" && entry.options.config?.path === configPath,
      )
      const snapshot = include?.options.config === undefined ? undefined : structuredClone(include.options.config)
      try {
        const result = await super.reconcileProfile(requiredIds)
        await validate()
        return result
      } catch (error) {
        if (include && snapshot !== undefined && !isDeepStrictEqual(include.options.config, snapshot)) {
          try {
            await include.update({ config: snapshot })
            await ctx.loader.await()
            await validate()
          } catch (restorationError) {
            const failure = new AggregateError(
              [error, restorationError],
              "DSH profile configuration restoration failed",
            )
            ctx.logger.error(failure)
            throw failure
          }
        }
        throw error
      }
    }
  }
}

/** A handle to a mounted dsh engine. */
export interface DshHost {
  /** The port the dsh native webserver bound; absent when no webserver mounts. */
  readonly port?: number
  /** The URL of the dsh web UI; absent when no webserver mounts. */
  readonly url?: string
  /** The host context the dsh tree mounted onto (hot-reload composition). */
  readonly ctx?: Context
  /**
   * The root include entry the boot composition mounted. Hot reload replays
   * `entry.update` on this handle (Plugin Runtime Service, D-02/D-03).
   */
  readonly includeEntry?: Entry
  /**
   * The full patch-stack context this container booted with (bundle layers,
   * user patches, extras, home patches). The Plugin Runtime Service passes
   * it to `composeFullPatchStack` so a hot replay rebuilds the ENTIRE stack
   * instead of replacing it with plugin rows only (rook B-01).
   */
  readonly stackContext?: DshPluginStackContext
  /**
   * Host-owned activation bridge for dshmarket. The Plugin Runtime Service
   * binds its composition replay after boot; the market calls `activate()`
   * after an install instead of creating a competing temporary loader entry.
   */
  readonly pluginActivation?: DshPluginActivation
  /** Configuration HMR implementation that owns this container. */
  readonly hmrMode?: "official" | "adapter"
  /** Unmount the dsh plugin tree; the host context stays alive. */
  dispose(): Promise<void>
}

/** A handle to a virtually-mounted dsh web engine. */
export interface DshWebHost {
  /** The mount path under which the DSH surface is served on the Ellamaka listener. */
  readonly mountPath: "/dsh"
  /** The VirtualWebServer the official web profile registered its routes on. */
  readonly webServer: VirtualWebServer
  /** The host context the dsh tree mounted onto (hot-reload composition). */
  readonly ctx: Context
  /** The root include entry the boot composition mounted. */
  readonly includeEntry: Entry
  /** The full boot patch-stack context (hot replay input, rook B-01). */
  readonly stackContext: DshPluginStackContext
  /** Host-owned activation bridge used by the web profile's market. */
  readonly pluginActivation?: DshPluginActivation
  /** Configuration HMR implementation that owns this container. */
  readonly hmrMode: "official" | "adapter"
  /**
   * The iframe entry path under the Ellamaka origin carrying the official
   * browser-auth launch token (`/dsh/?token=...`): the first visit exchanges
   * the token for a persistent signed cookie (official `BrowserAuth`), and the
   * outbound Location rewrite on {@link webServer} keeps the follow-up 303 on
   * the mount. Computed on read from the official `connection` service, never
   * persisted.
   */
  readonly authenticatedPath: string
  /** Unmount the dsh plugin tree; the host context stays alive. */
  dispose(): Promise<void>
}

/** Result returned to the market after a host-owned composition replay. */
export type DshPluginActivationResult = { ok: true } | { ok: false; error: string }

/**
 * Deferred bridge between the web profile (which mounts dshmarket) and the
 * runtime watcher (which is created after both web and tools containers boot).
 */
export interface DshPluginActivation {
  activate(): Promise<DshPluginActivationResult>
  bind(replay: () => Promise<DshPluginActivationResult>): void
}

function createPluginActivation(): DshPluginActivation {
  let replay: (() => Promise<DshPluginActivationResult>) | undefined
  return {
    activate: () => replay?.() ?? Promise.resolve({ ok: false, error: "ellamaka plugin watcher is unavailable" }),
    bind: (next) => {
      replay = next
    },
  }
}

export interface DshHostOptions {
  gateway?: GatewayClient
  /**
   * The Ellamaka territory root (`$WOPAL_HOME/dsh`), NOT the DSH home; the
   * official-layout DSH home (`<root>/home`) is derived internally.
   */
  home?: string
  /** The loopback port for the dsh webserver; `0` asks the OS for a free one. */
  port: number
  /**
   * Explicit path to the `@deepseek-ai/dsh` package.json acting as the
   * installation anchor. When omitted, `require.resolve` locates it from
   * this host package's closure. Desktop packaged mode passes the
   * materialised closure copy under `$WOPAL_HOME/dsh` because `require.resolve`
   * cannot reach it from the bundled sidecar.
   */
  installAnchor?: string
  /**
   * Optional prepare hook run before the plugin tree mounts. Receives the
   * host context so callers can provide extra services dsh plugins need.
   */
  prepare?: (ctx: Context) => Promise<void> | void
  /**
   * Optional directory for the dedicated per-profile plugin log. When set, a
   * cordis log Exporter is registered on the host context so every dsh
   * plugin's `ctx.logger` output lands in
   * `<logDir>/dsh-plugins-<profile>.log` (independent of the ellamaka main
   * log; the file name is derived from the profile, so each profile gets its
   * own bounded file). When omitted, dsh plugin logs fall through to the
   * default cordis console exporter.
   */
  logDir?: string
  /** Minimum log level for the dsh-plugins log; defaults to WARN. */
  logLevel?: EllamakaLogLevel
  /**
   * Live minimum-level getter for hosts whose debug control can change after
   * the DSH containers have mounted (the Desktop sidecar).
   */
  getLogLevel?: () => EllamakaLogLevel
  /**
   * Optional extra patch rows applied after the profile layers. Used by
   * callers to disable profile entries that only serve the dsh agent loop
   * (e.g. session-checkpoint-policy) when the container is driven as a
   * tool backend rather than a full dsh session host.
   */
  extraPatches?: Record<string, unknown>[]
  /**
   * Explicitly disable the DSH PTC runtime and PTC-backed preset rows. Bun
   * normally keeps PTC enabled through the Bridge compatibility layer; this
   * switch is reserved for diagnostics, recovery and focused tests.
   */
  disablePtcRuntime?: boolean
  /**
   * The resolved DSH runtime module handle, loaded via
   * `@wopal/ellamaka-cordis/runtime` from the materialised closure
   * (DESIGN-dsh.md#dependency-closure-and-runtime-ownership). When omitted, the module falls back to the
   * package closure (source/dev mode) — keeping existing callers unchanged.
   */
  runtime?: DshRuntimeApi
  /**
   * Optional explicit directory containing `{pnpm.mjs, worker.js}` (e.g. Desktop extraResources).
   */
  pnpmDir?: string
  /**
   * Legacy launch command option retained for caller compatibility; official
   * `0.3.0-rc.1` plugin installs run through `profileContext.packageManager`.
   */
  ellamakaCommand?: readonly string[]
  /**
   * Non-loopback authorities the connection Host/Origin fence accepts,
   * derived from the host's CORS trust decision (`trustedHostsFromCors` over
   * the merged `server.cors` + `--cors` list). Rides the web-runtime extra
   * row into the official webRuntime -> connection fence chain (see
   * `webExtraPatches`). Defaults to `[]` (loopback-only).
   */
  trustedHosts?: readonly string[]
}

/**
 * The single place the host context crosses into the official app-boot audit
 * signature. `Context` is nominally narrower than the upstream parameter type,
 * so every call site would otherwise repeat the same cast.
 */
async function auditStartupEntries(
  runtime: Pick<DshRuntimeApi, "appBoot">,
  ctx: Context,
  warn?: (line: string) => void,
): Promise<void> {
  await runtime.appBoot.auditStartupEntries(
    ctx as unknown as Parameters<typeof runtime.appBoot.auditStartupEntries>[0],
    "ellamaka",
    warn,
  )
}

/**
 * Audit the settled Loader tree under the tools profile's fail-closed policy.
 * Pending entries mean a required `inject` service is missing; the official
 * diagnostic carries both the entry and that service name.
 */
export async function assertDshActivationComplete(
  runtime: Pick<DshRuntimeApi, "appBoot">,
  ctx: Context,
  profileName: string,
): Promise<void> {
  const diagnostics: string[] = []
  await auditStartupEntries(runtime, ctx, (line: string) => diagnostics.push(line))
  if (diagnostics.length > 0) {
    throw new Error(
      `DSH ${profileName} container activation incomplete; degrading to no sandbox:\n${diagnostics.join("\n")}`,
    )
  }
}

/**
 * Enforce the platform's complete adopted tool surface after Loader
 * settlement. A silently pending plugin leaves the registry short; that is a
 * failed mount, never a degraded ready state (DESIGN-dsh.md
 * Container Composition item 3).
 */
export function verifyDshToolsRegistered(
  lookup: (name: string) => { getAll(): readonly { name: string }[] } | undefined,
): void {
  const tools = lookup("tools")
  const expected = [
    "read",
    "write",
    "edit",
    "glob",
    "grep",
    "str_replace_editor",
    process.platform === "win32" ? "pwsh" : "bash",
  ]
  const names = new Set(tools?.getAll().map((tool) => tool.name))
  const missing = expected.filter((name) => !names.has(name))
  if (missing.length) throw new Error("DSH adopted tools unavailable: " + missing.join(", "))
}

/** Internal mount options shared by the web and base entry points. */
type MountProfileOptions = DshHostOptions & {
  profileName: string
  /** Extra patch rows applied after the profile layers. */
  extraPatches: Record<string, unknown>[]
  /** Whether the mounted profile must provide a webserver service. */
  requireWebServer: boolean
  /** When set, provide this VirtualWebServer instead of binding a real socket. */
  virtualWebServer?: VirtualWebServer
  /**
   * Startup activation-audit policy. `"audit"` keeps the official behavior:
   * optional-entry failures warn and the container still mounts. `"fail-closed"`
   * treats ANY inactive entry (failed or pending) as a mount failure — the
   * container is disposed and the error carries the official diagnostic. The
   * tools container defaults to fail-closed: it is the direct capability
   * handoff to the host adapter, and a half-activated container would project
   * broken tools. The web profile keeps `"audit"` (its UI surface degrades
   * per-entry instead).
   */
  activationAudit?: "audit" | "fail-closed"
}

type PtcReadinessRuntime = {
  readonly programFormat?: string
  resolve(request: {
    program: string
    bindings: Array<{ global: string; functions: Record<string, (args: unknown) => Promise<unknown>> }>
    timeoutMs?: number | null
    signal?: AbortSignal
  }): unknown
  run(spec: unknown): Promise<{
    value?: unknown
    error?: { kind: string; message: string }
    sandbox?: { mode: string; denied: boolean; enforcement?: string }
  }>
}

function isPtcReadinessRuntime(value: unknown): value is PtcReadinessRuntime {
  return (
    typeof value === "object" &&
    value !== null &&
    "resolve" in value &&
    typeof value.resolve === "function" &&
    "run" in value &&
    typeof value.run === "function"
  )
}

/** Reject a PTC worker that silently escaped confinement before publishing ready. */
function assertPtcReadinessSandbox(result: Awaited<ReturnType<PtcReadinessRuntime["run"]>>): void {
  const sandbox = result.sandbox
  if (!sandbox || sandbox.denied || (sandbox.enforcement !== "full" && sandbox.enforcement !== "partial")) {
    throw new Error("DSH PTC sandbox enforcement unavailable during readiness")
  }
}

/** Exercise binding, enforcement, and active cancellation before publishing Web PTC ready. */
export async function verifyDshPtcBinding(ctx: Context): Promise<void> {
  const candidate: unknown = ctx.get("ptcRuntime", false)
  if (!isPtcReadinessRuntime(candidate)) throw new Error("DSH PTC runtime unavailable")
  const ptc = candidate
  const request = { kind: "ellamaka-readiness", nonce: 7 }
  const validateInput = (input: unknown) => {
    if (
      typeof input !== "object" ||
      input === null ||
      !("kind" in input) ||
      input.kind !== request.kind ||
      !("nonce" in input) ||
      input.nonce !== request.nonce
    ) {
      throw new Error("invalid readiness probe input")
    }
  }
  const probeExpression = "await ellamakaReadiness.probe({ kind: 'ellamaka-readiness', nonce: 7 })"
  const probeProgram =
    ptc.programFormat === undefined || ptc.programFormat === "function-body"
      ? `return ${probeExpression}`
      : probeExpression
  const spec = ptc.resolve({
    program: probeProgram,
    bindings: [
      {
        global: "ellamakaReadiness",
        functions: {
          probe: async (input: unknown) => {
            validateInput(input)
            return { ok: true, nonce: request.nonce }
          },
        },
      },
    ],
    timeoutMs: 5_000,
  })
  const result = await ptc.run(spec)
  if (result.error) throw new Error(`DSH PTC readiness failed (${result.error.kind}): ${result.error.message}`)
  assertPtcReadinessSandbox(result)
  const value = result.value
  if (
    typeof value !== "object" ||
    value === null ||
    !("ok" in value) ||
    value.ok !== true ||
    !("nonce" in value) ||
    value.nonce !== request.nonce
  ) {
    throw new Error("DSH PTC readiness returned an invalid JSON value")
  }

  // The second program acknowledges entry from inside the confined Worker,
  // then waits for the host to cancel it. A pre-aborted spec would not prove
  // the subprocess can stop an already-running evaluation.
  const controller = new AbortController()
  let started!: () => void
  const admitted = new Promise<void>((resolve) => {
    started = resolve
  })
  const cancelSpec = ptc.resolve({
    program: "await ellamakaReadiness.ready({ kind: 'ellamaka-readiness', nonce: 7 }); await new Promise(() => {})",
    bindings: [
      {
        global: "ellamakaReadiness",
        functions: {
          ready: async (input: unknown) => {
            validateInput(input)
            started()
            return { ok: true }
          },
        },
      },
    ],
    signal: controller.signal,
    timeoutMs: 5_000,
  })
  const running = ptc.run(cancelSpec)
  let cancelled: Awaited<ReturnType<PtcReadinessRuntime["run"]>>
  try {
    await Promise.race([
      admitted,
      running.then((early) => {
        throw new Error(`DSH PTC cancellation readiness ended before admission (${early.error?.kind ?? "success"})`)
      }),
    ])
    controller.abort(new Error("readiness cancellation"))
    cancelled = await running
  } finally {
    controller.abort()
    await running.catch(() => undefined)
  }
  if (cancelled.error?.kind !== "abort") {
    throw new Error(`DSH PTC cancellation readiness failed (${cancelled.error?.kind ?? "success"})`)
  }
  assertPtcReadinessSandbox(cancelled)
}

/**
 * Mount a dsh profile onto an existing cordis context.
 *
 * Replays the dsh `boot()` sequence (baseUrl, dshHomePath, Loader, prepare,
 * root include, activation audit) on the caller's context — one process, one
 * container. When `requireWebServer` is set, the dsh webserver must bind and
 * its port is returned; otherwise no webserver is expected.
 *
 * @param ctx - the host cordis context (e.g. a CordisHub's ctx).
 * @param options - profile name, home, port, extra patches, and whether a
 *   webserver is required.
 * @returns a {@link DshHost} handle.
 */
async function mountProfile(ctx: Context, opts: MountProfileOptions): Promise<DshHost> {
  const { home, port, prepare, logDir, logLevel, profileName, extraPatches, requireWebServer } = opts
  // The DSH runtime module handle: preferred from an injected runtime. The
  // package-closure fallback below is a DEV-ONLY seam (B-01) — every production
  // mount call site (CLI serve/web, TUI, Desktop sidecar) injects the
  // closure-resolved runtime via `DshHostOptions.runtime`; packaged hosts ship
  // without `@deepseek-ai/*` in their own closure and MUST never reach this
  // fallback.
  const runtime = opts.runtime ?? createPackageDshRuntimeApi()
  // dsh runtime isolation (DESIGN-dsh.md#dependency-closure-and-runtime-ownership): every dsh engine runtime byte
  // (settings/sessions/storages/credentials/.../home-patch) lands under
  // `$WOPAL_HOME/dsh/home`, NOT `~/.dsh`. Done via pure config injection —
  // this mount never reads `process.env.DSH_HOME` for its own paths. When
  // the caller omits `home`, fall
  // back to the standard `$WOPAL_HOME/dsh` so isolation still holds.
  const dshRoot = home ?? join(process.env.WOPAL_HOME ?? join(homedir(), ".wopal"), "dsh")
  // The DSH home (100% official layout) derived from the territory root: both
  // official resolution paths (A-class config injection and B-class env reads)
  // converge there.
  const homeDir = dshHomeDirOf(dshRoot)
  if (profileName === WEB_PROFILE_NAME) {
    const legacy = ["settings.yaml", "settings.yml"].find((name) => existsSync(join(homeDir, name)))
    if (legacy) {
      throw new Error(
        "Legacy DSH settings require migration before Web startup: " +
          join(homeDir, legacy) +
          ". Back up this file, retain it outside the active home, and configure profiles/web/cordis.patch.yml through the new settings UI.",
      )
    }
  }
  const pluginActivation = profileName === WEB_PROFILE_NAME ? createPluginActivation() : undefined
  // Profile patch rows that give the dsh plugins that read `config.dshHome`
  // (via `resolveDshHome(config.dshHome)`) an explicit home rooted at the
  // DSH home. These rows REPLACE each plugin's whole config, so any non-home
  // fields the base bundle sets (e.g. agent-instructions `maxBytes`) are
  // restated here.
  //
  // Two plugins are genuine exceptions (B-02) that resolve the anonymous-user-id
  // and/or the upload index via `resolveDshHome()` with NO configurable home
  // seam and no schema-exposed path (verified against the plugin source):
  //   - llm-deepseek: `getOrCreateAnonymousUserId()` + `~/.dsh/llm-deepseek/files-v3.json`
  //   - session-telemetry-otel: `getOrCreateAnonymousUserId()` at
  //     `~/.dsh/.anonymous-user-id` when telemetry is enabled (it can be turned
  //     on by an inherited `DSH_TELEMETRY_MODE` env, not just the default
  //     DISABLED).
  // `resolveDshHome()` falls back to `~/.dsh` when `DSH_HOME` is unset. The
  // host sets `DSH_HOME=$WOPAL_HOME/dsh/home` at process launch
  // (dev.sh / Desktop sidecar, constraint #10 2026-09-05 revision), so an
  // env-resolving plugin lands in the DSH home too — both resolution paths
  // agree. These two still stay DISABLED until their env-resolution paths
  // are re-verified against the live env — re-enable only after confirming
  // every write lands inside the home.
  // The dsh installation anchor: resolve the @deepseek-ai/dsh package.json
  // from this host package so loadProfile finds the bundle layers in the
  // host's node_modules closure. Desktop packaged mode overrides it to the
  // materialised closure copy under $WOPAL_HOME/dsh because require.resolve cannot
  // reach the resource directory from the bundled sidecar. The realpath is used
  // so profile resolution and the loader's node_modules walk reach the full
  // installed closure even when the anchor path is a symlink (pnpm layout,
  // test fixtures); for a real materialised closure it is a no-op.
  const installAnchor = realpathSync(opts.installAnchor ?? require.resolve("@deepseek-ai/dsh/package.json"))
  const officialHmr = profileName === WEB_PROFILE_NAME && supportsOfficialHmr(installAnchor)
  if (profileName === WEB_PROFILE_NAME && opts.disablePtcRuntime !== true) installBunNodeModuleCompatibility()
  installBunSubprocessCompatibility()
  const webNodeExecutable =
    profileName === WEB_PROFILE_NAME
      ? process.versions.electron
        ? process.execPath
        : managedNodePaths({ wopalHome: dirname(dshRoot) }).executable
      : undefined

  const { createRuntimeResolution } = runtime.appBoot
  const coreBundles = profileName === WEB_PROFILE_NAME ? ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app"] : []
  const loadProfile = (...args: Parameters<typeof runtime.appBoot.loadProfile>) => {
    const loaded = runtime.appBoot.loadProfile(...args)
    const skipped = new Map(loaded.skippedBundles.map((bundle) => [bundle.packageName, bundle.reason]))
    const loadedLayers = new Set(loaded.layers.map((layer) => layer.packageName))
    const coreFailures = coreBundles.flatMap((packageName) => {
      const reason = skipped.get(packageName)
      if (reason !== undefined) return [packageName + ": " + reason]
      if (!loadedLayers.has(packageName)) return [packageName + ": missing from loaded layers"]
      return []
    })
    if (coreFailures.length > 0) {
      throw new Error("DSH core bundles could not load: " + coreFailures.join("; "))
    }
    for (const { packageName, reason } of loaded.skippedBundles) {
      if (coreBundles.includes(packageName)) continue
      ctx.logger.warn("DSH extension bundle skipped", { packageName, reason })
    }
    return loaded
  }
  // The dsh-plugins log Exporter is registered before any plugin mounts, so
  // every dsh plugin's ctx.logger output lands in this profile's dedicated
  // file (`dsh-plugins-<profile>.log`; the single naming point lives in
  // runtime/log.ts). The Exporter is auto-disposed with the host fiber (zero
  // manual cleanup). The closure-resolved runtime is injected so the exporter
  // never falls back to the host package closure on packaged hosts (B-01).
  if (logDir) {
    const logFile = join(logDir, dshPluginLogFileName(profileName))
    const write = createDshLogWriter({ logFile })
    const exporter = createCordisLogExporter({
      logFile,
      // Plugin DEBUG/INFO messages include normal lifecycle chatter. A long-
      // lived host such as `serve` must not append all of it by default; an
      // explicit host log level can still opt in when diagnosing a plugin.
      minLevel: opts.getLogLevel ?? logLevel ?? "WARN",
      profile: profileName,
      runtime,
      write: (line) => {
        try {
          write(line)
        } catch {
          // Log write failures must never break the dsh mount.
        }
      },
    })
    ctx.logger.exporter(exporter)
  }

  // Link the profiles/node_modules fallback in the (possibly temp) home so the
  // profile's plugin rows resolve against this installation's dependency
  // closure (matches how the dsh launcher boots a profile). rc.1 API: an
  // options object + async (was `(anchor, home?)` sync in rc.2).
  // Resolution is projected after profile initialization below.
  // Plugin supply chain heal (D-05): one symlink per installed user plugin
  // under the same profiles/node_modules fallback, so a bare plugin-layer
  // name resolves by parent-walk. Self-owned — the official closure heal is
  // untouched; this only adds the user install area's links.
  // User entities are resolved from their own profile, never a sibling.

  // Profile files are prepared before activation under exclusive Home ownership.
  // A running container is verification-only and must never backfill them.
  assertDshProfileResourcesReady(dshRoot, profileName)

  // Load the profile (bundle layers + user patch layer).
  const profile = loadProfile("ellamaka", profileName, installAnchor, homeDir)
  const builtinLayers = (): { packageName: string; patches: unknown[] }[] =>
    profileName === TOOLS_PROFILE_NAME ? [{ packageName: TOOLS_BUILTIN_LAYER_NAME, patches: toolsBasePatches() }] : []
  const userPatches = readUserPatchLayer(dshRoot, profileName)
  const homePatchPath = join(homeDir, runtime.appBoot.PROFILE_PATCH_FILENAME)
  const userHomePatches = () => runtime.appBoot.loadOptionalPatches("ellamaka", homePatchPath) ?? []
  // Home rows target entries by id. The standalone tools composition contains
  // only the entries it declares, so host rows for dsh-base services are not
  // applied there (official patch loading warns on every absent id).
  const homePatches = applicableHomePatches(homeDir, [
    ...builtinLayers().flatMap((layer) => layer.patches as Record<string, unknown>[]),
    ...profile.layers.flatMap((layer) => layer.patches as Record<string, unknown>[]),
    ...(userPatches as Record<string, unknown>[]),
    ...userHomePatches(),
    ...extraPatches,
  ])
  // The plugin layer (D-04): composed from the store — the single source of
  // truth — so boot and hot reload share one composition (D-03). Store order
  // is layer order; profiles never carry a bundles manifest for plugins.
  // Bare names resolve at this composition point (B1 拆雷): Bridge-owned rows
  // reach the Loader as absolute file:// URLs (closure -> profiles order).
  // The full patch stack (built-in base / official bundle layers -> user -> extras -> home),
  // composed by the ONE function the hot replay also calls (rook B-01): boot
  // and hot reload are the same composition. EVERY manifest bundle — official
  // or user plugin — is an official loadProfile layer (full official parse);
  // bare names inside the layers resolve to file:// URLs here (B1 拆雷).
  const stackContext: DshPluginStackContext = {
    // A closure over the official loader: a hot replay recomposes FRESH so a
    // plugin installed after boot mounts on the next replay (official
    // reconcilePlugins semantics). `web` preserves bare specifiers so boot,
    // `dsh-hmr`, `dsh-config-editor`, and `dsh-client-modules` agree on entry
    // names; non-web profiles resolve user bundle names to file:// URLs.
    profileLayers: (): { packageName: string; patches: unknown[] }[] => [
      ...builtinLayers(),
      ...prepareProfileBundleLayers(
        profileName,
        loadProfile("ellamaka", profileName, installAnchor, homeDir).layers.map((layer) => ({
          packageName: layer.packageName,
          patches: layer.patches,
        })),
        { installAnchor, dshRoot },
      ),
    ],
    userPatches,
    userHomePatches,
    extraPatches,
    homePatches,
  }
  stackContext.hostPatches = (input) =>
    profileCapabilityPatches(
      profileName,
      runtime.appBoot.composeEntries([input as PatchOptions[]]),
      opts.disablePtcRuntime === true,
      webNodeExecutable,
      officialHmr,
    )
  const patches = composeFullPatchStack(stackContext)
  const rootConfig = join(profile.dir, "cordis.yml")

  // Replay the dsh boot() sequence on the host context (single container).
  ctx.baseUrl = pathToFileURL(dirname(rootConfig)).href + "/"
  // Override the ctx-injected `dshHomePath` so `!!js dshHomePath('sessions')`
  // (etc.) expressions in the bundle patch layers resolve under the DSH home
  // — the default resolver reads `$DSH_HOME`/`~/.dsh` (DESIGN-dsh.md
  // A-type); the host sets `DSH_HOME` to this same home dir at launch, so
  // both resolution paths agree.
  ctx.provide("dshHomePath", (...segments: string[]) => join(homeDir, ...segments))

  // Resolve bundled pnpm@11.28.5 + managed/Electron Node for DSH's official
  // `plugin-manager` (`ProfileContext.packageManager`), replacing the removed
  // 0.2.2-rc.3 `desktopPnpm`/`desktopProfiles` worker seam.
  const wopalHome = dirname(dshRoot)
  let packageManager: ProfilePnpmInvocation | undefined
  if (profileName === WEB_PROFILE_NAME) {
    try {
      const pnpm = await prepareManagedPnpm({
        wopalHome,
        pnpmDir: opts.pnpmDir ?? process.env["ELLAMAKA_DSH_PNPM_DIR"],
      })
      const effectiveNode = webNodeExecutable && existsSync(webNodeExecutable) ? webNodeExecutable : process.execPath
      packageManager = buildManagedPnpmInvocation({
        wopalHome,
        nodeExecutable: effectiveNode,
        pnpmMjsPath: pnpm.pnpmMjs,
        usesElectronNode: Boolean(process.versions.electron),
      })
    } catch (error) {
      ctx.logger.warn(error instanceof Error ? error : new Error(String(error)))
    }
  }

  // Write a process-scoped overlay file for `ProfileContext.overlayPaths` on
  // `web` mounts so both official HMR (`dsh-hmr`) AND `dsh-config-editor`
  // (`readProfilePatches`) preserve Ellamaka's extra/home/host patches across
  // settings edits and hot recompositions (preventing webserver/hmr/credentials
  // from reverting to upstream defaults or touching `~/.dsh`).
  let overlayFile: string | undefined
  if (profileName === WEB_PROFILE_NAME) {
    const baseLayers = [
      ...builtinLayers().flatMap((layer) => layer.patches),
      ...profile.layers.flatMap((layer) => layer.patches),
      ...userPatches,
      ...userHomePatches(),
      ...extraPatches,
      ...homePatches,
    ]
    const hostOverlays = [
      ...extraPatches,
      ...homePatches,
      ...((stackContext.hostPatches?.(baseLayers) ?? []) as Record<string, unknown>[]),
    ]
    overlayFile = join(tmpdir(), `ellamaka-dsh-overlay-${process.pid}-${randomUUID()}.yml`)
    writeFileSync(overlayFile, stringifyYaml(hostOverlays))
  }
  const cleanupOverlayFile = () => {
    if (overlayFile) {
      rmSync(overlayFile, { force: true })
      overlayFile = undefined
    }
  }

  const appReady = officialHmr ? createAppReady() : undefined
  if (appReady) ctx.provide("appReady", appReady.service)
  const resolution = await createRuntimeResolution({ installAnchor, profile, home: homeDir })
  const bundlePlugins = (
    resolution as { bundlePlugins?: readonly { readonly name: string; readonly bundleDir: string }[] }
  ).bundlePlugins
  ctx.provide("profileContext", {
    name: profileName,
    dir: profile.dir,
    patchPath: profile.patchPath,
    installAnchor,
    cwd: process.cwd(),
    home: homeDir,
    startedBundles: profile.layers.map((layer) => layer.packageName),
    overlayPaths: overlayFile ? [overlayFile] : [],
    ...(packageManager ? { packageManager } : {}),
    ...(bundlePlugins ? { bundlePlugins } : {}),
    telemetryDisabledEnv: "1",
  })
  projectRuntimePackages(resolution)
  await ctx.registry.plugin(
    createProfilePackages(runtime.appBoot.PluginPackages, { installAnchor, dir: profile.dir, bundlePlugins }),
    {},
  )
  let validateHmr: (() => Promise<void>) | undefined
  ctx.provide("ellamakaPluginModuleAdapter", (specifier: string, module: unknown) => {
    if (specifier === "@deepseek-ai/dsh-plugin-manager") {
      const namespace = module as typeof import("@deepseek-ai/dsh-plugin-manager")
      const Manager = createProfilePluginManager(namespace.PluginManager, {
        installAnchor,
        dir: profile.dir,
        bundlePlugins,
      })
      return { ...namespace, default: Manager, PluginManager: Manager }
    }
    if (specifier === "@deepseek-ai/dsh-hmr" && officialHmr) {
      const namespace = module as typeof import("@deepseek-ai/dsh-hmr")
      const ValidatedHmr = createValidatedHmr(
        namespace.default,
        ctx,
        rootConfig,
        () => validateHmr?.() ?? Promise.resolve(),
      )
      return { ...namespace, default: ValidatedHmr }
    }
    return module
  })
  const loaderFiber = await ctx.registry.plugin(runtime.pluginLoader)
  const loaderModule = createRequire(installAnchor)("@deepseek-ai/cordis-plugin-loader")
  installProfileModuleRouting(loaderModule.EntryTree.prototype)
  // B1 拆雷 (DESIGN-dsh.md 「Bun 下不伪造 loader.internal（拆雷）」): the
  // Bridge no longer injects a fake `loader.internal` when the runtime
  // provides none — the fake object fooled the official hmr capability guard
  // into misusing Node-private loader APIs and was the rc.2 incident's
  // breeding ground. Under bun `ModuleLoader.fromInternal()` returns
  // undefined; `installProfileModuleRouting` routes bare profile specifiers on
  // `EntryTree.prototype.import` across both Electron and Bun, while non-web
  // profiles (`ellamaka-tools`) also resolve user bundle rows at composition
  // time (`resolveUserBundleNames`).
  // Intrinsic host setup: the launch environment snapshot and the cmdline
  // service (--port) that the web-startup plugin reads to bind the webserver.
  const { DSH_LAUNCH_ENVIRONMENT_KEY, createLaunchEnvironmentSnapshot } = runtime.launchEnv
  ctx.provide(
    DSH_LAUNCH_ENVIRONMENT_KEY,
    createLaunchEnvironmentSnapshot([{ source: "process", values: process.env as Record<string, string> }]),
  )
  // `--no-open` keeps the dsh web UI from launching the default browser: the
  // Workbench embeds the dsh surface in an iframe, so an external tab is noise.
  const trustedHostArgs = (opts.trustedHosts ?? []).flatMap((host) => ["--trusted-host", host])
  runtime.cmdline.provideCmdline(ctx, {
    args: ["--port", String(port), "--no-open", ...trustedHostArgs],
    exit: () => {},
  })
  // In virtual mode, the VirtualWebServer is constructed before the Loader
  // mounts (its Service constructor registers it as `webServer`), so the
  // official web plugins register their routes against it instead of a real
  // socket. The official `webserver` entry is disabled via extraPatches.
  await prepare?.(ctx)
  await installElectronSubprocess(ctx, installAnchor)
  // In 0.3.0-rc.1, `working-directory` injects `sessionProjections` which
  // injects `sessionData`. Supply a minimal in-memory `SessionDataService` for
  // the session-free `ellamaka-tools` container without mounting `sessions` or
  // `agents`.
  if (profileName === TOOLS_PROFILE_NAME) {
    const sessionDataMod = createRequire(installAnchor)(
      "@deepseek-ai/dsh-session-data",
    ) as typeof import("@deepseek-ai/dsh-session-data")
    const { SessionDataService } = sessionDataMod
    class ToolsSessionDataService extends SessionDataService {
      protected override async createData(): Promise<never> {
        throw new Error("ellamaka-tools: session persistence is disabled in the session-free tools container")
      }
      override async open(): Promise<never> {
        throw new Error("ellamaka-tools: session persistence is disabled in the session-free tools container")
      }
    }
    await ctx.registry.plugin(ToolsSessionDataService)
  }
  // Profile routing resolves every package against the closure or its owning
  // profile before the official loader imports it. Do not select the official
  // HostResolvedRootInclude: its Node-only override bypasses EntryTree.import
  // and would send profile-local packages straight to the closure's loader.
  // The root include's YAML file is a synthetic anchor, not user config: the
  // loader writes the composed tree back into it on every mount/update. Reset
  // it immediately before each mount so a replayed composition never stacks on
  // top of a stale one. This targets the NEW container only — a running engine
  // keeps its own already-parsed tree in memory.
  writeFileSync(rootConfig, "[]\n")
  const includeEntry = await runtime.appBoot.mountRootInclude(
    ctx as unknown as Parameters<typeof runtime.appBoot.mountRootInclude>[0],
    rootConfig,
    patches as Parameters<typeof runtime.appBoot.mountRootInclude>[2],
  )
  await ctx.get("loader")?.await()
  if (ctx.get("loader") === undefined || includeEntry === undefined) {
    throw new Error("ellamaka-cordis: dsh boot did not provide a loader service")
  }
  if (profileName === WEB_PROFILE_NAME && opts.gateway) {
    const gatewayLlm = createRequire(installAnchor)("@deepseek-ai/dsh-llm") as typeof import("@deepseek-ai/dsh-llm")
    await ctx.registry.plugin(createGatewayHostPlugin(gatewayLlm, opts.gateway))
  }
  // Activation audit: in fail-closed mode the official optional-entry warnings
  // are captured instead of falling through to stderr, and ANY inactive entry
  // fails the mount (a half-activated tools container projects broken tools).
  // The audit diagnostic text is embedded so the host surfaces the exact
  // entries that did not activate.
  const auditDiagnostics: string[] = []
  const auditWarn = opts.activationAudit === "fail-closed" ? (line: string) => auditDiagnostics.push(line) : undefined
  await auditStartupEntries(runtime, ctx, auditWarn)
  if (opts.activationAudit === "fail-closed" && auditDiagnostics.length > 0) {
    const loader = ctx.get("loader")
    if (loader !== undefined) {
      try {
        loader.remove(includeEntry.id)
      } catch {
        // Best-effort; the failure below is the outcome that matters.
      }
    }
    await loaderFiber.dispose().catch(() => undefined)
    cleanupOverlayFile()
    throw new Error(
      `DSH ${profileName} container activation incomplete; degrading to no sandbox:\n${auditDiagnostics.join("\n")}`,
    )
  }

  const validate = async () => {
    await ctx.get("loader")?.await()
    if (opts.activationAudit === "fail-closed") {
      await assertDshActivationComplete(runtime, ctx, profileName)
    } else {
      await auditStartupEntries(runtime, ctx)
    }
    // Native tools use the RC.3 native executor, not the Web-only PTC worker.
    if (profileName === WEB_PROFILE_NAME && opts.disablePtcRuntime !== true) await verifyDshPtcBinding(ctx)
    if (profileName === TOOLS_PROFILE_NAME) {
      verifyDshToolsRegistered((name) => ctx.get(name, false) as { getAll(): readonly { name: string }[] } | undefined)
      if (ctx.get("sessions", false) || ctx.get("agents", false))
        throw new Error("DSH tool profile activated Session lifecycle")
    } else {
      const registry: unknown = ctx.get("agentPresets", false)
      if (
        !ctx.get("configEditor", false) ||
        typeof registry !== "object" ||
        registry === null ||
        !("acquireScope" in registry) ||
        typeof registry.acquireScope !== "function"
      )
        throw new Error("DSH web profile configuration services unavailable")
      // Readiness is about the shipped Web surface, not the user's persisted
      // default. A removed/incompatible optional preset must remain visible
      // as a broken choice in the Web UI instead of taking down that UI.
      const lease = await registry.acquireScope("standard")
      await lease[Symbol.asyncDispose]()
    }
  }
  validateHmr = validate
  try {
    await validate()
  } catch (error) {
    const loader = ctx.get("loader")
    if (loader !== undefined) {
      try {
        loader.remove(includeEntry.id)
      } catch {
        // Candidate cleanup is best-effort; preserve the readiness failure.
      }
    }
    await loaderFiber.dispose().catch(() => undefined)
    cleanupOverlayFile()
    throw error
  }
  const containers: DshPluginContainer[] = [
    {
      profile: profileName,
      ctx,
      includeEntry,
      stackContext,
    },
  ]
  const reconcileProfile = async (requiredIds: readonly string[] = []) => {
    const patches = composeFullPatchStack({ ...stackContext, userPatches: readUserPatchLayer(dshRoot, profileName) })
    const result = await runtime.appBoot.recomposeProfile(
      ctx as unknown as Parameters<typeof runtime.appBoot.recomposeProfile>[0],
      patches as Parameters<typeof runtime.appBoot.recomposeProfile>[1],
      "ellamaka",
      { requiredIds },
    )
    return { ...result, pending: [] }
  }
  const bunHmr = officialHmr
    ? undefined
    : createBunHmr({
        containers,
        ctx,
        installAnchor,
        afterApply: validate,
        reconcileProfile,
        logger: {
          info: (message, extra) => ctx.logger.info(message, extra),
          warn: (message, extra) => ctx.logger.warn(message, extra),
          error: (message, extra) => ctx.logger.error(message, extra),
        },
      })
  const watchDisposers: (() => Promise<void>)[] = []
  const dispose = async () => {
    try {
      for (const stop of watchDisposers) await stop()
    } catch (error) {
      ctx.logger.warn(error)
    }
    try {
      await bunHmr?.stop()
    } finally {
      try {
        ctx.get("loader")?.remove(includeEntry.id)
      } finally {
        await loaderFiber.dispose()
        cleanupOverlayFile()
      }
    }
  }

  const webServer = requireWebServer ? ctx.get("webServer") : undefined
  try {
    await bunHmr?.mount()
    const officialHmrService = officialHmr ? ctx.get("hmr") : undefined
    if (officialHmr && !officialHmrService) throw new Error("DSH official HMR service did not mount")
    if (requireWebServer && !webServer) {
      throw new Error("ellamaka-cordis: dsh boot did not provide a webServer service")
    }
    const hmr = officialHmrService ?? bunHmr!
    const refresh = async () => {
      const { warnings, restartReason, pending } = await hmr.reconcileProfile()
      for (const warning of warnings) ctx.logger.warn(warning)
      if (restartReason) throw new Error("DSH profile configuration requires a restart: " + restartReason)
      if (pending.length > 0) {
        throw new Error("DSH module changes require a restart: " + pending.map(({ url }) => url).join(", "))
      }
    }
    if (bunHmr) {
      for (const file of [profile.patchPath, join(profile.dir, "package.json"), homePatchPath]) {
        watchDisposers.push(await bunHmr.watchConfig(file, refresh))
      }
    }
    // The market receives the owning container's replay result, so it does
    // not fall back to a second, temporary Loader tree.
    pluginActivation?.bind(async () => {
      try {
        await hmr.runExclusive(refresh)
        return { ok: true }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    })
    appReady?.commit()
  } catch (error) {
    await dispose().catch((cleanupError: unknown) => ctx.logger.error(cleanupError))
    throw error
  }

  if (!webServer) {
    return { ctx, includeEntry, stackContext, pluginActivation, hmrMode: officialHmr ? "official" : "adapter", dispose }
  }
  const boundPort = webServer.port
  return {
    port: boundPort,
    url: `http://127.0.0.1:${boundPort}`,
    ctx,
    includeEntry,
    stackContext,
    pluginActivation,
    hmrMode: officialHmr ? "official" : "adapter",
    dispose,
  }
}

/**
 * Mount the dsh web engine virtually onto an existing cordis context.
 *
 * Loads the `web` profile (dsh-base + dsh-web-app) and provides a
 * {@link VirtualWebServer} so the official web plugins register their routes
 * against it instead of a second listening socket. The official `webserver`
 * entry is disabled; `web-runtime`'s root-path URL printing and shell/prompt
 * injection are closed (the iframe serves under `/dsh`, so a root-path URL
 * would be a wrong entry point). `web-startup` and `provideCmdline` stay so
 * the port and trust judgement keep reading the Ellamaka public listener.
 *
 * @param ctx - the host cordis context (e.g. a CordisHub's ctx).
 * @param options - home, port, and optional prepare hook.
 * @returns a {@link DshWebHost} handle.
 */
export async function mountDshWeb(ctx: Context, opts: DshHostOptions): Promise<DshWebHost> {
  const runtime = opts.runtime ?? createPackageDshRuntimeApi()
  // Resolve home once so mountProfile and the agent-presets user root agree.
  const dshRoot = opts.home ?? join(process.env.WOPAL_HOME ?? join(homedir(), ".wopal"), "dsh")
  const virtualWebServer = new VirtualWebServer(ctx, { host: "127.0.0.1", port: opts.port, runtime })
  let host: Awaited<ReturnType<typeof mountProfile>>
  try {
    host = await mountProfile(ctx, {
      ...opts,
      home: dshRoot,
      profileName: WEB_PROFILE_NAME,
      requireWebServer: true,
      virtualWebServer,
      extraPatches: webExtraPatches({
        trustedHosts: opts.trustedHosts,
        extraPatches: opts.extraPatches,
      }),
    })
  } catch (error) {
    virtualWebServer.dispose()
    throw error
  }
  // Register the DSH iframe prefix adaptation as the last index tap: rewrite
  // static asset URLs to /dsh and inject the browser fetch/WebSocket/
  // EventSource adapter as a real <script> node (a bare text splice into
  // </head> would not execute). frontend-static renders the index through
  // applyIndexTaps, so this runs after the official taps.
  virtualWebServer.tapIndex((html) => {
    const rewritten = virtualWebServer.rewriteIndex(html)
    const script = `<script>${virtualWebServer.iframeAdapterScript()}</script>`
    return rewritten.replace("</head>", `${script}</head>`)
  })
  return {
    mountPath: DSH_MOUNT_PREFIX,
    webServer: virtualWebServer,
    ctx: host.ctx!,
    includeEntry: host.includeEntry!,
    stackContext: host.stackContext!,
    pluginActivation: host.pluginActivation,
    hmrMode: host.hmrMode ?? "adapter",
    get authenticatedPath(): string {
      // In 0.3.0-rc.1, `@deepseek-ai/dsh-host-authentication-token` mints the
      // launch token and publishes the entry URL on `webserver/entry-url`.
      const entries = virtualWebServer.collectEntryUrls("http://dsh.invalid")
      const entry = entries.find((item) => item.url.includes("token=")) ?? entries[0]
      if (entry === undefined) {
        throw new Error("ellamaka-cordis: dsh web profile did not contribute an authenticated entry URL")
      }
      const url = new URL(entry.url)
      url.pathname = `${DSH_MOUNT_PREFIX}/`
      return url.search ? `${url.pathname}${url.search}` : url.pathname
    },
    // Dispose the VirtualWebServer first (closes every upgrade socket it
    // dispatched, per DESIGN-dsh.md item 10) before unmounting the
    // Loader, so Node closeAllConnections() does not strand raw WebSockets.
    dispose: async () => {
      virtualWebServer.dispose()
      await host.dispose()
    },
  }
}

/**
 * Mount the tool-container profile onto an existing cordis context.
 *
 * A dedicated dsh profile for ellamaka's direct tool adoption: same
 * {@link mountProfile} boot sequence, but the entry list comes from the
 * `ellamaka-tools` profile (dsh-base bundles) whose user-owned patch layer
 * disables the agent-loop-only plugins. Tools execute with a lightweight
 * per-call context — no live dsh sessions, no checkpoint flush.
 *
 * @param ctx - the host cordis context.
 * @param options - home, port, and optional prepare hook.
 * @returns a {@link DshHost} handle.
 */
export async function mountDshTools(ctx: Context, opts: DshHostOptions): Promise<DshToolsHost> {
  const host = await mountProfile(ctx, {
    ...opts,
    profileName: TOOLS_PROFILE_NAME,
    requireWebServer: false,
    // Fail closed: the tools container IS the host-facing
    // capability surface; optional entries failing silently would project
    // broken tools. Any inactive entry fails the mount.
    activationAudit: "fail-closed",
    extraPatches: toolsExtraPatches({ extraPatches: opts.extraPatches }),
  })
  return { ...host, ctx, includeEntry: host.includeEntry!, stackContext: host.stackContext! }
}

/**
 * Boot the dsh web engine on a fresh context (standalone use, tests).
 *
 * Convenience wrapper around {@link mountDshWeb} that owns the container:
 * dispose tears the whole context down.
 */
export async function bootDshWeb(opts: DshHostOptions): Promise<DshWebHost> {
  const runtime = opts.runtime ?? createPackageDshRuntimeApi()
  const ctx = new runtime.cordis.Context()
  let host: Awaited<ReturnType<typeof mountDshWeb>>
  try {
    host = await mountDshWeb(ctx, opts)
  } catch (error) {
    await ctx.fiber.dispose()
    throw error
  }
  return {
    mountPath: host.mountPath,
    webServer: host.webServer,
    ctx: host.ctx!,
    includeEntry: host.includeEntry!,
    stackContext: host.stackContext!,
    pluginActivation: host.pluginActivation,
    hmrMode: host.hmrMode ?? "adapter",
    get authenticatedPath() {
      return host.authenticatedPath
    },
    dispose: async () => {
      await host.dispose()
      await ctx.fiber.dispose()
    },
  }
}

/**
 * Boot the ellamaka-tools profile on a fresh context (standalone use,
 * desktop sidecar).
 *
 * Convenience wrapper around {@link mountDshTools} that owns the container.
 * The context itself is returned in the handle so the caller can expose it
 * (e.g. `globalThis.__ellamakaDshContainer`) — the tool container has no
 * webserver, its services reach the adapter through direct object access.
 */
export interface DshToolsHost extends DshHost {
  /** The cordis context backing the tool container. */
  readonly ctx: Context
  /** The root include entry the boot composition mounted. */
  readonly includeEntry: Entry
  /** The full boot patch-stack context (hot replay input, rook B-01). */
  readonly stackContext: DshPluginStackContext
}

export async function bootDshTools(opts: DshHostOptions): Promise<DshToolsHost> {
  const runtime = opts.runtime ?? createPackageDshRuntimeApi()
  const ctx = new runtime.cordis.Context()
  let host: Awaited<ReturnType<typeof mountDshTools>>
  try {
    host = await mountDshTools(ctx, opts)
  } catch (error) {
    await ctx.fiber.dispose()
    throw error
  }
  return {
    port: host.port,
    url: host.url,
    ctx,
    includeEntry: host.includeEntry!,
    stackContext: host.stackContext!,
    dispose: async () => {
      await host.dispose()
      await ctx.fiber.dispose()
    },
  }
}
