import { useState } from "react"
import type { SessionTranscript, SessionSummary } from "./types"
import { t, type Lang } from "./i18n"
import { CopyButton } from "./CopyButton"
import { RecordedModelHistory } from "./RecordedModelHistory"

/** Only the summary returned with the loaded history, never live runtime state. */
export function SessionDetails({
  session,
  transcript,
  lang,
  onError,
}: {
  session: SessionSummary
  transcript?: SessionTranscript
  lang: Lang
  onError: (message: string) => void
}) {
  const [showHistory, setShowHistory] = useState(false)
  const fields = [
    [t(lang, "sessionDetailsId"), session.id],
    [t(lang, "sessionDetailsWorkspace"), session.cwd],
    [t(lang, "sessionDetailsFile"), session.filePath],
    [t(lang, "sessionDetailsCreated"), session.createdAt],
    [t(lang, "sessionDetailsModel"), session.model],
    [t(lang, "sessionDetailsPrevious"), session.parentSessionPath],
  ]

  return (
    <details className="session-details">
      <summary>{t(lang, "sessionDetails")}</summary>
      <div className="session-details-content" tabIndex={0}>
        {transcript && (
          <button
            className="button secondary session-model-history-button"
            aria-pressed={showHistory}
            onClick={() => setShowHistory((previous) => !previous)}
            type="button"
          >
            {t(lang, "recordedModelsTitle")}
          </button>
        )}
        {transcript && showHistory ? (
          <RecordedModelHistory lang={lang} transcript={transcript} />
        ) : (
          <>
            <p>{t(lang, "sessionDetailsHelp")}</p>
            {session.filePath.trim() && (
              <p>
                <CopyButton
                  text={session.filePath}
                  scope={session}
                  label={t(lang, "copySessionFilePath")}
                  lang={lang}
                  onError={onError}
                />
              </p>
            )}
            <dl>
              {fields.map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value?.trim() ? value : t(lang, "sessionDetailsMissing")}</dd>
                </div>
              ))}
            </dl>
          </>
        )}
      </div>
    </details>
  )
}
