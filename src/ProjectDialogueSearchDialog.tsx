import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react"
import type { KeyboardEvent } from "react"
import { errorMessage, searchProjectDialogue } from "./api"
import { Icon } from "./Icon"
import { t, type Lang } from "./i18n"
import type {
  ProjectDialogueAnchor,
  ProjectDialogueSearch,
  SessionSummary,
  WorkspaceSummary,
} from "./types"
import { useModalFocus } from "./useModalFocus"

const SESSION_LIMIT = 20

interface Props {
  language: Lang
  workspace: WorkspaceSummary
  workspaces: readonly WorkspaceSummary[]
  sessions: SessionSummary[]
  onClose: () => void
  onRead: (
    workspace: WorkspaceSummary,
    session: SessionSummary,
    query: string,
    anchor: ProjectDialogueAnchor,
  ) => void
}

export function ProjectDialogueSearchDialog({
  language,
  workspace: currentWorkspace,
  workspaces,
  sessions,
  onClose,
  onRead,
}: Props) {
  const titleId = useId()
  const scopeId = useId()
  const keyboardHelpId = useId()
  const panel = useRef<HTMLElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const request = useRef(0)
  const pending = useRef(false)
  const [query, setQuery] = useState("")
  const [scope, setScope] = useState<WorkspaceSummary | null>(null)
  const workspace =
    workspaces.find((item) => item.key === scope?.key && item.path === scope.path) ??
    currentWorkspace
  const [busy, setBusy] = useState(false)
  const [completed, setCompleted] = useState<{
    workspace: WorkspaceSummary
    result: ProjectDialogueSearch
    sessions: Map<string, SessionSummary>
  } | null>(null)
  const [failure, setFailure] = useState<{
    workspace: WorkspaceSummary
    message: string
  } | null>(null)
  const candidates = useMemo(
    () =>
      sessions
        .filter((session) => session.projectKey === workspace.key && session.hasMessages)
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, SESSION_LIMIT),
    [sessions, workspace.key],
  )
  const modalKey = useModalFocus(panel, onClose)
  useLayoutEffect(() => input.current?.focus({ preventScroll: true }), [])
  useEffect(
    () => () => {
      ++request.current
    },
    [],
  )

  const sameWorkspace = (item: WorkspaceSummary) =>
    item.key === workspace.key && item.path === workspace.path
  useLayoutEffect(() => {
    if (scope && !workspaces.some((item) => item.key === scope.key && item.path === scope.path)) {
      setScope(null)
      setCompleted(null)
      setFailure(null)
    }
  }, [scope, workspaces])
  const result = completed && sameWorkspace(completed.workspace) ? completed.result : null
  const error = failure && sameWorkspace(failure.workspace) ? failure.message : null
  const hits = (result?.hits ?? []).flatMap((hit) => {
    const expected = completed?.sessions.get(hit.path)
    const session =
      expected &&
      candidates.find(
        (item) =>
          item.filePath === hit.path &&
          item.id === expected.id &&
          item.cwd === expected.cwd &&
          item.createdAt === expected.createdAt,
      )
    return session ? [{ ...hit, session }] : []
  })
  const normalized = query.trim()
  const queryLength = Array.from(normalized).length
  const ready = !busy && queryLength >= 2 && queryLength <= 100 && candidates.length > 0
  const submit = async () => {
    if (!ready || pending.current) return
    pending.current = true
    const operation = ++request.current
    setBusy(true)
    setFailure(null)
    setCompleted(null)
    try {
      const next = await searchProjectDialogue(
        workspace.path,
        candidates.map((item) => ({ path: item.filePath, sessionId: item.id })),
        normalized,
      )
      if (request.current === operation) {
        setCompleted({
          workspace,
          result: next,
          sessions: new Map(candidates.map((item) => [item.filePath, item])),
        })
      }
    } catch (cause) {
      if (request.current === operation) {
        setFailure({ workspace, message: errorMessage(cause, language) })
      }
    } finally {
      pending.current = false
      if (request.current === operation) setBusy(false)
    }
  }

  function moveResultFocus(event: KeyboardEvent<HTMLElement>) {
    if (
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.keyCode === 229 ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      (event.key !== "ArrowDown" && event.key !== "ArrowUp")
    )
      return
    const buttons = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>(".project-dialogue-hit"),
    )
    if (!buttons.length) return
    const from = event.target instanceof HTMLButtonElement ? buttons.indexOf(event.target) : -1
    const field = input.current
    if (from < 0 && (event.target !== field || event.key !== "ArrowDown")) return
    const next =
      event.key === "ArrowDown"
        ? buttons[Math.min(from + 1, buttons.length - 1)]
        : from === 0
          ? field
          : buttons[from - 1]
    if (next) {
      event.preventDefault()
      next.focus()
    }
  }

  return (
    <div
      className="settings-backdrop project-dialogue-backdrop"
      onMouseDown={onClose}
      role="presentation"
    >
      <section
        aria-labelledby={titleId}
        aria-modal="true"
        className="settings-panel project-dialogue"
        onKeyDown={(event) => {
          moveResultFocus(event)
          modalKey(event)
          event.stopPropagation()
        }}
        onMouseDown={(event) => event.stopPropagation()}
        ref={panel}
        role="dialog"
        tabIndex={-1}
      >
        <header className="settings-header">
          <h2 id={titleId}>{t(language, "projectDialogueTitle")}</h2>
          <button
            aria-label={t(language, "close")}
            className="icon-button"
            onClick={onClose}
            type="button"
          >
            <Icon name="close" />
          </button>
        </header>
        {workspaces.length > 1 ? (
          <label className="project-dialogue-workspace">
            <span>{t(language, "projectDialogueWorkspace")}</span>
            <select
              disabled={busy}
              onChange={(event) => {
                const next = workspaces.find((item) => item.key === event.target.value)
                if (!next) return
                setScope(next)
                setCompleted(null)
                setFailure(null)
              }}
              value={workspace.key}
            >
              {workspaces.map((item) => (
                <option key={item.key} value={item.key}>
                  {item.name} ({item.path})
                </option>
              ))}
            </select>
          </label>
        ) : (
          <strong className="project-dialogue-workspace">{workspace.name}</strong>
        )}
        <p className="field-help" id={scopeId}>
          {t(language, "projectDialogueScope").replace("{count}", String(SESSION_LIMIT))}
        </p>
        <form
          className="project-dialogue-form"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <input
            aria-describedby={hits.length ? `${scopeId} ${keyboardHelpId}` : scopeId}
            aria-label={t(language, "projectDialogueQuery")}
            onChange={(event) => {
              setQuery(event.target.value)
              setCompleted(null)
              setFailure(null)
            }}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                (event.nativeEvent.isComposing || event.keyCode === 229)
              ) {
                event.preventDefault()
              }
            }}
            placeholder={t(language, "projectDialogueQuery")}
            readOnly={busy}
            ref={input}
            type="search"
            value={query}
          />
          <button className="button primary" disabled={!ready} type="submit">
            {t(language, "projectDialogueSubmit")}
          </button>
        </form>
        {hits.length > 0 && (
          <p className="field-help" id={keyboardHelpId}>
            {t(language, "projectDialogueKeyboardResults")}
          </p>
        )}
        <div className="project-dialogue-results">
          {busy && <p role="status">{t(language, "projectDialogueBusy")}</p>}
          {error && (
            <p className="transcript-truncated" role="alert">
              {error}
            </p>
          )}
          {!busy && candidates.length === 0 && (
            <p role="status">{t(language, "projectDialogueNoSessions")}</p>
          )}
          {result && (
            <>
              <p className="field-help" role="status">
                {t(language, "projectDialogueCoverage")
                  .replace("{scanned}", String(result.scannedSessions))
                  .replace("{partial}", String(result.partialSessions))
                  .replace("{skipped}", String(result.skippedSessions))}
              </p>
              {result.hits.length === 0 && <p>{t(language, "projectDialogueNoResults")}</p>}
              {hits.length < result.hits.length && (
                <p role="status">{t(language, "projectDialogueChanged")}</p>
              )}
              {hits.map(({ path, role, excerpt, session, anchor }) => (
                <button
                  className="project-dialogue-hit"
                  key={path}
                  onClick={() => onRead(workspace, session, normalized, anchor)}
                  type="button"
                >
                  <Icon name="history" size={16} />
                  <span>
                    <strong>{session.title}</strong>
                    <small>
                      {t(
                        language,
                        role === "assistant" ? "projectDialogueAssistant" : "projectDialogueUser",
                      )}
                      : {excerpt}
                    </small>
                  </span>
                </button>
              ))}
            </>
          )}
        </div>
      </section>
    </div>
  )
}
