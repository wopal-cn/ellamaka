import { describe, expect, test } from "bun:test"
import { render } from "solid-js/web"
import { PromptEditorSurface } from "./editor-surface"

describe("PromptEditorSurface", () => {
  test("renders the prompt editor with browser spellcheck disabled in both normal and shell modes", () => {
    for (const mode of ["normal", "shell"] as const) {
      const host = document.createElement("div")
      document.body.appendChild(host)
      const dispose = render(() => <PromptEditorSurface mode={mode} placeholder="Ask anything" />, host)
      try {
        const editors = host.querySelectorAll('[data-component="prompt-input"]')
        expect(editors).toHaveLength(1)
        const editor = editors[0] as HTMLElement
        expect(editor.getAttribute("role")).toBe("textbox")
        expect(editor.getAttribute("contenteditable")).toBe("true")
        expect(editor.getAttribute("spellcheck")).toBe("false")
        expect(editor.getAttribute("autocapitalize")).toBe(mode === "normal" ? "sentences" : "off")
        expect(editor.getAttribute("autocorrect")).toBe(mode === "normal" ? "on" : "off")
      } finally {
        dispose()
        host.remove()
      }
    }
  })
})
