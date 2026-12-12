import { useId, useRef } from "react"
import { resolveClosedSavedTab, type RecentlyClosedTab } from "./closedSavedTab"
import { Icon } from "./Icon"
import { t, type Lang } from "./i18n"
import type { SessionSummary } from "./types"
import { useModalFocus } from "./useModalFocus"

interface Props {
  language: Lang
  records: readonly RecentlyClosedTab[]
  sessions: readonly SessionSummary[]
  onClose: () => void
  onReopen: (record: RecentlyClosedTab) => void
}

export function RecentlyClosedTabsDialog({
  language,
  records,
  sessions,
  onClose,
  onReopen,
}: Props) {
  const titleId = useId()
  const helpId = useId()
  const panel = useRef<HTMLElement>(null)
  const modalKey = useModalFocus(panel, onClose)

  return (
    <div
      className="settings-backdrop recently-closed-backdrop"
      onMouseDown={onClose}
      role="presentation"
    >
      <section
        aria-describedby={helpId}
        aria-labelledby={titleId}
        aria-modal="true"
        className="settings-panel recently-closed-dialog"
        onKeyDown={(event) => {
          modalKey(event)
          event.stopPropagation()
        }}
        onMouseDown={(event) => event.stopPropagation()}
        ref={panel}
        role="dialog"
        tabIndex={-1}
      >
        <header className="settings-header">
          <h2 id={titleId}>{t(language, "reopenClosedSession")}</h2>
          <button
            aria-label={t(language, "close")}
            className="icon-button"
            onClick={onClose}
            type="button"
          >
            <Icon name="close" />
          </button>
        </header>
        <p className="field-help" id={helpId}>
          {t(language, "recentlyClosedHelp")}
        </p>
        <div className="project-dialogue-results">
          {records.map((record) => {
            const session = resolveClosedSavedTab(record.identity, sessions)
            return (
              <button
                className="project-dialogue-hit recently-closed-session"
                disabled={!session}
                key={record.sequence}
                onClick={() => onReopen(record)}
                type="button"
              >
                <Icon name="reply" size={16} />
                <span>
                  <strong>
                    {session?.pinnedTitle ||
                      session?.title ||
                      t(language, "reopenClosedSessionUnavailable")}
                  </strong>
                  <small>{record.identity.cwd}</small>
                </span>
              </button>
            )
          })}
        </div>
      </section>
    </div>
  )
}
