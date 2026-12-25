import { expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import http from "node:http"
import net from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { buildPlaywrightEnv, buildRunPaths, buildWebServerEnv, runAppE2e } from "./e2e-runner"
import { createRunDirectory, spawnOwnedProcess, startMockBackend } from "./e2e-resources"

const FAKE_VITE = `
import net from "node:net"
import { writeFileSync } from "node:fs"

const addressFile = process.argv[process.argv.length - 1]
if (!addressFile) throw new Error("missing address file")
const server = net.createServer()
server.once("error", (error) => { throw error })
server.listen(0, "127.0.0.1", () => {
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("no loopback address")
  writeFileSync(addressFile, JSON.stringify({ pid: process.pid, port: address.port }), { flag: "wx", mode: 0o600 })
})
`

const FAKE_PLAYWRIGHT_CLI = `
import { spawn } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"

const arg = (name) => {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : undefined
}
const outputDir = path.join(process.env.ELLAMAKA_E2E_OUTPUT_DIR, "injected-failure")
mkdirSync(outputDir, { recursive: true })
writeFileSync(path.join(outputDir, "trace.zip"), "synthetic-trace")
writeFileSync(path.join(outputDir, "test-failed-1.png"), "synthetic-screenshot")
writeFileSync(path.join(outputDir, "error-context.md"), "synthetic-error-context")
mkdirSync(process.env.ELLAMAKA_E2E_REPORT_DIR, { recursive: true })
writeFileSync(path.join(process.env.ELLAMAKA_E2E_REPORT_DIR, "index.html"), "<html>synthetic-failure-report</html>")
writeFileSync(process.env.PLAYWRIGHT_JUNIT_OUTPUT, '<testsuites failures="1"></testsuites>')
writeFileSync(path.join(process.env.ELLAMAKA_E2E_ARTIFACT_DIR, "run-id.txt"), process.env.ELLAMAKA_E2E_RUN_ID)
if (process.argv.includes("--fixture-linger")) {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" })
  writeFileSync(path.join(process.env.ELLAMAKA_E2E_ARTIFACT_DIR, "child.pid"), String(child.pid))
}
console.error("injected browser failure retains diagnostics")
process.exit(Number(arg("--fixture-exit") || "1"))
`

function createRunnerFixture() {
  const root = mkdtempSync(join(tmpdir(), "ellamaka-runner-failure-"))
  mkdirSync(join(root, ".wopal-space", ".tmp"), { recursive: true })
  const repo = join(root, "project")
  const app = join(root, "app")
  const home = join(root, "home-sentinel")
  mkdirSync(join(repo, "node_modules", "@playwright", "test"), { recursive: true })
  mkdirSync(join(app, "script"), { recursive: true })
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, "sentinel.txt"), "preserve\n")
  writeFileSync(join(app, "script", "e2e-vite.ts"), FAKE_VITE)
  writeFileSync(join(repo, "node_modules", "@playwright", "test", "cli.js"), FAKE_PLAYWRIGHT_CLI)
  const baseEnv: NodeJS.ProcessEnv = { PATH: process.env.PATH, LANG: "C", HOME: home, WOPAL_HOME: join(home, "wopal") }
  return { root, repo, app, home, baseEnv }
}

function portOpen(port: number) {
  return new Promise<boolean>((resolve) => {
    const socket = net.connect(port, "127.0.0.1")
    socket.once("connect", () => {
      socket.destroy()
      resolve(true)
    })
    socket.once("error", () => resolve(false))
  })
}

/** Node HTTP request: the test preload replaces global fetch with happy-dom's same-origin fetch. */
function httpStatus(url: string) {
  return new Promise<number>((resolve, reject) => {
    const request = http.get(url, (response) => {
      response.resume()
      response.once("end", () => resolve(response.statusCode ?? 0))
    })
    request.once("error", reject)
  })
}

test("injected browser failure retains per-run diagnostics, exits nonzero, and cleans owned processes", async () => {
  const fixture = createRunnerFixture()
  const occupied = net.createServer((socket) => socket.end())
  let occupiedConnections = 0
  occupied.on("connection", () => {
    occupiedConnections += 1
  })
  await new Promise<void>((resolve, reject) => {
    occupied.once("error", reject)
    occupied.listen(5173, "127.0.0.1", () => {
      occupied.off("error", reject)
      resolve()
    })
  })
  try {
    const sentinelBefore = readFileSync(join(fixture.home, "sentinel.txt"), "utf8")
    const result = await runAppE2e({
      appDir: fixture.app,
      repoRoot: fixture.repo,
      playwrightArgs: ["--fixture-linger", "--fixture-exit", "1"],
      env: fixture.baseEnv,
    })

    expect(result.exitCode).toBe(1)
    expect(result.cleanupErrors).toEqual([])
    const failureDir = join(result.run.outputDir, "injected-failure")
    expect(readFileSync(join(failureDir, "trace.zip"), "utf8")).toBe("synthetic-trace")
    expect(readFileSync(join(failureDir, "test-failed-1.png"), "utf8")).toBe("synthetic-screenshot")
    expect(readFileSync(join(failureDir, "error-context.md"), "utf8")).toBe("synthetic-error-context")
    expect(existsSync(join(result.run.reportDir, "index.html"))).toBe(true)
    expect(existsSync(result.run.junitFile)).toBe(true)
    expect(existsSync(join(result.run.logDir, "web.log"))).toBe(true)
    expect(readFileSync(join(result.run.logDir, "playwright.log"), "utf8")).toContain("injected browser failure")

    const vite = JSON.parse(readFileSync(join(result.run.runDir, "vite-address.json"), "utf8")) as {
      pid: number
      port: number
    }
    const playwrightChild = Number(readFileSync(join(result.run.artifactDir, "child.pid"), "utf8"))
    expect(vite.port).not.toBe(5173)
    expect(await portOpen(vite.port)).toBe(false)
    expect(() => process.kill(vite.pid, 0)).toThrow()
    expect(() => process.kill(playwrightChild, 0)).toThrow()
    expect(occupiedConnections).toBe(0)
    expect(await portOpen(5173)).toBe(true)
    expect(readFileSync(join(fixture.home, "sentinel.txt"), "utf8")).toBe(sentinelBefore)
    expect(existsSync(join(fixture.home, "wopal"))).toBe(false)
  } finally {
    await new Promise<void>((resolve) => occupied.close(() => resolve()))
    rmSync(fixture.root, { recursive: true, force: true })
  }
})

test("concurrent runs keep their mock origins, reports, environment and processes separate", async () => {
  const fixture = mkdtempSync(join(tmpdir(), "ellamaka-browser-resources-"))
  mkdirSync(join(fixture, ".wopal-space", ".tmp"), { recursive: true })
  const repo = join(fixture, "project")
  mkdirSync(repo)
  const outside = join(fixture, "outside-sentinel")
  writeFileSync(outside, "preserve")
  const runs = await Promise.all([createRunDirectory(repo, "test-run-"), createRunDirectory(repo, "test-run-")])
  const mocks = await Promise.all([startMockBackend(), startMockBackend()])
  const child = spawnOwnedProcess("fixture", process.execPath, ["--no-env-file", "-e", "setInterval(() => {}, 1000)"], {
    cwd: runs[0]!,
    env: { HOME: runs[0] },
  })
  try {
    const paths = runs.map((run, index) => buildRunPaths(run, `run-${index}`))
    const inherited = {
      HOME: fixture,
      WOPAL_HOME: fixture,
      OPENAI_API_KEY: "unused-fixture",
      PLAYWRIGHT_JUNIT_OUTPUT: outside,
    }
    const server = buildWebServerEnv(inherited, mocks[0]!, paths[0]!)
    const runner = buildPlaywrightEnv(inherited, paths[0]!, {
      webOrigin: mocks[1]!.origin,
      serverOrigin: mocks[0]!.origin,
      serverPort: mocks[0]!.port,
      webPort: mocks[1]!.port,
    })
    expect(server.ELLAMAKA_DSH_PROXY_TARGET).toBe(mocks[0]!.origin)
    expect(runner.ELLAMAKA_E2E_SERVER_ORIGIN).toBe(mocks[0]!.origin)
    expect(runner.PLAYWRIGHT_JUNIT_OUTPUT).toBe(join(runs[0]!, "junit.xml"))
    expect(runner.HOME).not.toBe(fixture)
    expect(server.OPENAI_API_KEY).toBeUndefined()
    expect(paths[0]!.reportDir).not.toBe(paths[1]!.reportDir)
    expect(await httpStatus(`${mocks[0]!.origin}/unhandled`)).toBe(500)
    expect(mocks[0]!.hits).toEqual(["GET /unhandled"])
    expect(mocks[1]!.hits).toEqual([])
    await child.stop()
    expect(child.hasExited()).toBe(true)
    expect(readFileSync(outside, "utf8")).toBe("preserve")
  } finally {
    try {
      if (!child.hasExited()) {
        process.kill(-child.pid, "SIGKILL")
        await child.exited
      }
      expect(() => process.kill(-child.pid, 0)).toThrow()
    } finally {
      await Promise.all(mocks.map((mock) => mock.close()))
      rmSync(fixture, { recursive: true, force: true })
    }
  }
})
