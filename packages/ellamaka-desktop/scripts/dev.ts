import {
  cpSync,
  lstatSync,
  symlinkSync,
  writeFileSync,
  constants,
  accessSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { Flock } from "@wopal/ellamaka-core/util/flock"

type Input = {
  worktree: string
  runtime: string
  env: NodeJS.ProcessEnv
  rendererPort: number
  sidecarPort: number
  cdpPort?: number
  noRebuild?: boolean
  log: string
}

export function resolveDesktopDependency(worktree: string, cwd: string, name: string) {
  const manifest = realpathSync(createRequire(join(cwd, "package.json")).resolve(`${name}/package.json`))
  if (!manifest.startsWith(worktree + "/")) throw new Error(`${name} is not installed in the selected source worktree`)
  return dirname(manifest)
}

function readElectron(electron: string) {
  try {
    const pkg: { version: string } = JSON.parse(readFileSync(join(electron, "package.json"), "utf8"))
    const version = readFileSync(join(electron, "dist/version"), "utf8").trim().replace(/^v/, "")
    if (version !== pkg.version) return
    const dir = join(electron, "dist")
    const executable = realpathSync(join(dir, readFileSync(join(electron, "path.txt"), "utf8").trim()))
    if (!executable.startsWith(dir + "/")) return
    accessSync(executable, constants.X_OK)
    return executable
  } catch (error) {
    if (error instanceof Error && "code" in error && ["ENOENT", "EACCES"].includes(String(error.code))) return
    throw error
  }
}

async function build(argv: [string, ...string[]], cwd: string, env: NodeJS.ProcessEnv, label: string, logfile: string) {
  const fd = Bun.file(logfile).writer()
  try {
    const child = Bun.spawn(argv, { cwd, env, stdout: "pipe", stderr: "pipe" })
    const drain = async (stream: ReadableStream<Uint8Array>) => {
      const reader = stream.getReader()
      try {
        for (;;) {
          const chunk = await reader.read()
          if (chunk.done) break
          await fd.write(chunk.value)
        }
      } finally {
        reader.releaseLock()
      }
    }
    const [code] = await Promise.all([child.exited, drain(child.stdout), drain(child.stderr)])
    if (code !== 0) throw new Error(`${label} failed (${code}); see Desktop launcher log`)
  } finally {
    await fd.end()
  }
}

/**
 * Select the sidecar artifact from the selected source worktree.
 * The artifact must exist as a regular file inside the worktree and resolve to
 * itself (no symlink redirect). When `startedAt` is provided (default rebuild
 * mode), it must also be produced no earlier than this build attempt.
 */
export function selectSidecarArtifact(worktree: string, sidecar: string, startedAt?: number): string {
  const info = lstatSync(sidecar, { throwIfNoEntry: false })
  if (!info) {
    throw new Error(
      startedAt === undefined
        ? "No existing Sidecar build in the selected worktree; run desktop without --no-rebuild first"
        : "Sidecar build did not produce an artifact in the selected worktree",
    )
  }
  if (info.isSymbolicLink()) throw new Error("Sidecar artifact must be a canonical file in the selected worktree")
  if (!info.isFile()) throw new Error("Sidecar artifact must be a regular file in the selected worktree")
  const real = realpathSync(sidecar)
  if (real !== sidecar) throw new Error("Sidecar artifact must be a canonical file in the selected worktree")
  if (!real.startsWith(realpathSync(worktree) + "/")) {
    throw new Error("Sidecar artifact is not inside the selected worktree")
  }
  if (startedAt !== undefined && info.mtimeMs < startedAt - 1_000) {
    throw new Error("Sidecar build left a stale artifact from an earlier build")
  }
  return sidecar
}

/** Prepare from the selected checkout only. A failed build never launches a previous artifact. */
export async function prepareDesktopDev(input: Input) {
  const { worktree, runtime, rendererPort, sidecarPort, cdpPort, noRebuild, log } = input
  const cwd = join(worktree, "packages/ellamaka-desktop")
  const runtimePackage = join(worktree, "packages/opencode")
  const env: NodeJS.ProcessEnv = {
    ...input.env,
    ELLAMAKA_CHANNEL: "local",
    ELLAMAKA_PORT: String(sidecarPort),
    ELLAMAKA_DEV_RENDERER_PORT: String(rendererPort),
    ELLAMAKA_DSH_PROXY_TARGET: `http://127.0.0.1:${sidecarPort}`,
    ELLAMAKA_DEV_SPACE: input.env.PWD,
    ...(cdpPort ? { ELLAMAKA_DESKTOP_CDP: "1", ELLAMAKA_DESKTOP_CDP_PORT: String(cdpPort) } : {}),
  }
  const node = Bun.which("node")
  if (!node) throw new Error("Desktop source development requires Node for Electron preparation")
  const electron = resolveDesktopDependency(worktree, cwd, "electron")
  // Keep the lock keyed to the actual checkout, not a named environment.
  // Build and compile shared source assets through window readiness.
  // Earlier launches of this environment are finished (dev.sh refuses to start a
  // second Desktop), so their staged copies are stale.
  rmSync(join(runtime, "desktop-builds"), { recursive: true, force: true })
  const launchDir = join(runtime, "desktop-builds", crypto.randomUUID())
  mkdirSync(launchDir, { recursive: true, mode: 0o700 })
  const ready = join(launchDir, "ready.json")
  env.ELLAMAKA_DEV_READY_FILE = ready
  const artifact = join(launchDir, "app")
  mkdirSync(artifact, { mode: 0o700 })
  const manifest: { name: string; version: string } = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"))
  writeFileSync(
    join(artifact, "package.json"),
    JSON.stringify({ name: manifest.name, version: manifest.version, type: "module", main: "out/main/index.js" }),
    { flag: "wx", mode: 0o600 },
  )
  symlinkSync(join(worktree, "node_modules"), join(artifact, "node_modules"), "dir")
  env.ELECTRON_ENTRY = artifact
  env.ELLAMAKA_DEV_OUTPUT_DIR = join(artifact, "out")
  const lease = await Flock.acquire("desktop-dev-build", {
    dir: join(worktree, "node_modules", ".ellamaka-dev-locks"),
    timeoutMs: 120_000,
  })
  try {
    let executable = readElectron(electron)
    if (!executable) {
      await build([node, join(electron, "install.js")], cwd, env, "Electron installation", log)
      executable = readElectron(electron)
    }
    if (!executable) throw new Error("Cannot verify the Electron binary for the selected checkout")
    env.ELECTRON_EXEC_PATH = executable
    if (!noRebuild || !lstatSync(join(cwd, "resources/pnpm/pnpm.mjs"), { throwIfNoEntry: false })?.isFile()) {
      await build(
        [process.execPath, "--no-env-file", "scripts/copy-pnpm.ts"],
        cwd,
        env,
        "Managed pnpm preparation",
        log,
      )
    }
    if (!noRebuild || !lstatSync(join(cwd, "resources/icons"), { throwIfNoEntry: false })?.isDirectory()) {
      await build(
        [process.execPath, "--no-env-file", "scripts/copy-icons.ts", "local"],
        cwd,
        env,
        "Desktop icon preparation",
        log,
      )
    }
    const sidecar = join(runtimePackage, "dist/node/node.js")
    if (noRebuild) {
      selectSidecarArtifact(worktree, sidecar)
    } else {
      const started = Date.now()
      await build(
        [process.execPath, "--no-env-file", "../ellamaka-release/src/cli/build-node.ts"],
        runtimePackage,
        env,
        "Sidecar build",
        log,
      )
      selectSidecarArtifact(worktree, sidecar, started)
    }
    const privateSidecar = join(launchDir, "sidecar-dist")
    cpSync(dirname(sidecar), privateSidecar, { recursive: true, errorOnExist: true, force: false })
    env.ELLAMAKA_DEV_SIDECAR_DIST = privateSidecar
    cpSync(join(cwd, "resources"), join(artifact, "resources"), { recursive: true })
    const cli = realpathSync(join(cwd, "../../node_modules/.bin/electron-vite"))
    if (!cli.startsWith(worktree + "/")) throw new Error("electron-vite is not installed in the selected worktree")
    // electron-vite compiles main/preload before launching the app. Keep the
    // source build lock through actual readiness in the caller.
    return {
      argv: [process.execPath, "--no-env-file", cli, "dev"] as [string, ...string[]],
      cwd,
      env,
      log,
      ready,
      release: lease.release,
    }
  } catch (error) {
    await lease.release()
    throw error
  }
}
