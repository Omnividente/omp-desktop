import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react"
import type { AddWorktree } from "./ProjectWorktrees"
import { isWaitingForToolApproval } from "./runtimeEvents"
import { CompletedAnswers } from "./CompletedAnswers"
import { TerminalBlockCopyScope } from "./TerminalBlockCopyScope"
import { Icon } from "./Icon"
import { t, type Lang } from "./i18n"
import type { RuntimeHealthStatus } from "./runtimeIncidents"
import { SessionControls } from "./SessionControls"
import { differentResumeProfile, hasKnownResumeCatalogProfile } from "./ompResumeProfile"
import { TerminalMonitorSwap } from "./TerminalMonitorSwap"
import { TerminalView } from "./TerminalView"
import { TerminalTabLabelDialog } from "./TerminalTabLabelDialog"
import { TerminalTabPicker } from "./TerminalTabPicker"
import type { TerminalOutputReader, TerminalOutputHit } from "./terminalOutputSearch"
import type {
  OmpConfigSnapshot,
  PtyExitEvent,
  RuntimeInfo,
  SessionSummary,
  TerminalTab,
  WorkspaceSummary,
} from "./types"
import { closedSessionKey } from "./closedSavedTab"
import { WorkspaceHome } from "./WorkspaceHome"
import type { OpenProjectBookmark } from "./ProjectTranscriptBookmarks"
import type { ProjectPromptTemplateDraft } from "./projectPromptDraft"
import {
  buildSessionTree,
  isSuccessfulTerminalTab,
  latestSessionInTree,
  terminalTabLabel,
} from "./uiUtils"

// Dismissal restores focus to the trigger before a held Enter necessarily stops repeating.
function preventPickerReopen(event: KeyboardEvent<HTMLButtonElement>) {
  if (event.key === "Enter" && event.repeat) event.preventDefault()
}

// Official Oh My Pi 19.6 already supports /effort. This global version check is not
// proof about the launched terminal, so the UI gives only conditional manual help.
function hasManualEffortCommand(version: string | null): boolean {
  const match = /^(?:omp\/|v)?19\.(0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.exec(version?.trim() ?? "")
  return match !== null && Number(match[1]) >= 6
}

interface TerminalWorkspaceProps {
  activeTabId: string | null
  focusRequest: { terminalId: string; sequence: number } | null
  language: Lang
  completedAnswersExpandFill: boolean
  terminalFontFamily: string
  terminalFontSize: number
  launching: string | null
  monitorSwapBlocked?: boolean
  installingDesktopUpdate: boolean
  ompConfig: OmpConfigSnapshot | null
  plainNewSettingsCurrent?: boolean
  runtime: RuntimeInfo
  runtimeStatusByTerminal: Record<string, RuntimeHealthStatus>
  selectedSession: SessionSummary | null
  selectedWorkspace: WorkspaceSummary | null
  tabs: TerminalTab[]
  tabsWithNewAnswers?: ReadonlySet<string>
  workspaceSessions: SessionSummary[]
  onSetTabWorkingLabel?: (terminalId: string, value: string | null) => void
  otherProjectHistory?: ReactNode
  fileJournalSessions?: readonly SessionSummary[]
  nextStepsPanel?: ReactNode
  referenceSessions?: ReactNode
  savedWorkTabs?: ReactNode
  onReorderTabs?: (draggedId: string, targetId: string) => void
  onDiscardSwitchRecovery: (terminalId: string) => void
  onCloseTab: (terminalId: string) => void
  onCloseSuccessfulTabs?: () => void
  onError: (message: string) => void
  onExit: (event: PtyExitEvent) => void
  canSetEffortNow?: (tab: TerminalTab) => boolean
  onFocusActiveTerminal?: (terminalId: string) => void
  onFocusTab: (terminalId: string) => void
  onFocusTerminal: (terminalId: string) => void
  onShowWorkspace: () => void
  onLaunch: (session?: SessionSummary) => void
  onChooseLaunchModel?: () => void
  launchModelChoiceDisabled?: boolean
  onLaunchWithSavedModel?: (session: SessionSummary) => void
  onAddWorktree?: AddWorktree
  onOpenFolder: () => void
  bookmarkSessions?: SessionSummary[]
  onOpenBookmark?: OpenProjectBookmark
  onReadShortcut?: (session: SessionSummary) => void
  transcriptReaderOpen?: boolean
  onCompareSavedAnswers?: () => void
  onOpenProjectPromptDraft?: (template?: ProjectPromptTemplateDraft) => void
  onReconnectWorkspace?: (workspace: WorkspaceSummary) => void
  onReadTranscript: (path: string) => void
  onReady: (terminalId: string) => void
  onReveal: (path: string) => void
  onSendSwitchRecovery: (terminalId: string) => void
  onSwitch: (terminalId: string, model: string, thinking: string | null) => void
  onTogglePrimaryProviderPin: (terminalId: string, pinned: boolean) => void
  tabTitlePinTarget?: (tab: TerminalTab) => SessionSummary | null
  onToggleTitlePin: (tab: TerminalTab) => void
  onSetTabTextSize?: (tabId: string, size: number | undefined) => void
}

function tabIndicator(tab: TerminalTab, health: RuntimeHealthStatus, language: Lang) {
  if (tab.status === "exited") {
    if (tab.success === false)
      return { state: "error", label: t(language, "terminalExitFailure"), icon: "alert" } as const
    if (tab.success === true)
      return { state: "normal", label: t(language, "terminalExitSuccess"), icon: "check" } as const
    return {
      state: "normal",
      label: t(language, "terminalTabPickerStateExited"),
      icon: "terminal",
    } as const
  }
  const state = isWaitingForToolApproval(tab)
    ? "approval"
    : health !== "normal"
      ? health
      : tab.activity === "thinking"
        ? "thinking"
        : "normal"
  return { state, label: t(language, tabIndicatorTitles[state]), icon: "terminal" } as const
}

const tabIndicatorTitles = {
  approval: "sessionApprovalPending",
  error: "sessionErrorTitle",
  fallback: "sessionFallbackTitle",
  thinking: "sessionThinkingTitle",
  normal: "sessionOpenTitle",
} as const

function revealTabHeader(strip: HTMLDivElement, header: HTMLElement) {
  const stripRect = strip.getBoundingClientRect()
  const headerRect = header.getBoundingClientRect()
  const { clientLeft, clientWidth, scrollLeft, scrollWidth } = strip
  if (
    ![
      stripRect.left,
      stripRect.right,
      stripRect.width,
      headerRect.left,
      headerRect.right,
      headerRect.width,
      clientLeft,
      clientWidth,
      scrollLeft,
      scrollWidth,
    ].every(Number.isFinite) ||
    stripRect.width <= 0 ||
    stripRect.right <= stripRect.left ||
    headerRect.width <= 0 ||
    headerRect.right <= headerRect.left ||
    clientLeft < 0 ||
    clientWidth <= 0 ||
    scrollWidth < clientWidth
  )
    return

  const viewportLeft = stripRect.left + clientLeft
  const viewportRight = viewportLeft + clientWidth
  let nextScrollLeft = scrollLeft
  if (headerRect.width > clientWidth || headerRect.left < viewportLeft) {
    nextScrollLeft += headerRect.left - viewportLeft
  } else if (headerRect.right > viewportRight) {
    nextScrollLeft += headerRect.right - viewportRight
  }
  nextScrollLeft = Math.max(0, Math.min(scrollWidth - clientWidth, nextScrollLeft))
  if (Number.isFinite(nextScrollLeft) && nextScrollLeft !== scrollLeft) {
    strip.scrollLeft = nextScrollLeft
  }
}

function setTabStripScroll(strip: HTMLDivElement, left: number) {
  strip.scrollLeft = left
}

const NO_NEW_ANSWER_TABS: ReadonlySet<string> = new Set()

export function TerminalWorkspace({
  activeTabId,
  focusRequest,
  language,
  completedAnswersExpandFill,
  terminalFontFamily,
  terminalFontSize,
  launching,
  installingDesktopUpdate,
  monitorSwapBlocked = false,
  ompConfig,
  plainNewSettingsCurrent,
  runtime,
  runtimeStatusByTerminal,
  selectedSession,
  selectedWorkspace,
  tabs,
  tabsWithNewAnswers = NO_NEW_ANSWER_TABS,
  workspaceSessions,
  otherProjectHistory,
  fileJournalSessions,
  nextStepsPanel,
  referenceSessions,
  savedWorkTabs,
  onDiscardSwitchRecovery,
  onCloseTab,
  onCloseSuccessfulTabs,
  onError,
  onExit,
  canSetEffortNow,
  onFocusActiveTerminal,
  onFocusTab,
  onFocusTerminal,
  onShowWorkspace,
  onLaunch,
  onChooseLaunchModel,
  launchModelChoiceDisabled,
  onLaunchWithSavedModel,
  onAddWorktree,
  onOpenFolder,
  bookmarkSessions,
  onOpenBookmark,
  onReadShortcut,
  transcriptReaderOpen,
  onCompareSavedAnswers,
  onOpenProjectPromptDraft,
  onReconnectWorkspace,
  onReadTranscript,
  onReady,
  onReorderTabs,
  onSetTabWorkingLabel,
  onReveal,
  onSendSwitchRecovery,
  onSwitch,
  onTogglePrimaryProviderPin,
  onToggleTitlePin,
  tabTitlePinTarget,
  onSetTabTextSize,
}: TerminalWorkspaceProps) {
  const [reorderAnnouncement, setReorderAnnouncement] = useState("")
  const keyboardReorderFocusRef = useRef<HTMLButtonElement | null>(null)

  useLayoutEffect(() => {
    const button = keyboardReorderFocusRef.current
    keyboardReorderFocusRef.current = null
    if (
      !button?.isConnected ||
      (document.activeElement !== document.body && document.activeElement !== button)
    )
      return
    if (document.activeElement !== button) button.focus({ preventScroll: true })
    const strip = tabStripRef.current
    const header = button.parentElement
    if (strip && header) revealTabHeader(strip, header)
  }, [tabs])

  // Track committed visits, never infer them from the tab strip's visual order.
  // The workspace overview does not count as a visit.
  const [tabVisits, setTabVisits] = useState<readonly string[]>([])
  const tabsById = useMemo(() => new Map(tabs.map((tab) => [tab.id, tab])), [tabs])
  const activeVisit = activeTabId && tabsById.has(activeTabId) ? activeTabId : null
  const previousVisit = tabVisits.find((id) => id !== activeVisit && tabsById.has(id))
  const previousTab = previousVisit ? tabsById.get(previousVisit) : undefined
  useLayoutEffect(() => {
    setTabVisits((current) => {
      if ((!activeVisit || current[0] === activeVisit) && current.every((id) => tabsById.has(id)))
        return current
      const remaining = current.filter((id) => id !== activeVisit && tabsById.has(id))
      return activeVisit ? [activeVisit, ...remaining] : remaining
    })
  }, [activeVisit, tabsById])

  const [tabPicker, setTabPicker] = useState<"focus" | "monitor" | null>(null)
  const tabPickerOpen = tabPicker !== null
  const [pickedOutput, setPickedOutput] = useState<{
    id: string
    hit: TerminalOutputHit | null
  } | null>(null)
  useLayoutEffect(() => {
    if (
      pickedOutput &&
      (pickedOutput.id !== activeTabId || tabPickerOpen || !tabsById.has(pickedOutput.id))
    )
      setPickedOutput(null)
  }, [activeTabId, pickedOutput, tabPickerOpen, tabsById])
  const tabPickerTriggerRef = useRef<HTMLButtonElement>(null)
  const outputReaders = useRef(new Map<string, TerminalOutputReader>())
  const registerOutputReader = useCallback((id: string, reader: TerminalOutputReader | null) => {
    if (reader) outputReaders.current.set(id, reader)
    else outputReaders.current.delete(id)
  }, [])

  const [editingTabId, setEditingTabId] = useState<string | null>(null)
  const editingTab =
    editingTabId === activeTabId
      ? tabs.find(
          (tab) => tab.id === editingTabId && !tab.switching && !tab.primaryProviderPinPending,
        )
      : undefined
  useLayoutEffect(() => {
    if (editingTabId !== null && (!editingTab || launching !== null || installingDesktopUpdate)) {
      setEditingTabId(null)
    }
  }, [editingTab, editingTabId, installingDesktopUpdate, launching])
  const [monitoredTabId, setMonitoredTabId] = useState<string | null>(null)
  // Keep the existing terminal and attachment mounted. A monitor is just another view state.
  const monitoredTab = tabs.find((tab) => tab.id === monitoredTabId) ?? null
  const activeTab = activeTabId ? (tabsById.get(activeTabId) ?? null) : null
  const monitoring = activeTab !== null && monitoredTab !== null && activeTab.id !== monitoredTab.id
  const monitorCandidates = tabs.filter((tab) => tab.id !== activeTabId)
  const successfulTabCount = tabs.filter(isSuccessfulTerminalTab).length
  const cleanupButtonRef = useRef<HTMLButtonElement>(null)
  const cleanupFocusRef = useRef(false)
  const stageRef = useRef<HTMLElement>(null)
  const homePrimaryActionRef = useRef<HTMLButtonElement>(null)
  const focusOriginRef = useRef<HTMLElement | null>(null)
  const backgroundCloseFocusRef = useRef<{ origin: HTMLButtonElement; index: number } | null>(null)
  const previousTabCountRef = useRef(tabs.length)
  const tabStripRef = useRef<HTMLDivElement>(null)
  const tabViewportWidthRef = useRef<number | null>(null)
  const [tabScroll, setTabScroll] = useState({ left: false, right: false })
  const updateTabScroll = () => {
    const strip = tabStripRef.current
    if (!strip) return
    const left = strip.scrollLeft > 1
    const right = strip.scrollWidth - strip.clientWidth - strip.scrollLeft > 1
    setTabScroll((current) =>
      current.left === left && current.right === right ? current : { left, right },
    )
  }
  const scrollTabs = (direction: number) => {
    const strip = tabStripRef.current
    if (!strip) return
    setTabStripScroll(
      strip,
      Math.max(
        0,
        Math.min(
          strip.scrollWidth - strip.clientWidth,
          strip.scrollLeft + direction * Math.max(1, strip.clientWidth * 0.8),
        ),
      ),
    )
    updateTabScroll()
  }
  useLayoutEffect(updateTabScroll)
  useEffect(() => {
    const strip = tabStripRef.current
    if (!strip) {
      tabViewportWidthRef.current = null
      return
    }
    if (tabViewportWidthRef.current === null) tabViewportWidthRef.current = strip.clientWidth
    const handleResize = () => {
      if (tabStripRef.current !== strip) return
      const width = strip.clientWidth
      // Content/title notifications must not undo manual scrolling. A changed
      // viewport can hide the current header when controls move onto its row.
      if (width !== tabViewportWidthRef.current) {
        tabViewportWidthRef.current = width
        const focused = document.activeElement?.closest<HTMLElement>(
          ".terminal-tab, .new-tab-button",
        )
        const header = focused && strip.contains(focused) ? focused : activeHeaderRef.current
        if (header) revealTabHeader(strip, header)
      }
      updateTabScroll()
    }
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(handleResize)
    observer?.observe(strip)
    for (const child of strip.children) observer?.observe(child)
    window.addEventListener("resize", handleResize)
    return () => {
      observer?.disconnect()
      window.removeEventListener("resize", handleResize)
    }
  }, [tabs])
  const hasTabs = tabs.length > 0
  useEffect(() => {
    const strip = tabStripRef.current
    if (!strip) return
    const onWheel = (event: WheelEvent) => {
      // Keep horizontal trackpad gestures and browser zoom native.
      if (event.ctrlKey || event.metaKey || event.deltaX !== 0 || event.deltaY === 0) return
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? strip.clientWidth : 1
      const next = Math.max(
        0,
        Math.min(strip.scrollWidth - strip.clientWidth, strip.scrollLeft + event.deltaY * unit),
      )
      if (next === strip.scrollLeft || !Number.isFinite(next)) return
      event.preventDefault()
      strip.scrollLeft = next
      updateTabScroll()
    }
    strip.addEventListener("wheel", onWheel, { passive: false })
    return () => strip.removeEventListener("wheel", onWheel)
  }, [hasTabs])
  const activeHeaderRef = useRef<HTMLDivElement>(null)
  const previousActiveTabRef = useRef<string | null>(null)
  const lastRevealSequenceRef = useRef<number | null>(null)

  useEffect(() => {
    if (tabs.length === 0) setTabPicker(null)
    if (!monitoredTab && monitoredTabId !== null) setMonitoredTabId(null)
  }, [tabs.length, monitoredTab, monitoredTabId])

  useLayoutEffect(() => {
    const requested = cleanupFocusRef.current
    cleanupFocusRef.current = false
    if (!requested || successfulTabCount !== 0 || tabs.length === 0) return
    if (
      document.activeElement !== cleanupButtonRef.current &&
      document.activeElement !== document.body
    )
      return
    const target =
      activeHeaderRef.current?.querySelector<HTMLButtonElement>("button") ??
      tabStripRef.current?.querySelector<HTMLButtonElement>("button")
    target?.focus({ preventScroll: true })
  }, [successfulTabCount, tabs])

  useLayoutEffect(() => {
    const selectionChanged = previousActiveTabRef.current !== activeTabId
    previousActiveTabRef.current = activeTabId
    const sequence = focusRequest?.sequence
    const newerRequest =
      sequence !== undefined &&
      Number.isFinite(sequence) &&
      (lastRevealSequenceRef.current === null || sequence > lastRevealSequenceRef.current)
    if (newerRequest) lastRevealSequenceRef.current = sequence
    if (!selectionChanged && !(newerRequest && focusRequest?.terminalId === activeTabId)) return

    const strip = tabStripRef.current
    const header = activeHeaderRef.current
    if (!activeTabId || !strip || !header) return
    revealTabHeader(strip, header)
  }, [activeTabId, focusRequest?.terminalId, focusRequest?.sequence])

  useEffect(() => {
    const cancelFocusRestoration = (event: Event) => {
      const pendingClose = backgroundCloseFocusRef.current
      if (
        pendingClose &&
        event.type === "pointerdown" &&
        event.target instanceof Node &&
        !pendingClose.origin.contains(event.target)
      ) {
        backgroundCloseFocusRef.current = null
      }
      if (
        !focusOriginRef.current ||
        !(event.target instanceof Node) ||
        stageRef.current?.contains(event.target)
      )
        return
      // Native dialogs and removed controls can leave focus on the body.
      // An actual outside focus target or pointer action cancels restoration.
      if (event.type === "focusin" && event.target === document.body) return
      focusOriginRef.current = null
    }
    document.addEventListener("focusin", cancelFocusRestoration)
    document.addEventListener("pointerdown", cancelFocusRestoration)
    return () => {
      document.removeEventListener("focusin", cancelFocusRestoration)
      document.removeEventListener("pointerdown", cancelFocusRestoration)
    }
  }, [])

  useLayoutEffect(() => {
    const pending = backgroundCloseFocusRef.current
    if (!pending || pending.origin.isConnected) return
    backgroundCloseFocusRef.current = null
    if (
      tabs.length === 0 ||
      focusOriginRef.current !== pending.origin ||
      (document.activeElement !== document.body && document.activeElement !== pending.origin)
    )
      return
    // Closing an inactive tab must not activate another terminal or strand keyboard focus.
    const headers = tabStripRef.current?.querySelectorAll<HTMLButtonElement>(
      ".terminal-tab > button:first-child",
    )
    const target = headers?.[Math.min(pending.index, headers.length - 1)]
    target?.focus({ preventScroll: true })
    if (target?.parentElement && tabStripRef.current) {
      revealTabHeader(tabStripRef.current, target.parentElement)
    }
  }, [tabs])

  useLayoutEffect(() => {
    const hadTabs = previousTabCountRef.current > 0
    previousTabCountRef.current = tabs.length
    if (!hadTabs || tabs.length !== 0) return
    const origin = focusOriginRef.current
    focusOriginRef.current = null
    if (
      !origin ||
      origin.isConnected ||
      (document.activeElement !== document.body && document.activeElement !== origin)
    )
      return
    const primary = homePrimaryActionRef.current
    const target =
      primary && !primary.disabled
        ? primary
        : stageRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")
    target?.focus({ preventScroll: true })
  }, [tabs.length])

  const homeSessions = useMemo(
    () =>
      buildSessionTree(workspaceSessions, runtime.platform).map((group) =>
        latestSessionInTree(group),
      ),
    [runtime.platform, workspaceSessions],
  )

  if (tabs.length === 0) {
    return (
      <main
        aria-label={t(language, "workspaceRegion")}
        className="main-stage"
        id="workspace-main"
        ref={stageRef}
        tabIndex={-1}
      >
        <WorkspaceHome
          onError={onError}
          lang={language}
          primaryActionRef={homePrimaryActionRef}
          launching={launching}
          onLaunch={onLaunch}
          onChooseLaunchModel={onChooseLaunchModel}
          launchModelChoiceDisabled={launchModelChoiceDisabled}
          models={ompConfig?.models}
          plainNewSettings={plainNewSettingsCurrent ? ompConfig : null}
          onLaunchWithSavedModel={onLaunchWithSavedModel}
          onAddWorktree={onAddWorktree}
          onOpenFolder={onOpenFolder}
          onCompareSavedAnswers={onCompareSavedAnswers}
          onOpenProjectPromptDraft={onOpenProjectPromptDraft}
          onReconnectWorkspace={onReconnectWorkspace}
          onReadTranscript={onReadTranscript}
          onOpenBookmark={onOpenBookmark}
          onReadShortcut={onReadShortcut}
          shortcutSessions={workspaceSessions}
          transcriptReaderOpen={transcriptReaderOpen}
          bookmarkSessions={bookmarkSessions}
          onReveal={onReveal}
          runtime={runtime}
          selectedSession={selectedSession}
          fileJournalSessions={fileJournalSessions}
          sessions={homeSessions}
          otherProjectHistory={otherProjectHistory}
          nextStepsPanel={nextStepsPanel}
          referenceSessions={referenceSessions}
          savedWorkTabs={savedWorkTabs}
          workspace={selectedWorkspace}
        />
      </main>
    )
  }

  const activeRuntimeStatus = activeTab
    ? (runtimeStatusByTerminal[activeTab.id] ?? "normal")
    : "normal"
  const outputReveal = pickedOutput?.id === activeTabId ? pickedOutput : null
  const outputRevealLabel = outputReveal?.hit
    ? t(language, "terminalOutputReveal").replace("{row}", String(outputReveal.hit.row))
    : t(language, "terminalTabPickerOutputChanged")
  return (
    <main
      aria-label={t(language, "workspaceRegion")}
      className="main-stage"
      id="workspace-main"
      tabIndex={-1}
      onFocusCapture={(event) => {
        focusOriginRef.current = event.target
      }}
      ref={stageRef}
    >
      <div
        className="terminal-workspace"
        onKeyDownCapture={(event) => {
          const trigger = tabPickerTriggerRef.current
          if (
            !trigger ||
            tabPickerOpen ||
            event.defaultPrevented ||
            event.nativeEvent.isComposing ||
            event.keyCode === 229 ||
            event.key !== "F6" ||
            !event.ctrlKey ||
            !event.shiftKey ||
            event.altKey ||
            event.metaKey ||
            !(event.target as HTMLElement).matches(
              ".terminal-pane.is-active textarea.xterm-helper-textarea",
            ) ||
            document.querySelector('[aria-modal="true"]')
          ) {
            return
          }
          event.preventDefault()
          event.stopPropagation()
          trigger.focus()
        }}
      >
        <div className="terminal-tabs">
          <span aria-live="polite" aria-atomic="true" className="sr-only">
            {reorderAnnouncement}
          </span>
          <button
            aria-label={t(language, "workspaceOverview")}
            aria-pressed={activeTabId === null}
            className="workspace-overview-button"
            disabled={launching !== null || installingDesktopUpdate}
            onClick={onShowWorkspace}
            title={t(language, "workspaceOverview")}
            type="button"
          >
            <Icon name="folder" size={15} />
            <span>{t(language, "workspaceOverview")}</span>
          </button>
          <div className="terminal-tabs-navigation">
            <button
              type="button"
              className="terminal-tabs-arrow is-left"
              aria-label={t(language, "scrollTabsLeft")}
              title={t(language, "scrollTabsLeft")}
              disabled={!tabScroll.left}
              onClick={() => scrollTabs(-1)}
            >
              <Icon name="chevron" size={14} />
            </button>
            <div
              className="terminal-tabs-scroll"
              ref={tabStripRef}
              onScroll={updateTabScroll}
              onFocusCapture={(event) => {
                const strip = tabStripRef.current
                const header = event.target.closest<HTMLElement>(".terminal-tab, .new-tab-button")
                if (strip && header) revealTabHeader(strip, header)
                updateTabScroll()
              }}
            >
              {tabs.map((tab, index) => {
                const titleTarget = tab.sessionPath ? tabTitlePinTarget?.(tab) : null
                const exited = tab.status === "exited"
                const runtimeStatus = exited
                  ? "normal"
                  : (runtimeStatusByTerminal[tab.id] ?? "normal")
                const hasNewAnswer = tabsWithNewAnswers.has(tab.id)
                const {
                  state: visualStatus,
                  label: accessibleStatus,
                  icon,
                } = tabIndicator(tab, runtimeStatus, language)

                return (
                  <div
                    className={`terminal-tab${tab.id === activeTabId ? " is-active" : ""} is-${exited ? "exited" : tab.activity} is-runtime-${runtimeStatus}`}
                    draggable
                    key={tab.id}
                    ref={tab.id === activeTabId ? activeHeaderRef : null}
                    onDragOver={(event) => event.preventDefault()}
                    onDragStart={(event) => {
                      event.dataTransfer.setData("text/plain", tab.id)
                    }}
                    onDrop={(event) => {
                      event.preventDefault()
                      const draggedId = event.dataTransfer.getData("text/plain")
                      if (draggedId && draggedId !== tab.id) {
                        onReorderTabs?.(draggedId, tab.id)
                      }
                    }}
                  >
                    <button
                      aria-label={`${terminalTabLabel(tab)} — ${accessibleStatus}${hasNewAnswer ? ` · ${t(language, "terminalNewAnswer")}` : ""}`}
                      aria-keyshortcuts={
                        onReorderTabs ? "Alt+Shift+ArrowLeft Alt+Shift+ArrowRight" : undefined
                      }
                      onClick={() => onFocusTab(tab.id)}
                      onKeyDown={(event) => {
                        if (
                          !onReorderTabs ||
                          event.defaultPrevented ||
                          event.nativeEvent.isComposing ||
                          event.nativeEvent.keyCode === 229 ||
                          !event.altKey ||
                          !event.shiftKey ||
                          event.ctrlKey ||
                          event.metaKey ||
                          (event.key !== "ArrowLeft" && event.key !== "ArrowRight")
                        )
                          return
                        event.preventDefault()
                        event.stopPropagation()
                        const nextIndex = index + (event.key === "ArrowLeft" ? -1 : 1)
                        const target = tabs[nextIndex]
                        if (!target) return
                        keyboardReorderFocusRef.current = event.currentTarget
                        onReorderTabs(tab.id, target.id)
                        setReorderAnnouncement(
                          t(language, "tabReordered")
                            .replace("{position}", String(nextIndex + 1))
                            .replace("{count}", String(tabs.length))
                            .replace("{title}", () => terminalTabLabel(tab)),
                        )
                      }}
                      title={
                        onReorderTabs
                          ? accessibleStatus + ". " + t(language, "tabReorderHint")
                          : accessibleStatus
                      }
                      type="button"
                    >
                      <span className={`status-dot is-${tab.status} is-${visualStatus}`} />
                      <Icon name={icon} size={14} />
                      <span className="terminal-tab-label" title={tab.workingLabel}>
                        {terminalTabLabel(tab)}
                      </span>
                      {hasNewAnswer && (
                        <span
                          aria-hidden="true"
                          className="terminal-tab-new-answer"
                          title={t(language, "terminalNewAnswer")}
                        >
                          <Icon name="check" size={11} />
                        </span>
                      )}
                      {visualStatus === "approval" && (
                        <span aria-live="polite" className="terminal-tab-approval">
                          {t(language, "sessionApprovalShort")}
                        </span>
                      )}
                      {visualStatus === "thinking" && (
                        <span aria-live="polite" className="terminal-tab-thinking">
                          <span className="thinking-pulse" />
                          {t(language, "thinkingShort")}
                        </span>
                      )}
                      {!exited && visualStatus === "error" && (
                        <span aria-live="assertive" className="terminal-tab-error">
                          {t(language, "sessionErrorShort")}
                        </span>
                      )}
                      {visualStatus === "fallback" && (
                        <span aria-live="polite" className="terminal-tab-fallback">
                          {t(language, "fallbackActive")}
                        </span>
                      )}
                    </button>
                    {tab.sessionPath && (
                      <button
                        aria-pressed={tab.pinnedTitle !== null}
                        className={`tab-pin${tab.pinnedTitle ? " is-pinned" : ""}`}
                        key={titleTarget ? closedSessionKey(titleTarget) : "unavailable"}
                        disabled={!titleTarget || tab.switching || tab.primaryProviderPinPending}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" && event.repeat) event.preventDefault()
                        }}
                        onClick={() => onToggleTitlePin(tab)}
                        title={t(
                          language,
                          !titleTarget
                            ? "tabTitlePinUnavailable"
                            : tab.pinnedTitle
                              ? "unpinSessionTitle"
                              : "pinSessionTitle",
                        )}
                        type="button"
                      >
                        <Icon name="pin" size={12} />
                      </button>
                    )}
                    <button
                      className="tab-close"
                      disabled={tab.switching || tab.primaryProviderPinPending}
                      onClick={(event) => {
                        backgroundCloseFocusRef.current =
                          tab.id !== activeTabId && document.activeElement === event.currentTarget
                            ? { origin: event.currentTarget, index }
                            : null
                        onCloseTab(tab.id)
                      }}
                      title={
                        tab.status === "running"
                          ? t(language, "stopAndClose")
                          : t(language, "close")
                      }
                      type="button"
                    >
                      <Icon name="close" size={13} />
                    </button>
                  </div>
                )
              })}
              <button
                className="new-tab-button"
                disabled={!selectedWorkspace || !runtime.ompAvailable || launching !== null}
                onClick={() => onLaunch()}
                title={t(language, "btnNewSession")}
                type="button"
              >
                <Icon name="plus" size={15} />
              </button>
            </div>
            <button
              type="button"
              className="terminal-tabs-arrow"
              aria-label={t(language, "scrollTabsRight")}
              title={t(language, "scrollTabsRight")}
              disabled={!tabScroll.right}
              onClick={() => scrollTabs(1)}
            >
              <Icon name="chevron" size={14} />
            </button>
          </div>
          <div className="terminal-tabs-actions terminal-tab-tools">
            {tabs.length > 1 && (
              <button
                aria-label={t(language, "terminalPreviousTab")}
                className="terminal-previous-tab"
                disabled={!previousTab || launching !== null || installingDesktopUpdate}
                onClick={(event) => {
                  if (!previousTab) return
                  // Some WebViews do not focus buttons on pointer activation.
                  // Keep subsequent Enter/Space on this toggle, not in the PTY.
                  event.currentTarget.focus({ preventScroll: true })
                  onFocusTab(previousTab.id)
                }}
                title={
                  previousTab
                    ? t(language, "terminalPreviousTabTarget").replace("{title}", () =>
                        terminalTabLabel(previousTab),
                      )
                    : t(language, "terminalPreviousTab")
                }
                type="button"
              >
                <Icon name="history" size={15} />
              </button>
            )}
            <button
              aria-expanded={tabPicker === "focus"}
              aria-keyshortcuts="Control+Shift+F6"
              ref={tabPickerTriggerRef}
              aria-haspopup="dialog"
              aria-label={
                tabsWithNewAnswers.size > 0
                  ? `${t(language, "terminalTabPickerTitle")} · ${t(language, "terminalNewAnswerTabs").replace("{count}", String(tabsWithNewAnswers.size))}`
                  : t(language, "terminalTabPickerTitle")
              }
              className={`terminal-tab-picker-trigger${tabsWithNewAnswers.size ? " has-new-answers" : ""}`}
              onClick={() => setTabPicker("focus")}
              onKeyDown={preventPickerReopen}
              title={t(language, "terminalTabPickerTitle")}
              type="button"
            >
              <Icon name="search" size={15} />
              {tabsWithNewAnswers.size > 0 && (
                <span aria-hidden="true" className="new-answer-dot" />
              )}
            </button>
            {/* Keep this slot out of the wrapping metadata row. Its presence and
                width must not depend on a hit (or on its invalidation). */}
            <div className="terminal-output-slot">
              {outputReveal && (
                <>
                  <button
                    className="terminal-output-reveal"
                    type="button"
                    aria-disabled={!outputReveal.hit}
                    aria-label={outputRevealLabel}
                    title={outputRevealLabel}
                    onClick={(event) => {
                      event.currentTarget.focus({ preventScroll: true })
                      if (outputReveal.hit && !outputReveal.hit.reveal?.())
                        setPickedOutput({ id: outputReveal.id, hit: null })
                    }}
                  >
                    <Icon name={outputReveal.hit ? "arrow" : "alert"} size={15} />
                    <span className="terminal-output-short">
                      {outputReveal.hit
                        ? t(language, "terminalOutputRevealShort").replace(
                            "{row}",
                            String(outputReveal.hit.row),
                          )
                        : t(language, "terminalOutputStaleShort")}
                    </span>
                  </button>
                  <span className="terminal-output-focus-hint" aria-hidden="true">
                    {outputRevealLabel}
                  </span>
                </>
              )}
              <span className="sr-only" role="status" aria-atomic="true">
                {outputReveal && !outputReveal.hit ? outputRevealLabel : ""}
              </span>
            </div>
            {activeTab && onSetTabWorkingLabel && (
              <button
                aria-label={t(language, "terminalTabWorkingLabelTitle")}
                aria-haspopup="dialog"
                className="terminal-tab-label-trigger"
                disabled={Boolean(
                  launching !== null ||
                  installingDesktopUpdate ||
                  activeTab.switching ||
                  activeTab.primaryProviderPinPending,
                )}
                onClick={(event) => {
                  if (document.querySelector('[aria-modal="true"]')) return
                  event.currentTarget.focus({ preventScroll: true })
                  setEditingTabId(activeTab.id)
                }}
                title={t(language, "terminalTabWorkingLabelTitle")}
                type="button"
              >
                <Icon name="edit" size={15} />
              </button>
            )}
            <button
              aria-expanded={monitoredTab ? undefined : tabPicker === "monitor"}
              onKeyDown={preventPickerReopen}
              aria-haspopup={monitoredTab ? undefined : "dialog"}
              aria-label={t(
                language,
                monitoredTab ? "terminalMonitorClear" : "terminalMonitorPick",
              )}
              className={`terminal-tab-picker-trigger terminal-monitor-trigger${monitoredTab ? " is-set" : ""}`}
              disabled={
                launching !== null ||
                installingDesktopUpdate ||
                (!monitoredTab && (!activeTab || monitorCandidates.length === 0))
              }
              onClick={(event) => {
                if (document.querySelector('[aria-modal="true"]')) return
                if (monitoredTab) setMonitoredTabId(null)
                else {
                  // Native pointer activation doesn't always focus a button (e.g. WebKit).
                  event.currentTarget.focus({ preventScroll: true })
                  setTabPicker("monitor")
                }
              }}
              title={t(language, monitoredTab ? "terminalMonitorClear" : "terminalMonitorPick")}
              type="button"
            >
              <Icon name="split" size={15} />
            </button>
            {onCloseSuccessfulTabs && (
              <button
                aria-label={t(language, "closeSuccessfulTabs").replace(
                  "{count}",
                  String(successfulTabCount),
                )}
                className="button secondary close-successful-tabs"
                disabled={successfulTabCount === 0}
                onClick={(event) => {
                  cleanupFocusRef.current = document.activeElement === event.currentTarget
                  onCloseSuccessfulTabs()
                }}
                ref={cleanupButtonRef}
                title={
                  t(language, "closeSuccessfulTabs").replace(
                    "{count}",
                    String(successfulTabCount),
                  ) +
                  ". " +
                  t(language, "closeSuccessfulTabsHint")
                }
                type="button"
              >
                <Icon name="close" size={14} />
                <span aria-hidden="true">{successfulTabCount}</span>
              </button>
            )}
          </div>
          <div className="terminal-meta">
            {activeTab && (
              <SessionControls
                canSetEffortNow={canSetEffortNow}
                effortLaunchBlocked={launching !== null || !runtime.ompAvailable}
                lang={language}
                installingDesktopUpdate={installingDesktopUpdate}
                ompConfig={ompConfig}
                onDiscardSwitchRecovery={onDiscardSwitchRecovery}
                onFocusTerminal={
                  launching === null &&
                  runtime.ompAvailable &&
                  hasManualEffortCommand(runtime.ompVersion) &&
                  hasKnownResumeCatalogProfile(
                    ompConfig?.resumeProfileScope,
                    activeTab.sessionPath,
                    runtime.platform,
                  )
                    ? onFocusActiveTerminal
                    : undefined
                }
                onSendSwitchRecovery={onSendSwitchRecovery}
                onSwitch={onSwitch}
                onTogglePrimaryProviderPin={onTogglePrimaryProviderPin}
                runtimeStatus={activeRuntimeStatus}
                tab={activeTab}
                otherProfile={differentResumeProfile(
                  ompConfig?.resumeProfileScope,
                  activeTab.sessionPath,
                  runtime.platform,
                )}
              />
            )}
            {activeTab && (
              <button
                className="button secondary"
                disabled={activeTab.sessionPath === null || activeTab.switching}
                onClick={() => {
                  if (activeTab.sessionPath !== null) onReadTranscript(activeTab.sessionPath)
                }}
                title={t(language, "transcriptReadHint")}
                type="button"
              >
                <Icon name="history" size={14} />
                {t(language, "transcriptRead")}
              </button>
            )}
            {activeTab && onSetTabTextSize && (
              <select
                aria-label={t(language, "terminalTabTextSize")}
                className="terminal-tab-text-size"
                disabled={
                  launching !== null || activeTab.switching || activeTab.primaryProviderPinPending
                }
                key={activeTab.id}
                onChange={(event) => {
                  const value = event.currentTarget.value
                  const size = Number(value)
                  if (value !== "" && (!Number.isInteger(size) || size < 8 || size > 32)) return
                  onSetTabTextSize(activeTab.id, value === "" ? undefined : size)
                }}
                title={t(language, "terminalTabTextSize")}
                value={activeTab.textSizeOverride ?? ""}
              >
                <option value="">
                  {t(language, "terminalTabTextDefault").replace(
                    "{size}",
                    String(terminalFontSize),
                  )}
                </option>
                {Array.from({ length: 25 }, (_, index) => index + 8).map((size) => (
                  <option key={size} value={size}>
                    {size} px
                  </option>
                ))}
              </select>
            )}
            {activeTab?.processId && <span>PID {activeTab.processId}</span>}
          </div>
        </div>
        <div className={`terminal-stack${monitoring ? " is-monitoring" : ""}`}>
          {tabs.map((tab) => {
            const isMonitored = monitoring && tab.id === monitoredTabId
            return (
              <div
                className={`terminal-pane${tab.id === activeTabId ? " is-active" : ""}${isMonitored ? " is-monitor" : ""}`}
                key={tab.id}
                role={isMonitored ? "region" : undefined}
                aria-label={
                  isMonitored
                    ? `${t(language, "terminalMonitorReadOnly")}: ${terminalTabLabel(tab)}`
                    : undefined
                }
              >
                {isMonitored && (
                  <div className="terminal-monitor-caption" title={tab.cwd}>
                    <span>{t(language, "terminalMonitorReadOnly")}</span>
                    <strong>{terminalTabLabel(tab)}</strong>
                    <TerminalMonitorSwap
                      key={activeTab.id}
                      activeTitle={terminalTabLabel(activeTab)}
                      disabled={
                        monitorSwapBlocked ||
                        launching !== null ||
                        installingDesktopUpdate ||
                        tab.switching ||
                        activeTab.switching ||
                        tab.primaryProviderPinPending ||
                        activeTab.primaryProviderPinPending
                      }
                      language={language}
                      onSwap={() => {
                        setMonitoredTabId(activeTab.id)
                        onFocusTerminal(tab.id)
                      }}
                    />
                  </div>
                )}
                <TerminalBlockCopyScope>
                  {tab.kind === "agent" && tab.sessionPath && (
                    <CompletedAnswers
                      key={tab.sessionPath}
                      active={tab.id === activeTabId}
                      busy={
                        tab.status === "running" && (tab.activity === "thinking" || tab.switching)
                      }
                      version={tab.completedResponseVersion ?? 0}
                      expandFill={completedAnswersExpandFill}
                      sessionPath={tab.sessionPath}
                      lang={language}
                      onError={onError}
                    />
                  )}
                  <div className="terminal-pane-console" inert={isMonitored || undefined}>
                    <TerminalView
                      active={tab.id === activeTabId}
                      monitoring={isMonitored}
                      focusRequestSequence={
                        focusRequest?.terminalId === tab.id ? focusRequest.sequence : 0
                      }
                      language={language}
                      platform={runtime.platform}
                      terminalFontFamily={terminalFontFamily}
                      terminalFontSize={tab.textSizeOverride ?? terminalFontSize}
                      onError={onError}
                      onExit={onExit}
                      onReady={onReady}
                      registerOutputReader={registerOutputReader}
                      tab={tab}
                    />
                  </div>
                </TerminalBlockCopyScope>
              </div>
            )
          })}
          {activeTabId === null && (
            <WorkspaceHome
              lang={language}
              primaryActionRef={homePrimaryActionRef}
              launching={launching}
              onLaunch={onLaunch}
              onChooseLaunchModel={onChooseLaunchModel}
              launchModelChoiceDisabled={launchModelChoiceDisabled}
              models={ompConfig?.models}
              plainNewSettings={plainNewSettingsCurrent ? ompConfig : null}
              onLaunchWithSavedModel={onLaunchWithSavedModel}
              onAddWorktree={onAddWorktree}
              onOpenFolder={onOpenFolder}
              onCompareSavedAnswers={onCompareSavedAnswers}
              onOpenProjectPromptDraft={onOpenProjectPromptDraft}
              onReconnectWorkspace={onReconnectWorkspace}
              onReadTranscript={onReadTranscript}
              onOpenBookmark={onOpenBookmark}
              onReadShortcut={onReadShortcut}
              shortcutSessions={workspaceSessions}
              transcriptReaderOpen={transcriptReaderOpen}
              bookmarkSessions={bookmarkSessions}
              onError={onError}
              onReveal={onReveal}
              runtime={runtime}
              selectedSession={selectedSession}
              fileJournalSessions={fileJournalSessions}
              sessions={homeSessions}
              otherProjectHistory={otherProjectHistory}
              nextStepsPanel={nextStepsPanel}
              referenceSessions={referenceSessions}
              savedWorkTabs={savedWorkTabs}
              workspace={selectedWorkspace}
            />
          )}
        </div>
      </div>
      {editingTab && launching === null && !installingDesktopUpdate && onSetTabWorkingLabel && (
        <TerminalTabLabelDialog
          key={editingTab.id}
          language={language}
          onClose={() => setEditingTabId(null)}
          onSave={(value) => {
            onSetTabWorkingLabel(editingTab.id, value)
            setEditingTabId(null)
          }}
          tab={editingTab}
        />
      )}
      {tabPickerOpen && (
        <TerminalTabPicker
          activeTabId={activeTabId}
          language={language}
          platform={runtime.platform}
          monitoring={tabPicker === "monitor"}
          onClose={() => setTabPicker(null)}
          onSelect={(terminalId, hit) => {
            setPickedOutput(tabPicker === "focus" && hit?.reveal ? { id: terminalId, hit } : null)
            setTabPicker(null)
            if (tabPicker === "focus") onFocusTerminal(terminalId)
            else if (activeTab && monitorCandidates.some((tab) => tab.id === terminalId))
              setMonitoredTabId(terminalId)
          }}
          runtimeStatusByTerminal={runtimeStatusByTerminal}
          readTerminalOutput={(id, needle, locale) =>
            outputReaders.current.get(id)?.(needle, locale) ?? { status: "unavailable" }
          }
          stripTabs={tabs}
          tabs={tabPicker === "monitor" ? monitorCandidates : tabs}
          tabsWithNewAnswers={tabsWithNewAnswers}
        />
      )}
    </main>
  )
}
