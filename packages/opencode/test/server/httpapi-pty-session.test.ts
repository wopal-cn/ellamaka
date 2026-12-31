import { afterEach, describe, expect, test } from "bun:test"
import * as Log from "@wopal/ellamaka-core/util/log"
import { Effect, Queue, Schema } from "effect"
import { HttpClient, HttpClientRequest } from "effect/unstable/http"
import * as Socket from "effect/unstable/socket/Socket"
import { Pty } from "../../src/pty"
import { PtyPaths } from "../../src/server/routes/instance/httpapi/groups/pty"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances, tmpdir, tmpdirScoped } from "../fixture/fixture"
import { directoryHeader, ptyApp, ptyEffectIt, ptyServerUrl } from "./httpapi-pty-fixture"

void Log.init({ print: false })

afterEach(async () => {
  await disposeAllInstances()
  await resetDatabase()
})

describe("pty HttpApi bridge sessions", () => {
  test("serves PTY JSON routes through experimental Effect routes", async () => {
    await using tmp = await tmpdir({ git: true, config: { formatter: false, lsp: false } })
    const headers = { "x-opencode-directory": tmp.path }
    const list = await ptyApp().request(PtyPaths.list, { headers })
    expect(list.status).toBe(200)
    expect(await list.json()).toEqual([])

    const created = await ptyApp().request(PtyPaths.create, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ command: "/usr/bin/env", args: ["sh", "-c", "sleep 5"], title: "demo" }),
    })
    expect(created.status).toBe(200)
    const info = await created.json()

    try {
      expect(info).toMatchObject({ title: "demo", command: "/usr/bin/env", status: "running" })

      const found = await ptyApp().request(PtyPaths.get.replace(":ptyID", info.id), { headers })
      expect(found.status).toBe(200)
      expect(await found.json()).toMatchObject({ id: info.id, title: "demo" })

      const updated = await ptyApp().request(PtyPaths.update.replace(":ptyID", info.id), {
        method: "PUT",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ title: "renamed", size: { cols: 80, rows: 24 } }),
      })
      expect(updated.status).toBe(200)
      expect(await updated.json()).toMatchObject({ id: info.id, title: "renamed" })
    } finally {
      await ptyApp().request(PtyPaths.remove.replace(":ptyID", info.id), { method: "DELETE", headers })
    }

    const missing = await ptyApp().request(PtyPaths.get.replace(":ptyID", info.id), { headers })
    expect(missing.status).toBe(404)
    expect(await missing.json()).toEqual({
      _tag: "PtyNotFoundError",
      ptyID: info.id,
      message: `PTY session not found: ${info.id}`,
    })

    const missingUpdate = await ptyApp().request(PtyPaths.update.replace(":ptyID", info.id), {
      method: "PUT",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ title: "missing" }),
    })
    expect(missingUpdate.status).toBe(404)
    expect(await missingUpdate.json()).toEqual({
      _tag: "PtyNotFoundError",
      ptyID: info.id,
      message: `PTY session not found: ${info.id}`,
    })

    const missingRemove = await ptyApp().request(PtyPaths.remove.replace(":ptyID", info.id), {
      method: "DELETE",
      headers,
    })
    expect(missingRemove.status).toBe(404)
    expect(await missingRemove.json()).toEqual({
      _tag: "PtyNotFoundError",
      ptyID: info.id,
      message: `PTY session not found: ${info.id}`,
    })
  })

  ptyEffectIt.live("serves PTY websocket output and input through Effect routes", () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped({ git: true, config: { formatter: false, lsp: false } })
      const created = yield* HttpClientRequest.post(PtyPaths.create).pipe(
        directoryHeader(dir),
        HttpClientRequest.bodyJson({ command: "/bin/cat", title: "websocket" }),
        Effect.flatMap(HttpClient.execute),
      )
      expect(created.status).toBe(200)
      const info = yield* Schema.decodeUnknownEffect(Pty.Info)(yield* created.json)

      const socket = yield* Socket.makeWebSocket(
        `${(yield* ptyServerUrl()).replace(/^http/, "ws")}${PtyPaths.connect.replace(":ptyID", info.id)}?cursor=-1&directory=${encodeURIComponent(dir)}`,
        { closeCodeIsError: () => false },
      )
      const messages = yield* Queue.unbounded<string>()
      yield* socket
        .runRaw((message) =>
          Queue.offer(messages, typeof message === "string" ? message : new TextDecoder().decode(message)),
        )
        .pipe(Effect.catch(() => Effect.void))
        .pipe(Effect.forkScoped)
      const write = yield* socket.writer

      const takeUntil = (expected: string, seen = ""): Effect.Effect<string, unknown> =>
        Effect.gen(function* () {
          const next = seen + (yield* Queue.take(messages).pipe(Effect.timeout("5 seconds")))
          if (next.includes(expected)) return next
          return yield* takeUntil(expected, next)
        })

      yield* write("ping-route\n")
      expect(yield* takeUntil("ping-route")).toContain("ping-route")
      yield* write(new Socket.CloseEvent(1000, "done")).pipe(Effect.catch(() => Effect.void))

      const removed = yield* HttpClientRequest.delete(PtyPaths.remove.replace(":ptyID", info.id)).pipe(
        directoryHeader(dir),
        HttpClient.execute,
      )
      expect(removed.status).toBe(200)
    }),
  )
})
