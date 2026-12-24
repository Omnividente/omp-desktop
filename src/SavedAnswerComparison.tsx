import { useLayoutEffect, useId, useMemo, useRef, useState } from "react"
import { readSavedAnswerPreview } from "./api"
import { Icon } from "./Icon"
import { t, type Lang } from "./i18n"
import type { SavedAnswerPreview, SessionSummary, WorkspaceSummary } from "./types"
import { useModalFocus } from "./useModalFocus"
import { localeTag } from "./uiUtils"
import "./SavedAnswerComparison.css"

const MAX_CANDIDATES = 50

interface ComparisonProps {
  lang: Lang
  platform: string
  sessions: SessionSummary[]
  workspace: WorkspaceSummary
  onClose: () => void
}

type SideResult = { state: "unavailable" } | ({ state: "loaded" } & SavedAnswerPreview)

type Pick = { path: string; id: string; createdAt: string }
type Comparison = { first: Pick; second: Pick; a: SideResult; b: SideResult }

function findPick(sessions: Map<string, SessionSummary>, pick: Pick | null) {
  if (!pick) return undefined
  const current = sessions.get(pick.path)
  return current?.id === pick.id && current.createdAt === pick.createdAt ? current : undefined
}

async function loadSavedAnswer(session: SessionSummary): Promise<SideResult> {
  try {
    const preview = await readSavedAnswerPreview(
      session.filePath,
      session.id,
      session.projectKey,
      session.createdAt,
    )
    return { state: "loaded", ...preview }
  } catch {
    return { state: "unavailable" }
  }
}

function answerDate(timestamp: string, lang: Lang): string {
  const date = new Date(timestamp)
  return Number.isFinite(date.getTime()) ? date.toLocaleString(localeTag(lang)) : ""
}

function RecordedTokens({
  lang,
  tokens,
}: {
  lang: Lang
  tokens: SavedAnswerPreview["recordedTokens"]
}) {
  const labelId = useId()
  if (!tokens) {
    return <p className="answer-comparison-usage">{t(lang, "answerCompareTokensUnknown")}</p>
  }
  const format = new Intl.NumberFormat(localeTag(lang))
  const rows = [
    ["answerCompareTokensInput", tokens.input + tokens.cacheRead + tokens.cacheWrite],
    ["answerCompareTokensRead", tokens.cacheRead],
    ["answerCompareTokensWrite", tokens.cacheWrite],
    ["answerCompareTokensOutput", tokens.output],
  ] as const
  return (
    <div className="answer-comparison-usage">
      <p id={labelId}>{t(lang, "answerCompareTokensLabel")}</p>
      <dl aria-labelledby={labelId} className="answer-comparison-tokens">
        {rows.map(([label, count]) => (
          <div key={label}>
            <dt>{t(lang, label)}</dt>
            <dd>{format.format(count)}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

function RecordedTiming({
  lang,
  timing,
}: {
  lang: Lang
  timing: SavedAnswerPreview["recordedTiming"]
}) {
  const labelId = useId()
  const validMs = (ms: unknown): ms is number =>
    typeof ms === "number" && Number.isFinite(ms) && ms > 0 && ms <= 0xffffffff
  const duration = timing?.requestMs
  const first = timing?.firstTokenMs
  const number = new Intl.NumberFormat(localeTag(lang), { maximumFractionDigits: 1 })
  const format = (ms: number) => {
    if (ms < 0.1) return `< ${number.format(0.1)} ${t(lang, "transcriptTimingMs")}`
    return ms < 1000
      ? `${number.format(ms)} ${t(lang, "transcriptTimingMs")}`
      : `${number.format(ms / 1000)} ${t(lang, "transcriptTimingSeconds")}`
  }
  const missing = t(lang, "transcriptTimingMissing")
  return (
    <div className="answer-comparison-usage">
      <p id={labelId}>{t(lang, "answerCompareTimingLabel")}</p>
      <dl aria-labelledby={labelId} className="answer-comparison-timings">
        <div>
          <dt>{t(lang, "transcriptTimingFirstToken")}</dt>
          <dd>
            {validMs(duration) && validMs(first) && first <= duration ? format(first) : missing}
          </dd>
        </div>
        <div>
          <dt>{t(lang, "transcriptTimingTotal")}</dt>
          <dd>{validMs(duration) ? format(duration) : missing}</dd>
        </div>
      </dl>
    </div>
  )
}

function AnswerSide({
  lang,
  label,
  sessions,
  value,
  session,
  excluded,
  busy,
  result,
  onChange,
}: {
  lang: Lang
  label: string
  sessions: SessionSummary[]
  value: string
  session: SessionSummary | undefined
  excluded: string
  busy: boolean
  result: SideResult | null
  onChange: (path: string) => void
}) {
  const labelId = useId()
  // Keep a selected option visible while filtering the list, not after removal from the catalog.
  const options =
    session && !sessions.some((item) => item.filePath === session.filePath)
      ? [session, ...sessions]
      : sessions
  const date =
    result?.state === "loaded" && result.timestamp ? answerDate(result.timestamp, lang) : ""
  return (
    <section aria-labelledby={labelId} className="answer-comparison-side">
      <h3 id={labelId}>{label}</h3>
      <select
        aria-labelledby={labelId}
        value={session?.filePath ?? ""}
        disabled={busy}
        onChange={(event) => onChange(event.currentTarget.value)}
      >
        <option value="">{t(lang, "answerCompareChoose")}</option>
        {options.map((item) => (
          <option key={item.filePath} disabled={item.filePath === excluded} value={item.filePath}>
            {item.title} · {item.filePath.split(/[\\/]/).at(-1)}
          </option>
        ))}
      </select>
      {session && (
        <bdi className="answer-comparison-path" title={session.filePath}>
          {session.filePath}
        </bdi>
      )}
      {!session && value && <p role="status">{t(lang, "answerCompareUnavailable")}</p>}
      {result?.state === "unavailable" && (
        <p role="status">{t(lang, "answerCompareUnavailable")}</p>
      )}
      {result?.state === "loaded" && (
        <>
          {date && <small>{date}</small>}
          {result.partial && <p role="status">{t(lang, "answerComparePartial")}</p>}
          {result.cropped && <p role="status">{t(lang, "answerCompareCropped")}</p>}
          {result.body ? (
            <>
              <p className="answer-comparison-model">
                {t(lang, "answerCompareAuthorModel")}{" "}
                {result.authorModel ? (
                  <>
                    <bdi>
                      {result.authorModel.provider ? `${result.authorModel.provider} / ` : ""}
                      {result.authorModel.id}
                    </bdi>
                    {!result.authorModel.provider && (
                      <> ({t(lang, "answerCompareProviderNotRecorded")})</>
                    )}
                  </>
                ) : (
                  t(lang, "answerCompareModelNotRecorded")
                )}
              </p>
              <RecordedTokens lang={lang} tokens={result.recordedTokens} />
              <RecordedTiming lang={lang} timing={result.recordedTiming} />
              <pre aria-label={label} className="answer-comparison-text" tabIndex={0}>
                {result.body}
              </pre>
            </>
          ) : (
            <p role="status">{t(lang, "answerCompareEmpty")}</p>
          )}
        </>
      )}
    </section>
  )
}

export function SavedAnswerComparison({
  lang,
  platform,
  sessions,
  workspace,
  onClose,
}: ComparisonProps) {
  const panel = useRef<HTMLElement>(null)
  const titleId = useId()
  const keyDown = useModalFocus(panel, onClose)
  const [query, setQuery] = useState("")
  const [first, setFirst] = useState<Pick | null>(null)
  const [second, setSecond] = useState<Pick | null>(null)
  const [busy, setBusy] = useState(false)
  const [results, setResults] = useState<Comparison | null>(null)
  const inFlight = useRef(false)
  const mounted = useRef(false)
  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const byPath = useMemo(
    () =>
      new Map(
        sessions
          .filter((item) => item.projectKey === workspace.key && item.hasMessages)
          .map((item) => [item.filePath, item]),
      ),
    [sessions, workspace.key],
  )
  const normalized = query.trim().normalize("NFC").toLowerCase()
  const matching = useMemo(
    () =>
      [...byPath.values()]
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .filter((item) =>
          [item.title, item.filePath, item.model ?? ""].some((field) =>
            field.normalize("NFC").toLowerCase().includes(normalized),
          ),
        )
        .slice(0, MAX_CANDIDATES + 1),
    [byPath, normalized],
  )
  const options = matching.slice(0, MAX_CANDIDATES)
  const one = findPick(byPath, first)
  const two = findPick(byPath, second)
  const visibleResults =
    one && two && results?.first === first && results?.second === second ? results : null
  const compare = async () => {
    if (inFlight.current || !first || !second || !one || !two || first.path === second.path) return
    inFlight.current = true
    setBusy(true)
    setResults(null)
    const [a, b] = await Promise.all([loadSavedAnswer(one), loadSavedAnswer(two)])
    inFlight.current = false
    if (mounted.current) {
      setResults({ first, second, a, b })
      setBusy(false)
    }
  }
  const change = (side: "first" | "second", path: string) => {
    if (inFlight.current || (path && path === (side === "first" ? second?.path : first?.path)))
      return
    const item = byPath.get(path)
    const pick = item ? { path, id: item.id, createdAt: item.createdAt } : null
    if (side === "first") setFirst(pick)
    else setSecond(pick)
    setResults(null)
  }
  return (
    <div
      className={`settings-backdrop answer-comparison-backdrop${platform === "linux" ? " is-linux" : ""}`}
      role="presentation"
      onMouseDown={onClose}
    >
      <section
        aria-labelledby={titleId}
        aria-modal="true"
        className="settings-panel answer-comparison-panel"
        onKeyDown={keyDown}
        onMouseDown={(event) => event.stopPropagation()}
        ref={panel}
        role="dialog"
        tabIndex={-1}
      >
        <header className="settings-header">
          <div>
            <h2 id={titleId}>{t(lang, "answerCompareTitle")}</h2>
            <bdi className="answer-comparison-path">{workspace.name}</bdi>
          </div>
          <button
            aria-label={t(lang, "close")}
            className="icon-button"
            onClick={onClose}
            type="button"
          >
            <Icon name="close" />
          </button>
        </header>
        <p className="field-help">{t(lang, "answerCompareHelp")}</p>
        {visibleResults &&
          ((visibleResults.a.state === "loaded" && Boolean(visibleResults.a.body)) ||
            (visibleResults.b.state === "loaded" && Boolean(visibleResults.b.body))) && (
            <p className="field-help">{t(lang, "transcriptTimingScope")}</p>
          )}
        <label className="answer-comparison-filter">
          <span>{t(lang, "answerCompareSearch")}</span>
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
        </label>
        {matching.length > MAX_CANDIDATES && <p role="status">{t(lang, "answerCompareLimit")}</p>}
        {matching.length === 0 && <p role="status">{t(lang, "answerCompareNoMatches")}</p>}
        <div className="answer-comparison-grid">
          <AnswerSide
            lang={lang}
            label={t(lang, "answerCompareFirst")}
            sessions={options}
            value={first?.path ?? ""}
            session={one}
            excluded={second?.path ?? ""}
            busy={busy}
            result={one ? (visibleResults?.a ?? null) : null}
            onChange={(next) => change("first", next)}
          />
          <AnswerSide
            lang={lang}
            label={t(lang, "answerCompareSecond")}
            sessions={options}
            value={second?.path ?? ""}
            session={two}
            excluded={first?.path ?? ""}
            busy={busy}
            result={two ? (visibleResults?.b ?? null) : null}
            onChange={(next) => change("second", next)}
          />
        </div>
        {busy && <p role="status">{t(lang, "answerCompareLoading")}</p>}
        <footer className="settings-actions">
          <button
            className="button secondary"
            disabled={busy || !one || !two}
            onClick={() => void compare()}
            type="button"
          >
            {t(lang, "answerCompareRead")}
          </button>
        </footer>
      </section>
    </div>
  )
}
