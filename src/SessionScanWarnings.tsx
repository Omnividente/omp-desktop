import { useId, useLayoutEffect, useRef, useState } from "react"
import { Icon } from "./Icon"
import { t, type Lang } from "./i18n"
import type { SessionScanWarning } from "./types"

// React detaches callback refs before removing their nodes. Don't move focus
// unless a focused warning action (or the entire notice) is disappearing.
function keepFocusOnRemoval(node: HTMLElement | null) {
  if (!node) return
  return () => {
    if (!node.contains(document.activeElement)) return
    if (node.matches(".app-session-warnings")) {
      node.closest(".app-shell")?.querySelector<HTMLElement>("#workspace-main")?.focus()
      return
    }
    const group = node.closest(".app-session-warnings")
    const path = node.closest("li")?.querySelector("strong")?.textContent
    // Wait for this commit's removals: another report may still offer the same
    // reveal action. Do not steal focus if it moved elsewhere in the meantime.
    queueMicrotask(() => {
      if (!group?.isConnected || document.activeElement !== document.body) return
      const trigger = group.querySelector<HTMLButtonElement>(".app-warning-toggle")
      const samePath =
        trigger?.getAttribute("aria-expanded") === "true"
          ? Array.from(group.querySelectorAll("li")).find(
              (row) => row.querySelector("strong")?.textContent === path,
            )
          : undefined
      const next = samePath?.querySelector("button") ?? trigger
      next?.focus()
    })
  }
}

export function SessionScanWarnings({
  lang,
  warnings,
  refreshing,
  onRetry,
  onReveal,
}: {
  lang: Lang
  warnings: readonly SessionScanWarning[]
  refreshing: boolean
  onRetry: () => void
  onReveal: (path: string) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const id = useId()
  const regionId = `${id}-content`
  const triggerId = `${id}-toggle`
  const trigger = useRef<HTMLButtonElement>(null)
  const previousWarnings = useRef(warnings)
  useLayoutEffect(() => {
    const previous = previousWarnings.current
    previousWarnings.current = warnings
    const group = trigger.current?.closest(".app-session-warnings")
    const action = document.activeElement
    if (
      trigger.current?.getAttribute("aria-expanded") !== "true" ||
      !(action instanceof HTMLButtonElement) ||
      !group?.contains(action) ||
      !action.closest("li")
    )
      return
    const viewport = group.closest(".app-notices")?.getBoundingClientRect()
    if (!viewport) return
    const row = action.getBoundingClientRect()
    if (row.top >= viewport.top && row.bottom <= viewport.bottom) return
    // An identical scan should not undo someone scrolling away from the focused row.
    if (
      previous.length === warnings.length &&
      previous.every(
        (item, index) =>
          item.path === warnings[index].path && item.message === warnings[index].message,
      )
    )
      return
    action.scrollIntoView({ block: "nearest", inline: "nearest" })
  }, [warnings])

  // A directory can have multiple read errors. Count within each path, not
  // across the list: removing an unrelated row must not replace a focused action.
  const pathCounts = new Map<string, number>()
  const rowKey = (path: string) => {
    const occurrence = pathCounts.get(path) ?? 0
    pathCounts.set(path, occurrence + 1)
    return `${path}-${occurrence}`
  }
  return (
    <div
      className="transcript-truncated app-notice app-session-warnings"
      ref={keepFocusOnRemoval}
      role="group"
      aria-labelledby={triggerId}
    >
      <button
        aria-controls={regionId}
        aria-expanded={expanded}
        className="app-warning-toggle"
        id={triggerId}
        onClick={(event) => {
          event.currentTarget.focus()
          setExpanded((value) => !value)
        }}
        ref={trigger}
        type="button"
      >
        <span aria-hidden="true" className="app-warning-marker" />
        {t(lang, "sessionScanWarnings").replace("{count}", String(warnings.length))}
      </button>
      <div id={regionId} hidden={!expanded}>
        {expanded && (
          <>
            <div className="app-warning-actions">
              <span>{t(lang, "sessionScanWarningsHelp")}</span>
              <button
                className="button secondary"
                aria-disabled={refreshing || undefined}
                onClick={() => {
                  if (!refreshing) onRetry()
                }}
                type="button"
              >
                <Icon name="refresh" size={14} /> {t(lang, "retry")}
              </button>
            </div>
            <ul role="list">
              {warnings.map((warning, index) => {
                const pathId = `${regionId}-path-${index}`
                const messageId = `${regionId}-message-${index}`
                const description = `${pathId} ${messageId}`
                return (
                  <li key={rowKey(warning.path)} role="listitem" aria-labelledby={description}>
                    <div className="app-notice-text">
                      <strong id={pathId}>{warning.path}</strong>
                      <span id={messageId}>{warning.message}</span>
                    </div>
                    <button
                      className="button secondary"
                      aria-describedby={description}
                      onClick={() => onReveal(warning.path)}
                      ref={keepFocusOnRemoval}
                      type="button"
                    >
                      <Icon name="folderOpen" size={14} /> {t(lang, "showInExplorer")}
                    </button>
                  </li>
                )
              })}
            </ul>
          </>
        )}
      </div>
    </div>
  )
}
