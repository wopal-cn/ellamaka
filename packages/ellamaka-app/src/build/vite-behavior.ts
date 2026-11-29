/**
 * Pure helpers behind the app's Vite plugin array (`vite.js`).
 *
 * `vite.js` stays a thin wire-up over these, so the injected channel value and
 * the theme-preload inline replacement are exercised directly instead of by
 * matching the config file's text.
 */

/** The `define` entry that hands the resolved build channel to the app. */
export function channelDefine(channel: string): Record<string, string> {
  return { "import.meta.env.ELLAMAKA_CHANNEL": JSON.stringify(channel) }
}

/**
 * The theme-preload script tag as it appears in `index.html`, before the
 * inline replacement.
 *
 * The app references the script root-relative (`/oc-theme-preload.js`) while
 * the Electron renderer references it relatively (`./oc-theme-preload.js`,
 * resolved from the `oc://` protocol root). Both forms must be matched, or the
 * inline script silently never fires and the theme flashes before the bundle
 * applies it.
 */
const THEME_PRELOAD_TAG = /<script id="oc-theme-preload-script" src="\.?\/oc-theme-preload\.js"><\/script>/

/**
 * Inlines the theme-preload source into the document.
 *
 * Must run in the `pre` order so the replacement lands before
 * `vite:build-html` walks the document.
 */
export function inlineThemePreload(html: string, script: string): string {
  return html.replace(THEME_PRELOAD_TAG, () => `<script id="oc-theme-preload-script">${script}</script>`)
}
