import { useLayoutEffect, useMemo, useRef, useState } from "react"
import { Icon } from "./Icon"
import { t, type Lang } from "./i18n"
import {
  isOtherProjectHistoryFuzzyQuery,
  OtherProjectHistorySearchRunner,
  OTHER_PROJECT_HISTORY_QUERY_LIMIT,
} from "./otherProjectHistoryModel"
import type { SessionSummary, WorkspaceSummary } from "./types"
import { formatRelative } from "./uiUtils"

interface OtherProjectHistoryProps {
  lang: Lang
  sessions: readonly SessionSummary[]
  workspaces: readonly WorkspaceSummary[]
  projectKey: string
  platform: string
  onRead: (session: SessionSummary) => void
}

export function OtherProjectHistory({
  lang,
  sessions,
  workspaces,
  projectKey,
  platform,
  onRead,
}: OtherProjectHistoryProps) {
  const [query, setQuery] = useState("")
  const [expanded, setExpanded] = useState(false)
  const search = useRef<HTMLInputElement>(null)
  const activeFuzzy = expanded && isOtherProjectHistoryFuzzyQuery(query, platform)
  const runner = useMemo(
    () => new OtherProjectHistorySearchRunner(sessions, workspaces, projectKey, lang, platform),
    [sessions, workspaces, projectKey, lang, platform],
  )
  const result = useMemo(
    () => runner.lookup(sessions, workspaces, projectKey, query, lang, platform, activeFuzzy),
    [runner, sessions, workspaces, projectKey, query, lang, platform, activeFuzzy],
  )
  // Only a committed view owns the retained index and result. A speculative
  // active render while closed searches uncached, and never replaces the
  // committed result. Closing or changing scope retires the expensive data.
  useLayoutEffect(() => () => runner.clear(), [runner])
  useLayoutEffect(() => {
    runner.rememberCommitted(
      sessions,
      workspaces,
      projectKey,
      query,
      lang,
      platform,
      activeFuzzy,
      result,
    )
  }, [runner, sessions, workspaces, projectKey, query, lang, platform, activeFuzzy, result])
  const { rows, more } = result
  const tooLong = query.length > OTHER_PROJECT_HISTORY_QUERY_LIMIT
  const isSearching = tooLong || query.trim().length > 0
  if (!rows.length && !isSearching) return null
  return (
    <details
      className="recent-card other-project-history"
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary>{t(lang, "otherProjectHistory")}</summary>
      <p>{t(lang, "otherProjectHistoryHelp")}</p>
      <div className="search-box other-project-title-search">
        <Icon name="search" size={15} />
        <input
          aria-label={t(lang, "otherProjectHistorySearch")}
          aria-invalid={tooLong || undefined}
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
          {tooLong
            ? t(lang, "otherProjectHistoryTooLong").replace(
                "{limit}",
                String(OTHER_PROJECT_HISTORY_QUERY_LIMIT),
              )
            : !rows.length
              ? t(lang, "otherProjectHistoryNoMatches")
              : more
                ? t(lang, "otherProjectHistoryMoreMatches")
                : ""}
        </p>
      )}
      <ul className="other-project-history-list">
        {rows.map(({ workspace, session }) => (
          // A pending native Space/pointer activation belongs to the old
          // session identity, never to a replacement occupying the same path.
          <li
            key={JSON.stringify([
              session.filePath,
              session.id,
              session.projectKey,
              session.cwd,
              session.createdAt,
            ])}
          >
            <button
              className="recent-resume"
              onClick={(event) => {
                event.currentTarget.focus({ preventScroll: true })
                onRead(session)
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && event.repeat) event.preventDefault()
              }}
              title={isSearching ? session.filePath : workspace.path}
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
                {isSearching && (
                  <>
                    <small>
                      {t(lang, "sessionDetailsFile")}: <bdi>{session.filePath}</bdi>
                    </small>
                    <small>
                      {t(lang, "sessionDetailsId")}: <bdi>{session.id}</bdi>
                    </small>
                    {session.model && (
                      <small>
                        {t(lang, "sessionDetailsModel")}: <bdi>{session.model}</bdi>
                      </small>
                    )}
                  </>
                )}
              </span>
              <span className="other-project-history-read">{t(lang, "transcriptRead")}</span>
            </button>
          </li>
        ))}
      </ul>
    </details>
  )
}
