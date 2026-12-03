import { useEffect, useRef, useState } from "react"
import { readProjectInstructions } from "./api"
import { Icon } from "./Icon"
import { t, type Lang } from "./i18n"
import type { ProjectInstructionFile } from "./types"
import { useModalFocus } from "./useModalFocus"

interface ProjectInstructionsModalProps {
  language: Lang
  path: string
  workspaceKey: string
  onClose: () => void
}

const statusLabel = {
  missing: "projectInstructionsMissing",
  unavailable: "projectInstructionsUnavailable",
  too_large: "projectInstructionsTooLarge",
  not_utf8: "projectInstructionsEncoding",
} as const

export function ProjectInstructionsModal({
  language,
  onClose,
  path,
  workspaceKey,
}: ProjectInstructionsModalProps) {
  const panelRef = useRef<HTMLElement>(null)
  const onKeyDown = useModalFocus(panelRef, onClose)
  const [files, setFiles] = useState<ProjectInstructionFile[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)

  useEffect(() => {
    let current = true
    void readProjectInstructions(path, workspaceKey).then(
      (result) => {
        if (!current) return
        setFiles(result)
        setSelected(
          result.find((file) => file.preview.status === "ready")?.name ?? result[0]?.name ?? null,
        )
      },
      () => {
        if (current) setFailed(true)
      },
    )
    return () => {
      current = false
    }
  }, [path, workspaceKey])

  const preview = files?.find((file) => file.name === selected)?.preview
  return (
    <div className="settings-backdrop" onMouseDown={onClose} role="presentation">
      <section
        aria-labelledby="project-instructions-title"
        aria-modal="true"
        className="settings-panel project-instructions-panel"
        onKeyDown={(event) => {
          onKeyDown(event)
          event.stopPropagation()
        }}
        onMouseDown={(event) => event.stopPropagation()}
        role="dialog"
        ref={panelRef}
        tabIndex={-1}
      >
        <header className="settings-header">
          <div>
            <h2 id="project-instructions-title">{t(language, "projectInstructions")}</h2>
            <p className="field-help project-instructions-path">{path}</p>
          </div>
          <button
            aria-label={t(language, "close")}
            className="icon-button"
            onClick={onClose}
            type="button"
          >
            <Icon name="close" />
          </button>
        </header>
        <div className="settings-scroll project-instructions-content">
          <p className="field-help">{t(language, "projectInstructionsHelp")}</p>
          {failed ? (
            <p role="alert">{t(language, "projectInstructionsFailed")}</p>
          ) : !files ? (
            <p role="status">{t(language, "projectInstructionsLoading")}</p>
          ) : (
            <>
              <div className="project-instructions-files">
                {files.map((file) => (
                  <button
                    key={file.name}
                    aria-pressed={file.name === selected}
                    className="button secondary"
                    onClick={() => setSelected(file.name)}
                    type="button"
                  >
                    {file.name}
                  </button>
                ))}
              </div>
              {preview?.status === "ready" ? (
                preview.text ? (
                  <pre
                    className="project-instructions-text"
                    tabIndex={0}
                    aria-label={selected ?? undefined}
                  >
                    {preview.text}
                  </pre>
                ) : (
                  <p role="status">{t(language, "projectInstructionsEmpty")}</p>
                )
              ) : preview ? (
                <p role="status">{t(language, statusLabel[preview.status])}</p>
              ) : null}
            </>
          )}
        </div>
      </section>
    </div>
  )
}
