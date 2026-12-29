import { createRequire } from "node:module"
import { join } from "node:path"

const [root, suppliedPort] = Bun.argv.slice(2)
const port = Number(suppliedPort)
if (!root || !Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error("Missing isolated Web frontend arguments")
// Resolve the selected checkout's Vite, never another worktree's dependency.
// Vite's own env loader is independent of Bun's --no-env-file switch.
const entry = createRequire(join(root, "package.json")).resolve("vite")
const vite: { createServer(options: object): Promise<{ listen(): Promise<void>; close(): Promise<void> }> } =
  await import(entry)
const server = await vite.createServer({
  root,
  configFile: join(root, "vite.config.ts"),
  envDir: false,
  server: { host: "127.0.0.1", port, strictPort: true },
})
try {
  await server.listen()
  const proxyTarget = process.env.ELLAMAKA_DSH_PROXY_TARGET
  console.log(`[frontend] listening on http://127.0.0.1:${port}${proxyTarget ? ` (proxy -> ${proxyTarget})` : ""}`)
} catch (error) {
  await server.close()
  throw error
}
