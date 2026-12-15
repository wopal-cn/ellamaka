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
    ctx.slots.inject("settings.section",()=>ctx.slots.register({name:"settings.section",id:"wopal-probe",order:999,label:"Wopal Product Settings"},function Page(props){
      return R.createElement("button",{id:"wopal-return",onClick(){props.close(); window.parent.postMessage({kind:"wopal-settings-open"},location.origin)}},"Open product settings")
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
  const parent = `<!doctype html><meta charset=utf-8><button id="product">Product settings</button><button id="dsh">DSH settings</button><div id="panel">Product settings</div><iframe id="frame" style="display:none;width:100%;height:800px;border:0" src="${entry.replaceAll("&", "&amp;")}"></iframe><script>
 const f=document.querySelector("#frame"),p=document.querySelector("#panel");
 const showProduct=()=>{p.hidden=false;f.style.display="none"};
 const showDsh=()=>{p.hidden=true;f.style.display="block"};
 document.querySelector("#product").onclick=showProduct;
 document.querySelector("#dsh").onclick=showDsh;
 window.addEventListener("message",e=>{if(e.source===f.contentWindow&&e.origin===location.origin&&e.data?.kind==="wopal-settings-open")showProduct()});
 </script>`
  server.on("request", (req, res) => {
    if (req.url?.startsWith("/dsh/")) {
      req.url = req.url.slice(4)
      host.webServer.request(req, res)
    } else if (req.url === "/") {
      res.setHeader("content-type", "text/html")
      res.end(parent)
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
  browser = await chromium.launch({ headless: true })
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } })
  page.on("pageerror", (e) => console.log("PAGE_ERROR", e.message.slice(0, 300)))
  await page.goto("http://127.0.0.1:" + port)
  await page.locator("#dsh").click()
  const f = page.frameLocator("#frame")
  await f.locator("body").waitFor()
  const frame = page.frames().find((x) => x.url().includes("/dsh/"))!
  await frame.waitForFunction(() => document.body.innerText.length > 20, {}, { timeout: 20000 })
  console.log("BODY", (await f.locator("body").innerText()).slice(0, 700).replaceAll("\n", " | "))
  console.log(
    "BUTTONS",
    await f.locator("button").evaluateAll((bs) =>
      bs
        .map((b) => ({
          label: b.getAttribute("aria-label"),
          text: b.textContent?.trim().slice(0, 50),
          title: b.getAttribute("title"),
        }))
        .filter((b) => b.label || b.text || b.title)
        .slice(0, 30),
    ),
  )
  // Open via the real DSH settings launcher where discoverable. Account menus
  // and onboarding are intentionally not bypassed using private state.
  const welcome = f.getByRole("button", { name: "Continue", exact: true })
  await welcome.click({ timeout: 10000 })
  const later = f.getByRole("button", { name: /^(Later|Not now|Maybe later|Skip|Set up later)$/i })
  const account = f.getByRole("button", { name: "Account menu" })
  await Promise.race([
    later.waitFor({ state: "visible", timeout: 8000 }).catch(() => {}),
    account.waitFor({ state: "visible", timeout: 8000 }),
  ])
  console.log("AFTER_WELCOME", (await f.locator("body").innerText()).slice(-1000).replaceAll("\n", " | "))
  if (await later.isVisible()) await later.click({ timeout: 5000 })
  await account.click({ timeout: 10000 })
  console.log("MENU", (await f.locator("body").innerText()).slice(-600).replaceAll("\n", " | "))
  const menu = f.getByRole("menuitem", { name: /settings/i })
  if (await menu.count()) await menu.click({ timeout: 5000 })
  else await f.getByText("Settings", { exact: true }).last().click({ timeout: 5000 })
  await f.locator('[data-shortcut-modal="settings"]').waitFor({ timeout: 10000 })
  console.log("PASS native settings modal opens")
  await f.getByRole("button", { name: "Wopal Product Settings" }).click()
  await f.locator("#wopal-return").click()
  await page.locator("#panel").waitFor({ state: "visible" })
  assert.equal(await page.locator("#frame").evaluate((e) => getComputedStyle(e).display), "none")
  console.log("PASS real plugin section -> parent settings; native close")
  await page.locator("#dsh").click()
  await f.locator("body").waitFor({ state: "visible" })
  assert.equal(
    page.frames().find((x) => x.url().includes("/dsh/")),
    frame,
  )
  console.log("PASS original iframe retained across round trip")
} catch (e) {
  console.error("PROBE_FAILURE", e instanceof Error ? e.message : String(e))
  process.exitCode = 1
} finally {
  if (browser) await browser.close()
  if (host) await host.dispose()
  await ctx.fiber.dispose()
  server.closeAllConnections()
  server.close()
}
