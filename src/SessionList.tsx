import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import type { SessionSummary, TerminalTab } from "./types"
import type { Lang } from "./i18n"
import { Icon } from "./Icon"
import { t } from "./i18n"
import { SessionRow } from "./SessionRow"
import { useVirtualList } from "./useVirtualList"
import {
  filterSessionsByDate,
  sessionDateBounds,
  sessionDatePeriod,
  type SessionDatePeriod,
} from "./sessionDateFilter"
import { filterSessionsByModel, sessionModelOptions } from "./sessionModelFilter"
import {
  type FlattenedSessionTreeItem,
  buildSessionTree,
  filterSessionTree,
  flattenSessionTree,
  normalizedPath,
  sessionGroupExpansionIds,
  tabMatchesSession,
} from "./uiUtils"
import "./WorkspaceNavigation.css"

const dateOptions = [
  ["today", "sessionDateToday"],
  ["yesterday", "sessionDateYesterday"],
  ["week", "sessionDateWeek"],
  ["month", "sessionDateMonth"],
] as const satisfies readonly (readonly [SessionDatePeriod, Parameters<typeof t>[1]])[]

const sessionItemKey = (item: FlattenedSessionTreeItem): string => item.session.id
// The virtual archive uses fixed 55px rows plus 2px separation.
const SESSION_ROW_HEIGHT = 57

interface ReadingPositionOwner {
  workspace: string | null
  search: string
  model: string | null
  period: SessionDatePeriod | null
  selectedSessionId: string | null
  platform: string
}

type ReadingAnchor = Pick<
  SessionSummary,
  "filePath" | "id" | "cwd" | "createdAt" | "projectKey" | "source"
>
interface ReadingPosition {
  owner: ReadingPositionOwner
  anchor: ReadingAnchor
  offset: number
  firstDate: number | undefined
  afterLastDate: number | undefined
}

function samePositionOwner(a: ReadingPositionOwner, b: ReadingPositionOwner) {
  return (
    a.workspace === b.workspace &&
    a.search === b.search &&
    a.model === b.model &&
    a.period === b.period &&
    a.selectedSessionId === b.selectedSessionId &&
    a.platform === b.platform
  )
}

function readingAnchor(session: SessionSummary): ReadingAnchor {
  const { filePath, id, cwd, createdAt, projectKey, source } = session
  return { filePath, id, cwd, createdAt, projectKey, source }
}

function sameReadingAnchor(a: ReadingAnchor, b: ReadingAnchor) {
  return (
    a.filePath === b.filePath &&
    a.id === b.id &&
    a.cwd === b.cwd &&
    a.createdAt === b.createdAt &&
    a.projectKey === b.projectKey &&
    a.source === b.source
  )
}

// React's row key is the ID; path aliases must also never select a different row.
function uniqueReadingAnchor(sessions: SessionSummary[], anchor: ReadingAnchor, platform: string) {
  const path = normalizedPath(anchor.filePath, platform)
  let found = false
  for (const session of sessions) {
    if (session.id !== anchor.id && normalizedPath(session.filePath, platform) !== path) continue
    if (found || !sameReadingAnchor(session, anchor)) return false
    found = true
  }
  return found
}

function readingAnchorIndex(items: FlattenedSessionTreeItem[], anchor: ReadingAnchor) {
  let index = -1
  for (let i = 0; i < items.length; i++) {
    if (!sameReadingAnchor(items[i].session, anchor)) continue
    if (index >= 0) return -1
    index = i
  }
  return index
}

export type NativePinLocateRequest = Pick<
  SessionSummary,
  "id" | "filePath" | "cwd" | "createdAt"
> & { selectionRequest: number; workspaceRequest: number }

export interface SessionListProps {
  lang: Lang
  allSessions: SessionSummary[]
  visibleSessions: SessionSummary[]
  workspaceSessionsCount: number
  search: string
  onSearchChange: (value: string) => void
  onClearSearch: () => void
  onSearchDialogue?: () => void
  selectedSessionId: string | null
  launching: string | null
  renamingSessionId: string | null
  renameValue: string
  deletingSessionId: string | null
  tabs: TerminalTab[]
  platform: string
  onSelectSession: (session: SessionSummary) => void
  onCopySession?: (session: SessionSummary) => void
  onLaunchSession: (session: SessionSummary) => void
  onNewSession: () => void
  projectPresetActions?: ReactNode
  onShowProjectInstructions?: () => void
  onOpenSavedSchedules?: () => void
  onLoadTranscript: (session: SessionSummary) => void
  onStartRename: (session: SessionSummary) => void
  onToggleTitlePin: (session: SessionSummary) => void
  onDeleteSession: (session: SessionSummary) => void
  onSubmitRename: (session: SessionSummary) => void
  onRenameValueChange: (value: string) => void
  onRenameKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>, session: SessionSummary) => void
  nativePinLocate?: NativePinLocateRequest | null
  onNativePinSettled?: (request: NativePinLocateRequest, revealed: boolean) => void
  onOpenNativePins?: () => void
  onOpenCodex: () => void
  onImportOmp: () => void
  onRevealWorkspace: (path: string) => void
  selectedWorkspacePath: string | null
  selectedWorkspaceName: string | null
  canLaunch: boolean
}

export function SessionList({
  revealed = true,
  ...props
}: SessionListProps & { revealed?: boolean }) {
  const workspace = props.selectedWorkspacePath
  const [modelFilter, setModelFilter] = useState<{
    workspace: string | null
    model: string | null
  }>({ workspace, model: null })
  const [dateFilter, setDateFilter] = useState<{
    workspace: string | null
    period: SessionDatePeriod | null
  }>({ workspace, period: null })
  const selectedPeriod = dateFilter.workspace === workspace ? dateFilter.period : null
  const selectedModel = modelFilter.workspace === workspace ? modelFilter.model : null
  const positionOwner = useMemo<ReadingPositionOwner>(
    () => ({
      workspace,
      search: props.search,
      model: selectedModel,
      period: selectedPeriod,
      selectedSessionId: props.selectedSessionId,
      platform: props.platform,
    }),
    [
      workspace,
      props.search,
      selectedModel,
      selectedPeriod,
      props.selectedSessionId,
      props.platform,
    ],
  )
  const readingPosition = useRef<ReadingPosition | null>(null)
  const rememberReadingPosition = useCallback((position: ReadingPosition | null) => {
    readingPosition.current = position
  }, [])

  useEffect(() => {
    setModelFilter({ workspace, model: null })
    setDateFilter({ workspace, period: null })
  }, [workspace])

  // Validate committed hidden snapshots; an intervening owner/filter/selection
  // change permanently discards the old position, even if the user returns to it.
  useLayoutEffect(() => {
    const saved = readingPosition.current
    if (
      saved &&
      (revealed ||
        props.nativePinLocate ||
        !samePositionOwner(saved.owner, positionOwner) ||
        !uniqueReadingAnchor(props.allSessions, saved.anchor, positionOwner.platform))
    ) {
      readingPosition.current = null
    }
  }, [revealed, props.nativePinLocate, positionOwner, props.allSessions])

  // Keep the filter and a single reading anchor across hide without mounting the virtualized list.
  return revealed ? (
    <SessionListContent
      {...props}
      selectedModel={selectedModel}
      selectedPeriod={selectedPeriod}
      onDateFilterChange={(period) => setDateFilter({ workspace, period })}
      onModelFilterChange={(model) => setModelFilter({ workspace, model })}
      positionOwner={positionOwner}
      initialReadingPosition={readingPosition.current}
      rememberReadingPosition={rememberReadingPosition}
    />
  ) : null
}

function SessionListContent({
  allSessions,
  lang,
  visibleSessions,
  workspaceSessionsCount,
  search,
  onSearchChange,
  onClearSearch,
  onSearchDialogue,
  selectedSessionId,
  launching,
  renamingSessionId,
  renameValue,
  deletingSessionId,
  tabs,
  platform,
  onSelectSession,
  onCopySession,
  onLaunchSession,
  onNewSession,
  projectPresetActions,
  onShowProjectInstructions,
  onOpenSavedSchedules,
  onLoadTranscript,
  onStartRename,
  onToggleTitlePin,
  onDeleteSession,
  onSubmitRename,
  onRenameValueChange,
  onRenameKeyDown,
  nativePinLocate,
  onNativePinSettled,
  onOpenNativePins,
  onOpenCodex,
  onImportOmp,
  onRevealWorkspace,
  selectedWorkspacePath,
  selectedWorkspaceName,
  canLaunch,
  selectedModel,
  onModelFilterChange,
  selectedPeriod,
  onDateFilterChange,
  positionOwner,
  initialReadingPosition,
  rememberReadingPosition,
}: SessionListProps & {
  selectedModel: string | null
  onModelFilterChange: (model: string | null) => void
  selectedPeriod: SessionDatePeriod | null
  onDateFilterChange: (period: SessionDatePeriod | null) => void
  positionOwner: ReadingPositionOwner
  initialReadingPosition: ReadingPosition | null
  rememberReadingPosition: (position: ReadingPosition | null) => void
}) {
  const listRef = useRef<HTMLDivElement>(null)
  const initialPosition = useRef(initialReadingPosition)
  const resetOwnerKey = useRef<string | null>(null)
  const committedView = useRef<{
    owner: ReadingPositionOwner
    items: FlattenedSessionTreeItem[]
    sessions: SessionSummary[]
    firstDate: number | undefined
    afterLastDate: number | undefined
    pinPending: boolean
  } | null>(null)
  const nativePinsButtonRef = useRef<HTMLButtonElement>(null)
  const nativePinScrollRef = useRef<{ request: NativePinLocateRequest; tries: number } | null>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const sessionRowsRef = useRef(new Map<string, HTMLDivElement>())
  const searchSelectionRef = useRef<{
    id: string
    workspace: string | null
    origin: HTMLElement
    restoreFocus: boolean
    tries: number
  } | null>(null)
  const actionFocusRef = useRef<{
    id: string
    workspace: string | null
    kind: "remove" | "pin" | "rename" | "renamed"
    origin: Element
    target: HTMLElement | null
  } | null>(null)
  const [dateClock, setDateClock] = useState(() => Date.now())
  const [firstDate, afterLastDate] = selectedPeriod
    ? sessionDateBounds(selectedPeriod, dateClock)
    : []
  useEffect(() => {
    if (!selectedPeriod) return
    const refresh = () => setDateClock(Date.now())
    const timer = window.setInterval(refresh, 60_000)
    window.addEventListener("focus", refresh)
    document.addEventListener("visibilitychange", refresh)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener("focus", refresh)
      document.removeEventListener("visibilitychange", refresh)
    }
  }, [selectedPeriod])
  const models = useMemo(
    () => sessionModelOptions(allSessions, selectedModel),
    [allSessions, selectedModel],
  )
  const matchingSessions = useMemo(
    () =>
      filterSessionsByDate(
        filterSessionsByModel(visibleSessions, selectedModel),
        firstDate,
        afterLastDate,
      ),
    [visibleSessions, selectedModel, firstDate, afterLastDate],
  )
  const [expandedSessionIds, setExpandedSessionIds] = useState<Set<string>>(() => new Set())
  const selectionExpansionRef = useRef<{
    workspace: string | null
    id: string
    ancestors: string[]
  } | null>(null)
  const sessionTree = useMemo(
    () => buildSessionTree(allSessions, platform),
    [allSessions, platform],
  )
  const filtersActive =
    search.trim().length > 0 || selectedModel !== null || selectedPeriod !== null
  const sessionGroupIds = useMemo(() => {
    const ids: string[] = []
    const pending = [...sessionTree]
    while (pending.length > 0) {
      const node = pending.pop()!
      if (node.children.length === 0) continue
      ids.push(node.session.id)
      for (const child of node.children) pending.push(child)
    }
    return ids
  }, [sessionTree])
  const filteredTree = useMemo(() => {
    if (!filtersActive) return sessionTree
    return filterSessionTree(sessionTree, new Set(matchingSessions.map((session) => session.id)))
  }, [filtersActive, sessionTree, matchingSessions])
  const flattenedSessions = useMemo(
    () => flattenSessionTree(filteredTree, expandedSessionIds, filtersActive),
    [expandedSessionIds, filteredTree, filtersActive],
  )

  useEffect(() => {
    selectionExpansionRef.current = null
    setExpandedSessionIds(new Set())
  }, [selectedWorkspacePath])

  useEffect(() => {
    const cancelActionFocus = (event: Event) => {
      const selection = searchSelectionRef.current
      if (
        selection &&
        event.target !== selection.origin &&
        !selection.origin.contains(event.target as Node) &&
        !(
          event.type === "focusin" &&
          event.target === document.body &&
          !selection.origin.isConnected
        )
      ) {
        searchSelectionRef.current = null
      }
      const pending = actionFocusRef.current
      if (
        !pending ||
        event.target === pending.origin ||
        pending.origin.contains(event.target as Node)
      )
        return
      // Disabling/removing the initiating control may itself move focus to the body.
      if (
        event.type === "focusin" &&
        event.target === document.body &&
        (pending.origin.matches(":disabled") || !pending.origin.isConnected)
      )
        return
      actionFocusRef.current = null
    }
    document.addEventListener("focusin", cancelActionFocus)
    document.addEventListener("pointerdown", cancelActionFocus)
    return () => {
      document.removeEventListener("focusin", cancelActionFocus)
      document.removeEventListener("pointerdown", cancelActionFocus)
    }
  }, [])

  // Virtual scrolling can unmount the input without changing the rename id or sessions.
  // Resolve the pending keyboard action after every list commit, before paint.
  useLayoutEffect(() => {
    const pending = actionFocusRef.current
    if (!pending) return
    if (pending.workspace !== selectedWorkspacePath) {
      actionFocusRef.current = null
      return
    }
    if (
      pending.kind === "remove"
        ? allSessions.some((session) => session.id === pending.id)
        : pending.origin.isConnected &&
          (pending.kind === "pin" || pending.kind === "renamed" || renamingSessionId === pending.id)
    )
      return
    actionFocusRef.current = null
    if (document.activeElement === document.body || document.activeElement === pending.origin) {
      const target = pending.target?.isConnected
        ? pending.target
        : pending.kind === "pin" && searchInputRef.current?.isConnected
          ? searchInputRef.current
          : listRef.current
      if (pending.kind === "rename" && target && target !== listRef.current) {
        // A saved title can leave the current search after the backend responds.
        // Keep guarding this focused row until it disappears or the user moves on.
        actionFocusRef.current = { ...pending, kind: "renamed", origin: target, target: null }
      }
      target?.focus({ preventScroll: true })
    }
  })

  useEffect(() => {
    if (!selectedSessionId) {
      selectionExpansionRef.current = null
      return
    }
    const ancestors = sessionGroupExpansionIds(sessionTree, selectedSessionId)
    const previous = selectionExpansionRef.current
    selectionExpansionRef.current = {
      workspace: selectedWorkspacePath,
      id: selectedSessionId,
      ancestors,
    }
    // Fresh metadata must not undo a manual collapse of the same selected path.
    if (
      previous?.workspace === selectedWorkspacePath &&
      previous.id === selectedSessionId &&
      previous.ancestors.length === ancestors.length &&
      previous.ancestors.every((id, index) => id === ancestors[index])
    )
      return
    if (ancestors.length === 0) return
    setExpandedSessionIds((current) => {
      const next = new Set(current)
      let changed = false
      for (const ancestor of ancestors) {
        if (next.has(ancestor)) continue
        next.add(ancestor)
        changed = true
      }
      return changed ? next : current
    })
  }, [selectedSessionId, selectedWorkspacePath, sessionTree])

  const { virtualItems, totalHeight, scrollToIndex } = useVirtualList(flattenedSessions, listRef, {
    estimatedRowHeight: SESSION_ROW_HEIGHT,
    overscan: 8,
    getItemKey: sessionItemKey,
  })
  const lastVirtualItem = virtualItems.at(-1)

  // Capture against the last committed rows and the actual DOM scrollTop, not
  // the virtual window's asynchronously published scroll metric. No work on scroll
  // beyond retaining the committed references; these disappear with the content.
  useLayoutEffect(() => {
    committedView.current = {
      owner: positionOwner,
      items: flattenedSessions,
      sessions: allSessions,
      firstDate,
      afterLastDate,
      pinPending: Boolean(nativePinLocate),
    }
  })
  useLayoutEffect(() => {
    const list = listRef.current
    return () => {
      const view = committedView.current
      const top = list?.scrollTop ?? 0
      if (
        !view ||
        !view.owner.workspace ||
        view.pinPending ||
        searchSelectionRef.current ||
        !Number.isFinite(top) ||
        top <= 0
      ) {
        rememberReadingPosition(null)
        return
      }
      // Virtual offsets start after the scroll container's leading padding.
      const paddingTop = list ? Number.parseFloat(getComputedStyle(list).paddingTop) || 0 : 0
      const contentTop = top - paddingTop
      if (contentTop < 0) {
        rememberReadingPosition(null)
        return
      }
      const index = Math.floor(contentTop / SESSION_ROW_HEIGHT)
      const session = view.items[index]?.session
      if (!session) {
        rememberReadingPosition(null)
        return
      }
      const anchor = readingAnchor(session)
      rememberReadingPosition(
        uniqueReadingAnchor(view.sessions, anchor, view.owner.platform)
          ? {
              owner: view.owner,
              anchor,
              offset: contentTop - index * SESSION_ROW_HEIGHT,
              firstDate: view.firstDate,
              afterLastDate: view.afterLastDate,
            }
          : null,
      )
    }
  }, [rememberReadingPosition])

  // A new query starts at its first result. Polls must preserve scroll, and
  // clearing filters as part of a selection must preserve the reveal below.
  const resetResults = useEffectEvent(() => {
    const key = JSON.stringify([search, selectedModel, selectedPeriod, selectedWorkspacePath])
    if (resetOwnerKey.current === key) return
    const saved = resetOwnerKey.current === null ? initialPosition.current : null
    resetOwnerKey.current = key
    initialPosition.current = null
    if (searchSelectionRef.current || nativePinLocate) return
    if (
      saved &&
      samePositionOwner(saved.owner, positionOwner) &&
      saved.firstDate === firstDate &&
      saved.afterLastDate === afterLastDate &&
      uniqueReadingAnchor(allSessions, saved.anchor, platform)
    ) {
      const index = readingAnchorIndex(flattenedSessions, saved.anchor)
      if (index >= 0) {
        scrollToIndex(index, saved.offset)
        return
      }
    }
    scrollToIndex(0)
  })
  useLayoutEffect(() => {
    resetResults()
  }, [search, selectedModel, selectedPeriod, selectedWorkspacePath])

  // Selection clears text in App and the local filters. Reveal the result once, rather
  // than following selection during polling, ordinary scrolling or tab changes.
  const selectSession = (session: SessionSummary) => {
    const origin = sessionRowsRef.current
      .get(session.id)
      ?.querySelector<HTMLElement>(".session-select")
    searchSelectionRef.current =
      filtersActive && origin
        ? {
            id: session.id,
            workspace: selectedWorkspacePath,
            origin,
            restoreFocus: document.activeElement === origin,
            tries: 0,
          }
        : null
    if (filtersActive) {
      const ancestors = sessionGroupExpansionIds(sessionTree, session.id)
      setExpandedSessionIds((current) => new Set([...current, ...ancestors]))
    }
    onModelFilterChange(null)
    onDateFilterChange(null)
    onSelectSession(session)
  }

  useLayoutEffect(() => {
    const pending = searchSelectionRef.current
    const list = listRef.current
    if (!pending || !list) return
    if (
      pending.workspace !== selectedWorkspacePath ||
      selectedSessionId !== pending.id ||
      !allSessions.some((session) => session.id === pending.id)
    ) {
      searchSelectionRef.current = null
      return
    }
    if (filtersActive) return
    const index = flattenedSessions.findIndex((item) => item.session.id === pending.id)
    if (index < 0) return
    const item = virtualItems.find((item) => item.index === index)
    const viewportHeight = list.clientHeight || 480
    const paddingTop = Number.parseFloat(getComputedStyle(list).paddingTop) || 0
    if (
      !item ||
      paddingTop + item.offset < list.scrollTop ||
      paddingTop + item.offset + Math.min(item.height, viewportHeight) >
        list.scrollTop + viewportHeight
    ) {
      // Stop if the WebView keeps clamping the requested offset. Repeating on
      // every scroll event would keep rendering even with no user input.
      if (pending.tries >= 2) {
        searchSelectionRef.current = null
        return
      }
      pending.tries++
      // scrollToIndex publishes the new window synchronously; focus its real
      // control on the following commit, never a row that is about to unmount.
      scrollToIndex(index)
      // The shared virtualizer uses content offsets, not this list's padding.
      // Include its leading inset even at the final row's content-only clamp.
      list.scrollTop += paddingTop
      return
    }
    const target = sessionRowsRef.current
      .get(pending.id)
      ?.querySelector<HTMLElement>(".session-select")
    searchSelectionRef.current = null
    if (
      pending.restoreFocus &&
      (document.activeElement === document.body || document.activeElement === pending.origin)
    ) {
      target?.focus({ preventScroll: true })
    }
  })

  // A native pin reveals an already-known card, never loads its file or focuses a running tab.
  useLayoutEffect(() => {
    const pending = nativePinLocate
    const list = listRef.current
    if (!pending || !list || !onNativePinSettled) {
      nativePinScrollRef.current = null
      return
    }
    const isExact = (session: SessionSummary) =>
      session.source === "omp" &&
      session.id === pending.id &&
      session.filePath === pending.filePath &&
      session.cwd === pending.cwd &&
      session.createdAt === pending.createdAt
    if (
      pending.cwd !== selectedWorkspacePath ||
      allSessions.filter((session) => session.id === pending.id).length !== 1 ||
      !allSessions.some(isExact) ||
      search.trim().length > 0
    ) {
      onNativePinSettled(pending, false)
      return
    }
    searchSelectionRef.current = null
    if (selectedModel !== null || selectedPeriod !== null) {
      if (selectedModel !== null) onModelFilterChange(null)
      if (selectedPeriod !== null) onDateFilterChange(null)
      return
    }
    const ancestors = sessionGroupExpansionIds(sessionTree, pending.id)
    if (ancestors.some((ancestor) => !expandedSessionIds.has(ancestor))) {
      setExpandedSessionIds((current) => new Set([...current, ...ancestors]))
      return
    }
    const index = flattenedSessions.findIndex((item) => isExact(item.session))
    if (index >= 0) {
      if (!sessionRowsRef.current.has(pending.id)) {
        const previous = nativePinScrollRef.current
        const tries = previous?.request === pending ? previous.tries : 0
        if (tries < 2) {
          nativePinScrollRef.current = { request: pending, tries: tries + 1 }
          scrollToIndex(index)
          return
        }
        onNativePinSettled(pending, false)
        return
      }
      // Modal teardown also restores the trigger. Wait until all layout cleanup has
      // run so that it cannot override the deliberate reveal focus.
      let cancelled = false
      queueMicrotask(() => {
        if (cancelled) return
        const target = sessionRowsRef.current
          .get(pending.id)
          ?.querySelector<HTMLElement>(".session-select")
        const active = document.activeElement
        if (target && (active === document.body || active === nativePinsButtonRef.current)) {
          // A mounted native row can have a different actual box than the virtual
          // viewport estimates. Let the WebView reveal that exact DOM control.
          target.scrollIntoView?.({ block: "nearest", inline: "nearest" })
          target.focus({ preventScroll: true })
        }
        onNativePinSettled(pending, Boolean(target))
      })
      return () => {
        cancelled = true
      }
    }
    onNativePinSettled(pending, false)
  }, [
    nativePinLocate,
    onNativePinSettled,
    onDateFilterChange,
    onModelFilterChange,
    selectedWorkspacePath,
    allSessions,
    search,
    selectedModel,
    selectedPeriod,
    sessionTree,
    expandedSessionIds,
    flattenedSessions,
    virtualItems,
    scrollToIndex,
  ])

  const showEmpty = Boolean(selectedWorkspacePath) && flattenedSessions.length === 0
  const newSessionLabel = t(lang, launching === "new" ? "launching" : "btnNewSession")

  return (
    <section className="project-sessions workspace-navigation-sessions">
      <div className="session-header">
        <div className="workspace-session-heading">
          <h2 title={selectedWorkspaceName ?? undefined}>{t(lang, "sessions")}</h2>
          <div className="session-header-actions">
            {onShowProjectInstructions && (
              <button
                aria-label={t(lang, "projectInstructions")}
                className="icon-button compact project-instructions-button"
                onClick={(event) => {
                  event.currentTarget.focus({ preventScroll: true })
                  onShowProjectInstructions()
                }}
                title={t(lang, "projectInstructions")}
                type="button"
              >
                <Icon name="document" size={15} />
              </button>
            )}
            {selectedWorkspacePath && (
              <>
                {onSearchDialogue && (
                  <button
                    aria-haspopup="dialog"
                    aria-label={t(lang, "projectDialogueTrigger")}
                    className="icon-button compact project-dialogue-trigger"
                    onClick={(event) => {
                      event.currentTarget.focus({ preventScroll: true })
                      onSearchDialogue()
                    }}
                    title={t(lang, "projectDialogueTitle")}
                    type="button"
                  >
                    <Icon name="search" size={15} />
                  </button>
                )}
                {onOpenSavedSchedules && (
                  <button
                    className="icon-button compact"
                    onClick={(event) => {
                      event.currentTarget.focus({ preventScroll: true })
                      onOpenSavedSchedules()
                    }}
                    title={t(lang, "sessionScheduleFilter")}
                    aria-label={t(lang, "sessionScheduleFilter")}
                    aria-haspopup="dialog"
                    type="button"
                  >
                    <Icon name="clock" size={15} />
                  </button>
                )}
                {onOpenNativePins && (
                  <button
                    aria-label={t(lang, "nativeSessionPins")}
                    aria-haspopup="dialog"
                    className="icon-button compact"
                    onClick={(event) => {
                      event.currentTarget.focus({ preventScroll: true })
                      onOpenNativePins()
                    }}
                    ref={nativePinsButtonRef}
                    title={t(lang, "nativeSessionPins")}
                    type="button"
                  >
                    <Icon name="pin" size={15} />
                  </button>
                )}
                <button
                  className="icon-button compact"
                  onClick={onOpenCodex}
                  title={t(lang, "importCodex")}
                  type="button"
                >
                  <Icon name="history" size={15} />
                </button>
                <button
                  className="icon-button compact"
                  onClick={onImportOmp}
                  title={t(lang, "importSession")}
                  type="button"
                >
                  <Icon name="download" size={15} />
                </button>
                <button
                  className="icon-button compact"
                  onClick={() => onRevealWorkspace(selectedWorkspacePath)}
                  title={t(lang, "showInExplorer")}
                  type="button"
                >
                  <Icon name="external" size={15} />
                </button>
              </>
            )}
          </div>
        </div>
        <div className="session-launch-actions">
          <button
            aria-label={newSessionLabel}
            className="button new-session-button"
            disabled={!selectedWorkspacePath || launching !== null || !canLaunch}
            onClick={onNewSession}
            title={newSessionLabel}
            type="button"
          >
            <Icon name="plus" size={16} />
            <span>{newSessionLabel}</span>
          </button>
          {projectPresetActions}
        </div>
        <div className="search-box" role="search">
          <Icon name="search" size={15} />
          <input
            ref={searchInputRef}
            aria-label={t(lang, "searchSessions")}
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder={t(lang, "searchSessions")}
            value={search}
          />
          {search && (
            <button
              onClick={() => {
                onClearSearch()
                searchInputRef.current?.focus()
              }}
              title={t(lang, "clearSearch")}
              type="button"
            >
              <Icon name="close" size={13} />
            </button>
          )}
        </div>
        <div className="session-filters">
          <label className="session-model-filter">
            <span>{t(lang, "sessionModelFilter")}</span>
            <select
              disabled={!selectedWorkspacePath}
              value={selectedModel === null ? "all" : JSON.stringify(selectedModel)}
              onChange={(event) => {
                searchSelectionRef.current = null
                onModelFilterChange(
                  event.target.value === "all" ? null : JSON.parse(event.target.value),
                )
              }}
            >
              <option value="all">{t(lang, "sessionAllModels")}</option>
              {models.map((model) => (
                <option key={model} value={JSON.stringify(model)}>
                  {model || t(lang, "sessionModelUnknown")}
                </option>
              ))}
            </select>
          </label>
          <label className="session-model-filter session-date-filter">
            <span>{t(lang, "sessionDateFilter")}</span>
            <select
              disabled={!selectedWorkspacePath}
              value={selectedPeriod ?? "all"}
              onChange={(event) => {
                searchSelectionRef.current = null
                setDateClock(Date.now())
                onDateFilterChange(sessionDatePeriod(event.target.value))
              }}
            >
              <option value="all">{t(lang, "sessionAnyDate")}</option>
              {dateOptions.map(([period, label]) => (
                <option key={period} value={period}>
                  {t(lang, label)}
                </option>
              ))}
            </select>
          </label>
        </div>
        {showEmpty && filtersActive && (
          <button
            className="button secondary reset-session-filters"
            onClick={() => {
              searchSelectionRef.current = null
              onModelFilterChange(null)
              onDateFilterChange(null)
              onClearSearch()
              searchInputRef.current?.focus()
            }}
            type="button"
          >
            {t(lang, "clearSessionFilters")}
          </button>
        )}
        {(selectedModel !== null || selectedPeriod !== null) && (
          <p className="session-filter-summary" role="status">
            {t(lang, "sessionModelMatches").replace("{count}", String(matchingSessions.length))}{" "}
            {t(lang, selectedPeriod !== null ? "sessionDateFilterHelp" : "sessionModelFilterHelp")}
          </p>
        )}
        {sessionGroupIds.length > 0 && selectedPeriod === null && (
          <div className="session-group-actions" role="group" aria-label={t(lang, "sessionGroups")}>
            <button
              type="button"
              disabled={filtersActive || renamingSessionId !== null}
              title={filtersActive ? t(lang, "sessionGroupsSearchHint") : undefined}
              onClick={() => {
                setExpandedSessionIds(new Set(sessionGroupIds))
                scrollToIndex(0)
              }}
            >
              {t(lang, "expandAllSessionGroups")}
            </button>
            <button
              type="button"
              disabled={filtersActive || renamingSessionId !== null}
              title={filtersActive ? t(lang, "sessionGroupsSearchHint") : undefined}
              onClick={() => {
                setExpandedSessionIds(new Set())
                scrollToIndex(0)
              }}
            >
              {t(lang, "collapseAllSessionGroups")}
            </button>
          </div>
        )}
      </div>

      <div
        ref={listRef}
        className="session-list"
        tabIndex={-1}
        role="region"
        aria-label={t(lang, "sessions")}
      >
        {flattenedSessions.length > 0 && (
          <>
            <div style={{ height: virtualItems[0]?.offset ?? 0 }} aria-hidden="true" />
            {virtualItems.map((vi) => {
              const session = vi.item.session
              const selected = session.id === selectedSessionId
              const busy = launching === session.id
              const renaming = session.id === renamingSessionId
              const sessionTab = tabs.find((tab) => tabMatchesSession(tab, session, platform))
              const runningTab = tabs.find(
                (tab) => tab.status === "running" && tabMatchesSession(tab, session, platform),
              )
              // Imported IDs and paths can be reused. Overlay only the exact
              // running journal, never a request, fallback or another branch.
              const identity = runningTab?.savedSessionIdentity
              const currentModel =
                identity &&
                identity.id === session.id &&
                identity.filePath === session.filePath &&
                identity.cwd === session.cwd &&
                identity.createdAt === session.createdAt &&
                runningTab?.sessionId === session.id &&
                runningTab.sessionPath === session.filePath &&
                !runningTab.resumeModelUnconfirmed &&
                runningTab.currentModelRole !== "fallback"
                  ? runningTab.selection?.phase === "bound" &&
                    runningTab.selection.through !== undefined
                    ? runningTab.currentModel
                    : runningTab.selection?.saved?.model
                  : undefined
              const sessionOpen = Boolean(sessionTab)
              const sessionRunning = Boolean(runningTab)
              const sessionThinking = runningTab?.activity === "thinking"
              const deleting = deletingSessionId === session.id
              const launchDisabled = deletingSessionId !== null || launching !== null || !canLaunch

              const submit = () => onSubmitRename(session)
              const keyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
                if (
                  (e.key === "Enter" || e.key === "Escape") &&
                  document.activeElement === e.currentTarget
                ) {
                  actionFocusRef.current = {
                    id: session.id,
                    workspace: selectedWorkspacePath,
                    kind: "rename",
                    origin: e.currentTarget,
                    target: e.currentTarget.closest<HTMLElement>(".session-select"),
                  }
                }
                onRenameKeyDown(e, session)
              }

              return (
                <div
                  key={session.id}
                  ref={(element) => {
                    if (element) sessionRowsRef.current.set(session.id, element)
                    else sessionRowsRef.current.delete(session.id)
                  }}
                  style={{ height: vi.height, display: "flow-root" }}
                >
                  <SessionRow
                    busy={busy}
                    actionsDisabled={deletingSessionId !== null}
                    childrenExpanded={vi.item.expanded}
                    depth={vi.item.depth}
                    deleting={deleting}
                    groupToggleDisabled={filtersActive}
                    lang={lang}
                    launchDisabled={launchDisabled}
                    hasChildren={vi.item.hasChildren}
                    onDelete={(e) => {
                      e.stopPropagation()
                      actionFocusRef.current =
                        e.currentTarget instanceof HTMLButtonElement &&
                        document.activeElement === e.currentTarget
                          ? {
                              id: session.id,
                              workspace: selectedWorkspacePath,
                              kind: "remove",
                              origin: e.currentTarget,
                              target: null,
                            }
                          : null
                      onDeleteSession(session)
                    }}
                    onDoubleLaunch={() => {
                      if (deletingSessionId === null) onLaunchSession(session)
                    }}
                    onKeySelect={(event) => {
                      if (renaming) return
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault()
                        selectSession(session)
                      }
                    }}
                    onToggleChildren={() => {
                      setExpandedSessionIds((current) => {
                        const next = new Set(current)
                        if (next.has(session.id)) next.delete(session.id)
                        else next.add(session.id)
                        return next
                      })
                    }}
                    onCopyToWorkspace={
                      onCopySession
                        ? (event) => {
                            event.stopPropagation()
                            onCopySession(session)
                          }
                        : undefined
                    }
                    onLaunch={() => onLaunchSession(session)}
                    onRenameChange={onRenameValueChange}
                    onRenameKeyDown={keyDown}
                    onSelect={() => selectSession(session)}
                    onStartRename={(e) => {
                      e.stopPropagation()
                      onStartRename(session)
                    }}
                    onSubmitRename={submit}
                    onToggleTitlePin={(event) => {
                      event.stopPropagation()
                      actionFocusRef.current =
                        document.activeElement === event.currentTarget
                          ? {
                              id: session.id,
                              workspace: selectedWorkspacePath,
                              kind: "pin",
                              origin: event.currentTarget,
                              target: null,
                            }
                          : null
                      onToggleTitlePin(session)
                    }}
                    onTranscript={(event) => {
                      event.stopPropagation()
                      onLoadTranscript(session)
                    }}
                    renameValue={renameValue}
                    renaming={renaming}
                    selected={selected}
                    session={session}
                    currentModel={
                      currentModel ?? (runningTab?.requiresLiveSelection ? null : undefined)
                    }
                    modelIsLive={!!currentModel && runningTab?.selection?.phase === "bound"}
                    sessionOpen={sessionOpen}
                    sessionRunning={sessionRunning}
                    sessionThinking={sessionThinking}
                  />
                </div>
              )
            })}
            <div
              aria-hidden="true"
              style={{
                height: Math.max(
                  0,
                  totalHeight -
                    (lastVirtualItem ? lastVirtualItem.offset + lastVirtualItem.height : 0),
                ),
              }}
            />
          </>
        )}

        {!selectedWorkspacePath && (
          <div className="sidebar-empty">
            <Icon name="folder" />
            <strong>{t(lang, "noProject")}</strong>
          </div>
        )}
        {showEmpty && (
          <div className="sidebar-empty" role="status">
            <Icon name={filtersActive ? "search" : "history"} />
            <strong>{filtersActive ? t(lang, "nothingFound") : t(lang, "historyEmpty")}</strong>
            <span>
              {selectedPeriod !== null
                ? t(lang, "tryAnotherDateFilter")
                : selectedModel !== null
                  ? t(lang, "tryAnotherModelFilter")
                  : filtersActive
                    ? t(lang, "tryAnotherQuery")
                    : t(lang, "createFirstSession")}
            </span>
          </div>
        )}
      </div>

      <div className="session-footer" aria-live="polite" aria-atomic="true">
        {search.trim() && selectedPeriod === null && selectedModel === null
          ? t(lang, "sessionModelMatches").replace("{count}", String(matchingSessions.length)) + " "
          : null}
        {t(lang, "sessionCountSummary").replace("{count}", String(workspaceSessionsCount))}
      </div>
    </section>
  )
}
