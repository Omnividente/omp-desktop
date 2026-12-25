import { useLayoutEffect, useId, useMemo, useRef, useState } from "react"
import { readSavedAnswerPreview, readSavedAnswerPreviews } from "./api"
import { Icon } from "./Icon"
import { t, type Lang } from "./i18n"
import type {
  SavedAnswerPreview,
  SavedAnswerPreviewBatch,
  SessionSummary,
  WorkspaceSummary,
} from "./types"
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

function AnswerDetails({
  lang,
  label,
  answer,
  showPartial = true,
}: {
  lang: Lang
  label: string
  answer: SavedAnswerPreview
  showPartial?: boolean
}) {
  const date = answer.timestamp ? answerDate(answer.timestamp, lang) : ""
  return (
    <>
      {date && <small>{date}</small>}
      {showPartial && answer.partial && <p role="status">{t(lang, "answerComparePartial")}</p>}
      {answer.cropped && <p role="status">{t(lang, "answerCompareCropped")}</p>}
      {answer.body ? (
        <>
          <p className="answer-comparison-model">
            {t(lang, "answerCompareAuthorModel")}{" "}
            {answer.authorModel ? (
              <>
                <bdi>
                  {answer.authorModel.provider ? `${answer.authorModel.provider} / ` : ""}
                  {answer.authorModel.id}
                </bdi>
                {!answer.authorModel.provider && (
                  <> ({t(lang, "answerCompareProviderNotRecorded")})</>
                )}
              </>
            ) : (
              t(lang, "answerCompareModelNotRecorded")
            )}
          </p>
          <RecordedTokens lang={lang} tokens={answer.recordedTokens} />
          <RecordedTiming lang={lang} timing={answer.recordedTiming} />
          <pre aria-label={label} className="answer-comparison-text" tabIndex={0}>
            {answer.body}
          </pre>
        </>
      ) : (
        <p role="status">{t(lang, "answerCompareEmpty")}</p>
      )}
    </>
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
      {result?.state === "loaded" && <AnswerDetails lang={lang} label={label} answer={result} />}
    </section>
  )
}

type SingleSessionPick = Pick & { cwd: string; projectKey: string }
type SingleSnapshot = {
  pick: SingleSessionPick
  updatedAt: number
  fileSizeBytes: SessionSummary["fileSizeBytes"]
  serial: number
  batch: SavedAnswerPreviewBatch
}

function findSingleSession(sessions: Map<string, SessionSummary>, pick: SingleSessionPick | null) {
  const session = findPick(sessions, pick)
  return session?.cwd === pick?.cwd && session?.projectKey === pick?.projectKey
    ? session
    : undefined
}

function validBatch(batch: SavedAnswerPreviewBatch): boolean {
  if (
    !batch ||
    typeof batch.partial !== "boolean" ||
    typeof batch.olderOmitted !== "boolean" ||
    !Array.isArray(batch.answers) ||
    batch.answers.length > 8
  )
    return false
  const encoder = new TextEncoder()
  return batch.answers.every(
    (answer) =>
      answer &&
      typeof answer.body === "string" &&
      encoder.encode(answer.body).length <= 128 * 1024 &&
      (answer.timestamp === null || typeof answer.timestamp === "string") &&
      answer.partial === batch.partial &&
      typeof answer.cropped === "boolean" &&
      (answer.authorModel === null ||
        (typeof answer.authorModel?.id === "string" &&
          (answer.authorModel.provider === null ||
            typeof answer.authorModel.provider === "string"))) &&
      (answer.recordedTokens === null ||
        (answer.recordedTokens &&
          [
            answer.recordedTokens.input,
            answer.recordedTokens.cacheRead,
            answer.recordedTokens.cacheWrite,
            answer.recordedTokens.output,
          ].every((n) => Number.isSafeInteger(n) && n >= 0) &&
          Number.isSafeInteger(
            answer.recordedTokens.input +
              answer.recordedTokens.cacheRead +
              answer.recordedTokens.cacheWrite +
              answer.recordedTokens.output,
          ))),
  )
}

function capturedAnswerLabel(answer: SavedAnswerPreview, index: number, lang: Lang) {
  const number = t(lang, "answerCompareCapturedAnswer").replace("{number}", String(index + 1))
  const label = answer.authorModel
    ? [answer.authorModel.provider, answer.authorModel.id].filter(Boolean).join(" / ")
    : t(lang, "answerCompareModelNotRecorded")
  const date = answer.timestamp ? answerDate(answer.timestamp, lang) : ""
  const excerpt = Array.from(answer.body.slice(0, 160))
    .slice(0, 80)
    .join("")
    // Keep an untrusted snippet from changing the appearance of the ordinal/model.
    .replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
  return [number, date, label, excerpt].filter(Boolean).join(" · ")
}

function CapturedAnswerSide({
  lang,
  label,
  batch,
  value,
  excluded,
  onChange,
}: {
  lang: Lang
  label: string
  batch: SavedAnswerPreviewBatch
  value: number | null
  excluded: number | null
  onChange: (choice: number | null) => void
}) {
  const labelId = useId()
  return (
    <section aria-labelledby={labelId} className="answer-comparison-side">
      <h3 id={labelId}>{label}</h3>
      <select
        aria-labelledby={labelId}
        value={value === null ? "" : String(value)}
        onChange={(event) => {
          const raw = event.currentTarget.value
          const ordinal = Number(raw)
          if (raw === "") onChange(null)
          else if (
            Number.isSafeInteger(ordinal) &&
            ordinal >= 0 &&
            ordinal < batch.answers.length &&
            String(ordinal) === raw &&
            ordinal !== excluded
          )
            onChange(ordinal)
        }}
      >
        <option value="">{t(lang, "answerCompareChooseAnswer")}</option>
        {batch.answers.map((answer, index) => (
          // Local ordinal is unique in this immutable capture even when source IDs/timestamps repeat.
          <option key={index} value={index} disabled={index === excluded}>
            {capturedAnswerLabel(answer, index, lang)}
          </option>
        ))}
      </select>
      {value !== null && batch.answers[value] && (
        <AnswerDetails
          lang={lang}
          label={label}
          answer={batch.answers[value]}
          showPartial={false}
        />
      )}
    </section>
  )
}

function SameSessionComparison({
  lang,
  sessions,
  workspace,
  normalized,
  onBusyChange,
}: {
  lang: Lang
  sessions: SessionSummary[]
  workspace: WorkspaceSummary
  normalized: string
  onBusyChange: (busy: boolean) => void
}) {
  const [pick, setPick] = useState<SingleSessionPick | null>(null)
  const [snapshot, setSnapshot] = useState<SingleSnapshot | null>(null)
  const [choices, setChoices] = useState<{
    serial: number
    first: number | null
    second: number | null
  } | null>(null)
  const [error, setError] = useState(false)
  const [captureChanged, setCaptureChanged] = useState(false)
  const [busy, setBusy] = useState(false)
  const mounted = useRef(false)
  const inFlight = useRef(false)
  const request = useRef(0)
  const readButton = useRef<HTMLButtonElement>(null)
  const hasCapture = useRef(false)
  const byPath = useMemo(() => {
    const counts = new Map<string, number>()
    for (const session of sessions)
      counts.set(session.filePath, (counts.get(session.filePath) ?? 0) + 1)
    return new Map(
      sessions
        .filter(
          (session) =>
            session.projectKey === workspace.key &&
            session.hasMessages &&
            counts.get(session.filePath) === 1,
        )
        .map((session) => [session.filePath, session]),
    )
  }, [sessions, workspace.key])
  const current = findSingleSession(byPath, pick)
  const updatedAt = current?.updatedAt
  const fileSizeBytes = current?.fileSizeBytes
  // Retire the native activation target on every committed strict identity or
  // revision transition. A later ABA return creates a new node as well. A held
  // Space/pointer release from the old button must never read a new capture.
  const readActivationKey = JSON.stringify([
    workspace.key,
    workspace.path,
    pick?.path,
    pick?.id,
    pick?.createdAt,
    pick?.cwd,
    pick?.projectKey,
    current !== undefined,
    updatedAt,
    fileSizeBytes,
  ])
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
  if (current && !options.some((item) => item.filePath === current.filePath))
    options.unshift(current)
  const visible =
    current &&
    snapshot?.pick === pick &&
    snapshot.updatedAt === updatedAt &&
    snapshot.fileSizeBytes === fileSizeBytes
      ? snapshot
      : null
  const first = choices?.serial === visible?.serial ? (choices?.first ?? null) : null
  const second = choices?.serial === visible?.serial ? (choices?.second ?? null) : null
  const chooseAnswer = (serial: number, side: "first" | "second", choice: number | null) => {
    setChoices((previous) => {
      if (
        !previous ||
        previous.serial !== serial ||
        (choice !== null && choice === previous[side === "first" ? "second" : "first"])
      )
        return previous
      return { ...previous, [side]: choice }
    })
  }
  useLayoutEffect(() => {
    request.current++
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  // Refreshed/replaced session, or a new explicit pick, retires the captured
  // ordinal domain. Keep a pending read busy until it settles, but ignore it.
  useLayoutEffect(() => {
    request.current++
    if (hasCapture.current) setCaptureChanged(true)
    hasCapture.current = false
    setSnapshot(null)
    setChoices(null)
    setError(false)
  }, [pick, updatedAt, fileSizeBytes, workspace.key, workspace.path])
  const changeSession = (path: string) => {
    if (inFlight.current) return
    hasCapture.current = false
    setCaptureChanged(false)
    const item = byPath.get(path)
    setPick(
      item
        ? {
            path: item.filePath,
            id: item.id,
            createdAt: item.createdAt,
            cwd: item.cwd,
            projectKey: item.projectKey,
          }
        : null,
    )
  }
  const read = async () => {
    if (inFlight.current || !pick || !current) return
    const serial = ++request.current
    inFlight.current = true
    setBusy(true)
    onBusyChange(true)
    hasCapture.current = true
    setCaptureChanged(false)
    setSnapshot(null)
    setChoices(null)
    setError(false)
    try {
      const batch = await readSavedAnswerPreviews(
        current.filePath,
        current.id,
        current.projectKey,
        current.createdAt,
        current.cwd,
      )
      if (mounted.current && request.current === serial) {
        if (validBatch(batch)) {
          setSnapshot({ pick, updatedAt: current.updatedAt, fileSizeBytes, serial, batch })
          setChoices({ serial, first: null, second: null })
        } else setError(true)
      }
    } catch {
      if (mounted.current && request.current === serial) setError(true)
    } finally {
      inFlight.current = false
      if (mounted.current) {
        setBusy(false)
        onBusyChange(false)
      }
    }
  }
  return (
    <>
      {matching.length > MAX_CANDIDATES && <p role="status">{t(lang, "answerCompareLimit")}</p>}
      {matching.length === 0 && <p role="status">{t(lang, "answerCompareNoMatches")}</p>}
      <label className="answer-comparison-filter">
        <span>{t(lang, "answerCompareChoose")}</span>
        <select
          value={current?.filePath ?? ""}
          disabled={busy}
          onChange={(event) => changeSession(event.currentTarget.value)}
        >
          <option value="">{t(lang, "answerCompareChoose")}</option>
          {options.map((item) => (
            <option key={item.filePath} value={item.filePath}>
              {item.title} · {item.filePath.split(/[\\/]/).at(-1)}
            </option>
          ))}
        </select>
      </label>
      {current && (
        <bdi className="answer-comparison-path" title={current.filePath}>
          {current.filePath}
        </bdi>
      )}
      {(!current && pick) || error ? (
        <p role="status">{t(lang, "answerCompareUnavailable")}</p>
      ) : captureChanged && current ? (
        <p role="status">{t(lang, "answerCompareCaptureChanged")}</p>
      ) : null}
      {visible && (
        <>
          {visible.batch.partial && <p role="status">{t(lang, "answerComparePartial")}</p>}
          {visible.batch.olderOmitted && (
            <p role="status">{t(lang, "answerCompareOlderOmitted")}</p>
          )}
          {visible.batch.answers.length < 2 ? (
            <p role="status">{t(lang, "answerCompareNeedTwo")}</p>
          ) : (
            <>
              <p className="field-help">{t(lang, "answerCompareCapturedHelp")}</p>
              {(first !== null || second !== null) && (
                <p className="field-help">{t(lang, "transcriptTimingScope")}</p>
              )}
              <div className="answer-comparison-grid" key={visible.serial}>
                <CapturedAnswerSide
                  lang={lang}
                  label={t(lang, "answerCompareFirstAnswer")}
                  batch={visible.batch}
                  value={first}
                  excluded={second}
                  onChange={(choice) => chooseAnswer(visible.serial, "first", choice)}
                />
                <CapturedAnswerSide
                  lang={lang}
                  label={t(lang, "answerCompareSecondAnswer")}
                  batch={visible.batch}
                  value={second}
                  excluded={first}
                  onChange={(choice) => chooseAnswer(visible.serial, "second", choice)}
                />
              </div>
            </>
          )}
        </>
      )}
      {busy && <p role="status">{t(lang, "answerCompareLoading")}</p>}
      <footer className="settings-actions">
        <button
          key={readActivationKey}
          ref={readButton}
          className="button secondary answer-comparison-read-captured"
          disabled={busy || !current}
          onKeyDown={(event) => {
            if (event.key === "Enter" && event.repeat) event.preventDefault()
          }}
          onClick={(event) => {
            if (event.currentTarget === readButton.current) void read()
          }}
          type="button"
        >
          {t(lang, "answerCompareReadCaptured")}
        </button>
      </footer>
    </>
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
  const [sameSession, setSameSession] = useState(
    () =>
      new Set(
        sessions
          .filter((session) => session.projectKey === workspace.key && session.hasMessages)
          .map((session) => session.filePath),
      ).size === 1,
  )
  const [singleBusy, setSingleBusy] = useState(false)
  const singleInFlight = useRef(false)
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
  const changeMode = (next: boolean) => {
    if (!inFlight.current && !singleInFlight.current && (next || byPath.size >= 2))
      setSameSession(next)
  }
  const markSingleBusy = (next: boolean) => {
    singleInFlight.current = next
    setSingleBusy(next)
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
        <div
          className="answer-comparison-mode"
          role="group"
          aria-label={t(lang, "answerCompareMode")}
        >
          <button
            type="button"
            className="button secondary"
            aria-pressed={!sameSession}
            disabled={busy || singleBusy || byPath.size < 2}
            onClick={() => changeMode(false)}
          >
            {t(lang, "answerCompareTwoSessions")}
          </button>
          <button
            type="button"
            className="button secondary"
            aria-pressed={sameSession}
            disabled={busy || singleBusy}
            onClick={() => changeMode(true)}
          >
            {t(lang, "answerCompareOneSession")}
          </button>
        </div>
        <p className="field-help">
          {t(lang, sameSession ? "answerCompareOneSessionHelp" : "answerCompareHelp")}
        </p>
        {!sameSession &&
          visibleResults &&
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
        {sameSession ? (
          <SameSessionComparison
            lang={lang}
            sessions={sessions}
            workspace={workspace}
            normalized={normalized}
            onBusyChange={markSingleBusy}
          />
        ) : (
          <>
            {matching.length > MAX_CANDIDATES && (
              <p role="status">{t(lang, "answerCompareLimit")}</p>
            )}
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
          </>
        )}
      </section>
    </div>
  )
}
