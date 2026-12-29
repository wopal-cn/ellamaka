import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { childEnvironment, ensureEnvironmentDirectories, environmentPaths } from "../../src/dev/environment"
import { allocateListeners, confirmListener, identityState, launchProcess } from "../../src/dev/processes"
import { publish, requireStopped, serviceFacts, stopService } from "../../src/dev/services"

test("process and listener probes reject a foreign owner and clean only the registered process", async () => {
  const space = realpathSync(mkdtempSync(join(tmpdir(), "ellamaka-process-test-")))
  mkdirSync(join(space, ".wopal-space"))
  const paths = environmentPaths(space, "test")
  const sentinel = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("sentinel") })
  const [listener] = await allocateListeners(["test"])
  let child: Awaited<ReturnType<typeof launchProcess>> | undefined
  try {
    await ensureEnvironmentDirectories(paths)
    child = await launchProcess("web", {
      argv: [
        process.execPath,
        "--no-env-file",
        "-e",
        `Bun.serve({ hostname: '127.0.0.1', port: ${listener!.port}, fetch: () => new Response('owned') })`,
      ],
      cwd: space,
      env: childEnvironment(paths, "web"),
      log: join(paths.logs, "web", "fixture.log"),
    })
    const owned = child.record
    await confirmListener(listener!, owned, "/")
    await expect(
      confirmListener({ role: "foreign fixture", host: "127.0.0.1", port: sentinel.port! }, owned, "/"),
    ).rejects.toThrow(`pid=${process.pid}`)
    publish(paths, {
      version: 1,
      service: "web",
      worktree: space,
      branch: "fixture",
      commit: "0".repeat(40),
      options: { debug: false, cdpDebug: false },
      processes: [owned],
      listeners: [listener!],
      operation: null,
    })
    expect(serviceFacts(paths, "web").state).toBe("unhealthy")
    expect(() => requireStopped(paths)).toThrow("web")
    mkdirSync(join(paths.home, "logs"))
    const dshLog = join(paths.home, "logs", "dsh")
    writeFileSync(dshLog, "shared")
    await stopService(paths, "web", true)
    expect(identityState(owned)).toBe("gone")
    expect(await Bun.file(dshLog).text()).toBe("shared")
    expect(await (await fetch(`http://127.0.0.1:${sentinel.port}`)).text()).toBe("sentinel")
    expect(serviceFacts(paths, "web").state).toBe("stopped")
    requireStopped(paths)
    writeFileSync(join(paths.runtime, "web.json"), "corrupt")
    expect(serviceFacts(paths, "web").state).toBe("unknown")
    expect(() => requireStopped(paths)).toThrow("web")
  } finally {
    try {
      if (child && identityState(child.record) !== "gone") {
        // Test-owned process group; independent from the product stop path.
        process.kill(-child.record.pid, "SIGKILL")
        await child.exited
      }
      if (child) expect(identityState(child.record)).toBe("gone")
    } finally {
      await sentinel.stop(true)
      rmSync(space, { recursive: true, force: true })
    }
  }
})
