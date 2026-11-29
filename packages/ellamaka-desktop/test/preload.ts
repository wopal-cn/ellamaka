// IMPORTANT: install the isolated Home BEFORE importing anything from src/ or
// @wopal/ellamaka-core/global. Global.Path is computed once at module load, so a
// later assignment would leave the process on the real user Home.
import path from "node:path"
import { installHomePreload, guardProcessState } from "../../ellamaka-core/test/lib/home-preload"

// The shared base owns every isolation primitive: a temp root outside each git
// checkout, TMPDIR redirection, marked-Home reaping, exit/afterAll cleanup, git
// locator stripping, and the TISO101 guard. Desktop only adds its own env setup.
const { home } = await installHomePreload({
  homePrefix: "ellamaka-desktop-test-data-",
  ownerMarker: ".ellamaka-desktop-test-owner",
})

// Keep Desktop tests off the developer's real Space/plugin logs the same way
// the OpenCode preload does.
process.env["WOPAL_PLUGIN_LOG_FILE"] = path.join(home, "wopal-plugin.log")

// A leftover desktop CDP/trace setting would make tests try to open a port.
delete process.env["WOPAL_DEV"]

// Lock the state in only after desktop's own env setup, so the baseline reflects
// the real starting point rather than the pre-setup one.
guardProcessState()
