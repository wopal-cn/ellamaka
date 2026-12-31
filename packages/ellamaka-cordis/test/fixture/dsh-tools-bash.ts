import { expect } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { isAbsolute, join, relative, sep } from "node:path"
import { Context } from "@deepseek-ai/cordis"
import { mountDshTools } from "../../src/dsh-web"
import { prepareDshProfiles } from "./prepare-dsh-profiles"

type ToolResult = {
  isError: boolean
  content?: { type: string; text?: string }[]
}

type ToolServices = {
  tools: {
    getAll(): { name: string; parameters: { properties: Record<string, unknown> } }[]
    execute(exec: unknown): Promise<{ results: { callId: string; result: ToolResult }[] }>
  }
  shell: { sandboxMode?: string }
}

/**
 * Whether the test harness itself may write into the probe directory.
 * `danger-full-access` inherits the harness posture, so this checks the exact
 * directory the child tries to write into.
 */
export function testDirectoryWritable(directory: string): boolean {
  const probe = join(directory, `.dsh-web-writable-probe-${process.pid}-${crypto.randomUUID()}`)
  let created = false
  try {
    writeFileSync(probe, "probe")
    created = true
    return true
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !("code" in error) ||
      typeof error.code !== "string" ||
      !["EACCES", "EPERM", "EROFS"].includes(error.code)
    )
      throw error
    return false
  } finally {
    if (created) rmSync(probe)
  }
}

/**
 * Whether a path lies inside one of dsh's `workspace-write` writable roots.
 */
export function isInsideWorkspaceWriteRoot(path: string): boolean {
  const canonical = realpathSync.native(path)
  return ["/tmp", tmpdir()].some((root) => {
    const rel = relative(realpathSync.native(root), canonical)
    return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
  })
}

function makeBashSession(id: string, cwd: string, mode: "workspace-write" | "danger-full-access") {
  const events = [{ type: "sandbox/mode", seq: 0, time: 0, data: { mode } }]
  return {
    header: { id, cwd },
    get seq() {
      return events.length
    },
    eventAt: (seq: number) => events[seq],
    snapshotEvents: (fromSeq = 0, toSeqExclusive = events.length) => events.slice(fromSeq, toSeqExclusive),
    append: (type: string, data: Record<string, unknown>) => {
      const event = { type, seq: events.length, time: events.length, data }
      events.push(event)
      return event
    },
    events,
  }
}

/**
 * Shared body for foreground bash sandbox tests in the real tool container.
 * `workspace-write` belongs to the L2b OS-sandbox suite; `danger-full-access`
 * stays in routine integration because it never invokes `sandbox-exec`/`bwrap`.
 */
export async function runToolsBashSandboxTest(mode: "workspace-write" | "danger-full-access"): Promise<void> {
  const home = mkdtempSync(join(tmpdir(), "dsh-tools-host-"))
  const workspace = mkdtempSync(join(tmpdir(), "dsh-tools-bash-ws-"))
  const ctx = new Context()
  prepareDshProfiles(home)
  const host = await mountDshTools(ctx, { home, port: 0 })
  let outsidePath: string | undefined

  try {
    const tools: ToolServices["tools"] = ctx.get("tools")!
    const shell: ToolServices["shell"] = ctx.get("shell")!
    const session = makeBashSession("tools-bash-session", workspace, mode)
    let call = 0
    const execute = async (arguments_: Record<string, unknown>) => {
      const callId = `tools-bash-${++call}`
      const batch = await tools.execute({
        calls: [{ type: "tool-call", id: callId, name: "bash", arguments: JSON.stringify(arguments_) }],
        signal: new AbortController().signal,
        agent: { session, ctx: { fiber: { assertActive: () => {} } } },
      })
      const result = batch.results.find((entry) => entry.callId === callId)?.result
      if (!result) throw new Error(`Native tool result missing: ${callId}`)
      return result
    }
    const allowed = join(workspace, "allowed.txt")
    const bash = tools.getAll().find((tool) => tool.name === "bash")

    expect(tools.getAll().map((tool) => tool.name)).toEqual(
      expect.arrayContaining(["read", "write", "edit", "grep", "glob", "bash", "str_replace_editor"]),
    )
    expect(shell.sandboxMode).toBe("workspace-write")
    expect(ctx.get("shellEnv")).toBeDefined()
    expect(bash).toBeDefined()
    expect(bash?.parameters.properties).not.toHaveProperty("run_in_background")
    const pwd = await execute({ command: "pwd", description: "Print sandbox workspace directory" })
    expect((pwd.content ?? []).map((block) => block.text ?? "").join("\n")).toContain(workspace)
    expect(
      (await execute({ command: `printf bash-ok > "${allowed}"`, description: "Write sandbox proof file" })).isError,
    ).toBe(false)
    expect(readFileSync(allowed, "utf-8")).toBe("bash-ok")

    const outsideDirectory = [homedir(), "/var/tmp"].find((directory) => !isInsideWorkspaceWriteRoot(directory))
    if (!outsideDirectory) throw new Error("sandbox test requires a probe directory outside writable temp roots")
    const outsideWritable = testDirectoryWritable(outsideDirectory)
    outsidePath = join(outsideDirectory, `.dsh-tools-bash-${mode}-${Date.now()}-${process.pid}.txt`)
    const quotedOutsidePath = `'${outsidePath.replaceAll("'", "'\\''")}'`
    const result = await execute({
      command: `printf outside > ${quotedOutsidePath} && cat ${quotedOutsidePath}`,
      description: "Write outside the workspace",
    })
    if (mode === "workspace-write") {
      expect(result.isError).toBe(false)
      expect((result.content ?? []).map((block) => block.text ?? "").join("\n")).toContain(
        "[sandbox: file access denied under workspace-write mode]",
      )
      expect(existsSync(outsidePath)).toBe(false)
    } else if (outsideWritable) {
      expect(result.isError).toBe(false)
      expect(readFileSync(outsidePath, "utf-8")).toBe("outside")
    } else {
      expect(result.isError).toBe(false)
      const text = (result.content ?? []).map((block) => block.text ?? "").join("\n")
      expect(text).toMatch(/Operation not permitted|Permission denied|Read-only file system/)
      expect(text).not.toContain("[sandbox: file access denied under workspace-write mode]")
      expect(existsSync(outsidePath)).toBe(false)
    }
  } finally {
    if (outsidePath && existsSync(outsidePath)) rmSync(outsidePath, { force: true })
    try {
      await host.dispose()
      await ctx.fiber.dispose()
    } finally {
      rmSync(home, { recursive: true, force: true })
      rmSync(workspace, { recursive: true, force: true })
    }
  }
}
