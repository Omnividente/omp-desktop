// Test-only companion, never bundled with Desktop. The hosted fixture
// consumes one explicit /clear after the ordinary Desktop input handler,
// holds/releases the genuine process-wide pause gate, and vetoes one actual
// same-file switch. No test provider call or project relocation is made.
import { Agent, AgentPauseGate, agentPauseGate } from "@oh-my-pi/pi-agent-core"
import { appendFileSync, existsSync, lstatSync, readFileSync, realpathSync, unlinkSync } from "node:fs"
import { join } from "node:path"
import { homedir } from "node:os"
import { createHash } from "node:crypto"
const fixture = __PAUSE_FIXTURE__
const known = new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max", "persistent", "auto"])
const canonical = value => { try { return realpathSync(value) } catch { return null } }
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex")
export default async function (pi) {
  // The startup log is independent of the observation loop. It contains only
  // a fixed enum, booleans and the local identity used for ownership checks.
  const startupFile = join(fixture.control, "startup.jsonl")
  let startupSeq = 0
  let startupPhase = "import"
  let diagnosticStop = false
  const startup = (phase, flags = {}) => {
    if (startupSeq >= 8) return
    appendFileSync(startupFile, JSON.stringify({pid:process.pid,seq:++startupSeq,phase,...flags})+"\n", {mode:0o600})
  }
  const version = pi.pi.VERSION === "19.8.14"
  let core
  try { core = await import("@oh-my-pi/pi-agent-core") }
  catch { startup("import-failed", { version }); throw Error("host-import") }
  const importFlags = { version, sameAgent:core.Agent===Agent,
    sameGateClass:core.AgentPauseGate===AgentPauseGate,
    sameGate:core.agentPauseGate===agentPauseGate,
    gateInstance:agentPauseGate instanceof AgentPauseGate,
    pauseBoolean:typeof agentPauseGate.paused==="boolean" }
  startup("import",importFlags)
  if (!Object.values(importFlags).every(Boolean)) throw Error("host-import")
  let context, timer, release, last = "", sequence = 0, op = 0, cleared = 0, clearEvents = 0,
    veto = "not-requested", vetoEvents = 0, switchEvents = 0, inputCount = 0,
    turns = 0, tools = 0, providers = 0, shutdown = "not-requested", error = null
  const path = join(fixture.control, "observer.jsonl")
  const sameFile = (a,b) => {const left=canonical(a),right=canonical(b);return left!==null&&right!==null&&left===right}
  const contextFlags = c => ({ main:c?.agent?.kind==="main", tui:c?.mode==="tui",
    cwd:sameFile(c?.cwd,fixture.workspace), home:sameFile(homedir(),fixture.home),
    id:c?.sessionManager?.getSessionId()===fixture.id,
    file:sameFile(c?.sessionManager?.getSessionFile(),fixture.file) })
  const active = c => Object.values(contextFlags(c)).every(Boolean)
  function sessionFor(c) {return pi.pi.AgentRegistry.global().get(c.agent.id)?.session}
  function ownerFlags(c) {
    const s=sessionFor(c)
    return { registrySession:!!s, notDisposed:!!s&&!s.isDisposed,
      manager:!!s&&s.sessionManager===c.sessionManager,
      ownerClass:!!s&&s.agent.constructor===Agent&&s.agent instanceof Agent }
  }
  function owner(c) {
    if (!active(c)) return null
    const s=sessionFor(c)
    return s && !s.isDisposed && s.sessionManager === c.sessionManager &&
      s.agent.constructor === Agent && s.agent instanceof Agent ? s : null
  }
  function emit() {
    if (sequence >= 100) return
    let row
    if (error) row = { pid: process.pid, error }
    else {
      startupPhase="owner"
      const s = owner(context)
      if (!s) return
      startupPhase="entries"
      const entries = s.sessionManager.getEntriesView()
      if (entries.length > 150) { error = "entry-cap"; return emit() }
      startupPhase="model"
      const m = context.models.current()
      if (!m || m !== s.model) { error = "model-identity"; return emit() }
      startupPhase="effort"
      const level = pi.getThinkingLevel(), configured = s.configuredThinkingLevel()
      if (!known.has(level) || !known.has(configured)) { error = "effort"; return emit() }
      startupPhase="editor"
      const text = context.ui.getEditorText()
      startupPhase="state"
      row = {
        pid: process.pid, version: pi.pi.VERSION, mode: context.mode, id: fixture.id,
        ownerClass: true, namespaceIdentity: true, gateClass: true,
        paused: agentPauseGate.paused, idleAgentPaused: s.agent.isPaused,
        streaming: s.isStreaming, transitioning: s.isSessionTransitioning,
        compacting: s.isCompacting || s.isBackgroundCompacting, retrying: s.isRetrying,
        aborting: s.isAborting, approvals: context.getPendingToolApprovals().length,
        plan: !!context.getPendingPlanReview(), pending: context.hasPendingMessages(),
        model: m.provider + "/" + m.id, effective: level, configured,
        effort: entries.filter(e => e.type === "thinking_level_change").map(e => ({
          id: e.id, level: e.thinkingLevel, configured: e.configured ?? null
        })),
        otherDigest: digest(entries.filter(e => e.type !== "thinking_level_change")),
        messageCount: entries.filter(e => e.type === "message").length,
        draft: text === "" ? "empty" : text === "/clear" ? "clear" :
          text === "/omp-witness-veto" ? "veto" : "other",
        op, cleared, clearEvents, veto, vetoEvents, switchEvents, inputCount,
        turns, tools, providers, shutdown
      }
    }
    startupPhase="encode"
    const signature = JSON.stringify(row)
    if (signature === last) return
    last = signature
    if (++sequence === 100) row = { pid: process.pid, error: "row-cap" }
    startupPhase="append"
    appendFileSync(path, JSON.stringify({ ...row, seq: sequence }) + "\n", { mode: 0o600 })
  }
  function fail(code) { error = code; emit() }
  function ready(s) {
    return s && !s.isStreaming && !s.isSessionTransitioning && !s.isCompacting &&
      !s.isBackgroundCompacting && !s.isRetrying && !s.isAborting &&
      context.getPendingToolApprovals().length === 0 && !context.getPendingPlanReview() &&
      !context.hasPendingMessages() && context.ui.getEditorText() === ""
  }
  function tick() {
    try {
      // Diagnostic-only stop: no input or setter, even if the exact owner
      // check failed. Only the exact synthetic main TUI binding may stop.
      const stop=join(fixture.control,"startup-stop.json")
      if (active(context)&&shutdown==="not-requested"&&op===0&&inputCount===0&&existsSync(stop)) {
        const st=lstatSync(stop)
        const request={pid:process.pid,id:fixture.id,action:"startup-stop"}
        if (!st.isFile()||st.isSymbolicLink()||st.size>200||
            JSON.stringify(JSON.parse(readFileSync(stop,"utf8")))!==JSON.stringify(request)) {fail("diagnostic-stop-marker");return}
        diagnosticStop=true;shutdown="requested";unlinkSync(stop)
        startup("stop-requested")
        context.shutdown();return
      }
      emit()
      if (error || shutdown !== "not-requested" || op >= 3) return
      const marker = join(fixture.control, "request-" + (op + 1) + ".json")
      if (!existsSync(marker)) return
      const s = owner(context), st = lstatSync(marker)
      if (!ready(s) || !st.isFile() || st.isSymbolicLink() || st.size > 200) { fail("marker-precondition"); return }
      const action = ["hold", "thaw", "stop"][op]
      const expected = { pid: process.pid, id: fixture.id, action }
      if (JSON.stringify(JSON.parse(readFileSync(marker, "utf8"))) !== JSON.stringify(expected)) { fail("marker"); return }
      if (action === "hold") {
        if (cleared !== 1 || release || agentPauseGate.paused || s.agent.isPaused) { fail("hold"); return }
        release = agentPauseGate.hold()
      } else if (action === "thaw") {
        if (!release || !agentPauseGate.paused) { fail("thaw"); return }
        release()
        release = null
      } else {
        if (release || agentPauseGate.paused || veto !== "complete") { fail("stop"); return }
        shutdown = "requested"
      }
      unlinkSync(marker)
      ++op
      emit()
      if (action === "stop") context.shutdown()
    } catch { const code="observer-"+startupPhase;try{fail(code)}catch{startup("observer-write-error")} }
  }
  pi.on("session_start", (_e, c) => {
    let flags
    try { flags=contextFlags(c);startup("context",flags) }
    catch {startup("context-error");return}
    if (!Object.values(flags).every(Boolean)) return
    context = c
    try {startup("owner",ownerFlags(c))}
    catch {startup("owner-error")}
    try {timer=c.setInterval(tick,50)}
    catch {startup("timer-error");return}
    tick()
  })
  pi.on("input", (e, c) => {
    if (!active(c)) return
    ++inputCount
    if (e.source === "interactive" && !e.images?.length && e.text === "/clear" && cleared === 0) {
      ++cleared
      emit()
      return { handled: true } // C2's earlier handler has armed pendingClear.
    }
    if (e.source === "interactive" && !e.images?.length &&
        e.text === "/omp-witness-veto" && op === 2 && veto === "not-requested") return
    fail("unexpected-input")
    return { handled: true }
  })
  pi.on("session_clear", (_e, c) => { if (active(c)) { ++clearEvents; fail("unexpected-clear") } })
  pi.on("session_before_switch", (_e, c) => {
    if (!active(c)) return
    if (veto !== "requested") { fail("unexpected-switch"); return { cancel: true } }
    ++vetoEvents
    emit()
    return { cancel: true }
  })
  pi.on("session_switch", (_e, c) => { if (active(c)) { ++switchEvents; fail("unexpected-switch-commit") } })
  pi.on("before_agent_start", (_e,c) => { if (active(c)) { ++turns; fail("unexpected-turn") } })
  pi.on("agent_start", (_e,c) => { if (active(c)) { ++turns; fail("unexpected-agent") } })
  pi.on("tool_execution_start", (_e,c) => { if (active(c)) { ++tools; fail("unexpected-tool") } })
  pi.on("after_provider_response", (_e,c) => { if (active(c)) { ++providers; fail("unexpected-provider") } })
  pi.registerCommand("omp-witness-veto", {
    description: "Synthetic proof: veto one native same-file handoff",
    handler: async (args, c) => {
      if (!active(c) || args.trim() !== "" || op !== 2 || veto !== "not-requested" ||
          !ready(owner(c)) || typeof c.switchSession !== "function") { fail("veto-precondition"); return }
      veto = "requested"
      emit()
      try {
        const result = await c.switchSession(fixture.file)
        if (!result?.cancelled || vetoEvents !== 1) { fail("veto-result"); return }
        veto = "complete"
        emit()
      } catch { fail("veto") }
    },
  })
  pi.on("session_shutdown", (_e, c) => {
    if (!active(c)) return
    if (release) release()
    release = null
    if (timer !== undefined) c.clearTimer(timer)
    if (diagnosticStop&&shutdown==="requested"&&op===0&&inputCount===0) {
      startup("stop-complete");return
    }
    if (shutdown !== "requested" || op !== 3) { fail("unexpected-shutdown"); return }
    // May already be disposed; record a bounded explicit lifecycle receipt.
    appendFileSync(path, JSON.stringify({ pid:process.pid, seq:++sequence, shutdown:"complete" })+"\n", {mode:0o600})
  })
}
