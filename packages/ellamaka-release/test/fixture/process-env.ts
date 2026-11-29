/**
 * Restore all named process environment keys after a test, including absent
 * keys.
 *
 * Mirrors the canonical helper in `packages/ellamaka-desktop/test/fixture`
 * (and the opencode/ellamaka-core originals). Modules that resolve their
 * configuration at import time — `electron-builder.config.ts` reads the build
 * channel on evaluation — need a scoped value around the dynamic import; the
 * disposes-at-scope-exit shape restores the previous value even on failure.
 */
export function scopedEnv(values: Record<string, string | undefined>): Disposable {
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]))
  const apply = (entries: Record<string, string | undefined>) => {
    for (const [key, value] of Object.entries(entries)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
  apply(values)
  return { [Symbol.dispose]: () => apply(previous) }
}
