import { afterEach, describe, expect, test } from "bun:test"
import net from "node:net"
import path from "node:path"
import { pathToFileURL } from "node:url"
import * as Log from "@wopal/ellamaka-core/util/log"
import { GlobalBus } from "../../src/bus/global"
import { Server } from "../../src/server/server"
import { GlobalPaths } from "../../src/server/routes/instance/httpapi/groups/global"
import { PtyPaths } from "../../src/server/routes/instance/httpapi/groups/pty"
import { withTimeout } from "../../src/util/timeout"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances, tmpdir } from "../fixture/fixture"
import { scopedEnv } from "../fixture/process-env"
import {
  authorization,
  restoreListenFlags,
  startListener,
  startNoAuthListener,
  stopListener as stop,
} from "./httpapi-listen-fixture"

void Log.init({ print: false })

afterEach(async () => {
  restoreListenFlags()
  await disposeAllInstances()
  await resetDatabase()
})

async function waitForGlobalEventListeners(count: number, label: string) {
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error(`${label}: expected ${count} global event listeners, found ${GlobalBus.listenerCount("event")}`))
    }, 2_000)

    const check = () => {
      if (GlobalBus.listenerCount("event") === count) {
        clearTimeout(timeout)
        resolve()
        return
      }
      setTimeout(check, 10)
    }

    check()
  })
}

async function openGlobalEventSocket(listener: Awaited<ReturnType<typeof startNoAuthListener>>) {
  return await new Promise<net.Socket>((resolve, reject) => {
    const socket = net.connect(listener.port, listener.hostname)
    let output = ""
    const timeout = setTimeout(() => {
      socket.destroy()
      reject(new Error("timed out waiting for global SSE connection"))
    }, 5_000)

    const onError = (error: Error) => {
      clearTimeout(timeout)
      reject(error)
    }
    socket.once("error", onError)
    socket.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8")
      if (!output.includes("server.connected")) return
      clearTimeout(timeout)
      socket.off("error", onError)
      resolve(socket)
    })
    socket.once("connect", () => {
      socket.write(`GET ${GlobalPaths.event} HTTP/1.1\r\nHost: ${listener.hostname}:${listener.port}\r\n\r\n`)
    })
  })
}

describe("managed health", () => {
  test("reports trusted startup identity plus Core/DSH readiness facts", async () => {
    using _managedEnv = scopedEnv({ ELLAMAKA_MANAGED_INSTANCE_ID: "managed-startup-123" })
    const listener = await startListener()
    try {
      const url = new URL(GlobalPaths.health, listener.url)
      url.searchParams.set("managedInstanceId", "request-forgery")
      const response = await fetch(url, {
        headers: {
          authorization: authorization(),
          "x-ellamaka-managed-instance-id": "header-forgery",
        },
      })
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({
        managedInstanceId: "managed-startup-123",
        dshRuntime: { closureVersion: expect.any(Number) },
      })
    } finally {
      await listener.stop()
    }
  })
})

describe("HttpApi Server.listen", () => {
  test("releases the global SSE listener when a real client disconnects", async () => {
    const baseline = GlobalBus.listenerCount("event")
    const listener = await startNoAuthListener()
    let socket: net.Socket | undefined

    try {
      socket = await openGlobalEventSocket(listener)
      await waitForGlobalEventListeners(baseline + 1, "SSE subscription was not established")

      socket.destroy()

      // This assertion intentionally runs before listener.stop(true). The old
      // response-stream scope only released GlobalBus during server shutdown,
      // which hid the leak in tests that stopped the listener first.
      await waitForGlobalEventListeners(baseline, "SSE disconnect did not release its subscription")
    } finally {
      socket?.destroy()
      await stop(listener, "timed out stopping global SSE listener")
    }
  })

  test("stop() gracefully closes an idle listener and is repeat-safe", async () => {
    const listener = await startListener()
    await withTimeout(listener.stop(), 10_000, "timed out waiting for graceful listener.stop()")
    await withTimeout(listener.stop(), 5_000, "timed out waiting for repeated graceful listener.stop()")
    await expect(
      fetch(new URL(PtyPaths.shells, listener.url), { headers: { authorization: authorization() } }),
    ).rejects.toThrow()
  })

  test("default in-process handler does not emit Effect HTTP response logs", async () => {
    let output = ""
    // oxlint-disable-next-line typescript-eslint/unbound-method -- restored in finally after temporarily capturing stderr.
    const original = process.stderr.write
    process.stderr.write = ((chunk) => {
      output += String(chunk)
      return true
    }) as typeof process.stderr.write
    try {
      const response = await Server.Default().app.request("/global/health", {
        headers: { authorization: authorization() },
      })
      expect(response.status).toBe(200)
    } finally {
      process.stderr.write = original
    }

    expect(output).not.toContain("Sent HTTP response")
  })

  test("plugin client requests reuse the listening server instance", async () => {
    await using tmp = await tmpdir({
      init: async (directory) => {
        const plugin = path.join(directory, "plugin.ts")
        const initialized = path.join(directory, "initialized.txt")
        const completed = path.join(directory, "completed.txt")
        await Bun.write(
          plugin,
          [
            "export default async function plugin(input) {",
            `  await Bun.write(${JSON.stringify(initialized)}, "initialized")`,
            "  queueMicrotask(async () => {",
            "    try {",
            "      await input.client.config.get()",
            `      await Bun.write(${JSON.stringify(completed)}, "completed")`,
            "    } catch (err) {",
            `      await Bun.write(${JSON.stringify(completed)}, "error:" + (err?.message ?? String(err)))`,
            "    }",
            "  })",
            "  return {}",
            "}",
            "",
          ].join("\n"),
        )
        return { initialized, completed, plugin: pathToFileURL(plugin).href }
      },
    })
    using _env = scopedEnv({
      OPENCODE_DISABLE_DEFAULT_PLUGINS: "1",
      OPENCODE_CONFIG_CONTENT: JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        plugin: [tmp.extra.plugin],
      }),
    })
    let listener: Awaited<ReturnType<typeof startListener>> | undefined
    try {
      listener = await startListener()
      const response = await fetch(new URL("/config", listener.url), {
        headers: { authorization: authorization(), "x-opencode-directory": tmp.path },
      })
      expect(response.status).toBe(200)
      await Bun.sleep(200)
      expect(await Bun.file(tmp.extra.initialized).text()).toBe("initialized")
      const completedFile = Bun.file(tmp.extra.completed)
      await withTimeout(
        (async () => {
          while (!(await completedFile.exists())) await Bun.sleep(10)
        })(),
        5_000,
        "timed out waiting for plugin client request",
      )
      expect(await completedFile.text()).toBe("completed")
    } finally {
      if (listener) await stop(listener, "timed out cleaning up plugin client listener").catch(() => undefined)
    }
  })

  test("port 0 prefers 4096 when free", async () => {
    if (!(await isPortFree(4096))) return
    const listener = await startListener()
    try {
      expect(listener.port).toBe(4096)
    } finally {
      await stop(listener, "timed out cleaning up port-0 prefers-4096 listener")
    }
  })

  test("port 0 falls back when 4096 is taken", async () => {
    const blocker = await occupyPort(4096)
    if (!blocker) return
    try {
      const listener = await startListener()
      try {
        expect(listener.port).not.toBe(4096)
        expect(listener.port).toBeGreaterThan(0)
      } finally {
        await stop(listener, "timed out cleaning up port-0 fallback listener")
      }
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()))
    }
  })
})

function isPortFree(port: number) {
  return new Promise<boolean>((resolve) => {
    const probe = net.createServer()
    probe.once("error", () => resolve(false))
    probe.once("listening", () => probe.close(() => resolve(true)))
    probe.listen(port, "127.0.0.1")
  })
}

function occupyPort(port: number) {
  return new Promise<net.Server | undefined>((resolve) => {
    const server = net.createServer()
    server.once("error", () => resolve(undefined))
    server.listen(port, "127.0.0.1", () => resolve(server))
  })
}
