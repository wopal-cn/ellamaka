type DshFetch = (input: URL, init: RequestInit) => Promise<Response>
type HeadersWithSetCookie = Headers & { getSetCookie?: () => string[] }
import { timingSafeEqual } from "node:crypto"
import * as nodeHttp from "node:http"
import type { Duplex } from "node:stream"

export const DSH_PROXY_SECRET_HEADER = "x-ellamaka-dsh-proxy"

export function isDshPath(pathname: string): boolean {
  return pathname === "/dsh" || pathname.startsWith("/dsh/")
}

export function isDshHttpProxyUrl(value: string, port: number | undefined): boolean {
  if (port === undefined || !URL.canParse(value)) return false
  const url = new URL(value)
  return (
    (url.protocol === "http:" || url.protocol === "ws:") &&
    url.hostname === "127.0.0.1" &&
    url.port === String(port) &&
    isDshPath(url.pathname)
  )
}

function secretMatches(actual: string | string[] | undefined, expected: string): boolean {
  if (typeof actual !== "string") return false
  const a = Buffer.from(actual)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

export function createDshProxy(fetch: DshFetch) {
  let target: URL | undefined
  const cookies = new Map<string, string>()

  function setTarget(value?: string): void {
    const next = value ? new URL(value) : undefined
    if (target?.origin !== next?.origin) cookies.clear()
    target = next
  }

  async function handle(request: Request): Promise<Response | undefined> {
    const url = new URL(request.url)
    if (!isDshPath(url.pathname) || !target) return undefined

    const headers = new Headers(request.headers)
    headers.delete("connection")
    headers.delete("content-length")
    headers.delete("cookie")
    headers.delete("host")
    headers.delete("origin")
    headers.delete("referer")
    headers.delete("sec-fetch-site")
    headers.delete(DSH_PROXY_SECRET_HEADER)
    headers.set("origin", target.origin)
    if (cookies.size) headers.set("cookie", [...cookies.values()].join("; "))

    const init: RequestInit & { duplex?: "half" } = {
      method: request.method,
      headers,
      redirect: "manual",
      signal: request.signal,
    }
    if (request.method !== "GET" && request.method !== "HEAD" && request.body) {
      init.body = request.body
      init.duplex = "half"
    }

    const response = await fetch(new URL(url.pathname + url.search, target), init)
    storeCookies(cookies, response.headers)
    const responseHeaders = new Headers(response.headers)
    responseHeaders.delete("set-cookie")
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders,
    })
  }

  return { handle, setTarget }
}

/**
 * The DSH session cookie captured from the browser-auth token exchange. The
 * http proxy reuses it for the requests it forwards, and a WS upgrade carries
 * the same `Cookie` header so the mux connection authenticates too.
 */
export function cookieHeader(cookies: Map<string, string>): string | undefined {
  return cookies.size ? [...cookies.values()].join("; ") : undefined
}

export function getSetCookieValues(headers: Headers): string[] {
  const getSetCookie = (headers as HeadersWithSetCookie).getSetCookie
  const values = getSetCookie?.call(headers)
  if (values?.length) return values
  const value = headers.get("set-cookie")
  return value ? [value] : []
}

/**
 * A real HTTP proxy for the DSH surface. The packaged renderer lives on the
 * privileged `em://renderer` origin, where Chromium refuses WebSocket URLs
 * ("The URL's scheme must be either 'http', 'https', 'ws', or 'wss'"). The
 * DSH realtime channel (remote.mux) needs WebSocket, so the desktop iframe
 * targets this standard-HTTP proxy instead: the same-origin cookie is
 * managed here, `/dsh/*` requests and WS upgrades are forwarded to the
 * sidecar target.
 */
export function createDshHttpProxy(options?: { secret?: string }) {
  const cookies = new Map<string, string>()
  let target: URL | undefined
  let listeningPort: number | undefined
  const secret = options?.secret

  function isAuthorized(headers: nodeHttp.IncomingHttpHeaders): boolean {
    if (!secret) return true
    return secretMatches(headers[DSH_PROXY_SECRET_HEADER], secret)
  }

  function isUpgradeAuthorized(headers: nodeHttp.IncomingHttpHeaders): boolean {
    if (isAuthorized(headers)) return true
    // Some Electron/Chromium builds omit custom webRequest headers on ws://
    // upgrades. A same-origin iframe already required the HTTP secret to load,
    // so an exact proxy-origin non-cross-site upgrade is also strictly internal.
    if (listeningPort === undefined) return false
    return headers.origin === `http://127.0.0.1:${listeningPort}` && headers["sec-fetch-site"] !== "cross-site"
  }

  function setTarget(value?: string): void {
    const next = value ? new URL(value) : undefined
    if (target?.origin !== next?.origin) cookies.clear()
    target = next
  }

  const server = nodeHttp.createServer((req, res) => {
    if (!target || !isDshPath(req.url ?? "/")) {
      res.writeHead(404)
      res.end()
      return
    }
    if (!isAuthorized(req.headers)) {
      res.writeHead(403, { "cache-control": "no-store" })
      res.end("forbidden")
      return
    }
    const url = new URL(req.url ?? "/", target)
    const headers: Record<string, string | string[] | undefined> = { ...req.headers }
    delete headers.host
    delete headers.origin
    delete headers.referer
    delete headers.cookie
    // Packaged Workbench runs on `em://renderer`, so Chromium marks the iframe
    // navigation (and its 303 redirect to `/dsh/`) with `Sec-Fetch-Site:
    // cross-site`. DSH's browser-trust fence refuses cross-site requests on all
    // routes with 403; once this proxy has verified the Electron-only secret,
    // strip the cross-site marker alongside the rewritten origin.
    delete headers["sec-fetch-site"]
    delete headers[DSH_PROXY_SECRET_HEADER]
    headers.origin = target.origin
    const cookie = cookieHeader(cookies)
    if (cookie) headers.cookie = cookie
    const proxyReq = nodeHttp.request(
      {
        method: req.method,
        hostname: target.hostname,
        port: target.port,
        path: url.pathname + url.search,
        headers,
      },
      (proxyRes) => {
        // A sidecar restart can reset an in-flight response after headers were
        // forwarded. IncomingMessage emits `error` independently of the
        // ClientRequest, so handle it here rather than crashing Electron Main.
        proxyRes.on("error", () => res.destroy())
        proxyRes.on("aborted", () => res.destroy())
        const setCookies = nodeHeaderSetCookies(proxyRes.headers)
        storeCookiesFromStrings(cookies, setCookies)
        delete proxyRes.headers["set-cookie"]
        res.writeHead(proxyRes.statusCode ?? 502, proxyRes.statusMessage ?? "", proxyRes.headers)
        proxyRes.pipe(res)
      },
    )
    req.on("error", () => proxyReq.destroy())
    res.on("error", () => proxyReq.destroy())
    res.on("close", () => proxyReq.destroy())
    proxyReq.on("error", () => {
      if (res.destroyed) return
      if (res.headersSent) {
        res.destroy()
        return
      }
      res.writeHead(502)
      res.end()
    })
    req.pipe(proxyReq)
  })

  // Forward DSH WebSocket upgrades to the sidecar's upgrade route.
  server.on("upgrade", (req, socket: Duplex, head) => {
    // Either peer may reset a WebSocket at any time (including a sidecar
    // restart). Duplex error events are independent from proxyReq errors.
    let upstream: Duplex | undefined
    const disconnect = () => {
      socket.destroy()
      upstream?.destroy()
    }
    socket.on("error", disconnect)
    if (!target || !isDshPath(req.url ?? "/")) {
      disconnect()
      return
    }
    if (!isUpgradeAuthorized(req.headers)) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n")
      disconnect()
      return
    }
    const url = new URL(req.url ?? "/", target)
    const headers: Record<string, string | string[] | undefined> = { ...req.headers }
    delete headers.host
    delete headers.origin
    delete headers.cookie
    delete headers["sec-fetch-site"]
    delete headers[DSH_PROXY_SECRET_HEADER]
    headers.origin = target.origin
    const cookie = cookieHeader(cookies)
    if (cookie) headers.cookie = cookie
    const proxyReq = nodeHttp.request({
      method: "GET",
      hostname: target.hostname,
      port: target.port,
      path: url.pathname + url.search,
      headers: { ...headers, connection: "Upgrade", upgrade: "websocket" },
    })
    socket.on("close", () => {
      upstream?.destroy()
      proxyReq.destroy()
    })
    proxyReq.on("upgrade", (proxyRes, proxySocket: Duplex, proxyHead) => {
      upstream = proxySocket
      proxySocket.on("error", disconnect)
      proxySocket.on("close", () => socket.destroy())
      const accept = proxyRes.headers["sec-websocket-accept"]
      if (typeof accept !== "string") {
        disconnect()
        return
      }
      const handshake = [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
      ]
      // DSH's Remote Mux negotiates permessage-deflate by default. The
      // upstream then sends RSV1-compressed frames. Dropping the extension
      // from the proxy's 101 response makes the browser reject those frames
      // and repeatedly reconnect. Preserve only the negotiated WS headers.
      for (const name of ["sec-websocket-extensions", "sec-websocket-protocol"] as const) {
        const value = proxyRes.headers[name]
        if (typeof value === "string") handshake.push(`${name}: ${value}`)
      }
      socket.write(`${handshake.join("\r\n")}\r\n\r\n`)
      if (proxyHead?.length) socket.write(proxyHead)
      if (head.length) proxySocket.write(head)
      proxySocket.pipe(socket)
      socket.pipe(proxySocket)
    })
    proxyReq.on("response", (response) => {
      response.resume()
      disconnect()
    })
    proxyReq.on("error", disconnect)
    proxyReq.end()
  })

  function listen(port: number): Promise<number> {
    return new Promise((resolve, reject) => {
      server.once("error", reject)
      server.listen(port, "127.0.0.1", () => {
        const address = server.address()
        listeningPort = typeof address === "object" && address ? address.port : port
        resolve(listeningPort)
      })
    })
  }

  return { server, listen, setTarget, cookies }
}

/** Extract set-cookie values from a node:http raw headers object. */
function nodeHeaderSetCookies(headers: nodeHttp.IncomingHttpHeaders): string[] {
  const value = headers["set-cookie"]
  if (Array.isArray(value)) return value
  return value ? [value] : []
}

function storeCookiesFromStrings(cookies: Map<string, string>, values: string[]): void {
  for (const value of values) {
    const pair = value.split(";", 1)[0]?.trim()
    if (!pair) continue
    const separator = pair.indexOf("=")
    if (separator <= 0) continue
    const name = pair.slice(0, separator)
    if (/(?:^|;)\s*max-age=0(?:;|$)/i.test(value)) {
      cookies.delete(name)
      continue
    }
    cookies.set(name, pair)
  }
}

function storeCookies(cookies: Map<string, string>, headers: Headers): void {
  for (const value of setCookieValues(headers)) {
    const pair = value.split(";", 1)[0]?.trim()
    if (!pair) continue
    const separator = pair.indexOf("=")
    if (separator <= 0) continue
    const name = pair.slice(0, separator)
    if (/(?:^|;)\s*max-age=0(?:;|$)/i.test(value)) {
      cookies.delete(name)
      continue
    }
    cookies.set(name, pair)
  }
}

function setCookieValues(headers: Headers): string[] {
  const getSetCookie = (headers as HeadersWithSetCookie).getSetCookie
  const values = getSetCookie?.call(headers)
  if (values?.length) return values
  const value = headers.get("set-cookie")
  return value ? [value] : []
}
