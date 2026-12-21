import { describe, expect, test } from "bun:test"
import { hasActiveOverlay, shouldSkipRestoreFocus } from "./focus-guard"

describe("shouldSkipRestoreFocus", () => {
  test("skips when focus is in a terminal input", () => {
    const editor = document.createElement("div")
    editor.contentEditable = "true"
    document.body.append(editor)

    const terminal = document.createElement("div")
    terminal.dataset.component = "terminal"
    const textarea = document.createElement("textarea")
    terminal.append(textarea)
    document.body.append(terminal)

    textarea.focus()
    expect(shouldSkipRestoreFocus(editor)).toBe(true)

    editor.remove()
    terminal.remove()
  })

  test("skips when focus is in another prompt editor", () => {
    const editor = document.createElement("div")
    editor.contentEditable = "true"
    document.body.append(editor)

    const other = document.createElement("div")
    other.dataset.component = "prompt-input"
    other.contentEditable = "true"
    document.body.append(other)

    other.focus()
    expect(shouldSkipRestoreFocus(editor)).toBe(true)

    editor.remove()
    other.remove()
  })

  test("keeps an open reasoning-effort menu from losing focus", () => {
    const editor = document.createElement("div")
    editor.contentEditable = "true"
    const trigger = document.createElement("button")
    trigger.dataset.action = "prompt-model-variant"
    trigger.setAttribute("aria-expanded", "true")
    document.body.append(editor, trigger)

    editor.focus()
    expect(shouldSkipRestoreFocus(editor)).toBe(true)
    trigger.dataset.action = "prompt-sandbox"
    expect(shouldSkipRestoreFocus(editor)).toBe(true)

    editor.remove()
    trigger.remove()
  })

  test("does not skip when the prompt editor itself owns focus", () => {
    const editor = document.createElement("div")
    editor.contentEditable = "true"
    document.body.append(editor)

    editor.focus()
    expect(shouldSkipRestoreFocus(editor)).toBe(false)

    editor.remove()
  })

  test("does not skip when focus is on a plain container", () => {
    const editor = document.createElement("div")
    editor.contentEditable = "true"
    document.body.append(editor)

    const plain = document.createElement("div")
    plain.tabIndex = 0
    document.body.append(plain)

    plain.focus()
    expect(shouldSkipRestoreFocus(editor)).toBe(false)

    editor.remove()
    plain.remove()
  })

  test("does not skip when nothing has focus", () => {
    const editor = document.createElement("div")
    editor.contentEditable = "true"
    document.body.append(editor)
    ;(document.activeElement as HTMLElement | null)?.blur?.()
    expect(shouldSkipRestoreFocus(editor)).toBe(false)

    editor.remove()
  })

  test("skips restoring focus while a popover, dialog, select, or menu overlay is open (T05)", () => {
    const editor = document.createElement("div")
    editor.contentEditable = "true"
    document.body.append(editor)

    const popover = document.createElement("div")
    popover.dataset.component = "popover-content"
    const innerButton = document.createElement("button")
    popover.append(innerButton)
    document.body.append(popover)

    innerButton.focus()
    expect(shouldSkipRestoreFocus(editor)).toBe(true)

    popover.remove()
    editor.remove()
  })

  test("skips restoring focus while an overlay trigger is expanded before content mounts (T05)", () => {
    const editor = document.createElement("div")
    editor.contentEditable = "true"
    const trigger = document.createElement("button")
    trigger.dataset.slot = "popover-trigger"
    trigger.setAttribute("aria-expanded", "true")
    document.body.append(editor, trigger)

    trigger.focus()
    expect(shouldSkipRestoreFocus(editor)).toBe(true)

    trigger.remove()
    editor.remove()
  })

  test("does not treat generic tree/accordion aria-expanded or hidden overlays as active overlays (T05)", () => {
    const editor = document.createElement("div")
    editor.contentEditable = "true"
    const treeNode = document.createElement("button")
    treeNode.setAttribute("role", "treeitem")
    treeNode.setAttribute("aria-expanded", "true")
    const hiddenPopover = document.createElement("div")
    hiddenPopover.dataset.component = "popover-content"
    hiddenPopover.hidden = true
    document.body.append(editor, treeNode, hiddenPopover)

    editor.focus()
    expect(shouldSkipRestoreFocus(editor)).toBe(false)

    treeNode.remove()
    hiddenPopover.remove()
    editor.remove()
  })

  test("ignores expanded overlay triggers inside display:none ancestors (B-03)", () => {
    const panel = document.createElement("div")
    panel.style.display = "none"
    const trigger = document.createElement("button")
    trigger.dataset.slot = "popover-trigger"
    trigger.setAttribute("aria-expanded", "true")
    panel.append(trigger)
    document.body.append(panel)

    expect(hasActiveOverlay()).toBe(false)

    panel.remove()
  })

  test("skips restoring focus when an expanded text selection exists outside the editor (B-03)", () => {
    const editor = document.createElement("div")
    editor.contentEditable = "true"
    const transcript = document.createElement("p")
    transcript.textContent = "selectable transcript text"
    document.body.append(editor, transcript)

    const range = document.createRange()
    range.setStart(transcript.firstChild!, 0)
    range.setEnd(transcript.firstChild!, 10)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)

    expect(shouldSkipRestoreFocus(editor)).toBe(true)

    selection.removeAllRanges()
    editor.remove()
    transcript.remove()
  })
})
