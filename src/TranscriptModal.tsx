import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react"
import { SavedAnswerOutcome } from "./SavedAnswerOutcome"
import { writeText } from "@tauri-apps/plugin-clipboard-manager"
import type {
  OmpModelInfo,
  SavedSessionIdentity,
  SessionSummary,
  SessionTranscript,
  TranscriptEntry,
} from "./types"
import type { Lang } from "./i18n"
import { Icon } from "./Icon"
import { t, thinkingLevelLabel } from "./i18n"
import { presetThinkingLevels } from "./ProjectLaunchPresetDialog"
import { closedSessionKey, savedSessionIdentity } from "./closedSavedTab"
import { localeTag } from "./uiUtils"
import { useVirtualList } from "./useVirtualList"
import { MarkdownContent } from "./MarkdownContent"
import { TranscriptContentCache } from "./transcriptContentCache"
import { tryCreateTranscriptSearch } from "./transcriptSearch"
import { CopyButton } from "./CopyButton"
import { SaveDialogueButton } from "./SaveDialogueButton"
import { canSelectDialogueEntry, loadedDialogue } from "./loadedDialogue"
import { ContentActionMenu } from "./ContentActionMenu"
import { errorMessage, openContentLink } from "./api"
import { useModalFocus } from "./useModalFocus"
import { transcriptUserMessages } from "./transcriptNavigation"
import { SessionDetails } from "./SessionDetails"
import {
  bookmarkMatchesSession,
  readTranscriptBookmarks,
  writeTranscriptBookmark,
} from "./transcriptBookmarks"
import {
  makeReferenceMark,
  readReferenceMarks,
  referenceEntries,
  referenceMarkKey,
  referenceTarget,
  setReferenceMark,
  type ReferenceMark,
} from "./transcriptReferenceMarks"
import { TranscriptReferenceChooser } from "./TranscriptReferenceChooser"
import "./WorkspaceDialogs.css"
import type { TranscriptMode } from "./useTranscript"
import { TranscriptPages } from "./TranscriptPages"
import { HistoryReadReport } from "./HistoryReadReport"
import { TranscriptAnswerTimings } from "./TranscriptAnswerTimings"
import { projectDraftMessageText } from "./projectPromptDraft"
import { RecordedFileChangesDialog } from "./RecordedFileChangesDialog"
import { SavedSideQuestionsDialog } from "./SavedSideQuestionsDialog"
import { SavedDelegatedHistoryDialog } from "./SavedDelegatedHistoryDialog"

interface TranscriptModalProps {
  lang: Lang
  transcriptSession: SessionSummary
  transcript: SessionTranscript | null
  transcriptLoading: boolean
  transcriptError: string | null
  transcriptSearch: string
  transcriptMode: TranscriptMode
  savedBranchAllowed?: boolean
  initialSourceMode?: boolean
  dialogueTarget?: { index: number; query: string } | null
  initialPosition?: "start" | "end"
  initialBookmarkEntryId?: string | null
  launching: string | null
  runtimeAvailable: boolean
  resumeModels?: OmpModelInfo[]
  resumeProfileNote?: string
  onResumeWithModel?: (
    selector: string,
    thinkingLevel: string | null,
    identity: SavedSessionIdentity,
  ) => void
  bookmarkReader?: boolean
  visibleEntries: Array<SessionTranscript["entries"][number]>
  onClose: () => void
  onBackToSearch?: () => void
  restoreFocus?: boolean
  onRefresh?: () => void
  onError: (message: string) => void
  onReread?: () => void
  onSearchChange: (value: string) => void
  onClearSearch: () => void
  onModeChange: (mode: TranscriptMode) => void
  onUsePromptDraft?: (entry: TranscriptEntry) => void
  nextStepEditor?: React.ReactNode
  suspended?: boolean
}

// Some archived JSONL repeats an event ID. Keys must still identify distinct
// rows in this snapshot so the exact match and measured heights do not alias.
const transcriptEntryKey = (entry: SessionTranscript["entries"][number], index: number): string =>
  `${index}:${entry.id}`

// A native press begun against the old membership must not toggle the new
// state when released. The capacity chooser changes device-wide eligibility:
// retire all pin targets on its entry/exit, including a different pressed row.
function TranscriptReferencePin({
  lang,
  pinned,
  managing,
  onChange,
}: {
  lang: Lang
  pinned: boolean
  managing: boolean
  onChange: (pinned: boolean, currentButton: () => HTMLButtonElement | null) => void
}) {
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const restoreFocus = useRef(false)
  const bindButton = useCallback((button: HTMLButtonElement | null) => {
    if (!button) {
      // Preserve focus only for an actually focused retiring button, not when
      // the user has moved to another row or to a different reader snapshot.
      restoreFocus.current = buttonRef.current === document.activeElement
      buttonRef.current = null
      return
    }
    buttonRef.current = button
    if (restoreFocus.current && document.activeElement === document.body)
      button.focus({ preventScroll: true })
    restoreFocus.current = false
  }, [])

  return (
    <button
      key={`${pinned}:${managing}`}
      ref={bindButton}
      aria-label={t(lang, "transcriptReferencePin")}
      aria-pressed={pinned}
      className="icon-button compact transcript-reference-pin"
      title={t(lang, "transcriptReferencePin")}
      type="button"
      onKeyDown={(event) => {
        if (event.key === "Enter" && event.repeat) event.preventDefault()
      }}
      onClick={() => onChange(!pinned, () => buttonRef.current)}
    >
      <Icon name="star" size={14} />
    </button>
  )
}

const recordedCompactionMethods = {
  remote: "transcriptCompactionRemote",
  snapcompact: "transcriptCompactionSnapcompact",
  handoff: "transcriptCompactionHandoff",
  shake: "transcriptCompactionShake",
  soft: "transcriptCompactionSoft",
} as const

interface ReadingPosition {
  entryId: string
  index: number
  offset: number
  mode: TranscriptModalProps["transcriptMode"]
  sourceMode: boolean
  snapshotToken?: object
  focusFrom?: HTMLButtonElement
}

// UI-only, process-local LRU: never retain transcript contents or write session files.
const readingPositions = new Map<string, ReadingPosition>()
const MAX_READING_POSITIONS = 64

function rememberReadingPosition(path: string, position: ReadingPosition) {
  readingPositions.delete(path)
  readingPositions.set(path, position)
  if (readingPositions.size > MAX_READING_POSITIONS) {
    readingPositions.delete(readingPositions.keys().next().value!)
  }
}

export function TranscriptModal({
  lang,
  transcriptSession,
  transcript,
  transcriptLoading,
  transcriptError,
  transcriptSearch,
  transcriptMode,
  savedBranchAllowed = false,
  initialPosition = "start",
  initialBookmarkEntryId,
  initialSourceMode = false,
  dialogueTarget,
  launching,
  runtimeAvailable,
  resumeModels,
  resumeProfileNote,
  onResumeWithModel,
  bookmarkReader,
  visibleEntries,
  onClose,
  onBackToSearch,
  restoreFocus = true,
  onRefresh,
  onError,
  onReread,
  onSearchChange,
  onClearSearch,
  onModeChange,
  onUsePromptDraft,
  nextStepEditor,
  suspended = false,
}: TranscriptModalProps) {
  const resumeHelpId = useId()
  const resumeScheduleWarningId = useId()
  const scrollRef = useRef<HTMLDivElement>(null)
  const branchView = transcriptMode === "savedBranch"
  const panelRef = useRef<HTMLElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const boundedWarningId = useId()
  const sessionDetailsRef = useRef<HTMLDetailsElement>(null)
  const returnToDraftSource = useRef<HTMLButtonElement | null>(null)
  const [resumeSelection, setResumeSelection] = useState<{
    identityKey: string
    selector: string
    thinkingLevel: string | null
  } | null>(null)
  const viewedResumeIdentity =
    !transcriptLoading && !transcriptError
      ? savedSessionIdentity(transcript?.session ?? null)
      : undefined
  const viewedResumeKey = viewedResumeIdentity ? closedSessionKey(viewedResumeIdentity) : null
  const resumeSelector =
    resumeSelection && resumeSelection.identityKey === viewedResumeKey
      ? resumeSelection.selector
      : ""
  const resumeChoices = useMemo(() => {
    const catalog = resumeModels?.filter((model) => (model.kind ?? "chat") === "chat") ?? []
    const counts = new Map<string, number>()
    for (const model of catalog) {
      const key = model.selector.toLowerCase()
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    return catalog.filter(
      (model) =>
        model.available &&
        counts.get(model.selector.toLowerCase()) === 1 &&
        model.selector === `${model.provider}/${model.id}` &&
        new TextEncoder().encode(model.selector).length <= 512 &&
        /^[A-Za-z0-9][^\s,*?\[\]]*\/[^\s,*?\[\]]+$/.test(model.selector),
    )
  }, [resumeModels])
  const chosenResumeModel = resumeChoices.find((model) => model.selector === resumeSelector)
  const resumeLevels =
    chosenResumeModel?.reasoning === false ? [] : presetThinkingLevels(chosenResumeModel)
  const resumeEffort =
    resumeSelection && resumeSelection.identityKey === viewedResumeKey
      ? resumeSelection.thinkingLevel
      : null
  const resumeCanLaunch =
    !!chosenResumeModel && (resumeEffort === null || resumeLevels.includes(resumeEffort))
  const [sourceMode, setSourceMode] = useState(initialSourceMode)
  const [wrapCode, setWrapCode] = useState(false)
  const wrappingCode = wrapCode && !sourceMode
  const [savedPanelRequest, setSavedPanelRequest] = useState<{
    kind: "files" | "sideQuestions" | "delegatedHistory"
    transcript: SessionTranscript
    selected: SessionSummary
  } | null>(null)
  const savedPanelRequestIsCurrent =
    savedPanelRequest !== null &&
    savedPanelRequest.transcript === transcript &&
    savedPanelRequest.selected === transcriptSession &&
    !transcriptLoading &&
    !suspended
  const fileChangesTrigger = useRef<HTMLButtonElement>(null)
  const sideQuestionsTrigger = useRef<HTMLButtonElement>(null)
  const delegatedHistoryTrigger = useRef<HTMLButtonElement>(null)
  const restoreSavedPanelTrigger = useRef<typeof savedPanelRequest>(null)
  const closeSavedPanel = () => {
    restoreSavedPanelTrigger.current = savedPanelRequest
    setSavedPanelRequest(null)
  }
  useLayoutEffect(() => {
    if (savedPanelRequest && !savedPanelRequestIsCurrent) {
      // A late result from the previously selected archive must never cover the new reader.
      setSavedPanelRequest(null)
    }
    const restore = restoreSavedPanelTrigger.current
    if (!savedPanelRequest && restore) {
      restoreSavedPanelTrigger.current = null
      if (restore.transcript === transcript && restore.selected === transcriptSession) {
        const trigger =
          restore.kind === "files"
            ? fileChangesTrigger
            : restore.kind === "sideQuestions"
              ? sideQuestionsTrigger
              : delegatedHistoryTrigger
        trigger.current?.focus({ preventScroll: true })
      }
    }
  }, [savedPanelRequest, savedPanelRequestIsCurrent, transcript, transcriptSession])
  const handleModalKeyDown = useModalFocus(panelRef, closeActiveLayer, {
    enabled: !suspended,
    restoreFocus,
  })
  useLayoutEffect(() => {
    if (suspended) return
    const action = returnToDraftSource.current
    returnToDraftSource.current = null
    if (action?.isConnected && !action.disabled) action.focus({ preventScroll: true })
  }, [suspended])
  const [matchCase, setMatchCase] = useState(false)
  const [bookmarks, setBookmarks] = useState(() => readTranscriptBookmarks())
  const [suppressProjectTarget, setSuppressProjectTarget] = useState(false)
  const [latestRequest, setLatestRequest] = useState(0)
  // A small identity token invalidates pending jumps without retaining old content.
  const transcriptToken = useMemo(() => ({ path: transcript?.session.filePath }), [transcript])
  const [pagedToken, setPagedToken] = useState<typeof transcriptToken | null>(null)
  const pagesButtonRef = useRef<HTMLButtonElement>(null)
  const returningFromPages = useRef(false)
  const paging = transcript !== null && transcriptToken === pagedToken
  // The overview's viewport is replaced while paging. Rebind the virtual
  // list's scroll/resize observers when that viewport is mounted again.
  const virtualScrollRef = useMemo(
    () => ({
      get current() {
        return paging ? null : scrollRef.current
      },
    }),
    [paging],
  )

  useLayoutEffect(() => {
    if (!paging && returningFromPages.current) {
      returningFromPages.current = false
      pagesButtonRef.current?.focus({ preventScroll: true })
    }
  }, [paging])
  const [excerpt, setExcerpt] = useState<{
    token: object
    path: string
    entries: ReadonlySet<TranscriptEntry>
  } | null>(null)
  const [timingsToken, setTimingsToken] = useState<object | null>(null)
  const [messageSelection, setMessageSelection] = useState({ path: "", entryId: "" })
  const [messageRequest, setMessageRequest] = useState<{
    path: string
    entryId: string
    token: object
    focusFrom?: HTMLButtonElement
  } | null>(null)
  const [ompLabelSelection, setOmpLabelSelection] = useState<{
    token: object
    entryId: string
  } | null>(null)
  const consumedMessageRequest = useRef<typeof messageRequest>(null)
  const consumedInitialBookmark = useRef<object | null>(null)
  const savedBookmark = transcript
    ? bookmarks.find((bookmark) => bookmark.path === transcript.session.filePath)
    : undefined
  const bookmarkInSession = Boolean(
    savedBookmark && transcript && bookmarkMatchesSession(savedBookmark, transcript.session),
  )
  const bookmarkEntry = useMemo(
    () =>
      bookmarkInSession
        ? visibleEntries.find((entry) => entry.bookmarkable && entry.id === savedBookmark?.entryId)
        : undefined,
    [bookmarkInSession, savedBookmark, visibleEntries],
  )
  const bookmarkUnavailable = !bookmarkInSession
    ? "transcriptBookmarkChanged"
    : transcript?.truncated
      ? "transcriptBookmarkPartial"
      : "transcriptBookmarkUnavailable"

  function changeBookmark(entryId: string | null) {
    if (!transcript || transcriptLoading || transcriptError) return false
    const next = writeTranscriptBookmark(transcript.session, entryId)
    if (next) setBookmarks(next)
    else onError(t(lang, "transcriptBookmarkSaveError"))
    return next !== null
  }

  const [referenceState, setReferenceState] = useState(readReferenceMarks)
  const referenceSelectionKey = JSON.stringify([
    transcriptSession.filePath,
    transcriptSession.cwd,
    transcriptSession.id,
    transcriptSession.createdAt,
    transcriptSession.projectKey,
  ])
  const referenceScope = useMemo(
    () => ({
      transcriptToken,
      referenceSelectionKey,
      transcriptMode,
      transcriptLoading,
      transcriptError,
      paging,
      suspended,
    }),
    [
      transcriptToken,
      referenceSelectionKey,
      transcriptMode,
      transcriptLoading,
      transcriptError,
      paging,
      suspended,
    ],
  )
  // Retire actual DOM activation targets on every observed reader-snapshot change.
  // A held pointer/Space on a prior row or chooser cannot activate a new snapshot,
  // even when a refresh restores the same literal path and source ID.
  const [referenceActivation, setReferenceActivation] = useState({
    scope: referenceScope,
    epoch: 0,
  })
  if (referenceActivation.scope !== referenceScope)
    setReferenceActivation({ scope: referenceScope, epoch: referenceActivation.epoch + 1 })
  const liveReferenceScope = useRef(referenceScope)
  liveReferenceScope.current = referenceScope
  const referenceSnapshot =
    !transcriptLoading && !transcriptError && !branchView && !paging && !suspended
      ? transcript
      : null
  const eligibleReferenceEntries = useMemo(
    () => referenceEntries(referenceSnapshot, transcriptSession),
    [referenceSnapshot, transcriptSession],
  )
  const visibleReferenceEntries = useMemo(() => new Set(visibleEntries), [visibleEntries])
  const referenceMarks = useMemo(
    () => (referenceState.ok ? referenceState.marks : []),
    [referenceState],
  )
  const referenceMarksHere = useMemo(
    () => referenceMarks.filter((mark) => mark.path === transcriptSession.filePath),
    [referenceMarks, transcriptSession.filePath],
  )
  const referenceKeys = useMemo(
    () => new Set(referenceMarksHere.map(referenceMarkKey)),
    [referenceMarksHere],
  )
  const [referenceManager, setReferenceManager] = useState<{
    scope: typeof referenceScope
    reason: "manual" | "deviceLimit"
    trigger?: () => HTMLButtonElement | null
  } | null>(null)
  const manager = referenceManager?.scope === referenceScope ? referenceManager : null
  const manageReferences = manager !== null
  const manageButton = useRef<HTMLButtonElement>(null)
  const restoreManagerFocus = useRef<typeof referenceManager>(null)
  useLayoutEffect(() => {
    const closed = restoreManagerFocus.current
    restoreManagerFocus.current = null
    if (!closed || closed.scope !== referenceScope) return
    // Both the chooser and row buttons get fresh DOM targets on exit.
    const trigger = closed.reason === "manual" ? manageButton.current : closed.trigger?.()
    if (trigger?.isConnected) trigger.focus({ preventScroll: true })
    else scrollRef.current?.focus({ preventScroll: true })
  }, [manageReferences, referenceScope])
  const getReferenceTarget = (mark: ReferenceMark) => {
    const entry = referenceTarget(mark, transcriptSession, eligibleReferenceEntries)
    return entry && visibleReferenceEntries.has(entry) ? entry : undefined
  }

  function closeReferenceManagement() {
    restoreManagerFocus.current = manager
    setReferenceManager(null)
  }

  function closeActiveLayer() {
    if (manageReferences) closeReferenceManagement()
    else onClose()
  }

  function changeReferenceMark(
    mark: ReferenceMark,
    pinned: boolean,
    currentButton?: () => HTMLButtonElement | null,
  ) {
    if (
      liveReferenceScope.current !== referenceScope ||
      transcriptLoading ||
      suspended ||
      (pinned && !getReferenceTarget(mark)) ||
      (!pinned && !manageReferences && mark.path !== transcriptSession.filePath)
    )
      return false
    const next = setReferenceMark(mark, pinned)
    if (next.ok) {
      setReferenceState(next)
      if (manageReferences && !pinned) closeReferenceManagement()
      return true
    }
    // A concurrent local change may have filled the device since this reader opened.
    // The limit route lists only stored identity metadata, not other histories.
    if (next.reason === "deviceLimit" && pinned) {
      const current = readReferenceMarks()
      setReferenceState(current)
      if (current.ok) {
        setReferenceManager({
          scope: referenceScope,
          reason: "deviceLimit",
          trigger: currentButton,
        })
        return false
      }
    }
    onError(
      t(
        lang,
        next.reason === "sessionLimit"
          ? "transcriptReferenceSessionLimit"
          : next.reason === "deviceLimit"
            ? "transcriptReferenceDeviceLimit"
            : next.reason === "invalid"
              ? "transcriptReferenceInvalid"
              : "transcriptReferenceSaveError",
      ),
    )
    return false
  }

  const [menu, setMenu] = useState<{
    left: number
    top: number
    text?: string
    uri?: string
    focus: HTMLElement | null
  } | null>(null)
  const recordedExit =
    !transcriptLoading &&
    !transcriptError &&
    transcript?.session.filePath === transcriptSession.filePath &&
    transcript.session.id === transcriptSession.id &&
    transcript.session.cwd === transcriptSession.cwd &&
    transcript.session.createdAt === transcriptSession.createdAt
      ? transcript.recordedExit
      : undefined
  const exitText = recordedExit
    ? (
        {
          signal: "transcriptRecordedExitSignal",
          fatal: "transcriptRecordedExitFatal",
          processExit: "transcriptRecordedExitProcess",
        } as const
      )[recordedExit.kind]
    : undefined
  const sessionPath = transcript?.session.filePath ?? transcriptSession.filePath
  const openLink = useCallback(
    (uri: string, action: "open" | "reveal" = "open") => {
      void openContentLink(uri, sessionPath, action).catch((error) => {
        onError(errorMessage(error, lang, { includeDetails: true }))
      })
    },
    [sessionPath, onError, lang],
  )

  const virtualLayoutKey = useMemo(
    () => ({ lang, transcript, transcriptMode, sourceMode, wrappingCode }),
    [lang, transcript, transcriptMode, sourceMode, wrappingCode],
  )
  const { measureElement, virtualItems, totalHeight, scrollToIndex } = useVirtualList(
    visibleEntries,
    virtualScrollRef,
    {
      estimatedRowHeight: 92,
      getItemKey: transcriptEntryKey,
      itemGap: 10,
      measurementKey: virtualLayoutKey,
      overscan: 10,
    },
  )

  const pendingRestoreRef = useRef<ReadingPosition | null>(null)
  const pendingLatestRef = useRef(false)
  const followLatestRef = useRef(false)
  const readingContextRef = useRef<{
    path: string
    mode: TranscriptModalProps["transcriptMode"]
    search: string
    latestRequest: number
  } | null>(null)
  useLayoutEffect(() => {
    const previous = readingContextRef.current
    if (previous?.path !== transcriptSession.filePath) {
      pendingLatestRef.current = initialPosition === "end"
      followLatestRef.current = pendingLatestRef.current
      pendingRestoreRef.current =
        transcriptSearch || pendingLatestRef.current
          ? null
          : (readingPositions.get(transcriptSession.filePath) ?? null)
    } else if (previous.latestRequest !== latestRequest) {
      pendingRestoreRef.current = null
      pendingLatestRef.current = true
      followLatestRef.current = true
    } else if (previous.mode !== transcriptMode || previous.search !== transcriptSearch) {
      // Explicit filtering/find navigation always wins over an unfinished restore.
      pendingRestoreRef.current = null
      pendingLatestRef.current = false
      followLatestRef.current = false
    }
    readingContextRef.current = {
      path: transcriptSession.filePath,
      mode: transcriptMode,
      search: transcriptSearch,
      latestRequest,
    }
  }, [transcriptSession.filePath, transcriptMode, transcriptSearch, initialPosition, latestRequest])

  useLayoutEffect(() => {
    if (
      !pendingLatestRef.current ||
      transcriptLoading ||
      transcriptError ||
      transcript?.session.filePath !== transcriptSession.filePath
    )
      return
    const index = visibleEntries.length - 1
    pendingRestoreRef.current =
      index >= 0
        ? {
            entryId: visibleEntries[index].id,
            index,
            offset: Infinity,
            mode: transcriptMode,
            sourceMode,
          }
        : null
    pendingLatestRef.current = false
  })

  const rememberPosition = useCallback(() => {
    const scroll = scrollRef.current
    if (
      !scroll ||
      pendingRestoreRef.current ||
      transcriptLoading ||
      transcriptError ||
      transcript?.session.filePath !== transcriptSession.filePath
    )
      return
    const bounds = scroll.getBoundingClientRect()
    for (const row of scroll.querySelectorAll<HTMLElement>("article[data-virtual-index]")) {
      const rowBounds = row.getBoundingClientRect()
      if (rowBounds.bottom <= bounds.top || rowBounds.top >= bounds.bottom) continue
      const index = Number(row.dataset.virtualIndex)
      const entry = visibleEntries[index]
      if (!entry) return
      rememberReadingPosition(transcriptSession.filePath, {
        entryId: entry.id,
        index,
        offset: bounds.top - rowBounds.top,
        mode: transcriptMode,
        sourceMode,
      })
      return
    }
  }, [
    transcript,
    transcriptError,
    transcriptLoading,
    transcriptMode,
    sourceMode,
    transcriptSession.filePath,
    visibleEntries,
  ])

  const excerptSnapshot =
    !transcriptLoading &&
    !transcriptError &&
    transcript?.session.filePath === transcriptSession.filePath
      ? transcript
      : null
  const canSelectExcerpt = useMemo(
    () => excerptSnapshot?.entries.some(canSelectDialogueEntry) ?? false,
    [excerptSnapshot],
  )
  const excerptSelection =
    excerptSnapshot &&
    excerpt?.token === transcriptToken &&
    excerpt.path === transcriptSession.filePath
      ? excerpt
      : null
  const excerptCopyText = useMemo(
    () =>
      excerptSnapshot && excerptSelection?.entries.size
        ? loadedDialogue(excerptSnapshot, lang, excerptSelection.entries)
        : "",
    [excerptSnapshot, excerptSelection, lang],
  )
  const toggleExcerptEntry = (entry: TranscriptEntry) => {
    setExcerpt((existing) => {
      if (!existing || existing !== excerptSelection) return existing
      const entries = new Set(existing.entries)
      if (!entries.delete(entry)) entries.add(entry)
      return { ...existing, entries }
    })
  }
  const dialogueCopyText = useMemo(
    () =>
      !transcriptLoading &&
      !transcriptError &&
      transcript?.session.filePath === transcriptSession.filePath
        ? loadedDialogue(transcript, lang)
        : "",
    [transcript, transcriptLoading, transcriptError, transcriptSession.filePath, lang],
  )
  const totalOriginal = transcript?.entries.length ?? 0
  const contentCache = useMemo(() => new TranscriptContentCache(), [])
  const contents = useMemo(
    () =>
      contentCache.project(
        transcriptSession.filePath,
        transcript === null
          ? null
          : visibleEntries.map(
              (entry) => (transcriptMode === "all" ? entry.text : entry.dialogueText) ?? "",
            ),
        sourceMode,
        (index) => visibleEntries[index].role === "bashExecution",
      ),
    [
      contentCache,
      transcript,
      transcriptSession.filePath,
      visibleEntries,
      transcriptMode,
      sourceMode,
    ],
  )
  const latestCompaction = useMemo(() => {
    for (let index = visibleEntries.length - 1; index >= 0; index -= 1) {
      if (visibleEntries[index].category === "compaction") return visibleEntries[index]
    }
    return undefined
  }, [visibleEntries])
  const userOutline = useMemo(() => transcriptUserMessages(visibleEntries), [visibleEntries])
  const userMessages = userOutline.messages
  const selectedMessage =
    messageSelection.path === transcriptSession.filePath &&
    userMessages.some((message) => message.id === messageSelection.entryId)
      ? messageSelection.entryId
      : ""
  const boundHistory =
    !transcriptLoading &&
    !transcriptError &&
    transcript?.session.filePath === transcriptSession.filePath
  const outlineUnavailable = !userMessages.length || !boundHistory
  const ompLabels = boundHistory ? transcript?.ompLabels : undefined
  const selectedOmpLabel =
    ompLabelSelection?.token === transcriptToken &&
    ompLabels?.items.some((item) => item.entryId === ompLabelSelection.entryId)
      ? ompLabelSelection.entryId
      : ""
  const requestMessageJump = (entryId: string) => {
    if (!boundHistory || !entryId) return
    onClearSearch()
    setMessageRequest({ path: transcriptSession.filePath, entryId, token: transcriptToken })
  }
  // Changing an idle search option must not move the reader's current position.
  const searchMatchCase = Boolean(transcriptSearch) && matchCase
  const search = useMemo(
    () => tryCreateTranscriptSearch(contents, transcriptSearch, searchMatchCase),
    [contents, transcriptSearch, searchMatchCase],
  )
  const targetEntry =
    !suppressProjectTarget &&
    sourceMode &&
    transcriptMode === "dialogue" &&
    dialogueTarget &&
    dialogueTarget.query === transcriptSearch
      ? transcript?.entries[dialogueTarget.index]
      : undefined
  const targetIndex = targetEntry ? visibleEntries.indexOf(targetEntry) : -1
  const initialIndex = targetIndex >= 0 ? (search?.firstIndexForEntry(targetIndex) ?? -1) : 0
  const [navigation, setNavigation] = useState({ search, targetEntry, index: initialIndex })
  const currentNavigation = navigation.search === search && navigation.targetEntry === targetEntry
  if (!currentNavigation) setNavigation({ search, targetEntry, index: initialIndex })
  const currentIndex = search?.count ? (currentNavigation ? navigation.index : initialIndex) : -1
  // Retain only bounded highlight windows for currently mounted virtual rows.
  const renderedMatches = useMemo(
    () =>
      new Map(
        virtualItems.map((vi) => [vi.index, search?.matchesForEntry(vi.index, currentIndex) ?? []]),
      ),
    [search, virtualItems, currentIndex],
  )
  const currentMatch = useMemo(
    () =>
      currentIndex < 0 || !search
        ? null
        : { index: currentIndex, entryIndex: search.entryIndex(currentIndex) },
    [search, currentIndex],
  )
  const navigate = (direction: number) => {
    if (!search?.count) return
    setNavigation({
      search,
      targetEntry,
      index:
        currentIndex < 0
          ? direction > 0
            ? 0
            : search.count - 1
          : (currentIndex + direction + search.count) % search.count,
    })
  }
  const pendingMatchRef = useRef<{ index: number; entryIndex: number; fragment?: number } | null>(
    null,
  )
  useLayoutEffect(() => {
    pendingMatchRef.current =
      currentMatch ??
      (targetIndex >= 0
        ? { index: -1, entryIndex: targetIndex }
        : !transcriptSearch && !pendingRestoreRef.current
          ? { index: -1, entryIndex: 0 }
          : null)
  }, [currentMatch, navigation, targetIndex, transcriptSearch, transcriptMode, transcript])
  useLayoutEffect(() => {
    if (
      transcript?.session.filePath !== transcriptSession.filePath ||
      transcriptLoading ||
      transcriptError
    )
      return
    const initialRequest =
      initialBookmarkEntryId && consumedInitialBookmark.current !== transcriptToken
    const manualRequest = messageRequest && consumedMessageRequest.current !== messageRequest
    if (!initialRequest && !manualRequest) return
    if (initialRequest) {
      consumedInitialBookmark.current = transcriptToken
    } else {
      consumedMessageRequest.current = messageRequest
      if (
        messageRequest?.path !== transcriptSession.filePath ||
        messageRequest.token !== transcriptToken
      )
        return
    }
    const entryId = initialRequest ? initialBookmarkEntryId : messageRequest?.entryId
    if (!entryId) return
    const index = visibleEntries.findIndex(
      (entry) => entry.id === entryId && (!initialRequest || entry.bookmarkable),
    )
    if (index < 0) return
    if (
      !initialRequest &&
      messageRequest?.focusFrom &&
      visibleEntries.some((entry, other) => other !== index && entry.id === messageRequest.entryId)
    )
      return
    pendingLatestRef.current = false
    followLatestRef.current = false
    pendingMatchRef.current = null
    pendingRestoreRef.current = {
      entryId,
      snapshotToken: transcriptToken,
      focusFrom: initialRequest ? undefined : messageRequest?.focusFrom,
      index,
      offset: 0,
      mode: transcriptMode,
      sourceMode,
    }
  }, [
    initialBookmarkEntryId,
    messageRequest,
    transcriptToken,
    transcriptSession.filePath,
    transcript,
    transcriptLoading,
    transcriptError,
    visibleEntries,
    transcriptMode,
    sourceMode,
  ])
  useLayoutEffect(() => {
    const pending = pendingMatchRef.current
    if (pending === null) return
    // Reconcile estimated row offsets only while navigating. Later measurements
    // must not pull the reader back to the current match after manual scrolling.
    scrollToIndex(pending.entryIndex)
    if (pending.index < 0 && targetIndex < 0) {
      pendingMatchRef.current = null
      return
    }
    const scroll = scrollRef.current
    // The exact history jump can target an article with no matching highlight.
    const target = (() => {
      if (pending.index < 0)
        return scroll?.querySelector<HTMLElement>(
          `article[data-virtual-index="${pending.entryIndex}"]`,
        )
      const marks = scroll?.querySelectorAll<HTMLElement>(
        `mark[data-match-index="${pending.index}"]`,
      )
      return marks?.[pending.fragment ?? 0] ?? marks?.[0]
    })()
    if (!scroll || !target) return
    const frame = window.requestAnimationFrame(() => {
      const bounds = scroll.getBoundingClientRect()
      const matchBounds = target.getBoundingClientRect()
      if (pending.index < 0 || matchBounds.top < bounds.top || matchBounds.bottom > bounds.bottom) {
        scroll.scrollTop +=
          matchBounds.top - bounds.top - (pending.index < 0 ? 0 : scroll.clientHeight / 2)
        scroll.dispatchEvent(new Event("scroll"))
      }
      pendingMatchRef.current = null
    })
    return () => window.cancelAnimationFrame(frame)
  })
  useLayoutEffect(() => {
    const saved = pendingRestoreRef.current
    const scroll = scrollRef.current
    if (!saved || !scroll) {
      rememberPosition()
      return
    }
    if (saved.snapshotToken && saved.snapshotToken !== transcriptToken) {
      pendingRestoreRef.current = null
      return
    }
    if (
      transcriptLoading ||
      transcriptError ||
      !transcript ||
      transcript.session.filePath !== transcriptSession.filePath
    )
      return
    if (!visibleEntries.length) {
      pendingRestoreRef.current = null
      readingPositions.delete(transcriptSession.filePath)
      return
    }
    const anchorIndex = visibleEntries.findIndex((entry) => entry.id === saved.entryId)
    const index = anchorIndex < 0 ? Math.min(saved.index, visibleEntries.length - 1) : anchorIndex
    const row = scroll.querySelector<HTMLElement>(`article[data-virtual-index="${index}"]`)
    if (!row) {
      // First mount the anchor's virtual window; only then use its measured height.
      scrollToIndex(index)
      return
    }
    const rowBounds = row.getBoundingClientRect()
    if (
      saved.offset === Infinity &&
      Math.abs(
        rowBounds.height - (virtualItems.find((item) => item.index === index)?.height ?? 0),
      ) > 0.5
    ) {
      // Wait for the actual final row height before settling the bottom anchor.
      return
    }
    const offset =
      saved.mode === transcriptMode && saved.sourceMode === sourceMode && anchorIndex >= 0
        ? Math.min(saved.offset, Math.max(0, rowBounds.height - 1))
        : 0
    const top = scroll.scrollTop + rowBounds.top - scroll.getBoundingClientRect().top + offset
    const next = Math.max(0, Math.min(top, scroll.scrollHeight - scroll.clientHeight))
    if (scroll.scrollTop !== next) {
      scroll.scrollTop = next
      scroll.dispatchEvent(new Event("scroll"))
    }
    if (saved.focusFrom && document.activeElement === saved.focusFrom && anchorIndex >= 0) {
      row.focus({ preventScroll: true })
      saved.focusFrom = undefined
    }
    // Keep the anchor through measurement/layout updates, not just the first
    // estimated scroll. A new layout cancels this settlement window.
    let frame = window.requestAnimationFrame(() => {
      frame = window.requestAnimationFrame(() => {
        pendingRestoreRef.current = null
        rememberPosition()
      })
    })
    return () => window.cancelAnimationFrame(frame)
  })
  useLayoutEffect(() => {
    if (
      !followLatestRef.current ||
      pendingRestoreRef.current ||
      transcriptLoading ||
      transcriptError ||
      transcript?.session.filePath !== transcriptSession.filePath
    )
      return
    const scroll = scrollRef.current
    if (!scroll) return
    const bottom = Math.max(0, scroll.scrollHeight - scroll.clientHeight)
    if (scroll.scrollTop !== bottom) {
      scroll.scrollTop = bottom
      scroll.dispatchEvent(new Event("scroll"))
    }
  }, [totalHeight, transcript, transcriptError, transcriptLoading, transcriptSession.filePath])

  useEffect(() => {
    setMenu(null)
  }, [sessionPath, transcript, transcriptMode, transcriptSearch])
  useEffect(() => {
    setExcerpt(null)
  }, [transcriptToken, transcriptLoading, transcriptError, transcriptSession.filePath])
  const dismissMenu = (restoreFocus: boolean) => {
    if (restoreFocus)
      (menu?.focus?.isConnected ? menu.focus : panelRef.current)?.focus({ preventScroll: true })
    setMenu(null)
  }
  const copySelection = () => {
    if (menu?.text === undefined) return
    void writeText(menu.text).catch((error) => onError(errorMessage(error, lang)))
    dismissMenu(true)
  }
  const preservePosition = (includeSearch = false) => {
    followLatestRef.current = false
    rememberPosition()
    pendingRestoreRef.current =
      transcriptSearch && !includeSearch
        ? null
        : (readingPositions.get(transcriptSession.filePath) ?? null)
  }
  const clearSearch = () => {
    onClearSearch()
    searchRef.current?.focus({ preventScroll: true })
  }
  const toggleMatchCase = () => {
    setSuppressProjectTarget(true)
    if (transcriptSearch) {
      pendingRestoreRef.current = null
      pendingLatestRef.current = false
      followLatestRef.current = false
    }
    setMenu(null)
    setMatchCase((value) => !value)
  }
  const showLatest = () => {
    onClearSearch()
    pendingMatchRef.current = null
    setLatestRequest((value) => value + 1)
  }
  const changeAppearance = (nextSourceMode: boolean) => {
    if (sourceMode === nextSourceMode) return
    setSuppressProjectTarget(true)
    preservePosition()
    setSourceMode(nextSourceMode)
  }
  const toggleCodeWrap = () => {
    const scroll = scrollRef.current
    const viewport = scroll?.getBoundingClientRect()
    const visibleFragment =
      viewport && scroll && currentMatch
        ? Array.from(
            scroll.querySelectorAll<HTMLElement>(`mark[data-match-index="${currentMatch.index}"]`),
          ).findIndex((fragment) => {
            const bounds = fragment.getBoundingClientRect()
            return bounds.bottom > viewport.top && bounds.top < viewport.bottom
          })
        : -1
    pendingLatestRef.current = false
    if (
      currentMatch &&
      (visibleFragment >= 0 || pendingMatchRef.current?.index === currentMatch.index)
    ) {
      // Keep the search target if the reader was looking at it, even when a
      // single source line now wraps across more than one screen.
      followLatestRef.current = false
      pendingRestoreRef.current = null
      pendingMatchRef.current = {
        ...currentMatch,
        fragment: visibleFragment >= 0 ? visibleFragment : pendingMatchRef.current?.fragment,
      }
    } else {
      pendingMatchRef.current = null
      preservePosition(true)
    }
    setWrapCode((current) => !current)
  }
  const refresh = () => {
    if (!onRefresh) return
    setExcerpt(null)
    preservePosition()
    onRefresh()
  }

  if (transcript && paging) {
    return (
      <TranscriptPages
        lang={lang}
        onBack={() => {
          returningFromPages.current = true
          setPagedToken(null)
        }}
        onClose={onClose}
        transcript={transcript}
      />
    )
  }

  const transcriptDialog = (
    <div
      className="settings-backdrop"
      inert={suspended || savedPanelRequestIsCurrent || undefined}
      onMouseDown={suspended || savedPanelRequestIsCurrent ? undefined : onClose}
      role="presentation"
      style={suspended ? { visibility: "hidden" } : undefined}
    >
      <section
        aria-labelledby="transcript-title"
        aria-modal="true"
        className="settings-panel transcript-panel"
        ref={panelRef}
        tabIndex={-1}
        onKeyDown={handleModalKeyDown}
        onKeyDownCapture={(event) => {
          if (
            !event.nativeEvent.isComposing &&
            (event.ctrlKey || event.metaKey) &&
            !event.altKey &&
            event.code === "KeyF"
          ) {
            event.preventDefault()
            event.stopPropagation()
            searchRef.current?.focus()
            searchRef.current?.select()
          }
        }}
        onMouseDown={(event) => event.stopPropagation()}
        role="dialog"
      >
        <header className="settings-header transcript-header">
          <div>
            {onBackToSearch && !suspended && !savedPanelRequestIsCurrent && !manageReferences && (
              <button
                className="button secondary transcript-back-to-search"
                onClick={onBackToSearch}
                onKeyDown={(event) => {
                  if (
                    (event.key === "Enter" || event.key === " ") &&
                    (event.repeat || event.nativeEvent.isComposing || event.keyCode === 229)
                  ) {
                    event.preventDefault()
                    event.stopPropagation()
                  }
                }}
                type="button"
              >
                {t(lang, "projectDialogueBack")}
              </button>
            )}
            <h2 id="transcript-title">{transcript?.session.title ?? transcriptSession.title}</h2>
            <small title={transcript?.session.filePath ?? transcriptSession.filePath}>
              {transcript?.session.filePath ?? transcriptSession.filePath}
            </small>
          </div>
          <div className="transcript-header-actions">
            {!branchView && transcript && (
              <button
                aria-label={t(lang, "recordedFilesButton")}
                className="icon-button"
                onClick={() =>
                  setSavedPanelRequest({ kind: "files", transcript, selected: transcriptSession })
                }
                ref={fileChangesTrigger}
                title={t(lang, "recordedFilesButton")}
                type="button"
              >
                <Icon name="folder" />
              </button>
            )}
            {!branchView && transcript && (
              <button
                aria-label={t(lang, "sideQuestionsTitle")}
                className="icon-button"
                onClick={() =>
                  setSavedPanelRequest({
                    kind: "sideQuestions",
                    transcript,
                    selected: transcriptSession,
                  })
                }
                ref={sideQuestionsTrigger}
                title={t(lang, "sideQuestionsTitle")}
                type="button"
              >
                <Icon name="reply" />
              </button>
            )}
            {!branchView && transcript?.session.source === "omp" && (
              <button
                aria-label={t(lang, "delegatedHistoryTitle")}
                className="icon-button"
                onKeyDown={(event) => {
                  if (event.key === "Enter" && event.repeat) event.preventDefault()
                }}
                onClick={() =>
                  setSavedPanelRequest({
                    kind: "delegatedHistory",
                    transcript,
                    selected: transcriptSession,
                  })
                }
                ref={delegatedHistoryTrigger}
                title={t(lang, "delegatedHistoryTitle")}
                type="button"
              >
                <Icon name="agents" />
              </button>
            )}
            {!branchView && !bookmarkReader && onReread && (
              <button
                className="button secondary transcript-reread-button"
                disabled={launching !== null || !runtimeAvailable}
                onClick={onReread}
                type="button"
              >
                <Icon name="terminal" size={14} />
                {t(lang, "transcriptOpenAndReread")}
              </button>
            )}
            <button
              className={`icon-button${transcriptLoading ? " is-spinning" : ""}`}
              disabled={transcriptLoading || !onRefresh}
              onClick={refresh}
              title={t(lang, "transcriptRefresh")}
              type="button"
            >
              <Icon name="refresh" />
            </button>
            <button
              className="icon-button"
              onClick={onClose}
              title={t(lang, "close")}
              type="button"
            >
              <Icon name="close" />
            </button>
          </div>
        </header>
        {!branchView && !suspended && nextStepEditor}
        {!branchView && !bookmarkReader && transcript && runtimeAvailable && resumeProfileNote && (
          <p className="session-details transcript-resume-model" role="status">
            {resumeProfileNote}
          </p>
        )}
        {!branchView &&
          !bookmarkReader &&
          transcript &&
          runtimeAvailable &&
          onResumeWithModel &&
          viewedResumeIdentity &&
          viewedResumeKey &&
          resumeChoices.length > 0 && (
            <details className="session-details transcript-resume-model">
              <summary>{t(lang, "transcriptResumeModel")}</summary>
              <div className="transcript-resume-model-content">
                <p id={resumeHelpId}>{t(lang, "transcriptResumeModelHelp")}</p>
                <p id={resumeScheduleWarningId} className="transcript-resume-schedule-warning">
                  {t(lang, "transcriptResumeScheduleWarning")}
                </p>
                <label>
                  <span>{t(lang, "chooseModel")}</span>
                  <select
                    disabled={launching !== null}
                    onChange={(event) =>
                      setResumeSelection({
                        identityKey: viewedResumeKey,
                        selector: event.target.value,
                        thinkingLevel: null,
                      })
                    }
                    value={
                      resumeChoices.some((model) => model.selector === resumeSelector)
                        ? resumeSelector
                        : ""
                    }
                  >
                    <option value="" disabled>
                      {t(lang, "chooseModel")}
                    </option>
                    {resumeChoices.map((model) => (
                      <option key={model.selector} value={model.selector}>
                        {model.selector}
                      </option>
                    ))}
                  </select>
                </label>
                {chosenResumeModel && (resumeLevels.length > 0 || resumeEffort !== null) && (
                  <label className="transcript-resume-effort">
                    <span>{t(lang, "projectLaunchPresetThinking")}</span>
                    <select
                      disabled={launching !== null}
                      value={resumeEffort ?? ""}
                      onChange={(event) =>
                        setResumeSelection({
                          identityKey: viewedResumeKey,
                          selector: resumeSelector,
                          thinkingLevel: event.target.value || null,
                        })
                      }
                    >
                      <option value="">{t(lang, "transcriptResumeNoEffortOverride")}</option>
                      {resumeEffort && !resumeLevels.includes(resumeEffort) && (
                        <option disabled value={resumeEffort}>
                          {thinkingLevelLabel(lang, resumeEffort)} ·{" "}
                          {t(lang, "thinkingUnavailable")}
                        </option>
                      )}
                      {resumeLevels.map((level) => (
                        <option key={level} value={level}>
                          {thinkingLevelLabel(lang, level)}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <button
                  className="button secondary"
                  disabled={launching !== null || !resumeCanLaunch}
                  aria-describedby={`${resumeHelpId} ${resumeScheduleWarningId}`}
                  onClick={() =>
                    onResumeWithModel(resumeSelector, resumeEffort, viewedResumeIdentity)
                  }
                  type="button"
                >
                  {t(lang, "transcriptResumeModelConfirm")}
                </button>
              </div>
            </details>
          )}
        {!branchView && transcript && (
          <SessionDetails
            key={transcript.session.filePath}
            detailsRef={sessionDetailsRef}
            onExpand={() => setTimingsToken(null)}
            session={transcript.session}
            transcript={transcript}
            lang={lang}
            onError={onError}
          />
        )}
        {!branchView &&
          !transcriptLoading &&
          transcript?.session.filePath === transcriptSession.filePath && (
            <HistoryReadReport
              key={`loaded:${transcriptSession.filePath}`}
              onExpand={() => {
                // The share preview doesn't need raw fields and should not fight
                // their expanded panel for vertical space in a small window.
                if (sessionDetailsRef.current) sessionDetailsRef.current.open = false
                setTimingsToken(null)
              }}
              facts={{
                kind: "loaded",
                entries: transcript.entries.length,
                malformedRecords: transcript.malformedRecords,
                sizeLimited: transcript.truncated,
                incompleteLastRecord: transcript.incompleteLastRecord,
              }}
              lang={lang}
              onError={onError}
            />
          )}
        {!branchView && !transcriptLoading && !transcript && transcriptError && (
          <HistoryReadReport
            key={`failed:${transcriptSession.filePath}`}
            facts={{ kind: "failed" }}
            lang={lang}
            onError={onError}
          />
        )}
        {transcript?.savedSchedule &&
          !transcriptLoading &&
          !transcriptError &&
          transcript.session.filePath === transcriptSession.filePath && (
            <div className="transcript-truncated" role="status">
              <Icon name="alert" size={14} />
              <span>
                {t(lang, "transcriptSavedSchedule")
                  .replace("{count}", String(transcript.savedSchedule.count))
                  .replace(
                    "{time}",
                    new Intl.DateTimeFormat(lang, {
                      dateStyle: "medium",
                      timeStyle: "short",
                    }).format(transcript.savedSchedule.earliestDueAt),
                  )}
              </span>
            </div>
          )}
        {recordedExit && exitText && (
          <div className="transcript-truncated transcript-recorded-exit" role="status">
            <Icon name="clock" size={14} />
            <span>
              {t(lang, "transcriptRecordedExit").replace(
                "{time}",
                formatTimestampLocal(recordedExit.recordedAt, lang),
              )}{" "}
              {t(lang, exitText)}
            </span>
          </div>
        )}
        {transcript?.truncated && (
          <div className="transcript-truncated transcript-page-launch">
            <Icon name="alert" size={14} />
            <span id={boundedWarningId} role="status">
              {t(lang, "transcriptTruncated")}
            </span>
            {!transcriptLoading && !transcriptError && (
              <button
                className="button secondary"
                onClick={() => {
                  dismissMenu(false)
                  preservePosition()
                  setPagedToken(transcriptToken)
                }}
                ref={pagesButtonRef}
                type="button"
              >
                {t(lang, "transcriptBrowseParts")}
              </button>
            )}
          </div>
        )}
        {transcript && transcript.malformedRecords > 0 && (
          <div className="transcript-truncated" role="status">
            <Icon name="alert" size={14} />
            <span>
              {t(lang, "transcriptMalformedRecords").replace(
                "{count}",
                String(transcript.malformedRecords),
              )}
            </span>
          </div>
        )}
        {transcript?.incompleteLastRecord && (
          <div className="transcript-truncated" role="status">
            <Icon name="alert" size={14} />
            <span>{t(lang, "transcriptIncompleteLastRecord")}</span>
          </div>
        )}

        {!branchView &&
          !paging &&
          transcript?.session.filePath === transcriptSession.filePath &&
          !transcriptLoading &&
          !transcriptError && (
            <TranscriptAnswerTimings
              key={`timings:${transcriptSession.filePath}`}
              entries={visibleEntries}
              lang={lang}
              expanded={timingsToken === transcriptToken}
              onExpandedChange={(expanded) => {
                // Leave room for the reader when inspecting timing or session metadata.
                if (expanded && sessionDetailsRef.current) sessionDetailsRef.current.open = false
                setTimingsToken(expanded ? transcriptToken : null)
              }}
              onJump={(entryId, focusFrom) => {
                onClearSearch()
                setMessageRequest({
                  path: transcriptSession.filePath,
                  entryId,
                  token: transcriptToken,
                  focusFrom,
                })
              }}
            />
          )}

        {savedBookmark && (
          <div className="transcript-bookmark-bar">
            <button
              className="button secondary"
              disabled={!bookmarkEntry}
              onClick={() => {
                if (!bookmarkEntry) return
                onClearSearch()
                setMessageRequest({
                  path: transcriptSession.filePath,
                  entryId: bookmarkEntry.id,
                  token: transcriptToken,
                })
              }}
              type="button"
            >
              <Icon name="pin" size={14} />
              {t(lang, "transcriptGoToBookmark")}
            </button>
            <button
              className="icon-button compact"
              aria-label={t(lang, "transcriptRemoveBookmark")}
              title={t(lang, "transcriptRemoveBookmark")}
              onClick={() => {
                if (changeBookmark(null)) scrollRef.current?.focus({ preventScroll: true })
              }}
              type="button"
            >
              <Icon name="close" size={14} />
            </button>
            {!bookmarkEntry && <span role="status">{t(lang, bookmarkUnavailable)}</span>}
          </div>
        )}

        {!transcriptLoading && !suspended && referenceMarks.length > 0 && (
          <TranscriptReferenceChooser
            key={`${referenceActivation.epoch}:${manageReferences ? "manage" : "reader"}`}
            lang={lang}
            marks={manageReferences ? referenceMarks : referenceMarksHere}
            target={getReferenceTarget}
            manageReason={manager?.reason}
            manageButton={manageButton}
            onManage={
              referenceMarks.length > referenceMarksHere.length
                ? () => setReferenceManager({ scope: referenceScope, reason: "manual" })
                : undefined
            }
            onJump={(mark, focusFrom) => {
              if (liveReferenceScope.current !== referenceScope || !getReferenceTarget(mark)) return
              onClearSearch()
              setMessageRequest({
                path: transcriptSession.filePath,
                entryId: mark.entryId,
                token: transcriptToken,
                focusFrom,
              })
            }}
            onRemove={(mark) => changeReferenceMark(mark, false)}
            onCloseManage={closeReferenceManagement}
            onReturnFocus={() => {
              if (!manageReferences) scrollRef.current?.focus({ preventScroll: true })
            }}
          />
        )}

        {(branchView || (transcript && transcript.entries.length > 0)) && (
          <div className="transcript-toolbar">
            {branchView && (
              <p className="transcript-mode-hint">{t(lang, "transcriptSavedBranchHelp")}</p>
            )}
            <div className="transcript-search-row">
              <div className="transcript-search-field" role="search">
                <Icon name="search" size={14} />
                <input
                  aria-label={t(lang, "transcriptSearch")}
                  aria-describedby={transcript?.truncated ? boundedWarningId : undefined}
                  ref={searchRef}
                  onKeyDown={(event) => {
                    if (event.keyCode === 229) return
                    if (
                      event.key === "Escape" &&
                      transcriptSearch &&
                      !event.nativeEvent.isComposing
                    ) {
                      event.preventDefault()
                      event.stopPropagation()
                      clearSearch()
                      return
                    }
                    if (event.key !== "Enter" || event.nativeEvent.isComposing) return
                    event.preventDefault()
                    event.stopPropagation()
                    navigate(event.shiftKey ? -1 : 1)
                  }}
                  onChange={(event) => onSearchChange(event.target.value)}
                  placeholder={t(lang, "transcriptSearch")}
                  spellCheck={false}
                  type="search"
                  value={transcriptSearch}
                />
                {transcriptSearch && (
                  <button
                    aria-label={t(lang, "clearSearch")}
                    onClick={clearSearch}
                    title={t(lang, "clearSearch")}
                    type="button"
                  >
                    <Icon name="close" size={12} />
                  </button>
                )}
              </div>
              <div className="transcript-find-navigation">
                <button
                  type="button"
                  aria-label={t(lang, "transcriptMatchCase")}
                  title={t(lang, "transcriptMatchCase")}
                  aria-pressed={matchCase}
                  onClick={toggleMatchCase}
                >
                  Aa
                </button>
                {search ? (
                  <span
                    aria-live="polite"
                    role="status"
                    aria-label={t(lang, "transcriptMatchCount")}
                  >
                    {currentIndex + 1} / {search.count}
                  </span>
                ) : (
                  <span role="alert">{t(lang, "transcriptSearchUnavailable")}</span>
                )}
                <button
                  type="button"
                  disabled={!search?.count}
                  onClick={() => navigate(-1)}
                  aria-label={t(lang, "transcriptPreviousMatch")}
                  title={t(lang, "transcriptPreviousMatch")}
                >
                  ↑
                </button>
                <button
                  type="button"
                  disabled={!search?.count}
                  onClick={() => navigate(1)}
                  aria-label={t(lang, "transcriptNextMatch")}
                  title={t(lang, "transcriptNextMatch")}
                >
                  ↓
                </button>
                {transcriptSearch && search?.count === 0 && (
                  <span>{t(lang, "transcriptNoMatches")}</span>
                )}
              </div>
            </div>
            <div className="transcript-mode-row">
              <div
                aria-label={t(lang, "transcriptFilter")}
                className="transcript-filter"
                role="group"
              >
                <button
                  aria-pressed={transcriptMode === "dialogue"}
                  onClick={() => onModeChange("dialogue")}
                  type="button"
                >
                  {t(lang, "transcriptDialogueOnly")}
                </button>
                <button
                  aria-pressed={transcriptMode === "all"}
                  onClick={() => onModeChange("all")}
                  type="button"
                >
                  {t(lang, "transcriptWithService")}
                </button>
                {(savedBranchAllowed || branchView) && !bookmarkReader && (
                  <button
                    className="button secondary"
                    aria-pressed={branchView}
                    onClick={() => onModeChange("savedBranch")}
                    type="button"
                  >
                    {t(lang, "transcriptSavedBranch")}
                  </button>
                )}
              </div>
              <div
                aria-label={t(lang, "transcriptAppearance")}
                className="transcript-filter"
                role="group"
              >
                <button
                  type="button"
                  aria-pressed={!sourceMode}
                  onClick={() => changeAppearance(false)}
                >
                  {t(lang, "transcriptRendered")}
                </button>
                <button
                  type="button"
                  aria-pressed={sourceMode}
                  onClick={() => changeAppearance(true)}
                >
                  {t(lang, "transcriptSource")}
                </button>
              </div>
              {!sourceMode && (
                <button
                  aria-pressed={wrapCode}
                  className={`button secondary transcript-code-wrap${wrapCode ? " is-active" : ""}`}
                  onClick={toggleCodeWrap}
                  type="button"
                >
                  {t(lang, "transcriptWrapCode")}
                </button>
              )}
            </div>
            {latestCompaction &&
              !transcriptLoading &&
              !transcriptError &&
              transcript?.session.filePath === transcriptSession.filePath && (
                <button
                  className="button secondary"
                  type="button"
                  onClick={() => {
                    onClearSearch()
                    setMessageRequest({
                      path: transcriptSession.filePath,
                      entryId: latestCompaction.id,
                      token: transcriptToken,
                    })
                  }}
                >
                  {t(lang, "transcriptJumpToCompaction")}
                </button>
              )}
            <div className="transcript-jump-row">
              <select
                aria-label={t(lang, "transcriptSelectUserMessage")}
                title={t(lang, "transcriptSelectUserMessage")}
                value={selectedMessage}
                disabled={outlineUnavailable}
                onChange={(event) => {
                  setMessageSelection({
                    path: transcriptSession.filePath,
                    entryId: event.target.value,
                  })
                }}
              >
                <option value="" disabled>
                  {t(lang, "transcriptSelectUserMessage")}
                </option>
                {userMessages.map((message, index) => (
                  <option key={message.id} value={message.id}>
                    {index + 1}. {message.preview || t(lang, "transcriptEmptyUserMessage")}
                  </option>
                ))}
              </select>
              <button
                className="button secondary"
                type="button"
                disabled={outlineUnavailable || !selectedMessage}
                onClick={() => requestMessageJump(selectedMessage)}
              >
                {t(lang, "transcriptJumpToUserMessage")}
              </button>
              <button
                type="button"
                className="button secondary transcript-latest-button"
                aria-label={t(lang, "transcriptLatest")}
                disabled={visibleEntries.length === 0}
                onClick={showLatest}
              >
                ↓ {t(lang, "transcriptLatest")}
              </button>
            </div>
            {userOutline.limited && <span>{t(lang, "transcriptUserOutlineLimited")}</span>}
            {ompLabels && ompLabels.items.length > 0 && (
              <>
                <select
                  aria-label={t(lang, "transcriptSelectOmpLabel")}
                  title={t(lang, "transcriptSelectOmpLabel")}
                  style={{ maxWidth: "min(100%, 18rem)" }}
                  value={selectedOmpLabel}
                  onChange={(event) =>
                    setOmpLabelSelection({ token: transcriptToken, entryId: event.target.value })
                  }
                >
                  <option value="" disabled>
                    {t(lang, "transcriptSelectOmpLabel")}
                  </option>
                  {ompLabels.items.map((item, index) => (
                    <option key={item.entryId} value={item.entryId}>
                      {index + 1}. {item.label}
                    </option>
                  ))}
                </select>
                <button
                  className="button secondary"
                  type="button"
                  disabled={!selectedOmpLabel}
                  onClick={() => requestMessageJump(selectedOmpLabel)}
                >
                  {t(lang, "transcriptJumpToOmpLabel")}
                </button>
                {ompLabels.limited && <span>{t(lang, "transcriptOmpLabelsLimited")}</span>}
              </>
            )}
            {!branchView && (canSelectExcerpt || dialogueCopyText || dialogueCopyText === null) && (
              <div className="transcript-copy-action">
                {canSelectExcerpt && (
                  <button
                    className="button secondary"
                    type="button"
                    aria-pressed={excerptSelection !== null}
                    onClick={() =>
                      setExcerpt(
                        excerptSelection
                          ? null
                          : {
                              token: transcriptToken,
                              path: transcriptSession.filePath,
                              entries: new Set(),
                            },
                      )
                    }
                  >
                    {t(lang, "transcriptSelectExcerpt")}
                  </button>
                )}
                {excerptSelection ? (
                  <>
                    <span role="status" aria-live="polite">
                      {t(lang, "transcriptExcerptCount").replace(
                        "{count}",
                        String(excerptSelection.entries.size),
                      )}
                    </span>
                    {excerptCopyText === null ? (
                      <span role="status">{t(lang, "transcriptExcerptTooLarge")}</span>
                    ) : excerptCopyText ? (
                      <CopyButton
                        text={excerptCopyText}
                        label={t(lang, "transcriptCopyExcerpt")}
                        describedBy="transcript-excerpt-hint"
                        scope={excerptSelection}
                        lang={lang}
                        onError={onError}
                      />
                    ) : null}
                    <span id="transcript-excerpt-hint">{t(lang, "transcriptExcerptHint")}</span>
                  </>
                ) : dialogueCopyText === null ? (
                  <span role="status">{t(lang, "transcriptCopyTooLarge")}</span>
                ) : dialogueCopyText ? (
                  <>
                    <CopyButton
                      text={dialogueCopyText}
                      label={t(lang, "transcriptCopyDialogue")}
                      describedBy="transcript-copy-hint"
                      scope={transcript ?? undefined}
                      lang={lang}
                      onError={onError}
                    />
                    <SaveDialogueButton
                      markdown={dialogueCopyText}
                      scope={transcriptToken}
                      lang={lang}
                      describedBy="transcript-copy-hint"
                    />
                    <span id="transcript-copy-hint">{t(lang, "transcriptCopyHint")}</span>
                  </>
                ) : null}
              </div>
            )}
          </div>
        )}

        <div
          className={`transcript-scroll${wrappingCode ? " is-code-wrapped" : ""}`}
          ref={scrollRef}
          tabIndex={0}
          role="region"
          aria-labelledby="transcript-title"
          onScroll={() => {
            const scroll = scrollRef.current
            if (
              scroll &&
              !pendingRestoreRef.current &&
              scroll.scrollTop + scroll.clientHeight < scroll.scrollHeight - 1
            )
              followLatestRef.current = false
            rememberPosition()
          }}
          onMouseDownCapture={(event) => {
            if (event.button !== 2) return
            const selection = window.getSelection()
            if (
              selection &&
              !selection.isCollapsed &&
              selection.rangeCount > 0 &&
              selection.getRangeAt(0).intersectsNode(event.target as Node)
            )
              event.preventDefault()
          }}
          onContextMenu={(event) => {
            const selection = window.getSelection()
            if (!selection || selection.isCollapsed || !selection.rangeCount) return
            const range = selection.getRangeAt(0)
            if (
              !scrollRef.current?.contains(range.startContainer) ||
              !scrollRef.current.contains(range.endContainer)
            )
              return
            const text = selection.toString()
            if (!text) return
            event.preventDefault()
            setMenu({
              left: event.clientX,
              top: event.clientY,
              text,
              focus: document.activeElement as HTMLElement | null,
            })
          }}
        >
          {transcriptLoading ? (
            <div aria-live="polite" className="transcript-state">
              <span className="mini-loader" />
              <strong>{t(lang, "transcriptLoading")}</strong>
            </div>
          ) : transcriptError ? (
            <div className="transcript-state is-error" role="alert">
              <Icon name="alert" size={22} />
              <strong>{t(lang, "transcriptError")}</strong>
              <span>{transcriptError}</span>
              {onRefresh && (
                <button className="button secondary" onClick={refresh} type="button">
                  <Icon name="refresh" size={14} />
                  {t(lang, "retry")}
                </button>
              )}
            </div>
          ) : !transcript || transcript.entries.length === 0 ? (
            <div className="transcript-state" role="status">
              <Icon name="history" size={24} />
              <strong>
                {t(lang, branchView ? "transcriptSavedBranchUnavailable" : "transcriptEmpty")}
              </strong>
            </div>
          ) : visibleEntries.length === 0 ? (
            <div className="transcript-state" role="status">
              <Icon name="search" size={24} />
              <strong>{t(lang, "transcriptNoMatches")}</strong>
              {transcriptSearch && (
                <button className="button secondary" onClick={clearSearch} type="button">
                  {t(lang, "clearSearch")}
                </button>
              )}
            </div>
          ) : (
            <div
              className="transcript-entries"
              style={{ height: totalHeight, position: "relative" }}
            >
              {virtualItems.map((vi) => {
                const entry = vi.item
                const copyable = entry.category !== "compaction" && !(entry.hasAudio && !entry.text)
                const referenceMark =
                  eligibleReferenceEntries.get(entry.id) === entry
                    ? makeReferenceMark(transcriptSession, entry.id)
                    : null
                const pinnedReference =
                  !!referenceMark && referenceKeys.has(referenceMarkKey(referenceMark))
                return (
                  <article
                    key={transcriptEntryKey(entry, vi.index)}
                    aria-label={entry.answerTiming ? t(lang, "transcriptTimingAnswer") : undefined}
                    className="transcript-entry"
                    data-category={entry.category}
                    data-role={entry.role}
                    data-virtual-index={vi.index}
                    tabIndex={entry.answerTiming || pinnedReference ? -1 : undefined}
                    onKeyDown={
                      entry.answerTiming || pinnedReference
                        ? (event) => {
                            // A jump can focus this article outside the Tab order.
                            // Continue natively to its own controls, not the modal boundary.
                            if (event.key === "Tab" && event.target === event.currentTarget)
                              event.stopPropagation()
                          }
                        : undefined
                    }
                    ref={measureElement}
                    style={{
                      position: "absolute",
                      top: vi.offset,
                      left: 0,
                      right: 0,
                    }}
                  >
                    <header>
                      <div className="transcript-speaker">
                        <strong>
                          {entry.category === "compaction"
                            ? t(lang, "transcriptCompaction")
                            : transcriptRoleLabelLocal(entry.role, lang)}
                        </strong>
                        <SavedAnswerOutcome outcome={entry.answerOutcome} lang={lang} />
                      </div>
                      <div className="transcript-entry-meta">
                        {transcriptMode === "all" && entry.hasAudio && (
                          <span>{t(lang, "transcriptAudioAttachment")}</span>
                        )}
                        {entry.role === "bashExecution"
                          ? entry.kind === "bashOutputTruncated" && (
                              <span className="transcript-bash-output-partial">
                                {t(lang, "transcriptBashOutputTruncated")}
                              </span>
                            )
                          : entry.kind && <span title={entry.kind}>{entry.kind}</span>}
                        {entry.model && <span title={entry.model}>{entry.model}</span>}
                        <time dateTime={entry.timestamp}>
                          {formatTimestampLocal(entry.timestamp, lang)}
                        </time>
                        {onUsePromptDraft && projectDraftMessageText(entry) && (
                          <button
                            type="button"
                            className="icon-button compact"
                            aria-label={t(lang, "transcriptUsePromptDraft")}
                            title={t(lang, "transcriptUsePromptDraft")}
                            onClick={(event) => {
                              returnToDraftSource.current = event.currentTarget
                              onUsePromptDraft(entry)
                            }}
                          >
                            <Icon name="edit" size={14} />
                          </button>
                        )}
                        {entry.bookmarkable && (
                          <button
                            aria-label={t(lang, "transcriptBookmark")}
                            aria-pressed={bookmarkEntry?.id === entry.id}
                            className="icon-button compact transcript-bookmark-button"
                            onClick={() =>
                              changeBookmark(bookmarkEntry?.id === entry.id ? null : entry.id)
                            }
                            title={t(lang, "transcriptBookmark")}
                            type="button"
                          >
                            <Icon name="pin" size={14} />
                          </button>
                        )}
                        {referenceMark && (
                          <TranscriptReferencePin
                            key={referenceActivation.epoch}
                            lang={lang}
                            pinned={pinnedReference}
                            managing={manageReferences}
                            onChange={(pinned, currentButton) => {
                              if (getReferenceTarget(referenceMark) !== entry) return
                              changeReferenceMark(referenceMark, pinned, currentButton)
                            }}
                          />
                        )}
                        {excerptSelection && canSelectDialogueEntry(entry) && (
                          <input
                            className="transcript-excerpt-checkbox"
                            type="checkbox"
                            aria-label={t(lang, "transcriptExcerptMessage")
                              .replace("{index}", String(vi.index + 1))
                              .replace("{role}", transcriptRoleLabelLocal(entry.role, lang))}
                            checked={excerptSelection.entries.has(entry)}
                            onChange={() => toggleExcerptEntry(entry)}
                          />
                        )}
                        {copyable && (!sourceMode || entry.role === "bashExecution") && (
                          <CopyButton
                            text={contents[vi.index].text}
                            label={t(
                              lang,
                              entry.role === "bashExecution"
                                ? "transcriptCopyBashOutput"
                                : "copyMessage",
                            )}
                            lang={lang}
                            onError={onError}
                          />
                        )}
                        {copyable && entry.role !== "bashExecution" && (
                          <CopyButton
                            text={
                              (transcriptMode === "all" ? entry.text : entry.dialogueText) ?? ""
                            }
                            label={t(lang, "copyMarkdown")}
                            lang={lang}
                            onError={onError}
                          />
                        )}
                      </div>
                    </header>
                    {entry.category === "compaction" ? (
                      <p className="transcript-compaction-details">
                        {t(lang, "transcriptCompactionNote")}
                        <span>
                          {t(lang, "transcriptCompactionMethod")}{" "}
                          {t(
                            lang,
                            (entry.compactionMethod &&
                              recordedCompactionMethods[entry.compactionMethod]) ||
                              "transcriptCompactionUnknown",
                          )}
                        </span>
                        {entry.contextTokensBefore !== undefined && (
                          <span>
                            {t(lang, "transcriptCompactionBefore")}{" "}
                            {entry.contextTokensBefore.toLocaleString(localeTag(lang))}
                          </span>
                        )}
                        {entry.contextTokensAfter !== undefined && (
                          <span>
                            {t(lang, "transcriptCompactionAfter")}{" "}
                            {entry.contextTokensAfter.toLocaleString(localeTag(lang))}
                          </span>
                        )}
                      </p>
                    ) : (
                      <MarkdownContent
                        lang={lang}
                        onError={onError}
                        onOpen={openLink}
                        content={contents[vi.index]}
                        matches={renderedMatches.get(vi.index)}
                        currentMatch={currentIndex}
                        onLinkContextMenu={(event, uri) => {
                          const selection = window.getSelection()
                          if (
                            selection &&
                            !selection.isCollapsed &&
                            selection.rangeCount > 0 &&
                            selection.getRangeAt(0).intersectsNode(event.currentTarget)
                          )
                            return
                          event.preventDefault()
                          event.stopPropagation()
                          setMenu({
                            left: event.clientX,
                            top: event.clientY,
                            uri,
                            focus: event.currentTarget,
                          })
                        }}
                      />
                    )}
                  </article>
                )
              })}
            </div>
          )}
        </div>

        {transcript && (
          <footer className="transcript-footer">
            <span>
              {t(lang, "transcriptShown")}: {visibleEntries.length} / {totalOriginal}
            </span>
            <span>
              {t(lang, "transcriptUpdated")}: {formatTimestampLocal(transcript.updatedAt, lang)}
            </span>
          </footer>
        )}
        {menu && (
          <ContentActionMenu
            left={menu.left}
            top={menu.top}
            onDismiss={dismissMenu}
            actions={
              menu.uri !== undefined
                ? [
                    {
                      label: t(lang, "contentLinkOpen"),
                      run: () => {
                        openLink(menu.uri!, "open")
                        dismissMenu(true)
                      },
                    },
                    {
                      label: t(lang, "contentLinkReveal"),
                      run: () => {
                        openLink(menu.uri!, "reveal")
                        dismissMenu(true)
                      },
                    },
                  ]
                : [{ label: t(lang, "copySelection"), run: copySelection }]
            }
          />
        )}
      </section>
    </div>
  )
  return (
    <>
      {transcriptDialog}
      {savedPanelRequestIsCurrent &&
        (savedPanelRequest.kind === "files" ? (
          <RecordedFileChangesDialog
            lang={lang}
            onClose={closeSavedPanel}
            session={savedPanelRequest.transcript.session}
          />
        ) : savedPanelRequest.kind === "sideQuestions" ? (
          <SavedSideQuestionsDialog
            lang={lang}
            onClose={closeSavedPanel}
            session={savedPanelRequest.transcript.session}
          />
        ) : (
          <SavedDelegatedHistoryDialog
            lang={lang}
            onClose={closeSavedPanel}
            session={savedPanelRequest.transcript.session}
          />
        ))}
    </>
  )
}

// Minimal local label/time formatters to keep SessionRow/TranscriptModal self-contained
// and avoid exporting trivial wrappers from shared modules.
function transcriptRoleLabelLocal(role: string, lang: Lang): string {
  switch (role.trim().toLocaleLowerCase("en-US")) {
    case "user":
      return t(lang, "transcriptRoleUser")
    case "assistant":
      return t(lang, "transcriptRoleAssistant")
    case "system":
      return t(lang, "transcriptRoleSystem")
    case "bashexecution":
      return t(lang, "transcriptRoleBashOutput")
    case "tool":
      return t(lang, "transcriptRoleTool")
    default:
      return role.trim() || t(lang, "transcriptRoleOther")
  }
}

function formatTimestampLocal(timestamp: string | number, lang: Lang): string {
  const numeric =
    typeof timestamp === "number" && timestamp < 10_000_000_000 ? timestamp * 1_000 : timestamp
  const date = new Date(numeric)
  if (Number.isNaN(date.getTime())) return String(timestamp)
  return new Intl.DateTimeFormat(localeTag(lang), {
    dateStyle: "medium",
    timeStyle: "medium",
  }).format(date)
}
