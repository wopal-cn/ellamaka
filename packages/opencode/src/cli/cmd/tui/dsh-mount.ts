import { Global } from "@wopal/ellamaka-core/global"
import * as Log from "@wopal/ellamaka-core/util/log"
import { join } from "node:path"
import { GlobalBus } from "@/bus/global"
import {
  DEFAULT_DSH_RUNTIME_MANIFEST,
  acquireDshHomeRuntimeAccess,
  dshVersionForManifest,
  formatDshFailureMessage,
  resolveInstallAnchor,
  toDshLogLevel,
} from "@wopal/ellamaka-cordis/runtime"
import { createDshRuntimeApi } from "@wopal/ellamaka-cordis/runtime/loader"
import { setDshStatus } from "@/workbench/dsh-status"
import { prepareDshHost } from "@/core/preparation"
import { trackDshToolsInitialization } from "@wopal/ellamaka-cordis/dsh-adapter/host"

const CONTAINER_KEY = "__ellamakaDshContainer"

export interface DshMountOptions {
  /** The wopal home (`$WOPAL_HOME`); the dsh home derives as `<home>/dsh`. */
  wopalHome?: string
  /** Plugin-log directory; each profile derives `dsh-plugins-<profile>.log`. */
  logDir?: string
  /** Path to the dedicated DSH runtime-manager log file. */
  runtimeLogFile?: string
  /** The operator confirmed the one-time adoption of an unversioned Home. */
  legacyAdoptionConfirmed?: boolean
}

export interface DshMountHandle {
  dispose(): Promise<void>
}

/**
 * Mount the dsh tool container for the in-process TUI.
 *
 * The TUI has no iframe surface, so it mounts only the tool container
 * (ellamaka-tools profile, agent-loop plugins disabled) and exposes it on
 * `globalThis.__ellamakaDshContainer` for the dsh-adapter plugin. Tools then
 * execute with a lightweight per-call context — no live dsh sessions.
 *
 * Assembly (DESIGN-dsh.md#dependency-closure-and-runtime-ownership): the unified Runtime Manager gates on
 * `ELLAMAKA_DSH_TOOLS` (`=0` → tools disabled with zero DSH file access) and is
 * called unconditionally; `ready` mounts the tool container with the closure
 * runtime injected; `disabled`/`degraded` return `undefined` and the TUI runs
 * untouched.
 */
/**
 * Preparation-state failure (pending legacy adoption, closure failure, busy
 * Home) must be visible and must never stop the session.
 */
function reportDshPreparationFailure(preparation: Awaited<ReturnType<typeof prepareDshHost>>): void {
  if (preparation.status !== "degraded") return
  const reason = preparation.preparation?.reason
  if (!reason) return
  Log.Default.warn("dsh tools unavailable", { reason })
  GlobalBus.emit("event", {
    directory: "global",
    payload: {
      type: "tui.toast.show",
      properties: {
        title: "dsh tools unavailable",
        message:
          reason === "DSH_HOME_LEGACY_ADOPTION_REQUIRED"
            ? "An existing DSH Home needs a one-time adoption. Restart the TUI and confirm the prompt to finish it. Until then tools run without the sandbox."
            : formatDshFailureMessage(reason),
        variant: "error",
        duration: 10000,
      },
    },
  })
}

export function mountDshIfEnabled(opts: DshMountOptions = {}): Promise<DshMountHandle | undefined> {
  return trackDshToolsInitialization(mountDshIfEnabledImpl(opts))
}

async function mountDshIfEnabledImpl(opts: DshMountOptions): Promise<DshMountHandle | undefined> {
  const wopalHome = opts.wopalHome ?? Global.Path.wopalHome
  // The plugin-log directory (the tool profile derives its own file inside the
  // mount); the runtime manager keeps its single dedicated file.
  const logDir = opts.logDir ?? Global.Path.log
  const runtimeLogFile = opts.runtimeLogFile ?? join(logDir, "dsh-runtime.log")
  const manifest = DEFAULT_DSH_RUNTIME_MANIFEST
  const home = join(wopalHome, "dsh")
  const toolsEnabled = process.env.ELLAMAKA_DSH_TOOLS !== "0"
  setDshStatus("tools", toolsEnabled ? "preparing" : "disabled")

  const preparation = await prepareDshHost({
    wopalHome,
    runtimeLogFile,
    logLevel: toDshLogLevel(process.env.ELLAMAKA_LOG_LEVEL),
    print: process.argv.includes("--print-logs"),
    profiles: toolsEnabled ? ["ellamaka-tools"] : [],
    ...(opts.legacyAdoptionConfirmed ? { legacyAdoptionConfirmed: true } : {}),
  })
  reportDshPreparationFailure(preparation)
  if (preparation.status !== "prepared") {
    const status = preparation.status === "disabled" ? "disabled" : "degraded"
    setDshStatus("tools", status, status === "degraded" ? preparation.preparation?.reason : undefined)
    return undefined
  }

  // Runtime admission is separate from preparation. Hold this shared lease
  // for the whole lifetime of every in-process DSH Home consumer so a newer
  // closure cannot switch Home underneath live containers.
  const homeAccess = await acquireDshHomeRuntimeAccess({
    wopalHome,
    closureVersion: manifest.closureVersion,
    dshVersion: dshVersionForManifest(manifest),
  })
  if (!homeAccess.ok) {
    setDshStatus("tools", "degraded", homeAccess.reason)
    Log.Default.error("dsh home access denied", {
      reason: homeAccess.reason,
      homeVersion: homeAccess.homeVersion,
      closureVersion: manifest.closureVersion,
    })
    return undefined
  }

  // The environment mutation is deliberately after the manager kill-switch
  // and Home admission. ELLAMAKA_DSH_TOOLS=0 therefore performs zero DSH-specific
  // environment setup, filesystem access, network access or mounting.
  const previousDshHome = process.env.DSH_HOME
  const activeDshHome = join(home, "home")
  process.env.DSH_HOME = activeDshHome
  const restoreDshHome = () => {
    if (process.env.DSH_HOME !== activeDshHome) return
    if (previousDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousDshHome
  }

  const anchor = resolveInstallAnchor(wopalHome, manifest)

  // Degrade boundary (B-06): a broken closure must never crash the TUI host.
  // Load the closure runtime, then init+mount; any failure is logged, partial
  // resources are disposed, and the TUI keeps running with no dsh.
  type DshModule = typeof import("@wopal/ellamaka-cordis/dsh-web")
  type DshHubCtx = Parameters<DshModule["mountDshTools"]>[0]
  let hub: { ctx: DshHubCtx; dispose(): Promise<void> } | undefined
  try {
    const runtime = createDshRuntimeApi(anchor.path)
    const { CordisHub } = await import("@wopal/ellamaka-cordis")
    const { mountDshTools } = await import("@wopal/ellamaka-cordis/dsh-web")
    // The closure-resolved context is injected so the hub NEVER falls back to
    // the host package closure, which packaged builds do not carry (B-01).
    hub = new CordisHub(null, { context: new runtime.cordis.Context() })
    const host = await mountDshTools(hub.ctx, {
      home,
      port: 0,
      logDir,
      logLevel: toDshLogLevel(process.env.ELLAMAKA_LOG_LEVEL),
      installAnchor: anchor.path,
      runtime,
    })
    ;(globalThis as Record<string, unknown>)[CONTAINER_KEY] = hub.ctx

    // Plugin Runtime Service (D-02): the TUI hosts a single tool container;
    // the watcher replays store changes into it. A degraded watcher never
    // breaks the TUI.
    let pluginService: { stop(): Promise<void> } | undefined
    try {
      const { startDshPluginService } = await import("@wopal/ellamaka-cordis/plugins/runtime")
      // Structured logger (W-02 parity with serve): replay failures land in
      // the dsh-plugins log file. The console fallback would spray raw error
      // objects into the TUI surface and break the interface.
      const watcherLog = hub.ctx.logger("dsh-plugins")
      pluginService = startDshPluginService({
        home,
        containers: [
          { profile: "ellamaka-tools", ctx: hub.ctx, includeEntry: host.includeEntry, stackContext: host.stackContext },
        ],
        logger: {
          info: (message, extra) => watcherLog.info(message, extra),
          warn: (message, extra) => watcherLog.warn(message, extra),
          error: (message, extra) => watcherLog.error(message, extra),
        },
        // Surface replay failures in the TUI error area (toast) instead of a
        // bare console write: GlobalBus events reach the UI over the
        // /global/event SSE stream and render through TuiEvent.ToastShow
        // (same channel as worktree/global-lifecycle emits).
        onReplayError: (profile, error) => {
          GlobalBus.emit("event", {
            directory: "global",
            payload: {
              type: "tui.toast.show",
              properties: {
                title: "dsh plugin replay failed",
                message: `Profile "${profile}" keeps its last good state: ${error instanceof Error ? error.message : String(error)}`,
                variant: "error",
                duration: 8000,
              },
            },
          })
        },
      })
    } catch (error) {
      hub.ctx.logger("dsh-plugins").warn("plugin runtime service failed to start", {
        error: error instanceof Error ? error.message : String(error),
      })
    }

    setDshStatus("tools", "ready")
    return {
      dispose: async () => {
        try {
          setDshStatus("tools", "disabled")
          delete (globalThis as Record<string, unknown>)[CONTAINER_KEY]
          await pluginService?.stop()
          await host.dispose()
          await hub?.dispose()
        } finally {
          restoreDshHome()
          await homeAccess.lease.release()
        }
      },
    }
  } catch (error) {
    // Fail closed: a failed or half-activated tools container is
    // worthless to the TUI — the dsh-adapter would project broken tools from
    // it. Degrade fully to "no dsh": dispose everything, remove the container
    // handle, and report the DSH status as DISABLED (not "degraded", which
    // would suggest a partial dsh is still serving).
    setDshStatus("tools", "disabled")
    // Surface the mount failure through the TUI error area (toast) — a bare
    // console write would corrupt the interface — and keep a structured log
    // record for diagnosis.
    const detail = error instanceof Error ? error.message : String(error)
    Log.Default.error("dsh tool container mount failed — dsh disabled", {
      error: detail,
    })
    GlobalBus.emit("event", {
      directory: "global",
      payload: {
        type: "tui.toast.show",
        properties: {
          title: "dsh tools disabled",
          message: `The dsh tool container failed to activate; the TUI continues with native tools only: ${detail}`,
          variant: "error",
          duration: 8000,
        },
      },
    })
    try {
      await hub?.dispose()
    } catch {
      // Best-effort partial disposal; the TUI continues regardless.
    }
    delete (globalThis as Record<string, unknown>)[CONTAINER_KEY]
    restoreDshHome()
    await homeAccess.lease.release()
    return undefined
  }
}
