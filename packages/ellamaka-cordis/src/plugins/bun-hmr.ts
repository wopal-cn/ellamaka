import { AsyncLocalStorage } from "node:async_hooks"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { resolve } from "node:path"
import { watch } from "chokidar"
import type { Context } from "@deepseek-ai/cordis"
import type { ProfileReconciliation } from "@deepseek-ai/dsh-hmr"
import type { DshPluginContainer, DshPluginServiceLogger } from "./runtime.js"

type Dispose = () => Promise<void>
type WatchConfig = (
  ctx: Context,
  target: string,
  options: Record<string, never>,
  refresh: () => Promise<void>,
  inTransaction: () => boolean,
) => Promise<Dispose>

/** The structured logger seam (same shape the runtime service logs through). */
export type BunHmrLogger = DshPluginServiceLogger

/** Options for {@link createBunHmr}. */
export interface BunHmrOptions {
  /** The containers whose composition files the service replays into. */
  containers: DshPluginContainer[]
  /**
   * The container context the service mounts on (`ctx.provide("hmr", ...)`).
   * Generation replays reuse the containers' composition logic.
   */
  ctx?: Context
  /** Install anchor for the official Bun watcher. */
  installAnchor?: string
  /** Structured logger; defaults to a console-backed fallback. */
  logger?: BunHmrLogger
  /** Settle and validate the complete profile after a mutation or restoration. */
  afterApply?: () => Promise<void>
  reconcileProfile?: (requiredIds: readonly string[]) => Promise<ProfileReconciliation>
  /** A restoration failure invalidates the mount; the owner handles publication. */
  onFailedRestoration?: (error: unknown) => void
}

/** The Node fallback uses the existing host watcher while the Bun adapter uses DSH's exact-path watcher. */
async function watchNodeConfig(target: string, refresh: () => Promise<void>, logger: BunHmrLogger): Promise<Dispose> {
  const watcher = watch(target, { ignoreInitial: true, usePolling: true, interval: 250 })
  watcher.on("all", () => {
    void refresh()
  })
  watcher.on("error", (error) => {
    logger.error("config watcher failed", { file: target, error: String(error) })
  })
  try {
    await new Promise<void>((ready, reject) => {
      watcher.once("ready", ready)
      watcher.once("error", reject)
    })
  } catch (error) {
    await watcher.close()
    throw error
  }
  return () => watcher.close()
}

function readConfig(target: string): string | undefined {
  try {
    return readFileSync(target, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined
    throw error
  }
}

/** Console-backed fallback logger. */
function defaultLogger(): BunHmrLogger {
  return {
    info: (message, extra) => console.log(`[dsh-bun-hmr] ${message}`, extra ?? ""),
    warn: (message, extra) => console.warn(`[dsh-bun-hmr] ${message}`, extra ?? ""),
    error: (message, extra) => console.error(`[dsh-bun-hmr] ${message}`, extra ?? ""),
  }
}

/** Serialize host configuration mutations and preserve the last valid composition on failure. */
export function createBunHmr(options: BunHmrOptions): BunHmr {
  const containers = options.containers
  const logger = options.logger ?? defaultLogger()
  const registrations = new Map<string, Dispose>()
  let stopped = false
  let active = false
  const transaction = new AsyncLocalStorage<boolean>()
  let operations: Promise<void> = Promise.resolve()
  let stopping: Promise<void> | undefined
  const require = createRequire(options.installAnchor ?? import.meta.url)
  const watchFile = (target: string, refresh: () => Promise<void>) => {
    if (!process.versions.bun || !options.ctx) return watchNodeConfig(target, refresh, logger)
    const { watchConfig } = require("@deepseek-ai/dsh-hmr/src/watch-config.ts") as { watchConfig: WatchConfig }
    return watchConfig(options.ctx, target, {}, refresh, () => transaction.getStore() === true)
  }

  const service: BunHmr = {
    runExclusive<T>(operation: () => Promise<T>): Promise<T> {
      if (!active || stopped) {
        const error = new Error("dsh configuration HMR is inactive or stopped")
        Object.assign(error, { code: "INACTIVE_EFFECT" })
        return Promise.reject(error)
      }
      if (transaction.getStore()) return Promise.reject(new Error("nested profile configuration transaction"))
      const result = operations.then(() =>
        transaction.run(true, async () => {
          if (stopped) throw new Error("dsh configuration HMR is stopped")
          const snapshots = containers.map((container) => ({
            entry: container.includeEntry,
            config: (container.includeEntry as { options?: { config?: Record<string, unknown> } }).options?.config,
          }))
          try {
            const value = await operation()
            await options.afterApply?.()
            return value
          } catch (failure) {
            try {
              for (const snapshot of snapshots) {
                if (snapshot.config !== undefined) await snapshot.entry.update({ config: snapshot.config })
              }
              await options.afterApply?.()
            } catch (restoration) {
              const error = new AggregateError([failure, restoration], "profile configuration restoration failed")
              logger.error("profile configuration restoration failed", {
                error: error instanceof Error ? error.message : String(error),
              })
              options.onFailedRestoration?.(error)
              throw error
            }
            throw failure
          }
        }),
      )
      operations = result.then(
        () => {},
        () => {},
      )
      return result
    },
    watchConfig(filename, refresh) {
      return service.registerConfig(filename, refresh)
    },
    async mount(): Promise<void> {
      if (stopped) throw new Error("dsh bun-hmr: service already stopped")
      active = true
      const ctx = options.ctx as
        | { provide(name: string, value: unknown): unknown; effect(dispose: () => Dispose): unknown }
        | undefined
      ctx?.effect(() => service.stop)
      ctx?.provide("hmr", {
        runExclusive: service.runExclusive,
        watchConfig: service.watchConfig,
        registerConfig: service.registerConfig,
        reconcileProfile: service.reconcileProfile,
      })
    },

    async reconcileProfile(requiredIds = []): Promise<ProfileReconciliation> {
      if (!transaction.getStore()) throw new Error("profile reconciliation must run inside runExclusive")
      if (!options.reconcileProfile) throw new Error("profile reconciliation is unavailable")
      return options.reconcileProfile(requiredIds)
    },

    /**
     * Watch ONE exact file and run `refresh` serially on add/change/unlink.
     * Returns an async disposer once the watch is ready. Throws
     * INACTIVE_EFFECT-shaped errors when unmounted, and a named duplicate
     * error when the path is already registered.
     */
    async registerConfig(filename, refresh): Promise<() => Promise<void>> {
      if (stopped || !active) {
        const error = new Error("dsh bun-hmr: HMR is not active (registerConfig before mount or after stop)")
        ;(error as Error & { code?: string }).code = "INACTIVE_EFFECT"
        throw error
      }
      const target = resolve(filename)
      if (registrations.has(target)) throw new Error(`dsh bun-hmr: config path already registered: ${filename}`)

      let observed = readConfig(target)
      let sampled = observed
      let disposed = false
      let disposeResult: Promise<void> | undefined
      let lastRefresh: Promise<void> | undefined
      const applyChange = (current: string | undefined) => {
        if (disposed || stopped || current === observed) return
        // An unchanged invalid input must not repeatedly activate plugins.
        observed = current
        sampled = current
        lastRefresh = service
          .runExclusive(async () => {
            if (!disposed) await refresh()
          })
          .catch((error) => {
            if (!disposed && !stopped) logger.warn("config reload failed", { file: target, error: String(error) })
          })
        return lastRefresh
      }
      const check = (observe: (value: string | undefined) => Promise<void> | undefined) => {
        if (disposed || stopped) return
        try {
          return observe(readConfig(target))
        } catch (error) {
          logger.warn("config read failed", { file: target, error: String(error) })
        }
      }
      // Watcher callbacks must not inherit a caller's active transaction.
      const ready = transaction.exit(() => watchFile(target, async () => check(applyChange)))
      // macOS can withhold filesystem events. Bun's stat watcher can also
      // take its first snapshot after reporting ready. Sample the exact file
      // against the registration snapshot and require two matching reads.
      const sample = () => {
        void check((current) => {
          const stable = sampled === current
          sampled = current
          if (stable) return applyChange(current)
        })
      }
      const sampler =
        process.versions.bun && process.platform === "darwin"
          ? transaction.exit(() => setInterval(sample, 250).unref())
          : undefined
      const dispose = () => {
        if (disposeResult) return disposeResult
        disposed = true
        clearInterval(sampler)
        const drain = !transaction.getStore()
        return (disposeResult = ready
          .then(
            (close) => close(),
            () => {},
          )
          .then(() => (drain ? lastRefresh : undefined))
          .finally(() => {
            if (registrations.get(target) === dispose) registrations.delete(target)
          }))
      }
      registrations.set(target, dispose)
      try {
        await ready
      } catch (error) {
        await dispose()
        throw error
      }
      return dispose
    },

    async stop(): Promise<void> {
      if (transaction.getStore()) throw new Error("cannot stop HMR inside its configuration transaction")
      if (stopping) return stopping
      stopped = true
      active = false
      stopping = (async () => {
        await Promise.all([...registrations.values()].map((dispose) => dispose()))
        await operations
      })()
      return stopping
    },
  }

  return service
}

interface BunHmr {
  mount(): Promise<void>
  runExclusive<T>(operation: () => Promise<T>): Promise<T>
  reconcileProfile(requiredIds?: readonly string[]): Promise<ProfileReconciliation>
  watchConfig(filename: string, refresh: () => Promise<void>): Promise<Dispose>
  registerConfig(filename: string, refresh: () => Promise<void> | void): Promise<Dispose>
  stop(): Promise<void>
}
