import { useId, useMemo, useRef, useState } from "react"
import { Icon } from "./Icon"
import { t, type Lang } from "./i18n"
import type { SessionSummary, WorkspaceSummary } from "./types"
import { localeTag } from "./uiUtils"
import { useModalFocus } from "./useModalFocus"

interface ScheduledSessionsModalProps {
  language: Lang
  workspace: WorkspaceSummary
  workspaces: readonly WorkspaceSummary[]
  sessions: readonly SessionSummary[]
  onClose: () => void
}

export function ScheduledSessionsModal({
  language,
  workspace,
  workspaces,
  sessions,
  onClose,
}: ScheduledSessionsModalProps) {
  const panelRef = useRef<HTMLElement>(null)
  const titleId = useId()
  const helpId = useId()
  const onKeyDown = useModalFocus(panelRef, onClose)
  const [allVisible, setAllVisible] = useState(false)
  const matches = useMemo(() => {
    const candidates = allVisible
      ? sessions
      : sessions.filter((session) => session.projectKey === workspace.key)
    const ids = new Map<string, number>()
    const sessionPaths = new Map<string, number>()
    const idKey = (session: SessionSummary) => JSON.stringify([session.projectKey, session.id])
    for (const session of candidates) {
      const key = idKey(session)
      ids.set(key, (ids.get(key) ?? 0) + 1)
      if (allVisible) {
        sessionPaths.set(session.filePath, (sessionPaths.get(session.filePath) ?? 0) + 1)
      }
    }
    const projects = new Map<string, WorkspaceSummary | null>()
    const projectPaths = new Map<string, number>()
    if (allVisible) {
      for (const item of workspaces) {
        projects.set(item.key, projects.has(item.key) ? null : item)
        projectPaths.set(item.path, (projectPaths.get(item.path) ?? 0) + 1)
      }
    }
    return candidates
      .flatMap((session) => {
        const project = allVisible ? projects.get(session.projectKey) : workspace
        if (
          !project ||
          session.cwd !== project.path ||
          ids.get(idKey(session)) !== 1 ||
          !session.savedSchedule ||
          (allVisible &&
            (project.favoriteUnavailable ||
              projectPaths.get(project.path) !== 1 ||
              sessionPaths.get(session.filePath) !== 1))
        ) {
          return []
        }
        // Only a positively known saved summary, never a live queue or prompt body.
        return [{ session, schedule: session.savedSchedule, project }]
      })
      .sort((a, b) => a.schedule.earliestDueAt - b.schedule.earliestDueAt)
  }, [allVisible, workspace, workspaces, sessions])
  const formatter = useMemo(
    () =>
      new Intl.DateTimeFormat(localeTag(language), {
        dateStyle: "medium",
        timeStyle: "short",
      }),
    [language],
  )

  return (
    <div className="settings-backdrop" onMouseDown={onClose} role="presentation">
      <section
        aria-labelledby={titleId}
        aria-describedby={helpId}
        aria-modal="true"
        className="settings-panel codex-import-panel scheduled-sessions-panel"
        onKeyDown={onKeyDown}
        onMouseDown={(event) => event.stopPropagation()}
        role="dialog"
        ref={panelRef}
        tabIndex={-1}
      >
        <header className="settings-header">
          <h2 id={titleId}>{t(language, "sessionScheduleFilter")}</h2>
          <button
            aria-label={t(language, "close")}
            className="icon-button"
            onClick={onClose}
            type="button"
          >
            <Icon name="close" />
          </button>
        </header>
        <label className="scheduled-sessions-scope">
          <span>{t(language, "sessionScheduleScope")}</span>
          <select
            value={allVisible ? "all" : "project"}
            onChange={(event) => setAllVisible(event.currentTarget.value === "all")}
          >
            <option value="project">{t(language, "sessionScheduleCurrentProject")}</option>
            <option value="all">{t(language, "sessionScheduleAllVisible")}</option>
          </select>
        </label>
        <div
          aria-label={t(language, "sessionScheduleFilter")}
          className="settings-scroll scheduled-sessions-scroll"
          role="region"
          tabIndex={0}
        >
          <strong>{allVisible ? t(language, "sessionScheduleAllVisible") : workspace.name}</strong>
          {!allVisible && <small className="scheduled-project-path">{workspace.path}</small>}
          <p className="field-help" id={helpId}>
            {t(language, "sessionScheduleFilterHelp")}
          </p>
          <p role="status">
            {matches.length === 0
              ? t(language, "sessionScheduleNone")
              : t(language, "sessionScheduleCount").replace("{count}", String(matches.length))}
          </p>
          {matches.length > 0 && (
            <ol>
              {matches.map(({ session, schedule, project }) => (
                <li key={JSON.stringify([session.filePath, session.id, session.projectKey])}>
                  <strong>{session.title}</strong>
                  {allVisible && (
                    <small className="scheduled-project-path">
                      <bdi>{project.name}</bdi> · <bdi>{project.path}</bdi>
                    </small>
                  )}
                  <span>
                    {t(language, "sessionScheduleRow")
                      .replace("{count}", String(schedule.count))
                      .replace("{time}", formatter.format(schedule.earliestDueAt))}
                  </span>
                  <small>{session.filePath}</small>
                </li>
              ))}
            </ol>
          )}
        </div>
      </section>
    </div>
  )
}
