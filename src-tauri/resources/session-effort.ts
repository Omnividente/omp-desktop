// Bundled OMP Desktop extension. Only the authenticated, per-process, local
// control transport may ask for a snapshot or an explicit fixed selector.
import { createConnection } from "node:net"

const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max", "persistent"]
const MAX_FRAME = 16 * 1024
const endpoint = process.env.OMP_DESKTOP_EFFORT_ENDPOINT
const token = process.env.OMP_DESKTOP_EFFORT_TOKEN
// Child tools and subagents do not need the per-process transport credential.
if (endpoint && token) {
  delete process.env.OMP_DESKTOP_EFFORT_ENDPOINT
  delete process.env.OMP_DESKTOP_EFFORT_TOKEN
}

export default function (pi) {
  if (!endpoint || !token || !/^[0-9a-f]{32}$/.test(token)) return
  // The audited OMP host resolves this literal import to its bundled agent
  // core. It is optional and never delays startup or loads on other versions.
  let agentCore = null
  try {
    if (pi.pi.VERSION === "19.8.14") {
      void import("@oh-my-pi/pi-agent-core").then(core => { agentCore = core }, () => {})
    }
  } catch { /* Keep the pre-existing conservative clear fence. */ }
  let ctx = null
  let socket = null
  let generation = 0
  let changing = true
  let transitionOrigin = null
  let pendingResume = null
  let handoffReadback = null
  let owner = null
  let unsubscribe = null
  let settledModel = null
  let pendingModel = null
  let modelRevision = 0
  let writing = false
  let committing = null
  let pendingClear = null
  let frame = ""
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
  function supported(m) {
    if (!m?.reasoning) return []
    const declared = Array.isArray(m.thinking?.efforts) ? m.thinking.efforts : []
    const result = LEVELS.filter((v) => v !== "off" && declared.includes(v))
    // The upstream picker exposes off even for a reasoning model with no
    // positive fixed depths, provided the model can turn thinking off.
    if (!m.thinking?.requiresEffort || m.thinking?.suppressWhenOff === true) result.unshift("off")
    return result
  }
  // Never follow the terminal's focused agent. Only the local session that
  // owns this extension's manager may supply runtime guards or accept writes.
  function mainSession() {
    const session = pi.pi.AgentRegistry?.global().get(ctx.agent.id)?.session
    return session && !session.isDisposed && session.sessionManager === ctx.sessionManager
      ? session : null
  }
  // Live project relocation holds the process pause gate before freezing the
  // journal and releases it after thaw. Agent.isPaused only describes a
  // parked run; an idle agent can have a frozen journal. Reject a duplicate
  // agent-core package or an unavailable/malformed singleton.
  function hostPauseState(session) {
    try {
      if (pi.pi.VERSION !== "19.8.14" || !agentCore || !session?.agent ||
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
  function bindOwner() {
    unsubscribe?.()
    owner = mainSession()
    settledModel = owner?.model
    pendingModel = null
    unsubscribe = owner?.subscribe((event) => {
      if (event.type !== "model_changed") return
      ++modelRevision
      // OMP has already published the incoming object. Settle the PREVIOUS
      // one first, even if an inactive tab never polled between the swaps.
      if (pendingModel) consumeModelChanges(owner)
      // A speculative fallback can reinstall the exact previous object
      // without appending either change. A lookalike is not a rollback.
      pendingModel = owner.model === settledModel ? null : {
        model: owner.model, cursor: owner.sessionManager.getEntriesView().length,
      }
    })
  }
  function consumeModelChanges(session) {
    const entries = session.sessionManager.getEntriesView()
    let latest
    while (pendingModel.cursor < entries.length) {
      const entry = entries[pendingModel.cursor++]
      if (entry.type === "model_change") latest = entry
    }
    if (!latest) return
    const model = pendingModel.model
    if (!model || latest.resolvedModelIsFallback || latest.role === "fallback" ||
        latest.model !== modelSelector(model)) {
      settledModel = null
      return
    }
    settledModel = model
    pendingModel = null
  }
  function modelSettled(session, model) {
    if (pendingModel) consumeModelChanges(session)
    if (pendingModel || session.retryFallbackPrimary()) return false
    settledModel = model
    return true
  }
  // These before-hooks run INSIDE OMP's native transition. Its drain includes
  // veto, rollback and nested requests. Never wait inline (we are one of the
  // hooks it must finish), nor use this as a receipt for pre-dispatch /clear.
  async function observeOutgoingHandoff(c) {
    const session = owner
    if (pi.pi.VERSION !== "19.8.14" || !session || mainSession() !== session ||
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
    if (!active(ctx) || !Number.isSafeInteger(generation) || generation < 1) return null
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
    const supportedLevels = supported(m)
    const actual = pi.getThinkingLevel()
    const effectiveLevel = LEVELS.includes(actual) ? actual : null
    if (!owner && !changing) bindOwner()
    const session = owner && mainSession() === owner ? owner : null
    const configured = session?.configuredThinkingLevel()
    // Streaming and queued user messages are not transitions. Neither setter
    // touches the composer, the approval dialog or the input queue.
    const writable = !!session && (!writing || ownWrite) && !changing && !stopped && session.model === m &&
      session.isSessionTransitioning === false &&
      session.isCompacting === false && session.isBackgroundCompacting === false &&
      session.isRetrying === false && session.isAborting === false && modelSettled(session, m) &&
      ctx.getPendingToolApprovals?.()?.length === 0 && typeof ctx.getPendingPlanReview === "function" &&
      !ctx.getPendingPlanReview()
    const paused = hostPauseState(session)
    return {
      runtimeGeneration: generation,
      sessionId,
      sessionPath,
      provider: m.provider,
      modelId: m.id,
      effectiveLevel,
      configuredLevel: configured === "auto" || configured === effectiveLevel ? configured : null,
      supportedLevels,
      clearPending: pendingClear !== null,
      // The fixed effort setter and its transcript append finish on this stack.
      // A pending /clear blocks the async model setter. Relax its effort
      // fence only with a verified unpaused host; a move can hold reset
      // admission outside isSessionTransitioning while its writer is frozen.
      canSet: writable && paused !== true && (!pendingClear || paused === false) && supportedLevels.length > 0,
      // Only this audited runtime forwards metadataResolved and publishes
      // synchronously. An unknown implementation must not get a stale write.
      canSetModel: writable && paused !== true && !pendingClear && pi.pi.VERSION === "19.8.14" &&
        typeof session.setModelTemporary === "function" &&
        typeof session.modelRegistry?.refreshSelectedModelMetadata === "function",
    }
  }
  function matches(s, target, provider = target?.provider, modelId = target?.modelId) {
    return target && s && s.runtimeGeneration === target.runtimeGeneration &&
      s.sessionId === target.sessionId && s.sessionPath === target.sessionPath &&
      s.provider === provider && s.modelId === modelId
  }
  function respond(req, ok, state = null) {
    if (socket && !socket.destroyed && !stopped) {
      const row = JSON.stringify({ id: req.id, ok, state }) + "\n"
      if (Buffer.byteLength(row) <= MAX_FRAME) socket.write(row)
      else socket.destroy()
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
    writing = true
    try {
      const model = await session.modelRegistry.refreshSelectedModelMetadata(candidate)
      // Comparing IDs alone misses A → C → A while the probe is pending.
      if (revision !== modelRevision || owner !== session || mainSession() !== session ||
          model?.provider !== nextProvider || model.id !== nextModelId || modelSelector(model) !== selector) return null
      const available = exactTarget(session, req.target)
      if (!available || modelSelector(available) !== selector) return null
      const fresh = snapshot(true)
      if (!fresh?.canSetModel || !matches(fresh, req.target) || !liveDeadline(req) ||
          hostPauseState(session) === true) return null
      // 19.8.14: bypass pattern resolution and its second, asynchronous probe.
      // No yield between the live binding check and publication of this object.
      // The setter publishes synchronously but appends the model and effort
      // AFTER reconciliation. Install the barrier before even that first emit.
      committing = Promise.withResolvers()
      await session.setModelTemporary(model, undefined, { metadataResolved: true })
    } finally {
      committing?.resolve(true)
      committing = null
      writing = false
    }
    if (stopped || owner !== session || mainSession() !== session || !liveDeadline(req)) return null
    const after = snapshot()
    // Compaction can block the NEXT write without invalidating this receipt.
    // A competing B@west can have its own valid receipt while B@north
    // is still reconciling. Never acknowledge one route as the other.
    return matches(after, req.target, nextProvider, nextModelId) && session.model === ctx.models.current() &&
      modelSelector(session.model) === selector && (after.canSetModel || modelSettled(session, session.model)) ? after : null
  }
  async function request(raw) {
    let req
    try { req = JSON.parse(raw) } catch { socket.destroy(); return }
    if (!req || req.token !== token || !Number.isSafeInteger(req.id) || req.id <= lastRequest ||
        !["get", "set", "model"].includes(req.op)) {
      socket.destroy()
      return
    }
    lastRequest = req.id
    if (!liveDeadline(req)) { respond(req, false); return }
    try {
      const before = snapshot()
      if (req.op === "get") { respond(req, !!before, before); return }
      const target = req.target
      if (!matches(before, target)) { respond(req, false); return }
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
      if (paused === true || (pendingClear && paused !== false)) {
        respond(req, false)
        return
      }
      pi.setThinkingLevel(target.level)
      const after = snapshot()
      const confirmed = matches(after, target) && after.canSet && after.effectiveLevel === target.level &&
        after.configuredLevel === target.level
      respond(req, !!confirmed, confirmed ? after : null)
    } catch { respond(req, false) }
  }
  function connect() {
    if (stopped || socket) return
    try {
      socket = createConnection(endpoint)
      socket.unref()
      socket.setEncoding("utf8")
      socket.on("error", () => { socket?.destroy() })
      socket.on("data", (chunk) => {
        frame += chunk
        if (Buffer.byteLength(frame) > MAX_FRAME) { socket.destroy(); return }
        const rows = frame.split("\n")
        frame = rows.pop()
        // The host serializes requests; unsolicited multiple frames are invalid.
        if (rows.length > 1) { socket.destroy(); return }
        if (rows.length === 1) void request(rows[0])
      })
    } catch { /* optional channel; never prevent the TUI from launching */ }
  }
  pi.on("session_start", (_event, c) => {
    if (!active(c)) return
    advance(c, false)
    connect()
  })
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
  pi.on("input", async (event, c) => {
    if (!active(c) || event.source !== "interactive" || c.sessionManager !== ctx?.sessionManager) return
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
    const reason = clearBlocked(mainSession())
    if (complete && generation === epoch && c.sessionManager.getSessionId() === id && !reason) return
    if (pendingClear === epoch) pendingClear = null
    return refuseClear(c, reason ?? "Context not cleared. Check the active session and retry /clear after the model switch.")
  })
  for (const event of ["session_before_switch", "session_before_branch", "session_before_tree"]) {
    pi.on(event, async (_event, c) => {
      if (!active(c)) return
      advance(c, true)
      void observeOutgoingHandoff(c).catch(() => {})
      if (!committing) return // Metadata probes are invalidated, not awaited.
      const epoch = generation
      if (await waitForCommit()) return
      if (generation === epoch) {
        changing = false
        transitionOrigin = null
      }
      return { cancel: true }
    })
  }
  pi.on("session_switch", (event, c) => {
    if (event.reason === "resume") beginResume(c)
    else advance(c, false)
  })
  pi.on("session_clear", (_event, c) => {
    if (!active(c) || c.sessionManager !== ctx?.sessionManager) return
    pendingClear = null
    advance(c, false)
  })
  for (const event of ["session_branch", "session_tree"]) {
    pi.on(event, (_event, c) => advance(c, false))
  }
  // A new admitted turn also settles a handoff cancelled by another extension.
  pi.on("agent_start", (_event, c) => {
    if (active(c) && changing && !handoffReadback) advance(c, false)
  })
  pi.on("session_shutdown", (_event, c) => {
    if (!active(c)) return
    advance(c, true)
    stopped = true
    unsubscribe?.()
    socket?.destroy()
  })
}
