import { expect, test } from "bun:test"
import { readClipboardImage } from "./clipboard-image"

const png = "image/png"
const jpeg = "image/jpeg"

const item = (type: string, payload: string) => ({ types: [type], getType: async () => new Blob([payload]) })
const image = (width: number, height = 2, data = "PNG", empty = false) => ({
  isEmpty: () => empty,
  getSize: () => ({ width, height }),
  toPNG: () => Buffer.from(data),
})

test("prefers PNG and returns its dimensions and exact PNG bytes", async () => {
  const result = await readClipboardImage(
    async () => [item(jpeg, "jpeg"), item(png, "png")],
    (input) => image(3, 2, input.toString().toUpperCase()),
  )
  expect(result).toEqual({ buffer: Uint8Array.from(Buffer.from("PNG")).buffer, width: 3, height: 2 })
})

test("decodes JPEG and returns PNG bytes", async () => {
  const result = await readClipboardImage(
    async () => [item(jpeg, "jpeg")],
    (input) => {
      expect(input.toString()).toBe("jpeg")
      return image(4)
    },
  )
  expect(result).toEqual({ buffer: Uint8Array.from(Buffer.from("PNG")).buffer, width: 4, height: 2 })
})

test.each([
  { items: [], readFails: false },
  { items: [item("text/plain", "text")], readFails: false },
  { items: [], readFails: true },
])("returns null for clipboard reads without an image", async ({ items, readFails }) => {
  const result = await readClipboardImage(
    async () => {
      if (readFails) throw new Error("clipboard unavailable")
      return items
    },
    () => {
      throw new Error("unexpected decode")
    },
  )
  expect(result).toBeNull()
})

test.each([image(0), image(3, 0), image(3, 2, ""), image(3, 2, "PNG", true)])(
  "rejects empty and zero-sized PNGs",
  async (decoded) => {
    expect(
      await readClipboardImage(
        async () => [item(png, "png")],
        () => decoded,
      ),
    ).toBeNull()
  },
)

test.each(["format read", "decode"])("tries JPEG if PNG fails during %s", async (failure) => {
  const result = await readClipboardImage(
    async () => [
      {
        ...item(png, "png"),
        async getType() {
          if (failure === "format read") throw new Error("cannot read PNG")
          return new Blob(["png"])
        },
      },
      item(jpeg, "jpeg"),
    ],
    (input) => {
      if (input.toString() === "png") throw new Error("cannot decode PNG")
      return image(5)
    },
  )
  expect(result?.width).toBe(5)
})
