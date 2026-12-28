/** @vitest-environment jsdom */

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest"
import * as api from "./api"
import {
  choiceAvailability,
  effortIdentity,
  useSessionEffort,
  nativeEffortKey,
  NATIVE_EFFORT_RETURN_MS,
  NATIVE_EFFORT_INTENT_MS,
} from "./useSessionEffort"
import type { TerminalTab } from "./types"

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const tab: TerminalTab = {
  id: "native-pick",
  label: "Native pick",
  cwd: "/synthetic/project",
  processId: 7,
  toolApprovalScope: 4,
  effortBridge: true,
  sessionId: "native-session",
  sessionPath: "/synthetic/native.jsonl",
  pinnedTitle: null,
  status: "running",
  activity: "idle",
  exitCode: null,
  success: null,
  kind: "agent",
  switching: false,
  switchRecovery: null,
  currentModel: "provider/model",
  currentThinking: undefined,
  currentThinkingConfigured: undefined,
  requiresLiveSelection: true,
  primaryProviderPinned: false,
  primaryProviderPinPending: false,
  selection: {
    phase: "bound",
    through: 10,
    generation: 1,
    modelEvidence: { selector: "provider/model", scope: 4, generation: 1 },
  },
}

const snap: api.SessionEffortState = {
  terminalId: tab.id,
  scope: 4,
  generation: 1,
  runtimeGeneration: 3,
  selectionRevision: 0,
  modelBlock: null,
  effortBlock: null,
  sessionId: tab.sessionId!,
  sessionPath: tab.sessionPath,
  boundSessionPath: tab.sessionPath,
  provider: "provider",
  modelId: "model",
  configuredLevel: null,
  effectiveLevel: "xhigh",
  supportedLevels: ["off", "low", "xhigh"],
  canSet: true,
  canSetModel: true,
  clearPending: false,
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

describe("native effort popup focus revalidation", () => {
  let host: HTMLDivElement, root: Root
  let view: ReturnType<typeof useSessionEffort>, visible: boolean, hidden: boolean, canSet: boolean
  let read: MockInstance<typeof api.getSessionEffortState>
  let write: MockInstance<typeof api.setSessionEffort>

  // The trusted bit is checked at the actual SessionControls DOM handler.
  // This harness drives that handler's internal, exact native-node contract,
  // alongside the real hook and its window/document listeners.
  function Harness({ current = tab }: { current?: TerminalTab }) {
    view = useSessionEffort(current, true)
    const live = view.view?.state
    return (
      <>
        <select
          key={live ? effortIdentity(live) : "unbound"}
          aria-label="native"
          value={live?.configuredLevel ?? ""}
          disabled={!live || choiceAvailability(live, "effort").mode === "blocked"}
          onChange={() => {}}
        >
          {!live?.configuredLevel && <option value="">Choose</option>}
          {live?.supportedLevels.map((level) => (
            <option key={level} value={level}>
              {level}
            </option>
          ))}
        </select>
        <select
          aria-label="model"
          disabled={!live || choiceAvailability(live, "model").mode === "blocked"}
        >
          <option value="other">Other</option>
        </select>
        <textarea aria-label="unrelated focus" />
      </>
    )
  }

  beforeEach(() => {
    vi.useFakeTimers()
    visible = true
    hidden = false
    canSet = true
    vi.spyOn(document, "hasFocus").mockImplementation(() => visible)
    vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden)
    read = vi.spyOn(api, "getSessionEffortState").mockResolvedValue(snap)
    write = vi.spyOn(api, "setSessionEffort").mockImplementation(async (state, level) => ({
      ...state,
      configuredLevel: level,
    }))
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  const control = () => host.querySelector("select")!
  const other = () => host.querySelector("textarea")!
  const render = async (target = tab) =>
    await act(async () => root.render(<Harness current={target} />))
  const tick = async (ms: number) => await act(async () => vi.advanceTimersByTimeAsync(ms))
  const windowBlur = async () => {
    visible = false
    await act(async () => window.dispatchEvent(new Event("blur")))
  }
  const windowFocus = async () => {
    visible = true
    await act(async () => window.dispatchEvent(new Event("focus")))
  }
  const arm = async (element: HTMLSelectElement, mayOpen = true) => {
    await act(async () => {
      view.beginNative(view.view!.state!, element, mayOpen, "effort")
      element.focus()
    })
  }
  const choose = async (element: HTMLSelectElement, level = "off", trusted = true) => {
    await act(async () =>
      view.set(snap, { kind: "effort", level }, { element, trusted, canSet: () => canSet }),
    )
  }
  const compacting: api.SessionEffortState = {
    ...snap,
    canSetModel: false,
    canSet: false,
    modelBlock: "compaction",
    effortBlock: "compaction",
  }
  const queueLow = async (target = tab, state = compacting) => {
    read.mockResolvedValue(state)
    await render(target)
    const element = control()
    expect(element.disabled).toBe(false)
    await choose(element, "low")
    expect(view.view?.queued).toEqual({ kind: "effort", level: "low" })
    return element
  }

  it.each(["compaction", "retry"] as const)(
    "replaces low with the native off choice across popup blur during %s",
    async (reason) => {
      const element = await queueLow(tab, {
        ...compacting,
        modelBlock: reason,
        effortBlock: reason,
      })
      await arm(element)
      await windowBlur()
      await choose(element)
      await windowFocus()
      expect(write).not.toHaveBeenCalled()
      read.mockResolvedValue(snap)
      await tick(2600)
      expect(write).toHaveBeenCalledExactlyOnceWith(snap, "off")
    },
  )

  it("replaces a queued level with a model popup selection without sending a pair", async () => {
    const target = { provider: "other", modelId: "beta" }
    const setModel = vi.spyOn(api, "setSessionModel").mockResolvedValue({ ...snap, ...target })
    await queueLow()
    const element = host.querySelector<HTMLSelectElement>('[aria-label="model"]')!
    await act(async () => {
      view.beginNative(compacting, element, true, "model")
      element.focus()
    })
    await windowBlur()
    const change = { kind: "model", ...target } as const
    await act(async () =>
      view.set(compacting, change, { element, trusted: true, canSet: () => canSet }),
    )
    await windowFocus()
    expect(view.view?.queued).toEqual(change)
    read.mockResolvedValue(snap)
    await tick(3000)
    expect(setModel).toHaveBeenCalledExactlyOnceWith(snap, target.provider, target.modelId)
    expect(write).not.toHaveBeenCalled()
  })

  it.each(["cancel", "ambiguous", "empty", "another action", "open"] as const)(
    "never releases low under a newer native interaction (%s)",
    async (mode) => {
      const element = await queueLow()
      await arm(element)
      if (mode !== "open") {
        await windowBlur()
        if (mode !== "empty") await choose(element)
        if (mode === "cancel") await act(async () => view.cancelNative(element))
        if (mode === "ambiguous") await choose(element, "xhigh")
        if (mode === "another action")
          await act(async () =>
            element.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true })),
          )
        await windowFocus()
      }
      read.mockResolvedValue(snap)
      await tick(5000)
      expect(write).not.toHaveBeenCalled()
      expect(view.view?.queued).toBeNull()
    },
  )

  it("refreshes on first matching journal evidence without losing a queued choice", async () => {
    await queueLow({ ...tab, selection: { ...tab.selection!, modelEvidence: undefined } })
    await render()
    expect(read).toHaveBeenCalledTimes(2)
    expect(view.view?.queued).toEqual({ kind: "effort", level: "low" })
    read.mockResolvedValue(snap)
    await tick(500)
    expect(write).toHaveBeenCalledExactlyOnceWith(snap, "low")
  })

  it("serializes focus refresh behind a pending GET instead of colliding with it", async () => {
    await queueLow()
    const first = deferred<api.SessionEffortState>()
    let reading = false
    let collisions = 0
    read.mockImplementation(async () => {
      if (reading) {
        collisions++
        return null
      }
      reading = true
      const result = await first.promise
      reading = false
      return result
    })
    await tick(500)
    expect(reading).toBe(true)
    await windowBlur()
    await windowFocus()
    await act(async () => first.resolve(compacting))
    expect(collisions).toBe(0)
    expect(view.view?.queued).toEqual({ kind: "effort", level: "low" })
    read.mockResolvedValue(snap)
    await tick(500)
    expect(write).toHaveBeenCalledExactlyOnceWith(snap, "low")
  })

  it.each(["previous", "foreign", "lost", "fresh mismatch"] as const)(
    "revalidates a new popup after a GET overtaken by a confirmed SET (%s)",
    async (result) => {
      await render()
      const prior = deferred<api.SessionEffortState | null>()
      const fresh = deferred<api.SessionEffortState>()
      read.mockReturnValueOnce(prior.promise).mockReturnValueOnce(fresh.promise)
      await tick(2500)
      await choose(control(), "low")
      const confirmed = { ...snap, configuredLevel: "low" }
      expect(view.view?.state).toEqual(confirmed)
      const element = control()
      await arm(element)
      await windowBlur()
      await act(async () =>
        view.set(
          confirmed,
          { kind: "effort", level: "off" },
          { element, trusted: true, canSet: () => canSet },
        ),
      )
      await windowFocus()
      await act(async () =>
        prior.resolve(
          result === "lost" ? null : result === "foreign" ? { ...snap, modelId: "other" } : snap,
        ),
      )
      expect(read).toHaveBeenCalledTimes(3)
      expect(write).toHaveBeenCalledTimes(1)
      await act(async () => fresh.resolve(result === "fresh mismatch" ? snap : confirmed))
      expect(write).toHaveBeenCalledTimes(result === "previous" ? 2 : 1)
      if (result === "previous") expect(write).toHaveBeenLastCalledWith(confirmed, "off")
    },
  )

  it("does not veto a new model's effort with the previous model's empty levels", async () => {
    const from = { ...snap, modelId: "previous", supportedLevels: [], canSet: false }
    const prior = deferred<api.SessionEffortState>()
    const fresh = deferred<api.SessionEffortState>()
    read
      .mockResolvedValueOnce(from)
      .mockReturnValueOnce(prior.promise)
      .mockReturnValueOnce(fresh.promise)
    vi.spyOn(api, "setSessionModel").mockResolvedValue(snap)
    await render()
    await tick(2500)
    const element = host.querySelector<HTMLSelectElement>('[aria-label="model"]')!
    await act(async () =>
      view.set(
        from,
        { kind: "model", provider: snap.provider, modelId: snap.modelId },
        { element, trusted: true, canSet: () => canSet },
      ),
    )
    expect(view.view?.state).toEqual(snap)
    await arm(control())
    await windowBlur()
    await choose(control())
    await windowFocus()
    await act(async () => prior.resolve(from))
    expect(write).not.toHaveBeenCalled()
    await act(async () => fresh.resolve(snap))
    expect(write).toHaveBeenCalledExactlyOnceWith(snap, "off")
  })

  it("never releases a replacement from the GET started before it", async () => {
    const element = await queueLow()
    const prior = deferred<api.SessionEffortState>()
    const fresh = deferred<api.SessionEffortState>()
    read.mockReturnValueOnce(prior.promise).mockReturnValueOnce(fresh.promise)
    await tick(500)
    expect(read).toHaveBeenCalledTimes(2)
    await choose(element)
    await act(async () => prior.resolve(snap))
    await tick(500)
    expect(write).not.toHaveBeenCalled()
    expect(read).toHaveBeenCalledTimes(3)
    await act(async () => fresh.resolve(snap))
    expect(write).toHaveBeenCalledExactlyOnceWith(snap, "off")
  })

  it.each(["busy", null] as const)(
    "distinguishes no sample from lost ownership (%s)",
    async (result) => {
      await queueLow()
      read.mockResolvedValueOnce(result).mockResolvedValue(snap)
      await tick(500)
      expect(write).not.toHaveBeenCalled()
      await tick(5500)
      if (result === "busy") expect(write).toHaveBeenCalledExactlyOnceWith(snap, "low")
      else expect(write).not.toHaveBeenCalled()
    },
  )

  it("rejects an ambiguous popup even if the second native value is no longer available", async () => {
    const element = await queueLow()
    await arm(element)
    await windowBlur()
    await choose(element)
    await choose(element, "max")
    read.mockResolvedValue(snap)
    await windowFocus()
    await tick(5000)
    expect(write).not.toHaveBeenCalled()
    expect(view.view?.rejected).toBe("effort")
  })

  it("preserves the pending observed choice during a short no-sample interval", async () => {
    const element = await queueLow()
    await arm(element)
    await windowBlur()
    await choose(element)
    read.mockResolvedValueOnce("busy").mockResolvedValue(snap)
    await windowFocus()
    expect(write).not.toHaveBeenCalled()
    await tick(500)
    expect(write).toHaveBeenCalledExactlyOnceWith(snap, "off")
  })

  it("revalidates off with a post-choice GET even when focus returned first", async () => {
    const element = await queueLow()
    await arm(element)
    await windowBlur()
    const prior = deferred<api.SessionEffortState>()
    const fresh = deferred<api.SessionEffortState>()
    read.mockReturnValueOnce(prior.promise).mockReturnValueOnce(fresh.promise)
    await windowFocus()
    await choose(element)
    await act(async () => prior.resolve(snap))
    expect(write).not.toHaveBeenCalled()
    await act(async () => fresh.resolve(snap))
    expect(write).toHaveBeenCalledExactlyOnceWith(snap, "off")
  })

  it("ignores a stale handler after process replacement with identical selector fields", async () => {
    await render()
    const stale = view
    await render({ ...tab, processId: 99 })
    await act(async () =>
      stale.set(
        snap,
        { kind: "effort", level: "low" },
        {
          element: control(),
          trusted: true,
          canSet: () => canSet,
        },
      ),
    )
    expect(write).not.toHaveBeenCalled()
    await choose(control())
    expect(write).toHaveBeenCalledExactlyOnceWith(snap, "off")
  })

  it("keeps a busy focus read pending but drops it on hard loss", async () => {
    const element = await queueLow()
    await arm(element)
    await windowBlur()
    await choose(element)
    read.mockResolvedValueOnce("busy").mockResolvedValueOnce(null).mockResolvedValue(snap)
    await windowFocus()
    await tick(7000)
    expect(view.view?.state).toEqual(snap)
    expect(write).not.toHaveBeenCalled()
  })

  it("reconciles an unconfirmed effort write with reads and never sends it again", async () => {
    await queueLow()
    write.mockRejectedValueOnce(new Error("timeout"))
    const actual = { ...snap, configuredLevel: "low", selectionRevision: 1 }
    read.mockResolvedValueOnce(snap).mockResolvedValueOnce("busy").mockResolvedValue(actual)
    await tick(10000)
    expect(write).toHaveBeenCalledExactlyOnceWith(snap, "low")
    expect(view.view?.state).toEqual(actual)
    expect(view.view?.queued).toBeNull()
  })

  const begin = async () => {
    await render()
    const element = control()
    expect(view.view?.status).toBe("ready")
    await arm(element)
    await windowBlur()
    expect(control()).toBe(element)
    expect(control().disabled).toBe(false)
    expect(view.view?.status).toBe("refreshing")
    expect(view.view?.state).toEqual(snap)
    expect(document.activeElement).toBe(element)
    return element
  }

  it.each(["allowed", "blocked", "source", "generation", "revision", "guard"] as const)(
    "revalidates model picks independently of effort on focus return (%s)",
    async (mode) => {
      const from = { ...snap, canSet: false, supportedLevels: [] }
      const target = { provider: "other", modelId: "nested/id" }
      read.mockResolvedValue(from)
      const setModel = vi.spyOn(api, "setSessionModel").mockResolvedValue({ ...snap, ...target })
      await render()
      const element = host.querySelector<HTMLSelectElement>('[aria-label="model"]')!
      await act(async () => {
        view.beginNative(from, element, true, "model")
        element.focus()
      })
      await windowBlur()
      await act(async () =>
        view.set(
          from,
          { kind: "model", ...target },
          { element, trusted: true, canSet: () => canSet },
        ),
      )
      expect(setModel).not.toHaveBeenCalled()
      if (mode === "blocked") read.mockResolvedValue({ ...from, canSetModel: false })
      if (mode === "source") read.mockResolvedValue({ ...from, provider: "moved" })
      if (mode === "generation") read.mockResolvedValue({ ...from, runtimeGeneration: 4 })
      if (mode === "revision") read.mockResolvedValue({ ...from, selectionRevision: 2 })
      if (mode === "guard") canSet = false
      await windowFocus()
      if (mode === "allowed") {
        expect(setModel).toHaveBeenCalledExactlyOnceWith(from, target.provider, target.modelId)
        expect(view.view?.state).toEqual({ ...snap, ...target })
        expect(document.activeElement).toBe(element)
      } else expect(setModel).not.toHaveBeenCalled()
      expect(write).not.toHaveBeenCalled()
    },
  )

  it.each(["blurred", "refocusing", "after-refresh"] as const)(
    "revalidates the same native choice before one absolute write (%s)",
    async (when) => {
      const element = await begin(),
        fresh = deferred<api.SessionEffortState | null>()
      const ack = deferred<api.SessionEffortState>()
      write.mockReturnValueOnce(ack.promise)
      await tick(10_000)
      expect(read).toHaveBeenCalledTimes(1)
      if (when === "blurred") await choose(element)
      expect(write).not.toHaveBeenCalled()
      read.mockReturnValueOnce(fresh.promise)
      await windowFocus()
      expect(read).toHaveBeenCalledTimes(2)
      expect(control()).toBe(element)
      expect(control().disabled).toBe(false)
      if (when === "refocusing") await choose(element)
      expect(write).not.toHaveBeenCalled()
      await act(async () => fresh.resolve(snap))
      if (when === "after-refresh") {
        expect(write).not.toHaveBeenCalled()
        await choose(element)
      }
      expect(write).toHaveBeenCalledExactlyOnceWith(snap, "off")
      expect(view.view?.status).toBe("setting")
      expect(control()).toBe(element)
      await choose(element, "low")
      expect(write).toHaveBeenCalledTimes(1)
      await act(async () => ack.resolve({ ...snap, configuredLevel: "off" }))
      expect(view.view?.state?.configuredLevel).toBe("off")
      expect(control()).toBe(element)
      expect(document.activeElement).toBe(element)
    },
  )

  it.each([
    "escape",
    "tab",
    "other-focus",
    "other-pointer",
    "hidden",
    "second-blur",
    "duplicate",
    "guard",
    "unsupported",
    "runtime",
    "wrong-model",
    "null",
  ] as const)(
    "drops the outstanding popup choice rather than writing at a stale boundary (%s)",
    async (why) => {
      const element = await begin()
      await choose(element)
      const fresh = deferred<api.SessionEffortState | null>()
      read.mockReturnValueOnce(fresh.promise)
      if (why === "escape" || why === "tab")
        await act(async () =>
          element.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: why === "escape" ? "Escape" : "Tab",
              bubbles: true,
            }),
          ),
        )
      if (why === "other-focus") await act(async () => other().focus())
      if (why === "other-pointer")
        await act(async () =>
          other().dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })),
        )
      if (why === "hidden") {
        hidden = true
        await act(async () => document.dispatchEvent(new Event("visibilitychange")))
        expect(control().disabled).toBe(true)
        await tick(10_000)
        expect(read).toHaveBeenCalledTimes(1)
        hidden = false
      }
      if (why === "duplicate") await choose(element, "low")
      await windowFocus()
      if (why === "second-blur") await windowBlur()
      if (why === "guard") canSet = false
      const next =
        why === "unsupported"
          ? { ...snap, supportedLevels: ["low"] }
          : why === "runtime"
            ? { ...snap, runtimeGeneration: 4 }
            : why === "wrong-model"
              ? { ...snap, modelId: "other" }
              : why === "null"
                ? null
                : snap
      await act(async () => fresh.resolve(next))
      expect(write).not.toHaveBeenCalled()
      if ((why === "escape" || why === "tab" || why === "duplicate") && control() === element) {
        // A late event from the canceled native node cannot revive its pick.
        await choose(element)
        expect(write).not.toHaveBeenCalled()
        await arm(element, false)
        await choose(element)
        expect(write).toHaveBeenCalledExactlyOnceWith(snap, "off")
      }
    },
  )

  it("expires an empty returned popup across 30 ordinary polls and refuses a late trusted change", async () => {
    const element = await begin()
    await windowFocus()
    expect(view.view?.status).toBe("ready")
    expect(control()).toBe(element)
    // The earlier implementation left the returned pick armed indefinitely.
    for (let i = 0; i < 30; i++) await tick(2500)
    expect(read).toHaveBeenCalledTimes(32)
    await choose(element)
    expect(write).not.toHaveBeenCalled()
    await arm(element, false)
    await choose(element)
    expect(write).toHaveBeenCalledExactlyOnceWith(snap, "off")
  })

  it("expires a return with no choice even before its fresh GET settles", async () => {
    const element = await begin(),
      fresh = deferred<api.SessionEffortState | null>()
    read.mockReturnValueOnce(fresh.promise)
    await windowFocus()
    await tick(NATIVE_EFFORT_RETURN_MS + 1)
    await choose(element)
    await act(async () => fresh.resolve(snap))
    expect(write).not.toHaveBeenCalled()
    await choose(element)
    expect(write).not.toHaveBeenCalled()
  })

  it("keeps a timely trusted choice for its exact GET, not for the empty-return deadline", async () => {
    const element = await begin(),
      fresh = deferred<api.SessionEffortState | null>()
    read.mockReturnValueOnce(fresh.promise)
    await windowFocus()
    await tick(NATIVE_EFFORT_RETURN_MS - 100)
    await choose(element)
    await tick(NATIVE_EFFORT_RETURN_MS + 100)
    expect(write).not.toHaveBeenCalled()
    await act(async () => fresh.resolve(snap))
    expect(write).toHaveBeenCalledExactlyOnceWith(snap, "off")
  })

  it.each(["before-focus", "waiting-for-read"] as const)(
    "expires a captured native choice before dispatch if its exact transition is delayed (%s)",
    async (when) => {
      const element = await begin(),
        fresh = deferred<api.SessionEffortState | null>()
      await choose(element)
      read.mockReturnValueOnce(fresh.promise)
      if (when === "waiting-for-read") await windowFocus()
      await tick(NATIVE_EFFORT_INTENT_MS + 1)
      if (when === "before-focus") await windowFocus()
      await act(async () => fresh.resolve(snap))
      expect(write).not.toHaveBeenCalled()
      await choose(element)
      expect(write).not.toHaveBeenCalled()
    },
  )

  it.each([
    "Shift",
    "Control",
    "Alt",
    "Meta",
    "F1",
    "F12",
    "MediaPlayPause",
    "Unidentified",
    "z",
  ] as const)("an inert key cannot revive an Escape-canceled native choice (%s)", async (key) => {
    const element = await begin()
    await choose(element)
    await act(async () =>
      element.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    )
    await windowFocus()
    expect(write).not.toHaveBeenCalled()
    const inert = new KeyboardEvent("keydown", { key, bubbles: true })
    const kind = nativeEffortKey(inert, element)
    expect(kind).toBeNull()
    await act(async () => {
      element.dispatchEvent(inert)
      if (kind !== null) view.beginNative(view.view!.state!, element, kind, "effort")
    })
    // A late trusted event from the canceled actual native control stays
    // blocked, even if it is still the exact focused, connected node.
    await choose(element)
    expect(write).not.toHaveBeenCalled()
    await arm(element, false)
    await choose(element)
    expect(write).toHaveBeenCalledExactlyOnceWith(snap, "off")
  })

  it("recognizes only non-repeated opening or actual select navigation/typeahead keys", () => {
    for (const key of [" ", "Enter", "F4"])
      expect(nativeEffortKey(new KeyboardEvent("keydown", { key }))).toBe(true)
    expect(nativeEffortKey(new KeyboardEvent("keydown", { key: "ArrowDown", altKey: true }))).toBe(
      true,
    )
    const native = document.createElement("select")
    for (const text of ["High", "Высокий", "极高"]) {
      const o = document.createElement("option")
      o.textContent = text
      native.append(o)
    }
    const disabled = document.createElement("option")
    disabled.textContent = "Automatic"
    disabled.disabled = true
    native.append(disabled)
    for (const key of ["ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown", "h", "В", "极"])
      expect(nativeEffortKey(new KeyboardEvent("keydown", { key }), native)).toBe(false)
    expect(nativeEffortKey(new KeyboardEvent("keydown", { key: "z" }), native)).toBeNull()
    expect(nativeEffortKey(new KeyboardEvent("keydown", { key: "a" }), native)).toBeNull()
    for (const modifiers of [
      { ctrlKey: true },
      { metaKey: true },
      { altKey: true, ctrlKey: true },
      { repeat: true },
      { isComposing: true },
    ])
      expect(
        nativeEffortKey(new KeyboardEvent("keydown", { key: "ArrowDown", ...modifiers })),
      ).toBeNull()
    expect(nativeEffortKey(new KeyboardEvent("keydown", { key: "F4", altKey: true }))).toBeNull()
    expect(
      nativeEffortKey(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true })),
    ).toBeNull()
  })

  it.each(["pointerdown", "keydown"] as const)(
    "a new interaction after actual focus return cancels the queued stale choice (%s)",
    async (kind) => {
      const element = await begin(),
        fresh = deferred<api.SessionEffortState | null>()
      await choose(element)
      read.mockReturnValueOnce(fresh.promise)
      await windowFocus()
      await act(async () =>
        element.dispatchEvent(
          kind === "pointerdown"
            ? new MouseEvent(kind, { bubbles: true })
            : new KeyboardEvent(kind, { key: "End", bubbles: true }),
        ),
      )
      await act(async () => fresh.resolve(snap))
      expect(write).not.toHaveBeenCalled()
      await choose(element)
      expect(write).not.toHaveBeenCalled()
      await arm(element, false)
      await choose(element)
      expect(write).toHaveBeenCalledExactlyOnceWith(snap, "off")
    },
  )

  it("does not turn a synthetic change, an unrelated element, or absence of selection into a deferred write", async () => {
    const element = await begin()
    await choose(element, "off", false)
    const unrelated = document.createElement("select")
    host.append(unrelated)
    await choose(unrelated, "off", true)
    await windowFocus()
    expect(write).not.toHaveBeenCalled()
    expect(control()).toBe(element)
    expect(document.activeElement).toBe(element)
    expect(read).toHaveBeenCalledTimes(2)
  })

  it("drops the old native intent on a different renderer binding during the fresh read", async () => {
    const element = await begin(),
      fresh = deferred<api.SessionEffortState | null>()
    await choose(element)
    read.mockReturnValueOnce(fresh.promise)
    await windowFocus()
    const replacement = { ...tab, id: "another-process", processId: 8 }
    read.mockResolvedValue({ ...snap, terminalId: replacement.id })
    await render(replacement)
    expect(control()).not.toBe(element)
    await act(async () => fresh.resolve(snap))
    expect(write).not.toHaveBeenCalled()
    expect(view.view?.state?.terminalId).toBe(replacement.id)
  })

  it.each(["quick", "cancel", "late"] as const)(
    "handles pointer release just before GTK popup blur (%s)",
    async (mode) => {
      await render()
      const element = control()
      await arm(element)
      await act(async () => view.endNative(element, "pointerup"))
      await act(async () => view.endNative(element, "mouseup"))
      if (mode === "cancel") await act(async () => view.cancelNative(element))
      await tick(mode === "late" ? 1000 : 10)
      await windowBlur()
      expect(control() === element).toBe(mode === "quick")
      await choose(element)
      expect(write).not.toHaveBeenCalled()
      await windowFocus()
      if (mode === "quick") expect(write).toHaveBeenCalledExactlyOnceWith(snap, "off")
      else expect(write).not.toHaveBeenCalled()
    },
  )

  it.each(["unarmed", "released", "focus-elsewhere"] as const)(
    "ordinary window deactivation still clears stale state and stops polling (%s)",
    async (mode) => {
      await render()
      const element = control()
      if (mode !== "unarmed") await arm(element)
      if (mode === "released") await act(async () => view.endNative(element, "keyup"))
      if (mode === "focus-elsewhere") await act(async () => other().focus())
      await windowBlur()
      expect(control()).not.toBe(element)
      expect(control().disabled).toBe(true)
      await tick(10_000)
      expect(read).toHaveBeenCalledTimes(1)
      expect(write).not.toHaveBeenCalled()
      await windowFocus()
      expect(read).toHaveBeenCalledTimes(2)
      expect(control().disabled).toBe(false)
    },
  )
})
