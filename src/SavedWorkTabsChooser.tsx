import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from "react"
import { captureSavedWorkTabStamps } from "./api"
import { Icon } from "./Icon"
import { t, type Lang } from "./i18n"
import { workSetNameIssue, WORK_SET_NAME_LIMIT, type WorkSetWriteStatus } from "./namedWorkSets"
import {
  bindWorkTabStamps,
  readSavedWorkTabsRevision,
  saveWorkTabs,
  SAVED_WORK_TABS_LIMIT,
} from "./savedWorkTabs"
import type {
  SavedSessionIdentity,
  SavedWorkTab,
  SessionSummary,
  TerminalTab,
  WorkTabStampRequest,
} from "./types"
import { useModalFocus } from "./useModalFocus"

interface Choice {
  key: string
  request: WorkTabStampRequest
  title: string
}

function choicesFor(
  candidates: readonly WorkTabStampRequest[],
  tabs: readonly TerminalTab[],
  resolvedSessions: ReadonlyMap<SavedSessionIdentity, SessionSummary>,
): Choice[] {
  return candidates.flatMap((request) => {
    const tab = tabs.find((item) => item.id === request.terminalId)
    const session = resolvedSessions.get(request)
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

export interface NamedWorkSetCapture {
  kind: "create" | "replace"
  name: string
  existingNames: readonly string[]
  stale: boolean
  isCurrent: () => boolean
  commit: (name: string, snapshot: readonly SavedWorkTab[]) => WorkSetWriteStatus
}

export function SavedWorkTabsChooser({
  lang,
  candidates,
  tabs,
  resolvedSessions,
  disabled,
  revision,
  namedSet,
  onClose,
  onSaved,
}: {
  lang: Lang
  candidates: readonly WorkTabStampRequest[]
  tabs: readonly TerminalTab[]
  resolvedSessions: ReadonlyMap<SavedSessionIdentity, SessionSummary>
  disabled: boolean
  revision: string | null
  namedSet?: NamedWorkSetCapture
  onClose: () => void
  onSaved: () => void
}) {
  const panelRef = useRef<HTMLElement>(null)
  const titleId = useId()
  const nameId = useId()
  const modalKeys = useModalFocus(panelRef, onClose, { restoreFocus: false })
  const choices = useMemo(
    () => choicesFor(candidates, tabs, resolvedSessions),
    [candidates, tabs, resolvedSessions],
  )
  const [picked, setPicked] = useState<string[]>([])
  const [name, setName] = useState(namedSet?.name ?? "")
  const nameIssue =
    namedSet?.kind === "create" ? workSetNameIssue(name, namedSet.existingNames) : null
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
    !namedSet?.stale &&
    !nameIssue &&
    selected.length > 0 &&
    selected.length <= SAVED_WORK_TABS_LIMIT
  const live = useRef({ selectedKeys, missing, disabled, name })
  useLayoutEffect(() => {
    live.current = { selectedKeys, missing, disabled, name }
    if (namedSet && (disabled || namedSet.stale) && flight.current) flight.current.valid = false
    if (missing) {
      // An observed disappearance (including A→B→A before a reply) retires
      // the entire explicit selection. Never silently save a smaller set.
      if (flight.current) flight.current.valid = false
      setPicked([])
      setError(t(lang, "savedWorkTabsSelectionChanged"))
    }
  }, [selectedKeys, missing, disabled, name, namedSet, lang])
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
      live.current.disabled ||
      live.current.name !== name
    )
      return
    if (namedSet ? !namedSet.isCurrent() : readSavedWorkTabsRevision() !== revision) {
      setError(t(lang, namedSet ? "namedWorkSetsChanged" : "savedWorkTabsListChanged"))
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
        live.current.disabled ||
        live.current.name !== name
      ) {
        setError(t(lang, "savedWorkTabsSelectionChanged"))
        return
      }
      const snapshot = bindWorkTabStamps(requests, stamps)
      const result = snapshot
        ? namedSet
          ? namedSet.isCurrent()
            ? namedSet.commit(name, snapshot)
            : "stale"
          : saveWorkTabs(snapshot, undefined, revision)
        : "invalid"
      if (result === "saved") onSaved()
      else
        setError(
          t(
            lang,
            namedSet
              ? result === "stale"
                ? "namedWorkSetsChanged"
                : result === "duplicate"
                  ? "namedWorkSetNameDuplicate"
                  : "namedWorkSetsSaveFailed"
              : result === "stale"
                ? "savedWorkTabsListChanged"
                : "savedWorkTabsSaveFailed",
          ),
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
        className={`settings-panel saved-work-chooser${namedSet ? " named-work-set-chooser" : ""}`}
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
          <h2 id={titleId}>
            {t(
              lang,
              namedSet?.kind === "create"
                ? "namedWorkSetCreate"
                : namedSet?.kind === "replace"
                  ? "namedWorkSetReplace"
                  : "savedWorkTabsChoose",
            )}
          </h2>
          <button
            type="button"
            className="icon-button"
            aria-label={t(lang, "close")}
            onClick={onClose}
          >
            <Icon name="close" />
          </button>
        </header>
        {namedSet?.kind === "create" && (
          <label className="named-work-set-name" htmlFor={nameId}>
            <span>{t(lang, "namedWorkSetName")}</span>
            <input
              id={nameId}
              type="text"
              value={name}
              maxLength={WORK_SET_NAME_LIMIT * 2}
              disabled={disabled || saving || !!namedSet?.stale}
              aria-invalid={!!name.trim() && !!nameIssue}
              onChange={(event) => {
                if (flight.current || live.current.disabled) return
                setName(event.currentTarget.value)
                setError("")
              }}
            />
            {nameIssue === "duplicate" && <small>{t(lang, "namedWorkSetNameDuplicate")}</small>}
            {name.trim() && nameIssue === "invalid" && (
              <small>{t(lang, "namedWorkSetNameInvalid")}</small>
            )}
          </label>
        )}
        {namedSet?.kind === "replace" && (
          <strong className="named-work-set-target">
            <bdi>{namedSet.name}</bdi>
          </strong>
        )}
        <p>{t(lang, namedSet ? "namedWorkSetChooseHelp" : "savedWorkTabsChooseHelp")}</p>
        <p role="status">
          {t(lang, "savedWorkTabsSelectedCount").replace("{count}", String(selected.length))}
        </p>
        {selected.length >= SAVED_WORK_TABS_LIMIT && (
          <p>{t(lang, "savedWorkTabsLimit").replace("{count}", String(SAVED_WORK_TABS_LIMIT))}</p>
        )}
        {(namedSet?.stale || error) && (
          <p role="alert">{namedSet?.stale ? t(lang, "namedWorkSetsChanged") : error}</p>
        )}
        <div className="settings-scroll saved-work-chooser-list">
          {choices.map((choice) => {
            const checked = picked.includes(choice.key)
            return (
              <ChoiceRow
                key={choice.key}
                choice={choice}
                checked={checked}
                disabled={
                  saving ||
                  disabled ||
                  !!namedSet?.stale ||
                  (!checked && picked.length >= SAVED_WORK_TABS_LIMIT)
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
            key={JSON.stringify([selectedKeys, canSave, name])}
            type="button"
            className="button primary saved-work-chooser-save"
            disabled={!canSave}
            onClick={() => void saveSelected()}
          >
            {t(
              lang,
              namedSet?.kind === "create"
                ? "namedWorkSetSave"
                : namedSet?.kind === "replace"
                  ? "namedWorkSetReplaceCount"
                  : revision === null
                    ? "savedWorkTabsSave"
                    : "savedWorkTabsReplace",
            ).replace("{count}", String(selected.length))}
          </button>
        </footer>
      </section>
    </div>
  )
}
