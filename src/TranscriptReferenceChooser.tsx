import { useLayoutEffect, useRef, useState } from "react"
import { Icon } from "./Icon"
import { t, type Lang } from "./i18n"
import { localeTag } from "./uiUtils"
import { referenceMarkKey, type ReferenceMark } from "./transcriptReferenceMarks"
import type { TranscriptEntry } from "./types"

function label(
  mark: ReferenceMark,
  entry: TranscriptEntry | undefined,
  lang: Lang,
  manage: boolean,
) {
  if (manage || !entry)
    return `${mark.path} · ${mark.cwd} · ${mark.sessionId} · ${mark.createdAt} · ${mark.entryId}`
  const role = t(lang, entry.role === "user" ? "transcriptRoleUser" : "transcriptRoleAssistant")
  const date = new Date(entry.timestamp)
  const time = Number.isNaN(date.getTime())
    ? entry.timestamp
    : new Intl.DateTimeFormat(localeTag(lang), { dateStyle: "short", timeStyle: "short" }).format(
        date,
      )
  // Preview comes only from the loaded snapshot. Nothing but identity is stored.
  const text = (entry.dialogueText ?? "").slice(0, 192).replace(/\s+/g, " ").trim()
  return `${role} · ${time} · ${mark.entryId} · ${text.slice(0, 80)}${text.length > 80 ? "…" : ""}`
}

export function TranscriptReferenceChooser({
  lang,
  marks,
  target,
  manage,
  onJump,
  onRemove,
  onCloseManage,
  onReturnFocus,
}: {
  lang: Lang
  marks: ReferenceMark[]
  target: (mark: ReferenceMark) => TranscriptEntry | undefined
  manage: boolean
  onJump: (mark: ReferenceMark, focusFrom: HTMLButtonElement) => void
  onRemove: (mark: ReferenceMark) => boolean
  onCloseManage: () => void
  onReturnFocus: () => void
}) {
  const [picked, setPicked] = useState("")
  const selectRef = useRef<HTMLSelectElement>(null)
  useLayoutEffect(() => {
    if (manage) selectRef.current?.focus({ preventScroll: true })
  }, [manage])
  const selected = marks.find((mark) => referenceMarkKey(mark) === picked)
  const key = selected ? referenceMarkKey(selected) : ""
  const available = selected ? target(selected) : undefined
  const selectedLabel = selected ? label(selected, available, lang, manage) : undefined
  return (
    <div
      className="transcript-reference-bar"
      role="group"
      aria-label={t(lang, "transcriptReferences")}
    >
      <span className="transcript-reference-label">
        <Icon name="star" size={14} />
        {t(lang, manage ? "transcriptReferenceManage" : "transcriptReferences")}
        {!manage && ` (${marks.length})`}
      </span>
      <select
        aria-label={t(
          lang,
          manage ? "transcriptReferenceChooseForRemoval" : "transcriptReferenceChoose",
        )}
        ref={selectRef}
        title={selectedLabel}
        value={key}
        onKeyDown={(event) => {
          if (event.key === "Enter" && event.repeat) event.preventDefault()
        }}
        onChange={(event) => setPicked(event.target.value)}
      >
        <option value="" disabled>
          {t(lang, manage ? "transcriptReferenceChooseForRemoval" : "transcriptReferenceChoose")}
        </option>
        {marks.map((mark) => {
          const entry = target(mark)
          return (
            <option key={referenceMarkKey(mark)} value={referenceMarkKey(mark)}>
              {!manage && !entry ? `${t(lang, "transcriptBookmarkUnavailable")} · ` : ""}
              {label(mark, entry, lang, manage)}
            </option>
          )
        })}
      </select>
      {!manage && (
        <button
          key={`jump:${key}`}
          className="button secondary"
          type="button"
          disabled={!available}
          onKeyDown={(event) => {
            if (event.key === "Enter" && event.repeat) event.preventDefault()
          }}
          onClick={(event) => {
            if (!selected || !available) return
            event.currentTarget.focus({ preventScroll: true })
            onJump(selected, event.currentTarget)
          }}
        >
          {t(lang, "transcriptReferenceJump")}
        </button>
      )}
      <button
        key={`remove:${key}`}
        className="icon-button compact"
        type="button"
        aria-label={t(lang, "transcriptReferenceRemove")}
        title={t(lang, "transcriptReferenceRemove")}
        disabled={!selected}
        onKeyDown={(event) => {
          if (event.key === "Enter" && event.repeat) event.preventDefault()
        }}
        onClick={() => {
          if (!selected || !onRemove(selected)) return
          setPicked("")
          if (manage || marks.length === 1) onReturnFocus()
          else selectRef.current?.focus({ preventScroll: true })
        }}
      >
        <Icon name="trash" size={14} />
      </button>
      {manage && (
        <button className="button secondary" type="button" onClick={onCloseManage}>
          {t(lang, "cancel")}
        </button>
      )}
      {selected && (manage || !available) && (
        <small className="transcript-reference-identity">{selectedLabel}</small>
      )}
      {manage ? (
        <span role="status">{t(lang, "transcriptReferenceDeviceLimit")}</span>
      ) : selected && !available ? (
        <span role="status">{t(lang, "transcriptReferenceUnavailable")}</span>
      ) : null}
    </div>
  )
}
