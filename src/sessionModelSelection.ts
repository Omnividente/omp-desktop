import { normalizeThinkingLevel, splitSelector, thinkingOptionsForModel } from "./ModelPicker"
import { catalogModelForSelector } from "./modelPassportMetadata"
import type { OmpModelInfo, OmpConfigSnapshot, TerminalTab, PtySelectionEvent } from "./types"

// Catalog identity for the controls, not proof of the runtime's effective model.
export function sessionModelSelection(models: OmpModelInfo[], selector: string) {
  const configured = splitSelector(selector)
  const model = catalogModelForSelector(models, selector, configured.base)
  const normalized = selector.toLowerCase()
  // Even an unresolved literal must survive: stripping its suffix could make
  // another model appear unambiguous when App stores and renders the result.
  const literal = models.some(
    (candidate) =>
      candidate.selector.toLowerCase() === normalized ||
      `${candidate.provider}/${candidate.id}`.toLowerCase() === normalized ||
      candidate.id.toLowerCase() === normalized,
  )
  return {
    model,
    base: model?.selector ?? (literal ? selector : configured.base),
    thinking: literal ? null : configured.thinking,
  }
}

/** Display and relative PTY input must resolve from the same model and level. */
export function sessionControlSelection(tab: TerminalTab, ompConfig: OmpConfigSnapshot) {
  const scoped = tab.selection
  const requested = tab.requestedStartupModel
  const chatModels = ompConfig.models.filter((model) => (model.kind ?? "chat") === "chat")
  const defaultSelector = ompConfig.roles.find((role) => role.role === "default")?.selector ?? ""
  const selector =
    scoped?.phase === "temporary"
      ? ""
      : (tab.currentModel ??
        scoped?.requested?.selector ??
        (scoped?.phase === "fresh" ? requested?.selector : undefined) ??
        (scoped ? "" : (requested?.selector ?? defaultSelector)))
  const { model: selectedModel, base, thinking } = sessionModelSelection(chatModels, selector)
  const exact = !!selectedModel?.available && selectedModel.selector === selector
  const baseModel = base
  const thinkingOptions = thinkingOptionsForModel(selectedModel)
  const reported = tab.currentThinkingConfigured ?? tab.currentThinking
  const preferredThinking =
    reported ??
    (scoped
      ? null
      : ((!tab.currentModel ? requested?.thinkingLevel : null) ??
        thinking ??
        ompConfig.defaultThinkingLevel))
  const currentThinking = scoped
    ? (preferredThinking ?? null)
    : normalizeThinkingLevel(preferredThinking, thinkingOptions, ompConfig.defaultThinkingLevel)
  const resumeUnconfirmed = !!tab.resumeModelUnconfirmed
  const unconfirmedStartupPersistent =
    !tab.resumeThinkingUnconfirmed &&
    !scoped &&
    reported == null &&
    !tab.currentThinkingReset &&
    (preferredThinking === "persistent" ||
      (requested?.thinkingLevel ??
        sessionModelSelection(chatModels, defaultSelector).thinking ??
        ompConfig.defaultThinkingLevel) === "persistent")
  const thinkingUnconfirmed = !!(
    (tab.requiresLiveSelection &&
      (scoped?.phase !== "bound" ||
        scoped.through === undefined ||
        tab.currentModelRole === "fallback")) ||
    tab.currentThinkingReset ||
    tab.resumeThinkingUnconfirmed ||
    unconfirmedStartupPersistent ||
    resumeUnconfirmed ||
    (!scoped && requested && reported == null && !requested.thinkingLevel) ||
    (scoped &&
      (!tab.sessionPath ||
        !tab.currentModel ||
        !baseModel ||
        !exact ||
        !currentThinking ||
        selectedModel.reasoning === false ||
        !thinkingOptions.includes(currentThinking)))
  )
  const awaitingLiveSelection = !!tab.requiresLiveSelection && thinkingUnconfirmed
  const currentModel =
    awaitingLiveSelection ||
    resumeUnconfirmed ||
    (scoped && (!tab.sessionPath || !tab.currentModel))
      ? null
      : baseModel || null
  return {
    chatModels,
    baseModel,
    selectedModel,
    thinkingOptions,
    preferredThinking,
    currentThinking,
    thinkingUnconfirmed,
    unconfirmedStartupPersistent,
    resumeUnconfirmed,
    awaitingLiveSelection,
    sourceModel: currentModel,
    sourceThinking: thinkingUnconfirmed ? null : (tab.currentThinking ?? currentThinking),
    sourceConfigured: thinkingUnconfirmed ? null : (reported ?? currentThinking),
  }
}

export function clearSessionSelection(
  tab: TerminalTab,
  phase: "fresh" | "bound" | "changing" | "unconfirmed",
): TerminalTab {
  return {
    ...tab,
    selection: { phase },
    requiresLiveSelection: phase === "unconfirmed",
    firstVerifiedSwitch: undefined,
    currentModel: undefined,
    currentModelRole: undefined,
    currentThinking: undefined,
    currentThinkingConfigured: undefined,
    currentThinkingReset: undefined,
    resumeThinkingUnconfirmed: undefined,
    ...(phase === "fresh"
      ? {}
      : {
          requestedStartupModel: undefined,
          startupPresetAutoSeen: undefined,
          resumeModelUnconfirmed: undefined,
        }),
  }
}

// Call only for a model-bearing observation, not a cursor or effort alone.
export function stampedModelEvidence(
  selector: string | null | undefined,
  scope: number | undefined,
  through: number | undefined,
  generation = 0,
): NonNullable<TerminalTab["selection"]>["modelEvidence"] {
  return selector &&
    scope !== undefined &&
    Number.isSafeInteger(scope) &&
    scope > 0 &&
    through !== undefined &&
    Number.isSafeInteger(through) &&
    through > 0 &&
    Number.isSafeInteger(generation) &&
    generation >= 0
    ? { selector, scope, generation }
    : undefined
}

export function applySessionSelection(tab: TerminalTab, event: PtySelectionEvent): TerminalTab {
  if (
    tab.id !== event.terminalId ||
    tab.toolApprovalScope !== event.scope ||
    tab.status !== "running"
  )
    return tab
  if (event.kind === "invalidated") return clearSessionSelection(tab, "changing")
  if (event.kind === "restored") {
    const saved = tab.savedSessionIdentity
    if (
      !tab.requiresLiveSelection ||
      tab.selection?.phase !== "unconfirmed" ||
      tab.selection.saved ||
      event.state.modelRole === "fallback" ||
      tab.switching ||
      !saved ||
      tab.sessionId !== event.identity.id ||
      tab.sessionPath !== event.identity.filePath ||
      saved.id !== event.identity.id ||
      saved.filePath !== event.identity.filePath ||
      saved.cwd !== event.identity.cwd ||
      saved.createdAt !== event.identity.createdAt ||
      !event.state.model ||
      !Number.isSafeInteger(event.through) ||
      event.through <= 0
    )
      return tab
    // Restoring a saved model can fall back silently. Never seed the PTY
    // command source or advance the live event cursor with archive evidence.
    return { ...tab, selection: { ...tab.selection, saved: event.state } }
  }
  if (
    (tab.selection?.phase !== "fresh" &&
      !(tab.selection?.phase === "bound" && tab.firstVerifiedSwitch?.path === event.sessionPath)) ||
    (tab.selection?.through !== undefined && tab.selection.through >= event.through) ||
    tab.sessionPath !== event.sessionPath ||
    (tab.firstVerifiedSwitch?.path === event.sessionPath &&
      tab.firstVerifiedSwitch.through >= event.through)
  )
    return tab
  const state = event.state
  const modelEvidence =
    state.modelRole !== "fallback"
      ? stampedModelEvidence(state.model, event.scope, event.through)
      : undefined
  return {
    ...tab,
    selection: {
      phase: state.model ? "bound" : "fresh",
      through: event.through,
      ...(modelEvidence ? { modelEvidence } : {}),
    },
    firstVerifiedSwitch: undefined,
    currentModel: state.model ?? undefined,
    currentModelRole: state.modelRole,
    currentThinking: state.thinkingLevel,
    currentThinkingConfigured: state.configuredThinkingLevel,
    currentThinkingReset: state.thinkingReset,
    resumeThinkingUnconfirmed: undefined,
  }
}
