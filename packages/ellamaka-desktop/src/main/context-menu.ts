import type { clipboard } from "electron"
import type { Options } from "electron-context-menu"

export function desktopContextMenuOptions(
  writeText: typeof clipboard.writeText,
  onCopyError: (error: unknown) => void,
) {
  return {
    showSaveImageAs: true,
    showLookUpSelection: false,
    showSearchWithGoogle: false,
    // electron-context-menu uses the clipboard.write({ bookmark, text }) API removed in Electron 44.
    showCopyLink: false,
    prepend: (_actions, { linkURL, mediaType }) =>
      linkURL && mediaType === "none"
        ? [
            {
              id: "copyLink",
              label: "Copy Lin&k",
              async click() {
                try {
                  await writeText(linkURL)
                } catch (error) {
                  onCopyError(error)
                }
              },
            },
          ]
        : [],
  } satisfies Options
}
