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
  if (pi.pi.VERSION !== "19.8.14") throw Error("version")
  const core = await import("@oh-my-pi/pi-agent-core")
  if (core.Agent !== Agent || core.AgentPauseGate !== AgentPauseGate ||
      core.agentPauseGate !== agentPauseGate || !(agentPauseGate instanceof AgentPauseGate)) throw Error("host-import")
  let context, timer, release, last = "", sequence = 0, op = 0, cleared = 0, clearEvents = 0,
    veto = "not-requested", vetoEvents = 0, switchEvents = 0, inputCount = 0,
    turns = 0, tools = 0, providers = 0, shutdown = "not-requested", error = null
  const path = join(fixture.control, "observer.jsonl")
  const active = c => c?.agent?.kind === "main" && c.mode === "tui" &&
    canonical(c.cwd) === canonical(fixture.workspace) && canonical(homedir()) === canonical(fixture.home) &&
    c.sessionManager.getSessionId() === fixture.id &&
    canonical(c.sessionManager.getSessionFile()) === canonical(fixture.file)
  function owner(c) {
    if (!active(c)) return null
    const session = pi.pi.AgentRegistry.global().get(c.agent.id)?.session
    return session && !session.isDisposed && session.sessionManager === c.sessionManager &&
      session.agent.constructor === Agent && session.agent instanceof Agent ? session : null
  }
  function emit() {
    if (sequence >= 100) return
    const s = owner(context)
    if (!s && !error) return
    let row
    if (error) row = { pid: process.pid, error }
    else {
      const entries = s.sessionManager.getEntriesView()
      if (entries.length > 150) { error = "entry-cap"; return emit() }
      const m = context.models.current()
      if (!m || m !== s.model) { error = "model-identity"; return emit() }
      const level = pi.getThinkingLevel(), configured = s.configuredThinkingLevel()
      if (!known.has(level) || !known.has(configured)) { error = "effort"; return emit() }
      const text = context.ui.getEditorText()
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
    const signature = JSON.stringify(row)
    if (signature === last) return
    last = signature
    if (++sequence === 100) row = { pid: process.pid, error: "row-cap" }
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
    } catch { fail("observer") }
  }
  pi.on("session_start", (_e, c) => {
    if (!active(c)) return
    context = c
    timer = c.setInterval(tick, 50)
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
    if (shutdown !== "requested" || op !== 3) { fail("unexpected-shutdown"); return }
    // May already be disposed; record a bounded explicit lifecycle receipt.
    appendFileSync(path, JSON.stringify({ pid:process.pid, seq:++sequence, shutdown:"complete" })+"\n", {mode:0o600})
  })
}
