import { afterEach, describe, expect, test } from "bun:test"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"
import { DialogProvider, useDialog } from "@wopal/ui/context/dialog"
import { LanguageProvider } from "@/context/language"
import { PlatformProvider, type Platform } from "@/context/platform"
import { DialogRenameSession } from "./session-tree-dialogs"

const disposeFns: Array<() => void> = []

afterEach(() => {
  while (disposeFns.length > 0) {
    disposeFns.pop()?.()
  }
  document.body.replaceChildren()
  window.localStorage.clear()
})

const testPlatform: Platform = {
  platform: "web",
  openLink() {},
  async restart() {},
  back() {},
  forward() {},
  async notify() {},
  async openDirectoryPickerDialog() {
    return null
  },
  async openFilePickerDialog() {
    return null
  },
  async saveFilePickerDialog() {
    return null
  },
}

async function flushMicrotasks() {
  await Promise.resolve()
  await Promise.resolve()
}

function mountRenameDialog(options: { currentTitle: string; onRename: (title: string) => Promise<void> }) {
  let closed = false
  const host = document.createElement("div")
  document.body.append(host)

  function Harness() {
    const dialog = useDialog()
    void dialog.show(
      () =>
        createComponent(DialogRenameSession, {
          currentTitle: options.currentTitle,
          onRename: options.onRename,
        }),
      () => {
        closed = true
      },
    )
    return null
  }

  const dispose = render(
    () =>
      createComponent(PlatformProvider, {
        value: testPlatform,
        get children() {
          return createComponent(LanguageProvider, {
            get children() {
              return createComponent(DialogProvider, {
                get children() {
                  return createComponent(Harness, {})
                },
              })
            },
          })
        },
      }),
    host,
  )
  disposeFns.push(dispose)

  return {
    getInput: () => document.body.querySelector("input[type='text']") as HTMLInputElement | null,
    isOpen: () => !closed && document.body.querySelector("[data-component='dialog']") !== null,
  }
}

function dispatchKey(target: HTMLElement, key: string, init: { isComposing?: boolean; keyCode?: number } = {}) {
  const event = new KeyboardEvent("keydown", {
    key,
    isComposing: init.isComposing ?? false,
    bubbles: true,
    cancelable: true,
  })
  if (init.keyCode !== undefined) {
    Object.defineProperty(event, "keyCode", { value: init.keyCode })
  }
  target.dispatchEvent(event)
}

describe("DialogRenameSession IME handling", () => {
  test("ignores Enter and Escape during IME composition and submits/closes afterwards", async () => {
    const renamed: string[] = []
    const dialog = mountRenameDialog({
      currentTitle: "原标题",
      onRename: async (title) => {
        renamed.push(title)
      },
    })
    await flushMicrotasks()

    const input = dialog.getInput()
    expect(input).not.toBeNull()
    if (!input) return

    input.value = "新标题 g'w"
    input.dispatchEvent(new Event("input", { bubbles: true }))
    await flushMicrotasks()

    // 1. Standard isComposing flag on Enter / Escape
    dispatchKey(input, "Enter", { isComposing: true })
    dispatchKey(input, "Escape", { isComposing: true })
    await flushMicrotasks()
    expect(renamed).toEqual([])
    expect(dialog.isOpen()).toBe(true)

    // 2. macOS Chromium legacy keyCode 229 on Enter / Escape
    dispatchKey(input, "Enter", { keyCode: 229 })
    dispatchKey(input, "Escape", { keyCode: 229 })
    await flushMicrotasks()
    expect(renamed).toEqual([])
    expect(dialog.isOpen()).toBe(true)

    // 3. Between compositionstart and compositionend even when isComposing is false
    input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }))
    dispatchKey(input, "Enter")
    dispatchKey(input, "Escape")
    await flushMicrotasks()
    expect(renamed).toEqual([])
    expect(dialog.isOpen()).toBe(true)

    // 4. After compositionend, Enter submits and closes the dialog
    input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }))
    dispatchKey(input, "Enter")
    await flushMicrotasks()
    expect(renamed).toEqual(["新标题 g'w"])
    expect(dialog.isOpen()).toBe(false)
  })

  test("Escape closes the dialog outside IME composition", async () => {
    const renamed: string[] = []
    const dialog = mountRenameDialog({
      currentTitle: "原标题",
      onRename: async (title) => {
        renamed.push(title)
      },
    })
    await flushMicrotasks()

    const input = dialog.getInput()
    expect(input).not.toBeNull()
    if (!input) return

    dispatchKey(input, "Escape")
    await flushMicrotasks()
    expect(renamed).toEqual([])
    expect(dialog.isOpen()).toBe(false)
  })
})
