import { describe, expect, test } from "bun:test"
import { migrateRendererOriginStorage, wireZoom } from "./windows"

type WebContentsHandler = (...args: unknown[]) => void

function makeFakeWindow() {
  const handlers = new Map<string, WebContentsHandler>()
  const sent: Array<[string, unknown]> = []
  let zoomFactor = 1
  const webContents = {
    setZoomFactor: (factor: number) => {
      zoomFactor = factor
    },
    getZoomFactor: () => zoomFactor,
    on: (event: string, handler: WebContentsHandler) => {
      handlers.set(event, handler)
    },
    send: (channel: string, ...args: unknown[]) => {
      sent.push([channel, args[0]])
    },
  }
  const win = { webContents } as unknown as Parameters<typeof wireZoom>[0]
  return { win, webContents, handlers, sent }
}

describe("wireZoom", () => {
  test("resets zoom factor to 1 on creation", () => {
    const { win, webContents } = makeFakeWindow()
    webContents.setZoomFactor(1.2)

    wireZoom(win)

    expect(webContents.getZoomFactor()).toBe(1)
  })

  test("intercepts user zoom gesture, calls preventDefault and forces zoom back to 1", () => {
    const { win, webContents, handlers } = makeFakeWindow()
    wireZoom(win)
    // A user gesture (pinch / Ctrl-scroll) moves zoom away from 100% first.
    webContents.setZoomFactor(1.4)
    const preventDefault = {
      called: false,
      call() {
        this.called = true
      },
    }
    const handler = handlers.get("zoom-changed")
    expect(handler).toBeDefined()

    handler?.({ preventDefault: () => (preventDefault.called = true) })

    expect(preventDefault.called).toBe(true)
    expect(webContents.getZoomFactor()).toBe(1)
  })

  test("leaves programmatic zoom untouched (keyboard / menu zoom)", () => {
    const { win, webContents } = makeFakeWindow()
    wireZoom(win)

    // Programmatic setZoomFactor does not fire the user-gesture zoom-changed event.
    webContents.setZoomFactor(1.2)

    expect(webContents.getZoomFactor()).toBe(1.2)
  })

  test("syncs zoom factor state to the renderer after a gesture", () => {
    const { win, webContents, handlers, sent } = makeFakeWindow()
    wireZoom(win)
    webContents.setZoomFactor(1.4)
    const handler = handlers.get("zoom-changed")
    handler?.({ preventDefault() {} })

    const zoomChanged = sent.find(([channel]) => channel === "zoom-factor-changed")
    expect(zoomChanged).toBeDefined()
    expect(zoomChanged?.[1]).toBe(1)
  })
})

describe("migrateRendererOriginStorage", () => {
  test("copies oc://renderer localStorage entries to em://renderer once and unhandles oc://", async () => {
    let migratedFlag = false
    let legacyRegistered = false
    let legacyUnregistered = false
    let readFrom: string | undefined
    let writtenTo: string | undefined
    let writtenEntries: Array<[string, string]> | undefined

    const result = await migrateRendererOriginStorage({
      isPackaged: true,
      isMigrated: () => migratedFlag,
      markMigrated: () => {
        migratedFlag = true
      },
      registerLegacyProtocol: () => {
        legacyRegistered = true
      },
      unregisterLegacyProtocol: () => {
        legacyUnregistered = true
      },
      readEntries: async (url) => {
        readFrom = url
        return [
          ["opencode-theme-id", "dracula"],
          ["opencode-color-scheme", "dark"],
        ]
      },
      writeEntries: async (url, entries) => {
        writtenTo = url
        writtenEntries = entries
        return entries.length
      },
      log: () => {},
    })

    expect(result).toEqual({ migrated: true, copied: 2 })
    expect(migratedFlag).toBe(true)
    expect(legacyRegistered).toBe(true)
    expect(legacyUnregistered).toBe(true)
    expect(readFrom).toBe("oc://renderer/__migrate-origin")
    expect(writtenTo).toBe("em://renderer/__migrate-origin")
    expect(writtenEntries).toEqual([
      ["opencode-theme-id", "dracula"],
      ["opencode-color-scheme", "dark"],
    ])

    // Subsequent launches short-circuit without touching protocols or storage.
    let touched = false
    const second = await migrateRendererOriginStorage({
      isPackaged: true,
      isMigrated: () => migratedFlag,
      registerLegacyProtocol: () => {
        touched = true
      },
      log: () => {},
    })
    expect(second).toEqual({ migrated: false, copied: 0 })
    expect(touched).toBe(false)
  })

  test("skips in unpackaged dev runs and fails open without marking migrated on error", async () => {
    let devRegistered = false
    const devResult = await migrateRendererOriginStorage({
      isPackaged: false,
      registerLegacyProtocol: () => {
        devRegistered = true
      },
      log: () => {},
    })
    expect(devResult).toEqual({ migrated: false, copied: 0 })
    expect(devRegistered).toBe(false)

    let marked = false
    let unregistered = false
    const failed = await migrateRendererOriginStorage({
      isPackaged: true,
      isMigrated: () => false,
      markMigrated: () => {
        marked = true
      },
      registerLegacyProtocol: () => {},
      unregisterLegacyProtocol: () => {
        unregistered = true
      },
      readEntries: async () => {
        throw new Error("boom")
      },
      log: () => {},
    })
    expect(failed).toEqual({ migrated: false, copied: 0 })
    expect(marked).toBe(false)
    expect(unregistered).toBe(true)
  })
})
