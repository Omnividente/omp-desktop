/** @vitest-environment jsdom */

import { act, type ComponentProps } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { SessionControls } from "./SessionControls"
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
