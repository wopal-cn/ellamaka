import { expect, test } from "bun:test"
import { join } from "node:path"
import { childEnvironment, ensureEnvironmentDirectories } from "../../src/dev/environment"
import { allocateListeners, launchProcess } from "../../src/dev/processes"
import { processFixture } from "./process-fixture"

test("a foreground child that exits before registration preserves its actual exit code", async () => {
  using temp = processFixture()
  await ensureEnvironmentDirectories(temp.paths)
  for (const code of [0, 7]) {
    const child = await launchProcess(
      "tui",
      {
        argv: [process.execPath, "--no-env-file", "-e", `process.exit(${code})`],
        cwd: temp.space,
        env: childEnvironment(temp.paths, "tui"),
        log: join(temp.paths.logs, "tui", "fixture.log"),
      },
      true,
      () => new Map(),
    )
    expect(child.record).toBeUndefined()
    expect(await child.exited).toBe(code)
  }
})

test("allocateListeners prefers legacy default ports and auto-increments past occupied ones", async () => {
  const block: ReturnType<typeof Bun.serve>[] = []
  let base = 0
  for (let attempt = 0; attempt < 20; attempt++) {
    const candidate = 42_000 + Math.floor(Math.random() * 10_000)
    const opened: ReturnType<typeof Bun.serve>[] = []
    try {
      for (let offset = 0; offset < 4; offset++) {
        opened.push(Bun.serve({ hostname: "127.0.0.1", port: candidate + offset, fetch: () => new Response("probe") }))
      }
      base = candidate
      await Promise.all(opened.map((server) => server.stop(true)))
      break
    } catch {
      await Promise.all(opened.map((server) => server.stop(true)))
    }
  }
  expect(base).toBeGreaterThan(0)
  // Hold the first port so backend bumps to base+1, forcing frontend past it to base+2.
  block.push(Bun.serve({ hostname: "127.0.0.1", port: base, fetch: () => new Response("busy") }))
  try {
    const preferred = { backend: base, frontend: base + 1, cdp: base + 3 }
    const listeners = await allocateListeners(["backend", "frontend", "cdp"], preferred)
    expect(listeners).toEqual([
      { role: "backend", host: "127.0.0.1", port: base + 1 },
      { role: "frontend", host: "127.0.0.1", port: base + 2 },
      { role: "cdp", host: "127.0.0.1", port: base + 3 },
    ])
    await expect(allocateListeners(["backend"], { backend: 0 })).rejects.toThrow("Invalid preferred port")
  } finally {
    await Promise.all(block.map((server) => server.stop(true)))
  }

  // A listener bound on [::1] must also be skipped even though 127.0.0.1 bind alone would succeed.
  let ipv6: ReturnType<typeof Bun.serve> | undefined
  try {
    ipv6 = Bun.serve({ hostname: "::1", port: 0, fetch: () => new Response("v6") })
  } catch {
    // Host has no IPv6 loopback; skip this assertion.
  }
  if (ipv6) {
    try {
      const [picked] = await allocateListeners(["backend"], { backend: ipv6.port! })
      expect(picked!.port).toBeGreaterThan(ipv6.port!)
    } finally {
      await ipv6.stop(true)
    }
  }
})
