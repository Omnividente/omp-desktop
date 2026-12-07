import { useId, useMemo, useRef } from "react"
import { Icon } from "./Icon"
import { t, type Lang } from "./i18n"
import type { SessionSummary } from "./types"
import { localeTag } from "./uiUtils"
import { useModalFocus } from "./useModalFocus"

interface ScheduledSessionsModalProps {
  language: Lang
  projectName: string
  projectPath: string
  sessions: SessionSummary[]
  onClose: () => void
}

export function ScheduledSessionsModal({
  language,
  projectName,
  projectPath,
  sessions,
  onClose,
}: ScheduledSessionsModalProps) {
  const panelRef = useRef<HTMLElement>(null)
  const titleId = useId()
  const helpId = useId()
  const onKeyDown = useModalFocus(panelRef, onClose)
  const matches = useMemo(() => {
    const ids = new Map<string, number>()
    for (const { id } of sessions) ids.set(id, (ids.get(id) ?? 0) + 1)
    return sessions
      .flatMap((session) =>
        session.savedSchedule && session.cwd === projectPath && ids.get(session.id) === 1
          ? [{ session, schedule: session.savedSchedule }]
          : [],
      )
      .sort((a, b) => a.schedule.earliestDueAt - b.schedule.earliestDueAt)
  }, [projectPath, sessions])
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
        <div
          aria-label={t(language, "sessionScheduleFilter")}
          className="settings-scroll scheduled-sessions-scroll"
          role="region"
          tabIndex={0}
        >
          <strong>{projectName}</strong>
          <p className="field-help" id={helpId}>
            {t(language, "sessionScheduleFilterHelp")}
          </p>
          {matches.length === 0 ? (
            <p>{t(language, "sessionScheduleNone")}</p>
          ) : (
            <ol>
              {matches.map(({ session, schedule }) => (
                <li key={session.filePath}>
                  <strong>{session.title}</strong>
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
