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
  const tentative = scoped?.configured
  const requested = tab.requestedStartupModel
  const chatModels = ompConfig.models.filter((model) => (model.kind ?? "chat") === "chat")
  const defaultSelector = ompConfig.roles.find((role) => role.role === "default")?.selector ?? ""
  const selector =
    scoped?.phase === "temporary"
      ? ""
      : (tab.currentModel ??
        tentative?.selector ??
        (scoped ? "" : (requested?.selector ?? defaultSelector)))
  const { model: selectedModel, base, thinking } = sessionModelSelection(chatModels, selector)
  const exact = !!selectedModel?.available && selectedModel.selector === selector
  const ambiguousSuffix =
    tentative &&
    chatModels.some(
      (candidate) =>
        candidate.selector.toLowerCase() ===
        (selector + ":" + tentative.thinkingLevel).toLowerCase(),
    )
  const baseModel = tentative && (!exact || ambiguousSuffix) ? "" : base
  const thinkingOptions = thinkingOptionsForModel(selectedModel)
  const reported = tab.currentThinkingConfigured ?? tab.currentThinking
  const preferredThinking =
    reported ??
    (scoped
      ? tentative?.thinkingLevel
      : ((!tab.currentModel ? requested?.thinkingLevel : null) ??
        thinking ??
        ompConfig.defaultThinkingLevel))
  const currentThinking = scoped
    ? (preferredThinking ?? null)
    : normalizeThinkingLevel(preferredThinking, thinkingOptions, ompConfig.defaultThinkingLevel)
  const resumeUnconfirmed = !!tab.resumeModelUnconfirmed
  const unconfirmedStartupPersistent =
    !scoped &&
    reported == null &&
    !tab.currentThinkingReset &&
    (preferredThinking === "persistent" ||
      (requested?.thinkingLevel ??
        sessionModelSelection(chatModels, defaultSelector).thinking ??
        ompConfig.defaultThinkingLevel) === "persistent")
  const thinkingUnconfirmed = !!(
    tab.currentThinkingReset ||
    unconfirmedStartupPersistent ||
    resumeUnconfirmed ||
    (!scoped && requested && reported == null && !requested.thinkingLevel) ||
    (scoped &&
      (!baseModel ||
        !exact ||
        !currentThinking ||
        selectedModel.reasoning === false ||
        !thinkingOptions.includes(currentThinking)))
  )
  const currentModel = resumeUnconfirmed ? null : baseModel || null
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
    sourceModel: currentModel,
    sourceThinking: thinkingUnconfirmed ? null : (tab.currentThinking ?? currentThinking),
    sourceConfigured: thinkingUnconfirmed ? null : (reported ?? currentThinking),
  }
}

export function clearSessionSelection(
  tab: TerminalTab,
  phase: "fresh" | "bound" | "changing",
): TerminalTab {
  return {
    ...tab,
    selection: { phase },
    firstVerifiedSwitch: undefined,
    currentModel: undefined,
    currentModelRole: undefined,
    currentThinking: undefined,
    currentThinkingConfigured: undefined,
    currentThinkingReset: undefined,
    ...(phase === "fresh"
      ? {}
      : {
          requestedStartupModel: undefined,
          startupPresetAutoSeen: undefined,
          resumeModelUnconfirmed: undefined,
        }),
  }
}

export function applySessionSelection(tab: TerminalTab, event: PtySelectionEvent): TerminalTab {
  if (
    tab.id !== event.terminalId ||
    tab.toolApprovalScope !== event.scope ||
    tab.status !== "running"
  )
    return tab
  if (event.kind === "invalidated") return clearSessionSelection(tab, "changing")
  if (event.kind === "configured") {
    if (
      tab.selection?.phase !== "waiting" ||
      tab.sessionPath !== null ||
      tab.switching ||
      tab.requestedStartupModel
    )
      return tab
    return {
      ...tab,
      selection: {
        phase: "configured",
        configured: { selector: event.model, thinkingLevel: event.thinking },
      },
    }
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
  return {
    ...tab,
    selection: { phase: "bound", through: event.through },
    firstVerifiedSwitch: undefined,
    currentModel: state.model ?? undefined,
    currentModelRole: state.modelRole,
    currentThinking: state.thinkingLevel,
    currentThinkingConfigured: state.configuredThinkingLevel,
    currentThinkingReset: state.thinkingReset,
  }
}
