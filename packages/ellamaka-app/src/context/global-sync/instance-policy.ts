/**
 * Queries without a directory are implicit default-cwd instance reads. They
 * stay disabled at the App root. Workbench owns explicit directory demand.
 */
export function shouldEnableInstanceQuery(input: { directory: string | null; instanceBootstrap: boolean }) {
  return !!input.directory || input.instanceBootstrap
}
