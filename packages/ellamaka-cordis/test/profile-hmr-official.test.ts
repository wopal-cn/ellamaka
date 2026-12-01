import { describe, expect, test } from "bun:test"
import type { Context } from "@deepseek-ai/cordis"
import { AsyncLocalStorage } from "node:async_hooks"
import { pathToFileURL } from "node:url"
import { createAppReady, createValidatedHmr, supportsOfficialHmr } from "../src/dsh-web"

const rootConfig = "/tmp/root-config.yml"
const path = pathToFileURL(rootConfig).href
type IncludeConfig = { path: string; patches: { id: string }[] }

function fixture(options: { apply?: () => void; rejectRestoreAt?: string } = {}) {
  const calls: string[] = []
  const logged: unknown[] = []
  const failure = new Error("original failure")
  const restoration = new Error("restoration failure")
  const include = {
    options: { name: "cordis:include", config: { path, patches: [{ id: "host" }] } },
    async update({ config }: { config: IncludeConfig }) {
      calls.push("update")
      if (options.rejectRestoreAt === "update") throw restoration
      this.options.config = config
    },
  }
  const loader = {
    entries: () => [include],
    async await() {
      calls.push("settle")
      if (options.rejectRestoreAt === "settle") throw restoration
    },
  }
  const ctx = {
    loader,
    get: () => loader,
    logger: { error: (error: unknown) => logged.push(error) },
  } as unknown as Context

  class FakeHmr {
    private readonly transaction = new AsyncLocalStorage<boolean>()

    runExclusive<T>(operation: () => Promise<T>) {
      return this.transaction.run(true, operation)
    }

    async reconcileProfile() {
      if (!this.transaction.getStore()) throw new Error("HMR profile reconciliation must run inside runExclusive")
      options.apply?.()
      if (options.rejectRestoreAt) include.options.config.patches[0].id = "bad"
      return { warnings: [], pending: [] }
    }
  }
  const Wrapped = createValidatedHmr(
    FakeHmr as unknown as typeof import("@deepseek-ai/dsh-hmr").default,
    ctx,
    rootConfig,
    async () => {
      const id = include.options.config.patches[0].id
      calls.push("validate " + id)
      if (id === "bad") throw failure
      if (options.rejectRestoreAt === "validate") throw restoration
    },
  )
  return { hmr: new Wrapped(), calls, include, logged, failure, restoration }
}

describe("official HMR availability", () => {
  test.each([
    { electron: undefined, bridge: true, loader: true, expected: false },
    { electron: "44.11.6", bridge: false, loader: true, expected: false },
    { electron: "44.11.6", bridge: true, loader: false, expected: false },
    { electron: "44.11.6", bridge: true, loader: true, expected: true },
  ])(
    "requires Electron, the realm bridge and the internal loader ($expected)",
    ({ electron, bridge, loader, expected }) => {
      const load = () => (id: string) =>
        id === "node-addon-require-builtin"
          ? { requireBuiltin: () => (bridge ? { internalBinding: () => {} } : undefined) }
          : { ModuleLoader: { fromInternal: () => (loader ? { version: "v2" } : undefined) } }
      expect(supportsOfficialHmr(rootConfig, electron, load)).toBe(expected)
    },
  )

  test("publishes readiness once at commit and honors unsubscription", () => {
    const ready = createAppReady()
    const calls: string[] = []
    ready.service.onReady(() => calls.push("early"))
    const unsubscribe = ready.service.onReady(() => calls.push("unsubscribed"))
    unsubscribe()
    expect(calls).toEqual([])
    ready.commit()
    ready.commit()
    ready.service.onReady(() => calls.push("late"))
    expect(calls).toEqual(["early", "late"])
  })
})

describe("official HMR validation", () => {
  test("runs Ellamaka validation after a successful reconciliation", async () => {
    const { hmr, calls } = fixture()
    expect(await hmr.runExclusive(() => hmr.reconcileProfile())).toEqual({ warnings: [], pending: [] })
    expect(calls).toEqual(["validate host"])
  })

  test("does not touch Include outside a transaction or when a preflight fails", async () => {
    const preflight = new Error("invalid profile patch")
    const { hmr, calls, include } = fixture({
      apply: () => {
        throw preflight
      },
    })
    await expect(hmr.reconcileProfile()).rejects.toThrow("must run inside runExclusive")
    await expect(hmr.runExclusive(() => hmr.reconcileProfile())).rejects.toBe(preflight)
    expect(calls).toEqual([])
    expect(include.options.config.patches).toEqual([{ id: "host" }])
  })

  test("restores an in-place patch mutation and validates the settled original configuration", async () => {
    const { hmr, calls, include, failure } = fixture({
      apply: () => {
        include.options.config.patches[0].id = "bad"
      },
    })
    await expect(hmr.runExclusive(() => hmr.reconcileProfile())).rejects.toBe(failure)
    expect(calls).toEqual(["validate bad", "update", "settle", "validate host"])
    expect(include.options.config.patches).toEqual([{ id: "host" }])
  })

  test.each(["update", "settle", "validate"])("preserves both errors when restoration fails at %s", async (stage) => {
    const { hmr, logged, failure, restoration } = fixture({ rejectRestoreAt: stage })
    const error = await hmr.runExclusive(() => hmr.reconcileProfile()).catch((error: unknown) => error)
    expect(error).toBeInstanceOf(AggregateError)
    expect((error as AggregateError).errors).toEqual([failure, restoration])
    expect(logged).toEqual([error])
  })
})
