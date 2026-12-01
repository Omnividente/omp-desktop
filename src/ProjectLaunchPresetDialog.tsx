import { useId, useMemo, useRef, useState } from "react"
import { t, thinkingLevelLabel, type Lang } from "./i18n"
import type {
  OmpModelInfo,
  StartupModelSelection,
  SessionSummary,
  TerminalTab,
  WorkspaceLaunchPreset,
} from "./types"
import { useModalFocus } from "./useModalFocus"

const effortNames = ["off", "minimal", "low", "medium", "high", "xhigh", "max", "auto"]

function safeSelector(selector: string): boolean {
  const slash = selector.indexOf("/")
  if (slash < 1 || slash === selector.length - 1 || selector.startsWith("-")) return false
  const suffix = selector.match(/:([a-z]+)$/i)?.[1]
  return (
    !/[\s\p{Cc}*?\[\]{}]/u.test(selector) &&
    new TextEncoder().encode(selector).length <= 512 &&
    !(suffix && effortNames.includes(suffix.toLowerCase()))
  )
}

function usablePresetModel(model: OmpModelInfo): boolean {
  return model.available && (model.kind ?? "chat") === "chat" && safeSelector(model.selector)
}

function presetThinkingLevels(model: OmpModelInfo | undefined): string[] {
  if (!model) return []
  const available = new Set(model.thinking.filter((level) => effortNames.includes(level)))
  if (available.size > 0 && model.reasoning !== false) available.add("auto")
  return [...available]
}

export function launchPresetIsAvailable(
  models: OmpModelInfo[],
  selection: StartupModelSelection,
): boolean {
  const selected = models.find(
    (model) => model.selector === selection.selector && usablePresetModel(model),
  )
  return Boolean(
    selected &&
    (selection.thinkingLevel === null ||
      presetThinkingLevels(selected).includes(selection.thinkingLevel)),
  )
}

export function savedSessionModelStart(
  models: OmpModelInfo[],
  workspacePath: string,
  session: Pick<SessionSummary, "cwd" | "source" | "model">,
): StartupModelSelection | null {
  if (session.source !== "omp" || session.cwd !== workspacePath || !session.model) return null
  const candidates = models.filter((model) => model.selector === session.model)
  const selection = { selector: session.model, thinkingLevel: null }
  return candidates.length === 1 && launchPresetIsAvailable(candidates, selection)
    ? selection
    : null
}

type PresetEvidenceTab = Pick<
  TerminalTab,
  | "requestedStartupModel"
  | "startupPresetAutoSeen"
  | "currentModel"
  | "currentThinking"
  | "currentThinkingConfigured"
>

export function projectPresetEvidence(tab: PresetEvidenceTab) {
  const request = tab.requestedStartupModel
  if (!request) return { pending: false, differentModel: false, differentThinking: null }
  // OMP Desktop historically fills missing configured effort with effective effort.
  // Such a sample can confirm fixed effort, but must not reject (or replace) Auto.
  const reportedThinking =
    request.thinkingLevel === "auto"
      ? tab.startupPresetAutoSeen || tab.currentThinkingConfigured === "auto"
        ? "auto"
        : null
      : (tab.currentThinkingConfigured ?? tab.currentThinking ?? null)
  const differentModel = Boolean(
    tab.currentModel && tab.currentModel.toLowerCase() !== request.selector.toLowerCase(),
  )
  return {
    pending: !tab.currentModel || Boolean(request.thinkingLevel && !reportedThinking),
    differentModel,
    differentThinking:
      request.thinkingLevel && reportedThinking !== request.thinkingLevel ? reportedThinking : null,
  }
}

export function hasMatchingProjectPresetEvidence(tab: PresetEvidenceTab): boolean {
  if (!tab.requestedStartupModel) return false
  const evidence = projectPresetEvidence(tab)
  return !evidence.pending && !evidence.differentModel && !evidence.differentThinking
}

export function settleProjectPresetRequest(tab: TerminalTab): TerminalTab {
  if (
    tab.requestedStartupModel?.thinkingLevel === "auto" &&
    tab.currentThinkingConfigured === "auto" &&
    !tab.startupPresetAutoSeen
  ) {
    tab = { ...tab, startupPresetAutoSeen: true }
  }
  if (!hasMatchingProjectPresetEvidence(tab)) return tab
  // Later runtime choices are not a second assessment of this startup request.
  return { ...tab, requestedStartupModel: undefined, startupPresetAutoSeen: undefined }
}

interface Props {
  language: Lang
  workspaceName: string
  models: OmpModelInfo[]
  saved: WorkspaceLaunchPreset | null
  onClose: () => void
  onSave: (preset: WorkspaceLaunchPreset | null) => Promise<boolean>
}

export function ProjectLaunchPresetDialog({
  language,
  workspaceName,
  models,
  saved,
  onClose,
  onSave,
}: Props) {
  const panelRef = useRef<HTMLElement>(null)
  const titleId = useId()
  const [name, setName] = useState(saved?.name ?? "")
  const [selector, setSelector] = useState(saved?.model.selector ?? "")
  const [thinking, setThinking] = useState(saved?.model.thinkingLevel ?? "")
  const [busy, setBusy] = useState(false)
  const choices = useMemo(() => models.filter(usablePresetModel), [models])
  const levels = presetThinkingLevels(choices.find((model) => model.selector === selector))
  const effectiveName = name.trim()
  const canSave =
    Boolean(effectiveName) &&
    [...effectiveName].length <= 48 &&
    !/\p{Cc}/u.test(effectiveName) &&
    choices.some((model) => model.selector === selector) &&
    (!thinking || levels.includes(thinking))
  const close = () => {
    if (!busy) onClose()
  }
  const onKeyDown = useModalFocus(panelRef, close, { canClose: !busy })
  const commit = async (preset: WorkspaceLaunchPreset | null) => {
    if (busy) return
    setBusy(true)
    try {
      if (await onSave(preset)) onClose()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="settings-backdrop" onMouseDown={close} role="presentation">
      <section
        aria-labelledby={titleId}
        aria-modal="true"
        className="settings-panel project-preset-dialog"
        onKeyDown={onKeyDown}
        onMouseDown={(event) => event.stopPropagation()}
        ref={panelRef}
        role="dialog"
        tabIndex={-1}
      >
        <header className="settings-header">
          <h2 id={titleId}>{t(language, "projectLaunchPreset")}</h2>
          <strong className="project-preset-workspace" title={workspaceName}>
            {workspaceName}
          </strong>
        </header>
        <form
          className="project-preset-form"
          onSubmit={(event) => {
            event.preventDefault()
            if (canSave)
              void commit({
                name: effectiveName,
                model: { selector, thinkingLevel: thinking || null },
              })
          }}
        >
          <label>
            <span>{t(language, "projectLaunchPresetName")}</span>
            <input disabled={busy} onChange={(event) => setName(event.target.value)} value={name} />
          </label>
          <label>
            <span>{t(language, "projectLaunchPresetModel")}</span>
            <select
              disabled={busy || choices.length === 0}
              onChange={(event) => {
                setSelector(event.target.value)
                setThinking("")
              }}
              value={selector}
            >
              <option value="">{t(language, "projectLaunchPresetChooseModel")}</option>
              {selector && !choices.some((model) => model.selector === selector) && (
                <option value={selector} disabled>
                  {selector}
                </option>
              )}
              {choices.map((model) => (
                <option key={model.selector} value={model.selector}>
                  {model.name} · {model.selector}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>{t(language, "projectLaunchPresetThinking")}</span>
            <select
              disabled={busy || levels.length === 0}
              onChange={(event) => setThinking(event.target.value)}
              value={thinking}
            >
              <option value="">{t(language, "projectLaunchPresetRuntimeDefault")}</option>
              {thinking && !levels.includes(thinking) && (
                <option value={thinking} disabled>
                  {thinkingLevelLabel(language, thinking)}
                </option>
              )}
              {levels.map((level) => (
                <option key={level} value={level}>
                  {thinkingLevelLabel(language, level)}
                </option>
              ))}
            </select>
          </label>
          {saved && !launchPresetIsAvailable(models, saved.model) && (
            <p className="field-help" role="status">
              {t(language, "projectLaunchPresetUnavailable")}
            </p>
          )}
          <footer>
            {saved && (
              <button
                className="button secondary"
                disabled={busy}
                onClick={() => void commit(null)}
                type="button"
              >
                {t(language, "remove")}
              </button>
            )}
            <button className="button secondary" disabled={busy} onClick={close} type="button">
              {t(language, "cancel")}
            </button>
            <button className="button primary" disabled={busy || !canSave} type="submit">
              {t(language, "save")}
            </button>
          </footer>
        </form>
      </section>
    </div>
  )
}
