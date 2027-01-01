/** @vitest-environment jsdom */

import { act, useEffect, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { TerminalWorkspace } from "./TerminalWorkspace"
import type { TerminalTab } from "./types"
import { t, type Lang } from "./i18n"
import type { RuntimeHealthStatus } from "./runtimeIncidents"
import type { TerminalOutputReader } from "./terminalOutputSearch"

const mounted = vi.hoisted(() => vi.fn())
const unmounted = vi.hoisted(() => vi.fn())
const readBuffer = vi.hoisted(() =>
  vi.fn<(id: string, needle: string, locale: string) => "none" | "match" | "unavailable">(),
)
vi.mock("./TerminalView", () => ({
  TerminalView: ({
    tab,
    registerOutputReader,
  }: {
    tab: TerminalTab
    registerOutputReader: (id: string, reader: TerminalOutputReader | null) => void
  }) => {
    useEffect(() => {
      mounted(tab.id)
      registerOutputReader(tab.id, (needle, locale) => {
        const status = readBuffer(tab.id, needle, locale)
        if (status !== "match") return { status }
        return {
          status,
          hit: {
            row: 2,
            verify: () => readBuffer(tab.id, needle, locale) === "match",
            reveal: () => readBuffer(tab.id, needle, locale) === "match",
          },
        }
      })
      return () => {
        registerOutputReader(tab.id, null)
        unmounted(tab.id)
      }
    }, [registerOutputReader, tab.id])
    return <textarea className="xterm-helper-textarea" data-terminal-view={tab.id} />
  },
}))
vi.mock("./SessionControls", () => ({ SessionControls: () => null }))
vi.mock("./CompletedAnswers", () => ({ CompletedAnswers: () => null }))

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

function tab(index: number, label = `Task ${index}`): TerminalTab {
  return {
    id: `terminal-${index}`,
    label,
    pinnedTitle: null,
    cwd: `/synthetic/project-${index}`,
    processId: null,
    sessionId: null,
    sessionPath: null,
    status: "running",
    activity: "idle",
    exitCode: null,
    success: null,
    kind: "agent",
    switching: false,
    switchRecovery: null,
    primaryProviderPinned: false,
    primaryProviderPinPending: false,
  }
}

const focus = vi.fn()
const effect = vi.fn()
const initialTabs = Array.from({ length: 30 }, (_, index) => tab(index))

function Harness({
  tabs = initialTabs,
  tabsWithNewAnswers,
  language = "en",
  platform = "linux",
  runtimeStatusByTerminal = {},
}: {
  tabs?: TerminalTab[]
  tabsWithNewAnswers?: ReadonlySet<string>
  language?: Lang
  platform?: string
  runtimeStatusByTerminal?: Record<string, RuntimeHealthStatus>
}) {
  const [activeId, setActiveId] = useState("terminal-0")
  return (
    <TerminalWorkspace
      activeTabId={activeId}
      focusRequest={null}
      language={language}
      completedAnswersExpandFill={false}
      terminalFontFamily="monospace"
      terminalFontSize={14}
      launching={null}
      installingDesktopUpdate={false}
      ompConfig={null}
      runtime={{
        platform,
        arch: "x86_64",
        language,
        ompAvailable: true,
        ompExecutable: "synthetic-omp",
        ompVersion: null,
        sessionRoot: "/synthetic/sessions",
      }}
      runtimeStatusByTerminal={runtimeStatusByTerminal}
      selectedSession={null}
      selectedWorkspace={null}
      tabs={tabs}
      tabsWithNewAnswers={tabsWithNewAnswers}
      workspaceSessions={[]}
      onCloseTab={effect}
      onDiscardSwitchRecovery={effect}
      onError={effect}
      onExit={effect}
      onFocusTab={(id) => {
        focus(id)
        setActiveId(id)
      }}
      onFocusTerminal={(id) => {
        focus(id)
        setActiveId(id)
      }}
      onShowWorkspace={effect}
      onLaunch={effect}
      onOpenFolder={effect}
      onReadTranscript={effect}
      onReady={effect}
      onReorderTabs={effect}
      onReveal={effect}
      onSendSwitchRecovery={effect}
      onSwitch={effect}
      onTogglePrimaryProviderPin={effect}
      onToggleTitlePin={effect}
    />
  )
}

describe("open terminal tab search", () => {
  let container: HTMLDivElement
  let root: Root
  let outside: HTMLButtonElement

  const trigger = () => container.querySelector<HTMLButtonElement>(".terminal-tab-picker-trigger")!
  const input = () => container.querySelector<HTMLInputElement>(".terminal-tab-picker input")!
  const results = () =>
    Array.from(container.querySelectorAll<HTMLButtonElement>(".terminal-tab-picker-result"))
  const dialog = () => container.querySelector<HTMLElement>('[role="dialog"]')

  function open() {
    trigger().focus()
    act(() => trigger().click())
    expect(document.activeElement).toBe(input())
  }

  function search(value: string) {
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input(),
        value,
      )
      input().dispatchEvent(new Event("input", { bubbles: true }))
    })
  }

  function key(target: Element, name: string, extra: KeyboardEventInit = {}) {
    const event = new KeyboardEvent("keydown", {
      key: name,
      bubbles: true,
      cancelable: true,
      ...extra,
    })
    act(() => target.dispatchEvent(event))
    return event
  }

  function releaseEnter(target: Element, extra: KeyboardEventInit = {}) {
    const event = new KeyboardEvent("keyup", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
      ...extra,
    })
    act(() => target.dispatchEvent(event))
    return event
  }

  function filterProcessState(value: "all" | "running" | "exited" | "approval") {
    const select = container.querySelector<HTMLSelectElement>(".terminal-tab-picker-process select")
    expect(select).not.toBeNull()
    act(() => {
      select!.value = value
      select!.dispatchEvent(new Event("change", { bubbles: true }))
    })
    return select!
  }

  beforeEach(() => {
    vi.clearAllMocks()
    container = document.createElement("div")
    outside = document.createElement("button")
    document.body.append(outside, container)
    root = createRoot(container)
    outside.focus()
    act(() => root.render(<Harness />))
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    outside.remove()
  })

  function folderSelect() {
    return dialog()!.querySelector<HTMLSelectElement>(".terminal-tab-picker-folder select")!
  }

  function chooseFolder(path: string | null) {
    const select = folderSelect()
    const option =
      path === null
        ? select.options[0]
        : [...select.options].find((item) => item.textContent === path)
    expect(option).toBeDefined()
    act(() => {
      select.value = option!.value
      select.dispatchEvent(new Event("change", { bubbles: true }))
    })
    return select
  }

  function setOutputMode() {
    const select = dialog()!.querySelector<HTMLSelectElement>("select")!
    act(() => {
      select.value = "output"
      select.dispatchEvent(new Event("change", { bubbles: true }))
    })
  }

  it("scopes an explicit terminal-text check to a chosen folder, reaching older tabs outside the global limit", () => {
    const targetFolder = "/work/alpha/app"
    const tabs = Array.from({ length: 16 }, (_, index) => ({
      ...tab(index),
      cwd:
        index >= 1 && index <= 4
          ? targetFolder
          : index === 5
            ? targetFolder + "/child"
            : "/work/beta/app",
    }))
    act(() => root.render(<Harness tabs={tabs} />))
    readBuffer.mockImplementation((id) => (id === "terminal-1" ? "match" : "none"))
    open()
    setOutputMode()
    search("diagnostic")
    const check = () => dialog()!.querySelector<HTMLButtonElement>(".terminal-output-check")!
    expect(readBuffer).not.toHaveBeenCalled()
    act(() => check().click())
    expect(readBuffer.mock.calls.map(([id]) => id)).toEqual([
      "terminal-0",
      "terminal-15",
      "terminal-14",
      "terminal-13",
      "terminal-12",
      "terminal-11",
      "terminal-10",
      "terminal-9",
      "terminal-8",
      "terminal-7",
      "terminal-6",
      "terminal-5",
    ])
    expect(results()).toHaveLength(0)
    expect(dialog()?.textContent).toContain("not yet checked: 4")
    const folder = dialog()!.querySelector<HTMLSelectElement>(".terminal-tab-picker-folder select")
    expect(folder).not.toBeNull()
    const option = [...folder!.options].find((item) => item.textContent === targetFolder)
    expect(option).toBeDefined()
    act(() => {
      folder!.value = option!.value
      folder!.dispatchEvent(new Event("change", { bubbles: true }))
    })
    expect(input().value).toBe("diagnostic")
    expect(readBuffer).toHaveBeenCalledTimes(12)
    expect(results()).toHaveLength(0)
    act(() => check().click())
    expect(readBuffer.mock.calls.slice(12).map(([id]) => id)).toEqual([
      "terminal-4",
      "terminal-3",
      "terminal-2",
      "terminal-1",
    ])
    expect(results()).toHaveLength(1)
    expect(results()[0].textContent).toContain("Task 1")
    expect(dialog()?.textContent).toContain("not yet checked: 0")
    const result = results()[0]
    result.focus()
    key(result, "Enter")
    key(result, "Enter", { repeat: true })
    expect(focus).not.toHaveBeenCalled()
    releaseEnter(result)
    expect(focus).toHaveBeenCalledExactlyOnceWith("terminal-1")
    expect(readBuffer).toHaveBeenCalledTimes(17)
    expect(effect).not.toHaveBeenCalled()
  })

  it("shows literal launch-folder choices, combines scope with query and resets only on explicit All or Reset", () => {
    const tabs = [
      { ...tab(0, "Alpha"), cwd: "C:\\Lab\\App" },
      { ...tab(1, "Bravo"), cwd: "c:/Lab/App/" },
      { ...tab(2, "Alpha"), cwd: "C:/Lab/app" },
      { ...tab(3, "Alpha"), cwd: "C:/Lab/App/child" },
      { ...tab(4, "Alpha"), cwd: "D:/Other/App" },
    ]
    act(() => root.render(<Harness tabs={tabs} platform="windows" />))
    open()
    const folder = folderSelect()
    expect(folder.value).toBe("")
    expect(results()).toHaveLength(5)
    expect([...folder.options].map((option) => option.textContent)).toEqual([
      "All folders",
      "C:\\Lab\\App",
      "C:/Lab/app",
      "C:/Lab/App/child",
      "D:/Other/App",
    ])
    folder.focus()
    chooseFolder("C:\\Lab\\App")
    expect(document.activeElement).toBe(folder)
    expect(results().map((button) => button.querySelector("strong")?.textContent)).toEqual([
      "Alpha",
      "Bravo",
    ])
    search("Bravo")
    expect(results()).toHaveLength(1)
    chooseFolder("C:/Lab/app")
    expect(input().value).toBe("Bravo")
    expect(results()).toHaveLength(0)
    const reset = [...dialog()!.querySelectorAll("button")].find(
      (button) => button.textContent === "Reset filters",
    )!
    act(() => reset.click())
    expect(folder.value).toBe("")
    expect(input().value).toBe("")
    expect(results()).toHaveLength(5)
    expect(readBuffer).not.toHaveBeenCalled()
    expect(focus).not.toHaveBeenCalled()
  })

  it("keeps a vanished selected folder scoped, drops old checks and held selections, and requires explicit recheck", () => {
    const a = { ...tab(0), cwd: "/work/a" }
    const b = { ...tab(1), cwd: "/work/b" }
    const render = (tabs: TerminalTab[]) => act(() => root.render(<Harness tabs={tabs} />))
    render([a, b])
    readBuffer.mockImplementation((id) => (id === b.id ? "match" : "none"))
    open()
    setOutputMode()
    search("text")
    const folder = chooseFolder(b.cwd)
    const oldKey = folder.value
    const check = () => dialog()!.querySelector<HTMLButtonElement>(".terminal-output-check")!
    act(() => check().click())
    expect(readBuffer.mock.calls).toEqual([[b.id, "text", "en"]])
    const result = results()[0]
    result.focus()
    key(result, "Enter", { code: "Enter" })
    render([a])
    expect(folder.value).toBe(oldKey)
    expect(folder.selectedOptions[0].textContent).toContain("No open tabs: /work/b")
    expect(results()).toHaveLength(0)
    expect(check().disabled).toBe(true)
    releaseEnter(folder, { code: "Enter" })
    expect(focus).not.toHaveBeenCalled()
    render([a, b])
    expect(folder.value).toBe(oldKey)
    expect(results()).toHaveLength(0)
    expect(dialog()?.textContent).toContain(t("en", "terminalTabPickerOutputChanged"))
    expect(readBuffer).toHaveBeenCalledTimes(1)
    chooseFolder(null)
    expect(folder.value).toBe("")
    expect(input().value).toBe("text")
    expect(results()).toHaveLength(0)
    expect(readBuffer).toHaveBeenCalledTimes(1)
    act(() => check().click())
    expect(readBuffer.mock.calls.slice(1)).toEqual([
      [a.id, "text", "en"],
      [b.id, "text", "en"],
    ])
    expect(results()).toHaveLength(1)
    chooseFolder(a.cwd)
    expect(readBuffer).toHaveBeenCalledTimes(3)
    expect(results()).toHaveLength(0)
    expect(focus).not.toHaveBeenCalled()
    expect(effect).not.toHaveBeenCalled()
  })

  it("intersects launch folder with approval/new-answer filters without hidden reader calls or monitor selection", () => {
    const a = { ...tab(0), cwd: "/work/a" }
    const b = { ...tab(1), cwd: "/work/b", toolApprovalScope: 4, toolApprovalPendingScope: 4 }
    const c = { ...tab(2), cwd: "/work/b", toolApprovalScope: 5, toolApprovalPendingScope: 5 }
    const d = { ...tab(3), cwd: "/work/c", toolApprovalScope: 6, toolApprovalPendingScope: 6 }
    act(() =>
      root.render(<Harness tabs={[a, b, c, d]} tabsWithNewAnswers={new Set([c.id, d.id])} />),
    )
    readBuffer.mockReturnValue("match")
    const monitor = container.querySelector<HTMLButtonElement>(".terminal-monitor-trigger")!
    act(() => monitor.click())
    expect(dialog()?.querySelector("h2")?.textContent).toBe("Show another tab alongside")
    expect([...folderSelect().options].map((option) => option.textContent)).toEqual([
      "All folders",
      b.cwd,
      d.cwd,
    ])
    chooseFolder(b.cwd)
    filterProcessState("approval")
    act(() => dialog()!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click())
    expect(results().map((button) => button.querySelector("strong")?.textContent)).toEqual([
      "Task 2",
    ])
    expect(focus).not.toHaveBeenCalled()
    expect(readBuffer).not.toHaveBeenCalled()
    setOutputMode()
    search("text")
    expect(folderSelect().selectedOptions[0].textContent).toBe(b.cwd)
    expect(readBuffer).not.toHaveBeenCalled()
    act(() => dialog()!.querySelector<HTMLButtonElement>(".terminal-output-check")!.click())
    expect(readBuffer.mock.calls).toEqual([[c.id, "text", "en"]])
    expect(results()).toHaveLength(1)
    expect(effect).not.toHaveBeenCalled()
    expect(focus).not.toHaveBeenCalled()
  })

  it("keeps the real tab-strip position in split search after excluding the active tab", () => {
    const tabs = Array.from({ length: 3 }, (_, i) => ({ ...tab(i, "Build"), cwd: "/same" }))
    act(() => root.render(<Harness tabs={tabs} />))
    readBuffer.mockImplementation((id) => (id === "terminal-1" ? "match" : "none"))
    act(() => container.querySelector<HTMLButtonElement>(".terminal-monitor-trigger")!.click())
    setOutputMode()
    search("needle")
    act(() => dialog()!.querySelector<HTMLButtonElement>(".terminal-output-check")!.click())
    expect(results()).toHaveLength(1)
    expect(results()[0].textContent).toContain("Tab #2 · Buffer row 2")
    expect(focus).not.toHaveBeenCalled()
  })

  it("finds another batch without activating a same-name tab, revalidates before any reveal", () => {
    const tabs = Array.from({ length: 15 }, (_, i) => ({
      ...tab(i, "Build"),
      cwd: "/synthetic/same",
    }))
    act(() => root.render(<Harness tabs={tabs} />))
    readBuffer.mockImplementation((id) => (id === "terminal-2" ? "match" : "none"))
    open()
    setOutputMode()
    search("needle")
    act(() => dialog()!.querySelector<HTMLButtonElement>(".terminal-output-check")!.click())
    expect(results()).toHaveLength(0)
    const more = dialog()!.querySelector<HTMLButtonElement>(".terminal-output-more")!
    act(() => more.click())
    expect(readBuffer).toHaveBeenCalledTimes(15)
    expect(results()).toHaveLength(1)
    expect(results()[0].textContent).toContain("Tab #3 · Buffer row 2")
    expect(focus).not.toHaveBeenCalled()
    act(() => results()[0].click())
    expect(focus).toHaveBeenCalledExactlyOnceWith("terminal-2")
    const reveal = container.querySelector<HTMLButtonElement>(".terminal-output-reveal")!
    expect(reveal.getAttribute("aria-label")).toBe("Go to buffer row 2")
    readBuffer.mockReturnValue("none")
    act(() => reveal.click())
    expect(reveal.getAttribute("aria-label")).toBe(t("en", "terminalTabPickerOutputChanged"))
    expect(effect).not.toHaveBeenCalled()
  })

  it.each(["en", "ru", "zh"] as const)(
    "reserves the reveal slot, keeps focus and warns without retrying stale output (%s)",
    (language) => {
      act(() => root.render(<Harness tabs={[tab(0)]} language={language} />))
      const slot = container.querySelector(".terminal-output-slot")!
      expect(slot.closest(".terminal-tab-tools")).not.toBeNull()
      expect(slot.querySelector("button")).toBeNull()
      expect(slot.querySelector('[role="status"]')?.textContent).toBe("")
      readBuffer.mockReturnValue("match")
      open()
      setOutputMode()
      search("text")
      act(() => dialog()!.querySelector<HTMLButtonElement>(".terminal-output-check")!.click())
      act(() => results()[0].click())
      expect(container.querySelector(".terminal-output-slot")).toBe(slot)
      const reveal = slot.querySelector<HTMLButtonElement>("button")!
      const full = t(language, "terminalOutputReveal").replace("{row}", "2")
      expect(reveal.getAttribute("aria-label")).toBe(full)
      expect(reveal.title).toBe(full)
      expect(reveal.getAttribute("aria-disabled")).toBe("false")
      expect(reveal.textContent).toBe(
        t(language, "terminalOutputRevealShort").replace("{row}", "2"),
      )
      readBuffer.mockReturnValue("none")
      act(() => reveal.click())
      const warning = t(language, "terminalTabPickerOutputChanged")
      expect(container.querySelector(".terminal-output-slot")).toBe(slot)
      expect(slot.querySelector("button")).toBe(reveal)
      expect(document.activeElement).toBe(reveal)
      expect(reveal.getAttribute("aria-disabled")).toBe("true")
      expect(reveal.getAttribute("aria-label")).toBe(warning)
      expect(reveal.title).toBe(warning)
      expect(reveal.textContent).toBe(t(language, "terminalOutputStaleShort"))
      expect(slot.querySelector(".terminal-output-focus-hint")?.textContent).toBe(warning)
      expect(slot.querySelector('[role="status"]')?.textContent).toBe(warning)
      const calls = readBuffer.mock.calls.length
      act(() => reveal.click())
      expect(readBuffer).toHaveBeenCalledTimes(calls)
      open()
      expect(container.querySelector(".terminal-output-slot")).toBe(slot)
      expect(slot.querySelector("button")).toBeNull()
      expect(slot.querySelector('[role="status"]')?.textContent).toBe("")
      expect(effect).not.toHaveBeenCalled()
    },
  )

  it("only checks terminal text on demand, then activates an exact result on Enter release", () => {
    readBuffer.mockImplementation((id, needle) =>
      id === "terminal-29" && needle === "ошибка"
        ? "match"
        : id === "terminal-28"
          ? "unavailable"
          : "none",
    )
    open()
    setOutputMode()
    search(" ОшИбКа ")
    expect(readBuffer).not.toHaveBeenCalled()
    expect(results()).toHaveLength(0)
    key(input(), "Enter")
    releaseEnter(input())
    expect(readBuffer).toHaveBeenCalledTimes(12)
    expect(readBuffer.mock.calls[0]).toEqual(["terminal-0", "ошибка", "en"])
    expect(results()).toHaveLength(1)
    expect(dialog()?.textContent).toContain("Tabs checked: 11, unavailable: 1, not yet checked: 18")
    expect(results()[0].textContent).not.toContain("ошибка")
    expect(focus).not.toHaveBeenCalled()
    const result = results()[0]
    result.focus()
    expect(key(result, "Enter").defaultPrevented).toBe(true)
    expect(key(result, "Enter", { repeat: true }).defaultPrevented).toBe(true)
    expect(focus).not.toHaveBeenCalled()
    releaseEnter(result)
    expect(focus).toHaveBeenCalledExactlyOnceWith("terminal-29")
    expect(dialog()).toBeNull()
    expect(mounted).toHaveBeenCalledTimes(30)
    expect(effect).not.toHaveBeenCalled()
  })

  it("does not activate a stale output match or reuse it after the search changes", () => {
    readBuffer.mockImplementation((id) => (id === "terminal-29" ? "match" : "none"))
    open()
    setOutputMode()
    search("example")
    const check = dialog()!.querySelector<HTMLButtonElement>(".terminal-output-check")!
    expect(key(check, "Enter", { repeat: true }).defaultPrevented).toBe(true)
    releaseEnter(check)
    expect(readBuffer).not.toHaveBeenCalled()
    act(() => check.click())
    expect(results()).toHaveLength(1)
    readBuffer.mockReturnValue("none")
    act(() => results()[0].click())
    expect(results()).toHaveLength(0)
    expect(dialog()?.textContent).toContain("The output or tabs have changed")
    expect(document.activeElement).toBe(input())
    expect(focus).not.toHaveBeenCalled()
    search("different")
    expect(dialog()?.textContent).not.toContain("The output or tabs have changed")
    expect(readBuffer).toHaveBeenCalledTimes(13)
  })

  it("moves focus out of the active terminal only on the exact reserved chord", () => {
    const active = container.querySelector<HTMLTextAreaElement>(
      '[data-terminal-view="terminal-0"]',
    )!
    const inactive = container.querySelector<HTMLTextAreaElement>(
      '[data-terminal-view="terminal-1"]',
    )!
    const chord = { code: "F6", ctrlKey: true, shiftKey: true }
    active.focus()
    expect(key(active, "Tab").defaultPrevented).toBe(false)
    expect(key(active, "Tab", { shiftKey: true }).defaultPrevented).toBe(false)
    expect(key(active, "F6", { code: "F6" }).defaultPrevented).toBe(false)
    expect(key(active, "F6", { ...chord, altKey: true }).defaultPrevented).toBe(false)
    expect(key(inactive, "F6", chord).defaultPrevented).toBe(false)
    expect(document.activeElement).toBe(active)
    expect(key(active, "F6", chord).defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(trigger())
    expect(dialog()).toBeNull()
    expect(effect).not.toHaveBeenCalled()
    expect(unmounted).not.toHaveBeenCalled()
    open()
    expect(key(input(), "F6", chord).defaultPrevented).toBe(false)
    expect(document.activeElement).toBe(input())
  })

  it("previews another terminal without focusing or remounting it", () => {
    const monitorButton = container.querySelector<HTMLButtonElement>(".terminal-monitor-trigger")!
    expect(document.activeElement).toBe(outside)
    act(() => monitorButton.click())
    expect(dialog()?.querySelector("h2")?.textContent).toBe("Show another tab alongside")
    expect(document.activeElement).toBe(input())
    expect(results()).toHaveLength(29)
    expect(
      results().some((button) => button.querySelector("strong")?.textContent === "Task 0"),
    ).toBe(false)
    search("project-29")
    key(input(), "Enter")
    releaseEnter(input())
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(monitorButton)
    expect(focus).not.toHaveBeenCalled()
    expect(
      container.querySelector(".terminal-pane.is-active [data-terminal-view='terminal-0']"),
    ).not.toBeNull()
    expect(
      container.querySelector(
        ".terminal-pane.is-monitor [inert] [data-terminal-view='terminal-29']",
      ),
    ).not.toBeNull()
    expect(container.querySelector(".terminal-pane.is-monitor")?.getAttribute("aria-label")).toBe(
      "Preview · no input: Task 29",
    )
    act(() => monitorButton.click())
    expect(container.querySelector(".terminal-pane.is-monitor")).toBeNull()
    expect(document.activeElement).toBe(monitorButton)
  })

  it("shows only marked results when filtering saved background answers", () => {
    act(() => root.render(<Harness tabsWithNewAnswers={new Set(["terminal-29"])} />))
    expect(trigger().getAttribute("aria-label")).toContain("Tabs with new answers: 1")
    expect(container.querySelectorAll(".terminal-tab-new-answer")).toHaveLength(1)
    expect(focus).not.toHaveBeenCalled()
    open()
    const checkbox = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    expect(checkbox.parentElement?.textContent).toContain("Only tabs with new answers")
    act(() => checkbox.click())
    expect(results()).toHaveLength(1)
    expect(results()[0].textContent).toContain("Task 29")
    expect(results()[0].textContent).toContain("New answer")
    search("project-0")
    expect(results()).toHaveLength(0)
    search("project-29")
    act(() => results()[0].click())
    expect(focus).toHaveBeenCalledExactlyOnceWith("terminal-29")
    expect(mounted).toHaveBeenCalledTimes(30)
    expect(unmounted).not.toHaveBeenCalled()
  })

  const swap = () =>
    container.querySelector<HTMLButtonElement>(".terminal-monitor-caption > button")
  const setMonitor = () => {
    act(() => container.querySelector<HTMLButtonElement>(".terminal-monitor-trigger")!.click())
    act(() => results()[0].click())
    expect(swap()).not.toBeNull()
    return swap()!
  }
  const swapKey = (
    button: HTMLElement,
    type: string,
    key: string,
    extra: KeyboardEventInit = {},
  ) => {
    const event = new KeyboardEvent(type, {
      key,
      code: key === " " ? "Space" : "Enter",
      bubbles: true,
      cancelable: true,
      ...extra,
    })
    act(() => button.dispatchEvent(event))
    return event
  }

  it.each([
    ["en", "Work here, monitor Same"],
    ["ru", "Работать здесь, наблюдать за «Same»"],
    ["zh", "在此操作，预览“Same”"],
  ] as const)(
    "split swap: exchanges exact mounted terminals with identical titles in %s",
    (language, name) => {
      act(() =>
        root.render(<Harness tabs={[tab(0, "Same"), tab(1, "Same")]} language={language} />),
      )
      const button = setMonitor()
      expect(button.getAttribute("aria-label")).toBe(name)
      const inputs = Array.from(container.querySelectorAll("[data-terminal-view]"))
      const initiallyMounted = mounted.mock.calls.length
      const initiallyUnmounted = unmounted.mock.calls.length
      act(() => button.click())
      expect(focus).toHaveBeenCalledExactlyOnceWith("terminal-1")
      expect(container.querySelector(".is-active [data-terminal-view]")).toBe(inputs[1])
      expect(container.querySelector(".is-monitor [inert] [data-terminal-view]")).toBe(inputs[0])
      act(() => swap()!.click())
      expect(container.querySelector(".is-active [data-terminal-view]")).toBe(inputs[0])
      expect(container.querySelector(".is-monitor [inert] [data-terminal-view]")).toBe(inputs[1])
      expect(effect).not.toHaveBeenCalled()
      expect(mounted.mock.calls).toHaveLength(initiallyMounted)
      expect(unmounted.mock.calls).toHaveLength(initiallyUnmounted)
    },
  )

  it.each(["Enter", " "])(
    "split swap: waits for matching %j release, with no keyboard click or repeat sent onward",
    (name) => {
      const button = setMonitor()
      button.focus()
      expect(swapKey(button, "keydown", name).defaultPrevented).toBe(true)
      expect(swapKey(button, "keydown", name, { repeat: true }).defaultPrevented).toBe(true)
      act(() => button.click()) // A pointer/AT click during the held activation must not transfer focus.
      expect(focus).not.toHaveBeenCalled()
      expect(document.activeElement).toBe(button)
      expect(swapKey(button, "keyup", name).defaultPrevented).toBe(true)
      expect(focus).toHaveBeenCalledExactlyOnceWith("terminal-1")
      expect(effect).not.toHaveBeenCalled()
    },
  )

  it.each(["Enter", " "])(
    "split swap: a blur or a replacement caption is not a physical %j release",
    (key) => {
      const button = setMonitor()
      button.focus()
      swapKey(button, "keydown", key)
      outside.focus()
      button.focus()
      act(() => button.click())
      expect(focus).not.toHaveBeenCalled()

      const headers = container.querySelectorAll<HTMLButtonElement>(
        ".terminal-tab > button:first-child",
      )
      act(() => headers[2].click())
      const replacement = swap()!
      expect(replacement).not.toBe(button)
      replacement.focus()
      act(() => replacement.click())
      expect(focus.mock.calls).toEqual([["terminal-2"]])
      swapKey(replacement, "keyup", key)
      expect(focus.mock.calls).toEqual([["terminal-2"]])
      act(() => replacement.click())
      expect(focus.mock.calls).toEqual([["terminal-2"], ["terminal-1"]])
    },
  )

  it.each(["Enter", " "])(
    "split swap: scopes a retargeted %j repeat and release away from terminal input",
    (key) => {
      const button = setMonitor()
      button.focus()
      swapKey(button, "keydown", key)
      const input = container.querySelector<HTMLTextAreaElement>(
        ".terminal-pane.is-active textarea",
      )!
      input.focus()
      const received = vi.fn()
      input.addEventListener("keydown", received)
      input.addEventListener("keyup", received)
      expect(swapKey(input, "keydown", key, { repeat: true }).defaultPrevented).toBe(true)
      const code = key === " " ? "Space" : "Enter"
      expect(
        swapKey(input, "keydown", "Unidentified", { repeat: true, code }).defaultPrevented,
      ).toBe(true)
      expect(received).not.toHaveBeenCalled()
      const other = key === " " ? "Enter" : " "
      expect(swapKey(input, "keydown", other, { repeat: true }).defaultPrevented).toBe(false)
      expect(swapKey(input, "keyup", key).defaultPrevented).toBe(true)
      expect(received).toHaveBeenCalledTimes(1)
      expect(focus).not.toHaveBeenCalled()
      expect(swapKey(input, "keydown", key).defaultPrevented).toBe(false)
      expect(received).toHaveBeenCalledTimes(2)
      act(() => button.click())
      expect(focus).toHaveBeenCalledExactlyOnceWith("terminal-1")
    },
  )

  it("split swap: a fresh press recovers from a missed release; overlapping keys do not swap", () => {
    const button = setMonitor()
    button.focus()
    swapKey(button, "keydown", "Enter")
    swapKey(button, "keydown", " ")
    swapKey(button, "keyup", "Enter")
    act(() => button.click())
    swapKey(button, "keyup", " ")
    expect(focus).not.toHaveBeenCalled()

    swapKey(button, "keydown", "Enter", { code: "NumpadEnter", location: 3 })
    window.dispatchEvent(new Event("blur"))
    const input = container.querySelector<HTMLTextAreaElement>(".terminal-pane.is-active textarea")!
    input.focus()
    // Independent main Enter is not a repeat of the numpad Enter held at blur.
    expect(swapKey(input, "keydown", "Enter", { repeat: true }).defaultPrevented).toBe(false)
    // The first real non-repeated numpad press after a lost release remains ordinary terminal input.
    expect(
      swapKey(input, "keydown", "Enter", { code: "NumpadEnter", location: 3 }).defaultPrevented,
    ).toBe(false)
    act(() => button.click())
    expect(focus).toHaveBeenCalledExactlyOnceWith("terminal-1")
  })

  const swapFeedback = () =>
    container.querySelector<HTMLElement>(".terminal-monitor-caption .terminal-monitor-swap-status")

  it.each([
    [
      "en",
      "Enter",
      "Enter",
      "Release Enter. Already released? Focus this button, then press and release again.",
    ],
    [
      "ru",
      " ",
      "Space",
      "Отпустите Пробел. Уже отпустили? Переведите фокус на эту кнопку, затем снова нажмите и отпустите.",
    ],
    [
      "zh",
      "Enter",
      "NumpadEnter",
      "请松开数字键盘回车键。若已松开，请将焦点移到此按钮，再按下并松开。",
    ],
  ] as const)(
    "split swap: explains an uncertain release in %s and accepts fresh matching input on the button",
    (language, key, code, message) => {
      act(() => root.render(<Harness language={language} />))
      const button = setMonitor()
      expect(swapFeedback()?.textContent ?? "").toBe("")
      button.focus()
      const modifiers = { code, location: code === "NumpadEnter" ? 3 : 0 }
      try {
        swapKey(button, "keydown", key, modifiers)
        outside.focus()
        window.dispatchEvent(new Event("blur"))
        // The physical release was lost outside this window.
        act(() => button.click())
        expect(focus).not.toHaveBeenCalled()
        expect(document.activeElement).toBe(outside)
        expect(swapFeedback()?.getAttribute("role")).toBe("status")
        expect(swapFeedback()?.textContent).toBe(message)
        expect(button.getAttribute("aria-describedby")).toBe(swapFeedback()?.id)

        const independent = key === " " ? "Enter" : " "
        expect(swapKey(outside, "keydown", independent).defaultPrevented).toBe(false)
        expect(swapKey(outside, "keyup", independent).defaultPrevented).toBe(false)
        expect(swapFeedback()?.textContent).toBe(message)
        button.focus()
        swapKey(button, "keydown", key, modifiers)
        swapKey(button, "keyup", key, modifiers)
        expect(focus).toHaveBeenCalledExactlyOnceWith("terminal-1")
        expect(swapFeedback()?.textContent).toBe("")
      } finally {
        swapKey(outside, "keyup", key, modifiers)
      }
    },
  )

  it("split swap: clears feedback after a release elsewhere and on a changed pair", () => {
    const button = setMonitor()
    button.focus()
    swapKey(button, "keydown", "Enter")
    swapKey(button, "keydown", " ")
    outside.focus()
    act(() => button.click())
    expect(swapFeedback()?.textContent).toContain("Enter, Space")
    swapKey(outside, "keyup", "Enter")
    expect(swapFeedback()?.textContent).toContain("Release Space.")
    swapKey(outside, "keydown", " ") // fresh nonrepeat on an independent control after a missed release
    expect(swapFeedback()?.textContent).toBe("")
    expect(focus).not.toHaveBeenCalled()
    button.focus()
    swapKey(button, "keydown", "Enter")
    outside.focus()
    act(() => button.click())
    expect(swapFeedback()?.textContent).toContain("Release Enter.")
    act(() =>
      container
        .querySelectorAll<HTMLButtonElement>(".terminal-tab > button:first-child")[2]
        .click(),
    )
    const replacement = swap()!
    expect(replacement).not.toBe(button)
    expect(swapFeedback()?.textContent).toBe("")
    act(() => replacement.click()) // Different pair: the physical key still belongs to the old gesture.
    expect(swapFeedback()?.textContent).toContain("Release Enter.")
    expect(focus.mock.calls).toEqual([["terminal-2"]])
    swapKey(outside, "keyup", "Enter")
    expect(swapFeedback()?.textContent).toBe("")
    act(() => replacement.click())
    expect(focus.mock.calls).toEqual([["terminal-2"], ["terminal-1"]])
  })

  it("split swap: cancels interrupted gestures and never chooses a replacement", () => {
    let button = setMonitor()
    button.focus()
    const down = (extra: KeyboardEventInit = {}) => swapKey(button, "keydown", "Enter", extra)
    const up = (extra: KeyboardEventInit = {}) => swapKey(button, "keyup", "Enter", extra)
    for (const invalid of [
      { isComposing: true },
      { keyCode: 229 },
      { shiftKey: true },
      { repeat: true },
    ]) {
      down(invalid)
      up()
    }
    down()
    up({ code: "NumpadEnter" })
    up()
    down()
    outside.focus()
    button.focus()
    up()
    down()
    window.dispatchEvent(new Event("blur"))
    up()
    down()
    const modal = document.createElement("dialog")
    modal.open = true
    document.body.append(modal)
    try {
      up()
      act(() => button.click())
    } finally {
      modal.remove()
    }
    down()
    container.setAttribute("inert", "")
    up()
    act(() => button.click())
    container.removeAttribute("inert")
    down()
    container.style.display = "none"
    up()
    act(() => button.click())
    container.style.display = ""
    down()
    const headers = container.querySelectorAll<HTMLButtonElement>(
      ".terminal-tab > button:first-child",
    )
    act(() => headers[2].click()) // monitor B remains, but A is no longer the active peer
    expect(button.isConnected).toBe(false)
    button = swap()!
    button.focus()
    up()
    expect(focus.mock.calls).toEqual([["terminal-2"]])
    down()
    act(() => root.render(<Harness tabs={initialTabs.filter((tab) => tab.id !== "terminal-1")} />))
    up()
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", code: "Enter" }))
    expect(swap()).toBeNull()
    expect(focus.mock.calls).toEqual([["terminal-2"]])
    expect(effect).not.toHaveBeenCalled()
  })

  it("shows a pinned tab only once when active, restores the preview on return and clears it on close", () => {
    const monitor = container.querySelector<HTMLButtonElement>(".terminal-monitor-trigger")!
    act(() => monitor.click())
    act(() => results()[0].click())
    expect(
      container.querySelector(".terminal-pane.is-monitor [data-terminal-view='terminal-1']"),
    ).not.toBeNull()

    const headers = container.querySelectorAll<HTMLButtonElement>(
      ".terminal-tab > button:first-child",
    )
    act(() => headers[1].click())
    expect(container.querySelector(".terminal-pane.is-monitor")).toBeNull()
    expect(
      container.querySelector(".terminal-pane.is-active [data-terminal-view='terminal-1']"),
    ).not.toBeNull()
    expect(
      container.querySelector("[data-terminal-view='terminal-1']")?.closest("[inert]"),
    ).toBeNull()
    act(() => headers[2].click())
    expect(
      container.querySelector(".terminal-pane.is-monitor [data-terminal-view='terminal-1']"),
    ).not.toBeNull()

    act(() =>
      root.render(<Harness tabs={initialTabs.filter((item) => item.id !== "terminal-1")} />),
    )
    expect(container.querySelector(".terminal-pane.is-monitor")).toBeNull()
    expect(monitor.getAttribute("aria-label")).toBe("Show another tab alongside")
    expect(unmounted.mock.calls).toEqual([["terminal-1"]])
  })

  it("cancels the preview picker with Escape and returns keyboard focus to the button", () => {
    const monitor = container.querySelector<HTMLButtonElement>(".terminal-monitor-trigger")!
    monitor.focus()
    act(() => monitor.click())
    search("PROJECT-29")
    key(input(), "Escape")
    expect(dialog()).toBeNull()
    expect(container.querySelector(".terminal-pane.is-monitor")).toBeNull()
    expect(document.activeElement).toBe(monitor)
    expect(focus).not.toHaveBeenCalled()
  })

  it.each(["search", "row"])("keeps held Enter in the %s until release", (source) => {
    open()
    search("Task 29")
    const target = source === "search" ? input() : results()[0]
    target.focus()
    const press = { code: "Enter" }
    expect(key(target, "Enter", press).defaultPrevented).toBe(true)
    act(() => root.render(<Harness runtimeStatusByTerminal={{ "terminal-29": "error" }} />))
    expect(key(target, "Enter", { ...press, repeat: true }).defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(target)
    expect(focus).not.toHaveBeenCalled()
    expect(releaseEnter(target, press).defaultPrevented).toBe(true)
    expect(focus).toHaveBeenCalledExactlyOnceWith("terminal-29")
    expect(dialog()).toBeNull()
    expect(effect).not.toHaveBeenCalled()
  })

  it("does not retarget a held search Enter or rearm it when uniqueness returns", () => {
    const render = (...tabs: TerminalTab[]) => act(() => root.render(<Harness tabs={tabs} />))
    const beta = tab(1, "Beta")
    render(beta, tab(2))
    open()
    search("Beta")
    key(input(), "Enter")
    render(tab(1), tab(2, "Beta"))
    key(input(), "Enter", { repeat: true })
    releaseEnter(input())
    expect(focus).not.toHaveBeenCalled()
    key(input(), "Enter")
    render(beta, tab(2, "Beta"))
    render(tab(1), tab(2, "Beta"))
    releaseEnter(input())
    expect(focus).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(input())
  })

  it.each(["search", "row"])(
    "disarms %s Enter on blur and ignores unmatched releases",
    (source) => {
      open()
      search("project-29")
      const target = source === "search" ? input() : results()[0]
      target.focus()
      key(target, "Enter", { code: "Enter" })
      releaseEnter(target, { code: "NumpadEnter" })
      expect(focus).not.toHaveBeenCalled()
      key(target, "Enter")
      target.blur()
      target.focus()
      key(target, "Enter", { repeat: true })
      releaseEnter(target)
      expect(focus).not.toHaveBeenCalled()
      expect(document.activeElement).toBe(target)
    },
  )

  it("does not commit a pending Enter after editing the query or reopening the picker", () => {
    open()
    search("Task 29")
    key(input(), "Enter")
    search("project-29")
    releaseEnter(input())
    expect(focus).not.toHaveBeenCalled()
    key(input(), "Enter")
    key(input(), "Escape")
    expect(dialog()).toBeNull()
    open()
    search("project-29")
    key(input(), "Enter", { repeat: true })
    releaseEnter(input())
    expect(focus).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(input())
  })

  it.each(["search", "row"])("does not hand off a held %s Enter on a result click", (source) => {
    open()
    search("Task 29")
    const row = results()[0]
    const target = source === "search" ? input() : row
    target.focus()
    key(target, "Enter", { code: "Enter" })
    // Mouse down can blur the field before the click reaches the button.
    row.focus()
    act(() => row.click())
    expect(focus).not.toHaveBeenCalled()
    key(row, "Enter", { code: "Enter", repeat: true })
    releaseEnter(row, { code: "Enter" })
    expect(focus).not.toHaveBeenCalled()
    act(() => row.click())
    expect(focus).toHaveBeenCalledExactlyOnceWith("terminal-29")
  })

  it("disarms on window blur even without element focusout", () => {
    open()
    search("Task 29")
    key(input(), "Enter")
    window.dispatchEvent(new FocusEvent("blur"))
    key(input(), "Enter", { repeat: true })
    releaseEnter(input())
    expect(focus).not.toHaveBeenCalled()
    act(() => results()[0].click())
    expect(focus).toHaveBeenCalledExactlyOnceWith("terminal-29")
  })

  it("blocks a click before the first repeat after blur, but accepts fresh Enter after a lost release", () => {
    open()
    search("Task 29")
    key(input(), "Enter", { code: "Enter" })
    window.dispatchEvent(new FocusEvent("blur"))
    window.dispatchEvent(new FocusEvent("focus"))
    const row = results()[0]
    row.focus()
    act(() => row.click())
    expect(focus).not.toHaveBeenCalled()
    key(row, "Enter", { code: "NumpadEnter" })
    releaseEnter(row, { code: "NumpadEnter" })
    expect(focus).toHaveBeenCalledExactlyOnceWith("terminal-29")
  })

  it.each(["keyup elsewhere", "ordinary blur"])("accepts a click after %s", (source) => {
    open()
    search("Task 29")
    if (source === "keyup elsewhere") {
      key(input(), "Enter")
      input().blur()
      window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter" }))
    } else {
      window.dispatchEvent(new FocusEvent("blur"))
      window.dispatchEvent(new FocusEvent("focus"))
    }
    act(() => results()[0].click())
    expect(focus).toHaveBeenCalledExactlyOnceWith("terminal-29")
  })

  it.each([".terminal-tab-picker-trigger", ".terminal-monitor-trigger"])(
    "does not reopen %s on a repeat after closing the picker",
    (selector) => {
      const button = container.querySelector<HTMLButtonElement>(selector)!
      button.focus()
      act(() => button.click())
      key(input(), "Enter")
      act(() => dialog()!.querySelector<HTMLButtonElement>(".icon-button")!.click())
      expect(document.activeElement).toBe(button)
      expect(key(button, "Enter", { repeat: true }).defaultPrevented).toBe(true)
      releaseEnter(button)
      expect(key(button, "Enter").defaultPrevented).toBe(false)
      expect(key(button, " ").defaultPrevented).toBe(false)
      expect(dialog()).toBeNull()
    },
  )

  it.each(["close", "backdrop", "Escape"])(
    "keeps a held Enter out of a picker reopened by mouse after %s",
    (method) => {
      open()
      search("Task 29")
      key(input(), "Enter", { code: "Enter" })
      if (method === "Escape") key(input(), "Escape")
      else if (method === "close")
        act(() => dialog()!.querySelector<HTMLButtonElement>(".icon-button")!.click())
      else
        act(() =>
          container
            .querySelector(".terminal-tab-picker-backdrop")!
            .dispatchEvent(new MouseEvent("mousedown", { bubbles: true })),
        )
      expect(dialog()).toBeNull()
      open()
      const row = results()[1]
      row.focus()
      act(() => row.click())
      expect(focus).not.toHaveBeenCalled()
      key(row, "Enter", { code: "Enter", repeat: true })
      releaseEnter(row, { code: "Enter" })
      expect(focus).not.toHaveBeenCalled()
      act(() => row.click())
      expect(focus).toHaveBeenCalledExactlyOnceWith("terminal-1")
    },
  )

  it.each([false, true])(
    "allows an ordinary click after reopening (Enter released while closed: %s)",
    (held) => {
      open()
      if (held) key(input(), "Enter")
      act(() => dialog()!.querySelector<HTMLButtonElement>(".icon-button")!.click())
      if (held) releaseEnter(trigger())
      open()
      act(() => results()[1].click())
      expect(focus).toHaveBeenCalledExactlyOnceWith("terminal-1")
    },
  )

  it("finds and activates an off-strip tab without filtering or remounting terminals", () => {
    expect(document.activeElement).toBe(outside)
    expect(dialog()).toBeNull()
    expect(mounted).toHaveBeenCalledTimes(30)
    const before = JSON.stringify(initialTabs)
    open()
    expect(results()).toHaveLength(30)
    expect(results()[0].getAttribute("aria-current")).toBe("true")
    search(" PROJECT-29 ")
    expect(results()).toHaveLength(1)
    expect(dialog()?.textContent).toContain("Tabs: 1 of 30")
    expect(container.querySelectorAll(".terminal-pane")).toHaveLength(30)
    key(input(), "Enter")
    releaseEnter(input())
    expect(focus).toHaveBeenCalledExactlyOnceWith("terminal-29")
    expect(dialog()).toBeNull()
    expect(
      container
        .querySelector(".terminal-pane.is-active [data-terminal-view]")
        ?.getAttribute("data-terminal-view"),
    ).toBe("terminal-29")
    expect(mounted).toHaveBeenCalledTimes(30)
    expect(unmounted).not.toHaveBeenCalled()
    expect(effect).not.toHaveBeenCalled()
    expect(JSON.stringify(initialTabs)).toBe(before)
  })

  it("distinguishes duplicate titles by path and preserves exited tabs", () => {
    const tabs = [tab(1, "Same"), { ...tab(2, "Same"), status: "exited" as const }]
    act(() => root.render(<Harness tabs={tabs} />))
    open()
    search("same")
    expect(results()).toHaveLength(2)
    key(input(), "Enter")
    releaseEnter(input())
    expect(focus).not.toHaveBeenCalled()
    expect(results()[1].textContent).toContain("/synthetic/project-2")
    act(() => results()[1].click())
    expect(focus).toHaveBeenCalledExactlyOnceWith("terminal-2")
    expect(effect).not.toHaveBeenCalled()
  })

  it.each(["en", "ru"] as const)(
    "filters identical title/path tabs by observed process state in %s without changing terminals",
    (language) => {
      const tabs: TerminalTab[] = [
        tab(1, "Same"),
        { ...tab(2, "Same"), status: "exited", success: true },
        { ...tab(3, "Same"), status: "exited", success: false },
        { ...tab(4, "Same"), status: "exited", success: null },
        { ...tab(5, "Same"), kind: "utility", activity: "thinking" },
      ].map((entry) => ({ ...entry, cwd: "/synthetic/same project" })) as TerminalTab[]
      act(() => root.render(<Harness tabs={tabs} language={language} />))
      const before = JSON.stringify(tabs)
      const mounts = mounted.mock.calls.length
      const unmounts = unmounted.mock.calls.length
      open()
      expect(results()).toHaveLength(5)
      const running = language === "ru" ? "Процесс запущен" : "Process running"
      const exited = language === "ru" ? "Процесс завершён" : "Process exited"
      expect(results()[0].textContent).toContain(running)
      expect(results()[1].textContent).toContain(exited)
      filterProcessState("running")
      expect(results()).toHaveLength(2)
      expect(results().every((result) => result.textContent?.includes(running))).toBe(true)
      filterProcessState("exited")
      expect(results()).toHaveLength(3)
      expect(results().every((result) => result.textContent?.includes(exited))).toBe(true)
      expect(dialog()?.textContent).toContain(
        language === "ru" ? "Вкладки: 3 из 5" : "Tabs: 3 of 5",
      )
      expect(container.querySelectorAll(".terminal-pane")).toHaveLength(5)
      expect(mounted).toHaveBeenCalledTimes(mounts)
      expect(unmounted).toHaveBeenCalledTimes(unmounts)
      expect(focus).not.toHaveBeenCalled()
      expect(effect).not.toHaveBeenCalled()
      expect(JSON.stringify(tabs)).toBe(before)
      act(() => results()[2].click())
      expect(focus).toHaveBeenCalledExactlyOnceWith("terminal-4")
    },
  )

  it.each(["en", "ru", "zh"] as const)(
    "finds only tabs waiting for current-run tool approval, without responding, in %s",
    (language) => {
      const tabs: TerminalTab[] = [
        { ...tab(0), toolApprovalScope: 4, toolApprovalPendingScope: null },
        { ...tab(1), toolApprovalScope: 0, toolApprovalPendingScope: 0 },
        { ...tab(2), toolApprovalScope: 4, toolApprovalPendingScope: 3 },
        { ...tab(3), toolApprovalScope: 3, toolApprovalPendingScope: 3, status: "exited" },
        tab(4),
        { ...tab(5), toolApprovalScope: 3, toolApprovalPendingScope: 3 },
      ]
      const unread = new Set(["terminal-5", "terminal-2"])
      const render = (tabs: TerminalTab[]) =>
        act(() =>
          root.render(<Harness tabs={tabs} language={language} tabsWithNewAnswers={unread} />),
        )
      render(tabs)
      const mounts = mounted.mock.calls.length
      const unmounts = unmounted.mock.calls.length
      open()
      expect(results()).toHaveLength(6)
      const select = filterProcessState("approval")
      expect(select.selectedOptions[0]?.textContent).toBe(t(language, "sessionApprovalPending"))
      const titles = () => results().map((button) => button.querySelector("strong")?.textContent)
      expect(titles()).toEqual(["Task 1", "Task 5"])
      search("project-2")
      expect(titles()).toEqual([])
      search("")
      act(() => dialog()!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click())
      expect(titles()).toEqual(["Task 5"])
      key(input(), "Enter")
      render(
        tabs.map((entry) =>
          entry.id === "terminal-5" ? { ...entry, toolApprovalPendingScope: null } : entry,
        ),
      )
      releaseEnter(input())
      expect(titles()).toEqual([])
      expect(focus).not.toHaveBeenCalled()
      expect(readBuffer).not.toHaveBeenCalled()
      expect(effect).not.toHaveBeenCalled()
      render(tabs)
      expect(titles()).toEqual(["Task 5"])
      expect(mounted).toHaveBeenCalledTimes(mounts)
      expect(unmounted).toHaveBeenCalledTimes(unmounts)
      act(() => results()[0].click())
      expect(focus).toHaveBeenCalledExactlyOnceWith("terminal-5")
      expect(effect).not.toHaveBeenCalled()
    },
  )

  it("only checks output of tabs waiting for tool approval on an explicit search", () => {
    const tabs = [tab(0), { ...tab(1), toolApprovalScope: 5, toolApprovalPendingScope: 5 }, tab(2)]
    const render = (tabs: TerminalTab[]) => act(() => root.render(<Harness tabs={tabs} />))
    render(tabs)
    readBuffer.mockReturnValue("match")
    open()
    setOutputMode()
    filterProcessState("approval")
    search("text")
    expect(readBuffer).not.toHaveBeenCalled()
    const check = dialog()!.querySelector<HTMLButtonElement>(".terminal-output-check")!
    act(() => check.click())
    expect(readBuffer.mock.calls).toEqual([["terminal-1", "text", "en"]])
    expect(results()).toHaveLength(1)
    render(
      tabs.map((entry) => (entry.id === "terminal-1" ? { ...entry, toolApprovalScope: 6 } : entry)),
    )
    expect(results()).toHaveLength(0)
    expect(readBuffer).toHaveBeenCalledTimes(1)
    expect(focus).not.toHaveBeenCalled()
    expect(effect).not.toHaveBeenCalled()
  })

  it.each([5, 6])(
    "does not revive a checked approval result when the tab requests approval again (scope %i)",
    (nextScope) => {
      const render = (scope: number, pending: number | null) =>
        act(() =>
          root.render(
            <Harness
              tabs={[
                tab(0),
                {
                  ...tab(1),
                  toolApprovalScope: scope,
                  toolApprovalPendingScope: pending,
                },
              ]}
            />,
          ),
        )
      render(5, 5)
      readBuffer.mockReturnValue("match")
      open()
      setOutputMode()
      filterProcessState("approval")
      search("text")
      const check = dialog()!.querySelector<HTMLButtonElement>(".terminal-output-check")!
      act(() => check.click())
      expect(results()).toHaveLength(1)
      readBuffer.mockReturnValue("none")
      render(nextScope, null)
      expect(results()).toHaveLength(0)
      render(nextScope, nextScope)
      expect(results()).toHaveLength(0)
      expect(dialog()?.textContent).toContain(t("en", "terminalTabPickerOutputChanged"))
      expect(readBuffer).toHaveBeenCalledTimes(1)
      act(() => check.click())
      expect(readBuffer).toHaveBeenCalledTimes(2)
      expect(results()).toHaveLength(0)
      expect(dialog()?.textContent).not.toContain(t("en", "terminalTabPickerOutputChanged"))
      readBuffer.mockReturnValue("match")
      act(() => check.click())
      expect(results()).toHaveLength(1)
      expect(readBuffer).toHaveBeenCalledTimes(3)
      expect(focus).not.toHaveBeenCalled()
      expect(effect).not.toHaveBeenCalled()
    },
  )

  it("cancels a held Enter when an approval result is rebound to a different run", () => {
    const render = (scope: number, label: string) =>
      act(() =>
        root.render(
          <Harness
            tabs={[
              tab(0),
              {
                ...tab(1, label),
                toolApprovalScope: scope,
                toolApprovalPendingScope: scope,
              },
            ]}
          />,
        ),
      )
    render(5, "Run A")
    open()
    filterProcessState("approval")
    expect(results()[0].querySelector("strong")?.textContent).toBe("Run A")
    key(input(), "Enter", { code: "Enter" })
    render(6, "Run B")
    expect(results()[0].querySelector("strong")?.textContent).toBe("Run B")
    releaseEnter(input(), { code: "Enter" })
    expect(focus).not.toHaveBeenCalled()
    expect(dialog()).not.toBeNull()
    key(input(), "Enter", { code: "Enter" })
    releaseEnter(input(), { code: "Enter" })
    expect(focus).toHaveBeenCalledExactlyOnceWith("terminal-1")
    expect(effect).not.toHaveBeenCalled()
  })

  it.each(["approval", "running"] as const)(
    "replaces the result button at a run handoff only under the approval filter (%s)",
    (filter) => {
      const render = (scope: number, label: string) =>
        act(() =>
          root.render(
            <Harness
              tabs={[
                tab(0),
                {
                  ...tab(1, label),
                  toolApprovalScope: scope,
                  toolApprovalPendingScope: scope,
                },
              ]}
            />,
          ),
        )
      render(5, "Run A")
      open()
      filterProcessState(filter)
      search("Run")
      const original = results()[0]
      original.focus()
      render(5, "Run A updated")
      expect(results()[0]).toBe(original)
      expect(document.activeElement).toBe(original)
      render(6, "Run B")
      const current = results()[0]
      expect(current.querySelector("strong")?.textContent).toBe("Run B")
      if (filter === "approval") {
        expect(original.isConnected).toBe(false)
        expect(current).not.toBe(original)
        expect(document.activeElement).toBe(dialog())
      } else {
        expect(current).toBe(original)
        expect(document.activeElement).toBe(current)
      }
      expect(focus).not.toHaveBeenCalled()
      expect(effect).not.toHaveBeenCalled()
      act(() => current.click())
      expect(focus).toHaveBeenCalledExactlyOnceWith("terminal-1")
    },
  )

  it("intersects process state with canonical search and current props without auto-selecting", () => {
    const tabs = [tab(1, "Café"), { ...tab(2, "Cafe\u0301"), status: "exited" as const }, tab(3)]
    act(() => root.render(<Harness tabs={tabs} />))
    open()
    search(" CAFE\u0301 ")
    filterProcessState("running")
    expect(results()).toHaveLength(1)
    expect(results()[0].textContent).toContain("/synthetic/project-1")
    results()[0].focus()
    const updated = [tabs[2], { ...tabs[0], status: "exited" as const }, tabs[1]]
    act(() => root.render(<Harness tabs={updated} />))
    expect(results()).toHaveLength(0)
    expect(document.activeElement).toBe(dialog())
    expect(input().value).toBe(" CAFE\u0301 ")
    expect(
      container.querySelector<HTMLSelectElement>(".terminal-tab-picker-process select")?.value,
    ).toBe("running")
    expect(dialog()?.textContent).toContain("Tabs: 0 of 3")
    key(input(), "Enter")
    releaseEnter(input())
    expect(focus).not.toHaveBeenCalled()
    filterProcessState("exited")
    expect(results()).toHaveLength(2)
    expect(results()[0].textContent).toContain("/synthetic/project-1")
    filterProcessState("all")
    search("project-3")
    expect(results()).toHaveLength(1)
    expect(results()[0].textContent).toContain("/synthetic/project-3")
    expect(effect).not.toHaveBeenCalled()
  })

  it("keeps native-select Escape and Enter local and guards filtered single-result selection", () => {
    const tabs = [tab(1), { ...tab(2), status: "exited" as const }]
    act(() => root.render(<Harness tabs={tabs} />))
    open()
    const select = filterProcessState("exited")
    select.focus()
    key(select, "Enter")
    expect(focus).not.toHaveBeenCalled()
    expect(key(select, "Escape").defaultPrevented).toBe(false)
    expect(dialog()).not.toBeNull()
    input().focus()
    for (const extra of [
      { isComposing: true },
      { keyCode: 229 },
      { ctrlKey: true },
      { shiftKey: true },
    ]) {
      key(input(), "Enter", extra)
      releaseEnter(input())
    }
    expect(focus).not.toHaveBeenCalled()
    key(input(), "Enter")
    releaseEnter(input())
    expect(focus).toHaveBeenCalledExactlyOnceWith("terminal-2")
    expect(effect).not.toHaveBeenCalled()
  })

  it("clears an empty tab search without changing the active terminal or remounting panes", () => {
    const tabs = [tab(0, "Alpha"), { ...tab(1, "Beta"), status: "exited" as const }]
    act(() => root.render(<Harness tabs={tabs} />))
    const mounts = mounted.mock.calls.length
    const unmounts = unmounted.mock.calls.length
    const reset = () =>
      [...dialog()!.querySelectorAll("button")].find(
        (button) => button.textContent === "Reset filters",
      )
    open()
    expect(reset()).toBeUndefined()
    const select = filterProcessState("exited")
    search("Alpha")
    expect(results()).toHaveLength(0)
    const button = reset()
    expect(button).toBeDefined()
    button!.focus()
    act(() => button!.click())
    expect(input().value).toBe("")
    expect(select.value).toBe("all")
    expect(document.activeElement).toBe(input())
    expect(results()).toHaveLength(2)
    expect(results()[0].getAttribute("aria-current")).toBe("true")
    expect(reset()).toBeUndefined()
    expect(mounted).toHaveBeenCalledTimes(mounts)
    expect(unmounted).toHaveBeenCalledTimes(unmounts)
    expect(focus).not.toHaveBeenCalled()
    expect(effect).not.toHaveBeenCalled()
  })

  it("traps focus after an empty filter and starts unfiltered on reopening", () => {
    open()
    const select = filterProcessState("exited")
    const onlyNew = dialog()!.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    act(() => onlyNew.click())
    expect(onlyNew.checked).toBe(true)
    search("missing")
    expect(results()).toHaveLength(0)
    const reset = [...dialog()!.querySelectorAll("button")].find(
      (button) => button.textContent === "Reset filters",
    )!
    select.focus()
    expect(key(select, "Tab").defaultPrevented).toBe(false)
    reset.focus()
    expect(key(reset, "Tab").defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(dialog()?.querySelector("button"))
    input().focus()
    key(input(), "Escape")
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(trigger())
    open()
    expect(input().value).toBe("")
    expect(dialog()!.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(false)
    expect(
      container.querySelector<HTMLSelectElement>(".terminal-tab-picker-process select")?.value,
    ).toBe("all")
    expect(results()).toHaveLength(30)
    expect(focus).not.toHaveBeenCalled()
    expect(effect).not.toHaveBeenCalled()
  })

  it.each(["en", "ru"] as const)(
    "shows known session activity separately from process state in %s",
    (language) => {
      const tabs = initialTabs.map((entry, index) => ({
        ...entry,
        label: "Same task",
        cwd: "/synthetic/same project",
        activity: index === 1 || index === 2 ? ("thinking" as const) : entry.activity,
        status: index === 4 ? ("exited" as const) : entry.status,
        kind: index === 5 ? ("utility" as const) : entry.kind,
      }))
      const runtimeStatusByTerminal = {
        "terminal-2": "error",
        "terminal-3": "fallback",
        "terminal-4": "error",
      } as const
      act(() => root.render(<Harness {...{ tabs, language, runtimeStatusByTerminal }} />))
      const before = JSON.stringify(tabs)
      const mounts = mounted.mock.calls.length
      const unmounts = unmounted.mock.calls.length
      open()
      expect(results()).toHaveLength(30)
      expect(results()[0].textContent).toContain(t(language, "terminalTabPickerStateRunning"))
      expect(results()[0].querySelectorAll("small")).toHaveLength(2)
      expect(results()[1].textContent).toContain(t(language, "sessionThinkingTitle"))
      expect(results()[2].textContent).toContain(t(language, "sessionErrorTitle"))
      expect(results()[2].textContent).not.toContain(t(language, "sessionThinkingTitle"))
      expect(results()[3].textContent).toContain(t(language, "sessionFallbackTitle"))
      expect(results()[4].textContent).toContain(t(language, "terminalTabPickerStateExited"))
      expect(results()[4].textContent).not.toContain(t(language, "sessionErrorTitle"))
      expect(results()[5].querySelectorAll("small")).toHaveLength(2)
      expect(results().some((result) => result.querySelector("[aria-live]"))).toBe(false)
      filterProcessState("running")
      expect(results()).toHaveLength(29)
      expect(results()[2].textContent).toContain(t(language, "sessionErrorTitle"))
      filterProcessState("exited")
      expect(results()).toHaveLength(1)
      expect(results()[0].textContent).not.toContain(t(language, "sessionErrorTitle"))
      expect(mounted).toHaveBeenCalledTimes(mounts)
      expect(unmounted).toHaveBeenCalledTimes(unmounts)
      expect(focus).not.toHaveBeenCalled()
      expect(effect).not.toHaveBeenCalled()
      expect(JSON.stringify(tabs)).toBe(before)
    },
  )

  it("updates known status without changing the focused result, query, process filter or terminal mounts", () => {
    const tabs = initialTabs.map((entry) =>
      entry.id === "terminal-29" ? { ...entry, activity: "thinking" as const } : entry,
    )
    act(() => root.render(<Harness tabs={tabs} />))
    open()
    search("project-29")
    filterProcessState("running")
    const result = results()[0]
    result.focus()
    const mounts = mounted.mock.calls.length
    const unmounts = unmounted.mock.calls.length
    for (const status of ["fallback", "error", "normal"] as const) {
      act(() =>
        root.render(<Harness tabs={tabs} runtimeStatusByTerminal={{ "terminal-29": status }} />),
      )
      expect(results()).toHaveLength(1)
      expect(results()[0]).toBe(result)
      expect(document.activeElement).toBe(result)
      expect(result.textContent).toContain(
        t(
          "en",
          status === "error"
            ? "sessionErrorTitle"
            : status === "fallback"
              ? "sessionFallbackTitle"
              : "sessionThinkingTitle",
        ),
      )
      expect(input().value).toBe("project-29")
      expect(
        container.querySelector<HTMLSelectElement>(".terminal-tab-picker-process select")?.value,
      ).toBe("running")
    }
    act(() => root.render(<Harness tabs={initialTabs} />))
    expect(result.querySelectorAll("small")).toHaveLength(2)
    expect(document.activeElement).toBe(result)
    expect(mounted).toHaveBeenCalledTimes(mounts)
    expect(unmounted).toHaveBeenCalledTimes(unmounts)
    expect(focus).not.toHaveBeenCalled()
    expect(effect).not.toHaveBeenCalled()
    act(() => result.click())
    expect(focus).toHaveBeenCalledExactlyOnceWith("terminal-29")
  })

  it("matches canonical text and case without changing the labels or paths", () => {
    const tabs = [tab(1, "Café"), tab(2, "Cafe\u0301"), tab(3, "CAFETERIA")]
    act(() => root.render(<Harness tabs={tabs} />))
    open()
    search(" CAFE\u0301 ")
    expect(results()).toHaveLength(2)
    expect(results()[0].textContent).toContain("Café")
    expect(results()[1].textContent).toContain("Cafe\u0301")
    search("ＣＡＦÉ")
    expect(results()).toHaveLength(0)
    expect(dialog()?.textContent).toContain("No matching open tabs")
    key(input(), "Enter")
    releaseEnter(input())
    expect(focus).not.toHaveBeenCalled()
    search("")
    expect(results()).toHaveLength(3)
  })

  it("restores the trigger on Escape, close and backdrop dismissal; reopening clears search", () => {
    for (const dismissal of ["escape", "button", "backdrop"]) {
      open()
      search("Task 29")
      if (dismissal === "escape") key(input(), "Escape")
      if (dismissal === "button")
        act(() => dialog()!.querySelector<HTMLButtonElement>(".icon-button")!.click())
      if (dismissal === "backdrop")
        act(() =>
          container
            .querySelector(".terminal-tab-picker-backdrop")!
            .dispatchEvent(new MouseEvent("mousedown", { bubbles: true })),
        )
      expect(dialog()).toBeNull()
      expect(document.activeElement).toBe(trigger())
      expect(focus).not.toHaveBeenCalled()
    }
    open()
    expect(input().value).toBe("")
    expect(results()).toHaveLength(30)
  })

  it("keeps composition and modified Enter from selecting or dismissing", () => {
    open()
    search("project-29")
    key(input(), "Enter", { isComposing: true })
    key(input(), "Escape", { isComposing: true })
    key(input(), "Enter", { keyCode: 229 })
    key(input(), "Escape", { keyCode: 229 })
    for (const modifier of ["ctrlKey", "metaKey", "altKey", "shiftKey"]) {
      key(input(), "Enter", { [modifier]: true })
      releaseEnter(input())
    }
    expect(dialog()).not.toBeNull()
    expect(input().value).toBe("project-29")
    expect(focus).not.toHaveBeenCalled()
  })

  it("contains Tab focus and prevents app shortcuts from escaping focused results", () => {
    open()
    search("project-29")
    const close = dialog()!.querySelector<HTMLButtonElement>(".icon-button")!
    close.focus()
    expect(key(close, "Tab", { shiftKey: true }).defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(results()[0])
    expect(key(results()[0], "Tab").defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(close)
    const listener = vi.fn()
    window.addEventListener("keydown", listener)
    try {
      key(results()[0], "w", { ctrlKey: true, code: "KeyW" })
      key(results()[0], "n", { metaKey: true, code: "KeyN" })
      expect(listener).not.toHaveBeenCalled()
    } finally {
      window.removeEventListener("keydown", listener)
    }
    expect(effect).not.toHaveBeenCalled()
  })

  it("uses current tab identities and metadata across removal, rename and reorder", () => {
    open()
    search("Task 2")
    expect(results()).toHaveLength(11)
    const updated = [tab(29, "Renamed"), tab(2), tab(1)]
    act(() => root.render(<Harness tabs={updated} />))
    expect(input().value).toBe("Task 2")
    expect(results()).toHaveLength(1)
    search("renamed")
    expect(results()).toHaveLength(1)
    act(() => root.render(<Harness tabs={[tab(2), tab(1)]} />))
    expect(results()).toHaveLength(0)
    key(input(), "Enter")
    releaseEnter(input())
    expect(focus).not.toHaveBeenCalled()
    search("project-1")
    act(() => results()[0].click())
    expect(focus).toHaveBeenCalledExactlyOnceWith("terminal-1")
  })

  it("does not reopen after all tabs disappear and a new tab arrives", () => {
    open()
    act(() => root.render(<Harness tabs={[]} />))
    expect(dialog()).toBeNull()
    expect(container.querySelector(".terminal-workspace")).toBeNull()
    expect(container.querySelector(".main-stage button")).not.toBeNull()
    act(() => root.render(<Harness tabs={[tab(99)]} />))
    expect(dialog()).toBeNull()
    expect(trigger().getAttribute("aria-expanded")).toBe("false")
    open()
    expect(results()).toHaveLength(1)
    expect(results()[0].textContent).toContain("Task 99")
  })

  it("updates localized labels without losing the query", () => {
    open()
    search("project-29")
    act(() => root.render(<Harness language="ru" />))
    expect(dialog()?.textContent).toContain("Найти открытую вкладку")
    expect(dialog()?.textContent).toContain("Вкладки: 1 из 30")
    expect(input().value).toBe("project-29")
    expect(input().getAttribute("aria-label")).toBe("Поиск по заголовку или пути проекта")
  })
})
