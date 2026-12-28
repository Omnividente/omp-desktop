import type { SessionSummary, SessionTranscript, TranscriptEntry, WorkspaceSummary } from "./types"
import { canUseProjectShortcut } from "./projectSessionShortcutStore"
import { bookmarkMatchesSession, type TranscriptBookmark } from "./transcriptBookmarks"

// Separate from the legacy one-per-session reading bookmark, including on rollback.
export const referenceMarksKey = "omp-desktop:transcript-reference-marks-v1"
export const referenceMarkSessionLimit = 8
export const referenceMarkDeviceLimit = 128
const serializedLimit = 1_500_000
type StorageAccess = Pick<Storage, "getItem" | "setItem">
export type ReferenceMark = TranscriptBookmark
export type ReferenceMarkRead =
  { ok: true; marks: ReferenceMark[] } | { ok: false; reason: "invalid" | "storage" }
export type ReferenceMarkWrite =
  | { ok: true; marks: ReferenceMark[] }
  | { ok: false; reason: "invalid" | "storage" | "sessionLimit" | "deviceLimit" }

function sessionKey(mark: ReferenceMark) {
  return JSON.stringify([mark.path, mark.cwd, mark.sessionId, mark.createdAt])
}

export function referenceMarkKey(mark: ReferenceMark): string {
  return JSON.stringify([mark.path, mark.cwd, mark.sessionId, mark.createdAt, mark.entryId])
}

function validMark(value: unknown): value is ReferenceMark {
  if (!value || typeof value !== "object" || Object.keys(value).length !== 5) return false
  const mark = value as Partial<ReferenceMark>
  return (
    typeof mark.path === "string" &&
    mark.path.length > 0 &&
    mark.path.length <= 4096 &&
    typeof mark.cwd === "string" &&
    mark.cwd.length > 0 &&
    mark.cwd.length <= 4096 &&
    typeof mark.sessionId === "string" &&
    /^[A-Za-z0-9_-]{1,128}$/.test(mark.sessionId) &&
    typeof mark.createdAt === "string" &&
    mark.createdAt.length > 0 &&
    mark.createdAt.length <= 128 &&
    typeof mark.entryId === "string" &&
    /^[A-Za-z0-9_-]{1,128}$/.test(mark.entryId)
  )
}

export function makeReferenceMark(session: SessionSummary, entryId: string): ReferenceMark | null {
  const mark = {
    path: session.filePath,
    cwd: session.cwd,
    sessionId: session.id,
    createdAt: session.createdAt,
    entryId,
  }
  return validMark(mark) ? mark : null
}

function read(storage: StorageAccess): ReferenceMarkRead {
  const raw = storage.getItem(referenceMarksKey)
  if (raw === null) return { ok: true, marks: [] }
  if (raw.length > serializedLimit) return { ok: false, reason: "invalid" }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: false, reason: "invalid" }
  }
  if (!Array.isArray(parsed) || parsed.length > referenceMarkDeviceLimit)
    return { ok: false, reason: "invalid" }
  const keys = new Set<string>()
  const counts = new Map<string, number>()
  const marks: ReferenceMark[] = []
  for (const mark of parsed) {
    if (!validMark(mark)) return { ok: false, reason: "invalid" }
    const key = referenceMarkKey(mark)
    if (keys.has(key)) return { ok: false, reason: "invalid" }
    keys.add(key)
    const session = sessionKey(mark)
    const count = (counts.get(session) ?? 0) + 1
    if (count > referenceMarkSessionLimit) return { ok: false, reason: "invalid" }
    counts.set(session, count)
    marks.push(mark)
  }
  return { ok: true, marks }
}

export function readReferenceMarks(storage?: StorageAccess): ReferenceMarkRead {
  try {
    return read(storage ?? window.localStorage)
  } catch {
    return { ok: false, reason: "storage" }
  }
}

// Explicit desired membership, not a toggle of a potentially stale rendered copy.
// Re-read at the mutation boundary; never rewrite on read, evict or touch v1 bookmarks.
export function setReferenceMark(
  mark: ReferenceMark,
  pinned: boolean,
  storage?: StorageAccess,
): ReferenceMarkWrite {
  if (!validMark(mark)) return { ok: false, reason: "invalid" }
  try {
    const target = storage ?? window.localStorage
    const saved = read(target)
    if (!saved.ok) return saved
    const key = referenceMarkKey(mark)
    const exists = saved.marks.some((item) => referenceMarkKey(item) === key)
    if (pinned === exists) return saved
    if (pinned) {
      if (
        saved.marks.filter((item) => sessionKey(item) === sessionKey(mark)).length >=
        referenceMarkSessionLimit
      )
        return { ok: false, reason: "sessionLimit" }
      if (saved.marks.length >= referenceMarkDeviceLimit)
        return { ok: false, reason: "deviceLimit" }
    }
    const next = pinned
      ? [...saved.marks, mark]
      : saved.marks.filter((item) => referenceMarkKey(item) !== key)
    const encoded = JSON.stringify(next)
    if (encoded.length > serializedLimit) return { ok: false, reason: "deviceLimit" }
    target.setItem(referenceMarksKey, encoded)
    return { ok: true, marks: next }
  } catch {
    return { ok: false, reason: "storage" }
  }
}

export interface ReferenceSessionGroup {
  key: string
  marks: ReferenceMark[]
  session: SessionSummary
  workspace: WorkspaceSummary
}

// Reference marks predate the project key. Derive it only from one exact
// catalog row and its one visible workspace, never from a matching title/ID.
// Only requested paths and project keys are indexed; no cache survives a view.
export function resolveReferenceSessions(
  marks: readonly ReferenceMark[],
  sessions: readonly SessionSummary[],
  workspaces: readonly WorkspaceSummary[],
): { rows: ReferenceSessionGroup[]; unavailable: number } {
  const groups = new Map<string, ReferenceMark[]>()
  const wantedPaths = new Set<string>()
  for (const mark of marks.slice().reverse()) {
    const key = sessionKey(mark)
    const group = groups.get(key)
    if (group) group.push(mark)
    else groups.set(key, [mark])
    wantedPaths.add(mark.path)
  }
  if (!wantedPaths.size) return { rows: [], unavailable: 0 }
  const sessionsByPath = new Map<string, SessionSummary | null>()
  for (const session of sessions) {
    if (!wantedPaths.has(session.filePath)) continue
    sessionsByPath.set(session.filePath, sessionsByPath.has(session.filePath) ? null : session)
  }
  const wantedProjects = new Set<string>()
  const wantedCwds = new Set<string>()
  for (const session of sessionsByPath.values()) {
    if (!session) continue
    wantedProjects.add(session.projectKey)
    wantedCwds.add(session.cwd)
  }
  const workspacePathCounts = new Map<string, number>()
  const workspacesByKey = new Map<string, WorkspaceSummary | null>()
  for (const workspace of workspaces) {
    if (wantedCwds.has(workspace.path))
      workspacePathCounts.set(workspace.path, (workspacePathCounts.get(workspace.path) ?? 0) + 1)
    if (!wantedProjects.has(workspace.key)) continue
    workspacesByKey.set(workspace.key, workspacesByKey.has(workspace.key) ? null : workspace)
  }
  const rows: ReferenceSessionGroup[] = []
  let unavailable = 0
  for (const [key, group] of groups) {
    const session = sessionsByPath.get(group[0].path)
    const workspace = session && workspacesByKey.get(session.projectKey)
    if (
      !session ||
      !workspace ||
      workspace.path !== session.cwd ||
      workspacePathCounts.get(workspace.path) !== 1 ||
      ![session.filePath, session.cwd, session.id, session.createdAt, session.projectKey].every(
        (field) => field.trim() && !field.includes("\0"),
      ) ||
      session.projectKey.length > 4096 ||
      workspace.directoryMissing ||
      workspace.favoriteUnavailable ||
      session.source !== "omp" ||
      !session.hasMessages ||
      !canUseProjectShortcut(session) ||
      !bookmarkMatchesSession(group[0], session)
    ) {
      unavailable += group.length
      continue
    }
    rows.push({ key, marks: group, session, workspace })
  }
  return { rows, unavailable }
}

export function referenceEntries(
  transcript: SessionTranscript | null,
  selected: SessionSummary,
): Map<string, TranscriptEntry> {
  const result = new Map<string, TranscriptEntry>()
  if (
    !transcript ||
    transcript.sourceIdentityVerified !== true ||
    transcript.truncated ||
    transcript.malformedRecords !== 0 ||
    transcript.incompleteLastRecord ||
    transcript.session.filePath !== selected.filePath ||
    transcript.session.cwd !== selected.cwd ||
    transcript.session.id !== selected.id ||
    transcript.session.createdAt !== selected.createdAt ||
    transcript.session.projectKey !== selected.projectKey
  )
    return result
  const counts = new Map<string, number>()
  for (const entry of transcript.entries) counts.set(entry.id, (counts.get(entry.id) ?? 0) + 1)
  for (const entry of transcript.entries) {
    if (
      entry.bookmarkable === true &&
      entry.category === "dialogue" &&
      (entry.role === "user" || entry.role === "assistant") &&
      entry.dialogueText &&
      counts.get(entry.id) === 1 &&
      makeReferenceMark(selected, entry.id)
    )
      result.set(entry.id, entry)
  }
  return result
}

export function referenceTarget(
  mark: ReferenceMark,
  session: SessionSummary,
  entries: ReadonlyMap<string, TranscriptEntry>,
): TranscriptEntry | undefined {
  return bookmarkMatchesSession(mark, session) ? entries.get(mark.entryId) : undefined
}
