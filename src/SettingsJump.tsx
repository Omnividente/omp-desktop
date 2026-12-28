import { useEffect, useRef, useState } from "react"
import { Icon } from "./Icon"
import { t, type Lang, type UiKey } from "./i18n"
import { localeTag } from "./uiUtils"

const SECTIONS = {
  general: "settingsGeneralTab",
  behavior: "settingsBehaviorTab",
  operations: "operationsTab",
  extensions: "settingsExtensionsTab",
  models: "settingsModelsTab",
  providers: "settingsProvidersTab",
} as const satisfies Record<string, UiKey>

export type SettingsSection = keyof typeof SECTIONS

interface CommonDestination {
  section: SettingsSection
  id: string
  label: UiKey
  aliases?: string
}

interface OperationDestination {
  section: "operations"
  id: string
  operationKey: string
  title: string
}

export type SettingDestination = CommonDestination | OperationDestination
export interface OperationSearchEntry {
  key: string
  label: string
  description: string
}

const MAX_RESULTS = 20
const DESTINATIONS: readonly CommonDestination[] = [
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
  {
    section: "extensions",
    id: "settings-extensions",
    label: "settingsExtensionsTab",
    aliases: "MCP skills plugins навыки плагины 扩展 技能 插件",
  },
  { section: "models", id: "settings-model-roles-label", label: "primaryModelRoles" },
  { section: "providers", id: "settings-accounts-label", label: "connectedAccounts" },
]

export function SettingsJump({
  language,
  operations,
  onChoose,
}: {
  language: Lang
  operations: readonly OperationSearchEntry[]
  onChoose: (destination: SettingDestination) => void
}) {
  const [query, setQuery] = useState("")
  const search = useRef<HTMLInputElement>(null)
  const enterIntent = useRef<{
    id: string
    code: string
    target: EventTarget
    query: string
  } | null>(null)
  useEffect(() => {
    const cancel = () => {
      enterIntent.current = null
    }
    window.addEventListener("blur", cancel)
    return () => window.removeEventListener("blur", cancel)
  }, [])
  const normalize = (value: string) => value.normalize("NFC").toLocaleLowerCase(localeTag(language))
  const normalized = normalize(query.trim())
  const words = normalized.split(/\s+/u).filter(Boolean)
  const matchesWords = (text: string) => {
    const searchable = normalize(text)
    return words.every((word) => searchable.includes(word))
  }
  const common = words.length
    ? DESTINATIONS.filter(({ section, label, aliases }) =>
        matchesWords(`${t(language, label)} ${t(language, SECTIONS[section])} ${aliases ?? ""}`),
      )
    : []
  const runtime: OperationDestination[] = words.length
    ? operations
        .filter(({ key, label, description }) => matchesWords(`${key} ${label} ${description}`))
        .map(({ key, label }) => ({
          section: "operations",
          id: `operation-${key}`,
          operationKey: key,
          title: label === key ? key : `${label} (${key})`,
        }))
    : []
  const exact = runtime.filter(({ operationKey }) => normalize(operationKey) === normalized)
  const matches: SettingDestination[] = [
    ...exact,
    ...common,
    ...runtime.filter((item) => !exact.includes(item)),
  ]
  const results = matches.slice(0, MAX_RESULTS)
  const preferred = exact.length === 1 ? exact[0] : matches.length === 1 ? matches[0] : null
  const clear = () => {
    enterIntent.current = null
    setQuery("")
    search.current?.focus({ preventScroll: true })
  }
  const choose = (destination: SettingDestination) => {
    enterIntent.current = null
    setQuery("")
    onChoose(destination)
  }

  return (
    <div
      className="settings-jump"
      onBlur={() => {
        enterIntent.current = null
      }}
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return
        if (event.key === "Escape" && query !== "") {
          event.preventDefault()
          event.stopPropagation()
          clear()
          return
        }
        if (event.key !== "Enter") return
        const buttonId =
          event.target instanceof HTMLButtonElement
            ? event.target.dataset.operationDestination
            : undefined
        const destination =
          event.target === search.current
            ? preferred
            : results.find((result) => result.id === buttonId)
        if (!destination) return
        if ("operationKey" in destination) {
          // A held Enter must not reach the select/number input we are revealing.
          event.preventDefault()
          if (!event.repeat && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey)
            enterIntent.current = {
              id: destination.id,
              target: event.target,
              code: event.code,
              query,
            }
        } else if (event.target === search.current) {
          event.preventDefault()
          choose(destination)
        }
      }}
      onKeyUp={(event) => {
        if (event.key !== "Enter") return
        const pending = enterIntent.current
        enterIntent.current = null
        if (
          !pending ||
          event.target !== pending.target ||
          document.activeElement !== event.target ||
          event.code !== pending.code ||
          query !== pending.query ||
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          event.keyCode === 229 ||
          event.repeat ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey
        )
          return
        const destination =
          event.target === search.current
            ? preferred
            : results.find((result) => result.id === pending.id)
        if (destination?.id === pending.id && "operationKey" in destination) {
          event.preventDefault()
          choose(destination)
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
          onChange={(event) => {
            enterIntent.current = null
            setQuery(event.target.value)
          }}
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
            {matches.length > 0
              ? t(language, "settingsJumpCount").replace("{count}", String(matches.length))
              : t(language, "settingsJumpEmpty")}
          </span>
          {results.length ? (
            <ul aria-label={t(language, "settingsJumpSearch")} className="settings-jump-results">
              {results.map((destination) => (
                <li key={destination.id}>
                  <button
                    data-operation-destination={
                      "operationKey" in destination ? destination.id : undefined
                    }
                    onClick={() => choose(destination)}
                    type="button"
                  >
                    <span>
                      {"operationKey" in destination
                        ? destination.title
                        : t(language, destination.label)}
                    </span>
                    <small>{t(language, SECTIONS[destination.section])}</small>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="settings-jump-empty">{t(language, "settingsJumpEmpty")}</p>
          )}
          {matches.length > results.length && (
            <p className="settings-jump-empty">
              {t(language, "settingsJumpShowing")
                .replace("{shown}", String(results.length))
                .replace("{count}", String(matches.length))}
            </p>
          )}
        </>
      )}
    </div>
  )
}
