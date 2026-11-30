import { useMemo, useState } from "react"
import {
  applyModelContext,
  errorMessage,
  previewModelContext,
  type ModelContextPreview,
} from "./api"
import { t, type Lang } from "./i18n"
import type { OmpModelInfo } from "./types"
import { localeTag } from "./uiUtils"

export function ModelContextEditor({
  models,
  language,
  blocked,
  supported,
  onApplyStart,
  onApplyEnd,
  onApplied,
}: {
  models: OmpModelInfo[]
  language: Lang
  blocked: boolean
  supported: boolean
  onApplyStart: () => void
  onApplyEnd: () => void
  onApplied: (model: OmpModelInfo, before: number, after: number) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const [filter, setFilter] = useState("")
  const [selected, setSelected] = useState("")
  const [draft, setDraft] = useState("")
  const [preview, setPreview] = useState<ModelContextPreview | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmed, setConfirmed] = useState<number | null>(null)
  const matches = useMemo(() => {
    const search = filter.trim().toLowerCase()
    if (!search) return []
    const counts = new Map<string, number>()
    for (const model of models) {
      counts.set(model.selector, (counts.get(model.selector) ?? 0) + 1)
    }
    return models
      .filter(
        (model) =>
          model.kind === "chat" &&
          model.available &&
          counts.get(model.selector) === 1 &&
          typeof model.contextWindow === "number" &&
          typeof model.maxTokens === "number" &&
          (model.selector.toLowerCase().includes(search) ||
            model.name.toLowerCase().includes(search)),
      )
      .sort((left, right) => left.selector.localeCompare(right.selector))
  }, [filter, models])
  const model = matches.slice(0, 25).find((entry) => entry.selector === selected)
  const window = /^[0-9]+$/.test(draft) ? Number(draft) : NaN
  const validWindow =
    Number.isSafeInteger(window) &&
    window >= 32768 &&
    window > (model?.maxTokens ?? Infinity) &&
    window < (model?.contextWindow ?? 0)
  const format = new Intl.NumberFormat(localeTag(language)).format

  const clear = () => {
    setPreview(null)
    setError(null)
    setConfirmed(null)
  }

  async function prepare(requested: number | null) {
    if (blocked || busy || !model) return
    clear()
    setBusy(true)
    try {
      setPreview(await previewModelContext(model.provider, model.id, requested))
    } catch (failure) {
      setError(errorMessage(failure, language, { includeDetails: true }))
    } finally {
      setBusy(false)
    }
  }

  async function apply() {
    if (blocked || busy || !preview || !model) return
    const accepted = preview
    setPreview(null)
    setError(null)
    setBusy(true)
    onApplyStart()
    try {
      const after = await applyModelContext(accepted.ticket)
      onApplied(model, accepted.currentWindow, after)
      setDraft("")
      setConfirmed(after)
    } catch (failure) {
      setError(errorMessage(failure, language, { includeDetails: true }))
    } finally {
      onApplyEnd()
      setBusy(false)
    }
  }

  if (!supported) {
    return (
      <section className="settings-section model-context-editor">
        <strong>{t(language, "modelContextTitle")}</strong>
        <p className="field-help">{t(language, "modelContextLinuxOnly")}</p>
      </section>
    )
  }

  return (
    <section
      className="settings-section model-context-editor"
      aria-labelledby="model-context-title"
    >
      <button
        id="model-context-title"
        className="button secondary model-context-toggle"
        aria-expanded={expanded}
        aria-controls="model-context-controls"
        disabled={busy}
        type="button"
        onClick={() => {
          if (expanded) clear()
          setExpanded(!expanded)
        }}
      >
        {t(language, "modelContextTitle")}
      </button>
      <div id="model-context-controls" hidden={!expanded}>
        <p className="field-help">{t(language, "modelContextHelp")}</p>
        {blocked && <p className="field-help">{t(language, "modelContextBlocked")}</p>}
        <fieldset disabled={blocked || busy} className="model-context-fields">
          <label className="field">
            <span>{t(language, "modelContextSearch")}</span>
            <input
              type="search"
              aria-label={t(language, "modelContextSearch")}
              value={filter}
              onChange={(event) => {
                setFilter(event.target.value)
                setSelected("")
                setDraft("")
                clear()
              }}
            />
          </label>
          {filter.trim() && (
            <label className="field">
              <span>{t(language, "modelContextModel")}</span>
              <select
                aria-label={t(language, "modelContextModel")}
                value={model?.selector ?? ""}
                disabled={!matches.length}
                onChange={(event) => {
                  setSelected(event.target.value)
                  setDraft("")
                  clear()
                }}
              >
                <option value="">
                  {t(language, matches.length ? "modelContextChoose" : "modelContextNoModels")}
                </option>
                {matches.slice(0, 25).map((entry) => (
                  <option key={entry.selector} value={entry.selector}>
                    {entry.selector}
                  </option>
                ))}
              </select>
            </label>
          )}
          {matches.length > 25 && <p className="field-help">{t(language, "modelContextRefine")}</p>}
          {model && (
            <>
              <p className="field-help">
                {t(language, "modelPassportContext")}: {format(model.contextWindow!)}
                {" · "}
                {t(language, "modelPassportOutput")}: {format(model.maxTokens!)}
              </p>
              <label className="field">
                <span>{t(language, "modelContextRequested")}</span>
                <input
                  aria-label={t(language, "modelContextRequested")}
                  value={draft}
                  inputMode="numeric"
                  maxLength={16}
                  onChange={(event) => {
                    setDraft(event.target.value)
                    clear()
                  }}
                />
              </label>
              <div className="model-context-actions">
                <button
                  className="button secondary"
                  disabled={!validWindow}
                  type="button"
                  onClick={() => void prepare(window)}
                >
                  {t(language, "modelContextPreview")}
                </button>
                <button
                  className="button secondary"
                  type="button"
                  onClick={() => void prepare(null)}
                >
                  {t(language, "modelContextRestore")}
                </button>
              </div>
            </>
          )}
          {preview && model?.selector === preview.selector && (
            <div className="model-context-plan" aria-live="polite">
              <p>
                <strong>{preview.selector}</strong>
                <br />
                {format(preview.currentWindow)} → {format(preview.nextWindow)}
              </p>
              <div className="model-context-actions">
                <button className="button primary" type="button" onClick={() => void apply()}>
                  {t(language, "modelContextApply")}
                </button>
                <button className="button secondary" type="button" onClick={clear}>
                  {t(language, "cancel")}
                </button>
              </div>
            </div>
          )}
        </fieldset>
        {busy && <p role="status">{t(language, "modelContextChecking")}</p>}
        {error && <p role="alert">{error}</p>}
        {confirmed !== null && (
          <p role="status">
            {t(language, "modelContextConfirmed")}: {format(confirmed)}
          </p>
        )}
      </div>
    </section>
  )
}
