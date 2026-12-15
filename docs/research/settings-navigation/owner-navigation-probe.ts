import { mkdirSync, writeFileSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { createServer } from "node:http"
import { once } from "node:events"
import assert from "node:assert/strict"
const root = process.env.PROBE_REPO!
const dir = process.env.PROBE_DIR!
const { Context } = await import(root + "/node_modules/@deepseek-ai/cordis")
const { mountDshWeb } = await import(root + "/packages/ellamaka-cordis/src/dsh-web.ts")
const { prepareDshProfiles } = await import(root + "/packages/ellamaka-cordis/test/fixture/prepare-dsh-profiles.ts")
const { chromium } = await import(root + "/node_modules/playwright")
const parentServer = createServer()
parentServer.listen(0, "127.0.0.1")
await once(parentServer, "listening")
const parentOrigin = "http://127.0.0.1:" + (parentServer.address() as any).port
const home = join(dir, "wopal", "dsh")
prepareDshProfiles(home)
const profile = join(home, "home", "profiles", "web")
const plugin = join(profile, "node_modules", "wopal-settings-probe")
mkdirSync(plugin, { recursive: true })
writeFileSync(
  join(plugin, "package.json"),
  JSON.stringify({
    name: "wopal-settings-probe",
    version: "0.0.1",
    type: "module",
    exports: { ".": "./index.js", "./client": "./client.js", "./package.json": "./package.json" },
    dsh: {
      client: {
        platform: "web",
        inject: ["@deepseek-ai/dsh-client-ui-settings", "@deepseek-ai/dsh-client-ui-settings-general"],
      },
    },
  }),
)
writeFileSync(join(plugin, "index.js"), "export function apply() {}")
writeFileSync(
  join(plugin, "client.js"),
  `window.__ModuleLoader__.load({id:"wopal-settings-probe",factory:require=>{
  const R=require("react");
  return {inject:["slots"],apply(ctx){
    const expectedParent=${JSON.stringify(parentOrigin)};
    ctx.slots.inject("settings.section",()=>ctx.slots.register({name:"settings.section",id:"wopal-probe",order:999,label:"Wopal Product Settings"},function Page(props){
      return R.createElement("button",{id:"wopal-return",onClick(){props.close(); window.parent.postMessage({kind:"wopal-settings-open"},${JSON.stringify(parentOrigin)})}},"Open product settings")
    }));
    ctx.slots.inject("settings.action",()=>ctx.slots.register({name:"settings.action",id:"wopal-probe-action",order:999},function Action(){
      return R.createElement("span",{id:"wopal-native-marker"},"Wopal integration probe")
    }));
  }}
}});`,
)
const manifestPath = join(profile, "package.json")
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"))
manifest.dependencies = { ...manifest.dependencies, "wopal-settings-probe": "0.0.1" }
writeFileSync(manifestPath, JSON.stringify(manifest))
writeFileSync(
  join(profile, "cordis.patch.yml"),
  "- insert:\n    - id: wopal-settings-probe\n      name: wopal-settings-probe\n",
)
const ctx = new Context()
let host: any, browser: any
const server = createServer()
try {
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const port = (server.address() as any).port
  console.log("ISOLATED_PROBE", home, "PORT", port)
  host = await mountDshWeb(ctx, { home, port, disablePtcRuntime: true })
  const entry = host.authenticatedPath
  const parent = `<!doctype html><meta charset=utf-8><button id="product">Product settings</button><button id="dsh">DSH settings</button><div id="panel">Product settings</div><iframe id="frame" style="display:none;width:100%;height:800px;border:0" src="http://127.0.0.1:${port}${entry.replaceAll("&", "&amp;")}"></iframe><script>
 const f=document.querySelector("#frame"),p=document.querySelector("#panel");
 const showProduct=()=>{p.hidden=false;f.style.display="none"};
 const showDsh=()=>{p.hidden=true;f.style.display="block"};
 const dshOrigin="http://127.0.0.1:${port}";
 document.querySelector("#dsh").addEventListener("click",()=>f.contentWindow.postMessage({kind:"wopal-dsh-settings-open",section:"models"},dshOrigin));
 document.querySelector("#product").onclick=showProduct;
 document.querySelector("#dsh").onclick=showDsh;
 window.addEventListener("message",e=>{if(e.source===f.contentWindow&&e.origin===dshOrigin&&e.data?.kind==="wopal-settings-open")showProduct()});
 </script>`
  server.on("request", (req, res) => {
    if (req.url?.startsWith("/dsh/")) {
      req.url = req.url.slice(4)
      host.webServer.request(req, res)
    } else {
      res.writeHead(404)
      res.end()
    }
  })
  server.on("upgrade", (req, socket, head) => {
    if (req.url?.startsWith("/dsh/")) {
      req.url = req.url.slice(4)
      host.webServer.upgrade(req, socket, head)
    } else socket.destroy()
  })
  parentServer.on("request", (_req, res) => {
    res.setHeader("content-type", "text/html")
    res.end(parent)
  })
  browser = await chromium.launch({ headless: true })
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } })
  let ownerPatched = false
  const ownerBundle = readFileSync(
    join(root, "node_modules/@deepseek-ai/dsh-client-ui-settings-general/lib/client.js"),
    "utf8",
  )
  const marker = "const onboardingStepSeen=(0,react.useRef)(onboardingStep);"
  assert.equal(ownerBundle.split(marker).length, 2)
  const ownerHook =
    "(0,react.useEffect)(()=>{const onMessage=e=>{if(e.source!==window.parent||e.origin!==" +
    JSON.stringify(parentOrigin) +
    '||e.data?.kind!=="wopal-dsh-settings-open")return;const send=status=>window.parent.postMessage({kind:"wopal-owner-ack",status},' +
    JSON.stringify(parentOrigin) +
    ');if(onboardingStep!==void 0||document.getElementById("root")?.inert||Array.from(document.querySelectorAll("[aria-modal=true]")).some(el=>el.getAttribute("data-shortcut-modal")!=="settings")){send("blocked");return}if(!open)actions.open();send("accepted")};window.addEventListener("message",onMessage);return()=>window.removeEventListener("message",onMessage)},[onboardingStep,open,actions]);'
  await page.route("**/*", async (route) => {
    const url = decodeURIComponent(route.request().url())
    if (!url.includes("dsh-client-ui-settings-general") || !url.includes("client.js")) return route.continue()
    const response = await route.fetch()
    const body = await response.text()
    if (!body.includes(marker)) return route.fulfill({ response })
    ownerPatched = true
    console.log("OWNER_MODULE_INTERCEPTED", new URL(route.request().url()).pathname)
    await route.fulfill({ response, body: body.replace(marker, marker + ownerHook) })
  })
  await page.addInitScript(() => {
    window.addEventListener("message", (e) => {
      if (e.data?.kind === "wopal-owner-ack") (window as any).__ownerAck = e.data.status
    })
  })
  page.on("pageerror", (e) => console.log("PAGE_ERROR", e.message.slice(0, 300)))
  await page.goto(parentOrigin)
  // First reveal the frame, without sending a programmatic settings request.
  await page.evaluate(() => {
    document.querySelector<HTMLElement>("#panel")!.hidden = true
    document.querySelector<HTMLElement>("#frame")!.style.display = "block"
  })
  const f = page.frameLocator("#frame")
  await f.locator("body").waitFor()
  const frame = page.frames().find((x) => x.url().includes("/dsh/"))!
  await frame.waitForFunction(() => document.body.innerText.length > 20, {}, { timeout: 20000 })
  assert(ownerPatched, "settings owner module not intercepted")
  const welcome = f.getByRole("button", { name: "Continue", exact: true })
  await welcome.waitFor({ timeout: 15000 })
  await page.locator("#dsh").click()
  await page.waitForFunction(() => (window as any).__ownerAck === "blocked", {}, { timeout: 10000 })
  assert.equal(await f.locator('[data-shortcut-modal="settings"]').count(), 0)
  console.log("PASS owner blocks external open during actual onboarding")
  await welcome.click({ timeout: 10000 })
  const later = f.getByRole("button", { name: /^(Later|Not now|Maybe later|Skip|Set up later)$/i })
  const account = f.getByRole("button", { name: "Account menu" })
  await Promise.race([
    later.waitFor({ state: "visible", timeout: 8000 }).catch(() => {}),
    account.waitFor({ state: "visible", timeout: 8000 }),
  ])
  if (await later.isVisible()) await later.click({ timeout: 5000 })
  await account.click({ timeout: 10000 })
  const menu = f.getByRole("menuitem", { name: /settings/i })
  await menu.click({ timeout: 5000 })
  await f.locator('[data-shortcut-modal="settings"]').waitFor({ timeout: 10000 })
  console.log("PASS original account menu still opens settings")
  await frame.evaluate(() => {
    ;(window as any).__settingsProbeDocumentMarker = "retained-document"
  })
  await f.getByRole("button", { name: "Wopal Product Settings" }).click()
  await f.locator("#wopal-return").click()
  await page.locator("#panel").waitFor({ state: "visible" })
  assert.equal(await f.locator('[data-shortcut-modal="settings"]').count(), 0)
  await page.evaluate(() => {
    ;(window as any).__ownerAck = undefined
  })
  await page.locator("#dsh").click()
  await page.waitForFunction(() => (window as any).__ownerAck === "accepted", {}, { timeout: 10000 })
  await f.locator('[data-shortcut-modal="settings"]').waitFor({ timeout: 10000 })
  assert.equal(await frame.evaluate(() => (window as any).__settingsProbeDocumentMarker), "retained-document")
  console.log("PASS direct opening through owner action, actual modal, same document")
  await page.evaluate(() => {
    ;(window as any).__ownerAck = undefined
  })
  await page.locator("#dsh").click()
  await page.waitForFunction(() => (window as any).__ownerAck === "accepted", {}, { timeout: 10000 })
  assert.equal(await f.locator('[data-shortcut-modal="settings"]').count(), 1)
  console.log("PASS repeated navigation does not close or duplicate settings")
  await f.getByRole("button", { name: "Wopal Product Settings" }).click()
  await f.locator("#wopal-return").click()
  await page.locator("#panel").waitFor({ state: "visible" })
  assert.equal(await f.locator('[data-shortcut-modal="settings"]').count(), 0)
  console.log("PASS native close and return preserved")
  await page.evaluate(() => {
    ;(window as any).__ownerAck = undefined
    const x = document.createElement("iframe")
    x.id = "forged"
    x.srcdoc = "<html></html>"
    document.body.append(x)
  })
  const sibling = page.frames().find((x) => x !== page.mainFrame() && x !== frame)!
  await frame.evaluate(() => {
    ;(window as any).__forgedSeen = false
    window.addEventListener("message", (e) => {
      if (e.data?.forged) (window as any).__forgedSeen = true
    })
  })
  await sibling.evaluate(
    (origin) => parent.frames[0].postMessage({ kind: "wopal-dsh-settings-open", forged: true }, origin),
    "http://127.0.0.1:" + port,
  )
  await frame.waitForFunction(() => (window as any).__forgedSeen === true)
  assert.equal(await f.locator('[data-shortcut-modal="settings"]').count(), 0)
  assert.equal(await page.evaluate(() => (window as any).__ownerAck), undefined)
  console.log("PASS forged sibling source rejected")
} catch (e) {
  console.error("PROBE_FAILURE", e instanceof Error ? e.message : String(e))
  process.exitCode = 1
} finally {
  if (browser) await browser.close()
  if (host) await host.dispose()
  await ctx.fiber.dispose()
  server.closeAllConnections()
  server.close()
  parentServer.closeAllConnections()
  parentServer.close()
}
