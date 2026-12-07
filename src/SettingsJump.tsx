import { useRef, useState } from "react"
import { Icon } from "./Icon"
import { t, type Lang, type UiKey } from "./i18n"
import { localeTag } from "./uiUtils"

const SECTIONS = {
  general: "settingsGeneralTab",
  behavior: "settingsBehaviorTab",
  operations: "operationsTab",
  models: "settingsModelsTab",
  providers: "settingsProvidersTab",
} as const satisfies Record<string, UiKey>

export type SettingsSection = keyof typeof SECTIONS

export interface SettingDestination {
  section: SettingsSection
  id: string
  label: UiKey
  aliases?: string
}

const DESTINATIONS: readonly SettingDestination[] = [
  { section: "general", id: "language-select", label: "language" },
  { section: "general", id: "desktop-theme-select", label: "desktopTheme" },
  {
    section: "general",
    id: "desktop-update-prereleases",
    label: "desktopUpdatePrereleases",
    aliases: "prerelease beta бета предварительные версии 预发布",
  },
  { section: "general", id: "app-font-family", label: "appFontFamily" },
  { section: "general", id: "app-font-size", label: "appFontSize" },
  { section: "general", id: "omp-executable", label: "executableLabel" },
  { section: "general", id: "session-root", label: "sessionRootLabel" },
  {
    section: "behavior",
    id: "thinking-level",
    label: "thinkingLevel",
    aliases: "reasoning рассуждение 推理",
  },
  { section: "behavior", id: "terminal-font-family", label: "terminalFontFamily" },
  { section: "behavior", id: "terminal-font-size", label: "terminalFontSize" },
  { section: "operations", id: "settings-operation-search", label: "operationsSearch" },
  { section: "models", id: "settings-model-roles-label", label: "primaryModelRoles" },
  { section: "providers", id: "settings-accounts-label", label: "connectedAccounts" },
]

export function SettingsJump({
  language,
  onChoose,
}: {
  language: Lang
  onChoose: (destination: SettingDestination) => void
}) {
  const [query, setQuery] = useState("")
  const search = useRef<HTMLInputElement>(null)
  const normalize = (value: string) => value.normalize("NFC").toLocaleLowerCase(localeTag(language))
  const words = normalize(query.trim()).split(/\s+/u).filter(Boolean)
  const results = words.length
    ? DESTINATIONS.filter(({ section, label, aliases }) => {
        const searchable = normalize(
          `${t(language, label)} ${t(language, SECTIONS[section])} ${aliases ?? ""}`,
        )
        return words.every((word) => searchable.includes(word))
      })
    : []
  const clear = () => {
    setQuery("")
    search.current?.focus({ preventScroll: true })
  }
  const choose = (destination: SettingDestination) => {
    setQuery("")
    onChoose(destination)
  }

  return (
    <div
      className="settings-jump"
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return
        if (event.key === "Escape" && query !== "") {
          event.preventDefault()
          event.stopPropagation()
          clear()
        } else if (
          event.key === "Enter" &&
          event.target === search.current &&
          results.length === 1
        ) {
          event.preventDefault()
          choose(results[0]!)
        }
      }}
    >
      <div className="path-field">
        <Icon name="search" size={16} aria-hidden="true" />
        <input
          aria-label={t(language, "settingsJumpSearch")}
          autoComplete="off"
          inputMode="search"
          maxLength={96}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t(language, "settingsJumpSearch")}
          ref={search}
          role="searchbox"
          spellCheck={false}
          type="text"
          value={query}
        />
        {query !== "" && (
          <button aria-label={t(language, "settingsJumpClear")} onClick={clear} type="button">
            <Icon name="close" size={14} />
          </button>
        )}
      </div>
      {words.length > 0 && (
        <>
          <span className="sr-only" role="status">
            {results.length > 0
              ? t(language, "settingsJumpCount").replace("{count}", String(results.length))
              : t(language, "settingsJumpEmpty")}
          </span>
          {results.length ? (
            <ul aria-label={t(language, "settingsJumpSearch")} className="settings-jump-results">
              {results.map((destination) => (
                <li key={destination.id}>
                  <button onClick={() => choose(destination)} type="button">
                    <span>{t(language, destination.label)}</span>
                    <small>{t(language, SECTIONS[destination.section])}</small>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="settings-jump-empty">{t(language, "settingsJumpEmpty")}</p>
          )}
        </>
      )}
    </div>
  )
}
