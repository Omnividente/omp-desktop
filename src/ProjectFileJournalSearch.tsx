import { useId, useLayoutEffect, useMemo, useRef, useState } from "react"
import { RecordedEditsPreview } from "./RecordedEditsPreview"
import { t, type Lang } from "./i18n"
import {
  projectFileJournalQuery,
  type ProjectFileJournalResult,
  searchProjectFileJournals,
  selectProjectFileJournals,
} from "./projectFileJournalSearchModel"
import type { SessionSummary } from "./types"
import { localeTag } from "./uiUtils"

type State =
  | { kind: "idle" | "running" | "invalid" | "busy" }
  | { kind: "done"; result: ProjectFileJournalResult }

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
  const selected = useMemo(
    () => selectProjectFileJournals(sessions, projectKey, workspacePath, platform),
    [sessions, projectKey, workspacePath, platform],
  )
  const scope = JSON.stringify([
    platform,
    projectKey,
    workspacePath,
    selected.limited,
    selected.candidates.map(({ filePath, id, cwd, createdAt, title, updatedAt }) => [
      filePath,
      id,
      cwd,
      createdAt,
      title,
      updatedAt,
    ]),
  ])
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

  if (!selected.candidates.length) return null
  const search = async () => {
    if (!open || composing.current || inFlight.current) return
    const file = projectFileJournalQuery(query, platform)
    if (file === null) {
      setState({ kind: "invalid" })
      inputRef.current?.focus()
      return
    }
    const current = ++generation.current
    inFlight.current = true
    setState({ kind: "running" })
    const result = await searchProjectFileJournals(
      selected,
      file,
      platform,
      () => generation.current === current,
    )
    if (generation.current !== current) return
    inFlight.current = false
    if (result === null) return
    setState(result === "busy" ? { kind: "busy" } : { kind: "done", result })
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
        {result && (
          <>
            <p role="status">
              {t(lang, "projectFileJournalSummary")
                .replace("{checked}", String(result.checked))
                .replace("{unavailable}", String(result.unavailable))
                .replace("{partial}", String(result.partial))}
            </p>
            {result.limited && <p>{t(lang, "projectFileJournalMoreSessions")}</p>}
            {result.omittedMatches > 0 && <p>{t(lang, "projectFileJournalMoreMatches")}</p>}
            {result.matches.length === 0 ? (
              <p>{t(lang, "projectFileJournalNoMatches")}</p>
            ) : (
              <ul className="recorded-files-list">
                {result.matches.map((match) => {
                  const { file, relativePath, session } = match
                  return (
                    <li key={JSON.stringify([session.filePath, file.path])}>
                      <strong dir="auto">{session.title}</strong>
                      <code dir="auto">{relativePath}</code>
                      <span>
                        {t(lang, "recordedFilesRows").replace("{count}", String(file.changes))}
                        <time dateTime={new Date(file.lastChangeAt).toISOString()}>
                          {date.format(file.lastChangeAt)}
                        </time>
                      </span>
                      <button
                        aria-expanded={disclosed === match}
                        aria-label={`${t(lang, "recordedEditsButton")}: ${session.title} · ${relativePath}`}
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
