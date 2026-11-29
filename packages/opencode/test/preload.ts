// IMPORTANT: install the isolated Home BEFORE importing anything that reads
// Global.Path. global/index.ts computes its paths once at import time, so a
// later assignment would leave the process on the real user Home.
import path from "node:path"
import fs from "node:fs/promises"
import { installHomePreload, guardProcessState } from "../../ellamaka-core/test/lib/home-preload"

// Every process-isolation primitive lives in the shared base module: a temp root
// outside every git checkout, TMPDIR redirection, marked-Home reaping for killed
// runs, exit and afterAll cleanup, git locator stripping, and the TISO101 guard.
// opencode adds only its own bootstrap and the TISO102 worktree backstop.
const { home } = await installHomePreload({
  homePrefix: "opencode-test-data-",
  ownerMarker: ".opencode-test-owner",
  checkOrphanedWorktrees: true,
  beforeCleanup: async () => {
    // Windows keeps SQLite WAL handles alive until GC finalizers run; the shared
    // base owns the GC + EBUSY retry, so the package only has to close first.
    const { Database } = await import("../src/storage/db")
    Database.close()
  },
})

// Isolate wopal-plugin logs to the test temp dir. When a test loads the real
// wopal-plugin, its wopalSpaceRoot resolves to the real space root and would
// otherwise write into <space>/.wopal-space/logs/wopal-plugin.log.
process.env["WOPAL_PLUGIN_LOG_FILE"] = path.join(home, "wopal-plugin.log")
process.env["ELLAMAKA_MODELS_PATH"] = path.join(import.meta.dir, "tool", "fixtures", "models-api.json")
process.env["OPENCODE_EXPERIMENTAL_EVENT_SYSTEM"] = "true"
process.env["OPENCODE_EXPERIMENTAL_WORKSPACES"] = "true"

// Set test home directory to isolate tests from user's actual home directory
// This prevents tests from picking up real user configs/skills from ~/.claude/skills
const testHome = path.join(home, "home")
await fs.mkdir(testHome, { recursive: true })
process.env["OPENCODE_TEST_HOME"] = testHome

// Set test managed config directory to isolate tests from system managed settings
const testManagedConfigDir = path.join(home, "managed")
process.env["OPENCODE_TEST_MANAGED_CONFIG_DIR"] = testManagedConfigDir

// Write the cache version file to prevent global/index.ts from clearing the cache
const cacheDir = path.join(home, "ellamaka", "cache")
await fs.mkdir(cacheDir, { recursive: true })
await fs.writeFile(path.join(cacheDir, "version"), "14")

// Clear provider and server auth env vars to ensure clean test state
delete process.env["ANTHROPIC_API_KEY"]
delete process.env["OPENAI_API_KEY"]
delete process.env["GOOGLE_API_KEY"]
delete process.env["GOOGLE_GENERATIVE_AI_API_KEY"]
delete process.env["AZURE_OPENAI_API_KEY"]
delete process.env["AWS_ACCESS_KEY_ID"]
delete process.env["AWS_PROFILE"]
delete process.env["AWS_REGION"]
delete process.env["AWS_BEARER_TOKEN_BEDROCK"]
delete process.env["OPENROUTER_API_KEY"]
delete process.env["LLM_GATEWAY_API_KEY"]
delete process.env["GROQ_API_KEY"]
delete process.env["MISTRAL_API_KEY"]
delete process.env["PERPLEXITY_API_KEY"]
delete process.env["TOGETHER_API_KEY"]
delete process.env["XAI_API_KEY"]
delete process.env["DEEPSEEK_API_KEY"]
delete process.env["FIREWORKS_API_KEY"]
delete process.env["CEREBRAS_API_KEY"]
delete process.env["SAMBANOVA_API_KEY"]
delete process.env["ELLAMAKA_SERVER_PASSWORD"]
delete process.env["ELLAMAKA_SERVER_USERNAME"]

// Clear WopalSpace flags so tests run in standard opencode mode.
// WopalSpace-specific tests set these explicitly in their own setup.
delete process.env["WOPAL_SPACE"]
delete process.env["WOPAL_SPACE_ROOT"]
process.env["WOPAL_DEBUG_LOG_DIR"] = path.join(home, "logs")

// Use in-memory sqlite
process.env["OPENCODE_DB"] = ":memory:"

// Global.ensure creates the runtime directories (data/config/state/log/...)
// explicitly since the module-load-time mkdir was removed from core global.
// The CLI entry calls it at startup; tests bypass that entry, so the isolated
// per-PID Home must ensure here or fixture writes into config/ hit ENOENT.
{
  const { Global } = await import("@wopal/ellamaka-core/global")
  await Global.ensure()
}

// Now safe to import from src/
const { Log } = await import("@wopal/ellamaka-core/util/log")
const { initProjectors } = await import("../src/server/projectors")

void Log.init({
  print: false,
  dev: true,
  level: "DEBUG",
})

initProjectors()

// Capture the baseline only after all process-wide bootstrap above has finished,
// but before the first test file can mutate process.env/cwd.
guardProcessState()
