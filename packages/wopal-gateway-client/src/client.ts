import { createHash } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import type { GatewayModel } from "./catalog.js"
import { GatewayError, gatewayError } from "./error.js"
import {
  createTransport,
  normalizeConnection,
  type GatewayConnection,
  type GatewayRequestOptions,
  type GatewayResponseRequest,
} from "./transport.js"

export interface GatewayCatalogSnapshot {
  readonly status: "unconfigured" | "pending" | "success" | "stale" | "failed"
  readonly models: readonly GatewayModel[]
  readonly refreshedAt?: number
  readonly error?: GatewayError
}

interface ConnectionState {
  readonly scope?: string
  readonly transport?: ReturnType<typeof createTransport>
  readonly directory: AbortController
  snapshot: GatewayCatalogSnapshot
  inFlight?: Promise<GatewayCatalogSnapshot>
}

const unconfigured: GatewayCatalogSnapshot = { status: "unconfigured", models: [] }

export class GatewayClient implements Disposable {
  readonly #shutdown = new AbortController()
  readonly #listeners = new Set<(snapshot: GatewayCatalogSnapshot) => void>()
  #state: ConnectionState = { directory: new AbortController(), snapshot: unconfigured }
  #reads = 0
  #lastRead = 0

  constructor(
    private readonly readConnection: () => Promise<GatewayConnection | undefined>,
    private readonly homeScope = "",
  ) {}

  get snapshot(): GatewayCatalogSnapshot {
    return this.#state.snapshot
  }

  subscribe(listener: (snapshot: GatewayCatalogSnapshot) => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  [Symbol.dispose]() {
    this.#shutdown.abort()
    this.#state.directory.abort()
    this.#listeners.clear()
  }

  async refresh(): Promise<GatewayCatalogSnapshot> {
    return this.#refresh(await this.#current())
  }

  async discover(): Promise<GatewayCatalogSnapshot> {
    const state = await this.#current()
    return state.snapshot.status === "pending" ? this.#refresh(state) : state.snapshot
  }

  async rawModels(signal?: AbortSignal): Promise<readonly GatewayModel[]> {
    const state = await this.#current()
    const transport = this.#transport(state)
    try {
      const models = await transport.models("raw", signal)
      if ((await this.#current()) !== state) throw new GatewayError("aborted")
      return models
    } catch (error) {
      const failure = gatewayError(error, signal)
      this.#report(state, failure)
      throw failure
    }
  }

  async prepare(signal?: AbortSignal) {
    const state = await this.#current()
    if (state.snapshot.status === "pending") await this.#refresh(state)
    if (this.#state !== state || signal?.aborted) throw new GatewayError("aborted")
    const transport = this.#transport(state)
    if (!state.scope) throw new GatewayError("unconfigured")

    const report = (failure: unknown) => {
      const error = gatewayError(failure, signal)
      this.#report(state, error)
      return error
    }

    return {
      scope: state.scope,
      models: state.snapshot.models,
      async response(body: GatewayResponseRequest, options?: GatewayRequestOptions) {
        try {
          return await transport.response(body, { ...options, signal: options?.signal ?? signal })
        } catch (error) {
          throw report(error)
        }
      },
      async *stream(body: GatewayResponseRequest, options?: GatewayRequestOptions) {
        try {
          yield* transport.stream(body, { ...options, signal: options?.signal ?? signal })
        } catch (error) {
          throw report(error)
        }
      },
    }
  }

  #transport(state: ConnectionState): NonNullable<ConnectionState["transport"]> {
    if (this.#shutdown.signal.aborted) throw new GatewayError("aborted")
    if (!state.transport || state.snapshot.status === "failed" || state.snapshot.error?.status === 401) {
      throw state.snapshot.error ?? new GatewayError("unconfigured")
    }
    return state.transport
  }

  async #current(): Promise<ConnectionState> {
    if (this.#shutdown.signal.aborted) throw new GatewayError("aborted")
    const read = ++this.#reads
    let connection: GatewayConnection | undefined
    let failure: GatewayError | undefined
    try {
      const input = await this.readConnection()
      if (input) connection = normalizeConnection(input)
    } catch (error) {
      failure = gatewayError(error, this.#shutdown.signal)
    }
    if (this.#shutdown.signal.aborted) throw new GatewayError("aborted")
    if (read < this.#lastRead) return this.#state
    this.#lastRead = read

    if (!connection) {
      const snapshot: GatewayCatalogSnapshot = failure ? { status: "failed", models: [], error: failure } : unconfigured
      if (this.#state.scope || !isDeepStrictEqual(this.snapshot, snapshot)) this.#replace({ snapshot })
      return this.#state
    }

    const scope = createHash("sha256")
      .update(JSON.stringify([this.homeScope, connection]))
      .digest("hex")
    if (this.#state.scope !== scope) {
      this.#replace({
        scope,
        transport: createTransport(connection, this.#shutdown.signal),
        snapshot: { status: "pending", models: [] },
      })
    }
    return this.#state
  }

  #replace(next: Omit<ConnectionState, "directory">) {
    const previous = this.#state
    previous.directory.abort()
    this.#state = { ...next, directory: new AbortController() }
    this.#notify(previous.snapshot, next.snapshot)
  }

  #refresh(state: ConnectionState): Promise<GatewayCatalogSnapshot> {
    if (!state.transport) return Promise.resolve(state.snapshot)
    if (state.inFlight) return state.inFlight

    const transport = state.transport
    state.inFlight = (async () => {
      try {
        const models = await transport.models("aggregate", state.directory.signal)
        if ((await this.#current()) !== state) return this.snapshot
        this.#publish(state, { status: "success", models, refreshedAt: Date.now() })
      } catch (error) {
        if (this.#state === state && !this.#shutdown.signal.aborted) {
          this.#publishFailure(state, gatewayError(error, state.directory.signal))
        }
      } finally {
        state.inFlight = undefined
      }
      return this.snapshot
    })()
    return state.inFlight
  }

  #publishFailure(state: ConnectionState, error: GatewayError) {
    const { status, models, refreshedAt } = state.snapshot
    const stale = status === "success" || status === "stale"
    this.#publish(state, { status: stale ? "stale" : "failed", models, refreshedAt, error })
  }

  #report(state: ConnectionState, error: GatewayError) {
    if (state !== this.#state) return
    if (error.status === 401) this.#publishFailure(state, error)
    if (error.code === "model_route_unavailable" || error.code === "unsupported_reasoning_effort") {
      void this.refresh().catch((failure: unknown) => {
        if (state === this.#state && !this.#shutdown.signal.aborted) {
          this.#publishFailure(state, gatewayError(failure))
        }
      })
    }
  }

  #publish(state: ConnectionState, next: GatewayCatalogSnapshot) {
    const previous = state.snapshot
    state.snapshot = next
    this.#notify(previous, next)
  }

  #notify(previous: GatewayCatalogSnapshot, next: GatewayCatalogSnapshot) {
    if (
      previous.status === next.status &&
      isDeepStrictEqual(previous.models, next.models) &&
      previous.error?.code === next.error?.code &&
      previous.error?.status === next.error?.status
    )
      return
    for (const listener of this.#listeners) listener(next)
  }
}
