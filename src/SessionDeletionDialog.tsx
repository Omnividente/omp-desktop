import { useId, useRef, useState } from "react"
import { t, type Lang } from "./i18n"
import type { prepareSessionDeletionConfirmation } from "./sessionDeletionConfirmation"
import { useModalFocus } from "./useModalFocus"
import "./WorkspaceDialogs.css"

export type SessionDeletionDetails = NonNullable<
  ReturnType<typeof prepareSessionDeletionConfirmation>
>

export function SessionDeletionDialog({
  details,
  warning,
  reclaim,
  language,
  onDecision,
  fontFamily,
}: {
  details: SessionDeletionDetails
  warning: string
  reclaim: boolean
  language: Lang
  onDecision: (accepted: boolean) => void
  fontFamily: string
}) {
  const panel = useRef<HTMLElement>(null)
  const titleId = useId()
  const warningId = useId()
  const pathId = useId()
  const [reclaimAcknowledged, setReclaimAcknowledged] = useState(false)
  const settled = useRef(false)
  const canAccept = !reclaim || reclaimAcknowledged

  function decide(accepted: boolean) {
    if (settled.current || (accepted && !canAccept)) return
    settled.current = true
    onDecision(accepted)
  }

  // App restores focus after the portal disappears and the background is no
  // longer inert. The first focused control is never a destructive button.
  const modalKeys = useModalFocus(panel, () => decide(false), { restoreFocus: false })

  return (
    <div
      className="settings-backdrop session-deletion-backdrop"
      role="presentation"
      style={{ fontFamily }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) decide(false)
      }}
    >
      <section
        ref={panel}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={warningId}
        tabIndex={-1}
        className="settings-panel session-deletion-dialog"
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDownCapture={(event) => {
          if (event.repeat && (event.key === "Enter" || event.key === " ")) {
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
            {t(language, reclaim ? "reclaimSessionLeaseTitle" : "deleteSession")}
          </h2>
        </header>
        <div
          className="session-deletion-scroll"
          tabIndex={0}
          role="region"
          aria-labelledby={pathId}
        >
          <div className="session-deletion-target">
            <strong id={pathId}>{details.path.label}: </strong>
            <code className="session-deletion-path" dir="ltr">
              {details.path.value}
            </code>
          </div>
          <p className="session-deletion-warning" id={warningId}>
            {warning}
          </p>
          <p className="session-deletion-folder">{details.folder}</p>
          <p className="session-deletion-created">{details.created}</p>
          {reclaim && (
            <label className="session-deletion-reclaim-check">
              <input
                type="checkbox"
                checked={reclaimAcknowledged}
                onChange={(event) => setReclaimAcknowledged(event.currentTarget.checked)}
              />
              {t(language, "deleteSessionReclaimAcknowledgment")}
            </label>
          )}
        </div>
        <footer className="settings-actions session-deletion-actions">
          <button
            type="button"
            className="button secondary session-deletion-cancel"
            onClick={() => decide(false)}
          >
            {t(language, "cancel")}
          </button>
          <button
            type="button"
            className="button secondary session-deletion-accept"
            disabled={!canAccept}
            onClick={(event) => {
              if (event.detail <= 1) decide(true)
            }}
          >
            {t(language, reclaim ? "deleteSessionReclaimAction" : "deleteSession")}
          </button>
        </footer>
      </section>
    </div>
  )
}
