import { createMemoryHistory, MemoryRouter, type BaseRouterProps } from "@solidjs/router"
import { createComponent, mergeProps, type Component } from "solid-js"

/**
 * The Desktop shell's neutral first route. The shared Application Startup Gate
 * chooses Onboarding or Workbench after consulting Setup facts, so the shell
 * must never preselect one of them.
 */
const DESKTOP_INITIAL_ROUTE = "/startup"

export function createDesktopHistory() {
  const history = createMemoryHistory()
  history.set({ value: DESKTOP_INITIAL_ROUTE, replace: true, scroll: false })
  return history
}

const desktopHistory = createDesktopHistory()

// Forward AppInterface's root prop so its provider boundary remains intact.
export const DesktopRouter: Component<BaseRouterProps> = (props) =>
  createComponent(MemoryRouter, mergeProps(props, { history: desktopHistory }))
