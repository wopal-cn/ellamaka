// IMPORTANT: install the isolated Home BEFORE importing anything that reads
// Global.Path. global.ts computes its paths once at import time, so a later
// assignment would leave the process on the real user Home.
import path from "node:path"
import fs from "node:fs/promises"
import { installHomePreload, guardProcessState } from "./lib/home-preload"

// The shared base owns every isolation primitive: a temp root outside each git
// checkout, TMPDIR redirection, marked-Home reaping, exit/afterAll cleanup, git
// locator stripping, and the TISO101 guard. Core only adds its own env setup.
const { home } = await installHomePreload({
  homePrefix: "ellamaka-core-test-data-",
  ownerMarker: ".ellamaka-core-test-owner",
})

process.env["OPENCODE_TEST_HOME"] = path.join(home, "home")
await fs.mkdir(process.env["OPENCODE_TEST_HOME"], { recursive: true })
delete process.env["OPENCODE_CLIENT"]
delete process.env["WOPAL_SPACE"]
delete process.env["WOPAL_SPACE_ROOT"]

// Lock the state in only after core's own env setup, so the baseline reflects
// the real starting point rather than the pre-setup one.
guardProcessState()
