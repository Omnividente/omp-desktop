import { readRecordedFileChanges, type RecordedFileChanges } from "./api"
import type { SessionSummary } from "./types"

export const PROJECT_FILE_JOURNAL_SESSIONS = 8
const MAX_MATCHES = 24
const MAX_QUERY_CHARS = 240

type Match = {
  revision: string
  session: SessionSummary
  file: RecordedFileChanges["files"][number]
  relativePath: string
}

export type ProjectFileJournalResult = {
  matches: Match[]
  checked: number
  limited: boolean
  unavailable: number
  partial: number
  omittedMatches: number
}

function separators(value: string, windows: boolean): string {
  return windows ? value.replaceAll("\\", "/") : value
}

function relativeParts(value: string, windows: boolean): string[] | null {
  if (
    !value ||
    /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(value) ||
    (windows && value.includes(":"))
  ) {
    return null
  }
  const parts = value.split("/")
  return parts.some((part) => !part || part === "." || part === "..") ? null : parts
}

export function projectFileJournalQuery(value: string, platform: string): string | null {
  if (!value.trim() || value.length > MAX_QUERY_CHARS) return null
  const windows = platform === "windows"
  const query = separators(value, windows)
  return relativeParts(query.startsWith("./") ? query.slice(2) : query, windows) ? query : null
}

function relativeFile(path: string, cwd: string, windows: boolean): string | null {
  const base = separators(cwd, windows)
  const absolute = (value: string) =>
    windows ? /^[a-zA-Z]:\/|^\/\/[^/]+\/[^/]+(?:\/|$)/.test(value) : value.startsWith("/")
  const file = separators(path, windows)
  if (!absolute(base) || !absolute(file)) return null
  const prefix = base.endsWith("/") ? base : base + "/"
  if (!file.startsWith(prefix)) return null
  const relative = file.slice(prefix.length)
  return relativeParts(relative, windows) ? relative : null
}

function hasNativeHistoryName(session: SessionSummary, windows: boolean): boolean {
  const name = separators(session.filePath, windows).split("/").at(-1)
  return (
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(session.id) &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(session.createdAt) &&
    name === session.createdAt.replaceAll(/[:.]/g, "-") + "_" + session.id + ".jsonl"
  )
}

export function selectProjectFileJournals(
  sessions: readonly SessionSummary[],
  projectKey: string,
  workspacePath: string,
  platform: string,
) {
  const counts = new Map<string, number>()
  for (const { filePath } of sessions) counts.set(filePath, (counts.get(filePath) ?? 0) + 1)
  const candidates: SessionSummary[] = []
  for (const session of sessions) {
    if (
      session.projectKey !== projectKey ||
      session.cwd !== workspacePath ||
      session.source !== "omp" ||
      !hasNativeHistoryName(session, platform === "windows") ||
      counts.get(session.filePath) !== 1
    ) {
      continue
    }
    // Bootstrap supplies newest-first order. Do not locate or enumerate additional histories.
    candidates.push(session)
  }
  return candidates
}

export function projectFileJournalBatch(candidates: readonly SessionSummary[], offset = 0) {
  return {
    candidates: candidates.slice(offset, offset + PROJECT_FILE_JOURNAL_SESSIONS),
    limited: offset + PROJECT_FILE_JOURNAL_SESSIONS < candidates.length,
  }
}

let reading = false

export async function searchProjectFileJournals(
  selected: ReturnType<typeof projectFileJournalBatch>,
  query: string,
  platform: string,
  isCurrent: () => boolean,
  read: typeof readRecordedFileChanges = readRecordedFileChanges,
): Promise<ProjectFileJournalResult | "busy" | null> {
  if (!isCurrent() || projectFileJournalQuery(query, platform) !== query) return null
  if (reading) return "busy"
  reading = true
  const windows = platform === "windows"
  const exactRelative = query.includes("/")
  const expected = query.startsWith("./") ? query.slice(2) : query
  const result: ProjectFileJournalResult = {
    matches: [],
    checked: 0,
    limited: selected.limited || selected.candidates.length > PROJECT_FILE_JOURNAL_SESSIONS,
    unavailable: 0,
    partial: 0,
    omittedMatches: 0,
  }
  try {
    for (const session of selected.candidates.slice(0, PROJECT_FILE_JOURNAL_SESSIONS)) {
      if (!isCurrent()) return null
      let info: RecordedFileChanges | null
      try {
        info = await read(session)
      } catch {
        info = null
      }
      if (!isCurrent()) return null
      result.checked += 1
      if (info === null) {
        result.unavailable += 1
        continue
      }
      if (info.omittedPaths > 0 || info.skippedRecords > 0) result.partial += 1
      for (const file of info.files) {
        const relativePath = relativeFile(file.path, session.cwd, windows)
        if (relativePath === null) continue
        const value = exactRelative ? relativePath : relativePath.split("/").at(-1)
        if (expected !== value) continue
        if (result.matches.length === MAX_MATCHES) result.omittedMatches += 1
        else result.matches.push({ session, file, relativePath, revision: info.revision })
      }
    }
    return result
  } finally {
    reading = false
  }
}
