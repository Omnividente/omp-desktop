import { useLayoutEffect, useMemo, useRef, useState } from "react"
import { getSessionEffortState, setSessionEffort, type SessionEffortState } from "./api"
import type { TerminalTab } from "./types"

// Only outstanding native writes survive leaving/reopening the controls. A new
// view waits for completion, then reads its own state; it never consumes that receipt.
const writingProcesses = new Map<string, Promise<SessionEffortState>>()
const fixedLevels = new Set([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "persistent",
])
const isKnown = (value: string | null) =>
  value === null || value === "auto" || fixedLevels.has(value)

export function effortIdentity(state: SessionEffortState) {
  return JSON.stringify([
    state.terminalId,
    state.scope,
    state.generation,
    state.runtimeGeneration,
    state.sessionId,
    state.sessionPath,
    state.boundSessionPath,
    state.provider,
    state.modelId,
  ])
}

type Binding = {
  terminalId: string
  processId: number
  expectedScope: number
  expectedGeneration: number
  sessionId: string | null
  sessionPath: string | null
  fresh: boolean
  model: string | null
}

function matches(state: SessionEffortState | null, b: Binding): state is SessionEffortState {
  return (
    !!state &&
    state.terminalId === b.terminalId &&
    state.scope === b.expectedScope &&
    state.generation === b.expectedGeneration &&
    Number.isSafeInteger(state.runtimeGeneration) &&
    state.runtimeGeneration > 0 &&
    typeof state.sessionId === "string" &&
    state.sessionId.length > 0 &&
    // Rust attests the Desktop-owned bound path separately from the raw
    // runtime spelling. Never normalize or send a rewritten runtime path.
    (b.fresh
      ? state.boundSessionPath === null &&
        (state.sessionPath === null ||
          (typeof state.sessionPath === "string" && state.sessionPath.length > 0))
      : !!b.sessionId &&
        !!b.sessionPath &&
        state.sessionId === b.sessionId &&
        state.boundSessionPath === b.sessionPath &&
        typeof state.sessionPath === "string" &&
        state.sessionPath.length > 0) &&
    typeof state.provider === "string" &&
    state.provider.length > 0 &&
    typeof state.modelId === "string" &&
    state.modelId.length > 0 &&
    (!b.model || b.model === state.provider + "/" + state.modelId) &&
    Array.isArray(state.supportedLevels) &&
    state.supportedLevels.every((level) => fixedLevels.has(level)) &&
    new Set(state.supportedLevels).size === state.supportedLevels.length &&
    typeof state.canSet === "boolean" &&
    isKnown(state.effectiveLevel) &&
    isKnown(state.configuredLevel)
  )
}

type View = {
  binding: Binding
  state: SessionEffortState | null
  status: "loading" | "ready" | "unavailable" | "setting"
  rejected: boolean
}

// This channel describes the running extension. Its snapshots are never fed to
// the journal cursor, launch defaults, provider pin or relative PTY switch.
export function useSessionEffort(tab: TerminalTab, enabled: boolean) {
  const {
    id: terminalId,
    processId,
    toolApprovalScope: expectedScope,
    sessionId,
    sessionPath,
  } = tab
  const expectedGeneration = tab.selection?.generation ?? 0
  // OMP can reserve a future file before Desktop has a file to watch. This
  // path stays bridge-local; the runtime identity is still required on every set.
  const fresh =
    sessionId === null &&
    sessionPath === null &&
    !tab.requiresLiveSelection &&
    (tab.selection?.phase === "waiting" ||
      tab.selection?.phase === "fresh" ||
      tab.selection?.phase === "requested")
  const evidence = tab.selection?.modelEvidence
  const model =
    evidence && evidence.scope === expectedScope && evidence.generation === expectedGeneration
      ? evidence.selector
      : null
  const binding = useMemo<Binding | null>(
    () =>
      enabled &&
      processId &&
      expectedScope &&
      Number.isSafeInteger(expectedScope) &&
      expectedScope > 0 &&
      Number.isSafeInteger(expectedGeneration) &&
      expectedGeneration >= 0
        ? {
            terminalId,
            processId,
            expectedScope,
            expectedGeneration,
            sessionId,
            sessionPath,
            fresh,
            model,
          }
        : null,
    [
      enabled,
      terminalId,
      processId,
      expectedScope,
      expectedGeneration,
      sessionId,
      sessionPath,
      fresh,
      model,
    ],
  )
  const [view, setView] = useState<View | null>(null)
  const write = useRef<((from: SessionEffortState, level: string) => void) | null>(null)

  useLayoutEffect(() => {
    if (!binding) return
    const { terminalId, expectedGeneration, expectedScope } = binding
    const request = { terminalId, expectedGeneration, expectedScope }
    const processKey = JSON.stringify([terminalId, binding.processId])
    let live = true
    let visible = !document.hidden && document.hasFocus()
    let sequence = 0
    let setting = false
    let last: SessionEffortState | null = null
    let rejected = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const publish = (status: View["status"]) => {
      if (!live) return
      const next = { binding, state: last, status, rejected }
      setView((previous) =>
        previous?.binding === binding &&
        previous.status === status &&
        previous.rejected === rejected &&
        JSON.stringify(previous.state) === JSON.stringify(next.state)
          ? previous
          : next,
      )
    }
    const schedule = (ms: number) => {
      clearTimeout(timer)
      if (live && visible && !setting) timer = setTimeout(() => void read(), ms)
    }
    async function read() {
      if (!live || !visible || setting) return
      const seq = ++sequence
      const pending = writingProcesses.get(processKey)
      if (pending) {
        publish("setting")
        await pending.catch(() => null)
        if (!live || !visible || sequence !== seq) return
      }
      let received: SessionEffortState | null = null
      try {
        received = await getSessionEffortState(request)
      } catch {
        /* Older or disconnected runtime. */
      }
      if (!live || !visible || sequence !== seq) return
      last = matches(received, binding!) ? received : null
      publish(last ? "ready" : "unavailable")
      schedule(last ? 2500 : 5000)
    }
    write.current = async (from, level) => {
      if (
        !live ||
        !visible ||
        setting ||
        writingProcesses.has(processKey) ||
        !last?.canSet ||
        effortIdentity(from) !== effortIdentity(last) ||
        !last.supportedLevels.includes(level) ||
        !fixedLevels.has(level)
      )
        return
      // An absolute no-op is still verified by the runtime. Never suppress it
      // just because the effective value (possibly from Auto) already matches.
      clearTimeout(timer)
      const seq = ++sequence
      setting = true
      rejected = false
      publish("setting")
      let received: SessionEffortState | null = null
      const flight = setSessionEffort(last, level)
      writingProcesses.set(processKey, flight)
      try {
        received = await flight
      } catch {
        /* Read back; never retry the write. */
      } finally {
        if (writingProcesses.get(processKey) === flight) writingProcesses.delete(processKey)
      }
      if (!live) return
      setting = false
      if (!visible || sequence !== seq) {
        if (visible) void read()
        return
      }
      const accepted =
        matches(received, binding!) &&
        effortIdentity(from) === effortIdentity(received) &&
        received.configuredLevel === level
      last = accepted ? received : null
      rejected = !accepted
      publish(last ? "ready" : "unavailable")
      schedule(accepted ? 2500 : 0)
    }
    const changeVisibility = (next: boolean) => {
      if (visible === next) return
      visible = next
      ++sequence
      clearTimeout(timer)
      last = null
      publish("loading")
      if (next && !setting) void read()
    }
    const check = () => changeVisibility(!document.hidden && document.hasFocus())
    const blur = () => changeVisibility(false)
    window.addEventListener("focus", check)
    window.addEventListener("blur", blur)
    document.addEventListener("visibilitychange", check)
    publish("loading")
    if (visible) void read()
    return () => {
      live = false
      write.current = null
      clearTimeout(timer)
      window.removeEventListener("focus", check)
      window.removeEventListener("blur", blur)
      document.removeEventListener("visibilitychange", check)
    }
  }, [binding])

  return {
    view: view?.binding === binding ? view : null,
    set: (state: SessionEffortState, level: string) => write.current?.(state, level),
  }
}
