import { describe, expect, test } from "bun:test"
import { createServer } from "node:http"
import { connect } from "node:net"
import { createDshHttpProxy, DSH_PROXY_SECRET_HEADER } from "./dsh-proxy"

describe("createDshHttpProxy browser-trust boundary", () => {
  test("enforces the proxy secret and strips sec-fetch-site for oc://renderer iframe navigations", async () => {
    const seenHeaders: Array<Record<string, string | string[] | undefined>> = []
    const backend = createServer((req, res) => {
      seenHeaders.push({ ...req.headers })
      if (req.headers["sec-fetch-site"] === "cross-site") {
        res.writeHead(403, { "cache-control": "no-store" })
        res.end("forbidden")
        return
      }
      res.writeHead(200, { "content-type": "text/html" })
      res.end("<!doctype html><h1>dsh ok</h1>")
    })
    await new Promise<void>((resolve) => backend.listen(0, "127.0.0.1", resolve))
    const backendAddr = backend.address()
    const backendPort = typeof backendAddr === "object" && backendAddr ? backendAddr.port : 0

    const secret = "test-electron-proxy-secret"
    const proxy = createDshHttpProxy({ secret })
    proxy.setTarget(`http://127.0.0.1:${backendPort}`)
    const port = await proxy.listen(0)

    try {
      const denied = await fetch(`http://127.0.0.1:${port}/dsh/`, {
        headers: { "sec-fetch-site": "cross-site" },
      })
      expect(denied.status).toBe(403)
      expect(await denied.text()).toBe("forbidden")
      expect(seenHeaders).toHaveLength(0)

      const allowed = await fetch(`http://127.0.0.1:${port}/dsh/`, {
        headers: {
          "sec-fetch-site": "cross-site",
          [DSH_PROXY_SECRET_HEADER]: secret,
        },
      })
      expect(allowed.status).toBe(200)
      expect(await allowed.text()).toContain("dsh ok")
      expect(seenHeaders).toHaveLength(1)
      expect(seenHeaders[0]?.["sec-fetch-site"]).toBeUndefined()
      expect(seenHeaders[0]?.[DSH_PROXY_SECRET_HEADER]).toBeUndefined()
      expect(seenHeaders[0]?.origin).toBe(`http://127.0.0.1:${backendPort}`)
    } finally {
      proxy.server.close()
      await new Promise<void>((resolve) => backend.close(() => resolve()))
    }
  })

  test("WS upgrade rejects foreign origins when secret is set and strips sec-fetch-site for authorized upgrades", async () => {
    const backend = createServer((_req, res) => {
      res.writeHead(404)
      res.end()
    })
    const seenUpgrades: Array<Record<string, string | string[] | undefined>> = []
    backend.on("upgrade", (req, socket) => {
      seenUpgrades.push({ ...req.headers })
      socket.write(
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ok\r\n\r\n",
      )
      socket.end()
    })
    await new Promise<void>((resolve) => backend.listen(0, "127.0.0.1", resolve))
    const backendAddr = backend.address()
    const backendPort = typeof backendAddr === "object" && backendAddr ? backendAddr.port : 0

    const secret = "ws-proxy-secret"
    const proxy = createDshHttpProxy({ secret })
    proxy.setTarget(`http://127.0.0.1:${backendPort}`)
    const port = await proxy.listen(0)

    const sendUpgrade = (extraHeaders: string[]) =>
      new Promise<string>((resolve, reject) => {
        const sock = connect(port, "127.0.0.1", () => {
          sock.write(
            [
              "GET /dsh/api/remote.mux HTTP/1.1",
              `Host: 127.0.0.1:${port}`,
              "Connection: Upgrade",
              "Upgrade: websocket",
              `Sec-WebSocket-Key: ${Buffer.from("0123456789abcdef").toString("base64")}`,
              "Sec-WebSocket-Version: 13",
              ...extraHeaders,
              "",
              "",
            ].join("\r\n"),
          )
        })
        let data = ""
        sock.on("data", (chunk) => {
          data += chunk.toString("utf8")
          if (data.includes("\r\n\r\n")) {
            sock.destroy()
            resolve(data)
          }
        })
        sock.on("error", reject)
        sock.on("end", () => resolve(data))
      })

    try {
      const denied = await sendUpgrade(["Origin: https://evil.example", "Sec-Fetch-Site: cross-site"])
      expect(denied).toContain("403 Forbidden")
      expect(seenUpgrades).toHaveLength(0)

      const sameOrigin = await sendUpgrade([`Origin: http://127.0.0.1:${port}`, "Sec-Fetch-Site: same-origin"])
      expect(sameOrigin).toContain("101 Switching Protocols")
      expect(seenUpgrades).toHaveLength(1)
      expect(seenUpgrades[0]?.["sec-fetch-site"]).toBeUndefined()
      expect(seenUpgrades[0]?.origin).toBe(`http://127.0.0.1:${backendPort}`)
    } finally {
      proxy.server.close()
      await new Promise<void>((resolve) => backend.close(() => resolve()))
    }
  })
})
