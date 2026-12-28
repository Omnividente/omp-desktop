import {
  useSessionEffort,
  choiceAvailability,
  effortIdentity,
  nativeEffortKey,
} from "./useSessionEffort"
import { projectPresetEvidence } from "./ProjectLaunchPresetDialog"
import {
  type ChangeEvent,
  type MouseEvent,
  type SelectHTMLAttributes,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react"
import { Icon } from "./Icon"
import { normalizeThinkingLevel, thinkingOptionsForModel } from "./ModelPicker"
import { t, thinkingLevelLabel, type Lang } from "./i18n"
import { sessionControlSelection } from "./sessionModelSelection"
import { isWaitingForToolApproval } from "./runtimeEvents"
import type { RuntimeHealthStatus } from "./runtimeIncidents"
import type { OmpConfigSnapshot, TerminalTab } from "./types"
import type { SessionControlBlock, SessionEffortState } from "./api"

const blockMessages = {
  compaction: "liveBlockCompaction",
  retry: "liveBlockRetry",
  approval: "liveBlockApproval",
  transition: "liveBlockTransition",
  paused: "liveBlockPaused",
  policy: "liveBlockPolicy",
  fallback: "liveBlockFallback",
  journal: "liveBlockJournal",
  unsupported: "liveBlockUnsupported",
  busy: "liveBlockBusy",
  clear: "liveClearPending",
} as const satisfies Record<SessionControlBlock, string>

interface SessionControlsProps {
  tab: TerminalTab
  ompConfig: OmpConfigSnapshot | null
  lang: Lang
  otherProfile?: string | null
  effortLaunchBlocked?: boolean
  canSetEffortNow?: (tab: TerminalTab) => boolean
  runtimeStatus: RuntimeHealthStatus
  installingDesktopUpdate: boolean
  onFocusTerminal?: (tabId: string) => void
  onDiscardSwitchRecovery: (tabId: string) => void
  onSendSwitchRecovery: (tabId: string) => void
  onSwitch: (tabId: string, model: string, thinking: string | null) => void
  onTogglePrimaryProviderPin: (tabId: string, pinned: boolean) => void
}

type RuntimeSelect = "model" | "effort"
type FocusOwner = { identity: string; runtimeGeneration: number }

// Keep the native select replacement (and its stale-menu fence), but do not
// abandon keyboard focus when a confirmed reload refreshes the same owner.
function useRuntimeSelectFocus(
  processId: number | null,
  state: SessionEffortState | null,
  ready: boolean,
  awaitingReadback: boolean,
) {
  const nodes = useRef<Record<RuntimeSelect, HTMLSelectElement | null>>({
    model: null,
    effort: null,
  })
  const committed = useRef<FocusOwner | null>(null)
  const lost = useRef<{
    kind: RuntimeSelect
    node: HTMLSelectElement
    owner: FocusOwner
    deadline: number
  } | null>(null)
  const leaving = useRef<HTMLSelectElement | null>(null)

  const listeners = useRef<Record<RuntimeSelect, (() => void) | null>>({
    model: null,
    effort: null,
  })
  const watching = useRef<{
    node: HTMLSelectElement
    sync: () => void
    dispose: () => void
  } | null>(null)
  const stopWatching = useCallback((node?: HTMLSelectElement) => {
    const current = watching.current
    if (current && (!node || current.node === node)) {
      watching.current = null
      current.dispose()
    }
  }, [])

  // Only an actually focused native select observes outside pointer intent.
  // A GTK popup can temporarily blur the window without leaving the select.
  const watch = useCallback(
    (node: HTMLSelectElement) => {
      if (watching.current?.node === node) {
        watching.current.sync()
        return
      }
      stopWatching()
      const doc = node.ownerDocument
      if (!node.isConnected || doc.activeElement !== node) return
      const win = doc.defaultView
      let listening = false
      let suspended = false
      const pointer = (event: Event) => {
        if (doc.activeElement !== node || !node.isConnected) {
          stopWatching(node)
          return
        }
        leaving.current = event.target instanceof Node && node.contains(event.target) ? null : node
      }
      const sync = () => {
        const shouldListen =
          !suspended &&
          node.isConnected &&
          doc.activeElement === node &&
          doc.hasFocus() &&
          !doc.hidden
        if (shouldListen === listening) return
        listening = shouldListen
        if (listening) doc.addEventListener("pointerdown", pointer, true)
        else doc.removeEventListener("pointerdown", pointer, true)
      }
      const blur = () => {
        suspended = true
        sync()
      }
      const focus = () => {
        suspended = false
        if (doc.activeElement !== node || !node.isConnected) stopWatching(node)
        else sync()
      }
      const dispose = () => {
        if (listening) doc.removeEventListener("pointerdown", pointer, true)
        win?.removeEventListener("blur", blur)
        win?.removeEventListener("focus", focus)
        doc.removeEventListener("visibilitychange", sync)
      }
      watching.current = { node, sync, dispose }
      win?.addEventListener("blur", blur)
      win?.addEventListener("focus", focus)
      doc.addEventListener("visibilitychange", sync)
      sync()
    },
    [stopWatching],
  )

  // A stable callback ref detaches before the keyed DOM node is removed.
  // Read the previous committed owner, never a speculative render's state.
  const attach = useCallback(
    (kind: RuntimeSelect, node: HTMLSelectElement | null) => {
      const old = nodes.current[kind]
      if (old && old !== node) {
        const doc = old.ownerDocument
        if (
          !node &&
          committed.current &&
          old.isConnected &&
          doc.hasFocus() &&
          !doc.hidden &&
          doc.activeElement === old &&
          leaving.current !== old
        )
          lost.current = {
            kind,
            node: old,
            owner: committed.current,
            deadline: performance.now() + 7000,
          }
        stopWatching(old)
        listeners.current[kind]?.()
        listeners.current[kind] = null
        if (leaving.current === old) leaving.current = null
      }
      nodes.current[kind] = node
      if (!node || node === old) return

      const doc = node.ownerDocument
      const focused = () => {
        leaving.current = null
        watch(node)
      }
      const blurred = (event: FocusEvent) => {
        if (event.relatedTarget !== null || doc.activeElement !== node) stopWatching(node)
        else
          // Some engines update activeElement after a null-target blur.
          queueMicrotask(() => {
            if (!node.isConnected || doc.activeElement !== node) stopWatching(node)
          })
      }
      const key = (event: KeyboardEvent) => {
        if (doc.activeElement !== node) return
        if (event.key === "Tab") leaving.current = node
        else if (event.isTrusted && !event.repeat) leaving.current = null
      }
      node.addEventListener("focus", focused)
      node.addEventListener("blur", blurred)
      node.addEventListener("keydown", key, true)
      listeners.current[kind] = () => {
        node.removeEventListener("focus", focused)
        node.removeEventListener("blur", blurred)
        node.removeEventListener("keydown", key, true)
      }
      if (doc.activeElement === node) watch(node)
    },
    [stopWatching, watch],
  )
  const model = useCallback((node: HTMLSelectElement | null) => attach("model", node), [attach])
  const effort = useCallback((node: HTMLSelectElement | null) => attach("effort", node), [attach])

  useLayoutEffect(
    () => () => {
      stopWatching()
      lost.current = null
      leaving.current = null
      committed.current = null
    },
    [stopWatching],
  )

  // A poll can land between reload shutdown and the replacement registration.
  // Retain only focus intent for the next poll, never a choice or write authority.
  useLayoutEffect(() => {
    if (!awaitingReadback || !lost.current) return
    const doc = lost.current.node.ownerDocument
    const cancel = () => {
      lost.current = null
    }
    const events = [
      "pointerdown",
      "click",
      "keydown",
      "beforeinput",
      "input",
      "wheel",
      "focusin",
      "visibilitychange",
    ] as const
    for (const event of events) doc.addEventListener(event, cancel, true)
    doc.defaultView?.addEventListener("blur", cancel)
    const expiry = setTimeout(cancel, lost.current.deadline - performance.now())
    return () => {
      clearTimeout(expiry)
      for (const event of events) doc.removeEventListener(event, cancel, true)
      doc.defaultView?.removeEventListener("blur", cancel)
    }
  }, [awaitingReadback])

  useLayoutEffect(() => {
    const active = [nodes.current.model, nodes.current.effort].find(
      (node) => node && node.ownerDocument.activeElement === node,
    )
    if (active) watch(active)
    else stopWatching()
    const previous = lost.current
    if (!awaitingReadback) lost.current = null
    const owner =
      processId && state
        ? {
            identity: JSON.stringify([
              processId,
              state.terminalId,
              state.scope,
              state.generation,
              state.sessionId,
              state.sessionPath,
              state.boundSessionPath,
              state.provider,
              state.modelId,
            ]),
            runtimeGeneration: state.runtimeGeneration,
          }
        : null
    committed.current = owner
    if (
      !previous ||
      performance.now() >= previous.deadline ||
      !owner ||
      !state ||
      !ready ||
      owner.identity !== previous.owner.identity ||
      owner.runtimeGeneration <= previous.owner.runtimeGeneration ||
      previous.node.isConnected ||
      !(previous.kind === "model" ? state.canSetModel : state.canSet)
    )
      return

    const next = nodes.current[previous.kind]
    if (
      !next ||
      !next.isConnected ||
      next.disabled ||
      next.getAttribute("aria-disabled") === "true"
    )
      return
    const doc = next.ownerDocument
    if (
      doc === previous.node.ownerDocument &&
      doc.hasFocus() &&
      !doc.hidden &&
      (doc.activeElement === doc.body || doc.activeElement === doc.documentElement)
    )
      next.focus({ preventScroll: true })
  })

  return { model, effort }
}

export function SessionControls({
  tab,
  ompConfig,
  otherProfile,
  effortLaunchBlocked = false,
  canSetEffortNow,
  lang,
  onDiscardSwitchRecovery,
  onFocusTerminal,
  onSendSwitchRecovery,
  runtimeStatus,
  installingDesktopUpdate,
  onSwitch,
  onTogglePrimaryProviderPin,
}: SessionControlsProps) {
  const [modelQuery, setModelQuery] = useState("")
  const [modelSearchOpen, setModelSearchOpen] = useState(false)
  const modelSearchId = useId()
  const modelIdentityId = useId()
  const startupRequestId = useId()
  const manualEffortHintId = useId()
  const focusOnEnterRelease = useRef<string | null>(null)
  const startupPendingId = useId()
  const modelControlRef = useRef<HTMLDivElement>(null)
  const modelSearchRef = useRef<HTMLInputElement>(null)
  const modelSearchButtonRef = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    setModelQuery("")
    setModelSearchOpen(false)
  }, [tab.id])
  useLayoutEffect(() => {
    if (modelSearchOpen) modelSearchRef.current?.focus({ preventScroll: true })
  }, [modelSearchOpen])
  useEffect(() => {
    if (!modelSearchOpen) return
    const dismissOutsideSearch = (event: PointerEvent) => {
      if (event.target instanceof Node && !modelControlRef.current?.contains(event.target)) {
        setModelQuery("")
        setModelSearchOpen(false)
      }
    }
    document.addEventListener("pointerdown", dismissOutsideSearch)
    return () => document.removeEventListener("pointerdown", dismissOutsideSearch)
  }, [modelSearchOpen])
  const controlsRef = useRef<HTMLDivElement>(null)
  const providerPinRef = useRef<HTMLButtonElement>(null)
  const pinFocusRequestedRef = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (pinFocusRequestedRef.current === null) return
    if (pinFocusRequestedRef.current !== tab.sessionPath) {
      pinFocusRequestedRef.current = null
      return
    }
    const controls = controlsRef.current
    const pin = providerPinRef.current
    if (!controls || !pin) {
      pinFocusRequestedRef.current = null
      return
    }
    const active = document.activeElement
    if (tab.primaryProviderPinPending) {
      if (active === pin || active === document.body) controls.focus({ preventScroll: true })
      else if (active !== controls) pinFocusRequestedRef.current = null
    } else {
      pinFocusRequestedRef.current = null
      if (active === controls) pin.focus({ preventScroll: true })
    }
  })
  const bridge = tab.effortBridge === true
  const readBlocked =
    effortLaunchBlocked ||
    installingDesktopUpdate ||
    !!otherProfile ||
    tab.activity === "error" ||
    runtimeStatus === "error" ||
    tab.switching ||
    !!tab.switchRecovery ||
    tab.primaryProviderPinPending ||
    tab.selection?.phase === "changing"
  const effortBusy =
    readBlocked ||
    runtimeStatus !== "normal" ||
    isWaitingForToolApproval(tab) ||
    tab.currentModelRole === "fallback" ||
    tab.selection?.phase === "temporary"
  const effort = useSessionEffort(
    tab,
    bridge && !readBlocked && !!ompConfig && tab.status === "running" && tab.kind === "agent",
    effortBusy,
  )
  const live = effort.view?.state ?? effort.view?.preview ?? null
  const settingEffort = effort.view?.status === "setting"
  const settingModel = effort.view?.status === "settingModel"
  const writing = settingEffort || settingModel
  const refreshingEffort = effort.view?.status === "refreshing"
  const runtimeFocus = useRuntimeSelectFocus(
    tab.processId,
    bridge && (effort.view?.status === "ready" || effort.view?.status === "refreshing")
      ? effort.view.state
      : null,
    effort.view?.status === "ready",
    (effort.view?.status === "unavailable" || effort.view?.status === "busy") &&
      !effort.view.rejected,
  )
  const liveModel = live && `${live.provider}/${live.modelId}`
  const liveHintId = useId()
  const modelHintId = useId()
  // The queued native choice must check the current UI authority again after
  // its focus-return read, not only the props from the original DOM event.
  const writeGuard = useRef<(selector?: string) => boolean>(() => false)
  useLayoutEffect(() => {
    writeGuard.current = (selector) => {
      if (
        !bridge ||
        effortBusy ||
        !ompConfig ||
        tab.status !== "running" ||
        tab.kind !== "agent" ||
        (canSetEffortNow && !canSetEffortNow(tab))
      )
        return false
      if (!selector) return true
      const rows = ompConfig.models.filter(
        (model) => (model.kind ?? "chat") === "chat" && model.selector === selector,
      )
      return (
        rows.length === 1 && rows[0].available && selector === rows[0].provider + "/" + rows[0].id
      )
    }
    return () => {
      writeGuard.current = () => false
    }
  })
  if (!ompConfig || tab.status !== "running" || tab.kind !== "agent") return null
  if (otherProfile) {
    return (
      <span className="session-controls" role="status">
        {t(lang, "resumeOtherProfile").replace("{profile}", () => otherProfile)}
      </span>
    )
  }

  const requested = tab.requestedStartupModel
  const {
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
  } = sessionControlSelection(tab, ompConfig)
  const displayModel = bridge ? (liveModel ?? "") : baseModel
  const liveCatalogModel = live
    ? chatModels.find(
        (model) =>
          model.selector === liveModel &&
          model.provider === live.provider &&
          model.id === live.modelId,
      )
    : undefined
  const saved = tab.selection?.saved
  const savedModel =
    saved && (chatModels.find((model) => model.selector === saved.model)?.name ?? saved.model)
  const savedLevel = saved?.configuredThinkingLevel ?? saved?.thinkingLevel
  const modelUnconfirmed =
    resumeUnconfirmed ||
    unconfirmedStartupPersistent ||
    ((requested || tab.selection?.requested) && !tab.currentModel)
  const modelLabel = (name: string) =>
    !bridge && modelUnconfirmed
      ? t(lang, "requestedSessionModel").replace("{model}", () => name)
      : name
  const modelTitle = t(
    lang,
    bridge
      ? "sessionModel"
      : modelUnconfirmed
        ? "requestedSessionModelHint"
        : savedModel
          ? "sessionDetailsModel"
          : "sessionModel",
  )
  // A grouped native select hides the provider in its closed value. Only a
  // live snapshot or a stamped journal observation can disambiguate it.
  const modelEvidence = tab.selection?.modelEvidence
  const stampedModel =
    tab.selection?.phase === "bound" &&
    modelEvidence?.selector === tab.currentModel &&
    modelEvidence?.scope === tab.toolApprovalScope &&
    modelEvidence?.generation === (tab.selection.generation ?? 0) &&
    tab.currentModelRole !== "fallback" &&
    tab.selection.through !== undefined &&
    Number.isSafeInteger(tab.selection.through) &&
    tab.selection.through > 0 &&
    tab.sessionPath !== null &&
    !modelUnconfirmed &&
    !tab.switching &&
    !tab.primaryProviderPinPending &&
    !tab.switchRecovery &&
    selectedModel?.selector === tab.currentModel &&
    selectedModel?.provider &&
    selectedModel.selector.startsWith(`${selectedModel.provider}/`)
      ? selectedModel
      : undefined
  const confirmedModel = bridge ? liveCatalogModel : stampedModel
  const sharedName = confirmedModel?.name.normalize("NFC")
  const disambiguatedModel =
    confirmedModel &&
    chatModels.some(
      (model) =>
        model.provider &&
        model.provider.toLowerCase() !== confirmedModel.provider.toLowerCase() &&
        model.name.normalize("NFC") === sharedName,
    )
      ? confirmedModel
      : undefined
  const requestedLevel =
    tab.selection?.requested?.thinkingLevel ??
    (tab.selection?.phase === "fresh" ? requested?.thinkingLevel : null)
  const scopedUnconfirmed = !!tab.selection && thinkingUnconfirmed

  const normalizedQuery = modelQuery.trim().normalize("NFC").toLocaleLowerCase()
  const matchingModels = normalizedQuery
    ? chatModels.filter((model) =>
        [model.name, model.provider, model.id, model.selector]
          .join(" ")
          .normalize("NFC")
          .toLocaleLowerCase()
          .includes(normalizedQuery),
      )
    : chatModels
  const modelsByProvider = matchingModels.reduce<Record<string, typeof chatModels>>(
    (providers, model) => {
      const provider = model.provider || "unknown"
      ;(providers[provider] ??= []).push(model)
      return providers
    },
    Object.create(null),
  )

  const recoveryPending = tab.switchRecovery !== null
  const selectable = effort.view?.state
  const modelChoice = selectable && choiceAvailability(selectable, "model")
  const effortChoice = selectable && choiceAvailability(selectable, "effort")
  const liveEffortDisabled =
    effortBusy || settingModel || !effortChoice || effortChoice.mode === "blocked"
  const modelControlsDisabled = bridge
    ? effortBusy || !modelChoice || modelChoice.mode === "blocked" || settingEffort
    : tab.selection?.phase === "changing" ||
      tab.switching ||
      tab.primaryProviderPinPending ||
      recoveryPending ||
      unconfirmedStartupPersistent
  const searchDisabled = modelControlsDisabled || settingModel || refreshingEffort
  const closeModelSearch = () => {
    setModelQuery("")
    setModelSearchOpen(false)
  }
  const switchSelection = (model: string, thinking: string | null) => {
    if (bridge || !model || modelControlsDisabled) return
    onSwitch(tab.id, model, thinking)
  }

  const handleModelChange = (event: ChangeEvent<HTMLSelectElement>) => {
    const nextBase = event.target.value
    if (modelControlsDisabled || writing || nextBase === displayModel) return
    // The select supplies an exact catalog value, never a bare-ID alias.
    const candidates = chatModels.filter((model) => model.selector === nextBase)
    if (candidates.length !== 1 || !candidates[0].available) return
    const nextModel = candidates[0]
    if (bridge) {
      if (live && nextModel.provider && nextModel.id)
        effort.set(
          live,
          { kind: "model", provider: nextModel.provider, modelId: nextModel.id },
          {
            element: event.currentTarget,
            trusted: event.nativeEvent.isTrusted,
            canSet: () => writeGuard.current(nextBase),
          },
        )
      return
    }
    const nextOptions = thinkingOptionsForModel(nextModel)
    if (
      thinkingUnconfirmed ||
      (preferredThinking === "persistent" && !nextOptions.includes("persistent"))
    ) {
      switchSelection(nextModel.selector, null)
      return
    }
    const nextThinking = normalizeThinkingLevel(
      currentThinking,
      nextOptions,
      ompConfig.defaultThinkingLevel,
    )
    switchSelection(nextModel.selector, nextThinking)
  }

  const handleThinkingChange = (event: ChangeEvent<HTMLSelectElement>) => {
    const nextThinking = event.target.value
    if (bridge) {
      if (live && !liveEffortDisabled && !writing)
        effort.set(
          live,
          { kind: "effort", level: nextThinking },
          {
            element: event.currentTarget,
            trusted: event.nativeEvent.isTrusted,
            canSet: () => writeGuard.current(),
          },
        )
      return
    }
    if (
      thinkingUnconfirmed ||
      nextThinking === currentThinking ||
      !thinkingOptions.includes(nextThinking)
    ) {
      return
    }
    switchSelection(baseModel, nextThinking)
  }

  // Native dropdowns can temporarily take window focus. Keep their exact
  // node enabled during revalidation; suppress new input, not a held choice.
  const nativeEvents = (kind: "model" | "effort"): SelectHTMLAttributes<HTMLSelectElement> => {
    const press = (event: MouseEvent<HTMLSelectElement>) => {
      if (writing || refreshingEffort) event.preventDefault()
      else if (live && event.button === 0 && event.nativeEvent.isTrusted && writeGuard.current())
        effort.beginNative(live, event.currentTarget, true, kind)
    }
    return {
      "aria-disabled": writing || undefined,
      onKeyDown(event) {
        if (event.key === "Escape" || event.key === "Tab") effort.cancelNative(event.currentTarget)
        if (
          event.key !== "Tab" &&
          (writing || event.repeat || (refreshingEffort && event.key !== "Escape"))
        ) {
          event.preventDefault()
          event.stopPropagation()
          return
        }
        if (live && !refreshingEffort && event.nativeEvent.isTrusted && writeGuard.current()) {
          const opens = nativeEffortKey(event.nativeEvent, event.currentTarget)
          if (opens !== null) effort.beginNative(live, event.currentTarget, opens, kind)
        }
      },
      onPointerDown: press,
      onMouseDown: press,
      onPointerCancel: (event) => effort.cancelNative(event.currentTarget),
      onPointerUp: (event) => effort.endNative(event.currentTarget, event.type),
      onMouseUp: (event) => effort.endNative(event.currentTarget, event.type),
      onKeyUp: (event) => effort.endNative(event.currentTarget, event.type),
      onBlur(event) {
        if (
          event.relatedTarget !== null ||
          (document.hasFocus() && document.activeElement !== event.currentTarget)
        )
          effort.cancelNative(event.currentTarget)
      },
    }
  }

  const providerPinAction = t(
    lang,
    tab.primaryProviderPinned ? "unpinPrimaryProvider" : "pinPrimaryProvider",
  )
  const providerPinState = t(
    lang,
    tab.primaryProviderPinned ? "primaryProviderPinOn" : "primaryProviderPinOff",
  )
  const startupEvidence = projectPresetEvidence(tab)
  // selectedModel may come from the request or catalog default, not the live terminal.
  const exactCurrentModel = selectedModel?.selector === tab.currentModel ? selectedModel : null
  const offerManualEffort =
    !bridge &&
    !!onFocusTerminal &&
    thinkingUnconfirmed &&
    !!tab.processId &&
    !!tab.sessionPath &&
    (!exactCurrentModel ||
      (exactCurrentModel.available &&
        exactCurrentModel.reasoning === true &&
        thinkingOptions.length > 0)) &&
    !installingDesktopUpdate &&
    !startupEvidence.pending &&
    !tab.switching &&
    !tab.primaryProviderPinPending &&
    !recoveryPending &&
    tab.selection?.phase !== "changing" &&
    tab.selection?.phase !== "temporary" &&
    tab.currentModelRole !== "fallback" &&
    tab.activity === "idle" &&
    runtimeStatus === "normal" &&
    !isWaitingForToolApproval(tab)
  const providerPinTitle = startupEvidence.pending
    ? t(lang, "projectLaunchPresetPinPending")
    : awaitingLiveSelection
      ? t(lang, "awaitingSessionModel")
      : resumeUnconfirmed
        ? t(lang, "requestedSessionModelHint")
        : tab.sessionPath
          ? tab.activity === "thinking"
            ? t(lang, "primaryProviderPinBusy")
            : providerPinAction
          : t(lang, "primaryProviderPinNotReady")

  const showFallback =
    runtimeStatus === "fallback" && !tab.switching && !tab.primaryProviderPinPending
  let startupMessage = ""
  let requestedPairPending = false
  if (requested) {
    if (startupEvidence.differentModel && tab.currentModel) {
      const actual = tab.currentModel
      startupMessage = t(lang, "projectLaunchPresetDifferentModel").replace(
        /\{(requested|actual)\}/g,
        (_, tag) => (tag === "requested" ? requested.selector : actual),
      )
    } else if (startupEvidence.differentThinking && requested.thinkingLevel) {
      const wanted = thinkingLevelLabel(lang, requested.thinkingLevel)
      const actual = thinkingLevelLabel(lang, startupEvidence.differentThinking)
      startupMessage = t(lang, "projectLaunchPresetDifferentThinking").replace(
        /\{(requested|actual)\}/g,
        (_, tag) => (tag === "requested" ? wanted : actual),
      )
    } else if (startupEvidence.pending) {
      startupMessage = t(lang, "projectLaunchPresetRequested").replace(
        "{model}",
        () => requested.selector,
      )
      if (requested.thinkingLevel) {
        requestedPairPending = true
        startupMessage += ` · ${thinkingLevelLabel(lang, requested.thinkingLevel)}`
      }
    }
  }
  const resumeRequest = tab.selection?.requested
  if (!requested && resumeRequest && tab.requiresLiveSelection && thinkingUnconfirmed) {
    startupMessage = t(lang, "projectLaunchPresetRequested").replace(
      "{model}",
      () => resumeRequest.selector,
    )
    if (resumeRequest.thinkingLevel)
      startupMessage += ` · ${thinkingLevelLabel(lang, resumeRequest.thinkingLevel)}`
    requestedPairPending = true
  }
  const startupPending =
    !live &&
    scopedUnconfirmed &&
    (tab.selection?.phase === "waiting" || tab.selection?.phase === "fresh") &&
    !requested &&
    !tab.requiresLiveSelection &&
    !resumeUnconfirmed &&
    !tab.resumeThinkingUnconfirmed &&
    !tab.currentModel &&
    !tab.switching &&
    !tab.primaryProviderPinPending &&
    !recoveryPending &&
    !installingDesktopUpdate &&
    runtimeStatus === "normal" &&
    tab.activity !== "error"
  const savedPreview =
    !bridge && saved?.model && !tab.currentModel && !startupMessage
      ? `${t(lang, "sessionDetailsModel")}: ${saved.model}${savedLevel ? ` · ${thinkingLevelLabel(lang, savedLevel)}` : ""}`
      : ""
  const statusMessage = tab.primaryProviderPinPending
    ? t(lang, "restartingSession")
    : tab.switching
      ? t(lang, "switchingSession")
      : showFallback
        ? t(lang, "fallbackActive")
        : startupPending
          ? t(lang, "freshSelectionPending")
          : live
            ? ""
            : startupMessage || savedPreview
  const showRequestedPair = requestedPairPending && statusMessage === startupMessage
  const queued = effort.view?.queued
  const queuedValue =
    queued?.kind === "model"
      ? queued.provider + "/" + queued.modelId
      : queued && thinkingLevelLabel(lang, queued.level)
  const localBlock = isWaitingForToolApproval(tab)
    ? "approval"
    : tab.selection?.phase === "temporary" || tab.currentModelRole === "fallback"
      ? "fallback"
      : tab.selection?.phase === "changing"
        ? "transition"
        : null
  const reason = (block: SessionControlBlock | "unavailable" | null | undefined) =>
    block && block !== "unavailable" ? t(lang, blockMessages[block]) : ""
  const modelReason = reason(localBlock ?? modelChoice?.reason)
  const effortReason = reason(localBlock ?? effortChoice?.reason)
  const visibleReason =
    !writing && !refreshingEffort && !live?.clearPending && !showFallback && !effort.view?.rejected
      ? modelReason || (live?.supportedLevels.length ? effortReason : "")
      : ""
  const clearEffortHint =
    live?.clearPending && !live.canSet && live.supportedLevels.length
      ? t(lang, "liveClearEffortPending")
      : ""
  const liveHint =
    clearEffortHint ||
    (!writing && live?.supportedLevels.length && effortReason) ||
    (effortBusy || settingModel
      ? t(lang, settingModel ? "liveModelSetting" : "liveEffortBusy")
      : settingEffort
        ? t(lang, "liveEffortSetting")
        : refreshingEffort
          ? t(lang, "liveEffortLoading")
          : !live
            ? t(
                lang,
                effort.view?.status === "unavailable"
                  ? "liveEffortUnavailable"
                  : "liveEffortLoading",
              )
            : !live.supportedLevels.length
              ? t(lang, "thinkingUnavailable")
              : !live.canSet
                ? t(lang, "liveEffortBusy") +
                  (effort.view?.status === "ready"
                    ? " " + t(lang, "liveEffortStillUnavailable")
                    : "")
                : t(lang, "liveEffortEffective").replace("{level}", () =>
                    live.effectiveLevel
                      ? thinkingLevelLabel(lang, live.effectiveLevel)
                      : t(lang, "thinkingUnconfirmed"),
                  ))
  const clearHint = live?.clearPending ? t(lang, "liveClearPending") : ""
  const modelRejected = effort.view?.rejected === "model"
  const modelStatus = modelRejected
    ? t(lang, "liveModelRejected")
    : writing
      ? t(lang, settingModel ? "liveModelSetting" : "liveEffortSetting")
      : effortBusy || (live && !live.canSetModel)
        ? t(lang, "liveModelBusy") +
          (!effortBusy && effort.view?.status === "ready"
            ? " " + t(lang, "liveModelStillUnavailable")
            : "")
        : !live || refreshingEffort
          ? t(
              lang,
              effort.view?.status === "unavailable" ? "liveModelUnavailable" : "liveEffortLoading",
            )
          : ""
  const modelHint = clearHint || (!modelRejected && !writing && modelReason) || modelStatus
  const liveDescription =
    (effort.view?.rejected === "effort" ? t(lang, "liveEffortRejected") + " " : "") + liveHint
  // A concrete depth may be the result of Auto. Keep the empty option so
  // choosing that same depth still explicitly sets it for the session.
  const liveEffortLabel = !live
    ? t(lang, "thinkingUnconfirmed")
    : live.configuredLevel
      ? thinkingLevelLabel(lang, live.configuredLevel)
      : !live.supportedLevels.length
        ? t(lang, "thinkingUnavailable")
        : live.effectiveLevel
          ? t(lang, "liveEffortCurrent").replace(
              "{level}",
              thinkingLevelLabel(lang, live.effectiveLevel),
            )
          : t(lang, "liveEffortChoose")

  return (
    <>
      <div
        aria-busy={
          writing ||
          refreshingEffort ||
          tab.switching ||
          tab.primaryProviderPinPending ||
          recoveryPending
        }
        aria-describedby={showRequestedPair ? startupRequestId : undefined}
        className="session-controls"
        aria-label={tab.label}
        ref={controlsRef}
        role="group"
        tabIndex={-1}
      >
        <div
          className="session-model-control"
          onBlur={(event) => {
            const next = event.relatedTarget
            if (next instanceof Node && !event.currentTarget.contains(next)) closeModelSearch()
          }}
          onKeyDown={(event) => {
            if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229)
              return
            if (event.key === "Escape" && modelSearchOpen) {
              event.preventDefault()
              event.stopPropagation()
              closeModelSearch()
              modelSearchButtonRef.current?.focus({ preventScroll: true })
            }
          }}
          ref={modelControlRef}
        >
          {modelSearchOpen && (
            <div className="session-model-search-panel" id={modelSearchId}>
              <input
                aria-label={t(lang, "searchModels")}
                className="session-model-search"
                disabled={searchDisabled}
                onChange={(event) => setModelQuery(event.target.value)}
                placeholder={t(lang, "searchModelsPlaceholder")}
                ref={modelSearchRef}
                type="search"
                value={modelQuery}
              />
              {normalizedQuery && matchingModels.length === 0 && (
                <span className="session-model-search-empty" role="status">
                  {t(lang, "noModelsFound")}
                </span>
              )}
            </div>
          )}
          <div className="session-model-choice">
            <select
              key={bridge ? (effort.view?.modelKey ?? "unbound") : "journal"}
              ref={bridge ? runtimeFocus.model : undefined}
              {...(bridge ? nativeEvents("model") : undefined)}
              aria-describedby={
                [
                  startupPending && startupPendingId,
                  disambiguatedModel && modelIdentityId,
                  bridge && modelHint && modelHintId,
                ]
                  .filter(Boolean)
                  .join(" ") || undefined
              }
              aria-label={modelTitle}
              className="session-model-select"
              disabled={modelControlsDisabled}
              onChange={handleModelChange}
              title={[
                liveModel || disambiguatedModel
                  ? modelTitle + ": " + (liveModel || disambiguatedModel?.selector)
                  : modelTitle,
                bridge && modelHint,
              ]
                .filter(Boolean)
                .join(". ")}
              value={displayModel}
            >
              {(bridge || tab.selection) && !displayModel && (
                <option disabled value="">
                  {!bridge && savedModel
                    ? t(lang, "savedSessionModelPreview").replace("{model}", () => savedModel)
                    : t(lang, "awaitingSessionModel")}
                </option>
              )}
              {liveModel && !matchingModels.some((model) => model.selector === liveModel) && (
                <option value={liveModel}>{liveCatalogModel?.name ?? liveModel}</option>
              )}
              {!bridge &&
                baseModel &&
                (!selectedModel || !matchingModels.includes(selectedModel)) && (
                  <option value={baseModel}>
                    {modelLabel(selectedModel ? `${selectedModel.name} (${baseModel})` : baseModel)}
                  </option>
                )}
              {matchingModels.length === 0 && normalizedQuery && (
                <option disabled value="">
                  {t(lang, "noModelsFound")}
                </option>
              )}
              {Object.entries(modelsByProvider).map(([provider, models]) => (
                <optgroup label={provider} key={provider}>
                  {models.map((model) => {
                    const selector = model.selector
                    return (
                      <option disabled={!model.available} key={model.selector} value={selector}>
                        {selector === baseModel ? modelLabel(model.name) : model.name}
                      </option>
                    )
                  })}
                </optgroup>
              ))}
            </select>
            <button
              aria-controls={modelSearchId}
              aria-expanded={modelSearchOpen}
              aria-label={t(lang, modelSearchOpen ? "closeModelSearch" : "searchModels")}
              className="session-model-search-toggle"
              disabled={searchDisabled}
              onClick={() => {
                if (modelSearchOpen) closeModelSearch()
                else setModelSearchOpen(true)
              }}
              ref={modelSearchButtonRef}
              title={t(lang, modelSearchOpen ? "closeModelSearch" : "searchModels")}
              type="button"
            >
              <Icon name={modelSearchOpen ? "close" : "search"} size={13} />
            </button>
          </div>
          {disambiguatedModel && (
            <>
              <bdi aria-hidden="true" className="session-model-provider">
                {disambiguatedModel.provider}
              </bdi>
              <span className="sr-only" id={modelIdentityId}>
                {t(lang, "modelPassportSelector")}: {disambiguatedModel.selector}
              </span>
            </>
          )}
        </div>
        {bridge ? (
          <>
            <div
              className="session-live-effort-control"
              data-disabled={liveEffortDisabled || settingEffort}
            >
              <select
                key={
                  effort.view?.state
                    ? effortIdentity(effort.view.state) + ":" + effort.view.modelKey
                    : "unbound"
                }
                ref={runtimeFocus.effort}
                aria-describedby={liveHintId}
                aria-label={t(lang, "sessionThinking")}
                className="session-thinking-select"
                {...nativeEvents("effort")}
                disabled={liveEffortDisabled}
                onChange={handleThinkingChange}
                title={liveDescription}
                value={live?.configuredLevel ?? ""}
              >
                {!live?.configuredLevel && (
                  <option disabled value="">
                    {liveEffortLabel}
                  </option>
                )}
                {live?.configuredLevel && !live.supportedLevels.includes(live.configuredLevel) && (
                  <option disabled value={live.configuredLevel}>
                    {liveEffortLabel}
                  </option>
                )}
                {live?.supportedLevels.map((level) => (
                  <option key={level} value={level}>
                    {thinkingLevelLabel(lang, level)}
                  </option>
                ))}
              </select>
              {/* WebKitGTK can retain a previous native collapsed select caption
                  even after the controlled value and selected option agree.
                  Paint the same confirmed label independently; the native
                  select still owns all focus, accessibility and popup input. */}
              <span aria-hidden="true" className="session-live-effort-value">
                <span>{liveEffortLabel}</span>
                <Icon name="chevron" size={13} />
              </span>
            </div>
            {queuedValue ? (
              <div className="session-queued-choice">
                <span className="session-live-effort-hint" role="status">
                  {t(
                    lang,
                    queued?.kind === "model" ? "liveQueuedModel" : "liveQueuedEffort",
                  ).replace("{value}", () => queuedValue)}
                </span>
                <button className="button secondary" type="button" onClick={effort.cancelQueued}>
                  {t(lang, "liveCancelChoice")}
                </button>
              </div>
            ) : visibleReason ? (
              <span className="session-live-effort-hint" aria-hidden="true">
                {visibleReason}
              </span>
            ) : null}
            <span
              className={modelRejected || clearHint ? "session-live-effort-hint" : "sr-only"}
              id={clearEffortHint ? undefined : modelHintId}
              role="status"
            >
              {clearEffortHint ? (
                <>
                  <span id={modelHintId}>{modelHint}</span>{" "}
                  <span id={liveHintId}>{liveDescription}</span>
                </>
              ) : (
                modelHint
              )}
            </span>
            {!clearEffortHint && (
              <span
                className={
                  !modelRejected && (effort.view?.rejected || effort.view?.status === "unavailable")
                    ? "session-live-effort-hint"
                    : "sr-only"
                }
                id={liveHintId}
                role="status"
              >
                {liveDescription}
              </span>
            )}
          </>
        ) : (
          <select
            aria-describedby={startupPending ? startupPendingId : undefined}
            aria-label={t(lang, "sessionThinking")}
            className="session-thinking-select"
            disabled={
              tab.switching ||
              tab.primaryProviderPinPending ||
              recoveryPending ||
              thinkingUnconfirmed ||
              thinkingOptions.length === 0
            }
            onChange={handleThinkingChange}
            title={t(
              lang,
              savedLevel
                ? "recordedModelsConfigured"
                : scopedUnconfirmed
                  ? "startupThinkingUnconfirmedHint"
                  : offerManualEffort
                    ? "manualEffortHint"
                    : thinkingUnconfirmed && thinkingOptions.length > 0
                      ? "thinkingUnconfirmedHint"
                      : "sessionThinking",
            )}
            value={thinkingUnconfirmed ? "" : (currentThinking ?? "")}
          >
            {scopedUnconfirmed ? (
              <option value="">
                {savedLevel
                  ? thinkingLevelLabel(lang, savedLevel)
                  : requestedLevel
                    ? t(lang, "requestedSessionThinking").replace("{level}", () =>
                        thinkingLevelLabel(lang, requestedLevel),
                      )
                    : t(lang, "thinkingUnconfirmed")}
              </option>
            ) : thinkingOptions.length === 0 ? (
              <option value="">{t(lang, "thinkingUnavailable")}</option>
            ) : thinkingUnconfirmed ? (
              <option value="">{t(lang, "thinkingUnconfirmed")}</option>
            ) : (
              thinkingOptions.map((level) => (
                <option key={level} value={level}>
                  {thinkingLevelLabel(lang, level)}
                </option>
              ))
            )}
          </select>
        )}
        {offerManualEffort && (
          <span className="session-effort-help">
            <span aria-hidden="true" title={t(lang, "manualEffortHint")}>
              {t(lang, "manualEffortIfSupported")} <code>/effort</code>
            </span>
            <button
              aria-describedby={manualEffortHintId}
              aria-label={t(lang, "manualEffortFocusTerminal")}
              className="icon-button compact"
              onBlur={() => {
                focusOnEnterRelease.current = null
              }}
              onClick={() => {
                // A pointer or assistive activation can arrive during an Enter hold.
                if (focusOnEnterRelease.current === null) onFocusTerminal?.(tab.id)
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229)
                  return
                // Wait for release so a held activation key never repeats inside the PTY.
                event.preventDefault()
                if (!event.repeat) focusOnEnterRelease.current = tab.id
              }}
              onKeyUp={(event) => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229)
                  return
                event.preventDefault()
                const target = focusOnEnterRelease.current
                focusOnEnterRelease.current = null
                if (target === tab.id) onFocusTerminal?.(tab.id)
              }}
              title={t(lang, "manualEffortFocusTerminal")}
              type="button"
            >
              <Icon name="terminal" size={13} />
            </button>
            <span className="sr-only" id={manualEffortHintId}>
              {t(lang, "manualEffortHint")}
            </span>
          </span>
        )}
        <button
          aria-busy={tab.primaryProviderPinPending}
          aria-checked={tab.primaryProviderPinned}
          aria-label={`${t(lang, "primaryProvider")}: ${providerPinState}. ${providerPinTitle}`}
          className={`primary-provider-pin${tab.primaryProviderPinned ? " is-active" : ""}${tab.primaryProviderPinPending ? " is-pending" : ""}`}
          disabled={
            writing ||
            refreshingEffort ||
            installingDesktopUpdate ||
            tab.selection?.phase === "changing" ||
            tab.selection?.phase === "temporary" ||
            awaitingLiveSelection ||
            startupEvidence.pending ||
            tab.sessionPath === null ||
            tab.activity === "thinking" ||
            tab.switching ||
            resumeUnconfirmed ||
            recoveryPending ||
            tab.primaryProviderPinPending
          }
          onClick={(event) => {
            pinFocusRequestedRef.current =
              document.activeElement === event.currentTarget ? tab.sessionPath : null
            onTogglePrimaryProviderPin(tab.id, !tab.primaryProviderPinned)
          }}
          ref={providerPinRef}
          role="switch"
          title={providerPinTitle}
          type="button"
        >
          <Icon name="pin" size={11} />
          <span className="primary-provider-pin-label">{t(lang, "primaryProvider")}</span>
          <span aria-hidden="true" className="primary-provider-toggle-track" />
          <span className="primary-provider-pin-state">{providerPinState}</span>
        </button>
        {tab.switchRecovery && (
          <div
            aria-live={tab.switchRecovery.state === "sending" ? "polite" : "assertive"}
            className={`switch-input-recovery is-${tab.switchRecovery.state}`}
            role={tab.switchRecovery.state === "sending" ? "status" : "alert"}
          >
            <span className="switch-input-recovery-message">
              {t(
                lang,
                tab.switchRecovery.state === "failedSend"
                  ? "switchRecoveryFailedSend"
                  : tab.switchRecovery.state === "sending"
                    ? "switchRecoverySending"
                    : "switchRecoveryPending",
              ).replace("{count}", String(tab.switchRecovery.byteCount))}
            </span>
            <span className="switch-input-recovery-actions">
              <button
                disabled={tab.switchRecovery.state !== "pending"}
                onClick={() => onSendSwitchRecovery(tab.id)}
                type="button"
              >
                {t(lang, "switchRecoverySend")}
              </button>
              <button
                disabled={tab.switchRecovery.state === "sending"}
                onClick={() => onDiscardSwitchRecovery(tab.id)}
                type="button"
              >
                {t(lang, "switchRecoveryDiscard")}
              </button>
            </span>
          </div>
        )}
      </div>
      <span
        aria-live="polite"
        aria-atomic="true"
        className={
          showFallback
            ? "session-fallback"
            : showRequestedPair
              ? "session-switching session-startup-request"
              : startupPending
                ? "session-startup-pending"
                : savedPreview && statusMessage === savedPreview
                  ? "session-saved-preview"
                  : statusMessage
                    ? "session-switching"
                    : "sr-only"
        }
        id={showRequestedPair ? startupRequestId : startupPending ? startupPendingId : undefined}
        role="status"
      >
        {statusMessage}
      </span>
    </>
  )
}
