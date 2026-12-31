import { closeSync, constants, openSync, writeSync } from "node:fs"
import { spawn as spawnChild, type ChildProcess } from "node:child_process"
import { setTimeout as delay } from "node:timers/promises"

export type ProcessRecord = { role: string; pid: number; startIdentity: string; group?: number }
export type Listener = { role: string; host: "127.0.0.1"; port: number }
export type CommandSpec = { argv: [string, ...string[]]; cwd: string; env: NodeJS.ProcessEnv; log: string }

type PsRow = { pid: number; ppid: number; group: number; identity: string; zombie: boolean }
export function processTable(): Map<number, PsRow> {
  const out = Bun.spawnSync(["/bin/ps", "-axo", "pid=,ppid=,pgid=,lstart=,stat="], {
    env: { LC_ALL: "C" },
    stderr: "pipe",
  })
  if (out.exitCode !== 0) throw new Error("Cannot read OS process identities (ps); verify host permissions")
  const rows = new Map<number, PsRow>()
  for (const line of out.stdout.toString().split("\n")) {
    if (!line.trim()) continue
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+?)\s+(\S+)\s*$/.exec(line)
    if (!match) throw new Error("Cannot interpret OS process identities (ps)")
    const [, pid, ppid, pgid, start, state] = match
    rows.set(Number(pid), {
      pid: Number(pid),
      ppid: Number(ppid),
      group: Number(pgid),
      identity: start,
      zombie: state.startsWith("Z"),
    })
  }
  if (!rows.has(process.pid)) throw new Error("OS process identity probe cannot see this process")
  return rows
}

function matches(process: ProcessRecord, table: Map<number, PsRow>) {
  const row = table.get(process.pid)
  return (
    row &&
    !row.zombie &&
    row.identity === process.startIdentity &&
    (process.group === undefined || row.group === process.group)
  )
}

export function identityState(process: ProcessRecord, table = processTable()): "live" | "gone" | "unknown" {
  if (matches(process, table)) return "live"
  if (process.group && [...table.values()].some((row) => !row.zombie && row.group === process.group)) return "unknown"
  return "gone"
}

export function inOwnedProcess(pid: number, owner: ProcessRecord, table = processTable()) {
  if (!matches(owner, table)) return false
  const row = table.get(pid)
  if (!row || row.zombie) return false
  if (owner.group !== undefined && row.group === owner.group) return true
  for (let next: PsRow | undefined = row; next && next.pid > 1; next = table.get(next.ppid)) {
    if (next.pid === owner.pid) return true
  }
  return false
}

function processComm(pid: number) {
  try {
    const out = Bun.spawnSync(["/bin/ps", "-o", "comm=", "-p", String(pid)], { env: { LC_ALL: "C" }, stderr: "pipe" })
    const text = out.exitCode === 0 ? out.stdout.toString().trim() : ""
    return text ? text.split("/").at(-1) : undefined
  } catch (error) {
    if (error instanceof Error && "code" in error && ["EPERM", "EACCES", "ENOENT"].includes(String(error.code)))
      return undefined
    throw error
  }
}

export function describeListeners(entries: readonly { pid: number; address: string }[]) {
  return entries
    .map(({ pid, address }) => {
      const comm = processComm(pid)
      return `pid=${pid}${comm ? ` (${comm})` : ""} at ${address}`
    })
    .join(", ")
}

export function listenerPids(listener: Listener) {
  const tool = Bun.which("lsof")
  if (!tool) throw new Error("lsof is required to confirm listener ownership")
  const out = Bun.spawnSync([tool, "-nP", "-a", `-iTCP:${listener.port}`, "-sTCP:LISTEN", "-Fpn"], { stderr: "pipe" })
  // macOS lsof can emit benign warnings on stderr while still exiting 0/1 with valid records.
  if (out.exitCode !== 0 && out.exitCode !== 1) throw new Error(`Cannot confirm TCP listener on :${listener.port}`)
  const entries: { pid: number; address: string }[] = []
  let pid = 0
  for (const line of out.stdout.toString().split("\n")) {
    if (/^p[1-9]\d*$/.test(line)) pid = Number(line.slice(1))
    if (pid && line.startsWith("n")) entries.push({ pid, address: line.slice(1) })
  }
  return entries
}

export async function confirmListener(
  listener: Listener,
  owner: ProcessRecord,
  endpoint: string,
  signal?: AbortSignal,
  timeoutMs = 30_000,
) {
  const deadline = performance.now() + timeoutMs
  while (performance.now() <= deadline) {
    signal?.throwIfAborted()
    // Read listening sockets before snapshotting ps so a child forked between
    // the two calls is already present in `table` instead of looking foreign.
    const bound = listenerPids(listener)
    const table = processTable()
    if (!matches(owner, table)) throw new Error(`${owner.role} exited before ${listener.role} became ready`)
    if (
      bound.length &&
      !bound.every(
        (entry) => entry.address === `${listener.host}:${listener.port}` && inOwnedProcess(entry.pid, owner, table),
      )
    ) {
      throw new Error(
        `${listener.role} port ${listener.port} has a foreign or non-loopback listener: ${describeListeners(bound)} (expected owner pid=${owner.pid})`,
      )
    }
    if (bound.length) {
      if (!endpoint) return
      const response = await fetch(`http://${listener.host}:${listener.port}${endpoint}`, {
        redirect: "error",
        signal: AbortSignal.timeout(1_000),
        proxy: "",
      }).catch(() => undefined)
      if (response) {
        await response.body?.cancel()
        if (response.ok) return
      }
    }
    await Bun.sleep(100)
  }
  throw new Error(`${listener.role} did not become ready on port ${listener.port}`)
}

type LaunchedProcess = { record: ProcessRecord; exited: Promise<number> }

export function launchProcess(
  role: string,
  spec: CommandSpec,
  foreground: true,
  readProcessTable?: typeof processTable,
): Promise<{ record?: ProcessRecord; exited: Promise<number> }>
export function launchProcess(role: string, spec: CommandSpec): Promise<LaunchedProcess>
export function launchProcess(role: string, spec: CommandSpec, foreground: false): Promise<LaunchedProcess>
export async function launchProcess(
  role: string,
  spec: CommandSpec,
  foreground = false,
  readProcessTable = processTable,
) {
  const fd = foreground
    ? undefined
    : openSync(spec.log, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, 0o600)
  let child: ChildProcess
  try {
    if (fd !== undefined) {
      writeSync(fd, `[dev.sh ${new Date().toISOString()}] starting ${role}\n`)
    }
    child = spawnChild(spec.argv[0], spec.argv.slice(1), {
      cwd: spec.cwd,
      env: spec.env,
      detached: !foreground,
      stdio: foreground ? "inherit" : ["ignore", fd!, fd!],
    })
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
  let startupError: Error | undefined
  const exited = new Promise<number>((resolve) => {
    child.once("error", (error) => {
      startupError = error
      resolve(1)
    })
    child.once("exit", (code, signal) => resolve(code ?? (signal === "SIGINT" ? 130 : signal === "SIGTERM" ? 143 : 1)))
  })
  try {
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", resolve)
      child.once("error", reject)
    })
    const pid = child.pid!
    const row = readProcessTable().get(pid)
    if (row && !row.zombie && (foreground || row.group === pid)) {
      const record: ProcessRecord = { role, pid, startIdentity: row.identity, ...(foreground ? {} : { group: pid }) }
      if (!foreground) child.unref()
      return { record, exited }
    }
    if (foreground && !startupError && (!row || row.zombie)) {
      // The foreground child may finish before the first process snapshot.
      // The owned child handle, not the process table, supplies its exit code.
      const deadline = new AbortController()
      try {
        const exitCode = await Promise.race([exited, delay(1_000, undefined, { signal: deadline.signal })])
        if (exitCode !== undefined && !startupError) return { exited: Promise.resolve(exitCode) }
      } finally {
        deadline.abort()
      }
    }
    throw startupError ?? new Error(`Cannot confirm the ${role} startup identity`)
  } catch (error) {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      // The freshly spawned child handle (and its new process group) is still
      // ours during this synchronous failure path, before releasing control.
      if (foreground) child.kill("SIGKILL")
      else {
        try {
          process.kill(-child.pid, "SIGKILL")
        } catch (signalError) {
          if (!(signalError instanceof Error && "code" in signalError && signalError.code === "ESRCH"))
            throw signalError
        }
      }
      await exited
    }
    throw error
  }
}

export async function stopProcess(owner: ProcessRecord) {
  const table = processTable()
  const state = identityState(owner, table)
  if (state === "gone") return
  if (state === "unknown") {
    const survivors =
      owner.group === undefined ? [] : [...table.values()].filter((row) => !row.zombie && row.group === owner.group)
    const detail = survivors.length
      ? ` (surviving group ${owner.group}: pid=${survivors.map((row) => row.pid).join(",")})`
      : ""
    throw new Error(`Cannot prove ownership of the remaining ${owner.role} processes${detail}`)
  }
  // Capture identities before signalling. Escalation may only touch members
  // confirmed while their leader was still alive, never an unknown PID/group.
  const owned = [...table.values()]
    .filter((row) => inOwnedProcess(row.pid, owner, table))
    .map((row) => ({
      role: owner.role,
      pid: row.pid,
      startIdentity: row.identity,
    }))
  const signal = (pid: number, name: NodeJS.Signals) => {
    try {
      process.kill(pid, name)
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error
    }
  }
  // Let the Runtime dispose DSH and its own children first; DSH disposal can take
  // several seconds, and killing it mid-way leaves a stale usage lease behind.
  signal(owner.pid, "SIGTERM")
  for (const [delay, fallback] of [
    [10_000, "SIGTERM"],
    [4_000, "SIGKILL"],
    [2_000, null],
  ] as const) {
    const deadline = performance.now() + delay
    while (true) {
      const current = processTable()
      const remaining = owned.filter((member) => matches(member, current))
      if (!remaining.length && identityState(owner, current) === "gone") return
      if (performance.now() >= deadline) {
        if (fallback) for (const member of remaining) signal(member.pid, fallback)
        break
      }
      await Bun.sleep(80)
    }
  }
  throw new Error(`${owner.role} processes have not been confirmed stopped; retained runtime registration`)
}

const MAX_PORT = 65535
const PREFERRED_PORT_SCAN_LIMIT = 100

function isAddrInUse(error: unknown) {
  return error instanceof Error && "code" in error && error.code === "EADDRINUSE"
}

function reserveListener(port: number) {
  return Bun.serve({ hostname: "127.0.0.1", port, fetch: () => new Response(null, { status: 503 }) })
}

export async function allocateListeners(
  roles: string[],
  preferred: Readonly<Record<string, number>> = {},
): Promise<Listener[]> {
  const reservations: { role: string; server: ReturnType<typeof Bun.serve> }[] = []
  try {
    for (const role of roles) {
      const start = preferred[role]
      if (start === undefined) {
        reservations.push({ role, server: reserveListener(0) })
        continue
      }
      if (!Number.isInteger(start) || start < 1 || start > MAX_PORT) {
        throw new Error(`Invalid preferred port for ${role}: ${start}`)
      }
      let server: ReturnType<typeof Bun.serve> | undefined
      const end = Math.min(MAX_PORT, start + PREFERRED_PORT_SCAN_LIMIT - 1)
      // Keep earlier reservations bound while probing so distinct roles never collide.
      for (let port = start; port <= end; port++) {
        // Also skip ports bound on wildcard or IPv6 loopback, which a 127.0.0.1 bind can miss.
        if (listenerPids({ role, host: "127.0.0.1", port }).length) continue
        try {
          server = reserveListener(port)
          break
        } catch (error) {
          if (!isAddrInUse(error)) throw error
        }
      }
      reservations.push({ role, server: server ?? reserveListener(0) })
    }
    return reservations.map(({ role, server }) => ({ role, host: "127.0.0.1", port: server.port! }))
  } finally {
    await Promise.all(reservations.map(({ server }) => server.stop(true)))
  }
}
