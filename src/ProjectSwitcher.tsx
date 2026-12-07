import { useId, useLayoutEffect, useRef, useState } from "react"
import { Icon } from "./Icon"
import { t, type Lang } from "./i18n"
import type { WorkspaceSummary } from "./types"
import { useModalFocus } from "./useModalFocus"

interface Props {
  language: Lang
  projects: WorkspaceSummary[]
  currentKey: string | null
  onClose: () => void
  onSelect: (key: string, fromEnter: boolean) => void
}

export function ProjectSwitcher({ language, projects, currentKey, onClose, onSelect }: Props) {
  const titleId = useId()
  const resultsId = useId()
  const panel = useRef<HTMLElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState("")
  const normalize = (value: string) => value.normalize("NFC").toLocaleLowerCase(language)
  const term = normalize(query.trim())
  const results = projects.filter(({ name, path }) =>
    [name, path].some((value) => normalize(value).includes(term)),
  )
  const handleModalKey = useModalFocus(panel, onClose)
  useLayoutEffect(() => input.current?.focus({ preventScroll: true }), [])

  return (
    <div
      className="settings-backdrop project-switcher-backdrop"
      onMouseDown={onClose}
      role="presentation"
    >
      <section
        aria-labelledby={titleId}
        aria-modal="true"
        className="settings-panel project-switcher"
        onKeyDown={(event) => {
          handleModalKey(event)
          event.stopPropagation()
        }}
        onMouseDown={(event) => event.stopPropagation()}
        ref={panel}
        role="dialog"
        tabIndex={-1}
      >
        <header className="settings-header">
          <h2 id={titleId}>{t(language, "projectSwitcherTitle")}</h2>
          <button
            aria-label={t(language, "close")}
            className="icon-button"
            onClick={onClose}
            type="button"
          >
            <Icon name="close" />
          </button>
        </header>
        <input
          aria-controls={resultsId}
          aria-label={t(language, "projectSwitcherSearch")}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.isDefaultPrevented() &&
              !event.altKey &&
              !event.ctrlKey &&
              !event.metaKey &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing &&
              event.keyCode !== 229 &&
              results.length === 1
            ) {
              event.preventDefault()
              onSelect(results[0].key, true)
            }
          }}
          placeholder={t(language, "projectSwitcherSearch")}
          ref={input}
          type="search"
          value={query}
        />
        <div className="project-switcher-results" id={resultsId}>
          <p aria-live="polite" className="field-help">
            {results.length === 0
              ? t(language, "projectSwitcherEmpty")
              : t(language, "projectSwitcherCount")
                  .replace("{count}", String(results.length))
                  .replace("{total}", String(projects.length))}
          </p>
          {results.map((project) => (
            <button
              aria-current={project.key === currentKey ? "true" : undefined}
              className="project-switcher-result"
              key={project.key}
              onClick={() => onSelect(project.key, false)}
              type="button"
            >
              <Icon name={project.key === currentKey ? "check" : "folder"} size={16} />
              <span>
                <strong>{project.name}</strong>
                <small>{project.path}</small>
              </span>
            </button>
          ))}
        </div>
      </section>
    </div>
  )
}
