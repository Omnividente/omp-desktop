import { isWaitingForToolApproval } from "./runtimeEvents"
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react"
import { Icon } from "./Icon"
import { t, type Lang } from "./i18n"
import type { RuntimeHealthStatus } from "./runtimeIncidents"
import type { TerminalTab } from "./types"
import { terminalLaunchFolderKey, terminalTabLabel } from "./uiUtils"
import { useModalFocus } from "./useModalFocus"
import {
  searchOpenTerminalOutput,
  terminalOutputNeedle,
  TERMINAL_OUTPUT_QUERY_LIMIT,
  TERMINAL_OUTPUT_ROW_LIMIT,
  TERMINAL_OUTPUT_TAB_LIMIT,
  type TerminalOutputPage,
  type TerminalOutputHit,
} from "./terminalOutputSearch"

// A picker can close and reopen before the first repeat. Only the physical key
// survives that boundary, never the chosen tab or the old picker DOM.
const heldPickerEnter = new WeakMap<Window, string>()

function observePickerEnter(view: Window, code: string) {
  if (!heldPickerEnter.has(view)) {
    const release = (event: KeyboardEvent) => {
      if (event.key !== "Enter" || event.code !== heldPickerEnter.get(view)) return
      heldPickerEnter.delete(view)
      view.removeEventListener("keyup", release, true)
    }
    view.addEventListener("keyup", release, { capture: true, passive: true })
  }
  heldPickerEnter.set(view, code)
}

type TabStateFilter = "all" | TerminalTab["status"] | "approval"

interface TerminalTabPickerProps {
  tabs: TerminalTab[]
  stripTabs?: TerminalTab[]
  tabsWithNewAnswers?: ReadonlySet<string>
  activeTabId: string | null
  monitoring?: boolean
  language: Lang
  platform: string
  runtimeStatusByTerminal: Record<string, RuntimeHealthStatus>
  readTerminalOutput?: (id: string, needle: string, language: string) => TerminalOutputPage
  onClose: () => void
  onSelect: (terminalId: string, match?: TerminalOutputHit) => void
}

export function TerminalTabPicker({
  tabs,
  stripTabs = tabs,
  tabsWithNewAnswers,
  activeTabId,
  language,
  platform,
  monitoring = false,
  runtimeStatusByTerminal,
  readTerminalOutput,
  onClose,
  onSelect,
}: TerminalTabPickerProps) {
  const titleId = useId()
  const resultsId = useId()
  const panelRef = useRef<HTMLElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState("")
  const outputHelpId = useId()
  const [searchMode, setSearchMode] = useState<"tab" | "output">("tab")
  const [outputResult, setOutputResult] = useState<
    (ReturnType<typeof searchOpenTerminalOutput> & { scope: string }) | null
  >(null)
  const [outputChanged, setOutputChanged] = useState(false)
  const resultEnterRef = useRef<{ id: string; code: string; target: HTMLElement } | null>(null)
  const [onlyNewAnswers, setOnlyNewAnswers] = useState(false)
  const [tabState, setTabState] = useState<TabStateFilter>("all")
  const [folder, setFolder] = useState<{ key: string; path: string } | null>(null)
  const onKeyDown = useModalFocus(panelRef, onClose)
  useLayoutEffect(() => inputRef.current?.focus({ preventScroll: true }), [])

  const outputMode = searchMode === "output"
  const folderOptions = new Map<string, string>()
  for (const tab of tabs) {
    const key = terminalLaunchFolderKey(tab.cwd, platform)
    if (!folderOptions.has(key)) folderOptions.set(key, tab.cwd)
  }
  const scopedTabs = tabs.filter(
    (tab) =>
      (!folder || terminalLaunchFolderKey(tab.cwd, platform) === folder.key) &&
      (tabState === "approval"
        ? isWaitingForToolApproval(tab)
        : tabState === "all" || tab.status === tabState) &&
      (!onlyNewAnswers || tabsWithNewAnswers?.has(tab.id)),
  )
  const outputScope = JSON.stringify([
    activeTabId,
    language,
    platform,
    folder?.key ?? null,
    // A terminal can keep its tab ID when OMP binds the next session.
    scopedTabs.map((tab) => [
      tab.id,
      tab.processId,
      tab.sessionId,
      tab.sessionPath,
      tab.savedSessionIdentity?.createdAt,
      tab.savedSessionIdentity?.filePath,
      tab.savedSessionIdentity?.id,
      tab.savedSessionIdentity?.cwd,
      tab.selection?.scope,
      tab.cwd,
      terminalLaunchFolderKey(tab.cwd, platform),
      tabState === "approval" ? tab.toolApprovalScope : null,
    ]),
  ])
  const currentOutputResult = outputResult?.scope === outputScope ? outputResult : null
  useLayoutEffect(() => {
    if (outputResult && outputResult.scope !== outputScope) {
      // Never revive an old buffer check if its folder or run membership returns.
      setOutputResult(null)
      setOutputChanged(true)
    }
  }, [outputResult, outputScope])
  const needle = outputMode ? terminalOutputNeedle(query, language) : ""
  const normalizedQuery = query.trim().normalize("NFC").toLocaleLowerCase(language)
  const results = outputMode
    ? scopedTabs.filter((tab) => currentOutputResult?.matches.has(tab.id))
    : scopedTabs.filter((tab) =>
        [tab.workingLabel ?? "", tab.label, tab.cwd].some((value) =>
          value.normalize("NFC").toLocaleLowerCase(language).includes(normalizedQuery),
        ),
      )

  const outputPositions =
    outputMode && currentOutputResult
      ? new Map(stripTabs.map((tab, index) => [tab.id, index + 1]))
      : null
  const singleTabId = !outputMode && results.length === 1 ? results[0].id : null
  useLayoutEffect(() => {
    // A changed scope or even a temporary loss of uniqueness cancels the pending choice.
    resultEnterRef.current = null
  }, [singleTabId, outputScope])

  useLayoutEffect(() => {
    // Blur cancels the choice, but is not evidence that the physical key is up.
    const cancelChoice = () => {
      resultEnterRef.current = null
    }
    window.addEventListener("blur", cancelChoice)
    return () => window.removeEventListener("blur", cancelChoice)
  }, [])

  const clearOutput = () => {
    setOutputResult(null)
    setOutputChanged(false)
    resultEnterRef.current = null
  }
  const checkOutput = (more = false) => {
    if (!needle || !readTerminalOutput || !scopedTabs.length) return
    setOutputChanged(false)
    setOutputResult({
      ...searchOpenTerminalOutput(
        scopedTabs.map((tab) => tab.id),
        activeTabId,
        needle,
        language,
        readTerminalOutput,
        more && currentOutputResult ? currentOutputResult : undefined,
      ),
      scope: outputScope,
    })
  }
  const chooseResult = (id: string) => {
    resultEnterRef.current = null
    const hit = outputMode ? currentOutputResult?.matches.get(id) : undefined
    if (outputMode && !hit?.verify()) {
      clearOutput()
      setOutputChanged(true)
      inputRef.current?.focus({ preventScroll: true })
      return
    }
    onSelect(id, hit)
  }
  const handleResultEnter = (event: ReactKeyboardEvent<HTMLElement>, id: string | null) => {
    if (event.key !== "Enter") return
    const pending = resultEnterRef.current
    if (event.type === "keyup") resultEnterRef.current = null
    if (id === null || event.nativeEvent.isComposing || event.keyCode === 229) return
    // Suppress the button's native click and keep repeats out of the destination PTY.
    event.preventDefault()
    if (event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    if (event.type === "keydown") {
      resultEnterRef.current = { id, code: event.code, target: event.currentTarget }
    } else if (
      pending?.id === id &&
      pending.code === event.code &&
      pending.target === event.currentTarget &&
      !heldPickerEnter.has(window)
    ) {
      chooseResult(id)
    }
  }

  return (
    <div
      className="settings-backdrop terminal-tab-picker-backdrop"
      onMouseDown={onClose}
      role="presentation"
    >
      <section
        aria-labelledby={titleId}
        aria-modal="true"
        className="settings-panel terminal-tab-picker"
        onBlur={() => {
          resultEnterRef.current = null
        }}
        onKeyDownCapture={(event) => {
          if (
            event.key !== "Enter" ||
            event.target instanceof HTMLSelectElement ||
            event.nativeEvent.isComposing ||
            event.keyCode === 229
          )
            return
          if (!event.repeat || heldPickerEnter.get(window) !== event.code)
            resultEnterRef.current = null
          observePickerEnter(window, event.code)
        }}
        onKeyDown={(event) => {
          onKeyDown(event)
          // A local picker must not invoke the application's new/close-tab shortcuts.
          event.stopPropagation()
        }}
        onMouseDown={(event) => event.stopPropagation()}
        ref={panelRef}
        role="dialog"
        tabIndex={-1}
      >
        <header className="settings-header">
          <h2 id={titleId}>
            {t(language, monitoring ? "terminalMonitorPick" : "terminalTabPickerTitle")}
          </h2>
          <button
            aria-label={t(language, "close")}
            className="icon-button"
            onClick={onClose}
            type="button"
          >
            <Icon name="close" />
          </button>
        </header>
        {readTerminalOutput && (
          <label className="terminal-tab-picker-state">
            <span>{t(language, "terminalTabPickerSearchIn")}</span>
            <select
              value={searchMode}
              onChange={(event) => {
                setSearchMode(event.target.value === "output" ? "output" : "tab")
                setQuery("")
                clearOutput()
              }}
            >
              <option value="tab">{t(language, "terminalTabPickerNames")}</option>
              <option value="output">{t(language, "terminalTabPickerOutput")}</option>
            </select>
          </label>
        )}
        <input
          aria-controls={resultsId}
          aria-describedby={outputMode ? outputHelpId : undefined}
          aria-label={t(
            language,
            outputMode ? "terminalTabPickerOutputQuery" : "terminalTabPickerSearch",
          )}
          maxLength={outputMode ? TERMINAL_OUTPUT_QUERY_LIMIT : undefined}
          onChange={(event) => {
            setQuery(event.target.value)
            clearOutput()
          }}
          onKeyDown={(event) => {
            if (!outputMode) return handleResultEnter(event, singleTabId)
            if (event.nativeEvent.isComposing || event.keyCode === 229) return
            if (
              event.key === "Enter" &&
              !event.altKey &&
              !event.ctrlKey &&
              !event.metaKey &&
              !event.shiftKey
            ) {
              event.preventDefault()
              if (!event.repeat) checkOutput()
            }
          }}
          onKeyUp={(event) => handleResultEnter(event, singleTabId)}
          placeholder={t(
            language,
            outputMode ? "terminalTabPickerOutputQuery" : "terminalTabPickerSearch",
          )}
          ref={inputRef}
          type="search"
          value={query}
        />
        <div className="terminal-tab-picker-filters">
          <label className="terminal-tab-picker-state terminal-tab-picker-folder">
            <span>{t(language, "terminalTabPickerFolder")}</span>
            <select
              value={folder?.key ?? ""}
              title={folder?.path}
              onChange={(event) => {
                const key = event.target.value
                const path = folderOptions.get(key)
                if (key === "") setFolder(null)
                else if (path !== undefined) setFolder({ key, path })
                clearOutput()
              }}
            >
              <option value="">{t(language, "terminalTabPickerAllFolders")}</option>
              {folder && !folderOptions.has(folder.key) && (
                <option title={folder.path} value={folder.key}>
                  {t(language, "terminalTabPickerFolderEmpty")}: {folder.path}
                </option>
              )}
              {[...folderOptions].map(([key, path]) => (
                <option key={key} title={path} value={key}>
                  {path}
                </option>
              ))}
            </select>
          </label>
          <label className="terminal-tab-picker-state terminal-tab-picker-process">
            <span>{t(language, "terminalTabPickerState")}</span>
            <select
              onChange={(event) => {
                setTabState(event.target.value as TabStateFilter)
                clearOutput()
              }}
              value={tabState}
            >
              <option value="all">{t(language, "terminalTabPickerStateAll")}</option>
              <option value="running">{t(language, "terminalTabPickerStateRunning")}</option>
              <option value="exited">{t(language, "terminalTabPickerStateExited")}</option>
              <option value="approval">{t(language, "sessionApprovalPending")}</option>
            </select>
          </label>
        </div>
        {tabsWithNewAnswers && (
          <label className="terminal-tab-picker-new-answers">
            <input
              type="checkbox"
              checked={onlyNewAnswers}
              onChange={(event) => {
                setOnlyNewAnswers(event.target.checked)
                clearOutput()
              }}
            />
            {t(language, "terminalNewAnswersOnly")}
          </label>
        )}
        {outputMode ? (
          <>
            <p className="field-help" id={outputHelpId}>
              {t(language, "terminalTabPickerOutputHelp")
                .replace("{rows}", String(TERMINAL_OUTPUT_ROW_LIMIT))
                .replace("{tabs}", String(TERMINAL_OUTPUT_TAB_LIMIT))}
            </p>
            <button
              className="button secondary terminal-output-check"
              disabled={!needle || !scopedTabs.length}
              onClick={() => checkOutput()}
              onKeyDown={(event) => {
                if (event.repeat && (event.key === "Enter" || event.key === " "))
                  event.preventDefault()
              }}
              type="button"
            >
              {t(language, "terminalTabPickerOutputCheck")}
            </button>
            {currentOutputResult && (
              <button
                type="button"
                className="button secondary terminal-output-more"
                aria-disabled={!currentOutputResult.jobs.length}
                onClick={() => {
                  if (currentOutputResult.jobs.length) checkOutput(true)
                }}
                onKeyDown={(event) => {
                  if (event.repeat && (event.key === "Enter" || event.key === " "))
                    event.preventDefault()
                }}
              >
                {t(language, "terminalTabPickerOutputMore")}
              </button>
            )}
            <p className="field-help" role="status">
              {scopedTabs.length === 0
                ? t(language, "terminalTabPickerEmpty")
                : outputChanged
                  ? t(language, "terminalTabPickerOutputChanged")
                  : currentOutputResult
                    ? t(language, "terminalTabPickerOutputStatus")
                        .replace("{count}", String(results.length))
                        .replace("{checked}", String(currentOutputResult.checked))
                        .replace("{unavailable}", String(currentOutputResult.unavailable))
                        .replace("{omitted}", String(currentOutputResult.omitted))
                        .replace(
                          "{older}",
                          String(currentOutputResult.jobs.length - currentOutputResult.omitted),
                        )
                    : outputResult && t(language, "terminalTabPickerOutputChanged")}
            </p>
          </>
        ) : (
          <p aria-live="polite" className="field-help">
            {t(language, "terminalTabPickerCount")
              .replace("{count}", String(results.length))
              .replace("{total}", String(tabs.length))}
          </p>
        )}
        <div className="terminal-tab-picker-results" id={resultsId}>
          {!outputMode && results.length === 0 && (
            <div className="terminal-tab-picker-empty">
              <p>{t(language, "terminalTabPickerEmpty")}</p>
              {tabs.length > 0 &&
                (normalizedQuery || folder || tabState !== "all" || onlyNewAnswers) && (
                  <button
                    className="button secondary"
                    onClick={() => {
                      setQuery("")
                      setFolder(null)
                      setTabState("all")
                      setOnlyNewAnswers(false)
                      inputRef.current?.focus({ preventScroll: true })
                    }}
                    type="button"
                  >
                    {t(language, "terminalTabPickerResetFilters")}
                  </button>
                )}
            </div>
          )}
          {results.map((tab) => {
            const outputHit = outputMode ? currentOutputResult?.matches.get(tab.id) : undefined
            const runtimeStatus = runtimeStatusByTerminal[tab.id] ?? "normal"
            const sessionStatus =
              tab.status !== "running"
                ? null
                : isWaitingForToolApproval(tab)
                  ? t(language, "sessionApprovalPending")
                  : runtimeStatus === "error"
                    ? t(language, "sessionErrorTitle")
                    : runtimeStatus === "fallback"
                      ? t(language, "sessionFallbackTitle")
                      : tab.activity === "thinking"
                        ? t(language, "sessionThinkingTitle")
                        : null
            return (
              <button
                aria-current={tab.id === activeTabId ? "true" : undefined}
                className="terminal-tab-picker-result"
                key={
                  tabState === "approval" ? JSON.stringify([tab.id, tab.toolApprovalScope]) : tab.id
                }
                onClick={() => {
                  // A pointer press may already have blurred the search field, not released Enter.
                  if (heldPickerEnter.has(window)) {
                    resultEnterRef.current = null
                    return
                  }
                  chooseResult(tab.id)
                }}
                onKeyDown={(event) => handleResultEnter(event, tab.id)}
                onKeyUp={(event) => handleResultEnter(event, tab.id)}
                type="button"
              >
                <Icon name={tab.id === activeTabId ? "check" : "terminal"} size={16} />
                <span>
                  <strong>{terminalTabLabel(tab)}</strong>
                  {tab.workingLabel && tab.workingLabel !== tab.label && <small>{tab.label}</small>}
                  {tabsWithNewAnswers?.has(tab.id) && (
                    <small>{t(language, "terminalNewAnswer")}</small>
                  )}
                  <small>{tab.cwd}</small>
                  {outputHit && outputPositions && (
                    <small>
                      {t(language, "terminalOutputLocation")
                        .replace("{tab}", String(outputPositions.get(tab.id)))
                        .replace("{row}", String(outputHit.row))}
                    </small>
                  )}
                  <small>
                    {t(
                      language,
                      tab.status === "running"
                        ? "terminalTabPickerStateRunning"
                        : "terminalTabPickerStateExited",
                    )}
                  </small>
                  {sessionStatus && <small>{sessionStatus}</small>}
                </span>
              </button>
            )
          })}
        </div>
      </section>
    </div>
  )
}
