import { describe, expect, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const REPO_ROOT = join(import.meta.dir, "../..")

function makeElectronFixture(opts: { version: string; installedVersion?: string; writeExecutable?: boolean }) {
  const root = mkdtempSync(join(tmpdir(), "dev-electron-bootstrap-"))
  const desktop = join(root, "packages/ellamaka-desktop")
  const space = join(root, "space")
  const electronDir = join(root, "node_modules/electron")
  const markerPath = join(root, "install-ran")
  mkdirSync(desktop, { recursive: true })
  mkdirSync(space, { recursive: true })
  mkdirSync(electronDir, { recursive: true })

  writeFileSync(join(electronDir, "package.json"), JSON.stringify({ name: "electron", version: opts.version }))
  const execRel = "Electron.app/Contents/MacOS/Electron"
  const installScript = `
    const fs = require("node:fs");
    const path = require("node:path");
    fs.writeFileSync(${JSON.stringify(markerPath)}, "ran");
    const execPath = path.join(__dirname, "dist", ${JSON.stringify(execRel)});
    fs.mkdirSync(path.dirname(execPath), { recursive: true });
    fs.writeFileSync(execPath, "#!/bin/sh\\nexit 0\\n", { mode: 0o755 });
    fs.writeFileSync(path.join(__dirname, "dist/version"), ${JSON.stringify(opts.version)});
    fs.writeFileSync(path.join(__dirname, "path.txt"), ${JSON.stringify(execRel)});
  `
  writeFileSync(join(electronDir, "install.js"), installScript)

  if (opts.installedVersion !== undefined) {
    writeFileSync(join(electronDir, "path.txt"), execRel)
    mkdirSync(join(electronDir, "dist/Electron.app/Contents/MacOS"), { recursive: true })
    writeFileSync(join(electronDir, "dist/version"), opts.installedVersion)
    if (opts.writeExecutable !== false) {
      const bin = join(electronDir, "dist", execRel)
      writeFileSync(bin, "#!/bin/sh\nexit 0\n")
      chmodSync(bin, 0o755)
    }
  }

  return { root, desktop, space, electronDir, markerPath }
}

async function runBash(script: string, extraEnv: Record<string, string | undefined> = {}) {
  const env: Record<string, string | undefined> = { ...process.env, REPO_ROOT, ...extraEnv }
  for (const [k, v] of Object.entries(extraEnv)) {
    if (v === undefined) delete env[k]
  }
  const proc = Bun.spawn(["bash", "-c", script], { env, stdout: "pipe", stderr: "pipe" })
  const [exitCode, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ])
  return { exitCode, stdout: stdout.trim(), stderr: stderr.trim() }
}

describe("dev-legacy.sh ensure_electron_binary", () => {
  test("installs Electron binary when dist and path.txt are missing", async () => {
    const f = makeElectronFixture({ version: "44.11.6" })
    try {
      const res = await runBash(
        `set -euo pipefail; source "$REPO_ROOT/scripts/dev-legacy.sh"; ensure_electron_binary ${JSON.stringify(f.desktop)} ${JSON.stringify(f.root)} ${JSON.stringify(f.space)}`,
        { ELECTRON_EXEC_PATH: undefined },
      )
      expect(res.exitCode).toBe(0)
      expect(existsSync(f.markerPath)).toBe(true)
      expect(readFileSync(join(f.electronDir, "path.txt"), "utf8")).toBe("Electron.app/Contents/MacOS/Electron")
    } finally {
      rmSync(f.root, { recursive: true, force: true })
    }
  })

  test("skips install.js when matching binary is already installed", async () => {
    const f = makeElectronFixture({ version: "44.11.6", installedVersion: "v44.11.6" })
    try {
      const res = await runBash(
        `set -euo pipefail; source "$REPO_ROOT/scripts/dev-legacy.sh"; ensure_electron_binary ${JSON.stringify(f.desktop)} ${JSON.stringify(f.root)} ${JSON.stringify(f.space)}`,
        { ELECTRON_EXEC_PATH: undefined },
      )
      expect(res.exitCode).toBe(0)
      expect(existsSync(f.markerPath)).toBe(false)
    } finally {
      rmSync(f.root, { recursive: true, force: true })
    }
  })

  test("re-runs install.js when installed dist version mismatches package.json", async () => {
    const f = makeElectronFixture({ version: "44.11.6", installedVersion: "41.2.1" })
    try {
      const res = await runBash(
        `set -euo pipefail; source "$REPO_ROOT/scripts/dev-legacy.sh"; ensure_electron_binary ${JSON.stringify(f.desktop)} ${JSON.stringify(f.root)} ${JSON.stringify(f.space)}`,
        { ELECTRON_EXEC_PATH: undefined },
      )
      expect(res.exitCode).toBe(0)
      expect(existsSync(f.markerPath)).toBe(true)
      expect(readFileSync(join(f.electronDir, "dist/version"), "utf8")).toBe("44.11.6")
    } finally {
      rmSync(f.root, { recursive: true, force: true })
    }
  })

  test("re-runs install.js when dist/version is missing even if binary exists", async () => {
    const f = makeElectronFixture({ version: "44.11.6", installedVersion: "44.11.6" })
    rmSync(join(f.electronDir, "dist/version"))
    try {
      const res = await runBash(
        `set -euo pipefail; source "$REPO_ROOT/scripts/dev-legacy.sh"; ensure_electron_binary ${JSON.stringify(f.desktop)} ${JSON.stringify(f.root)} ${JSON.stringify(f.space)}`,
        { ELECTRON_EXEC_PATH: undefined },
      )
      expect(res.exitCode).toBe(0)
      expect(existsSync(f.markerPath)).toBe(true)
      expect(readFileSync(join(f.electronDir, "dist/version"), "utf8")).toBe("44.11.6")
    } finally {
      rmSync(f.root, { recursive: true, force: true })
    }
  })

  test("respects valid ELECTRON_EXEC_PATH and rejects non-executable override", async () => {
    const f = makeElectronFixture({ version: "44.11.6" })
    const customBin = join(f.root, "custom-electron")
    writeFileSync(customBin, "#!/bin/sh\nexit 0\n")
    chmodSync(customBin, 0o755)
    try {
      const ok = await runBash(
        `set -euo pipefail; source "$REPO_ROOT/scripts/dev-legacy.sh"; ensure_electron_binary ${JSON.stringify(f.desktop)} ${JSON.stringify(f.root)} ${JSON.stringify(f.space)}`,
        { ELECTRON_EXEC_PATH: customBin },
      )
      expect(ok.exitCode).toBe(0)
      expect(existsSync(f.markerPath)).toBe(false)

      const bad = await runBash(
        `set -euo pipefail; source "$REPO_ROOT/scripts/dev-legacy.sh"; ensure_electron_binary ${JSON.stringify(f.desktop)} ${JSON.stringify(f.root)} ${JSON.stringify(f.space)}`,
        { ELECTRON_EXEC_PATH: join(f.root, "does-not-exist") },
      )
      expect(bad.exitCode).toBe(1)
      expect(bad.stderr).toContain("ELECTRON_EXEC_PATH is not executable")
    } finally {
      rmSync(f.root, { recursive: true, force: true })
    }
  })
})

describe("dev-legacy.sh ensure_desktop_pnpm_resources", () => {
  test("invokes copy-pnpm.ts from the desktop package directory", async () => {
    const root = mkdtempSync(join(tmpdir(), "dev-desktop-pnpm-"))
    const desktop = join(root, "packages/ellamaka-desktop")
    mkdirSync(join(desktop, "scripts"), { recursive: true })
    const marker = join(root, "copied")
    writeFileSync(
      join(desktop, "scripts/copy-pnpm.ts"),
      `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, process.cwd());`,
    )
    try {
      const res = await runBash(
        `set -euo pipefail; source "$REPO_ROOT/scripts/dev-legacy.sh"; ensure_desktop_pnpm_resources ${JSON.stringify(desktop)}`,
      )
      expect(res.exitCode).toBe(0)
      expect(existsSync(marker)).toBe(true)
      expect(readFileSync(marker, "utf8")).toContain("packages/ellamaka-desktop")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe("dev-legacy.sh desktop_log_state", () => {
  test("does not report ready on Vite dev server banner alone and detects Electron launch failure", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dev-desktop-log-state-"))
    const logPath = join(dir, "desktop.log")
    try {
      writeFileSync(
        logPath,
        "dev server running for the electron renderer process at:\n  ➜  Local: http://localhost:5173/\n",
      )
      const pending = await runBash(
        `set -euo pipefail; source "$REPO_ROOT/scripts/dev-legacy.sh"; desktop_log_state ${JSON.stringify(logPath)}`,
      )
      expect(pending.stdout).toBe("pending")

      writeFileSync(
        logPath,
        "dev server running for the electron renderer process at:\nerror during start dev server and electron app:\nError: Electron uninstall\n",
      )
      const failed = await runBash(
        `set -euo pipefail; source "$REPO_ROOT/scripts/dev-legacy.sh"; desktop_log_state ${JSON.stringify(logPath)}`,
      )
      expect(failed.stdout).toBe("failed")

      writeFileSync(logPath, "dev server running for the electron renderer process at:\nstarting electron app...\n")
      const spawning = await runBash(
        `set -euo pipefail; source "$REPO_ROOT/scripts/dev-legacy.sh"; desktop_log_state ${JSON.stringify(logPath)}`,
      )
      expect(spawning.stdout).toBe("pending")

      writeFileSync(logPath, "[main] awaiting server ready\n")
      const awaiting = await runBash(
        `set -euo pipefail; source "$REPO_ROOT/scripts/dev-legacy.sh"; desktop_log_state ${JSON.stringify(logPath)}`,
      )
      expect(awaiting.stdout).toBe("pending")

      writeFileSync(logPath, "[main] awaiting server ready\n[main] server ready { url: 'http://127.0.0.1:4097' }\n")
      const ready = await runBash(
        `set -euo pipefail; source "$REPO_ROOT/scripts/dev-legacy.sh"; desktop_log_state ${JSON.stringify(logPath)}`,
      )
      expect(ready.stdout).toBe("ready")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("dev-legacy.sh detect_desktop_sidecar_port", () => {
  test("ignores unrelated loopback listeners and matches only listeners owned by target child processes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dev-desktop-listener-"))
    const portFile = join(dir, "child-port")
    const foreignServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response("foreign"),
    })
    try {
      const noListener = await runBash(`
        set -euo pipefail
        source "$REPO_ROOT/scripts/dev-legacy.sh"
        sleep 30 &
        child_pid=$!
        trap 'kill "$child_pid" 2>/dev/null || true; wait "$child_pid" 2>/dev/null || true' EXIT
        detect_desktop_sidecar_port "$$" "5173"
      `)
      expect(noListener.exitCode).toBe(0)
      expect(noListener.stdout).toBe("")
      expect(noListener.stdout).not.toBe(String(foreignServer.port))

      const serverFile = join(dir, "child-server.ts")
      writeFileSync(
        serverFile,
        `import { writeFileSync } from "node:fs"\nconst server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("child") })\nwriteFileSync(${JSON.stringify(portFile)}, String(server.port))\nsetInterval(() => {}, 1000)\n`,
      )
      const owned = await runBash(`
        set -euo pipefail
        source "$REPO_ROOT/scripts/dev-legacy.sh"
        bun ${JSON.stringify(serverFile)} &
        child_pid=$!
        trap 'kill "$child_pid" 2>/dev/null || true; wait "$child_pid" 2>/dev/null || true' EXIT
        for _ in $(seq 1 50); do
          if [ -s ${JSON.stringify(portFile)} ]; then break; fi
          sleep 0.05
        done
        [ -s ${JSON.stringify(portFile)} ]
        detect_desktop_sidecar_port "$$" "5173"
      `)
      if (owned.exitCode !== 0) throw new Error(`owned failed (${owned.exitCode}): ${owned.stderr}`)
      expect(owned.exitCode).toBe(0)
      const childPort = readFileSync(portFile, "utf8").trim()
      expect(childPort).toMatch(/^[1-9][0-9]*$/)
      expect(owned.stdout).toBe(childPort)
      expect(owned.stdout).not.toBe(String(foreignServer.port))

      const reservedPortFile = join(dir, "reserved-child-port")
      const reservedServerFile = join(dir, "reserved-child-server.ts")
      writeFileSync(
        reservedServerFile,
        `import { writeFileSync } from "node:fs"\nconst server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("reserved") })\nwriteFileSync(${JSON.stringify(reservedPortFile)}, String(server.port))\nsetInterval(() => {}, 1000)\n`,
      )
      const reservedOnly = await runBash(`
        set -euo pipefail
        source "$REPO_ROOT/scripts/dev-legacy.sh"
        bun ${JSON.stringify(reservedServerFile)} &
        child_pid=$!
        trap 'kill "$child_pid" 2>/dev/null || true; wait "$child_pid" 2>/dev/null || true' EXIT
        for _ in $(seq 1 50); do
          if [ -s ${JSON.stringify(reservedPortFile)} ]; then break; fi
          sleep 0.05
        done
        [ -s ${JSON.stringify(reservedPortFile)} ]
        child_port="$(cat ${JSON.stringify(reservedPortFile)})"
        detect_desktop_sidecar_port "$$" "5173|$child_port"
      `)
      expect(reservedOnly.exitCode).toBe(0)
      expect(reservedOnly.stdout).toBe("")
    } finally {
      await foreignServer.stop(true)
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
