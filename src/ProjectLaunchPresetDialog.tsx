import { useEffect, useId, useMemo, useRef, useState } from "react"
import { t, thinkingLevelLabel, type Lang } from "./i18n"
import type {
  OmpModelInfo,
  StartupModelSelection,
  SessionSummary,
  TerminalTab,
  WorkspaceLaunchPreset,
  WorkspaceSummary,
} from "./types"
import { useModalFocus } from "./useModalFocus"

const effortNames = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "persistent",
  "auto",
]

export function presetModelSummary(
  language: Lang,
  { selector, thinkingLevel }: StartupModelSelection,
): string {
  const level =
    thinkingLevel === null
      ? t(language, "projectLaunchPresetRuntimeDefault")
      : effortNames.includes(thinkingLevel)
        ? thinkingLevelLabel(language, thinkingLevel)
        : thinkingLevel
  return `${selector} · ${level}`
}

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

export function presetThinkingLevels(model: OmpModelInfo | undefined): string[] {
  if (!model) return []
  const available = new Set(model.thinking.filter((level) => effortNames.includes(level)))
  if (available.size > 0 && model.reasoning !== false) available.add("auto")
  return [...available]
}

const maxPresets = 8

export function sameProjectLaunchPreset(
  a: WorkspaceLaunchPreset,
  b: WorkspaceLaunchPreset,
): boolean {
  return (
    a.name === b.name &&
    a.model.selector === b.model.selector &&
    a.model.thinkingLevel === b.model.thinkingLevel
  )
}

export function visibleProjectLaunchPresets(
  presets: WorkspaceLaunchPreset[],
): WorkspaceLaunchPreset[] {
  return presets.filter(
    (preset) =>
      preset.name && presets.filter((candidate) => candidate.name === preset.name).length === 1,
  )
}

function distinctPresetModels(models: OmpModelInfo[], requireThinking = false): OmpModelInfo[] {
  const key = (model: OmpModelInfo) =>
    requireThinking ? model.selector.toLowerCase() : model.selector
  const selectorCounts = new Map<string, number>()
  for (const model of models) {
    selectorCounts.set(key(model), (selectorCounts.get(key(model)) ?? 0) + 1)
  }
  return models.filter(
    (model) =>
      selectorCounts.get(key(model)) === 1 &&
      usablePresetModel(model) &&
      (!requireThinking || (model.reasoning !== false && presetThinkingLevels(model).length > 0)),
  )
}

export function launchPresetIsAvailable(
  models: OmpModelInfo[],
  selection: StartupModelSelection,
  requireThinking = false,
): boolean {
  const selected = distinctPresetModels(models, requireThinking).find(
    (model) => model.selector === selection.selector,
  )
  return Boolean(
    selected &&
    (selection.thinkingLevel === null
      ? !requireThinking
      : presetThinkingLevels(selected).includes(selection.thinkingLevel)),
  )
}

export function savedSessionModelStart(
  models: OmpModelInfo[],
  workspacePath: string,
  session: Pick<SessionSummary, "cwd" | "source" | "model" | "selectionTruncated">,
): StartupModelSelection | null {
  if (
    session.source !== "omp" ||
    session.cwd !== workspacePath ||
    !session.model ||
    session.selectionTruncated
  )
    return null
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
  presets: WorkspaceLaunchPreset[]
  initialPreset: WorkspaceLaunchPreset | null
  copyTargets: WorkspaceSummary[]
  onCopy: (destination: WorkspaceSummary, preset: WorkspaceLaunchPreset) => Promise<boolean>
  onClose: () => void
  onSave: (
    previous: WorkspaceLaunchPreset | null,
    preset: WorkspaceLaunchPreset | null,
  ) => Promise<boolean>
}

export function ProjectLaunchPresetDialog({
  language,
  workspaceName,
  models,
  presets,
  initialPreset,
  copyTargets,
  onCopy,
  onClose,
  onSave,
}: Props) {
  const panelRef = useRef<HTMLElement>(null)
  const titleId = useId()
  const destinationPathId = useId()
  const [saved, setSaved] = useState(initialPreset)
  const [name, setName] = useState(initialPreset?.name ?? "")
  const [selector, setSelector] = useState(initialPreset?.model.selector ?? "")
  const [thinking, setThinking] = useState(initialPreset?.model.thinkingLevel ?? "")
  const [busy, setBusy] = useState(false)
  const [showCopy, setShowCopy] = useState(false)
  const [selectedDestination, setSelectedDestination] = useState<Pick<
    WorkspaceSummary,
    "key" | "path"
  > | null>(null)
  const copyTriggerRef = useRef<HTMLButtonElement>(null)
  const copyTargetRef = useRef<HTMLSelectElement>(null)
  const destination = copyTargets.find(
    (workspace) =>
      workspace.key === selectedDestination?.key && workspace.path === selectedDestination.path,
  )
  const showCopyTrigger =
    saved &&
    name === saved.name &&
    selector === saved.model.selector &&
    thinking === (saved.model.thinkingLevel ?? "")

  const choices = useMemo(() => distinctPresetModels(models), [models])
  const effectiveName = name.trim()
  const duplicate = presets.some(
    (preset) => preset.name === effectiveName && preset.name !== saved?.name,
  )
  const atLimit = !saved && presets.length >= maxPresets
  const canSave =
    !duplicate &&
    !atLimit &&
    Boolean(effectiveName) &&
    [...effectiveName].length <= 48 &&
    !/\p{Cc}/u.test(effectiveName) &&
    launchPresetIsAvailable(choices, { selector, thinkingLevel: thinking || null })
  const returnToCopyTrigger = useRef(false)
  useEffect(() => {
    if (showCopy) copyTargetRef.current?.focus({ preventScroll: true })
    else if (returnToCopyTrigger.current) {
      returnToCopyTrigger.current = false
      copyTriggerRef.current?.focus({ preventScroll: true })
    }
  }, [showCopy])
  const close = () => {
    if (!busy) onClose()
  }
  const back = () => {
    returnToCopyTrigger.current = true
    setShowCopy(false)
    setSelectedDestination(null)
  }
  const onKeyDown = useModalFocus(panelRef, showCopy ? back : close, { canClose: !busy })
  const commit = async (preset: WorkspaceLaunchPreset | null) => {
    if (busy) return
    setBusy(true)
    try {
      if (await onSave(saved, preset)) onClose()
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
        {showCopy && saved ? (
          <div className="project-preset-form">
            <p className="field-help">
              {saved.name} · {saved.model.selector}
              {saved.model.thinkingLevel &&
                ` · ${thinkingLevelLabel(language, saved.model.thinkingLevel)}`}
            </p>
            <label>
              <span>{t(language, "projectLaunchPresetCopyTarget")}</span>
              <select
                aria-describedby={destination ? destinationPathId : undefined}
                disabled={busy}
                onChange={(event) => {
                  const picked = copyTargets.find(
                    (workspace) => workspace.key === event.currentTarget.value,
                  )
                  setSelectedDestination(picked ? { key: picked.key, path: picked.path } : null)
                }}
                ref={copyTargetRef}
                value={destination?.key ?? ""}
              >
                <option value="">{t(language, "projectLaunchPresetCopyChoose")}</option>
                {copyTargets.map((workspace) => (
                  <option key={workspace.key} value={workspace.key}>
                    {workspace.name} · {workspace.path}
                  </option>
                ))}
              </select>
            </label>
            {destination && (
              <code className="project-preset-target-path" id={destinationPathId}>
                {destination.path}
              </code>
            )}
            <p className="field-help">{t(language, "projectLaunchPresetCopyHelp")}</p>
            <footer>
              <button className="button secondary" disabled={busy} onClick={back} type="button">
                {t(language, "cancel")}
              </button>
              <button
                className="button primary"
                disabled={busy || !destination}
                onClick={async () => {
                  if (busy || !destination) return
                  setBusy(true)
                  try {
                    if (await onCopy(destination, saved)) back()
                  } finally {
                    setBusy(false)
                  }
                }}
                type="button"
              >
                {t(language, "projectLaunchPresetCopyAction")}
              </button>
            </footer>
          </div>
        ) : (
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
            {presets.length > 0 && (
              <label>
                <span>{t(language, "projectLaunchPresetEdit")}</span>
                <select
                  disabled={busy}
                  onChange={(event) => {
                    const picked =
                      presets.find((preset) => preset.name === event.target.value) ?? null
                    setSaved(picked)
                    setName(picked?.name ?? "")
                    setSelector(picked?.model.selector ?? "")
                    setThinking(picked?.model.thinkingLevel ?? "")
                  }}
                  value={saved?.name ?? ""}
                >
                  <option value="" disabled={presets.length >= maxPresets}>
                    {t(language, "projectLaunchPresetAdd")}
                  </option>
                  {presets.map((preset) => (
                    <option key={preset.name} value={preset.name}>
                      {preset.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              <span>{t(language, "projectLaunchPresetName")}</span>
              <input
                disabled={busy}
                onChange={(event) => setName(event.target.value)}
                value={name}
              />
            </label>
            <StartupModelFields
              choices={choices}
              disabled={busy}
              language={language}
              onModel={(model) => {
                setSelector(model)
                setThinking("")
              }}
              onThinking={setThinking}
              selector={selector}
              thinking={thinking}
            />
            {saved && !launchPresetIsAvailable(models, saved.model) && (
              <p className="field-help" role="status">
                {t(language, "projectLaunchPresetUnavailable")}
              </p>
            )}
            {(duplicate || atLimit) && (
              <p className="field-help" role="status">
                {t(
                  language,
                  duplicate ? "projectLaunchPresetDuplicate" : "projectLaunchPresetLimit",
                )}
              </p>
            )}
            <footer>
              {showCopyTrigger && copyTargets.length > 0 && (
                <button
                  className="button secondary"
                  disabled={busy}
                  onClick={() => setShowCopy(true)}
                  ref={copyTriggerRef}
                  type="button"
                >
                  {t(language, "projectLaunchPresetCopy")}
                </button>
              )}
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
        )}
      </section>
    </div>
  )
}

interface StartupModelFieldsProps {
  choices: OmpModelInfo[]
  disabled: boolean
  language: Lang
  onModel: (selector: string) => void
  onThinking: (level: string) => void
  requireThinking?: boolean
  selector: string
  thinking: string
}

function StartupModelFields({
  choices,
  disabled,
  language,
  onModel,
  onThinking,
  requireThinking,
  selector,
  thinking,
}: StartupModelFieldsProps) {
  const levels = presetThinkingLevels(choices.find((model) => model.selector === selector))
  return (
    <>
      <label>
        <span>{t(language, "projectLaunchPresetModel")}</span>
        <select
          disabled={disabled || choices.length === 0}
          onChange={(event) => onModel(event.currentTarget.value)}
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
          disabled={disabled || levels.length === 0}
          onChange={(event) => onThinking(event.currentTarget.value)}
          value={thinking}
        >
          <option value="">
            {t(
              language,
              requireThinking ? "oneTimeLaunchChooseThinking" : "projectLaunchPresetRuntimeDefault",
            )}
          </option>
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
    </>
  )
}

// Only expose the new chooser for stable versions recognized by
// terminal.rs supports_scoped_selection. Unknown/version-suffixed wrappers
// keep all existing launch options but do not get this opt-in route.
export function supportsOneTimeLaunch(version: string | null): boolean {
  const match = /^(?:omp\/)?v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(version ?? "")
  if (!match) return false
  const [major, minor, patch] = match.slice(1).map(Number)
  return (
    [major, minor, patch].every(Number.isSafeInteger) &&
    (major > 19 || (major === 19 && (minor > 6 || (minor === 6 && patch >= 1))))
  )
}

// Keep the observed hold across control blur/dismissal, but not window blur:
// the WebView may never receive a release that happens outside its window.
const heldLaunchEnter = new Set<string>()

function clearLaunchEnter() {
  heldLaunchEnter.clear()
  window.removeEventListener("keyup", releaseLaunchEnter, true)
  window.removeEventListener("blur", clearLaunchEnter)
}

function rememberLaunchEnter(code: string) {
  if (heldLaunchEnter.size === 0) {
    window.addEventListener("keyup", releaseLaunchEnter, true)
    // Non-capturing: blurring a descendant inside the window keeps the hold.
    window.addEventListener("blur", clearLaunchEnter)
  }
  heldLaunchEnter.add(code)
}

function releaseLaunchEnter(event: KeyboardEvent) {
  if (event.key !== "Enter") return
  heldLaunchEnter.delete(event.code)
  if (heldLaunchEnter.size === 0) clearLaunchEnter()
}

interface OneTimeLaunchDialogProps {
  language: Lang
  models: OmpModelInfo[]
  onClose: () => void
  onLaunch: (selection: StartupModelSelection) => void
  stale: boolean
  workspace: Pick<WorkspaceSummary, "name" | "path">
}

export function OneTimeLaunchDialog({
  language,
  models,
  onClose,
  onLaunch,
  stale,
  workspace,
}: OneTimeLaunchDialogProps) {
  const panelRef = useRef<HTMLElement>(null)
  const titleId = useId()
  const helpId = useId()
  const [selector, setSelector] = useState("")
  const [thinking, setThinking] = useState("")
  const choices = useMemo(() => distinctPresetModels(models, true), [models])
  const onKeyDown = useModalFocus(panelRef, onClose)
  const selection = { selector, thinkingLevel: thinking || null }
  const canLaunch = !stale && launchPresetIsAvailable(choices, selection, true)
  const enterIntent = useRef<string | null>(null)
  useEffect(() => {
    const cancelEnterIntent = () => {
      enterIntent.current = null
    }
    window.addEventListener("blur", cancelEnterIntent)
    return () => window.removeEventListener("blur", cancelEnterIntent)
  }, [])
  const start = () => {
    if (canLaunch && heldLaunchEnter.size === 0) onLaunch(selection)
  }

  return (
    <div className="settings-backdrop" onMouseDown={onClose} role="presentation">
      <section
        aria-describedby={helpId}
        aria-labelledby={titleId}
        aria-modal="true"
        className="settings-panel project-preset-dialog one-time-launch-dialog"
        onKeyDown={onKeyDown}
        onMouseDown={(event) => event.stopPropagation()}
        ref={panelRef}
        role="dialog"
        tabIndex={-1}
      >
        <header className="settings-header">
          <h2 id={titleId}>{t(language, "oneTimeLaunch")}</h2>
          <strong className="project-preset-workspace">{workspace.name}</strong>
        </header>
        <div className="project-preset-form">
          <code className="project-preset-target-path">{workspace.path}</code>
          <p className="field-help" id={helpId}>
            {t(language, "oneTimeLaunchHelp")}
          </p>
          <StartupModelFields
            choices={choices}
            disabled={stale}
            language={language}
            onModel={(model) => {
              enterIntent.current = null
              setSelector(model)
              setThinking("")
            }}
            onThinking={(level) => {
              enterIntent.current = null
              setThinking(level)
            }}
            requireThinking
            selector={selector}
            thinking={thinking}
          />
          {(stale || choices.length === 0) && (
            <p className="field-help" role="status">
              {t(language, stale ? "oneTimeLaunchStale" : "oneTimeLaunchUnavailable")}
            </p>
          )}
          <footer>
            <button className="button secondary" onClick={onClose} type="button">
              {t(language, "cancel")}
            </button>
            <button
              className="button primary one-time-launch-start"
              disabled={!canLaunch}
              onBlur={() => {
                enterIntent.current = null
              }}
              onClick={start}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return
                event.preventDefault()
                rememberLaunchEnter(event.code)
                if (event.repeat) return
                enterIntent.current =
                  event.nativeEvent.isComposing ||
                  event.keyCode === 229 ||
                  event.altKey ||
                  event.ctrlKey ||
                  event.metaKey ||
                  event.shiftKey
                    ? null
                    : event.code
              }}
              onKeyUp={(event) => {
                if (event.key !== "Enter") return
                event.preventDefault()
                const activation = enterIntent.current
                enterIntent.current = null
                if (
                  activation === event.code &&
                  event.currentTarget === document.activeElement &&
                  !event.nativeEvent.isComposing &&
                  event.keyCode !== 229
                )
                  start()
              }}
              type="button"
            >
              {t(language, "oneTimeLaunchAction")}
            </button>
          </footer>
        </div>
      </section>
    </div>
  )
}
