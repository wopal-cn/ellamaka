// IMPORTANT: install the isolated Home BEFORE importing anything that reads
// Global.Path or $WOPAL_HOME. The preload runs before any test module is
// imported, so the run's TMPDIR root is in place from the first line of every
// test file.
import { installHomePreload, guardProcessState } from "../../ellamaka-core/test/lib/home-preload"

// The shared base owns every isolation primitive: a disposable per-run temp
// root outside every git checkout, TMPDIR redirection, abandoned-root reaping,
// exit/afterAll cleanup, git locator stripping, and the TISO101 guard. Cordis
// adds only its own placeholder Home so a test that resolves the default DSH
// location writes it inside the run root instead of the developer's Home.
await installHomePreload({
  homePrefix: "ellamaka-cordis-test-data-",
})

// A default-layout DSH installation reads `$WOPAL_HOME/dsh`; the run-owned Home
// gives it a place inside the run root. The directory itself is created lazily
// by the code that needs it.
guardProcessState()
