import { Button } from "@wopal/ui/button"
import { useDialog } from "@wopal/ui/context/dialog"
import { Dialog } from "@wopal/ui/dialog"
import { TextField } from "@wopal/ui/text-field"
import { Switch } from "@wopal/ui/switch"
import { Tag } from "@wopal/ui/tag"
import { Icon } from "@wopal/ui/icon"
import { createSignal, onMount, Show } from "solid-js"
import { useServerSDK } from "@/context/server-sdk"
import { useServerSync } from "@/context/server-sync"
import { useLanguage } from "@/context/language"
import { ProviderIcon } from "@wopal/ui/provider-icon"
import { SettingsList } from "./settings-list"

type State = { configured: boolean; baseURL?: string | null; hasKey: boolean; auth?: "none" | "api-key" | null }
type Feedback = { kind: "success" | "error" | "warning"; text: string }

function failureMessage(error: unknown, fallback: string) {
  if (
    typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    error._tag === "GatewayManagementError" &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return error.message
  }
  return fallback
}

export function SettingsGateway() {
  const sdk = useServerSDK()
  const sync = useServerSync()
  const language = useLanguage()
  const dialog = useDialog()
  const [saved, setSaved] = createSignal<State>()
  const [error, setError] = createSignal("")
  const [loading, setLoading] = createSignal(true)

  onMount(async () => {
    try {
      const { data } = await sdk.bff.gateway.get({ throwOnError: true })
      setSaved(data)
      if (data.configured) {
        const state = await sync.refreshWopalModels()
        if (state.status !== "success" && state.status !== "unconfigured") {
          setError(state.diagnostic?.message ?? language.t("settings.gateway.catalogFailed"))
        }
      }
    } catch (err) {
      setError(failureMessage(err, language.t("common.requestFailed")))
    } finally {
      setLoading(false)
    }
  })

  return (
    <section aria-label="Wopal Gateway" class="flex flex-col gap-1">
      <h3 class="text-14-medium text-text-strong pb-2">Wopal Gateway</h3>
      <SettingsList>
        <div class="flex flex-wrap items-center justify-between gap-4 min-h-16 py-3">
          <div class="flex flex-1 min-w-0 flex-col gap-1">
            <div class="flex items-center gap-3 min-w-0">
              <ProviderIcon id="synthetic" class="size-5 shrink-0 icon-strong-base" />
              <span class="text-14-medium text-text-strong">Wopal Gateway</span>
              <Show when={saved()}>
                {(state) => (
                  <Tag>
                    {language.t(state().configured ? "settings.gateway.configured" : "settings.gateway.unconfigured")}
                  </Tag>
                )}
              </Show>
            </div>
            <span class="pl-8 text-12-regular text-text-weak break-all">
              {saved()?.baseURL || language.t("settings.gateway.description")}
            </span>
            <Show when={error()}>
              <span role="status" class="pl-8 text-12-regular text-icon-critical-base break-words">
                {error()}
              </span>
            </Show>
          </div>
          <Button
            size="large"
            variant="secondary"
            disabled={loading()}
            onClick={() => void dialog.show(() => <DialogGateway initial={saved()} />)}
          >
            {language.t(saved()?.configured ? "common.edit" : "common.connect")}
          </Button>
        </div>
      </SettingsList>
    </section>
  )
}

function DialogGateway(props: { initial?: State }) {
  const sdk = useServerSDK()
  const sync = useServerSync()
  const language = useLanguage()
  const dialog = useDialog()
  const [saved, setSaved] = createSignal(props.initial)
  const [url, setURL] = createSignal(props.initial?.baseURL ?? "")
  const [key, setKey] = createSignal("")
  const [auth, setAuth] = createSignal<"none" | "api-key">(props.initial?.auth ?? "none")
  const [busy, setBusy] = createSignal(false)
  const [feedback, setFeedback] = createSignal<Feedback>()
  const accept = (state: State) => {
    setSaved(state)
    setURL(state.baseURL ?? "")
    setAuth(state.auth ?? "none")
    setKey("")
  }
  const candidate = () => ({
    baseURL: url().trim(),
    auth: auth(),
    key: auth() === "api-key" && key().trim() ? key().trim() : undefined,
    useSavedKey: auth() === "api-key" && !key().trim() && saved()?.hasKey,
  })
  const success = (text: string) => setFeedback({ kind: "success", text })
  const run = async (operation: () => Promise<void>) => {
    if (busy()) return
    setBusy(true)
    setFeedback(undefined)
    try {
      await operation()
    } catch (error) {
      setFeedback({ kind: "error", text: failureMessage(error, language.t("common.requestFailed")) })
    } finally {
      setBusy(false)
    }
  }
  const refresh = async () => {
    const state = await sync.refreshWopalModels()
    if (state.status !== "success") {
      setFeedback({ kind: "error", text: state.diagnostic?.message ?? language.t("settings.gateway.catalogFailed") })
      return
    }
    success(language.t("settings.gateway.refreshed"))
  }

  return (
    <Dialog title="Wopal Gateway" transition>
      <div class="flex flex-col gap-6 px-5 pb-6 overflow-y-auto max-h-[70vh]">
        <div class="flex items-center gap-3">
          <ProviderIcon id="synthetic" class="size-5 shrink-0 icon-strong-base" />
          <div class="flex flex-col gap-1 min-w-0">
            <p class="text-12-regular text-text-weak">{language.t("settings.gateway.description")}</p>
          </div>
        </div>
        <form
          class="flex flex-col gap-5"
          onSubmit={(event) => {
            event.preventDefault()
            if (!url().trim()) return
            void run(async () => {
              const { data } = await sdk.bff.gateway.save(candidate(), { throwOnError: true })
              accept(data)
              sync.updateProviderQueries()
              success(language.t("settings.gateway.saved"))
            })
          }}
        >
          <TextField
            label={language.t("provider.custom.field.baseURL.label")}
            placeholder="http://127.0.0.1:54484/v1"
            value={url()}
            disabled={busy()}
            onChange={setURL}
          />
          <Switch
            checked={auth() === "api-key"}
            disabled={busy()}
            onChange={(checked) => setAuth(checked ? "api-key" : "none")}
          >
            {language.t("settings.gateway.useKey")}
          </Switch>
          <Show when={auth() === "api-key"}>
            <TextField
              label={language.t("provider.custom.field.apiKey.label")}
              type="password"
              value={key()}
              disabled={busy()}
              onChange={setKey}
              placeholder={
                saved()?.hasKey && saved()?.baseURL === url().trim()
                  ? language.t("settings.gateway.savedKey")
                  : undefined
              }
            />
          </Show>
          <Show when={feedback()}>
            {(item) => (
              <div
                role="status"
                class="flex items-start gap-2 rounded-md bg-surface-base p-3 text-12-regular text-text-base break-words"
              >
                <Icon
                  name={item().kind === "error" ? "circle-x" : item().kind === "warning" ? "warning" : "circle-check"}
                  class={
                    item().kind === "error"
                      ? "text-icon-critical-base shrink-0"
                      : item().kind === "warning"
                        ? "text-icon-warning-base shrink-0"
                        : "text-icon-success-base shrink-0"
                  }
                />
                <span>{item().text}</span>
              </div>
            )}
          </Show>
          <div class="flex flex-wrap items-center justify-end gap-2">
            <Button type="button" size="large" variant="ghost" disabled={busy()} onClick={() => dialog.close()}>
              {language.t("common.cancel")}
            </Button>
            <Button
              type="button"
              size="large"
              variant="secondary"
              disabled={busy() || !url().trim()}
              onClick={() =>
                void run(async () => {
                  const { data } = await sdk.bff.gateway.test(candidate(), { throwOnError: true })
                  if (data.modelCount === 0) {
                    setFeedback({ kind: "warning", text: language.t("settings.gateway.empty") })
                  } else {
                    success(language.t("settings.gateway.verified", { count: data.modelCount }))
                  }
                })
              }
            >
              {language.t("settings.gateway.test")}
            </Button>
            <Button type="submit" size="large" variant="primary" disabled={busy() || !url().trim()}>
              {language.t("common.save")}
            </Button>
          </div>
        </form>
        <Show when={saved()?.configured}>
          <div class="flex flex-wrap items-center justify-between gap-2 border-t border-border-weak-base pt-4">
            <Button
              size="large"
              variant="ghost"
              disabled={busy()}
              onClick={() =>
                void run(async () => {
                  const { data } = await sdk.bff.gateway.clear({ throwOnError: true })
                  accept(data)
                  sync.updateProviderQueries()
                  success(language.t("settings.gateway.cleared"))
                })
              }
            >
              {language.t("common.disconnect")}
            </Button>
            <Button size="large" variant="secondary" disabled={busy()} onClick={() => void run(refresh)}>
              {language.t("settings.gateway.refresh")}
            </Button>
          </div>
        </Show>
      </div>
    </Dialog>
  )
}
