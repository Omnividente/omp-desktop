import { useEffect, useId, useRef, useState } from "react"
import { readSavedSideQuestions, type SavedSideQuestions, type SavedSideTurn } from "./api"
import { Icon } from "./Icon"
import { t, type Lang } from "./i18n"
import type { SessionSummary } from "./types"
import { useModalFocus } from "./useModalFocus"
import { localeTag } from "./uiUtils"

const statusKeys = {
  running: "sideQuestionsProgress",
  complete: "sideQuestionsComplete",
  cancelled: "sideQuestionsCancelled",
  error: "sideQuestionsError",
  interrupted: "sideQuestionsInterrupted",
} as const

function SideAnswer({
  date,
  lang,
  turn,
}: {
  date: Intl.DateTimeFormat
  lang: Lang
  turn: SavedSideTurn
}) {
  return (
    <div className="side-question-answer">
      <div className="side-question-meta">
        <span>{t(lang, statusKeys[turn.status])}</span>
        <time dateTime={new Date(turn.updatedAt).toISOString()}>{date.format(turn.updatedAt)}</time>
      </div>
      {turn.answer ? (
        <div className="side-question-text" dir="auto">
          {turn.answer}
        </div>
      ) : (
        <span>{t(lang, "sideQuestionsNoAnswer")}</span>
      )}
      {turn.textShortened && <p>{t(lang, "sideQuestionsShortened")}</p>}
    </div>
  )
}

function SideQuestionTopic({
  date,
  lang,
  topic,
}: {
  date: Intl.DateTimeFormat
  lang: Lang
  topic: SavedSideQuestions["topics"][number]
}) {
  const panel = useId()
  const [expanded, setExpanded] = useState(false)
  const question = topic.first.question || t(lang, "sideQuestionsUntitled")
  const chars = Array.from(question)
  const preview = chars.length > 150 ? chars.slice(0, 150).join("") + "…" : question
  const count = topic.followUps.length + topic.omittedFollowUps
  const last = topic.followUps.at(-1) ?? topic.first
  return (
    <article className="side-question-topic">
      <button
        aria-controls={panel}
        aria-expanded={expanded}
        className="side-question-toggle"
        onClick={() => setExpanded(!expanded)}
        type="button"
      >
        <Icon name="chevron" size={14} />
        <span>
          <span className="side-question-heading" dir="auto">
            {preview}
          </span>
          <span className="side-question-meta">
            {date.format(last.updatedAt)} ·{" "}
            {t(lang, "sideQuestionsFollowUps").replace("{count}", String(count))}
          </span>
        </span>
      </button>
      <div id={panel} hidden={!expanded}>
        {preview !== question && (
          <div className="side-question-full-heading side-question-text" dir="auto">
            {question}
          </div>
        )}
        <SideAnswer date={date} lang={lang} turn={topic.first} />
        {topic.omittedFollowUps > 0 && (
          <p>
            {t(lang, "sideQuestionsEarlier").replace("{count}", String(topic.omittedFollowUps))}
          </p>
        )}
        {topic.followUps.map((turn, index) => (
          <div className="side-question-follow-up" key={index}>
            <div className="side-question-text" dir="auto">
              {turn.question || t(lang, "sideQuestionsUntitled")}
            </div>
            <SideAnswer date={date} lang={lang} turn={turn} />
          </div>
        ))}
      </div>
    </article>
  )
}

export function SavedSideQuestionsDialog({
  lang,
  onClose,
  session,
}: {
  lang: Lang
  onClose: () => void
  session: SessionSummary
}) {
  const heading = useId()
  const ref = useRef<HTMLElement>(null)
  const handleKeys = useModalFocus(ref, onClose, { restoreFocus: false })
  const [result, setResult] = useState<SavedSideQuestions | null>()
  useEffect(() => {
    let current = true
    void readSavedSideQuestions(session).then(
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
  const date = new Intl.DateTimeFormat(localeTag(lang), { dateStyle: "medium", timeStyle: "short" })
  return (
    <div
      className="settings-backdrop recorded-files-backdrop"
      onMouseDown={onClose}
      role="presentation"
    >
      <section
        aria-labelledby={heading}
        aria-modal="true"
        className="settings-panel recorded-files-panel saved-side-questions-panel"
        onKeyDown={handleKeys}
        onMouseDown={(event) => event.stopPropagation()}
        ref={ref}
        role="dialog"
        tabIndex={-1}
      >
        <header className="settings-header">
          <div>
            <span className="eyebrow">{session.title}</span>
            <h2 id={heading}>{t(lang, "sideQuestionsTitle")}</h2>
          </div>
          <button className="icon-button" onClick={onClose} title={t(lang, "close")} type="button">
            <Icon name="close" />
          </button>
        </header>
        <p className="recorded-files-scope">{t(lang, "sideQuestionsScope")}</p>
        <div
          aria-label={t(lang, "sideQuestionsList")}
          className="recorded-files-content"
          role="region"
          tabIndex={0}
        >
          {result === undefined && <p role="status">{t(lang, "sideQuestionsLoading")}</p>}
          {result === null && <p role="status">{t(lang, "sideQuestionsUnavailable")}</p>}
          {result && (
            <>
              {result.topics.length === 0 && result.skippedTopics === 0 && (
                <p>{t(lang, "sideQuestionsEmpty")}</p>
              )}
              {result.skippedTopics > 0 && (
                <p role="status">
                  {t(lang, "sideQuestionsSkipped").replace("{count}", String(result.skippedTopics))}
                </p>
              )}
              {result.omittedTopics > 0 && (
                <p>
                  {t(lang, "sideQuestionsOmitted").replace("{count}", String(result.omittedTopics))}
                </p>
              )}
              {result.topics.map((topic) => (
                <SideQuestionTopic key={topic.id} date={date} lang={lang} topic={topic} />
              ))}
            </>
          )}
        </div>
      </section>
    </div>
  )
}
