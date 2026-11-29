import { describe, expect, test } from "bun:test"
import { channelDefine, inlineThemePreload } from "@/build/vite-behavior"

/**
 * Behavior of the app's Vite plugin helpers (`vite.js` is a thin wire-up over
 * these, and the plugin array itself is exercised by the real dev/build).
 *
 * The channel vocabulary and its fallback are owned and tested by
 * `@wopal/ellamaka-release`; what belongs here is that this app injects the
 * resolved value into `import.meta.env.ELLAMAKA_CHANNEL` and inlines the theme
 * preload for both the app and the Electron renderer. The wrappers are called
 * directly, so a refactor that keeps behavior passes and a regression fails.
 */
describe("app vite channel define", () => {
  test("quotes the resolved channel so Vite injects it as a string literal", () => {
    expect(channelDefine("local")).toEqual({ "import.meta.env.ELLAMAKA_CHANNEL": '"local"' })
    expect(channelDefine("stable")).toEqual({ "import.meta.env.ELLAMAKA_CHANNEL": '"stable"' })
  })
})

describe("app theme preload inline replacement", () => {
  const SCRIPT = "console.log('theme')"

  test("inlines the script for the app's root-relative reference", () => {
    const html = '<head><script id="oc-theme-preload-script" src="/oc-theme-preload.js"></script></head>'

    const out = inlineThemePreload(html, SCRIPT)

    expect(out).not.toContain('src="/oc-theme-preload.js"')
    expect(out).toContain(`<script id="oc-theme-preload-script">${SCRIPT}</script>`)
  })

  test("inlines the script for the Electron renderer's relative reference", () => {
    // `oc://` resolves `/foo.js` from the protocol root, so the renderer must
    // reference the script relatively; both forms have to be matched or the
    // theme flashes before the bundle applies it.
    const html = '<head><script id="oc-theme-preload-script" src="./oc-theme-preload.js"></script></head>'

    const out = inlineThemePreload(html, SCRIPT)

    expect(out).not.toContain('src="./oc-theme-preload.js"')
    expect(out).toContain(`<script id="oc-theme-preload-script">${SCRIPT}</script>`)
  })

  test("leaves a document without the tag untouched", () => {
    const html = "<head></head>"
    expect(inlineThemePreload(html, SCRIPT)).toBe(html)
  })

  test("does not let replacement metacharacters in the script corrupt output", () => {
    // A `$&`-style sequence must survive verbatim; a string replacement would
    // expand it into the matched text.
    const script = "const pattern = '$& $1'"
    const html = '<script id="oc-theme-preload-script" src="/oc-theme-preload.js"></script>'

    expect(inlineThemePreload(html, script)).toContain(script)
  })
})
