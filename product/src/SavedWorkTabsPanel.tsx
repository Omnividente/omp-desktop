import { useLayoutEffect, useRef, useState } from "react"
import { captureSavedWorkTabStamps } from "./api"
import { Icon } from "./Icon"
import { SavedWorkTabsChooser } from "./SavedWorkTabsChooser"
import { resolveClosedSavedTab } from "./closedSavedTab"
import { t, type Lang } from "./i18n"
import {
  bindWorkTabStamps,
  clearSavedWorkTabs,
  collectSavedWorkTabs,
  readSavedWorkTabs,
  readSavedWorkTabsRevision,
  removeSavedWorkTab,
  savedWorkTabAction,
  saveWorkTabs,
  SAVED_WORK_TABS_LIMIT,
} from "./savedWorkTabs"
import type { SavedWorkTab, SessionSummary, TerminalTab } from "./types"

// Compare labels as read, not as filesystem identities. HTML and accessible
// names collapse runs of whitespace; canonically equivalent text can look alike.
function displayKey(text: string): string {
  return text.normalize("NFC").trim().replace(/\s+/gu, " ")
}

interface SavedWorkTabsPanelProps {
  lang: Lang
  tabs: readonly TerminalTab[]
  sessions: readonly SessionSummary[]
  launchDisabled: boolean
  onResume: (target: SavedWorkTab) => void
}

export function SavedWorkTabsPanel({
  lang,
  tabs,
  sessions,
  launchDisabled,
  onResume,
}: SavedWorkTabsPanelProps) {
  const [saved, setSaved] = useState(readSavedWorkTabs)
  const [announcement, setAnnouncement] = useState<{ error: boolean; text: string } | null>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const [chooser, setChooser] = useState<{ revision: string | null } | null>(null)
  const chooseRef = useRef<HTMLButtonElement>(null)
  const restoreChooseFocus = useRef(false)
  useLayoutEffect(() => {
    if (!chooser && restoreChooseFocus.current) {
      restoreChooseFocus.current = false
      if (document.activeElement === document.body || !document.activeElement?.isConnected) {
        if (chooseRef.current && !chooseRef.current.disabled)
          chooseRef.current.focus({ preventScroll: true })
        else headingRef.current?.focus({ preventScroll: true })
      }
    }
  }, [chooser])
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const mounted = useRef(false)
  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const candidates = collectSavedWorkTabs(tabs).filter((target) =>
    resolveClosedSavedTab(target, sessions),
  )
  if (
    !chooser &&
    !announcement &&
    candidates.length === 0 &&
    saved.status !== "invalid" &&
    !saved.tabs.length
  )
    return null

  function openChooser() {
    if (chooser || launchDisabled || savingRef.current || candidates.length < 2) return
    const revision = readSavedWorkTabsRevision()
    if (revision === undefined) {
      setAnnouncement({ error: true, text: t(lang, "savedWorkTabsSaveFailed") })
      return
    }
    setChooser({ revision })
  }

  function closeChooser() {
    restoreChooseFocus.current =
      document.activeElement === document.body ||
      !!document.activeElement?.closest(".saved-work-chooser")
    setChooser(null)
  }

  async function save() {
    if (chooser || launchDisabled || savingRef.current || candidates.length > SAVED_WORK_TABS_LIMIT)
      return
    savingRef.current = true
    setSaving(true)
    setAnnouncement(null)
    try {
      const stamps = await captureSavedWorkTabStamps(candidates)
      if (!mounted.current) return
      const snapshot = bindWorkTabStamps(candidates, stamps)
      const result = snapshot ? saveWorkTabs(snapshot) : "invalid"
      setSaved(readSavedWorkTabs())
      setAnnouncement({
        error: result !== "saved",
        text: t(lang, result === "saved" ? "savedWorkTabsSaved" : "savedWorkTabsSaveFailed"),
      })
    } catch {
      if (mounted.current)
        setAnnouncement({ error: true, text: t(lang, "savedWorkTabsVerificationFailed") })
    } finally {
      if (mounted.current) {
        savingRef.current = false
        setSaving(false)
      }
    }
  }

  function clear() {
    if (chooser || savingRef.current) return
    const result = clearSavedWorkTabs()
    if (result === "cleared") headingRef.current?.focus({ preventScroll: true })
    setSaved(readSavedWorkTabs())
    setAnnouncement({
      error: result !== "cleared",
      text: t(lang, result === "cleared" ? "savedWorkTabsCleared" : "savedWorkTabsSaveFailed"),
    })
  }

  function remove(target: SavedWorkTab, button: HTMLButtonElement) {
    if (chooser || savingRef.current) return
    const result = removeSavedWorkTab(target)
    if ((result === "removed" || result === "stale") && document.activeElement === button) {
      headingRef.current?.focus({ preventScroll: true })
    }
    setSaved(readSavedWorkTabs())
    setAnnouncement({
      error: result !== "removed",
      text: t(
        lang,
        result === "removed"
          ? "savedWorkTabRemoved"
          : result === "stale"
            ? "savedWorkTabChanged"
            : "savedWorkTabsSaveFailed",
      ),
    })
  }

  const rowCounts = new Map<string, number>()
  const rows = saved.tabs.map((target) => {
    const session = resolveClosedSavedTab(target, sessions)
    // Only confirmed, visible sessions may contribute a title or a path.
    const group = session
      ? JSON.stringify([displayKey(session.title), displayKey(target.cwd)])
      : null
    if (group !== null) rowCounts.set(group, (rowCounts.get(group) ?? 0) + 1)
    return { target, session, group }
  })

  return (
    <section
      aria-busy={saving}
      className="workspace-recent saved-work-tabs"
      aria-label={t(lang, "savedWorkTabs")}
    >
      <div className="workspace-recent-heading">
        <h2 ref={headingRef} tabIndex={-1}>
          {t(lang, "savedWorkTabs")}
        </h2>
      </div>
      <p>{t(lang, "savedWorkTabsDescription")}</p>
      <div
        className="saved-work-tabs-actions"
        key={chooser ? "actions:choosing" : "actions:ordinary"}
      >
        {candidates.length > 0 && (
          <button
            className="button secondary"
            disabled={
              launchDisabled ||
              saving ||
              !!chooser ||
              saved.status !== "ready" ||
              candidates.length > SAVED_WORK_TABS_LIMIT
            }
            onClick={() => void save()}
            type="button"
          >
            {t(lang, saved.tabs.length ? "savedWorkTabsReplace" : "savedWorkTabsSave").replace(
              "{count}",
              String(candidates.length),
            )}
          </button>
        )}
        {candidates.length > 1 && (
          <button
            ref={chooseRef}
            className="button secondary saved-work-tabs-choose"
            aria-haspopup="dialog"
            disabled={launchDisabled || saving || !!chooser || saved.status !== "ready"}
            onKeyDown={(event) => {
              if (event.key === "Enter" && event.repeat) event.preventDefault()
            }}
            onClick={openChooser}
            type="button"
          >
            {t(lang, "savedWorkTabsChoose")}
          </button>
        )}
        {(saved.tabs.length > 0 || saved.status === "invalid") && (
          <button
            className="button secondary"
            disabled={saving || !!chooser}
            onClick={clear}
            type="button"
          >
            {t(lang, "savedWorkTabsClear")}
          </button>
        )}
      </div>
      {candidates.length > SAVED_WORK_TABS_LIMIT && (
        <p>{t(lang, "savedWorkTabsLimit").replace("{count}", String(SAVED_WORK_TABS_LIMIT))}</p>
      )}
      {saved.status !== "ready" && (
        <p>
          {t(lang, saved.status === "invalid" ? "savedWorkTabsInvalid" : "savedWorkTabsStorage")}
        </p>
      )}
      {announcement && <p role={announcement.error ? "alert" : "status"}>{announcement.text}</p>}
      {saved.tabs.length > 0 && (
        <ol
          className="recent-list saved-work-tabs-list"
          key={chooser ? "list:choosing" : "list:ordinary"}
        >
          {rows.map(({ target, session, group }, index) => {
            const showPath = group !== null && (rowCounts.get(group) ?? 0) > 1
            const position = showPath
              ? t(lang, "savedWorkTabPosition").replace("{position}", String(index + 1))
              : null
            const title = session?.title ?? t(lang, "savedWorkTabsMissing")
            const description = session
              ? `${title} · ${target.cwd}${position ? ` · ${position} · ${target.filePath}` : ""}`
              : `${title} (${index + 1})`
            const action = savedWorkTabAction(target, tabs)
            const label = t(
              lang,
              action.kind === "focus" ? "savedWorkTabsFocus" : "savedWorkTabsOpen",
            )
            return (
              <li className="recent-session" key={target.filePath}>
                <button
                  aria-label={session ? `${label}: ${description}` : undefined}
                  className="button secondary saved-work-tabs-resume"
                  disabled={
                    !session || launchDisabled || saving || !!chooser || action.kind === "blocked"
                  }
                  onClick={() => onResume(target)}
                  type="button"
                >
                  <span className="recent-icon">
                    <Icon name={session ? "history" : "alert"} />
                  </span>
                  <span className="recent-copy">
                    <strong title={title}>{title}</strong>
                    {session && <small title={target.cwd}>{target.cwd}</small>}
                    {position && (
                      <small>
                        {position} · <bdi>{target.filePath}</bdi>
                      </small>
                    )}
                    {session && action.kind !== "resume" && (
                      <small>
                        {action.kind === "focus" ? label : t(lang, "savedWorkTabsAlreadyOpen")}
                      </small>
                    )}
                  </span>
                  {session && <Icon name="arrow" size={16} />}
                </button>
                <button
                  aria-label={`${t(lang, "savedWorkTabRemove")}: ${description}`}
                  className="button secondary saved-work-tabs-remove"
                  disabled={saving || !!chooser}
                  onClick={(event) => remove(target, event.currentTarget)}
                  title={t(lang, "savedWorkTabRemove")}
                  type="button"
                >
                  <Icon name="close" size={14} />
                </button>
              </li>
            )
          })}
        </ol>
      )}
      {chooser && (
        <SavedWorkTabsChooser
          lang={lang}
          candidates={candidates}
          tabs={tabs}
          sessions={sessions}
          disabled={launchDisabled}
          revision={chooser.revision}
          onClose={closeChooser}
          onSaved={() => {
            setSaved(readSavedWorkTabs())
            setAnnouncement({ error: false, text: t(lang, "savedWorkTabsSaved") })
            closeChooser()
          }}
        />
      )}
    </section>
  )
}
