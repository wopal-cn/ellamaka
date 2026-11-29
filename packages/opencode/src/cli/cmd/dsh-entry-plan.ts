/**
 * The shared DSH startup decision for the server-owning entries (`serve`, `web`).
 *
 * Both commands create the same `DshMountController` and must make the same
 * "mount now or defer until first use" decision from the launch Home state.
 * Keeping the decision here makes the shared assembly one source of truth, so
 * the two entries cannot drift (the regression that shipped `web` without a
 * DSH mount ever came back).
 */
export type DshServerEntry = "serve" | "web"

export interface DshEntryPlanInput {
  readonly entry: DshServerEntry
  /** The application Setup reported itself complete. */
  readonly setupCompleted: boolean
  /** The launch Home was locked at startup (see `isWopalHomeLockedAtStartup`). */
  readonly homeLockedAtStartup: boolean
}

export interface DshEntryPlan {
  readonly entry: DshServerEntry
  /**
   * Setup finished against a locked Home: the Workbench can consume DSH, so the
   * entry mounts now. Otherwise the mount is deferred to first use.
   */
  readonly mountAtStartup: boolean
  /** Statuses to publish when the mount is deferred; empty when mounting now. */
  readonly deferredStatuses: readonly ("web" | "tools")[]
}

export function dshEntryPlan(input: DshEntryPlanInput): DshEntryPlan {
  const mountAtStartup = input.homeLockedAtStartup && input.setupCompleted
  return {
    entry: input.entry,
    mountAtStartup,
    deferredStatuses: mountAtStartup ? [] : ["web", "tools"],
  }
}
