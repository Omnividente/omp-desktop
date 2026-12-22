/** @vitest-environment jsdom */

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { SessionControls } from "./SessionControls"
import type { OmpConfigSnapshot, TerminalTab } from "./types"

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const tab: TerminalTab = {
  id: "terminal-1",
  label: "Session",
  pinnedTitle: null,
  cwd: "/tmp/project",
  processId: 1,
  sessionId: "session-1",
  sessionPath: "/tmp/session.jsonl",
  status: "running",
  activity: "idle",
  exitCode: null,
  success: null,
  kind: "agent",
  switching: false,
  switchRecovery: null,
  currentModel: "provider/primary",
  currentModelRole: "default",
  currentThinking: "medium",
  currentThinkingConfigured: "medium",
  primaryProviderPinned: false,
  primaryProviderPinPending: false,
}

function config(): OmpConfigSnapshot {
  const model = {
    provider: "provider",
    id: "primary",
    selector: "provider/primary",
    name: "Primary",
    available: true,
    status: "ready",
    detail: null,
    thinking: ["medium"],
  }
  return {
    roles: [
      {
        role: "default",
        selector: model.selector,
        model,
        available: true,
        status: "ready",
        detail: null,
      },
    ],
    models: [model],
    agents: [],
    agentSettingsSupported: false,
    accounts: [],
    advisorEnabled: false,
    autoResume: false,
    defaultThinkingLevel: "medium",
    modelFallbackEnabled: true,
    fallbackChains: {},
    proxyProviders: [],
    disabledProviders: [],
    usageObservedAt: null,
    providerEnvKeys: [],
    credentials: [],
    warnings: [],
  }
}
describe("SessionControls primary provider pin", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const manualEffortButton = () =>
    container.querySelector<HTMLButtonElement>(".session-effort-help button")
  const unconfirmedEffortTab = { ...tab, currentThinkingReset: true }
  function renderEffortAssist({
    runtimeStatus = "normal",
    installingDesktopUpdate = false,
    otherProfile,
    language = "en",
    target = unconfirmedEffortTab,
    model = {},
    onFocusTerminal = vi.fn(),
    onSwitch = vi.fn(),
  }: {
    runtimeStatus?: "normal" | "fallback" | "error"
    installingDesktopUpdate?: boolean
    otherProfile?: string
    language?: "ru" | "en" | "zh"
    target?: TerminalTab
    model?: Partial<OmpConfigSnapshot["models"][number]>
    onFocusTerminal?: (tabId: string) => void
    onSwitch?: (tabId: string, model: string, thinking: string | null) => void
  } = {}) {
    const snapshot = config()
    snapshot.models[0] = { ...snapshot.models[0], reasoning: true, ...model }
    act(() =>
      root.render(
        <SessionControls
          installingDesktopUpdate={installingDesktopUpdate}
          lang={language}
          ompConfig={snapshot}
          onDiscardSwitchRecovery={vi.fn()}
          onFocusTerminal={onFocusTerminal}
          onSendSwitchRecovery={vi.fn()}
          onSwitch={onSwitch}
          onTogglePrimaryProviderPin={vi.fn()}
          otherProfile={otherProfile}
          runtimeStatus={runtimeStatus}
          tab={target}
        />,
      ),
    )
  }

  it.each([
    ["ru", "Перейти в терминал"],
    ["en", "Focus terminal"],
    ["zh", "转到终端"],
  ] as const)(
    "offers accessible /effort instructions and focuses the same tab without switching (%s)",
    (language, label) => {
      const focus = vi.fn()
      const onSwitch = vi.fn()
      renderEffortAssist({ language, onFocusTerminal: focus, onSwitch })
      const select = container.querySelector<HTMLSelectElement>(".session-thinking-select")!
      expect(select.disabled).toBe(true)
      expect(select.value).toBe("")
      const button = manualEffortButton()
      expect(button).not.toBeNull()
      expect(button!.type).toBe("button")
      expect(button!.getAttribute("aria-label")).toBe(label)
      expect(container.querySelector(".session-effort-help code")?.textContent).toBe("/effort")
      expect(
        document.getElementById(button!.getAttribute("aria-describedby")!)?.textContent,
      ).toContain("/effort")
      act(() => button!.click())
      expect(focus).toHaveBeenCalledExactlyOnceWith(tab.id)
      expect(onSwitch).not.toHaveBeenCalled()
      expect(select.disabled).toBe(true)
    },
  )

  it("offers manual effort as conditional help when an explicit pair has no fresh model or level", () => {
    const focus = vi.fn()
    const onSwitch = vi.fn()
    renderEffortAssist({
      onFocusTerminal: focus,
      onSwitch,
      target: {
        ...tab,
        currentModel: undefined,
        currentThinking: null,
        currentThinkingConfigured: null,
        requiresLiveSelection: true,
        resumeModelUnconfirmed: true,
        selection: {
          phase: "requested",
          requested: { selector: "provider/primary", thinkingLevel: "medium" },
        },
      },
    })
    const select = container.querySelector<HTMLSelectElement>(".session-thinking-select")!
    expect(select.disabled).toBe(true)
    expect(select.value).toBe("")
    expect(select.textContent).toContain("Requested")
    const button = manualEffortButton()
    expect(button).not.toBeNull()
    expect(container.querySelector(".session-effort-help")?.textContent).toContain("If supported:")
    expect(
      document.getElementById(button!.getAttribute("aria-describedby")!)?.textContent,
    ).toContain("If the model and OMP version support /effort")
    act(() => button!.click())
    expect(focus).toHaveBeenCalledExactlyOnceWith(tab.id)
    expect(onSwitch).not.toHaveBeenCalled()
    expect(select.disabled).toBe(true)
  })

  it.each([
    ["confirmed", { target: tab }],
    ["thinking", { target: { ...unconfirmedEffortTab, activity: "thinking" } }],
    ["switching", { target: { ...unconfirmedEffortTab, switching: true } }],
    ["provider restart", { target: { ...unconfirmedEffortTab, primaryProviderPinPending: true } }],
    [
      "tool approval",
      { target: { ...unconfirmedEffortTab, toolApprovalScope: 4, toolApprovalPendingScope: 4 } },
    ],
    [
      "recovery",
      {
        target: {
          ...unconfirmedEffortTab,
          switchRecovery: {
            terminalId: tab.id,
            state: "pending",
            generation: 1,
            byteCount: 1,
            token: "unused",
          },
        },
      },
    ],
    ["fallback", { runtimeStatus: "fallback" }],
    ["installing", { installingDesktopUpdate: true }],
    ["other profile", { otherProfile: "work" }],
    ["no supported tiers", { model: { thinking: [] } }],
    ["non-reasoning", { model: { reasoning: false } }],
    ["unavailable model", { model: { available: false } }],
    [
      "unconfirmed model while busy",
      { target: { ...unconfirmedEffortTab, currentModel: undefined, activity: "thinking" } },
    ],
    ["handoff", { target: { ...unconfirmedEffortTab, selection: { phase: "changing" } } }],
    ["no bound history", { target: { ...unconfirmedEffortTab, sessionPath: null } }],
    ["no running process", { target: { ...unconfirmedEffortTab, processId: null } }],
    ["utility", { target: { ...unconfirmedEffortTab, kind: "utility" } }],
  ] as const)("does not offer manual effort during %s", (_, overrides) => {
    renderEffortAssist(overrides as Parameters<typeof renderEffortAssist>[0])
    expect(manualEffortButton()).toBeNull()
  })

  it.each(["constructor", "__proto__", "toString", "ordinary-provider"])(
    "renders and switches models for provider %s without inherited property collisions",
    (provider) => {
      const snapshot = config()
      const model = snapshot.models[0]
      snapshot.models = [
        model,
        { ...model, provider, id: "one", selector: `${provider}/one`, name: "Custom one" },
        { ...model, provider, id: "two", selector: `${provider}/two`, name: "Custom two" },
      ]
      const onSwitch = vi.fn()
      act(() => {
        root.render(
          <SessionControls
            installingDesktopUpdate={false}
            lang="en"
            ompConfig={snapshot}
            onDiscardSwitchRecovery={vi.fn()}
            onSendSwitchRecovery={vi.fn()}
            onSwitch={onSwitch}
            onTogglePrimaryProviderPin={vi.fn()}
            runtimeStatus="normal"
            tab={tab}
          />,
        )
      })
      const select = container.querySelector<HTMLSelectElement>(".session-model-select")!
      expect(select.value).toBe("provider/primary")
      const groups = [...select.querySelectorAll("optgroup")]
      expect(groups.map((group) => group.label)).toEqual(["provider", provider])
      expect([...groups[1].querySelectorAll("option")].map((option) => option.value)).toEqual([
        `${provider}/one`,
        `${provider}/two`,
      ])
      act(() => {
        select.value = `${provider}/two`
        select.dispatchEvent(new Event("change", { bubbles: true }))
      })
      expect(onSwitch).toHaveBeenCalledExactlyOnceWith("terminal-1", `${provider}/two`, "medium")
    },
  )

  it.each([false, true])(
    "only offers sustained reasoning when the current model advertises it (%s)",
    (supported) => {
      const snapshot = config()
      if (supported) snapshot.models[0].thinking.push("persistent")
      const onSwitch = vi.fn()
      act(() => {
        root.render(
          <SessionControls
            installingDesktopUpdate={false}
            lang="en"
            ompConfig={snapshot}
            onDiscardSwitchRecovery={vi.fn()}
            onSendSwitchRecovery={vi.fn()}
            onSwitch={onSwitch}
            onTogglePrimaryProviderPin={vi.fn()}
            runtimeStatus="normal"
            tab={tab}
          />,
        )
      })
      const select = container.querySelector<HTMLSelectElement>(".session-thinking-select")!
      expect(select.value).toBe("medium")
      const option = select.querySelector('option[value="persistent"]')
      if (!supported) {
        expect(option).toBeNull()
        return
      }
      expect(option?.textContent).toBe("Sustained reasoning")
      act(() => {
        select.value = "persistent"
        select.dispatchEvent(new Event("change", { bubbles: true }))
      })
      expect(onSwitch).toHaveBeenCalledExactlyOnceWith(
        "terminal-1",
        "provider/primary",
        "persistent",
      )
    },
  )

  it.each([
    { targetThinking: ["low", "medium", "max"], global: "max", expected: null },
    {
      targetThinking: ["low", "medium", "max", "persistent"],
      global: "max",
      expected: "persistent",
    },
  ])(
    "does not apply the global level when leaving sustained reasoning ($expected)",
    ({ targetThinking, global, expected }) => {
      const snapshot = config()
      const primary = snapshot.models[0]
      primary.thinking.push("persistent")
      snapshot.defaultThinkingLevel = global
      snapshot.models.push({
        ...primary,
        id: "secondary",
        name: "Secondary",
        selector: "provider/secondary",
        thinking: targetThinking,
      })
      const onSwitch = vi.fn()
      act(() => {
        root.render(
          <SessionControls
            installingDesktopUpdate={false}
            lang="en"
            ompConfig={snapshot}
            onDiscardSwitchRecovery={vi.fn()}
            onSendSwitchRecovery={vi.fn()}
            onSwitch={onSwitch}
            onTogglePrimaryProviderPin={vi.fn()}
            runtimeStatus="normal"
            tab={{ ...tab, currentThinking: "persistent", currentThinkingConfigured: "persistent" }}
          />,
        )
      })
      const select = container.querySelector<HTMLSelectElement>(".session-model-select")!
      act(() => {
        select.value = "provider/secondary"
        select.dispatchEvent(new Event("change", { bubbles: true }))
      })
      expect(onSwitch).toHaveBeenCalledExactlyOnceWith("terminal-1", "provider/secondary", expected)
    },
  )

  it("keeps a requested sustained startup level guarded after only the model is confirmed", () => {
    const snapshot = config()
    snapshot.models[0].thinking.push("persistent")
    const onSwitch = vi.fn()
    act(() => {
      root.render(
        <SessionControls
          installingDesktopUpdate={false}
          lang="en"
          ompConfig={snapshot}
          onDiscardSwitchRecovery={vi.fn()}
          onSendSwitchRecovery={vi.fn()}
          onSwitch={onSwitch}
          onTogglePrimaryProviderPin={vi.fn()}
          runtimeStatus="normal"
          tab={{
            ...tab,
            currentThinking: null,
            currentThinkingConfigured: null,
            requestedStartupModel: { selector: "provider/primary", thinkingLevel: "persistent" },
          }}
        />,
      )
    })
    expect(container.querySelector<HTMLSelectElement>(".session-model-select")!.disabled).toBe(true)
    const thinking = container.querySelector<HTMLSelectElement>(".session-thinking-select")!
    expect(thinking.disabled).toBe(true)
    expect(thinking.value).toBe("")
    expect(onSwitch).not.toHaveBeenCalled()
  })

  it("does not display stale sustained reasoning as a verified resumed level", () => {
    const snapshot = config()
    snapshot.defaultThinkingLevel = "max"
    snapshot.models[0].thinking = ["low", "medium", "max"]
    const onSwitch = vi.fn()
    act(() => {
      root.render(
        <SessionControls
          installingDesktopUpdate={false}
          lang="en"
          ompConfig={snapshot}
          onDiscardSwitchRecovery={vi.fn()}
          onSendSwitchRecovery={vi.fn()}
          onSwitch={onSwitch}
          onTogglePrimaryProviderPin={vi.fn()}
          runtimeStatus="normal"
          tab={{
            ...tab,
            resumeModelUnconfirmed: true,
            currentThinking: "persistent",
            currentThinkingConfigured: "persistent",
          }}
        />,
      )
    })
    const select = container.querySelector<HTMLSelectElement>(".session-thinking-select")!
    expect(select.disabled).toBe(true)
    expect(select.value).toBe("")
    expect(select.selectedOptions[0].textContent).toBe("Not confirmed")
    expect(onSwitch).not.toHaveBeenCalled()
  })

  it("enables the pin without a runtime capability handshake", () => {
    const onToggle = vi.fn()
    act(() => {
      root.render(
        <SessionControls
          installingDesktopUpdate={false}
          lang="ru"
          ompConfig={config()}
          onDiscardSwitchRecovery={vi.fn()}
          onSendSwitchRecovery={vi.fn()}
          onSwitch={vi.fn()}
          onTogglePrimaryProviderPin={onToggle}
          runtimeStatus="normal"
          tab={tab}
        />,
      )
    })

    const pin = container.querySelector<HTMLButtonElement>(".primary-provider-pin")
    expect(pin?.disabled).toBe(false)
    act(() => pin?.click())
    expect(onToggle).toHaveBeenCalledWith("terminal-1", true)
  })

  it.each([false, true])(
    "keeps a valid focus target during pin restart without reclaiming external focus (%s)",
    (externalFocus) => {
      const outside = document.createElement("button")
      document.body.appendChild(outside)
      const render = (pending: boolean) =>
        root.render(
          <SessionControls
            installingDesktopUpdate={false}
            lang="ru"
            ompConfig={config()}
            onDiscardSwitchRecovery={vi.fn()}
            onSendSwitchRecovery={vi.fn()}
            onSwitch={vi.fn()}
            onTogglePrimaryProviderPin={() => render(true)}
            runtimeStatus="normal"
            tab={{ ...tab, primaryProviderPinPending: pending }}
          />,
        )
      try {
        act(() => render(false))
        const pin = container.querySelector<HTMLButtonElement>(".primary-provider-pin")!
        act(() => {
          pin.focus()
          pin.click()
        })
        expect(pin.disabled).toBe(true)
        const controls = container.querySelector(".session-controls")
        expect(document.activeElement).toBe(controls)
        if (externalFocus)
          act(() => {
            outside.focus()
            outside.blur()
          })
        act(() => render(false))
        expect(pin.disabled).toBe(false)
        expect(document.activeElement).toBe(externalFocus ? document.body : pin)
      } finally {
        outside.remove()
      }
    },
  )

  it("keeps non-chat models out of running-session switches", () => {
    const snapshot = config()
    const imageModel = {
      ...snapshot.models[0],
      id: "image-generator",
      selector: "provider/image-generator",
      kind: "image",
    }
    snapshot.models.push(imageModel)
    const onSwitch = vi.fn()
    act(() => {
      root.render(
        <SessionControls
          installingDesktopUpdate={false}
          lang="ru"
          ompConfig={snapshot}
          onSwitch={onSwitch}
          onDiscardSwitchRecovery={vi.fn()}
          onSendSwitchRecovery={vi.fn()}
          onTogglePrimaryProviderPin={vi.fn()}
          runtimeStatus="normal"
          tab={tab}
        />,
      )
    })
    const select = container.querySelector<HTMLSelectElement>(".session-model-select")!
    expect(Array.from(select.options, (option) => option.value)).toEqual(["provider/primary"])
    act(() => {
      const injected = new Option("Image", imageModel.selector)
      select.add(injected)
      select.value = imageModel.selector
      select.dispatchEvent(new Event("change", { bubbles: true }))
    })
    expect(onSwitch).not.toHaveBeenCalled()
  })

  it("waits for session discovery before enabling restart", () => {
    const onToggle = vi.fn()
    act(() => {
      root.render(
        <SessionControls
          installingDesktopUpdate={false}
          lang="ru"
          ompConfig={config()}
          onSwitch={vi.fn()}
          onDiscardSwitchRecovery={vi.fn()}
          onSendSwitchRecovery={vi.fn()}
          onTogglePrimaryProviderPin={onToggle}
          runtimeStatus="normal"
          tab={{ ...tab, sessionPath: null }}
        />,
      )
    })

    const pin = container.querySelector<HTMLButtonElement>(".primary-provider-pin")
    expect(pin?.disabled).toBe(true)
    act(() => pin?.click())
    expect(onToggle).not.toHaveBeenCalled()
  })

  it("blocks conflicting controls while the session restarts", () => {
    act(() => {
      root.render(
        <SessionControls
          installingDesktopUpdate={false}
          lang="ru"
          ompConfig={config()}
          onSwitch={vi.fn()}
          onDiscardSwitchRecovery={vi.fn()}
          onSendSwitchRecovery={vi.fn()}
          onTogglePrimaryProviderPin={vi.fn()}
          runtimeStatus="fallback"
          tab={{ ...tab, primaryProviderPinPending: true }}
        />,
      )
    })

    expect(
      Array.from(
        container.querySelectorAll<HTMLButtonElement | HTMLSelectElement>("select, button"),
      ).every((control) => control.disabled),
    ).toBe(true)
    expect(container.textContent).toContain("Перезапускаем…")
    expect(container.querySelector(".session-fallback")).toBeNull()
  })

  it("renders metadata-only recovery with explicit send and discard actions", () => {
    const onSend = vi.fn()
    const onDiscard = vi.fn()
    act(() => {
      root.render(
        <SessionControls
          installingDesktopUpdate={false}
          lang="ru"
          ompConfig={config()}
          onDiscardSwitchRecovery={onDiscard}
          onSendSwitchRecovery={onSend}
          onSwitch={vi.fn()}
          onTogglePrimaryProviderPin={vi.fn()}
          runtimeStatus="normal"
          tab={{
            ...tab,
            switchRecovery: {
              terminalId: tab.id,
              state: "pending",
              generation: 3,
              byteCount: 17,
              token: "backend-only-buffer-token",
            },
          }}
        />,
      )
    })

    const recovery = container.querySelector<HTMLElement>(".switch-input-recovery")
    expect(recovery?.textContent).toContain("17 байт")
    expect(recovery?.textContent).not.toContain("backend-only-buffer-token")
    expect(container.querySelector<HTMLSelectElement>(".session-model-select")?.disabled).toBe(true)
    expect(container.querySelector<HTMLSelectElement>(".session-thinking-select")?.disabled).toBe(
      true,
    )
    const buttons = Array.from(recovery?.querySelectorAll<HTMLButtonElement>("button") ?? [])
    expect(buttons.map((button) => button.textContent)).toEqual(["Отправить", "Удалить"])
    act(() => buttons[0]?.click())
    act(() => buttons[1]?.click())
    expect(onSend).toHaveBeenCalledWith("terminal-1")
    expect(onDiscard).toHaveBeenCalledWith("terminal-1")
  })
})
