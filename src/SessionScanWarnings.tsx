import { useLayoutEffect, useRef, useState } from "react"
import { Icon } from "./Icon"
import { t, type Lang } from "./i18n"
import type { SessionScanWarning } from "./types"

// React detaches callback refs before removing their nodes. Don't move focus
// unless a focused warning action (or the entire notice) is disappearing.
function keepFocusOnRemoval(node: HTMLElement | null) {
  if (!node) return
  return () => {
    if (!node.contains(document.activeElement)) return
    if (node instanceof HTMLDetailsElement) {
      node.closest(".app-shell")?.querySelector<HTMLElement>("#workspace-main")?.focus()
      return
    }
    const details = node.closest("details")
    const path = node.closest("li")?.querySelector("strong")?.textContent
    // Wait for this commit's removals: another report may still offer the same
    // reveal action. Do not steal focus if it moved elsewhere in the meantime.
    queueMicrotask(() => {
      if (!details?.isConnected || document.activeElement !== document.body) return
      const samePath = details.open
        ? Array.from(details.querySelectorAll("li")).find(
            (row) => row.querySelector("strong")?.textContent === path,
          )
        : undefined
      const next = samePath?.querySelector("button") ?? details.querySelector("summary")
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
  const summary = useRef<HTMLElement>(null)
  const previousWarnings = useRef(warnings)
  useLayoutEffect(() => {
    const previous = previousWarnings.current
    previousWarnings.current = warnings
    const details = summary.current?.closest("details")
    const action = document.activeElement
    if (
      !details?.open ||
      !(action instanceof HTMLButtonElement) ||
      !details.contains(action) ||
      !action.closest("li")
    )
      return
    const viewport = details.closest(".app-notices")?.getBoundingClientRect()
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
    <details
      className="transcript-truncated app-notice app-session-warnings"
      ref={keepFocusOnRemoval}
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary ref={summary}>
        {t(lang, "sessionScanWarnings").replace("{count}", String(warnings.length))}
      </summary>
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
          <ul>
            {warnings.map((warning) => (
              <li key={rowKey(warning.path)}>
                <div className="app-notice-text">
                  <strong>{warning.path}</strong>
                  <span>{warning.message}</span>
                </div>
                <button
                  className="button secondary"
                  onClick={() => onReveal(warning.path)}
                  ref={keepFocusOnRemoval}
                  type="button"
                >
                  <Icon name="folderOpen" size={14} /> {t(lang, "showInExplorer")}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </details>
  )
}
