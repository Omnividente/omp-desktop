import { useId, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Icon } from "./Icon"
import { t, type Lang } from "./i18n"
import { sameProjectSessionIdentity } from "./projectSessionShortcutStore"
import {
  readReferenceMarks,
  referenceMarkKey,
  referenceMarksKey,
  resolveReferenceSessions,
  type ReferenceSessionGroup,
} from "./transcriptReferenceMarks"
import type { SessionSummary, WorkspaceSummary } from "./types"

export function ReferenceSessionsPanel({
  lang,
  sessions,
  workspaces,
  readerOpen,
  onRead,
}: {
  lang: Lang
  sessions: readonly SessionSummary[]
  workspaces: readonly WorkspaceSummary[]
  readerOpen: boolean
  onRead: (session: SessionSummary) => boolean
}) {
  const listId = useId()
  const disclosure = useRef<HTMLButtonElement>(null)
  const [snapshot, setSnapshot] = useState(readReferenceMarks)
  const [expanded, setExpanded] = useState(false)
  const [visited, setVisited] = useState(false)
  const [changed, setChanged] = useState(false)
  const activeRead = useRef<HTMLButtonElement | null>(null)
  const readerOrigin = useRef<HTMLButtonElement | null>(null)
  const resolved = useMemo(
    () =>
      expanded && snapshot.ok
        ? resolveReferenceSessions(snapshot.marks, sessions, workspaces)
        : null,
    [expanded, snapshot, sessions, workspaces],
  )
  useLayoutEffect(() => {
    if (!readerOpen) setSnapshot(readReferenceMarks())
  }, [readerOpen])
  useLayoutEffect(() => {
    const refresh = (event: StorageEvent) => {
      if (event.key === referenceMarksKey || event.key === null) setSnapshot(readReferenceMarks())
    }
    window.addEventListener("storage", refresh)
    return () => window.removeEventListener("storage", refresh)
  }, [])
  useLayoutEffect(() => {
    if (activeRead.current && !activeRead.current.isConnected) {
      activeRead.current = null
      if (!readerOpen && document.activeElement === document.body)
        disclosure.current?.focus({ preventScroll: true })
    }
  }, [resolved, readerOpen])

  useLayoutEffect(() => {
    if (readerOpen || !readerOrigin.current) return
    const origin = readerOrigin.current
    readerOrigin.current = null
    // The usual modal close restores the original Read button. If that row
    // disappeared while its reader was open, restore the surviving disclosure
    // only when no newer focus target owns the keyboard.
    const target = origin.isConnected && !origin.closest("[hidden]") ? origin : disclosure.current
    if (document.activeElement === document.body) target?.focus({ preventScroll: true })
    // Project selection resets Home's scroll position, while modal focus
    // restoration deliberately prevents scrolling. Reveal only our restored
    // focus target, never a different control the user chose.
    if (target?.isConnected && document.activeElement === target)
      target.scrollIntoView?.({ block: "nearest" })
  }, [readerOpen])

  function refresh() {
    setSnapshot(readReferenceMarks())
    setChanged(false)
  }

  function open(row: ReferenceSessionGroup, button: HTMLButtonElement) {
    // Storage can change independently of the visible catalog. Read again at
    // the explicit gesture boundary and require the same group membership.
    const current = readReferenceMarks()
    const now = current.ok
      ? resolveReferenceSessions(current.marks, sessions, workspaces).rows.find(
          (item) => item.key === row.key,
        )
      : undefined
    if (
      !now ||
      !sameProjectSessionIdentity(now.session, row.session) ||
      now.session.projectKey !== row.session.projectKey ||
      now.marks.length !== row.marks.length ||
      now.marks.some((mark, index) => referenceMarkKey(mark) !== referenceMarkKey(row.marks[index]))
    ) {
      disclosure.current?.focus({ preventScroll: true })
      setSnapshot(current)
      setChanged(current.ok)
      return
    }
    setChanged(false)
    button.focus({ preventScroll: true })
    if (onRead(now.session)) readerOrigin.current = button
  }

  if (snapshot.ok && !snapshot.marks.length && !visited) return null
  return (
    <div className="project-bookmarks reference-session-shelf">
      <button
        ref={disclosure}
        aria-controls={listId}
        aria-expanded={expanded}
        className="button secondary project-bookmark-disclosure"
        type="button"
        onKeyDown={(event) => {
          if (event.key === "Enter" && event.repeat) event.preventDefault()
        }}
        onClick={() => {
          refresh()
          setVisited(true)
          setExpanded(!expanded)
        }}
      >
        <Icon name="star" size={14} />
        <span className="reference-session-heading">{t(lang, "referenceSessionsTitle")}</span>
        {snapshot.ok && <span className="muted-count">{snapshot.marks.length}</span>}
      </button>
      <div id={listId} hidden={!expanded}>
        {expanded &&
          (!snapshot.ok ? (
            <p className="field-help" role="status">
              {t(lang, "referenceSessionsUnavailable")}{" "}
              <button
                type="button"
                className="button secondary"
                onClick={() => {
                  disclosure.current?.focus({ preventScroll: true })
                  refresh()
                }}
              >
                {t(lang, "refresh")}
              </button>
            </p>
          ) : (
            resolved && (
              <>
                <p className="field-help">{t(lang, "referenceSessionsHelp")}</p>
                {changed && <p role="status">{t(lang, "referenceSessionsChanged")}</p>}
                {resolved.unavailable > 0 && (
                  <p role="status" className="field-help">
                    {t(lang, "referenceSessionsMissing").replace(
                      "{count}",
                      String(resolved.unavailable),
                    )}
                  </p>
                )}
                {snapshot.marks.length === 0 && (
                  <p role="status">{t(lang, "referenceSessionsEmpty")}</p>
                )}
                {resolved.rows.length > 0 && (
                  <ul className="recent-list reference-session-list">
                    {resolved.rows.map((row) => (
                      <li className="recent-session" key={row.key}>
                        <div className="recent-copy">
                          <strong>
                            <bdi>{row.session.title}</bdi>
                          </strong>
                          <small>
                            <bdi>{row.workspace.name}</bdi> ·{" "}
                            {t(lang, "referenceSessionsCount").replace(
                              "{count}",
                              String(row.marks.length),
                            )}
                          </small>
                          <small className="reference-session-path">
                            <bdi>{row.workspace.path}</bdi>
                          </small>
                          <small className="reference-session-path">
                            <bdi>{row.session.filePath}</bdi>
                          </small>
                        </div>
                        <button
                          type="button"
                          className="button secondary"
                          aria-label={`${t(lang, "transcriptRead")}: ${row.session.title} · ${row.session.filePath}`}
                          onFocus={(event) => {
                            activeRead.current = event.currentTarget
                          }}
                          onBlur={(event) => {
                            if (event.relatedTarget) activeRead.current = null
                          }}
                          onClick={(event) => open(row, event.currentTarget)}
                          onKeyDown={(event) => {
                            if (event.key === "Enter" && event.repeat) event.preventDefault()
                          }}
                        >
                          {t(lang, "transcriptRead")}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )
          ))}
      </div>
    </div>
  )
}
