import { createEffect, on } from "solid-js"

/**
 * Behavior seams for the Workbench file inspector.
 *
 * The inspector's load-on-mount effect and outside-press dismissal guard are
 * modeled here as small standalone units so they can be exercised directly.
 * Mounting the whole panel pulls the file/SDK provider graph, which other
 * suites replace process-wide; these seams keep the behavior testable and
 * keep the panel itself a thin wire-up.
 */

export type FileLoadWatch = {
  /** The currently viewed file path. */
  path: () => string
  /** Loads the given path; the panel passes `useFile().load`. */
  load: (input: string) => unknown
}

/**
 * Loads the viewed file on mount and again whenever the path changes.
 *
 * Deliberately *not* deferred: the viewer has no path change to wait for, so a
 * deferred first run would leave it permanently empty until the user picked a
 * different file (the B-01 regression).
 */
export function createFileLoadEffect(watch: FileLoadWatch) {
  createEffect(
    on(watch.path, () => {
      void watch.load(watch.path())
    }),
  )
}

export type OutsidePressInput = {
  /** A pinned panel never dismisses on an outside press. */
  pinned: boolean
  /** The panel root element, or undefined before mount. */
  root: Element | undefined
  /** The press target. */
  target: EventTarget | null
  /** `event.composedPath()`, so shadow-DOM presses count as inside. */
  composedPath: ReadonlyArray<EventTarget | undefined>
}

/**
 * Whether an outside press should hide the inspector.
 *
 * An outside press dismisses the panel (tabs survive) unless the press is on
 * the panel's own topbar toggle — which owns its show/hide semantics and would
 * otherwise race a hide-then-reopen — or lands inside the panel, including the
 * pierre shadow root reached through the composed path.
 */
export function shouldDismissInspector(input: OutsidePressInput): boolean {
  if (input.pinned) return false
  if (!input.root) return false
  if (input.target instanceof Element && input.target.closest("[data-inspector-toggle]")) return false
  if (input.composedPath.includes(input.root)) return false
  return true
}
