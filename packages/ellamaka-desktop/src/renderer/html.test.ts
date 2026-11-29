import { describe, expect, test } from "bun:test"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import appPlugin from "@wopal/ellamaka-app/vite"

const dir = dirname(fileURLToPath(import.meta.url))

const html = async (name: string) => Bun.file(join(dir, name)).text()

const RENDERER_ENTRIES = ["index.html", "loading.html"]

/**
 * Packaged Electron windows load renderer HTML via the privileged `oc://`
 * protocol. Root-relative asset paths like `src="/foo.js"` would resolve from
 * the protocol origin root instead of relative to the current HTML entrypoint.
 *
 * All local resource references must use relative paths (`./`). These are the
 * packaged entries themselves — contract files, not product source.
 */
describe("electron renderer html", () => {
  for (const name of RENDERER_ENTRIES) {
    describe(name, () => {
      test("script src attributes use relative paths", async () => {
        const content = await html(name)
        const srcs = [...content.matchAll(/\bsrc=["']([^"']+)["']/g)].map((m) => m[1])
        for (const src of srcs) {
          expect(src).not.toMatch(/^\/[^/]/)
        }
      })

      test("link href attributes use relative paths", async () => {
        const content = await html(name)
        const hrefs = [...content.matchAll(/<link[^>]+href=["']([^"']+)["']/g)].map((m) => m[1])
        for (const href of hrefs) {
          expect(href).not.toMatch(/^\/[^/]/)
        }
      })

      test("no web manifest link (not applicable in Electron)", async () => {
        const content = await html(name)
        expect(content).not.toContain('rel="manifest"')
      })
    })
  }
})

/**
 * The theme preload script must be inlined, not linked: a classic script src
 * cannot be bundled, and the theme would flash before the bundle applies it.
 * The shared app vite plugin performs the replacement, so this drives the real
 * plugin over the real markup instead of matching either side's source text.
 */
describe("theme preload inlining contract", () => {
  const plugins = (Array.isArray(appPlugin) ? appPlugin : [appPlugin]) as {
    name?: string
    transformIndexHtml?: { order?: string; handler?: (html: string) => string } | ((html: string) => string)
  }[]

  const inliner = plugins.find((plugin) => plugin.name === "opencode-desktop:theme-preload")
  if (!inliner) throw new Error("the app plugin no longer exports opencode-desktop:theme-preload")

  const transform = (content: string) => {
    const hook = inliner.transformIndexHtml
    if (!hook) throw new Error("theme-preload plugin has no transformIndexHtml hook")
    return typeof hook === "function" ? hook(content) : (hook.handler?.(content) ?? content)
  }

  test("the plugin runs before vite's build-html pass", () => {
    // A post-order hook runs after vite:build-html already resolved the src and
    // warned it cannot bundle a classic script.
    const hook = inliner.transformIndexHtml as { order?: string }
    expect(hook.order).toBe("pre")
  })

  for (const name of RENDERER_ENTRIES) {
    test(`${name} is inlined by the plugin`, async () => {
      const source = await html(name)
      const output = transform(source)

      // The inline replacement fired: the linked form is gone and the inline
      // script carries the theme bootstrap's own code.
      expect(output).not.toContain('src="./oc-theme-preload.js"')
      expect(output).not.toContain('src="/oc-theme-preload.js"')
      expect(output).toContain('<script id="oc-theme-preload-script">')
      expect(output.length).toBeGreaterThan(source.length)
    })
  }

  test("the app's own root-relative markup is still matched", async () => {
    // The app index.html references the script root-relative while the Electron
    // renderer references it relatively; both forms must inline, or the desktop
    // copy silently drifts.
    const appHtml = await Bun.file(join(dir, "../../../ellamaka-app/index.html")).text()
    const output = transform(appHtml)

    expect(output).not.toContain('src="/oc-theme-preload.js"')
    expect(output).toContain('<script id="oc-theme-preload-script">')
  })
})
