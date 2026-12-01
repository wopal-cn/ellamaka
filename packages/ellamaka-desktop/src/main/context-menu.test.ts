import { expect, test } from "bun:test"
import { desktopContextMenuOptions } from "./context-menu"

const link = "https://example.test/target"

test("replaces the old Copy Link action with a plain-text copy", async () => {
  const writes: string[] = []
  const options = desktopContextMenuOptions(
    async (text) => {
      writes.push(text)
    },
    () => {},
  )
  const actions = {} as Parameters<typeof options.prepend>[0]
  const params = { linkURL: link, mediaType: "none" } as Parameters<typeof options.prepend>[1]
  expect(options.showCopyLink).toBeFalse()
  expect(options.prepend(actions, { ...params, linkURL: "" })).toEqual([])
  expect(options.prepend(actions, { ...params, mediaType: "image" })).toEqual([])
  const [copy] = options.prepend(actions, params)
  expect(copy.id).toBe("copyLink")
  await copy.click()
  expect(writes).toEqual([link])
})

test("reports a rejected clipboard write to the caller", async () => {
  const failure = new Error("clipboard unavailable")
  const errors: unknown[] = []
  const options = desktopContextMenuOptions(
    async () => {
      throw failure
    },
    (error) => errors.push(error),
  )
  const [copy] = options.prepend(
    {} as Parameters<typeof options.prepend>[0],
    { linkURL: link, mediaType: "none" } as Parameters<typeof options.prepend>[1],
  )
  await copy.click()
  expect(errors).toEqual([failure])
})
