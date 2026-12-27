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
  let ctx = null
  let socket = null
  let generation = 0
  let changing = true
  let transitionOrigin = null
  let pendingResume = null
  let owner = null
  let unsubscribe = null
  let settledModel = null
  let modelCursor = null
  let writing = false
  let frame = ""
  let lastRequest = 0
  let stopped = false

  const active = (c) => c?.agent?.kind === "main" && c?.mode === "tui"
  function advance(c, inTransition) {
    if (!active(c)) return
    ++generation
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
  function bindOwner() {
    unsubscribe?.()
    owner = mainSession()
    settledModel = owner?.model
    modelCursor = null
    unsubscribe = owner?.subscribe((event) => {
      if (event.type !== "model_changed") return
      // A second swap can arrive between polls. A committed intermediate
      // model invalidates the rollback anchor, even on a background tab.
      if (modelCursor !== null) consumeModelChanges(owner)
      // OMP emits this synchronously BEFORE awaiting provider reconciliation,
      // appending the model_change and arming retryFallbackPrimary(). During
      // that gap even a fresh query for the incoming model must be read-only.
      // OMP cancels a speculative fallback by reinstalling the *same*
      // previous object without appending either change. Never accept a
      // matching selector alone as evidence of that rollback.
      modelCursor = owner.model === settledModel ? null : owner.sessionManager.getEntriesView().length
    })
  }
  function consumeModelChanges(session) {
    const entries = session.sessionManager.getEntriesView()
    let latest
    while (modelCursor < entries.length) {
      const entry = entries[modelCursor++]
      if (entry.type === "model_change") latest = entry
    }
    if (latest) settledModel = null
    return latest
  }
  function modelSettled(session, model) {
    if (modelCursor !== null) {
      const latest = consumeModelChanges(session)
      if (!latest || latest.resolvedModelIsFallback || latest.role === "fallback" ||
          latest.model !== `${model.provider}/${model.id}`) return false
      modelCursor = null
    }
    if (session.retryFallbackPrimary()) return false
    settledModel = model
    return true
  }
  function beginResume(c) {
    if (!active(c)) return
    // OMP 19.8.14 emits this hook before installing the target model and
    // restoring its configured effort. Its candidate is NOT a live selection.
    ++generation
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
      // Same-file reload has no activation marker; keep the channel unavailable
      // until a genuine subsequent admission/lifecycle event. Manual /effort
      // in the actual TUI remains available.
      if (!pendingResume.different || pendingResume.id !== sessionId || pendingResume.path !== sessionPath ||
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
    return {
      runtimeGeneration: generation,
      sessionId,
      sessionPath,
      provider: m.provider,
      modelId: m.id,
      effectiveLevel,
      configuredLevel: configured === "auto" || configured === effectiveLevel ? configured : null,
      supportedLevels,
      canSet: writable && supportedLevels.length > 0,
      // Only this audited runtime forwards metadataResolved and publishes
      // synchronously. An unknown implementation must not get a stale write.
      canSetModel: writable && pi.pi.VERSION === "19.8.14" &&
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
    writing = true
    try {
      const model = await session.modelRegistry.refreshSelectedModelMetadata(candidate)
      if (owner !== session || mainSession() !== session || model?.provider !== nextProvider || model.id !== nextModelId ||
          !exactTarget(session, req.target)) return null
      const fresh = snapshot(true)
      if (!fresh?.canSetModel || !matches(fresh, req.target) || !liveDeadline(req)) return null
      // 19.8.14: bypass pattern resolution and its second, asynchronous probe.
      // No yield between the live binding check and publication of this object.
      await session.setModelTemporary(model, undefined, { metadataResolved: true })
    } finally {
      writing = false
    }
    if (stopped || owner !== session || mainSession() !== session || !liveDeadline(req)) return null
    const after = snapshot()
    // Compaction can block the NEXT write without invalidating this receipt.
    return matches(after, req.target, nextProvider, nextModelId) &&
      session.model === ctx.models.current() && (after.canSetModel || modelSettled(session, session.model)) ? after : null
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
  for (const event of ["session_before_switch", "session_before_branch", "session_before_tree"]) {
    pi.on(event, (_event, c) => advance(c, true))
  }
  pi.on("session_switch", (event, c) => {
    if (event.reason === "resume") beginResume(c)
    else advance(c, false)
  })
  for (const event of ["session_clear", "session_branch", "session_tree"]) {
    pi.on(event, (_event, c) => advance(c, false))
  }
  // A new admitted turn also settles a handoff cancelled by another extension.
  pi.on("agent_start", (_event, c) => {
    if (active(c) && changing) advance(c, false)
  })
  pi.on("session_shutdown", (_event, c) => {
    if (!active(c)) return
    advance(c, true)
    stopped = true
    unsubscribe?.()
    socket?.destroy()
  })
}
