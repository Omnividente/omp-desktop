import { parseSavedWorkTabSnapshot } from "./savedWorkTabs"
import type { SavedWorkTab } from "./types"

// The original saved-work-tabs-v2 record is deliberately not read or migrated here.
export const NAMED_WORK_SETS_KEY = "omp-desktop:saved-work-sets-v1"
export const NAMED_WORK_SETS_LIMIT = 8
export const WORK_SET_NAME_LIMIT = 48
const maxRecordLength = 1_030_000

type WorkSetStorage = Pick<Storage, "getItem" | "setItem">

export interface NamedWorkSet {
  id: number
  name: string
  tabs: SavedWorkTab[]
}

interface WorkSetsRecord {
  version: 1
  generation: number
  sets: NamedWorkSet[]
}

export type NamedWorkSetsState =
  | { status: "ready"; revision: string | null; generation: number; sets: NamedWorkSet[] }
  | { status: "invalid" | "unavailable"; sets: [] }

export type WorkSetNameIssue = "invalid" | "duplicate"
export type WorkSetWriteStatus =
  "saved" | "stale" | "invalid" | "unavailable" | "duplicate" | "limit"
export type WorkSetWrite =
  { status: "saved"; id: number } | { status: Exclude<WorkSetWriteStatus, "saved"> }
export type WorkSetMutation =
  | { kind: "create"; name: string; tabs: readonly SavedWorkTab[] }
  | { kind: "replace"; id: number; tabs: readonly SavedWorkTab[] }
  | { kind: "rename"; id: number; name: string }
  | { kind: "delete"; id: number }
  | { kind: "remove"; id: number; tab: SavedWorkTab }

export function workSetNameKey(name: string): string {
  return name
    .replace(/\p{Cf}/gu, "")
    .normalize("NFC")
    .trim()
    .replace(/\s+/gu, " ")
    .toLowerCase()
}

export function workSetNameIssue(name: string, names: readonly string[]): WorkSetNameIssue | null {
  const text = name.trim()
  if (
    !text ||
    text.length > WORK_SET_NAME_LIMIT * 2 ||
    [...text].length > WORK_SET_NAME_LIMIT ||
    /[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(text) ||
    !/[^\p{White_Space}\p{Cf}\p{Mn}]/u.test(text)
  )
    return "invalid"
  return names.some((other) => workSetNameKey(other) === workSetNameKey(text)) ? "duplicate" : null
}

function parseRecord(raw: string): WorkSetsRecord | null {
  if (raw.length > maxRecordLength) return null
  try {
    const value = JSON.parse(raw) as Partial<WorkSetsRecord> | null
    if (
      !value ||
      value.version !== 1 ||
      typeof value.generation !== "number" ||
      !Number.isSafeInteger(value.generation) ||
      value.generation < 1 ||
      !Array.isArray(value.sets) ||
      value.sets.length > NAMED_WORK_SETS_LIMIT
    )
      return null
    const sets: NamedWorkSet[] = []
    const ids = new Set<number>()
    const names: string[] = []
    for (const set of value.sets) {
      if (
        !set ||
        typeof set.id !== "number" ||
        !Number.isSafeInteger(set.id) ||
        set.id <= 0 ||
        set.id > value.generation ||
        ids.has(set.id) ||
        typeof set.name !== "string" ||
        set.name !== set.name.trim() ||
        workSetNameIssue(set.name, names)
      )
        return null
      // Removing the final entry keeps the explicitly named (empty) set.
      const tabs =
        Array.isArray(set.tabs) && set.tabs.length === 0 ? [] : parseSavedWorkTabSnapshot(set.tabs)
      if (!tabs) return null
      ids.add(set.id)
      names.push(set.name)
      sets.push({ id: set.id, name: set.name, tabs })
    }
    const record = { version: 1 as const, generation: value.generation, sets }
    // New storage has one canonical writer. Reject unknown fields, duplicate JSON
    // keys and unrecognized encodings rather than silently dropping them.
    return JSON.stringify(record) === raw ? record : null
  } catch {
    return null
  }
}

export function readNamedWorkSets(storage?: WorkSetStorage | null): NamedWorkSetsState {
  try {
    const profile = storage === undefined ? window.localStorage : storage
    if (!profile) return { status: "unavailable", sets: [] }
    const revision = profile.getItem(NAMED_WORK_SETS_KEY)
    if (revision === null) return { status: "ready", revision, generation: 0, sets: [] }
    const record = parseRecord(revision)
    return record
      ? { status: "ready", revision, generation: record.generation, sets: record.sets }
      : { status: "invalid", sets: [] }
  } catch {
    return { status: "unavailable", sets: [] }
  }
}

function sameTab(a: SavedWorkTab, b: SavedWorkTab): boolean {
  return (
    a.id === b.id &&
    a.filePath === b.filePath &&
    a.cwd === b.cwd &&
    a.createdAt === b.createdAt &&
    a.fileStamp === b.fileStamp
  )
}

/** A synchronous single-writer update for the main WebView. Compare exact bytes
 * captured before the user's gesture/async native verification; never merge a
 * stale edit into newer storage or touch the legacy list. */
export function mutateNamedWorkSets(
  expected: string | null,
  mutation: WorkSetMutation,
  storage?: WorkSetStorage | null,
): WorkSetWrite {
  try {
    const profile = storage === undefined ? window.localStorage : storage
    if (!profile) return { status: "unavailable" }
    const current = readNamedWorkSets(profile)
    if (current.status !== "ready") return { status: current.status }
    if (current.revision !== expected) return { status: "stale" }
    const generation = current.generation + 1
    if (!Number.isSafeInteger(generation)) return { status: "invalid" }
    let sets = current.sets
    const id = mutation.kind === "create" ? generation : mutation.id
    if (mutation.kind === "create") {
      if (sets.length >= NAMED_WORK_SETS_LIMIT) return { status: "limit" }
      const issue = workSetNameIssue(
        mutation.name,
        sets.map((set) => set.name),
      )
      if (issue) return { status: issue }
      const tabs = parseSavedWorkTabSnapshot(mutation.tabs)
      if (!tabs) return { status: "invalid" }
      sets = [...sets, { id, name: mutation.name.trim(), tabs }]
    } else {
      const target = sets.find((set) => set.id === id)
      if (!target) return { status: "stale" }
      if (mutation.kind === "delete") sets = sets.filter((set) => set.id !== id)
      else {
        let next: NamedWorkSet
        if (mutation.kind === "rename") {
          const issue = workSetNameIssue(
            mutation.name,
            sets.filter((set) => set.id !== id).map((set) => set.name),
          )
          if (issue) return { status: issue }
          next = { ...target, name: mutation.name.trim() }
        } else if (mutation.kind === "replace") {
          const tabs = parseSavedWorkTabSnapshot(mutation.tabs)
          if (!tabs) return { status: "invalid" }
          next = { ...target, tabs }
        } else {
          const tabs = target.tabs.filter((tab) => !sameTab(tab, mutation.tab))
          if (tabs.length === target.tabs.length) return { status: "stale" }
          next = { ...target, tabs }
        }
        sets = sets.map((set) => (set.id === id ? next : set))
      }
    }
    const raw = JSON.stringify({ version: 1, generation, sets })
    if (!parseRecord(raw)) return { status: "invalid" }
    if (profile.getItem(NAMED_WORK_SETS_KEY) !== expected) return { status: "stale" }
    profile.setItem(NAMED_WORK_SETS_KEY, raw)
    return profile.getItem(NAMED_WORK_SETS_KEY) === raw
      ? { status: "saved", id }
      : { status: "unavailable" }
  } catch {
    return { status: "unavailable" }
  }
}
