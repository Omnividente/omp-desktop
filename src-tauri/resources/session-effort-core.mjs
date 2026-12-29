// Bundled OMP Desktop extension. Only the authenticated, per-process, local
// control transport may ask for a snapshot or an explicit fixed selector.
import { createConnection } from "node:net"

const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max", "persistent"]
const MAX_FRAME = 16 * 1024
// The only exported operation registers host lifecycle callbacks. The controller,
// credential, model receipts and transport are private to the module instance.
let controller = null
export function register(pi, grant, loadCore, loadPolicy) {
  if (grant) {
    if (controller || !grant.endpoint || !/^[0-9a-f]{32}$/.test(grant.token)) return
    controller = createController(grant.endpoint, grant.token)
  }
  controller?.(pi, !!grant, loadCore, loadPolicy)
}

function createController(endpoint, token) {
  let pi = null
  let agentCore = null
  let fallbackPolicy = null
  let policyBaseline = null
  let unsubscribePolicy = null
  let selectionRevision = 0
  let selectedEffort
  let yieldAskBlocked = false
  let journal = null
  let journalRevision = 0
  // Model publication and native handoff depend on ordering not expressed by
  // the public API. A synchronous fixed effort instead uses live capabilities.
  // These are audited ordering contracts, not feature guesses from a version
  // range. Presence of an internal setter cannot prove synchronous publication
  // or safe reload ordering. Unknown hosts retain the public fixed-level path.
  const contracts = new Map([
    ["19.8.14", "legacy"], ["19.8.15", "reload-v1"], ["19.8.16", "reload-v1"],
  ])
  const hostContract = (api = pi) => contracts.get(api?.pi.VERSION)
  const legacy = () => hostContract() === "legacy"
  const audited = () => hostContract() !== undefined
  function modelSetterAvailable(session) {
    // Fixed-effort selectors are a separate capability: supported() fails closed
    // for effort writes without disabling an otherwise proven model setter.
    return audited() && typeof session?.setModelTemporary === "function" &&
      typeof session.modelRegistry?.refreshSelectedModelMetadata === "function" &&
      typeof session.isRunActive === "boolean" && typeof session.configuredThinkingLevel === "function" &&
      typeof session.sessionManager?.getEntriesView === "function" && typeof ctx?.models?.list === "function" &&
      (legacy() || typeof session.reloadWouldWait === "boolean")
  }
  function reloadContractAvailable(api, session) {
    return hostContract(api) === "reload-v1" && typeof session?.reloadWouldWait === "boolean" &&
      typeof session.isRunActive === "boolean" && typeof session.subscribe === "function"
  }
  let registration = null
  let suspended = null
  let rebindPending = null
  let launched = false
  let ctx = null
  let socket = null
  let generation = 0
  let transportEpoch = 0
  let changing = true
  let transitionOrigin = null
  let pendingResume = null
  let handoffReadback = null
  let owner = null
  let unsubscribe = null
  let settledModel = null
  let pendingModel = null
  let modelRevision = 0
  let possibleOrigins = null
  let writing = null
  let committing = null
  let pendingClear = null
  let reconnectTimer
  let reconnectDelay = 100
  let protocolFailed = false
  let lastRequest = 0
  let stopped = false

  const active = (c) => c?.agent?.kind === "main" && c?.mode === "tui"
  function advance(c, inTransition) {
    if (!active(c)) return
    ++generation
    handoffReadback = null
    // A before-event may be cancelled by a later extension. Keep the actual
    // outgoing logical binding, invalidating the old epoch immediately. No
    // timer guesses whether a transition completed.
    if (inTransition && !changing) {
      transitionOrigin = { id: c.sessionManager.getSessionId(), path: c.sessionManager.getSessionFile() ?? null }
    } else if (!inTransition) {
      transitionOrigin = null
      pendingResume = null
    }
    changing = inTransition
    ctx = c
    if (!inTransition) bindOwner()
  }
  // The agent captures state.thinkingLevel before the async agent_start hook.
  // Bound the possible captures from a proven idle point and synchronous
  // ModelControls notifications. Never narrow that set during a run (including
  // pauses), even if the current level has already changed before first GET.
  function observeReasoning(session) {
    if (!session) return
    const idle = quiescent(session) && session.isRunActive === false
    const state = session.agent?.state
    if (!audited() || !state || !("thinkingLevel" in state)) {
      possibleOrigins = null
      return idle
    }
    if (idle) {
      possibleOrigins ??= new Set()
      possibleOrigins.clear()
    }
    // Off/inherit store undefined, not an effort that the provider validates.
    if (state.thinkingLevel !== undefined) possibleOrigins?.add(state.thinkingLevel)
    return idle
  }
  // Off clears dynamic reasoning. The provider can still validate the
  // inherited value before applying disableReasoning. A late binding has no
  // history, so a restricted model must accept every possible original effort.
  function offConflicts(session, model) {
    if (observeReasoning(session) || !model?.reasoning) return false
    const efforts = model.thinking?.efforts
    if (!Array.isArray(efforts)) return false
    for (const level of possibleOrigins ?? LEVELS) {
      if (level !== "off" && !efforts.includes(level)) return true
    }
    return false
  }
  function supported(session) {
    try {
      if (!session?.model?.reasoning || typeof pi.setThinkingLevel !== "function") return []
      // OMP applies the session ceiling and model-specific off rules here.
      // Its setter otherwise silently clamps and persists a different level.
      const selectors = session.getAvailableEffortSelectors()
      if (!Array.isArray(selectors) || !selectors.every(v => typeof v === "string")) return []
      return LEVELS.filter(v => selectors.includes(v) && !(v === "off" && offConflicts(session, session.model)))
    } catch { return [] }
  }
  // Never follow the terminal's focused agent. Only the local session that
  // owns this extension's manager may supply runtime guards or accept writes.
  function mainSession(c = ctx, api = pi) {
    const session = api?.pi.AgentRegistry?.global().get(c?.agent.id)?.session
    return session && !session.isDisposed && session.sessionManager === c?.sessionManager
      ? session : null
  }
  // Live project relocation holds the process pause gate before freezing the
  // journal and releases it after thaw. Agent.isPaused only describes a
  // parked run; an idle agent can have a frozen journal. Reject a duplicate
  // agent-core package or an unavailable/malformed singleton.
  function hostPauseState(session) {
    try {
      if (!agentCore || !session?.agent ||
          typeof agentCore.Agent !== "function" || session.agent.constructor !== agentCore.Agent ||
          !(session.agent instanceof agentCore.Agent) || typeof agentCore.AgentPauseGate !== "function") return null
      const gate = agentCore.agentPauseGate
      if (!(gate instanceof agentCore.AgentPauseGate)) return null
      const paused = gate.paused
      return typeof paused === "boolean" ? paused : null
    } catch { return null }
  }
  // Match OMP's formatModelStringWithRouting. An @ in a literal catalog ID
  // is part of that ID, not permission to accept an arbitrary route suffix.
  function modelSelector(model) {
    const base = model.provider + "/" + model.id
    const compat = model.compat
    if (!compat || typeof compat !== "object") return base
    let only
    if ("vercelGatewayRouting" in compat &&
        (model.provider === "vercel-ai-gateway" || /ai-gateway\.vercel\.sh/i.test(model.baseUrl))) {
      only = compat.vercelGatewayRouting?.only
    } else if (model.provider === "openrouter" || /openrouter\.ai/i.test(model.baseUrl)) {
      only = compat.openRouterRouting?.only
    }
    return Array.isArray(only) && only.length === 1 && typeof only[0] === "string" && only[0]
      ? base + "@" + only[0] : base
  }
  function quiescent(session) {
    if (!session || session.isSessionTransitioning !== false) return false
    if (typeof session.reloadWouldWait === "boolean") return !session.reloadWouldWait
    // .14 predates the reload gate but exposes the same prompt work counters.
    return legacy() && session.isStreaming === false && session.hasAdmittedSubmission === false &&
      session.hasPostPromptWork === false
  }
  // Both audited hosts start usage preflight BEFORE before_agent_start, and repeat it in
  // queued-dequeue and before-model-call hooks. An agent_start or GET sample
  // alone cannot rule out a same-route swap still awaiting reconciliation.
  // Observe the actual merged settings from session_start. onLayersChange is
  // synchronous after each rebuild; never bridge an unobserved revision gap.
  function readPolicy(session) {
    try {
      const settings = session?.settings
      const Settings = pi.pi.Settings
      const [chainsModule, settingsModule] = fallbackPolicy ?? []
      if (typeof Settings !== "function" || !settings || settings.constructor !== Settings ||
          !(settings instanceof Settings) || typeof chainsModule?.getRetryFallbackChains !== "function" ||
          typeof settingsModule?.cfgRetryModelFallback?.get !== "function" ||
          typeof settingsModule?.cfgRetryUsageAwareFallback?.get !== "function") return null
      const revision = settings.revision
      const chains = chainsModule.getRetryFallbackChains(settings)
      const enabled = settingsModule.cfgRetryModelFallback.get(settings)
      const usageAware = settingsModule.cfgRetryUsageAwareFallback.get(settings)
      if (!Number.isSafeInteger(revision) || revision < 0 || !chains ||
          Object.prototype.toString.call(chains) !== "[object Object]" ||
          !Reflect.ownKeys(chains).every(key => typeof key === "string" && Array.isArray(chains[key]) &&
            chains[key].every(x => typeof x === "string")) ||
          typeof enabled !== "boolean" || typeof usageAware !== "boolean" || settings.revision !== revision) return null
      return { session, settings, revision, usageAware, chains, disabled: !enabled ||
        Object.values(chains).every(chain => chain.length === 0) }
    } catch { return null }
  }
  function applicable(proof) {
    if (proof.disabled) return false
    const { session, settings, chains } = proof
    const [policy, , resolver] = fallbackPolicy
    const model = session.model, modelLookup = session.modelRegistry
    // TurnRecovery uses effective (not configured/auto) effort and only takes
    // the last non-ephemeral role as a hint if its routed assignment still fits.
    const selector = policy.formatRetryFallbackSelector(model, session.thinkingLevel)
    const role = session.sessionManager.getLastModelChangeRole({ skipEphemeral: true })
    const assigned = role && settings.getModelRole(role)
    const resolved = assigned && resolver.resolveModelOverride([assigned], modelLookup, settings).model
    const hint = resolved && modelSelector(resolved) === modelSelector(model) ? role : undefined
    const context = { chains, modelLookup, getModelRole: name => settings.getModelRole(name) }
    const key = policy.resolveRetryFallbackChainKey(context, selector, model, hint)
    if (key === undefined) return false
    const candidates = policy.findRetryFallbackCandidates(context, key, selector, model)
    if (!Array.isArray(candidates)) return true
    // TurnRecovery additionally filters the resolved selectors in offline mode.
    if (settings.rawValue(offline) === true) {
      return candidates.some(candidate => !candidate?.provider || candidate.provider === model.provider)
    }
    return candidates.length > 0
  }
  function policySafe(session) {
    const previous = policyBaseline
    const settings = session?.settings
    const idle = quiescent(session)
    const same = previous && previous.session === session && previous.settings === settings
    if (!same && !idle) return false
    if (!same || previous.revision !== settings.revision) {
      const next = readPolicy(session)
      policyBaseline = idle || (same && (previous.disabled || previous.inert === true) &&
        next?.revision === previous.revision + 1) ? next : null
    }
    const proof = policyBaseline
    if (!proof || (!legacy() && typeof session.reloadWouldWait !== "boolean")) return false
    // A preflight for an earlier selector can finish after a native effort or
    // settings change. Do not forgive that interval on an apparent ABA.
    // Remember applicability even while idle: a layer rebuild during dispatch
    // can remove a chain before Desktop has sampled the start of that turn.
    if (idle || proof.inert !== false) {
      try { proof.inert = !applicable(proof) }
      catch { proof.inert = false }
    }
    return proof.revision === settings.revision && (idle || proof.inert ||
      (!proof.usageAware && session.agent?.state?.isStreaming === true))
  }
  function bindPolicy(session) {
    unsubscribePolicy?.()
    unsubscribePolicy = null
    policyBaseline = null
    if (!session) return
    const settings = session.settings
    const observe = () => {
      if (!stopped && owner === session && settings === session.settings) policySafe(session)
    }
    // Overlay parent changes are forwarded as effective changes, not own
    // layer rebuilds. In both paths revision gaps still fail closed.
    const offLayers = settings?.onLayersChange?.(observe)
    const offEffective = settings?.onAnyEffectiveChange?.(observe)
    unsubscribePolicy = () => { offLayers?.(); offEffective?.() }
    if (fallbackPolicy) policySafe(session)
  }
  function bindJournal(session) {
    try {
      const manager = session.sessionManager
      const id = manager.getSessionId()
      const path = manager.getSessionFile() ?? null
      // A same-binding /clear must not forget a previously observed fallback.
      if (journal?.session === session && journal.manager === manager &&
          journal.id === id && journal.path === path) return
      ++journalRevision
      const entries = manager.getEntriesView()
      journal = { session, manager, id, path, entries, cursor: entries.length,
        tail: entries.at(-1), last: null, fallback: !!session.retryFallbackPrimary(), damaged: false }
    } catch { journal = null; ++journalRevision }
  }
  function fallbackEntry(entry) {
    // Both hops use EPHEMERAL_MODEL_CHANGE_ROLE ("fallback"). Only the return
    // carries an explicit false flag. An untagged legacy hop remains unsafe.
    return entry.resolvedModelIsFallback === true || entry.fallback != null ||
      (entry.role === "fallback" && entry.resolvedModelIsFallback !== false)
  }
  function intact(mark, entries) {
    return mark.entries === entries && mark.cursor <= entries.length &&
      (!mark.cursor || mark.tail === entries[mark.cursor - 1])
  }
  // The model publication can sit ahead of the last GET. Validate BOTH
  // boundaries before either consumer advances (including in model_changed).
  function checkCursors(entries) {
    if (!journal || journal.damaged || !intact(journal, entries) ||
        (pendingModel && !intact(pendingModel, entries))) {
      if (journal && !journal.damaged) {
        ++journalRevision
        ++selectionRevision
        journal.damaged = true
        journal.lastWriteRevision = null
      }
      settledModel = pendingModel = null
      return false
    }
    return true
  }
  function journalSafe(session, model) {
    try {
      const j = journal
      if (!j || j.session !== session || j.manager !== session.sessionManager ||
          j.id !== j.manager.getSessionId()) return false
      const entries = j.manager.getEntriesView()
      if (!checkCursors(entries)) {
        // Branch recovery establishes a new baseline, never a receipt for the
        // previous publication. A rewritten ledger revokes metadata probes too.
        if (!quiescent(session) || session.retryFallbackPrimary() || committing) return false
        const current = j.manager.getBranchView?.()?.findLast(e => e.type === "model_change")
        if (!current || fallbackEntry(current) || current.model !== modelSelector(model)) return false
        j.entries = entries
        j.cursor = entries.length
        j.tail = entries.at(-1)
        j.last = current
        j.damaged = false
        j.fallback = false
      }
      while (j.cursor < entries.length) {
        const e = entries[j.cursor++]
        if (e.type === "model_change") {
          j.last = e
          j.lastWriteRevision = ++journalRevision
          ++selectionRevision
          if (fallbackEntry(e)) j.fallback = true
        } else if (e.type === "thinking_level_change" && e.configured !== "auto") {
          // A receipt also covers an explicit ABA missed by a detached UI.
          // Revisions are opaque invalidation tokens, not operation counts.
          ++selectionRevision
        }
      }
      j.tail = entries.at(-1)
      if (session.retryFallbackPrimary() && !j.fallback) {
        ++selectionRevision
        j.fallback = true
      }
      if (session.retryFallbackPrimary() || (j.last &&
          (fallbackEntry(j.last) || j.last.model !== modelSelector(model)))) return false
      if (j.fallback) {
        // A temporary explicit receipt can precede a still-in-flight primary
        // return's later journal append. Only a genuinely quiescent host with
        // a current exact non-fallback receipt may settle this episode.
        if (!j.last || pendingModel || !quiescent(session)) return false
        j.fallback = false
      }
      return true
    } catch { return false }
  }
  // Yield-to-ask can classify/extract a question and hold an interactive form
  // outside the tool-approval and plan-review brokers. Do not equate an
  // unreported state with completion on the exact host that introduces it.
  function observeYieldAsk(session) {
    if (!session) return true
    let blocked = true
    try {
      blocked = "hasPendingYieldAsk" in session ? session.hasPendingYieldAsk !== false :
        pi?.pi.VERSION === "19.9.0"
    } catch { /* An unavailable reported guard is not a clearance. */ }
    if (blocked !== yieldAskBlocked) {
      yieldAskBlocked = blocked
      ++selectionRevision
    }
    return blocked
  }
  function observeEffort(configured) {
    if (configured !== selectedEffort) {
      selectedEffort = configured
      ++selectionRevision
    }
  }
  function bindOwner() {
    unsubscribe?.()
    owner = mainSession()
    possibleOrigins = null
    observeReasoning(owner)
    settledModel = owner?.model
    pendingModel = null
    selectedEffort = owner?.configuredThinkingLevel()
    if (owner !== policyBaseline?.session || owner?.settings !== policyBaseline?.settings) bindPolicy(owner)
    bindJournal(owner)
    const subscribed = owner
    unsubscribe = subscribed?.subscribe((event) => {
      if (stopped || owner !== subscribed) return
      if (event.type === "retry_fallback_applied") {
        ++selectionRevision
        if (journal) journal.fallback = true
        return
      }
      // Auto resolving to a different effective depth is not a user pick.
      if (event.type === "thinking_level_changed") {
        observeReasoning(owner)
        observeEffort(owner.configuredThinkingLevel())
        if (policyBaseline?.usageAware) policySafe(owner)
        return
      }
      if (event.type !== "model_changed") return
      ++selectionRevision
      ++modelRevision
      // OMP has already published the incoming object. Settle the PREVIOUS
      // one first, even if an inactive tab never polled between the swaps.
      if (pendingModel) consumeModelChanges(owner)
      // A speculative fallback can reinstall the exact previous object
      // without appending either change. A lookalike is not a rollback.
      const entries = owner.sessionManager.getEntriesView()
      pendingModel = owner.model === settledModel ? null : {
        model: owner.model, entries, cursor: entries.length, tail: entries.at(-1),
      }
      if (policyBaseline?.usageAware) policySafe(owner)
    })
  }
  function consumeModelChanges(session) {
    const entries = session.sessionManager.getEntriesView()
    if (!checkCursors(entries)) return
    let latest
    while (pendingModel.cursor < entries.length) {
      const entry = entries[pendingModel.cursor++]
      if (entry.type === "model_change") latest = entry
    }
    pendingModel.tail = entries.at(-1)
    if (!latest) return
    const model = pendingModel.model
    if (!model || fallbackEntry(latest) || latest.model !== modelSelector(model)) {
      settledModel = null
      return
    }
    settledModel = model
    pendingModel = null
  }
  function modelSettled(session, model) {
    if (pendingModel) consumeModelChanges(session)
    const journalSettled = journalSafe(session, model)
    if (pendingModel || session.retryFallbackPrimary() || !journalSettled) return false
    settledModel = model
    return true
  }
  // These before-hooks run INSIDE OMP's native transition. Its drain includes
  // veto, rollback and nested requests. Never wait inline (we are one of the
  // hooks it must finish), nor use this as a receipt for pre-dispatch /clear.
  async function observeOutgoingHandoff(c) {
    const session = owner
    if (!audited() || !session || mainSession() !== session ||
        session.isSessionTransitioning !== true || typeof session.waitForSessionTransition !== "function") return
    const origin = transitionOrigin
    const model = session.model
    const manager = session.sessionManager
    if (!origin || manager !== c.sessionManager || manager.getSessionId() !== origin.id ||
        (manager.getSessionFile() ?? null) !== origin.path || !model || !modelSettled(session, model)) return
    const ticket = { epoch: generation }
    handoffReadback = ticket
    try {
      await session.waitForSessionTransition()
      if (handoffReadback !== ticket || generation !== ticket.epoch || stopped || !changing ||
          session.isSessionTransitioning !== false || owner !== session || mainSession() !== session ||
          ctx?.sessionManager !== manager || manager.getSessionId() !== origin.id ||
          (manager.getSessionFile() ?? null) !== origin.path || session.model !== model ||
          settledModel !== model || pendingModel || session.retryFallbackPrimary()) return
      // Only recover the already verified outgoing binding. The incoming file
      // keeps its normal activation proof. Do not rebind the model subscriber,
      // forget a fallback receipt, release a clear, or retry a user's write.
      ++generation
      changing = false
      transitionOrigin = null
      pendingResume = null
    } finally {
      if (handoffReadback === ticket) handoffReadback = null
    }
  }
  function beginResume(c) {
    if (!active(c)) return
    // OMP 19.8.14 emits this hook before installing the target model and
    // restoring its configured effort. Its candidate is NOT a live selection.
    ++generation
    if (handoffReadback?.epoch === generation - 1) handoffReadback.epoch = generation
    changing = true
    ctx = c
    pendingResume = {
      id: c.sessionManager.getSessionId(),
      path: c.sessionManager.getSessionFile() ?? null,
      cursor: c.sessionManager.getLeafId() ?? null,
      different: !!transitionOrigin && (transitionOrigin.id !== c.sessionManager.getSessionId() || transitionOrigin.path !== (c.sessionManager.getSessionFile() ?? null)),
    }
  }
  function activationAfter(cursor) {
    // Official OMP records session_activation on a different-file resume
    // after restoring model/effort and settling the generation. Inspect ONLY
    // the in-process branch's metadata, not on-disk rows or archived markers.
    // Prove the captured baseline is an ancestor (or the branch was empty).
    let entry = ctx.sessionManager.getLeafEntry()
    let found = false
    for (let i = 0; i < 128; i++) {
      if ((entry?.id ?? null) === cursor) return found
      if (!entry || !entry.id) return false
      if (entry.type === "custom" && entry.customType === "session_activation") found = true
      entry = entry.parentId ? ctx.sessionManager.getEntry(entry.parentId) : null
    }
    return false
  }
  function snapshot(ownWrite = false) {
    if (stopped || !registration || !active(ctx) || !Number.isSafeInteger(generation) || generation < 1) return null
    if (rebindPending) {
      // session_start is replayed during reload, before the host's reload gate
      // opens. Require actual owner and identity, never use that hook as a
      // receipt for a clear, a model publication or a new conversation.
      if (!sameBinding(rebindPending, ctx, pi)) { closeChannel(); return null }
      if (owner.reloadWouldWait !== false || owner.isSessionTransitioning !== false) return null
      if (pendingModel ? pendingModel.model !== owner.model : settledModel !== owner.model) {
        closeChannel()
        return null
      }
      rebindPending = null
    }
    const sessionId = ctx.sessionManager.getSessionId()
    const sessionPath = ctx.sessionManager.getSessionFile() ?? null
    if (pendingResume) {
      // No new or old binding may use an early resume hook as a completion.
      // A same-file reload has no activation marker: only the observed native
      // handoff drain or a subsequent genuine lifecycle can recover it.
      if (handoffReadback || !pendingResume.different || pendingResume.id !== sessionId || pendingResume.path !== sessionPath ||
          !activationAfter(pendingResume.cursor)) return null
      advance(ctx, false)
    }
    // The outgoing caption can still be displayed during a handoff, but
    // neither generation may write until the new session is established.
    if (changing && (!transitionOrigin || transitionOrigin.id !== sessionId || transitionOrigin.path !== sessionPath)) return null
    const m = ctx.models.current()
    if (!m || typeof m.provider !== "string" || typeof m.id !== "string") return null
    const actual = pi.getThinkingLevel()
    const effectiveLevel = LEVELS.includes(actual) ? actual : null
    if (!owner && !changing) bindOwner()
    const session = owner && mainSession() === owner ? owner : null
    const supportedLevels = supported(session)
    const configured = session?.configuredThinkingLevel()
    if (session) observeEffort(configured)
    // Consume receipts even during compaction/retry. These two reasons may
    // defer a pick, so every non-deferrable guard must take precedence.
    const settled = session && session.model === m && modelSettled(session, m)
    const yieldAsk = session && observeYieldAsk(session)
    const runtimeGeneration = generation + transportEpoch
    if (!Number.isSafeInteger(selectionRevision) || !Number.isSafeInteger(runtimeGeneration)) return null
    const paused = hostPauseState(session)
    let block = null
    if (!session || changing || session.model !== m || session.isSessionTransitioning !== false ||
        session.isAborting !== false) block = "transition"
    else if (writing && !ownWrite) block = "busy"
    else if (yieldAsk || ctx.getPendingToolApprovals?.()?.length !== 0 || typeof ctx.getPendingPlanReview !== "function" ||
        ctx.getPendingPlanReview()) block = "approval"
    else if (paused === true || !legacy() && paused !== false) block = "paused"
    else if (!settled) block = session.retryFallbackPrimary() || journal?.fallback ? "fallback" : "journal"
    else if (!policySafe(session)) block = "policy"
    else if (typeof session.isRetrying !== "boolean" || typeof session.isCompacting !== "boolean" ||
        typeof session.isBackgroundCompacting !== "boolean") block = "busy"
    const temporary = !block && (session.isRetrying || session.isCompacting || session.isBackgroundCompacting)
      ? pendingClear ? "clear" : session.isRetrying ? "retry" : "compaction"
      : null
    // Only the synchronous effort setter can finish before a pending reset.
    const effortBlock = block ?? (pendingClear && (!audited() || paused !== false) ? "paused" :
      !supportedLevels.length ? "unsupported" : temporary)
    const modelBlock = block ?? (pendingClear ? "clear" : !modelSetterAvailable(session) ? "unsupported" : temporary)
    return {
      runtimeGeneration,
      sessionId,
      sessionPath,
      provider: m.provider,
      modelId: m.id,
      effectiveLevel,
      configuredLevel: configured === "auto" || configured === effectiveLevel ? configured : null,
      supportedLevels,
      clearPending: pendingClear !== null,
      selectionRevision,
      effortBlock,
      modelBlock,
      canSet: effortBlock === null,
      canSetModel: modelBlock === null,
    }
  }
  function matches(s, target, provider = target?.provider, modelId = target?.modelId) {
    return target && s && s.runtimeGeneration === target.runtimeGeneration &&
      s.sessionId === target.sessionId && s.sessionPath === target.sessionPath &&
      s.provider === provider && s.modelId === modelId
  }
  function currentSelection(s, target) {
    return matches(s, target) && target.selectionRevision === s.selectionRevision
  }
  function respond(req, ok, state = null, busy = false) {
    if (socket === req.connection && !socket.destroyed && !stopped) {
      const row = JSON.stringify({ id: req.id, ok, state, busy }) + "\n"
      if (Buffer.byteLength(row) <= MAX_FRAME) socket.write(row)
      else failProtocol(socket)
    }
  }
  const liveDeadline = (req) => Number.isSafeInteger(req.deadline) &&
    req.deadline >= Date.now() && req.deadline <= Date.now() + (req.op === "model" ? 15000 : 1000)
  const offline = { segments: ["models", "offline"], definition: {} }
  function exactTarget(session, target) {
    const { nextProvider, nextModelId } = target
    if (nextProvider !== target.provider) {
      if (typeof session.settings?.rawValue !== "function") return null
      const restricted = session.settings.rawValue(offline)
      if (restricted !== undefined && restricted !== false) return null
    }
    let found = null
    for (const candidate of ctx.models.list()) {
      if (candidate.provider !== nextProvider || candidate.id !== nextModelId) continue
      if (found) return null
      found = candidate
    }
    return found
  }
  async function changeModel(req) {
    const { nextProvider, nextModelId } = req.target
    const session = owner
    const candidate = exactTarget(session, req.target)
    if (!candidate || (nextProvider === req.target.provider && nextModelId === req.target.modelId)) return null
    const selector = modelSelector(candidate)
    const revision = modelRevision
    // The initial writable snapshot already consumed the live journal. A
    // native same-route selection may append without a model_changed event.
    const journalAtAdmission = journalRevision
    const sourceModel = session.model, sourceSettings = session.settings
    const settingsRevision = sourceSettings.revision
    if (observeYieldAsk(session) || selectionRevision !== req.target.selectionRevision) return null
    writing = req
    try {
      const model = await session.modelRegistry.refreshSelectedModelMetadata(candidate)
      // Comparing IDs alone misses A → C → A while the probe is pending.
      if (writing !== req || socket !== req.connection || socket.destroyed ||
          revision !== modelRevision || owner !== session || mainSession() !== session ||
          session.model !== sourceModel || session.settings !== sourceSettings || sourceSettings.revision !== settingsRevision ||
          model?.provider !== nextProvider || model.id !== nextModelId || modelSelector(model) !== selector) return null
      const available = exactTarget(session, req.target)
      if (!available || modelSelector(available) !== selector) return null
      const fresh = snapshot(true)
      const paused = hostPauseState(session)
      if (!fresh?.canSetModel || !currentSelection(fresh, req.target) || !liveDeadline(req) ||
          (fresh.effectiveLevel === "off" && offConflicts(session, model)) ||
          paused === true || (!legacy() && paused !== false) || !policySafe(session) ||
          sourceSettings.revision !== settingsRevision || !modelSettled(session, session.model) ||
          journalRevision !== journalAtAdmission || observeYieldAsk(session) ||
          selectionRevision !== req.target.selectionRevision) return null
      // 19.8.14: bypass pattern resolution and its second, asynchronous probe.
      // No yield between the live binding check and publication of this object.
      // The setter publishes synchronously but appends the model and effort
      // AFTER reconciliation. Install the barrier before even that first emit.
      committing = Promise.withResolvers()
      await session.setModelTemporary(model, undefined, { metadataResolved: true })
    } finally {
      if (writing === req) {
        committing?.resolve(true)
        committing = null
        writing = null
      }
    }
    if (stopped || socket !== req.connection || socket.destroyed || owner !== session || mainSession() !== session || !liveDeadline(req) ||
        modelRevision !== revision + 1) return null
    const after = snapshot()
    // Compaction can block the NEXT write without invalidating this receipt.
    // A competing B@west can have its own valid receipt while B@north
    // is still reconciling. Never acknowledge one route as the other.
    if (!matches(after, req.target, nextProvider, nextModelId) || session.model !== ctx.models.current() ||
        modelSelector(session.model) !== selector) return null
    // Both setters append exactly one temporary non-fallback receipt when
    // it lands. Report that write even when unrelated work blocks the NEXT
    // selection, but never attribute another same-route receipt (or a
    // rewritten ledger) to this pending request. A rewrite is not a write.
    return modelSettled(session, session.model) && journalRevision === journalAtAdmission + 1 &&
      journal?.lastWriteRevision === journalRevision && journal.last?.role === "temporary" &&
      journal.last.resolvedModelIsFallback === false ? after : null
  }
  function failProtocol(connection) {
    // Keep lifecycle barriers alive until any published setter drains.
    protocolFailed = true
    connection.destroy()
  }
  async function request(raw, connection) {
    let req
    try { req = JSON.parse(raw) } catch { return failProtocol(connection) }
    if (!req || req.token !== token || !Number.isSafeInteger(req.id) || req.id <= lastRequest ||
        !["get", "set", "model"].includes(req.op) || !Number.isSafeInteger(req.deadline)) {
      return failProtocol(connection)
    }
    reconnectDelay = 100
    req.connection = connection
    lastRequest = req.id
    if (!liveDeadline(req)) { respond(req, false); return }
    try {
      const before = snapshot()
      if (req.op === "get") {
        // A veto without a model leaves the binding unverified. Keep the write
        // fence, but report a transient gap only while the host is transitioning.
        const busy = !before && !!(suspended || rebindPending ||
          (changing && owner?.isSessionTransitioning === true && mainSession() === owner))
        respond(req, !!before, before, busy)
        return
      }
      const target = req.target
      if (!currentSelection(before, target)) { respond(req, false); return }
      if (req.op === "model") {
        const after = before.canSetModel ? await changeModel(req) : null
        respond(req, !!after, after)
        return
      }
      if (!before.canSet || !before.supportedLevels.includes(target.level) || !liveDeadline(req)) {
        respond(req, false)
        return
      }
      // The public ExtensionAPI's synchronous setter is session-only. Even a
      // request equal to the effective level matters if Auto was configured.
      // No await or terminal/editor access between validation and mutation.
      const paused = hostPauseState(owner)
      if (paused === true || ((!legacy() || pendingClear) && paused !== false) || !owner || mainSession() !== owner ||
          owner.model !== ctx.models.current() || !policySafe(owner) || !modelSettled(owner, owner.model) ||
          !supported(owner).includes(target.level) || observeYieldAsk(owner) || selectionRevision !== target.selectionRevision) {
        respond(req, false)
        return
      }
      pi.setThinkingLevel(target.level)
      // Stock emits nothing for a repeated fixed pick. It still supersedes
      // an older deferred choice made against the same selection.
      if (selectionRevision === target.selectionRevision) ++selectionRevision
      const after = snapshot()
      // The applied effort may itself activate a fallback rule. Permission to
      // write again is independent of the receipt for this synchronous write.
      const confirmed = matches(after, target) && after.effectiveLevel === target.level &&
        after.configuredLevel === target.level
      respond(req, !!confirmed, confirmed ? after : null)
    } catch { respond(req, false) }
  }
  function reconnect() {
    if (stopped || protocolFailed || reconnectTimer) return
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      connect()
    }, reconnectDelay)
    reconnectTimer.unref()
    reconnectDelay = Math.min(5000, reconnectDelay * 2)
  }
  function connect() {
    if (stopped || protocolFailed || socket) return
    let connection
    try { connection = createConnection(endpoint) } catch { reconnect(); return }
    socket = connection
    let frame = ""
    connection.unref()
    connection.setEncoding("utf8")
    connection.on("error", () => connection.destroy())
    connection.once("end", () => connection.destroy())
    connection.once("close", () => {
      if (socket !== connection) return
      socket = null
      if (stopped || protocolFailed) return
      // A transport loss invalidates old picks and unpublished probes, not
      // host-side lifecycle observations. Never replay a request or reset seq.
      if (!committing) writing = null
      ++transportEpoch
      reconnect()
    })
    connection.on("data", chunk => {
      if (socket !== connection || stopped || connection.destroyed) return
      frame += chunk
      if (Buffer.byteLength(frame) > MAX_FRAME) return failProtocol(connection)
      const end = frame.indexOf("\n")
      if (end === -1) return
      if (end !== frame.length - 1) return failProtocol(connection)
      const row = frame.slice(0, end)
      frame = ""
      void request(row, connection)
    })
  }
  function identity(c) {
    return { owner, settings: owner?.settings, manager: c.sessionManager, agentId: c.agent.id,
      id: c.sessionManager.getSessionId(), path: c.sessionManager.getSessionFile() ?? null }
  }
  function sameBinding(binding, c, api) {
    return active(c) && binding.owner === owner && binding.settings === owner?.settings && mainSession(c, api) === owner &&
      binding.manager === c.sessionManager && binding.agentId === c.agent.id &&
      binding.id === c.sessionManager.getSessionId() && binding.path === (c.sessionManager.getSessionFile() ?? null)
  }
  function closeChannel() {
    ++generation
    stopped = true
    registration = suspended = rebindPending = null
    handoffReadback = null
    try { unsubscribe?.() }
    finally {
      unsubscribe = null
      unsubscribePolicy?.()
      unsubscribePolicy = null
      clearTimeout(reconnectTimer)
      socket?.destroy()
    }
  }
  function start(next, initial, c, loadCore, loadPolicy) {
    if (!active(c) || stopped || next.used) return
    next.used = true
    if (!launched) {
      if (!initial) return
      launched = true
      registration = next
      pi = next.api
      try {
        void loadCore().then(core => { agentCore = core }, () => {})
      } catch { /* Remain conservative if host namespace is unavailable. */ }
      try {
        void loadPolicy().then(policy => {
          fallbackPolicy = policy
          // A stable settings revision says nothing about a preflight that
          // already captured another effort. Only idle can seed the first proof.
          if (!stopped && quiescent(owner)) policySafe(owner)
        }, () => { policyBaseline = null })
      } catch { /* No policy proof; writes stay fenced. */ }
      advance(c, false)
      connect()
      return
    }
    // A subagent's forwarded factory or duplicate registration cannot replace
    // a live main binding. Only the same audited reload-contract shutdown opens this gate.
    if (!suspended || registration || initial || next.reloadOrigin !== suspended) return
    if (!reloadContractAvailable(next.api, owner) || next.api.pi.VERSION !== suspended.version ||
        !sameBinding(suspended, c, next.api) || changing || pendingResume) {
      closeChannel()
      return
    }
    pi = next.api
    ctx = c
    registration = next
    rebindPending = suspended
    suspended = null
    ++generation
    // Do NOT advance()/bindOwner(): that would discard pending model receipts,
    // a suspended subscriber, or an unresolved reset. Keep the original socket.
  }
  // OMP stops waiting for an extension after 30 s. Cancel the command
  // before that limit, without releasing the setter or retrying the write.
  async function waitForCommit() {
    let timer
    try {
      return await Promise.race([
        committing.promise,
        new Promise(resolve => { timer = setTimeout(() => resolve(false), 12000) }),
      ])
    } finally {
      clearTimeout(timer)
    }
  }
  const bareCommands = { segments: ["input", "bareSlashCommands"], definition: {} }
  function clearBlocked(session) {
    if (!session || session !== owner || changing || session.isSessionTransitioning) {
      return "Session change in progress. Wait for it to finish before retrying /clear."
    }
    if (session.isCompacting || session.isBackgroundCompacting) {
      return "Context compaction in progress. Wait for it to finish before retrying /clear."
    }
  }
  function refuseClear(c, message) {
    c.ui.notify(message, "warning")
    return { handled: true }
  }
  return function attach(api, initial, loadCore, loadPolicy) {
    const next = { api, used: false, reloadOrigin: suspended }
    const current = () => !stopped && registration === next
    api.on("session_start", (_event, c) => start(next, initial, c, loadCore, loadPolicy))
    const on = (name, handler) => api.on(name, (event, c) => {
      if (!current()) {
        // A final exit can arrive before a replacement factory is bound. The
        // exact outgoing registration may retire its channel, never mutate
        // the owner. Once a replacement attaches, even this authority ends.
        if (name === "session_shutdown" && event.reason === "shutdown" &&
            suspended?.prior === next && active(c) &&
            c.sessionManager === suspended.manager && c.agent.id === suspended.agentId) closeChannel()
        return
      }
      return handler(event, c)
    })
    on("input", async (event, c) => {
      if (!active(c) || event.source !== "interactive" || c.sessionManager !== ctx?.sessionManager) return
      if (!changing) {
        // The registry can become visible after session_start. Bind before
        // dispatch, not at the first Desktop GET or the later agent_start.
        if (!owner) bindOwner()
        observeReasoning(owner)
        if (quiescent(owner)) policySafe(owner)
      }
      // OMP 19.8.14 trims input before this hook. With bare commands enabled,
      // " clear" (message) and "clear" (possible reset) are indistinguishable.
      // Consume neither as a reset nor as a prompt. Never arm a speculative gate.
      if (/^clear$/i.test(event.text) && !event.images?.length && owner?.settings?.rawValue?.(bareCommands) === true) {
        return refuseClear(c, '"clear" was not sent. Use /clear to reset the context, or rephrase the message.')
      }
      if (!/^\/clear:?\s*$/.test(event.text)) return
      // OMP waits for compaction cancellation BEFORE entering a native reset.
      // Do not queue a reset in that gap, or replace a gate still owned by one.
      const session = mainSession()
      const blocked = clearBlocked(session)
      if (blocked) return refuseClear(c, blocked)
      if (pendingClear) {
        return refuseClear(c, "A previous /clear is unconfirmed. To change the model without restarting, use /switch in this session.")
      }
      const epoch = ++generation
      // Only session_clear or our own pre-dispatch veto may release this epoch.
      pendingClear = epoch
      if (!committing) return
      const id = c.sessionManager.getSessionId()
      const complete = await waitForCommit()
      if (!current()) return { handled: true }
      const reason = clearBlocked(mainSession())
      if (complete && generation === epoch && c.sessionManager.getSessionId() === id && !reason) return
      if (pendingClear === epoch) pendingClear = null
      return refuseClear(c, reason ?? "Context not cleared. Check the active session and retry /clear after the model switch.")
    })
    for (const event of ["session_before_switch", "session_before_branch", "session_before_tree"]) {
      on(event, async (_event, c) => {
        if (!active(c)) return
        advance(c, true)
        void observeOutgoingHandoff(c).catch(() => {})
        if (!committing) return // Metadata probes are invalidated, not awaited.
        const epoch = generation
        const complete = await waitForCommit()
        if (!current()) return { cancel: true }
        if (complete) return
        if (generation === epoch) {
          changing = false
          transitionOrigin = null
        }
        return { cancel: true }
      })
    }
    on("session_switch", (event, c) => {
      if (event.reason === "resume") beginResume(c)
      else advance(c, false)
    })
    on("session_clear", (_event, c) => {
      if (!active(c) || c.sessionManager !== ctx?.sessionManager) return
      pendingClear = null
      advance(c, false)
    })
    for (const event of ["session_branch", "session_tree"]) {
      on(event, (_event, c) => advance(c, false))
    }
    // A new admitted turn also settles a handoff cancelled by another extension.
    on("agent_start", (_event, c) => {
      if (!active(c)) return
      if (changing && !handoffReadback) advance(c, false)
    })
    on("session_shutdown", (event, c) => {
      if (!active(c)) return
      if (event.reason === "reload" && reloadContractAvailable(pi, owner)) {
        // Freeze before OMP detaches old hooks. Keep the event subscription,
        // pending clear, model publication receipt, commit promise and wire IDs.
        if (!owner || c.agent.id !== ctx?.agent.id || c.sessionManager !== ctx.sessionManager ||
            !sameBinding(identity(c), c, pi) || changing || pendingResume ||
            owner.isSessionTransitioning !== false ||
            (rebindPending && !sameBinding(rebindPending, c, pi))) {
          closeChannel()
          return
        }
        suspended = { ...identity(c), version: pi.pi.VERSION, prior: next }
        rebindPending = null
        ++generation
        handoffReadback = null
        registration = null
        return
      }
      closeChannel()
    })
  }
}
