import { createSimpleContext } from "@wopal/ui/context"
import { base64Encode } from "@wopal/ellamaka-core/util/encode"
import { findLast } from "@wopal/ellamaka-core/util/array"
import { useParams } from "@solidjs/router"
import { batch, createEffect, createMemo } from "solid-js"
import { createStore } from "solid-js/store"
import type { SandboxPreset } from "@/components/prompt-input/sandbox-control"
import { useModels } from "@/context/models"
import { useProviders } from "@/hooks/use-providers"
import { Persist, persisted } from "@/utils/persist"
import {
  modelSelectionPersistTarget,
  resolveSessionModel,
  shouldApplyAgentSelection,
  shouldSyncSessionModel,
  type ModelSelectionSource,
} from "./local-model-selection"
import { cycleModelVariant, getConfiguredAgentVariant, resolveModelVariant } from "./model-variant"
import { useSDK } from "./sdk"
import { useSync } from "./sync"

export type ModelKey = { providerID: string; modelID: string; variant?: string }

type State = {
  agent?: string
  model?: ModelKey
  modelSource?: ModelSelectionSource
  variants?: Record<string, string>
  sandboxMode?: SandboxPreset
}

type Saved = {
  session: Record<string, State | undefined>
}

const WORKSPACE_KEY = "__workspace__"
const [handoff, setHandoff] = createStore<Record<string, State | undefined>>({})

const handoffKey = (dir: string, id: string) => `${dir}\n${id}`
const variantKey = (model: ModelKey) => JSON.stringify([model.providerID, model.modelID])

const migrate = (value: unknown) => {
  if (!value || typeof value !== "object") return { session: {} }

  type LegacyState = State & { variant?: string | null }
  const item = value as {
    session?: Record<string, LegacyState | undefined>
    pick?: Record<string, LegacyState | undefined>
  }

  const entries = item.session ?? item.pick
  if (!entries || typeof entries !== "object") return { session: {} }

  return {
    session: Object.fromEntries(
      Object.entries(entries).flatMap(([id, entry]) => {
        if (id === WORKSPACE_KEY || !entry) return []
        const { variant, ...state } = entry
        if (
          !state.variants &&
          state.model &&
          variant !== undefined &&
          (state.modelSource === "selected" || variant !== (state.model.variant ?? null))
        ) {
          state.variants = { [variantKey(state.model)]: variant ?? "default" }
        }
        return [[id, state]]
      }),
    ),
  }
}

const clone = (value: State | undefined) => {
  if (!value) return
  return {
    ...value,
    model: value.model ? { ...value.model } : undefined,
    variants: value.variants ? { ...value.variants } : undefined,
  } satisfies State
}

export const { use: useLocal, provider: LocalProvider } = createSimpleContext({
  name: "Local",
  init: (props: { sessionID?: string } = {}) => {
    const params = useParams()
    const sdk = useSDK()
    const sync = useSync()
    const providers = useProviders()
    const models = useModels()
    const fixedSessionID = props.sessionID

    const id = createMemo(() => fixedSessionID ?? params.id ?? undefined)
    const list = createMemo(() => sync.data.agent.filter((item) => item.mode !== "subagent" && !item.hidden))
    const connected = createMemo(() => new Set(providers.connected().map((item) => item.id)))

    const [saved, setSaved, , selectionReady] = persisted(
      {
        ...modelSelectionPersistTarget(sdk.directory, fixedSessionID),
        migrate,
      },
      createStore<Saved>({
        session: {},
      }),
    )
    // Existing choices were saved together by directory. Read them for old sessions
    // and write all new choices through the same session state as model selection.
    const [previousSandbox, , , previousSandboxReady] = persisted(
      Persist.workspace(sdk.directory, "sandbox-choice", ["sandbox-choice.v1"]),
      createStore<{ session: Record<string, SandboxPreset | undefined> }>({ session: {} }),
    )
    const ready = () => selectionReady() && previousSandboxReady()

    const [store, setStore] = createStore<{
      current?: string
      draft?: State
    }>({
      current: list()[0]?.name,
      draft: undefined,
    })

    const validModel = (model: ModelKey) => {
      const provider = providers.all().get(model.providerID)
      return !!provider?.models[model.modelID] && connected().has(model.providerID)
    }

    const pickAgent = (name: string | undefined) => {
      const items = list()
      if (items.length === 0) return
      return items.find((item) => item.name === name) ?? items[0]
    }

    createEffect(() => {
      const items = list()
      if (items.length === 0) {
        if (store.current !== undefined) setStore("current", undefined)
        return
      }
      if (items.some((item) => item.name === store.current)) return
      setStore("current", items[0]?.name)
    })

    const scope = createMemo<State | undefined>(() => {
      const session = id()
      if (!session) return store.draft
      return saved.session[session] ?? handoff[handoffKey(sdk.directory, session)]
    })

    createEffect(() => {
      const session = id()
      if (!session || !ready()) return

      const key = handoffKey(sdk.directory, session)
      const next = handoff[key]
      if (!next) return
      batch(() => {
        if (!saved.session[session]) setSaved("session", session, clone(next))
        setHandoff(key, undefined)
      })
    })

    const configuredModel = () => {
      if (!sync.data.config.model) return
      const [providerID, modelID] = sync.data.config.model.split("/")
      const model = { providerID, modelID }
      if (validModel(model)) return model
    }

    const defaultModel = () => {
      const defaults = providers.default()
      for (const provider of providers.connected()) {
        const configured = defaults[provider.id]
        if (configured) {
          const model = { providerID: provider.id, modelID: configured }
          if (validModel(model)) return model
        }

        const first = Object.values(provider.models)[0]
        if (!first) continue
        const model = { providerID: provider.id, modelID: first.id }
        if (validModel(model)) return model
      }
    }

    const fallback = createMemo<ModelKey | undefined>(() => configuredModel() ?? defaultModel())

    const lastSessionModel = () => {
      const session = id()
      if (!session) return

      const revert = sync.session.get(session)?.revert?.messageID
      const message = findLast(
        sync.data.message[session] ?? [],
        (item) => item.role === "user" && (!revert || item.id < revert),
      )
      if (message?.role !== "user") return
      return message.model
    }

    const agent = {
      list,
      current() {
        return pickAgent(scope()?.agent ?? store.current)
      },
      set(name: string | undefined) {
        const item = pickAgent(name)
        const current = agent.current()?.name
        if (!item) {
          setStore("current", undefined)
          return
        }
        if (!shouldApplyAgentSelection(current, item.name)) return

        batch(() => {
          setStore("current", item.name)
          write({
            agent: item.name,
            ...(item.model ? { model: item.model, modelSource: "selected" } : {}),
          })
        })
      },
      move(direction: 1 | -1) {
        const items = list()
        if (items.length === 0) {
          setStore("current", undefined)
          return
        }

        let next = items.findIndex((item) => item.name === agent.current()?.name) + direction
        if (next < 0) next = items.length - 1
        if (next >= items.length) next = 0
        const item = items[next]
        if (!item) return
        agent.set(item.name)
      },
    }

    const current = () => {
      const item = resolveSessionModel({
        state: scope(),
        lastMessage: lastSessionModel(),
        agentDefault: agent.current()?.model,
        fallback: fallback(),
        valid: validModel,
      })
      if (!item) return
      return models.find(item)
    }

    const configured = () => {
      const item = agent.current()
      const model = current()
      if (!item || !model) return
      return getConfiguredAgentVariant({
        agent: { model: item.model, variant: item.variant },
        model: { providerID: model.provider.id, modelID: model.id, variants: model.variants },
      })
    }

    const currentModelKey = () => {
      const model = current()
      if (model) return { providerID: model.provider.id, modelID: model.id }
    }

    const write = (next: Partial<State>) => {
      const state = {
        ...(scope() ?? { agent: agent.current()?.name }),
        ...next,
      } satisfies State

      const session = id()
      if (session) {
        setSaved("session", session, state)
        return
      }
      setStore("draft", state)
    }

    const recent = createMemo(() => models.recent.list().map(models.find).filter(Boolean))

    const model = {
      ready: models.ready,
      current,
      recent,
      list: models.list,
      cycle(direction: 1 | -1) {
        const items = recent()
        const item = current()
        if (!item) return

        const index = items.findIndex((entry) => entry?.provider.id === item.provider.id && entry?.id === item.id)
        if (index === -1) return

        let next = index + direction
        if (next < 0) next = items.length - 1
        if (next >= items.length) next = 0

        const entry = items[next]
        if (!entry) return
        model.set({ providerID: entry.provider.id, modelID: entry.id })
      },
      set(item: ModelKey | undefined, options?: { recent?: boolean }) {
        batch(() => {
          write({ model: item, modelSource: "selected" })
          if (!item) return
          models.setVisibility(item, true)
          if (!options?.recent) return
          models.recent.push(item)
        })
      },
      visible(item: ModelKey) {
        return models.visible(item)
      },
      setVisibility(item: ModelKey, visible: boolean) {
        models.setVisibility(item, visible)
      },
      variant: {
        current() {
          const model = currentModelKey()
          if (!model) return

          const key = variantKey(model)
          const history = lastSessionModel()
          return resolveModelVariant({
            variants: this.list(),
            selected: scope()?.variants?.[key],
            history: history && variantKey(history) === key ? history.variant : undefined,
            configured: configured(),
          })
        },
        list() {
          const item = current()
          if (!item?.variants) return []
          return Object.keys(item.variants).filter((variant) => variant !== "default")
        },
        set(value: string | undefined) {
          const model = currentModelKey()
          if (!model) return
          write({ variants: { ...scope()?.variants, [variantKey(model)]: value ?? "default" } })
        },
        cycle() {
          const variants = this.list()
          if (variants.length === 0) return
          this.set(cycleModelVariant(variants, this.current()))
        },
      },
    }

    const result = {
      ready,
      slug: createMemo(() => base64Encode(sdk.directory)),
      model,
      agent,
      sandbox: {
        current() {
          const session = id()
          return scope()?.sandboxMode ?? (session ? previousSandbox.session[session] : undefined)
        },
        set(sandboxMode: SandboxPreset) {
          write({ sandboxMode })
        },
      },
      session: {
        reset() {
          setStore("draft", undefined)
        },
        promote(dir: string, session: string) {
          const next = clone(scope())
          if (!next) return

          if (!fixedSessionID && dir === sdk.directory) {
            setSaved("session", session, next)
          } else {
            setHandoff(handoffKey(dir, session), next)
          }
          setStore("draft", undefined)
        },
        restore(msg: { sessionID: string; agent: string; model: ModelKey }) {
          const session = id()
          if (!session) return
          if (msg.sessionID !== session) return
          if (!shouldSyncSessionModel(saved.session[session])) return
          if (handoff[handoffKey(sdk.directory, session)]) return

          write({
            agent: msg.agent,
            model: msg.model,
            modelSource: "message",
          })
        },
      },
    }
    return result
  },
})
