import { closedSavedTab } from "./closedSavedTab"
import type { SavedWorkTab, TerminalTab, WorkTabStampRequest } from "./types"

export const SAVED_WORK_TABS_LIMIT = 16

const storageKey = "omp-desktop:saved-work-tabs-v2"
const maxFieldLength = 8_192
const maxSnapshotLength = 128_000

type SnapshotStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">

export type SavedWorkTabsState =
  { status: "ready"; tabs: SavedWorkTab[] } | { status: "invalid" | "unavailable"; tabs: [] }

function getStorage(): SnapshotStorage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage
  } catch {
    return null
  }
}

function isSafeString(value: unknown): value is string {
  return typeof value === "string" && value.length <= maxFieldLength && Boolean(value.trim())
}

function parseTabs(raw: unknown): SavedWorkTab[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > SAVED_WORK_TABS_LIMIT) return null
  const seen = new Set<string>()
  const tabs: SavedWorkTab[] = []
  for (const item of raw) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return null
    const { id, filePath, cwd, createdAt, fileStamp } = item as Partial<SavedWorkTab>
    if (
      !isSafeString(id) ||
      !isSafeString(filePath) ||
      !isSafeString(cwd) ||
      !isSafeString(createdAt) ||
      typeof fileStamp !== "string" ||
      !/^(?:unix|windows):[0-9]{1,39}:[0-9]{1,39}:[0-9]{1,39}$/.test(fileStamp) ||
      seen.has(filePath)
    ) {
      return null
    }
    seen.add(filePath)
    tabs.push({ id, filePath, cwd, createdAt, fileStamp })
  }
  return tabs
}

/** The existing per-list identity and serialized-size contract, without storage I/O. */
export function parseSavedWorkTabSnapshot(raw: unknown): SavedWorkTab[] | null {
  const tabs = parseTabs(raw)
  return tabs && JSON.stringify(tabs).length <= maxSnapshotLength ? tabs : null
}

export function collectSavedWorkTabs(tabs: readonly TerminalTab[]): WorkTabStampRequest[] {
  const seen = new Set<string>()
  return tabs.flatMap((tab) => {
    if (tab.status !== "running" || tab.switching) return []
    const identity = closedSavedTab(tab)
    if (!identity || seen.has(identity.filePath)) return []
    seen.add(identity.filePath)
    return [{ ...identity, terminalId: tab.id }]
  })
}

export function savedWorkTabAction(
  target: SavedWorkTab,
  tabs: readonly TerminalTab[],
): { kind: "resume" } | { kind: "blocked" } | { kind: "focus"; terminalId: string } {
  const running = tabs.filter(
    (tab) => tab.status === "running" && tab.sessionPath === target.filePath,
  )
  if (running.length === 0) return { kind: "resume" }
  const [tab] = running
  if (running.length !== 1 || tab.switching) return { kind: "blocked" }
  const identity = closedSavedTab(tab)
  if (
    !identity ||
    identity.id !== target.id ||
    identity.cwd !== target.cwd ||
    identity.createdAt !== target.createdAt
  )
    return { kind: "blocked" }
  return { kind: "focus", terminalId: tab.id }
}

/** Native returns ordered stamps for the entire request or rejects it. */
export function bindWorkTabStamps(
  requests: readonly WorkTabStampRequest[],
  stamps: unknown,
): SavedWorkTab[] | null {
  if (!Array.isArray(stamps) || stamps.length !== requests.length) return null
  return parseTabs(requests.map((request, index) => ({ ...request, fileStamp: stamps[index] })))
}

export function readSavedWorkTabs(
  storage: SnapshotStorage | null = getStorage(),
): SavedWorkTabsState {
  if (!storage) return { status: "unavailable", tabs: [] }
  let raw: string | null
  try {
    raw = storage.getItem(storageKey)
  } catch {
    return { status: "unavailable", tabs: [] }
  }
  if (raw === null) return { status: "ready", tabs: [] }
  if (raw.length <= maxSnapshotLength) {
    try {
      const tabs = parseTabs(JSON.parse(raw))
      if (tabs) return { status: "ready", tabs }
    } catch {
      // A damaged record is never automatically removed or replaced.
    }
  }
  return { status: "invalid", tabs: [] }
}

/** Exact stored bytes for an explicit replacement chooser; undefined means unreadable. */
export function readSavedWorkTabsRevision(
  storage: SnapshotStorage | null = getStorage(),
): string | null | undefined {
  if (!storage) return undefined
  try {
    const raw = storage.getItem(storageKey)
    if (raw === null) return null
    if (raw.length <= maxSnapshotLength && parseTabs(JSON.parse(raw))) return raw
  } catch {
    // Do not turn unreadable storage into permission to replace it.
  }
  return undefined
}

export function saveWorkTabs(
  tabs: readonly SavedWorkTab[],
  storage: SnapshotStorage | null = getStorage(),
  expectedRevision?: string | null,
): "saved" | "invalid" | "unavailable" | "stale" {
  if (!storage) return "unavailable"
  const previous = readSavedWorkTabs(storage)
  if (previous.status !== "ready") return previous.status
  const snapshot = parseTabs(tabs)
  if (!snapshot) return "invalid"
  const raw = JSON.stringify(snapshot)
  if (raw.length > maxSnapshotLength) return "invalid"
  try {
    if (expectedRevision !== undefined && storage.getItem(storageKey) !== expectedRevision)
      return "stale"
    storage.setItem(storageKey, raw)
    return storage.getItem(storageKey) === raw ? "saved" : "unavailable"
  } catch {
    return "unavailable"
  }
}

export function removeSavedWorkTab(
  target: SavedWorkTab,
  storage: SnapshotStorage | null = getStorage(),
): "removed" | "stale" | "invalid" | "unavailable" {
  const current = readSavedWorkTabs(storage)
  if (current.status !== "ready") return current.status
  const matches = (tab: SavedWorkTab) =>
    tab.filePath === target.filePath &&
    tab.id === target.id &&
    tab.cwd === target.cwd &&
    tab.createdAt === target.createdAt &&
    tab.fileStamp === target.fileStamp
  const remaining = current.tabs.filter((tab) => !matches(tab))
  if (remaining.length === current.tabs.length) return "stale"
  if (remaining.length === 0) {
    return clearSavedWorkTabs(storage) === "cleared" ? "removed" : "unavailable"
  }
  const result = saveWorkTabs(remaining, storage)
  return result === "saved" ? "removed" : result
}

export function clearSavedWorkTabs(
  storage: SnapshotStorage | null = getStorage(),
): "cleared" | "unavailable" {
  if (!storage) return "unavailable"
  try {
    storage.removeItem(storageKey)
    return storage.getItem(storageKey) === null ? "cleared" : "unavailable"
  } catch {
    return "unavailable"
  }
}
