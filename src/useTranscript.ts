import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { errorMessage, readSessionTranscript } from "./api"
import { t, type Lang } from "./i18n"
import type { SessionSummary, SessionTranscript } from "./types"
import { canUseProjectShortcut, sameProjectSessionIdentity } from "./projectSessionShortcutStore"

type TranscriptMode = "dialogue" | "all"

export interface TranscriptState {
  transcriptSession: SessionSummary | null
  transcript: SessionTranscript | null
  transcriptRequestedPath: string | null
  transcriptFromShortcut: boolean
  transcriptLoading: boolean
  transcriptError: string | null
  transcriptSearch: string
  transcriptMode: TranscriptMode
  transcriptInitialPosition: "start" | "end"
  visibleEntries: SessionTranscript["entries"]
  loadTranscript: (session: SessionSummary) => Promise<void>
  loadTranscriptPath: (path: string) => Promise<void>
  loadProjectShortcut: (session: SessionSummary) => Promise<void>
  refreshTranscript: () => Promise<void>
  closeTranscript: () => void
  setSearch: (value: string) => void
  setMode: (value: TranscriptMode) => void
}

export function useTranscript(language: Lang): TranscriptState {
  const requestRef = useRef(0)
  const sessionPathRef = useRef<string | null>(null)
  const shortcutRef = useRef<SessionSummary | null>(null)
  const [transcriptFromShortcut, setTranscriptFromShortcut] = useState(false)
  const [transcriptSession, setTranscriptSession] = useState<SessionSummary | null>(null)
  const [transcriptRequestedPath, setTranscriptRequestedPath] = useState<string | null>(null)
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
    async (path: string, session?: SessionSummary, fromShortcut = false) => {
      const requestId = ++requestRef.current
      const shortcut = fromShortcut ? (session ?? null) : null
      if (
        !session ||
        sessionPathRef.current !== path ||
        Boolean(shortcutRef.current) !== Boolean(shortcut)
      ) {
        setTranscriptSearch("")
        setTranscriptMode(session ? "all" : "dialogue")
        setTranscriptInitialPosition(session ? "start" : "end")
      }
      sessionPathRef.current = session ? path : null
      shortcutRef.current = shortcut
      setTranscriptFromShortcut(shortcut !== null)
      setTranscriptSession(session ?? null)
      setTranscriptRequestedPath(path)
      setTranscript(null)
      setTranscriptError(null)
      setTranscriptLoading(true)
      try {
        if (shortcut && !canUseProjectShortcut(shortcut)) {
          setTranscriptError(t(language, "projectSessionShortcutReadFailed"))
          return
        }
        const next = await readSessionTranscript(path)
        if (requestRef.current === requestId) {
          if (
            shortcut &&
            (next.sourceIdentityVerified !== true ||
              next.truncated ||
              next.malformedRecords !== 0 ||
              next.incompleteLastRecord ||
              !sameProjectSessionIdentity(next.session, shortcut))
          ) {
            setTranscriptError(t(language, "projectSessionShortcutReadFailed"))
            return
          }
          sessionPathRef.current = path
          setTranscript(next)
          setTranscriptSession(next.session)
        }
      } catch (error) {
        if (requestRef.current === requestId) {
          if (!session) throw error
          setTranscriptError(
            shortcut
              ? t(language, "projectSessionShortcutReadFailed")
              : errorMessage(error, language),
          )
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

  const loadProjectShortcut = useCallback(
    (session: SessionSummary) => load(session.filePath, session, true),
    [load],
  )

  const refreshTranscript = useCallback(async () => {
    const expected = shortcutRef.current
    if (expected) await load(expected.filePath, expected, true)
    else if (transcriptSession) await load(transcriptSession.filePath, transcriptSession)
  }, [load, transcriptSession])

  const closeTranscript = useCallback(() => {
    requestRef.current += 1
    sessionPathRef.current = null
    shortcutRef.current = null
    setTranscriptFromShortcut(false)
    setTranscriptSession(null)
    setTranscriptRequestedPath(null)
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
    transcriptRequestedPath,
    transcriptFromShortcut,
    transcriptLoading,
    transcriptError,
    transcriptSearch,
    transcriptMode,
    transcriptInitialPosition,
    visibleEntries,
    loadTranscript,
    loadTranscriptPath,
    loadProjectShortcut,
    refreshTranscript,
    closeTranscript,
    setSearch: setTranscriptSearch,
    setMode: setTranscriptMode,
  }
}
