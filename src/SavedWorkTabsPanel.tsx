import { useLayoutEffect, useRef, useState } from "react"
import { captureSavedWorkTabStamps } from "./api"
import { Icon } from "./Icon"
import { resolveClosedSavedTab } from "./closedSavedTab"
import { t, type Lang } from "./i18n"
import {
  bindWorkTabStamps,
  clearSavedWorkTabs,
  collectSavedWorkTabs,
  readSavedWorkTabs,
  removeSavedWorkTab,
  savedWorkTabAction,
  saveWorkTabs,
  SAVED_WORK_TABS_LIMIT,
} from "./savedWorkTabs"
import type { SavedWorkTab, SessionSummary, TerminalTab } from "./types"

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
  if (!announcement && candidates.length === 0 && saved.status !== "invalid" && !saved.tabs.length)
    return null

  async function save() {
    if (launchDisabled || savingRef.current || candidates.length > SAVED_WORK_TABS_LIMIT) return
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
    if (savingRef.current) return
    const result = clearSavedWorkTabs()
    if (result === "cleared") headingRef.current?.focus({ preventScroll: true })
    setSaved(readSavedWorkTabs())
    setAnnouncement({
      error: result !== "cleared",
      text: t(lang, result === "cleared" ? "savedWorkTabsCleared" : "savedWorkTabsSaveFailed"),
    })
  }

  function remove(target: SavedWorkTab, button: HTMLButtonElement) {
    if (savingRef.current) return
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
      <div className="saved-work-tabs-actions">
        {candidates.length > 0 && (
          <button
            className="button secondary"
            disabled={
              launchDisabled ||
              saving ||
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
        {(saved.tabs.length > 0 || saved.status === "invalid") && (
          <button className="button secondary" disabled={saving} onClick={clear} type="button">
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
        <ol className="recent-list saved-work-tabs-list">
          {saved.tabs.map((target, index) => {
            const session = resolveClosedSavedTab(target, sessions)
            const title = session?.title ?? t(lang, "savedWorkTabsMissing")
            const action = savedWorkTabAction(target, tabs)
            const label = t(
              lang,
              action.kind === "focus" ? "savedWorkTabsFocus" : "savedWorkTabsOpen",
            )
            return (
              <li className="recent-session" key={target.filePath}>
                <button
                  aria-label={session ? `${label}: ${title} · ${target.cwd}` : undefined}
                  className="button secondary saved-work-tabs-resume"
                  disabled={!session || launchDisabled || saving || action.kind === "blocked"}
                  onClick={() => onResume(target)}
                  type="button"
                >
                  <span className="recent-icon">
                    <Icon name={session ? "history" : "alert"} />
                  </span>
                  <span className="recent-copy">
                    <strong title={title}>{title}</strong>
                    {session && <small title={target.cwd}>{target.cwd}</small>}
                    {session && action.kind !== "resume" && (
                      <small>
                        {action.kind === "focus" ? label : t(lang, "savedWorkTabsAlreadyOpen")}
                      </small>
                    )}
                  </span>
                  {session && <Icon name="arrow" size={16} />}
                </button>
                <button
                  aria-label={`${t(lang, "savedWorkTabRemove")}: ${title}${session ? ` · ${target.cwd}` : ` (${index + 1})`}`}
                  className="button secondary saved-work-tabs-remove"
                  disabled={saving}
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
    </section>
  )
}
