import { useId, useLayoutEffect, useRef, useState } from "react"
import { listProjectPrompts, readProjectPrompt, type ProjectPromptCatalog } from "./api"
import { CopyButton } from "./CopyButton"
import { t, type Lang } from "./i18n"
import { projectTemplateDraftIssue } from "./projectPromptDraft"

type CatalogState =
  { kind: "closed" | "loading" | "error" } | { kind: "ready"; catalog: ProjectPromptCatalog }

type PreviewState =
  | { kind: "none" }
  | { kind: "loading" | "error"; path: string }
  | { kind: "ready"; path: string; text: string; requestId: number }

export function ProjectPromptTemplates({
  workspacePath,
  lang,
  onError,
  onUseDraft,
}: {
  workspacePath: string
  lang: Lang
  onError: (message: string) => void
  onUseDraft?: (relativePath: string, text: string) => void
}) {
  const panelId = useId()
  const previewId = useId()
  const draftReasonId = useId()
  const request = useRef(0)
  const readButton = useRef<HTMLButtonElement | null>(null)
  const source = useRef<HTMLTextAreaElement | null>(null)
  const [catalog, setCatalog] = useState<CatalogState>({ kind: "closed" })
  const [preview, setPreview] = useState<PreviewState>({ kind: "none" })
  const draftIssue = preview.kind === "ready" ? projectTemplateDraftIssue(preview.text) : null

  useLayoutEffect(
    () => () => {
      ++request.current
    },
    [],
  )

  useLayoutEffect(() => {
    // When the user is still on the chosen file, move straight into the source
    // instead of making them Tab across every remaining file in the catalog.
    if (preview.kind === "ready" && document.activeElement === readButton.current) {
      source.current?.focus()
    }
  }, [preview])

  const open = async () => {
    const current = ++request.current
    setCatalog({ kind: "loading" })
    setPreview({ kind: "none" })
    try {
      const result = await listProjectPrompts(workspacePath)
      if (request.current === current) setCatalog({ kind: "ready", catalog: result })
    } catch {
      if (request.current === current) setCatalog({ kind: "error" })
    }
  }

  const toggle = () => {
    if (catalog.kind === "closed") {
      void open()
    } else {
      ++request.current
      setCatalog({ kind: "closed" })
      setPreview({ kind: "none" })
    }
  }

  const read = async (path: string, button: HTMLButtonElement) => {
    const current = ++request.current
    readButton.current = button
    setPreview({ kind: "loading", path })
    try {
      const text = await readProjectPrompt(workspacePath, path)
      if (request.current === current) setPreview({ kind: "ready", path, text, requestId: current })
    } catch {
      if (request.current === current) setPreview({ kind: "error", path })
    }
  }

  return (
    <section className="recent-card project-prompt-card">
      <div className="card-heading">
        <h2>{t(lang, "projectPromptsTitle")}</h2>
        <button
          aria-controls={panelId}
          aria-expanded={catalog.kind !== "closed"}
          className="button secondary"
          onClick={toggle}
          type="button"
        >
          {t(lang, catalog.kind === "closed" ? "projectPromptsBrowse" : "close")}
        </button>
      </div>
      <div id={panelId} hidden={catalog.kind === "closed"}>
        {catalog.kind !== "closed" && (
          <>
            <p className="project-prompt-note">{t(lang, "projectPromptsScope")}</p>
            {catalog.kind === "loading" && <p role="status">{t(lang, "projectPromptsLoading")}</p>}
            {catalog.kind === "error" && (
              <>
                <p role="status">{t(lang, "projectPromptsListError")}</p>
                <button className="button secondary" onClick={() => void open()} type="button">
                  {t(lang, "projectPromptsRetry")}
                </button>
              </>
            )}
            {catalog.kind === "ready" && (
              <>
                {catalog.catalog.paths.length === 0 && <p>{t(lang, "projectPromptsEmpty")}</p>}
                {catalog.catalog.partial && <p role="status">{t(lang, "projectPromptsPartial")}</p>}
                <ul className="project-prompt-list">
                  {catalog.catalog.paths.map((path) => (
                    <li key={path}>
                      <button
                        aria-current={preview.kind !== "none" && preview.path === path}
                        className="button secondary project-prompt-file"
                        onClick={(event) => void read(path, event.currentTarget)}
                        type="button"
                      >
                        {path}
                      </button>
                    </li>
                  ))}
                </ul>
                {preview.kind !== "none" && (
                  <section aria-labelledby={previewId} className="project-prompt-preview">
                    <h3 id={previewId}>{preview.path}</h3>
                    {preview.kind === "loading" && (
                      <p role="status">{t(lang, "projectPromptsLoading")}</p>
                    )}
                    {preview.kind === "error" && (
                      <p role="status">{t(lang, "projectPromptsReadError")}</p>
                    )}
                    {preview.kind === "ready" && (
                      <>
                        <textarea
                          aria-labelledby={previewId}
                          readOnly
                          ref={source}
                          rows={8}
                          value={preview.text}
                        />
                        <div className="project-prompt-preview-actions">
                          <CopyButton
                            label={t(lang, "projectPromptsCopySource")}
                            lang={lang}
                            onError={onError}
                            text={preview.text}
                          />
                          {onUseDraft && (
                            <button
                              aria-describedby={draftIssue ? draftReasonId : undefined}
                              aria-haspopup="dialog"
                              className="button secondary project-prompt-use-draft"
                              disabled={draftIssue !== null}
                              key={preview.requestId}
                              onClick={(event) => {
                                // A replaced preview must not inherit a held native button action.
                                if (request.current !== preview.requestId || draftIssue !== null)
                                  return
                                event.currentTarget.focus({ preventScroll: true })
                                onUseDraft(preview.path, preview.text)
                              }}
                              onKeyDown={(event) => {
                                if (event.key === "Enter" && event.repeat) event.preventDefault()
                              }}
                              type="button"
                            >
                              {t(lang, "projectPromptsUseDraft")}
                            </button>
                          )}
                        </div>
                        {onUseDraft && draftIssue && (
                          <p id={draftReasonId} className="project-prompt-note">
                            {t(
                              lang,
                              draftIssue === "empty"
                                ? "projectPromptsDraftEmpty"
                                : "projectPromptsDraftTooLong",
                            )}
                          </p>
                        )}
                      </>
                    )}
                  </section>
                )}
              </>
            )}
          </>
        )}
      </div>
    </section>
  )
}
