import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { Auth } from "../../src/auth"
import { scopedEnv } from "../fixture/process-env"
import { CrossSpawnSpawner } from "@wopal/ellamaka-core/cross-spawn-spawner"
import { provideTmpdirInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const node = CrossSpawnSpawner.defaultLayer

const it = testEffect(Layer.mergeAll(Auth.defaultLayer, node))

describe("Auth", () => {
  it.live("keeps the persisted Gateway key out of generic writes and environment overrides", () =>
    Effect.gen(function* () {
      const auth = yield* Auth.Service
      const credential = new Auth.Api({
        type: "api",
        key: "persisted-fixture-key",
        metadata: { baseURL: "https://gateway.example.test/v1" },
      })
      yield* auth.setGatewayCredential(credential)
      yield* Effect.addFinalizer(() => auth.setGatewayCredential(undefined).pipe(Effect.orDie))
      using _env = scopedEnv({
        OPENCODE_AUTH_CONTENT: JSON.stringify({
          wopal: { type: "api", key: "environment-fixture-key" },
          "wopal/": { type: "api", key: "environment-alias-fixture-key" },
        }),
      })
      expect(yield* auth.get("wopal")).toEqual(credential)
      expect((yield* auth.all())["wopal/"]).toBeUndefined()
      for (const id of ["wopal", "wopal///"]) {
        yield* auth.set(id, { type: "api", key: "generic-fixture-key" }).pipe(
          Effect.match({
            onSuccess: () => { throw new Error("generic Gateway write succeeded") },
            onFailure: (error) => expect(error.message).toBe("Manage the Wopal Gateway connection in Workbench"),
          }),
        )
        yield* auth.remove(id).pipe(
          Effect.match({
            onSuccess: () => { throw new Error("generic Gateway delete succeeded") },
            onFailure: (error) => expect(error.message).toBe("Manage the Wopal Gateway connection in Workbench"),
          }),
        )
      }
      yield* auth.set("fixture-compatible-provider", { type: "api", key: "other-fixture-key" })
      yield* auth.remove("fixture-compatible-provider")
      expect(yield* auth.getGatewayCredential()).toEqual(credential)
    }).pipe(Effect.scoped),
  )

  it.live("set normalizes trailing slashes in keys", () =>
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        const auth = yield* Auth.Service
        yield* auth.set("https://example.com/", {
          type: "wellknown",
          key: "TOKEN",
          token: "abc",
        })
        const data = yield* auth.all()
        expect(data["https://example.com"]).toBeDefined()
        expect(data["https://example.com/"]).toBeUndefined()
      }),
    ),
  )

  it.live("set cleans up pre-existing trailing-slash entry", () =>
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        const auth = yield* Auth.Service
        yield* auth.set("https://example.com/", {
          type: "wellknown",
          key: "TOKEN",
          token: "old",
        })
        yield* auth.set("https://example.com", {
          type: "wellknown",
          key: "TOKEN",
          token: "new",
        })
        const data = yield* auth.all()
        const keys = Object.keys(data).filter((key) => key.includes("example.com"))
        expect(keys).toEqual(["https://example.com"])
        const entry = data["https://example.com"]!
        expect(entry.type).toBe("wellknown")
        if (entry.type === "wellknown") expect(entry.token).toBe("new")
      }),
    ),
  )

  it.live("remove deletes both trailing-slash and normalized keys", () =>
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        const auth = yield* Auth.Service
        yield* auth.set("https://example.com", {
          type: "wellknown",
          key: "TOKEN",
          token: "abc",
        })
        yield* auth.remove("https://example.com/")
        const data = yield* auth.all()
        expect(data["https://example.com"]).toBeUndefined()
        expect(data["https://example.com/"]).toBeUndefined()
      }),
    ),
  )

  it.live("set and remove are no-ops on keys without trailing slashes", () =>
    provideTmpdirInstance(() =>
      Effect.gen(function* () {
        const auth = yield* Auth.Service
        yield* auth.set("anthropic", {
          type: "api",
          key: "sk-test",
        })
        const data = yield* auth.all()
        expect(data["anthropic"]).toBeDefined()
        yield* auth.remove("anthropic")
        const after = yield* auth.all()
        expect(after["anthropic"]).toBeUndefined()
      }),
    ),
  )
})
