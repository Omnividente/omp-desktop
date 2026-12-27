import { useId, useRef, useState } from "react"
import { Icon } from "./Icon"
import { t, type Lang } from "./i18n"
import { workSetNameIssue, WORK_SET_NAME_LIMIT, type WorkSetWriteStatus } from "./namedWorkSets"
import { useModalFocus } from "./useModalFocus"

export function NamedWorkSetEditDialog({
  lang,
  kind,
  currentName,
  existingNames,
  stale,
  onClose,
  onCommit,
}: {
  lang: Lang
  kind: "rename" | "delete"
  currentName: string
  existingNames: readonly string[]
  stale: boolean
  onClose: () => void
  onCommit: (name: string) => WorkSetWriteStatus
}) {
  const panel = useRef<HTMLElement>(null)
  const titleId = useId()
  const nameId = useId()
  const [name, setName] = useState(currentName)
  const [error, setError] = useState("")
  const committed = useRef(false)
  const issue = kind === "rename" ? workSetNameIssue(name, existingNames) : null
  const modalKeys = useModalFocus(panel, onClose, { restoreFocus: false })
  const canCommit = !stale && !issue && (kind === "delete" || name.trim() !== currentName)

  function commit() {
    if (!canCommit || committed.current) return
    committed.current = true
    const result = onCommit(name)
    if (result === "saved") return
    committed.current = false
    setError(
      t(
        lang,
        result === "stale"
          ? "namedWorkSetsChanged"
          : result === "duplicate"
            ? "namedWorkSetNameDuplicate"
            : "namedWorkSetsSaveFailed",
      ),
    )
  }

  return (
    <div className="settings-backdrop" role="presentation" onMouseDown={onClose}>
      <section
        ref={panel}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="settings-panel named-work-set-edit"
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDownCapture={(event) => {
          if (event.key === "Enter" && event.repeat) {
            event.preventDefault()
            event.stopPropagation()
          }
        }}
        onKeyDown={(event) => {
          modalKeys(event)
          event.stopPropagation()
        }}
      >
        <header className="settings-header">
          <h2 id={titleId}>
            {t(lang, kind === "rename" ? "namedWorkSetRename" : "namedWorkSetDelete")}
          </h2>
          <button
            type="button"
            className="icon-button"
            aria-label={t(lang, "close")}
            onClick={onClose}
          >
            <Icon name="close" />
          </button>
        </header>
        <div className="settings-scroll named-work-set-edit-body">
          {kind === "rename" ? (
            <label className="named-work-set-name" htmlFor={nameId}>
              <span>{t(lang, "namedWorkSetName")}</span>
              <input
                id={nameId}
                value={name}
                type="text"
                maxLength={WORK_SET_NAME_LIMIT * 2}
                disabled={stale}
                aria-invalid={!!name.trim() && !!issue}
                onChange={(event) => {
                  setName(event.currentTarget.value)
                  setError("")
                }}
              />
              {issue === "duplicate" && <small>{t(lang, "namedWorkSetNameDuplicate")}</small>}
              {name.trim() && issue === "invalid" && (
                <small>{t(lang, "namedWorkSetNameInvalid")}</small>
              )}
            </label>
          ) : (
            <>
              <strong className="named-work-set-target">
                <bdi>{currentName}</bdi>
              </strong>
              <p>{t(lang, "namedWorkSetDeleteHelp")}</p>
            </>
          )}
          {(stale || error) && (
            <p role="alert">{stale ? t(lang, "namedWorkSetsChanged") : error}</p>
          )}
        </div>
        <footer className="saved-work-chooser-actions">
          <button type="button" className="button secondary" onClick={onClose}>
            {t(lang, "cancel")}
          </button>
          <button
            type="button"
            className="button primary named-work-set-commit"
            disabled={!canCommit}
            onClick={commit}
          >
            {t(lang, kind === "rename" ? "save" : "namedWorkSetDelete")}
          </button>
        </footer>
      </section>
    </div>
  )
}
