import {
  type KeyboardEvent as ReactKeyboardEvent,
  useEffect,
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
import { filterSessionsByModel, sessionModelOptions } from "./sessionModelFilter"
import {
  type FlattenedSessionTreeItem,
  buildSessionTree,
  filterSessionTree,
  flattenSessionTree,
  sessionGroupExpansionIds,
  tabMatchesSession,
} from "./uiUtils"

const sessionItemKey = (item: FlattenedSessionTreeItem): string => item.session.id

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
  allSessions,
  lang,
  visibleSessions,
  workspaceSessionsCount,
  search,
  onSearchChange,
  onClearSearch,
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
}: SessionListProps) {
  const listRef = useRef<HTMLDivElement>(null)
  const nativePinsButtonRef = useRef<HTMLButtonElement>(null)
  const nativePinScrollRef = useRef<{ request: NativePinLocateRequest; tries: number } | null>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const sessionRowsRef = useRef(new Map<string, HTMLDivElement>())
  const searchSelectionRef = useRef<{
    id: string
    workspace: string | null
    origin: HTMLElement
    restoreFocus: boolean
  } | null>(null)
  const actionFocusRef = useRef<{
    id: string
    workspace: string | null
    kind: "remove" | "pin" | "rename" | "renamed"
    origin: Element
    target: HTMLElement | null
  } | null>(null)
  const [modelFilter, setModelFilter] = useState<{
    workspace: string | null
    model: string | null
  }>({ workspace: selectedWorkspacePath, model: null })
  const selectedModel = modelFilter.workspace === selectedWorkspacePath ? modelFilter.model : null
  const models = useMemo(
    () => sessionModelOptions(allSessions, selectedModel),
    [allSessions, selectedModel],
  )
  const matchingSessions = useMemo(
    () => filterSessionsByModel(visibleSessions, selectedModel),
    [visibleSessions, selectedModel],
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
  const filtersActive = search.trim().length > 0 || selectedModel !== null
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
    setModelFilter({ workspace: selectedWorkspacePath, model: null })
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

  // Session cards are fixed-height in App.css: 55px row + 2px separation.
  const { virtualItems, totalHeight, scrollToIndex } = useVirtualList(flattenedSessions, listRef, {
    estimatedRowHeight: 57,
    overscan: 8,
    getItemKey: sessionItemKey,
  })
  const lastVirtualItem = virtualItems.at(-1)

  // Selection clears text in App and the local model filter. Reveal the result once, rather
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
          }
        : null
    if (filtersActive) {
      const ancestors = sessionGroupExpansionIds(sessionTree, session.id)
      setExpandedSessionIds((current) => new Set([...current, ...ancestors]))
    }
    setModelFilter({ workspace: selectedWorkspacePath, model: null })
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
    if (selectedModel !== null) {
      setModelFilter({ workspace: selectedWorkspacePath, model: null })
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
    selectedWorkspacePath,
    allSessions,
    search,
    selectedModel,
    sessionTree,
    expandedSessionIds,
    flattenedSessions,
    virtualItems,
    scrollToIndex,
  ])

  const showEmpty = Boolean(selectedWorkspacePath) && flattenedSessions.length === 0

  return (
    <section className="project-sessions">
      <div className="session-header">
        <div className="session-project-row">
          <div>
            <span className="eyebrow">{t(lang, "sessions")}</span>
            <h2>{selectedWorkspaceName ?? t(lang, "noProject")}</h2>
          </div>
          <div className="session-header-actions">
            {selectedWorkspacePath && (
              <>
                {onOpenNativePins && (
                  <button
                    aria-label={t(lang, "nativeSessionPins")}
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
                  <Icon name="plus" size={15} />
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
        <button
          className="button primary new-session-button"
          disabled={!selectedWorkspacePath || launching !== null || !canLaunch}
          onClick={onNewSession}
          type="button"
        >
          <Icon name="plus" size={16} />
          {launching === "new" ? t(lang, "launching") : t(lang, "btnNewSession")}
        </button>
        <label className="search-box">
          <Icon name="search" size={15} />
          <input
            ref={searchInputRef}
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
        </label>
        <label className="session-model-filter">
          <span>{t(lang, "sessionModelFilter")}</span>
          <select
            disabled={!selectedWorkspacePath}
            value={selectedModel === null ? "all" : JSON.stringify(selectedModel)}
            onChange={(event) => {
              searchSelectionRef.current = null
              setModelFilter({
                workspace: selectedWorkspacePath,
                model: event.target.value === "all" ? null : JSON.parse(event.target.value),
              })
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
        {selectedModel !== null && (
          <p className="session-filter-summary" role="status">
            {t(lang, "sessionModelMatches").replace("{count}", String(matchingSessions.length))}{" "}
            {t(lang, "sessionModelFilterHelp")}
          </p>
        )}
        {sessionGroupIds.length > 0 && (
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

        {showEmpty && (
          <div className="sidebar-empty">
            <Icon name={filtersActive ? "search" : "history"} />
            <strong>{filtersActive ? t(lang, "nothingFound") : t(lang, "historyEmpty")}</strong>
            <span>
              {selectedModel !== null
                ? t(lang, "tryAnotherModelFilter")
                : filtersActive
                  ? t(lang, "tryAnotherQuery")
                  : t(lang, "createFirstSession")}
            </span>
          </div>
        )}
      </div>

      <div className="session-footer">
        <span>
          {workspaceSessionsCount} {t(lang, "sessions").toLowerCase()}
        </span>
        <small>{t(lang, "jsonlNative")}</small>
      </div>
    </section>
  )
}
