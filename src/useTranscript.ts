import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { errorMessage, readSessionTranscript } from "./api"
import { t, type Lang } from "./i18n"
import type { ProjectDialogueAnchor, SessionSummary, SessionTranscript } from "./types"

type TranscriptMode = "dialogue" | "all"

interface ProjectDialogueTarget {
  index: number
  query: string
}

export interface TranscriptState {
  transcriptSession: SessionSummary | null
  transcript: SessionTranscript | null
  transcriptLoading: boolean
  transcriptError: string | null
  transcriptSearch: string
  transcriptMode: TranscriptMode
  transcriptInitialSourceMode: boolean
  transcriptSearchWorkspacePath: string | null
  transcriptDialogueTarget: ProjectDialogueTarget | null
  transcriptInitialPosition: "start" | "end"
  visibleEntries: SessionTranscript["entries"]
  loadTranscript: (session: SessionSummary) => Promise<void>
  loadDialogueMatch: (
    session: SessionSummary,
    query: string,
    anchor: ProjectDialogueAnchor,
    workspacePath?: string,
  ) => Promise<void>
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
  const [transcriptDialogueTarget, setTranscriptDialogueTarget] =
    useState<ProjectDialogueTarget | null>(null)
  const [transcriptMode, setTranscriptMode] = useState<TranscriptMode>("all")
  const [transcriptInitialSourceMode, setTranscriptInitialSourceMode] = useState(false)
  const scopedDialogueSession = useRef<SessionSummary | null>(null)
  const scopedWorkspacePath = useRef<string | null>(null)
  const [transcriptSearchWorkspacePath, setTranscriptSearchWorkspacePath] = useState<string | null>(
    null,
  )
  const scopedDialogueMatch = useRef<{ query: string; anchor: ProjectDialogueAnchor } | null>(null)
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
    async (
      path: string,
      session?: SessionSummary,
      dialogueMatch?: { query: string; anchor: ProjectDialogueAnchor; workspacePath?: string },
    ) => {
      const initialDialogueQuery = dialogueMatch?.query
      setTranscriptDialogueTarget(null)
      const requestId = ++requestRef.current
      if (initialDialogueQuery !== undefined || !session || sessionPathRef.current !== path) {
        scopedDialogueMatch.current = dialogueMatch ?? null
        scopedDialogueSession.current =
          initialDialogueQuery !== undefined ? (session ?? null) : null
        scopedWorkspacePath.current = dialogueMatch?.workspacePath ?? null
        setTranscriptSearchWorkspacePath(scopedWorkspacePath.current)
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
      const target = scopedDialogueMatch.current
      const expectedSession = scopedDialogueSession.current
      try {
        const workspacePath = scopedWorkspacePath.current
        const next =
          workspacePath && expectedSession
            ? await readSessionTranscript(path, target?.anchor, {
                workspacePath,
                sessionId: expectedSession.id,
                cwd: expectedSession.cwd,
                createdAt: expectedSession.createdAt,
              })
            : target
              ? await readSessionTranscript(path, target.anchor)
              : await readSessionTranscript(path)
        if (requestRef.current === requestId) {
          const expected = scopedDialogueSession.current
          if (
            expected &&
            (next.session.id !== expected.id ||
              next.session.projectKey !== expected.projectKey ||
              next.session.cwd !== expected.cwd ||
              next.session.createdAt !== expected.createdAt ||
              next.session.filePath !== expected.filePath)
          ) {
            setTranscriptError(t(language, "projectDialogueChanged"))
            return
          }
          if (target && scopedDialogueMatch.current === target) {
            const index = next.matchedEntryIndex
            if (
              index === undefined ||
              !Number.isSafeInteger(index) ||
              !next.entries[index]?.dialogueText
            ) {
              setTranscriptError(t(language, "projectDialogueMatchMissing"))
              return
            }
            setTranscriptDialogueTarget({ index, query: target.query })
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
    (
      session: SessionSummary,
      query: string,
      anchor: ProjectDialogueAnchor,
      workspacePath?: string,
    ) => load(session.filePath, session, { query, anchor, workspacePath }),
    [load],
  )

  const loadTranscriptPath = useCallback((path: string) => load(path), [load])

  const closeTranscript = useCallback(() => {
    requestRef.current += 1
    sessionPathRef.current = null
    scopedDialogueSession.current = null
    scopedWorkspacePath.current = null
    setTranscriptSearchWorkspacePath(null)
    scopedDialogueMatch.current = null
    setTranscriptDialogueTarget(null)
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

  const setSearch = useCallback((value: string) => {
    scopedDialogueMatch.current = null
    setTranscriptDialogueTarget(null)
    setTranscriptSearch(value)
  }, [])
  const setMode = useCallback((value: TranscriptMode) => {
    scopedDialogueMatch.current = null
    setTranscriptDialogueTarget(null)
    setTranscriptMode(value)
  }, [])

  return {
    transcriptSession,
    transcript,
    transcriptLoading,
    transcriptError,
    transcriptSearch,
    transcriptMode,
    transcriptInitialPosition,
    transcriptInitialSourceMode,
    transcriptSearchWorkspacePath,
    transcriptDialogueTarget,
    visibleEntries,
    loadTranscript,
    loadDialogueMatch,
    loadTranscriptPath,
    closeTranscript,
    setSearch,
    setMode,
  }
}
