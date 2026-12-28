import { expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import {
  chmodSync,
  closeSync,
  constants as fsConstants,
  createReadStream,
  existsSync,
  mkdtempSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { Worker } from "node:worker_threads"
import { createEllamakaLocalClient } from "../dist/local.js"
import { findLocalWorkerViolations } from "../script/bundle-local-worker"
import { createCompatibilityFixture } from "../../../wopalspace/test/fixtures/compatibility/git-space"
import { scopedEnv } from "./fixture/process-env"

const workerCjsPath = resolve(import.meta.dir, "../dist/local/worker.cjs")
const workerEsmPath = resolve(import.meta.dir, "../dist/local/worker.js")

test("local Worker serves real Ontology/Space file and Git facts without mutating them", async () => {
  const fixture = createCompatibilityFixture(join(tmpdir(), "ellamaka-local-worker-fixture-"))
  const restoreEnv = scopedEnv({
    GIT_CONFIG_GLOBAL: fixture.env.GIT_CONFIG_GLOBAL,
    GIT_CONFIG_NOSYSTEM: fixture.env.GIT_CONFIG_NOSYSTEM,
    GIT_AUTHOR_NAME: fixture.env.GIT_AUTHOR_NAME,
    GIT_AUTHOR_EMAIL: fixture.env.GIT_AUTHOR_EMAIL,
    GIT_COMMITTER_NAME: fixture.env.GIT_COMMITTER_NAME,
    GIT_COMMITTER_EMAIL: fixture.env.GIT_COMMITTER_EMAIL,
  })
  const before = fixture.snapshot()
  const local = await createEllamakaLocalClient({ wopalHome: fixture.home, directory: fixture.space })
  try {
    expect(Object.keys(local.client)).toEqual(["wopalSpace"])
    const spaces = await local.client.wopalSpace.space.list()
    expect(spaces.data?.items[0]).toMatchObject({ name: "demo-space", path: fixture.space, type: "coding" })
    const projects = await local.client.wopalSpace.space.projects.list({ name: "demo-space" })
    expect(projects.error).toBeUndefined()
    const status = await local.client.wopalSpace.space.status({ name: "demo-space" })
    expect(status.data?.space.branch).toBe("space/demo-space")
    const files = await local.client.wopalSpace.space.files.list({ name: "demo-space", path: "." })
    expect(files.data?.items.length).toBeGreaterThan(0)
    const content = await local.client.wopalSpace.space.files.read({
      name: "demo-space",
      path: ".wopal-space/space-meta.json",
    })
    expect(content.data?.content.length).toBeGreaterThan(0)
    const ontologies = await local.client.wopalSpace.ontology.list()
    expect(ontologies.data?.items[0]?.name).toBe("test-onto")
  } finally {
    await local.dispose()
    expect(fixture.snapshot()).toEqual(before)
    fixture.dispose()
    restoreEnv()
  }
})

test("dispose waits for in-flight requests and rejects later use without leaving a Worker", async () => {
  const home = mkdtempSync(join(tmpdir(), "ellamaka-local-worker-dispose-"))
  const local = await createEllamakaLocalClient({ wopalHome: home, directory: home })
  const pending = local.client.wopalSpace.space.list()
  await local.dispose()
  const result = await pending
  expect(result.data ?? result.error).toBeDefined()
  const after = await local.client.wopalSpace.space.list()
  expect(after.error).toMatchObject({ name: "LocalClientDisposed" })
  rmSync(home, { recursive: true, force: true })
})

test("dispose waits for an in-flight space.init write before closing the Worker", async () => {
  const fixture = createCompatibilityFixture(join(tmpdir(), "ellamaka-local-worker-init-"))
  const restoreEnv = scopedEnv({
    GIT_CONFIG_GLOBAL: fixture.env.GIT_CONFIG_GLOBAL,
    GIT_CONFIG_NOSYSTEM: fixture.env.GIT_CONFIG_NOSYSTEM,
    GIT_AUTHOR_NAME: fixture.env.GIT_AUTHOR_NAME,
    GIT_AUTHOR_EMAIL: fixture.env.GIT_AUTHOR_EMAIL,
    GIT_COMMITTER_NAME: fixture.env.GIT_COMMITTER_NAME,
    GIT_COMMITTER_EMAIL: fixture.env.GIT_COMMITTER_EMAIL,
  })
  const root = join(fixture.root, "new-space")
  mkdirSync(root)
  const local = await createEllamakaLocalClient({ wopalHome: fixture.home, directory: fixture.space })
  try {
    const pending = local.request("/wopal-space/spaces", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "new-space", root, type: "coding" }),
    })
    await local.dispose()
    const created = await pending
    expect(created.status).toBe(200)
    expect((await created.json()).space.path).toBe(root)
    expect(existsSync(join(root, ".wopal"))).toBe(true)
    expect(existsSync(join(root, ".wopal-space", "space-meta.json"))).toBe(true)
  } finally {
    await local.dispose()
    fixture.dispose()
    restoreEnv()
  }
})

test("explicit cancel aborts an in-flight request without terminating the Worker", async () => {
  const home = mkdtempSync(join(tmpdir(), "ellamaka-local-worker-cancel-"))
  const local = await createEllamakaLocalClient({ wopalHome: home, directory: home })
  try {
    const controller = new AbortController()
    const request = local.client.wopalSpace.space.list({ signal: controller.signal })
    controller.abort()
    const result = await request
    expect(result.error ?? result.data).toBeDefined()
    const after = await local.client.wopalSpace.space.list()
    expect(after.data).toEqual({ items: [], total: 0 })
  } finally {
    await local.dispose()
    rmSync(home, { recursive: true, force: true })
  }
})

test("a request aborted before dispatch never reaches the Worker", async () => {
  // fetch treats a pre-aborted request as a no-op; a local transport that still
  // sends it would run work the caller already cancelled.
  const home = mkdtempSync(join(tmpdir(), "ellamaka-local-worker-preabort-"))
  const local = await createEllamakaLocalClient({ wopalHome: home, directory: home })
  const controller = new AbortController()
  controller.abort()
  try {
    await expect(local.request("/wopal-space/spaces", { signal: controller.signal })).rejects.toMatchObject({
      name: "AbortError",
    })
    // The generated client surfaces the same rejection as a result error.
    const result = await local.client.wopalSpace.space.list({ signal: controller.signal })
    expect(result.data).toBeUndefined()
    expect(result.error).toBeDefined()
    // Cancelling one call is not a shutdown.
    expect((await local.client.wopalSpace.space.list()).data).toEqual({ items: [], total: 0 })
  } finally {
    await local.dispose()
    rmSync(home, { recursive: true, force: true })
  }
})

test("dispose drains a request whose body is still being serialized", async () => {
  // The request is accepted before its body finishes, so dispose must wait for
  // it rather than return while a caller still awaits an unsettled call.
  const home = mkdtempSync(join(tmpdir(), "ellamaka-local-worker-slow-body-"))
  const local = await createEllamakaLocalClient({ wopalHome: home, directory: home })
  let release!: () => void
  let bodyStarted!: () => void
  const reading = new Promise<void>((resolve) => (bodyStarted = resolve))
  const body = new ReadableStream({
    start(controller) {
      release = () => {
        controller.enqueue(new TextEncoder().encode("{}"))
        controller.close()
      }
    },
    // Signals the transport actually began consuming the body, so the test
    // synchronizes on a readiness signal instead of a fixed delay.
    pull() {
      bodyStarted()
    },
  })
  try {
    let settled = false
    const request = local
      .request("/wopal-space/spaces", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        duplex: "half",
      } as RequestInit)
      .finally(() => (settled = true))
    await reading
    let returnedBeforeSettle = false
    const disposal = local.dispose().then(() => (returnedBeforeSettle = !settled))
    release()
    await disposal
    // The drained call settled with a real response, not a dangling promise.
    expect((await request).status).toBe(400)
    expect(returnedBeforeSettle).toBe(false)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test("cancelling a stream body that never finishes releases the request and dispose", async () => {
  // A stream body cannot be interrupted by the signal, so the transport must
  // race the read: otherwise a cancelled call keeps dispose waiting on a
  // request that was never dispatched.
  const home = mkdtempSync(join(tmpdir(), "ellamaka-local-worker-cancel-body-"))
  const local = await createEllamakaLocalClient({ wopalHome: home, directory: home })
  const controller = new AbortController()
  let started!: () => void
  const reading = new Promise<void>((resolve) => (started = resolve))
  let cancelled = 0
  // Never enqueues: the only way out is the abort.
  const body = new ReadableStream({
    pull() {
      started()
    },
    cancel() {
      cancelled++
    },
  })
  try {
    const request = local.request("/wopal-space/spaces", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      duplex: "half",
      signal: controller.signal,
    } as RequestInit)
    await reading
    controller.abort()
    await expect(request).rejects.toMatchObject({ name: "AbortError" })
    await local.dispose()
    // Cancelling must reach the caller's source and give the stream back: a
    // cancel() on the locked stream itself would reject and leave the producer
    // running behind a reader nobody can release.
    expect(cancelled).toBe(1)
    expect(body.locked).toBe(false)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test("Worker rejects Setup before entering business handlers", async () => {
  const home = mkdtempSync(join(tmpdir(), "ellamaka-local-worker-setup-"))
  const local = await createEllamakaLocalClient({ wopalHome: home, directory: home })
  try {
    const setup = await local.request("/wopal-space/setup/inspect")
    expect(setup.status).toBe(400)
    expect(await setup.json()).toMatchObject({ data: { code: "LOCAL_OPERATION_UNSUPPORTED" } })
  } finally {
    await local.dispose()
    rmSync(home, { recursive: true, force: true })
  }
})

test("rejects conflicting workerPath/workerCode and empty or whitespace workerCode before starting a Worker", async () => {
  const workerPath = pathToFileURL(workerCjsPath)
  await expect(createEllamakaLocalClient({ workerPath, workerCode: "module.exports = {}" })).rejects.toThrow(
    /either workerPath or workerCode/,
  )
  await expect(createEllamakaLocalClient({ workerCode: "" })).rejects.toThrow(/non-empty/)
  await expect(createEllamakaLocalClient({ workerCode: "   \n\t  " })).rejects.toThrow(/non-empty/)
})

test("bundled Worker artifacts pass static CJS purity and host-path leak checks", () => {
  const cjs = readFileSync(workerCjsPath, "utf8")
  const esm = readFileSync(workerEsmPath, "utf8")
  expect(findLocalWorkerViolations(cjs, { format: "cjs" })).toEqual([])
  expect(findLocalWorkerViolations(esm, { format: "esm" })).toEqual([])
  expect(findLocalWorkerViolations("const x = import.meta.url", { format: "cjs" })).toEqual(
    expect.arrayContaining([expect.stringMatching(/import\.meta/)]),
  )
  expect(
    findLocalWorkerViolations('const p = "/Volumes/BuildDisk/repo/file.js"', {
      format: "cjs",
      repoRoot: "/Volumes/BuildDisk/repo",
    }),
  ).toEqual(expect.arrayContaining([expect.stringMatching(/absolute path|\/Volumes/)]))
  expect(findLocalWorkerViolations('const p = "/home/runner/work/app/index.js"', { format: "esm" })).toEqual(
    expect.arrayContaining([expect.stringMatching(/\/home/)]),
  )
  expect(
    findLocalWorkerViolations('const p = "C:\\\\Users\\\\builder\\\\repo\\\\index.js"', { format: "cjs" }),
  ).toEqual(expect.arrayContaining([expect.stringMatching(/Windows user path/)]))
  const winRepo = "D:\\coding\\workspace"
  const escapedWinSnippet = `const repo = ${JSON.stringify(winRepo)};`
  expect(findLocalWorkerViolations(escapedWinSnippet, { format: "cjs", repoRoot: winRepo })).toEqual(
    expect.arrayContaining([expect.stringMatching(/absolute path/)]),
  )
  expect(findLocalWorkerViolations(escapedWinSnippet, { format: "esm", cwd: winRepo })).toEqual(
    expect.arrayContaining([expect.stringMatching(/absolute path/)]),
  )
})

const IN_FLIGHT_START_TIMEOUT_MS = 4_000
const IN_FLIGHT_ABORT_TIMEOUT_MS = 4_000
const DISPOSE_TIMEOUT_MS = 2_000

function raceTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  const signal = AbortSignal.timeout(ms)
  let onAbort: (() => void) | undefined
  const timeout = new Promise<never>((_, reject) => {
    onAbort = () => reject(new Error(message))
    signal.addEventListener("abort", onAbort, { once: true })
  })
  return Promise.race([promise, timeout]).finally(() => {
    if (onAbort) signal.removeEventListener("abort", onAbort)
  })
}

async function disposeWithin(
  local: Awaited<ReturnType<typeof createEllamakaLocalClient>>,
  workers: Set<Worker>,
  timeoutMs: number,
): Promise<void> {
  const disposal = local.dispose()
  disposal.catch(() => {})
  try {
    await raceTimeout(disposal, timeoutMs, `timed out after ${timeoutMs}ms waiting for local.dispose()`)
  } catch (error) {
    await Promise.allSettled([...workers].map((worker) => worker.terminate()))
    throw error
  }
}

function waitForFifoLine(fifoPath: string): { promise: Promise<"started" | "eof">; close: () => void } {
  const stream = createReadStream(fifoPath, { encoding: "utf8" })
  const promise = new Promise<"started" | "eof">((resolve, reject) => {
    stream.once("data", () => {
      stream.destroy()
      resolve("started")
    })
    stream.once("end", () => resolve("eof"))
    stream.once("error", reject)
  })
  // Prevent unhandledRejection if the race settles early and destroys the stream.
  promise.catch(() => {})
  return {
    promise,
    close() {
      unblockFifo(fifoPath)
      stream.destroy()
    },
  }
}

function unblockFifo(fifoPath: string): void {
  let fd: number | undefined
  try {
    fd = openSync(fifoPath, fsConstants.O_WRONLY | fsConstants.O_NONBLOCK)
    writeSync(fd, "go\n")
  } catch {
    // Subprocess already exited or was terminated by abort.
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {}
    }
  }
}

test("in-memory workerCode mode serves requests, supports real in-flight abort and error propagation, and disposes cleanly", async () => {
  const fixture = createCompatibilityFixture(join(tmpdir(), "ellamaka-local-worker-memory-"))
  const fifoDir = mkdtempSync(join(tmpdir(), "ellamaka-local-worker-fifo-"))
  const startedFifo = join(fifoDir, "started.fifo")
  const releaseFifo = join(fifoDir, "release.fifo")
  const originalPostMessage = Worker.prototype.postMessage
  const workers = new Set<Worker>()
  let restoreEnv: (() => void) | undefined
  let local: Awaited<ReturnType<typeof createEllamakaLocalClient>> | undefined
  let teardownError: unknown
  try {
    const binDir = join(fifoDir, "bin")
    mkdirSync(binDir)
    execFileSync("mkfifo", [startedFifo, releaseFifo])
    const ghPath = join(binDir, "gh")
    writeFileSync(
      ghPath,
      [
        "#!/bin/sh",
        "set -eu",
        `exec 3<> ${JSON.stringify(releaseFifo)}`,
        `printf 'started\\n' > ${JSON.stringify(startedFifo)}`,
        "read -r _ <&3 || true",
        "exec 3>&-",
        `printf '%s' '{"number":998,"title":"Slow issue","state":"open","updated_at":"2026-01-01T00:00:00Z","created_at":"2026-01-01T00:00:00Z","html_url":"https://github.com/owner/repo/issues/998","body":"Body","labels":[]}'`,
        "",
      ].join("\n"),
    )
    chmodSync(ghPath, 0o755)
    const project = join(fixture.space, "projects", "app")
    mkdirSync(project, { recursive: true })
    fixture.git(project, "init", "-q", "-b", "main")
    fixture.git(project, "remote", "add", "origin", "git@github.com:owner/repo.git")
    restoreEnv = scopedEnv({
      PATH: [binDir, process.env.PATH].filter(Boolean).join(delimiter),
      HOME: fixture.home,
      WOPAL_HOME: fixture.home,
      GH_CONFIG_DIR: join(fifoDir, "gh-config"),
      GIT_CONFIG_GLOBAL: fixture.env.GIT_CONFIG_GLOBAL,
      GIT_CONFIG_NOSYSTEM: fixture.env.GIT_CONFIG_NOSYSTEM,
      GIT_AUTHOR_NAME: fixture.env.GIT_AUTHOR_NAME,
      GIT_AUTHOR_EMAIL: fixture.env.GIT_AUTHOR_EMAIL,
      GIT_COMMITTER_NAME: fixture.env.GIT_COMMITTER_NAME,
      GIT_COMMITTER_EMAIL: fixture.env.GIT_COMMITTER_EMAIL,
    })
    const events: { type?: string; id?: number; url?: string }[] = []
    Worker.prototype.postMessage = function (
      message: { type?: string; id?: number; request?: { url?: string } },
      ...rest
    ) {
      if (this && typeof (this as Worker).terminate === "function") workers.add(this as Worker)
      if (message && typeof message === "object") {
        events.push({ type: message.type, id: message.id, url: message.request?.url })
      }
      return originalPostMessage.call(this, message, ...(rest as []))
    }
    const workerCode = readFileSync(workerCjsPath, "utf8")
    local = await createEllamakaLocalClient({ wopalHome: fixture.home, directory: fixture.space, workerCode })
    const spaces = await local.client.wopalSpace.space.list()
    expect(spaces.data?.items[0]?.name).toBe("demo-space")
    const ontologies = await local.client.wopalSpace.ontology.list()
    expect(ontologies.data?.items[0]?.name).toBe("test-onto")
    const status = await local.client.wopalSpace.space.df.status({ name: "demo-space" })
    expect(status.error).toBeUndefined()
    const setup = await local.request("/wopal-space/setup/inspect")
    expect(setup.status).toBe(400)
    expect(await setup.json()).toMatchObject({ data: { code: "LOCAL_OPERATION_UNSUPPORTED" } })
    const preAbort = new AbortController()
    preAbort.abort()
    await expect(local.request("/wopal-space/spaces", { signal: preAbort.signal })).rejects.toMatchObject({
      name: "AbortError",
    })
    const inFlight = new AbortController()
    let settled = false
    const started = waitForFifoLine(startedFifo)
    try {
      const cancelledCall = local.client.wopalSpace.space.issue
        .view({ name: "demo-space", projectId: "projects/app", number: 998 }, { signal: inFlight.signal })
        .finally(() => {
          settled = true
        })
      cancelledCall.catch(() => {})
      const first = await raceTimeout(
        Promise.race([
          started.promise,
          cancelledCall.then(
            () => "settled-early" as const,
            () => "settled-early" as const,
          ),
        ]),
        IN_FLIGHT_START_TIMEOUT_MS,
        "timed out waiting for in-flight request to start",
      )
      expect(first).toBe("started")
      const dispatched = events.find(
        (entry) => entry.type === "request" && typeof entry.url === "string" && entry.url.includes("number=998"),
      )
      expect(dispatched).toBeDefined()
      expect(settled).toBe(false)
      inFlight.abort()
      const cancelledResult = await raceTimeout(
        cancelledCall,
        IN_FLIGHT_ABORT_TIMEOUT_MS,
        "timed out waiting for aborted in-flight request to settle",
      )
      expect(events.some((entry) => entry.type === "abort" && entry.id === dispatched?.id)).toBe(true)
      expect(cancelledResult.response?.status).toBe(499)
      expect(cancelledResult.data).toBeUndefined()
      const afterAbort = await raceTimeout(
        local.client.wopalSpace.space.list(),
        IN_FLIGHT_ABORT_TIMEOUT_MS,
        "timed out waiting for follow-up request after abort",
      )
      expect(afterAbort.data?.items[0]?.name).toBe("demo-space")
    } finally {
      inFlight.abort()
      started.close()
      unblockFifo(releaseFifo)
    }
  } finally {
    try {
      unblockFifo(startedFifo)
      unblockFifo(releaseFifo)
      Worker.prototype.postMessage = originalPostMessage
      if (local) {
        try {
          await disposeWithin(local, workers, DISPOSE_TIMEOUT_MS)
        } catch (disposeError) {
          teardownError = disposeError
        }
      }
    } finally {
      try {
        rmSync(fifoDir, { recursive: true, force: true })
      } finally {
        try {
          fixture.dispose()
        } finally {
          restoreEnv?.()
        }
      }
    }
  }
  if (teardownError) throw teardownError
  if (local) {
    const after = await local.client.wopalSpace.space.list()
    expect(after.error).toMatchObject({ name: "LocalClientDisposed" })
  }
})

test("explicit workerPath pointing to dist/local/worker.cjs serves domain requests and disposes cleanly", async () => {
  const fixture = createCompatibilityFixture(join(tmpdir(), "ellamaka-local-worker-cjs-path-"))
  let restoreEnv: (() => void) | undefined
  let local: Awaited<ReturnType<typeof createEllamakaLocalClient>> | undefined
  try {
    restoreEnv = scopedEnv({
      GIT_CONFIG_GLOBAL: fixture.env.GIT_CONFIG_GLOBAL,
      GIT_CONFIG_NOSYSTEM: fixture.env.GIT_CONFIG_NOSYSTEM,
      GIT_AUTHOR_NAME: fixture.env.GIT_AUTHOR_NAME,
      GIT_AUTHOR_EMAIL: fixture.env.GIT_AUTHOR_EMAIL,
      GIT_COMMITTER_NAME: fixture.env.GIT_COMMITTER_NAME,
      GIT_COMMITTER_EMAIL: fixture.env.GIT_COMMITTER_EMAIL,
    })
    local = await createEllamakaLocalClient({
      wopalHome: fixture.home,
      directory: fixture.space,
      workerPath: pathToFileURL(workerCjsPath),
    })
    const spaces = await local.client.wopalSpace.space.list()
    expect(spaces.data?.items[0]?.name).toBe("demo-space")
  } finally {
    try {
      if (local) await local.dispose()
    } finally {
      try {
        fixture.dispose()
      } finally {
        restoreEnv?.()
      }
    }
  }
})
