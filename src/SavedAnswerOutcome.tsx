import { t, type Lang } from "./i18n"
import type { TranscriptEntry } from "./types"
import "./SavedAnswerOutcome.css"

const label = {
  interrupted: "savedAnswerInterrupted",
  error: "savedAnswerError",
  limit: "savedAnswerLimit",
} as const

export function SavedAnswerOutcome({
  outcome,
  lang,
}: {
  outcome: TranscriptEntry["answerOutcome"]
  lang: Lang
}) {
  if (!outcome || !Object.hasOwn(label, outcome)) return null
  const text = t(lang, label[outcome])
  return (
    <span className="saved-answer-outcome" role="note" aria-label={text}>
      <span aria-hidden="true">{text}</span>
    </span>
  )
}
