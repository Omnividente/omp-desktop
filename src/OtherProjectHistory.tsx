import { Icon } from "./Icon"
import { t, type Lang } from "./i18n"
import type { OtherProjectHistoryRow } from "./otherProjectHistoryModel"
import type { SessionSummary } from "./types"
import { formatRelative } from "./uiUtils"

interface OtherProjectHistoryProps {
  lang: Lang
  rows: OtherProjectHistoryRow[]
  onRead: (session: SessionSummary) => void
}

export function OtherProjectHistory({ lang, rows, onRead }: OtherProjectHistoryProps) {
  if (!rows.length) return null
  return (
    <details className="recent-card other-project-history">
      <summary>{t(lang, "otherProjectHistory")}</summary>
      <p>{t(lang, "otherProjectHistoryHelp")}</p>
      <ul className="other-project-history-list">
        {rows.map(({ workspace, session }) => (
          <li key={session.filePath}>
            <button
              className="recent-resume"
              onClick={(event) => {
                event.currentTarget.focus({ preventScroll: true })
                onRead(session)
              }}
              title={workspace.path}
              type="button"
            >
              <span className="recent-icon">
                <Icon name="history" />
              </span>
              <span className="recent-copy">
                <strong>{session.title}</strong>
                <small>
                  {workspace.name} · {formatRelative(session.updatedAt, lang)}
                </small>
                <small>{workspace.path}</small>
              </span>
              <span className="other-project-history-read">{t(lang, "transcriptRead")}</span>
            </button>
          </li>
        ))}
      </ul>
    </details>
  )
}
