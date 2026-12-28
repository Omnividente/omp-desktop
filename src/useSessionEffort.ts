import { useLayoutEffect, useMemo, useRef, useState } from "react"
import {
  getSessionEffortState,
  setSessionEffort,
  setSessionModel,
  type SessionEffortState,
} from "./api"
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

// GTK delivers a native selection around the focus-return transition. A
// trusted choice already captured may wait for its exact GET, but an empty
// returned gesture is never authority for a delayed selection.
export const NATIVE_EFFORT_RETURN_MS = 500
// A captured native choice normally returns focus immediately, then needs
// one bounded local bridge GET (650ms wire timeout). Never hold it until a
// future unrelated focus return or arbitrarily delayed response.
export const NATIVE_EFFORT_INTENT_MS = 2000
export function nativeEffortKey(
  event: Pick<
    KeyboardEvent,
    "key" | "repeat" | "isComposing" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey"
  >,
  element?: HTMLSelectElement,
): boolean | null {
  if (event.repeat || event.isComposing || event.ctrlKey || event.metaKey) return null
  if (event.altKey) return !event.shiftKey && event.key === "ArrowDown" ? true : null
  if (!event.shiftKey && [" ", "Enter", "F4"].includes(event.key)) return true
  if (["ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(event.key))
    return false
  // Only an actual native typeahead candidate counts as a new choice gesture.
  // An unrelated printable key must not clear a canceled popup's marker.
  if (
    /^[\p{L}\p{N}]$/u.test(event.key) &&
    element &&
    [...element.options].some(
      (option) =>
        !option.disabled &&
        option.textContent?.trim().toLowerCase().startsWith(event.key.toLowerCase()),
    )
  )
    return false
  return null
}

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
  // A new journal observation triggers a fresh read but cannot veto its model.
  observedModel: string | null
}

function matches(state: SessionEffortState | null, b: Binding): state is SessionEffortState {
  return (
    !!state &&
    state.terminalId === b.terminalId &&
    state.scope === b.expectedScope &&
    state.generation === b.expectedGeneration &&
    Number.isSafeInteger(state.runtimeGeneration) &&
    state.runtimeGeneration > 0 &&
    Number.isSafeInteger(state.selectionRevision) &&
    state.selectionRevision >= 0 &&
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
    Array.isArray(state.supportedLevels) &&
    state.supportedLevels.every((level) => fixedLevels.has(level)) &&
    new Set(state.supportedLevels).size === state.supportedLevels.length &&
    typeof state.canSet === "boolean" &&
    typeof state.canSetModel === "boolean" &&
    typeof state.clearPending === "boolean" &&
    (!state.clearPending || !state.canSetModel) &&
    isKnown(state.effectiveLevel) &&
    isKnown(state.configuredLevel)
  )
}

type View = {
  binding: Binding
  state: SessionEffortState | null
  preview: SessionEffortState | null
  status: "loading" | "ready" | "unavailable" | "setting" | "settingModel" | "refreshing"
  rejected: Change["kind"] | null
  modelKey: number
  queued: Change | null
}

type Change =
  { kind: "effort"; level: string } | { kind: "model"; provider: string; modelId: string }

// A compaction or retry can delay a choice, but never authorizes a write.
// A reset, handoff, provisional model or lost connection cannot hold an intent.
export function canChoose(state: SessionEffortState, kind: Change["kind"]) {
  if (kind === "model" ? state.canSetModel : state.canSet) return true
  const reason = kind === "model" ? state.modelBlock : state.effortBlock
  return !state.clearPending && (reason === "compaction" || reason === "retry")
}

function allowed(state: SessionEffortState, change: Change) {
  return (
    canChoose(state, change.kind) &&
    (change.kind === "model"
      ? state.provider !== change.provider || state.modelId !== change.modelId
      : state.supportedLevels.includes(change.level) && fixedLevels.has(change.level))
  )
}

function selectionStamp(state: SessionEffortState) {
  return JSON.stringify([effortIdentity(state), state.selectionRevision, state.configuredLevel])
}

function acknowledges(from: SessionEffortState, to: SessionEffortState, change: Change) {
  return change.kind === "model"
    ? from.runtimeGeneration === to.runtimeGeneration &&
        from.sessionId === to.sessionId &&
        from.sessionPath === to.sessionPath &&
        to.provider === change.provider &&
        to.modelId === change.modelId
    : effortIdentity(from) === effortIdentity(to) && to.configuredLevel === change.level
}

type NativeChoice = {
  element: HTMLSelectElement
  trusted: boolean
  canSet: () => boolean
}
type NativePick = {
  element: HTMLSelectElement
  identity: string
  suspended: boolean
  returned: boolean
  returnDeadline?: number
  kind: Change["kind"]
  intent?: { change: Change; choice: NativeChoice; deadline: number }
}
type EffortActions = {
  set: (from: SessionEffortState, change: Change, choice: NativeChoice) => void
  begin: (
    from: SessionEffortState,
    element: HTMLSelectElement,
    mayOpen: boolean,
    kind: Change["kind"],
  ) => void
  end: (element: HTMLSelectElement) => void
  cancel: (element: HTMLSelectElement) => void
  cancelQueued: () => void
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
  const observedModel =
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
            observedModel,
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
      observedModel,
    ],
  )
  const [view, setView] = useState<View | null>(null)
  const actions = useRef<EffortActions | null>(null)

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
    // A snapshot can stay on the exact native control while a popup owns
    // window focus. It must not be used as write authority until re-read.
    let confirmed = false
    let pick: NativePick | null = null
    let queued: { stamp: string; change: Change; canSet: () => boolean } | null = null
    let cancelledElement: HTMLSelectElement | null = null
    let rejected: View["rejected"] = null
    let modelKey = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    let returnTimer: ReturnType<typeof setTimeout> | undefined
    const publish = (status: View["status"], preview: SessionEffortState | null = null) => {
      if (!live) return
      const next = {
        binding,
        state: last,
        preview,
        status,
        rejected,
        modelKey,
        queued: queued?.change ?? null,
      }
      setView((previous) =>
        previous?.binding === binding &&
        previous.status === status &&
        previous.preview === preview &&
        previous.rejected === next.rejected &&
        previous.modelKey === next.modelKey &&
        previous.queued === next.queued &&
        JSON.stringify(previous.state) === JSON.stringify(next.state)
          ? previous
          : next,
      )
    }
    const schedule = (ms: number) => {
      clearTimeout(timer)
      if (live && visible && !setting) timer = setTimeout(() => void read(), ms)
    }
    const inFocus = () => visible && !document.hidden && document.hasFocus()
    const ownsNative = (element: HTMLSelectElement) =>
      element.isConnected && document.activeElement === element
    const stopReturnTimer = () => {
      clearTimeout(returnTimer)
      returnTimer = undefined
    }
    const cancelPick = (blockLateChange = true) => {
      stopReturnTimer()
      if (blockLateChange && pick?.suspended) cancelledElement = pick.element
      pick = null
    }
    const openReturnWindow = (current: NativePick) => {
      if (current.intent) return
      current.returnDeadline = performance.now() + NATIVE_EFFORT_RETURN_MS
      stopReturnTimer()
      returnTimer = setTimeout(() => {
        if (live && pick === current && !current.intent) cancelPick()
      }, NATIVE_EFFORT_RETURN_MS)
    }
    const returnWindowOpen = (current: NativePick) =>
      !current.returned ||
      (current.returnDeadline !== undefined && performance.now() < current.returnDeadline)
    const intentAlive = (current: NativePick) =>
      !!current.intent && performance.now() < current.intent.deadline
    const captureIntent = (current: NativePick, change: Change, choice: NativeChoice) => {
      const intent = { change, choice, deadline: performance.now() + NATIVE_EFFORT_INTENT_MS }
      current.intent = intent
      stopReturnTimer()
      returnTimer = setTimeout(() => {
        if (live && pick === current && current.intent === intent) cancelPick()
      }, NATIVE_EFFORT_INTENT_MS)
    }
    function startWrite(change: Change, choice: NativeChoice, requireNativeFocus = false) {
      const current = last
      if (
        !live ||
        !inFocus() ||
        !confirmed ||
        setting ||
        writingProcesses.has(processKey) ||
        !current ||
        !allowed(current, change) ||
        !choice.element.isConnected ||
        (requireNativeFocus && !ownsNative(choice.element)) ||
        !choice.canSet()
      )
        return false
      cancelPick(false)
      cancelledElement = null
      if (!(change.kind === "model" ? current.canSetModel : current.canSet)) {
        queued = { stamp: selectionStamp(current), change, canSet: choice.canSet }
        rejected = null
        publish("ready")
        schedule(500)
        return true
      }
      return send(current, change)
    }

    function send(current: SessionEffortState, change: Change) {
      queued = null
      // A fixed level matching the effective value may still override Auto.
      clearTimeout(timer)
      const seq = ++sequence
      setting = true
      rejected = null
      publish(change.kind === "model" ? "settingModel" : "setting")
      const flight =
        change.kind === "model"
          ? setSessionModel(current, change.provider, change.modelId)
          : setSessionEffort(current, change.level)
      writingProcesses.set(processKey, flight)
      void (async () => {
        let received: SessionEffortState | null = null
        try {
          received = await flight
        } catch {
          /* Read back; never retry the write. */
        } finally {
          if (writingProcesses.get(processKey) === flight) writingProcesses.delete(processKey)
        }
        if (!live) return
        setting = false
        if (!inFocus() || sequence !== seq) {
          if (visible) void read()
          return
        }
        const accepted = matches(received, binding!) && acknowledges(current, received, change)
        last = accepted ? received : null
        confirmed = !!last
        rejected = accepted ? null : change.kind
        publish(last ? "ready" : "unavailable")
        schedule(accepted ? 2500 : 0)
      })()
      return true
    }

    async function read() {
      if (!live || !inFocus() || setting) return
      const seq = ++sequence
      const pending = writingProcesses.get(processKey)
      if (pending) {
        publish("setting")
        await pending.catch(() => null)
        if (!live || !inFocus() || sequence !== seq) return
      }
      let received: SessionEffortState | null = null
      try {
        received = await getSessionEffortState(request)
      } catch {
        /* Older or disconnected runtime. */
      }
      if (!live || !inFocus() || sequence !== seq) return
      // Preserve focus through our own ACK, but replace the native model
      // menu when a read discovers a different session or source model.
      const previous = last
      last = matches(received, binding!) ? received : null
      const changed =
        last && previous
          ? last.selectionRevision !== previous.selectionRevision ||
            effortIdentity(last) !== effortIdentity(previous)
          : last !== previous
      if (changed) {
        ++modelKey
        // Show an unconfirmed write through its immediate readback. A later
        // disconnect or owner change is a new observation, not a write failure.
        if (previous) rejected = null
      }
      confirmed = !!last
      // Only a user choice from the same armed native popup can cross its
      // temporary loss of window focus. Revalidation never reapplies a value
      // from another renderer binding, model, session or runtime generation.
      if (
        pick &&
        (!last ||
          pick.identity !== selectionStamp(last) ||
          !canChoose(last, pick.kind) ||
          (pick.suspended && !ownsNative(pick.element)) ||
          (pick.intent ? !intentAlive(pick) : !returnWindowOpen(pick)))
      )
        cancelPick()
      if (pick?.intent) {
        const { change, choice } = pick.intent
        const returned = pick.suspended && pick.returned
        if (returned && intentAlive(pick) && startWrite(change, choice, true)) return
        cancelPick()
      }
      // Only a new GET for the original, still-active binding can release a
      // deferred choice. Consume it before invoking native code, even on failure.
      if (queued) {
        const { stamp, change, canSet } = queued
        if (
          !last ||
          selectionStamp(last) !== stamp ||
          last.clearPending ||
          !allowed(last, change) ||
          !canSet()
        ) {
          queued = null
          rejected = change.kind
        } else if (!pick && (change.kind === "model" ? last.canSetModel : last.canSet)) {
          send(last, change)
          return
        }
      }
      publish(last ? "ready" : "unavailable")
      schedule(queued ? 500 : last ? 2500 : 5000)
    }

    actions.current = {
      set(from, change, choice) {
        if (
          !live ||
          setting ||
          writingProcesses.has(processKey) ||
          !last ||
          effortIdentity(from) !== effortIdentity(last) ||
          cancelledElement === choice.element
        )
          return

        const held = pick?.suspended ? pick : null
        if (held) {
          // A native popup may deliver its trusted selection before GTK
          // restores document focus. Keep only the one exact absolute choice,
          // never a click or an event to replay and never send while blurred.
          if (
            !choice.trusted ||
            !allowed(last, change) ||
            !choice.canSet() ||
            held.element !== choice.element ||
            held.kind !== change.kind ||
            held.identity !== selectionStamp(from) ||
            document.hidden ||
            !ownsNative(choice.element)
          )
            return
          if (held.intent || !returnWindowOpen(held)) {
            // A second selection while one is awaiting revalidation, or a
            // late choice after the focus-return window, is ambiguous.
            cancelPick()
            return
          }
          if (!inFocus() || !confirmed) {
            captureIntent(held, change, choice)
            return
          }
          if (held.returned && startWrite(change, choice, true)) return
          cancelPick()
          return
        }
        startWrite(change, choice)
      },
      begin(from, element, mayOpen, kind) {
        if (
          !live ||
          !inFocus() ||
          !confirmed ||
          setting ||
          writingProcesses.has(processKey) ||
          !last ||
          !(kind === "model" ? last.canSetModel : last.canSet) ||
          effortIdentity(from) !== effortIdentity(last) ||
          !element.isConnected ||
          element.disabled
        )
          return
        // New trusted user input starts a new gesture, never revives one
        // cancelled by a different focus, a hidden window or a stale read.
        cancelledElement = null
        if (mayOpen) {
          if (pick && !pick.suspended && pick.element === element) return
          cancelPick(false)
          pick = {
            element,
            kind,
            identity: selectionStamp(last),
            suspended: false,
            returned: false,
          }
        } else {
          cancelPick(false)
        }
      },
      end(element) {
        // GTK moves focus while handling the press, before delivering release.
        // A release without that blur is not an outstanding popup gesture.
        if (pick?.element === element && !pick.suspended) cancelPick(false)
      },
      cancel(element) {
        if (pick?.element === element) cancelPick()
      },
      cancelQueued() {
        if (!queued) return
        queued = null
        if (last) publish("ready")
      },
    }

    const changeVisibility = (next: boolean) => {
      // A genuinely hidden document can never retain a popup interaction,
      // including when it was already unfocused by a native dropdown.
      if (!next && document.hidden && !visible) {
        cancelPick()
        confirmed = false
        last = null
        ++sequence
        clearTimeout(timer)
        publish("loading")
        return
      }
      if (visible === next) return
      visible = next
      ++sequence
      clearTimeout(timer)
      confirmed = false
      if (!next) {
        if (
          !document.hidden &&
          !setting &&
          pick &&
          !pick.suspended &&
          last &&
          pick.identity === selectionStamp(last) &&
          ownsNative(pick.element)
        ) {
          pick.suspended = true
          publish("refreshing")
          return
        }
        // Keep the caption on a visible but inactive window, not the write
        // authority. Focus return always reads again before accepting input.
        cancelPick()
        const preview =
          document.hidden || !last ? null : { ...last, canSet: false, canSetModel: false }
        last = null
        publish("loading", preview)
        return
      }
      if (pick?.suspended) {
        if (!ownsNative(pick.element) || (pick.intent && !intentAlive(pick))) cancelPick()
        else {
          pick.returned = true
          openReturnWindow(pick)
        }
      }
      if (last) publish("refreshing")
      if (!setting) void read()
    }
    const check = () => changeVisibility(!document.hidden && document.hasFocus())
    const blur = () => changeVisibility(false)
    const otherInteraction = (event: Event) => {
      if (!pick) return
      if (
        event.target !== pick.element ||
        (event.type === "pointerdown" && pick.returned) ||
        (event instanceof KeyboardEvent &&
          (pick.returned || nativeEffortKey(event, pick.element) === null))
      )
        cancelPick()
    }
    window.addEventListener("focus", check)
    window.addEventListener("blur", blur)
    document.addEventListener("visibilitychange", check)
    document.addEventListener("pointerdown", otherInteraction, true)
    document.addEventListener("keydown", otherInteraction, true)
    document.addEventListener("focusin", otherInteraction, true)
    publish("loading")
    if (visible) void read()
    return () => {
      live = false
      actions.current = null
      cancelPick()
      clearTimeout(timer)
      window.removeEventListener("focus", check)
      window.removeEventListener("blur", blur)
      document.removeEventListener("visibilitychange", check)
      document.removeEventListener("pointerdown", otherInteraction, true)
      document.removeEventListener("keydown", otherInteraction, true)
      document.removeEventListener("focusin", otherInteraction, true)
    }
  }, [binding])

  return {
    view: view?.binding === binding ? view : null,
    set: (state: SessionEffortState, change: Change, choice: NativeChoice) =>
      actions.current?.set(state, change, choice),
    beginNative: (
      state: SessionEffortState,
      element: HTMLSelectElement,
      mayOpen: boolean,
      kind: Change["kind"],
    ) => actions.current?.begin(state, element, mayOpen, kind),
    endNative: (element: HTMLSelectElement) => actions.current?.end(element),
    cancelNative: (element: HTMLSelectElement) => actions.current?.cancel(element),
    cancelQueued: () => actions.current?.cancelQueued(),
  }
}
