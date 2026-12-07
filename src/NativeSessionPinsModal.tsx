import { useLayoutEffect, useMemo, useRef, useState } from "react"
import { pickNativeSessionPins } from "./api"
import { Icon } from "./Icon"
import { t, type Lang } from "./i18n"
import type { SessionSummary } from "./types"
import { useModalFocus } from "./useModalFocus"
import { formatRelative } from "./uiUtils"
import "./NativeSessionPins.css"

const MAX_VISIBLE = 80

function matchingPins(
  ids: string[],
  inventory: SessionSummary[],
  workspaceKey: string,
  workspacePath: string,
) {
  const pinned = new Set(ids)
  const count = new Map<string, number>()
  for (const session of inventory) {
    if (pinned.has(session.id)) count.set(session.id, (count.get(session.id) ?? 0) + 1)
  }

  return inventory
    .filter(
      (session) =>
        session.source === "omp" &&
        session.projectKey === workspaceKey &&
        session.cwd === workspacePath &&
        count.get(session.id) === 1,
    )
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

export function NativeSessionPinsModal({
  inventory,
  language,
  workspaceKey,
  workspaceName,
  workspacePath,
  onClose,
  onLocate,
}: {
  inventory: SessionSummary[]
  language: Lang
  workspaceKey: string
  workspaceName: string
  workspacePath: string
  onClose: () => void
  onLocate: (session: SessionSummary) => void
}) {
  const ref = useRef<HTMLElement>(null)
  const live = useRef(false)
  const pending = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const [ids, setIds] = useState<string[] | null>(null)
  const matches = useMemo(
    () => (ids === null ? [] : matchingPins(ids, inventory, workspaceKey, workspacePath)),
    [ids, inventory, workspaceKey, workspacePath],
  )
  const close = () => {
    if (!pending.current) onClose()
  }
  const onKeyDown = useModalFocus(ref, close, { canClose: !busy })
  useLayoutEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])

  async function pick() {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    try {
      const result = await pickNativeSessionPins()
      if (live.current && result !== null) {
        setIds(result)
        setError(false)
      }
    } catch {
      if (live.current) {
        setIds(null)
        setError(true)
      }
    } finally {
      pending.current = false
      if (live.current) setBusy(false)
    }
  }

  return (
    <div className="settings-backdrop" onMouseDown={close} role="presentation">
      <section
        aria-labelledby="native-session-pins-title"
        aria-modal="true"
        className="settings-panel codex-import-panel"
        onKeyDown={onKeyDown}
        onMouseDown={(event) => event.stopPropagation()}
        role="dialog"
        ref={ref}
        tabIndex={-1}
      >
        <header className="settings-header">
          <h2 id="native-session-pins-title">{t(language, "nativeSessionPins")}</h2>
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
          <strong>{workspaceName}</strong>
          <p className="field-help">{t(language, "nativeSessionPinsHelp")}</p>
          <button
            aria-disabled={busy}
            className="button secondary"
            onClick={() => void pick()}
            type="button"
          >
            <Icon name="folderOpen" size={14} />
            {t(language, "nativeSessionPinsChoose")}
          </button>
          {error && <p role="alert">{t(language, "nativeSessionPinsError")}</p>}
          {ids !== null && matches.length === 0 && (
            <p role="status">{t(language, "nativeSessionPinsEmpty")}</p>
          )}
          {matches.length > 0 && (
            <ul className="native-session-pins">
              {matches.slice(0, MAX_VISIBLE).map((session) => (
                <li key={session.filePath}>
                  <button
                    aria-label={t(language, "nativeSessionPinLocate").replace(
                      "{title}",
                      () => session.title,
                    )}
                    className="button secondary"
                    disabled={busy}
                    onClick={() => onLocate(session)}
                    type="button"
                  >
                    <Icon name="history" size={14} />
                    <span>{session.title}</span>
                    <small>{formatRelative(session.updatedAt, language)}</small>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {matches.length > MAX_VISIBLE && (
            <p className="field-help">
              {t(language, "nativeSessionPinsPartial").replace("{count}", String(MAX_VISIBLE))}
            </p>
          )}
        </div>
      </section>
    </div>
  )
}
