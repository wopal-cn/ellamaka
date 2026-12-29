---
name: opencode test rules
description: Test fixtures and patterns for the opencode package test suite
maintenance: Maintain only when a long-lived fixture pattern, test-layer rule, or readiness helper convention changes; never record one-off test fixes. Maintaining this file must follow the agent-rules maintenance specification in space-master.
---

# Test Fixtures Guide

Parent package rules in `../AGENTS.md` and the project Testing Best Practices remain in force. This file is the authoritative owner for OpenCode test layers, runner discovery, fixtures, readiness helpers, and test-host conventions.

## Temporary Directory Fixture

The `tmpdir` function in `fixture/fixture.ts` creates temporary directories for tests with automatic cleanup.

### Basic Usage

```typescript
import { tmpdir } from "./fixture/fixture"

test("example", async () => {
  await using tmp = await tmpdir()
  // tmp.path is the temp directory path
  // automatically cleaned up when test ends
})
```

### Options

- `git?: boolean` - Initialize a git repo with a root commit
- `config?: Partial<Config.Info>` - Write the config to the global settings path (`$WOPAL_HOME/config/settings.jsonc`, isolated per-PID by `test/preload.ts`). The engine loads this path in normal mode; project-level `opencode.json` is not loaded. The file is removed when the fixture scope ends, and only by the fixture that wrote it.
- `init?: (dir: string) => Promise<T>` - Custom setup function, returns value accessible as `tmp.extra`
- `dispose?: (dir: string) => Promise<T>` - Custom cleanup function

### Examples

**Git repository:**

```typescript
await using tmp = await tmpdir({ git: true })
```

**With config file:**

```typescript
await using tmp = await tmpdir({
  config: { model: "test/model", username: "testuser" },
})
```

**Custom initialization (returns extra data):**

```typescript
await using tmp = await tmpdir<string>({
  init: async (dir) => {
    await Bun.write(path.join(dir, "file.txt"), "content")
    return "extra data"
  },
})
// Access extra data via tmp.extra
console.log(tmp.extra) // "extra data"
```

**With cleanup:**

```typescript
await using tmp = await tmpdir({
  init: async (dir) => {
    const specialDir = path.join(dir, "special")
    await fs.mkdir(specialDir)
    return specialDir
  },
  dispose: async (dir) => {
    // Custom cleanup logic
    await fs.rm(path.join(dir, "special"), { recursive: true })
  },
})
```

### Returned Object

- `path: string` - Absolute path to the temp directory (realpath resolved)
- `extra: T` - Value returned by the `init` function
- `[Symbol.asyncDispose]` - Enables automatic cleanup via `await using`

### Notes

- Directories are created in the system temp folder with prefix `opencode-test-`
- Use `await using` for automatic cleanup when the variable goes out of scope
- Paths are sanitized to strip null bytes (defensive fix for CI environments)

## Test Layers

`packages/ellamaka-devtools/src/testing/run-tests.ts` plans every layer, and `packages/opencode/package.json` exposes four entries (all run from `packages/opencode`):

- `bun run test:unit` — the daily feedback loop.
- `bun run test:integration` — run whenever a change touches an integration directory (see `INTEGRATION_DIRS`) or a `*-integration.test.ts` file.
- `bun run test:e2e` — `*-e2e.test.ts` files only.
- `bun run test:all` — full package regression when the changed risk requires package-wide proof.

`packages/ellamaka-devtools/src/testing/run-tests.ts` is the source of truth for layer discovery. `INTEGRATION_DIRS` owns live-I/O directories; `*-integration.test.ts` marks a live-I/O file that must stay in its current domain directory; `*-e2e.test.ts` is reserved for the e2e layer. New ordinary test directories are discovered automatically by the unit layer; when a directory becomes integration-heavy, add it to `INTEGRATION_DIRS` instead of hand-registering individual files.

From the repository root, `bun run test:unit`, `bun run test:integration`, and `bun run test:e2e` delegate to `packages/ellamaka-devtools/src/run-tests-root.ts`; use `--package <name>` only through that explicit root orchestrator. For test-speed work, use `bun run bench:test` and `bun run profile:test` from `packages/opencode`; narrow profiling with `TEST_PROFILE_GLOB` / `TEST_PROFILE_LIMIT`, and require a median improvement across three repeated target-file runs rather than trusting one noisy full-suite run.

The unit layer is the one that must stay green and bounded: it currently covers roughly 94 files / 1434 tests in the low twenties of seconds. Treat that as a budget — a change that pushes the unit layer well past the ~30s timeout is a signal that live-I/O tests leaked into it, not something to absorb.

Every test process starts with git's repository-locator variables removed. `test/preload.ts` strips the list exported by `test/lib/git-env.ts` (`GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_COMMON_DIR`, `GIT_OBJECT_DIRECTORY`, `GIT_ALTERNATE_OBJECT_DIRECTORIES`, `GIT_PREFIX`) before any test file loads, so a value leaked from a git hook can never point a test's git commands at a real repository. `tmpdir({ git: true })` additionally pins its own commands to the temp directory. A test that genuinely needs one of those variables must set it explicitly for the child process.

### Assertion Resilience

Assertions must read the real source of truth instead of restating its current value:

- Do not hardcode version numbers. CLI/Desktop product versions come from their product release sources; public npm contract packages use the independent SDK anchor (`packages/sdk/js/package.json`, `SDK_VERSION_ANCHOR`) and Plugin must match it exactly. Wopal CLI is an optional external consumer and has no Ellamaka runtime protocol floor.
- Do not assert on internal log text that carries no business meaning. When a test verifies that a log record was emitted, assert against the level the handler actually emits (e.g. `debug` vs `info`) and keep the logged event itself as the meaningful subject.

## Testing With Effects

Parent Testing Best Practices and TDD applicability remain in force. This file only adds OpenCode-specific Effect fixtures, readiness helpers, and test-host conventions; it does not replace the parent TDD rule.

Use `testEffect(...)` from `test/lib/effect.ts` for tests that exercise Effect services or Effect-based workflows.

### Core Pattern

```typescript
import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { testEffect } from "../lib/effect"

const it = testEffect(Layer.mergeAll(MyService.defaultLayer))

describe("my service", () => {
  it.instance("does the thing", () =>
    Effect.gen(function* () {
      const svc = yield* MyService.Service
      const out = yield* svc.run()
      expect(out).toEqual("ok")
    }),
  )
})
```

### `it.effect` vs `it.live`

- Use `it.effect(...)` when the test should run with `TestClock` and `TestConsole`.
- Use `it.live(...)` when the test depends on real time, filesystem mtimes, child processes, git, locks, or other live OS behavior.
- Use `it.instance(...)` for live Effect tests that need a scoped temporary directory and instance context.
- Most integration-style tests in this package use `it.live(...)`.

### Keep the unit layer fast

`test:unit` is the daily feedback loop and must stay fast and deterministic. A test belongs to the unit layer only if it runs entirely in-process against in-memory or temp-directory state.

Do **not** put these in the unit layer — they belong in the integration layer (an `INTEGRATION_DIRS` directory, or a `*-integration.test.ts` file), which runs on demand via `test:integration`:

- Forking subprocesses (`Process.run`, `Bun.spawn`, `spawnSync`, `execSync`)
- Watching the filesystem (`fs.watch`, watcher services) or waiting on OS events
- Running `git` against a real repository (the fixture's own throwaway repo, `tmpdir({ git: true })`, is exempt — its git commands are pinned to the temp directory)
- Making network requests (even to `localhost` servers)
- Relying on real clocks or wall-clock delays via `it.live(...)`

If a file needs live behavior and lives in a unit directory, take it out of the unit layer instead of leaving it to slow down every unit pass: move it into the matching integration directory (or add its directory to `INTEGRATION_DIRS`), or — when moving the file is not practical — rename it with the `*-integration.test.ts` suffix. That suffix is the file-level convention the runner honors: the unit layer ignores those files, while `test:integration` picks them up explicitly. It is equivalent to a directory move without restructuring `test/<domain>/`. A test that only needs a temp directory (`tmpdir` / `it.instance`) is still a unit test — the temp directory itself is not an integration concern.

### Effect Fixtures

Prefer the Effect-aware helpers from `fixture/fixture.ts` instead of building a manual runtime in each test.

- `tmpdirScoped(options?)` creates a scoped temp directory and cleans it up when the Effect scope closes.
- `provideInstance(dir)(effect)` is the low-level helper. It does not create a directory; it runs an Effect with `InstanceRef` provided for `dir`.
- `provideTmpdirInstance((dir) => effect, options?)` is the convenience helper. It creates a temp directory, binds it as the active instance, and disposes the instance on cleanup.
- `provideTmpdirServer((input) => effect, options?)` does the same, but also provides the test LLM server.

Use `it.instance(...)` by default when a test only needs one temp instance. Yield `TestInstance` from `fixture/fixture.ts` when the test needs the temp directory path:

```typescript
import { TestInstance } from "../fixture/fixture"

it.instance("uses the temp directory", () =>
  Effect.gen(function* () {
    const test = yield* TestInstance
    expect(test.directory).toContain("opencode-test-")
  }),
)
```

Use `provideTmpdirInstance(...)` or `tmpdirScoped()` plus `provideInstance(...)` when a test needs multiple directories, custom setup before binding, needs to switch instance context within one test, or explicitly tests instance disposal/reload lifetime.

### Style

- Define `const it = testEffect(...)` near the top of the file.
- Keep the test body inside `Effect.gen(function* () { ... })`.
- Yield services directly with `yield* MyService.Service` or `yield* MyTool`.
- Avoid custom `ManagedRuntime`, `attach(...)`, or ad hoc `run(...)` wrappers when `testEffect(...)` already provides the runtime.
- When a test needs instance-local state, prefer `it.instance(...)` over manual `Instance.provide(...)` inside Promise-style tests.

### Partial Service Stubs

When a test only needs to override one or two methods of a service, prefer `Layer.mock` over a hand-rolled `Layer.succeed(Service, Service.of({ ... }))`. `Layer.mock` lets you supply just the methods that matter — anything else throws an `UnimplementedError` defect if the test accidentally calls it, which is exactly the signal you want.

```typescript
import { Effect, Layer } from "effect"
import { Account } from "@/account/account"

const failingAccountLayer = Layer.mock(Account.Service, {
  orgsByAccount: () => Effect.fail(new Account.AccountServiceError({ message: "simulated upstream failure" })),
})
```

This is much shorter than stubbing every method with `Effect.void` / `Effect.succeed(...)` placeholders, and it keeps the test focused on the behaviour under test.

## Synchronization Helpers

Follow the shared Testing Best Practices for event/state-based synchronization. In this package, prefer these existing readiness/completion helpers rather than inventing another polling or timing mechanism:

- `pollWithTimeout(effect, message, duration?)` from `test/lib/effect.ts` — repeatedly run a predicate effect until it returns a non-`undefined` value, with a timeout.
- `awaitWithTimeout(effect, message, duration?)` from `test/lib/effect.ts` — wrap any effect with `Effect.timeoutOrElse` and a custom error message.
- `llm.wait(n)` from `test/lib/llm-server.ts` — wait until the mock LLM has received `n` HTTP calls.
- `SessionStatus.Service` `.get(sessionID)` — observable per-session state (`{ type: "busy" | "idle" | ... }`).
- `BackgroundJob.wait({ id, timeout })` from `src/background/job.ts` — wait for a background job to complete.
- Bus subscriptions — fork `Stream.runForEach(bus.subscribe(Event), ...)` and open a `Latch` inside the callback to signal first-event readiness.
- `Deferred.await(deferred).pipe(Effect.timeoutOrElse(...))` for one-shot signals.

### Example

```ts
// Antipattern — race
yield * prompt.shell({ command: "sleep 30" }).pipe(Effect.forkChild)
yield * Effect.sleep(50)
yield * prompt.cancel(chat.id)

// Fix — wait for a published readiness signal
yield * prompt.shell({ command: "sleep 30" }).pipe(Effect.forkChild)
yield *
  pollWithTimeout(
    Effect.gen(function* () {
      const s = yield* (yield* SessionStatus.Service).get(chat.id)
      return s.type === "busy" ? (true as const) : undefined
    }),
    "session never became busy",
  )
yield * prompt.cancel(chat.id)
```
