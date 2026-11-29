import { describe, expect, test } from "bun:test"
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { scopedEnv } from "../../test/fixture/process-env"
import { checkAppExists, createAppDiscovery } from "./apps"

// A GUI cold start inherits only the system directories; the login shell adds
// user-level ones. Discovery must follow whichever environment it is handed.
const GUI_MINIMAL_PATH = "/usr/bin:/bin"

async function withShellOnlyExecutable<T>(name: string, run: (dir: string) => Promise<T>) {
  const dir = mkdtempSync(join(tmpdir(), "app-discovery-"))
  try {
    const tool = join(dir, name)
    writeFileSync(tool, "#!/bin/sh\nexit 0\n")
    chmodSync(tool, 0o755)
    return await run(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe("checkAppExists", () => {
  test("finds an executable that only the login-shell PATH carries", async () => {
    await withShellOnlyExecutable("ellamaka-shell-only-tool", async (dir) => {
      // GUI-minimal inherited PATH: the shell-only executable is invisible.
      expect(await checkAppExists("ellamaka-shell-only-tool", { PATH: GUI_MINIMAL_PATH }, "darwin")).toBe(false)
      // Host Environment resolved from the login shell: it resolves.
      expect(await checkAppExists("ellamaka-shell-only-tool", { PATH: `${dir}:${GUI_MINIMAL_PATH}` }, "darwin")).toBe(
        true,
      )
    })
  })

  test("keeps the standard PATH lookup working", async () => {
    expect(await checkAppExists("sh", { PATH: GUI_MINIMAL_PATH }, "darwin")).toBe(true)
  })

  test("keeps the non-macOS short circuits", async () => {
    expect(await checkAppExists("definitely-not-installed-tool", { PATH: "/nonexistent" }, "linux")).toBe(true)
    expect(await checkAppExists("definitely-not-installed-tool", { PATH: "/nonexistent" }, "win32")).toBe(true)
  })

  test("the IPC discovery callback closes over the resolved Host Environment", async () => {
    // Desktop Main registers this callback for `check-app-exists`. The
    // replacement for the removed global PATH merge is explicit input: the
    // callback must resolve through the snapshot it was built from, never the
    // ambient Main process environment.
    await withShellOnlyExecutable("ellamaka-shell-only-tool", async (dir) => {
      using _scope = scopedEnv({ PATH: GUI_MINIMAL_PATH })
      const discover = createAppDiscovery({ PATH: `${dir}:${GUI_MINIMAL_PATH}` })

      expect(await discover("ellamaka-shell-only-tool")).toBe(true)
      // The ambient process PATH still cannot see it; the closure did the work.
      expect(await checkAppExists("ellamaka-shell-only-tool", { PATH: GUI_MINIMAL_PATH }, "darwin")).toBe(false)
    })
  })
})
