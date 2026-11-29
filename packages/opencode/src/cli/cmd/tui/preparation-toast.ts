/**
 * Presentation mapping for the shared `core.preparation` heartbeat.
 *
 * The TUI renders exactly one continuously visible preparation toast; keeping
 * the text/variant/duration composition here (instead of inline in the app
 * tree) makes the surface a pure function the test can exercise directly.
 */
export interface PreparationProgress {
  readonly step: string
  readonly phase: string
  /**
   * The wire schema allows non-finite numbers (a malformed heartbeat), so keep
   * the boundary type honest; the mapper only formats it.
   */
  readonly elapsedMs: number | "-Infinity" | "Infinity" | "NaN"
  readonly state: "READY" | "NEEDS_PREPARATION" | "PREPARING" | "BUSY" | "DEGRADED"
  readonly current?: number | "-Infinity" | "Infinity" | "NaN"
  readonly total?: number | "-Infinity" | "Infinity" | "NaN"
  readonly unit?: string
  readonly code?: string
}

export interface PreparationToast {
  readonly title: string
  readonly message: string
  readonly variant: "error" | "warning" | "info"
  readonly duration: number
}

/** The dedicated, continuously visible preparation status surface. */
export function preparationToast(progress: PreparationProgress): PreparationToast {
  const amount =
    progress.current === undefined
      ? ""
      : progress.total === undefined
        ? ` · ${progress.current}${progress.unit ? ` ${progress.unit}` : ""}`
        : ` · ${progress.current}/${progress.total}${progress.unit ? ` ${progress.unit}` : ""}`
  const code = progress.code ? ` · ${progress.code}` : ""
  return {
    title: "Preparing runtime",
    message: `${progress.step}: ${progress.phase} · ${(Number(progress.elapsedMs) / 1000).toFixed(1)}s${amount}${code}`,
    variant: progress.state === "DEGRADED" ? "error" : progress.state === "BUSY" ? "warning" : "info",
    // The Core heartbeat is at most five seconds apart; replacing this toast
    // keeps one dedicated, continuously visible preparation status surface.
    duration: 5500,
  }
}
