import { useId, useMemo } from "react"
import { t, type Lang } from "./i18n"
import { transcriptEntryPreview } from "./transcriptNavigation"
import type { TranscriptAnswerTiming, TranscriptEntry } from "./types"
import { localeTag } from "./uiUtils"

const MAX_VISIBLE_TIMINGS = 20

interface TimingRow {
  entry: TranscriptEntry
  index: number
  timing: TranscriptAnswerTiming
}

function timingFor(entry: TranscriptEntry): TranscriptAnswerTiming | undefined {
  const value = entry.answerTiming
  return entry.category === "dialogue" &&
    Boolean(entry.dialogueText) &&
    value &&
    Number.isFinite(value.requestMs) &&
    value.requestMs > 0
    ? value
    : undefined
}

function summary(entries: readonly TranscriptEntry[]) {
  const rows: TimingRow[] = []
  let count = 0
  for (const [index, entry] of entries.entries()) {
    const timing = timingFor(entry)
    if (!timing) continue
    count += 1
    const insertAt = rows.findIndex((row) => row.timing.requestMs < timing.requestMs)
    if (insertAt !== -1) rows.splice(insertAt, 0, { entry, index, timing })
    else if (rows.length < MAX_VISIBLE_TIMINGS) rows.push({ entry, index, timing })
    if (rows.length > MAX_VISIBLE_TIMINGS) rows.pop()
  }
  const occurrences = new Map(rows.map((row) => [row.entry.id, 0]))
  for (const entry of entries) {
    const prior = occurrences.get(entry.id)
    if (prior !== undefined) occurrences.set(entry.id, prior + 1)
  }
  return { rows, count, occurrences }
}

export function TranscriptAnswerTimings({
  entries,
  lang,
  expanded,
  onExpandedChange,
  onJump,
}: {
  entries: readonly TranscriptEntry[]
  lang: Lang
  expanded: boolean
  onExpandedChange: (expanded: boolean) => void
  onJump: (entryId: string, origin: HTMLButtonElement) => void
}) {
  const headingId = useId()
  const panelId = `${headingId}-panel`
  const available = useMemo(() => entries.some((entry) => timingFor(entry)), [entries])
  const data = useMemo(() => (expanded ? summary(entries) : null), [expanded, entries])
  const format = useMemo(() => {
    const number = new Intl.NumberFormat(localeTag(lang), { maximumFractionDigits: 1 })
    return (ms: number) => {
      if (ms < 0.1) return `< ${number.format(0.1)} ${t(lang, "transcriptTimingMs")}`
      return ms < 1000
        ? `${number.format(ms)} ${t(lang, "transcriptTimingMs")}`
        : `${number.format(ms / 1000)} ${t(lang, "transcriptTimingSeconds")}`
    }
  }, [lang])
  if (!available) return null

  return (
    <section className="session-details transcript-timings">
      <button
        aria-controls={panelId}
        aria-expanded={expanded}
        className="transcript-timings-toggle"
        id={headingId}
        onClick={() => onExpandedChange(!expanded)}
        type="button"
      >
        <span aria-hidden="true">{expanded ? "▾" : "▸"}</span>
        {t(lang, "transcriptTimings")}
      </button>
      <div
        aria-labelledby={headingId}
        className="session-details-content"
        hidden={!expanded}
        id={panelId}
        role="region"
        tabIndex={expanded ? 0 : undefined}
      >
        {data && (
          <>
            <p>{t(lang, "transcriptTimingScope")}</p>
            {data.count > data.rows.length && (
              <p>{t(lang, "transcriptTimingLimit").replace("{count}", String(data.rows.length))}</p>
            )}
            <table aria-label={t(lang, "transcriptTimings")}>
              <thead>
                <tr>
                  <th scope="col">{t(lang, "transcriptTimingAnswer")}</th>
                  <th scope="col">{t(lang, "transcriptTimingFirstToken")}</th>
                  <th scope="col">{t(lang, "transcriptTimingTotal")}</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map(({ entry, index, timing }) => {
                  const preview = transcriptEntryPreview(entry.dialogueText ?? "")
                  const first = timing.firstTokenMs
                  const firstIsKnown =
                    first !== undefined &&
                    Number.isFinite(first) &&
                    first > 0 &&
                    first <= timing.requestMs
                  return (
                    <tr key={index}>
                      <td>
                        {data.occurrences.get(entry.id) === 1 ? (
                          <button
                            className="button secondary"
                            onClick={(event) => onJump(entry.id, event.currentTarget)}
                            type="button"
                          >
                            {preview}
                          </button>
                        ) : (
                          preview
                        )}
                      </td>
                      <td>{firstIsKnown ? format(first) : t(lang, "transcriptTimingMissing")}</td>
                      <td>{format(timing.requestMs)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </>
        )}
      </div>
    </section>
  )
}
