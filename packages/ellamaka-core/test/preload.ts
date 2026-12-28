// IMPORTANT: install the isolated Home BEFORE importing anything that reads
// Global.Path. global.ts computes its paths once at import time, so a later
// assignment would leave the process on the real user Home.
import path from "node:path"
import fs from "node:fs/promises"
import { installHomePreload, guardProcessState } from "./lib/home-preload"

// The shared base owns every isolation primitive: a temp root outside each git
// checkout, TMPDIR redirection, abandoned-root reaping, exit/afterAll cleanup, git
// locator stripping, and the TISO101 guard. Core only adds its own env setup.
const { home } = await installHomePreload({
  homePrefix: "ellamaka-core-test-data-",
})

process.env["OPENCODE_TEST_HOME"] = path.join(home, "home")
await fs.mkdir(process.env["OPENCODE_TEST_HOME"], { recursive: true })
delete process.env["OPENCODE_CLIENT"]
delete process.env["WOPAL_SPACE"]
delete process.env["WOPAL_SPACE_ROOT"]

// Global.ensure creates the runtime directories (data/config/state/log/tmp/...)
// explicitly: the module-load-time mkdir was removed from core global, so the
// isolated per-PID Home must create them here or fixture writes hit ENOENT.
{
  const { Global } = await import("../src/global")
  await Global.ensure()
}

// Lock the state in only after core's own env setup, so the baseline reflects
// the real starting point rather than the pre-setup one.
guardProcessState()
