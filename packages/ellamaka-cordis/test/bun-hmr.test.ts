import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Context } from "@deepseek-ai/cordis"
import { createBunHmr } from "../src/plugins/bun-hmr"
import { mountDshTools } from "../src/dsh-web"
import { withProfileManifestWrite, appendBundle } from "../src/plugins/profile-manifest"
import { profileDirOf } from "../src/plugins/compose"
import { prepareDshProfiles } from "./fixture/prepare-dsh-profiles"

function tempRoot(): string {
  return mkdtempSync(join(tmpdir(), "bun-hmr-"))
}

function installPlugin(root: string, name: string): void {
  const dir = join(profileDirOf(root, "ellamaka-tools"), "node_modules", name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      name,
      version: "1.0.0",
      type: "module",
      main: "index.js",
      dsh: { bundle: { patch: "./cordis.patch.yml" } },
    }),
  )
  writeFileSync(
    join(dir, "index.js"),
    `export function apply(ctx) { ctx.provide(${JSON.stringify(name + ".marker")}, "mounted") }\n`,
  )
  writeFileSync(join(dir, "cordis.patch.yml"), `- insert:\n    - id: ${name}\n      name: ${name}\n`)
}

async function waitFor(predicate: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for Bun HMR replay")
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

describe("createBunHmr: registerConfig contract", () => {
  test("a file change runs the refresh callback serially; disposer stops watching", async () => {
    const root = tempRoot()
    const file = join(root, "cordis.patch.yml")
    writeFileSync(file, "[]\n")
    const ctx = new Context()
    const hmr = createBunHmr({ containers: [], ctx })
    // Mount the service onto the context like an official plugin would.
    await hmr.mount()
    try {
      let refreshes = 0
      let last: number | undefined
      const refresh = async () => {
        // Serialisation probe: sleep inside the first refresh; a concurrent
        // event must not interleave.
        await new Promise((r) => setTimeout(r, 200))
        last = ++refreshes
      }
      const disposer = await hmr.registerConfig(file, refresh)
      writeFileSync(file, "# one\n")
      // Await the real readiness signal instead of assuming the watcher fires
      // within a fixed delay: on a loaded machine a change event can arrive far
      // later than any sleep chosen here (which is why this waited 700ms and
      // still saw zero refreshes under a full parallel turbo run).
      await waitFor(() => refreshes === 1)
      expect(last).toBe(1)

      // A disposed watcher must be torn down and deregistered. Prove it without
      // a fixed delay: re-register the same path (only possible once the old
      // registration is gone), drive two real change cycles through the new
      // registration, and require the old callback never to fire again. A
      // surviving old watcher would observe the same two writes and push
      // `refreshes` past 1.
      await disposer()
      let replacements = 0
      const replacement = await hmr.registerConfig(file, async () => {
        replacements += 1
      })
      writeFileSync(file, "# two\n")
      await waitFor(() => replacements === 1)
      writeFileSync(file, "# three\n")
      await waitFor(() => replacements === 2)
      expect(refreshes).toBe(1)
      await replacement()
    } finally {
      await hmr.stop()
      await ctx.fiber.dispose()
    }
  }, 30_000)

  test("registering the same path twice throws", async () => {
    const root = tempRoot()
    const file = join(root, "cordis.patch.yml")
    writeFileSync(file, "[]\n")
    const ctx = new Context()
    const hmr = createBunHmr({ containers: [], ctx })
    await hmr.mount()
    try {
      await hmr.registerConfig(file, async () => {})
      await expect(hmr.registerConfig(file, async () => {})).rejects.toThrow(/already registered/)
    } finally {
      await hmr.stop()
      await ctx.fiber.dispose()
    }
  }, 30_000)

  test("a disposer is idempotent (second call is a no-op)", async () => {
    const root = tempRoot()
    const file = join(root, "cordis.patch.yml")
    writeFileSync(file, "[]\n")
    const ctx = new Context()
    const hmr = createBunHmr({ containers: [], ctx })
    await hmr.mount()
    try {
      const disposer = await hmr.registerConfig(file, async () => {})
      await disposer()
      // Second call must not throw.
      await disposer()
      expect(true).toBe(true)
    } finally {
      await hmr.stop()
      await ctx.fiber.dispose()
    }
  }, 30_000)

  test("refresh errors are logged and the watcher survives", async () => {
    const root = tempRoot()
    const file = join(root, "cordis.patch.yml")
    writeFileSync(file, "[]\n")
    const errors: string[] = []
    const ctx = new Context()
    const hmr = createBunHmr({
      containers: [],
      ctx,
      logger: {
        info: () => {},
        warn: (m) => errors.push(m),
        error: (m) => errors.push(m),
      },
    })
    await hmr.mount()
    try {
      let calls = 0
      await hmr.registerConfig(file, async () => {
        calls++
        throw new Error("refresh boom")
      })
      writeFileSync(file, "# change\n")
      await waitFor(() => errors.length === 1)
      expect(calls).toBe(1)
      expect(errors.join("\n")).toMatch(/refresh boom|reload/)
      // The watcher survived: a later change fires again.
      writeFileSync(file, "# change 2\n")
      await waitFor(() => errors.length === 2)
      expect(calls).toBe(2)
    } finally {
      await hmr.stop()
      await ctx.fiber.dispose()
    }
  }, 30_000)
})

describe("bun-hmr: composition-file replay (generation candidate replacement)", () => {
  test("mountDshTools reloads a user disable row through the Bun HMR service", async () => {
    const root = tempRoot()
    const name = "bun-hmr-fixture"
    installPlugin(root, name)
    await withProfileManifestWrite(profileDirOf(root, "ellamaka-tools"), (manifest) => {
      appendBundle(manifest, "@deepseek-ai/dsh-base")
      appendBundle(manifest, name)
    })
    const ctx = new Context()
    prepareDshProfiles(root)
    const host = await mountDshTools(ctx, { home: root, port: 0 })
    try {
      expect(ctx.get(`${name}.marker`, false)).toBe("mounted")
      const patchFile = join(profileDirOf(root, "ellamaka-tools"), "cordis.patch.yml")
      const hmr = ctx.get("hmr") as {
        registerConfig(filename: string, refresh: () => Promise<void>): Promise<unknown>
        runExclusive<T>(operation: () => Promise<T>): Promise<T>
        reconcileProfile(requiredIds?: readonly string[]): Promise<{ warnings: string[]; pending: unknown[] }>
      }
      await expect(hmr.registerConfig(patchFile, async () => {})).rejects.toThrow(/already registered/)
      const source = readFileSync(patchFile, "utf8").replace(/^\[\]\s*$/m, "")
      writeFileSync(patchFile, source + `\n- id: ${name}\n  disabled: true\n`)

      await waitFor(() => ctx.get(`${name}.marker`, false) === undefined)
      await hmr.runExclusive(async () => {
        writeFileSync(patchFile, "[]\n")
        const result = await hmr.reconcileProfile([name])
        expect(result.pending).toEqual([])
        expect(ctx.get(`${name}.marker`, false)).toBe("mounted")
      })
      const homePatchFile = join(root, "home", "cordis.patch.yml")
      writeFileSync(homePatchFile, `- id: ${name}\n  disabled: true\n`)
      await waitFor(() => ctx.get(`${name}.marker`, false) === undefined)
    } finally {
      await host.dispose()
      await ctx.fiber.dispose()
      rmSync(root, { recursive: true, force: true })
    }
  }, 30_000)
})
