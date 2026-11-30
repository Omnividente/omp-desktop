import { useEffect, useRef, useState } from "react"
import { writeText } from "@tauri-apps/plugin-clipboard-manager"
import { open } from "@tauri-apps/plugin-dialog"
import { Icon } from "./Icon"
import { makeFileReferenceDraft } from "./fileReferenceDraft"
import { t, type Lang } from "./i18n"
import { useModalFocus } from "./useModalFocus"

interface FileReferenceDialogProps {
  language: Lang
  platform: string
  projectPath: string
  onClose: () => void
}

export function FileReferenceDialog({
  language,
  platform,
  projectPath,
  onClose,
}: FileReferenceDialogProps) {
  const panel = useRef<HTMLElement>(null)
  const alive = useRef(false)
  const operation = useRef<"pick" | "copy" | null>(null)
  const [busy, setBusy] = useState(false)
  const [draft, setDraft] = useState("")
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<
    "fileRefsTooMany" | "fileRefsUnsupported" | "fileRefsPickerFailed" | "fileRefsCopyFailed" | null
  >(null)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const close = () => {
    if (!operation.current) onClose()
  }
  const onKeyDown = useModalFocus(panel, close, { canClose: !busy })
  const choose = async () => {
    if (operation.current) return
    operation.current = "pick"
    setBusy(true)
    setError(null)
    try {
      const result = await open({
        defaultPath: projectPath,
        directory: false,
        multiple: true,
        title: t(language, "fileRefsChoose"),
      })
      if (!alive.current || !result) return
      setCopied(false)
      const next = makeFileReferenceDraft(result, platform)
      if ("text" in next) {
        setDraft(next.text)
      } else {
        setDraft("")
        setError(next.error === "tooMany" ? "fileRefsTooMany" : "fileRefsUnsupported")
      }
    } catch {
      if (!alive.current) return
      setDraft("")
      setCopied(false)
      setError("fileRefsPickerFailed")
    } finally {
      operation.current = null
      if (alive.current) setBusy(false)
    }
  }

  const copy = async () => {
    if (!draft || operation.current) return
    operation.current = "copy"
    setBusy(true)
    setCopied(false)
    setError(null)
    try {
      await writeText(draft)
      if (alive.current) setCopied(true)
    } catch {
      if (alive.current) setError("fileRefsCopyFailed")
    } finally {
      operation.current = null
      if (alive.current) setBusy(false)
    }
  }

  return (
    <div
      className={`settings-backdrop file-reference-backdrop${platform === "linux" ? " is-linux" : ""}`}
      onMouseDown={close}
      role="presentation"
    >
      <section
        aria-labelledby="file-reference-title"
        aria-modal="true"
        className="settings-panel file-reference-panel"
        onKeyDown={onKeyDown}
        onMouseDown={(event) => event.stopPropagation()}
        ref={panel}
        role="dialog"
        tabIndex={-1}
      >
        <header className="settings-header">
          <h2 id="file-reference-title">{t(language, "fileRefsTitle")}</h2>
          <button
            aria-label={t(language, "close")}
            className="icon-button"
            disabled={busy}
            onClick={close}
            type="button"
          >
            <Icon name="close" />
          </button>
        </header>
        <div className="settings-scroll">
          <p className="field-help">{t(language, "fileRefsHelp")}</p>
          <label className="file-reference-preview">
            <span>{t(language, "fileRefsPreview")}</span>
            <textarea dir="ltr" readOnly rows={5} value={draft} />
          </label>
          {error && <p role="alert">{t(language, error)}</p>}
          {copied && <p role="status">{t(language, "clipboardCopied")}</p>}
        </div>
        <footer className="settings-actions">
          <button
            className="button secondary"
            disabled={busy}
            onClick={() => void choose()}
            type="button"
          >
            {t(language, "fileRefsChoose")}
          </button>
          <button
            className="button primary"
            disabled={!draft || busy}
            onClick={() => void copy()}
            type="button"
          >
            {t(language, "fileRefsCopy")}
          </button>
        </footer>
      </section>
    </div>
  )
}
