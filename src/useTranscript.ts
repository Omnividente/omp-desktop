import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { errorMessage, readSessionTranscript } from "./api"
import { t, type Lang } from "./i18n"
import { bookmarkMatchesSession, type TranscriptBookmark } from "./transcriptBookmarks"
import type { SessionSummary, SessionTranscript } from "./types"

type TranscriptMode = "dialogue" | "all"

export interface TranscriptState {
  transcriptSession: SessionSummary | null
  transcript: SessionTranscript | null
  transcriptLoading: boolean
  transcriptError: string | null
  transcriptSearch: string
  transcriptMode: TranscriptMode
  transcriptBookmarkReader: boolean
  transcriptBookmarkEntryId: string | null
  transcriptInitialPosition: "start" | "end"
  visibleEntries: SessionTranscript["entries"]
  loadTranscript: (session: SessionSummary) => Promise<void>
  loadTranscriptBookmark: (session: SessionSummary, bookmark: TranscriptBookmark) => Promise<void>
  refreshTranscript: () => Promise<void>
  loadTranscriptPath: (path: string) => Promise<void>
  closeTranscript: () => void
  prepareCloseCurrentTranscript: () => () => void
  setSearch: (value: string) => void
  setMode: (value: TranscriptMode) => void
}

export function useTranscript(language: Lang): TranscriptState {
  const requestRef = useRef(0)
  const sessionPathRef = useRef<string | null>(null)
  const [bookmarkIntent, setBookmarkIntent] = useState<TranscriptBookmark | undefined>()
  const [transcriptBookmarkEntryId, setBookmarkEntryId] = useState<string | null>(null)
  const [transcriptSession, setTranscriptSession] = useState<SessionSummary | null>(null)
  const [transcript, setTranscript] = useState<SessionTranscript | null>(null)
  const [transcriptLoading, setTranscriptLoading] = useState(false)
  const [transcriptError, setTranscriptError] = useState<string | null>(null)
  const [transcriptSearch, setTranscriptSearch] = useState("")
  const [transcriptMode, setTranscriptMode] = useState<TranscriptMode>("all")
  const [transcriptInitialPosition, setTranscriptInitialPosition] = useState<"start" | "end">(
    "start",
  )

  useEffect(
    () => () => {
      requestRef.current += 1
    },
    [],
  )

  const load = useCallback(
    async (path: string, session?: SessionSummary, bookmark?: TranscriptBookmark, jump = true) => {
      const requestId = ++requestRef.current
      setBookmarkIntent(bookmark)
      setBookmarkEntryId(null)
      if (!session || sessionPathRef.current !== path || (bookmark && jump)) {
        setTranscriptSearch("")
        setTranscriptMode(session ? "all" : "dialogue")
        setTranscriptInitialPosition(session ? "start" : "end")
      }
      sessionPathRef.current = session ? path : null
      setTranscriptSession(session ?? null)
      setTranscript(null)
      setTranscriptError(null)
      setTranscriptLoading(true)
      try {
        if (bookmark && (!session || !bookmarkMatchesSession(bookmark, session))) {
          setTranscriptError(t(language, "transcriptBookmarkChanged"))
          return
        }
        const next = await readSessionTranscript(path)
        if (requestRef.current === requestId) {
          if (bookmark) {
            if (!bookmarkMatchesSession(bookmark, next.session)) {
              setTranscriptError(t(language, "transcriptBookmarkChanged"))
              return
            }
            if (next.truncated || next.incompleteLastRecord || next.malformedRecords) {
              setTranscriptError(t(language, "transcriptBookmarkPartial"))
              return
            }
            const matches = next.entries.filter((entry) => entry.id === bookmark.entryId)
            if (matches.length !== 1 || !matches[0]?.bookmarkable || !matches[0].text) {
              setTranscriptError(t(language, "transcriptBookmarkUnavailable"))
              return
            }
            if (jump) setBookmarkEntryId(bookmark.entryId)
          }
          sessionPathRef.current = path
          setTranscript(next)
          setTranscriptSession(next.session)
        }
      } catch (error) {
        if (requestRef.current === requestId) {
          if (!session) throw error
          setTranscriptError(errorMessage(error, language))
        }
      } finally {
        if (requestRef.current === requestId) {
          setTranscriptLoading(false)
        }
      }
    },
    [language],
  )

  const loadTranscript = useCallback(
    (session: SessionSummary) => load(session.filePath, session),
    [load],
  )

  const loadTranscriptPath = useCallback((path: string) => load(path), [load])

  const loadTranscriptBookmark = useCallback(
    (session: SessionSummary, bookmark: TranscriptBookmark) =>
      load(session.filePath, session, bookmark),
    [load],
  )

  const refreshTranscript = useCallback(async () => {
    if (transcriptSession)
      await load(transcriptSession.filePath, transcriptSession, bookmarkIntent, false)
  }, [bookmarkIntent, load, transcriptSession])

  const closeTranscript = useCallback(() => {
    requestRef.current += 1
    sessionPathRef.current = null
    setBookmarkIntent(undefined)
    setBookmarkEntryId(null)
    setTranscriptSession(null)
    setTranscript(null)
    setTranscriptError(null)
    setTranscriptLoading(false)
    setTranscriptSearch("")
    setTranscriptMode("all")
    setTranscriptInitialPosition("start")
  }, [])

  const prepareCloseCurrentTranscript = useCallback(() => {
    const request = requestRef.current
    return () => {
      if (requestRef.current === request) closeTranscript()
    }
  }, [closeTranscript])

  const visibleEntries = useMemo(
    () =>
      (transcript?.entries ?? []).filter((entry) =>
        Boolean(transcriptMode === "dialogue" ? entry.dialogueText : entry.text),
      ),
    [transcript, transcriptMode],
  )

  return {
    transcriptSession,
    transcript,
    transcriptLoading,
    transcriptError,
    transcriptSearch,
    transcriptMode,
    transcriptInitialPosition,
    transcriptBookmarkReader: Boolean(bookmarkIntent),
    transcriptBookmarkEntryId,
    visibleEntries,
    loadTranscript,
    loadTranscriptPath,
    loadTranscriptBookmark,
    refreshTranscript,
    closeTranscript,
    prepareCloseCurrentTranscript,
    setSearch: setTranscriptSearch,
    setMode: setTranscriptMode,
  }
}
