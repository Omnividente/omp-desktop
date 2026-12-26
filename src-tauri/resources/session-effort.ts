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
  let baseline = null
  let lastSet = null
  let frame = ""
  let lastRequest = 0
  let stopped = false
  let runningTurn = false
  let compacting = false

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
    baseline = c.sessionManager.getLeafId() ?? null
    lastSet = null
    if (!inTransition) { runningTurn = false; compacting = false }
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
  function currentConfigured(model, effective) {
    // Pre-activation/archive entries are NOT proof of current configuration.
    // Read only selector metadata of at most 128 entries added since activation
    // or the last explicit receipt. A model event is a barrier.
    let entry = ctx.sessionManager.getLeafEntry()
    for (let n = 0; n < 128; n++) {
      if (lastSet && (entry?.id ?? null) === lastSet.cursor) {
        return lastSet.provider === model.provider && lastSet.modelId === model.id && lastSet.level === effective
          ? lastSet.level : null
      }
      if (!entry || entry.id === baseline || entry.type === "model_change") break
      if (entry.type === "thinking_level_change") {
        const configured = entry.configured
        return configured === "auto" || (LEVELS.includes(configured) && configured === effective)
          ? configured : null
      }
      if (!entry.parentId) break
      entry = ctx.sessionManager.getEntry(entry.parentId)
    }
    return null
  }
  function recentlyFallback() {
    // A runtime fallback marker can precede Desktop's file watcher. Never
    // mutate a model positively recorded as fallback. No archive is used
    // to prove capability or selection, only to conservatively refuse.
    let entry = ctx.sessionManager.getLeafEntry()
    for (let n = 0; entry && n < 128; n++) {
      if (entry.type === "model_change") return entry.resolvedModelIsFallback === true || entry.role === "fallback"
      if (entry.type === "retry_fallback_applied") return true
      entry = entry.parentId ? ctx.sessionManager.getEntry(entry.parentId) : null
    }
    return false
  }
  function beginResume(c) {
    if (!active(c)) return
    // OMP 19.8.14 emits this hook before installing the target model and
    // restoring its configured effort. Its candidate is NOT a live selection.
    ++generation
    changing = true
    ctx = c
    baseline = c.sessionManager.getLeafId() ?? null
    lastSet = null
    pendingResume = {
      id: c.sessionManager.getSessionId(),
      path: c.sessionManager.getSessionFile() ?? null,
      cursor: baseline,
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
  function snapshot() {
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
    // During a handoff, the old still-current session is an exact logical
    // target at this instant. A staged/new identity is not eligible until
    // the completion event; old pre-handoff request epochs never match.
    if (changing && (!transitionOrigin || transitionOrigin.id !== sessionId || transitionOrigin.path !== sessionPath)) return null
    const m = ctx.models.current()
    if (!m || typeof m.provider !== "string" || typeof m.id !== "string") return null
    const supportedLevels = supported(m)
    const actual = pi.getThinkingLevel()
    const effectiveLevel = LEVELS.includes(actual) ? actual : null
    const canSet = supportedLevels.length > 0 && !runningTurn && !compacting && !recentlyFallback() && ctx.isIdle() && !ctx.hasPendingMessages() &&
      typeof ctx.getPendingToolApprovals === "function" && ctx.getPendingToolApprovals().length === 0 &&
      typeof ctx.getPendingPlanReview === "function" && !ctx.getPendingPlanReview()
    return {
      runtimeGeneration: generation,
      sessionId,
      sessionPath,
      provider: m.provider,
      modelId: m.id,
      effectiveLevel,
      configuredLevel: currentConfigured(m, effectiveLevel),
      supportedLevels,
      canSet,
    }
  }
  function matches(s, target) {
    return target && s && s.runtimeGeneration === target.runtimeGeneration &&
      s.sessionId === target.sessionId && s.sessionPath === target.sessionPath &&
      s.provider === target.provider && s.modelId === target.modelId
  }
  function respond(req, ok, state = null) {
    if (!socket?.destroyed) {
      const row = JSON.stringify({ id: req.id, ok, state }) + "\n"
      if (Buffer.byteLength(row) <= MAX_FRAME) socket.write(row)
      else socket.destroy()
    }
  }
  const liveDeadline = (req) => Number.isSafeInteger(req.deadline) &&
    req.deadline >= Date.now() && req.deadline <= Date.now() + 1000
  function request(raw) {
    let req
    try { req = JSON.parse(raw) } catch { socket.destroy(); return }
    if (!req || req.token !== token || !Number.isSafeInteger(req.id) || req.id <= lastRequest ||
        !["get", "set"].includes(req.op)) {
      socket.destroy()
      return
    }
    lastRequest = req.id
    if (!liveDeadline(req)) { respond(req, false); return }
    try {
      const before = snapshot()
      if (req.op === "get") { respond(req, !!before, before); return }
      const target = req.target
      if (!matches(before, target) || !before.canSet || !before.supportedLevels.includes(target.level) ||
          !liveDeadline(req)) { respond(req, false); return }
      // The public ExtensionAPI's synchronous setter is session-only. Even a
      // request equal to the effective level matters if Auto was configured.
      // No await or terminal/editor access between validation and mutation.
      pi.setThinkingLevel(target.level)
      const after = snapshot()
      if (!matches(after, target) || after.effectiveLevel !== target.level) {
        lastSet = null
        respond(req, false)
        return
      }
      lastSet = {
        provider: after.provider,
        modelId: after.modelId,
        level: target.level,
        cursor: ctx.sessionManager.getLeafId() ?? null,
      }
      respond(req, true, { ...after, configuredLevel: target.level })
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
        if (rows.length === 1) request(rows[0])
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
  // A new admitted turn also establishes that a cancelled handoff or
  // interrupted manual compaction is no longer in progress.
  pi.on("agent_start", (_event, c) => {
    if (!active(c)) return
    if (changing) advance(c, false)
    runningTurn = true
    compacting = false
  })
  pi.on("agent_end", (_event, c) => { if (active(c)) runningTurn = false })
  pi.on("session.compacting", (_event, c) => { if (active(c)) compacting = true })
  pi.on("session_compact", (_event, c) => { if (active(c)) compacting = false })
  pi.on("session_shutdown", (_event, c) => {
    if (!active(c)) return
    advance(c, true)
    stopped = true
    socket?.destroy()
  })
}
