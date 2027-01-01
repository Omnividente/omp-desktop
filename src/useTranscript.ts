import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  backendErrorCode,
  errorMessage,
  readScopedSessionTranscript,
  readSessionTranscript,
} from "./api"
import { t, type Lang } from "./i18n"
import { matchesOtherProjectHistory } from "./otherProjectHistoryModel"
import { canUseProjectShortcut, sameProjectSessionIdentity } from "./projectSessionShortcutStore"
import type { ProjectDialogueAnchor, SessionSummary, SessionTranscript } from "./types"
import { bookmarkMatchesSession, type TranscriptBookmark } from "./transcriptBookmarks"

export type TranscriptMode = "dialogue" | "all" | "savedBranch"

type ShortcutPurpose = "project" | "nextStep" | "reference"

interface ProjectDialogueTarget {
  index: number
  query: string
}

export interface TranscriptState {
  transcriptSession: SessionSummary | null
  transcript: SessionTranscript | null
  transcriptRequestedPath: string | null
  transcriptLoading: boolean
  transcriptError: string | null
  transcriptMatchMissing: boolean
  transcriptSearch: string
  transcriptMode: TranscriptMode
  transcriptSavedBranchAllowed: boolean
  transcriptBookmarkReader: boolean
  transcriptBookmarkEntryId: string | null
  transcriptFromShortcut: boolean
  transcriptFromReference: boolean
  otherProjectRead: boolean
  refreshTranscript: (session?: SessionSummary) => Promise<void>
  transcriptInitialSourceMode: boolean
  transcriptSearchWorkspacePath: string | null
  transcriptDialogueTarget: ProjectDialogueTarget | null
  transcriptInitialPosition: "start" | "end"
  visibleEntries: SessionTranscript["entries"]
  loadTranscript: (session: SessionSummary, otherProjectRead?: boolean) => Promise<void>
  loadArchiveRead: (
    session: SessionSummary,
    workspacePath: string,
    isCurrent: () => boolean,
  ) => Promise<void>
  loadDialogueMatch: (
    session: SessionSummary,
    query: string,
    anchor: ProjectDialogueAnchor,
    workspacePath?: string,
  ) => Promise<void>
  loadTranscriptBookmark: (session: SessionSummary, bookmark: TranscriptBookmark) => Promise<void>
  loadProjectShortcut: (
    session: SessionSummary,
    restricted?: boolean,
    purpose?: "reference",
  ) => Promise<void>
  loadTranscriptPath: (path: string) => Promise<void>
  closeTranscript: () => void
  prepareCloseCurrentTranscript: () => () => void
  setSearch: (value: string) => void
  setMode: (value: TranscriptMode) => void
}

function sourceForBranch(snapshot: SessionTranscript): SessionSummary | null {
  return snapshot.session.source === "omp" &&
    !snapshot.truncated &&
    !snapshot.incompleteLastRecord &&
    !snapshot.malformedRecords &&
    snapshot.entries.length &&
    snapshot.session.createdAt
    ? snapshot.session
    : null
}

export function useTranscript(language: Lang): TranscriptState {
  const requestRef = useRef(0)
  const branchSourceRef = useRef<SessionSummary | null>(null)
  const sessionPathRef = useRef<string | null>(null)
  const [bookmarkIntent, setBookmarkIntent] = useState<TranscriptBookmark | undefined>()
  const [transcriptBookmarkEntryId, setBookmarkEntryId] = useState<string | null>(null)
  const [shortcutIntent, setShortcutIntent] = useState<{
    session: SessionSummary
    purpose: ShortcutPurpose
  }>()
  const restrictedReadRef = useRef(false)
  const [otherProjectRead, setOtherProjectRead] = useState(false)
  const [transcriptSession, setTranscriptSession] = useState<SessionSummary | null>(null)
  const [transcriptRequestedPath, setTranscriptRequestedPath] = useState<string | null>(null)
  const [transcript, setTranscript] = useState<SessionTranscript | null>(null)
  const [transcriptLoading, setTranscriptLoading] = useState(false)
  const [transcriptError, setTranscriptError] = useState<string | null>(null)
  const [transcriptMatchMissing, setTranscriptMatchMissing] = useState(false)
  const [transcriptSearch, setTranscriptSearch] = useState("")
  const [transcriptDialogueTarget, setTranscriptDialogueTarget] =
    useState<ProjectDialogueTarget | null>(null)
  const [transcriptMode, setTranscriptMode] = useState<TranscriptMode>("all")
  const transcriptModeRef = useRef(transcriptMode)
  const changeMode = useCallback((mode: TranscriptMode) => {
    transcriptModeRef.current = mode
    setTranscriptMode(mode)
  }, [])
  const [transcriptInitialSourceMode, setTranscriptInitialSourceMode] = useState(false)
  const scopedDialogueSession = useRef<SessionSummary | null>(null)
  const scopedWorkspacePath = useRef<string | null>(null)
  const archiveOwnerRef = useRef<(() => boolean) | null>(null)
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
      restricted = false,
      refresh = false,
      searchRead?:
        | { query: string; anchor: ProjectDialogueAnchor; workspacePath?: string }
        | { workspacePath: string; isCurrent: () => boolean },
      bookmark?: TranscriptBookmark,
      jumpToBookmark = true,
      fromShortcut?: ShortcutPurpose,
    ) => {
      const dialogueMatch = searchRead && "query" in searchRead ? searchRead : undefined
      const initialDialogueQuery = dialogueMatch?.query
      setTranscriptDialogueTarget(null)
      const requestId = ++requestRef.current
      const shortcut = fromShortcut ? session : undefined
      setShortcutIntent(
        shortcut && fromShortcut ? { session: shortcut, purpose: fromShortcut } : undefined,
      )
      const shortcutError =
        fromShortcut === "reference"
          ? "referenceSessionsReadFailed"
          : restricted
            ? "nextStepReadFailed"
            : "projectSessionShortcutReadFailed"
      setBookmarkIntent(bookmark)
      setBookmarkEntryId(null)
      branchSourceRef.current = null
      const resetView =
        transcriptModeRef.current === "savedBranch" ||
        (searchRead !== undefined && !refresh) ||
        Boolean(bookmark && jumpToBookmark) ||
        Boolean(shortcut && !refresh) ||
        !session ||
        sessionPathRef.current !== path ||
        (!refresh &&
          (scopedDialogueSession.current !== null || restrictedReadRef.current !== restricted))
      if (resetView) {
        scopedDialogueMatch.current = dialogueMatch ?? null
        scopedDialogueSession.current = searchRead ? (session ?? null) : null
        scopedWorkspacePath.current = searchRead?.workspacePath ?? null
        archiveOwnerRef.current =
          searchRead && "isCurrent" in searchRead ? searchRead.isCurrent : null
        setTranscriptSearchWorkspacePath(scopedWorkspacePath.current)
        setTranscriptInitialSourceMode(initialDialogueQuery !== undefined)
      }
      if (resetView) {
        setTranscriptSearch(initialDialogueQuery ?? "")
        changeMode(
          session && !restricted && initialDialogueQuery === undefined ? "all" : "dialogue",
        )
        setTranscriptInitialPosition(session && !restricted ? "start" : "end")
      }
      sessionPathRef.current = session ? path : null
      restrictedReadRef.current = restricted
      setOtherProjectRead(restricted)
      setTranscriptSession(session ?? null)
      setTranscriptRequestedPath(path)
      setTranscript(null)
      setTranscriptError(null)
      setTranscriptMatchMissing(false)
      setTranscriptLoading(true)
      const target = scopedDialogueMatch.current
      const expectedSession = scopedDialogueSession.current
      const archiveOwner = archiveOwnerRef.current
      try {
        if (bookmark && (!session || !bookmarkMatchesSession(bookmark, session))) {
          setTranscriptError(t(language, "transcriptBookmarkChanged"))
          return
        }
        if (shortcut && !canUseProjectShortcut(shortcut)) {
          setTranscriptError(t(language, shortcutError))
          return
        }
        if (archiveOwner && !archiveOwner()) {
          setTranscriptError(t(language, "projectDialogueChanged"))
          return
        }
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
              : restricted && session
                ? await readSessionTranscript(path, {
                    id: session.id,
                    cwd: session.cwd,
                    createdAt: session.createdAt,
                  })
                : await readSessionTranscript(path)
        if (requestRef.current === requestId) {
          if (
            shortcut &&
            (next.sourceIdentityVerified !== true ||
              next.truncated ||
              next.malformedRecords !== 0 ||
              next.incompleteLastRecord ||
              (restricted && (next.session.source !== "omp" || !next.session.hasMessages)) ||
              !sameProjectSessionIdentity(next.session, shortcut))
          ) {
            setTranscriptError(t(language, shortcutError))
            return
          }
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
            if (jumpToBookmark) setBookmarkEntryId(bookmark.entryId)
          }
          if (
            restricted &&
            session &&
            !expectedSession &&
            !matchesOtherProjectHistory(session, next.session)
          ) {
            setTranscriptError(t(language, "otherProjectHistoryChanged"))
            return
          }
          const expected = expectedSession
          if (
            expected &&
            ((archiveOwner && (!archiveOwner() || next.session.source !== expected.source)) ||
              next.session.id !== expected.id ||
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
              setTranscriptMatchMissing(true)
              setTranscriptError(t(language, "projectDialogueMatchMissing"))
              return
            }
            setTranscriptDialogueTarget({ index, query: target.query })
          }
          branchSourceRef.current =
            !restricted && !bookmark && !target && !shortcut && !archiveOwner
              ? sourceForBranch(next)
              : null
          sessionPathRef.current = path
          setTranscript(next)
          setTranscriptSession(next.session)
        }
      } catch (error) {
        if (requestRef.current === requestId) {
          if (!session) throw error
          if (
            target &&
            scopedDialogueMatch.current === target &&
            backendErrorCode(error) === "project_dialogue_match_stale"
          ) {
            setTranscriptMatchMissing(true)
            setTranscriptError(t(language, "projectDialogueMatchMissing"))
            return
          }
          setTranscriptError(
            archiveOwner
              ? t(language, "otherProjectHistoryChanged")
              : shortcut
                ? t(language, shortcutError)
                : restricted && !expectedSession
                  ? t(language, "otherProjectHistoryChanged")
                  : errorMessage(error, language),
          )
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
    (session: SessionSummary, restricted?: boolean) => load(session.filePath, session, restricted),
    [load],
  )

  const loadArchiveRead = useCallback(
    (session: SessionSummary, workspacePath: string, isCurrent: () => boolean) =>
      load(session.filePath, session, false, false, { workspacePath, isCurrent }),
    [load],
  )

  const loadDialogueMatch = useCallback(
    (
      session: SessionSummary,
      query: string,
      anchor: ProjectDialogueAnchor,
      workspacePath?: string,
    ) => load(session.filePath, session, false, false, { query, anchor, workspacePath }),
    [load],
  )

  const loadTranscriptPath = useCallback((path: string) => load(path), [load])

  const loadTranscriptBookmark = useCallback(
    (session: SessionSummary, bookmark: TranscriptBookmark) =>
      load(session.filePath, session, false, false, undefined, bookmark),
    [load],
  )

  const loadProjectShortcut = useCallback(
    (session: SessionSummary, restricted = false, purpose?: "reference") =>
      load(
        session.filePath,
        session,
        restricted || purpose === "reference",
        false,
        undefined,
        undefined,
        false,
        purpose ?? (restricted ? "nextStep" : "project"),
      ),
    [load],
  )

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

  const refreshTranscript = useCallback(
    async (session = transcriptSession ?? undefined) => {
      const owner = archiveOwnerRef.current
      if (owner) {
        const original = scopedDialogueSession.current
        const workspacePath = scopedWorkspacePath.current
        if (
          !original ||
          !workspacePath ||
          (session &&
            (!sameProjectSessionIdentity(original, session) ||
              session.projectKey !== original.projectKey ||
              session.source !== original.source))
        )
          return
        await load(original.filePath, original, false, true, { workspacePath, isCurrent: owner })
        return
      }
      if (shortcutIntent) {
        await load(
          shortcutIntent.session.filePath,
          shortcutIntent.session,
          otherProjectRead,
          true,
          undefined,
          undefined,
          false,
          shortcutIntent.purpose,
        )
        return
      }
      const branchSource = branchSourceRef.current
      if (transcriptModeRef.current === "savedBranch") {
        if (branchSource && session?.filePath === branchSource.filePath)
          await loadScoped(branchSource, "savedBranch")
        return
      }
      if (session)
        await load(
          session.filePath,
          session,
          otherProjectRead,
          true,
          undefined,
          bookmarkIntent,
          false,
        )
    },
    [bookmarkIntent, load, loadScoped, otherProjectRead, shortcutIntent, transcriptSession],
  )

  const closeTranscript = useCallback(() => {
    requestRef.current += 1
    sessionPathRef.current = null
    branchSourceRef.current = null
    setBookmarkIntent(undefined)
    setBookmarkEntryId(null)
    setShortcutIntent(undefined)
    restrictedReadRef.current = false
    setOtherProjectRead(false)
    scopedDialogueSession.current = null
    scopedWorkspacePath.current = null
    archiveOwnerRef.current = null
    setTranscriptSearchWorkspacePath(null)
    scopedDialogueMatch.current = null
    setTranscriptDialogueTarget(null)
    setTranscriptInitialSourceMode(false)
    setTranscriptSession(null)
    setTranscriptRequestedPath(null)
    setTranscript(null)
    setTranscriptError(null)
    setTranscriptMatchMissing(false)
    setTranscriptLoading(false)
    setTranscriptSearch("")
    changeMode("all")
    setTranscriptInitialPosition("start")
  }, [changeMode])

  const prepareCloseCurrentTranscript = useCallback(() => {
    const request = requestRef.current
    return () => {
      if (requestRef.current === request) closeTranscript()
    }
  }, [closeTranscript])

  const visibleEntries = useMemo(
    () =>
      (transcript?.entries ?? []).filter((entry) =>
        transcriptMode !== "all"
          ? Boolean(entry.dialogueText)
          : entry.category === "compaction" || entry.hasAudio || Boolean(entry.text),
      ),
    [transcript, transcriptMode],
  )

  const setSearch = useCallback((value: string) => {
    scopedDialogueMatch.current = null
    setTranscriptDialogueTarget(null)
    setTranscriptSearch(value)
  }, [])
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

  return {
    transcriptSession,
    transcript,
    transcriptRequestedPath,
    transcriptLoading,
    transcriptError,
    transcriptMatchMissing,
    transcriptSearch,
    transcriptMode,
    transcriptSavedBranchAllowed: branchSourceRef.current !== null,
    transcriptInitialPosition,
    transcriptBookmarkReader: Boolean(bookmarkIntent),
    transcriptBookmarkEntryId,
    transcriptFromShortcut: Boolean(shortcutIntent),
    transcriptFromReference: shortcutIntent?.purpose === "reference",
    otherProjectRead,
    transcriptInitialSourceMode,
    transcriptSearchWorkspacePath,
    transcriptDialogueTarget,
    visibleEntries,
    loadTranscript,
    loadArchiveRead,
    loadDialogueMatch,
    loadTranscriptPath,
    loadTranscriptBookmark,
    loadProjectShortcut,
    refreshTranscript,
    closeTranscript,
    prepareCloseCurrentTranscript,
    setSearch,
    setMode,
  }
}
