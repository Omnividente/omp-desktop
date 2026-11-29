import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { errorMessage, readSessionTranscript } from "./api"
import { t, type Lang } from "./i18n"
import type { SessionSummary, SessionTranscript } from "./types"

type TranscriptMode = "dialogue" | "all"

export interface TranscriptState {
  transcriptSession: SessionSummary | null
  transcript: SessionTranscript | null
  transcriptLoading: boolean
  transcriptError: string | null
  transcriptSearch: string
  transcriptMode: TranscriptMode
  transcriptInitialSourceMode: boolean
  transcriptInitialPosition: "start" | "end"
  visibleEntries: SessionTranscript["entries"]
  loadTranscript: (session: SessionSummary) => Promise<void>
  loadDialogueMatch: (session: SessionSummary, query: string) => Promise<void>
  loadTranscriptPath: (path: string) => Promise<void>
  closeTranscript: () => void
  setSearch: (value: string) => void
  setMode: (value: TranscriptMode) => void
}

export function useTranscript(language: Lang): TranscriptState {
  const requestRef = useRef(0)
  const sessionPathRef = useRef<string | null>(null)
  const [transcriptSession, setTranscriptSession] = useState<SessionSummary | null>(null)
  const [transcript, setTranscript] = useState<SessionTranscript | null>(null)
  const [transcriptLoading, setTranscriptLoading] = useState(false)
  const [transcriptError, setTranscriptError] = useState<string | null>(null)
  const [transcriptSearch, setTranscriptSearch] = useState("")
  const [transcriptMode, setTranscriptMode] = useState<TranscriptMode>("all")
  const [transcriptInitialSourceMode, setTranscriptInitialSourceMode] = useState(false)
  const scopedDialogueSession = useRef<SessionSummary | null>(null)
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
    async (path: string, session?: SessionSummary, initialDialogueQuery?: string) => {
      const requestId = ++requestRef.current
      if (initialDialogueQuery !== undefined || sessionPathRef.current !== path) {
        scopedDialogueSession.current =
          initialDialogueQuery !== undefined ? (session ?? null) : null
        setTranscriptInitialSourceMode(initialDialogueQuery !== undefined)
      }
      if (initialDialogueQuery !== undefined || !session || sessionPathRef.current !== path) {
        setTranscriptSearch(initialDialogueQuery ?? "")
        setTranscriptMode(session && initialDialogueQuery === undefined ? "all" : "dialogue")
        setTranscriptInitialPosition(session ? "start" : "end")
      }
      sessionPathRef.current = session ? path : null
      setTranscriptSession(session ?? null)
      setTranscript(null)
      setTranscriptError(null)
      setTranscriptLoading(true)
      try {
        const next = await readSessionTranscript(path)
        if (requestRef.current === requestId) {
          const expected = scopedDialogueSession.current
          if (
            expected &&
            (next.session.id !== expected.id ||
              next.session.projectKey !== expected.projectKey ||
              next.session.cwd !== expected.cwd ||
              next.session.filePath !== expected.filePath)
          ) {
            setTranscriptError(t(language, "projectDialogueChanged"))
            return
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

  const loadDialogueMatch = useCallback(
    (session: SessionSummary, query: string) => load(session.filePath, session, query),
    [load],
  )

  const loadTranscriptPath = useCallback((path: string) => load(path), [load])

  const closeTranscript = useCallback(() => {
    requestRef.current += 1
    sessionPathRef.current = null
    scopedDialogueSession.current = null
    setTranscriptInitialSourceMode(false)
    setTranscriptSession(null)
    setTranscript(null)
    setTranscriptError(null)
    setTranscriptLoading(false)
    setTranscriptSearch("")
    setTranscriptMode("all")
    setTranscriptInitialPosition("start")
  }, [])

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
    transcriptInitialSourceMode,
    visibleEntries,
    loadTranscript,
    loadDialogueMatch,
    loadTranscriptPath,
    closeTranscript,
    setSearch: setTranscriptSearch,
    setMode: setTranscriptMode,
  }
}
