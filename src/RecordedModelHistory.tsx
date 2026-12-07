import { t, type Lang } from "./i18n"
import type { RecordedModelFallback, SessionTranscript, TranscriptEntry } from "./types"
import { localeTag } from "./uiUtils"

const MAX_VISIBLE_EVENTS = 100
const fallbackReasons = {
  "request-error": "recordedModelsFallbackRequest",
  "agent-loop": "recordedModelsFallbackLoop",
  "usage-preflight": "recordedModelsFallbackUsage",
  "missing-credential": "recordedModelsFallbackCredential",
} as const satisfies Record<Exclude<RecordedModelFallback, "unspecified">, string>

export function RecordedModelHistory({
  lang,
  transcript,
}: {
  lang: Lang
  transcript: SessionTranscript
}) {
  const events: TranscriptEntry[] = []
  let hasMore = false
  for (let i = transcript.entries.length - 1; i >= 0; i--) {
    const row = transcript.entries[i]
    if (!row.recordedModelEvent) continue
    if (events.length === MAX_VISIBLE_EVENTS) {
      hasMore = true
      break
    }
    events.push(row)
  }
  events.reverse()
  const date = new Intl.DateTimeFormat(localeTag(lang), {
    dateStyle: "medium",
    timeStyle: "medium",
  })
  const unknown = t(lang, "recordedModelsUnknown")
  function displayDate(timestamp: string): string {
    if (!timestamp) return unknown
    const time = Date.parse(timestamp)
    return Number.isNaN(time) ? unknown : date.format(time)
  }

  return (
    <section aria-label={t(lang, "recordedModelsTitle")} className="session-model-history">
      <p>{t(lang, "recordedModelsScope")}</p>
      {hasMore && <p>{t(lang, "recordedModelsLimited")}</p>}
      {events.length === 0 ? (
        <p>{t(lang, "recordedModelsEmpty")}</p>
      ) : (
        <ol>
          {events.map((row, i) => {
            const event = row.recordedModelEvent!
            return (
              <li key={i}>
                <span className="session-model-history-date">{displayDate(row.timestamp)}</span>
                {event.type === "model" ? (
                  <span>
                    {event.role === null ? (
                      <>{t(lang, "recordedModelsModel")}: </>
                    ) : (
                      <>
                        {t(lang, "recordedModelsRole")}:{" "}
                        {event.role === "default" ? (
                          t(lang, "recordedModelsDefaultRole")
                        ) : (
                          <bdi>{event.role}</bdi>
                        )}
                        :{" "}
                      </>
                    )}
                    <bdi>{row.model ?? unknown}</bdi>
                    {event.fallback && (
                      <small>
                        {t(lang, "recordedModelsFallback")}
                        {event.fallback !== "unspecified" &&
                          ` · ${t(lang, fallbackReasons[event.fallback])}`}
                      </small>
                    )}
                  </span>
                ) : (
                  <span>
                    {t(lang, "recordedModelsEffective")}: <bdi>{event.effective ?? unknown}</bdi>
                    <small>
                      {t(lang, "recordedModelsConfigured")}:{" "}
                      <bdi>{event.configured ?? unknown}</bdi>
                    </small>
                  </span>
                )}
              </li>
            )
          })}
        </ol>
      )}
    </section>
  )
}
