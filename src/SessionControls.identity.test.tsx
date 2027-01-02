/** @vitest-environment jsdom */

import { act, type ComponentProps } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import * as effortApi from "./api"
import { SessionControls } from "./SessionControls"
import { t, thinkingLevelLabel } from "./i18n"
import { applyRuntimeEventToTab } from "./runtimeEvents"
import { applySessionSelection } from "./sessionModelSelection"
import type { OmpModelInfo, PtyRuntimeEvent, TerminalTab } from "./types"

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const model = (provider: string, id: string, thinking = ["low", "high"]): OmpModelInfo => ({
  provider,
  id,
  selector: `${provider}/${id}`,
  name: `${provider} ${id}`,
  available: true,
  status: "ready",
  detail: null,
  thinking,
})
const initial = model("initial", "current")
const exact = model("beta", "shared", ["high"])
const collision = model("alpha", "beta/shared", ["low"])
const tab: TerminalTab = {
  id: "synthetic-tab",
  label: "Synthetic session",
  pinnedTitle: null,
  cwd: "/synthetic/project",
  processId: null,
  sessionId: "synthetic-session",
  sessionPath: "/synthetic/session.jsonl",
  status: "running",
  activity: "idle",
  exitCode: null,
  success: null,
  kind: "agent",
  switching: false,
  switchRecovery: null,
  currentModel: initial.selector,
  currentThinking: "high",
  currentThinkingConfigured: "high",
  primaryProviderPinned: false,
  primaryProviderPinPending: false,
}

describe("running-session catalog identity", () => {
  let container: HTMLDivElement
  let root: Root
  let props: ComponentProps<typeof SessionControls>
  beforeEach(() => {
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    props = {
      tab,
      ompConfig: {
        models: [initial, collision, exact],
        roles: [],
        agents: [],
        accounts: [],
        agentSettingsSupported: false,
        advisorEnabled: false,
        autoResume: false,
        defaultThinkingLevel: "high",
        modelFallbackEnabled: false,
        fallbackChains: {},
        proxyProviders: [],
        disabledProviders: [],
        usageObservedAt: null,
        providerEnvKeys: [],
        credentials: [],
        warnings: [],
      },
      lang: "en",
      runtimeStatus: "normal",
      installingDesktopUpdate: false,
      onDiscardSwitchRecovery: vi.fn(),
      onSendSwitchRecovery: vi.fn(),
      onSwitch: vi.fn(),
      onTogglePrimaryProviderPin: vi.fn(),
    }
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })
  const select = () => container.querySelector<HTMLSelectElement>(".session-model-select")!
  const thinking = () => container.querySelector<HTMLSelectElement>(".session-thinking-select")!
  function render(models = props.ompConfig!.models, current = props.tab) {
    props = {
      ...props,
      tab: current,
      ompConfig: { ...props.ompConfig!, models },
    }
    act(() => root.render(<SessionControls {...props} />))
  }
  function choose(value: string, control = select()) {
    act(() => {
      control.value = value
      control.dispatchEvent(new Event("change", { bubbles: true }))
    })
  }

  describe("active runtime effort channel", () => {
    const current: TerminalTab = {
      ...tab,
      processId: 7,
      toolApprovalScope: 4,
      effortBridge: true,
      currentModel: exact.selector,
      currentThinking: undefined,
      currentThinkingConfigured: undefined,
      requiresLiveSelection: true,
      selection: {
        phase: "bound",
        through: 10,
        generation: 1,
        modelEvidence: { selector: exact.selector, scope: 4, generation: 1 },
      },
    }
    const snap: effortApi.SessionEffortState = {
      terminalId: current.id,
      scope: 4,
      generation: 1,
      runtimeGeneration: 3,
      selectionRevision: 0,
      modelBlock: null,
      effortBlock: null,
      sessionId: current.sessionId!,
      sessionPath: current.sessionPath,
      boundSessionPath: current.sessionPath,
      modelId: exact.id,
      provider: exact.provider,
      configuredLevel: null,
      effectiveLevel: "high",
      supportedLevels: ["low", "high"],
      canSet: true,
      canSetModel: true,
      clearPending: false,
    }
    const draw = async (target = current) => {
      await act(async () => render(undefined, target))
    }
    const tick = async (ms: number) => {
      await act(async () => vi.advanceTimersByTimeAsync(ms))
    }
    const hint = () =>
      document.getElementById(thinking().getAttribute("aria-describedby")!)?.textContent
    const values = () => [...thinking().options].map((option) => option.value)
    function pending<T>() {
      let resolve!: (value: T) => void
      const promise = new Promise<T>((done) => {
        resolve = done
      })
      return { promise, resolve }
    }
    beforeEach(() => {
      vi.useFakeTimers()
      vi.spyOn(document, "hasFocus").mockReturnValue(true)
      vi.spyOn(effortApi, "getSessionEffortState").mockResolvedValue(snap)
      vi.spyOn(effortApi, "setSessionModel").mockImplementation(
        async (state, provider, modelId) => ({
          ...state,
          provider,
          modelId,
        }),
      )
      vi.spyOn(effortApi, "setSessionEffort").mockResolvedValue({
        ...snap,
        configuredLevel: "high",
      })
    })
    afterEach(() => {
      vi.restoreAllMocks()
      vi.useRealTimers()
    })

    it.each(["en", "ru", "zh"] as const)(
      "keeps effective and configured separate, and routes only supported fixed levels (%s)",
      async (lang) => {
        props.lang = lang
        await draw()
        expect(thinking().disabled).toBe(false)
        expect(thinking().value).toBe("")
        expect(values()).toEqual(["", "low", "high"])
        expect(hint()).toContain("/effort")
        expect(select().selectedOptions[0].textContent).toBe(exact.name)
        expect(select().title).toContain(exact.selector)
        expect(container.querySelector(".session-live-effort-hint")).toBeNull()
        expect(container.querySelector<HTMLButtonElement>(".primary-provider-pin")?.disabled).toBe(
          true,
        )
        await act(async () => choose("high", thinking()))
        expect(effortApi.setSessionEffort).toHaveBeenCalledExactlyOnceWith(snap, "high")
        expect(thinking().value).toBe("high")
        vi.mocked(effortApi.getSessionEffortState).mockResolvedValue({
          ...snap,
          configuredLevel: "auto",
        })
        await tick(2500)
        expect(thinking().value).toBe("auto")
        expect(thinking().selectedOptions[0].disabled).toBe(true)
        await act(async () => choose("auto", thinking()))
        await act(async () => choose("persistent", thinking()))
        expect(effortApi.setSessionEffort).toHaveBeenCalledTimes(1)
        expect(props.onSwitch).not.toHaveBeenCalled()
      },
    )
    it.each(["en", "ru", "zh"] as const)(
      "distinguishes an effective depth from a fixed selection without replacing native input (%s)",
      async (lang) => {
        props.lang = lang
        const base = { ...snap, effectiveLevel: "xhigh", supportedLevels: ["off", "xhigh"] }
        const read = vi.mocked(effortApi.getSessionEffortState)
        const set = vi.mocked(effortApi.setSessionEffort)
        const expectCaption = (label: string, disabled: boolean) => {
          const caption = container.querySelector<HTMLElement>(".session-live-effort-value")!
          expect(caption.textContent).toBe(label)
          expect(caption.getAttribute("aria-hidden")).toBe("true")
          expect(caption.hasAttribute("tabindex")).toBe(false)
          expect(thinking().nextElementSibling).toBe(caption)
          expect(thinking().parentElement?.getAttribute("data-disabled")).toBe(String(disabled))
          expect(thinking().selectedOptions[0].textContent).toBe(label)
        }
        read.mockResolvedValue(base)
        await draw()
        const control = thinking()
        const effective = t(lang, "liveEffortCurrent").replace(
          "{level}",
          thinkingLevelLabel(lang, "xhigh"),
        )
        expectCaption(effective, false)
        const reply = pending<effortApi.SessionEffortState>()
        set.mockReturnValueOnce(reply.promise)
        await act(async () => control.focus())
        choose("xhigh", control)
        expectCaption(effective, true)
        expect(control.getAttribute("aria-disabled")).toBe("true")
        expect(control.disabled).toBe(false)
        expect(document.activeElement).toBe(control)
        await act(async () => reply.resolve({ ...base, configuredLevel: "xhigh" }))
        expectCaption(thinkingLevelLabel(lang, "xhigh"), false)
        expect(thinking()).toBe(control)
        expect(document.activeElement).toBe(control)
        set.mockResolvedValueOnce({ ...base, configuredLevel: "off", effectiveLevel: "off" })
        await act(async () => choose("off", control))
        expectCaption(thinkingLevelLabel(lang, "off"), false)
        expect(thinking()).toBe(control)
        expect(document.activeElement).toBe(control)
        read.mockResolvedValue({ ...base, configuredLevel: "auto" })
        await tick(2500)
        expectCaption(thinkingLevelLabel(lang, "auto"), false)
        expect(control.selectedOptions[0].disabled).toBe(true)
        await act(async () => choose("auto", control))
        expect(set).toHaveBeenCalledTimes(2)
        read.mockResolvedValue({ ...base, supportedLevels: [], canSet: false })
        await tick(2500)
        expectCaption(t(lang, "thinkingUnavailable"), true)
        expect(control.disabled).toBe(true)
        read.mockResolvedValue(null)
        await tick(2500)
        expectCaption(t(lang, "thinkingUnconfirmed"), true)
        expect(thinking().disabled).toBe(true)
        await draw({ ...current, effortBridge: undefined })
        expect(container.querySelector(".session-live-effort-value")).toBeNull()
        expect(set).toHaveBeenCalledTimes(2)
        expect(props.onSwitch).not.toHaveBeenCalled()
      },
    )
    it.each(["stay", "move", "blur", "reject", "handoff"] as const)(
      "locks pending activation without losing or stealing focus (%s)",
      async (mode) => {
        await draw()
        const control = thinking()
        const away = document.createElement("textarea")
        container.append(away)
        const ack = pending<effortApi.SessionEffortState>()
        vi.mocked(effortApi.setSessionEffort).mockReturnValueOnce(ack.promise)
        await act(async () => control.focus())
        choose("high", control)
        expect(control.getAttribute("aria-disabled")).toBe("true")
        expect(control.disabled).toBe(false)
        expect(document.activeElement).toBe(control)
        const key = (key: string, repeat = false) => {
          const event = new KeyboardEvent("keydown", {
            key,
            repeat,
            bubbles: true,
            cancelable: true,
          })
          act(() => control.dispatchEvent(event))
          return event.defaultPrevented
        }
        for (const k of ["Enter", " ", "ArrowUp", "Home", "End", "PageDown", "a"]) {
          expect(key(k)).toBe(true)
          expect(key(k, true)).toBe(true)
        }
        expect(key("Tab")).toBe(false)
        for (const type of ["pointerdown", "mousedown"]) {
          const event = new MouseEvent(type, { bubbles: true, cancelable: true })
          act(() => control.dispatchEvent(event))
          expect(event.defaultPrevented).toBe(true)
        }
        // A native popup, automation or assistive action might still dispatch
        // change. It must not move the shown level or send another IPC.
        await act(async () => choose("low", control))
        expect(control.value).toBe("")
        expect(effortApi.setSessionEffort).toHaveBeenCalledTimes(1)
        if (mode === "move") await act(async () => away.focus())
        if (mode === "blur") await act(async () => control.blur())
        if (mode === "handoff") {
          const other = { ...current, id: "other-tab", processId: 8 }
          vi.mocked(effortApi.getSessionEffortState).mockResolvedValue({
            ...snap,
            terminalId: other.id,
            configuredLevel: "auto",
          })
          await draw(other)
          expect(thinking()).not.toBe(control)
          await act(async () => away.focus())
        }
        const result =
          mode === "reject"
            ? { ...snap, configuredLevel: null }
            : { ...snap, configuredLevel: "high" }
        await act(async () => ack.resolve(result))
        if (mode === "stay") {
          expect(thinking()).toBe(control)
          expect(document.activeElement).toBe(control)
          expect(control.hasAttribute("aria-disabled")).toBe(false)
          expect(control.value).toBe("high")
          // Repeat can arrive after acknowledgement, but a new key press is
          // allowed. Releasing/repressing is the second deliberate choice.
          expect(key("ArrowUp", true)).toBe(true)
          expect(key("Enter", true)).toBe(true)
          expect(key(" ", true)).toBe(true)
          expect(key("ArrowUp")).toBe(false)
          vi.mocked(effortApi.setSessionEffort).mockResolvedValue({
            ...snap,
            configuredLevel: "low",
          })
          await act(async () => choose("low", control))
          expect(control.value).toBe("low")
          expect(effortApi.setSessionEffort).toHaveBeenCalledTimes(2)
        } else if (mode === "reject") {
          expect(thinking()).not.toBe(control)
          expect(thinking().disabled).toBe(true)
          await tick(0)
          expect(thinking().value).toBe("")
          expect(document.activeElement).not.toBe(thinking())
        } else {
          expect(document.activeElement).toBe(mode === "blur" ? document.body : away)
          expect(effortApi.setSessionEffort).toHaveBeenCalledTimes(1)
          if (mode === "handoff") expect(thinking().value).toBe("auto")
        }
        expect(props.onSwitch).not.toHaveBeenCalled()
      },
    )
    it("observes outside pointer intent only for an engaged native selector and balances cleanup", async () => {
      const add = vi.spyOn(document, "addEventListener")
      const remove = vi.spyOn(document, "removeEventListener")
      const watchers = () =>
        add.mock.calls.filter(([type]) => type === "pointerdown").map(([, fn]) => fn)
      await draw()
      // The pre-existing bridge pick guard owns one listener; focus recovery
      // must not install a second document pointer observer while idle.
      expect(watchers()).toHaveLength(1)
      const away = document.createElement("textarea")
      container.append(away)
      await act(async () => select().focus())
      expect(watchers()).toHaveLength(2)
      const modelWatcher = watchers().at(-1)
      await act(async () => away.focus())
      expect(remove).toHaveBeenCalledWith("pointerdown", modelWatcher, true)

      await act(async () => thinking().focus())
      expect(watchers()).toHaveLength(3)
      const oldEffortWatcher = watchers().at(-1)
      const old = thinking()
      vi.mocked(effortApi.getSessionEffortState).mockResolvedValue({
        ...snap,
        runtimeGeneration: snap.runtimeGeneration + 2,
      })
      await tick(2500)
      expect(thinking()).not.toBe(old)
      expect(document.activeElement).toBe(thinking())
      expect(remove).toHaveBeenCalledWith("pointerdown", oldEffortWatcher, true)
      expect(watchers()).toHaveLength(4)
      const newEffortWatcher = watchers().at(-1)
      vi.mocked(document.hasFocus).mockReturnValue(false)
      await act(async () => window.dispatchEvent(new Event("blur")))
      expect(remove).toHaveBeenCalledWith("pointerdown", newEffortWatcher, true)
      expect(watchers()).toHaveLength(4)
      vi.mocked(document.hasFocus).mockReturnValue(true)
      await act(async () => window.dispatchEvent(new Event("focus")))
      expect(watchers()).toHaveLength(4)

      await act(async () => select().focus())
      expect(watchers()).toHaveLength(5)
      const last = watchers().at(-1)
      await act(async () => root.unmount())
      expect(remove).toHaveBeenCalledWith("pointerdown", last, true)
      expect(effortApi.setSessionModel).not.toHaveBeenCalled()
      expect(effortApi.setSessionEffort).not.toHaveBeenCalled()
      expect(props.onSwitch).not.toHaveBeenCalled()
    })

    it.each(["model", "effort"] as const)(
      "keeps keyboard focus on a new ready same-owner runtime selector without replay (%s)",
      async (kind) => {
        await draw()
        const control = () => (kind === "model" ? select() : thinking())
        const old = control()
        await act(async () => old.focus())
        expect(document.activeElement).toBe(old)

        const fresh = { ...snap, runtimeGeneration: snap.runtimeGeneration + 2 }
        vi.mocked(effortApi.getSessionEffortState).mockResolvedValue(fresh)
        const focus = vi.spyOn(HTMLElement.prototype, "focus")
        await tick(2500)
        expect(control()).not.toBe(old)
        expect(old.isConnected).toBe(false)
        expect(document.activeElement).toBe(control())
        expect(focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true })
        expect(effortApi.setSessionModel).not.toHaveBeenCalled()
        expect(effortApi.setSessionEffort).not.toHaveBeenCalled()

        // Old native popup events must never be rebound to the new generation.
        await act(async () => choose(kind === "model" ? initial.selector : "low", old))
        expect(effortApi.setSessionModel).not.toHaveBeenCalled()
        expect(effortApi.setSessionEffort).not.toHaveBeenCalled()
        const key = new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true })
        act(() => control().dispatchEvent(key))
        expect(key.defaultPrevented).toBe(false)
        if (kind === "model") {
          await act(async () => choose(initial.selector, control()))
          expect(effortApi.setSessionModel).toHaveBeenCalledExactlyOnceWith(
            fresh,
            initial.provider,
            initial.id,
          )
          expect(effortApi.setSessionEffort).not.toHaveBeenCalled()
        } else {
          vi.mocked(effortApi.setSessionEffort).mockResolvedValueOnce({
            ...fresh,
            configuredLevel: "low",
            effectiveLevel: "low",
          })
          await act(async () => choose("low", control()))
          expect(effortApi.setSessionEffort).toHaveBeenCalledExactlyOnceWith(fresh, "low")
          expect(effortApi.setSessionModel).not.toHaveBeenCalled()
        }
        expect(props.onSwitch).not.toHaveBeenCalled()
      },
    )

    it.each([
      ["model", null],
      ["effort", null],
      ["model", "busy"],
      ["effort", "busy"],
    ] as const)(
      "keeps focus through a later reload after an unconfirmed %s write (%s)",
      async (kind, gap) => {
        const control = () => (kind === "model" ? select() : thinking())
        const write = kind === "model" ? effortApi.setSessionModel : effortApi.setSessionEffort
        vi.mocked(write).mockRejectedValueOnce(new Error("unavailable"))
        await draw()
        await act(async () => choose(kind === "model" ? initial.selector : "low", control()))
        await tick(0)
        expect(control().disabled).toBe(false)
        expect(kind === "model" ? select().title : hint()).toContain(
          t("en", kind === "model" ? "liveModelRejected" : "liveEffortRejected"),
        )
        const old = control()
        await act(async () => old.focus())
        vi.mocked(effortApi.getSessionEffortState)
          .mockResolvedValueOnce(gap)
          .mockResolvedValueOnce({ ...snap, runtimeGeneration: snap.runtimeGeneration + 2 })
        await tick(2500)
        expect(old.isConnected).toBe(false)
        expect(control().disabled).toBe(true)
        await tick(gap === "busy" ? 500 : 5000)
        expect(document.activeElement).toBe(control())
        expect(select().title).not.toContain(t("en", "liveModelRejected"))
        expect(hint()).not.toContain(t("en", "liveEffortRejected"))
        expect(write).toHaveBeenCalledTimes(1)
        expect(props.onSwitch).not.toHaveBeenCalled()
      },
    )

    it.each([
      ["model", null],
      ["effort", null],
      ["model", "busy"],
      ["effort", "busy"],
    ] as const)(
      "restores only uninterrupted focus when a poll crosses reload shutdown (%s, %s)",
      async (kind, gap) => {
        const read = vi.mocked(effortApi.getSessionEffortState)
        const control = () => (kind === "model" ? select() : thinking())
        await draw()
        let runtimeGeneration = snap.runtimeGeneration
        for (const interruption of [
          "none",
          "pointer",
          "tab",
          "input",
          "wheel",
          "blur",
          "expired",
          "different",
        ]) {
          const old = control()
          await act(async () => old.focus())
          read.mockResolvedValue(gap)
          await tick(2500)
          expect(old.isConnected).toBe(false)
          expect(control().disabled).toBe(true)
          if (interruption === "pointer") document.body.dispatchEvent(new MouseEvent("pointerdown"))
          if (interruption === "input" || interruption === "wheel")
            document.body.dispatchEvent(new Event(interruption))
          if (interruption === "tab")
            document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }))
          if (interruption === "blur") {
            await act(async () => window.dispatchEvent(new Event("blur")))
            await act(async () => window.dispatchEvent(new Event("focus")))
          }
          if (interruption === "expired") await tick(7500)
          runtimeGeneration += 2
          read.mockResolvedValue({
            ...snap,
            runtimeGeneration,
            ...(interruption === "different" && {
              modelId: initial.id,
              provider: initial.provider,
            }),
          })
          await tick(gap === "busy" ? 500 : 5000)
          expect(control().disabled).toBe(false)
          expect(document.activeElement === control()).toBe(interruption === "none")
        }
        expect(effortApi.setSessionModel).not.toHaveBeenCalled()
        expect(effortApi.setSessionEffort).not.toHaveBeenCalled()
        expect(props.onSwitch).not.toHaveBeenCalled()
      },
    )

    it.each(["model", "effort"] as const)(
      "does not reclaim focus after a deliberate transfer or unverified remount (%s)",
      async (kind) => {
        const control = () => (kind === "model" ? select() : thinking())
        const away = document.createElement("textarea")
        away.className = "xterm-helper-textarea"
        const read = vi.mocked(effortApi.getSessionEffortState)
        let state = snap
        await draw()
        container.append(away)

        // An actual terminal/other element owns focus; refresh must not steal it.
        await act(async () => control().focus())
        await act(async () => away.focus())
        expect(away.isConnected).toBe(true)
        expect(document.activeElement).toBe(away)
        const moved = control()
        state = { ...state, runtimeGeneration: state.runtimeGeneration + 2 }
        read.mockResolvedValue(state)
        await tick(2500)
        expect(control()).not.toBe(moved)
        expect(document.activeElement).toBe(away)

        // Focus deliberately cleared, while the document remains focused.
        const blurred = control()
        await act(async () => blurred.focus())
        await act(async () => blurred.blur())
        state = { ...state, runtimeGeneration: state.runtimeGeneration + 2 }
        read.mockResolvedValue(state)
        await tick(2500)
        expect(control()).not.toBe(blurred)
        expect(document.activeElement).toBe(document.body)

        // A transfer gesture may precede the browser's focus update. Do not
        // reclaim even if the old control is still active at ref detachment.
        for (const gesture of ["Tab", "outside pointer"] as const) {
          const leaving = control()
          await act(async () => leaving.focus())
          act(() => {
            if (gesture === "Tab")
              leaving.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }))
            else away.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }))
          })
          expect(document.activeElement).toBe(leaving)
          state = { ...state, runtimeGeneration: state.runtimeGeneration + 2 }
          read.mockResolvedValue(state)
          await tick(2500)
          expect(control()).not.toBe(leaving)
          expect(document.activeElement).not.toBe(control())
        }

        // Same-generation external model change keeps stale menu invalidation,
        // but is not a same-owner runtime refresh and must not reclaim focus.
        const ordinary = control()
        await act(async () => ordinary.focus())
        state = { ...state, provider: initial.provider, modelId: initial.id }
        read.mockResolvedValue(state)
        await tick(2500)
        expect(control()).not.toBe(ordinary)
        expect(document.activeElement).not.toBe(control())

        // A newer runtime generation alone is not sufficient when the
        // live model differs; nor can an older generation recover focus.
        for (const change of [
          {
            runtimeGeneration: state.runtimeGeneration + 2,
            provider: exact.provider,
            modelId: exact.id,
          },
          {
            runtimeGeneration: state.runtimeGeneration - 1,
            provider: exact.provider,
            modelId: exact.id,
          },
        ]) {
          const stale = control()
          await act(async () => stale.focus())
          state = { ...state, ...change }
          read.mockResolvedValue(state)
          await tick(2500)
          expect(control()).not.toBe(stale)
          expect(document.activeElement).not.toBe(control())
        }

        // A newly disabled control cannot accept recovered keyboard focus.
        const denied = control()
        await act(async () => denied.focus())
        state = {
          ...state,
          runtimeGeneration: state.runtimeGeneration + 2,
          canSet: false,
          canSetModel: false,
        }
        read.mockResolvedValue(state)
        await tick(2500)
        expect(control()).not.toBe(denied)
        expect(control().disabled).toBe(true)
        expect(document.activeElement).not.toBe(control())

        // A different tab/process/scope is never a continuation of this focus.
        state = { ...state, canSet: true, canSetModel: true }
        read.mockResolvedValue(state)
        await tick(2500)
        await act(async () => control().focus())
        const other = { ...current, id: "other-tab", processId: 8, toolApprovalScope: 5 }
        read.mockResolvedValue({ ...state, terminalId: other.id, scope: 5 })
        await draw(other)
        expect(document.activeElement).not.toBe(control())
        expect(effortApi.setSessionModel).not.toHaveBeenCalled()
        expect(effortApi.setSessionEffort).not.toHaveBeenCalled()
        expect(props.onSwitch).not.toHaveBeenCalled()
      },
    )

    it.each(["model", "effort"] as const)(
      "does not recover a focused selector through a real document blur (%s)",
      async (kind) => {
        await draw()
        const control = () => (kind === "model" ? select() : thinking())
        const old = control()
        await act(async () => old.focus())
        const focus = vi.spyOn(HTMLElement.prototype, "focus")
        vi.mocked(document.hasFocus).mockReturnValue(false)
        await act(async () => window.dispatchEvent(new Event("blur")))
        expect(document.hasFocus()).toBe(false)
        vi.mocked(effortApi.getSessionEffortState).mockResolvedValue({
          ...snap,
          runtimeGeneration: snap.runtimeGeneration + 2,
        })
        vi.mocked(document.hasFocus).mockReturnValue(true)
        await act(async () => window.dispatchEvent(new Event("focus")))
        expect(control()).not.toBe(old)
        expect(document.activeElement).not.toBe(control())
        expect(focus).not.toHaveBeenCalled()
        expect(effortApi.setSessionModel).not.toHaveBeenCalled()
        expect(effortApi.setSessionEffort).not.toHaveBeenCalled()
        expect(props.onSwitch).not.toHaveBeenCalled()
      },
    )

    it("never applies a delayed pre-write read or wrong-lifecycle write receipt", async () => {
      await draw()
      const prior = pending<effortApi.SessionEffortState | null>()
      vi.mocked(effortApi.getSessionEffortState).mockReturnValueOnce(prior.promise)
      await tick(2500)
      await act(async () => choose("high", thinking()))
      expect(thinking().value).toBe("high")
      await act(async () => prior.resolve({ ...snap, configuredLevel: "low" }))
      expect(thinking().value).toBe("high")
      vi.mocked(effortApi.setSessionEffort).mockResolvedValue({
        ...snap,
        runtimeGeneration: 4,
        configuredLevel: "low",
      })
      await act(async () => choose("low", thinking()))
      expect(thinking().disabled).toBe(true)
      expect(hint()).toContain("not confirmed")
      await tick(0)
      expect(thinking().value).toBe("")
      expect(effortApi.setSessionEffort).toHaveBeenCalledTimes(2)
      expect(props.onSwitch).not.toHaveBeenCalled()
    })
    it.each([
      "tab",
      "path",
      "session",
      "scope",
      "generation",
      "model",
      "runtime generation",
    ] as const)(
      "drops a stale %s control across a handoff, even on a delayed acknowledgment",
      async (change) => {
        await draw()
        const old = thinking(),
          reply = pending<effortApi.SessionEffortState>()
        vi.mocked(effortApi.setSessionEffort).mockReturnValueOnce(reply.promise)
        choose("low", old)
        const target = { ...current, selection: { ...current.selection! } }
        const next = { ...snap, configuredLevel: "auto" }
        if (change === "runtime generation") {
          // The extension changes before there is any journal event.
          await act(async () => reply.resolve({ ...next, runtimeGeneration: 4 }))
          vi.mocked(effortApi.getSessionEffortState).mockResolvedValue({
            ...next,
            runtimeGeneration: 4,
          })
          await tick(0)
        } else {
          if (change === "tab") {
            target.id = next.terminalId = "other-tab"
            target.processId = 8
          }
          if (change === "path")
            target.sessionPath = next.boundSessionPath = next.sessionPath = "/synthetic/other.jsonl"
          if (change === "session") target.sessionId = next.sessionId = "other-session"
          if (change === "scope") {
            target.toolApprovalScope = next.scope = 5
          }
          if (change === "generation") {
            target.selection.generation = next.generation = 2
          }
          if (change === "model") {
            target.currentModel = "beta/other"
            target.selection.modelEvidence = { selector: "beta/other", scope: 4, generation: 1 }
            next.modelId = "other"
          }
          vi.mocked(effortApi.getSessionEffortState).mockResolvedValue(next)
          await draw(target)
          await act(async () => reply.resolve({ ...snap, configuredLevel: "low" }))
        }
        expect(thinking()).not.toBe(old)
        expect(thinking().value).toBe("auto")
        await act(async () => choose("high", old))
        expect(effortApi.setSessionEffort).toHaveBeenCalledTimes(1)
        expect(props.onSwitch).not.toHaveBeenCalled()
      },
    )
    it("holds an outstanding write across tab A→B→A without replay or stale acknowledgement", async () => {
      const deferredAck = pending<effortApi.SessionEffortState>()
      vi.mocked(effortApi.setSessionEffort).mockReturnValueOnce(deferredAck.promise)
      await draw()
      choose("low", thinking())
      const other = { ...current, id: "another-process", processId: 11 }
      vi.mocked(effortApi.getSessionEffortState).mockResolvedValueOnce({
        ...snap,
        terminalId: other.id,
        configuredLevel: "high",
      })
      await draw(other)
      expect(thinking().value).toBe("high")
      await draw()
      expect(thinking().disabled).toBe(true)
      await act(async () => choose("high", thinking()))
      expect(effortApi.setSessionEffort).toHaveBeenCalledTimes(1)
      vi.mocked(effortApi.getSessionEffortState).mockResolvedValue({
        ...snap,
        configuredLevel: "auto",
      })
      await act(async () => deferredAck.resolve({ ...snap, configuredLevel: "low" }))
      expect(thinking().value).toBe("auto")
    })
    it.each(["waiting", "fresh", "requested", "bound"] as const)(
      "uses the bridge before a first prompt or resume journal receipt (%s)",
      async (phase) => {
        const resumed = phase === "bound"
        const target = {
          ...current,
          sessionId: resumed ? current.sessionId : null,
          sessionPath: resumed ? current.sessionPath : null,
          requiresLiveSelection: resumed,
          currentModel: undefined,
          selection: { phase, generation: 1 },
        }
        const snapshot = {
          ...snap,
          sessionPath: resumed ? snap.sessionPath : "/synthetic/reserved.jsonl",
          boundSessionPath: target.sessionPath,
        }
        vi.mocked(effortApi.getSessionEffortState).mockResolvedValue(snapshot)
        await draw(target)
        expect(select().value).toBe(exact.selector)
        await act(async () => choose(initial.selector))
        expect(effortApi.setSessionModel).toHaveBeenCalledExactlyOnceWith(
          snapshot,
          initial.provider,
          initial.id,
        )
        const updated = { ...snapshot, provider: initial.provider, modelId: initial.id }
        vi.mocked(effortApi.setSessionEffort).mockResolvedValue({
          ...updated,
          configuredLevel: "low",
        })
        await act(async () => choose("low", thinking()))
        expect(effortApi.setSessionEffort).toHaveBeenCalledExactlyOnceWith(updated, "low")
        expect(thinking().value).toBe("low")
        expect(props.onSwitch).not.toHaveBeenCalled()
      },
    )

    it("does not mistake partially bound or unconfirmed sessions for fresh launches", async () => {
      for (const fields of [
        { sessionId: null },
        { sessionPath: null },
        { sessionId: null, sessionPath: null },
      ]) {
        const target = { ...current, ...fields }
        vi.mocked(effortApi.getSessionEffortState).mockResolvedValue({
          ...snap,
          sessionPath: target.sessionPath,
          boundSessionPath: target.sessionPath,
        })
        await draw(target)
        expect(thinking().disabled).toBe(true)
        await act(async () => choose("high", thinking()))
      }
      expect(effortApi.setSessionEffort).not.toHaveBeenCalled()
    })
    it("refuses disconnected, unsupported, busy, and foreign receipts without relative fallback", async () => {
      for (const result of [
        null,
        { ...snap, canSet: false },
        { ...snap, supportedLevels: [] },
        { ...snap, scope: 3 },
        { ...snap, generation: 0 },
        { ...snap, sessionId: "renamed" },
        { ...snap, sessionPath: "/other", boundSessionPath: "/other" },
        { ...snap, boundSessionPath: null },
        { ...snap, sessionPath: null },
        { ...snap, provider: "" },
        { ...snap, modelId: "" },
        { ...snap, supportedLevels: ["auto"] },
      ]) {
        vi.mocked(effortApi.getSessionEffortState).mockResolvedValue(result)
        await draw()
        await tick(5000)
        expect(thinking().disabled).toBe(true)
        await act(async () => choose("high", thinking()))
        expect(effortApi.setSessionEffort).not.toHaveBeenCalled()
      }
      expect(props.onSwitch).not.toHaveBeenCalled()
    })
    const compacting: effortApi.SessionEffortState = {
      ...snap,
      canSet: false,
      canSetModel: false,
      effortBlock: "compaction",
      modelBlock: "compaction",
    }
    const queueLabel = () => container.querySelector(".session-live-effort-hint")?.textContent
    const cancelButton = () =>
      Array.from(container.querySelectorAll("button")).find(
        (button) => button.textContent === t(props.lang, "liveCancelChoice"),
      )

    it.each(["ru", "en", "zh"] as const)(
      "keeps the confirmed selection during compaction and sends only the last choice (%s)",
      async (lang) => {
        props.lang = lang
        const read = vi.mocked(effortApi.getSessionEffortState).mockResolvedValue(compacting)
        await draw({ ...current, activity: "thinking" })
        expect(queueLabel()).toBe(t(lang, "liveBlockCompaction"))
        expect(select().disabled).toBe(false)
        expect(thinking().disabled).toBe(false)
        choose(initial.selector)
        expect(queueLabel()).toContain(initial.selector)
        expect(select().value).toBe(exact.selector)
        choose("low", thinking())
        expect(queueLabel()).toContain(thinkingLevelLabel(lang, "low"))
        expect(queueLabel()).not.toContain(initial.selector)
        expect(thinking().value).toBe("")
        await tick(500)
        expect(effortApi.setSessionEffort).not.toHaveBeenCalled()
        const ready = { ...snap, canSetModel: false, modelBlock: "journal" as const }
        read.mockResolvedValue(ready)
        vi.mocked(effortApi.setSessionEffort).mockResolvedValue({
          ...ready,
          selectionRevision: 1,
          configuredLevel: "low",
          effectiveLevel: "low",
        })
        await tick(500)
        expect(effortApi.setSessionEffort).toHaveBeenCalledExactlyOnceWith(ready, "low")
        expect(effortApi.setSessionModel).not.toHaveBeenCalled()
        expect(thinking().value).toBe("low")
        expect(cancelButton()).toBeUndefined()
        expect(select().disabled).toBe(true)
        expect(queueLabel()).toBe(t(lang, "liveBlockJournal"))
      },
    )

    it.each([
      "cancel",
      "revision",
      "generation",
      "level",
      "tab",
      "reset",
      "disconnect",
      "approval",
      "catalog",
      "fallback",
    ] as const)("discards a deferred model choice without a write after %s", async (why) => {
      const read = vi.mocked(effortApi.getSessionEffortState).mockResolvedValue(compacting)
      await draw()
      choose(initial.selector)
      expect(cancelButton()).toBeDefined()
      if (why === "cancel") act(() => cancelButton()!.click())
      if (why === "tab") await draw({ ...current, id: "second", processId: 99 })
      if (why === "catalog") render([exact], current)
      if (why === "approval") await draw({ ...current, toolApprovalPendingScope: 4 })
      const after = { ...snap }
      if (why === "reset")
        Object.assign(after, { clearPending: true, modelBlock: "clear", canSetModel: false })
      if (why === "revision") after.selectionRevision += 2
      if (why === "generation") after.runtimeGeneration++
      if (why === "level") after.configuredLevel = "high"
      if (why === "fallback") Object.assign(after, { modelBlock: "fallback", canSetModel: false })
      read.mockResolvedValue(why === "disconnect" ? null : after)
      await tick(500)
      expect(cancelButton()).toBeUndefined()
      read.mockResolvedValue(snap)
      await draw()
      await tick(5000)
      expect(effortApi.setSessionModel).not.toHaveBeenCalled()
      expect(props.onSwitch).not.toHaveBeenCalled()
    })

    it("drops the queue on a transient fallback even when the next GET sees the original model", async () => {
      const read = vi.mocked(effortApi.getSessionEffortState).mockResolvedValue(compacting)
      await draw()
      choose("low", thinking())
      expect(cancelButton()).toBeDefined()
      await draw({ ...current, currentModelRole: "fallback" })
      await draw()
      read.mockResolvedValue(snap)
      await tick(3000)
      expect(effortApi.setSessionEffort).not.toHaveBeenCalled()
      expect(cancelButton()).toBeUndefined()
    })
    it("revalidates a queued model on focus return and never replays an ambiguous write", async () => {
      const read = vi
        .mocked(effortApi.getSessionEffortState)
        .mockResolvedValue({ ...compacting, modelBlock: "retry" })
      await draw()
      choose(initial.selector)
      await act(async () => window.dispatchEvent(new Event("blur")))
      expect(select().disabled).toBe(true)
      read.mockResolvedValue(snap)
      await tick(10000)
      expect(effortApi.setSessionModel).not.toHaveBeenCalled()
      vi.mocked(effortApi.setSessionModel).mockRejectedValueOnce(new Error("unconfirmed"))
      await act(async () => window.dispatchEvent(new Event("focus")))
      await tick(5000)
      expect(effortApi.setSessionModel).toHaveBeenCalledExactlyOnceWith(
        snap,
        initial.provider,
        initial.id,
      )
      expect(cancelButton()).toBeUndefined()
      expect(select().value).toBe(exact.selector)
      expect(select().disabled).toBe(false)
    })

    it("keeps the active model and changes effort during a turn without waiting for idle", async () => {
      const active: TerminalTab = {
        ...current,
        currentModel: undefined,
        selection: {
          phase: "bound",
          generation: 1,
          saved: {
            model: initial.selector,
            modelRole: null,
            thinkingLevel: null,
            configuredThinkingLevel: null,
          },
        },
      }
      const busy = { ...active, activity: "thinking" as const }
      const high = { ...snap, configuredLevel: "high" }
      const low = { ...snap, configuredLevel: "low", effectiveLevel: "low" }
      vi.mocked(effortApi.getSessionEffortState).mockResolvedValue(high)
      await draw(active)
      const control = thinking()
      await draw(busy)
      expect(thinking()).toBe(control)
      expect(select().selectedOptions[0].textContent).toBe(exact.name)
      expect(control.disabled).toBe(false)
      vi.mocked(effortApi.setSessionEffort).mockResolvedValueOnce(low)
      await act(async () => choose("low", control))
      expect(effortApi.setSessionEffort).toHaveBeenCalledExactlyOnceWith(high, "low")
      expect(control.value).toBe("low")
      await tick(2500)
      expect(control.value).toBe("high")
      expect(props.onSwitch).not.toHaveBeenCalled()
      await draw(active)
      expect(thinking()).toBe(control)
    })
    it("disambiguates equal live names and switches model without relative effort input", async () => {
      const other = { ...initial, name: exact.name }
      props.ompConfig!.models = [other, exact]
      vi.mocked(effortApi.getSessionEffortState).mockResolvedValue({
        ...snap,
        configuredLevel: "high",
      })
      await draw({ ...current, activity: "thinking", currentThinking: "high" })
      expect(container.querySelector(".session-model-provider")?.textContent).toBe(exact.provider)
      await act(async () => choose(other.selector))
      expect(effortApi.setSessionModel).toHaveBeenCalledExactlyOnceWith(
        { ...snap, configuredLevel: "high" },
        other.provider,
        other.id,
      )
      expect(container.querySelector(".session-model-provider")?.textContent).toBe(other.provider)
      expect(props.onSwitch).not.toHaveBeenCalled()
      expect(effortApi.setSessionEffort).not.toHaveBeenCalled()
    })
    it("allows a filtered return to the journal model from a live non-reasoning model", async () => {
      const from = {
        ...snap,
        provider: collision.provider,
        modelId: collision.id,
        effectiveLevel: null,
        supportedLevels: [],
        canSet: false,
      }
      vi.mocked(effortApi.getSessionEffortState).mockResolvedValue(from)
      const reply = pending<effortApi.SessionEffortState>()
      vi.mocked(effortApi.setSessionModel).mockReturnValueOnce(reply.promise)
      await draw({ ...current, activity: "thinking" })
      expect(thinking().disabled).toBe(true)
      expect(select().disabled).toBe(false)
      act(() => container.querySelector<HTMLButtonElement>(".session-model-search-toggle")!.click())
      const search = container.querySelector<HTMLInputElement>(".session-model-search")!
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          search,
          exact.name,
        )
        search.dispatchEvent(new Event("input", { bubbles: true }))
      })
      const control = select()
      expect([...control.options].map((o) => o.value)).toEqual([collision.selector, exact.selector])
      expect(control.value).toBe(collision.selector)
      act(() => control.focus())
      choose(exact.selector)
      expect(control.getAttribute("aria-disabled")).toBe("true")
      expect(control.value).toBe(collision.selector)
      choose(exact.selector)
      expect(effortApi.setSessionModel).toHaveBeenCalledExactlyOnceWith(
        from,
        exact.provider,
        exact.id,
      )
      await act(async () => reply.resolve(snap))
      expect(select()).toBe(control)
      expect(document.activeElement).toBe(control)
      expect(control.value).toBe(exact.selector)
      expect(thinking().disabled).toBe(false)
      expect(props.onSwitch).not.toHaveBeenCalled()
    })
    it("serializes both controls and discards a late model receipt after a handoff", async () => {
      const level = pending<effortApi.SessionEffortState>()
      vi.mocked(effortApi.setSessionEffort).mockReturnValueOnce(level.promise)
      const reply = pending<effortApi.SessionEffortState>()
      vi.mocked(effortApi.setSessionModel).mockReturnValueOnce(reply.promise)
      await draw()
      choose("low", thinking())
      expect(select().disabled).toBe(true)
      choose(initial.selector)
      expect(effortApi.setSessionModel).not.toHaveBeenCalled()
      await act(async () => level.resolve({ ...snap, configuredLevel: "low" }))
      const old = select()
      choose(initial.selector)
      expect(thinking().disabled).toBe(true)
      choose("high", thinking())
      expect(effortApi.setSessionEffort).toHaveBeenCalledExactlyOnceWith(snap, "low")
      const sessionId = "new-session"
      vi.mocked(effortApi.getSessionEffortState).mockResolvedValue({ ...snap, sessionId })
      await draw({ ...current, sessionId })
      expect(select().disabled).toBe(true)
      await act(async () =>
        reply.resolve({ ...snap, provider: initial.provider, modelId: initial.id }),
      )
      expect(select()).not.toBe(old)
      expect(select().value).toBe(exact.selector)
      choose(collision.selector, old)
      expect(effortApi.setSessionModel).toHaveBeenCalledTimes(1)
      expect(props.onSwitch).not.toHaveBeenCalled()
    })
    it.each(["error", "target", "runtime", "path", "session", "generation"] as const)(
      "reports an unconfirmed model, not an effort failure, and reads back once (%s)",
      async (mode) => {
        const set = vi.mocked(effortApi.setSessionModel)
        const reply = { ...snap, provider: initial.provider, modelId: initial.id }
        if (mode === "target") reply.provider = "other"
        if (mode === "runtime") reply.runtimeGeneration++
        if (mode === "generation") reply.generation++
        if (mode === "path") reply.sessionPath = "/changed.jsonl"
        if (mode === "session") reply.sessionId = "changed"
        if (mode === "error") set.mockRejectedValueOnce(new Error("unavailable"))
        else set.mockResolvedValueOnce(reply)
        await draw()
        await act(async () => choose(initial.selector))
        expect(select().disabled).toBe(true)
        expect(select().value).toBe("")
        choose(collision.selector)
        await tick(0)
        expect(select().value).toBe(exact.selector)
        expect(select().title).toContain(t("en", "liveModelRejected"))
        expect(hint()).not.toContain(t("en", "liveEffortRejected"))
        expect(set).toHaveBeenCalledTimes(1)
        expect(effortApi.getSessionEffortState).toHaveBeenCalledTimes(2)
        expect(props.onSwitch).not.toHaveBeenCalled()
      },
    )
    it.each(["admitted reset", "native transition readback"] as const)(
      "keeps live effort usable and explains only the model restriction after %s",
      async (kind) => {
        let held = { ...snap, canSet: true, canSetModel: false, clearPending: true }
        vi.mocked(effortApi.getSessionEffortState).mockResolvedValue(held)
        await draw()
        if (kind === "native transition readback") {
          vi.mocked(effortApi.getSessionEffortState).mockResolvedValue({
            ...held,
            runtimeGeneration: held.runtimeGeneration + 1,
            canSet: false,
          })
          await tick(2500)
          expect(select().disabled).toBe(true)
          expect(thinking().disabled).toBe(true)
          held = { ...held, runtimeGeneration: held.runtimeGeneration + 2 }
          vi.mocked(effortApi.getSessionEffortState).mockResolvedValue(held)
          await tick(2500)
        }
        expect(select().disabled).toBe(true)
        expect(thinking().disabled).toBe(false)
        expect(select().title).toContain("/switch")
        expect(thinking().title).not.toContain("/clear")
        expect(hint()).not.toContain("/clear")
        expect(document.querySelector(".session-live-effort-hint")?.textContent).toContain("/clear")
        expect(document.querySelectorAll(".session-live-effort-hint")).toHaveLength(1)
        vi.mocked(effortApi.setSessionEffort).mockResolvedValueOnce({
          ...held,
          configuredLevel: "low",
          effectiveLevel: "low",
        })
        await act(async () => choose("low", thinking()))
        expect(effortApi.setSessionEffort).toHaveBeenCalledExactlyOnceWith(held, "low")
        expect(thinking().value).toBe("low")
        expect(select().disabled).toBe(true)
        expect(props.onSwitch).not.toHaveBeenCalled()
      },
    )
    it.each(["en", "ru", "zh"] as const)(
      "shows one conditional manual effort fallback only when a pending clear blocks fixed effort (%s)",
      async (lang) => {
        props.lang = lang
        const held = { ...snap, canSet: false, canSetModel: false, clearPending: true }
        const read = vi.mocked(effortApi.getSessionEffortState)
        read.mockResolvedValue(held)
        await draw()
        const manual = t(lang, "liveClearEffortPending")
        const modelMessage = t(lang, "liveClearPending")
        const visible = () => container.querySelectorAll(".session-live-effort-hint")
        expect(thinking().disabled).toBe(true)
        expect(select().disabled).toBe(true)
        expect(thinking().title).toBe(manual)
        expect(hint()).toBe(manual)
        expect(select().title).toContain(modelMessage)
        expect(select().title).not.toContain(manual)
        expect(visible()).toHaveLength(1)
        expect(visible()[0].textContent).toBe(modelMessage + " " + manual)
        // The visible status is the sole announcement containing the fallback.
        expect(
          [...container.querySelectorAll('[role="status"]')].filter((node) =>
            node.textContent?.includes(manual),
          ),
        ).toEqual([visible()[0]])
        expect(manual).toContain("/effort")
        expect(manual).not.toContain("/switch")
        expect(effortApi.setSessionEffort).not.toHaveBeenCalled()

        // Stock audited fixed effort still works independently with the same
        // pending clear; the manual hint and generic model warning stay separate.
        const ready = { ...held, canSet: true }
        read.mockResolvedValue(ready)
        await tick(2500)
        expect(thinking().disabled).toBe(false)
        expect(select().disabled).toBe(true)
        expect(thinking().title).toBe(
          t(lang, "liveEffortEffective").replace("{level}", thinkingLevelLabel(lang, "high")),
        )
        expect(hint()).toBe(thinking().title)
        expect(visible()).toHaveLength(1)
        expect(visible()[0].textContent).toBe(modelMessage)
        vi.mocked(effortApi.setSessionEffort).mockResolvedValueOnce({
          ...ready,
          configuredLevel: "low",
          effectiveLevel: "low",
        })
        await act(async () => choose("low", thinking()))
        expect(effortApi.setSessionEffort).toHaveBeenCalledExactlyOnceWith(ready, "low")
        expect(thinking().value).toBe("low")
        expect(props.onSwitch).not.toHaveBeenCalled()

        // Do not suggest a fixed effort fallback for a model with no fixed levels.
        read.mockResolvedValue({ ...held, supportedLevels: [] })
        await tick(2500)
        expect(thinking().disabled).toBe(true)
        expect(thinking().title).toBe(t(lang, "thinkingUnavailable"))
        expect(hint()).toBe(thinking().title)
        expect(visible()).toHaveLength(1)
        expect(visible()[0].textContent).toBe(modelMessage)
      },
    )
    it.each(["en", "ru", "zh"] as const)(
      "offers conditional terminal fallbacks when live capability stays unavailable (%s)",
      async (lang) => {
        props.lang = lang
        const denied = { ...snap, canSet: false, canSetModel: false }
        const read = vi.mocked(effortApi.getSessionEffortState)
        read.mockResolvedValue(denied)
        await draw()
        const modelManual = t(lang, "liveModelStillUnavailable")
        const effortManual = t(lang, "liveEffortStillUnavailable")
        const modelHint = () =>
          select()
            .getAttribute("aria-describedby")
            ?.split(" ")
            .map((id) => document.getElementById(id)?.textContent)
            .join(" ")
        const modelBusy = t(lang, "liveModelBusy")
        const effortBusy = t(lang, "liveEffortBusy")
        expect(select().disabled).toBe(true)
        expect(thinking().disabled).toBe(true)
        expect(select().title).toContain(modelBusy + " " + modelManual)
        expect(modelHint()).toContain(modelBusy + " " + modelManual)
        expect(thinking().title).toBe(effortBusy + " " + effortManual)
        expect(hint()).toBe(thinking().title)
        expect(modelManual).toContain("/switch")
        expect(effortManual).toContain("/effort")
        expect(select().title).not.toContain("/effort")
        expect(thinking().title).not.toContain("/switch")
        expect(container.querySelectorAll(".session-live-effort-hint")).toHaveLength(0)
        expect(effortApi.setSessionModel).not.toHaveBeenCalled()
        expect(effortApi.setSessionEffort).not.toHaveBeenCalled()

        // A known temporary busy state still uses the original wait hint.
        await draw({ ...current, toolApprovalPendingScope: 4 })
        expect(select().title).toContain(t(lang, "liveBlockApproval"))
        expect(select().title).not.toContain(modelManual)
        expect(thinking().title).toBe(t(lang, "liveBlockApproval"))
        await draw()

        // Read a verified independent capability, then two enabled controls.
        read.mockResolvedValue({ ...denied, canSet: true })
        await tick(2500)
        expect(select().disabled).toBe(true)
        expect(select().title).toContain(modelManual)
        expect(thinking().disabled).toBe(false)
        expect(thinking().title).not.toContain(effortManual)
        read.mockResolvedValue(snap)
        await tick(2500)
        expect(select().disabled).toBe(false)
        expect(thinking().disabled).toBe(false)
        expect(select().title).not.toContain(modelManual)
        expect(thinking().title).not.toContain(effortManual)

        // No fixed level means no suggestion of an effort change.
        read.mockResolvedValue({ ...denied, supportedLevels: [] })
        await tick(2500)
        expect(thinking().disabled).toBe(true)
        expect(thinking().title).toBe(t(lang, "thinkingUnavailable"))
        expect(select().title).toContain(modelManual)
        expect(props.onSwitch).not.toHaveBeenCalled()
      },
    )
    it.each([
      ["en", "OMP is preparing a question or waiting for your response or confirmation."],
      ["ru", "OMP готовит вопрос или ждёт вашего ответа либо подтверждения."],
      ["zh", "OMP 正在准备提问，或等待您的回答或确认。"],
    ] as const)(
      "shows neutral waiting help without preselection for a bridge-reported question (%s)",
      async (lang, message) => {
        props.lang = lang
        expect(current.toolApprovalPendingScope).toBeUndefined()
        const read = vi.mocked(effortApi.getSessionEffortState)
        read.mockResolvedValue({
          ...snap,
          canSet: false,
          canSetModel: false,
          effortBlock: "approval",
          modelBlock: "approval",
        })
        await draw()
        expect(select().disabled).toBe(true)
        expect(thinking().disabled).toBe(true)
        expect(select().title).toContain(message)
        expect(thinking().title).toBe(message)
        expect(hint()).toBe(message)
        expect(queueLabel()).toBe(message)
        expect(select().title).not.toContain(t(lang, "liveModelStillUnavailable"))
        expect(thinking().title).not.toContain(t(lang, "liveEffortStillUnavailable"))
        expect(cancelButton()).toBeUndefined()
        await act(async () => choose(initial.selector))
        await act(async () => choose("low", thinking()))
        expect(cancelButton()).toBeUndefined()
        read.mockResolvedValue({ ...snap, selectionRevision: 2 })
        await tick(2500)
        expect(select().disabled).toBe(false)
        expect(thinking().disabled).toBe(false)
        expect(effortApi.setSessionModel).not.toHaveBeenCalled()
        expect(effortApi.setSessionEffort).not.toHaveBeenCalled()
        expect(props.onSwitch).not.toHaveBeenCalled()
      },
    )
    it("keeps reading a busy session and respects independent model permission", async () => {
      vi.mocked(effortApi.getSessionEffortState).mockResolvedValue({ ...snap, canSetModel: false })
      await draw()
      expect(thinking().disabled).toBe(false)
      expect(select().disabled).toBe(true)
      expect(select().title).toContain(t("en", "liveModelBusy"))
      choose(initial.selector)
      vi.mocked(effortApi.getSessionEffortState).mockResolvedValue({
        ...snap,
        modelId: initial.id,
        provider: initial.provider,
      })
      for (const patch of [
        { toolApprovalPendingScope: 4 },
        { selection: { ...current.selection!, phase: "temporary" as const } },
        { currentModelRole: "fallback" },
      ]) {
        await draw({ ...current, ...patch })
        await tick(2500)
        expect(select().value).toBe(initial.selector)
        expect(select().disabled).toBe(true)
        expect(thinking().disabled).toBe(true)
        choose(exact.selector)
      }
      vi.mocked(effortApi.getSessionEffortState).mockResolvedValue(null)
      await draw()
      await tick(2500)
      expect(select().disabled).toBe(true)
      expect(select().title).toContain(t("en", "liveModelUnavailable"))
      choose(initial.selector)
      expect(effortApi.setSessionModel).not.toHaveBeenCalled()
      expect(props.onSwitch).not.toHaveBeenCalled()
    })
    it("has no background reads during inactive window, model switch or recovery", async () => {
      await draw()
      await act(async () => window.dispatchEvent(new Event("blur")))
      expect(thinking().disabled).toBe(true)
      expect(thinking().selectedOptions[0].textContent).toContain(thinkingLevelLabel("en", "high"))
      await tick(10_000)
      expect(effortApi.getSessionEffortState).toHaveBeenCalledTimes(1)
      await act(async () => window.dispatchEvent(new Event("focus")))
      expect(thinking().disabled).toBe(false)
      for (const patch of [
        { switching: true },
        { primaryProviderPinPending: true },
        { activity: "error" as const },
        { selection: { phase: "changing" as const } },
        {
          switchRecovery: {
            terminalId: current.id,
            generation: 1,
            token: "fixture",
            state: "pending" as const,
            byteCount: 10,
          },
        },
      ]) {
        await draw({ ...current, ...patch })
        await tick(10_000)
        expect(thinking().disabled).toBe(true)
      }
      expect(effortApi.getSessionEffortState).toHaveBeenCalledTimes(2)
      expect(effortApi.setSessionEffort).not.toHaveBeenCalled()
    })
    it("does not treat a stale launch request as a pending live switch", async () => {
      await draw({
        ...current,
        selection: {
          phase: "requested",
          generation: 1,
          requested: { selector: "other/requested", thinkingLevel: null },
        },
      })
      expect(select().value).toBe(exact.selector)
      expect(select().disabled).toBe(false)
      expect(thinking().disabled).toBe(false)
      await act(async () => choose("high", thinking()))
      expect(effortApi.setSessionEffort).toHaveBeenCalledExactlyOnceWith(snap, "high")
      expect(props.onSwitch).not.toHaveBeenCalled()
    })
    it("does not probe or invent capabilities for unbridged terminals", async () => {
      await draw({ ...current, effortBridge: undefined })
      await tick(30_000)
      expect(thinking().disabled).toBe(true)
      expect(effortApi.getSessionEffortState).not.toHaveBeenCalled()
      await act(async () => choose("high", thinking()))
      expect(effortApi.setSessionEffort).not.toHaveBeenCalled()
      expect(props.onSwitch).not.toHaveBeenCalled()
    })
    it("rejects a stale click using the latest unpublished App selector guard", async () => {
      props.canSetEffortNow = vi.fn().mockReturnValue(false)
      await draw()
      choose(initial.selector)
      expect(effortApi.setSessionModel).not.toHaveBeenCalled()
      await act(async () => choose("high", thinking()))
      expect(props.canSetEffortNow).toHaveBeenCalledWith(current)
      expect(effortApi.setSessionEffort).not.toHaveBeenCalled()
      expect(props.onSwitch).not.toHaveBeenCalled()
    })
  })

  it("explains ordinary startup in another project without using loaded catalog values", () => {
    const waiting: TerminalTab = {
      ...tab,
      cwd: "/synthetic/project-b",
      sessionPath: null,
      sessionId: null,
      currentModel: undefined,
      currentThinking: undefined,
      currentThinkingConfigured: undefined,
      selection: { phase: "waiting" },
    }
    const settings = { ...props.ompConfig!, models: [initial] }
    settings.roles = [
      {
        role: "default",
        selector: initial.selector,
        model: initial,
        available: true,
        status: "ready",
        detail: null,
      },
    ]
    const locales = {
      en: "Waiting for OMP",
      ru: "Ждём подтверждения",
      zh: "正在等待 OMP",
    } as const
    for (const [lang, text] of Object.entries(locales) as [keyof typeof locales, string][]) {
      act(() =>
        root.render(<SessionControls {...props} lang={lang} tab={waiting} ompConfig={settings} />),
      )
      const status = container.querySelector<HTMLElement>(".session-startup-pending")!
      expect(status.textContent).toContain(text)
      expect(status.textContent).not.toContain(initial.selector)
      expect(select().getAttribute("aria-describedby")).toBe(status.id)
      expect(thinking().getAttribute("aria-describedby")).toBe(status.id)
      expect(select().value).toBe("")
      expect(thinking().value).toBe("")
      expect(thinking().disabled).toBe(true)
    }
  })

  it("keeps the ordinary-start explanation out of preset, resumed, fallback and failed states", () => {
    const waiting: TerminalTab = {
      ...tab,
      sessionPath: null,
      sessionId: null,
      currentModel: undefined,
      currentThinking: undefined,
      currentThinkingConfigured: undefined,
      selection: { phase: "waiting" },
    }
    const exceptions: Partial<ComponentProps<typeof SessionControls>>[] = [
      {
        tab: {
          ...waiting,
          requestedStartupModel: { selector: initial.selector, thinkingLevel: "high" },
        },
      },
      { tab: { ...waiting, selection: { phase: "requested" } } },
      { tab: { ...waiting, requiresLiveSelection: true, sessionPath: tab.sessionPath } },
      { tab: { ...waiting, activity: "error" } },
      { tab: { ...waiting, status: "exited" } },
      { runtimeStatus: "fallback" },
      { runtimeStatus: "error" },
      { otherProfile: "other-profile" },
    ]
    for (const exception of exceptions) {
      act(() => root.render(<SessionControls {...props} tab={waiting} {...exception} />))
      expect(container.querySelector(".session-startup-pending")).toBeNull()
    }
  })

  it.each([false, true])(
    "honors the explicitly chosen qualified option independent of catalog order (%s)",
    (reverse) => {
      render([initial, ...(reverse ? [exact, collision] : [collision, exact])])
      choose(exact.selector)
      expect(props.onSwitch).toHaveBeenCalledExactlyOnceWith(tab.id, exact.selector, "high")
    },
  )

  it("does not let an unavailable raw-ID collision block an available option", () => {
    render([initial, { ...collision, available: false }, exact])
    choose(exact.selector)
    expect(props.onSwitch).toHaveBeenCalledExactlyOnceWith(tab.id, exact.selector, "high")
  })

  it("does not let an available raw-ID collision enable an unavailable option", () => {
    render([initial, collision, { ...exact, available: false }])
    choose(exact.selector)
    expect(props.onSwitch).not.toHaveBeenCalled()
  })

  it("keeps current identity and thinking aligned after catalog reorder", () => {
    render([exact, collision], { ...tab, currentModel: exact.selector })
    render([collision, exact])
    expect(select().value).toBe(exact.selector)
    expect(select().selectedOptions[0].textContent).toBe(exact.name)
    expect(Array.from(thinking().options, (option) => option.value)).toEqual([
      "off",
      "auto",
      "high",
    ])
    expect(props.onSwitch).not.toHaveBeenCalled()
    choose("off", thinking())
    expect(props.onSwitch).toHaveBeenCalledExactlyOnceWith(tab.id, exact.selector, "off")
  })

  it("does not guess a provider or thinking options for an ambiguous bare current ID", () => {
    render([model("alpha", "shared"), exact], {
      ...tab,
      currentModel: "shared",
    })
    expect(select().value).toBe("shared")
    expect(select().selectedOptions[0].textContent).toBe("shared")
    expect(thinking().disabled).toBe(true)
    expect(props.onSwitch).not.toHaveBeenCalled()
    choose(exact.selector)
    expect(props.onSwitch).toHaveBeenCalledExactlyOnceWith(tab.id, exact.selector, "high")
  })

  it.each(["high", "off", "auto"])(
    "preserves a literal catalog selector ending in :%s",
    (suffix) => {
      const literal = model("beta", `shared:${suffix}`, ["low"])
      render([initial, exact, literal])
      expect(Array.from(select().options, (option) => option.value)).toContain(literal.selector)
      choose(literal.selector)
      expect(props.onSwitch).toHaveBeenCalledExactlyOnceWith(tab.id, literal.selector, "low")
      props.onSwitch = vi.fn()
      render([exact, literal], {
        ...tab,
        currentModel: literal.selector,
        currentThinking: null,
        currentThinkingConfigured: null,
      })
      expect(select().value).toBe(literal.selector)
      expect(thinking().value).toBe("low")
      choose("off", thinking())
      expect(props.onSwitch).toHaveBeenCalledExactlyOnceWith(tab.id, literal.selector, "off")
    },
  )

  it("retains a separately appended thinking suffix and a unique bare selector", () => {
    render([exact], {
      ...tab,
      currentModel: "shared:high",
      currentThinking: null,
      currentThinkingConfigured: null,
    })
    expect(select().value).toBe(exact.selector)
    expect(thinking().value).toBe("high")
    expect(props.onSwitch).not.toHaveBeenCalled()
  })

  it("removes guessed metadata when a once-unique bare current ID becomes ambiguous", () => {
    render([exact], { ...tab, currentModel: "shared" })
    expect(select().value).toBe(exact.selector)
    render([model("alpha", "shared"), exact])
    expect(select().value).toBe("shared")
    expect(thinking().disabled).toBe(true)
    render([exact])
    expect(select().value).toBe(exact.selector)
    expect(props.onSwitch).not.toHaveBeenCalled()
  })

  it.each(["shared:high", "beta/shared:high"])(
    "retains an unresolved literal %s instead of guessing from its stripped suffix",
    (selector) => {
      const models = [model("alpha", selector), model("other", selector), model("beta", "shared")]
      render(models, {
        ...tab,
        currentModel: selector,
        currentThinking: null,
        currentThinkingConfigured: null,
      })
      expect(select().value).toBe(selector)
      expect(thinking().disabled).toBe(true)
      expect(props.onSwitch).not.toHaveBeenCalled()
    },
  )

  describe("confirmed same-name provider disambiguation", () => {
    const api = { ...model("openai", "gpt-6.1-sol"), name: "GPT-6.1 Sol" }
    const codex = { ...model("openai-codex", "gpt-6.1-sol"), name: "GPT-6.1 Sol" }
    const confirmed = (currentModel: string): TerminalTab => ({
      ...tab,
      currentModel,
      toolApprovalScope: 2,
      selection: {
        phase: "bound",
        through: 110,
        modelEvidence: { selector: currentModel, scope: 2, generation: 0 },
      },
    })
    const displayedProvider = () => container.querySelector<HTMLElement>(".session-model-provider")
    const describedIdentity = () =>
      document.getElementById(select().getAttribute("aria-describedby") ?? "")?.textContent

    it.each(["en", "ru", "zh"] as const)(
      "shows the exact current provider without changing selection or effort (%s)",
      (lang) => {
        props = { ...props, lang }
        render([api, codex], confirmed(codex.selector))
        expect(select().value).toBe(codex.selector)
        expect(select().selectedOptions[0].textContent).toBe(codex.name)
        expect(thinking().value).toBe("high")
        expect(displayedProvider()?.textContent).toBe(codex.provider)
        expect(select().title).toContain(codex.selector)
        expect(describedIdentity()).toContain(codex.selector)
        expect(props.onSwitch).not.toHaveBeenCalled()

        // Exact option activation remains separate from the current receipt.
        choose(api.selector)
        expect(props.onSwitch).toHaveBeenCalledExactlyOnceWith(tab.id, api.selector, "high")
        expect(displayedProvider()?.textContent).toBe(codex.provider)
        render([api, codex], confirmed(api.selector))
        expect(select().value).toBe(api.selector)
        expect(thinking().value).toBe("high")
        expect(displayedProvider()?.textContent).toBe(api.provider)
        expect(select().title).toContain(api.selector)
        expect(describedIdentity()).toContain(api.selector)
      },
    )

    it("uses the full catalog, preserves exact current identity across reorder/filter and hides only when collision disappears", () => {
      render([api, codex], confirmed(codex.selector))
      select().focus()
      render([codex, api])
      expect(document.activeElement).toBe(select())
      expect(displayedProvider()?.textContent).toBe(codex.provider)
      const searchToggle = container.querySelector<HTMLButtonElement>(
        ".session-model-search-toggle",
      )!
      act(() => searchToggle.click())
      const search = container.querySelector<HTMLInputElement>(".session-model-search")!
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          search,
          "no matching model",
        )
        search.dispatchEvent(new Event("input", { bubbles: true }))
      })
      expect(displayedProvider()?.textContent).toBe(codex.provider)
      expect(select().value).toBe(codex.selector)
      expect(props.onSwitch).not.toHaveBeenCalled()
      render([codex])
      expect(displayedProvider()).toBeNull()
      expect(select().hasAttribute("aria-describedby")).toBe(false)
      expect(select().title).not.toContain(codex.selector)
      expect(props.onSwitch).not.toHaveBeenCalled()
      render([codex, { ...model(codex.provider, "other"), name: codex.name }])
      expect(displayedProvider()).toBeNull()
      render([codex, { ...api, name: "Different visible name" }])
      expect(displayedProvider()).toBeNull()
      render([codex, api])
      expect(displayedProvider()?.textContent).toBe(codex.provider)
      expect(thinking().value).toBe("high")
      expect(props.onSwitch).not.toHaveBeenCalled()
    })

    it.each([true, false])(
      "identifies a stamped model before effort is known (reasoning: %s)",
      (reasoning) => {
        render([api, { ...codex, reasoning }], {
          ...confirmed(codex.selector),
          requiresLiveSelection: true,
          resumeThinkingUnconfirmed: true,
          currentThinking: undefined,
          currentThinkingConfigured: undefined,
        })
        expect(displayedProvider()?.textContent).toBe(codex.provider)
        expect(describedIdentity()).toContain(codex.selector)
        expect(container.querySelector<HTMLButtonElement>(".primary-provider-pin")?.disabled).toBe(
          true,
        )
        expect(props.onSwitch).not.toHaveBeenCalled()
      },
    )

    it("does not label waiting, requested, ambiguous bare, saved-only, temporary or superseded model as confirmed", () => {
      const current = confirmed(codex.selector)
      const unknown: TerminalTab[] = [
        { ...current, selection: { phase: "waiting" }, currentModel: undefined },
        {
          ...current,
          selection: { phase: "requested" },
          currentModel: undefined,
          requestedStartupModel: { selector: api.selector, thinkingLevel: "high" },
        },
        { ...current, currentModel: "gpt-6.1-sol" },
        { ...current, selection: { phase: "bound" } },
        { ...current, selection: { phase: "unconfirmed" }, requiresLiveSelection: true },
        { ...current, selection: { phase: "temporary", through: 110 } },
        { ...current, selection: { phase: "changing", through: 110 } },
        { ...current, resumeModelUnconfirmed: true },
        { ...current, switching: true },
        { ...current, primaryProviderPinPending: true },
        { ...current, selection: undefined },
      ]
      for (const candidate of unknown) {
        render([api, codex], candidate)
        expect(displayedProvider()).toBeNull()
        expect(select().title).not.toContain(codex.selector)
      }
      render([api, codex], {
        ...current,
        requestedStartupModel: { selector: api.selector, thinkingLevel: "high" },
      })
      // A genuine confirmed receipt of a differing model identifies the actual
      // provider, not the requested provider.
      expect(displayedProvider()?.textContent).toBe(codex.provider)
      expect(describedIdentity()).toContain(codex.selector)
      expect(props.onSwitch).not.toHaveBeenCalled()
    })

    it("requires a model-bearing stamp, not an effort cursor or an inherited role", () => {
      const runtimeEvent = (overrides: Partial<PtyRuntimeEvent>): PtyRuntimeEvent => ({
        terminalId: tab.id,
        kind: "thinkingLevelChange",
        toolApprovalScope: 2,
        selectorThrough: 110,
        model: null,
        modelRole: null,
        thinkingLevel: "high",
        configuredThinkingLevel: "high",
        activity: null,
        errorMessage: null,
        fallbackFrom: null,
        fallbackTo: null,
        fallbackRole: null,
        resolvedModelIsFallback: null,
        ...overrides,
      })
      const legacy = { ...tab, currentModel: api.selector, toolApprovalScope: 2 }
      let current = applyRuntimeEventToTab(legacy, runtimeEvent({}))
      render([api, codex], current)
      expect(select().value).toBe(api.selector)
      expect(displayedProvider()).toBeNull()
      current = applyRuntimeEventToTab(
        current,
        runtimeEvent({ kind: "modelChange", model: codex.selector, selectorThrough: 120 }),
      )
      render([api, codex], current)
      expect(displayedProvider()?.textContent).toBe(codex.provider)
      current = applyRuntimeEventToTab(current, runtimeEvent({ selectorThrough: 130 }))
      render([api, codex], current)
      expect(displayedProvider()?.textContent).toBe(codex.provider)
      // Old role/model retained after a new binding is not live proof.
      const old = current
      current = {
        ...current,
        toolApprovalScope: 3,
        selection: { phase: "bound" },
      }
      current = applyRuntimeEventToTab(
        current,
        runtimeEvent({ toolApprovalScope: 3, selectorThrough: 140 }),
      )
      render([api, codex], current)
      expect(displayedProvider()).toBeNull()
      current = applyRuntimeEventToTab(
        current,
        runtimeEvent({
          kind: "modelChange",
          model: api.selector,
          toolApprovalScope: 3,
          selectorThrough: 150,
        }),
      )
      render([api, codex], current)
      expect(displayedProvider()?.textContent).toBe(api.provider)
      // New generation effort alone cannot inherit earlier model evidence.
      current = applyRuntimeEventToTab(
        current,
        runtimeEvent({ toolApprovalScope: 3, selectorGeneration: 1 }),
      )
      render([api, codex], current)
      expect(displayedProvider()).toBeNull()
      render([api, codex], { ...old, currentModel: api.selector })
      expect(displayedProvider()).toBeNull()
      render([api, codex], { ...old, toolApprovalScope: 4 })
      expect(displayedProvider()).toBeNull()
      render(
        [api, codex],
        applySessionSelection(old, {
          kind: "invalidated",
          terminalId: old.id,
          scope: 2,
        }),
      )
      expect(displayedProvider()).toBeNull()
      expect(props.onSwitch).not.toHaveBeenCalled()
    })

    it("accepts a model-bearing fresh snapshot but not a snapshot with only effort", () => {
      const fresh: TerminalTab = {
        ...tab,
        currentModel: undefined,
        toolApprovalScope: 2,
        selection: { phase: "fresh" },
      }
      const snapshot = {
        kind: "snapshot" as const,
        terminalId: tab.id,
        scope: 2,
        sessionPath: tab.sessionPath!,
        through: 110,
        state: {
          model: null,
          modelRole: null,
          thinkingLevel: "high",
          configuredThinkingLevel: "high",
        },
      }
      render([api, codex], applySessionSelection(fresh, snapshot))
      expect(displayedProvider()).toBeNull()
      const current = applySessionSelection(fresh, {
        ...snapshot,
        state: { ...snapshot.state, model: codex.selector },
      })
      render([api, codex], current)
      expect(displayedProvider()?.textContent).toBe(codex.provider)
      render([api, codex], { ...current, selection: { phase: "bound", through: 130 } })
      expect(displayedProvider()).toBeNull()
      expect(props.onSwitch).not.toHaveBeenCalled()
    })

    it("never guesses provider identity from a malformed catalog row or duplicate exact selector", () => {
      render([api, { ...codex, provider: "wrong-provider" }], confirmed(codex.selector))
      expect(displayedProvider()).toBeNull()
      render([api, codex, { ...codex }], confirmed(codex.selector))
      expect(displayedProvider()).toBeNull()
      expect(props.onSwitch).not.toHaveBeenCalled()
    })
  })

  it("rejects duplicate canonical selectors instead of selecting whichever came first", () => {
    render([initial, exact, { ...exact, name: "Duplicate declaration", thinking: ["low"] }])
    choose(exact.selector)
    expect(props.onSwitch).not.toHaveBeenCalled()
  })
})
