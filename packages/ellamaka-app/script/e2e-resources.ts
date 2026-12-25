import { spawn, type ChildProcess } from "node:child_process"
import { closeSync, existsSync, mkdirSync, openSync, writeSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"

/** A loopback HTTP server used as the only browser-visible backend origin. */
export type MockBackend = {
  readonly origin: string
  readonly port: number
  readonly hits: string[]
  close(): Promise<void>
}

export async function listenLoopback(server: net.Server | http.Server, port: number): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject)
      resolve()
    })
  })
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Loopback server did not expose a TCP address")
  return address.port
}

/**
 * Owns the ephemeral backend origin the browser is configured to use. Browser
 * tests mock every request to this origin; anything that reaches the server is
 * a route leak and fails closed with a recorded hit instead of hitting a real
 * Runtime.
 */
export async function startMockBackend(): Promise<MockBackend> {
  const hits: string[] = []
  const server = http.createServer((request, response) => {
    const requestURL = request.url ?? "/"
    hits.push(`${request.method ?? "GET"} ${requestURL}`)
    response.writeHead(500, {
      "content-type": "application/json",
      "access-control-allow-origin": "*",
    })
    response.end(
      JSON.stringify({
        code: "E2E_UNEXPECTED_BACKEND_REQUEST",
        message: `No fixture handled ${request.method ?? "GET"} ${requestURL}`,
      }),
    )
  })
  const port = await listenLoopback(server, 0)
  return {
    origin: `http://127.0.0.1:${port}`,
    port,
    hits,
    async close() {
      server.closeAllConnections?.()
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
    },
  }
}

export type OwnedProcess = {
  readonly name: string
  readonly pid: number
  readonly child: ChildProcess
  readonly exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>
  readonly hasExited: () => boolean
  stop(options?: { graceMs?: number }): Promise<void>
}

function delay(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms))
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<{ timedOut: boolean; value?: T }> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ timedOut: true }), ms)
    timer.unref?.()
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve({ timedOut: false, value })
      },
      () => {
        clearTimeout(timer)
        resolve({ timedOut: false })
      },
    )
  })
}

function groupAlive(pgid: number) {
  try {
    process.kill(-pgid, 0)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false
    return true
  }
}

async function waitUntilGone(pid: number, ms: number) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (!groupAlive(pid)) return true
    await delay(50)
  }
  return !groupAlive(pid)
}

export function spawnOwnedProcess(
  name: string,
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; logPath?: string; forwardOutput?: boolean },
): OwnedProcess {
  const logFd = options.logPath ? openSync(options.logPath, "a") : undefined
  const forward = options.forwardOutput === true
  let logClosed = false
  const closeLog = () => {
    if (logFd === undefined || logClosed) return
    logClosed = true
    closeSync(logFd)
  }
  let child: ChildProcess
  try {
    child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      detached: process.platform !== "win32",
      stdio: logFd !== undefined ? ["ignore", "pipe", "pipe"] : ["ignore", "inherit", "inherit"],
    })
  } catch (error) {
    closeLog()
    throw error
  }
  if (!child.pid) {
    closeLog()
    throw new Error(`${name}: failed to start process`)
  }
  if (logFd !== undefined) {
    const write = (chunk: Buffer) => {
      try {
        writeSync(logFd, chunk)
      } catch {
        // Diagnostic logging must not fail the run.
      }
    }
    child.stdout?.on("data", (chunk: Buffer) => {
      write(chunk)
      if (forward) process.stdout.write(chunk)
    })
    child.stderr?.on("data", (chunk: Buffer) => {
      write(chunk)
      if (forward) process.stderr.write(chunk)
    })
  }
  const pid = child.pid
  let exited = false
  const exitedPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once("close", (code, signal) => {
      exited = true
      closeLog()
      resolve({ code, signal })
    })
    child.once("error", () => {
      exited = true
      closeLog()
      resolve({ code: null, signal: null })
    })
  })

  const stop = async (stopOptions?: { graceMs?: number }) => {
    const graceMs = stopOptions?.graceMs ?? 5000
    if (process.platform === "win32") {
      if (!exited) child.kill("SIGTERM")
      const settled = await withTimeout(exitedPromise, graceMs)
      if (settled.timedOut) child.kill("SIGKILL")
      const final = await withTimeout(exitedPromise, 5000)
      if (final.timedOut) throw new Error(`${name}: process did not exit after termination`)
      return
    }
    if (groupAlive(pid)) {
      try {
        process.kill(-pid, "SIGTERM")
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error
      }
      await withTimeout(exitedPromise, graceMs)
      if (!(await waitUntilGone(pid, Math.min(graceMs, 1000)))) {
        try {
          process.kill(-pid, "SIGKILL")
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error
        }
      }
    }
    const final = await withTimeout(Promise.all([exitedPromise, waitUntilGone(pid, 5000)]), 5000)
    if (final.timedOut || !exited || groupAlive(pid)) {
      throw new Error(`${name}: process group ${pid} still has live members after cleanup`)
    }
  }

  return { name, pid, child, exited: exitedPromise, hasExited: () => exited, stop }
}

function insideGitRepository(directory: string): boolean {
  let current = directory
  for (;;) {
    if (existsSync(path.join(current, ".git"))) return true
    const parent = path.dirname(current)
    if (parent === current) return false
    current = parent
  }
}

/** Pick an off-repository temp root: the space temp dir when present, else OS temp. */
export function resolveRunBase(repoRoot: string): string {
  let current = path.resolve(repoRoot)
  for (;;) {
    const spaceTmp = path.join(current, ".wopal-space", ".tmp")
    if (existsSync(spaceTmp)) {
      mkdirSync(spaceTmp, { recursive: true })
      return spaceTmp
    }
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  const osTmp = path.resolve(os.tmpdir())
  mkdirSync(osTmp, { recursive: true })
  if (insideGitRepository(osTmp) && osTmp.startsWith(path.resolve(repoRoot) + path.sep)) {
    throw new Error(`No temp root outside the repository is available: ${osTmp}`)
  }
  return osTmp
}

export async function createRunDirectory(repoRoot: string, prefix: string): Promise<string> {
  const base = resolveRunBase(repoRoot)
  const runDir = await mkdtemp(path.join(base, prefix))
  if (runDir.startsWith(path.resolve(repoRoot) + path.sep)) {
    await rm(runDir, { recursive: true, force: true })
    throw new Error(`Refusing run directory inside the repository: ${runDir}`)
  }
  return runDir
}

export { mkdtempSync }
