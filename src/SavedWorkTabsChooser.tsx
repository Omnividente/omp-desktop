import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from "react"
import { captureSavedWorkTabStamps } from "./api"
import { resolveClosedSavedTab } from "./closedSavedTab"
import { Icon } from "./Icon"
import { t, type Lang } from "./i18n"
import {
  bindWorkTabStamps,
  readSavedWorkTabsRevision,
  saveWorkTabs,
  SAVED_WORK_TABS_LIMIT,
} from "./savedWorkTabs"
import type { SessionSummary, TerminalTab, WorkTabStampRequest } from "./types"
import { useModalFocus } from "./useModalFocus"

interface Choice {
  key: string
  request: WorkTabStampRequest
  title: string
}

function choicesFor(
  candidates: readonly WorkTabStampRequest[],
  tabs: readonly TerminalTab[],
  sessions: readonly SessionSummary[],
): Choice[] {
  return candidates.flatMap((request) => {
    const tab = tabs.find((item) => item.id === request.terminalId)
    const session = resolveClosedSavedTab(request, sessions)
    if (!tab || !session) return []
    return [
      {
        // A terminal can keep its UI identity while a different process or
        // saved-session binding replaces it. Selection belongs to this run.
        key: JSON.stringify([
          request.terminalId,
          request.filePath,
          request.id,
          request.cwd,
          request.createdAt,
          tab.processId,
          tab.toolApprovalScope,
        ]),
        request,
        title: tab.workingLabel || session.pinnedTitle || session.title,
      },
    ]
  })
}

function ChoiceRow({
  choice,
  checked,
  disabled,
  onChange,
}: {
  choice: Choice
  checked: boolean
  disabled: boolean
  onChange: (checked: boolean) => void
}) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const restoreFocus = useRef(false)
  const bindInput = useCallback((input: HTMLInputElement | null) => {
    if (!input) {
      restoreFocus.current = inputRef.current === document.activeElement
      inputRef.current = null
      return
    }
    inputRef.current = input
    if (restoreFocus.current && document.activeElement === document.body && !input.disabled)
      input.focus({ preventScroll: true })
    restoreFocus.current = false
  }, [])
  return (
    // Retire the label as well as the native checkbox on membership changes:
    // a held pointer on its previous label must not invert the new selection.
    <label key={`${checked}:${disabled}`} className="saved-work-tab-choice">
      <input
        ref={bindInput}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>
        <strong>{choice.title}</strong>
        <small>{choice.request.cwd}</small>
        <small>{choice.request.filePath}</small>
      </span>
    </label>
  )
}

export function SavedWorkTabsChooser({
  lang,
  candidates,
  tabs,
  sessions,
  disabled,
  revision,
  onClose,
  onSaved,
}: {
  lang: Lang
  candidates: readonly WorkTabStampRequest[]
  tabs: readonly TerminalTab[]
  sessions: readonly SessionSummary[]
  disabled: boolean
  revision: string | null
  onClose: () => void
  onSaved: () => void
}) {
  const panelRef = useRef<HTMLElement>(null)
  const titleId = useId()
  const modalKeys = useModalFocus(panelRef, onClose, { restoreFocus: false })
  const choices = useMemo(
    () => choicesFor(candidates, tabs, sessions),
    [candidates, tabs, sessions],
  )
  const [picked, setPicked] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const flight = useRef<{ valid: boolean } | null>(null)
  const mounted = useRef(false)
  const selected = choices.filter((choice) => picked.includes(choice.key))
  const selectedKeys = JSON.stringify(selected.map((choice) => choice.key))
  const missing = picked.length !== selected.length
  const canSave =
    !disabled &&
    !saving &&
    !missing &&
    selected.length > 0 &&
    selected.length <= SAVED_WORK_TABS_LIMIT
  const live = useRef({ selected, selectedKeys, missing, disabled })
  useLayoutEffect(() => {
    live.current = { selected, selectedKeys, missing, disabled }
    if (missing) {
      // An observed disappearance (including A→B→A before a reply) retires
      // the entire explicit selection. Never silently save a smaller set.
      if (flight.current) flight.current.valid = false
      setPicked([])
      setError(t(lang, "savedWorkTabsSelectionChanged"))
    }
  }, [selected, selectedKeys, missing, disabled, lang])
  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (flight.current) flight.current.valid = false
    }
  }, [])

  async function saveSelected() {
    if (
      !canSave ||
      flight.current ||
      live.current.selectedKeys !== selectedKeys ||
      live.current.missing ||
      live.current.disabled
    )
      return
    if (readSavedWorkTabsRevision() !== revision) {
      setError(t(lang, "savedWorkTabsListChanged"))
      return
    }
    const token = { valid: true }
    flight.current = token
    const requests = selected.map((choice) => choice.request)
    setSaving(true)
    setError("")
    try {
      const stamps = await captureSavedWorkTabStamps(requests)
      if (!mounted.current || !token.valid) return
      if (
        live.current.selectedKeys !== selectedKeys ||
        live.current.missing ||
        live.current.disabled
      ) {
        setError(t(lang, "savedWorkTabsSelectionChanged"))
        return
      }
      const snapshot = bindWorkTabStamps(requests, stamps)
      const result = snapshot ? saveWorkTabs(snapshot, undefined, revision) : "invalid"
      if (result === "saved") onSaved()
      else
        setError(
          t(lang, result === "stale" ? "savedWorkTabsListChanged" : "savedWorkTabsSaveFailed"),
        )
    } catch {
      if (mounted.current && token.valid) setError(t(lang, "savedWorkTabsVerificationFailed"))
    } finally {
      if (flight.current === token) {
        flight.current = null
        if (mounted.current) setSaving(false)
      }
    }
  }

  return (
    <div
      className="settings-backdrop saved-work-chooser-backdrop"
      onMouseDown={onClose}
      role="presentation"
    >
      <section
        aria-labelledby={titleId}
        aria-modal="true"
        aria-busy={saving}
        className="settings-panel saved-work-chooser"
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDownCapture={(event) => {
          if (event.key === "Enter" && event.repeat) {
            event.preventDefault()
            event.stopPropagation()
          }
        }}
        onKeyDown={(event) => {
          modalKeys(event)
          event.stopPropagation()
        }}
        ref={panelRef}
        role="dialog"
        tabIndex={-1}
      >
        <header className="settings-header">
          <h2 id={titleId}>{t(lang, "savedWorkTabsChoose")}</h2>
          <button
            type="button"
            className="icon-button"
            aria-label={t(lang, "close")}
            onClick={onClose}
          >
            <Icon name="close" />
          </button>
        </header>
        <p>{t(lang, "savedWorkTabsChooseHelp")}</p>
        <p role="status">
          {t(lang, "savedWorkTabsSelectedCount").replace("{count}", String(selected.length))}
        </p>
        {selected.length >= SAVED_WORK_TABS_LIMIT && (
          <p>{t(lang, "savedWorkTabsLimit").replace("{count}", String(SAVED_WORK_TABS_LIMIT))}</p>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="settings-scroll saved-work-chooser-list">
          {choices.map((choice) => {
            const checked = picked.includes(choice.key)
            return (
              <ChoiceRow
                key={choice.key}
                choice={choice}
                checked={checked}
                disabled={
                  saving || disabled || (!checked && picked.length >= SAVED_WORK_TABS_LIMIT)
                }
                onChange={(checked) => {
                  if (
                    flight.current ||
                    live.current.disabled ||
                    !choices.some((row) => row.key === choice.key)
                  )
                    return
                  setError("")
                  setPicked((current) => {
                    if (checked === current.includes(choice.key)) return current
                    if (checked && current.length >= SAVED_WORK_TABS_LIMIT) return current
                    return checked
                      ? [...current, choice.key]
                      : current.filter((key) => key !== choice.key)
                  })
                }}
              />
            )
          })}
        </div>
        <footer className="saved-work-chooser-actions">
          <button type="button" className="button secondary" onClick={onClose}>
            {t(lang, "cancel")}
          </button>
          <button
            key={JSON.stringify([selectedKeys, canSave])}
            type="button"
            className="button primary saved-work-chooser-save"
            disabled={!canSave}
            onClick={() => void saveSelected()}
          >
            {t(lang, revision === null ? "savedWorkTabsSave" : "savedWorkTabsReplace").replace(
              "{count}",
              String(selected.length),
            )}
          </button>
        </footer>
      </section>
    </div>
  )
}
