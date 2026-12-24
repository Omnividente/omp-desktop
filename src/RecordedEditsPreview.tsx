import { useEffect, useState } from "react"
import { readRecordedFileEdits, type RecordedFileEdits } from "./api"
import { t, type Lang } from "./i18n"
import type { SessionSummary } from "./types"

export function RecordedEditsPreview({
  date,
  lang,
  path,
  revision,
  session,
  unavailableText = t(lang, "recordedEditsUnavailable"),
}: {
  date: Intl.DateTimeFormat
  lang: Lang
  path: string
  revision: string
  session: SessionSummary
  unavailableText?: string
}) {
  const [snapshot, setSnapshot] = useState<RecordedFileEdits | null>()
  useEffect(() => {
    let current = true
    void readRecordedFileEdits(session, path, revision).then(
      (value) => {
        if (current) setSnapshot(value)
      },
      () => {
        if (current) setSnapshot(null)
      },
    )
    return () => {
      current = false
    }
  }, [path, revision, session])

  return (
    <section className="recorded-edits-preview" aria-label={t(lang, "recordedEditsButton")}>
      <p>{t(lang, "recordedEditsScope")}</p>
      {snapshot === undefined && <p role="status">{t(lang, "recordedEditsLoading")}</p>}
      {snapshot === null && <p role="status">{unavailableText}</p>}
      {snapshot && (
        <>
          {snapshot.omittedWrites > 0 && (
            <p>
              {t(lang, "recordedEditsOlder").replace("{count}", String(snapshot.omittedWrites))}
            </p>
          )}
          <ol className="recorded-edits-writes">
            {snapshot.writes.map(({ at, preview }, index) => (
              <li key={index}>
                <time dateTime={new Date(at).toISOString()}>{date.format(at)}</time>
                {preview.kind === "inline" ? (
                  <>
                    {preview.hunks.length === 0 && <p>{t(lang, "recordedEditsEmpty")}</p>}
                    {preview.hunks.map((hunk, hunkIndex) => (
                      <div className="recorded-edits-hunk" key={hunkIndex}>
                        <p>
                          {t(lang, "recordedEditsPosition")
                            .replace("{line}", String(hunk.originalLine))
                            .replace("{removed}", String(hunk.removedLines))
                            .replace("{inserted}", String(hunk.insertedLines))}
                        </p>
                        {hunk.insertedText && <pre dir="auto">{hunk.insertedText}</pre>}
                        {hunk.shortened && <p>{t(lang, "recordedEditsShortened")}</p>}
                      </div>
                    ))}
                    {preview.omittedHunks > 0 && (
                      <p>
                        {t(lang, "recordedEditsOmitted").replace(
                          "{count}",
                          String(preview.omittedHunks),
                        )}
                      </p>
                    )}
                  </>
                ) : (
                  <p>
                    {t(
                      lang,
                      preview.kind === "external" ? "recordedEditsExternal" : "recordedEditsNoData",
                    )}
                  </p>
                )}
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  )
}
