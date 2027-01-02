import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react"
import type { KeyboardEvent } from "react"
import { errorMessage, searchProjectDialogue } from "./api"
import { Icon } from "./Icon"
import { t, type Lang } from "./i18n"
import { sessionDateCutoff } from "./sessionDateFilter"
import type {
  ProjectDialogueAnchor,
  ProjectDialogueSearch,
  SessionSummary,
  WorkspaceSummary,
} from "./types"
import { useModalFocus } from "./useModalFocus"

const SESSION_LIMIT = 20
const ALL_VISIBLE = "__all-visible-projects__"

type SearchGroup = { workspace: WorkspaceSummary; sessions: SessionSummary[] }

function sameWorkspace(a: WorkspaceSummary, b: WorkspaceSummary) {
  return a.key === b.key && a.path === b.path
}

function sessionIdentity(session: SessionSummary) {
  return JSON.stringify([
    session.projectKey,
    session.filePath,
    session.id,
    session.cwd,
    session.createdAt,
  ])
}

function readDateCutoff(field: HTMLInputElement) {
  return field.validity.badInput ? null : sessionDateCutoff(field.value)
}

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
  const dateHelpId = useId()
  const keyboardHelpId = useId()
  const panel = useRef<HTMLElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const dateInput = useRef<HTMLInputElement>(null)
  const request = useRef(0)
  const pending = useRef(false)
  const [query, setQuery] = useState("")
  const [cutoff, setCutoff] = useState<number | null>()
  const [scope, setScope] = useState<WorkspaceSummary | typeof ALL_VISIBLE | null>(null)
  const allVisible = scope === ALL_VISIBLE
  const workspace =
    (scope && scope !== ALL_VISIBLE
      ? workspaces.find((item) => sameWorkspace(item, scope))
      : null) ?? currentWorkspace
  const [busy, setBusy] = useState(false)
  const [completed, setCompleted] = useState<{
    workspace: WorkspaceSummary
    allVisible: boolean
    attempted: ReadonlySet<string>
    error: string | null
    groups: Array<SearchGroup & { result: ProjectDialogueSearch | null }>
  } | null>(null)
  const visibleProjects = useMemo(
    () => new Map(workspaces.map((item) => [item.key, item])),
    [workspaces],
  )
  const candidates = useMemo(
    () =>
      sessions
        .filter(
          (session) =>
            session.hasMessages &&
            (cutoff === undefined ||
              (cutoff !== null && session.updatedAt > 0 && session.updatedAt < cutoff)) &&
            (allVisible
              ? visibleProjects.has(session.projectKey)
              : session.projectKey === workspace.key),
        )
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [allVisible, cutoff, sessions, visibleProjects, workspace.key],
  )
  const modalKey = useModalFocus(panel, onClose)
  useLayoutEffect(() => input.current?.focus({ preventScroll: true }), [])
  useEffect(
    () => () => {
      ++request.current
    },
    [],
  )

  useLayoutEffect(() => {
    if (scope && scope !== ALL_VISIBLE && !workspaces.some((item) => sameWorkspace(item, scope))) {
      setScope(null)
      setCompleted(null)
    }
  }, [scope, workspaces])
  const isCurrentScope = (value: { allVisible: boolean; workspace: WorkspaceSummary }) =>
    value.allVisible === allVisible && (allVisible || sameWorkspace(value.workspace, workspace))
  const batch = completed && isCurrentScope(completed) ? completed : null
  const error = batch?.error
  const result = error ? null : batch
  const more = useMemo(() => {
    const next: SessionSummary[] = []
    if (batch)
      for (const session of candidates) {
        if (!batch.attempted.has(sessionIdentity(session))) next.push(session)
        if (next.length === SESSION_LIMIT) break
      }
    return next
  }, [batch, candidates])
  const hits = (result?.groups ?? [])
    .flatMap((group) => {
      const current = allVisible ? visibleProjects.get(group.workspace.key) : workspace
      if (!current || !sameWorkspace(current, group.workspace)) return []
      return (group.result?.hits ?? []).flatMap((hit) => {
        const expected = group.sessions.find((session) => session.filePath === hit.path)
        // The limit selects which sessions to scan at submission, not which
        // completed hits survive a refresh of the recent list.
        const session =
          expected &&
          sessions.find(
            (item) =>
              item.hasMessages &&
              item.projectKey === current.key &&
              item.filePath === hit.path &&
              item.id === expected.id &&
              item.cwd === expected.cwd &&
              item.createdAt === expected.createdAt,
          )
        return session ? [{ ...hit, session, workspace: current }] : []
      })
    })
    .sort((a, b) => (allVisible ? b.session.updatedAt - a.session.updatedAt : 0))
  const coverage = (result?.groups ?? []).reduce(
    (count, group) => ({
      scanned: count.scanned + (group.result?.scannedSessions ?? 0),
      partial: count.partial + (group.result?.partialSessions ?? 0),
      skipped: count.skipped + (group.result?.skippedSessions ?? group.sessions.length),
      hits: count.hits + (group.result?.hits.length ?? 0),
    }),
    { scanned: 0, partial: 0, skipped: 0, hits: 0 },
  )
  const normalized = query.trim()
  const queryLength = Array.from(normalized).length
  const ready = !busy && queryLength >= 2 && queryLength <= 100 && candidates.length > 0
  const changeCutoff = (next: ReturnType<typeof sessionDateCutoff>) => {
    setCutoff(next)
    setCompleted(null)
  }
  const submit = async (continueSearch = false) => {
    const field = dateInput.current
    if (!field || pending.current) return
    // A partially edited OS date can keep an empty DOM value without an input event.
    const liveCutoff = readDateCutoff(field)
    if (liveCutoff !== cutoff) {
      changeCutoff(liveCutoff)
      return
    }
    if (!ready || (continueSearch && (!batch || !more.length))) return
    const targets = continueSearch ? more : candidates.slice(0, SESSION_LIMIT)
    const attempted = new Set(continueSearch ? batch?.attempted : undefined)
    if (continueSearch) input.current?.focus({ preventScroll: true })
    pending.current = true
    const operation = ++request.current
    const groups = new Map<string, SearchGroup>()
    for (const session of targets) {
      const project = allVisible ? visibleProjects.get(session.projectKey) : workspace
      if (!project) continue
      attempted.add(sessionIdentity(session))
      const group = groups.get(project.key)
      if (group) group.sessions.push(session)
      else groups.set(project.key, { workspace: project, sessions: [session] })
    }
    const completedGroups: NonNullable<typeof completed>["groups"] = []
    let firstError: string | null = null
    setBusy(true)
    setCompleted(null)
    try {
      // Retain the existing per-project authorization and reader. The limit
      // applies before grouping, and requests never overlap.
      for (const group of groups.values()) {
        if (request.current !== operation) return
        try {
          const next = await searchProjectDialogue(
            group.workspace.path,
            group.sessions.map((item) => ({ path: item.filePath, sessionId: item.id })),
            normalized,
          )
          completedGroups.push({ ...group, result: next })
        } catch (cause) {
          firstError ??= errorMessage(cause, language)
          completedGroups.push({ ...group, result: null })
        }
      }
      if (request.current === operation) {
        setCompleted({
          workspace,
          allVisible,
          groups: completedGroups,
          attempted,
          error: completedGroups.every((group) => !group.result) ? firstError : null,
        })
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
        {workspaces.length > 1 || allVisible ? (
          <label className="project-dialogue-workspace">
            <span>{t(language, "projectDialogueWorkspace")}</span>
            <select
              disabled={busy}
              onChange={(event) => {
                const next =
                  event.target.value === ALL_VISIBLE
                    ? ALL_VISIBLE
                    : workspaces.find((item) => item.key === event.target.value)
                if (!next) return
                setScope(next)
                setCompleted(null)
              }}
              value={allVisible ? ALL_VISIBLE : workspace.key}
            >
              {workspaces.map((item) => (
                <option key={item.key} value={item.key}>
                  {item.name} ({item.path})
                </option>
              ))}
              {(workspaces.length > 1 || allVisible) && (
                <option value={ALL_VISIBLE}>{t(language, "projectDialogueAllVisible")}</option>
              )}
            </select>
          </label>
        ) : (
          <strong className="project-dialogue-workspace">{workspace.name}</strong>
        )}
        <p className="field-help" id={scopeId}>
          {t(language, allVisible ? "projectDialogueAllScope" : "projectDialogueScope").replace(
            "{count}",
            String(SESSION_LIMIT),
          )}
        </p>
        <div className="project-dialogue-date">
          <label>
            <span>{t(language, "projectDialogueUpdatedBy")}</span>
            <input
              aria-describedby={dateHelpId}
              aria-invalid={cutoff === null}
              disabled={busy}
              onInput={(event) => changeCutoff(readDateCutoff(event.currentTarget))}
              ref={dateInput}
              type="date"
            />
          </label>
          {cutoff !== undefined && (
            <button
              className="button secondary"
              disabled={busy}
              onClick={() => {
                const field = dateInput.current
                if (!field) return
                field.value = ""
                changeCutoff(undefined)
                field.focus()
              }}
              type="button"
            >
              {t(language, "projectDialogueClearDate")}
            </button>
          )}
        </div>
        <p className="field-help" id={dateHelpId} role={cutoff === null ? "alert" : undefined}>
          {t(language, cutoff === null ? "projectDialogueInvalidDate" : "projectDialogueDateHelp")}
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
            }}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                (event.repeat || event.nativeEvent.isComposing || event.keyCode === 229)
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
          {!busy && cutoff !== null && candidates.length === 0 && (
            <p role="status">
              {t(
                language,
                cutoff === undefined
                  ? "projectDialogueNoSessions"
                  : "projectDialogueNoSessionsByDate",
              )}
            </p>
          )}
          {batch && (more.length > 0 || batch.attempted.size > SESSION_LIMIT) && (
            <p className="field-help" role="status">
              {t(language, error ? "projectDialogueAttempted" : "projectDialogueBatch").replace(
                "{count}",
                String(batch.attempted.size),
              )}
            </p>
          )}
          {more.length > 0 && (
            <button type="button" className="button secondary" onClick={() => void submit(true)}>
              {t(language, "projectDialogueMore").replace("{count}", String(more.length))}
            </button>
          )}
          {result && (
            <>
              <p className="field-help" role="status">
                {t(language, "projectDialogueCoverage")
                  .replace("{scanned}", String(coverage.scanned))
                  .replace("{partial}", String(coverage.partial))
                  .replace("{skipped}", String(coverage.skipped))}
                {coverage.hits === 0 &&
                  coverage.scanned === 0 &&
                  ` ${t(language, "projectDialogueNoneSearched")}`}
              </p>
              {coverage.hits === 0 && coverage.scanned > 0 && (
                <p>{t(language, "projectDialogueNoResults")}</p>
              )}
              {hits.length < coverage.hits && (
                <p role="status">{t(language, "projectDialogueChanged")}</p>
              )}
              {hits.map(({ path, role, excerpt, session, anchor, workspace: matchWorkspace }) => (
                <button
                  className="project-dialogue-hit"
                  key={JSON.stringify([matchWorkspace.key, path])}
                  onClick={() => onRead(matchWorkspace, session, normalized, anchor)}
                  type="button"
                >
                  <Icon name="history" size={16} />
                  <span>
                    <strong>{session.title}</strong>
                    {allVisible && <small title={matchWorkspace.path}>{matchWorkspace.name}</small>}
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
