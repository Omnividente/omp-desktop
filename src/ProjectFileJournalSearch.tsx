import { useId, useLayoutEffect, useMemo, useRef, useState } from "react"
import { RecordedEditsPreview } from "./RecordedEditsPreview"
import { t, type Lang } from "./i18n"
import {
  projectFileJournalBatch,
  projectFileJournalQuery,
  type ProjectFileJournalResult,
  searchProjectFileJournals,
  selectProjectFileJournals,
} from "./projectFileJournalSearchModel"
import type { SessionSummary } from "./types"
import { localeTag } from "./uiUtils"

type State =
  | { kind: "idle" | "invalid" }
  | { kind: "running" | "busy"; offset: number }
  | { kind: "done"; offset: number; result: ProjectFileJournalResult }

export function ProjectFileJournalSearch({
  lang,
  platform,
  projectKey,
  workspacePath,
  sessions,
}: {
  lang: Lang
  platform: string
  projectKey: string
  workspacePath: string
  sessions: readonly SessionSummary[]
}) {
  const helpId = useId()
  const bodyId = useId()
  const sectionId = useId()
  const composing = useRef(false)
  const [open, setOpen] = useState(false)
  // A new search returns new match objects, even for the same path. Do not revive an old preview.
  const [disclosed, setDisclosed] = useState<ProjectFileJournalResult["matches"][number] | null>(
    null,
  )
  const inputRef = useRef<HTMLInputElement>(null)
  const generation = useRef(0)
  const inFlight = useRef(false)
  const [query, setQuery] = useState("")
  const candidates = useMemo(
    () => selectProjectFileJournals(sessions, projectKey, workspacePath, platform),
    [sessions, projectKey, workspacePath, platform],
  )
  // Pagination belongs to the exact discovered candidate order. A refresh
  // anywhere in that order invalidates the cursor and the displayed results.
  const scope = useMemo(
    () =>
      JSON.stringify([
        platform,
        projectKey,
        workspacePath,
        candidates.map(({ filePath, id, cwd, createdAt, title, updatedAt }) => [
          filePath,
          id,
          cwd,
          createdAt,
          title,
          updatedAt,
        ]),
      ]),
    [platform, projectKey, workspacePath, candidates],
  )
  const [searchState, setSearchState] = useState<{ scope: string; value: State }>({
    scope,
    value: { kind: "idle" },
  })
  // Drop older results permanently, even if a refresh brings back the same identifiers.
  if (searchState.scope !== scope) setSearchState({ scope, value: { kind: "idle" } })
  useLayoutEffect(
    () => () => {
      generation.current++
      inFlight.current = false
    },
    [scope],
  )
  const state: State = searchState?.scope === scope ? searchState.value : { kind: "idle" }
  const setState = (value: State) => setSearchState({ scope, value })
  useLayoutEffect(() => {
    // Keep the request guard until its result has committed to the UI.
    if (searchState.value.kind !== "running") inFlight.current = false
  }, [searchState])

  if (!candidates.length) return null
  const nextOffset =
    state.kind === "done"
      ? state.offset + state.result.checked
      : state.kind === "busy"
        ? state.offset
        : 0
  const canSearchOlder = nextOffset > 0 && nextOffset < candidates.length
  const search = async (older = false) => {
    if (!open || composing.current || inFlight.current) return
    const file = projectFileJournalQuery(query, platform)
    if (file === null) {
      setState({ kind: "invalid" })
      inputRef.current?.focus()
      return
    }
    if (older && !canSearchOlder) return
    const offset = older ? nextOffset : 0
    const batch = projectFileJournalBatch(candidates, offset)
    if (older) inputRef.current?.focus()
    const current = ++generation.current
    inFlight.current = true
    setDisclosed(null)
    setState({ kind: "running", offset })
    const result = await searchProjectFileJournals(
      batch,
      file,
      platform,
      () => generation.current === current,
    )
    if (generation.current !== current) return
    if (result === null) {
      setState({ kind: "idle" })
      return
    }
    setState(result === "busy" ? { kind: "busy", offset } : { kind: "done", offset, result })
  }

  const result = state.kind === "done" ? state.result : null
  const date = new Intl.DateTimeFormat(localeTag(lang), { dateStyle: "medium", timeStyle: "short" })
  return (
    <section aria-labelledby={sectionId} className="recent-card project-file-journal">
      <h2 className="project-file-journal-heading" id={sectionId}>
        <button
          aria-controls={bodyId}
          aria-expanded={open}
          className="button secondary"
          onClick={() => {
            if (open) {
              generation.current++
              inFlight.current = false
              composing.current = false
              setState({ kind: "idle" })
            }
            setOpen(!open)
          }}
          type="button"
        >
          {t(lang, "projectFileJournalTitle")}
        </button>
      </h2>
      <div hidden={!open} id={bodyId}>
        <p id={helpId}>{t(lang, "projectFileJournalHelp")}</p>
        <form
          onKeyDown={(event) => {
            if (event.key === "Enter" && event.repeat) event.preventDefault()
          }}
          onSubmit={(event) => {
            event.preventDefault()
            void search()
          }}
        >
          <div className="search-box">
            <input
              aria-describedby={helpId}
              aria-invalid={state.kind === "invalid" || undefined}
              aria-label={t(lang, "projectFileJournalInput")}
              maxLength={240}
              onChange={(event) => {
                if (state.kind === "running") return
                setQuery(event.target.value)
                setState({ kind: "idle" })
              }}
              onCompositionStart={() => {
                composing.current = true
              }}
              onCompositionEnd={() => {
                composing.current = false
              }}
              placeholder={t(lang, "projectFileJournalInput")}
              readOnly={state.kind === "running"}
              ref={inputRef}
              value={query}
            />
          </div>
          <button
            aria-disabled={state.kind === "running"}
            className="button secondary"
            type="submit"
          >
            {t(lang, "projectFileJournalSearch")}
          </button>
        </form>
        {state.kind === "invalid" && <p role="status">{t(lang, "projectFileJournalInvalid")}</p>}
        {state.kind === "running" && <p role="status">{t(lang, "projectFileJournalLoading")}</p>}
        {state.kind === "busy" && <p role="status">{t(lang, "projectFileJournalBusy")}</p>}
        {state.kind === "done" && (
          <p role="status">
            {t(lang, "projectFileJournalRange")
              .replace("{first}", String(state.offset + 1))
              .replace("{last}", String(state.offset + state.result.checked))
              .replace("{total}", String(candidates.length))}{" "}
            {t(lang, "projectFileJournalSummary")
              .replace("{checked}", String(state.result.checked))
              .replace("{unavailable}", String(state.result.unavailable))
              .replace("{partial}", String(state.result.partial))}
          </p>
        )}
        {canSearchOlder && (
          <>
            <p>
              {t(lang, "projectFileJournalMoreSessions").replace(
                "{count}",
                String(candidates.length - nextOffset),
              )}
            </p>
            <button
              className="button secondary"
              onClick={() => void search(true)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && event.repeat) event.preventDefault()
              }}
              type="button"
            >
              {t(lang, "projectFileJournalSearchOlder")}
            </button>
          </>
        )}
        {result && (
          <>
            {result.omittedMatches > 0 && <p>{t(lang, "projectFileJournalMoreMatches")}</p>}
            {result.matches.length === 0 ? (
              <p>{t(lang, "projectFileJournalNoMatches")}</p>
            ) : (
              <ul className="recorded-files-list">
                {result.matches.map((match) => {
                  const { file, relativePath, session } = match
                  const ambiguous = result.matches.some(
                    (other) =>
                      other.session.filePath !== session.filePath &&
                      other.session.title === session.title &&
                      other.relativePath === relativePath,
                  )
                  return (
                    <li key={JSON.stringify([session.filePath, file.path])}>
                      <strong dir="auto">{session.title}</strong>
                      {ambiguous && <code dir="auto">{session.filePath}</code>}
                      <code dir="auto">{relativePath}</code>
                      <span>
                        {t(lang, "recordedFilesRows").replace("{count}", String(file.changes))}
                        <time dateTime={new Date(file.lastChangeAt).toISOString()}>
                          {date.format(file.lastChangeAt)}
                        </time>
                      </span>
                      <button
                        aria-expanded={disclosed === match}
                        aria-label={`${t(lang, "recordedEditsButton")}: ${session.title} · ${relativePath}${ambiguous ? ` · ${session.filePath}` : ""}`}
                        className="button secondary recorded-edits-button"
                        onClick={() => setDisclosed(disclosed === match ? null : match)}
                        onKeyDown={(event) => {
                          // Holding Enter must not repeatedly reopen and read the journal.
                          if (event.key === "Enter" && event.repeat) event.preventDefault()
                        }}
                        type="button"
                      >
                        {t(lang, "recordedEditsButton")}
                      </button>
                      {disclosed === match && (
                        <RecordedEditsPreview
                          date={date}
                          lang={lang}
                          session={session}
                          path={file.path}
                          revision={match.revision}
                          unavailableText={t(lang, "projectFileJournalEditsUnavailable")}
                        />
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
          </>
        )}
      </div>
    </section>
  )
}
