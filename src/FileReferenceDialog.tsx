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
  const [paths, setPaths] = useState<string[]>([])
  const [relative, setRelative] = useState(false)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<"fileRefsPickerFailed" | "fileRefsCopyFailed" | null>(null)
  const preview = makeFileReferenceDraft(paths, platform, relative ? projectPath : undefined)
  const draft = "text" in preview ? preview.text : ""
  const draftError =
    "error" in preview
      ? (
          {
            tooMany: "fileRefsTooMany",
            unsupportedPath: "fileRefsUnsupported",
            notProjectRelative: "fileRefsNotProjectRelative",
          } as const
        )[preview.error]
      : null
  const feedback = error ?? draftError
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
      setPaths(result)
    } catch {
      if (!alive.current) return
      setPaths([])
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
          <label className="file-reference-mode">
            <input
              aria-describedby={relative ? "file-reference-base" : undefined}
              checked={relative}
              disabled={busy}
              onChange={(event) => {
                setRelative(event.currentTarget.checked)
                setCopied(false)
                setError(null)
              }}
              type="checkbox"
            />
            {t(language, "fileRefsRelative")}
          </label>
          {relative && (
            <p className="field-help" id="file-reference-base">
              {t(language, "fileRefsRelativeBase")}{" "}
              <bdi className="import-project-path">{projectPath}</bdi>
            </p>
          )}
          <label className="file-reference-preview">
            <span>{t(language, "fileRefsPreview")}</span>
            <textarea dir="ltr" readOnly rows={5} value={draft} />
          </label>
          {feedback && <p role="alert">{t(language, feedback)}</p>}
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
