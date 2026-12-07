import { useEffect, useId, useRef, useState } from "react"
import packageMetadata from "../package.json"
import { CopyButton } from "./CopyButton"
import { Icon } from "./Icon"
import { t, type Lang } from "./i18n"

// Keep the report input to fixed flags and counts. Do not pass an error message,
// the selected session's summary or any transcript entries to the formatter.
type HistoryReadFacts =
  | { kind: "failed" }
  | {
      kind: "loaded"
      entries: number
      malformedRecords: number
      sizeLimited: boolean
      incompleteLastRecord: boolean
    }

function reportText(facts: HistoryReadFacts, lang: Lang): string {
  const title = `OMP Desktop ${packageMetadata.version} · ${t(lang, "historyReadReport")}`
  if (facts.kind === "failed") return `${title}\n${t(lang, "historyReadFailed")}`
  const count = (value: number) => (Number.isSafeInteger(value) && value >= 0 ? String(value) : "—")
  const sizeLimit = t(lang, facts.sizeLimited ? "historyReadYes" : "historyReadNo")
  const lastRecord = t(lang, facts.incompleteLastRecord ? "historyReadYes" : "historyReadNo")
  return [
    title,
    t(lang, "historyReadLoaded"),
    `${t(lang, "historyReadEntryCount")}: ${count(facts.entries)}`,
    `${t(lang, "historyReadMalformedCount")}: ${count(facts.malformedRecords)}`,
    `${t(lang, "historyReadSizeLimit")}: ${sizeLimit}`,
    `${t(lang, "historyReadIncompleteLast")}: ${lastRecord}`,
  ].join("\n")
}

export function HistoryReadReport({
  facts,
  lang,
  onError,
  onExpand,
}: {
  facts: HistoryReadFacts
  lang: Lang
  onError: (message: string) => void
  onExpand?: () => void
}) {
  const [open, setOpen] = useState(false)
  const reportRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelId = useId()
  const hintId = `${panelId}-hint`
  const text = reportText(facts, lang)
  useEffect(() => {
    if (!open) return
    const dismissOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !reportRef.current?.contains(event.target)) setOpen(false)
    }
    document.addEventListener("pointerdown", dismissOutside)
    return () => document.removeEventListener("pointerdown", dismissOutside)
  }, [open])
  return (
    <div
      className="history-read-report"
      ref={reportRef}
      onBlur={(event) => {
        if (
          open &&
          event.relatedTarget instanceof Node &&
          !event.currentTarget.contains(event.relatedTarget)
        ) {
          setOpen(false)
        }
      }}
      onKeyDown={(event) => {
        if (
          !open ||
          event.key !== "Escape" ||
          event.nativeEvent.isComposing ||
          event.keyCode === 229
        )
          return
        event.preventDefault()
        event.stopPropagation()
        setOpen(false)
        triggerRef.current?.focus()
      }}
    >
      <button
        aria-controls={panelId}
        aria-expanded={open}
        className="history-read-report-trigger"
        onClick={(event) => {
          if (!open) {
            // Some click activation paths do not focus the button themselves.
            // Move focus before hiding an inspector that may still own it.
            event.currentTarget.focus()
            onExpand?.()
          }
          setOpen(!open)
        }}
        ref={triggerRef}
        type="button"
      >
        <Icon name="chevron" size={12} />
        {t(lang, "historyReadReport")}
      </button>
      <div className="history-read-report-content" hidden={!open} id={panelId}>
        {open && (
          <>
            <p id={hintId}>{t(lang, "historyReadReportHint")}</p>
            <pre className="history-read-report-preview">{text}</pre>
            <CopyButton
              text={text}
              label={t(lang, "historyReadReportCopy")}
              describedBy={hintId}
              lang={lang}
              onError={onError}
            />
          </>
        )}
      </div>
    </div>
  )
}
