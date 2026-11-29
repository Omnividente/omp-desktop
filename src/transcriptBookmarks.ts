import type { SessionSummary } from "./types"

interface TranscriptBookmark {
  path: string
  sessionId: string
  createdAt: string
  cwd: string
  entryId: string
}

type BookmarkStorage = Pick<Storage, "getItem" | "setItem">

const key = "omp-desktop:transcript-bookmarks-v1"
const limit = 128
const maxSerialized = 1_500_000

function isBookmark(value: unknown): value is TranscriptBookmark {
  if (!value || typeof value !== "object") return false
  const item = value as Partial<TranscriptBookmark>
  return (
    typeof item.path === "string" &&
    item.path.length > 0 &&
    item.path.length <= 4096 &&
    typeof item.cwd === "string" &&
    item.cwd.length > 0 &&
    item.cwd.length <= 4096 &&
    typeof item.sessionId === "string" &&
    /^[A-Za-z0-9_-]{1,128}$/.test(item.sessionId) &&
    typeof item.createdAt === "string" &&
    item.createdAt.length > 0 &&
    item.createdAt.length <= 128 &&
    typeof item.entryId === "string" &&
    /^[A-Za-z0-9_-]{1,128}$/.test(item.entryId)
  )
}

function read(storage: BookmarkStorage): TranscriptBookmark[] {
  const value = storage.getItem(key)
  if (!value || value.length > maxSerialized) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    return []
  }
  if (!Array.isArray(parsed) || parsed.length > limit) return []
  // Project only allowed metadata; never rewrite content or unknown keys.
  return parsed.filter(isBookmark).map(({ path, cwd, sessionId, createdAt, entryId }) => ({
    path,
    cwd,
    sessionId,
    createdAt,
    entryId,
  }))
}

export function readTranscriptBookmarks(storage?: BookmarkStorage): TranscriptBookmark[] {
  try {
    return read(storage ?? window.localStorage)
  } catch {
    return []
  }
}

export function writeTranscriptBookmark(
  session: SessionSummary,
  entryId: string | null,
  storage?: BookmarkStorage,
): TranscriptBookmark[] | null {
  try {
    const target = storage ?? window.localStorage
    const bookmarks = read(target).filter((saved) => saved.path !== session.filePath)
    const bookmark = {
      path: session.filePath,
      cwd: session.cwd,
      sessionId: session.id,
      createdAt: session.createdAt,
      entryId,
    }
    if (entryId !== null) {
      if (!isBookmark(bookmark)) return null
      bookmarks.push(bookmark)
    }
    const next = bookmarks.slice(-limit)
    const encoded = JSON.stringify(next)
    if (encoded.length > maxSerialized) return null
    target.setItem(key, encoded)
    return next
  } catch {
    return null
  }
}

export function bookmarkMatchesSession(
  bookmark: TranscriptBookmark,
  session: SessionSummary,
): boolean {
  return (
    bookmark.path === session.filePath &&
    bookmark.cwd === session.cwd &&
    bookmark.sessionId === session.id &&
    bookmark.createdAt === session.createdAt
  )
}
