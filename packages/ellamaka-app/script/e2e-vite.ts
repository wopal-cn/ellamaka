import { writeFileSync } from "node:fs"
import { createServer } from "vite"
import { createServer as tcpServer } from "node:net"

const addressFile = Bun.argv[2]
if (!addressFile) throw new Error("Missing owned Vite readiness path")
const reservation = tcpServer()
await new Promise<void>((resolve, reject) => {
  reservation.once("error", reject)
  reservation.listen(0, "127.0.0.1", resolve)
})
const reserved = reservation.address()
if (!reserved || typeof reserved === "string") throw new Error("Could not allocate App test port")
const server = await createServer({
  envDir: false,
  server: { host: "127.0.0.1", port: reserved.port, strictPort: true, fs: { strict: true } },
})
const stopping = async () => {
  await server.close()
  process.exitCode = 0
}
process.once("SIGTERM", () => {
  void stopping()
})
process.once("SIGINT", () => {
  void stopping()
})
await new Promise<void>((resolve, reject) => reservation.close((error) => (error ? reject(error) : resolve())))
await server.listen(reserved.port)
const address = server.httpServer?.address()
if (!address || typeof address === "string" || address.address !== "127.0.0.1") {
  await server.close()
  throw new Error("Vite did not bind a loopback TCP listener")
}
writeFileSync(addressFile, JSON.stringify({ pid: process.pid, port: address.port }), { flag: "wx", mode: 0o600 })
