import { useEffect, useId, useMemo, useState, type ReactNode } from "react"
import { Icon } from "./Icon"
import { t, type Lang } from "./i18n"
import {
  projectTranscriptBookmarks,
  readTranscriptBookmarks,
  type TranscriptBookmark,
} from "./transcriptBookmarks"
import type { SessionSummary } from "./types"
import { formatRelative } from "./uiUtils"

export type OpenProjectBookmark = (session: SessionSummary, bookmark: TranscriptBookmark) => void

export function ProjectTranscriptBookmarks({
  language,
  sessions,
  readerOpen,
  onOpen,
  sessionShortcut,
}: {
  language: Lang
  sessions: SessionSummary[]
  readerOpen: boolean
  onOpen: OpenProjectBookmark
  sessionShortcut?: ReactNode
}) {
  const listId = useId()
  const [expanded, setExpanded] = useState(false)
  const [bookmarks, setBookmarks] = useState(readTranscriptBookmarks)
  useEffect(() => {
    // The local bookmark store can change while the reader is open.
    if (!readerOpen) setBookmarks(readTranscriptBookmarks())
  }, [readerOpen])
  const entries = useMemo(
    () => projectTranscriptBookmarks(bookmarks, sessions),
    [bookmarks, sessions],
  )
  if (entries.length === 0 && !sessionShortcut) return null

  return (
    <section className="recent-card project-saved-history">
      {sessionShortcut}
      {entries.length > 0 && (
        <div className="project-bookmarks">
          <button
            aria-controls={listId}
            aria-expanded={expanded}
            className="button secondary project-bookmark-disclosure"
            onClick={() => setExpanded((open) => !open)}
            type="button"
          >
            <Icon name="pin" size={14} />
            {t(language, "projectTranscriptBookmarks")}
            <span aria-hidden="true" className="muted-count">
              {entries.length}
            </span>
          </button>
          <ul className="recent-list" hidden={!expanded} id={listId}>
            {entries.map(({ bookmark, session }) => (
              <li key={session.filePath}>
                <button
                  className="recent-resume"
                  onClick={(event) => {
                    event.currentTarget.focus({ preventScroll: true })
                    onOpen(session, bookmark)
                  }}
                  type="button"
                  title={session.filePath}
                  aria-label={`${t(language, "transcriptGoToBookmark")}: ${session.title}`}
                >
                  <span className="recent-copy">
                    <strong>{session.title}</strong>
                    <small>{formatRelative(session.updatedAt, language)}</small>
                  </span>
                  <Icon name="arrow" size={14} />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}
