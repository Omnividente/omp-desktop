import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { CompletedAnswers } from "./CompletedAnswers"
import { Icon } from "./Icon"
import { t, type Lang } from "./i18n"
import type { RuntimeHealthStatus } from "./runtimeIncidents"
import { SessionControls } from "./SessionControls"
import { TerminalView } from "./TerminalView"
import { TerminalTabPicker } from "./TerminalTabPicker"
import type {
  OmpConfigSnapshot,
  PtyExitEvent,
  RuntimeInfo,
  SessionSummary,
  TerminalTab,
  WorkspaceSummary,
} from "./types"
import { WorkspaceHome } from "./WorkspaceHome"
import { buildSessionTree, isSuccessfulTerminalTab, latestSessionInTree } from "./uiUtils"

interface TerminalWorkspaceProps {
  activeTabId: string | null
  focusRequest: { terminalId: string; sequence: number } | null
  language: Lang
  terminalFontFamily: string
  terminalFontSize: number
  launching: string | null
  installingDesktopUpdate: boolean
  ompConfig: OmpConfigSnapshot | null
  runtime: RuntimeInfo
  runtimeStatusByTerminal: Record<string, RuntimeHealthStatus>
  selectedSession: SessionSummary | null
  selectedWorkspace: WorkspaceSummary | null
  tabs: TerminalTab[]
  workspaceSessions: SessionSummary[]
  onReorderTabs?: (draggedId: string, targetId: string) => void
  onDiscardSwitchRecovery: (terminalId: string) => void
  onCloseTab: (terminalId: string) => void
  onCloseSuccessfulTabs?: () => void
  onError: (message: string) => void
  onExit: (event: PtyExitEvent) => void
  onFocusTab: (terminalId: string) => void
  onFocusTerminal: (terminalId: string) => void
  onShowWorkspace: () => void
  onLaunch: (session?: SessionSummary) => void
  onOpenFolder: () => void
  onReadTranscript: (path: string) => void
  onReady: (terminalId: string) => void
  onReveal: (path: string) => void
  onSendSwitchRecovery: (terminalId: string) => void
  onSwitch: (terminalId: string, model: string, thinking: string | null) => void
  onTogglePrimaryProviderPin: (terminalId: string, pinned: boolean) => void
  onToggleTitlePin: (tab: TerminalTab) => void
}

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

export function TerminalWorkspace({
  activeTabId,
  focusRequest,
  language,
  terminalFontFamily,
  terminalFontSize,
  launching,
  installingDesktopUpdate,
  ompConfig,
  runtime,
  runtimeStatusByTerminal,
  selectedSession,
  selectedWorkspace,
  tabs,
  workspaceSessions,
  onDiscardSwitchRecovery,
  onCloseTab,
  onCloseSuccessfulTabs,
  onError,
  onExit,
  onFocusTab,
  onFocusTerminal,
  onShowWorkspace,
  onLaunch,
  onOpenFolder,
  onReadTranscript,
  onReady,
  onReorderTabs,
  onReveal,
  onSendSwitchRecovery,
  onSwitch,
  onTogglePrimaryProviderPin,
  onToggleTitlePin,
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

  const [tabPicker, setTabPicker] = useState<"focus" | "monitor" | null>(null)
  const [monitoredTabId, setMonitoredTabId] = useState<string | null>(null)
  // Keep the existing terminal and attachment mounted. A monitor is just another view state.
  const monitoredTab = tabs.find((tab) => tab.id === monitoredTabId) ?? null
  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? null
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
          onOpenFolder={onOpenFolder}
          onReadTranscript={onReadTranscript}
          onReveal={onReveal}
          runtime={runtime}
          selectedSession={selectedSession}
          sessions={homeSessions}
          workspace={selectedWorkspace}
        />
      </main>
    )
  }

  const activeRuntimeStatus = activeTab
    ? (runtimeStatusByTerminal[activeTab.id] ?? "normal")
    : "normal"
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
      <div className="terminal-workspace">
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
                const runtimeStatus = runtimeStatusByTerminal[tab.id] ?? "normal"
                const visualStatus =
                  runtimeStatus !== "normal"
                    ? runtimeStatus
                    : tab.activity === "thinking"
                      ? "thinking"
                      : "normal"
                const accessibleStatus =
                  runtimeStatus === "error"
                    ? t(language, "sessionErrorTitle")
                    : runtimeStatus === "fallback"
                      ? t(language, "sessionFallbackTitle")
                      : tab.activity === "thinking"
                        ? t(language, "sessionThinkingTitle")
                        : tab.status === "running"
                          ? t(language, "sessionOpenTitle")
                          : t(language, "close")

                return (
                  <div
                    className={`terminal-tab${tab.id === activeTabId ? " is-active" : ""} is-${tab.activity} is-runtime-${runtimeStatus}`}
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
                      aria-label={`${tab.label} — ${accessibleStatus}`}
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
                            .replace("{title}", () => tab.label),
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
                      <Icon name="terminal" size={14} />
                      <span className="terminal-tab-label">{tab.label}</span>
                      {runtimeStatus === "normal" && tab.activity === "thinking" && (
                        <span aria-live="polite" className="terminal-tab-thinking">
                          <span className="thinking-pulse" />
                          {t(language, "thinkingShort")}
                        </span>
                      )}
                      {runtimeStatus === "error" && (
                        <span aria-live="assertive" className="terminal-tab-error">
                          {t(language, "sessionErrorShort")}
                        </span>
                      )}
                      {runtimeStatus === "fallback" && (
                        <span aria-live="polite" className="terminal-tab-fallback">
                          {t(language, "fallbackActive")}
                        </span>
                      )}
                    </button>
                    {tab.sessionPath && (
                      <button
                        aria-pressed={tab.pinnedTitle !== null}
                        className={`tab-pin${tab.pinnedTitle ? " is-pinned" : ""}`}
                        disabled={tab.switching || tab.primaryProviderPinPending}
                        onClick={() => onToggleTitlePin(tab)}
                        title={t(
                          language,
                          tab.pinnedTitle ? "unpinSessionTitle" : "pinSessionTitle",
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
                disabled={!selectedWorkspace || launching !== null}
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
          <button
            aria-expanded={tabPicker === "focus"}
            aria-haspopup="dialog"
            aria-label={t(language, "terminalTabPickerTitle")}
            className="terminal-tab-picker-trigger"
            onClick={() => setTabPicker("focus")}
            title={t(language, "terminalTabPickerTitle")}
            type="button"
          >
            <Icon name="search" size={15} />
          </button>
          <button
            aria-expanded={monitoredTab ? undefined : tabPicker === "monitor"}
            aria-haspopup={monitoredTab ? undefined : "dialog"}
            aria-label={t(language, monitoredTab ? "terminalMonitorClear" : "terminalMonitorPick")}
            className={`terminal-tab-picker-trigger terminal-monitor-trigger${monitoredTab ? " is-set" : ""}`}
            disabled={!monitoredTab && (!activeTab || monitorCandidates.length === 0)}
            onClick={(event) => {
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
          <div className="terminal-meta">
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
            {activeTab && (
              <SessionControls
                lang={language}
                installingDesktopUpdate={installingDesktopUpdate}
                ompConfig={ompConfig}
                onDiscardSwitchRecovery={onDiscardSwitchRecovery}
                onSendSwitchRecovery={onSendSwitchRecovery}
                onSwitch={onSwitch}
                onTogglePrimaryProviderPin={onTogglePrimaryProviderPin}
                runtimeStatus={activeRuntimeStatus}
                tab={activeTab}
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
                    ? `${t(language, "terminalMonitorReadOnly")}: ${tab.label}`
                    : undefined
                }
              >
                {isMonitored && (
                  <div className="terminal-monitor-caption" title={tab.cwd}>
                    <span>{t(language, "terminalMonitorReadOnly")}</span>
                    <strong>{tab.label}</strong>
                  </div>
                )}
                {tab.kind === "agent" && tab.sessionPath && (
                  <CompletedAnswers
                    key={tab.sessionPath}
                    active={tab.id === activeTabId}
                    busy={
                      tab.status === "running" && (tab.activity === "thinking" || tab.switching)
                    }
                    version={tab.completedResponseVersion ?? 0}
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
                    terminalFontSize={terminalFontSize}
                    onError={onError}
                    onExit={onExit}
                    onReady={onReady}
                    tab={tab}
                  />
                </div>
              </div>
            )
          })}
          {activeTabId === null && (
            <WorkspaceHome
              lang={language}
              primaryActionRef={homePrimaryActionRef}
              launching={launching}
              onLaunch={onLaunch}
              onOpenFolder={onOpenFolder}
              onReadTranscript={onReadTranscript}
              onError={onError}
              onReveal={onReveal}
              runtime={runtime}
              selectedSession={selectedSession}
              sessions={homeSessions}
              workspace={selectedWorkspace}
            />
          )}
        </div>
      </div>
      {tabPicker !== null && (
        <TerminalTabPicker
          activeTabId={activeTabId}
          language={language}
          monitoring={tabPicker === "monitor"}
          onClose={() => setTabPicker(null)}
          onSelect={(terminalId) => {
            setTabPicker(null)
            if (tabPicker === "focus") onFocusTerminal(terminalId)
            else if (activeTab && monitorCandidates.some((tab) => tab.id === terminalId))
              setMonitoredTabId(terminalId)
          }}
          runtimeStatusByTerminal={runtimeStatusByTerminal}
          tabs={tabPicker === "monitor" ? monitorCandidates : tabs}
        />
      )}
    </main>
  )
}
