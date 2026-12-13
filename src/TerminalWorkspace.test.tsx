/** @vitest-environment jsdom */

import { act, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { TerminalWorkspace } from "./TerminalWorkspace"
import type { TerminalTab } from "./types"
import { reorderTerminalTabs } from "./uiUtils"

vi.mock("./TerminalView", () => ({
  TerminalView: ({ tab, terminalFontSize }: { tab: TerminalTab; terminalFontSize: number }) => (
    <div data-terminal-view={tab.id} data-font-size={terminalFontSize} />
  ),
}))

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

function tab(id: string, label: string): TerminalTab {
  return {
    id,
    label,
    pinnedTitle: null,
    cwd: "/tmp/project",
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

const initialTabs = [
  tab("terminal-1", "First"),
  tab("terminal-2", "Second"),
  tab("terminal-3", "Third"),
]

function Harness({
  startingTabs = initialTabs,
  closeResult,
  hasWorkspace = true,
  ompAvailable = true,
  activeTabId = "terminal-1",
  focusRequest = null,
  visibleTabs,
  terminalFontSize = 14,
  launching = null,
  onSetTabWorkingLabel,
}: {
  startingTabs?: TerminalTab[]
  closeResult?: Promise<boolean>
  hasWorkspace?: boolean
  ompAvailable?: boolean
  activeTabId?: string | null
  focusRequest?: { terminalId: string; sequence: number } | null
  visibleTabs?: TerminalTab[]
  terminalFontSize?: number
  launching?: string | null
  onSetTabWorkingLabel?: (terminalId: string, value: string | null) => void
} = {}) {
  const [tabs, setTabs] = useState(startingTabs)
  return (
    <TerminalWorkspace
      activeTabId={activeTabId}
      focusRequest={focusRequest}
      language="en"
      completedAnswersExpandFill={false}
      terminalFontFamily="monospace"
      terminalFontSize={terminalFontSize}
      launching={launching}
      installingDesktopUpdate={false}
      ompConfig={null}
      runtime={{
        platform: "windows",
        arch: "x86_64",
        language: "en",
        ompAvailable,
        ompExecutable: "omp",
        ompVersion: "omp/18.0.11",
        sessionRoot: "/tmp/sessions",
      }}
      runtimeStatusByTerminal={{}}
      selectedSession={null}
      selectedWorkspace={
        hasWorkspace
          ? {
              key: "project",
              path: "/tmp/project",
              name: "Project",
              sessionCount: 0,
              lastActive: 0,
              pinned: false,
            }
          : null
      }
      tabs={visibleTabs ?? tabs}
      workspaceSessions={[]}
      onCloseTab={(id) => {
        const close = () => setTabs((current) => current.filter((candidate) => candidate.id !== id))
        if (closeResult) {
          void closeResult.then((accepted) => {
            if (accepted) close()
          })
        } else {
          close()
        }
      }}
      onDiscardSwitchRecovery={vi.fn()}
      onError={vi.fn()}
      onExit={vi.fn()}
      onFocusTab={vi.fn()}
      onFocusTerminal={vi.fn()}
      onShowWorkspace={vi.fn()}
      onLaunch={vi.fn()}
      onOpenFolder={vi.fn()}
      onReadTranscript={vi.fn()}
      onReady={vi.fn()}
      onReorderTabs={(draggedId, targetId) =>
        setTabs((current) => reorderTerminalTabs(current, draggedId, targetId))
      }
      onReveal={vi.fn()}
      onSendSwitchRecovery={vi.fn()}
      onSwitch={vi.fn()}
      onTogglePrimaryProviderPin={vi.fn()}
      onToggleTitlePin={vi.fn()}
      onSetTabTextSize={(id, textSizeOverride) =>
        setTabs((current) =>
          current.map((currentTab) =>
            currentTab.id === id ? { ...currentTab, textSizeOverride } : currentTab,
          ),
        )
      }
      onSetTabWorkingLabel={onSetTabWorkingLabel}
    />
  )
}

function dispatchDrag(source: Element, target: Element) {
  const values = new Map<string, string>()
  const dataTransfer = {
    setData: (type: string, value: string) => values.set(type, value),
    getData: (type: string) => values.get(type) ?? "",
  }
  const dragStart = new Event("dragstart", { bubbles: true, cancelable: true })
  Object.defineProperty(dragStart, "dataTransfer", { value: dataTransfer })
  source.dispatchEvent(dragStart)
  const drop = new Event("drop", { bubbles: true, cancelable: true })
  Object.defineProperty(drop, "dataTransfer", { value: dataTransfer })
  target.dispatchEvent(drop)
}

describe("TerminalWorkspace tab drag and drop", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => root.render(<Harness />))
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it("reports the actual exit state even with stale activity and keeps the close action separate", () => {
    const ended = initialTabs.map((t, idx): TerminalTab => ({
      ...t,
      status: "exited",
      activity: "thinking",
      success: [true, false, null][idx],
    }))
    act(() => root.render(<Harness visibleTabs={ended} />))
    const tabs = container.querySelectorAll(".terminal-tab.is-exited")
    expect(tabs).toHaveLength(3)
    expect(container.querySelector(".terminal-tab-thinking")).toBeNull()
    for (const [i, msg] of [
      "Process completed successfully",
      "Process exited with an error",
      "Process exited",
    ].entries()) {
      expect(tabs[i].querySelector("button")?.getAttribute("aria-label")).toContain(msg)
    }
    expect(tabs[1].querySelector(".status-dot.is-error")).not.toBeNull()
  })

  it("moves the dragged tab to the dropped tab position", () => {
    const tabs = () => Array.from(container.querySelectorAll<HTMLElement>(".terminal-tab"))
    const labels = () =>
      Array.from(container.querySelectorAll<HTMLElement>(".terminal-tab-label"), (node) =>
        node.textContent?.trim(),
      )

    expect(labels()).toEqual(["First", "Second", "Third"])
    act(() => dispatchDrag(tabs()[0]!, tabs()[2]!))
    expect(labels()).toEqual(["Second", "Third", "First"])

    act(() => dispatchDrag(tabs()[2]!, tabs()[0]!))
    expect(labels()).toEqual(["First", "Second", "Third"])
  })
})

describe("TerminalWorkspace temporary text size", () => {
  it("uses the current default until overridden, isolates open tabs, and suspends the control while a launch is pending", () => {
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    const render = (activeTabId: string, terminalFontSize = 14, launching: string | null = null) =>
      act(() => root.render(<Harness {...{ activeTabId, terminalFontSize, launching }} />))
    const select = () =>
      container.querySelector<HTMLSelectElement>('select[aria-label="Text size in this tab"]')!
    const change = (value: string) => {
      const field = select()
      field.value = value
      act(() => field.dispatchEvent(new Event("change", { bubbles: true })))
    }
    const size = (id: string) =>
      container
        .querySelector(`[data-terminal-view="terminal-${id}"]`)
        ?.getAttribute("data-font-size")

    try {
      render("terminal-1")
      expect(select().selectedOptions[0]?.textContent).toBe("Default: 14 px")
      change("24")
      expect([size("1"), size("2")]).toEqual(["24", "14"])
      const firstTerminal = container.querySelector('[data-terminal-view="terminal-1"]')
      render("terminal-2", 16)
      expect(select().value).toBe("")
      expect([size("1"), size("2")]).toEqual(["24", "16"])
      change("8")
      render("terminal-1", 16)
      expect(select().value).toBe("24")
      expect(container.querySelector('[data-terminal-view="terminal-1"]')).toBe(firstTerminal)
      change("")
      expect([size("1"), size("2")]).toEqual(["16", "8"])
      render("terminal-1", 16, "new")
      expect(select().disabled).toBe(true)
      render("terminal-3", 16)
      expect([select().disabled, select().value, size("3")]).toEqual([false, "", "16"])
      expect(size("2")).toBe("8")
    } finally {
      act(() => root.unmount())
      container.remove()
    }
  })
})

it("revokes the working-name editor when its original tab ceases to be active", () => {
  const box = document.createElement("div")
  document.body.appendChild(box)
  const root = createRoot(box)
  const save = vi.fn()
  const render = (activeTabId: string) =>
    act(() => root.render(<Harness activeTabId={activeTabId} onSetTabWorkingLabel={save} />))
  try {
    render("terminal-1")
    act(() => box.querySelector<HTMLButtonElement>(".terminal-tab-label-trigger")!.click())
    const original = box.querySelector<HTMLFormElement>(".terminal-tab-label-form")!
    expect(original.isConnected).toBe(true)
    render("terminal-2")
    expect(box.querySelector(".terminal-tab-label-dialog")).toBeNull()
    act(() => original.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })))
    expect(save).not.toHaveBeenCalled()
    render("terminal-1")
    expect(box.querySelector(".terminal-tab-label-dialog")).toBeNull()
  } finally {
    act(() => root.unmount())
    box.remove()
  }
})

it("uses the working name for previous-tab navigation and keeps its automatic name searchable", () => {
  const box = document.createElement("div")
  document.body.appendChild(box)
  const root = createRoot(box)
  const startingTabs = [
    { ...tab("terminal-1", "Automatic original"), workingLabel: "Investigate startup" },
    tab("terminal-2", "Other"),
  ]
  const render = (activeTabId: string) =>
    act(() => root.render(<Harness {...{ startingTabs, activeTabId }} />))
  try {
    render("terminal-1")
    render("terminal-2")
    const previous = box.querySelector<HTMLButtonElement>(".terminal-previous-tab")!
    expect(previous.title).toBe("Return to tab “Investigate startup”")
    act(() => previous.click())
    expect(document.activeElement).toBe(previous)
    act(() => box.querySelector<HTMLButtonElement>(".terminal-tab-picker-trigger")!.click())
    const picker = box.querySelector<HTMLElement>(".terminal-tab-picker")!
    const input = picker.querySelector<HTMLInputElement>("input[type=search]")!
    for (const needle of ["Investigate startup", "Automatic original"]) {
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          needle,
        )
        input.dispatchEvent(new Event("input", { bubbles: true }))
      })
      const results = picker.querySelectorAll(".terminal-tab-picker-results button")
      expect(results).toHaveLength(1)
      expect(results[0].textContent).toContain("Investigate startup")
      expect(results[0].textContent).toContain("Automatic original")
    }
  } finally {
    act(() => root.unmount())
    box.remove()
  }
})

describe("TerminalWorkspace keyboard tab reorder", () => {
  let container: HTMLDivElement
  let root: Root
  const labels = () =>
    Array.from(container.querySelectorAll(".terminal-tab-label"), (node) => node.textContent)
  const header = (label: string) =>
    Array.from(
      container.querySelectorAll<HTMLButtonElement>(".terminal-tab > button:first-child"),
    ).find((button) => button.querySelector(".terminal-tab-label")?.textContent === label)!
  const press = (target: Element, key: string, overrides: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent("keydown", {
      key,
      altKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
      ...overrides,
    })
    act(() => target.dispatchEvent(event))
    return event
  }

  beforeEach(() => {
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    act(() => root.render(<Harness />))
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it("moves the focused tab in either direction while preserving selection and focus", () => {
    const button = header("Second")
    button.focus()
    expect(press(button, "ArrowRight").defaultPrevented).toBe(true)
    expect(labels()).toEqual(["First", "Third", "Second"])
    expect(document.activeElement).toBe(button)
    expect(
      container.querySelector(".terminal-tab.is-active .terminal-tab-label")?.textContent,
    ).toBe("First")
    expect(container.querySelector('[aria-live="polite"].sr-only')?.textContent).toBe(
      "Second: tab 3 of 3",
    )
    press(button, "ArrowLeft")
    expect(labels()).toEqual(["First", "Second", "Third"])
    expect(document.activeElement).toBe(button)
    expect(container.querySelector('[aria-live="polite"].sr-only')?.textContent).toBe(
      "Second: tab 2 of 3",
    )
  })

  it("announces literal user labels without treating them as template tokens", () => {
    act(() =>
      root.render(<Harness visibleTabs={[tab("a", "$& {position} {count}"), tab("b", "Other")]} />),
    )
    press(header("$& {position} {count}"), "ArrowRight")
    expect(container.querySelector('[aria-live="polite"].sr-only')?.textContent).toBe(
      "$& {position} {count}: tab 2 of 2",
    )
  })

  it("does not wrap at either end", () => {
    press(header("First"), "ArrowLeft")
    press(header("Third"), "ArrowRight")
    expect(labels()).toEqual(["First", "Second", "Third"])
    expect(container.querySelector('[aria-live="polite"].sr-only')?.textContent).toBe("")
  })

  it.each([
    { altKey: false },
    { shiftKey: false },
    { ctrlKey: true },
    { metaKey: true },
    { isComposing: true },
    { keyCode: 229 },
  ])("leaves other modifiers and composition untouched: %j", (overrides) => {
    expect(press(header("Second"), "ArrowRight", overrides).defaultPrevented).toBe(false)
    expect(labels()).toEqual(["First", "Second", "Third"])
  })

  it("does not consume ordinary arrows, other keys, or already handled events", () => {
    expect(
      press(header("Second"), "ArrowRight", { altKey: false, shiftKey: false }).defaultPrevented,
    ).toBe(false)
    expect(press(header("Second"), "Enter").defaultPrevented).toBe(false)
    const event = new KeyboardEvent("keydown", {
      key: "ArrowRight",
      altKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    })
    event.preventDefault()
    act(() => header("Second").dispatchEvent(event))
    expect(labels()).toEqual(["First", "Second", "Third"])
  })

  it("does not reorder from close controls or the terminal pane", () => {
    expect(press(container.querySelector(".tab-close")!, "ArrowRight").defaultPrevented).toBe(false)
    expect(press(container.querySelector(".terminal-pane")!, "ArrowRight").defaultPrevented).toBe(
      false,
    )
    expect(labels()).toEqual(["First", "Second", "Third"])
  })

  it("tracks the current order after repeated moves and mouse reorder", () => {
    const button = header("First")
    button.focus()
    press(button, "ArrowRight")
    press(button, "ArrowRight", { repeat: true })
    expect(labels()).toEqual(["Second", "Third", "First"])
    act(() => dispatchDrag(button.parentElement!, header("Second").parentElement!))
    expect(labels()).toEqual(["First", "Second", "Third"])
    press(button, "ArrowRight")
    expect(labels()).toEqual(["Second", "First", "Third"])
  })

  it("reveals an explicitly keyboard-moved header without scrolling ancestors or later rerenders", () => {
    const strip = container.querySelector<HTMLDivElement>(".terminal-tabs-scroll")!
    const stage = container.querySelector<HTMLElement>(".main-stage")!
    const originalRect = Element.prototype.getBoundingClientRect
    const rect = (left: number, width: number) => ({ left, right: left + width, width }) as DOMRect
    const geometry = vi
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: Element) {
        if (this === strip) return rect(100, 308)
        if (this.classList.contains("terminal-tab")) {
          const index = Array.from(strip.querySelectorAll(".terminal-tab")).indexOf(this)
          return rect(104 + index * 200 - strip.scrollLeft, 180)
        }
        return originalRect.call(this)
      })
    Object.defineProperties(strip, {
      clientLeft: { configurable: true, value: 4 },
      clientWidth: { configurable: true, value: 300 },
      scrollWidth: { configurable: true, value: 600 },
    })
    try {
      stage.scrollTop = 42
      stage.scrollLeft = 19
      strip.scrollTop = 7
      const button = header("First")
      button.focus()
      press(button, "ArrowRight")
      expect(strip.scrollLeft).toBe(80)
      press(button, "ArrowRight")
      expect(strip.scrollLeft).toBe(280)
      press(button, "ArrowLeft")
      expect(strip.scrollLeft).toBe(200)
      expect(document.activeElement).toBe(button)
      expect(stage.scrollTop).toBe(42)
      expect(stage.scrollLeft).toBe(19)
      expect(strip.scrollTop).toBe(7)
      strip.scrollLeft = 17
      act(() => root.render(<Harness />))
      expect(strip.scrollLeft).toBe(17)
      act(() => dispatchDrag(button.parentElement!, header("Third").parentElement!))
      expect(strip.scrollLeft).toBe(17)
    } finally {
      geometry.mockRestore()
    }
  })

  it("advertises the scoped shortcut on tab selectors only", () => {
    expect(header("Second").getAttribute("aria-keyshortcuts")).toBe(
      "Alt+Shift+ArrowLeft Alt+Shift+ArrowRight",
    )
    expect(header("Second").title).toContain("Move tab")
    expect(container.querySelector(".tab-close")?.hasAttribute("aria-keyshortcuts")).toBe(false)
  })
})

describe("TerminalWorkspace last-tab focus", () => {
  let container: HTMLDivElement
  let outside: HTMLInputElement
  let root: Root
  const lastTab = [tab("terminal-1", "Last")]

  beforeEach(() => {
    outside = document.createElement("input")
    outside.setAttribute("aria-label", "Outside workspace")
    container = document.createElement("div")
    document.body.append(outside, container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    outside.remove()
  })

  function closeButton() {
    return container.querySelector<HTMLButtonElement>(".tab-close")!
  }

  function primaryAction() {
    return container.querySelector<HTMLButtonElement>(".main-stage .button.primary")!
  }

  function deferredClose() {
    let finish!: (accepted: boolean) => void
    const result = new Promise<boolean>((resolve) => {
      finish = resolve
    })
    return { result, finish }
  }

  it("moves focus from the removed last tab to New session", () => {
    act(() => root.render(<Harness startingTabs={lastTab} />))
    closeButton().focus()
    act(() => closeButton().click())
    expect(document.activeElement).toBe(primaryAction())
  })

  it("does not autofocus an initially empty workspace", () => {
    outside.focus()
    act(() => root.render(<Harness startingTabs={[]} />))
    expect(document.activeElement).toBe(outside)
  })

  it("uses Open folder when no workspace is selected", () => {
    act(() => root.render(<Harness startingTabs={lastTab} hasWorkspace={false} />))
    closeButton().focus()
    act(() => closeButton().click())
    expect(document.activeElement).toBe(primaryAction())
  })

  it("uses an enabled Home action when the runtime is unavailable", () => {
    act(() => root.render(<Harness startingTabs={lastTab} ompAvailable={false} />))
    closeButton().focus()
    act(() => closeButton().click())
    expect(primaryAction().disabled).toBe(true)
    expect(document.activeElement).toBe(container.querySelector(".workspace-path"))
  })

  it("preserves focus moved outside while an async close is pending", async () => {
    const pending = deferredClose()
    act(() => root.render(<Harness startingTabs={lastTab} closeResult={pending.result} />))
    closeButton().focus()
    act(() => closeButton().click())
    outside.focus()
    await act(async () => pending.finish(true))
    expect(container.querySelector(".workspace-home")).not.toBeNull()
    expect(document.activeElement).toBe(outside)
  })

  it("does not reclaim focus after an outside pointer action", async () => {
    const pending = deferredClose()
    act(() => root.render(<Harness startingTabs={lastTab} closeResult={pending.result} />))
    const button = closeButton()
    button.focus()
    act(() => button.click())
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    button.blur()
    await act(async () => pending.finish(true))
    expect(container.querySelector(".workspace-home")).not.toBeNull()
    expect(document.activeElement).toBe(document.body)
  })

  it("keeps the tab and its focus when closing is cancelled", async () => {
    const pending = deferredClose()
    act(() => root.render(<Harness startingTabs={lastTab} closeResult={pending.result} />))
    const button = closeButton()
    button.focus()
    act(() => button.click())
    await act(async () => pending.finish(false))
    expect(closeButton()).toBe(button)
    expect(document.activeElement).toBe(button)
  })
})

describe("TerminalWorkspace selected-header reveal", () => {
  let container: HTMLDivElement
  let outside: HTMLTextAreaElement
  let root: Root
  let viewportWidth: number
  let contentWidth: number
  let headerWidth: number
  let stripLeft: number

  const strip = () => container.querySelector<HTMLDivElement>(".terminal-tabs-scroll")!
  const rect = (left: number, width: number) =>
    ({
      left,
      right: left + width,
      width,
      top: 20,
      bottom: 50,
      height: 30,
      x: left,
      y: 20,
    }) as DOMRect

  function observeResize() {
    const observers = new Set<() => void>()
    vi.stubGlobal(
      "ResizeObserver",
      class implements ResizeObserver {
        private targets = new Set<Element>()
        private notify: () => void
        constructor(callback: ResizeObserverCallback) {
          this.notify = () =>
            callback(
              Array.from(this.targets, (target) => ({ target }) as ResizeObserverEntry),
              this,
            )
          observers.add(this.notify)
        }
        observe(target: Element) {
          this.targets.add(target)
        }
        unobserve(target: Element) {
          this.targets.delete(target)
        }
        disconnect() {
          observers.delete(this.notify)
          this.targets.clear()
        }
      },
    )
    return () => {
      for (const notify of [...observers]) notify()
    }
  }

  beforeEach(() => {
    viewportWidth = 300
    contentWidth = 1200
    headerWidth = 100
    stripLeft = 120
    container = document.createElement("div")
    outside = document.createElement("textarea")
    document.body.append(outside, container)
    root = createRoot(container)
    const originalRect = Element.prototype.getBoundingClientRect
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      if (this.classList.contains("terminal-tabs-scroll")) return rect(stripLeft, viewportWidth + 8)
      if (this.classList.contains("terminal-tab")) {
        const label = this.querySelector(".terminal-tab-label")?.textContent
        const start = label === "First" ? 0 : label === "Second" ? 360 : 720
        return rect(stripLeft + 4 + start - strip().scrollLeft, headerWidth)
      }
      return originalRect.call(this)
    })
    vi.spyOn(Element.prototype, "clientLeft", "get").mockReturnValue(4)
    vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(function (this: Element) {
      return this.classList.contains("terminal-tabs-scroll") ? viewportWidth : 0
    })
    vi.spyOn(Element.prototype, "scrollWidth", "get").mockImplementation(function (this: Element) {
      return this.classList.contains("terminal-tabs-scroll") ? contentWidth : 0
    })
  })

  afterEach(() => {
    act(() => root.unmount())
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    container.remove()
    outside.remove()
  })

  it("pages in either direction without changing selection or remounting terminals", () => {
    act(() => root.render(<Harness />))
    const left = container.querySelector<HTMLButtonElement>('[aria-label="Scroll tabs left"]')!
    const right = container.querySelector<HTMLButtonElement>('[aria-label="Scroll tabs right"]')!
    const terminals = [...container.querySelectorAll("[data-terminal-view]")]
    expect(left.disabled).toBe(true)
    expect(right.disabled).toBe(false)
    act(() => right.click())
    expect(strip().scrollLeft).toBe(240)
    expect(left.disabled).toBe(false)
    act(() => {
      right.click()
      right.click()
      right.click()
      right.click()
    })
    expect(strip().scrollLeft).toBe(900)
    expect(right.disabled).toBe(true)
    act(() => left.click())
    expect(strip().scrollLeft).toBe(660)
    expect(
      container.querySelector(".terminal-tab.is-active .terminal-tab-label")?.textContent,
    ).toBe("First")
    expect([...container.querySelectorAll("[data-terminal-view]")]).toEqual(terminals)
  })

  it("reveals a keyboard-focused hidden header without selecting it", () => {
    act(() => root.render(<Harness />))
    const target = container.querySelector<HTMLButtonElement>('[aria-label^="Third —"]')!
    act(() => target.focus())
    expect(strip().scrollLeft).toBe(520)
    expect(document.activeElement).toBe(target)
    expect(
      container.querySelector(".terminal-tab.is-active .terminal-tab-label")?.textContent,
    ).toBe("First")
  })

  it("updates end controls after resize and keeps manual scroll on title updates", () => {
    act(() => root.render(<Harness />))
    const right = container.querySelector<HTMLButtonElement>('[aria-label="Scroll tabs right"]')!
    viewportWidth = contentWidth
    act(() => window.dispatchEvent(new Event("resize")))
    expect(right.disabled).toBe(true)
    viewportWidth = 300
    act(() => window.dispatchEvent(new Event("resize")))
    expect(right.disabled).toBe(false)
    act(() => right.click())
    act(() =>
      root.render(
        <Harness
          visibleTabs={initialTabs.map((tab) => ({ ...tab, label: tab.label + " updated" }))}
        />,
      ),
    )
    expect(strip().scrollLeft).toBe(240)
  })

  it.each(["observer", "window"] as const)(
    "re-reveals the current active header when its viewport changes through %s",
    (source) => {
      const notifyResize = observeResize()
      viewportWidth = 640
      act(() => root.render(<Harness />))
      act(() => root.render(<Harness activeTabId="terminal-3" />))
      expect(strip().scrollLeft).toBe(180)
      const terminals = [...container.querySelectorAll("[data-terminal-view]")]
      const ancestor = container.querySelector<HTMLElement>(".main-stage")!
      ancestor.scrollTop = 42
      ancestor.scrollLeft = 19
      strip().scrollTop = 7
      outside.focus()
      const focus = vi.spyOn(HTMLElement.prototype, "focus")

      // A wider window can move controls onto the tab row and narrow its viewport.
      viewportWidth = 260
      stripLeft = 400
      act(() =>
        source === "observer" ? notifyResize() : window.dispatchEvent(new Event("resize")),
      )
      expect(strip().scrollLeft).toBe(560)
      expect(document.activeElement).toBe(outside)
      expect(focus).not.toHaveBeenCalled()
      expect(strip().scrollTop).toBe(7)
      expect(ancestor.scrollTop).toBe(42)
      expect(ancestor.scrollLeft).toBe(19)
      expect([...container.querySelectorAll("[data-terminal-view]")]).toEqual(terminals)
      expect(
        container.querySelector(".terminal-tab.is-active .terminal-tab-label")?.textContent,
      ).toBe("Third")
    },
  )

  it("keeps the focused header visible on viewport resize without selecting or focusing a tab", () => {
    const notifyResize = observeResize()
    viewportWidth = 640
    act(() => root.render(<Harness />))
    const close = container.querySelector<HTMLButtonElement>(
      ".terminal-tab:nth-child(3) .tab-close",
    )!
    act(() => close.focus())
    expect(strip().scrollLeft).toBe(180)
    const focus = vi.spyOn(HTMLElement.prototype, "focus")
    viewportWidth = 260
    act(notifyResize)
    expect(strip().scrollLeft).toBe(560)
    expect(document.activeElement).toBe(close)
    expect(focus).not.toHaveBeenCalled()
    expect(
      container.querySelector(".terminal-tab.is-active .terminal-tab-label")?.textContent,
    ).toBe("First")
  })

  it("ignores content-only resize notifications but retains viewport changes across title updates", () => {
    const notifyResize = observeResize()
    viewportWidth = 640
    act(() => root.render(<Harness activeTabId="terminal-3" />))
    strip().scrollLeft = 17
    headerWidth = 160
    contentWidth = 1400
    act(notifyResize)
    expect(strip().scrollLeft).toBe(17)

    viewportWidth = 220
    act(() =>
      root.render(
        <Harness
          activeTabId="terminal-3"
          visibleTabs={initialTabs.map((item) => ({ ...item, label: item.label + " updated" }))}
        />,
      ),
    )
    expect(strip().scrollLeft).toBe(17)
    act(notifyResize)
    expect(strip().scrollLeft).toBe(660)
    strip().scrollLeft = 23
    act(notifyResize)
    act(() => window.dispatchEvent(new Event("resize")))
    expect(strip().scrollLeft).toBe(23)
  })

  it("attaches the wheel listener when opening the first tab and after returning home", () => {
    act(() => root.render(<Harness visibleTabs={[]} />))
    for (let cycle = 0; cycle < 2; cycle++) {
      act(() => root.render(<Harness visibleTabs={initialTabs} />))
      const currentStrip = strip()
      const event = new WheelEvent("wheel", { deltaY: 80, cancelable: true })
      act(() => currentStrip.dispatchEvent(event))
      expect(event.defaultPrevented).toBe(true)
      expect(currentStrip.scrollLeft).toBe(80)
      act(() => root.render(<Harness visibleTabs={[]} />))
      const detachedEvent = new WheelEvent("wheel", { deltaY: 80, cancelable: true })
      currentStrip.dispatchEvent(detachedEvent)
      expect(detachedEvent.defaultPrevented).toBe(false)
      expect(currentStrip.scrollLeft).toBe(80)
    }
  })

  it("maps an ordinary mouse wheel but leaves horizontal gestures, zoom and boundaries native", () => {
    act(() => root.render(<Harness />))
    const wheel = (init: WheelEventInit) => {
      const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init })
      act(() => strip().dispatchEvent(event))
      return event.defaultPrevented
    }
    expect(wheel({ deltaY: 3, deltaMode: 1 })).toBe(true)
    expect(strip().scrollLeft).toBe(48)
    expect(wheel({ deltaX: 20, deltaY: 10 })).toBe(false)
    expect(wheel({ ctrlKey: true, deltaY: 10 })).toBe(false)
    expect(strip().scrollLeft).toBe(48)
    expect(wheel({ deltaY: -100 })).toBe(true)
    expect(strip().scrollLeft).toBe(0)
    expect(wheel({ deltaY: -100 })).toBe(false)
  })

  it("reveals selection to either side using the strip's bordered viewport only", () => {
    act(() => root.render(<Harness />))
    const ancestor = container.querySelector<HTMLElement>(".main-stage")!
    ancestor.scrollTop = 42
    ancestor.scrollLeft = 19
    strip().scrollTop = 7
    outside.focus()
    act(() => root.render(<Harness activeTabId="terminal-3" />))
    expect(strip().scrollLeft).toBe(520)
    act(() => root.render(<Harness activeTabId="terminal-1" />))
    expect(strip().scrollLeft).toBe(0)
    expect(strip().scrollTop).toBe(7)
    expect(ancestor.scrollTop).toBe(42)
    expect(ancestor.scrollLeft).toBe(19)
    expect(document.activeElement).toBe(outside)
  })

  it("reveals a newly created selected header", () => {
    act(() => root.render(<Harness visibleTabs={initialTabs.slice(0, 2)} />))
    act(() => root.render(<Harness visibleTabs={initialTabs} activeTabId="terminal-3" />))
    expect(strip().scrollLeft).toBe(520)
  })

  it("re-reveals only a newer matching explicit focus request", () => {
    const render = (terminalId: string, sequence: number) => {
      act(() =>
        root.render(<Harness activeTabId="terminal-3" focusRequest={{ terminalId, sequence }} />),
      )
    }
    render("terminal-3", 10)
    strip().scrollLeft = 0
    render("terminal-3", 10)
    expect(strip().scrollLeft).toBe(0)
    render("terminal-3", 9)
    expect(strip().scrollLeft).toBe(0)
    render("terminal-2", 11)
    expect(strip().scrollLeft).toBe(0)
    render("terminal-3", 10)
    expect(strip().scrollLeft).toBe(0)
    render("terminal-3", 12)
    expect(strip().scrollLeft).toBe(520)
  })

  it("preserves manual scroll on status/title updates, reorder and ordinary rerenders", () => {
    act(() => root.render(<Harness activeTabId="terminal-3" />))
    strip().scrollLeft = 17
    const updated = initialTabs.map((item) =>
      item.id === "terminal-3"
        ? { ...item, label: "Updated", activity: "thinking" as const }
        : item,
    )
    act(() => root.render(<Harness activeTabId="terminal-3" visibleTabs={updated} />))
    expect(strip().scrollLeft).toBe(17)
    act(() =>
      root.render(<Harness activeTabId="terminal-3" visibleTabs={[...updated].reverse()} />),
    )
    expect(strip().scrollLeft).toBe(17)
    act(() =>
      root.render(<Harness activeTabId="terminal-3" visibleTabs={[...updated].reverse()} />),
    )
    expect(strip().scrollLeft).toBe(17)
  })

  it("aligns an oversized header at its start and clamps to the scrollable range", () => {
    headerWidth = 500
    act(() => root.render(<Harness activeTabId="terminal-3" />))
    expect(strip().scrollLeft).toBe(720)
    contentWidth = 950
    act(() => root.render(<Harness activeTabId="terminal-2" />))
    expect(strip().scrollLeft).toBe(360)
    act(() => root.render(<Harness activeTabId="terminal-3" />))
    expect(strip().scrollLeft).toBe(650)
  })

  it("does not scroll an already visible header", () => {
    act(() => root.render(<Harness />))
    strip().scrollLeft = 300
    act(() => root.render(<Harness activeTabId="terminal-2" />))
    expect(strip().scrollLeft).toBe(300)
  })

  it.each(["hidden", "invalid", "missing"] as const)(
    "consumes a reveal with %s geometry without retrying on ordinary renders",
    (problem) => {
      if (problem === "hidden") viewportWidth = 0
      if (problem === "invalid") stripLeft = Number.NaN
      act(() =>
        root.render(
          <Harness
            activeTabId="terminal-3"
            visibleTabs={problem === "missing" ? initialTabs.slice(0, 2) : initialTabs}
          />,
        ),
      )
      expect(strip().scrollLeft).toBe(0)
      viewportWidth = 300
      stripLeft = 120
      act(() => root.render(<Harness activeTabId="terminal-3" visibleTabs={initialTabs} />))
      expect(strip().scrollLeft).toBe(0)
      act(() =>
        root.render(
          <Harness
            activeTabId="terminal-3"
            focusRequest={{ terminalId: "terminal-3", sequence: 1 }}
          />,
        ),
      )
      expect(strip().scrollLeft).toBe(520)
    },
  )
})
