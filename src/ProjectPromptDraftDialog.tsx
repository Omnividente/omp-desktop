import { useId, useRef, useState } from "react"
import { CopyButton } from "./CopyButton"
import { Icon } from "./Icon"
import { t, type Lang } from "./i18n"
import {
  MAX_PROJECT_PROMPT_DRAFT_CHARS,
  readProjectPromptDraft,
  saveProjectPromptDraft,
} from "./projectPromptDraft"
import { useModalFocus } from "./useModalFocus"

export type ProjectPromptDraftTarget = { path: string; name: string; proposedText?: string }

export function ProjectPromptDraftDialog({
  project,
  lang,
  onClose,
  onError,
}: {
  project: ProjectPromptDraftTarget
  lang: Lang
  onClose: () => void
  onError: (message: string) => void
}) {
  const panel = useRef<HTMLElement>(null)
  const editor = useRef<HTMLTextAreaElement>(null)
  const titleId = useId()
  const detailsId = useId()
  const editorId = useId()
  const [stored, setStored] = useState(() => readProjectPromptDraft(project.path))
  const [text, setText] = useState(() =>
    stored.status === "ready" && stored.text ? stored.text : (project.proposedText ?? ""),
  )
  const [replacement, setReplacement] = useState(() =>
    stored.status === "ready" && stored.text ? project.proposedText : undefined,
  )
  const [feedback, setFeedback] = useState<"saved" | "changed" | "unavailable" | "too-long" | null>(
    null,
  )
  const [confirmClose, setConfirmClose] = useState(false)
  const tooLong = text.length > MAX_PROJECT_PROMPT_DRAFT_CHARS
  const dirty = text !== (stored.status === "ready" ? stored.text : "")
  const close = () => {
    if (!dirty) onClose()
    else if (!confirmClose) setConfirmClose(true)
  }
  const onKeyDown = useModalFocus(panel, close)

  const save = () => {
    if (!dirty || tooLong || stored.status !== "ready") return
    const result = saveProjectPromptDraft(project.path, stored.text, text)
    setFeedback(result)
    if (result !== "saved") return
    setStored({ status: "ready", text })
    setConfirmClose(false)
  }
  const keepEditing = () => {
    setConfirmClose(false)
    editor.current?.focus({ preventScroll: true })
  }

  return (
    <div className="settings-backdrop" role="presentation">
      <section
        className="settings-panel project-prompt-draft"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={detailsId}
        ref={panel}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <header className="settings-header">
          <div className="project-prompt-draft-identity">
            <h2 id={titleId}>{t(lang, "projectPromptDraft")}</h2>
            <bdi>{project.name}</bdi>
            <bdi title={project.path}>{project.path}</bdi>
          </div>
          <button
            aria-label={t(lang, "close")}
            className="icon-button"
            type="button"
            onClick={close}
          >
            <Icon name="close" />
          </button>
        </header>
        <div className="settings-scroll project-prompt-draft-body">
          <p id={detailsId}>{t(lang, "projectPromptDraftScope")}</p>
          {replacement && (
            <div className="project-draft-source">
              <p>{t(lang, "projectDraftReplaceHint")}</p>
              <button
                type="button"
                className="button secondary"
                disabled={dirty}
                onClick={() => {
                  setText(replacement)
                  setReplacement(undefined)
                  setFeedback(null)
                  setConfirmClose(false)
                  editor.current?.focus({ preventScroll: true })
                }}
              >
                {t(lang, "projectDraftReplaceEditor")}
              </button>
            </div>
          )}
          <label htmlFor={editorId}>{t(lang, "projectPromptDraftText")}</label>
          <textarea
            id={editorId}
            ref={editor}
            rows={9}
            aria-invalid={tooLong || undefined}
            spellCheck={false}
            value={text}
            onChange={(event) => {
              setText(event.currentTarget.value)
              setReplacement(undefined)
              setFeedback(null)
              setConfirmClose(false)
            }}
          />
          {(stored.status === "unavailable" || feedback === "unavailable") && (
            <p role="alert">{t(lang, "projectPromptDraftUnavailable")}</p>
          )}
          {feedback === "changed" && <p role="alert">{t(lang, "projectPromptDraftChanged")}</p>}
          {(tooLong || feedback === "too-long") && (
            <p role="alert">{t(lang, "projectPromptDraftTooLong")}</p>
          )}
          {feedback === "saved" && (
            <p role="status">
              {t(lang, text ? "projectPromptDraftSaved" : "projectPromptDraftCleared")}
            </p>
          )}
          {confirmClose && <p role="alert">{t(lang, "projectPromptDraftCloseQuestion")}</p>}
        </div>
        <footer className="settings-actions project-prompt-draft-actions">
          {confirmClose && (
            <>
              <button className="button secondary" type="button" onClick={keepEditing}>
                {t(lang, "projectPromptDraftKeep")}
              </button>
              <button className="button secondary" type="button" onClick={onClose}>
                {t(lang, "projectPromptDraftDiscard")}
              </button>
            </>
          )}
          {text && (
            <CopyButton
              text={text}
              label={t(lang, "projectPromptDraftCopy")}
              lang={lang}
              onError={onError}
            />
          )}
          <button
            className="button primary"
            type="button"
            disabled={!dirty || tooLong || stored.status !== "ready"}
            onClick={save}
          >
            {t(lang, "projectPromptDraftSave")}
          </button>
        </footer>
      </section>
    </div>
  )
}
