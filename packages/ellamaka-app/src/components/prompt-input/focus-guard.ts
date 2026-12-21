const INPUT_CONTROL_SELECTOR =
  '[data-split-terminal], .xterm, [data-component="terminal"], [contenteditable="true"], input, textarea, select'

const OVERLAY_SURFACE_SELECTOR = [
  '[data-component="popover-content"]',
  '[data-component="dialog"]',
  '[data-component="select-content"]',
  '[data-component="dropdown-menu-content"]',
  '[data-component="dropdown-menu-sub-content"]',
  '[data-component="context-menu-content"]',
  '[data-component="context-menu-sub-content"]',
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
].join(", ")

const OVERLAY_TRIGGER_SELECTOR = [
  '[data-slot="popover-trigger"][aria-expanded="true"]',
  '[data-action^="prompt-"][aria-expanded="true"]',
  '[aria-haspopup="dialog"][aria-expanded="true"]',
  '[aria-haspopup="listbox"][aria-expanded="true"]',
  '[aria-haspopup="menu"][aria-expanded="true"]',
  '[aria-haspopup="true"][aria-expanded="true"]',
].join(", ")

export function isElementVisibleForFocus(el: HTMLElement): boolean {
  if (!el.isConnected) return false
  if (el.hidden || el.getAttribute("aria-hidden") === "true" || el.hasAttribute("inert")) return false
  if (el.closest("[hidden], [inert], [aria-hidden='true']")) return false
  if (el.getAttribute("data-closed") !== null || el.getAttribute("data-state") === "closed") return false
  const style = window.getComputedStyle(el)
  if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false
  let ancestor = el.parentElement
  while (ancestor) {
    const ancestorStyle = window.getComputedStyle(ancestor)
    if (ancestorStyle.display === "none") return false
    ancestor = ancestor.parentElement
  }
  return true
}

export function hasActiveOverlay(): boolean {
  for (const el of document.querySelectorAll<HTMLElement>(OVERLAY_SURFACE_SELECTOR)) {
    if (isElementVisibleForFocus(el)) return true
  }
  for (const el of document.querySelectorAll<HTMLElement>(OVERLAY_TRIGGER_SELECTOR)) {
    if (isElementVisibleForFocus(el)) return true
  }
  return false
}

export function hasExpandedSelection(exclude?: HTMLElement | null): boolean {
  const selection = window.getSelection()
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return false
  if (exclude && exclude.contains(selection.getRangeAt(0).commonAncestorContainer)) return false
  return true
}

/**
 * True when an interactive overlay is open or the current focus lives inside
 * an input control outside the prompt editor (terminal, another prompt editor,
 * a text field). Restoring prompt focus in that case would steal the user's
 * caret or close an active popover/dialog/menu.
 */
export function shouldSkipRestoreFocus(editor?: HTMLElement | null): boolean {
  if (hasActiveOverlay()) return true
  if (hasExpandedSelection(editor)) return true
  const active = document.activeElement
  if (!(active instanceof HTMLElement) || !active.isConnected) return false
  if (editor && (active === editor || editor.contains(active))) return false
  return !!active.closest(INPUT_CONTROL_SELECTOR)
}
