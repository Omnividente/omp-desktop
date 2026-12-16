import { useId, useLayoutEffect, useRef, useState } from "react"
import { Icon, type IconName } from "./Icon"
import { t, type Lang } from "./i18n"
import { useModalFocus } from "./useModalFocus"
import { navigationEnterCode, type NavigationEnterCode } from "./navigationEnter"

export type NavigationDestination =
  "workspace" | "tabs" | "dialogue" | "settings" | "resources" | "incidents"

const destinations = [
  {
    id: "workspace",
    title: "workspaceOverview",
    keywords: "navigationWorkspaceKeywords",
    icon: "folder",
  },
  {
    id: "tabs",
    title: "terminalTabPickerTitle",
    keywords: "navigationTabsKeywords",
    icon: "terminal",
  },
  {
    id: "dialogue",
    title: "projectDialogueTitle",
    keywords: "navigationDialogueKeywords",
    icon: "search",
  },
  { id: "settings", title: "settings", keywords: "navigationSettingsKeywords", icon: "settings" },
  {
    id: "resources",
    title: "resourceDetails",
    keywords: "navigationResourcesKeywords",
    icon: "check",
  },
  {
    id: "incidents",
    title: "incidentOpen",
    keywords: "navigationIncidentsKeywords",
    icon: "history",
  },
] as const satisfies readonly {
  id: NavigationDestination
  title: Parameters<typeof t>[1]
  keywords: Parameters<typeof t>[1]
  icon: IconName
}[]

interface DesktopNavigationProps {
  language: Lang
  available: readonly NavigationDestination[]
  onClose: () => void
  onNavigate: (destination: NavigationDestination, enterCode?: NavigationEnterCode) => void
}

export function DesktopNavigation({
  available,
  language,
  onClose,
  onNavigate,
}: DesktopNavigationProps) {
  const titleId = useId()
  const resultsId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const panelRef = useRef<HTMLElement>(null)
  const [query, setQuery] = useState("")
  const [highlighted, setHighlighted] = useState<NavigationDestination | null>(null)
  const onModalKeyDown = useModalFocus(panelRef, onClose)
  useLayoutEffect(() => inputRef.current?.focus({ preventScroll: true }), [])

  const fold = (text: string) => text.normalize("NFC").toLocaleLowerCase(language)
  const terms = fold(query).trim().split(/\s+/).filter(Boolean)
  const results = destinations.filter(({ id, title, keywords }) => {
    const haystack = fold(`${t(language, title)} ${t(language, keywords)}`)
    return available.includes(id) && terms.every((term) => haystack.includes(term))
  })
  const effective = results.find((result) => result.id === highlighted)?.id ?? results[0]?.id
  useLayoutEffect(() => {
    if (effective)
      document.getElementById(`${resultsId}-${effective}`)?.scrollIntoView?.({ block: "nearest" })
  }, [effective, resultsId])

  return (
    <div
      className="settings-backdrop terminal-tab-picker-backdrop"
      onMouseDown={onClose}
      role="presentation"
    >
      <section
        aria-labelledby={titleId}
        aria-modal="true"
        className="settings-panel terminal-tab-picker desktop-navigation"
        onKeyDown={(event) => {
          onModalKeyDown(event)
          event.stopPropagation()
        }}
        onMouseDown={(event) => event.stopPropagation()}
        ref={panelRef}
        role="dialog"
        tabIndex={-1}
      >
        <header className="settings-header">
          <h2 id={titleId}>{t(language, "navigationTitle")}</h2>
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
          aria-activedescendant={effective ? `${resultsId}-${effective}` : undefined}
          aria-controls={resultsId}
          aria-expanded={true}
          aria-label={t(language, "navigationSearch")}
          autoComplete="off"
          onChange={(event) => {
            setQuery(event.target.value)
            setHighlighted(null)
          }}
          onKeyDown={(event) => {
            if (
              event.nativeEvent.isComposing ||
              event.keyCode === 229 ||
              event.altKey ||
              event.ctrlKey ||
              event.metaKey ||
              event.shiftKey
            )
              return
            if (event.key === "Enter" && effective) {
              const enterCode = navigationEnterCode(event)
              if (!enterCode) return
              event.preventDefault()
              if (!event.repeat) onNavigate(effective, enterCode)
            } else if (results.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
              const step = event.key === "ArrowDown" ? 1 : -1
              const index = results.findIndex((entry) => entry.id === effective)
              event.preventDefault()
              setHighlighted(results[(index + step + results.length) % results.length].id)
            }
          }}
          placeholder={t(language, "navigationSearch")}
          ref={inputRef}
          role="combobox"
          value={query}
        />
        <p aria-live="polite" className="field-help">
          {results.length ? t(language, "navigationHelp") : t(language, "navigationEmpty")}
        </p>
        <div
          className="terminal-tab-picker-results"
          id={resultsId}
          role="listbox"
          aria-label={t(language, "navigationTitle")}
        >
          {results.map(({ id, title, icon }) => (
            <div
              aria-selected={id === effective}
              className="terminal-tab-picker-result desktop-navigation-result"
              id={`${resultsId}-${id}`}
              key={id}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onNavigate(id)}
              role="option"
            >
              <Icon name={icon} size={16} />
              <span>
                <strong>{t(language, title)}</strong>
              </span>
            </div>
          ))}
        </div>
      </section>
    </div>
  )
}
