import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react"
import { Icon } from "./Icon"
import { t, type Lang } from "./i18n"
import type { WorkspaceSummary } from "./types"
import { useModalFocus } from "./useModalFocus"
import { navigationEnterCode, type NavigationEnterCode } from "./navigationEnter"

interface Props {
  language: Lang
  projects: WorkspaceSummary[]
  currentKey: string | null
  activeTabProject?: { name: string; path: string; open: (enterCode?: NavigationEnterCode) => void }
  onClose: () => void
  onSelect: (key: string, enterCode?: NavigationEnterCode) => void
}

function plainKey(event: KeyboardEvent<HTMLElement>) {
  return (
    !event.defaultPrevented &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    !event.nativeEvent.isComposing &&
    event.keyCode !== 229
  )
}

export function ProjectSwitcher({
  language,
  projects,
  currentKey,
  activeTabProject,
  onClose,
  onSelect,
}: Props) {
  const titleId = useId()
  const resultsId = useId()
  const keyboardHelpId = useId()
  const resultList = useRef<HTMLDivElement>(null)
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
  const hasTabProject = Boolean(activeTabProject)
  useLayoutEffect(() => {
    // The modal traps focus on its panel if the focused action disappears.
    if (!hasTabProject && document.activeElement === panel.current)
      input.current?.focus({ preventScroll: true })
  }, [hasTabProject])
  const tabProjectTitle = activeTabProject
    ? t(language, "projectSwitcherTabProject").replace(
        "{project}",
        () => activeTabProject.name.trim() || activeTabProject.path,
      )
    : ""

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
        {activeTabProject && (
          <button
            aria-label={tabProjectTitle + " (" + activeTabProject.path + ")"}
            className="button secondary project-switcher-tab-project"
            onClick={() => activeTabProject.open()}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.defaultPrevented) return
              const enterCode = navigationEnterCode(event)
              if (!enterCode) return
              const activate = plainKey(event) && !event.repeat
              // Suppress a second native click, including non-activating IME/repeated Enter.
              event.preventDefault()
              if (activate) activeTabProject.open(enterCode)
            }}
            title={tabProjectTitle + " (" + activeTabProject.path + ")"}
            type="button"
          >
            <Icon name="folderOpen" size={16} />
            <span>
              <strong>{tabProjectTitle}</strong>
              <small>{activeTabProject.path}</small>
            </span>
          </button>
        )}
        <input
          aria-controls={resultsId}
          aria-describedby={keyboardHelpId}
          aria-label={t(language, "projectSwitcherSearch")}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (!plainKey(event)) return
            if (event.key === "ArrowDown") {
              const first = resultList.current?.querySelector<HTMLButtonElement>("button")
              if (!first) return
              event.preventDefault()
              first.focus()
            } else if (event.key === "Enter" && results.length === 1) {
              const enterCode = navigationEnterCode(event)
              if (!enterCode) return
              event.preventDefault()
              if (!event.repeat) onSelect(results[0].key, enterCode)
            }
          }}
          placeholder={t(language, "projectSwitcherSearch")}
          ref={input}
          type="search"
          value={query}
        />
        <p className="field-help" id={keyboardHelpId}>
          {t(language, "projectSwitcherKeyboard")}
        </p>
        <div
          className="project-switcher-results"
          id={resultsId}
          onKeyDown={(event) => {
            if (!plainKey(event) || !(event.target instanceof HTMLButtonElement)) return
            if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return
            const buttons = Array.from(event.currentTarget.querySelectorAll("button"))
            const current = buttons.indexOf(event.target)
            if (current < 0) return
            event.preventDefault()
            if (event.key === "ArrowUp" && current === 0) {
              input.current?.focus()
              return
            }
            const next =
              event.key === "Home"
                ? 0
                : event.key === "End"
                  ? buttons.length - 1
                  : Math.min(buttons.length - 1, current + (event.key === "ArrowDown" ? 1 : -1))
            buttons[next]?.focus()
          }}
          ref={resultList}
        >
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
              onClick={() => onSelect(project.key)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || !plainKey(event)) return
                const enterCode = navigationEnterCode(event)
                if (!enterCode) return
                event.preventDefault()
                if (!event.repeat) onSelect(project.key, enterCode)
              }}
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
