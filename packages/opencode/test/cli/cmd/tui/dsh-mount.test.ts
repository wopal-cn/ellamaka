import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { inspect } from "node:util"
import { DEFAULT_DSH_RUNTIME_MANIFEST } from "@wopal/ellamaka-cordis/runtime"
import { mountDshIfEnabled } from "@/cli/cmd/tui/dsh-mount"
import { preparationToast } from "@/cli/cmd/tui/preparation-toast"
import { getDshStatus } from "@/workbench/dsh-status"
import { seedDshClosure } from "../../../fixture/dsh-closure"
import { scopedEnv } from "../../../fixture/process-env"

const CONTAINER_KEY = "__ellamakaDshContainer"

type ToolContainer = {
  get(name: "tools"): {
    execute(batch: unknown): Promise<{
      results: {
        callId: string
        result: { isError: boolean; error?: unknown; content?: { type: string; text?: string }[] }
      }[]
    }>
  }
  get(name: "sessions"): { list(): unknown[] } | undefined
}

function assertToolContainer(value: unknown): asserts value is ToolContainer {
  if (typeof value !== "object" || value === null) throw new Error("missing dsh tool container")
  const get = Reflect.get(value, "get")
  if (typeof get !== "function") throw new Error("invalid dsh tool container")
}

const dshHomes: string[] = []
let environment: Disposable

beforeEach(() => {
  environment = scopedEnv({ ELLAMAKA_DSH_TOOLS: undefined, DSH_HOME: undefined })
})

function tmpWopalHome(): string {
  const dir = mkdtempSync(join(tmpdir(), "dsh-tui-wopal-"))
  dshHomes.push(dir)
  return dir
}

afterEach(() => {
  environment[Symbol.dispose]()
  delete (globalThis as Record<string, unknown>)[CONTAINER_KEY]
  for (const dir of dshHomes.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe("tui CorePreparation presentation", () => {
  test("renders shared core.preparation events in the dedicated TUI surface", () => {
    const toast = preparationToast({
      step: "instance.plugin-dependencies",
      phase: "reconcile",
      elapsedMs: 1234,
      state: "PREPARING",
      current: 2,
      total: 3,
      unit: "directory",
    })
    expect(toast.title).toBe("Preparing runtime")
    expect(toast.message).toBe("instance.plugin-dependencies: reconcile · 1.2s · 2/3 directory")
    expect(toast.variant).toBe("info")
    // One continuously visible surface: the toast is replaced, not stacked.
    expect(toast.duration).toBe(5500)
  })

  test("maps the preparation state to the toast variant", () => {
    const base = { step: "host.closure", phase: "download", elapsedMs: 0 } as const
    expect(preparationToast({ ...base, state: "DEGRADED" }).variant).toBe("error")
    expect(preparationToast({ ...base, state: "BUSY" }).variant).toBe("warning")
    expect(preparationToast({ ...base, state: "READY" }).variant).toBe("info")
  })

  test("omits absent progress amounts and appends a diagnostic code", () => {
    expect(
      preparationToast({ step: "host.closure", phase: "verify", elapsedMs: 500, state: "PREPARING" }).message,
    ).toBe("host.closure: verify · 0.5s")
    expect(
      preparationToast({
        step: "host.closure",
        phase: "verify",
        elapsedMs: 500,
        state: "READY",
        code: "CLOSURE_MISSING",
      }).message,
    ).toBe("host.closure: verify · 0.5s · CLOSURE_MISSING")
  })
})

describe("tui dsh mount", () => {
  test("returns undefined when ELLAMAKA_DSH_TOOLS is disabled (kill switch =0)", async () => {
    using _disabled = scopedEnv({ ELLAMAKA_DSH_TOOLS: "0" })
    const wopalHome = tmpWopalHome()
    const handle = await mountDshIfEnabled({ wopalHome })
    expect(handle).toBeUndefined()
    expect(process.env.DSH_HOME).toBeUndefined()
    expect((globalThis as Record<string, unknown>)[CONTAINER_KEY]).toBeUndefined()
  })

  test("points B-class $DSH_HOME reads at the official-layout home on a ready mount", async () => {
    const wopalHome = tmpWopalHome()
    seedDshClosure(wopalHome)
    const handle = await mountDshIfEnabled({
      wopalHome,
      logDir: join(wopalHome, "logs"),
    })
    expect(handle).toBeDefined()
    // The host sets DSH_HOME=$WOPAL_HOME/dsh/home at process launch; the TUI
    // mount must match so env-reading plugins (e.g. agent presets) land in the
    // DSH home, never fall back to ~/.dsh.
    expect(process.env.DSH_HOME).toBe(join(wopalHome, "dsh", "home"))
    await handle!.dispose()
    expect(process.env.DSH_HOME).toBeUndefined()
  })

  test("mounts the tool container and executes grep without a live session", async () => {
    const wopalHome = tmpWopalHome()
    seedDshClosure(wopalHome)
    const handle = await mountDshIfEnabled({
      wopalHome,
      logDir: join(wopalHome, "logs"),
    })
    expect(handle).toBeDefined()

    try {
      const candidate = Reflect.get(globalThis, CONTAINER_KEY)
      expect(candidate).toBeDefined()
      assertToolContainer(candidate)
      const container = candidate

      const ws = mkdtempSync(join(tmpdir(), "dsh-tui-ws-"))
      dshHomes.push(ws)
      for (let i = 0; i < 400; i++) {
        writeFileSync(join(ws, `f${i}.txt`), `needle line ${i}\n`)
      }

      const tools = container.get("tools")
      const events: { type: string; seq: number; time: number; data: Record<string, unknown> }[] = []
      const session = {
        header: { id: `tui-${Date.now()}`, cwd: ws },
        get seq() {
          return events.length
        },
        eventAt: (seq: number) => events[seq],
        snapshotEvents: (from = 0, to = events.length) => events.slice(from, to),
        append: (type: string, data: Record<string, unknown>) => {
          const event = { type, seq: events.length, time: events.length, data }
          events.push(event)
          return event
        },
      }
      const batch = await tools.execute({
        calls: [
          {
            type: "tool-call",
            id: "tui-mount-call",
            name: "grep",
            arguments: JSON.stringify({ pattern: "needle", path: ws }),
          },
        ],
        signal: new AbortController().signal,
        agent: { session, ctx: { fiber: { assertActive: () => {} } } },
      })
      const result = batch.results.find((item) => item.callId === "tui-mount-call")?.result
      if (!result) throw new Error("Missing RC.3 grep tool batch result")
      const text = (result.content ?? []).map((b) => b.text ?? "").join("\n")
      expect(result.isError, inspect({ error: result.error, text }, { depth: 5 })).toBe(false)
      expect(text).toContain("250 of 400")

      const sessions = container.get("sessions")
      expect(sessions?.list() ?? []).toEqual([])
    } finally {
      await handle!.dispose()
    }
  }, 60_000)

  test("dispose clears the global container", async () => {
    const wopalHome = tmpWopalHome()
    seedDshClosure(wopalHome)
    const handle = await mountDshIfEnabled({
      wopalHome,
      logDir: join(wopalHome, "logs"),
    })
    expect(handle).toBeDefined()
    await handle!.dispose()
    expect((globalThis as Record<string, unknown>)[CONTAINER_KEY]).toBeUndefined()
  }, 60_000)

  test("a broken closure degrades instead of crashing the TUI (B-06)", async () => {
    const wopalHome = tmpWopalHome()
    const anchor = seedDshClosure(wopalHome)
    const closureRoot = dirname(dirname(dirname(dirname(anchor))))
    // Replace the symlinked @deepseek-ai tree (which points at the shared real
    // install) with a self-contained real tree whose @deepseek-ai/dsh package
    // has NO resolvable entry point — so the manager's loader gate (B-06)
    // degrades deterministically. All deps match the manifest's pinned
    // versions so the content check (B-03) passes and the loader gate fires.
    const aiDir = join(closureRoot, "node_modules", "@deepseek-ai")
    rmSync(aiDir, { recursive: true, force: true })
    mkdirSync(aiDir, { recursive: true })
    const manifest = DEFAULT_DSH_RUNTIME_MANIFEST
    for (const [name, version] of Object.entries(manifest.dependencies)) {
      // Keep the other direct dependencies seeded by the fixture intact.
      if (!name.startsWith("@deepseek-ai/")) continue
      // aiDir IS the @deepseek-ai scope; the scoped name "…/dsh" reduces to "dsh".
      const dir = join(aiDir, name.slice("@deepseek-ai/".length))
      mkdirSync(dir, { recursive: true })
      // dsh deliberately has NO entry point (the broken export).
      const pkg = name === "@deepseek-ai/dsh" ? { name, version } : { name, version, main: "index.js" }
      writeFileSync(join(dir, "package.json"), JSON.stringify(pkg))
    }
    let handle: unknown
    let error: unknown
    try {
      handle = await mountDshIfEnabled({
        wopalHome,
        logDir: join(wopalHome, "logs"),
      })
    } catch (e) {
      error = e
    }
    expect(error).toBeUndefined()
    expect(handle).toBeUndefined()
    expect((globalThis as Record<string, unknown>)[CONTAINER_KEY]).toBeUndefined()
  }, 60_000)

  test("a tool container whose plugins fail to activate degrades fully to disabled", async () => {
    const wopalHome = tmpWopalHome()
    seedDshClosure(wopalHome)
    // Publish the managed home state BEFORE the user patch lands: the
    // preparation service fail-closes on a non-empty home with unknown
    // version, and this test's subject is the activation gate, not home
    // adoption.
    const { prepareDshHome } = await import("@wopal/ellamaka-cordis/runtime")
    expect((await prepareDshHome({ wopalHome, closureVersion: DEFAULT_DSH_RUNTIME_MANIFEST.closureVersion })).ok).toBe(
      true,
    )
    // A user plugin row that can never activate: the bundle package does not
    // exist, so the loader import fails and the entry stays inactive. The
    // user patch layer lives in the harness-home profile area.
    const profileDir = join(wopalHome, "dsh", "home", "profiles", "ellamaka-tools")
    mkdirSync(profileDir, { recursive: true })
    writeFileSync(
      join(profileDir, "cordis.patch.yml"),
      ["- insert:", "    - id: broken-user-plugin", "      name: no-such-dsh-plugin-package", ""].join("\n"),
    )
    const handle = await mountDshIfEnabled({
      wopalHome,
      logDir: join(wopalHome, "logs"),
    })
    // Full degradation: no handle, no container handle, and the DSH status is
    // DISABLED (not "degraded" — nothing dsh remains serving).
    expect(handle).toBeUndefined()
    expect((globalThis as Record<string, unknown>)[CONTAINER_KEY]).toBeUndefined()
    expect(getDshStatus().tools).toBe("disabled")
  }, 60_000)
})
