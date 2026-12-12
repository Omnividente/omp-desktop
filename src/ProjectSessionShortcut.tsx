import { type MouseEvent, useMemo, useRef, useState } from "react"
import { Icon } from "./Icon"
import { t, type Lang } from "./i18n"
import {
  matchingProjectSession,
  readProjectSessionShortcut,
  writeProjectSessionShortcut,
  type ProjectShortcutSnapshot,
} from "./projectSessionShortcutStore"
import type { SessionSummary } from "./types"

interface ProjectSessionShortcutProps {
  project: string
  sessions: readonly SessionSummary[]
  selected: SessionSummary | null
  lang: Lang
  onRead: (session: SessionSummary) => void
}

function read(project: string): ProjectShortcutSnapshot {
  try {
    return readProjectSessionShortcut(window.localStorage, project)
  } catch {
    return { kind: "unavailable" }
  }
}

export function ProjectSessionShortcut({
  project,
  sessions,
  selected,
  lang,
  onRead,
}: ProjectSessionShortcutProps) {
  const [snapshot, setSnapshot] = useState(() => read(project))
  const [message, setMessage] = useState<"changed" | "unavailable" | "saved" | "removed" | null>(
    null,
  )
  const headingRef = useRef<HTMLHeadingElement>(null)
  const stored = snapshot.kind === "stored" && snapshot.project === project ? snapshot : null
  const canSave = snapshot.kind === "empty" || stored !== null
  const invalid = snapshot.kind === "invalid" && snapshot.project === project
  const known = useMemo(
    () => (stored ? matchingProjectSession(sessions, stored.identity) : null),
    [sessions, stored],
  )
  const candidate = useMemo(
    () => (selected ? matchingProjectSession(sessions, selected) : null),
    [sessions, selected],
  )

  const commit = (session: SessionSummary | null, event: MouseEvent<HTMLButtonElement>) => {
    let outcome: ReturnType<typeof writeProjectSessionShortcut> = "unavailable"
    try {
      outcome = writeProjectSessionShortcut(window.localStorage, project, snapshot, session)
    } catch {
      // Access to localStorage itself can be denied.
    }
    if (outcome !== "unavailable") {
      const current = read(project)
      if (current.kind === "unavailable") {
        outcome = "unavailable"
      } else {
        const confirmed = session
          ? current.kind === "stored" &&
            matchingProjectSession([session], current.identity) === session
          : current.kind === "empty"
        if (outcome === "saved" && !confirmed) outcome = "changed"
      }
      if (document.activeElement === event.currentTarget)
        headingRef.current?.focus({ preventScroll: true })
      setSnapshot(current)
    }
    setMessage(outcome === "saved" ? (session ? "saved" : "removed") : outcome)
  }

  if (!stored && !candidate && !invalid && !message) return null

  return (
    <section
      className="recent-card project-session-shortcut"
      aria-label={t(lang, "projectSessionShortcut")}
    >
      <div className="card-heading">
        <h2 ref={headingRef} tabIndex={-1}>
          {t(lang, "projectSessionShortcut")}
        </h2>
      </div>
      {known ? (
        <div className="recent-session">
          <div className="recent-copy">
            <strong title={known.title}>{known.title}</strong>
            <small title={known.filePath}>{known.filePath}</small>
          </div>
          <div className="project-shortcut-actions">
            <button
              type="button"
              className="button secondary"
              onClick={(event) => {
                event.currentTarget.focus({ preventScroll: true })
                onRead(known)
              }}
            >
              <Icon name="history" size={14} />
              {t(lang, "transcriptRead")}
            </button>
          </div>
        </div>
      ) : stored ? (
        <p>{t(lang, "projectSessionShortcutMissing")}</p>
      ) : null}
      {invalid && <p role="status">{t(lang, "projectSessionShortcutInvalid")}</p>}
      {snapshot.kind === "unavailable" || message === "unavailable" ? (
        <p role="status">{t(lang, "projectSessionShortcutUnavailable")}</p>
      ) : null}
      {message === "changed" && <p role="status">{t(lang, "projectSessionShortcutChanged")}</p>}
      {message === "saved" && <p role="status">{t(lang, "projectSessionShortcutSaved")}</p>}
      {message === "removed" && <p role="status">{t(lang, "projectSessionShortcutRemoved")}</p>}
      <div className="project-shortcut-actions">
        {candidate && candidate.filePath !== known?.filePath && canSave && (
          <button
            type="button"
            className="button secondary"
            onClick={(event) => commit(candidate, event)}
          >
            <Icon name="pin" size={14} />
            <span>
              {t(lang, stored ? "projectSessionShortcutReplace" : "projectSessionShortcutSave")}
              {": "}
              {candidate.title}
            </span>
          </button>
        )}
        {(stored || invalid) && (
          <button
            type="button"
            className="button secondary"
            onClick={(event) => commit(null, event)}
          >
            {t(lang, "projectSessionShortcutRemove")}
          </button>
        )}
      </div>
    </section>
  )
}
