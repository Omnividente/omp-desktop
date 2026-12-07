/** @vitest-environment jsdom */

import { act, useEffect, useState, type ComponentProps } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { TerminalWorkspace } from "./TerminalWorkspace"
import type { SessionSummary, TerminalTab } from "./types"

const lifecycle = vi.hoisted(() => ({ mounts: [] as string[], disposals: [] as string[] }))

vi.mock("./TerminalView", () => ({
  TerminalView: ({ tab, active }: { tab: TerminalTab; active: boolean }) => {
    useEffect(() => {
      lifecycle.mounts.push(tab.id)
      return () => {
        lifecycle.disposals.push(tab.id)
      }
    }, [tab.id])
    return <div data-terminal-view={tab.id} data-active={active} />
  },
}))
vi.mock("./CompletedAnswers", () => ({
  CompletedAnswers: ({ active }: { active: boolean }) => <div data-answers-active={active} />,
}))

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const tabs: TerminalTab[] = ["one", "two"].map((id) => ({
  id,
  label: id,
  pinnedTitle: null,
  cwd: "/synthetic/project",
  processId: 42,
  sessionId: id,
  sessionPath: `/synthetic/${id}.jsonl`,
  status: "running",
  activity: "idle",
  exitCode: null,
  success: null,
  kind: "agent",
  switching: false,
  switchRecovery: null,
  primaryProviderPinned: false,
  primaryProviderPinPending: false,
}))

function Harness({
  launching = null,
  installingDesktopUpdate = false,
  language = "en",
  workspace = true,
  initialTabs = tabs,
  fullSessions = [],
  onCloseRequested,
}: {
  launching?: string | null
  installingDesktopUpdate?: boolean
  language?: "ru" | "en"
  workspace?: boolean
  initialTabs?: TerminalTab[]
  fullSessions?: SessionSummary[]
  onCloseRequested?: (id: string, complete: () => void) => void
} = {}) {
  const [activeTabId, setActiveTabId] = useState<string | null>("one")
  const [visibleTabs, setVisibleTabs] = useState(initialTabs)
  const callbacks = {
    onDiscardSwitchRecovery: vi.fn(),
    onCloseTab: (id: string) => {
      const complete = () => setVisibleTabs((current) => current.filter((tab) => tab.id !== id))
      if (onCloseRequested) onCloseRequested(id, complete)
      else complete()
    },
    onError: vi.fn(),
    onExit: vi.fn(),
    onLaunch: vi.fn(),
    onOpenFolder: vi.fn(),
    onReadTranscript: vi.fn(),
    onReady: vi.fn(),
    onReveal: vi.fn(),
    onSendSwitchRecovery: vi.fn(),
    onSwitch: vi.fn(),
    onTogglePrimaryProviderPin: vi.fn(),
    onToggleTitlePin: vi.fn(),
  }
  const props: ComponentProps<typeof TerminalWorkspace> = {
    ...callbacks,
    activeTabId,
    focusRequest: null,
    language,
    completedAnswersExpandFill: false,
    terminalFontFamily: "monospace",
    terminalFontSize: 14,
    launching,
    installingDesktopUpdate,
    ompConfig: null,
    runtime: {
      platform: "linux",
      arch: "x86_64",
      language,
      ompAvailable: true,
      ompExecutable: "synthetic-omp",
      ompVersion: "synthetic",
      sessionRoot: "/synthetic/sessions",
    },
    runtimeStatusByTerminal: {},
    selectedSession: null,
    selectedWorkspace: workspace
      ? {
          key: "project",
          name: "Synthetic project",
          path: "/synthetic/project",
          sessionCount: 0,
          lastActive: 0,
          pinned: false,
        }
      : null,
    tabs: visibleTabs,
    workspaceSessions: fullSessions.filter((session) => session.projectKey === "project"),
    fileJournalSessions: fullSessions,
    onFocusTab: setActiveTabId,
    onFocusTerminal: setActiveTabId,
    onShowWorkspace: () => setActiveTabId(null),
  }
  return <TerminalWorkspace {...props} />
}

describe("TerminalWorkspace project overview", () => {
  let root: Root
  let container: HTMLDivElement
  beforeEach(() => {
    lifecycle.mounts.length = 0
    lifecycle.disposals.length = 0
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })
  const overview = () => container.querySelector<HTMLButtonElement>(".workspace-overview-button")!

  it("passes independent native journals through the overview even when sessions are grouped", async () => {
    const api = await import("./api")
    const read = vi.spyOn(api, "readRecordedFileChanges").mockResolvedValue(null)
    const createdAt = "2026-12-03T10:00:00.000Z"
    function fixture(n: number, patch: Partial<SessionSummary> = {}): SessionSummary {
      const id = "345678ab-ff02-7000-aabb-" + String(n).padStart(12, "0")
      return {
        id,
        title: "Native journal " + n,
        pinnedTitle: null,
        cwd: "/synthetic/project",
        projectKey: "project",
        filePath: "/synthetic/sessions/" + createdAt.replaceAll(/[:.]/g, "-") + "_" + id + ".jsonl",
        parentSessionPath: null,
        createdAt,
        updatedAt: n,
        model: null,
        thinkingLevel: null,
        configuredThinkingLevel: null,
        source: "omp",
        hasMessages: true,
        primaryProviderPinned: false,
        ...patch,
      }
    }
    const parent = fixture(1)
    const child = fixture(2, { parentSessionPath: parent.filePath })
    const ambiguous = fixture(3)
    const foreign = { ...ambiguous, projectKey: "other", cwd: "/synthetic/other" }
    const aliased = fixture(4, { cwd: "/synthetic\\project" })
    try {
      act(() =>
        root.render(
          <Harness initialTabs={[]} fullSessions={[aliased, ambiguous, child, parent, foreign]} />,
        ),
      )
      expect(container.querySelector(".recent-list")?.textContent).not.toContain(parent.title)
      const panel = container.querySelector(".project-file-journal")!
      act(() => panel.querySelector<HTMLButtonElement>("h2 button")!.click())
      const input = panel.querySelector("input")!
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          "item.ts",
        )
        input.dispatchEvent(new Event("input", { bubbles: true }))
      })
      await act(async () =>
        panel
          .querySelector("form")!
          .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
      )
      expect(read.mock.calls).toEqual([[child], [parent]])
    } finally {
      read.mockRestore()
    }
  })

  it("keeps terminal instances mounted while showing the overview and returning to a tab", () => {
    act(() => root.render(<Harness />))
    const nodes = Array.from(container.querySelectorAll("[data-terminal-view]"))
    overview().focus()
    act(() => overview().click())
    expect(container.querySelector(".workspace-home h1")?.textContent).toBe("Synthetic project")
    expect(overview().getAttribute("aria-pressed")).toBe("true")
    expect(container.querySelector(".terminal-pane.is-active")).toBeNull()
    expect(container.querySelector(".terminal-meta")?.textContent).toBe("")
    expect(container.querySelector('[data-terminal-view][data-active="true"]')).toBeNull()
    expect(container.querySelector('[data-answers-active="true"]')).toBeNull()
    expect(document.activeElement).toBe(overview())
    act(() => overview().click())
    expect(Array.from(container.querySelectorAll("[data-terminal-view]"))).toEqual(nodes)
    act(() => container.querySelector<HTMLButtonElement>(".terminal-tab > button")!.click())
    expect(container.querySelector(".workspace-home")).toBeNull()
    expect(container.querySelector('[data-terminal-view="one"]')?.getAttribute("data-active")).toBe(
      "true",
    )
    expect(Array.from(container.querySelectorAll("[data-terminal-view]"))).toEqual(nodes)
    expect(lifecycle.mounts).toEqual(["one", "two"])
    expect(lifecycle.disposals).toEqual([])
  })

  it("toggles the last two visited tabs rather than their neighbours and does not remount them", () => {
    const three = { ...tabs[0], id: "three", label: "three" }
    act(() => root.render(<Harness initialTabs={[...tabs, three]} />))
    const previous = container.querySelector<HTMLButtonElement>(".terminal-previous-tab")!
    expect(previous.disabled).toBe(true)
    const headers = container.querySelectorAll<HTMLButtonElement>(
      ".terminal-tab > button:first-child",
    )
    act(() => headers[2].click())
    expect(previous.title).toContain("one")
    previous.focus()
    act(() => previous.click())
    expect(container.querySelector(".terminal-tab.is-active button")?.textContent).toContain("one")
    expect(previous.title).toContain("three")
    expect(document.activeElement).toBe(previous)
    act(() => previous.click())
    expect(container.querySelector(".terminal-tab.is-active button")?.textContent).toContain(
      "three",
    )
    act(() => overview().click())
    expect(previous.title).toContain("three")
    act(() => previous.click())
    expect(container.querySelector(".terminal-tab.is-active button")?.textContent).toContain(
      "three",
    )
    expect(lifecycle.mounts).toEqual(["one", "two", "three"])
    expect(lifecycle.disposals).toEqual([])
  })

  it("does not return to a closed or never visited tab", () => {
    const three = { ...tabs[0], id: "three", label: "three" }
    act(() => root.render(<Harness initialTabs={[...tabs, three]} />))
    const previous = container.querySelector<HTMLButtonElement>(".terminal-previous-tab")!
    act(() =>
      container
        .querySelectorAll<HTMLButtonElement>(".terminal-tab > button:first-child")[2]
        .click(),
    )
    act(() => container.querySelector<HTMLButtonElement>(".terminal-tab .tab-close")!.click())
    expect(previous.disabled).toBe(true)
    expect(container.querySelector(".terminal-tab.is-active button")?.textContent).toContain(
      "three",
    )
  })

  it.each([{ launching: "new" }, { installingDesktopUpdate: true }])(
    "does not switch during %j",
    (props) => {
      act(() => root.render(<Harness {...props} />))
      expect(overview().disabled).toBe(true)
      act(() => overview().click())
      expect(container.querySelector(".workspace-home")).toBeNull()
    },
  )

  it("can show the no-project view without closing terminals", () => {
    act(() => root.render(<Harness workspace={false} />))
    act(() => overview().click())
    expect(container.querySelector(".empty-workspace")).not.toBeNull()
    expect(container.querySelectorAll("[data-terminal-view]")).toHaveLength(2)
    expect(lifecycle.disposals).toEqual([])
  })

  it("preserves newer outside focus across ordinary overview rerenders", () => {
    act(() => root.render(<Harness />))
    act(() => overview().click())
    const outside = document.createElement("input")
    document.body.append(outside)
    outside.focus()
    act(() => root.render(<Harness language="ru" />))
    expect(overview().getAttribute("aria-label")).toBe("Обзор проекта")
    expect(document.activeElement).toBe(outside)
    expect(container.querySelector(".workspace-home")).not.toBeNull()
    outside.remove()
  })
  it.each([0, 1, 2])(
    "keeps keyboard focus on a surviving header after closing overview tab %s",
    (index) => {
      const third = { ...tabs[1], id: "three", label: "three", sessionId: "three" }
      act(() => root.render(<Harness initialTabs={[...tabs, third]} />))
      act(() => overview().click())
      const close = container.querySelectorAll<HTMLButtonElement>(".tab-close")[index]
      close.focus()
      act(() => close.click())
      const headers = container.querySelectorAll<HTMLButtonElement>(
        ".terminal-tab > button:first-child",
      )
      expect(document.activeElement).toBe(headers[Math.min(index, headers.length - 1)])
      expect(container.querySelector(".workspace-home")).not.toBeNull()
      expect(container.querySelector(".terminal-pane.is-active")).toBeNull()
      expect(lifecycle.mounts).toEqual(["one", "two", "three"])
      expect(lifecycle.disposals).toEqual([["one", "two", "three"][index]])
    },
  )

  it("does not take newer in-workspace focus after a delayed close", () => {
    let complete: () => void = () => undefined
    act(() =>
      root.render(
        <Harness
          onCloseRequested={(_id, finish) => {
            complete = finish
          }}
        />,
      ),
    )
    act(() => overview().click())
    const close = container.querySelector<HTMLButtonElement>(".tab-close")!
    close.focus()
    act(() => close.click())
    overview().focus()
    act(() => complete())
    expect(document.activeElement).toBe(overview())
  })

  it("restores only after a delayed background close removes its focused control", () => {
    let complete: () => void = () => undefined
    const onCloseRequested = (_id: string, finish: () => void) => {
      complete = finish
    }
    act(() => root.render(<Harness onCloseRequested={onCloseRequested} />))
    act(() => overview().click())
    const close = container.querySelector<HTMLButtonElement>(".tab-close")!
    close.focus()
    act(() => close.click())
    act(() => root.render(<Harness language="ru" onCloseRequested={onCloseRequested} />))
    expect(document.activeElement).toBe(close)
    expect(lifecycle.disposals).toEqual([])
    act(() => complete())
    expect(document.activeElement).toBe(
      container.querySelector(".terminal-tab > button:first-child"),
    )
    expect(container.querySelector(".terminal-pane.is-active")).toBeNull()
  })

  it.each(["pointer", "focus"])("preserves newer outside %s during a delayed close", (mode) => {
    let complete: () => void = () => undefined
    act(() =>
      root.render(
        <Harness
          onCloseRequested={(_id, finish) => {
            complete = finish
          }}
        />,
      ),
    )
    act(() => overview().click())
    const close = container.querySelector<HTMLButtonElement>(".tab-close")!
    close.focus()
    act(() => close.click())
    const outside = document.createElement("button")
    document.body.append(outside)
    if (mode === "pointer") outside.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    else outside.focus()
    act(() => complete())
    expect(document.activeElement).toBe(mode === "pointer" ? document.body : outside)
    outside.remove()
  })

  it("does not move focus for a pointer close that did not own keyboard focus", () => {
    act(() => root.render(<Harness />))
    act(() => overview().click())
    overview().focus()
    act(() => container.querySelector<HTMLButtonElement>(".tab-close")!.click())
    expect(document.activeElement).toBe(overview())
  })

  it("closes background tabs from overview without activating another", () => {
    act(() => root.render(<Harness />))
    act(() => overview().click())
    const close = () => container.querySelector<HTMLButtonElement>(".tab-close")!
    close().focus()
    act(() => close().click())
    expect(container.querySelector(".workspace-home")).not.toBeNull()
    expect(container.querySelector(".terminal-pane.is-active")).toBeNull()
    expect(lifecycle.mounts).toEqual(["one", "two"])
    expect(lifecycle.disposals).toEqual(["one"])
    close().focus()
    act(() => close().click())
    expect(container.querySelector(".workspace-home")).not.toBeNull()
    expect(container.querySelectorAll("[data-terminal-view]")).toHaveLength(0)
    expect(document.activeElement).toBe(container.querySelector(".button.primary"))
    expect(lifecycle.disposals).toEqual(["one", "two"])
  })
})
