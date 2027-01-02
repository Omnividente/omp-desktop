/** @vitest-environment jsdom */

import { act, StrictMode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest"
import { SettingsPanel } from "./SettingsPanel"
import { roleLabel, t } from "./i18n"
import type { AppSettings, OmpConfigSnapshot, RuntimeInfo, SettingsSavePayload } from "./types"
import type * as Api from "./api"

const {
  confirmMock,
  openMock,
  loadOmpConfigMock,
  refreshOmpConfigMock,
  saveSettingsBundleMock,
  previewModelContextMock,
  applyModelContextMock,
} = vi.hoisted(() => ({
  confirmMock: vi.fn(),
  openMock: vi.fn(),
  loadOmpConfigMock: vi.fn(),
  refreshOmpConfigMock: vi.fn(),
  saveSettingsBundleMock: vi.fn(),
  previewModelContextMock: vi.fn(),
  applyModelContextMock: vi.fn(),
}))

vi.mock("./api", async (importOriginal) => ({
  ...(await importOriginal<typeof Api>()),
  loadOmpConfig: loadOmpConfigMock,
  refreshOmpConfig: refreshOmpConfigMock,
  saveSettingsBundle: saveSettingsBundleMock,
  previewModelContext: previewModelContextMock,
  applyModelContext: applyModelContextMock,
  bootstrap: vi.fn().mockRejectedValue(new Error("Synthetic snapshot unavailable")),
  desktopUpdateReconcileSettings: vi
    .fn()
    .mockRejectedValue(new Error("Synthetic policy unavailable")),
}))

vi.mock("@tauri-apps/plugin-dialog", () => ({ confirm: confirmMock, open: openMock }))
const openRuntimeHelpMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: openRuntimeHelpMock }))

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const settings: AppSettings = {
  ompExecutable: null,
  sessionRoot: null,
  recentWorkspaces: [],
  lastWorkspace: null,
  workspaceNames: {},
  hiddenWorkspaces: [],
  sessionTitlePins: {},
  primaryProviderPins: [],
  proxyProviders: [],
  railMode: "expanded",
  language: "ru",
  desktopTheme: "dark",
  desktopUpdatePrereleases: false,
  completedAnswersExpandFill: false,
  appFontFamily: "Inter",
  appFontSize: 16,
  terminalFontFamily: "Cascadia Mono",
  terminalFontSize: 14,
  providerEnvKeys: [],
  secretStorageWarning: null,
  settingsWarning: null,
}

const runtime: RuntimeInfo = {
  platform: "windows",
  arch: "x86_64",
  language: "ru",
  ompAvailable: true,
  ompExecutable: "omp.exe",
  ompVersion: "omp/18.0.9",
  sessionRoot: "C:\\Users\\Test\\.omp\\agent\\sessions",
}

const ompConfig: OmpConfigSnapshot = {
  roles: [],
  agents: [],
  agentSettingsSupported: false,
  models: [],
  accounts: [
    {
      id: "cred-1",
      provider: "openai-codex",
      configured: true,
      statusReason: null,
      reporting: true,
      routes: [
        {
          id: "chat",
          label: "Codex Chat",
          status: "ready",
          routingEligible: true,
        },
      ],
      credentialType: "oauth",
      label: "wor***@example.test · 2f07d258",
      status: "limited",
      routingEligible: true,
      routingEvidence: "usage",
      limits: [
        {
          id: "openai-codex:chat:5h",
          label: "ChatGPT",
          status: "warning",
          usedPercent: 82,
          windowLabel: "5h",
          resetsAt: null,
        },
      ],
      fetchedAt: Date.now(),
    },
  ],
  advisorEnabled: false,
  autoResume: false,
  defaultThinkingLevel: null,
  usageObservedAt: Date.now(),
  modelFallbackEnabled: true,
  fallbackChains: {},
  proxyProviders: [],
  disabledProviders: [],
  providerEnvKeys: [],
  credentials: [
    {
      provider: "codex-lb",
      keyName: "OMP_DESKTOP_PROVIDER_636F6465782D6C62_API_KEY",
      source: "command",
      status: "ready",
      available: true,
      modelCount: 1,
      custom: true,
      baseUrl: "https://gateway.example.test/v1",
      api: "openai-completions",
    },
    {
      provider: "openai",
      keyName: "OPENAI_API_KEY",
      source: "environment",
      status: "ready",
      available: true,
      modelCount: 2,
      custom: false,
      baseUrl: null,
      api: null,
    },
  ],
  warnings: [],
}

describe("SettingsPanel Save state", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    loadOmpConfigMock.mockReset()
    refreshOmpConfigMock.mockReset()
    saveSettingsBundleMock.mockReset()
    confirmMock.mockReset()
    confirmMock.mockResolvedValue(true)
    loadOmpConfigMock.mockResolvedValue(ompConfig)
    refreshOmpConfigMock.mockResolvedValue(ompConfig)
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  async function renderRuntime(nextRuntime: RuntimeInfo, nextSettings = settings) {
    await act(async () => {
      root.render(
        <SettingsPanel
          initialOmpConfig={null}
          onClose={vi.fn()}
          onError={vi.fn()}
          onSaved={vi.fn()}
          runtime={nextRuntime}
          settings={nextSettings}
        />,
      )
    })
  }

  it.each(["ru", "en", "zh"] as const)(
    "research judge disclosure remains read-only in %s",
    async (language) => {
      const snapshot: OmpConfigSnapshot = {
        ...ompConfig,
        roles: [
          {
            role: "judge",
            selector: "",
            model: null,
            available: false,
            status: "unset",
            detail: null,
          },
        ],
        accounts: [],
        credentials: [],
      }
      loadOmpConfigMock.mockResolvedValue(snapshot)
      const original = JSON.stringify(snapshot)
      await renderRuntime({ ...runtime, language }, { ...settings, language })
      act(() => container.querySelector<HTMLButtonElement>("#settings-tab-models")!.click())
      const row = container.querySelector<HTMLElement>('[data-role="judge"]')!
      expect(row).not.toBeNull()
      expect(row.querySelector(".role-head strong")?.textContent).toBe(roleLabel(language, "judge"))
      expect(row.querySelector(".role-description")?.textContent).toBe(t(language, "roleDescJudge"))
      const clauses = {
        ru: [
          "по своей цепочке по умолчанию",
          "могут оплачиваться",
          "не означает, что роль выключена",
        ],
        en: ["from its default chain", "may incur charges", "not necessarily disabled"],
        zh: ["从默认链中选择模型", "可能由所选提供商收费", "未分配并不表示该角色已禁用"],
      }[language]
      for (const clause of clauses)
        expect(row.querySelector(".role-description")?.textContent).toContain(clause)
      const picker = row.querySelector<HTMLButtonElement>(".model-picker-trigger")!
      expect(picker.disabled).toBe(false)
      act(() => picker.click())
      const manual = row.querySelector<HTMLInputElement>(".model-picker-manual input")!
      expect(manual).not.toBeNull()
      expect(manual.value).toBe("")
      expect(manual.disabled).toBe(false)
      expect(row.querySelector(".role-description")?.textContent).toBe(t(language, "roleDescJudge"))
      expect(
        container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.disabled,
      ).toBe(true)
      expect(saveSettingsBundleMock).not.toHaveBeenCalled()
      expect(JSON.stringify(snapshot)).toBe(original)
    },
  )

  it.each([8, 17, 32])(
    "displays the saved terminal font size %i without substituting another option",
    async (size) => {
      await renderRuntime(runtime, { ...settings, terminalFontSize: size })
      act(() => container.querySelector<HTMLButtonElement>("#settings-tab-behavior")!.click())
      const select = container.querySelector<HTMLSelectElement>("#terminal-font-size")!
      expect(select.value).toBe(String(size))
      expect(select.selectedOptions[0].textContent).toBe(`${size}px`)
      expect(
        container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.disabled,
      ).toBe(true)
    },
  )

  it("offers and saves the complete supported terminal font size range", async () => {
    saveSettingsBundleMock.mockResolvedValue({
      settings: { ...settings, terminalFontSize: 32 },
      ompConfig,
    })
    await renderRuntime(runtime)
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-behavior")!.click())
    const select = container.querySelector<HTMLSelectElement>("#terminal-font-size")!
    expect(Array.from(select.options, (option) => Number(option.value))).toEqual(
      Array.from({ length: 25 }, (_, index) => index + 8),
    )
    act(() => {
      select.value = "32"
      select.dispatchEvent(new Event("change", { bubbles: true }))
    })
    const save = container.querySelector<HTMLButtonElement>(".settings-actions .primary")!
    expect(save.disabled).toBe(false)
    await act(async () => save.click())
    expect(saveSettingsBundleMock).toHaveBeenCalledTimes(1)
    expect(saveSettingsBundleMock.mock.calls[0][0].update.terminalFontSize).toBe(32)
  })

  it("navigates category tabs with arrows and Home/End, wrapping and retaining one tab stop", async () => {
    await renderRuntime(runtime)
    const tabs = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.settings-nav [role="tab"]'),
    )
    const press = (key: string, expected: number) => {
      const event = new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
      })
      act(() => {
        document.activeElement!.dispatchEvent(event)
      })
      expect(event.defaultPrevented).toBe(true)
      expect(document.activeElement).toBe(tabs[expected])
      expect(tabs.map((tab) => tab.tabIndex)).toEqual(
        tabs.map((_, index) => (index === expected ? 0 : -1)),
      )
      expect(tabs[expected].getAttribute("aria-selected")).toBe("true")
      expect(container.querySelector('[role="tabpanel"]')?.getAttribute("aria-labelledby")).toBe(
        tabs[expected].id,
      )
    }
    expect(tabs.filter((tab) => tab.tabIndex === 0)).toEqual([tabs[0]])
    tabs[0].focus()
    press("ArrowUp", tabs.length - 1)
    press("ArrowDown", 0)
    press("ArrowRight", 1)
    press("ArrowLeft", 0)
    press("End", tabs.length - 1)
    press("Home", 0)
    const models = tabs.findIndex((tab) => tab.id === "settings-tab-models")
    act(() => tabs[models].click())
    tabs[models].focus()
    press("ArrowDown", models + 1)
    expect(saveSettingsBundleMock).not.toHaveBeenCalled()
  })

  it("leaves modified, composing, handled and non-navigation keys alone in category tabs", async () => {
    await renderRuntime(runtime)
    const tab = container.querySelector<HTMLButtonElement>("#settings-tab-general")!
    tab.focus()
    const variants: KeyboardEventInit[] = [
      { key: "ArrowDown", altKey: true },
      { key: "ArrowDown", ctrlKey: true },
      { key: "ArrowDown", metaKey: true },
      { key: "ArrowDown", shiftKey: true },
      { key: "ArrowDown", isComposing: true },
      { key: "ArrowDown", keyCode: 229 },
      { key: "ArrowLeft", ctrlKey: true },
      { key: "ArrowRight", shiftKey: true },
      { key: "Tab" },
      { key: "a" },
    ]
    for (const variant of variants) {
      const event = new KeyboardEvent("keydown", {
        ...variant,
        bubbles: true,
        cancelable: true,
      })
      act(() => tab.dispatchEvent(event))
      expect(event.defaultPrevented).toBe(false)
      expect(document.activeElement).toBe(tab)
      expect(tab.getAttribute("aria-selected")).toBe("true")
    }
    const handled = new KeyboardEvent("keydown", {
      key: "ArrowDown",
      bubbles: true,
      cancelable: true,
    })
    handled.preventDefault()
    act(() => tab.dispatchEvent(handled))
    expect(document.activeElement).toBe(tab)
  })

  function searchSetting(value: string) {
    const field = container.querySelector<HTMLInputElement>('.settings-jump [role="searchbox"]')!
    field.focus()
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value)
      field.dispatchEvent(new Event("input", { bubbles: true }))
    })
    return field
  }

  it("jumps between exact controls and preserves the unsaved draft without saving", async () => {
    await renderRuntime(runtime, { ...settings, language: "en" })
    editExecutableDraft()
    const field = searchSetting("terminal SIZE")
    const press = (key: string) =>
      act(() =>
        field.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })),
      )
    expect(container.querySelector(".settings-jump-results")?.textContent).toContain(
      "Terminal font size",
    )
    press("Enter")
    expect(container.querySelector('[role="tabpanel"]')?.id).toBe("settings-panel-behavior")
    expect(document.activeElement?.id).toBe("terminal-font-size")
    expect(field.value).toBe("")
    searchSetting("TERMINAL font family")
    press("Enter")
    expect(document.activeElement?.id).toBe("terminal-font-family")
    searchSetting("prerelease")
    act(() => container.querySelector<HTMLButtonElement>(".settings-jump-results button")!.click())
    expect(document.activeElement?.id).toBe("desktop-update-prereleases")
    expect(container.querySelector<HTMLInputElement>("#omp-executable")!.value).toBe(
      "synthetic-unsubmitted-runtime.exe",
    )
    expect(saveSettingsBundleMock).not.toHaveBeenCalled()
  })

  it.each([
    ["primary roles", "settings-panel-models", "settings-model-roles-label"],
    ["accounts and limits", "settings-panel-providers", "settings-accounts-label"],
  ])("lets Tab continue within the dialog after jumping to %s", async (query, panel, anchor) => {
    await renderRuntime(runtime, { ...settings, language: "en" })
    const field = searchSetting(query)
    expect(container.querySelectorAll(".settings-jump-results button")).toHaveLength(1)
    act(() => field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })))
    expect(container.querySelector('[role="tabpanel"]')?.id).toBe(panel)
    const heading = container.querySelector<HTMLElement>(`#${anchor}`)!
    expect(document.activeElement).toBe(heading)
    const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true })
    act(() => heading.dispatchEvent(tab))
    expect(tab.defaultPrevented).toBe(false)
    expect(document.activeElement).toBe(heading)
  })

  it.each(["ru", "en", "zh"] as const)(
    "hands off keyboard navigation to the labelled Extensions panel after a jump (%s)",
    async (language) => {
      await renderRuntime(runtime, { ...settings, language })
      const field = searchSetting("MCP")
      expect(container.querySelectorAll(".settings-jump-results button")).toHaveLength(1)
      await act(async () => {
        field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
      })
      const panel = container.querySelector<HTMLElement>("#settings-panel-extensions")!
      const tab = container.querySelector<HTMLElement>("#settings-tab-extensions")!
      expect(document.activeElement).toBe(panel)
      expect(panel.getAttribute("role")).toBe("tabpanel")
      expect(panel.getAttribute("aria-labelledby")).toBe(tab.id)
      expect(tab.textContent).toBe(t(language, "settingsExtensionsTab"))
      expect(field.value).toBe("")
      for (const shiftKey of [false, true]) {
        const key = new KeyboardEvent("keydown", {
          key: "Tab",
          bubbles: true,
          cancelable: true,
          shiftKey,
        })
        act(() => panel.dispatchEvent(key))
        expect(key.defaultPrevented).toBe(false)
      }
      expect(saveSettingsBundleMock).not.toHaveBeenCalled()
    },
  )

  it("keeps the Extensions jump in keyboard order after a successful inventory read", async () => {
    const request = vi.spyOn(await import("./extensions"), "extensionRequest").mockResolvedValue({
      items: [],
      history: [],
      checkedAt: 1,
    })
    try {
      await renderRuntime(runtime, { ...settings, language: "en" })
      const field = searchSetting("MCP")
      await act(async () => {
        field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
      })
      const panel = container.querySelector<HTMLElement>("#settings-panel-extensions")!
      const installed = panel.querySelector<HTMLButtonElement>(".ext-nav button")!
      expect(document.activeElement).toBe(panel)
      expect(installed.textContent).toBe("Installed")
      expect(installed.matches(":disabled")).toBe(false)
      expect(panel.querySelector('.ext-feedback [role="alert"]')).toBeNull()
      const tab = new KeyboardEvent("keydown", { key: "Tab", cancelable: true, bubbles: true })
      act(() => panel.dispatchEvent(tab))
      expect(tab.defaultPrevented).toBe(false)
      expect(request.mock.calls).toEqual([[{ op: "list", project: null }]])
      expect(saveSettingsBundleMock).not.toHaveBeenCalled()
    } finally {
      request.mockRestore()
    }
  })

  const searchableOperations: NonNullable<OmpConfigSnapshot["operationalSettings"]> = [
    {
      key: "input.confirmInterrupt",
      type: "boolean",
      category: "terminal",
      value: true,
      choices: [],
      description: "Require confirmation before interruption",
    },
    {
      key: "retry.maxRetries",
      type: "number",
      category: "retry",
      value: 172933,
      choices: [],
      description: "Retry count",
    },
  ]

  function setSearchControl(element: HTMLInputElement | HTMLSelectElement, value: string) {
    act(() => {
      const prototype =
        element instanceof HTMLSelectElement
          ? HTMLSelectElement.prototype
          : HTMLInputElement.prototype
      Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value)
      element.dispatchEvent(
        new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }),
      )
    })
  }

  function jumpKey(element: HTMLElement, type: "keydown" | "keyup", info: KeyboardEventInit = {}) {
    const event = new KeyboardEvent(type, {
      key: "Enter",
      code: "Enter",
      bubbles: true,
      cancelable: true,
      ...info,
    })
    act(() => element.dispatchEvent(event))
    return event
  }

  it.each(["ru", "en", "zh"] as const)(
    "finds a loaded OMP operation by exact key from global search (%s)",
    async (language) => {
      loadOmpConfigMock.mockResolvedValue({
        ...ompConfig,
        operationalSettings: searchableOperations,
      })
      await renderRuntime({ ...runtime, language }, { ...settings, language })
      editExecutableDraft()
      const search = searchSetting("INPUT.CONFIRMINTERRUPT")
      const results = [
        ...container.querySelectorAll<HTMLButtonElement>(".settings-jump-results button"),
      ]
      expect(results).toHaveLength(1)
      expect(results[0].textContent).toContain("input.confirmInterrupt")
      expect(results[0].textContent).toContain(t(language, "operationConfirmInterrupt"))
      expect(jumpKey(search, "keydown").defaultPrevented).toBe(true)
      for (let count = 0; count < 10; count++) {
        expect(jumpKey(search, "keydown", { repeat: true }).defaultPrevented).toBe(true)
        expect(document.activeElement).toBe(search)
      }
      expect(container.querySelector('[role="tabpanel"]')?.id).toBe("settings-panel-general")
      expect(jumpKey(search, "keyup").defaultPrevented).toBe(true)
      expect(container.querySelector('[role="tabpanel"]')?.id).toBe("settings-panel-operations")
      expect(document.activeElement?.id).toBe("operation-input.confirmInterrupt")
      expect((document.activeElement as HTMLSelectElement).value).toBe("true")
      expect(search.value).toBe("")
      // Localized labels are searchable, and keyboard focus on a result uses the same release gate.
      searchSetting(t(language, "operationConfirmInterrupt"))
      const result = container.querySelector<HTMLButtonElement>(".settings-jump-results button")!
      expect(result.textContent).toContain("input.confirmInterrupt")
      result.focus()
      jumpKey(result, "keydown")
      expect(document.activeElement).toBe(result)
      jumpKey(result, "keyup")
      expect(document.activeElement?.id).toBe("operation-input.confirmInterrupt")
      act(() => container.querySelector<HTMLButtonElement>("#settings-tab-general")!.click())
      expect(container.querySelector<HTMLInputElement>("#omp-executable")!.value).toBe(
        "synthetic-unsubmitted-runtime.exe",
      )
      expect(loadOmpConfigMock).toHaveBeenCalledTimes(1)
      expect(refreshOmpConfigMock).not.toHaveBeenCalled()
      expect(saveSettingsBundleMock).not.toHaveBeenCalled()
    },
  )

  it("ranks an exact runtime key first, bounds result rendering and does not index saved or draft values", async () => {
    const similar = Array.from({ length: 25 }, (_, index) => ({
      key: `retry.syntheticOption${index}`,
      type: "boolean" as const,
      category: "retry" as const,
      value: true,
      choices: [],
      description: "Related to retry.maxRetries",
    }))
    loadOmpConfigMock.mockResolvedValue({
      ...ompConfig,
      operationalSettings: [...similar, ...searchableOperations],
    })
    await renderRuntime(runtime, { ...settings, language: "en" })
    const search = searchSetting("retry.maxRetries")
    const results = [
      ...container.querySelectorAll<HTMLButtonElement>(".settings-jump-results button"),
    ]
    expect(results).toHaveLength(20)
    expect(results[0].textContent).toContain("retry.maxRetries")
    expect(container.querySelector(".settings-jump-empty")?.textContent).toBe(
      "Showing 20 of 26. Refine the query.",
    )
    jumpKey(search, "keydown")
    expect(document.activeElement).toBe(search)
    jumpKey(search, "keyup")
    const field = document.getElementById("operation-retry.maxRetries") as HTMLInputElement
    expect(document.activeElement).toBe(field)
    expect(field.value).toBe("172933")
    setSearchControl(field, "987654")
    for (const value of ["172933", "987654", "wor***@example.test", "OPENAI_API_KEY"]) {
      searchSetting(value)
      expect(container.querySelectorAll(".settings-jump-results button")).toHaveLength(0)
    }
    searchSetting("Require confirmation before interruption")
    act(() => container.querySelector<HTMLButtonElement>(".settings-jump-results button")!.click())
    expect(document.activeElement?.id).toBe("operation-input.confirmInterrupt")
    expect(field.value).toBe("987654")
    expect(saveSettingsBundleMock).not.toHaveBeenCalled()
  })

  it("adjusts only filters hiding a chosen runtime setting and keeps existing operation drafts", async () => {
    loadOmpConfigMock.mockResolvedValue({ ...ompConfig, operationalSettings: searchableOperations })
    await renderRuntime(runtime, { ...settings, language: "en" })
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-operations")!.click())
    setSearchControl(
      document.getElementById("operation-retry.maxRetries") as HTMLInputElement,
      "987654",
    )
    const filters = () => container.querySelector(".settings-operation-filters")!
    const category = () => filters().querySelector<HTMLSelectElement>("select")!
    const modified = () => filters().querySelector<HTMLInputElement>("input[type=checkbox]")!
    const operationSearch = () => filters().querySelector<HTMLInputElement>("input[type=search]")!
    setSearchControl(category(), "retry")
    setSearchControl(operationSearch(), "Retry count")
    act(() => modified().click())
    expect(modified().checked).toBe(true)
    searchSetting("retry.maxRetries")
    act(() => container.querySelector<HTMLButtonElement>(".settings-jump-results button")!.click())
    expect(document.activeElement?.id).toBe("operation-retry.maxRetries")
    expect(category().value).toBe("retry")
    expect(operationSearch().value).toBe("Retry count")
    expect(modified().checked).toBe(true)
    expect(document.getElementById("operation-input.confirmInterrupt")).toBeNull()
    searchSetting("input.confirmInterrupt")
    act(() => container.querySelector<HTMLButtonElement>(".settings-jump-results button")!.click())
    expect(document.activeElement?.id).toBe("operation-input.confirmInterrupt")
    expect(category().value).toBe("terminal")
    expect(operationSearch().value).toBe("input.confirmInterrupt")
    expect(modified().checked).toBe(false)
    setSearchControl(category(), "all")
    setSearchControl(operationSearch(), "")
    expect((document.getElementById("operation-retry.maxRetries") as HTMLInputElement).value).toBe(
      "987654",
    )
    expect(saveSettingsBundleMock).not.toHaveBeenCalled()
  })

  it("does not offer unloaded operations and cancels an Enter intent when the query changes", async () => {
    let complete!: (snapshot: OmpConfigSnapshot) => void
    loadOmpConfigMock.mockReturnValue(
      new Promise<OmpConfigSnapshot>((resolve) => {
        complete = resolve
      }),
    )
    await renderRuntime(runtime, { ...settings, language: "en" })
    const search = searchSetting("input.confirmInterrupt")
    expect(container.querySelectorAll(".settings-jump-results button")).toHaveLength(0)
    await act(async () => complete({ ...ompConfig, operationalSettings: searchableOperations }))
    expect(container.querySelectorAll(".settings-jump-results button")).toHaveLength(1)
    jumpKey(search, "keydown", { isComposing: true })
    jumpKey(search, "keyup")
    expect(document.activeElement).toBe(search)
    jumpKey(search, "keydown")
    searchSetting("retry.maxRetries")
    jumpKey(search, "keyup")
    expect(document.activeElement).toBe(search)
    expect(container.querySelector('[role="tabpanel"]')?.id).toBe("settings-panel-general")
    expect(saveSettingsBundleMock).not.toHaveBeenCalled()
  })

  it.each(["empty", "error"] as const)(
    "retains common search without inventing operational settings on %s catalog",
    async (state) => {
      if (state === "empty")
        loadOmpConfigMock.mockResolvedValue({ ...ompConfig, operationalSettings: [] })
      else loadOmpConfigMock.mockRejectedValue(new Error("Synthetic catalog unavailable"))
      await renderRuntime(runtime, { ...settings, language: "en" })
      searchSetting("input.confirmInterrupt")
      expect(container.querySelectorAll(".settings-jump-results button")).toHaveLength(0)
      const search = searchSetting("terminal size")
      jumpKey(search, "keydown")
      expect(document.activeElement?.id).toBe("terminal-font-size")
      expect(saveSettingsBundleMock).not.toHaveBeenCalled()
      expect(refreshOmpConfigMock).not.toHaveBeenCalled()
    },
  )

  it("keeps local search on Escape, handles IME, and does not search draft values", async () => {
    await renderRuntime(runtime, { ...settings, language: "en" })
    editExecutableDraft()
    const field = searchSetting("synthetic-unsubmitted-runtime.exe")
    expect(container.querySelector(".settings-jump-empty")?.textContent).toContain("No matches")
    const escaping = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    })
    act(() => field.dispatchEvent(escaping))
    expect(escaping.defaultPrevented).toBe(true)
    expect(field.value).toBe("")
    expect(document.activeElement).toBe(field)
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(1)
    searchSetting("reasoning")
    act(() =>
      field.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }),
      ),
    )
    expect(document.activeElement).toBe(field)
    expect(container.querySelector('[role="tabpanel"]')?.id).toBe("settings-panel-general")
    expect(saveSettingsBundleMock).not.toHaveBeenCalled()
  })

  it("preserves an unsaved draft across keyboard category changes without handling editor arrows", async () => {
    await renderRuntime(runtime, { ...settings, language: "en" })
    const input = editExecutableDraft()
    input.focus()
    const arrow = new KeyboardEvent("keydown", {
      key: "ArrowDown",
      bubbles: true,
      cancelable: true,
    })
    act(() => input.dispatchEvent(arrow))
    expect(arrow.defaultPrevented).toBe(false)
    expect(document.activeElement).toBe(input)
    const general = container.querySelector<HTMLButtonElement>("#settings-tab-general")!
    general.focus()
    act(() => general.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true })))
    expect(document.activeElement?.id).toBe("settings-tab-providers")
    expect(container.querySelector('[role="tabpanel"]')?.id).toBe("settings-panel-providers")
    act(() =>
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Home", bubbles: true }),
      ),
    )
    expect(container.querySelector<HTMLInputElement>("#omp-executable")!.value).toBe(
      "synthetic-unsubmitted-runtime.exe",
    )
    expect(saveSettingsBundleMock).not.toHaveBeenCalled()
  })

  it("reveals keyboard targets only in the category strip on either scroll axis", async () => {
    await renderRuntime(runtime)
    const nav = container.querySelector<HTMLElement>(".settings-nav")!
    const tabs = Array.from(nav.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
    const dialog = container.querySelector<HTMLElement>('[role="dialog"]')!
    dialog.scrollTop = 71
    dialog.scrollLeft = 23
    nav.scrollLeft = 40
    nav.scrollTop = 50
    vi.spyOn(nav, "getBoundingClientRect").mockReturnValue({ left: 100, top: 200 } as DOMRect)
    Object.defineProperties(nav, {
      clientWidth: { value: 200 },
      clientHeight: { value: 100 },
      clientLeft: { value: 2 },
      clientTop: { value: 3 },
    })
    const last = tabs[tabs.length - 1]
    vi.spyOn(last, "getBoundingClientRect").mockReturnValue({
      left: 350,
      right: 430,
      top: 340,
      bottom: 376,
    } as DOMRect)
    tabs[0].focus()
    act(() => tabs[0].dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true })))
    expect(nav.scrollLeft).toBe(168)
    expect(nav.scrollTop).toBe(123)
    vi.spyOn(tabs[0], "getBoundingClientRect").mockReturnValue({
      left: 60,
      right: 140,
      top: 150,
      bottom: 186,
    } as DOMRect)
    act(() => last.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true })))
    expect(nav.scrollLeft).toBe(126)
    expect(nav.scrollTop).toBe(70)
    expect(dialog.scrollTop).toBe(71)
    expect(dialog.scrollLeft).toBe(23)
    // Ordinary rerenders do not undo the user's later manual scroll.
    nav.scrollLeft = 17
    nav.scrollTop = 19
    await renderRuntime({ ...runtime })
    expect(nav.scrollLeft).toBe(17)
    expect(nav.scrollTop).toBe(19)
  })

  const failedRuntime: RuntimeInfo = {
    ...runtime,
    ompAvailable: false,
    ompVersion: null,
    ompProbeFailures: [{ source: "configured", reason: "timeout" }],
  }

  function editExecutableDraft() {
    const input = container.querySelector<HTMLInputElement>("#omp-executable")!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "synthetic-unsubmitted-runtime.exe",
      )
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    return input
  }

  it("offers missing-runtime recovery without opening or saving anything automatically", async () => {
    openRuntimeHelpMock.mockClear()
    await renderRuntime(failedRuntime, { ...settings, language: "en" })
    const card = container.querySelector(".runtime-card")!
    const action = (name: string) =>
      [...card.querySelectorAll("button")].find((button) => button.textContent === name)!
    const install = action("How to install OMP")
    const choosePath = action("Set OMP executable path")
    expect(install).toBeTruthy()
    expect(choosePath).toBeTruthy()
    expect(openRuntimeHelpMock).not.toHaveBeenCalled()

    const executable = editExecutableDraft()
    await act(async () => choosePath.click())
    expect(document.activeElement).toBe(executable)
    expect(executable.value).toBe("synthetic-unsubmitted-runtime.exe")
    expect(saveSettingsBundleMock).not.toHaveBeenCalled()
    expect(openRuntimeHelpMock).not.toHaveBeenCalled()

    await act(async () => install.click())
    expect(openRuntimeHelpMock).toHaveBeenCalledExactlyOnceWith(
      "https://github.com/can1357/oh-my-pi#install",
    )
    await renderRuntime({ ...runtime, ompProbeFailures: failedRuntime.ompProbeFailures })
    expect(container.querySelector(".runtime-setup-actions")).toBeNull()
  })

  it("updates probe guidance with the settings language without losing the executable draft", async () => {
    await renderRuntime(failedRuntime)
    expect(container.querySelector(".runtime-card")?.textContent).toContain(
      "Проверка версии превысила лимит времени.",
    )
    const executable = editExecutableDraft()
    act(() => {
      const language = container.querySelector<HTMLSelectElement>("#language-select")!
      language.value = "en"
      language.dispatchEvent(new Event("change", { bubbles: true }))
    })

    expect(container.querySelector(".runtime-card")?.textContent).toContain(
      "The version probe timed out.",
    )
    expect(container.querySelector(".runtime-card")?.textContent).not.toContain(
      "Проверка версии превысила лимит времени.",
    )
    expect(executable.value).toBe("synthetic-unsubmitted-runtime.exe")
    expect(executable.disabled).toBe(false)
  })

  it("bounds diagnostic output and never displays unknown wire values or raw probe details", async () => {
    const diagnostics = JSON.parse(
      JSON.stringify([
        {
          source: "synthetic-private-path",
          reason: "synthetic-private-reason",
          stderr: "synthetic-private-stderr",
        },
        null,
        ...Array.from({ length: 30 }, () => ({ source: "searchPath", reason: "launchFailed" })),
      ]),
    )
    await renderRuntime(
      { ...failedRuntime, ompProbeFailures: diagnostics },
      { ...settings, language: "en" },
    )

    const card = container.querySelector(".runtime-card")!
    expect(card.querySelectorAll("li")).toHaveLength(5)
    expect(card.textContent).toContain("The unavailability reason was not reported.")
    expect(card.textContent).toContain("The probe command could not be started.")
    expect(card.textContent).not.toContain("synthetic-private-")
    expect(container.querySelector<HTMLInputElement>("#omp-executable")!.disabled).toBe(false)
  })

  it("clears failed probe guidance after runtime recovery without resetting an unsaved path", async () => {
    await renderRuntime({ ...failedRuntime, ompProbeFailures: undefined })
    expect(container.querySelector(".runtime-card strong")?.textContent).toBe("OMP недоступен")
    await renderRuntime(failedRuntime)
    expect(container.querySelectorAll(".runtime-card li")).toHaveLength(1)
    const executable = editExecutableDraft()
    await renderRuntime({ ...runtime, ompProbeFailures: failedRuntime.ompProbeFailures })

    expect(container.querySelector(".runtime-card strong")?.textContent).toBe("OMP подключён")
    expect(container.querySelectorAll(".runtime-card li")).toHaveLength(0)
    expect(executable.value).toBe("synthetic-unsubmitted-runtime.exe")
  })

  it("enables Save only after a settings change", async () => {
    await act(async () => {
      root.render(
        <SettingsPanel
          initialOmpConfig={null}
          onClose={vi.fn()}
          onError={vi.fn()}
          onSaved={vi.fn()}
          runtime={runtime}
          settings={settings}
        />,
      )
      await Promise.resolve()
      await Promise.resolve()
    })

    const save = container.querySelector<HTMLButtonElement>(".settings-actions .primary")
    expect(save?.disabled).toBe(true)

    const providersTab = [
      ...container.querySelectorAll<HTMLButtonElement>(".settings-nav button"),
    ].find((button) => button.textContent?.includes("Провайдеры"))
    act(() => providersTab?.click())
    const proxyMode = container.querySelector<HTMLInputElement>(".provider-proxy-toggle input")
    act(() => proxyMode?.click())

    expect(save?.disabled).toBe(false)
  })

  function openProviders() {
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-providers")!.click())
  }

  it.each(["ru", "en", "zh"] as const)(
    "shows purchased credit reports without inventing payment or freshness (%s)",
    async (language) => {
      const now = Date.now()
      const account = { ...ompConfig.accounts[0], provider: "openai-codex" }
      const credits = { unit: "credits", balance: "62170.7214510000", funding: "credits" } as const
      const snapshot: OmpConfigSnapshot = {
        ...ompConfig,
        usageObservedAt: now,
        accounts: [
          { ...account, id: "exact", credits, fetchedAt: now - 60_000 },
          {
            ...account,
            id: "zero",
            credits: { ...credits, balance: "0", hasCredits: false, funding: "included" },
            fetchedAt: now - 3_600_000,
          },
          {
            ...account,
            id: "unknown",
            credits: { ...credits, balance: null, funding: "unknown" },
            reporting: false,
            limits: [],
            fetchedAt: null,
          },
          {
            ...account,
            id: "unlimited",
            credits: {
              ...credits,
              balance: "0.00123000",
              unlimited: true,
              overageLimitReached: true,
              spendCapReached: true,
              funding: "blocked",
            },
            fetchedAt: now + 60_000,
          },
          {
            ...account,
            id: "unlimited-no-balance",
            credits: { ...credits, balance: null, unlimited: true, funding: "unknown" },
            fetchedAt: now,
          },
          {
            ...account,
            id: "long-decimal",
            credits: { ...credits, balance: "9".repeat(128), funding: "included" },
            fetchedAt: now,
          },
          {
            ...account,
            id: "holds",
            credits: {
              ...credits,
              balance: null,
              funding: "blocked",
              hasCredits: true,
              spendCapReached: true,
            },
            fetchedAt: now,
          },
          {
            ...account,
            id: "none",
            credits: {
              ...credits,
              balance: null,
              funding: "credits",
              hasCredits: false,
              spendCapReached: false,
            },
            fetchedAt: now,
          },
          {
            ...account,
            id: "one",
            credits: { ...credits, balance: "1", funding: "included" },
            fetchedAt: now,
          },
          { ...account, id: "old-runtime", credits: undefined },
          { ...account, id: "other", provider: "sub2api", credits },
          { ...account, id: "api-key", credentialType: "api_key", credits },
          {
            ...account,
            id: "invalid-unit",
            credits: { ...credits, unit: "usd" } as unknown as typeof credits,
          },
          {
            ...account,
            id: "invalid-funding",
            credits: { ...credits, funding: "unsupported" } as unknown as typeof credits,
          },
        ],
      }
      loadOmpConfigMock.mockResolvedValue(snapshot)
      await renderRuntime(runtime, { ...settings, language })
      openProviders()
      const card = (id: string) =>
        container.querySelector<HTMLDetailsElement>(`[data-testid="provider-account-${id}"]`)!
      const details = (id: string) => {
        const node = card(id)
        expect(node.open).toBe(false)
        act(() => node.querySelector("summary")!.click())
        expect(node.open).toBe(true)
        const region = node.querySelector<HTMLElement>(".provider-account-credits")!
        expect(region).not.toBeNull()
        expect(region.getAttribute("aria-label")).toBe(t(language, "accountCreditsTitle"))
        expect(region.querySelector("dl")).not.toBeNull()
        expect(region.querySelector("button, a, input")).toBeNull()
        return region
      }
      const exact = details("exact")
      expect(exact.querySelector("dd")?.textContent).toBe("62170.7214510000")
      expect(exact.textContent).toContain(t(language, "accountCreditsFundingCredits"))
      expect(exact.textContent).not.toContain(t(language, "accountCreditsAgeOld"))
      expect(exact.textContent).not.toContain(t(language, "accountCreditsAgeUnknown"))
      const zero = details("zero")
      expect(zero.querySelector("dd")?.textContent).toBe("0")
      expect(zero.textContent).toContain(t(language, "accountCreditsFundingIncluded"))
      expect(zero.textContent).toContain(t(language, "accountCreditsAgeOld"))
      const unknown = details("unknown")
      expect(unknown.textContent).toContain(t(language, "accountCreditsBalanceUnknown"))
      expect(unknown.textContent).toContain(t(language, "accountCreditsFundingUnknown"))
      expect(unknown.textContent).toContain(t(language, "accountCreditsAgeUnknown"))
      const unlimited = details("unlimited")
      expect(unlimited.querySelector("dd")?.textContent).toBe("0.00123000")
      expect(unlimited.textContent).toContain(t(language, "accountCreditsUnlimited"))
      expect(unlimited.textContent).toContain(t(language, "accountCreditsFundingBlocked"))
      expect(unlimited.textContent).toContain(t(language, "accountCreditsOverageCap"))
      expect(unlimited.textContent).toContain(t(language, "accountCreditsSpendCap"))
      expect(unlimited.textContent).toContain(t(language, "accountCreditsAgeUnknown"))
      const unlimitedWithoutBalance = details("unlimited-no-balance")
      expect(unlimitedWithoutBalance.querySelector("dd")?.textContent).toBe(
        t(language, "accountCreditsBalanceUnknown"),
      )
      expect(unlimitedWithoutBalance.textContent).toContain(t(language, "accountCreditsUnlimited"))
      expect(exact.querySelector("dt")?.textContent).toBe(t(language, "accountCreditsBalance"))
      expect(details("long-decimal").querySelector("dd")?.textContent).toBe("9".repeat(128))
      expect(details("one").querySelector("dd")?.textContent).toBe("1")
      const possession = {
        ru: ["Наличие кредитов по отчёту", "Есть", "Нет"],
        en: ["Credit possession in report", "Present", "Absent"],
        zh: ["报告中的额度持有情况", "有", "无"],
      }[language]
      const holds = details("holds")
      expect(holds.querySelector("dd")?.textContent).toBe(
        t(language, "accountCreditsBalanceUnknown"),
      )
      expect(holds.textContent).toContain(t(language, "accountCreditsFundingBlocked"))
      expect(holds.textContent).toContain(t(language, "accountCreditsSpendCap"))
      expect(
        Array.from(holds.querySelectorAll("dt")).find((dt) => dt.textContent === possession[0])
          ?.nextElementSibling?.textContent,
      ).toBe(possession[1])
      const none = details("none")
      expect(none.querySelector("dd")?.textContent).toBe(
        t(language, "accountCreditsBalanceUnknown"),
      )
      expect(none.textContent).toContain(t(language, "accountCreditsFundingCredits"))
      expect(
        Array.from(none.querySelectorAll("dt")).find((dt) => dt.textContent === possession[0])
          ?.nextElementSibling?.textContent,
      ).toBe(possession[2])
      for (const id of ["old-runtime", "other", "api-key", "invalid-unit", "invalid-funding"]) {
        expect(card(id).querySelector(".provider-account-credits")).toBeNull()
      }
      expect(loadOmpConfigMock).toHaveBeenCalledTimes(1)
      expect(refreshOmpConfigMock).not.toHaveBeenCalled()
      expect(saveSettingsBundleMock).not.toHaveBeenCalled()
      expect(snapshot.accounts[0].credits?.balance).toBe("62170.7214510000")
    },
  )

  it.each(["ru", "en", "zh"] as const)(
    "labels Stencil and ZAI availability as chat-only while keeping feature limits (%s)",
    async (language) => {
      const account = ompConfig.accounts[0]
      const snapshot: OmpConfigSnapshot = {
        ...ompConfig,
        credentials: ["zai", "stencil", "openai-codex"].map((provider) => ({
          ...ompConfig.credentials[1],
          provider,
          status: "limited",
          available: true,
        })),
        accounts: [
          {
            ...account,
            id: "stencil-split",
            provider: "stencil",
            routes: [
              { id: "stencil:chat", label: "omp pass", status: "ready", routingEligible: true },
            ],
            limits: [
              {
                ...account.limits[0],
                id: "stencil:5h",
                label: "omp pass",
                usedPercent: 10,
                status: "ok",
              },
              {
                ...account.limits[0],
                id: "stencil:7d",
                label: "omp pass",
                usedPercent: 20,
                status: "ok",
              },
              {
                ...account.limits[0],
                id: "stencil:30d",
                label: "omp pass media",
                windowLabel: "30 Day",
                usedPercent: 100,
                status: "exhausted",
              },
            ],
          },
          {
            ...account,
            id: "zai-split",
            provider: "zai",
            routes: [{ id: "zai:chat", label: "ZAI", status: "ready", routingEligible: true }],
            limits: [
              {
                ...account.limits[0],
                id: "zai:features:zread:1mo",
                label: "ZAI Zread Quota",
                usedPercent: 100,
                status: "exhausted",
              },
            ],
          },
          {
            ...account,
            id: "other",
            provider: "openai-codex",
            routes: [{ id: "zai:chat", label: "ZAI", status: "ready", routingEligible: true }],
          },
          {
            ...account,
            id: "legacy-stencil",
            provider: "stencil",
            routes: [{ id: "general", label: "Usage", status: "ready", routingEligible: true }],
          },
        ],
      }
      loadOmpConfigMock.mockResolvedValue(snapshot)
      await renderRuntime(runtime, { ...settings, language })
      openProviders()
      const card = (id: string) =>
        container.querySelector<HTMLDetailsElement>(`[data-testid="provider-account-${id}"]`)!
      const labels = {
        ru: ["оценка для чата", "лимиты позволяют запросы чата", "чат"],
        en: ["chat estimate", "usage limits allow chat requests", "chat"],
        zh: ["聊天可用性估算", "上限允许聊天请求", "聊天"],
      }[language]
      const split = card("stencil-split")
      act(() => split.querySelector("summary")!.click())
      expect(split.querySelector("summary .credential-status")?.textContent).toBe(labels[0])
      expect(split.querySelector(".provider-account-health .is-eligible")?.textContent).toBe(
        labels[1],
      )
      expect(split.querySelector(".provider-account-route")?.textContent).toBe(
        `omp pass · ${labels[2]}: ${t(language, "accountStatusReady")}`,
      )
      expect(split.querySelectorAll('[role="meter"]')).toHaveLength(3)
      expect(split.textContent).toContain("omp pass media · 30 Day")
      expect(split.querySelector('[role="meter"][aria-valuenow="100"]')).not.toBeNull()
      const zai = card("zai-split")
      act(() => zai.querySelector("summary")!.click())
      expect(zai.querySelector("summary .credential-status")?.textContent).toBe(labels[0])
      expect(zai.querySelector(".provider-account-health .is-eligible")?.textContent).toBe(
        labels[1],
      )
      expect(zai.querySelector(".provider-account-route")?.textContent).toBe(
        `ZAI · ${labels[2]}: ${t(language, "accountStatusReady")}`,
      )
      expect(zai.textContent).toContain("ZAI Zread Quota")
      expect(zai.querySelector('[role="meter"][aria-valuenow="100"]')).not.toBeNull()
      const credentialBadge = (provider: string) =>
        Array.from(container.querySelectorAll(".provider-credential-list .provider-credential"))
          .find(
            (row) =>
              row.querySelector(".provider-credential-main strong")?.textContent === provider,
          )
          ?.querySelector(".credential-status")?.textContent
      expect(credentialBadge("zai")).toBe(labels[0])
      expect(credentialBadge("stencil")).toBe(credentialBadge("openai-codex"))
      expect(credentialBadge("stencil")).not.toBe(labels[0])
      for (const id of ["other", "legacy-stencil"]) {
        expect(card(id).querySelector("summary .credential-status")?.textContent).toBe(
          t(language, "accountStatusLimited"),
        )
        expect(card(id).querySelector(".provider-account-health .is-eligible")?.textContent).toBe(
          t(language, "accountRoutingAllowedByLimits"),
        )
      }
      expect(loadOmpConfigMock).toHaveBeenCalledTimes(1)
      expect(refreshOmpConfigMock).not.toHaveBeenCalled()
      expect(saveSettingsBundleMock).not.toHaveBeenCalled()
    },
  )

  it("keeps the ordinary ZAI credential warning when no scoped chat route qualifies", async () => {
    const credential = {
      ...ompConfig.credentials[1],
      provider: "zai",
      status: "limited" as const,
      available: true,
    }
    loadOmpConfigMock.mockResolvedValue({
      ...ompConfig,
      credentials: [credential, { ...credential, provider: "other" }],
      accounts: [
        {
          ...ompConfig.accounts[0],
          provider: "zai",
          routes: [{ id: "general", label: "Provider", status: "limited", routingEligible: true }],
        },
      ],
    })
    await renderRuntime(runtime, { ...settings, language: "en" })
    openProviders()
    const badges = Array.from(
      container.querySelectorAll(".provider-credential-list .credential-status"),
    ).map((badge) => badge.textContent)
    expect(badges).toHaveLength(2)
    expect(badges[0]).toBe(badges[1])
    expect(badges[0]).not.toBe(t("en", "accountStatusChatEstimate"))
  })

  it.each(["ru", "en", "zh"] as const)(
    "shows non-quota refusal and merged credit freshness without inventing exhaustion (%s)",
    async (language) => {
      const now = Date.now()
      const account = ompConfig.accounts[0]
      const denied: (typeof ompConfig.accounts)[number] = {
        ...account,
        id: "denied",
        status: "unavailable",
        routingEligible: false,
        routes: [
          { id: "counter:openai", label: "OpenAI", status: "unavailable", routingEligible: false },
        ],
        credits: { unit: "credits", balance: "12", funding: "blocked", hasCredits: true },
        limits: [{ ...account.limits[0], usedPercent: 20, status: "ok", windowLabel: "5h" }],
        fetchedAt: now,
      }
      const model = {
        provider: "openai-codex",
        id: "gpt-fixture",
        selector: "openai-codex/gpt-fixture",
        name: "Ordinary fixture",
        available: false,
        status: "unavailable",
        detail: null,
        thinking: [],
      }
      const snapshot: OmpConfigSnapshot = {
        ...ompConfig,
        usageObservedAt: now,
        models: [model],
        roles: [
          {
            role: "default",
            selector: model.selector,
            model,
            available: false,
            status: model.status,
            detail: null,
          },
        ],
        credentials: [
          ...ompConfig.credentials,
          {
            ...ompConfig.credentials[1],
            provider: "openai-codex",
            available: false,
            status: "unavailable",
          },
        ],
        accounts: [
          denied,
          {
            ...denied,
            id: "partial",
            status: "limited",
            routingEligible: true,
            routes: [
              ...denied.routes,
              {
                id: "counter:openai-spark",
                label: "Spark",
                status: "ready",
                routingEligible: true,
              },
            ],
          },
          {
            ...account,
            id: "merged",
            fetchedAt: now,
            credits: {
              unit: "credits",
              balance: "0.00123000",
              funding: "unknown",
              ageUnverified: true,
            },
          },
          {
            ...account,
            id: "quota",
            provider: "anthropic",
            status: "exhausted",
            routingEligible: false,
            routes: [
              {
                id: "counter:anthropic",
                label: "Anthropic",
                status: "exhausted",
                routingEligible: false,
              },
            ],
            limits: [{ ...account.limits[0], status: "exhausted", usedPercent: 100 }],
          },
        ],
      }
      loadOmpConfigMock.mockResolvedValue(snapshot)
      await renderRuntime(runtime, { ...settings, language })
      openProviders()
      const card = (id: string) =>
        container.querySelector<HTMLDetailsElement>(`[data-testid="provider-account-${id}"]`)!
      const labels = {
        ru: [
          "недоступен по отчёту",
          "маршрутизация недоступна по отчёту",
          "есть недоступные маршруты",
          "недоступна по отчёту",
        ],
        en: [
          "unavailable in report",
          "routing unavailable in report",
          "some routes unavailable",
          "unavailable in report",
        ],
        zh: ["报告显示不可用", "报告显示路由不可用", "部分路由不可用", "报告显示不可用"],
      }[language]
      const unavailable = card("denied")
      act(() => unavailable.querySelector("summary")!.click())
      expect(unavailable.querySelector("summary .credential-status")?.textContent).toBe(labels[0])
      expect(
        unavailable.querySelector(".provider-account-health .is-ineligible")?.textContent,
      ).toBe(labels[1])
      expect(unavailable.querySelector(".provider-account-route")?.textContent).toBe(
        `OpenAI: ${labels[0]}`,
      )
      expect(unavailable.textContent).not.toContain(t(language, "accountStatusExhausted"))
      expect(unavailable.querySelector('[role="meter"]')?.getAttribute("aria-valuenow")).toBe("20")
      expect(unavailable.querySelector(".provider-account-limit strong")?.textContent).toBe(
        `20% · 80% ${t(language, "accountRemaining")}`,
      )
      expect(unavailable.textContent).toContain("5h")
      expect(card("partial").querySelector("summary .credential-status")?.textContent).toBe(
        labels[2],
      )
      expect(card("quota").querySelector("summary .credential-status")?.textContent).toBe(
        t(language, "accountStatusExhausted"),
      )

      const merged = card("merged")
      act(() => merged.querySelector("summary")!.click())
      expect(merged.querySelector("summary .provider-account-usage-age")).toBeNull()
      const creditRegion = merged.querySelector(".provider-account-credits")!
      expect(creditRegion.querySelector("dd")?.textContent).toBe("0.00123000")
      expect(creditRegion.textContent).toContain(t(language, "accountCreditsFundingUnknown"))
      expect(creditRegion.textContent).toContain(t(language, "accountCreditsAgeUnknown"))
      expect(creditRegion.textContent).not.toContain(t(language, "accountCreditsAgeOld"))

      const credential = [...container.querySelectorAll(".provider-credential")].find(
        (row) =>
          row.querySelector(".provider-credential-main strong")?.textContent === "openai-codex",
      )!
      expect(credential.querySelector(".credential-status")?.textContent).toBe(labels[3])
      act(() => container.querySelector<HTMLButtonElement>("#settings-tab-models")!.click())
      expect(container.querySelector(".role-status.is-unavailable")?.textContent).toBe(labels[3])
      expect(container.querySelector(".model-picker-status.is-unavailable")?.textContent).toBe(
        labels[3],
      )
      expect(container.querySelector(".role-health.is-unavailable")?.textContent).not.toBe(
        t(language, "statusHelpExhausted"),
      )
      act(() => container.querySelector<HTMLButtonElement>(".model-picker-trigger")!.click())
      expect(
        container.querySelector(".model-picker-option-status.is-unavailable")?.textContent,
      ).toBe(labels[3])
      expect(loadOmpConfigMock).toHaveBeenCalledTimes(1)
      expect(refreshOmpConfigMock).not.toHaveBeenCalled()
      expect(saveSettingsBundleMock).not.toHaveBeenCalled()
    },
  )

  it.each(["ru", "en", "zh"] as const)(
    "shows fractionless limit warnings without inventing usage in %s",
    async (language) => {
      const account = ompConfig.accounts[0]
      const limit = account.limits[0]
      const snapshot = {
        ...ompConfig,
        accounts: [
          {
            ...account,
            limits: [
              {
                ...limit,
                id: "credits-empty",
                label: "Empty credits",
                status: "exhausted",
                usedPercent: null,
              },
              {
                ...limit,
                id: "credits-warning",
                label: "Warning credits",
                status: "warning",
                usedPercent: null,
              },
              {
                ...limit,
                id: "credits-unknown",
                label: "Unknown credits",
                status: "unknown",
                usedPercent: null,
              },
              {
                ...limit,
                id: "credits-default",
                label: "Default credits",
                status: "ok",
                usedPercent: null,
              },
              { ...limit, id: "credits-zero", label: "Known zero", status: "ok", usedPercent: 0 },
              {
                ...limit,
                id: "credits-numeric",
                label: "Known usage",
                status: "warning",
                usedPercent: 82,
              },
            ],
          },
        ],
      }
      loadOmpConfigMock.mockResolvedValue(snapshot)
      await renderRuntime(runtime, { ...settings, language })
      openProviders()
      const rows = [...container.querySelectorAll(".provider-account-limit")]
      const row = (label: string) =>
        rows.find((item) => item.querySelector("div > span")?.textContent?.startsWith(label))!
      expect(row("Empty credits").querySelector("strong")?.textContent).toBe(
        t(language, "accountStatusExhausted"),
      )
      expect(row("Warning credits").querySelector("strong")?.textContent).toBe(
        t(language, "accountStatusLimited"),
      )
      for (const label of ["Unknown credits", "Default credits"]) {
        expect(row(label).querySelector("strong")?.textContent).toBe("—")
      }
      for (const label of [
        "Empty credits",
        "Warning credits",
        "Unknown credits",
        "Default credits",
      ]) {
        expect(row(label).querySelector('[role="meter"]')).toBeNull()
        expect(row(label).querySelector("i")?.style.width).toBe("0%")
        expect(row(label).querySelector("small")?.textContent).toBe(
          t(language, "accountResetUnknown"),
        )
      }
      expect(row("Known zero").querySelector('[role="meter"]')?.getAttribute("aria-valuenow")).toBe(
        "0",
      )
      expect(row("Known zero").querySelector("strong")?.textContent).toBe(
        `0% · 100% ${t(language, "accountRemaining")}`,
      )
      expect(
        row("Known usage").querySelector('[role="meter"]')?.getAttribute("aria-valuenow"),
      ).toBe("82")
      expect(row("Known usage").querySelector("strong")?.textContent).toBe(
        `82% · 18% ${t(language, "accountRemaining")}`,
      )
      expect(container.querySelector(".provider-account")?.classList.contains("is-limited")).toBe(
        true,
      )
      expect(container.querySelector(".provider-account .is-eligible")).not.toBeNull()
      expect(saveSettingsBundleMock).not.toHaveBeenCalled()
      expect(snapshot.accounts[0].limits[0].usedPercent).toBeNull()
    },
  )

  it.each(["ru", "en", "zh"] as const)(
    "distinguishes a newly generated usage report from old or unknown account limit data (%s)",
    async (language) => {
      const now = Date.now()
      // OMP 19.8.13 can return a newly generated report with retained older fetchedAt values.
      // Rust parse_usage_snapshot maps generatedAt to usageObservedAt separately from fetchedAt.
      const wire = {
        generatedAt: now,
        reports: [
          { id: "fresh", fetchedAt: now - 30_000 },
          { id: "old", fetchedAt: now - 3_600_000 },
          { id: "missing" },
          { id: "invalid", fetchedAt: 8_640_000_000_000_001 },
          { id: "future", fetchedAt: now + 3_600_000 },
        ],
      }
      const account = ompConfig.accounts[0]
      const snapshot: OmpConfigSnapshot = {
        ...ompConfig,
        usageObservedAt: wire.generatedAt,
        accounts: [
          ...wire.reports.map((report) => ({
            ...account,
            id: report.id,
            label: `Synthetic ${report.id}`,
            fetchedAt: report.fetchedAt ?? null,
          })),
          {
            ...account,
            id: "unreported",
            label: "Synthetic unreported",
            reporting: false,
            routingEvidence: "unknown",
            routingEligible: false,
            status: "unknown",
            limits: [],
            routes: [],
            fetchedAt: null,
          },
        ],
      }
      loadOmpConfigMock.mockResolvedValue(snapshot)
      await renderRuntime(runtime, { ...settings, language })
      openProviders()
      const expected = {
        ru: [
          "Отчёт сформирован",
          "С данными о лимитах старше 10 мин: 1",
          "Возраст данных о лимитах неизвестен: 3",
          "Данные о лимитах старше 10 мин",
          "Возраст данных о лимитах неизвестен",
        ],
        en: [
          "Report generated",
          "Accounts with limit data older than 10 min: 1",
          "Accounts with unknown limit age: 3",
          "Limit data older than 10 min",
          "Limit data age unknown",
        ],
        zh: [
          "报告已生成",
          "限额数据超过 10 分钟的账号：1",
          "限额数据时间未知的账号：3",
          "限额数据超过 10 分钟",
          "限额数据时间未知",
        ],
      }[language]
      const banner = container.querySelector(".provider-account-freshness")!
      expect(banner.textContent).toContain(expected[0])
      expect(banner.textContent).toContain(expected[1])
      expect(banner.textContent).toContain(expected[2])
      expect(banner.querySelector("time")?.getAttribute("datetime")).toBe(
        new Date(now).toISOString(),
      )
      const card = (id: string) =>
        container.querySelector<HTMLDetailsElement>(`[data-testid="provider-account-${id}"]`)!
      const badge = (id: string) => card(id).querySelector("summary .provider-account-usage-age")
      expect(badge("fresh")).toBeNull()
      expect(badge("old")?.textContent).toBe(expected[3])
      for (const id of ["missing", "invalid", "future"])
        expect(badge(id)?.textContent).toBe(expected[4])
      expect(badge("unreported")).toBeNull()
      for (const id of ["fresh", "old", "missing", "invalid", "future"]) {
        expect(card(id).open).toBe(false)
        expect(card(id).classList.contains("is-limited")).toBe(true)
        expect(card(id).querySelector('[role="meter"]')?.getAttribute("aria-valuenow")).toBe("82")
        expect(card(id).querySelector(".provider-account-health .is-eligible")).not.toBeNull()
      }
      expect(card("old").querySelector(".provider-account-fetched-at")?.textContent).toContain(
        t(language, "accountObservedAt"),
      )
      expect(card("invalid").querySelector(".provider-account-fetched-at")).toBeNull()
      expect(loadOmpConfigMock).toHaveBeenCalledTimes(1)
      expect(refreshOmpConfigMock).not.toHaveBeenCalled()
      expect(saveSettingsBundleMock).not.toHaveBeenCalled()
      expect(snapshot.accounts[1].fetchedAt).toBe(wire.reports[1].fetchedAt)
    },
  )

  it("does not assert fresh report age when its timestamp is ahead of the local clock", async () => {
    const now = Date.now()
    const future = now + 3_600_000
    loadOmpConfigMock.mockResolvedValue({
      ...ompConfig,
      usageObservedAt: future,
      accounts: [{ ...ompConfig.accounts[0], fetchedAt: now - 30_000 }],
    })
    await renderRuntime(runtime, { ...settings, language: "en" })
    openProviders()
    const banner = container.querySelector(".provider-account-freshness")!
    expect(banner.textContent).toContain("Report age unknown")
    expect(banner.querySelector("time")?.getAttribute("datetime")).toBe(
      new Date(future).toISOString(),
    )
    expect(banner.querySelector(".provider-account-age-summary")).toBeNull()
    expect(container.querySelector(".provider-account-usage-age")).toBeNull()
  })

  it.each(
    (["ru", "en", "zh"] as const).flatMap((language) =>
      (["observed", "fetched", "reset"] as const).map((field) => ({ language, field })),
    ),
  )(
    "keeps Providers usable with an invalid $field timestamp in $language",
    async ({ language, field }) => {
      const invalid = 8_640_000_000_000_001
      const account = ompConfig.accounts[0]
      const snapshot = {
        ...ompConfig,
        usageObservedAt: field === "observed" ? invalid : ompConfig.usageObservedAt,
        accounts: [
          {
            ...account,
            fetchedAt: field === "fetched" ? invalid : account.fetchedAt,
            limits: account.limits.map((limit) => ({
              ...limit,
              resetsAt: field === "reset" ? invalid : limit.resetsAt,
            })),
          },
        ],
      }
      loadOmpConfigMock.mockResolvedValue(snapshot)
      await renderRuntime(runtime, { ...settings, language })
      openProviders()

      const card = container.querySelector(".provider-account")!
      expect(card.textContent).toContain(account.label)
      expect(card.classList.contains("is-limited")).toBe(true)
      expect(card.querySelector('[role="meter"]')?.getAttribute("aria-valuenow")).toBe("82")
      expect(card.querySelector(".is-eligible")).not.toBeNull()
      if (field === "observed") {
        const freshness = container.querySelector(".provider-account-freshness")!
        expect(freshness.textContent).toContain(t(language, "accountUsageUnknown"))
        expect(freshness.querySelector("time")).toBeNull()
        expect(freshness.classList.contains("is-stale")).toBe(false)
      }
      if (field === "fetched") expect(card.querySelector(".provider-account-fetched-at")).toBeNull()
      if (field === "reset") {
        expect(card.querySelector(".provider-account-limit small")?.textContent).toBe(
          t(language, "accountResetUnknown"),
        )
      }
      expect(
        container.querySelector<HTMLButtonElement>(".settings-actions .primary")?.disabled,
      ).toBe(true)
      act(() => container.querySelector<HTMLButtonElement>("#settings-tab-general")!.click())
      expect(container.querySelector("#omp-executable")).not.toBeNull()
      expect(saveSettingsBundleMock).not.toHaveBeenCalled()
      expect(snapshot.accounts[0].limits[0].resetsAt).toBe(field === "reset" ? invalid : null)
    },
  )

  it.each(
    (["ru", "en", "zh"] as const).flatMap((language) =>
      [null, 0, 1_794_442_500_000, 8_640_000_000_000_000].map((timestamp) => ({
        language,
        timestamp,
      })),
    ),
  )(
    "preserves valid and missing account dates: $language / $timestamp",
    async ({ language, timestamp }) => {
      const account = ompConfig.accounts[0]
      loadOmpConfigMock.mockResolvedValue({
        ...ompConfig,
        usageObservedAt: timestamp,
        accounts: [
          {
            ...account,
            fetchedAt: timestamp,
            limits: [{ ...account.limits[0], resetsAt: timestamp }],
          },
        ],
      })
      await renderRuntime(runtime, { ...settings, language })
      openProviders()
      const freshness = container.querySelector(".provider-account-freshness")!
      const observed = container.querySelector(".provider-account-fetched-at")
      const reset = container.querySelector(".provider-account-limit small")!
      if (timestamp === null) {
        expect(freshness.textContent).toContain(t(language, "accountUsageUnknown"))
        expect(freshness.querySelector("time")).toBeNull()
        expect(observed).toBeNull()
        expect(reset.textContent).toBe(t(language, "accountResetUnknown"))
      } else {
        const date = new Intl.DateTimeFormat(language === "zh" ? "zh-CN" : language, {
          dateStyle: "medium",
          timeStyle: "short",
        }).format(timestamp)
        expect(freshness.querySelector("time")?.getAttribute("datetime")).toBe(
          new Date(timestamp).toISOString(),
        )
        expect(observed?.textContent).toContain(date)
        expect(reset.textContent).toContain(date)
      }
    },
  )

  it("keeps a non-reporting account visible beside a healthy sibling", async () => {
    const healthy = ompConfig.accounts[0]
    if (!healthy) throw new Error("account fixture missing")
    loadOmpConfigMock.mockResolvedValue({
      ...ompConfig,
      accounts: [
        healthy,
        {
          ...healthy,
          id: "cred-2",
          label: "sec***@example.test · 4a994ea1",
          status: "unknown",
          reporting: false,
          routingEvidence: "unknown",
          routingEligible: false,
          statusReason: "usage limits were not reported",
          limits: [],
          fetchedAt: null,
          routes: [],
        },
      ],
    })

    await act(async () => {
      root.render(
        <SettingsPanel
          initialOmpConfig={null}
          onClose={vi.fn()}
          onError={vi.fn()}
          onSaved={vi.fn()}
          runtime={runtime}
          settings={settings}
        />,
      )
      await Promise.resolve()
      await Promise.resolve()
    })
    const providersTab = [
      ...container.querySelectorAll<HTMLButtonElement>(".settings-nav button"),
    ].find((button) => button.textContent?.includes("Провайдеры"))
    act(() => providersTab?.click())

    const cards = [...container.querySelectorAll<HTMLDetailsElement>("details.provider-account")]
    expect(cards).toHaveLength(2)

    const reporting = container.querySelector<HTMLDetailsElement>(
      '[data-testid="provider-account-cred-1"]',
    )
    const missing = container.querySelector<HTMLDetailsElement>(
      '[data-testid="provider-account-cred-2"]',
    )
    expect(reporting?.querySelector('[role="meter"]')?.getAttribute("aria-valuenow")).toBe("82")
    expect(missing?.querySelector('[role="meter"]')).toBeNull()
    expect(missing?.open).toBe(false)
    act(() => missing?.querySelector("summary")?.click())
    expect(missing?.open).toBe(true)
  })

  it("keeps a failed provider draft and clears its key only after a successful retry", async () => {
    const failureReason = "Provider ID is already in use"
    saveSettingsBundleMock
      .mockRejectedValueOnce({ code: "settings_save_failed", details: failureReason })
      .mockResolvedValueOnce({
        bootstrap: { settings, runtime },
        ompConfig: {
          ...ompConfig,
          credentials: [
            ...ompConfig.credentials,
            { ...ompConfig.credentials[0], provider: "private-gateway" },
          ],
        },
      })
    await act(async () => {
      root.render(
        <SettingsPanel
          initialOmpConfig={null}
          onClose={vi.fn()}
          onError={vi.fn()}
          onSaved={vi.fn()}
          runtime={runtime}
          settings={settings}
        />,
      )
      await Promise.resolve()
      await Promise.resolve()
    })
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-providers")?.click())
    const inputs = container.querySelectorAll<HTMLInputElement>(".custom-provider-form input")
    const values = ["private-gateway", "https://gateway.example.test/v1", "secret-value"]
    await act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        "value",
      )!.set!
      inputs.forEach((input, index) => {
        setValue.call(input, values[index])
        input.dispatchEvent(new Event("input", { bubbles: true }))
      })
    })
    const save = container.querySelector<HTMLButtonElement>(".settings-actions .primary")!
    await act(async () => save.click())
    expect(container.querySelector("[role='alert']")?.textContent).toContain(failureReason)
    expect(Array.from(inputs, (input) => input.value)).toEqual(values)
    expect(save.disabled).toBe(false)
    expect(container.textContent).not.toContain(values[2])
    expect(container.textContent).not.toContain("OMP_DESKTOP_PROVIDER_")

    await act(async () => save.click())
    expect(container.querySelector(".settings-save-error")).toBeNull()
    expect(Array.from(inputs, (input) => input.value)).toEqual(["", "", ""])
    expect(
      [...container.querySelectorAll(".provider-credential-main strong")].map(
        (node) => node.textContent,
      ),
    ).toContain("private-gateway")
    expect(save.disabled).toBe(true)
  })
})

describe("SettingsPanel configuration generations", () => {
  let container: HTMLDivElement
  let root: Root
  let onError: Mock<(message: string) => void>
  let onSaved: Mock<(result: SettingsSavePayload) => void>

  function deferred<T>() {
    let resolve!: (value: T) => void
    let reject!: (reason: unknown) => void
    const promise = new Promise<T>((resolvePromise, rejectPromise) => {
      resolve = resolvePromise
      reject = rejectPromise
    })
    return { promise, resolve, reject }
  }

  function saveResult(
    snapshot: OmpConfigSnapshot | null,
    nextRuntime = runtime,
    nextSettings = settings,
  ): SettingsSavePayload {
    return {
      bootstrap: {
        settings: nextSettings,
        runtime: nextRuntime,
        workspaces: [],
        sessions: [],
        sessionWarnings: [],
      },
      ompConfig: snapshot,
    }
  }

  async function renderPanel(
    nextRuntime = runtime,
    nextSettings = settings,
    strict = false,
    initialSnapshot: OmpConfigSnapshot | null = null,
    onConfigLoaded?: (snapshot: OmpConfigSnapshot) => void,
  ) {
    await act(async () => {
      const panel = (
        <SettingsPanel
          initialOmpConfig={initialSnapshot}
          onConfigLoaded={onConfigLoaded}
          onClose={() => root.render(null)}
          onError={onError}
          onSaved={onSaved}
          runtime={nextRuntime}
          settings={nextSettings}
        />
      )
      root.render(strict ? <StrictMode>{panel}</StrictMode> : panel)
    })
  }

  function changeExecutable(value: string) {
    act(() => {
      const input = container.querySelector<HTMLInputElement>("#omp-executable")!
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(
        input,
        value,
      )
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
  }

  function changeField(selector: string, value: string) {
    act(() => {
      const field = container.querySelector<HTMLInputElement | HTMLSelectElement>(selector)!
      const prototype =
        field.tagName === "SELECT"
          ? window.HTMLSelectElement.prototype
          : window.HTMLInputElement.prototype
      Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(field, value)
      field.dispatchEvent(
        new Event(field.tagName === "SELECT" ? "change" : "input", { bubbles: true }),
      )
    })
  }

  function addKey(name: string, value: string) {
    changeField(".provider-add-row input:first-child", name)
    changeField(".provider-add-row input[type=password]", value)
    act(() => container.querySelector<HTMLButtonElement>(".provider-add-row button")!.click())
  }

  function expectAdvisorDraft(enabled: boolean) {
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-behavior")!.click())
    expect(container.querySelector<HTMLInputElement>(".settings-options input")!.checked).toBe(
      enabled,
    )
  }

  beforeEach(() => {
    loadOmpConfigMock.mockReset().mockResolvedValue(ompConfig)
    refreshOmpConfigMock.mockReset().mockResolvedValue(ompConfig)
    saveSettingsBundleMock.mockReset()
    openMock.mockReset()
    onError = vi.fn()
    onSaved = vi.fn()
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it("reviews changed Desktop fields across tabs without exposing their values or saving", async () => {
    await renderPanel(runtime, settings, false, ompConfig)
    const review = () => container.querySelector<HTMLDivElement>(".settings-draft-review")
    const save = container.querySelector<HTMLButtonElement>(".settings-actions .primary")!
    expect(review()).toBeNull()
    expect(save.disabled).toBe(true)
    changeField("#omp-executable", "/synthetic/private-executable-value")
    changeField("#desktop-theme-select", "light")
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-behavior")!.click())
    changeField("#terminal-font-size", "20")
    const toggle = review()!.querySelector("button")!
    expect(toggle.getAttribute("aria-expanded")).toBe("false")
    expect(review()!.querySelector("ul")!.hidden).toBe(true)
    act(() => toggle.click())
    expect(toggle.getAttribute("aria-expanded")).toBe("true")
    expect(review()!.querySelector("ul")!.hidden).toBe(false)
    const labels = () => [...review()!.querySelectorAll("li")].map((item) => item.textContent)
    expect(labels()).toEqual([
      t("ru", "executableLabel"),
      t("ru", "desktopTheme"),
      t("ru", "terminalFontSize"),
    ])
    expect(review()?.textContent).not.toContain("private-executable-value")
    changeField("#terminal-font-size", "14")
    expect(labels()).toEqual([t("ru", "executableLabel"), t("ru", "desktopTheme")])
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-general")!.click())
    changeField("#omp-executable", "")
    changeField("#desktop-theme-select", "dark")
    expect(review()).toBeNull()
    expect(save.disabled).toBe(true)
    expect(saveSettingsBundleMock).not.toHaveBeenCalled()
  })

  it("lists the answer fill preference as the only changed field and clears it on revert", async () => {
    await renderPanel(runtime, settings, false, ompConfig)
    const fill = container.querySelector<HTMLInputElement>("#completed-answers-expand-fill")!
    const save = container.querySelector<HTMLButtonElement>(".settings-actions .primary")!
    const review = () => container.querySelector<HTMLDivElement>(".settings-draft-review")
    expect(fill.checked).toBe(false)
    expect(save.disabled).toBe(true)
    act(() => fill.click())
    expect(fill.checked).toBe(true)
    expect(save.disabled).toBe(false)
    act(() => review()!.querySelector("button")!.click())
    expect([...review()!.querySelectorAll("li")].map((item) => item.textContent)).toEqual([
      t("ru", "completedAnswerExpandFill"),
    ])
    act(() => fill.click())
    expect(review()).toBeNull()
    expect(save.disabled).toBe(true)
    expect(saveSettingsBundleMock).not.toHaveBeenCalled()
  })

  it("shows unadded and staged key states separately without rendering secret fields", async () => {
    await renderPanel(runtime, settings, false, ompConfig)
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-providers")!.click())
    const name = "SYNTHETIC_PRIVATE_KEY_NAME"
    const value = "synthetic-secret-draft-never-display"
    changeField(".provider-add-row input:first-child", name)
    changeField(".provider-add-row input[type=password]", value)
    const review = container.querySelector<HTMLDivElement>(".settings-draft-review")!
    const save = container.querySelector<HTMLButtonElement>(".settings-actions .primary")!
    expect(save.disabled).toBe(true)
    expect(review.textContent).toContain(t("ru", "settingsDraftUnaddedKey"))
    expect(review.outerHTML).not.toContain(name)
    expect(review.outerHTML).not.toContain(value)
    act(() => container.querySelector<HTMLButtonElement>(".provider-add-row button")!.click())
    expect(save.disabled).toBe(false)
    expect(review.textContent).toContain(t("ru", "providerKeys"))
    expect(review.textContent).not.toContain(t("ru", "settingsDraftUnaddedKey"))
    expect(review.outerHTML).not.toContain(name)
    expect(review.outerHTML).not.toContain(value)
    expect(saveSettingsBundleMock).not.toHaveBeenCalled()
  })

  it.each([" ", "\u00a0"])(
    "keeps literal saved paths clean and preserves them during an unrelated save (%j)",
    async (suffix) => {
      const literalSettings = {
        ...settings,
        ompExecutable: `/synthetic/omp${suffix}`,
        sessionRoot: `/synthetic/history${suffix}`,
      }
      await renderPanel(runtime, literalSettings, false, ompConfig)
      const save = container.querySelector<HTMLButtonElement>(".settings-actions .primary")!
      expect(save.disabled).toBe(true)
      changeField("#language-select", "en")
      saveSettingsBundleMock.mockResolvedValueOnce(
        saveResult(ompConfig, runtime, { ...literalSettings, language: "en" }),
      )
      await act(async () => save.click())
      expect(saveSettingsBundleMock).toHaveBeenCalledWith(
        expect.objectContaining({
          update: expect.objectContaining({
            ompExecutable: literalSettings.ompExecutable,
            sessionRoot: literalSettings.sessionRoot,
            language: "en",
          }),
        }),
      )
    },
  )

  it.each([
    ["omp-executable", "ompExecutable", "/synthetic/omp"],
    ["session-root", "sessionRoot", "/synthetic/history"],
  ] as const)("recognizes and saves an exact typed %s path", async (id, field, path) => {
    const initial = { ...settings, [field]: path }
    const literal = `${path} `
    await renderPanel(runtime, initial, false, ompConfig)
    const save = container.querySelector<HTMLButtonElement>(".settings-actions .primary")!
    expect(save.disabled).toBe(true)
    changeField(`#${id}`, literal)
    expect(save.disabled).toBe(false)
    saveSettingsBundleMock.mockResolvedValueOnce(
      saveResult(ompConfig, runtime, { ...initial, [field]: literal }),
    )
    await act(async () => save.click())
    expect(saveSettingsBundleMock.mock.lastCall![0].update[field]).toBe(literal)
  })

  it.each([
    ["omp-executable", "ompExecutable", "/synthetic/omp\u00a0", false],
    ["session-root", "sessionRoot", "/synthetic/history\u00a0", true],
  ] as const)("preserves the exact %s picker result through Save", async (id, field, path, dir) => {
    const initial = { ...settings, [field]: path.trim() }
    openMock.mockResolvedValueOnce(path)
    await renderPanel(runtime, initial, false, ompConfig)
    await act(async () => {
      container
        .querySelector<HTMLInputElement>(`#${id}`)!
        .parentElement!.querySelector<HTMLButtonElement>("button")!
        .click()
    })
    expect(openMock).toHaveBeenLastCalledWith(expect.objectContaining({ directory: dir }))
    expect(container.querySelector<HTMLInputElement>(`#${id}`)!.value).toBe(path)
    const save = container.querySelector<HTMLButtonElement>(".settings-actions .primary")!
    expect(save.disabled).toBe(false)
    saveSettingsBundleMock.mockResolvedValueOnce(
      saveResult(ompConfig, runtime, { ...initial, [field]: path }),
    )
    await act(async () => save.click())
    expect(saveSettingsBundleMock.mock.lastCall![0].update[field]).toBe(path)
  })

  it.each(["omp-executable", "session-root"])(
    "protects a whitespace-only suffix edit in %s from accidental dismissal",
    async (id) => {
      const initial = { ...settings, ompExecutable: "/synthetic/omp", sessionRoot: "/history" }
      await renderPanel(runtime, initial, false, ompConfig)
      const input = container.querySelector<HTMLInputElement>(`#${id}`)!
      changeField(`#${id}`, `${input.value} `)
      await act(async () => {
        container.querySelector<HTMLButtonElement>(".settings-header .icon-button")!.click()
      })
      const confirmation = container.querySelector<HTMLElement>('[role="alertdialog"]')!
      expect(confirmation).not.toBeNull()
      act(() => confirmation.querySelector<HTMLButtonElement>(".primary")!.click())
      expect(container.querySelector('[role="alertdialog"]')).toBeNull()
      expect(input.value.endsWith(" ")).toBe(true)
      expect(saveSettingsBundleMock).not.toHaveBeenCalled()
    },
  )

  it.each(["", " ", "\t\u00a0"])(
    "continues to reset empty or whitespace-only path fields (%j)",
    async (blank) => {
      const initial = { ...settings, ompExecutable: "/synthetic/omp", sessionRoot: "/history" }
      await renderPanel(runtime, initial, false, ompConfig)
      changeField("#omp-executable", blank)
      changeField("#session-root", blank)
      saveSettingsBundleMock.mockResolvedValueOnce(saveResult(ompConfig))
      await act(async () => {
        container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.click()
      })
      expect(saveSettingsBundleMock.mock.lastCall![0].update).toMatchObject({
        ompExecutable: null,
        sessionRoot: null,
      })
    },
  )

  it("previews Chinese without submitting and preserves literal provider drafts through Save", async () => {
    await renderPanel(runtime, settings, false, ompConfig)
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-providers")!.click())
    addKey("__proto__", "synthetic-locale-draft")
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-general")!.click())
    changeField("#language-select", "zh")
    expect(saveSettingsBundleMock).not.toHaveBeenCalled()
    expect(container.querySelector("#settings-title")?.textContent).toBe("设置")
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-providers")!.click())
    const save = container.querySelector<HTMLButtonElement>(".settings-actions .primary")!
    saveSettingsBundleMock.mockResolvedValueOnce(
      saveResult(ompConfig, runtime, {
        ...settings,
        language: "zh",
        providerEnvKeys: ["__proto__"],
      }),
    )
    await act(async () => save.click())
    const request = saveSettingsBundleMock.mock.lastCall![0]
    expect(request.update.language).toBe("zh")
    expect(Object.hasOwn(request.update.providerEnv, "__proto__")).toBe(true)
    expect(request.update.providerEnv["__proto__"]).toBe("synthetic-locale-draft")
    expect(container.textContent).not.toContain("synthetic-locale-draft")
  })

  it("saves only the submitted Desktop theme and keeps a later theme draft with a sticky acknowledgement", async () => {
    const pending = deferred<SettingsSavePayload>()
    saveSettingsBundleMock.mockReturnValueOnce(pending.promise)
    await renderPanel(runtime, settings, true, ompConfig)
    changeField("#desktop-theme-select", "light")
    const save = container.querySelector<HTMLButtonElement>(".settings-actions .primary")!
    act(() => save.click())
    expect(saveSettingsBundleMock.mock.lastCall![0]).toMatchObject({
      update: { desktopTheme: "light" },
      ompConfig: null,
    })
    const status = container.querySelector<HTMLElement>('.settings-save-status[role="status"]')!
    const pendingStatus = status.textContent
    changeField("#desktop-theme-select", "system")
    const committedSettings = { ...settings, desktopTheme: "light" as const }
    await act(async () => pending.resolve(saveResult(ompConfig, runtime, committedSettings)))
    await renderPanel(runtime, committedSettings, true, ompConfig)
    expect(container.querySelector<HTMLSelectElement>("#desktop-theme-select")!.value).toBe(
      "system",
    )
    expect(save.disabled).toBe(false)
    const acknowledgement = status.textContent
    expect(acknowledgement).toBeTruthy()
    expect(acknowledgement).not.toBe(pendingStatus)
    changeField("#desktop-theme-select", "dark")
    expect(status.textContent).toBe(acknowledgement)
    saveSettingsBundleMock.mockRejectedValueOnce(new Error("Synthetic theme save failure"))
    await act(async () => save.click())
    expect(saveSettingsBundleMock.mock.lastCall![0]).toMatchObject({
      update: { desktopTheme: "dark" },
      ompConfig: null,
    })
    expect(status.textContent).toBe("")
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Synthetic theme save failure",
    )
    expect(container.querySelector<HTMLSelectElement>("#desktop-theme-select")!.value).toBe("dark")
    expect(save.disabled).toBe(false)
    expect(loadOmpConfigMock).not.toHaveBeenCalled()
  })

  const defaultAppFontFamily =
    'Inter, "Segoe UI Variable", "Segoe UI", system-ui, -apple-system, sans-serif'
  const defaultTerminalFontFamily =
    '"Cascadia Code", "Cascadia Mono", "JetBrains Mono", "Fira Code", Consolas, monospace'

  it.each([
    ["ru", "app-font-family", "appFontFamily", "general", "Inter", "Inter ", "Inter"],
    ["en", "app-font-family", "appFontFamily", "general", "Inter", "Inter ", "Inter"],
    ["zh", "app-font-family", "appFontFamily", "general", "Inter", "Inter ", "Inter"],
    [
      "ru",
      "terminal-font-family",
      "terminalFontFamily",
      "behavior",
      "Cascadia Mono",
      "Cascadia Mono ",
      "Cascadia Mono",
    ],
    [
      "en",
      "app-font-family",
      "appFontFamily",
      "general",
      defaultAppFontFamily,
      "",
      defaultAppFontFamily,
    ],
    [
      "zh",
      "terminal-font-family",
      "terminalFontFamily",
      "behavior",
      defaultTerminalFontFamily,
      " ",
      defaultTerminalFontFamily,
    ],
    ["ru", "app-font-family", "appFontFamily", "general", "Inter", "", defaultAppFontFamily],
    [
      "en",
      "terminal-font-family",
      "terminalFontFamily",
      "behavior",
      "Cascadia Mono",
      "",
      defaultTerminalFontFamily,
    ],
  ] as const)(
    "reconciles an acknowledged normalized font in %s (%s / %s / %s: %j → draft %j → ACK %j)",
    async (language, id, key, tab, initialFont, draft, canonical) => {
      const initial = { ...settings, language, [key]: initialFont }
      const nextRuntime = { ...runtime, language }
      const committed = { ...initial, [key]: canonical }
      await renderPanel(nextRuntime, initial, true, ompConfig)
      act(() => container.querySelector<HTMLButtonElement>(`#settings-tab-${tab}`)!.click())
      const save = container.querySelector<HTMLButtonElement>(".settings-actions .primary")!
      const input = container.querySelector<HTMLInputElement>(`#${id}`)!
      expect(input.value).toBe(initialFont)
      expect(save.disabled).toBe(true)
      changeField(`#${id}`, draft)
      expect(input.value).toBe(draft)
      expect(save.disabled).toBe(false)
      saveSettingsBundleMock.mockResolvedValueOnce(saveResult(null, nextRuntime, committed))
      await act(async () => save.click())
      expect(saveSettingsBundleMock).toHaveBeenCalledOnce()
      expect(saveSettingsBundleMock.mock.lastCall![0].update[key]).toBe(draft)
      expect(onSaved).toHaveBeenCalledOnce()
      expect(onError).not.toHaveBeenCalled()
      expect(container.querySelector(".settings-save-error")).toBeNull()
      expect(container.querySelector(".settings-save-status")?.textContent).toBe(
        t(language, "settingsSaveSucceeded"),
      )
      // App publishes a fresh bootstrap snapshot even when the field's baseline is unchanged.
      await renderPanel(nextRuntime, { ...committed }, true, ompConfig)
      expect(container.querySelector<HTMLInputElement>(`#${id}`)!.value).toBe(canonical)
      expect(save.disabled).toBe(true)
      expect(container.querySelector(".settings-draft-review")).toBeNull()
      await act(async () =>
        container.querySelector<HTMLButtonElement>(".settings-header .icon-button")!.click(),
      )
      expect(container.querySelector(".workspace-settings")).toBeNull()
      expect(container.querySelector("#settings-discard-title")).toBeNull()
      expect(saveSettingsBundleMock).toHaveBeenCalledOnce()
    },
  )

  it.each([
    ["general", "app-font-family", "Inter ", "behavior", "terminal-font-family", "Cascadia Mono"],
    ["behavior", "terminal-font-family", "Cascadia Mono ", "general", "app-font-family", "Inter"],
  ] as const)(
    "reconciles a normalized font independently of a later ABA edit in %s",
    async (lateTab, lateId, lateDraft, otherTab, otherId, otherCanonical) => {
      const pending = deferred<SettingsSavePayload>()
      saveSettingsBundleMock.mockReturnValueOnce(pending.promise)
      await renderPanel(runtime, settings, true, ompConfig)
      const openTab = (tab: string) =>
        act(() => container.querySelector<HTMLButtonElement>(`#settings-tab-${tab}`)!.click())
      openTab("general")
      changeField("#app-font-family", "Inter ")
      openTab("behavior")
      changeField("#terminal-font-family", "Cascadia Mono ")
      const save = container.querySelector<HTMLButtonElement>(".settings-actions .primary")!
      act(() => save.click())
      expect(saveSettingsBundleMock.mock.lastCall![0].update).toMatchObject({
        appFontFamily: "Inter ",
        terminalFontFamily: "Cascadia Mono ",
      })
      openTab(lateTab)
      changeField(`#${lateId}`, "New font")
      changeField(`#${lateId}`, lateDraft)
      await act(async () => pending.resolve(saveResult(null, runtime, { ...settings })))
      await renderPanel(runtime, { ...settings }, true, ompConfig)
      expect(container.querySelector<HTMLInputElement>(`#${lateId}`)!.value).toBe(lateDraft)
      expect(save.disabled).toBe(false)
      openTab(otherTab)
      expect(container.querySelector<HTMLInputElement>(`#${otherId}`)!.value).toBe(otherCanonical)
      openTab(lateTab)
      expect(container.querySelector<HTMLInputElement>(`#${lateId}`)!.value).toBe(lateDraft)
      saveSettingsBundleMock.mockResolvedValueOnce(saveResult(null, runtime, { ...settings }))
      await act(async () => save.click())
      await renderPanel(runtime, { ...settings }, true, ompConfig)
      expect(container.querySelector<HTMLInputElement>(`#${lateId}`)!.value).toBe(lateDraft.trim())
      expect(save.disabled).toBe(true)
      expect(onSaved).toHaveBeenCalledTimes(2)
      expect(saveSettingsBundleMock).toHaveBeenCalledTimes(2)
      expect(onError).not.toHaveBeenCalled()
    },
  )

  it("keeps an unacknowledged normalized font draft until a successful explicit retry", async () => {
    saveSettingsBundleMock.mockRejectedValueOnce(new Error("Synthetic font save failure"))
    await renderPanel(runtime, settings, true, ompConfig)
    changeField("#app-font-family", "Inter ")
    const save = container.querySelector<HTMLButtonElement>(".settings-actions .primary")!
    await act(async () => save.click())
    expect(onSaved).not.toHaveBeenCalled()
    expect(container.querySelector(".settings-save-error")?.textContent).toContain(
      "Synthetic font save failure",
    )
    expect(container.querySelector<HTMLInputElement>("#app-font-family")!.value).toBe("Inter ")
    expect(save.disabled).toBe(false)
    expect(saveSettingsBundleMock).toHaveBeenCalledOnce()
    saveSettingsBundleMock.mockResolvedValueOnce(saveResult(null, runtime, { ...settings }))
    await act(async () => save.click())
    await renderPanel(runtime, { ...settings }, true, ompConfig)
    expect(container.querySelector<HTMLInputElement>("#app-font-family")!.value).toBe("Inter")
    expect(container.querySelector(".settings-save-error")).toBeNull()
    expect(save.disabled).toBe(true)
    expect(onSaved).toHaveBeenCalledOnce()
    expect(saveSettingsBundleMock).toHaveBeenCalledTimes(2)
  })

  const savedRole = "synthetic/chosen"
  const pendingConfig: OmpConfigSnapshot = {
    ...ompConfig,
    roles: [
      {
        role: "default",
        selector: "synthetic/original",
        model: null,
        available: false,
        status: "missing",
        detail: null,
      },
    ],
  }
  const committedConfig: OmpConfigSnapshot = {
    ...pendingConfig,
    roles: [{ ...pendingConfig.roles[0], selector: savedRole }],
  }
  const editableFields = [
    ["advisor", "behavior", ".settings-options input", "advisorEnabled", true],
    ["auto-resume", "behavior", ".settings-options label:nth-child(2) input", "autoResume", true],
    ["thinking", "behavior", "#thinking-level", "defaultThinkingLevel", "high"],
    ["enabled", "providers", ".provider-enabled-toggle input", "disabledProviders", ["codex-lb"]],
    ["proxy", "providers", ".provider-proxy-toggle input", "proxyProviders", ["codex-lb"]],
  ] as const

  function changeModelDraft() {
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-models")!.click())
    act(() =>
      container
        .querySelector<HTMLButtonElement>('[data-role="default"] .model-picker-trigger')!
        .click(),
    )
    changeField('[data-role="default"] .model-picker-manual input', savedRole)
  }

  it.each(
    editableFields.flatMap((field) =>
      [false, true].map(
        (retry) => [field[0], retry, field[1], field[2], field[3], field[4]] as const,
      ),
    ),
  )(
    "keeps later %s edits after config Save (corrected retry: %s)",
    async (name, retry, section, selector, key, value) => {
      const pending = deferred<SettingsSavePayload>()
      if (retry)
        saveSettingsBundleMock.mockRejectedValueOnce(new Error("Synthetic provider ID collision"))
      saveSettingsBundleMock.mockReturnValueOnce(pending.promise)
      await renderPanel(runtime, settings, true, pendingConfig)
      changeModelDraft()
      if (retry) {
        act(() => container.querySelector<HTMLButtonElement>("#settings-tab-providers")!.click())
        changeField(".custom-provider-form input", "taken-id")
        changeField(
          '.custom-provider-form input[placeholder="https://gateway.example.com/v1"]',
          "https://fixture.example.test/v1",
        )
        changeField(".custom-provider-form input[type=password]", "synthetic-key")
        await act(async () =>
          container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.click(),
        )
        expect(container.querySelector(".settings-save-error")).not.toBeNull()
        changeField(".custom-provider-form input", "corrected-id")
      }
      const save = container.querySelector<HTMLButtonElement>(".settings-actions .primary")!
      act(() => save.click())
      expect(saveSettingsBundleMock.mock.lastCall![0].ompConfig.roles).toEqual({
        default: savedRole,
      })
      act(() => container.querySelector<HTMLButtonElement>(`#settings-tab-${section}`)!.click())
      const control = container.querySelector<HTMLInputElement | HTMLSelectElement>(selector)!
      expect(control.matches(":disabled")).toBe(false)
      if (name === "thinking") changeField(selector, "high")
      else act(() => (control as HTMLInputElement).click())
      expect(save.disabled).toBe(true)
      const snapshot: OmpConfigSnapshot = retry
        ? {
            ...committedConfig,
            credentials: [
              ...committedConfig.credentials,
              { ...ompConfig.credentials[0], provider: "corrected-id" },
            ],
          }
        : committedConfig
      await act(async () => pending.resolve(saveResult(snapshot)))
      expect(onSaved).toHaveBeenCalledOnce()
      const after = container.querySelector<HTMLInputElement | HTMLSelectElement>(selector)!
      expect(name === "thinking" ? after.value : (after as HTMLInputElement).checked).toBe(
        name === "thinking" ? "high" : name !== "enabled",
      )
      expect(save.disabled).toBe(false)
      expect(saveSettingsBundleMock).toHaveBeenCalledTimes(retry ? 2 : 1)
      saveSettingsBundleMock.mockResolvedValueOnce(saveResult({ ...snapshot, [key]: value }))
      await act(async () => save.click())
      expect(saveSettingsBundleMock.mock.lastCall![0].ompConfig).toMatchObject({
        [key]: value,
        roles: {},
        customProviderUpserts: [],
        removedCustomProviders: [],
        operationalChanges: {},
      })
      expect(saveSettingsBundleMock.mock.lastCall![0].update).not.toHaveProperty("providerEnv")
      expect(save.disabled).toBe(true)
      expect(onSaved).toHaveBeenCalledTimes(2)
      expect(onError).toHaveBeenCalledTimes(retry ? 1 : 0)
    },
  )

  it.each(editableFields)(
    "keeps a pending reversal of the submitted %s value",
    async (name, section, selector, key, value) => {
      const pending = deferred<SettingsSavePayload>()
      saveSettingsBundleMock.mockReturnValueOnce(pending.promise)
      await renderPanel(runtime, settings, true, ompConfig)
      act(() => container.querySelector<HTMLButtonElement>(`#settings-tab-${section}`)!.click())
      const control = container.querySelector<HTMLInputElement | HTMLSelectElement>(selector)!
      if (name === "thinking") changeField(selector, "high")
      else act(() => (control as HTMLInputElement).click())
      const save = container.querySelector<HTMLButtonElement>(".settings-actions .primary")!
      act(() => save.click())
      expect(saveSettingsBundleMock.mock.lastCall![0].ompConfig[key]).toEqual(value)
      if (name === "thinking") changeField(selector, "medium")
      else act(() => (control as HTMLInputElement).click())
      await act(async () => pending.resolve(saveResult({ ...ompConfig, [key]: value })))
      expect(name === "thinking" ? control.value : (control as HTMLInputElement).checked).toBe(
        name === "thinking" ? "medium" : name === "enabled",
      )
      expect(save.disabled).toBe(false)
      saveSettingsBundleMock.mockResolvedValueOnce(saveResult(ompConfig))
      await act(async () => save.click())
      expect(saveSettingsBundleMock.mock.lastCall![0].ompConfig[key]).toEqual(
        name === "thinking" ? "medium" : name === "advisor" || name === "auto-resume" ? false : [],
      )
      expect(save.disabled).toBe(true)
    },
  )

  it("accepts committed values in untouched fields and clears an edit reverted to the submitted value", async () => {
    const pending = deferred<SettingsSavePayload>()
    saveSettingsBundleMock.mockReturnValueOnce(pending.promise)
    await renderPanel(runtime, settings, true, pendingConfig)
    changeModelDraft()
    const save = container.querySelector<HTMLButtonElement>(".settings-actions .primary")!
    act(() => save.click())
    expectAdvisorDraft(false)
    const advisor = container.querySelector<HTMLInputElement>(".settings-options input")!
    act(() => advisor.click())
    act(() => advisor.click())
    await act(async () =>
      pending.resolve(saveResult({ ...committedConfig, defaultThinkingLevel: "auto" })),
    )
    expect(advisor.checked).toBe(false)
    expect(container.querySelector<HTMLSelectElement>("#thinking-level")!.value).toBe("auto")
    expect(save.disabled).toBe(true)
    expect(saveSettingsBundleMock).toHaveBeenCalledOnce()
  })

  it("reconciles provider membership without discarding committed changes to another provider", async () => {
    const pending = deferred<SettingsSavePayload>()
    saveSettingsBundleMock.mockReturnValueOnce(pending.promise)
    await renderPanel(runtime, settings, true, { ...pendingConfig, proxyProviders: ["codex-lb"] })
    changeModelDraft()
    const save = container.querySelector<HTMLButtonElement>(".settings-actions .primary")!
    act(() => save.click())
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-providers")!.click())
    act(() => container.querySelector<HTMLInputElement>(".provider-enabled-toggle input")!.click())
    const snapshot = { ...committedConfig, proxyProviders: ["codex-lb", "openai"] }
    await act(async () => pending.resolve(saveResult(snapshot)))
    expect(
      [...container.querySelectorAll<HTMLInputElement>(".provider-enabled-toggle input")].map(
        (input) => input.checked,
      ),
    ).toEqual([false, true])
    expect(
      [...container.querySelectorAll<HTMLInputElement>(".provider-proxy-toggle input")].map(
        (input) => input.checked,
      ),
    ).toEqual([false, true])
    saveSettingsBundleMock.mockResolvedValueOnce(
      saveResult({ ...snapshot, disabledProviders: ["codex-lb"], proxyProviders: ["openai"] }),
    )
    await act(async () => save.click())
    expect(saveSettingsBundleMock.mock.lastCall![0].ompConfig).toMatchObject({
      disabledProviders: ["codex-lb"],
      proxyProviders: ["openai"],
      roles: {},
    })
    expect(save.disabled).toBe(true)
  })

  it.each(["before", "after"] as const)(
    "retains a later removal confirmed %s Save settles without replaying the submitted removal",
    async (when) => {
      const pending = deferred<SettingsSavePayload>()
      const confirmation = deferred<boolean>()
      confirmMock.mockReset().mockResolvedValueOnce(true).mockReturnValueOnce(confirmation.promise)
      saveSettingsBundleMock.mockReturnValueOnce(pending.promise)
      const snapshot = {
        ...ompConfig,
        credentials: [
          ...ompConfig.credentials,
          { ...ompConfig.credentials[0], provider: "second-custom" },
        ],
      }
      await renderPanel(runtime, settings, true, snapshot)
      act(() => container.querySelector<HTMLButtonElement>("#settings-tab-providers")!.click())
      await act(async () =>
        container.querySelector<HTMLButtonElement>(".provider-remove-button")!.click(),
      )
      const save = container.querySelector<HTMLButtonElement>(".settings-actions .primary")!
      act(() => save.click())
      act(() => container.querySelector<HTMLButtonElement>(".provider-remove-button")!.click())
      const committed = {
        ...snapshot,
        credentials: snapshot.credentials.filter(
          (credential) => credential.provider !== "codex-lb",
        ),
      }
      if (when === "before") await act(async () => confirmation.resolve(true))
      await act(async () => pending.resolve(saveResult(committed)))
      if (when === "after") await act(async () => confirmation.resolve(true))
      expect(container.querySelector(".provider-remove-button")).toBeNull()
      expect(save.disabled).toBe(false)
      saveSettingsBundleMock.mockResolvedValueOnce(
        saveResult({ ...committed, credentials: [ompConfig.credentials[1]] }),
      )
      await act(async () => save.click())
      expect(saveSettingsBundleMock.mock.lastCall![0].ompConfig.removedCustomProviders).toEqual([
        "second-custom",
      ])
      expect(save.disabled).toBe(true)
    },
  )

  it.each(["path", "version"])(
    "keeps pending drafts only for the same executable when Save changes its %s",
    async (change) => {
      const pending = deferred<SettingsSavePayload>()
      saveSettingsBundleMock.mockReturnValueOnce(pending.promise)
      await renderPanel(runtime, settings, true, pendingConfig)
      changeModelDraft()
      const save = container.querySelector<HTMLButtonElement>(".settings-actions .primary")!
      act(() => save.click())
      expectAdvisorDraft(false)
      act(() => container.querySelector<HTMLInputElement>(".settings-options input")!.click())
      const nextRuntime =
        change === "path"
          ? { ...runtime, ompExecutable: "synthetic-new-runtime.exe" }
          : { ...runtime, ompVersion: "19.8.15" }
      await act(async () => pending.resolve(saveResult(committedConfig, nextRuntime)))
      await renderPanel(nextRuntime, settings, true, committedConfig)
      expectAdvisorDraft(change === "version")
      expect(save.disabled).toBe(change === "path")
      expect(onSaved).toHaveBeenCalledOnce()
      expect(loadOmpConfigMock).not.toHaveBeenCalled()
    },
  )

  it("opens a cached role baseline as clean and editable in Strict Mode", async () => {
    const model = {
      provider: "catalog",
      id: "cached",
      selector: "catalog/cached",
      name: "Cached model",
      available: true,
      status: "ok",
      detail: null,
      thinking: [],
    }
    const snapshot = {
      ...ompConfig,
      models: [model],
      roles: [
        {
          role: "default",
          selector: model.selector,
          model,
          available: true,
          status: "ok",
          detail: null,
        },
      ],
      advisorEnabled: true,
      autoResume: true,
      defaultThinkingLevel: "high",
      modelFallbackEnabled: false,
      fallbackChains: { default: [model.selector] },
      proxyProviders: ["catalog"],
      disabledProviders: ["unused"],
    }
    loadOmpConfigMock.mockReturnValue(deferred<OmpConfigSnapshot>().promise)
    await renderPanel(runtime, settings, true, snapshot)
    expect(container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.disabled).toBe(
      true,
    )
    expectAdvisorDraft(true)
    act(() => container.querySelector<HTMLInputElement>(".settings-options input")!.click())
    expect(container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.disabled).toBe(
      false,
    )
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-models")!.click())
    const picker = container.querySelector<HTMLButtonElement>(".model-picker-trigger")!
    expect(picker.textContent).toContain("Cached model")
    act(() => picker.click())
    expect(container.querySelector(".model-picker-option")?.textContent).toContain("Cached model")
    expect(container.querySelector(".settings-loading-banner")).toBeNull()
  })

  it.each(["ru", "en"] as const)("keeps literal custom role labels in %s", (language) => {
    for (const name of ["__proto__", "constructor", "toString", "hasOwnProperty", "custom-role"])
      expect(roleLabel(language, name)).toBe(name)
    expect(roleLabel(language, "default")).toBe(t(language, "roleDefault"))
  })

  it.each(["__proto__", "constructor", "toString", "hasOwnProperty", "custom-role"])(
    "loads, edits and saves the literal role %s without inherited draft values",
    async (name) => {
      const role = { ...pendingConfig.roles[0], role: name }
      const snapshot = { ...ompConfig, roles: [role] }
      loadOmpConfigMock.mockResolvedValueOnce(snapshot)
      saveSettingsBundleMock.mockResolvedValue(
        saveResult({ ...snapshot, roles: [{ ...role, selector: savedRole }] }),
      )
      await renderPanel()
      const save = container.querySelector<HTMLButtonElement>(".settings-actions .primary")!
      expect(save.disabled).toBe(true)
      act(() => container.querySelector<HTMLButtonElement>("#settings-tab-models")!.click())
      const row = container.querySelector<HTMLElement>(`[data-role="${name}"]`)!
      expect(row.querySelector(".role-head strong")!.textContent).toBe(name)
      expect(row.querySelector(".model-picker-trigger")!.textContent).toContain(role.selector)
      act(() => row.querySelector<HTMLButtonElement>(".model-picker-trigger")!.click())
      changeField(`[data-role="${name}"] .model-picker-manual input`, savedRole)
      await act(async () => save.click())
      expect(saveSettingsBundleMock).toHaveBeenCalledTimes(1)
      expect(saveSettingsBundleMock.mock.lastCall![0].ompConfig.roles).toEqual({
        [name]: savedRole,
      })
      expect(row.querySelector(".model-picker-trigger")!.textContent).toContain(savedRole)
      expect(save.disabled).toBe(true)
      expect(onError).not.toHaveBeenCalled()
    },
  )

  it.each(["__proto__", "constructor", "toString", "hasOwnProperty", "custom-role"])(
    "refreshes a new literal role %s without making Settings dirty or losing a later draft",
    async (name) => {
      await renderPanel(runtime, settings, false, pendingConfig)
      const freshRole = { ...pendingConfig.roles[0], role: name, selector: "synthetic/fresh" }
      const refreshed = { ...pendingConfig, roles: [...pendingConfig.roles, freshRole] }
      refreshOmpConfigMock.mockResolvedValueOnce(refreshed)
      await act(async () =>
        container.querySelector<HTMLButtonElement>(".runtime-card button")!.click(),
      )
      const save = container.querySelector<HTMLButtonElement>(".settings-actions .primary")!
      expect(save.disabled).toBe(true)
      act(() => container.querySelector<HTMLButtonElement>("#settings-tab-models")!.click())
      const row = container.querySelector<HTMLElement>(`[data-role="${name}"]`)!
      expect(row.querySelector(".role-head strong")!.textContent).toBe(name)
      expect(row.querySelector(".model-picker-trigger")!.textContent).toContain("synthetic/fresh")
      changeModelDraft()
      saveSettingsBundleMock.mockResolvedValue(
        saveResult({ ...refreshed, roles: [committedConfig.roles[0], freshRole] }),
      )
      await act(async () => save.click())
      expect(saveSettingsBundleMock.mock.lastCall![0].ompConfig.roles).toEqual({
        default: savedRole,
      })
      expect(row.querySelector(".model-picker-trigger")!.textContent).toContain("synthetic/fresh")
      expect(save.disabled).toBe(true)
      expect(onError).not.toHaveBeenCalled()
    },
  )

  it("makes a discovered model selectable without replacing drafts edited during refresh", async () => {
    const oldModel = {
      provider: "catalog",
      id: "old",
      selector: "catalog/old",
      name: "Old model",
      available: true,
      status: "ok",
      detail: null,
      thinking: [],
    }
    const newModel = { ...oldModel, id: "new", selector: "catalog/new", name: "New model" }
    const initial = {
      ...ompConfig,
      models: [oldModel],
      roles: [
        {
          role: "default",
          selector: oldModel.selector,
          model: oldModel,
          available: true,
          status: "ok",
          detail: null,
        },
      ],
    }
    loadOmpConfigMock.mockResolvedValueOnce(initial)
    const refreshed = deferred<OmpConfigSnapshot>()
    refreshOmpConfigMock.mockReturnValueOnce(refreshed.promise)
    saveSettingsBundleMock.mockResolvedValue(saveResult(initial))
    await renderPanel()
    act(() => container.querySelector<HTMLButtonElement>(".runtime-card button")!.click())
    changeExecutable("draft-omp.exe")
    expectAdvisorDraft(false)
    act(() => container.querySelector<HTMLInputElement>(".settings-options input")!.click())
    await act(async () => refreshed.resolve({ ...initial, models: [oldModel, newModel] }))
    expectAdvisorDraft(true)
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-models")!.click())
    act(() => container.querySelector<HTMLButtonElement>(".model-picker-trigger")!.click())
    const newOption = [
      ...container.querySelectorAll<HTMLButtonElement>(".model-picker-option"),
    ].find((option) => option.textContent?.includes("New model"))!
    act(() => newOption.click())
    await act(async () =>
      container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.click(),
    )
    expect(saveSettingsBundleMock).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({ ompExecutable: "draft-omp.exe" }),
        ompConfig: expect.objectContaining({
          advisorEnabled: true,
          roles: { default: "catalog/new" },
        }),
      }),
    )
  })

  const searchableAgents = [
    {
      name: "reviewer",
      description: "Checks changes",
      source: "builtin",
      enabled: true,
      modelOverride: null,
      defaultModelSelectors: [],
    },
    {
      name: "Café-auditor",
      description: "Проверяет безопасность",
      source: "project",
      enabled: false,
      modelOverride: ["catalog/first", "catalog/second"],
      defaultModelSelectors: [],
    },
    {
      name: "writer",
      description: "Writes documentation",
      source: "configured",
      enabled: true,
      modelOverride: null,
      defaultModelSelectors: [],
    },
  ]
  const agentSnapshot = {
    ...ompConfig,
    agents: searchableAgents,
    agentSettingsSupported: true,
  }
  function agentRows() {
    const rows = container.querySelectorAll<HTMLElement>(".agent-row")
    return Array.from(rows, (row) => row.dataset.agent)
  }
  const agentSearchInput = () => container.querySelector<HTMLInputElement>("#task-agent-search")!
  function agentStatus() {
    return container.querySelector(".agent-search-controls [role=status]")?.textContent
  }
  function agentSaveButton() {
    return container.querySelector<HTMLButtonElement>(".settings-actions .primary")!
  }
  function agentCheckbox(name: string) {
    return container.querySelector<HTMLInputElement>(`[data-agent="${name}"] input`)!
  }
  function openAgentSection() {
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-models")!.click())
  }

  it.each(["ru", "en"] as const)(
    "searches agent names, descriptions and sources locally in %s",
    async (language) => {
      await renderPanel(runtime, { ...settings, language }, false, agentSnapshot)
      openAgentSection()
      expect(container.querySelector('label[for="task-agent-search"]')?.textContent).toBe(
        language === "ru"
          ? "Поиск по имени, описанию или источнику"
          : "Search names, descriptions or sources",
      )
      expect(agentRows()).toEqual(["reviewer", "Café-auditor", "writer"])
      for (const query of ["  CAFE\u0301  ", "БЕЗОПАСНОСТЬ", "PROJECT"]) {
        changeField("#task-agent-search", query)
        expect(agentRows()).toEqual(["Café-auditor"])
      }
      changeField("#task-agent-search", "catalog/first")
      expect(agentRows()).toEqual([])
      expect(agentStatus()).toBe(
        language === "ru"
          ? "В текущем снимке нет агентов, соответствующих запросу."
          : "No agents in this snapshot match the search.",
      )
      const clear = container.querySelector<HTMLButtonElement>(".agent-search-row button")!
      act(() => clear.click())
      expect(agentRows()).toEqual(["reviewer", "Café-auditor", "writer"])
      expect(document.activeElement).toBe(container.querySelector("#task-agent-search"))
      expect(clear.disabled).toBe(true)
      expect(agentSaveButton().disabled).toBe(true)
      expect(saveSettingsBundleMock).not.toHaveBeenCalled()
      expect(loadOmpConfigMock).not.toHaveBeenCalled()
      expect(refreshOmpConfigMock).not.toHaveBeenCalled()
    },
  )

  it("finds one agent in a larger snapshot without changing its order or selection", async () => {
    const agents = Array.from({ length: 100 }, (_, index) => ({
      ...searchableAgents[0],
      name: `agent-${index}`,
      description: index === 73 ? "Synthetic needle" : "Synthetic worker",
    }))
    await renderPanel(runtime, settings, false, { ...agentSnapshot, agents })
    openAgentSection()
    expect(agentRows()).toHaveLength(100)
    changeField("#task-agent-search", "needle")
    expect(agentRows()).toEqual(["agent-73"])
    expect(agentStatus()).toContain("1 / 100")
    changeField("#task-agent-search", "   ")
    expect(agentRows()).toEqual(agents.map((agent) => agent.name))
    expect(agentCheckbox("agent-73").checked).toBe(true)
    expect(saveSettingsBundleMock).not.toHaveBeenCalled()
  })

  it("saves hidden agent edits and retains the search after a failed save and retry", async () => {
    saveSettingsBundleMock.mockRejectedValueOnce(new Error("Synthetic save failure"))
    saveSettingsBundleMock.mockResolvedValueOnce(
      saveResult({
        ...agentSnapshot,
        agents: [
          { ...searchableAgents[0], enabled: false },
          { ...searchableAgents[1], modelOverride: null },
          searchableAgents[2],
        ],
      }),
    )
    await renderPanel(runtime, settings, false, agentSnapshot)
    openAgentSection()
    act(() => agentCheckbox("reviewer").click())
    changeField('[data-agent="Café-auditor"] .agent-model-mode select', "inherit")
    changeField("#task-agent-search", "writer")
    expect(agentRows()).toEqual(["writer"])
    expect(container.querySelector("#task-agent-search-help")?.textContent).toContain("скрытых")
    await act(async () => agentSaveButton().click())
    expect(agentSearchInput().value).toBe("writer")
    changeField("#task-agent-search", "reviewer")
    expect(agentCheckbox("reviewer").checked).toBe(false)
    changeField("#task-agent-search", "no matches")
    await act(async () => agentSaveButton().click())
    const expectedChanges = {
      reviewer: { enabled: false, expectedEnabled: true },
      "Café-auditor": {
        modelOverride: null,
        expectedModelOverride: ["catalog/first", "catalog/second"],
      },
    }
    expect(saveSettingsBundleMock).toHaveBeenCalledTimes(2)
    for (const [payload] of saveSettingsBundleMock.mock.calls) {
      expect(payload.ompConfig.agentChanges).toEqual(expectedChanges)
    }
    expect(agentSearchInput().value).toBe("no matches")
    act(() => container.querySelector<HTMLButtonElement>(".agent-search-row button")!.click())
    expect(agentCheckbox("reviewer").checked).toBe(false)
    const modeSelector = '[data-agent="Café-auditor"] .agent-model-mode select'
    expect(container.querySelector<HTMLSelectElement>(modeSelector)!.value).toBe("inherit")
    expect(agentSaveButton().disabled).toBe(true)
  })

  it("preserves the query and hidden drafts across a catalog refresh", async () => {
    const refreshed = deferred<OmpConfigSnapshot>()
    refreshOmpConfigMock.mockReturnValueOnce(refreshed.promise)
    await renderPanel(runtime, settings, false, agentSnapshot)
    openAgentSection()
    act(() => agentCheckbox("reviewer").click())
    changeField("#task-agent-search", "new agent")
    act(() => container.querySelector<HTMLButtonElement>(".runtime-card button")!.click())
    await act(async () =>
      refreshed.resolve({
        ...agentSnapshot,
        agents: [
          ...searchableAgents,
          { ...searchableAgents[0], name: "new agent", description: "New snapshot entry" },
        ],
      }),
    )
    expect(agentRows()).toEqual(["new agent"])
    expect(agentSearchInput().value).toBe("new agent")
    changeField("#task-agent-search", "reviewer")
    expect(agentCheckbox("reviewer").checked).toBe(false)
    expect(refreshOmpConfigMock).toHaveBeenCalledTimes(1)
    expect(saveSettingsBundleMock).not.toHaveBeenCalled()
  })

  it("distinguishes an empty snapshot and keeps unsupported agent controls disabled", async () => {
    await renderPanel(runtime, settings, false, { ...agentSnapshot, agentSettingsSupported: false })
    openAgentSection()
    changeField("#task-agent-search", "reviewer")
    expect(agentRows()).toEqual(["reviewer"])
    expect(container.querySelector(".agent-controls")?.hasAttribute("disabled")).toBe(true)
    await act(async () => root.unmount())
    root = createRoot(container)
    await renderPanel(runtime, settings, false, { ...agentSnapshot, agents: [] })
    openAgentSection()
    changeField("#task-agent-search", "missing")
    expect(agentStatus()).toBe("В этом снимке OMP нет доступных определений агентов.")
  })

  it("closes hidden pickers and resets search only after dismissal", async () => {
    await renderPanel(runtime, settings, false, agentSnapshot)
    openAgentSection()
    act(() =>
      container
        .querySelector<HTMLButtonElement>('[data-agent="Café-auditor"] .model-picker-trigger')!
        .click(),
    )
    expect(container.querySelector(".model-picker-panel")).not.toBeNull()
    changeField("#task-agent-search", "writer")
    changeField("#task-agent-search", "auditor")
    expect(container.querySelector(".model-picker-panel")).toBeNull()
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-general")!.click())
    openAgentSection()
    expect(agentSearchInput().value).toBe("auditor")
    act(() =>
      agentSearchInput().dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    )
    expect(container.querySelector('[role="alertdialog"]')).toBeNull()
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    await renderPanel(runtime, settings, false, agentSnapshot)
    openAgentSection()
    expect(agentSearchInput().value).toBe("")
    expect(agentRows()).toEqual(["reviewer", "Café-auditor", "writer"])
  })

  it("saves only changed agent fields without collapsing inherited or ordered overrides", async () => {
    const reviewer = {
      name: "reviewer",
      description: "Reviews code",
      source: "builtin",
      enabled: false,
      modelOverride: ["slow", "catalog/*"],
      defaultModelSelectors: ["slow"],
    }
    const security = {
      name: "security-reviewer",
      description: "Reviews security",
      source: "project",
      enabled: true,
      modelOverride: null,
      defaultModelSelectors: [],
    }
    const snapshot = { ...ompConfig, agents: [reviewer, security], agentSettingsSupported: true }
    saveSettingsBundleMock.mockResolvedValue(saveResult(snapshot))
    await renderPanel(runtime, settings, false, snapshot)
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-models")!.click())
    expect(container.querySelectorAll(".agent-row")).toHaveLength(2)
    const reviewerRow = container.querySelector<HTMLElement>('[data-agent="reviewer"]')!
    expect(reviewerRow.querySelectorAll(".model-picker-trigger")).toHaveLength(2)
    act(() => reviewerRow.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click())
    await act(async () =>
      container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.click(),
    )
    expect(saveSettingsBundleMock.mock.calls[0][0].ompConfig.agentChanges).toEqual({
      reviewer: { enabled: true, expectedEnabled: false },
    })
  })

  it.each(
    ["constructor", "__proto__", "toString", "hasOwnProperty"].flatMap((name) =>
      [null, [], ["catalog/slow", "catalog/fast"]].map((modelOverride) => ({
        name,
        modelOverride,
      })),
    ),
  )(
    "keeps agent $name with override $modelOverride independent of object properties",
    async ({ name, modelOverride }) => {
      const agent = {
        name,
        description: "Synthetic agent",
        source: "project",
        enabled: true,
        modelOverride,
        defaultModelSelectors: [],
      }
      const other = { ...agent, name: "ordinary-reviewer", modelOverride: null }
      const snapshot = { ...ompConfig, agents: [agent, other], agentSettingsSupported: true }
      const saved = { ...snapshot, agents: [{ ...agent, enabled: false }, other] }
      saveSettingsBundleMock
        .mockRejectedValueOnce(new Error("Synthetic Save failure"))
        .mockResolvedValue(saveResult(saved))
      await renderPanel(runtime, settings, true, snapshot)
      const save = container.querySelector<HTMLButtonElement>(".settings-actions .primary")!
      expect(save.disabled).toBe(true)
      act(() => container.querySelector<HTMLButtonElement>("#settings-tab-models")!.click())
      const row = container.querySelector<HTMLElement>(`[data-agent="${name}"]`)!
      const enabled = row.querySelector<HTMLInputElement>('input[type="checkbox"]')!
      const mode = row.querySelector<HTMLSelectElement>(".agent-model-mode select")!
      expect(enabled.checked).toBe(true)
      expect(mode.value).toBe(modelOverride === null ? "inherit" : "override")
      expect(row.querySelectorAll(".model-picker-trigger")).toHaveLength(modelOverride?.length ?? 0)
      act(() => enabled.click())
      expect(save.disabled).toBe(false)
      await act(async () => save.click())
      expect(onSaved).not.toHaveBeenCalled()
      expect(enabled.checked).toBe(false)
      expect(save.disabled).toBe(false)
      await act(async () => save.click())
      expect(saveSettingsBundleMock).toHaveBeenCalledTimes(2)
      for (const [request] of saveSettingsBundleMock.mock.calls) {
        const changes = request.ompConfig.agentChanges
        expect(Object.keys(changes)).toEqual([name])
        expect(JSON.parse(JSON.stringify(changes))).toEqual({
          [name]: { enabled: false, expectedEnabled: true },
        })
      }
      expect(onSaved).toHaveBeenCalledOnce()
      expect(save.disabled).toBe(true)
      expect(enabled.checked).toBe(false)
      expect(mode.value).toBe(modelOverride === null ? "inherit" : "override")
      expect(row.querySelectorAll(".model-picker-trigger")).toHaveLength(modelOverride?.length ?? 0)
      expect(
        container.querySelector<HTMLInputElement>(
          '[data-agent="ordinary-reviewer"] input[type="checkbox"]',
        )!.checked,
      ).toBe(true)
    },
  )

  it("configures agent models through the picker and clears overrides to inherit", async () => {
    const agent = {
      name: "security-reviewer",
      description: "Reviews security",
      source: "project",
      enabled: true,
      modelOverride: null,
      defaultModelSelectors: [],
    }
    const snapshot = {
      ...ompConfig,
      agents: [agent],
      agentSettingsSupported: true,
      roles: [
        {
          role: "default",
          selector: "catalog/main",
          model: null,
          available: true,
          status: "ok",
          detail: null,
        },
      ],
    }
    saveSettingsBundleMock.mockResolvedValue(saveResult(snapshot))
    await renderPanel(runtime, settings, false, snapshot)
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-models")!.click())
    changeField('[data-agent="security-reviewer"] .agent-model-mode select', "override")
    expect(
      container.querySelector('[data-agent="security-reviewer"] .model-picker-copy small')!
        .textContent,
    ).toBe("@default")
    act(() =>
      container
        .querySelector<HTMLButtonElement>('[data-agent="security-reviewer"] .model-picker-trigger')!
        .click(),
    )
    changeField('[data-agent="security-reviewer"] .model-picker-shortcuts select', "@default")
    expect(
      container.querySelector('[data-agent="security-reviewer"] .model-picker-panel'),
    ).toBeNull()
    act(() =>
      container
        .querySelector<HTMLButtonElement>('[data-agent="security-reviewer"] .model-picker-trigger')!
        .click(),
    )
    changeField(
      '[data-agent="security-reviewer"] .model-picker-manual input',
      "catalog/custom:high",
    )
    await act(async () =>
      container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.click(),
    )
    expect(saveSettingsBundleMock.mock.calls[0][0].ompConfig.agentChanges).toEqual({
      "security-reviewer": { modelOverride: ["catalog/custom:high"], expectedModelOverride: null },
    })
    const overridden = { ...snapshot, agents: [{ ...agent, modelOverride: ["slow", "catalog/*"] }] }
    await act(async () => root.unmount())
    root = createRoot(container)
    await renderPanel(runtime, settings, false, overridden)
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-models")!.click())
    changeField('[data-agent="security-reviewer"] .agent-model-mode select', "inherit")
    await act(async () =>
      container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.click(),
    )
    expect(saveSettingsBundleMock.mock.calls[1][0].ompConfig.agentChanges).toEqual({
      "security-reviewer": { modelOverride: null, expectedModelOverride: ["slow", "catalog/*"] },
    })
  })

  it("does not send model configuration for a preference-only save with agents", async () => {
    const snapshot = {
      ...ompConfig,
      agentSettingsSupported: true,
      agents: [
        {
          name: "reviewer",
          description: "Reviews code",
          source: "builtin",
          enabled: true,
          modelOverride: ["slow", "catalog/*"],
          defaultModelSelectors: ["slow"],
        },
      ],
    }
    saveSettingsBundleMock.mockResolvedValue(saveResult(snapshot))
    await renderPanel(runtime, settings, false, snapshot)
    changeField("#app-font-size", "20")
    await act(async () =>
      container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.click(),
    )
    expect(saveSettingsBundleMock.mock.calls[0][0].ompConfig).toBeNull()
  })

  it("keeps unsupported agent configuration read-only", async () => {
    const snapshot = {
      ...ompConfig,
      agents: [
        {
          name: "reviewer",
          description: "Reviews code",
          source: "builtin",
          enabled: true,
          modelOverride: ["slow"],
          defaultModelSelectors: ["slow"],
        },
      ],
    }
    await renderPanel(runtime, settings, false, snapshot)
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-models")!.click())
    expect(container.querySelector('[data-agent="reviewer"] input')!.matches(":disabled")).toBe(
      true,
    )
    expect(container.querySelector('[data-agent="reviewer"] select')!.matches(":disabled")).toBe(
      true,
    )
    expect(
      container
        .querySelector('[data-agent="reviewer"] .model-picker-trigger')!
        .matches(":disabled"),
    ).toBe(true)
    expect(container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.disabled).toBe(
      true,
    )
  })

  it("refreshes same-name definition metadata while retaining drafts and stale provenance", async () => {
    const definitionA = {
      sourceFile: "reviewer-a.md",
      observedAt: 1700000000000,
      contextCwd: "/synthetic/project-a",
      fields: {
        tools: { state: "empty", text: null },
        spawns: { state: "absent", text: null },
      },
    }
    const reviewer = {
      name: "reviewer",
      description: "Synthetic A",
      source: "project",
      enabled: false,
      modelOverride: ["catalog/old"],
      defaultModelSelectors: [],
      definition: definitionA,
    }
    const snapshot = {
      ...ompConfig,
      agents: [reviewer],
      agentSettingsSupported: true,
    }
    const refresh = deferred<OmpConfigSnapshot>()
    refreshOmpConfigMock.mockReturnValueOnce(refresh.promise)
    await renderPanel(runtime, settings, false, snapshot)
    act(() => container.querySelector<HTMLButtonElement>(".runtime-card button")!.click())
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-models")!.click())
    act(() =>
      container
        .querySelector<HTMLInputElement>('[data-agent="reviewer"] input[type="checkbox"]')!
        .click(),
    )
    act(() =>
      container
        .querySelector<HTMLButtonElement>('[data-agent="reviewer"] .model-picker-trigger')!
        .click(),
    )
    changeField('[data-agent="reviewer"] .model-picker-manual input', "catalog/draft")
    const definitionB = {
      ...definitionA,
      sourceFile: "reviewer-b.md",
      observedAt: 1700000060000,
      contextCwd: "/synthetic/project-b",
      fields: {
        tools: { state: "value", text: "read" },
        spawns: { state: "wildcard", text: "*" },
      },
    }
    await act(async () =>
      refresh.resolve({
        ...snapshot,
        agents: [{ ...reviewer, definition: definitionB }],
      }),
    )
    const passport = container.querySelector('[data-agent="reviewer"] .agent-definition-passport')!
    expect(passport.textContent).toContain("reviewer-b.md")
    expect(passport.textContent).toContain("/synthetic/project-b")
    expect(passport.textContent).not.toContain("reviewer-a.md")
    expect(passport.querySelector("time")!.getAttribute("datetime")).toBe(
      new Date(definitionB.observedAt).toISOString(),
    )
    expect(
      container.querySelector<HTMLInputElement>('[data-agent="reviewer"] input[type="checkbox"]')!
        .checked,
    ).toBe(true)
    expect(
      container.querySelector('[data-agent="reviewer"] .model-picker-trigger')!.textContent,
    ).toContain("catalog/draft")
    expect(saveSettingsBundleMock).not.toHaveBeenCalled()
    const missing = deferred<OmpConfigSnapshot>()
    refreshOmpConfigMock.mockReturnValueOnce(missing.promise)
    act(() => container.querySelector<HTMLButtonElement>(".runtime-card button")!.click())
    await act(async () => missing.resolve({ ...snapshot, agents: [] }))
    expect(passport.textContent).toContain("reviewer-b.md")
    expect(passport.querySelector("time")!.getAttribute("datetime")).toBe(
      new Date(definitionB.observedAt).toISOString(),
    )
    expect(saveSettingsBundleMock).not.toHaveBeenCalled()
  })

  it("merges discovered roles and agents while retaining model, agent and fallback drafts", async () => {
    const reviewer = {
      name: "reviewer",
      description: "Reviews code",
      source: "builtin",
      enabled: false,
      modelOverride: ["slow", "catalog/*"],
      defaultModelSelectors: ["slow"],
    }
    const role = {
      role: "default",
      selector: "catalog/main",
      model: null,
      available: true,
      status: "ok",
      detail: null,
    }
    const snapshot = {
      ...ompConfig,
      agents: [reviewer],
      agentSettingsSupported: true,
      roles: [role],
      fallbackChains: { default: ["catalog/first", "catalog/second"] },
    }
    const refresh = deferred<OmpConfigSnapshot>()
    refreshOmpConfigMock.mockReturnValueOnce(refresh.promise)
    saveSettingsBundleMock.mockResolvedValue(saveResult(snapshot))
    await renderPanel({ ...runtime, platform: "linux" }, settings, false, snapshot)
    act(() => container.querySelector<HTMLButtonElement>(".runtime-card button")!.click())
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-models")!.click())
    act(() =>
      container
        .querySelector<HTMLButtonElement>('[data-role="default"] .model-picker-trigger')!
        .click(),
    )
    changeField('[data-role="default"] .model-picker-manual input', "catalog/draft")
    act(() =>
      container
        .querySelector<HTMLInputElement>('[data-agent="reviewer"] input[type="checkbox"]')!
        .click(),
    )
    act(() =>
      container
        .querySelectorAll<HTMLButtonElement>('[data-agent="reviewer"] .model-picker-trigger')[1]
        .click(),
    )
    changeField('[data-agent="reviewer"] .model-picker-manual input', "catalog/agent-draft")
    const moveDown = container.querySelector<HTMLButtonElement>(
      ".fallback-entry-actions button:nth-child(2)",
    )!
    act(() => moveDown.click())
    changeField(".fallback-chain-key input", "custom-chain")
    await act(async () =>
      refresh.resolve({
        ...snapshot,
        roles: [role, { ...role, role: "extra-role", selector: "catalog/extra" }],
        agents: [
          { ...reviewer, enabled: true, modelOverride: ["other"] },
          { ...reviewer, name: "security-reviewer", modelOverride: null },
        ],
        fallbackChains: { default: ["catalog/external"] },
      }),
    )
    expect(container.querySelectorAll('[data-role="default"]')).toHaveLength(1)
    expect(container.querySelector('[data-role="extra-role"]')).not.toBeNull()
    expect(container.querySelector('[data-role="extra-role"] strong')!.textContent).toBe(
      "extra-role",
    )
    expect(container.querySelector('[data-agent="security-reviewer"]')).not.toBeNull()
    for (const section of [
      ".settings-models-section",
      ".model-context-editor",
      ".settings-fallbacks-section",
      ".settings-auxiliary-section",
    ]) {
      expect(container.querySelectorAll(`.settings-models-controls > ${section}`)).toHaveLength(1)
    }
    expect(container.querySelector<HTMLFieldSetElement>(".model-context-fields")?.disabled).toBe(
      true,
    )
    expect(
      container.querySelector<HTMLButtonElement>('[data-role="default"] .model-picker-trigger')!
        .textContent,
    ).toContain("catalog/draft")
    expect(
      container.querySelector<HTMLInputElement>('[data-agent="reviewer"] input[type="checkbox"]')!
        .checked,
    ).toBe(true)
    expect(
      container.querySelectorAll('[data-agent="reviewer"] .model-picker-trigger'),
    ).toHaveLength(2)
    await act(async () =>
      container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.click(),
    )
    expect(saveSettingsBundleMock.mock.calls[0][0].ompConfig).toEqual(
      expect.objectContaining({
        roles: { default: "catalog/draft" },
        agentChanges: {
          reviewer: {
            enabled: true,
            expectedEnabled: false,
            modelOverride: ["slow", "catalog/agent-draft"],
            expectedModelOverride: ["slow", "catalog/*"],
          },
        },
        fallbackChains: { "custom-chain": ["catalog/second", "catalog/first"] },
      }),
    )
  })

  it.each(["ru", "en", "zh"] as const)(
    "reports credential authorization errors rather than missing models in %s",
    async (language) => {
      const row = ompConfig.credentials[0]
      const model = {
        provider: "fireworks-nexus",
        id: "fixture-one",
        selector: "fireworks-nexus/fixture-one",
        name: "Fixture one",
        available: false,
        status: "auth-error",
        detail: null,
        thinking: [],
      }
      const snapshot: OmpConfigSnapshot = {
        ...ompConfig,
        models: [model, { ...model, id: "fixture-two", selector: "fireworks-nexus/fixture-two" }],
        credentials: [
          {
            ...row,
            provider: "fireworks-nexus",
            source: "omp",
            keyName: null,
            custom: false,
            modelCount: 2,
            status: "auth-error",
            available: false,
            baseUrl: null,
            api: null,
          },
          {
            ...row,
            provider: "fixture-missing",
            status: "missing",
            available: false,
            modelCount: 0,
          },
          {
            ...row,
            provider: "fixture-disabled",
            status: "disabled",
            available: false,
            modelCount: 0,
          },
          { ...row, provider: "fixture-unavailable", status: "unavailable", available: false },
          { ...row, provider: "fixture-exhausted", status: "exhausted", available: false },
          { ...row, provider: "fixture-ready" },
        ],
        disabledProviders: ["fixture-disabled"],
        accounts: [
          {
            ...ompConfig.accounts[0],
            provider: "fireworks-nexus",
            id: "expired",
            status: "disabled",
            configured: false,
            reporting: false,
            routingEligible: false,
            routingEvidence: "reported",
            statusReason: "credential disabled; sign in again",
            routes: [],
            limits: [],
            fetchedAt: null,
          },
        ],
      }
      await renderPanel({ ...runtime, language }, { ...settings, language }, false, snapshot)
      act(() => container.querySelector<HTMLButtonElement>("#settings-tab-providers")!.click())
      const rows = [...container.querySelectorAll<HTMLElement>(".provider-credential")]
      const card = (provider: string) =>
        rows.find(
          (item) =>
            item.querySelector(".provider-credential-main strong")?.textContent === provider,
        )!
      for (const [provider, status, label] of [
        ["fireworks-nexus", "auth-error", t(language, "statusAuthError")],
        ["fixture-missing", "missing", t(language, "credentialMissing")],
        ["fixture-disabled", "disabled", t(language, "providerDisabled")],
        ["fixture-unavailable", "unavailable", t(language, "statusUnavailable")],
        ["fixture-exhausted", "exhausted", t(language, "statusExhausted")],
        ["fixture-ready", "ready", t(language, "credentialReady")],
      ]) {
        expect(card(provider).querySelector(".credential-status")?.textContent).toBe(label)
        expect(
          card(provider)
            .querySelector(".credential-status")
            ?.classList.contains("is-" + status),
        ).toBe(true)
      }
      expect(card("fireworks-nexus").querySelector("small")?.textContent).toBe(
        t(language, "credentialModels").replace("{count}", "2"),
      )
      expect(
        card("fireworks-nexus").querySelector<HTMLInputElement>(".provider-enabled-toggle input")
          ?.checked,
      ).toBe(true)
      expect(
        card("fixture-disabled").querySelector<HTMLInputElement>(".provider-enabled-toggle input")
          ?.checked,
      ).toBe(false)
      const account = container.querySelector<HTMLDetailsElement>(
        '[data-testid="provider-account-expired"]',
      )!
      act(() => account.querySelector("summary")!.click())
      expect(account.querySelector("summary .credential-status")?.textContent).toBe(
        t(language, "accountStatusDisabled"),
      )
      expect(account.querySelector(".provider-account-status-reason")?.textContent).toBe(
        t(language, "accountReasonDisabled"),
      )
      expect(account.querySelector(".provider-account-health .is-ineligible")?.textContent).toBe(
        t(language, "accountRoutingIneligible"),
      )
      expect(
        container.querySelector<HTMLButtonElement>(".settings-actions .primary")?.disabled,
      ).toBe(true)
      expect(saveSettingsBundleMock).not.toHaveBeenCalled()
    },
  )

  it.each(["ru", "en", "zh"] as const)(
    "keeps an ordered role selector read-only and an ordinary model editable in %s",
    async (language) => {
      const model = {
        provider: "catalog",
        id: "one",
        selector: "catalog/one",
        name: "Fixture one",
        available: true,
        status: "ok",
        detail: null,
        thinking: ["low", "high"],
      }
      const alternate = { ...model, id: "two", selector: "catalog/two", name: "Fixture two" }
      const selector = "catalog/one:high,  catalog/two:low"
      const snapshot: OmpConfigSnapshot = {
        ...ompConfig,
        models: [model, alternate],
        roles: [
          {
            role: "default",
            selector,
            model: null,
            available: false,
            status: "runtime",
            detail: null,
          },
          {
            role: "smol",
            selector: model.selector,
            model,
            available: true,
            status: "ok",
            detail: null,
          },
        ],
      }
      const nextRuntime = { ...runtime, language }
      const nextSettings = { ...settings, language }
      saveSettingsBundleMock.mockResolvedValue(
        saveResult(
          {
            ...snapshot,
            roles: [
              snapshot.roles[0],
              { ...snapshot.roles[1], selector: alternate.selector, model: alternate },
            ],
          },
          nextRuntime,
          nextSettings,
        ),
      )
      await renderPanel(nextRuntime, nextSettings, false, snapshot)
      act(() => container.querySelector<HTMLButtonElement>("#settings-tab-models")!.click())
      const listedRole = container.querySelector<HTMLElement>('[data-role="default"]')!
      expect(listedRole.querySelector(".role-status")?.textContent).toBe(
        t(language, "modelSelectorRuntime"),
      )
      const list = listedRole.querySelector<HTMLElement>(".role-selector-list")!
      expect(list).not.toBeNull()
      expect(list.querySelector("code")?.textContent).toBe(selector)
      expect(list.getAttribute("aria-label")).toBe(t(language, "roleSelectorList"))
      expect(list.tabIndex).toBe(0)
      act(() => list.focus())
      expect(document.activeElement).toBe(list)
      expect(listedRole.querySelector(".role-health")?.textContent).toBe(
        t(language, "roleSelectorListHelp"),
      )
      expect(listedRole.querySelector("button, input, select, textarea")).toBeNull()
      const save = container.querySelector<HTMLButtonElement>(".settings-actions .primary")!
      expect(save.disabled).toBe(true)
      const ordinaryRole = container.querySelector<HTMLElement>('[data-role="smol"]')!
      expect(ordinaryRole.querySelector(".role-selector-list")).toBeNull()
      act(() => ordinaryRole.querySelector<HTMLButtonElement>(".model-picker-trigger")!.click())
      const option = [
        ...ordinaryRole.querySelectorAll<HTMLButtonElement>(".model-picker-option"),
      ].find((button) => button.querySelector("small")?.textContent === alternate.selector)!
      act(() => option.click())
      expect(save.disabled).toBe(false)
      await act(async () => save.click())
      expect(saveSettingsBundleMock).toHaveBeenCalledTimes(1)
      const request = saveSettingsBundleMock.mock.calls[0][0]
      expect(request.ompConfig.roles).toEqual({ smol: alternate.selector })
      expect(request.ompConfig.fallbackChains).toBeUndefined()
      expect(listedRole.querySelector(".role-selector-list code")?.textContent).toBe(selector)
      expect(save.disabled).toBe(true)
    },
  )

  it.each(["ru", "en", "zh"] as const)(
    "keeps explicit empty fallback rules unchanged during unrelated saves in %s",
    async (language) => {
      const snapshot: OmpConfigSnapshot = {
        ...ompConfig,
        roles: [
          {
            role: "default",
            selector: "catalog/one,catalog/two",
            model: null,
            available: false,
            status: "runtime",
            detail: null,
          },
        ],
        fallbackChains: { default: [], smol: ["catalog/one"] },
      }
      const nextRuntime = { ...runtime, language }
      const nextSettings = { ...settings, language }
      const changed = { ...snapshot, modelFallbackEnabled: false }
      saveSettingsBundleMock.mockResolvedValue(saveResult(changed, nextRuntime, nextSettings))
      await renderPanel(nextRuntime, nextSettings, false, snapshot)
      const save = container.querySelector<HTMLButtonElement>(".settings-actions .primary")!
      expect(save.disabled).toBe(true)
      act(() => container.querySelector<HTMLButtonElement>("#settings-tab-models")!.click())
      const empty = container.querySelector<HTMLElement>(".fallback-chain:first-child")!
      expect(empty.querySelector<HTMLInputElement>(".fallback-chain-key input")?.value).toBe(
        "default",
      )
      expect(empty.querySelector(".fallback-entry")).toBeNull()
      expect(empty.querySelector(".fallback-chain-label small")?.textContent).toBe(
        t(language, "fallbackEmptyChainHelp"),
      )
      expect(empty.querySelector<HTMLButtonElement>(".fallback-add-model")?.disabled).toBe(false)
      expect(empty.querySelector<HTMLButtonElement>(".fallback-chain-remove")?.disabled).toBe(false)
      act(() =>
        container
          .querySelector<HTMLInputElement>(".settings-fallbacks-section .settings-options input")!
          .click(),
      )
      expect(save.disabled).toBe(false)
      await act(async () => save.click())
      expect(saveSettingsBundleMock).toHaveBeenCalledTimes(1)
      const request = saveSettingsBundleMock.mock.calls[0][0].ompConfig
      expect(request.modelFallbackEnabled).toBe(false)
      expect(request.roles).toEqual({})
      expect(request.fallbackChains).toBeUndefined()
      expect(save.disabled).toBe(true)
    },
  )

  it.each(["ru", "en", "zh"] as const)(
    "serializes existing empty fallback rules but rejects blank selectors in %s",
    async (language) => {
      const snapshot: OmpConfigSnapshot = {
        ...ompConfig,
        fallbackChains: { default: [], smol: ["catalog/one"] },
      }
      const nextRuntime = { ...runtime, language }
      const nextSettings = { ...settings, language }
      const renamed = { ...snapshot, fallbackChains: { default: [], slow: ["catalog/one"] } }
      const completed = {
        ...snapshot,
        fallbackChains: { default: ["catalog/two"], slow: ["catalog/one"] },
      }
      saveSettingsBundleMock
        .mockResolvedValueOnce(saveResult(renamed, nextRuntime, nextSettings))
        .mockResolvedValueOnce(saveResult(completed, nextRuntime, nextSettings))
      await renderPanel(nextRuntime, nextSettings, false, snapshot)
      act(() => container.querySelector<HTMLButtonElement>("#settings-tab-models")!.click())
      const save = container.querySelector<HTMLButtonElement>(".settings-actions .primary")!
      changeField(".fallback-chain:nth-child(2) .fallback-chain-key input", "slow")
      await act(async () => save.click())
      expect(saveSettingsBundleMock).toHaveBeenCalledTimes(1)
      expect(saveSettingsBundleMock.mock.calls[0][0].ompConfig.fallbackChains).toEqual(
        renamed.fallbackChains,
      )
      expect(save.disabled).toBe(true)
      act(() =>
        container
          .querySelector<HTMLButtonElement>(".fallback-chain:first-child .fallback-add-model")!
          .click(),
      )
      const emptyDraft = container.querySelector<HTMLElement>(".fallback-chain:first-child")!
      expect(emptyDraft.querySelectorAll(".fallback-entry")).toHaveLength(1)
      expect(
        emptyDraft.querySelector<HTMLButtonElement>(".fallback-entry-actions button:nth-child(3)")
          ?.disabled,
      ).toBe(true)
      expect(save.disabled).toBe(false)
      await act(async () => save.click())
      expect(saveSettingsBundleMock).toHaveBeenCalledTimes(1)
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(
        t(language, "fallbackEmptyModelError"),
      )
      act(() => emptyDraft.querySelector<HTMLButtonElement>(".model-picker-trigger")!.click())
      changeField(".fallback-chain:first-child .model-picker-manual input", "catalog/two")
      await act(async () => save.click())
      expect(saveSettingsBundleMock).toHaveBeenCalledTimes(2)
      expect(saveSettingsBundleMock.mock.calls[1][0].ompConfig.fallbackChains).toEqual(
        completed.fallbackChains,
      )
      expect(save.disabled).toBe(true)
    },
  )

  it.each(["ru", "en"] as const)(
    "preserves an invalid literal fallback key for validation and correction in %s",
    async (language) => {
      const snapshot = {
        ...ompConfig,
        fallbackChains: { default: ["catalog/one", "catalog/two"], smol: ["catalog/three"] },
      }
      const nextSettings = { ...settings, language }
      saveSettingsBundleMock.mockRejectedValueOnce(new Error("Synthetic invalid fallback key"))
      await renderPanel(runtime, nextSettings, false, snapshot)
      act(() => container.querySelector<HTMLButtonElement>("#settings-tab-models")!.click())
      changeField(".fallback-chain-key input", "__proto__")
      const save = container.querySelector<HTMLButtonElement>(".settings-actions .primary")!
      expect(save.disabled).toBe(false)
      await act(async () => save.click())
      const request = saveSettingsBundleMock.mock.calls[0][0]
      expect(Object.hasOwn(request.ompConfig.fallbackChains, "__proto__")).toBe(true)
      expect(JSON.parse(JSON.stringify(request)).ompConfig.fallbackChains).toEqual({
        ["__proto__"]: ["catalog/one", "catalog/two"],
        smol: ["catalog/three"],
      })
      expect(onSaved).not.toHaveBeenCalled()
      expect(container.querySelector('[role="alert"]')!.textContent).toContain(
        "Synthetic invalid fallback key",
      )
      const keyInput = container.querySelector<HTMLInputElement>(".fallback-chain-key input")!
      expect(keyInput.value).toBe("__proto__")
      expect(save.disabled).toBe(false)

      const corrected = {
        ...snapshot,
        fallbackChains: { "catalog/main": ["catalog/one", "catalog/two"], smol: ["catalog/three"] },
      }
      saveSettingsBundleMock.mockResolvedValueOnce(saveResult(corrected, runtime, nextSettings))
      changeField(".fallback-chain-key input", "catalog/main")
      await act(async () => save.click())
      expect(saveSettingsBundleMock).toHaveBeenCalledTimes(2)
      expect(saveSettingsBundleMock.mock.calls[1][0].ompConfig.fallbackChains).toEqual(
        corrected.fallbackChains,
      )
      expect(onSaved).toHaveBeenCalledTimes(1)
      expect(save.disabled).toBe(true)
    },
  )

  it("rejects duplicate literal fallback keys before submitting a replacement map", async () => {
    const snapshot = {
      ...ompConfig,
      fallbackChains: { default: ["catalog/one"], smol: ["catalog/two"] },
    }
    await renderPanel(runtime, settings, false, snapshot)
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-models")!.click())
    changeField(".fallback-chain:nth-child(1) .fallback-chain-key input", "__proto__")
    changeField(".fallback-chain:nth-child(2) .fallback-chain-key input", " __proto__ ")
    await act(async () =>
      container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.click(),
    )
    expect(saveSettingsBundleMock).not.toHaveBeenCalled()
    expect(container.querySelector('[role="alert"]')!.textContent).toContain(
      "Модель или роль резервной цепочки не должна повторяться.",
    )
    expect(container.querySelectorAll(".fallback-chain")).toHaveLength(2)
  })

  it("adds and removes fallback chains and entries without saving discarded selectors", async () => {
    const snapshot = { ...ompConfig, fallbackChains: { default: ["catalog/one", "catalog/two"] } }
    saveSettingsBundleMock.mockResolvedValue(saveResult(snapshot))
    await renderPanel(runtime, settings, false, snapshot)
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-models")!.click())
    act(() => container.querySelector<HTMLButtonElement>(".fallback-add-model")!.click())
    expect(container.querySelectorAll(".fallback-entry")).toHaveLength(3)
    act(() =>
      container
        .querySelectorAll<HTMLButtonElement>(".fallback-entry-actions button:nth-child(3)")[2]
        .click(),
    )
    expect(container.querySelectorAll(".fallback-entry")).toHaveLength(2)
    act(() =>
      container
        .querySelector<HTMLButtonElement>(
          ".settings-fallbacks-section .settings-section-heading button",
        )!
        .click(),
    )
    expect(container.querySelectorAll(".fallback-chain")).toHaveLength(2)
    act(() => container.querySelectorAll<HTMLButtonElement>(".fallback-chain-remove")[1].click())
    expect(container.querySelectorAll(".fallback-chain")).toHaveLength(1)
    act(() =>
      container
        .querySelector<HTMLButtonElement>(".fallback-entry-actions button:nth-child(3)")!
        .click(),
    )
    await act(async () =>
      container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.click(),
    )
    expect(saveSettingsBundleMock.mock.calls[0][0].ompConfig.fallbackChains).toEqual({
      default: ["catalog/two"],
    })
  })

  it("offers catalog models matching each auxiliary role kind", async () => {
    const model = {
      provider: "catalog",
      id: "chat",
      selector: "catalog/chat",
      name: "Chat",
      available: true,
      status: "ok",
      detail: null,
      thinking: [],
      kind: "chat",
    }
    const image = { ...model, id: "image", selector: "catalog/image", name: "Image", kind: "image" }
    const speech = {
      ...model,
      id: "speech",
      selector: "catalog/speech",
      name: "Speech",
      kind: "tts",
    }
    const role = {
      role: "image",
      selector: image.selector,
      model: image,
      available: true,
      status: "ok",
      detail: null,
    }
    const snapshot = {
      ...ompConfig,
      models: [model, image, speech],
      roles: [
        { ...role, role: "default", selector: model.selector, model },
        role,
        { ...role, role: "speech", selector: speech.selector, model: speech },
      ],
    }
    await renderPanel(runtime, settings, false, snapshot)
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-models")!.click())
    for (const [name, selector] of [
      ["default", model.selector],
      ["image", image.selector],
      ["speech", speech.selector],
    ]) {
      act(() =>
        container
          .querySelector<HTMLButtonElement>(`[data-role="${name}"] .model-picker-trigger`)!
          .click(),
      )
      expect(
        [...container.querySelectorAll(".model-picker-option small")].map(
          (entry) => entry.textContent,
        ),
      ).toEqual([selector])
    }
  })

  it("preserves ordered agent selector arrays when editing a single entry", async () => {
    const snapshot = {
      ...ompConfig,
      agentSettingsSupported: true,
      agents: [
        {
          name: "reviewer",
          description: "Reviews code",
          source: "builtin",
          enabled: true,
          modelOverride: ["slow", "catalog/*"],
          defaultModelSelectors: ["slow"],
        },
      ],
    }
    saveSettingsBundleMock.mockResolvedValue(saveResult(snapshot))
    await renderPanel(runtime, settings, false, snapshot)
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-models")!.click())
    act(() =>
      container
        .querySelectorAll<HTMLButtonElement>('[data-agent="reviewer"] .model-picker-trigger')[1]
        .click(),
    )
    changeField('[data-agent="reviewer"] .model-picker-manual input', "catalog/updated")
    await act(async () =>
      container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.click(),
    )
    expect(saveSettingsBundleMock.mock.calls[0][0].ompConfig.agentChanges).toEqual({
      reviewer: {
        modelOverride: ["slow", "catalog/updated"],
        expectedModelOverride: ["slow", "catalog/*"],
      },
    })
  })

  it("drops old-runtime agent drafts and ignores the cancelled refresh", async () => {
    const agent = {
      name: "reviewer",
      description: "Reviews code",
      source: "builtin",
      enabled: false,
      modelOverride: null,
      defaultModelSelectors: ["slow"],
    }
    const snapshot = { ...ompConfig, agents: [agent], agentSettingsSupported: true }
    const refresh = deferred<OmpConfigSnapshot>()
    const fresh = deferred<OmpConfigSnapshot>()
    refreshOmpConfigMock.mockReturnValueOnce(refresh.promise)
    loadOmpConfigMock.mockReturnValueOnce(fresh.promise)
    await renderPanel(runtime, settings, false, snapshot)
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-models")!.click())
    act(() =>
      container
        .querySelector<HTMLInputElement>('[data-agent="reviewer"] input[type="checkbox"]')!
        .click(),
    )
    act(() => container.querySelector<HTMLButtonElement>(".runtime-card button")!.click())
    await renderPanel({ ...runtime, ompExecutable: "other-omp.exe" }, settings)
    await act(async () => fresh.resolve(snapshot))
    await act(async () => refresh.resolve({ ...snapshot, agents: [{ ...agent, enabled: true }] }))
    expect(
      container.querySelector<HTMLInputElement>('[data-agent="reviewer"] input[type="checkbox"]')!
        .checked,
    ).toBe(false)
    expect(container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.disabled).toBe(
      true,
    )
  })

  it("keeps the usable catalog and a dirty draft visible when refresh rejects", async () => {
    refreshOmpConfigMock.mockRejectedValueOnce(new Error("Catalog refresh failed"))
    await renderPanel()
    expectAdvisorDraft(false)
    act(() => container.querySelector<HTMLInputElement>(".settings-options input")!.click())
    await act(async () =>
      container.querySelector<HTMLButtonElement>(".runtime-card button")!.click(),
    )
    expectAdvisorDraft(true)
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Catalog refresh failed",
    )
    expect(container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.disabled).toBe(
      false,
    )
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-providers")!.click())
    expect(container.textContent).toContain("codex-lb")
  })

  it.each(["save", "refresh"] as const)(
    "keeps a structured %s failure visible locally without forwarding a duplicate generic error",
    async (operation) => {
      const failure = {
        code: "settings_unavailable",
        message: "Settings storage unavailable",
        details: "Fixture disk unavailable",
        settingsPath: "C:/fixture/settings.json",
        backupPath: null,
        failureStage: "read",
      }
      if (operation === "save") saveSettingsBundleMock.mockRejectedValueOnce(failure)
      else refreshOmpConfigMock.mockRejectedValueOnce(failure)
      await renderPanel()
      changeExecutable("draft-omp.exe")
      await act(async () =>
        container
          .querySelector<HTMLButtonElement>(
            operation === "save" ? ".settings-actions .primary" : ".runtime-card button",
          )!
          .click(),
      )
      expect(container.querySelector('[role="dialog"]')).not.toBeNull()
      expect(container.querySelector('[role="alert"]')).not.toBeNull()
      expect(container.querySelector<HTMLInputElement>("#omp-executable")!.value).toBe(
        "draft-omp.exe",
      )
      expect(
        container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.disabled,
      ).toBe(false)
      expect(onError).not.toHaveBeenCalled()
      expect(onSaved).not.toHaveBeenCalled()
    },
  )

  it.each(["resolve", "reject"] as const)(
    "keeps the post-save draft when the pre-save initial load later %ss",
    async (settlement) => {
      const initial = deferred<OmpConfigSnapshot>()
      const fresh = deferred<OmpConfigSnapshot>()
      loadOmpConfigMock.mockReturnValueOnce(initial.promise).mockReturnValueOnce(fresh.promise)
      const nextRuntime = { ...runtime, ompExecutable: "new-omp.exe" }
      const nextSettings = { ...settings, ompExecutable: "new-omp.exe" }
      const result = saveResult(null, nextRuntime, nextSettings)
      saveSettingsBundleMock.mockResolvedValue(result)
      await renderPanel()
      changeExecutable("new-omp.exe")
      const save = container.querySelector<HTMLButtonElement>(".settings-actions .primary")!
      expect(save.disabled).toBe(false)
      await act(async () => save.click())
      expect(saveSettingsBundleMock).toHaveBeenCalledWith(
        expect.objectContaining({ ompConfig: null }),
      )
      expect(onSaved).toHaveBeenCalledWith(result, undefined)
      await renderPanel(nextRuntime, nextSettings)
      await act(async () => fresh.resolve({ ...ompConfig, advisorEnabled: true }))
      expectAdvisorDraft(true)
      expect(save.disabled).toBe(true)

      await act(async () => {
        if (settlement === "resolve") initial.resolve(ompConfig)
        else initial.reject(new Error("obsolete initial load"))
      })
      expectAdvisorDraft(true)
      expect(save.disabled).toBe(true)
      expect(onError).not.toHaveBeenCalled()
      expect(container.querySelector(".settings-loading-banner")).toBeNull()
    },
  )

  it.each([
    "clean",
    "usage-warning",
    "cached",
    "cooldown",
    "diagnostics",
    "model-failure",
    "error",
  ] as const)(
    "reports a clean manual models refresh only when the catalog result is fresh: %s",
    async (result) => {
      const pending = deferred<OmpConfigSnapshot>()
      refreshOmpConfigMock.mockReturnValueOnce(pending.promise)
      await renderPanel()
      const feedback = () =>
        container.querySelector(".settings-model-refresh-feedback")?.textContent ?? ""
      expect(feedback()).toBe("")
      const button = container.querySelector<HTMLButtonElement>(".runtime-card button")!
      await act(async () => button.click())
      expect(feedback()).toBe("")
      const code = {
        clean: null,
        "usage-warning": "omp_usage_failed",
        cached: "omp_models_refresh_failed",
        cooldown: null,
        diagnostics: "omp_models_diagnostics",
        "model-failure": "omp_models_failed",
        error: null,
      }[result]
      await act(async () => {
        if (result === "error") pending.reject(new Error("Synthetic refresh failure"))
        else
          pending.resolve({
            ...ompConfig,
            modelCatalogRefreshed: result === "clean" || result === "usage-warning",
            warnings: code
              ? [
                  {
                    source: result === "usage-warning" ? "usage" : "models",
                    code,
                    message: "Synthetic warning",
                  },
                ]
              : [],
          })
      })
      const successful = result === "clean" || result === "usage-warning"
      expect(feedback()).toBe(successful ? "Список моделей обновлён" : "")
      expect(button.disabled).toBe(true)
    },
  )

  it("reloads an initial config cancelled by a failed save without losing the Desktop draft", async () => {
    const initial = deferred<OmpConfigSnapshot>()
    const replacement = deferred<OmpConfigSnapshot>()
    loadOmpConfigMock.mockReturnValueOnce(initial.promise).mockReturnValueOnce(replacement.promise)
    saveSettingsBundleMock.mockRejectedValue(new Error("Fixture save failed"))
    await renderPanel()
    changeExecutable("draft-omp.exe")
    await act(async () =>
      container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.click(),
    )
    expect(container.querySelector(".settings-save-error")).not.toBeNull()
    expect(container.querySelector(".settings-loading-banner")).not.toBeNull()
    await act(async () => replacement.resolve({ ...ompConfig, advisorEnabled: true }))
    await act(async () => initial.resolve(ompConfig))
    expectAdvisorDraft(true)
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-general")!.click())
    expect(container.querySelector<HTMLInputElement>("#omp-executable")!.value).toBe(
      "draft-omp.exe",
    )
    expect(container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.disabled).toBe(
      false,
    )
    expect(container.querySelector(".settings-save-error")).not.toBeNull()
    expect(container.querySelector(".settings-loading-banner")).toBeNull()
    expect(onSaved).not.toHaveBeenCalled()
  })

  it("does not replace a newer runtime load when an earlier save fails", async () => {
    const initial = deferred<OmpConfigSnapshot>()
    const replacement = deferred<OmpConfigSnapshot>()
    const save = deferred<SettingsSavePayload>()
    loadOmpConfigMock.mockReturnValueOnce(initial.promise).mockReturnValueOnce(replacement.promise)
    saveSettingsBundleMock.mockReturnValue(save.promise)
    await renderPanel()
    changeExecutable("draft-omp.exe")
    act(() => container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.click())
    await renderPanel({ ...runtime, ompVersion: "omp/19.0.0" })
    await act(async () => save.reject(new Error("Earlier save failed")))
    await act(async () => replacement.resolve({ ...ompConfig, advisorEnabled: true }))
    await act(async () => initial.resolve(ompConfig))
    expectAdvisorDraft(true)
    expect(container.querySelector(".settings-loading-banner")).toBeNull()
    expect(container.querySelector(".settings-save-error")).not.toBeNull()
    expect(onSaved).not.toHaveBeenCalled()
  })

  it.each(["resolve", "reject"] as const)(
    "keeps a returned save snapshot when a pending refresh later %ss",
    async (settlement) => {
      const refresh = deferred<OmpConfigSnapshot>()
      refreshOmpConfigMock.mockReturnValueOnce(refresh.promise)
      const result = saveResult({ ...ompConfig, advisorEnabled: true })
      saveSettingsBundleMock.mockResolvedValue(result)
      await renderPanel()
      expectAdvisorDraft(false)
      act(() => container.querySelector<HTMLInputElement>(".settings-options input")!.click())
      act(() => container.querySelector<HTMLButtonElement>(".runtime-card button")!.click())
      await act(async () =>
        container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.click(),
      )
      expect(onSaved).toHaveBeenCalledWith(result, undefined)
      expectAdvisorDraft(true)
      expect(
        container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.disabled,
      ).toBe(true)

      await act(async () => {
        if (settlement === "resolve") refresh.resolve(ompConfig)
        else refresh.reject(new Error("obsolete refresh"))
      })
      expectAdvisorDraft(true)
      expect(
        container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.disabled,
      ).toBe(true)
      expect(onError).not.toHaveBeenCalled()
    },
  )

  it.each(["initial", "refresh"] as const)(
    "ignores a rejected %s request after closing the panel",
    async (request) => {
      const pending = deferred<OmpConfigSnapshot>()
      if (request === "initial") loadOmpConfigMock.mockReturnValueOnce(pending.promise)
      else refreshOmpConfigMock.mockReturnValueOnce(pending.promise)
      await renderPanel()
      if (request === "refresh") {
        act(() => container.querySelector<HTMLButtonElement>(".runtime-card button")!.click())
      }
      act(() => container.querySelector<HTMLButtonElement>(".settings-header button")!.click())
      await act(async () => pending.reject(new Error("request completed after close")))
      expect(container.querySelector('[role="dialog"]')).toBeNull()
      expect(onError).not.toHaveBeenCalled()
    },
  )

  it.each(
    (["ru", "en"] as const).flatMap((language) =>
      [false, true].map((available) => [language, available] as const),
    ),
  )(
    "keeps an unsent custom provider when OMP config is unavailable (%s, runtime: %s)",
    async (language, available) => {
      const unavailable = { ...runtime, ompAvailable: available }
      loadOmpConfigMock.mockRejectedValue(new Error("Synthetic config unavailable"))
      await renderPanel(unavailable, { ...settings, language })
      onError.mockClear()
      act(() => container.querySelector<HTMLButtonElement>("#settings-tab-providers")!.click())
      const selectors = [
        ".custom-provider-form input",
        '.custom-provider-form input[placeholder="https://gateway.example.com/v1"]',
        ".custom-provider-form input[type=password]",
      ]
      const values = ["synthetic-provider", "https://fixture.example.test/v1", "synthetic-key"]
      selectors.forEach((selector, index) => changeField(selector, values[index]))
      const save = container.querySelector<HTMLButtonElement>(".settings-actions .primary")!
      expect(save.disabled).toBe(false)
      await act(async () => save.click())
      expect(saveSettingsBundleMock).not.toHaveBeenCalled()
      expect(onSaved).not.toHaveBeenCalled()
      expect(onError).toHaveBeenCalledOnce()
      expect(container.querySelector(".settings-save-error")?.textContent).toBe(
        onError.mock.lastCall![0],
      )
      expect(container.querySelector(".settings-save-status")?.textContent).toBe("")
      expect(
        selectors.map((selector) => container.querySelector<HTMLInputElement>(selector)!.value),
      ).toEqual(values)
      expect(container.textContent).not.toContain(values[2])
      expect(save.disabled).toBe(false)

      if (available) {
        // A later successful load does not submit the preserved draft by itself.
        await act(async () =>
          container.querySelector<HTMLButtonElement>(".runtime-card button")!.click(),
        )
        expect(saveSettingsBundleMock).not.toHaveBeenCalled()
        saveSettingsBundleMock.mockResolvedValueOnce(saveResult(ompConfig))
        await act(async () => save.click())
        expect(saveSettingsBundleMock.mock.lastCall![0].ompConfig.customProviderUpserts).toEqual([
          {
            provider: values[0],
            baseUrl: values[1],
            api: "openai-completions",
            apiKey: values[2],
          },
        ])
      } else {
        // Clearing the provider draft leaves ordinary Desktop recovery available.
        selectors.forEach((selector) => changeField(selector, ""))
        act(() => container.querySelector<HTMLButtonElement>("#settings-tab-general")!.click())
        changeExecutable("replacement-omp.exe")
        saveSettingsBundleMock.mockResolvedValueOnce(saveResult(null, unavailable))
        await act(async () => save.click())
        expect(saveSettingsBundleMock.mock.lastCall![0]).toMatchObject({
          update: { ompExecutable: "replacement-omp.exe" },
          ompConfig: null,
        })
      }
      expect(saveSettingsBundleMock).toHaveBeenCalledOnce()
      expect(onSaved).toHaveBeenCalledOnce()
      expect(container.querySelector(".settings-save-error")).toBeNull()
    },
  )

  function profileSnapshot(catalogProfile: string | null): OmpConfigSnapshot {
    return {
      ...ompConfig,
      resumeProfileScope: { profilesRoot: "/private/fixture/profiles", catalogProfile },
    }
  }

  function showProviders() {
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-providers")!.click())
  }

  function readCatalogProfile() {
    return container.querySelector(".provider-catalog-profile bdi")?.textContent
  }

  it.each([
    {
      language: "ru",
      theme: "dark",
      scope: profileSnapshot("Рабочий").resumeProfileScope,
      label: "Профиль последнего загруженного каталога OMP:",
      expected: "Рабочий",
    },
    {
      language: "en",
      theme: "light",
      scope: profileSnapshot("Team <img onerror=alert(1)> & QA").resumeProfileScope,
      label: "Profile of the last loaded OMP catalog:",
      expected: "Team <img onerror=alert(1)> & QA",
    },
    {
      language: "zh",
      theme: "system",
      scope: profileSnapshot(null).resumeProfileScope,
      label: "上次加载的 OMP 目录使用的配置档案：",
      expected: "默认",
    },
    { language: "en", theme: "dark", scope: undefined, expected: "Not determined" },
    { language: "en", theme: "dark", scope: null, expected: "Not determined" },
    {
      language: "en",
      theme: "dark",
      scope: profileSnapshot("C:\\Private\\Fixture").resumeProfileScope,
      expected: "Not determined",
    },
    {
      language: "en",
      theme: "dark",
      scope: profileSnapshot("/external/provider").resumeProfileScope,
      expected: "Not determined",
    },
  ] as const)(
    "reports only the confirmed profile of the loaded provider list: $expected ($language)",
    async ({ language, theme, scope, expected, ...fixture }) => {
      const current = { ...runtime, language, ompVersion: "omp/19.6.1" }
      await renderPanel(current, { ...settings, language, desktopTheme: theme }, false, {
        ...ompConfig,
        resumeProfileScope: scope,
      })
      expect(container.querySelector(".provider-catalog-profile")).toBeNull()
      showProviders()
      const profile = container.querySelector(".provider-catalog-profile")!
      expect(profile.getAttribute("role")).toBe("status")
      expect(profile.querySelector("img")).toBeNull()
      expect(profile.textContent).not.toContain("/private/fixture")
      expect(profile.textContent).not.toContain("C:\\Private\\Fixture")
      expect(profile.textContent).not.toContain("/external/provider")
      if ("label" in fixture) expect(profile.textContent).toContain(fixture.label)
      expect(readCatalogProfile()).toBe(expected)
      expect(loadOmpConfigMock).not.toHaveBeenCalled()
      expect(saveSettingsBundleMock).not.toHaveBeenCalled()
    },
  )

  it("waits for the initial provider profile and hides the name if OMP becomes unavailable", async () => {
    const initial = deferred<OmpConfigSnapshot>()
    loadOmpConfigMock.mockReturnValueOnce(initial.promise)
    const current = { ...runtime, ompVersion: "omp/19.6.1" }
    const en: AppSettings = { ...settings, language: "en" }
    await renderPanel(current, en)
    showProviders()
    expect(readCatalogProfile()).toBe("Not determined")
    await act(async () => initial.resolve(profileSnapshot("Initial profile")))
    expect(readCatalogProfile()).toBe("Initial profile")
    await renderPanel({ ...current, ompAvailable: false }, en)
    expect(readCatalogProfile()).toBe("Not determined")
    expect(loadOmpConfigMock).toHaveBeenCalledTimes(1)
    expect(saveSettingsBundleMock).not.toHaveBeenCalled()
  })

  it.each(["fresh", "cached", "error", "obsolete"] as const)(
    "keeps the provider profile aligned with the accepted catalog during a %s refresh",
    async (result) => {
      const refresh = deferred<OmpConfigSnapshot>()
      refreshOmpConfigMock.mockReturnValueOnce(refresh.promise)
      const current = { ...runtime, ompVersion: "omp/19.6.1" }
      const en: AppSettings = { ...settings, language: "en" }
      await renderPanel(current, en, false, profileSnapshot("First catalog"))
      showProviders()
      expect(readCatalogProfile()).toBe("First catalog")
      const account = container.querySelector<HTMLDetailsElement>(".provider-account")!
      act(() => account.querySelector<HTMLElement>("summary")!.click())
      expect(account.open).toBe(true)
      act(() => container.querySelector<HTMLButtonElement>(".runtime-card button")!.click())
      expect(readCatalogProfile()).toBe("Not determined")
      expect(container.querySelector(".provider-credential-list")?.textContent).toContain(
        "codex-lb",
      )
      if (result === "obsolete") {
        const newer = deferred<OmpConfigSnapshot>()
        loadOmpConfigMock.mockReturnValueOnce(newer.promise)
        await renderPanel({ ...current, ompExecutable: "replacement-omp.exe" }, en)
        expect(readCatalogProfile()).toBe("Not determined")
        await act(async () => newer.resolve(profileSnapshot("New runtime catalog")))
        await act(async () => refresh.resolve(profileSnapshot("Obsolete catalog")))
        expect(readCatalogProfile()).toBe("New runtime catalog")
      } else {
        const snapshot = profileSnapshot("Fresh catalog")
        if (result === "error") await act(async () => refresh.reject(new Error("Fixture failed")))
        else {
          await act(async () =>
            refresh.resolve({
              ...snapshot,
              credentials: [{ ...snapshot.credentials[0], provider: "fresh-fixture-provider" }],
              warnings:
                result === "cached"
                  ? [{ source: "models", code: "omp_models_refresh_failed", message: "Cached" }]
                  : [],
            }),
          )
        }
        expect(readCatalogProfile()).toBe(result === "fresh" ? "Fresh catalog" : "Not determined")
        expect(container.querySelector(".provider-credential-list")?.textContent).toContain(
          result === "error" ? "codex-lb" : "fresh-fixture-provider",
        )
        expect(container.querySelector(".provider-account")).toBe(account)
        expect(account.open).toBe(true)
      }
      expect(refreshOmpConfigMock).toHaveBeenCalledTimes(1)
      expect(saveSettingsBundleMock).not.toHaveBeenCalled()
    },
  )

  it("reopens the accepted provider profile after verified model metadata is published", async () => {
    const model: OmpConfigSnapshot["models"][number] = {
      provider: "fixture-b",
      id: "context",
      selector: "fixture-b/context",
      name: "Synthetic context model",
      kind: "chat",
      available: true,
      status: "ok",
      detail: null,
      thinking: [],
      contextWindow: 600_000,
      maxTokens: 16_000,
    }
    const acceptedCatalog = {
      ...profileSnapshot("Catalog B"),
      credentials: [{ ...ompConfig.credentials[0], provider: "fixture-b" }],
      models: [model],
    }
    const previousCatalog = profileSnapshot("Catalog A")
    const current: RuntimeInfo = { ...runtime, platform: "linux", ompVersion: "omp/19.6.1" }
    const en: AppSettings = { ...settings, language: "en" }
    const onConfigLoaded = vi.fn<(snapshot: OmpConfigSnapshot) => void>()
    refreshOmpConfigMock.mockResolvedValueOnce(acceptedCatalog)
    previewModelContextMock.mockResolvedValueOnce({
      ticket: "synthetic-ticket",
      selector: model.selector,
      currentWindow: 600_000,
      nextWindow: 500_000,
    })
    applyModelContextMock.mockResolvedValueOnce(500_000)
    await renderPanel(current, en, false, previousCatalog, onConfigLoaded)
    showProviders()
    expect(readCatalogProfile()).toBe("Catalog A")
    await act(async () =>
      container.querySelector<HTMLButtonElement>(".runtime-card button")!.click(),
    )
    expect(onConfigLoaded).toHaveBeenLastCalledWith(acceptedCatalog, current)
    expect(readCatalogProfile()).toBe("Catalog B")
    expect(container.querySelector(".provider-credential-list")?.textContent).toContain("fixture-b")

    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-models")!.click())
    const editorButton = (text: string) =>
      [...container.querySelectorAll<HTMLButtonElement>(".model-context-editor button")].find(
        (button) => button.textContent === text,
      )!
    act(() => editorButton("Context window for one model").click())
    changeField('.model-context-editor input[type="search"]', "context")
    act(() => {
      const field = container.querySelector<HTMLSelectElement>(".model-context-editor select")!
      field.value = model.selector
      field.dispatchEvent(new Event("change", { bubbles: true }))
    })
    changeField('.model-context-editor input[inputmode="numeric"]', "500000")
    await act(async () => editorButton("Preview reduction").click())
    await act(async () => editorButton("Apply to model").click())
    expect(applyModelContextMock).toHaveBeenCalledExactlyOnceWith("synthetic-ticket")
    expect(onConfigLoaded).toHaveBeenCalledTimes(2)
    const cached = onConfigLoaded.mock.lastCall![0]
    expect(cached.models[0].contextWindow).toBe(500_000)
    expect(cached.credentials).toEqual(acceptedCatalog.credentials)
    expect(cached.resumeProfileScope).toEqual(acceptedCatalog.resumeProfileScope)

    act(() => container.querySelector<HTMLButtonElement>(".settings-header button")!.click())
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    await renderPanel(current, en, false, cached, onConfigLoaded)
    showProviders()
    expect(readCatalogProfile()).toBe("Catalog B")
    expect(container.querySelector(".provider-credential-list")?.textContent).toContain("fixture-b")
    expect(loadOmpConfigMock).not.toHaveBeenCalled()
    expect(saveSettingsBundleMock).not.toHaveBeenCalled()
  })

  it.each(["omp_custom_provider_profile_read_only", "omp_agent_directory_failed"])(
    "displays provider information but disables file edits for %s",
    async (code) => {
      confirmMock.mockClear()
      loadOmpConfigMock.mockResolvedValue({
        ...ompConfig,
        resumeProfileScope:
          code === "omp_custom_provider_profile_read_only"
            ? profileSnapshot("Read-only profile").resumeProfileScope
            : null,
        warnings: [{ source: "providers", code, message: "Synthetic read-only profile" }],
      })
      await renderPanel()
      act(() => container.querySelector<HTMLButtonElement>("#settings-tab-providers")!.click())
      expect(container.querySelector(".provider-credential-list")?.textContent).toContain(
        "codex-lb",
      )
      expect(readCatalogProfile()).toBe(
        code === "omp_custom_provider_profile_read_only" ? "Read-only profile" : "не определён",
      )
      const remove = container.querySelector<HTMLButtonElement>(".provider-remove-button")!
      expect(remove.disabled).toBe(true)
      act(() => remove.click())
      expect(confirmMock).not.toHaveBeenCalled()
      const fields = Array.from(
        container.querySelectorAll<HTMLInputElement | HTMLSelectElement>(
          ".custom-provider-form input, .custom-provider-form select",
        ),
      )
      expect(fields).toHaveLength(4)
      expect(fields.every((field) => field.disabled)).toBe(true)
      expect(container.textContent).toContain("Synthetic read-only profile")
      expect(saveSettingsBundleMock).not.toHaveBeenCalled()
    },
  )

  it("restarts a pending config load without submitting the custom provider draft", async () => {
    const initial = deferred<OmpConfigSnapshot>()
    const retry = deferred<OmpConfigSnapshot>()
    loadOmpConfigMock.mockReturnValueOnce(initial.promise).mockReturnValueOnce(retry.promise)
    await renderPanel()
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-providers")!.click())
    changeField(".custom-provider-form input", "synthetic-provider")
    changeField(
      '.custom-provider-form input[placeholder="https://gateway.example.com/v1"]',
      "https://fixture.example.test/v1",
    )
    changeField(".custom-provider-form input[type=password]", "synthetic-key")
    const save = container.querySelector<HTMLButtonElement>(".settings-actions .primary")!
    await act(async () => save.click())
    expect(saveSettingsBundleMock).not.toHaveBeenCalled()
    expect(loadOmpConfigMock).toHaveBeenCalledTimes(2)
    await act(async () => initial.reject(new Error("Superseded initial load")))
    expect(onError).toHaveBeenCalledOnce()
    expect(container.querySelector(".settings-loading-banner")).not.toBeNull()
    await act(async () => retry.resolve(ompConfig))
    expect(saveSettingsBundleMock).not.toHaveBeenCalled()
    expect(container.querySelector<HTMLInputElement>(".custom-provider-form input")!.value).toBe(
      "synthetic-provider",
    )
    saveSettingsBundleMock.mockResolvedValueOnce(saveResult(ompConfig))
    await act(async () => save.click())
    expect(saveSettingsBundleMock).toHaveBeenCalledOnce()
    expect(saveSettingsBundleMock.mock.lastCall![0].ompConfig.customProviderUpserts).toHaveLength(1)
    expect(onSaved).toHaveBeenCalledOnce()
  })

  it("loads the returned runtime when Save makes OMP available", async () => {
    const unavailable = { ...runtime, ompAvailable: false, ompVersion: null }
    const fresh = deferred<OmpConfigSnapshot>()
    loadOmpConfigMock.mockReturnValueOnce(fresh.promise)
    const nextSettings = { ...settings, ompExecutable: "omp.exe" }
    const result = saveResult(null, runtime, nextSettings)
    saveSettingsBundleMock.mockResolvedValue(result)
    await renderPanel(unavailable)
    changeExecutable("omp.exe")
    await act(async () =>
      container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.click(),
    )
    expect(container.querySelector(".settings-loading-banner")).not.toBeNull()
    await renderPanel(runtime, nextSettings)
    await act(async () => fresh.resolve({ ...ompConfig, advisorEnabled: true }))
    expectAdvisorDraft(true)
    expect(container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.disabled).toBe(
      true,
    )
  })

  it("clears the old draft without reading when Save removes the runtime", async () => {
    loadOmpConfigMock.mockResolvedValue({ ...ompConfig, advisorEnabled: true })
    const refresh = deferred<OmpConfigSnapshot>()
    refreshOmpConfigMock.mockReturnValueOnce(refresh.promise)
    const unavailable = { ...runtime, ompAvailable: false, ompVersion: null }
    const nextSettings = { ...settings, ompExecutable: "missing-omp.exe" }
    saveSettingsBundleMock.mockResolvedValue(saveResult(null, unavailable, nextSettings))
    await renderPanel()
    changeExecutable("missing-omp.exe")
    act(() => container.querySelector<HTMLButtonElement>(".runtime-card button")!.click())
    await act(async () =>
      container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.click(),
    )
    await renderPanel(unavailable, nextSettings)
    await act(async () => refresh.resolve({ ...ompConfig, advisorEnabled: true }))
    expectAdvisorDraft(false)
    expect(container.querySelector(".runtime-card button")).toBeNull()
    expect(container.querySelector(".settings-loading-banner")).toBeNull()
    expect(loadOmpConfigMock).toHaveBeenCalledTimes(1)
    expect(onError).not.toHaveBeenCalled()
  })

  it.each([
    { ...runtime, ompExecutable: "replacement-omp.exe" },
    { ...runtime, ompVersion: "omp/19.0.0" },
  ])("discards the old runtime request on a runtime identity change: %j", async (nextRuntime) => {
    const initial = deferred<OmpConfigSnapshot>()
    const fresh = deferred<OmpConfigSnapshot>()
    loadOmpConfigMock.mockReturnValueOnce(initial.promise).mockReturnValueOnce(fresh.promise)
    await renderPanel()
    await renderPanel(nextRuntime)
    await act(async () => fresh.resolve({ ...ompConfig, advisorEnabled: true }))
    await act(async () => initial.resolve(ompConfig))
    expectAdvisorDraft(true)
    expect(onError).not.toHaveBeenCalled()
  })

  it("ignores the StrictMode cleanup request without hiding the replayed load", async () => {
    const initial = deferred<OmpConfigSnapshot>()
    const replayed = deferred<OmpConfigSnapshot>()
    loadOmpConfigMock.mockReturnValueOnce(initial.promise).mockReturnValueOnce(replayed.promise)
    await renderPanel(runtime, settings, true)
    await act(async () => initial.reject(new Error("discarded StrictMode request")))
    expect(container.querySelector(".settings-loading-banner")).not.toBeNull()
    expect(onError).not.toHaveBeenCalled()
    await act(async () => replayed.resolve({ ...ompConfig, advisorEnabled: true }))
    expectAdvisorDraft(true)
    expect(container.querySelector(".settings-loading-banner")).toBeNull()
  })

  it("keeps live catalog and newer drafts after preferences-only Save", async () => {
    const oldModel = {
      provider: "catalog",
      id: "old",
      selector: "catalog/old",
      name: "Old model",
      available: true,
      status: "ok",
      detail: null,
      thinking: [],
    }
    const newModel = { ...oldModel, id: "new", selector: "catalog/new", name: "New model" }
    const initial = {
      ...ompConfig,
      models: [oldModel],
      roles: [
        {
          role: "default",
          selector: oldModel.selector,
          model: oldModel,
          available: true,
          status: "ok",
          detail: null,
        },
      ],
    }
    const configured = { ...settings, providerEnvKeys: ["OPENAI_API_KEY"] }
    const fontStack = '"Cascadia Code", "Noto Sans Mono", Consolas, monospace'
    const savedSettings = { ...configured, appFontSize: 32, terminalFontFamily: fontStack }
    const pendingSave = deferred<SettingsSavePayload>()
    saveSettingsBundleMock.mockReturnValueOnce(pendingSave.promise)
    refreshOmpConfigMock.mockResolvedValueOnce({ ...initial, models: [oldModel, newModel] })
    await renderPanel(runtime, configured, false, initial)
    await act(async () =>
      container.querySelector<HTMLButtonElement>(".runtime-card button")!.click(),
    )
    changeField("#app-font-size", "32")
    expectAdvisorDraft(false)
    changeField("#terminal-font-family", fontStack)
    act(() => container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.click())
    const request = saveSettingsBundleMock.mock.lastCall![0]
    expect(request.update).not.toHaveProperty("providerEnv")
    expect(request.ompConfig).toBeNull()
    expect(request.update.terminalFontFamily).toBe(fontStack)
    expect(request.update.appFontSize).toBe(32)

    // A no-config result must not clear edits started after this preferences save.
    act(() => container.querySelector<HTMLInputElement>(".settings-options input")!.click())
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-providers")!.click())
    addKey("ANTHROPIC_API_KEY", "synthetic-new-key")
    await act(async () => pendingSave.resolve(saveResult(null, runtime, savedSettings)))
    await renderPanel(runtime, savedSettings, false, initial)
    expect(container.querySelectorAll(".provider-key-row")).toHaveLength(2)
    expectAdvisorDraft(true)
    expect(container.querySelector<HTMLInputElement>("#terminal-font-family")!.value).toBe(
      fontStack,
    )
    expect(container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.disabled).toBe(
      false,
    )
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-models")!.click())
    act(() => container.querySelector<HTMLButtonElement>(".model-picker-trigger")!.click())
    expect(
      [...container.querySelectorAll(".model-picker-option")].some((option) =>
        option.textContent?.includes("New model"),
      ),
    ).toBe(true)
    expect(loadOmpConfigMock).not.toHaveBeenCalled()
    expect(refreshOmpConfigMock).toHaveBeenCalledOnce()

    saveSettingsBundleMock.mockResolvedValueOnce(saveResult({ ...initial, advisorEnabled: true }))
    await act(async () =>
      container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.click(),
    )
    expect(saveSettingsBundleMock.mock.lastCall![0]).toEqual(
      expect.objectContaining({
        update: expect.objectContaining({
          providerEnv: { OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "synthetic-new-key" },
        }),
        ompConfig: expect.objectContaining({ advisorEnabled: true }),
      }),
    )
  })

  it.each(["replace", "add", "remove"] as const)(
    "keeps credential %s distinct from unchanged placeholders through failure and retry",
    async (mutation) => {
      const configured = { ...settings, providerEnvKeys: ["OPENAI_API_KEY", "KEEP_API_KEY"] }
      const expected =
        mutation === "replace"
          ? { OPENAI_API_KEY: "synthetic-replacement", KEEP_API_KEY: "" }
          : mutation === "add"
            ? { OPENAI_API_KEY: "", KEEP_API_KEY: "", NEW_API_KEY: "synthetic-addition" }
            : { KEEP_API_KEY: "" }
      const savedSettings = { ...configured, providerEnvKeys: Object.keys(expected) }
      saveSettingsBundleMock
        .mockRejectedValueOnce(new Error("Synthetic secret write failure"))
        .mockResolvedValueOnce(saveResult(ompConfig, runtime, savedSettings))
      await renderPanel(runtime, configured, false, ompConfig)
      act(() => container.querySelector<HTMLButtonElement>("#settings-tab-providers")!.click())
      if (mutation === "replace") addKey("OPENAI_API_KEY", "synthetic-replacement")
      else if (mutation === "add") addKey("NEW_API_KEY", "synthetic-addition")
      else {
        const row = [...container.querySelectorAll(".provider-key-row")].find(
          (node) => node.querySelector("code")?.textContent === "OPENAI_API_KEY",
        )!
        act(() => row.querySelector<HTMLButtonElement>("button")!.click())
      }
      const save = container.querySelector<HTMLButtonElement>(".settings-actions .primary")!
      await act(async () => save.click())
      expect(container.querySelector(".settings-save-error")).not.toBeNull()
      expect(save.disabled).toBe(false)
      expect(saveSettingsBundleMock.mock.lastCall![0].update.providerEnv).toEqual(expected)
      expect(saveSettingsBundleMock.mock.lastCall![0].ompConfig).toBeNull()
      await act(async () => save.click())
      expect(saveSettingsBundleMock.mock.lastCall![0].update.providerEnv).toEqual(expected)
      await renderPanel(runtime, savedSettings, false, ompConfig)
      expect(save.disabled).toBe(true)
      expect(
        [...container.querySelectorAll(".provider-key-row code")]
          .map((node) => node.textContent)
          .sort(),
      ).toEqual(Object.keys(expected).sort())
      expect(container.textContent).not.toContain("synthetic-replacement")
      expect(container.textContent).not.toContain("synthetic-addition")

      // The accepted values become blank keep-placeholders, not repeated writes.
      act(() => container.querySelector<HTMLButtonElement>("#settings-tab-general")!.click())
      changeField("#app-font-size", "20")
      saveSettingsBundleMock.mockResolvedValueOnce(
        saveResult(null, runtime, { ...savedSettings, appFontSize: 20 }),
      )
      await act(async () => save.click())
      expect(saveSettingsBundleMock.mock.lastCall![0].update).not.toHaveProperty("providerEnv")
      expect(saveSettingsBundleMock.mock.lastCall![0].ompConfig).toBeNull()
      expect(loadOmpConfigMock).not.toHaveBeenCalled()
    },
  )

  it.each(["constructor", "__proto__", "toString", "hasOwnProperty"])(
    "keeps saved credential name %s as a blank placeholder through failure and retry",
    async (key) => {
      const configured = { ...settings, providerEnvKeys: [key, "KEEP_API_KEY"] }
      const savedSettings = { ...configured, appFontSize: 20 }
      saveSettingsBundleMock
        .mockRejectedValueOnce(new Error("Synthetic secret write failure"))
        .mockResolvedValueOnce(saveResult(ompConfig, runtime, configured))
        .mockResolvedValueOnce(saveResult(null, runtime, savedSettings))
      await renderPanel(runtime, configured, false, ompConfig)
      const save = container.querySelector<HTMLButtonElement>(".settings-actions .primary")!
      expect(save.disabled).toBe(true)
      act(() => container.querySelector<HTMLButtonElement>("#settings-tab-providers")!.click())
      expect(
        [...container.querySelectorAll(".provider-key-row code")].map((node) => node.textContent),
      ).toContain(key)
      addKey(key, "synthetic-replacement")
      const expected = { [key]: "synthetic-replacement", KEEP_API_KEY: "" }
      await act(async () => save.click())
      expect(container.querySelector(".settings-save-error")).not.toBeNull()
      expect(save.disabled).toBe(false)
      expect(
        JSON.parse(JSON.stringify(saveSettingsBundleMock.mock.lastCall![0].update.providerEnv)),
      ).toEqual(expected)
      await act(async () => save.click())
      expect(save.disabled).toBe(true)
      expect(container.querySelector(".settings-save-error")).toBeNull()
      expect(container.textContent).not.toContain("synthetic-replacement")
      act(() => container.querySelector<HTMLButtonElement>("#settings-tab-general")!.click())
      changeField("#app-font-size", "20")
      await act(async () => save.click())
      expect(saveSettingsBundleMock.mock.lastCall![0].update).not.toHaveProperty("providerEnv")
      expect(saveSettingsBundleMock.mock.lastCall![0].ompConfig).toBeNull()
    },
  )

  it.each(["constructor", "__proto__", "toString", "hasOwnProperty"])(
    "keeps newly acknowledged credential name %s in an open panel's later save",
    async (key) => {
      const configured = { ...settings, providerEnvKeys: ["KEEP_API_KEY"] }
      const committed = { ...configured, providerEnvKeys: [...configured.providerEnvKeys, key] }
      await renderPanel(runtime, configured, false, ompConfig)
      act(() => container.querySelector<HTMLButtonElement>("#settings-tab-providers")!.click())
      addKey("NEW_API_KEY", "synthetic-newer")
      await renderPanel(runtime, committed, false, ompConfig)
      expect(
        [...container.querySelectorAll(".provider-key-row code")].map((node) => node.textContent),
      ).toContain(key)
      saveSettingsBundleMock.mockResolvedValueOnce(
        saveResult(ompConfig, runtime, {
          ...committed,
          providerEnvKeys: [...committed.providerEnvKeys, "NEW_API_KEY"],
        }),
      )
      await act(async () =>
        container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.click(),
      )
      expect(
        JSON.parse(JSON.stringify(saveSettingsBundleMock.mock.lastCall![0].update.providerEnv)),
      ).toEqual({ KEEP_API_KEY: "", [key]: "", NEW_API_KEY: "synthetic-newer" })
      expect(container.textContent).not.toContain("synthetic-newer")
    },
  )

  it.each(
    ["constructor", "__proto__", "toString", "hasOwnProperty"].flatMap((key) =>
      (["add", "replace", "remove"] as const).map((mutation) => ({ key, mutation })),
    ),
  )(
    "keeps a newer credential $mutation for $key after an older save",
    async ({ key, mutation }) => {
      const pending = deferred<SettingsSavePayload>()
      const configured = {
        ...settings,
        providerEnvKeys: mutation === "add" ? ["KEEP_API_KEY"] : ["KEEP_API_KEY", key],
      }
      saveSettingsBundleMock.mockReturnValueOnce(pending.promise)
      await renderPanel(runtime, configured, false, ompConfig)
      act(() => container.querySelector<HTMLButtonElement>("#settings-tab-providers")!.click())
      addKey("KEEP_API_KEY", "synthetic-submitted")
      const save = container.querySelector<HTMLButtonElement>(".settings-actions .primary")!
      act(() => save.click())
      expect(save.disabled).toBe(true)
      if (mutation === "remove") {
        const row = [...container.querySelectorAll(".provider-key-row")].find(
          (node) => node.querySelector("code")?.textContent === key,
        )!
        act(() => row.querySelector<HTMLButtonElement>("button")!.click())
      } else addKey(key, "synthetic-newer")
      await act(async () => pending.resolve(saveResult(ompConfig, runtime, configured)))
      expect(save.disabled).toBe(false)
      const expected =
        mutation === "remove"
          ? { KEEP_API_KEY: "" }
          : { KEEP_API_KEY: "", [key]: "synthetic-newer" }
      saveSettingsBundleMock.mockResolvedValueOnce(
        saveResult(ompConfig, runtime, { ...configured, providerEnvKeys: Object.keys(expected) }),
      )
      await act(async () => save.click())
      expect(
        JSON.parse(JSON.stringify(saveSettingsBundleMock.mock.lastCall![0].update.providerEnv)),
      ).toEqual(expected)
      expect(container.textContent).not.toContain("synthetic-newer")
      expect(container.textContent).not.toContain("synthetic-submitted")
    },
  )

  it("keeps newer config drafts after a verified credential-only save", async () => {
    const pending = deferred<SettingsSavePayload>()
    const savedSettings = { ...settings, providerEnvKeys: ["NEW_API_KEY"] }
    saveSettingsBundleMock.mockReturnValueOnce(pending.promise)
    await renderPanel(runtime, settings, false, ompConfig)
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-providers")!.click())
    addKey("NEW_API_KEY", "synthetic-key")
    act(() => container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.click())
    expect(saveSettingsBundleMock.mock.lastCall![0].ompConfig).toBeNull()
    expectAdvisorDraft(false)
    act(() => container.querySelector<HTMLInputElement>(".settings-options input")!.click())
    await act(async () => pending.resolve(saveResult(ompConfig, runtime, savedSettings)))
    await renderPanel(runtime, savedSettings, false, ompConfig)
    expectAdvisorDraft(true)
    expect(container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.disabled).toBe(
      false,
    )
    saveSettingsBundleMock.mockResolvedValueOnce(
      saveResult({ ...ompConfig, advisorEnabled: true }, runtime, savedSettings),
    )
    await act(async () =>
      container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.click(),
    )
    expect(saveSettingsBundleMock.mock.lastCall![0].update).not.toHaveProperty("providerEnv")
    expect(saveSettingsBundleMock.mock.lastCall![0].ompConfig.advisorEnabled).toBe(true)
  })

  it("verifies custom-provider removal without rewriting kept keys", async () => {
    confirmMock.mockReset().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    const configured = { ...settings, providerEnvKeys: ["KEEP_API_KEY"] }
    const savedSnapshot = {
      ...ompConfig,
      credentials: ompConfig.credentials.filter((credential) => credential.provider !== "codex-lb"),
    }
    saveSettingsBundleMock
      .mockRejectedValueOnce(new Error("Synthetic removal failure"))
      .mockResolvedValueOnce(saveResult(savedSnapshot, runtime, configured))
    await renderPanel(runtime, configured, false, ompConfig)
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-providers")!.click())
    const save = container.querySelector<HTMLButtonElement>(".settings-actions .primary")!
    await act(async () =>
      container.querySelector<HTMLButtonElement>(".provider-remove-button")!.click(),
    )
    expect(save.disabled).toBe(true)
    expect(container.querySelector(".provider-remove-button")).not.toBeNull()
    await act(async () =>
      container.querySelector<HTMLButtonElement>(".provider-remove-button")!.click(),
    )
    expect(container.querySelector(".provider-remove-button")).toBeNull()
    await act(async () => save.click())
    expect(saveSettingsBundleMock.mock.lastCall![0].ompConfig.removedCustomProviders).toEqual([
      "codex-lb",
    ])
    expect(saveSettingsBundleMock.mock.lastCall![0].update).not.toHaveProperty("providerEnv")
    expect(container.querySelector(".settings-save-error")).not.toBeNull()
    expect(save.disabled).toBe(false)
    await act(async () => save.click())
    expect(save.disabled).toBe(true)
    expect(
      [...container.querySelectorAll(".provider-credential-main strong")].map(
        (node) => node.textContent,
      ),
    ).toEqual(["openai"])
  })

  it.each(["ru", "en"] as const)(
    "reports provider-removal confirmation failures without changing the draft (%s)",
    async (language) => {
      confirmMock.mockReset()
      const configured = { ...settings, language }
      const snapshot = {
        ...ompConfig,
        proxyProviders: ["codex-lb"],
        disabledProviders: ["codex-lb"],
      }
      await renderPanel(runtime, configured, false, snapshot)
      act(() => container.querySelector<HTMLButtonElement>("#settings-tab-providers")!.click())
      const remove = container.querySelector<HTMLButtonElement>(".provider-remove-button")!
      const save = container.querySelector<HTMLButtonElement>(".settings-actions .primary")!
      for (const reason of [
        new Error("Synthetic provider dialog failure"),
        "Dialog unavailable",
        undefined,
      ]) {
        const pending = deferred<boolean>()
        confirmMock.mockReturnValueOnce(pending.promise)
        act(() => remove.click())
        await act(async () => pending.reject(reason))
        expect(onError).toHaveBeenLastCalledWith(
          reason instanceof Error
            ? reason.message
            : (reason ?? (language === "en" ? "Unknown error" : "Неизвестная ошибка")),
        )
        expect(container.querySelector(".provider-remove-button")).toBe(remove)
        expect(save.disabled).toBe(true)
        expect(saveSettingsBundleMock).not.toHaveBeenCalled()
        expect(onSaved).not.toHaveBeenCalled()
      }
      expect(onError).toHaveBeenCalledTimes(3)
      confirmMock.mockResolvedValueOnce(false)
      await act(async () => remove.click())
      expect(container.querySelector(".provider-remove-button")).toBe(remove)
      expect(save.disabled).toBe(true)
      confirmMock.mockResolvedValueOnce(true)
      await act(async () => remove.click())
      expect(confirmMock).toHaveBeenCalledTimes(5)
      expect(container.querySelector(".provider-remove-button")).toBeNull()
      expect(save.disabled).toBe(false)
      expect(saveSettingsBundleMock).not.toHaveBeenCalled()
      saveSettingsBundleMock.mockResolvedValueOnce(
        saveResult(
          {
            ...snapshot,
            credentials: snapshot.credentials.filter((item) => item.provider !== "codex-lb"),
            proxyProviders: [],
            disabledProviders: [],
          },
          runtime,
          configured,
        ),
      )
      await act(async () => save.click())
      expect(saveSettingsBundleMock).toHaveBeenCalledTimes(1)
      expect(saveSettingsBundleMock.mock.lastCall![0].ompConfig).toMatchObject({
        removedCustomProviders: ["codex-lb"],
        proxyProviders: [],
        disabledProviders: [],
      })
    },
  )

  it.each([null, 5])("preserves explicit operational reset against baseline %s", async (value) => {
    const snapshot: OmpConfigSnapshot = {
      ...ompConfig,
      operationalSettings: [
        {
          key: "retry.maxRetries",
          category: "retry",
          type: "number",
          description: "Synthetic retry limit",
          value,
          choices: [],
        },
      ],
    }
    saveSettingsBundleMock.mockResolvedValueOnce(saveResult(snapshot))
    await renderPanel(runtime, settings, false, snapshot)
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-operations")!.click())
    act(() =>
      container.querySelector<HTMLButtonElement>(".settings-operation-actions button")!.click(),
    )
    await act(async () =>
      container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.click(),
    )
    expect(saveSettingsBundleMock.mock.lastCall![0].ompConfig.operationalChanges).toEqual({
      "retry.maxRetries": { expectedValue: value, value: null, reset: true },
    })
    expect(saveSettingsBundleMock.mock.lastCall![0].update).not.toHaveProperty("providerEnv")
  })

  it.each([
    { choices: ["global", "project"], current: "global", selected: "project" },
    { choices: ["global", "project", "session"], current: "project", selected: "session" },
  ])(
    "saves only the advertised /models role storage policy: $selected",
    async ({ choices, current, selected }) => {
      const snapshot: OmpConfigSnapshot = {
        ...ompConfig,
        operationalSettings: [
          {
            key: "modelRoleStorage",
            type: "enum",
            category: "agent",
            value: current,
            choices,
            description: "",
          },
        ],
      }
      await renderPanel(runtime, { ...settings, language: "ru" }, false, snapshot)
      act(() => container.querySelector<HTMLButtonElement>("#settings-tab-operations")!.click())
      const field = container.querySelector<HTMLSelectElement>("#operation-modelRoleStorage")!
      expect(field.labels![0].textContent).toContain("/models")
      const help = container.querySelector("#operation-modelRoleStorage-description")!.textContent
      expect(help?.includes("переключение пресета не меняет стартовый пресет")).toBe(
        choices.includes("session"),
      )
      expect(field.value).toBe(current)
      expect([...field.options].map((o) => o.value)).toEqual(choices)
      expect([...field.options].find((o) => o.value === "project")?.text).toBe(
        "Выбирать проект или профиль",
      )
      expect(
        container.querySelector("#operation-modelRoleStorage-description")?.textContent,
      ).toContain("не меняет модель открытой сессии")
      expect(
        container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.disabled,
      ).toBe(true)
      changeField("#operation-modelRoleStorage", selected)
      expect(saveSettingsBundleMock).not.toHaveBeenCalled()
      saveSettingsBundleMock.mockResolvedValueOnce(saveResult(snapshot))
      await act(async () =>
        container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.click(),
      )
      const updated = saveSettingsBundleMock.mock.lastCall![0].ompConfig
      expect(updated.operationalChanges).toEqual({
        modelRoleStorage: { expectedValue: current, value: selected, reset: false },
      })
      expect(updated.roles).toEqual({})
    },
  )

  it.each(["ru", "en", "zh"] as const)(
    "explains where Enter goes while OMP is working; set and reset use runtime readback (%s)",
    async (language) => {
      const current = language === "en" ? "steer" : "aside"
      const other = current === "steer" ? "aside" : "steer"
      const configured = { ...settings, language }
      const snapshot = (value: string): OmpConfigSnapshot => ({
        ...ompConfig,
        operationalSettings: [
          {
            key: "steeringTarget",
            type: "enum",
            category: "agent",
            value,
            choices: ["steer", "aside"],
            description: "",
          },
        ],
      })
      const words = {
        ru: [
          "Во время работы",
          "Напрямую агенту",
          "В отдельный диалог",
          "только запросы, требующие действия",
        ],
        en: [
          "While OMP is working",
          "Directly to the agent",
          "To a side conversation",
          "only requests that need action",
        ],
        zh: ["OMP 工作时", "直接发给智能体", "发送到旁路对话", "只将需要执行的请求"],
      }[language]
      await renderPanel(runtime, configured, false, snapshot(current))
      act(() => container.querySelector<HTMLButtonElement>("#settings-tab-operations")!.click())
      changeField('.settings-operation-filters input[type="search"]', words[0])
      const selector = "#operation-steeringTarget"
      const field = container.querySelector<HTMLSelectElement>(selector)
      expect(field).not.toBeNull()
      expect(field!.labels![0].textContent).toContain("Enter")
      expect(field!.value).toBe(current)
      expect([...field!.options].map(({ value, text }) => [value, text])).toEqual([
        ["steer", words[1]],
        ["aside", words[2]],
      ])
      expect(container.querySelector(selector + "-description")?.textContent).toContain(words[3])
      const save = container.querySelector<HTMLButtonElement>(".settings-actions .primary")!
      expect(save.disabled).toBe(true)
      changeField(selector, other)
      expect(saveSettingsBundleMock).not.toHaveBeenCalled()
      saveSettingsBundleMock.mockResolvedValueOnce(saveResult(snapshot(other), runtime, configured))
      await act(async () => save.click())
      expect(saveSettingsBundleMock.mock.lastCall![0].ompConfig.operationalChanges).toEqual({
        steeringTarget: { expectedValue: current, value: other, reset: false },
      })
      expect(save.disabled).toBe(true)
      expect(field!.value).toBe(other)
      const reset = container.querySelector<HTMLButtonElement>(
        ".settings-operation-actions button",
      )!
      act(() => reset.click())
      // The runtime may return its default or a project override, even the previous value.
      const inherited = language === "zh" ? other : current
      saveSettingsBundleMock.mockResolvedValueOnce(
        saveResult(snapshot(inherited), runtime, configured),
      )
      await act(async () => save.click())
      expect(saveSettingsBundleMock.mock.lastCall![0].ompConfig.operationalChanges).toEqual({
        steeringTarget: { expectedValue: other, value: null, reset: true },
      })
      expect(field!.value).toBe(inherited)
      expect(save.disabled).toBe(true)
      expect(saveSettingsBundleMock).toHaveBeenCalledTimes(2)
    },
  )

  it("does not offer /models role storage on a runtime without that setting", async () => {
    await renderPanel(runtime, settings, false, { ...ompConfig, operationalSettings: [] })
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-operations")!.click())
    expect(container.querySelector("#operation-modelRoleStorage")).toBeNull()
    expect(saveSettingsBundleMock).not.toHaveBeenCalled()
  })

  it("finds localized OMP input confirmations and only saves the chosen control", async () => {
    const snapshot: OmpConfigSnapshot = {
      ...ompConfig,
      operationalSettings: [
        {
          key: "input.confirmClear",
          category: "terminal",
          type: "enum",
          description: "Synthetic original setting description",
          value: "off",
          choices: ["off", "double", "confirm"],
        },
        {
          key: "input.confirmInterrupt",
          category: "terminal",
          type: "boolean",
          description: "",
          value: false,
          choices: [],
        },
      ],
    }
    await renderPanel(runtime, { ...settings, language: "ru" }, false, snapshot)
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-operations")!.click())
    const field = container.querySelector<HTMLSelectElement>('[id="operation-input.confirmClear"]')!
    expect(field.labels?.[0]?.textContent).toContain("Очистка черновика")
    expect(field.labels?.[0]?.textContent).toContain("input.confirmClear")
    expect([...field.options].map((option) => [option.value, option.text])).toEqual([
      ["off", "Без подтверждения"],
      ["double", "Повторное нажатие"],
      ["confirm", "Запросить подтверждение"],
    ])
    expect(container.querySelector('[id="operation-input.confirmExit"]')).toBeNull()
    changeField('.settings-operation-filters input[type="search"]', "очистка черновика")
    expect(container.querySelectorAll(".settings-operation-row")).toHaveLength(1)
    expect(saveSettingsBundleMock).not.toHaveBeenCalled()
    const operations = container.querySelectorAll<HTMLButtonElement>(
      ".settings-operation-actions button",
    )
    const reset = operations[0]
    expect(reset.textContent).toBe("Сбросить в OMP")
    expect(reset.title).toContain("другого уровня настроек")
    expect(container.querySelector(".settings-operations")?.textContent).not.toContain(
      "Записывает значение по умолчанию",
    )
    act(() => reset.click())
    expect(container.querySelector(".settings-operation-effective")?.textContent).toContain(
      "Запланирован сброс в OMP",
    )
    expect(field.disabled).toBe(true)
    act(() =>
      container
        .querySelectorAll<HTMLButtonElement>(".settings-operation-actions button")[1]
        .click(),
    )
    changeField('[id="operation-input.confirmClear"]', "confirm")
    expect(saveSettingsBundleMock).not.toHaveBeenCalled()
    expect(container.querySelector("[class=settings-operation-effective]")?.textContent).toContain(
      "Без подтверждения",
    )
    saveSettingsBundleMock.mockResolvedValueOnce(saveResult(snapshot))
    await act(async () =>
      container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.click(),
    )
    expect(saveSettingsBundleMock.mock.lastCall![0].ompConfig.operationalChanges).toEqual({
      "input.confirmClear": { expectedValue: "off", value: "confirm", reset: false },
    })
  })

  it("seeds fresh drafts after switching away from a fully loaded runtime", async () => {
    await renderPanel()
    expectAdvisorDraft(false)
    loadOmpConfigMock.mockResolvedValueOnce({ ...ompConfig, advisorEnabled: true })
    await renderPanel({ ...runtime, ompExecutable: "new-runtime.exe" })
    expectAdvisorDraft(true)
    expect(container.querySelector<HTMLButtonElement>(".settings-actions .primary")!.disabled).toBe(
      true,
    )
  })
})

describe("SettingsPanel keyboard lifecycle", () => {
  let container: HTMLDivElement
  let trigger: HTMLButtonElement
  let root: Root

  beforeEach(() => {
    loadOmpConfigMock.mockReset()
    loadOmpConfigMock.mockResolvedValue(ompConfig)
    container = document.createElement("div")
    trigger = document.createElement("button")
    document.body.append(trigger, container)
    trigger.focus()
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    trigger.remove()
  })

  async function renderPanel(onClose = vi.fn()) {
    await act(async () => {
      root.render(
        <StrictMode>
          <SettingsPanel
            initialOmpConfig={null}
            onClose={onClose}
            onError={vi.fn()}
            onSaved={vi.fn()}
            runtime={runtime}
            settings={settings}
          />
        </StrictMode>,
      )
    })
  }

  function press(target: HTMLElement, key: string, init: KeyboardEventInit = {}) {
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key, ...init })
    act(() => target.dispatchEvent(event))
    return event
  }

  it("contains initial focus and wraps Tab around enabled, visible controls", async () => {
    await renderPanel()
    const panel = container.querySelector<HTMLElement>('[role="dialog"]')!
    const close = container.querySelector<HTMLButtonElement>(".settings-header button")!
    const cancel = container.querySelector<HTMLButtonElement>(".settings-actions .secondary")!
    const save = container.querySelector<HTMLButtonElement>(".settings-actions .primary")!
    expect(panel.contains(document.activeElement)).toBe(true)
    expect(save.disabled).toBe(true)

    close.focus()
    press(close, "Tab", { shiftKey: true })
    expect(document.activeElement).toBe(cancel)
    press(cancel, "Tab")
    expect(document.activeElement).toBe(close)

    container.querySelector<HTMLElement>(".settings-header")!.hidden = true
    cancel.focus()
    press(cancel, "Tab")
    const wrapped = document.activeElement
    expect(wrapped).not.toBe(cancel)
    expect(panel.contains(wrapped)).toBe(true)
    expect(wrapped?.matches(":disabled, [hidden], [tabindex='-1']")).toBe(false)
    press(document.activeElement as HTMLElement, "Tab", { shiftKey: true })
    expect(document.activeElement).toBe(cancel)
  })

  it("repairs removed section focus and includes newly enabled controls in the loop", async () => {
    await renderPanel()
    const panel = container.querySelector<HTMLElement>('[role="dialog"]')!
    const oldControl = container.querySelector<HTMLInputElement>(".settings-fields input")!
    oldControl.focus()
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-providers")!.click())
    expect(oldControl.isConnected).toBe(false)
    expect(panel.contains(document.activeElement)).toBe(true)

    act(() => container.querySelector<HTMLInputElement>(".provider-proxy-toggle input")!.click())
    const save = container.querySelector<HTMLButtonElement>(".settings-actions .primary")!
    const close = container.querySelector<HTMLButtonElement>(".settings-header button")!
    expect(save.disabled).toBe(false)
    close.focus()
    press(close, "Tab", { shiftKey: true })
    expect(document.activeElement).toBe(save)
    press(save, "Tab")
    expect(document.activeElement).toBe(close)
  })

  it("uses the current close callback and restores a live trigger after StrictMode cleanup", async () => {
    const previousClose = vi.fn()
    await renderPanel(previousClose)
    const control = container.querySelector<HTMLInputElement>(".settings-fields input")!
    control.focus()
    const currentClose = vi.fn(() => root.render(null))
    await renderPanel(currentClose)
    expect(document.activeElement).toBe(control)
    press(control, "Escape")
    expect(previousClose).not.toHaveBeenCalled()
    expect(currentClose).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(trigger)

    await renderPanel(currentClose)
    trigger.remove()
    press(container.querySelector<HTMLElement>('[role="dialog"]')!, "Escape")
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement).toBe(document.body)
  })

  it("lets the nested model picker consume Escape without closing settings", async () => {
    loadOmpConfigMock.mockResolvedValue({
      ...ompConfig,
      fallbackChains: { default: ["provider/model"] },
    })
    const onClose = vi.fn()
    await renderPanel(onClose)
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-models")!.click())
    const picker = container.querySelector<HTMLButtonElement>(".model-picker-trigger")!
    act(() => picker.click())
    const listbox = container.querySelector<HTMLElement>('[role="listbox"]')!
    listbox.focus()
    press(listbox, "Escape")
    expect(onClose).not.toHaveBeenCalled()
    expect(picker.getAttribute("aria-expanded")).toBe("false")
    expect(container.querySelector('[role="listbox"]')).toBeNull()
    expect(container.querySelector('[role="dialog"]')!.contains(document.activeElement)).toBe(true)
    picker.focus()
    press(picker, "Escape")
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it("leaves select navigation, composition and stopped child events to their controls", async () => {
    const onClose = vi.fn()
    await renderPanel(onClose)
    const select = container.querySelector<HTMLSelectElement>("select")!
    select.focus()
    expect(press(select, "ArrowDown").defaultPrevented).toBe(false)
    expect(press(select, "Escape").defaultPrevented).toBe(false)
    expect(document.activeElement).toBe(select)

    const input = container.querySelector<HTMLInputElement>(".settings-fields input")!
    input.focus()
    expect(press(input, "Escape", { isComposing: true }).defaultPrevented).toBe(false)
    expect(press(input, "Escape", { keyCode: 229 }).defaultPrevented).toBe(false)
    expect(press(input, "Enter").defaultPrevented).toBe(false)
    const stopEscape = (event: KeyboardEvent) => event.stopPropagation()
    input.addEventListener("keydown", stopEscape)
    press(input, "Escape")
    input.removeEventListener("keydown", stopEscape)
    expect(onClose).not.toHaveBeenCalled()
    press(input, "Escape")
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe("unsaved dismissal guard", () => {
  let host: HTMLDivElement
  let root: Root
  let closed: Mock
  let saved: Mock
  let noticed: Mock
  async function mount(nextSettings = settings) {
    await act(async () =>
      root.render(
        <SettingsPanel
          settings={nextSettings}
          runtime={runtime}
          initialOmpConfig={ompConfig}
          onClose={closed}
          onSaved={saved}
          onNotice={noticed}
          onError={vi.fn()}
        />,
      ),
    )
  }
  function edit(selector = "#omp-executable", value = "synthetic-custom-omp") {
    act(() => {
      const input = host.querySelector<HTMLInputElement>(selector)!
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
  }
  function press(target: Element, key: string, extra: KeyboardEventInit = {}) {
    act(() =>
      target.dispatchEvent(
        new KeyboardEvent("keydown", {
          key,
          bubbles: true,
          cancelable: true,
          ...extra,
        }),
      ),
    )
  }
  const dialog = () => host.querySelector<HTMLElement>('[role="alertdialog"]')
  const input = () => host.querySelector<HTMLInputElement>("#omp-executable")!
  async function dismiss(route: string) {
    await act(async () => {
      if (route === "backdrop")
        host
          .querySelector(".settings-backdrop")!
          .dispatchEvent(new MouseEvent("mousedown", { bubbles: true }))
      if (route === "header")
        host.querySelector<HTMLButtonElement>(".settings-header button")!.click()
      if (route === "escape")
        input().dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            bubbles: true,
            cancelable: true,
          }),
        )
    })
  }
  beforeEach(async () => {
    confirmMock.mockReset()
    loadOmpConfigMock.mockReset().mockResolvedValue(ompConfig)
    saveSettingsBundleMock.mockReset()
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    closed = vi.fn(() => root.render(null))
    saved = vi.fn()
    noticed = vi.fn()
    await mount()
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })
  it.each([false, true])(
    "does not treat an added key name as unsaved; next new name=%s",
    async (newName) => {
      act(() => host.querySelector<HTMLButtonElement>("#settings-tab-providers")!.click())
      edit(".provider-add-row input:first-child", "CUSTOM_SYNTHETIC_KEY")
      edit(".provider-add-row input[type=password]", "synthetic-value")
      act(() => host.querySelector<HTMLButtonElement>(".provider-add-row button")!.click())
      const nextSettings = { ...settings, providerEnvKeys: ["CUSTOM_SYNTHETIC_KEY"] }
      saveSettingsBundleMock.mockResolvedValue({
        bootstrap: {
          settings: nextSettings,
          runtime,
          workspaces: [],
          sessions: [],
          sessionWarnings: [],
        },
        ompConfig,
      })
      await act(async () =>
        host.querySelector<HTMLButtonElement>(".settings-actions .primary")!.click(),
      )
      await mount(nextSettings)
      expect(host.querySelector<HTMLButtonElement>(".settings-actions .primary")!.disabled).toBe(
        true,
      )
      if (newName) edit(".provider-add-row input:first-child", "ANOTHER_SYNTHETIC_KEY")
      await dismiss("header")
      if (newName) {
        expect(dialog()).not.toBeNull()
        expect(closed).not.toHaveBeenCalled()
      } else {
        expect(dialog()).toBeNull()
        expect(closed).toHaveBeenCalledTimes(1)
      }
    },
  )
  it.each(["discard", "keep-cancel", "keep-discard"] as const)(
    "restores the original external opener after %s",
    async (route) => {
      act(() => root.unmount())
      const opener = document.createElement("button")
      document.body.append(opener)
      opener.focus()
      root = createRoot(host)
      await mount()
      edit()
      await dismiss("escape")
      if (route !== "discard") {
        await act(async () => dialog()!.querySelector<HTMLButtonElement>(".primary")!.click())
        if (route === "keep-cancel") {
          await act(async () =>
            host
              .querySelector<HTMLButtonElement>(
                '.settings-panel[role="dialog"] .settings-actions .secondary',
              )!
              .click(),
          )
        } else {
          await dismiss("escape")
        }
      }
      if (route !== "keep-cancel") {
        await act(async () => dialog()!.querySelector<HTMLButtonElement>(".secondary")!.click())
      }
      expect(document.activeElement).toBe(opener)
      opener.remove()
    },
  )
  for (const route of ["backdrop", "header", "escape"]) {
    it(`keeps dirty draft after accidental ${route} until explicit discard`, async () => {
      edit()
      input().focus()
      await dismiss(route)
      expect(closed).not.toHaveBeenCalled()
      expect(dialog()).not.toBeNull()
      expect(document.activeElement?.textContent).toBe("Продолжить редактирование")
      expect(host.querySelector<HTMLElement>('.settings-panel[role="dialog"]')!.style.display).toBe(
        "none",
      )
      expect(host.querySelector('.settings-panel[role="dialog"]')?.hasAttribute("inert")).toBe(true)
      expect(confirmMock).not.toHaveBeenCalled()
      expect(saveSettingsBundleMock).not.toHaveBeenCalled()
      await act(async () => dialog()!.querySelector<HTMLButtonElement>(".primary")!.click())
      expect(dialog()).toBeNull()
      expect(input().value).toBe("synthetic-custom-omp")
      expect(document.activeElement).toBe(input())
      await dismiss(route)
      await act(async () => dialog()!.querySelector<HTMLButtonElement>(".secondary")!.click())
      expect(closed).toHaveBeenCalledTimes(1)
      expect(saveSettingsBundleMock).not.toHaveBeenCalled()
      await mount()
      expect(input().value).toBe(settings.ompExecutable ?? "")
    })
  }
  it("uses Escape/backdrop as Keep editing and traps confirmation focus", async () => {
    edit()
    input().focus()
    await dismiss("escape")
    const keep = dialog()!.querySelector<HTMLButtonElement>(".primary")!
    const discard = dialog()!.querySelector<HTMLButtonElement>(".secondary")!
    press(keep, "Tab", { shiftKey: true })
    expect(document.activeElement).toBe(discard)
    press(discard, "Tab")
    expect(document.activeElement).toBe(keep)
    press(keep, "Escape")
    expect(dialog()).toBeNull()
    expect(closed).not.toHaveBeenCalled()
    await dismiss("header")
    await act(async () =>
      dialog()!.parentElement!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })),
    )
    expect(dialog()).toBeNull()
    expect(input().value).toBe("synthetic-custom-omp")
  })
  it("leaves section navigation and nested select/IME Escape owned by their controls", async () => {
    edit()
    await act(async () => host.querySelector<HTMLButtonElement>("#settings-tab-behavior")!.click())
    await act(async () => host.querySelector<HTMLButtonElement>("#settings-tab-general")!.click())
    expect(input().value).toBe("synthetic-custom-omp")
    press(host.querySelector("select")!, "Escape")
    press(input(), "Escape", { isComposing: true })
    press(input(), "Escape", { keyCode: 229 })
    expect(dialog()).toBeNull()
    expect(closed).not.toHaveBeenCalled()
  })
  it("closes clean and harmless normalized whitespace without confirmation", async () => {
    edit("#omp-executable", "  ")
    await dismiss("header")
    expect(closed).toHaveBeenCalledTimes(1)
    expect(dialog()).toBeNull()
  })
  it("preserves explicit Cancel as intentional discard", async () => {
    edit()
    await act(async () =>
      host.querySelector<HTMLButtonElement>(".settings-actions .secondary")!.click(),
    )
    expect(closed).toHaveBeenCalledTimes(1)
    expect(dialog()).toBeNull()
    expect(saveSettingsBundleMock).not.toHaveBeenCalled()
  })
  it("protects unadded provider key input without enabling or sending Save", async () => {
    await act(async () => host.querySelector<HTMLButtonElement>("#settings-tab-providers")!.click())
    edit(".provider-add-row input[type=password]", "synthetic-only-key")
    expect(host.querySelector<HTMLButtonElement>(".settings-actions .primary")!.disabled).toBe(true)
    await dismiss("header")
    expect(dialog()).not.toBeNull()
    expect(closed).not.toHaveBeenCalled()
    expect(saveSettingsBundleMock).not.toHaveBeenCalled()
    expect(dialog()!.textContent).not.toContain("synthetic-only-key")
  })
  it("protects a custom key name draft before Add", async () => {
    await act(async () => host.querySelector<HTMLButtonElement>("#settings-tab-providers")!.click())
    edit(".provider-add-row input:first-child", "CUSTOM_SYNTHETIC_KEY")
    await dismiss("header")
    expect(dialog()).not.toBeNull()
  })
  it("blocks accidental close during pending Save without queuing dismissal", async () => {
    let resolve!: (v: SettingsSavePayload) => void
    saveSettingsBundleMock.mockImplementation(
      () =>
        new Promise<SettingsSavePayload>((r) => {
          resolve = r
        }),
    )
    edit()
    await act(async () =>
      host.querySelector<HTMLButtonElement>(".settings-actions .primary")!.click(),
    )
    for (const route of ["backdrop", "header", "escape"]) await dismiss(route)
    expect(closed).not.toHaveBeenCalled()
    expect(dialog()).toBeNull()
    expect(host.textContent).toContain("Сохраняем…")
    await act(async () =>
      resolve({
        bootstrap: {
          settings: { ...settings, ompExecutable: "synthetic-custom-omp" },
          runtime,
          workspaces: [],
          sessions: [],
          sessionWarnings: [],
        },
        ompConfig,
      }),
    )
    expect(saved).toHaveBeenCalledTimes(1)
    expect(closed).not.toHaveBeenCalled()
    expect(saveSettingsBundleMock).toHaveBeenCalledTimes(1)
  })
  it("still permits explicit Cancel during pending Save and acknowledges only the submitted snapshot", async () => {
    let resolve!: (v: SettingsSavePayload) => void
    saveSettingsBundleMock.mockImplementation(
      () =>
        new Promise<SettingsSavePayload>((r) => {
          resolve = r
        }),
    )
    edit()
    await act(async () =>
      host.querySelector<HTMLButtonElement>(".settings-actions .primary")!.click(),
    )
    await act(async () =>
      host.querySelector<HTMLButtonElement>(".settings-actions .secondary")!.click(),
    )
    expect(closed).toHaveBeenCalledTimes(1)
    expect(noticed).not.toHaveBeenCalled()
    await act(async () =>
      resolve({
        bootstrap: {
          settings: { ...settings, language: "en" },
          runtime,
          workspaces: [],
          sessions: [],
          sessionWarnings: [],
        },
        ompConfig,
      }),
    )
    expect(saved).toHaveBeenCalledTimes(1)
    expect(noticed).toHaveBeenCalledTimes(1)
    expect(noticed.mock.lastCall![0]).toContain("Submitted")
    expect(host.querySelector('[role="status"]')).toBeNull()
    expect(saveSettingsBundleMock).toHaveBeenCalledTimes(1)
  })
})
