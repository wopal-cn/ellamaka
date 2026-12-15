import { createEffect, createSignal, onCleanup, Show, type ParentProps } from "solid-js"
import {
  classifyEntryPath,
  entryTarget,
  isRootEntryPath,
  ONBOARDING_ENTRY_PATH,
  rootEntrySearch,
  WORKBENCH_ENTRY_PATH,
  type SetupFacts,
} from "./entry-route"

/**
 * The single application startup gate.
 *
 * Only Onboarding and Workbench mount. Every other GUI path is a neutral entry
 * (the unified root, the Desktop `/startup` route and the retired directory
 * routes): the gate reads Setup facts, then replaces history with the stage
 * that owns the product. An entry never mounts a stage, never activates a
 * directory Runtime and never creates a Session.
 */
export function StartupGate(
  props: ParentProps<{
    inspect: () => Promise<SetupFacts>
    path: () => string
    search?: () => string
    navigate: (path: string) => void
  }>,
) {
  const [facts, setFacts] = createSignal<SetupFacts>()
  const [failed, setFailed] = createSignal(false)
  const [attempt, setAttempt] = createSignal(0)
  createEffect(() => {
    attempt()
    let active = true
    setFacts(undefined)
    setFailed(false)
    void props.inspect().then(
      (result) => {
        if (active) setFacts(result)
      },
      () => {
        if (active) setFailed(true)
      },
    )
    onCleanup(() => {
      active = false
    })
  })
  const stage = () => classifyEntryPath(props.path())
  let previousStage = stage()
  createEffect(() => {
    const kind = stage()
    const leavingOnboarding = previousStage === "onboarding" && kind !== "onboarding"
    previousStage = kind
    if (leavingOnboarding) {
      setFacts(undefined)
      setAttempt((n) => n + 1)
    }
  })
  const allowed = () => {
    const current = facts()
    if (!current) return false
    const kind = stage()
    if (kind === "onboarding") return true
    if (kind === "workbench") return current.locked && current.completed
    return false
  }
  createEffect(() => {
    const current = facts()
    if (!current) return
    const path = props.path()
    const kind = stage()
    if (kind === "entry") {
      const target = entryTarget(current)
      // Incomplete Setup keeps initialization first: no pending deep-link state.
      // A completed Setup hands the root entry's session link to Workbench's own
      // parser unchanged; credentials and arbitrary parameters never cross.
      const search =
        target === WORKBENCH_ENTRY_PATH && isRootEntryPath(path) ? rootEntrySearch(props.search?.() ?? "") : ""
      props.navigate(`${target}${search}`)
      return
    }
    if (kind === "workbench" && (!current.locked || !current.completed)) props.navigate(ONBOARDING_ENTRY_PATH)
  })
  return (
    <Show
      when={allowed()}
      fallback={
        <div class="h-dvh w-screen flex flex-col items-center justify-center bg-background-base gap-4">
          <Show when={failed()} fallback={<span>正在检查启动状态…</span>}>
            <span>无法读取初始化状态，请重试。</span>
            <button type="button" onClick={() => setAttempt((n) => n + 1)}>
              重试
            </button>
          </Show>
        </div>
      }
    >
      {props.children}
    </Show>
  )
}
