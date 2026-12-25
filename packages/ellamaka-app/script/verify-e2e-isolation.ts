import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import net from "node:net"
import { tmpdir } from "node:os"
import path from "node:path"
import { runAppE2e, type RunResult } from "./e2e-runner"

const appDir = path.resolve(import.meta.dir, "..")
const repoRoot = path.resolve(appDir, "../..")

function pidAlive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return !(error instanceof Error && "code" in error && error.code === "ESRCH")
  }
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

function originFromLog(logPath: string, label: string) {
  const text = readFileSync(logPath, "utf8")
  const match = new RegExp(`${label}:\\s+(http://127\\.0\\.0\\.1:\\d+)`).exec(text)
  return match?.[1]
}

function junitCounts(file: string) {
  const xml = readFileSync(file, "utf8")
  const match = /tests="(\d+)"[^>]*failures="(\d+)"/.exec(xml)
  if (!match) return { tests: 0, failures: 0 }
  return { tests: Number(match[1]), failures: Number(match[2]) }
}

function assertCleanRun(result: RunResult) {
  const viteFile = path.join(result.run.runDir, "vite-address.json")
  if (!existsSync(viteFile)) return { vitePort: undefined, vitePid: undefined }
  const vite = JSON.parse(readFileSync(viteFile, "utf8")) as { pid: number; port: number }
  if (pidAlive(vite.pid)) throw new Error(`Vite pid ${vite.pid} still alive after ${result.run.runId}`)
  return { vitePort: vite.port, vitePid: vite.pid }
}

async function main() {
  const specs = ["e2e/regression/gateway-settings.spec.ts", "e2e/regression/session-model-variant.spec.ts"] as const
  const sentinelRoot = mkdtempSync(path.join(tmpdir(), "ellamaka-e2e-sentinel-"))
  const sentinelHome = path.join(sentinelRoot, "wopal-home")
  mkdirSync(sentinelHome, { recursive: true })
  const sentinelFile = path.join(sentinelHome, "sentinel.txt")
  writeFileSync(sentinelFile, "preserve-home\n")

  const blocker = net.createServer((socket) => socket.end())
  let blockerConnections = 0
  blocker.on("connection", () => {
    blockerConnections += 1
  })
  await new Promise<void>((resolve, reject) => {
    blocker.once("error", reject)
    blocker.listen(5173, "127.0.0.1", () => {
      blocker.off("error", reject)
      resolve()
    })
  })

  try {
    const baseEnv: NodeJS.ProcessEnv = {
      ...process.env,
      WOPAL_HOME: sentinelHome,
    }
    const [first, second] = await Promise.all(
      specs.map((spec) => runAppE2e({ appDir, repoRoot, playwrightArgs: [spec], env: baseEnv })),
    )
    for (const [index, result] of [first, second].entries()) {
      if (result.exitCode !== 0)
        throw new Error(`Concurrent run ${index + 1} failed (${result.exitCode}): ${result.run.runDir}`)
      if (result.cleanupErrors.length > 0)
        throw new Error(`Concurrent run ${index + 1} cleanup errors: ${result.cleanupErrors.join("; ")}`)
    }
    if (first.run.runDir === second.run.runDir) throw new Error("Concurrent runs shared the same runDir")
    if (first.run.reportDir === second.run.reportDir) throw new Error("Concurrent runs shared the same reportDir")
    if (first.run.junitFile === second.run.junitFile) throw new Error("Concurrent runs shared the same junitFile")
    const firstInfo = assertCleanRun(first)
    const secondInfo = assertCleanRun(second)
    if (
      firstInfo.vitePort === undefined ||
      secondInfo.vitePort === undefined ||
      firstInfo.vitePort === 5173 ||
      secondInfo.vitePort === 5173 ||
      firstInfo.vitePort === secondInfo.vitePort
    ) {
      throw new Error(`Invalid concurrent Vite ports: ${firstInfo.vitePort}, ${secondInfo.vitePort}`)
    }
    if ((await portOpen(firstInfo.vitePort)) || (await portOpen(secondInfo.vitePort))) {
      throw new Error("A concurrent Vite listener remained open")
    }
    const firstJunit = junitCounts(first.run.junitFile)
    const secondJunit = junitCounts(second.run.junitFile)
    if (firstJunit.tests === 0 || firstJunit.failures > 0 || secondJunit.tests === 0 || secondJunit.failures > 0) {
      throw new Error(`Unexpected concurrent JUnit counts: ${JSON.stringify({ firstJunit, secondJunit })}`)
    }
    if (
      !existsSync(path.join(first.run.reportDir, "index.html")) ||
      !existsSync(path.join(second.run.reportDir, "index.html"))
    ) {
      throw new Error("Missing per-run HTML report")
    }

    // Verify aborting a live Playwright run exits nonzero, preserves diagnostics,
    // and cleans up its owned Vite and Playwright processes without touching 5173.
    const abortController = new AbortController()
    const abortTimer = setTimeout(() => abortController.abort(), 1_500)
    let aborted: RunResult
    try {
      aborted = await runAppE2e({
        appDir,
        repoRoot,
        playwrightArgs: [specs[0]],
        env: baseEnv,
        signal: abortController.signal,
      })
    } finally {
      clearTimeout(abortTimer)
    }
    if (aborted.exitCode === 0) throw new Error("Aborted real E2E run unexpectedly exited 0")
    if (aborted.cleanupErrors.length > 0)
      throw new Error(`Aborted run cleanup errors: ${aborted.cleanupErrors.join("; ")}`)
    const abortedInfo = assertCleanRun(aborted)
    if (abortedInfo.vitePort && (await portOpen(abortedInfo.vitePort))) {
      throw new Error("Aborted run Vite listener remained open")
    }
    if (!existsSync(path.join(aborted.run.logDir, "playwright.log"))) {
      throw new Error("Aborted run did not preserve playwright.log")
    }
    if (blockerConnections !== 0) throw new Error(`Port 5173 sentinel received ${blockerConnections} connection(s)`)
    if (readFileSync(sentinelFile, "utf8") !== "preserve-home\n") throw new Error("WOPAL_HOME sentinel changed")

    console.log(
      JSON.stringify(
        {
          result: "PASS",
          blockerPort5173Connections: blockerConnections,
          sentinelPreserved: true,
          runs: [
            {
              spec: specs[0],
              runDir: first.run.runDir,
              vitePort: firstInfo.vitePort,
              junit: firstJunit,
              report: first.run.reportDir,
              playwrightOrigin: originFromLog(path.join(first.run.logDir, "web.log"), "Local"),
            },
            {
              spec: specs[1],
              runDir: second.run.runDir,
              vitePort: secondInfo.vitePort,
              junit: secondJunit,
              report: second.run.reportDir,
              playwrightOrigin: originFromLog(path.join(second.run.logDir, "web.log"), "Local"),
            },
          ],
          aborted: {
            exitCode: aborted.exitCode,
            runDir: aborted.run.runDir,
            vitePort: abortedInfo.vitePort,
            playwrightLogPreserved: true,
          },
        },
        null,
        2,
      ),
    )
  } finally {
    await new Promise<void>((resolve) => blocker.close(() => resolve()))
    rmSync(sentinelRoot, { recursive: true, force: true })
  }
}

await main().catch((error: unknown) => {
  console.error(`FAIL: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
