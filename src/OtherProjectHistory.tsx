import { useMemo, useRef, useState } from "react"
import { Icon } from "./Icon"
import { t, type Lang } from "./i18n"
import { listOtherProjectHistory } from "./otherProjectHistoryModel"
import type { SessionSummary, WorkspaceSummary } from "./types"
import { formatRelative } from "./uiUtils"

interface OtherProjectHistoryProps {
  lang: Lang
  sessions: readonly SessionSummary[]
  workspaces: readonly WorkspaceSummary[]
  projectKey: string
  onRead: (session: SessionSummary) => void
}

export function OtherProjectHistory({
  lang,
  sessions,
  workspaces,
  projectKey,
  onRead,
}: OtherProjectHistoryProps) {
  const [query, setQuery] = useState("")
  const search = useRef<HTMLInputElement>(null)
  const { rows, more } = useMemo(
    () => listOtherProjectHistory(sessions, workspaces, projectKey, query, lang),
    [sessions, workspaces, projectKey, query, lang],
  )
  const isSearching = query.trim().length > 0
  if (!rows.length && !isSearching) return null
  return (
    <details className="recent-card other-project-history">
      <summary>{t(lang, "otherProjectHistory")}</summary>
      <p>{t(lang, "otherProjectHistoryHelp")}</p>
      <div className="search-box other-project-title-search">
        <Icon name="search" size={15} />
        <input
          aria-label={t(lang, "otherProjectHistorySearch")}
          maxLength={200}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t(lang, "otherProjectHistorySearch")}
          ref={search}
          type="text"
          value={query}
        />
        {query && (
          <button
            aria-label={t(lang, "clearSearch")}
            onClick={() => {
              setQuery("")
              search.current?.focus()
            }}
            type="button"
          >
            <Icon name="close" size={13} />
          </button>
        )}
      </div>
      {isSearching && (
        <p role="status">
          {!rows.length
            ? t(lang, "otherProjectHistoryNoMatches")
            : more
              ? t(lang, "otherProjectHistoryMoreMatches")
              : ""}
        </p>
      )}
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
