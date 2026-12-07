import { isWaitingForToolApproval } from "./runtimeEvents"
import { useId, useLayoutEffect, useRef, useState } from "react"
import { Icon } from "./Icon"
import { t, type Lang } from "./i18n"
import type { RuntimeHealthStatus } from "./runtimeIncidents"
import type { TerminalTab } from "./types"
import { terminalTabLabel } from "./uiUtils"
import { useModalFocus } from "./useModalFocus"
import {
  searchOpenTerminalOutput,
  terminalOutputNeedle,
  TERMINAL_OUTPUT_QUERY_LIMIT,
  TERMINAL_OUTPUT_ROW_LIMIT,
  TERMINAL_OUTPUT_TAB_LIMIT,
  type TerminalOutputMatch,
} from "./terminalOutputSearch"

interface TerminalTabPickerProps {
  tabs: TerminalTab[]
  tabsWithNewAnswers?: ReadonlySet<string>
  activeTabId: string | null
  monitoring?: boolean
  language: Lang
  runtimeStatusByTerminal: Record<string, RuntimeHealthStatus>
  readTerminalOutput?: (id: string, needle: string, language: string) => TerminalOutputMatch
  onClose: () => void
  onSelect: (terminalId: string) => void
}

export function TerminalTabPicker({
  tabs,
  tabsWithNewAnswers,
  activeTabId,
  language,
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
  const resultEnterRef = useRef<string | null>(null)
  const [onlyNewAnswers, setOnlyNewAnswers] = useState(false)
  const [processState, setProcessState] = useState<"all" | TerminalTab["status"]>("all")
  const onKeyDown = useModalFocus(panelRef, onClose)
  useLayoutEffect(() => inputRef.current?.focus({ preventScroll: true }), [])

  const outputMode = searchMode === "output"
  const scopedTabs = tabs.filter(
    (tab) =>
      (processState === "all" || tab.status === processState) &&
      (!onlyNewAnswers || tabsWithNewAnswers?.has(tab.id)),
  )
  const outputScope = JSON.stringify([activeTabId, language, scopedTabs.map((tab) => tab.id)])
  const currentOutputResult = outputResult?.scope === outputScope ? outputResult : null
  const needle = outputMode ? terminalOutputNeedle(query, language) : ""
  const normalizedQuery = query.trim().normalize("NFC").toLocaleLowerCase(language)
  const results = outputMode
    ? scopedTabs.filter((tab) => currentOutputResult?.matches.has(tab.id))
    : scopedTabs.filter((tab) =>
        [tab.workingLabel ?? "", tab.label, tab.cwd].some((value) =>
          value.normalize("NFC").toLocaleLowerCase(language).includes(normalizedQuery),
        ),
      )

  const clearOutput = () => {
    setOutputResult(null)
    setOutputChanged(false)
    resultEnterRef.current = null
  }
  const checkOutput = () => {
    if (!needle || !readTerminalOutput) return
    setOutputChanged(false)
    setOutputResult({
      ...searchOpenTerminalOutput(
        scopedTabs.map((tab) => tab.id),
        activeTabId,
        needle,
        language,
        readTerminalOutput,
      ),
      scope: outputScope,
    })
  }
  const chooseResult = (id: string) => {
    resultEnterRef.current = null
    if (outputMode && readTerminalOutput?.(id, needle, language) !== "match") {
      clearOutput()
      setOutputChanged(true)
      inputRef.current?.focus({ preventScroll: true })
      return
    }
    onSelect(id)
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
            if (event.nativeEvent.isComposing || event.keyCode === 229) return
            if (outputMode) {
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
              return
            }
            // Enter is unambiguous only after the search has narrowed to one tab.
            if (
              event.key === "Enter" &&
              !event.altKey &&
              !event.ctrlKey &&
              !event.metaKey &&
              !event.shiftKey &&
              results.length === 1
            ) {
              event.preventDefault()
              onSelect(results[0].id)
            }
          }}
          placeholder={t(
            language,
            outputMode ? "terminalTabPickerOutputQuery" : "terminalTabPickerSearch",
          )}
          ref={inputRef}
          type="search"
          value={query}
        />
        <label className="terminal-tab-picker-state terminal-tab-picker-process">
          <span>{t(language, "terminalTabPickerState")}</span>
          <select
            onChange={(event) => {
              setProcessState(event.target.value as "all" | TerminalTab["status"])
              clearOutput()
            }}
            value={processState}
          >
            <option value="all">{t(language, "terminalTabPickerStateAll")}</option>
            <option value="running">{t(language, "terminalTabPickerStateRunning")}</option>
            <option value="exited">{t(language, "terminalTabPickerStateExited")}</option>
          </select>
        </label>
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
              disabled={!needle}
              onClick={checkOutput}
              onKeyDown={(event) => {
                if (event.repeat && (event.key === "Enter" || event.key === " "))
                  event.preventDefault()
              }}
              type="button"
            >
              {t(language, "terminalTabPickerOutputCheck")}
            </button>
            <p className="field-help" role="status">
              {outputChanged
                ? t(language, "terminalTabPickerOutputChanged")
                : currentOutputResult
                  ? t(language, "terminalTabPickerOutputStatus")
                      .replace("{count}", String(results.length))
                      .replace("{checked}", String(currentOutputResult.checked))
                      .replace("{unavailable}", String(currentOutputResult.unavailable))
                      .replace("{omitted}", String(currentOutputResult.omitted))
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
              {tabs.length > 0 && (normalizedQuery || processState !== "all" || onlyNewAnswers) && (
                <button
                  className="button secondary"
                  onClick={() => {
                    setQuery("")
                    setProcessState("all")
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
                key={tab.id}
                onClick={() => chooseResult(tab.id)}
                onBlur={() => {
                  if (resultEnterRef.current === tab.id) resultEnterRef.current = null
                }}
                onKeyDown={(event) => {
                  if (
                    !outputMode ||
                    event.key !== "Enter" ||
                    event.nativeEvent.isComposing ||
                    event.keyCode === 229
                  )
                    return
                  // Hand focus to the terminal only after release; held Enter must not reach it.
                  event.preventDefault()
                  if (
                    !event.repeat &&
                    !event.altKey &&
                    !event.ctrlKey &&
                    !event.metaKey &&
                    !event.shiftKey
                  ) {
                    resultEnterRef.current = tab.id
                  }
                }}
                onKeyUp={(event) => {
                  if (!outputMode || event.key !== "Enter" || resultEnterRef.current !== tab.id)
                    return
                  event.preventDefault()
                  chooseResult(tab.id)
                }}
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
