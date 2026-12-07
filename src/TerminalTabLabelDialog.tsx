import { useId, useLayoutEffect, useRef, useState } from "react"
import { Icon } from "./Icon"
import { t, type Lang } from "./i18n"
import type { TerminalTab } from "./types"
import { parseTerminalWorkingLabel } from "./uiUtils"
import { useModalFocus } from "./useModalFocus"

interface Props {
  language: Lang
  onClose: () => void
  onSave: (value: string | null) => void
  tab: Pick<TerminalTab, "label" | "workingLabel">
}

export function TerminalTabLabelDialog({ language, onClose, onSave, tab }: Props) {
  const titleId = useId()
  const helpId = useId()
  const messageId = useId()
  const panel = useRef<HTMLElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const handleKeyDown = useModalFocus(panel, onClose)
  const [draft, setDraft] = useState(tab.workingLabel ?? "")
  const normalized = parseTerminalWorkingLabel(draft)
  const invalid = draft.length > 0 && normalized === null

  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true })
    input.current?.select()
  }, [])

  return (
    <div
      className="settings-backdrop terminal-tab-picker-backdrop"
      onMouseDown={onClose}
      role="presentation"
    >
      <section
        aria-labelledby={titleId}
        aria-modal="true"
        className="settings-panel terminal-tab-picker terminal-tab-label-dialog"
        onKeyDown={(event) => {
          handleKeyDown(event)
          event.stopPropagation()
        }}
        onMouseDown={(event) => event.stopPropagation()}
        ref={panel}
        role="dialog"
        tabIndex={-1}
      >
        <header className="settings-header">
          <h2 id={titleId}>{t(language, "terminalTabWorkingLabelTitle")}</h2>
          <button
            aria-label={t(language, "close")}
            className="icon-button"
            onClick={onClose}
            type="button"
          >
            <Icon name="close" />
          </button>
        </header>
        <p className="field-help terminal-tab-label-original">
          {t(language, "terminalTabWorkingLabelAutomatic").replace("{title}", () => tab.label)}
        </p>
        <p className="field-help" id={helpId}>
          {t(language, "terminalTabWorkingLabelHelp")}
        </p>
        <form
          className="terminal-tab-label-form"
          onSubmit={(event) => {
            event.preventDefault()
            if (normalized !== null) onSave(normalized)
          }}
        >
          <input
            aria-describedby={invalid ? `${helpId} ${messageId}` : helpId}
            aria-invalid={invalid}
            aria-label={t(language, "terminalTabWorkingLabelInput")}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.nativeEvent.isComposing || event.keyCode === 229))
                event.preventDefault()
            }}
            ref={input}
            type="text"
            value={draft}
          />
          {invalid && (
            <p className="field-help" id={messageId} role="status">
              {t(language, "terminalTabWorkingLabelInvalid")}
            </p>
          )}
          <div className="terminal-tab-label-buttons">
            {tab.workingLabel !== undefined && (
              <button className="button secondary" onClick={() => onSave(null)} type="button">
                {t(language, "terminalTabWorkingLabelReset")}
              </button>
            )}
            <button className="button secondary" onClick={onClose} type="button">
              {t(language, "cancel")}
            </button>
            <button className="button primary" disabled={normalized === null} type="submit">
              {t(language, "save")}
            </button>
          </div>
        </form>
      </section>
    </div>
  )
}
