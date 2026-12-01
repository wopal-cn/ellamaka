import type { ClipboardBookmark, NativeImage } from "electron"

type ImageMime = "image/png" | "image/jpeg"
type ClipboardImageItem = { types: readonly string[]; getType(type: ImageMime): Promise<Blob | ClipboardBookmark> }

export async function readClipboardImage(
  read: () => Promise<readonly ClipboardImageItem[]>,
  decode: (buffer: Buffer) => Pick<NativeImage, "isEmpty" | "getSize" | "toPNG">,
) {
  let items: Awaited<ReturnType<typeof read>>
  try {
    items = await read()
  } catch {
    return null
  }

  for (const type of ["image/png", "image/jpeg"] as const) {
    for (const item of items) {
      if (!item.types.includes(type)) continue
      try {
        const blob = await item.getType(type)
        if (!("arrayBuffer" in blob)) continue
        const image = decode(Buffer.from(await blob.arrayBuffer()))
        if (image.isEmpty()) continue
        const { width, height } = image.getSize()
        if (width <= 0 || height <= 0) continue
        const png = image.toPNG()
        if (png.length === 0) continue
        return { buffer: Uint8Array.from(png).buffer, width, height }
      } catch {
        // A broken representation does not rule out the others.
        continue
      }
    }
  }
  return null
}
