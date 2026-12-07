import path from "path"
import { randomUUID } from "node:crypto"
import { Effect, Layer, Record as EffectRecord, Result, Schema, Context } from "effect"
import { NonNegativeInt } from "@wopal/ellamaka-core/schema"
import { Global } from "@wopal/ellamaka-core/global"
import { AppFileSystem } from "@wopal/ellamaka-core/filesystem"
import { Flock } from "@wopal/ellamaka-core/util/flock"

export const OAUTH_DUMMY_KEY = "opencode-oauth-dummy-key"

const gatewayProvider = "wopal"
const normalizeProvider = (key: string) => key.replace(/\/+$/, "")

export function isGatewayProvider(key: string): boolean {
  return normalizeProvider(key) === gatewayProvider
}

const authFile = () => path.join(Global.Path.data, "auth.json")

const fail = (message: string) => (cause: unknown) => new AuthError({ message, cause })

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export class Oauth extends Schema.Class<Oauth>("OAuth")({
  type: Schema.Literal("oauth"),
  refresh: Schema.String,
  access: Schema.String,
  expires: NonNegativeInt,
  accountId: Schema.optional(Schema.String),
  enterpriseUrl: Schema.optional(Schema.String),
}) {}

export class Api extends Schema.Class<Api>("ApiAuth")({
  type: Schema.Literal("api"),
  key: Schema.String,
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.String)),
}) {}

export class WellKnown extends Schema.Class<WellKnown>("WellKnownAuth")({
  type: Schema.Literal("wellknown"),
  key: Schema.String,
  token: Schema.String,
}) {}

export const Info = Schema.Union([Oauth, Api, WellKnown]).annotate({ discriminator: "type", identifier: "Auth" })
export type Info = Schema.Schema.Type<typeof Info>

export class AuthError extends Schema.TaggedErrorClass<AuthError>()("AuthError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect),
}) {}

export interface Interface {
  readonly getGatewayCredential: () => Effect.Effect<Api | undefined, AuthError>
  readonly setGatewayCredential: (credential: Api | undefined) => Effect.Effect<void, AuthError>
  readonly get: (providerID: string) => Effect.Effect<Info | undefined, AuthError>
  readonly all: () => Effect.Effect<Record<string, Info>, AuthError>
  readonly set: (key: string, info: Info) => Effect.Effect<void, AuthError>
  readonly remove: (key: string) => Effect.Effect<void, AuthError>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Auth") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const fsys = yield* AppFileSystem.Service
    const decode = Schema.decodeUnknownOption(Info)

    const stored = Effect.fn("Auth.stored")(function* () {
      const text = yield* fsys.readFileStringSafe(authFile()).pipe(Effect.mapError(fail("Failed to read auth data")))
      if (text === undefined) return {}
      const raw = yield* Effect.try({
        try: () => JSON.parse(text) as unknown,
        catch: () => new AuthError({ message: "Invalid auth data" }),
      })
      const data = isRecord(raw) ? raw : {}
      return EffectRecord.filterMap(data, (value) => Result.fromOption(decode(value), () => undefined))
    })

    function mergeGateway(target: Record<string, Info>, disk: Record<string, Info>) {
      for (const key of Object.keys(target)) if (isGatewayProvider(key)) delete target[key]
      if (disk[gatewayProvider]) target[gatewayProvider] = disk[gatewayProvider]
      return target
    }

    const all = Effect.fn("Auth.all")(function* () {
      const disk = yield* stored()
      const env = process.env.OPENCODE_AUTH_CONTENT
      if (env) {
        try {
          const data = JSON.parse(env)
          if (isRecord(data)) return mergeGateway(data as Record<string, Info>, disk)
        } catch {}
      }
      return disk
    })

    const get = Effect.fn("Auth.get")(function* (providerID: string) {
      if (isGatewayProvider(providerID)) return (yield* stored())[gatewayProvider]
      return (yield* all())[providerID]
    })

    const getGatewayCredential = Effect.fn("Auth.getGatewayCredential")(function* () {
      const entry = (yield* stored())[gatewayProvider]
      return entry?.type === "api" ? entry : undefined
    })

    const publish = Effect.fn("Auth.publish")(function* (data: Record<string, Info>) {
      const file = authFile()
      const temp = file + "." + randomUUID() + ".tmp"
      yield* fsys.makeDirectory(path.dirname(file), { recursive: true, mode: 0o700 }).pipe(
        Effect.mapError(fail("Failed to prepare auth data directory")),
      )
      yield* fsys.writeFileString(temp, JSON.stringify(data, null, 2), { flag: "wx", mode: 0o600 }).pipe(
        Effect.andThen(fsys.rename(temp, file)),
        Effect.ensuring(fsys.remove(temp, { force: true }).pipe(Effect.orDie)),
        Effect.mapError(fail("Failed to write auth data")),
      )
    })

    const denied = () => new AuthError({ message: "Manage the Wopal Gateway connection in Workbench" })

    const set = Effect.fn("Auth.set")(function* (key: string, info: Info) {
      const norm = normalizeProvider(key)
      if (isGatewayProvider(norm)) return yield* denied()
      return yield* Effect.scoped(Effect.gen(function* () {
        yield* Flock.effect("ellamaka-auth")
        const data = yield* all()
        if (norm !== key) delete data[key]
        delete data[norm + "/"]
        yield* publish({ ...data, [norm]: info })
      }))
    })

    const remove = Effect.fn("Auth.remove")(function* (key: string) {
      const norm = normalizeProvider(key)
      if (isGatewayProvider(norm)) return yield* denied()
      return yield* Effect.scoped(Effect.gen(function* () {
        yield* Flock.effect("ellamaka-auth")
        const data = yield* all()
        delete data[key]
        delete data[norm]
        yield* publish(data)
      }))
    })

    const setGatewayCredential = Effect.fn("Auth.setGatewayCredential")((credential: Api | undefined) =>
      Effect.scoped(Effect.gen(function* () {
        yield* Flock.effect("ellamaka-auth")
        const data = yield* stored()
        if (!credential && !Object.keys(data).some(isGatewayProvider)) return
        const next = mergeGateway(data, credential ? { [gatewayProvider]: credential } : {})
        yield* publish(next)
      })),
    )

    return Service.of({ get, all, set, remove, getGatewayCredential, setGatewayCredential })
  }),
)

export const defaultLayer = layer.pipe(Layer.provide(AppFileSystem.defaultLayer))

export * as Auth from "."
