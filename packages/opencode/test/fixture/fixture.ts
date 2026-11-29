import { $ } from "bun"
import * as Observability from "@wopal/ellamaka-core/effect/observability"
import { Global } from "@wopal/ellamaka-core/global"
import * as fs from "fs/promises"
import os from "os"
import path from "path"
import { Effect, Context, Layer, ManagedRuntime, Scope, Semaphore, Exit } from "effect"
import type * as PlatformError from "effect/PlatformError"
import type * as ScopeType from "effect/Scope"
import { memoMap } from "@wopal/ellamaka-core/effect/memo-map"
import { CrossSpawnSpawner } from "@wopal/ellamaka-core/cross-spawn-spawner"
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process"
import type { Config } from "@/config/config"
import { Config as ConfigService } from "@/config/config"
import { InstanceRef } from "../../src/effect/instance-ref"
import { InstanceBootstrap } from "../../src/project/bootstrap-service"
import type { InstanceContext } from "../../src/project/instance-context"
import { InstanceRuntime } from "../../src/project/instance-runtime"
import { InstanceStore } from "../../src/project/instance-store"
import { gitEnv } from "../../../ellamaka-core/test/lib/git-env"
import { TestLLMServer } from "../lib/llm-server"

const noopBootstrap = Layer.succeed(InstanceBootstrap.Service, InstanceBootstrap.Service.of({ run: Effect.void }))
export const testInstanceStoreLayer = InstanceStore.defaultLayer.pipe(Layer.provide(noopBootstrap))
const testInstanceRuntime = ManagedRuntime.make(testInstanceStoreLayer.pipe(Layer.provideMerge(Observability.layer)))

const runTestInstanceStore = <A>(fn: (store: InstanceStore.Interface) => Effect.Effect<A>) =>
  testInstanceRuntime.runPromise(InstanceStore.Service.use(fn))

export async function provideTestInstance<R>(input: {
  directory: string
  init?: Effect.Effect<void>
  fn: (ctx: InstanceContext) => R
}) {
  const ctx = await runTestInstanceStore((store) => store.load({ directory: input.directory }))
  try {
    if (input.init) await testInstanceRuntime.runPromise(input.init.pipe(Effect.provideService(InstanceRef, ctx)))
    return await input.fn(ctx)
  } finally {
    await runTestInstanceStore((store) => store.dispose(ctx))
  }
}

export async function withTestInstance<R>(input: { directory: string; fn: (ctx: InstanceContext) => R }) {
  return input.fn(await runTestInstanceStore((store) => store.load({ directory: input.directory })))
}

export async function reloadTestInstance(input: { directory: string }) {
  return runTestInstanceStore((store) => store.reload(input))
}

export async function disposeAllInstances() {
  await Promise.all([InstanceRuntime.disposeAllInstances(), runTestInstanceStore((store) => store.disposeAll())])
}

// Strip null bytes from paths (defensive fix for CI environment issues)
function sanitizePath(p: string): string {
  return p.replace(/\0/g, "")
}

function exists(dir: string) {
  return fs
    .stat(dir)
    .then(() => true)
    .catch(() => false)
}

function clean(dir: string) {
  return fs.rm(dir, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  })
}

async function stop(dir: string) {
  if (!(await exists(dir))) return
  await $`git fsmonitor--daemon stop`.cwd(dir).env(gitEnv(dir)).quiet().nothrow()
}

// Global test config path. Global.Path.config is fixed at module load time
// (packages/ellamaka-core/src/global.ts) and points into the per-PID isolated WOPAL_HOME
// redirected by test/preload.ts, so writes here never touch production config.
const globalSettingsFile = path.join(Global.Path.config, "settings.jsonc")

// The latest active fixture owns the entire file. Releasing it restores the
// previous fixture; never combine unrelated fixtures' providers or plugins.
type ConfigPatch = Partial<Config.Info>
const configOwners = new Map<symbol, ConfigPatch>()
const configLock = Semaphore.makeUnsafe(1)

function updateGlobalTestConfig(update: () => void) {
  return Effect.runPromise(
    configLock.withPermit(
      Effect.promise(async () => {
        const previous = new Map(configOwners)
        update()
        try {
          const config = Array.from(configOwners.values()).at(-1)
          if (!config) {
            await fs.rm(globalSettingsFile, { force: true })
            return
          }
          await fs.mkdir(Global.Path.config, { recursive: true })
          const temporary = `${globalSettingsFile}.tmp-${process.pid}`
          try {
            await fs.writeFile(temporary, JSON.stringify({ $schema: "https://opencode.ai/config.json", ...config }))
            await fs.rename(temporary, globalSettingsFile)
          } finally {
            await fs.rm(temporary, { force: true }).catch(() => undefined)
          }
        } catch (error) {
          configOwners.clear()
          for (const [owner, config] of previous) configOwners.set(owner, config)
          throw error
        }
      }),
    ),
  )
}

// Write a bare config (no ellamaka wrapper) to the global settings path that the
// engine actually loads. Returns an owner handle for removeGlobalTestConfig.
export async function writeGlobalTestConfig(config: ConfigPatch) {
  const owner = Symbol("global-test-config")
  await updateGlobalTestConfig(() => configOwners.set(owner, config))
  return owner
}

export function removeGlobalTestConfig(owner: symbol) {
  return updateGlobalTestConfig(() => {
    configOwners.delete(owner)
  })
}

// The Config layer caches the global config forever
// (cachedInvalidateWithTTL(Duration.infinity)) on the shared process-wide
// memoMap. When a test writes a new global config via tmpdir({config}) /
// tmpdirScoped({config}), the cache must be invalidated so the next read
// picks up the new file. This helper runs Config.invalidate() against the
// shared memoMap so it targets the same Config instance the engine uses.
export function invalidateGlobalConfig() {
  return Effect.gen(function* () {
    const scope = yield* Scope.make()
    const ctx = yield* Layer.buildWithMemoMap(ConfigService.defaultLayer, memoMap, scope)
    const exit = yield* ConfigService.use.invalidate().pipe(Effect.scoped, Effect.provide(ctx), Effect.exit)
    yield* Scope.close(scope, Exit.void)
    if (Exit.isFailure(exit)) return yield* exit
  }).pipe(Effect.runPromise)
}

type TmpDirOptions<T> = {
  git?: boolean
  config?: Partial<Config.Info>
  init?: (dir: string) => Promise<T>
  dispose?: (dir: string) => Promise<T>
}
export async function tmpdir<T>(options?: TmpDirOptions<T>) {
  const dirpath = sanitizePath(path.join(os.tmpdir(), "opencode-test-" + Math.random().toString(36).slice(2)))
  await fs.mkdir(dirpath, { recursive: true })
  if (options?.git) {
    const git = gitEnv(dirpath)
    await $`git init`.cwd(dirpath).env(git).quiet()
    await $`git config core.fsmonitor false`.cwd(dirpath).env(git).quiet()
    await $`git config commit.gpgsign false`.cwd(dirpath).env(git).quiet()
    await $`git config user.email "test@opencode.test"`.cwd(dirpath).env(git).quiet()
    await $`git config user.name "Test"`.cwd(dirpath).env(git).quiet()
    await $`git commit --allow-empty -m "root commit ${dirpath}"`.cwd(dirpath).env(git).quiet()
  }
  let configOwner: symbol | undefined
  if (options?.config) {
    configOwner = await writeGlobalTestConfig(options.config)
    // The server's Config layer caches the global config forever on the shared
    // memoMap. Invalidate it so the next read (e.g. through the shared
    // Server.Default webHandler) picks up the config just written.
    await invalidateGlobalConfig()
  }
  const realpath = sanitizePath(await fs.realpath(dirpath))
  let extra: T | undefined
  try {
    extra = await options?.init?.(realpath)
  } catch (err) {
    if (configOwner) {
      await removeGlobalTestConfig(configOwner)
      await invalidateGlobalConfig()
    }
    throw err
  }
  const result = {
    [Symbol.asyncDispose]: async () => {
      try {
        await options?.dispose?.(realpath)
      } finally {
        if (options?.git) await stop(realpath).catch(() => undefined)
        if (configOwner) {
          await removeGlobalTestConfig(configOwner)
          await invalidateGlobalConfig()
        }
        await clean(realpath).catch(() => undefined)
      }
    },
    path: realpath,
    extra: extra as T,
  }
  return result
}

/** Effectful scoped tmpdir. Cleaned up when the scope closes. Make sure these stay in sync */
export function tmpdirScoped(options?: {
  git?: boolean
  config?: Partial<Config.Info> | (() => Partial<Config.Info>)
}) {
  return Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const dirpath = sanitizePath(path.join(os.tmpdir(), "opencode-test-" + Math.random().toString(36).slice(2)))
    yield* Effect.promise(() => fs.mkdir(dirpath, { recursive: true }))
    const dir = sanitizePath(yield* Effect.promise(() => fs.realpath(dirpath)))

    let configOwner: symbol | undefined
    yield* Effect.addFinalizer(() =>
      Effect.promise(async () => {
        if (options?.git) await stop(dir).catch(() => undefined)
        if (configOwner) {
          await removeGlobalTestConfig(configOwner)
          await invalidateGlobalConfig()
        }
        await clean(dir).catch(() => undefined)
      }),
    )

    const git = (...args: string[]) =>
      spawner
        .spawn(ChildProcess.make("git", args, { cwd: dir, env: gitEnv(dir) }))
        .pipe(Effect.flatMap((handle) => handle.exitCode))

    if (options?.git) {
      yield* git("init")
      yield* git("config", "core.fsmonitor", "false")
      yield* git("config", "commit.gpgsign", "false")
      yield* git("config", "user.email", "test@opencode.test")
      yield* git("config", "user.name", "Test")
      yield* git("commit", "--allow-empty", "-m", `root commit ${dir}`)
    }

    if (options?.config) {
      const resolved = typeof options.config === "function" ? options.config() : options.config
      configOwner = yield* Effect.promise(() => writeGlobalTestConfig(resolved))
      // Invalidate the shared Config cache so the next read picks up the
      // config just written (see tmpdir above).
      yield* Effect.promise(() => invalidateGlobalConfig())
    }

    return dir
  })
}

export const provideInstance =
  (directory: string) =>
  <A, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.contextWith((services: Context.Context<R>) =>
      Effect.promise<A>(async () => {
        const ctx = await runTestInstanceStore((store) => store.load({ directory }))
        return Effect.runPromiseWith(services)(self.pipe(Effect.provideService(InstanceRef, ctx)))
      }),
    )

export const provideInstanceEffect =
  (directory: string) =>
  <A, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, E, R | InstanceStore.Service> =>
    InstanceStore.Service.use((store) => store.provide({ directory }, self))

export const reloadInstance = (input: InstanceStore.LoadInput) =>
  InstanceStore.Service.use((store) => store.reload(input))

export const disposeAllInstancesEffect = InstanceStore.Service.use((store) => store.disposeAll())

export function provideTmpdirInstance<A, E, R>(
  self: (path: string) => Effect.Effect<A, E, R>,
  options?: { git?: boolean; config?: Partial<Config.Info> | (() => Partial<Config.Info>) },
) {
  return Effect.gen(function* () {
    const path = yield* tmpdirScoped(options)
    let provided = false

    yield* Effect.addFinalizer(() =>
      provided
        ? Effect.promise(() =>
            runTestInstanceStore((store) =>
              store.load({ directory: path }).pipe(Effect.flatMap((ctx) => store.dispose(ctx))),
            ),
          ).pipe(Effect.ignore)
        : Effect.void,
    )

    provided = true
    return yield* self(path).pipe(provideInstance(path))
  })
}

export class TestInstance extends Context.Service<TestInstance, { readonly directory: string }>()("@test/Instance") {}

export const requireInstance = Effect.gen(function* () {
  const instance = yield* InstanceRef
  if (!instance) return yield* Effect.die(new Error("missing test instance"))
  return instance
})

export const withTmpdirInstance =
  (options?: { git?: boolean; config?: Partial<Config.Info> | (() => Partial<Config.Info>) }) =>
  <A, E, R>(self: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const directory = yield* tmpdirScoped(options)
      return yield* self.pipe(Effect.provideService(TestInstance, { directory }), provideInstanceEffect(directory))
    }).pipe(Effect.provide(testInstanceStoreLayer), Effect.provide(CrossSpawnSpawner.defaultLayer))

export function provideTmpdirServer<A, E, R>(
  self: (input: { dir: string; llm: TestLLMServer["Service"] }) => Effect.Effect<A, E, R>,
  options?: { git?: boolean; config?: (url: string) => Partial<Config.Info> },
): Effect.Effect<
  A,
  E | PlatformError.PlatformError,
  R | TestLLMServer | ChildProcessSpawner.ChildProcessSpawner | ScopeType.Scope
> {
  return Effect.gen(function* () {
    const llm = yield* TestLLMServer
    return yield* provideTmpdirInstance((dir) => self({ dir, llm }), {
      git: options?.git,
      config: options?.config?.(llm.url),
    })
  })
}

// Several test files point OPENCODE_REPO_CLONE_GITHUB_BASE_URL at their own
// temporary remote. Bun runs test files concurrently in one process, so those
// writes race and clones end up hitting the wrong base URL. A single global
// permit serializes the section that owns the variable. `Semaphore` handles
// interruption of queued waiters safely, unlike a hand-rolled promise chain.
const globalGithubBaseLock = ((globalThis as unknown as Record<string, unknown>).__opencode_github_base_lock ??=
  Semaphore.makeUnsafe(1)) as Semaphore.Semaphore

export const withGithubBase = <A, E, R>(url: string, self: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  globalGithubBaseLock.withPermit(
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const previous = process.env.OPENCODE_REPO_CLONE_GITHUB_BASE_URL
        process.env.OPENCODE_REPO_CLONE_GITHUB_BASE_URL = url
        return previous
      }),
      () => self,
      (previous) =>
        Effect.sync(() => {
          if (previous !== undefined) process.env.OPENCODE_REPO_CLONE_GITHUB_BASE_URL = previous
          else delete process.env.OPENCODE_REPO_CLONE_GITHUB_BASE_URL
        }),
    ),
  )
