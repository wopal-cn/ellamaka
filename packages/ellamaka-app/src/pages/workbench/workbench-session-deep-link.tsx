import { createEffect, on, onCleanup } from "solid-js"
import { useLocation, useNavigate } from "@solidjs/router"
import { parseWorkbenchSessionLink } from "@/utils/workbench-session-link"
import { useWorkbenchState } from "./view-store"
import { useSpaceStore } from "./space-store"
import { useWorkbenchSessionLocator } from "./workbench-session-locate"

// ── Workbench-mounted `?session=ID` coordinator ────────────────────────
// Runs inside the Workbench Provider tree. Waits for the persisted Workbench
// state and the registered Space list before resolving the deep link (D-02),
// then hands the Session ID to the shared locator. The pure resolution logic
// lives in `workbench-session-deep-link-core`.

export function WorkbenchSessionDeepLink() {
  const wb = useWorkbenchState()
  const spaceStore = useSpaceStore()
  const location = useLocation()
  const navigate = useNavigate()
  const { locate } = useWorkbenchSessionLocator()

  createEffect(
    on([() => location.search, () => wb.ready() && spaceStore.spacesReady], ([search, ready]) => {
      if (!ready) return
      const parsed = parseWorkbenchSessionLink(search)
      if (!parsed) return

      onCleanup(
        locate(parsed.sessionID, {
          current: () => location.search === search,
          consume: () => navigate("/workbench", { replace: true }),
        }),
      )
    }),
  )

  return <></>
}
