import windowState from "electron-window-state"
import { resolveThemeVariant } from "@wopal/ui/theme/resolve"
import type { DesktopTheme } from "@wopal/ui/theme/types"
import oc2ThemeJson from "../../../ui/src/theme/themes/oc-2.json"
import { app, BrowserWindow, dialog, net, nativeImage, nativeTheme, protocol } from "electron"
import { randomBytes } from "node:crypto"
import { dirname, isAbsolute, join, relative, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import type { TitlebarTheme } from "../preload/types"
import { createDshHttpProxy, createDshProxy, DSH_PROXY_SECRET_HEADER, isDshHttpProxyUrl, isDshPath } from "./dsh-proxy"
import { exportDebugLogs, write as writeLog } from "./logging"
import { getStore } from "./store"
import { createUnresponsiveSampler } from "./unresponsive"
import { createWindowShowGuard } from "./window-show-guard"
import { mainWindowChrome } from "./window-chrome"

const root = dirname(fileURLToPath(import.meta.url))
const rendererRoot = join(root, "../renderer")
const rendererProtocol = "em"
const legacyRendererProtocol = "oc"
const rendererHost = "renderer"
const migrateOriginPath = "/__migrate-origin"
const RENDERER_ORIGIN_MIGRATED_KEY = "rendererOriginMigrated"
const clipboardWritePermission = "clipboard-sanitized-write"
const notificationPermission = "notifications"
const rendererPermissions = new Set([clipboardWritePermission, notificationPermission])
const oc2Theme = oc2ThemeJson as DesktopTheme
const oc2Background = {
  light: resolveThemeVariant(oc2Theme.light, false)["background-base"],
  dark: resolveThemeVariant(oc2Theme.dark, true)["background-base"],
}
const documentPolicyHeader = "Document-Policy"
const jsCallStacksDocumentPolicy = "include-js-call-stacks-in-crash-reports"
// The DSH proxy forwards the browser-auth token exchange, which answers with
// a 303 + Set-Cookie. Electron's `net.fetch` cannot surface manual redirects
// (`redirect: "manual"` throws "Redirect was cancelled"), so the proxy uses
// the Node/undici `fetch` — it returns the 303 response as-is and lets the
// proxy capture the session cookie for subsequent requests.
const dshProxy = createDshProxy((url, init) => fetch(url.toString(), init))
// The packaged renderer origin (`em://renderer`) refuses WebSocket URLs, so
// the DSH iframe targets this standard-HTTP proxy (with WS upgrade support)
// instead of the em:// handler. Both proxies share the same sidecar target.
const dshHttpProxySecret = randomBytes(24).toString("hex")
const dshHttpProxy = createDshHttpProxy({ secret: dshHttpProxySecret })
let dshHttpProxyPort: number | undefined
// Port 0: the OS assigns a free port so the packaged app and dev instances
// can run side by side without an EADDRINUSE race (the listen() promise
// resolves with the actual bound port).
void dshHttpProxy
  .listen(0)
  .then((port) => {
    dshHttpProxyPort = port
    writeLog("protocol", "dsh http proxy listening", { port })
  })
  .catch((error) => {
    writeLog("protocol", "dsh http proxy listen failed", { error }, "error")
  })

protocol.registerSchemesAsPrivileged([
  {
    scheme: rendererProtocol,
    privileges: {
      secure: true,
      standard: true,
      supportFetchAPI: true,
    },
  },
  // Kept privileged solely so the one-time startup migration can read legacy
  // `oc://renderer` localStorage before unhandling the scheme.
  {
    scheme: legacyRendererProtocol,
    privileges: {
      secure: true,
      standard: true,
      supportFetchAPI: true,
    },
  },
])

let backgroundColor: string | undefined
let relaunchHandler = () => {
  app.relaunch()
  app.exit(0)
}
const titlebarThemes = new WeakMap<BrowserWindow, Partial<TitlebarTheme>>()
const titlebarOverlayWindows = new WeakSet<BrowserWindow>()
const titlebarHeight = 40

export function setRelaunchHandler(handler: () => void) {
  relaunchHandler = handler
}

export function setBackgroundColor(color: string) {
  backgroundColor = color
  BrowserWindow.getAllWindows().forEach((win) => win.setBackgroundColor(color))
}

export function getBackgroundColor(): string | undefined {
  return backgroundColor
}

export function setDshProxyTarget(url?: string) {
  dshProxy.setTarget(url)
  dshHttpProxy.setTarget(url)
}

/** The standard-HTTP DSH proxy origin (packaged iframe target); undefined before listen. */
export function getDshHttpProxyOrigin(): string | undefined {
  return dshHttpProxyPort === undefined ? undefined : `http://127.0.0.1:${dshHttpProxyPort}`
}

function iconsDir() {
  return app.isPackaged ? join(process.resourcesPath, "icons") : join(root, "../../resources/icons")
}

function iconPath() {
  const ext = process.platform === "win32" ? "ico" : "png"
  return join(iconsDir(), `icon.${ext}`)
}

function tone() {
  return nativeTheme.shouldUseDarkColors ? "dark" : "light"
}

function defaultBackgroundColor() {
  return oc2Background[tone()]
}

function overlay(theme: Partial<TitlebarTheme> = {}, zoom = 1) {
  const mode = theme.mode ?? tone()
  return {
    color: "#00000000",
    symbolColor: mode === "dark" ? "white" : "black",
    height: Math.max(titlebarHeight, Math.round(titlebarHeight * zoom)),
  }
}

export function setTitlebar(win: BrowserWindow, theme: Partial<TitlebarTheme> = {}) {
  titlebarThemes.set(win, theme)
  updateTitlebar(win)
}

export function updateTitlebar(win: BrowserWindow) {
  if (process.platform !== "win32" || !titlebarOverlayWindows.has(win)) return
  win.setTitleBarOverlay(overlay(titlebarThemes.get(win), win.webContents.getZoomFactor()))
}

export function setDockIcon() {
  if (process.platform !== "darwin") return
  const icon = nativeImage.createFromPath(join(iconsDir(), "dock.png"))
  if (!icon.isEmpty()) app.dock?.setIcon(icon)
}

export function createMainWindow() {
  const state = windowState({
    defaultWidth: 1280,
    defaultHeight: 800,
  })

  const win = new BrowserWindow({
    x: state.x,
    y: state.y,
    width: state.width,
    height: state.height,
    show: false,
    title: "Ellamaka",
    icon: iconPath(),
    backgroundColor: backgroundColor ?? defaultBackgroundColor(),
    ...mainWindowChrome(process.platform),
    webPreferences: {
      preload: join(root, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  allowRendererPermissions(win)
  wireWindowRecovery(win, "main")

  win.webContents.session.webRequest.onBeforeSendHeaders((details, callback) => {
    const { requestHeaders } = details
    upsertKeyValue(requestHeaders, "Access-Control-Allow-Origin", ["*"])
    if (isDshHttpProxyUrl(details.url, dshHttpProxyPort)) {
      upsertKeyValue(requestHeaders, DSH_PROXY_SECRET_HEADER, dshHttpProxySecret)
    }
    callback({ requestHeaders })
  })

  win.webContents.session.webRequest.onHeadersReceived((details, callback) => {
    const { responseHeaders = {} } = details
    addRendererHeaders(details.url, responseHeaders)
    callback({ responseHeaders })
  })

  state.manage(win)
  loadWindow(win, "index.html")
  wireZoom(win)

  // On some Windows VMs (VMware SVGA 3D virtual GPU) the GPU-composited first
  // frame never completes, so `ready-to-show` never fires and the window
  // stays hidden. The guard shows the window on ready-to-show as usual, and
  // force-shows it after a fallback timeout if the first frame never lands.
  const showGuard = createWindowShowGuard(win)
  win.once("ready-to-show", () => {
    showGuard.showIfNeeded()
  })
  win.once("closed", () => {
    showGuard.cancel()
  })

  return win
}

export function createLoadingWindow() {
  const mode = tone()
  const win = new BrowserWindow({
    width: 640,
    height: 480,
    resizable: false,
    center: true,
    show: true,
    autoHideMenuBar: true,
    icon: iconPath(),
    backgroundColor: backgroundColor ?? defaultBackgroundColor(),
    ...(process.platform === "darwin" ? { titleBarStyle: "hidden" as const } : {}),
    ...(process.platform === "win32"
      ? {
          frame: false,
          titleBarStyle: "hidden" as const,
          titleBarOverlay: overlay({ mode }),
        }
      : {}),
    webPreferences: {
      preload: join(root, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  if (process.platform === "win32") titlebarOverlayWindows.add(win)

  allowRendererPermissions(win)
  wireWindowRecovery(win, "loading")

  loadWindow(win, "loading.html")

  return win
}

export function registerRendererProtocol() {
  if (protocol.isProtocolHandled(rendererProtocol)) return

  protocol.handle(rendererProtocol, async (request) => {
    const url = new URL(request.url)
    if (url.host !== rendererHost) {
      writeLog("protocol", "rejected host", { url: request.url }, "warn")
      return new Response("Not found", { status: 404 })
    }

    if (url.pathname === migrateOriginPath) {
      return new Response("<!doctype html>", { headers: { "content-type": "text/html; charset=utf-8" } })
    }

    if (isDshPath(url.pathname)) {
      try {
        const response = await dshProxy.handle(request)
        if (response) return response
        return new Response("DSH unavailable", { status: 503 })
      } catch (error) {
        writeLog("protocol", "dsh proxy error", { url: request.url, error }, "error")
        return new Response("DSH unavailable", { status: 502 })
      }
    }

    const file = resolve(rendererRoot, `.${decodeURIComponent(url.pathname)}`)
    const rel = relative(rendererRoot, file)
    if (rel.startsWith("..") || isAbsolute(rel)) {
      writeLog("protocol", "rejected path", { url: request.url, file }, "warn")
      return new Response("Not found", { status: 404 })
    }

    try {
      const response = await net.fetch(pathToFileURL(file).toString())
      if (response.status >= 400) {
        writeLog(
          "protocol",
          "fetch failed",
          {
            url: request.url,
            file,
            status: response.status,
            statusText: response.statusText,
          },
          "error",
        )
      }
      return addDocumentPolicy(response, file)
    } catch (error) {
      writeLog("protocol", "fetch error", { url: request.url, file, error }, "error")
      return new Response("Not found", { status: 404 })
    }
  })
}

export interface OriginStorageMigrationDeps {
  readonly isPackaged?: boolean
  readonly isMigrated?: () => boolean
  readonly markMigrated?: () => void
  readonly registerLegacyProtocol?: () => void
  readonly unregisterLegacyProtocol?: () => void
  readonly readEntries?: (url: string) => Promise<Array<[string, string]>>
  readonly writeEntries?: (url: string, entries: Array<[string, string]>) => Promise<number>
  readonly log?: (level: "info" | "warn", message: string, data?: Record<string, unknown>) => void
}

/**
 * One-time startup migration of Chromium `localStorage` from the legacy
 * `oc://renderer` origin to `em://renderer` (theme ID/scheme/CSS cache,
 * pinned sessions, expanded spaces). Only writes keys missing on the target
 * origin, immediately unhandles `oc://`, and fails open so startup is never
 * blocked.
 */
export async function migrateRendererOriginStorage(
  deps: OriginStorageMigrationDeps = {},
): Promise<{ migrated: boolean; copied: number }> {
  const isPackaged = deps.isPackaged ?? app.isPackaged
  if (!isPackaged) return { migrated: false, copied: 0 }

  const isMigrated = deps.isMigrated ?? (() => Boolean(getStore().get(RENDERER_ORIGIN_MIGRATED_KEY)))
  if (isMigrated()) return { migrated: false, copied: 0 }

  const log =
    deps.log ??
    ((level: "info" | "warn", message: string, data?: Record<string, unknown>) =>
      writeLog("migration", message, data, level))

  const legacyUrl = `${legacyRendererProtocol}://${rendererHost}${migrateOriginPath}`
  const targetUrl = `${rendererProtocol}://${rendererHost}${migrateOriginPath}`

  const registerLegacy =
    deps.registerLegacyProtocol ??
    (() => {
      if (protocol.isProtocolHandled(legacyRendererProtocol)) return
      protocol.handle(legacyRendererProtocol, (request) => {
        const url = new URL(request.url)
        if (url.host === rendererHost && url.pathname === migrateOriginPath) {
          return new Response("<!doctype html>", { headers: { "content-type": "text/html; charset=utf-8" } })
        }
        return new Response("Not found", { status: 404 })
      })
    })
  const unregisterLegacy =
    deps.unregisterLegacyProtocol ??
    (() => {
      if (protocol.isProtocolHandled(legacyRendererProtocol)) protocol.unhandle(legacyRendererProtocol)
    })

  let hiddenWin: BrowserWindow | undefined
  const ensureHiddenWindow = () => {
    hiddenWin ??= new BrowserWindow({
      show: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    })
    return hiddenWin
  }

  const readEntries =
    deps.readEntries ??
    (async (url: string) => {
      const win = ensureHiddenWindow()
      await win.loadURL(url)
      const raw = (await win.webContents.executeJavaScript("JSON.stringify(Object.entries(localStorage))")) as unknown
      if (typeof raw !== "string") return []
      const parsed = JSON.parse(raw) as unknown
      if (!Array.isArray(parsed)) return []
      return parsed.filter(
        (item): item is [string, string] =>
          Array.isArray(item) && item.length === 2 && typeof item[0] === "string" && typeof item[1] === "string",
      )
    })

  const writeEntries =
    deps.writeEntries ??
    (async (url: string, entries: Array<[string, string]>) => {
      const win = ensureHiddenWindow()
      await win.loadURL(url)
      const payload = JSON.stringify(entries)
      const copied = (await win.webContents.executeJavaScript(
        `(() => {
          const items = ${payload};
          let count = 0;
          for (const [k, v] of items) {
            if (localStorage.getItem(k) === null) {
              localStorage.setItem(k, v);
              count++;
            }
          }
          return count;
        })()`,
      )) as unknown
      return typeof copied === "number" ? copied : 0
    })

  registerLegacy()
  try {
    const entries = await readEntries(legacyUrl)
    const copied = entries.length > 0 ? await writeEntries(targetUrl, entries) : 0
    const markMigrated = deps.markMigrated ?? (() => getStore().set(RENDERER_ORIGIN_MIGRATED_KEY, true))
    markMigrated()
    log("info", "renderer origin localStorage migration complete", {
      from: `${legacyRendererProtocol}://${rendererHost}`,
      to: `${rendererProtocol}://${rendererHost}`,
      found: entries.length,
      copied,
    })
    return { migrated: true, copied }
  } catch (error) {
    log("warn", "renderer origin localStorage migration failed; continuing startup", { error })
    return { migrated: false, copied: 0 }
  } finally {
    if (hiddenWin && !hiddenWin.isDestroyed()) hiddenWin.destroy()
    try {
      unregisterLegacy()
    } catch {}
  }
}

function loadWindow(win: BrowserWindow, html: string) {
  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (devUrl) {
    const url = new URL(html, devUrl)
    void win.loadURL(url.toString())
    return
  }

  void win.loadURL(`${rendererProtocol}://${rendererHost}/${html}`)
}

function wireWindowRecovery(win: BrowserWindow, name: string) {
  let showing = false
  const sampler = createUnresponsiveSampler(win, name)

  const handle = async (button: string | undefined, wait: boolean) => {
    if (button === "Export Logs") {
      const sampling = sampler.stopAndFlush()
      await exportDebugLogs().catch((error) => writeLog("main", "failed to export debug logs", { error }, "error"))
      if (wait && sampling) sampler.start()
      return true
    }
    if (button === "Relaunch") {
      sampler.stopAndFlush()
      relaunchHandler()
      return false
    }
    if (button === "Quit") {
      sampler.stopAndFlush()
      app.quit()
    }
    return false
  }

  const show = async (message: string, detail: string, wait: boolean) => {
    if (showing || win.isDestroyed()) return
    showing = true
    try {
      while (!win.isDestroyed()) {
        const buttons = wait ? ["Relaunch", "Export Logs", "Keep Waiting"] : ["Relaunch", "Export Logs", "Quit"]
        const result = await dialog.showMessageBox(win, {
          type: "warning",
          buttons,
          defaultId: 0,
          cancelId: 2,
          message,
          detail,
        })
        if (await handle(buttons[result.response], wait)) continue
        return
      }
    } finally {
      showing = false
    }
  }

  const failed = (
    event: string,
    errorCode: number,
    errorDescription: string,
    validatedURL: string,
    isMainFrame: boolean,
  ) => {
    writeLog(
      "window",
      "renderer load failed",
      {
        window: name,
        event,
        errorCode,
        errorDescription,
        validatedURL,
        currentURL: win.webContents.getURL(),
        isMainFrame,
      },
      "error",
    )

    if (!isMainFrame || errorCode === -3) return
    void show(
      "Ellamaka failed to load",
      [`Window: ${name}`, `URL: ${validatedURL}`, `Error: ${errorCode} ${errorDescription}`].join("\n"),
      false,
    )
  }

  win.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    failed("did-fail-load", errorCode, errorDescription, validatedURL, isMainFrame)
  })
  win.webContents.on("did-fail-provisional-load", (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    failed("did-fail-provisional-load", errorCode, errorDescription, validatedURL, isMainFrame)
  })
  win.webContents.on("render-process-gone", (_event, details) => {
    sampler.stopAndFlush()
    writeLog(
      "window",
      "renderer process gone",
      { window: name, currentURL: win.webContents.getURL(), details },
      "error",
    )
    void show(
      "Ellamaka window terminated unexpectedly",
      [`Window: ${name}`, `Reason: ${details.reason}`, `Code: ${details.exitCode ?? "<unknown>"}`].join("\n"),
      false,
    )
  })
  win.on("unresponsive", () => {
    writeLog("window", "renderer unresponsive", { window: name, currentURL: win.webContents.getURL() }, "error")
    sampler.start()
    void show("Ellamaka is not responding", "You can relaunch the app, open the logs, or keep waiting.", true)
  })
  win.on("responsive", () => {
    writeLog("window", "renderer responsive", { window: name, currentURL: win.webContents.getURL() }, "error")
    sampler.stopAndFlush()
  })
  win.webContents.on("console-message", (_event, level, message, line, sourceId) => {
    if (message.toLowerCase().includes("terminal") || sourceId.toLowerCase().includes("terminal")) {
      writeLog("pty", "console", { window: name, level, message, line, sourceId })
    }
  })
  win.webContents.on("preload-error", (_event, preloadPath, error) => {
    writeLog("preload", "preload error", { window: name, preloadPath, error }, "error")
  })
}

function addDocumentPolicy(response: Response, file: string) {
  if (!file.toLowerCase().endsWith(".html")) return response
  const headers = new Headers(response.headers)
  headers.set(documentPolicyHeader, jsCallStacksDocumentPolicy)
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

function allowRendererPermissions(win: BrowserWindow) {
  win.webContents.session.setPermissionRequestHandler((webContents, permission, callback, details) => {
    callback(
      rendererPermissions.has(permission) &&
        isTrustedRendererUrl(details.requestingUrl) &&
        webContents.id === win.webContents.id,
    )
  })
  win.webContents.session.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    if (!rendererPermissions.has(permission)) return false
    if (webContents && webContents.id !== win.webContents.id) return false
    return isTrustedRendererUrl(details.requestingUrl) || isTrustedRendererUrl(requestingOrigin)
  })
}

function isTrustedRendererUrl(value?: string) {
  return isRendererUrl(value)
}

function addRendererHeaders(value: string, headers: Record<string, any>) {
  upsertKeyValue(headers, "Access-Control-Allow-Origin", ["*"])
  upsertKeyValue(headers, "Access-Control-Allow-Headers", ["*"])
  if (isRendererUrl(value, true)) upsertKeyValue(headers, documentPolicyHeader, [jsCallStacksDocumentPolicy])
}

function isRendererUrl(value?: string, html = false) {
  if (!value || !URL.canParse(value)) return false
  const url = new URL(value)
  if (html && !url.pathname.endsWith(".html")) return false
  if (url.protocol === `${rendererProtocol}:` && url.host === rendererHost) return true
  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (!devUrl || !URL.canParse(devUrl)) return false
  return url.origin === new URL(devUrl).origin
}

export function wireZoom(win: BrowserWindow) {
  win.webContents.setZoomFactor(1)
  win.webContents.on("zoom-changed", (event) => {
    event.preventDefault()
    if (win.webContents.getZoomFactor() !== 1) win.webContents.setZoomFactor(1)
    updateZoom(win)
  })
}

function updateZoom(win: BrowserWindow) {
  updateTitlebar(win)
  win.webContents.send("zoom-factor-changed", win.webContents.getZoomFactor())
}

function upsertKeyValue(obj: Record<string, any>, keyToChange: string, value: any) {
  const keyToChangeLower = keyToChange.toLowerCase()
  for (const key of Object.keys(obj)) {
    if (key.toLowerCase() === keyToChangeLower) {
      // Reassign old key
      obj[key] = value
      // Done
      return
    }
  }
  // Insert at end instead
  obj[keyToChange] = value
}
