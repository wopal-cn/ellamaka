import { WORKBENCH_SESSION_LINK_PARAM } from "@/utils/workbench-session-link"

/**
 * Pure route policy for the App's neutral entries.
 *
 * Onboarding and Workbench are the only stages the App mounts. Every other GUI
 * path — the unified root entry, the Desktop neutral entry and the retired
 * directory routes — is an entry: it never mounts a stage, never activates a
 * directory Runtime and never creates a Session. After the Startup Gate reads
 * Setup facts it replaces history with the stage that owns the product.
 */

export const ROOT_ENTRY_PATH = "/"
export const ONBOARDING_ENTRY_PATH = "/onboarding"
export const WORKBENCH_ENTRY_PATH = "/workbench"

export type EntryPathKind = "onboarding" | "workbench" | "entry"

export type SetupFacts = { locked: boolean; completed: boolean }

/** Only the two product stages mount; everything else is a neutral entry. */
export function classifyEntryPath(pathname: string): EntryPathKind {
  const segments = pathname.split("/").filter(Boolean)
  if (segments.length !== 1) return "entry"
  const path = `/${segments[0].toLowerCase()}`
  if (path === ONBOARDING_ENTRY_PATH) return "onboarding"
  if (path === WORKBENCH_ENTRY_PATH) return "workbench"
  return "entry"
}

/** Incomplete Setup keeps initialization first; a completed Setup lands on Workbench. */
export function entryTarget(facts: SetupFacts): string {
  return facts.locked && facts.completed ? WORKBENCH_ENTRY_PATH : ONBOARDING_ENTRY_PATH
}

export function isRootEntryPath(pathname: string) {
  return pathname === ROOT_ENTRY_PATH
}

/**
 * The root entry forwards only the documented Workbench session deep link, and
 * forwards it unchanged so Workbench's own parser stays the single validator.
 * Credentials and arbitrary query parameters never cross an entry redirect.
 */
export function rootEntrySearch(search: string): string {
  const values = new URLSearchParams(search).getAll(WORKBENCH_SESSION_LINK_PARAM)
  if (values.length === 0) return ""
  const next = new URLSearchParams()
  for (const value of values) next.append(WORKBENCH_SESSION_LINK_PARAM, value)
  return `?${next}`
}
