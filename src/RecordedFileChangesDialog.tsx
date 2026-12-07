import { useEffect, useId, useRef, useState } from "react"
import { readRecordedFileChanges, type RecordedFileChanges } from "./api"
import { RecordedEditsPreview } from "./RecordedEditsPreview"
import { Icon } from "./Icon"
import { t, type Lang } from "./i18n"
import type { SessionSummary } from "./types"
import { useModalFocus } from "./useModalFocus"
import { localeTag } from "./uiUtils"

export function RecordedFileChangesDialog({
  lang,
  onClose,
  session,
}: {
  lang: Lang
  onClose: () => void
  session: SessionSummary
}) {
  const id = useId()
  const ref = useRef<HTMLElement>(null)
  const handleKeys = useModalFocus(ref, onClose, { restoreFocus: false })
  const [result, setResult] = useState<RecordedFileChanges | null>()
  const [openedPath, setOpenedPath] = useState<string | null>(null)
  useEffect(() => {
    let current = true
    void readRecordedFileChanges(session).then(
      (snapshot) => {
        if (current) setResult(snapshot)
      },
      () => {
        if (current) setResult(null)
      },
    )
    return () => {
      current = false
    }
  }, [session])
  const date = new Intl.DateTimeFormat(localeTag(lang), {
    dateStyle: "medium",
    timeStyle: "medium",
  })

  return (
    <div
      className="settings-backdrop recorded-files-backdrop"
      onMouseDown={onClose}
      role="presentation"
    >
      <section
        aria-labelledby={id}
        aria-modal="true"
        className="settings-panel recorded-files-panel"
        onKeyDown={handleKeys}
        onMouseDown={(event) => event.stopPropagation()}
        ref={ref}
        role="dialog"
        tabIndex={-1}
      >
        <header className="settings-header">
          <div>
            <span className="eyebrow">{session.title}</span>
            <h2 id={id}>{t(lang, "recordedFilesTitle")}</h2>
          </div>
          <button className="icon-button" onClick={onClose} title={t(lang, "close")} type="button">
            <Icon name="close" />
          </button>
        </header>
        <p className="recorded-files-scope">{t(lang, "recordedFilesScope")}</p>
        <div
          aria-label={t(lang, "recordedFilesList")}
          className="recorded-files-content"
          role="region"
          tabIndex={0}
        >
          {result === undefined && <p role="status">{t(lang, "recordedFilesLoading")}</p>}
          {result === null && <p role="status">{t(lang, "recordedFilesUnavailable")}</p>}
          {result && (
            <>
              {result.files.length === 0 && result.skippedRecords === 0 && (
                <p>{t(lang, "recordedFilesEmpty")}</p>
              )}
              {result.skippedRecords > 0 && (
                <p role="status">
                  {t(lang, "recordedFilesSkipped").replace(
                    "{count}",
                    String(result.skippedRecords),
                  )}
                </p>
              )}
              {result.omittedPaths > 0 && (
                <p>
                  {t(lang, "recordedFilesOmitted").replace("{count}", String(result.omittedPaths))}
                </p>
              )}
              {result.files.length > 0 && (
                <ul className="recorded-files-list">
                  {result.files.map((file) => (
                    <li key={file.path}>
                      <code dir="auto">{file.path}</code>
                      <span>
                        {t(lang, "recordedFilesRows").replace("{count}", String(file.changes))}
                        <time dateTime={new Date(file.lastChangeAt).toISOString()}>
                          {date.format(file.lastChangeAt)}
                        </time>
                      </span>
                      <button
                        aria-expanded={openedPath === file.path}
                        aria-label={`${t(lang, "recordedEditsButton")}: ${file.path}`}
                        className="button secondary recorded-edits-button"
                        onClick={() => setOpenedPath(openedPath === file.path ? null : file.path)}
                        type="button"
                      >
                        {t(lang, "recordedEditsButton")}
                      </button>
                      {openedPath === file.path && (
                        <RecordedEditsPreview
                          date={date}
                          lang={lang}
                          path={file.path}
                          revision={result.revision}
                          session={session}
                        />
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      </section>
    </div>
  )
}
