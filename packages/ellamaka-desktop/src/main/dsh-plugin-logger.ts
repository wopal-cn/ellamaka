/**
 * Routing for dsh plugin records: prefer the mounted profile's own `ctx.logger`
 * so a plugin log line keeps its owning container's routing, and fall back to
 * the sidecar's structured logger otherwise.
 *
 * The fallback is the sidecar logger, never `console.*`: a raw console call
 * would bypass the structured logger's routing and redaction. Kept as a pure
 * function so the routing decision is directly assertable.
 */
export type WarningLogger = {
  warn(message?: unknown, extra?: Record<string, unknown>): void
}

export type DshPluginLogger = WarningLogger & {
  info(message?: unknown, extra?: Record<string, unknown>): void
  error(message?: unknown, extra?: Record<string, unknown>): void
}

export function dshPluginLogger(ctx: unknown, fallback: DshPluginLogger): DshPluginLogger {
  if (typeof ctx !== "object" || ctx === null || !("logger" in ctx) || typeof ctx.logger !== "function") {
    return fallback
  }
  try {
    const logger = ctx.logger("dsh-plugins")
    if (typeof logger === "object" && logger !== null) {
      const info = Reflect.get(logger, "info")
      const warn = Reflect.get(logger, "warn")
      const error = Reflect.get(logger, "error")
      if (typeof info === "function" && typeof warn === "function" && typeof error === "function") {
        return {
          info: (message, extra) => Reflect.apply(info, logger, [message, extra]),
          warn: (message, extra) => Reflect.apply(warn, logger, [message, extra]),
          error: (message, extra) => Reflect.apply(error, logger, [message, extra]),
        }
      }
    }
  } catch {
    // The sidecar still has its structured log as a safe fallback.
  }
  return fallback
}
