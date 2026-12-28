import { splitSelector } from "./ModelPicker"
import { stampedModelEvidence } from "./sessionModelSelection"
import type { PtyRuntimeEvent, TerminalTab } from "./types"

export type RuntimeEventFeedback =
  { kind: "fallback"; model: string } | { kind: "error"; message: string } | null

export function runtimeEventFeedback(event: PtyRuntimeEvent): RuntimeEventFeedback {
  if (event.kind === "retryFallbackApplied") {
    const selector = event.fallbackTo ?? event.model
    if (selector) {
      const modelSelector = splitSelector(selector).base
      return {
        kind: "fallback",
        model: modelSelector.split("/").at(-1) ?? modelSelector,
      }
    }
  }
  if (typeof event.errorMessage === "string" && event.errorMessage.trim().length > 0) {
    return { kind: "error", message: event.errorMessage }
  }
  return null
}

/**
 * Identity of a piece of runtime feedback, used to coalesce exact repeats.
 *
 * Retries emit the same feedback many times, but a different terminal, role,
 * fallback edge, or failure reason is a different incident and must stay
 * separate.
 */
export function runtimeFeedbackDedupeKey(
  event: PtyRuntimeEvent,
  feedback: NonNullable<RuntimeEventFeedback>,
): string {
  const scope = [event.terminalId, event.kind, event.modelRole ?? ""]

  if (feedback.kind === "fallback") {
    return JSON.stringify([
      "runtime-fallback",
      ...scope,
      event.fallbackRole ?? "",
      event.fallbackFrom ?? "",
      event.fallbackTo ?? event.model ?? "",
      feedback.model,
    ])
  }

  return JSON.stringify(["runtime-error", ...scope, feedback.message])
}

function providerFromSelector(selector: string | null | undefined): string | null {
  if (!selector) return null
  const base = splitSelector(selector).base
  const separator = base.indexOf("/")
  return separator > 0 ? base.slice(0, separator) : null
}

export function suppressTransientProxyError(
  pendingTerminals: Set<string>,
  event: PtyRuntimeEvent,
  currentModel: string | null | undefined,
  proxyProviders: readonly string[],
): boolean {
  const terminalId = event.terminalId
  const recovered =
    event.kind === "modelChange" ||
    event.kind === "retryFallbackApplied" ||
    (event.kind === "activity" && (event.activity === "thinking" || event.activity === "idle"))
  if (recovered) {
    pendingTerminals.delete(terminalId)
    return false
  }

  // Local PTY, watcher, and persistence failures are not proxy-account retries.
  const failed =
    event.kind === "modelError" || (event.kind === "activity" && event.activity === "error")
  if (!failed) return false

  const provider = providerFromSelector(event.model ?? currentModel)
  if (!provider || !proxyProviders.includes(provider)) {
    pendingTerminals.delete(terminalId)
    return false
  }
  if (pendingTerminals.has(terminalId)) return false
  pendingTerminals.add(terminalId)
  return true
}

export type PendingRuntimeTab = Pick<TerminalTab, "id"> &
  Partial<
    Pick<
      TerminalTab,
      | "selection"
      | "requiresLiveSelection"
      | "currentModel"
      | "currentModelRole"
      | "resumeModelUnconfirmed"
      | "resumeThinkingUnconfirmed"
      | "currentThinking"
      | "currentThinkingConfigured"
      | "currentThinkingReset"
      | "activity"
      | "completedResponseVersion"
      | "toolApprovalScope"
      | "toolApprovalPendingScope"
    >
  >

export function isWaitingForToolApproval(tab: TerminalTab): boolean {
  return (
    tab.status === "running" &&
    tab.toolApprovalScope !== undefined &&
    tab.toolApprovalPendingScope === tab.toolApprovalScope
  )
}

export function selectorFollows(event: PtyRuntimeEvent, through?: number, generation = 0) {
  const next = event.selectorGeneration ?? 0
  return (
    event.selectorThrough === undefined ||
    next > generation ||
    (next === generation && (through === undefined || event.selectorThrough > through))
  )
}

// A level is not evidence of a model. Keep the display hint separate from
// the live fields used to calculate relative terminal commands.
export function selectionAfterReceipt(
  previous: TerminalTab["selection"],
  receipt: NonNullable<TerminalTab["selection"]>,
  model: string | null | undefined,
  hasLevel: boolean,
): NonNullable<TerminalTab["selection"]> {
  if (!previous || receipt.phase !== "bound") return receipt
  if (!model) {
    const next = { ...previous, ...receipt, phase: previous.phase }
    // Receipt provenance is not inherited from saved/requested state.
    if (!receipt.modelEvidence) delete next.modelEvidence
    return next
  }
  const request = previous.requested
  return !hasLevel && request?.thinkingLevel && request.selector === model
    ? { ...receipt, requested: request }
    : receipt
}

export function applyRuntimeEventToTab<T extends PendingRuntimeTab>(
  tab: T,
  event: PtyRuntimeEvent,
): T {
  if (tab.id !== event.terminalId) return tab
  if (event.kind === "toolApprovalPending" || event.kind === "toolApprovalCleared") {
    const scope = event.toolApprovalScope
    if (
      scope === undefined ||
      (tab.toolApprovalScope !== undefined && tab.toolApprovalScope !== scope)
    )
      return tab
    if (event.kind === "toolApprovalCleared" && tab.toolApprovalPendingScope !== scope) return tab
    return { ...tab, toolApprovalPendingScope: event.kind === "toolApprovalPending" ? scope : null }
  }

  const selectorEvent =
    event.kind === "modelChange" ||
    event.kind === "thinkingLevelChange" ||
    event.kind === "retryFallbackApplied"
  if (
    selectorEvent &&
    (tab.selection?.phase === "changing" ||
      (tab.requiresLiveSelection &&
        (event.selectorThrough === undefined || event.toolApprovalScope === undefined)) ||
      (event.toolApprovalScope !== undefined &&
        tab.toolApprovalScope !== undefined &&
        tab.toolApprovalScope !== event.toolApprovalScope) ||
      !selectorFollows(event, tab.selection?.through, tab.selection?.generation))
  )
    return tab
  const scoped = !!tab.selection || event.selectorThrough !== undefined
  // A retry can report the default role even when its model is temporary.
  // Keep the incident, never feed this model or another model's effort into a command.
  const restored =
    event.kind === "modelChange" &&
    event.modelRole === "fallback" &&
    event.resolvedModelIsFallback === false
  const modelRole = restored ? "default" : event.modelRole
  const temporary =
    scoped &&
    (event.kind === "retryFallbackApplied" ||
      (event.kind === "modelChange" &&
        (event.resolvedModelIsFallback === true || modelRole === "fallback")) ||
      (event.kind === "thinkingLevelChange" && tab.selection?.phase === "temporary"))

  // A new journal generation cannot inherit either half of a live pair.
  // Keep the same rule for scoped events received before publication.
  const guarded =
    tab.requiresLiveSelection ||
    (tab.toolApprovalScope === undefined && event.selectorThrough !== undefined)
  const changedJournal =
    guarded &&
    selectorEvent &&
    ((tab.selection?.generation ?? 0) !== (event.selectorGeneration ?? 0) ||
      (tab.selection?.scope !== undefined && tab.selection.scope !== event.toolApprovalScope))
  const thinkingReset =
    event.kind === "thinkingLevelChange" &&
    event.thinkingLevel === null &&
    event.configuredThinkingLevel === null
  const previousEvidence = tab.selection?.modelEvidence
  const modelEvidence = temporary
    ? undefined
    : event.kind === "modelChange"
      ? stampedModelEvidence(
          event.model,
          event.toolApprovalScope,
          event.selectorThrough,
          event.selectorGeneration,
        )
      : event.kind === "thinkingLevelChange" &&
          !changedJournal &&
          previousEvidence?.selector === tab.currentModel &&
          (event.model === null || event.model === previousEvidence?.selector) &&
          previousEvidence?.scope === event.toolApprovalScope &&
          previousEvidence?.generation === (event.selectorGeneration ?? 0)
        ? previousEvidence
        : undefined
  return {
    ...tab,
    ...(selectorEvent && scoped
      ? {
          selection: selectionAfterReceipt(
            changedJournal ? undefined : tab.selection,
            {
              phase: temporary ? "temporary" : "bound",
              through: event.selectorThrough,
              generation: event.selectorGeneration,
              scope: event.toolApprovalScope,
              ...(modelEvidence ? { modelEvidence } : {}),
            },
            event.model ?? tab.currentModel,
            event.kind === "thinkingLevelChange",
          ),
        }
      : {}),
    currentModel: event.model ?? (changedJournal ? undefined : tab.currentModel),
    ...(event.model && tab.resumeModelUnconfirmed ? { resumeModelUnconfirmed: false } : {}),
    currentModelRole: temporary
      ? "fallback"
      : event.model === null
        ? changedJournal
          ? undefined
          : tab.currentModelRole
        : event.kind === "retryFallbackApplied"
          ? (event.fallbackRole ?? event.modelRole ?? tab.currentModelRole)
          : (modelRole ?? "default"),
    ...(event.kind === "thinkingLevelChange" ? { currentThinkingReset: thinkingReset } : {}),
    ...(event.kind === "thinkingLevelChange" &&
    !temporary &&
    event.selectorThrough !== undefined &&
    event.toolApprovalScope !== undefined &&
    (event.thinkingLevel != null || event.configuredThinkingLevel != null || thinkingReset)
      ? { resumeThinkingUnconfirmed: false }
      : {}),
    currentThinking: thinkingReset
      ? null
      : (event.thinkingLevel ?? (changedJournal ? null : tab.currentThinking)),
    currentThinkingConfigured: thinkingReset
      ? null
      : (event.configuredThinkingLevel ?? (changedJournal ? null : tab.currentThinkingConfigured)),
    ...(selectorEvent &&
    (temporary ||
      restored ||
      (event.kind === "modelChange" &&
        (tab.selection?.phase === "temporary" ||
          changedJournal ||
          (guarded && tab.currentModel !== event.model))))
      ? {
          currentThinking: undefined,
          currentThinkingConfigured: undefined,
          currentThinkingReset: undefined,
        }
      : {}),
    activity: event.activity ?? tab.activity,
    // A completion must survive thinking -> idle events batched into one React render.
    completedResponseVersion:
      event.activity === "idle" || event.activity === "error"
        ? (tab.completedResponseVersion ?? 0) + 1
        : tab.completedResponseVersion,
  }
}

/** Temporary launch state only. Bound unrelated orphan identities without retaining event arrays. */
export function rememberPendingRuntimeTab(
  pending: Map<string, PendingRuntimeTab>,
  event: PtyRuntimeEvent,
) {
  if (!pending.has(event.terminalId) && pending.size >= 64) {
    pending.delete(pending.keys().next().value!)
  }
  pending.set(
    event.terminalId,
    applyRuntimeEventToTab(pending.get(event.terminalId) ?? { id: event.terminalId }, event),
  )
}
