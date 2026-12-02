import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { errorMessage, readScopedSessionTranscript, readSessionTranscript } from "./api"
import { t, type Lang } from "./i18n"
import type { SessionSummary, SessionTranscript } from "./types"

export type TranscriptMode = "dialogue" | "all" | "savedBranch"

export interface TranscriptState {
  transcriptSession: SessionSummary | null
  transcript: SessionTranscript | null
  transcriptLoading: boolean
  transcriptError: string | null
  transcriptSearch: string
  transcriptMode: TranscriptMode
  transcriptInitialPosition: "start" | "end"
  visibleEntries: SessionTranscript["entries"]
  loadTranscript: (session: SessionSummary) => Promise<void>
  loadTranscriptPath: (path: string) => Promise<void>
  refreshTranscript: () => void
  closeTranscript: () => void
  setSearch: (value: string) => void
  setMode: (value: TranscriptMode) => void
}

function sourceForBranch(snapshot: SessionTranscript): SessionSummary | null {
  return !snapshot.truncated && snapshot.entries.length && snapshot.session.createdAt
    ? snapshot.session
    : null
}

export function useTranscript(language: Lang): TranscriptState {
  const requestRef = useRef(0)
  const sessionPathRef = useRef<string | null>(null)
  const branchSourceRef = useRef<SessionSummary | null>(null)
  const [transcriptSession, setTranscriptSession] = useState<SessionSummary | null>(null)
  const [transcript, setTranscript] = useState<SessionTranscript | null>(null)
  const [transcriptLoading, setTranscriptLoading] = useState(false)
  const [transcriptError, setTranscriptError] = useState<string | null>(null)
  const [transcriptSearch, setTranscriptSearch] = useState("")
  const [transcriptMode, setTranscriptMode] = useState<TranscriptMode>("all")
  const transcriptModeRef = useRef(transcriptMode)
  const changeMode = useCallback((mode: TranscriptMode) => {
    transcriptModeRef.current = mode
    setTranscriptMode(mode)
  }, [])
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
    async (path: string, session?: SessionSummary) => {
      const requestId = ++requestRef.current
      if (
        !session ||
        sessionPathRef.current !== path ||
        transcriptModeRef.current === "savedBranch"
      ) {
        setTranscriptSearch("")
        changeMode(session ? "all" : "dialogue")
        setTranscriptInitialPosition(session ? "start" : "end")
      }
      sessionPathRef.current = session ? path : null
      branchSourceRef.current = null
      setTranscriptSession(session ?? null)
      setTranscript(null)
      setTranscriptError(null)
      setTranscriptLoading(true)
      try {
        const next = await readSessionTranscript(path)
        if (requestRef.current === requestId) {
          branchSourceRef.current = sourceForBranch(next)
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
    [changeMode, language],
  )

  const loadTranscript = useCallback(
    (session: SessionSummary) => load(session.filePath, session),
    [load],
  )

  const loadTranscriptPath = useCallback((path: string) => load(path), [load])

  const closeTranscript = useCallback(() => {
    requestRef.current += 1
    sessionPathRef.current = null
    branchSourceRef.current = null
    setTranscriptSession(null)
    setTranscript(null)
    setTranscriptError(null)
    setTranscriptLoading(false)
    setTranscriptSearch("")
    changeMode("all")
    setTranscriptInitialPosition("start")
  }, [changeMode])

  // Returning to ordinary history is also guarded: a failed branch read must not
  // re-enable a runtime action against a different file now occupying this path.
  const loadScoped = useCallback(
    async (session: SessionSummary, mode: TranscriptMode) => {
      const requestId = ++requestRef.current
      setTranscript(null)
      setTranscriptError(null)
      setTranscriptLoading(true)
      try {
        const next = await readScopedSessionTranscript(
          session,
          mode === "savedBranch" ? "savedBranch" : "ordinary",
        )
        if (requestRef.current !== requestId) return
        if (
          next &&
          (next.session.filePath !== session.filePath ||
            next.session.id !== session.id ||
            next.session.cwd !== session.cwd ||
            next.session.createdAt !== session.createdAt)
        ) {
          setTranscriptError(t(language, "transcriptSavedBranchChanged"))
          return
        }
        if (mode !== "savedBranch" && next) {
          branchSourceRef.current = sourceForBranch(next)
          setTranscriptSession(next.session)
          changeMode(mode)
        }
        setTranscript(next)
      } catch (error) {
        if (requestRef.current === requestId) setTranscriptError(errorMessage(error, language))
      } finally {
        if (requestRef.current === requestId) setTranscriptLoading(false)
      }
    },
    [changeMode, language],
  )

  const setMode = useCallback(
    (mode: TranscriptMode) => {
      const previous = transcriptModeRef.current
      const expected = branchSourceRef.current
      if (mode === previous && mode !== "savedBranch") return
      if (mode === "savedBranch" || previous === "savedBranch") {
        if (!expected) return
        setTranscriptSearch("")
        if (mode === "savedBranch") changeMode(mode)
        void loadScoped(expected, mode)
      } else {
        changeMode(mode)
      }
    },
    [changeMode, loadScoped],
  )

  const refreshTranscript = useCallback(() => {
    if (transcriptModeRef.current === "savedBranch") {
      const expected = branchSourceRef.current
      if (expected) void loadScoped(expected, "savedBranch")
    } else if (transcriptSession) {
      void load(transcriptSession.filePath, transcriptSession)
    }
  }, [load, loadScoped, transcriptSession])

  const visibleEntries = useMemo(
    () =>
      (transcript?.entries ?? []).filter((entry) =>
        Boolean(transcriptMode === "all" ? entry.text : entry.dialogueText),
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
    visibleEntries,
    loadTranscript,
    loadTranscriptPath,
    refreshTranscript,
    closeTranscript,
    setSearch: setTranscriptSearch,
    setMode,
  }
}
