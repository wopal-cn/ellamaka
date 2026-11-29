/**
 * Pure route-policy helpers for the app bootstrap queries.
 *
 * The app shell mounts three very different surfaces (Workbench, Onboarding and
 * the ordinary Space layout) and each has a different relationship to Server
 * resources:
 *
 * - Workbench and Onboarding are "bare" surfaces: they never bootstrap the
 *   global instance queries, because the directory Runtime is activated by the
 *   surface that actually owns a Space, not by the shell.
 * - Onboarding also mounts before the user has selected a Home, so the global
 *   config query stays disabled until the user leaves that surface.
 *
 * Kept as a standalone pure module so the routing decision can be exercised
 * directly, without rendering the whole provider tree.
 */
export function isOnboardingPath(pathname: string): boolean {
  return pathname.startsWith("/onboarding")
}

export function isBareSurfacePath(pathname: string): boolean {
  return pathname.startsWith("/workbench") || isOnboardingPath(pathname)
}

/** Global config is loaded everywhere except the pre-Home Onboarding surface. */
export function shouldBootstrapGlobalConfig(pathname: string): boolean {
  return !isOnboardingPath(pathname)
}

/** Instance-scoped queries enable only on ordinary (non-bare) surfaces. */
export function shouldBootstrapInstance(pathname: string): boolean {
  return !isBareSurfacePath(pathname)
}
