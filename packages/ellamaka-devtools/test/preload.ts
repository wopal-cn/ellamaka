import { installHomePreload, guardProcessState } from "../../ellamaka-core/test/lib/home-preload"

// The in-process Setup routes load Home-bound engine modules. Redirect Home
// before any test imports them; Setup itself still binds the fixture Home.
await installHomePreload({ homePrefix: "ellamaka-devtools-test-data-" })
guardProcessState()
