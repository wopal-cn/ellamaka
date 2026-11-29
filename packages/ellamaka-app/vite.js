import { readFileSync } from "node:fs"
import solidPlugin from "vite-plugin-solid"
import tailwindcss from "@tailwindcss/vite"
import { resolveBuildChannel } from "@wopal/ellamaka-release/channel-resolve"
import { fileURLToPath } from "url"
import { channelDefine, inlineThemePreload } from "./src/build/vite-behavior.ts"

const theme = fileURLToPath(new URL("./public/oc-theme-preload.js", import.meta.url))

const channel = resolveBuildChannel(process.env.ELLAMAKA_CHANNEL, "local")

/**
 * @type {import("vite").PluginOption}
 */
export default [
  {
    name: "opencode-desktop:config",
    config() {
      return {
        resolve: {
          alias: {
            "@": fileURLToPath(new URL("./src", import.meta.url)),
          },
        },
        define: channelDefine(channel),
        worker: {
          format: "es",
        },
      }
    },
  },
  {
    name: "opencode-desktop:theme-preload",
    // `pre` so the inline replacement lands before vite:build-html walks the
    // document; a post-order hook runs after it has already resolved the
    // `src` and warned that a classic script cannot be bundled.
    transformIndexHtml: {
      order: "pre",
      handler(html) {
        // Both the app's root-relative reference and the Electron renderer's
        // relative one are matched inside inlineThemePreload.
        return inlineThemePreload(html, readFileSync(theme, "utf8"))
      },
    },
  },
  tailwindcss(),
  solidPlugin(),
]
