/** @vitest-environment jsdom */

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { SettingsPanel } from "./SettingsPanel"
import type { AppSettings, OmpConfigSnapshot, RuntimeInfo } from "./types"
import type * as Api from "./api"

const { confirmMock, loadOmpConfigMock, refreshOmpConfigMock, saveSettingsBundleMock } = vi.hoisted(
  () => ({
    confirmMock: vi.fn(),
    loadOmpConfigMock: vi.fn(),
    refreshOmpConfigMock: vi.fn(),
    saveSettingsBundleMock: vi.fn(),
  }),
)

vi.mock("./api", async (importOriginal) => ({
  ...(await importOriginal<typeof Api>()),
  loadOmpConfig: loadOmpConfigMock,
  refreshOmpConfig: refreshOmpConfigMock,
  saveSettingsBundle: saveSettingsBundleMock,
}))

vi.mock("@tauri-apps/plugin-dialog", () => ({ confirm: confirmMock, open: vi.fn() }))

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

describe("SettingsPanel model navigation across ordinary clock tick", () => {
  let container: HTMLDivElement, root: Root
  beforeEach(() => {
    vi.useFakeTimers()
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    loadOmpConfigMock.mockReset()
    saveSettingsBundleMock.mockReset()
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.useRealTimers()
  })
  const refresh = () => container.querySelector<HTMLButtonElement>(".runtime-card button")!
  const tab = (section: string) =>
    act(() => container.querySelector<HTMLButtonElement>(`#settings-tab-${section}`)!.click())
  const tickClock = (ms: number) => act(() => vi.advanceTimersByTime(ms))
  async function mount(snapshot: OmpConfigSnapshot) {
    refreshOmpConfigMock.mockReset().mockResolvedValue(snapshot)
    loadOmpConfigMock.mockResolvedValue(snapshot)
    await act(async () =>
      root.render(
        <SettingsPanel
          initialOmpConfig={snapshot}
          onClose={vi.fn()}
          onError={vi.fn()}
          onSaved={vi.fn()}
          runtime={runtime}
          settings={settings}
        />,
      ),
    )
  }

  it("does not rescan the model catalog every idle second, including after a refresh cooldown", async () => {
    let reads = 0
    const models = Array.from({ length: 600 }, (_, i) => ({
      provider: "test",
      id: `m${i}`,
      selector: `test/m${i}`,
      name: `Model ${i}`,
      get kind() {
        reads++
        return "chat"
      },
      available: true,
      status: "ready",
      detail: null,
      thinking: [],
    }))
    const roles = ["default", "smol", "slow", "plan"].map((role, i) => ({
      role,
      selector: models[i].selector,
      model: models[i],
      available: true,
      status: "ready",
      detail: null,
    }))
    await mount({ ...ompConfig, models, roles })
    tab("models")
    expect(container.querySelectorAll(".role-row .model-picker-trigger")).toHaveLength(4)
    expect(reads).toBeGreaterThan(0)
    reads = 0
    for (let second = 0; second < 3; second++) tickClock(1000)
    expect(reads).toBe(0)
    await act(async () => refresh().click())
    expect(refresh().disabled).toBe(true)
    expect(refresh().textContent).toContain("30s")
    tickClock(1000)
    expect(refresh().textContent).toContain("29s")
    tickClock(29_000)
    expect(refresh().disabled).toBe(false)
    reads = 0
    tickClock(1000)
    expect(reads).toBe(0)
    expect(refreshOmpConfigMock).toHaveBeenCalledTimes(1)
    expect(saveSettingsBundleMock).not.toHaveBeenCalled()
  })

  it("shows current account freshness and reset time immediately on returning to Providers", async () => {
    const start = Date.now()
    const account = ompConfig.accounts[0]
    await mount({
      ...ompConfig,
      usageObservedAt: start,
      accounts: [
        {
          ...account,
          limits: [{ ...account.limits[0], resetsAt: start + 620_000 }],
        },
      ],
    })
    tickClock(601_000)
    tab("providers")
    const limits = () => container.querySelector(".provider-account")!.textContent
    expect(
      container.querySelector(".provider-account-freshness")?.classList.contains("is-stale"),
    ).toBe(true)
    expect(limits()).toContain("через 19с")
    tickClock(1000)
    expect(limits()).toContain("через 18с")
    tab("general")
    tickClock(20_000)
    tab("providers")
    expect(limits()).toContain("через сейчас")
    expect(refreshOmpConfigMock).not.toHaveBeenCalled()
    expect(saveSettingsBundleMock).not.toHaveBeenCalled()
  })

  it("keeps quota age independent of the envelope through clock catch-up, manual refresh and errors", async () => {
    const start = Date.now()
    const source = ompConfig.accounts[0]
    const boundary = { ...source, id: "boundary", fetchedAt: start - 600_000 }
    const future = { ...source, id: "future", fetchedAt: start + 1_000 }
    const snapshot = { ...ompConfig, usageObservedAt: start, accounts: [boundary, future] }
    await mount(snapshot)
    tab("providers")
    const badge = (id: string) =>
      container.querySelector(
        `[data-testid="provider-account-${id}"] summary .provider-account-usage-age`,
      )
    const banner = () => container.querySelector(".provider-account-freshness")!
    expect(badge("boundary")).toBeNull()
    expect(badge("future")?.textContent).toBe("Возраст данных о лимитах неизвестен")
    tab("general")
    tickClock(1_000)
    tab("providers")
    expect(badge("boundary")?.textContent).toBe("Данные о лимитах старше 10 мин")
    expect(badge("future")).toBeNull()
    expect(refreshOmpConfigMock).not.toHaveBeenCalled()

    // A provider hold may retain this account report even after explicitly refreshing usage.
    refreshOmpConfigMock.mockResolvedValueOnce({ ...snapshot, usageObservedAt: Date.now() })
    await act(async () => refresh().click())
    expect(banner().textContent).toContain("Отчёт сформирован")
    expect(banner().textContent).toContain("С данными о лимитах старше 10 мин: 1")
    expect(badge("boundary")).not.toBeNull()
    expect(
      container
        .querySelector('[data-testid="provider-account-boundary"] [role="meter"]')
        ?.getAttribute("aria-valuenow"),
    ).toBe("82")
    tickClock(30_000)

    refreshOmpConfigMock.mockRejectedValueOnce(new Error("Synthetic refresh unavailable"))
    await act(async () => refresh().click())
    expect(badge("boundary")).not.toBeNull()
    expect(banner().textContent).toContain("С данными о лимитах старше 10 мин: 1")
    tickClock(30_000)

    // Only an actually newer account timestamp clears the age disclosure.
    refreshOmpConfigMock.mockResolvedValueOnce({
      ...snapshot,
      usageObservedAt: Date.now(),
      accounts: [{ ...boundary, fetchedAt: Date.now() }, future],
    })
    await act(async () => refresh().click())
    expect(badge("boundary")).toBeNull()
    expect(banner().querySelector(".provider-account-age-summary")).toBeNull()
    expect(refreshOmpConfigMock).toHaveBeenCalledTimes(3)
    expect(saveSettingsBundleMock).not.toHaveBeenCalled()
  })

  it.each([
    { key: "Enter", tick: 1000 },
    { key: " ", tick: 1000 },
    { key: "Enter", tick: 0 },
    { key: "click", tick: 1000 },
  ])("focused option should commit: %j", async ({ key, tick }) => {
    const models = Array.from({ length: 600 }, (_, i) => ({
      provider: `provider-${i % 6}`,
      id: `m${i}`,
      selector: `provider-${i % 6}/m${i}`,
      name: `Model ${i}`,
      available: true,
      status: "ready",
      detail: null,
      thinking: ["high"],
    }))
    const selected = models[500]
    const snapshot = {
      ...ompConfig,
      models,
      roles: [
        {
          role: "default",
          selector: selected.selector + ":high",
          model: selected,
          available: true,
          status: "ready",
          detail: null,
        },
      ],
    }
    await mount(snapshot)
    if (tick) {
      // The refresh cooldown is a genuine visible clock update on the Models page.
      await act(async () => refresh().click())
    }
    act(() => container.querySelector<HTMLButtonElement>("#settings-tab-models")!.click())
    act(() =>
      container
        .querySelector<HTMLButtonElement>('[data-role="default"] .model-picker-trigger')!
        .click(),
    )
    const search = container.querySelector<HTMLInputElement>(".model-picker-search input")!
    act(() =>
      search.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })),
    )
    const focused = document.activeElement as HTMLButtonElement
    const intended = focused.querySelector("small")!.textContent
    expect(intended).not.toBe(selected.selector)
    act(() => vi.advanceTimersByTime(tick))
    if (tick) expect(refresh().textContent).toContain("29s")
    expect(document.activeElement).toBe(focused)
    const listbox = container.querySelector('[role="listbox"]')!
    expect(
      document
        .getElementById(listbox.getAttribute("aria-activedescendant")!)
        ?.querySelector("small")?.textContent,
    ).toBe(intended)
    act(() =>
      key === "click"
        ? focused.click()
        : focused.dispatchEvent(
            new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
          ),
    )
    expect(saveSettingsBundleMock).not.toHaveBeenCalled()
    expect(
      container.querySelector('[data-role="default"] .model-picker-copy small')?.textContent,
    ).toBe(intended + ":high")
  })
})
