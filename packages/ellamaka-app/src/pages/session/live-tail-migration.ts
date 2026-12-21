import { createEffect, createMemo, createSignal, onCleanup, untrack, type Accessor } from "solid-js"
import type { Part, SessionStatus } from "@wopal/ellamaka-sdk/v2"
import type { VirtualizerHandle } from "virtua/solid"
import { isElementVisibleForFocus } from "@/components/prompt-input/focus-guard"
import type { TranscriptRow } from "./chat-transcript"

const ROW_OVERLAY_SELECTOR = [
  '[data-component="popover-content"]',
  '[data-component="dialog"]',
  '[data-component="select-content"]',
  '[data-component="dropdown-menu-content"]',
  '[data-component="dropdown-menu-sub-content"]',
  '[data-component="context-menu-content"]',
  '[data-component="context-menu-sub-content"]',
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  '[data-slot="popover-trigger"][aria-expanded="true"]',
  '[aria-haspopup="dialog"][aria-expanded="true"]',
  '[aria-haspopup="listbox"][aria-expanded="true"]',
  '[aria-haspopup="menu"][aria-expanded="true"]',
].join(", ")

export type RowLayoutState = {
  rectTop?: number
  rectBottom?: number
  hasSelection?: boolean
  hasFocus?: boolean
  hasOverlay?: boolean
}

export type MigrationLayoutSnapshot = {
  scrollerClientHeight: number
  viewportTop: number
  viewportBottom: number
  scrollTop: number
  scrollHeight: number
  atBottom: boolean
  anchorKey?: string
  anchorTop?: number
  rowState: (rowKey: string) => RowLayoutState | undefined
}

export function isRowStructurallyMigratable(
  rows: readonly TranscriptRow[],
  index: number,
  status: SessionStatus,
  getParts: (messageID: string) => Part[],
): boolean {
  const row = rows[index]
  if (!row) return false
  const hasLaterRow = index < rows.length - 1
  if (row.type === "user" || row.type === "compaction") {
    return status.type === "idle" || hasLaterRow
  }
  if (row.type === "error") {
    return status.type === "idle" || typeof row.message.time.completed === "number"
  }
  if (typeof row.message.time.completed !== "number") return false
  const parts = getParts(row.message.id)
  if (
    parts.some((part) => part.type === "tool" && (part.state.status === "pending" || part.state.status === "running"))
  ) {
    return false
  }
  return status.type === "idle" || hasLaterRow
}

export function evaluateMigratablePrefix(input: {
  allRows: readonly TranscriptRow[]
  directStartIndex: number
  status: SessionStatus
  historyShift: boolean
  pointerDown: boolean
  getParts: (messageID: string) => Part[]
  layout: MigrationLayoutSnapshot | undefined
}): number {
  const { allRows, directStartIndex, status, historyShift, pointerDown, getParts, layout } = input
  if (historyShift || pointerDown) return 0
  if (!layout || layout.scrollerClientHeight <= 0) return 0
  if (directStartIndex < 0 || directStartIndex >= allRows.length) return 0

  const directCount = allRows.length - directStartIndex
  // Keep at least one row in the live tail while the session is still busy so
  // the direct container never collapses between consecutive steps.
  const maxMigrate = status.type === "idle" ? directCount : Math.max(0, directCount - 1)
  let count = 0

  for (let offset = 0; offset < maxMigrate; offset++) {
    const rowIndex = directStartIndex + offset
    const row = allRows[rowIndex]
    if (!row) break
    if (!isRowStructurallyMigratable(allRows, rowIndex, status, getParts)) break

    const state = layout.rowState(row.key)
    if (!state || state.rectTop === undefined || state.rectBottom === undefined) break
    if (state.hasSelection || state.hasFocus || state.hasOverlay) break
    // Only rows strictly above the visible viewport may migrate into Virtua.
    if (state.rectBottom > layout.viewportTop + 1) break

    count += 1
  }

  return count
}

function rowHasActiveOverlay(el: HTMLElement): boolean {
  const candidates = el.querySelectorAll<HTMLElement>(ROW_OVERLAY_SELECTOR)
  for (const candidate of candidates) {
    if (isElementVisibleForFocus(candidate)) return true
  }
  return false
}

function rangeIntersectsElement(range: Range, el: HTMLElement): boolean {
  try {
    return range.intersectsNode(el)
  } catch {
    return el.contains(range.commonAncestorContainer)
  }
}

export function readDomMigrationLayout(
  scroller: HTMLElement | undefined,
  directRoot?: HTMLElement,
): MigrationLayoutSnapshot | undefined {
  if (!scroller || !scroller.isConnected || scroller.clientHeight <= 0) return undefined
  const viewport = scroller.getBoundingClientRect()
  const scope = directRoot && directRoot.isConnected ? directRoot : scroller
  const rowElements = new Map<string, HTMLElement>()
  for (const el of scope.querySelectorAll<HTMLElement>("[data-row-key]")) {
    const key = el.dataset.rowKey
    if (key) rowElements.set(key, el)
  }

  let anchorKey: string | undefined
  let anchorTop: number | undefined
  for (const el of scroller.querySelectorAll<HTMLElement>("[data-row-key]")) {
    const rect = el.getBoundingClientRect()
    if (rect.bottom > viewport.top + 1 && rect.top < viewport.bottom) {
      anchorKey = el.dataset.rowKey
      anchorTop = rect.top
      break
    }
  }

  const selection = typeof window !== "undefined" ? window.getSelection() : null
  const activeRange = selection && selection.rangeCount > 0 && !selection.isCollapsed ? selection.getRangeAt(0) : null
  const activeElement = typeof document !== "undefined" ? document.activeElement : null

  return {
    scrollerClientHeight: scroller.clientHeight,
    viewportTop: viewport.top,
    viewportBottom: viewport.bottom,
    scrollTop: scroller.scrollTop,
    scrollHeight: scroller.scrollHeight,
    atBottom: scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 2,
    anchorKey,
    anchorTop,
    rowState: (rowKey: string) => {
      const el = rowElements.get(rowKey)
      if (!el || !el.isConnected) return undefined
      const rect = el.getBoundingClientRect()
      return {
        rectTop: rect.top,
        rectBottom: rect.bottom,
        hasSelection: activeRange ? rangeIntersectsElement(activeRange, el) : false,
        hasFocus: activeElement instanceof Node ? el.contains(activeElement) : false,
        hasOverlay: rowHasActiveOverlay(el),
      }
    },
  }
}

function escapeAttributeValue(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(value)
  return value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')
}

function sameRowList(a: TranscriptRow[], b: TranscriptRow[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

export type LiveTailMigrationInput = {
  sessionID: Accessor<string>
  allRows: Accessor<TranscriptRow[]>
  baseVirtualRows: Accessor<TranscriptRow[]>
  baseDirectRows: Accessor<TranscriptRow[]>
  status: Accessor<SessionStatus>
  historyShift: Accessor<boolean>
  getParts: (messageID: string) => Part[]
  scroller: () => HTMLElement | undefined
  directRoot?: () => HTMLElement | undefined
  virtualizer?: () => VirtualizerHandle | undefined
  isPointerDown?: () => boolean
  isAtBottom?: () => boolean
  isPaused?: () => boolean
  onCompensatedScroll?: (scroller: HTMLElement) => void
  measureLayout?: () => MigrationLayoutSnapshot | undefined
}

export type LiveTailMigrationController = {
  virtualRows: Accessor<TranscriptRow[]>
  directRows: Accessor<TranscriptRow[]>
  splitKey: Accessor<string | undefined>
  reconcile: () => number
  reset: () => void
}

type MigrationPartition = {
  sessionID: string
  splitIndex: number
  virtual: TranscriptRow[]
  direct: TranscriptRow[]
}

export function createLiveTailMigration(input: LiveTailMigrationInput): LiveTailMigrationController {
  // Single authoritative cursor: `splitKey` is the first row that stays in
  // `direct`. Rows before it are always a contiguous virtual prefix; rows at
  // or after it remain a contiguous direct suffix until explicitly reclaimed.
  const [splitKey, setSplitKey] = createSignal<string | undefined>(input.baseDirectRows()[0]?.key)
  let trackedSessionID = input.sessionID()

  const reset = () => setSplitKey(undefined)

  const partition = createMemo<MigrationPartition>((prev) => {
    const sid = input.sessionID()
    const rows = input.allRows()
    const key = splitKey()

    if (!prev || prev.sessionID !== sid || key === undefined) {
      const baseVirtual = input.baseVirtualRows()
      const baseDirect = input.baseDirectRows()
      const firstBaseDirect = baseDirect[0]?.key
      const rawIndex = firstBaseDirect ? rows.findIndex((row) => row.key === firstBaseDirect) : rows.length
      const splitIndex = rawIndex >= 0 ? rawIndex : baseVirtual.length
      const sameSession = prev?.sessionID === sid
      return {
        sessionID: sid,
        splitIndex,
        virtual: sameSession && sameRowList(prev.virtual, baseVirtual) ? prev.virtual : baseVirtual,
        direct: sameSession && sameRowList(prev.direct, baseDirect) ? prev.direct : baseDirect,
      }
    }

    const keyIndex = rows.findIndex((row) => row.key === key)
    if (keyIndex >= 0) {
      const nextVirtual = rows.slice(0, keyIndex)
      const nextDirect = rows.slice(keyIndex)
      return {
        sessionID: sid,
        splitIndex: keyIndex,
        virtual: sameRowList(prev.virtual, nextVirtual) ? prev.virtual : nextVirtual,
        direct: sameRowList(prev.direct, nextDirect) ? prev.direct : nextDirect,
      }
    }

    // Same session lost its splitKey (deletion, revert, or re-segmentation):
    // keep only rows already in `prev.virtual` inside the virtual prefix so
    // protected, renamed, or newly inserted rows never bypass reconcile().
    const prevVirtualKeys = new Set(prev.virtual.map((row) => row.key))
    const firstDirectIndex = rows.findIndex((row) => !prevVirtualKeys.has(row.key))
    const recoveredIndex = firstDirectIndex >= 0 ? firstDirectIndex : rows.length
    const nextVirtual = rows.slice(0, recoveredIndex)
    const nextDirect = rows.slice(recoveredIndex)
    return {
      sessionID: sid,
      splitIndex: recoveredIndex,
      virtual: sameRowList(prev.virtual, nextVirtual) ? prev.virtual : nextVirtual,
      direct: sameRowList(prev.direct, nextDirect) ? prev.direct : nextDirect,
    }
  })

  // Latch the cursor whenever a live turn first produces direct rows, and
  // recover from the computed partition (never baseDirectRows) if the anchored
  // row disappears within the same session.
  createEffect(() => {
    const nextSessionID = input.sessionID()
    if (nextSessionID !== trackedSessionID) {
      trackedSessionID = nextSessionID
      setSplitKey(undefined)
      return
    }
    const rows = input.allRows()
    const currentKey = splitKey()
    if (currentKey !== undefined) {
      if (!rows.some((row) => row.key === currentKey)) {
        const recoveredKey = untrack(partition).direct[0]?.key
        setSplitKey(recoveredKey)
      }
      return
    }
    const firstDirect = input.baseDirectRows()[0]?.key
    if (firstDirect !== undefined) {
      setSplitKey(firstDirect)
    }
  })

  const virtualRows = createMemo(() => partition().virtual, [] as TranscriptRow[], { equals: sameRowList })

  const directRows = createMemo(() => partition().direct, [] as TranscriptRow[], { equals: sameRowList })

  const measure = () =>
    input.measureLayout ? input.measureLayout() : readDomMigrationLayout(input.scroller(), input.directRoot?.())

  const reconcile = (): number => {
    if (input.isPaused?.()) return 0
    const rows = input.allRows()
    const current = partition()
    if (current.direct.length === 0) return 0
    const splitIndex = current.splitIndex
    if (splitIndex < 0 || splitIndex >= rows.length) return 0

    const layout = measure()
    const count = evaluateMigratablePrefix({
      allRows: rows,
      directStartIndex: splitIndex,
      status: input.status(),
      historyShift: input.historyShift(),
      pointerDown: input.isPointerDown?.() ?? false,
      getParts: input.getParts,
      layout,
    })
    if (count <= 0) return 0

    const scroller = input.scroller()
    const wasAtBottom = layout ? layout.atBottom : (input.isAtBottom?.() ?? false)
    const anchorKey = layout?.anchorKey
    const anchorTop = layout?.anchorTop

    const nextIndex = splitIndex + count
    const nextKey = nextIndex < rows.length ? rows[nextIndex]?.key : undefined
    setSplitKey(nextKey)

    // Compensate immediately in the same synchronous turn before the next paint
    // so Virtua's unmeasured row estimates never produce a visible scroll jump.
    const handle = input.virtualizer?.()
    if (handle && typeof handle.measure === "function") {
      handle.measure()
    }
    if (scroller && scroller.isConnected && scroller.clientHeight > 0) {
      if (wasAtBottom) {
        scroller.scrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
      } else if (anchorKey && anchorTop !== undefined) {
        const anchorEl = scroller.querySelector<HTMLElement>(`[data-row-key="${escapeAttributeValue(anchorKey)}"]`)
        if (anchorEl) {
          const delta = anchorEl.getBoundingClientRect().top - anchorTop
          if (Math.abs(delta) > 0.5) {
            scroller.scrollTop += delta
          }
        }
      }
      input.onCompensatedScroll?.(scroller)
    }

    return count
  }

  let scheduledFrame: number | undefined
  const scheduleReconcile = () => {
    if (scheduledFrame !== undefined || typeof requestAnimationFrame === "undefined") return
    scheduledFrame = requestAnimationFrame(() => {
      scheduledFrame = undefined
      reconcile()
    })
  }

  createEffect(() => {
    // Re-evaluate when rows, status, or historyShift change.
    input.allRows()
    input.status()
    input.historyShift()
    scheduleReconcile()
  })

  createEffect(() => {
    if (typeof document === "undefined") return
    const onRelease = () => scheduleReconcile()
    document.addEventListener("selectionchange", onRelease)
    document.addEventListener("focusout", onRelease)
    window.addEventListener("pointerup", onRelease)
    onCleanup(() => {
      document.removeEventListener("selectionchange", onRelease)
      document.removeEventListener("focusout", onRelease)
      window.removeEventListener("pointerup", onRelease)
    })
  })

  onCleanup(() => {
    if (scheduledFrame !== undefined && typeof cancelAnimationFrame !== "undefined") {
      cancelAnimationFrame(scheduledFrame)
      scheduledFrame = undefined
    }
  })

  return {
    virtualRows,
    directRows,
    splitKey,
    reconcile,
    reset,
  }
}
