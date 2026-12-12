import type { Ref } from "react"
import { Icon } from "./Icon"
import { t, type Lang } from "./i18n"
import { formatBytes, resourceSeverityLabel, resourceWarningCount } from "./resourceHealth"
import type { OmpUpdateInfo, ResourceHealthSnapshot, RuntimeInfo, WorkspaceSummary } from "./types"

interface TopbarProps {
  appVersion: string
  checkingUpdate: boolean
  checkingDesktopUpdate: boolean
  installingDesktopUpdate: boolean
  onCheckDesktopUpdate: () => void
  incidentActiveTerminalCount: number
  incidentCenterOpen: boolean
  incidentTriggerRef: Ref<HTMLButtonElement>
  resourceHealth: ResourceHealthSnapshot | null
  resourceHealthOpen: boolean
  resourceTriggerRef: Ref<HTMLButtonElement>
  language: Lang
  refreshing: boolean
  runtime: RuntimeInfo
  canSwitchProject: boolean
  projectSwitcherOpen: boolean
  onOpenProjectSwitcher: (trigger: HTMLButtonElement) => void
  selectedWorkspace: WorkspaceSummary | null
  updateInfo: OmpUpdateInfo | null
  onOpenIncidentCenter: () => void
  onOpenFileReferences?: () => void
  onOpenResourceHealth: () => void
  navigationAvailable: boolean
  onOpenNavigation: () => void
  onOpenSettings: () => void
  onRefresh: () => void
  onReopenClosedSession?: () => void
  reopenClosedSessionDisabled?: boolean
  onUpdate: () => void
}

export function Topbar({
  appVersion,
  checkingUpdate,
  checkingDesktopUpdate,
  installingDesktopUpdate,
  onCheckDesktopUpdate,
  incidentActiveTerminalCount,
  incidentCenterOpen,
  incidentTriggerRef,
  resourceHealth,
  resourceHealthOpen,
  resourceTriggerRef,
  language,
  refreshing,
  runtime,
  canSwitchProject,
  projectSwitcherOpen,
  onOpenProjectSwitcher,
  selectedWorkspace,
  updateInfo,
  onOpenIncidentCenter,
  onOpenFileReferences,
  onOpenResourceHealth,
  navigationAvailable,
  onOpenNavigation,
  onOpenSettings,
  onRefresh,
  onReopenClosedSession,
  reopenClosedSessionDisabled,
  onUpdate,
}: TopbarProps) {
  const incidentLabel = t(
    language,
    incidentActiveTerminalCount > 0 ? "incidentOpenWithCount" : "incidentOpen",
  ).replace("{count}", String(incidentActiveTerminalCount))
  const resourceCount = resourceWarningCount(resourceHealth)
  const resourceLabel = resourceHealth
    ? `${t(language, "resourceHealth")}: ${resourceSeverityLabel(language, resourceHealth.severity)}, ${formatBytes(resourceHealth.memory.availableBytes)}`
    : t(language, "resourceHealth")

  const projectName = selectedWorkspace?.name ?? t(language, "projectNotSelected")
  const projectLabel = (
    <>
      <Icon name="folder" size={15} />
      <span title={selectedWorkspace?.path ?? projectName}>{projectName}</span>
      {selectedWorkspace && <small>{selectedWorkspace.path}</small>}
    </>
  )

  return (
    <header className="topbar">
      <div className="brand">
        <span className="brand-mark">
          <Icon name="logo" size={24} />
        </span>
        <strong>OMP Desktop</strong>
        <button
          aria-label={t(language, "desktopUpdateCheck")}
          className="app-version"
          disabled={checkingDesktopUpdate || installingDesktopUpdate}
          onClick={onCheckDesktopUpdate}
          title={t(language, "desktopUpdateCheck")}
          type="button"
        >
          {checkingDesktopUpdate ? (
            <span className="mini-loader" />
          ) : (
            <Icon name="refresh" size={11} />
          )}
          v{appVersion}
        </button>
      </div>
      {canSwitchProject ? (
        <button
          aria-expanded={projectSwitcherOpen}
          aria-haspopup="dialog"
          aria-label={t(language, "projectSwitcherTrigger").replace("{project}", () => projectName)}
          className="topbar-context project-switcher-trigger"
          onClick={(event) => onOpenProjectSwitcher(event.currentTarget)}
          title={t(language, "projectSwitcherTitle")}
          type="button"
        >
          {projectLabel}
          <Icon name="search" size={14} />
        </button>
      ) : (
        <div className="topbar-context">{projectLabel}</div>
      )}
      <div className="topbar-actions">
        <button
          className={`runtime-pill ${runtime.ompAvailable ? "is-ready" : "is-error"}`}
          onClick={onOpenSettings}
          title={t(language, runtime.ompAvailable ? "settings" : "workspaceOmpHint")}
          type="button"
        >
          <span aria-hidden="true" />
          <strong>{runtime.ompVersion ?? t(language, "ompUnavailable")}</strong>
        </button>
        {checkingUpdate && (
          <span aria-live="polite" className="update-check-pill">
            <span className="mini-loader" />
            {t(language, "updateChecking")}
          </span>
        )}
        {updateInfo?.hasUpdate && (
          <button
            className="button secondary update-pill"
            onClick={onUpdate}
            title={updateInfo.message}
            type="button"
          >
            <Icon name="spark" size={14} />
            {t(language, "updateNow")}
            {updateInfo.latestVersion ? ` ${updateInfo.latestVersion}` : ""}
          </button>
        )}
        {onOpenFileReferences && (
          <button
            aria-haspopup="dialog"
            aria-label={t(language, "fileRefsTitle")}
            className="icon-button"
            onClick={(event) => {
              event.currentTarget.focus({ preventScroll: true })
              onOpenFileReferences()
            }}
            title={t(language, "fileRefsTitle")}
            type="button"
          >
            <Icon name="at" />
          </button>
        )}
        <button
          aria-expanded={resourceHealthOpen}
          aria-haspopup="dialog"
          aria-label={resourceLabel}
          className={`topbar-tool resource-health-trigger is-${resourceHealth?.severity ?? "unknown"}`}
          onClick={onOpenResourceHealth}
          ref={resourceTriggerRef}
          title={resourceLabel}
          type="button"
        >
          <Icon name={resourceHealth?.severity === "ok" ? "check" : "alert"} />
          <span className="topbar-tool-label">{t(language, "resourceNav")}</span>
          {resourceCount > 0 && (
            <span aria-hidden="true" className="resource-health-badge">
              {resourceCount}
            </span>
          )}
        </button>
        <button
          aria-expanded={incidentCenterOpen}
          aria-haspopup="dialog"
          aria-label={incidentLabel}
          className={`topbar-tool incident-center-trigger${incidentActiveTerminalCount > 0 ? " has-active" : ""}`}
          onClick={onOpenIncidentCenter}
          ref={incidentTriggerRef}
          title={incidentLabel}
          type="button"
        >
          <Icon name="history" />
          <span className="topbar-tool-label">{t(language, "runtimeLogNav")}</span>
          {incidentActiveTerminalCount > 0 && (
            <span aria-hidden="true" className="incident-center-badge">
              {incidentActiveTerminalCount > 99 ? "99+" : incidentActiveTerminalCount}
            </span>
          )}
        </button>
        <span aria-atomic="true" aria-live="polite" className="sr-only">
          {incidentActiveTerminalCount > 0
            ? incidentLabel
            : t(language, "incidentNoActiveTerminals")}
        </span>
        {onReopenClosedSession && (
          <button
            aria-haspopup="dialog"
            aria-label={t(language, "reopenClosedSession")}
            className="icon-button"
            disabled={reopenClosedSessionDisabled || !runtime.ompAvailable}
            onClick={(event) => {
              if (document.querySelector('[aria-modal="true"]')) return
              event.currentTarget.focus({ preventScroll: true })
              onReopenClosedSession()
            }}
            title={t(language, "reopenClosedSession")}
            type="button"
          >
            <Icon name="reply" />
          </button>
        )}
        <button
          className={`icon-button${refreshing ? " is-spinning" : ""}`}
          disabled={refreshing}
          onClick={onRefresh}
          title={t(language, "refresh")}
          type="button"
        >
          <Icon name="refresh" />
        </button>
        <button
          aria-haspopup="dialog"
          aria-label={t(language, "navigationTitle")}
          aria-keyshortcuts="Control+Shift+P Meta+Shift+P"
          className="topbar-tool desktop-navigation-trigger"
          aria-disabled={!navigationAvailable}
          onClick={(event) => {
            if (!navigationAvailable) return
            event.currentTarget.focus({ preventScroll: true })
            onOpenNavigation()
          }}
          title={`${t(language, "navigationTitle")} (Ctrl/⌘+Shift+P)`}
          type="button"
        >
          <Icon name="command" />
        </button>
        <button
          className="topbar-tool topbar-settings"
          onClick={onOpenSettings}
          title={t(language, "settings")}
          type="button"
        >
          <Icon name="settings" />
          <span>{t(language, "settings")}</span>
        </button>
      </div>
    </header>
  )
}
