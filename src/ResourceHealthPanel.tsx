import { useEffect, useMemo, useRef, useState, type MouseEvent, type RefObject } from "react"
import { Icon } from "./Icon"
import { t, type Lang } from "./i18n"
import { formatBytes, resourcePurposeLabel, resourceSeverityLabel } from "./resourceHealth"
import { summarizeSessionStorage } from "./sessionStorage"
import type { ResourceHealthSnapshot, TerminalTab, TerminalWorkingSet } from "./types"

const DIALOG_FOCUSABLE_SELECTOR =
  'button:not([disabled]), summary, [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

interface ResourceHealthPanelProps {
  error: string | null
  language: Lang
  onClose: () => void
  onFocusTerminal: (terminalId: string, processId: number) => boolean
  onInspectMemory?: (terminalId: string, processId: number) => Promise<TerminalWorkingSet>
  onRefresh: () => void
  returnFocusRef: RefObject<HTMLButtonElement | null>
  sessionInventory?: {
    workspaces: Parameters<typeof summarizeSessionStorage>[0]
    sessions: Parameters<typeof summarizeSessionStorage>[1]
    incomplete: boolean
  }
  snapshot: ResourceHealthSnapshot | null
  tabs: readonly Pick<TerminalTab, "id" | "label" | "cwd" | "processId" | "status">[]
}

export function ResourceHealthPanel({
  error,
  language,
  onClose,
  onFocusTerminal,
  onInspectMemory,
  onRefresh,
  returnFocusRef,
  sessionInventory,
  snapshot,
  tabs,
}: ResourceHealthPanelProps) {
  const [detail, setDetail] = useState<{
    request: { terminalId: string; processId: number }
    snapshot: ResourceHealthSnapshot | null
    sample?: TerminalWorkingSet | null
  } | null>(null)
  const memoryBusy = useRef(false)

  async function inspectMemory(terminalId: string, processId: number) {
    if (!snapshot || !onInspectMemory || memoryBusy.current) return
    const request = { terminalId, processId }
    memoryBusy.current = true
    setDetail({ request, snapshot })
    let result: TerminalWorkingSet | null = null
    try {
      const sample = await onInspectMemory(terminalId, processId)
      if (sample.terminalId === terminalId && sample.processId === processId) result = sample
    } catch {
      // Unavailable measurements are shown only if this request is still current.
    } finally {
      memoryBusy.current = false
      setDetail((current) => {
        if (current?.request !== request) return current
        return current.snapshot ? { ...current, sample: result } : null
      })
    }
  }

  const refreshMeasurements = () => {
    // Drop the old sample without starting another process measurement. Keep a pending
    // request serialized until it finishes, but invalidate its result immediately.
    setDetail((current) =>
      current && current.sample === undefined ? { ...current, snapshot: null } : null,
    )
    onRefresh()
  }

  const closeRef = useRef<HTMLButtonElement>(null)
  const restoreTriggerFocusRef = useRef(true)
  const panelRef = useRef<HTMLElement>(null)
  const tabById = useMemo(() => new Map(tabs.map((tab) => [tab.id, tab])), [tabs])
  const inventoryWorkspaces = sessionInventory?.workspaces
  const inventorySessions = sessionInventory?.sessions
  const sessionStorage = useMemo(
    () =>
      inventoryWorkspaces && inventorySessions
        ? summarizeSessionStorage(inventoryWorkspaces, inventorySessions)
        : null,
    [inventoryWorkspaces, inventorySessions],
  )

  useEffect(() => {
    const returnFocusTarget = returnFocusRef.current
    const panel = panelRef.current
    const backdrop = panel?.parentElement
    const backgroundRoot = backdrop?.parentElement
    const backgroundElements = new Map<
      HTMLElement,
      { previousAriaHidden: string | null; hadInert: boolean }
    >()
    const makeBackgroundInert = (element: Element) => {
      if (
        !(element instanceof HTMLElement) ||
        element === backdrop ||
        backgroundElements.has(element)
      )
        return
      backgroundElements.set(element, {
        previousAriaHidden: element.getAttribute("aria-hidden"),
        hadInert: element.hasAttribute("inert"),
      })
      element.setAttribute("aria-hidden", "true")
      element.setAttribute("inert", "")
    }
    const syncBackground = () => {
      if (!backgroundRoot) return
      for (const element of backgroundRoot.children) makeBackgroundInert(element)
    }

    syncBackground()
    const backgroundObserver = backgroundRoot ? new MutationObserver(syncBackground) : null
    if (backgroundRoot) backgroundObserver?.observe(backgroundRoot, { childList: true })
    closeRef.current?.focus()

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return
      if (event.key === "Escape") {
        event.preventDefault()
        event.stopImmediatePropagation()
        onClose()
        return
      }
      if (event.key !== "Tab" || !panel) return

      const focusable = Array.from(
        panel.querySelectorAll<HTMLElement>(DIALOG_FOCUSABLE_SELECTOR),
      ).filter((element) => !element.hasAttribute("disabled") && !element.hidden)
      if (focusable.length === 0) {
        event.preventDefault()
        panel.focus()
        return
      }

      const activeElement = document.activeElement
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      const focusOutsidePanel = !(activeElement instanceof Node) || !panel.contains(activeElement)
      if (event.shiftKey && (activeElement === first || focusOutsidePanel)) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (activeElement === last || focusOutsidePanel)) {
        event.preventDefault()
        first.focus()
      }
    }
    window.addEventListener("keydown", handleKeyDown, true)
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true)
      backgroundObserver?.disconnect()
      for (const [element, { previousAriaHidden, hadInert }] of backgroundElements) {
        if (previousAriaHidden === null) element.removeAttribute("aria-hidden")
        else element.setAttribute("aria-hidden", previousAriaHidden)
        if (!hadInert) element.removeAttribute("inert")
      }
      if (restoreTriggerFocusRef.current) {
        window.requestAnimationFrame(() => returnFocusTarget?.focus())
      }
    }
  }, [onClose, returnFocusRef])

  const focusTerminal = (terminalId: string, processId: number) => {
    if (!restoreTriggerFocusRef.current || !onFocusTerminal(terminalId, processId)) return
    restoreTriggerFocusRef.current = false
    onClose()
  }

  const closeOnBackdrop = (event: MouseEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget) onClose()
  }
  const severity = snapshot?.severity ?? (error ? "warning" : "ok")
  const status = snapshot
    ? resourceSeverityLabel(language, snapshot.severity)
    : error
      ? t(language, "resourceUnavailable")
      : t(language, "resourceLoading")
  const action =
    snapshot?.severity === "critical"
      ? t(language, "resourceCriticalAction")
      : snapshot?.memory.severity === "warning" ||
          snapshot?.volumes.some((volume) => volume.severity === "warning")
        ? t(language, "resourceWarningAction")
        : null

  return (
    <div className="resource-backdrop" onMouseDown={closeOnBackdrop}>
      <section
        aria-labelledby="resource-health-title"
        aria-modal="true"
        className="resource-panel"
        role="dialog"
        ref={panelRef}
        tabIndex={-1}
      >
        <header className="resource-panel-header">
          <div>
            <h2 id="resource-health-title">{t(language, "resourceHealth")}</h2>
          </div>
          <button
            aria-label={t(language, "close")}
            className="icon-button"
            onClick={onClose}
            ref={closeRef}
            title={t(language, "close")}
            type="button"
          >
            <Icon name="close" />
          </button>
        </header>

        <div aria-live="polite" className={`resource-summary is-${severity}`}>
          <Icon name={severity === "ok" ? "check" : "alert"} size={18} />
          <strong>{status}</strong>
        </div>

        {error && !snapshot && <p className="resource-error">{error}</p>}
        {action && <p className={`resource-action is-${severity}`}>{action}</p>}

        {(snapshot || sessionStorage) && (
          <div className="resource-panel-scroll">
            {snapshot && (
              <>
                {snapshot.unavailableVolumes.length > 0 && (
                  <p className="resource-error" role="status">
                    {t(language, "resourcePartial")}
                  </p>
                )}
                <section className={`resource-card is-${snapshot.memory.severity}`}>
                  <div className="resource-card-heading">
                    <strong>{t(language, "resourceMemory")}</strong>
                    <span>{resourceSeverityLabel(language, snapshot.memory.severity)}</span>
                  </div>
                  <meter
                    aria-label={`${t(language, "resourceMemory")}: ${t(
                      language,
                      "resourceMemoryAvailable",
                    )
                      .replace("{available}", formatBytes(snapshot.memory.availableBytes))
                      .replace(
                        "{total}",
                        formatBytes(snapshot.memory.totalBytes),
                      )} · ${resourceSeverityLabel(language, snapshot.memory.severity)}`}
                    max={snapshot.memory.totalBytes || 1}
                    min={0}
                    value={snapshot.memory.availableBytes}
                  />
                  <p>
                    {t(language, "resourceMemoryAvailable")
                      .replace("{available}", formatBytes(snapshot.memory.availableBytes))
                      .replace("{total}", formatBytes(snapshot.memory.totalBytes))}
                    {` · ${resourceSeverityLabel(language, snapshot.memory.availableSeverity)}`}
                  </p>
                  <p>
                    <strong>{t(language, "resourceSwap")}: </strong>
                    {snapshot.memory.totalSwapBytes > 0
                      ? `${t(language, "resourceSwapUsed")
                          .replace("{used}", formatBytes(snapshot.memory.usedSwapBytes))
                          .replace(
                            "{total}",
                            formatBytes(snapshot.memory.totalSwapBytes),
                          )} · ${resourceSeverityLabel(language, snapshot.memory.swapSeverity)}`
                      : "—"}
                  </p>
                </section>

                <section className="resource-group" aria-labelledby="resource-disks-title">
                  <h3 id="resource-disks-title">{t(language, "resourceDisk")}</h3>
                  {snapshot.volumes.map((volume) => (
                    <article
                      className={`resource-card is-${volume.severity}`}
                      key={volume.mountPath}
                    >
                      <div className="resource-card-heading">
                        <strong>{volume.mountPath}</strong>
                        <span>
                          {volume.purposes
                            .map((purpose) => resourcePurposeLabel(language, purpose))
                            .join(" · ")}
                          {` · ${resourceSeverityLabel(language, volume.severity)}`}
                        </span>
                      </div>
                      <meter
                        aria-label={`${volume.mountPath}: ${t(language, "resourceDiskAvailable")
                          .replace("{available}", formatBytes(volume.availableBytes))
                          .replace(
                            "{total}",
                            formatBytes(volume.totalBytes),
                          )} · ${resourceSeverityLabel(language, volume.severity)}`}
                        max={volume.totalBytes || 1}
                        min={0}
                        value={volume.availableBytes}
                      />
                      <p>
                        {t(language, "resourceDiskAvailable")
                          .replace("{available}", formatBytes(volume.availableBytes))
                          .replace("{total}", formatBytes(volume.totalBytes))}
                      </p>
                    </article>
                  ))}
                  {snapshot.unavailableVolumes.map((volume) => (
                    <article
                      className="resource-card is-warning"
                      key={`${volume.purpose}-${volume.path}`}
                    >
                      <div className="resource-card-heading">
                        <strong>{volume.path}</strong>
                        <span>
                          {resourcePurposeLabel(language, volume.purpose)}
                          {` · ${t(language, "resourceUnavailable")}`}
                        </span>
                      </div>
                      <p className="resource-error">{volume.error}</p>
                    </article>
                  ))}
                </section>
              </>
            )}

            {sessionStorage && (
              <details className="resource-card resource-session-storage">
                <summary>{t(language, "resourceHistoryStorage")}</summary>
                <p>{t(language, "resourceHistoryScope")}</p>
                {sessionStorage.known > 0 ? (
                  <p className="resource-storage-total">
                    {t(language, "resourceHistoryTotal")
                      .replace("{count}", String(sessionStorage.known))
                      .replace("{bytes}", formatBytes(sessionStorage.totalBytes))}
                  </p>
                ) : (
                  <p>{t(language, "resourceHistoryNoSizes")}</p>
                )}
                {(sessionStorage.unknown > 0 || sessionInventory?.incomplete) && (
                  <p className="resource-error">{t(language, "resourceHistoryPartial")}</p>
                )}
                {sessionStorage.projects.length > 0 && (
                  <>
                    <h3>{t(language, "resourceHistoryProjects")}</h3>
                    <ul>
                      {sessionStorage.projects.map((project) => (
                        <li key={project.key}>
                          <span title={project.path}>{project.name}</span>
                          <strong>{formatBytes(project.bytes)}</strong>
                        </li>
                      ))}
                    </ul>
                    <h3>{t(language, "resourceHistoryLargest")}</h3>
                    <ul>
                      {sessionStorage.files.map((file) => (
                        <li key={file.path}>
                          <span title={file.path}>
                            {file.title}
                            <small>{file.projectName}</small>
                          </span>
                          <strong>{formatBytes(file.bytes)}</strong>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </details>
            )}

            {snapshot && (
              <section className="resource-group" aria-labelledby="resource-processes-title">
                <h3 id="resource-processes-title">{t(language, "resourceProcesses")}</h3>
                <div className="resource-process-list">
                  {snapshot.processes.map((process) => {
                    const tab =
                      process.source === "omp" && process.terminalId
                        ? tabById.get(process.terminalId)
                        : undefined
                    const currentTab =
                      tab?.status === "running" && tab.processId === process.processId ? tab : null
                    const rowDetail =
                      currentTab &&
                      detail?.snapshot === snapshot &&
                      detail.request.terminalId === currentTab.id &&
                      detail.request.processId === process.processId
                        ? detail
                        : null
                    return (
                      <div
                        className="resource-process"
                        key={`${process.source}-${process.processId}`}
                      >
                        <div className="resource-process-identity">
                          <span>
                            {process.source === "desktop"
                              ? t(language, "resourceDesktopProcess")
                              : t(language, "resourceOmpProcess")}
                            {process.terminalId ? ` · ${process.terminalId}` : ""}
                          </span>
                          {currentTab && (
                            <div className="resource-process-tab">
                              <span>
                                {t(language, "resourceCurrentTab").replace(
                                  "{title}",
                                  () => currentTab.label,
                                )}
                              </span>
                              <span>{currentTab.cwd}</span>
                            </div>
                          )}
                        </div>
                        <strong>{formatBytes(process.residentBytes)}</strong>
                        {currentTab && (
                          <button
                            aria-label={`${t(language, "resourceOpenTerminal")}: ${currentTab.label} · ${currentTab.cwd}`}
                            className="button secondary resource-open-terminal"
                            onClick={() => focusTerminal(currentTab.id, process.processId)}
                            type="button"
                          >
                            <Icon name="terminal" size={13} />
                            {t(language, "resourceOpenTerminal")}
                          </button>
                        )}
                        {currentTab && onInspectMemory && (
                          <button
                            aria-label={`${t(language, "resourceInspectMemory")}: ${currentTab.label} · ${currentTab.cwd}`}
                            aria-expanded={rowDetail !== null}
                            className="button secondary resource-open-terminal"
                            onClick={() => void inspectMemory(currentTab.id, process.processId)}
                            disabled={detail !== null && detail.sample === undefined}
                            type="button"
                          >
                            {t(language, "resourceInspectMemory")}
                          </button>
                        )}
                        {rowDetail && (
                          <div className="resource-working-set">
                            {rowDetail.sample === undefined ? (
                              <p role="status">{t(language, "resourceLoading")}</p>
                            ) : !rowDetail.sample || rowDetail.sample.rows.length === 0 ? (
                              <p role="status">{t(language, "resourceWorkingSetUnavailable")}</p>
                            ) : (
                              <>
                                <p>{t(language, "resourceWorkingSetNote")}</p>
                                {rowDetail.sample.partial && (
                                  <p role="status">{t(language, "resourceWorkingSetPartial")}</p>
                                )}
                                <ul aria-label={t(language, "resourceInspectMemory")}>
                                  {rowDetail.sample.rows.map((row) => (
                                    <li key={row.processId}>
                                      <span>
                                        PID {row.processId}
                                        {row.processId === process.processId &&
                                          ` · ${t(language, "resourceOmpProcess")}`}
                                      </span>
                                      <strong>{formatBytes(row.residentBytes)}</strong>
                                    </li>
                                  ))}
                                </ul>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
                <p className="resource-scope-note">{t(language, "resourceScopeNote")}</p>
              </section>
            )}
          </div>
        )}

        <footer className="resource-panel-footer">
          <button
            className="button secondary"
            aria-disabled={!snapshot && !error}
            onClick={() => {
              if (snapshot || error) refreshMeasurements()
            }}
            type="button"
          >
            {t(language, "resourceRefresh")}
          </button>
          {snapshot && (
            <span>
              {t(language, "resourceMeasuredAt").replace(
                "{time}",
                new Date(snapshot.sampledAt).toLocaleTimeString(
                  language === "ru" ? "ru-RU" : language === "zh" ? "zh-CN" : "en-US",
                ),
              )}
            </span>
          )}
        </footer>
      </section>
    </div>
  )
}
