/** @vitest-environment jsdom */
import { act } from "react"
import { createRoot } from "react-dom/client"
import { expect, it, vi } from "vitest"
import { SessionList, type SessionListProps } from "./SessionList"
import type { SessionSummary } from "./types"
;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true
const noop = () => undefined
function data(n: number, chain = false): SessionSummary[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `s${i}`,
    title: `Session ${i}`,
    pinnedTitle: null,
    cwd: "/synthetic",
    projectKey: "/synthetic",
    filePath: `/synthetic/${i}.jsonl`,
    parentSessionPath: chain && i > 0 ? `/synthetic/${i - 1}.jsonl` : null,
    createdAt: "2026-10-01T00:00:00Z",
    updatedAt: i + 1,
    model: null,
    thinkingLevel: null,
    configuredThinkingLevel: null,
    source: "omp",
    hasMessages: true,
    primaryProviderPinned: false,
  }))
}
function props(sessions: SessionSummary[], search = ""): SessionListProps {
  return {
    allSessions: sessions,
    visibleSessions: search ? sessions.filter((s) => s.id === "s0") : sessions,
    workspaceSessionsCount: sessions.length,
    lang: "en",
    search,
    onSearchChange: noop,
    onClearSearch: noop,
    selectedSessionId: null,
    launching: null,
    renamingSessionId: null,
    renameValue: "",
    deletingSessionId: null,
    tabs: [],
    platform: "linux",
    onSelectSession: noop,
    onLaunchSession: noop,
    onNewSession: noop,
    onLoadTranscript: noop,
    onStartRename: noop,
    onToggleTitlePin: noop,
    onDeleteSession: noop,
    onSubmitRename: noop,
    onRenameValueChange: noop,
    onRenameKeyDown: noop,
    onOpenCodex: noop,
    onImportOmp: noop,
    onRevealWorkspace: noop,
    selectedWorkspacePath: "/synthetic",
    selectedWorkspaceName: "Synthetic",
    canLaunch: true,
  }
}

it("reuses fixed-row layout during scroll and still invalidates changed session data", async () => {
  const frames = new Map<number, FrameRequestCallback>()
  let nextFrame = 0
  const requestFrame = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    frames.set(++nextFrame, callback)
    return nextFrame
  })
  const cancelFrame = vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
    frames.delete(id)
  })
  const scroll = async (el: HTMLElement, y: number) => {
    await act(async () => {
      el.scrollTop = y
      el.dispatchEvent(new Event("scroll"))
      expect(frames.size).toBe(1)
      const pending = [...frames.values()]
      frames.clear()
      for (const callback of pending) callback(performance.now())
    })
  }
  let reads = 0
  const sessions = data(10000).map((session) => {
    const id = session.id
    return {
      ...session,
      get id() {
        reads += 1
        return id
      },
    }
  })
  const div = document.createElement("div")
  document.body.append(div)
  const root = createRoot(div)
  try {
    await act(async () => root.render(<SessionList {...props(sessions)} />))
    const list = div.querySelector<HTMLElement>(".session-list")!
    expect(div.querySelector(".session-select")?.getAttribute("aria-label")).toBe("Session 9999")
    reads = 0
    await scroll(list, 570)
    expect(div.querySelector(".session-select")?.getAttribute("aria-label")).toBe("Session 9997")
    // Counts include actual row rendering; layout must not walk all 10,000 keys.
    expect(reads).toBeLessThan(1000)
    expect(div.querySelectorAll(".session-item").length).toBeLessThanOrEqual(26)
    reads = 0
    await scroll(list, 1140)
    expect(div.querySelector(".session-select")?.getAttribute("aria-label")).toBe("Session 9987")
    expect(reads).toBeLessThan(1000)
    await act(async () => root.render(<SessionList {...props(sessions, "s0")} />))
    await scroll(list, 0)
    expect(div.querySelectorAll(".session-item")).toHaveLength(1)
    expect(div.textContent).toContain("Session 0")
    const replacement = data(2).map((session) => ({
      ...session,
      title: `Replacement ${session.id}`,
    }))
    await act(async () => root.render(<SessionList {...props(replacement)} />))
    expect(div.querySelectorAll(".session-item")).toHaveLength(2)
    expect(div.textContent).toContain("Replacement s1")
    expect(div.textContent).not.toContain("Session 0")
  } finally {
    await act(async () => root.unmount())
    div.remove()
    requestFrame.mockRestore()
    cancelFrame.mockRestore()
  }
})

it("keeps the filtered archive reading position when the same project rail hides and reopens", async () => {
  const model = "archive/model"
  const sessions = data(420).map((session, index) => ({
    ...session,
    model: index < 400 ? model : "other/model",
  }))
  const sameProject = props(sessions)
  const div = document.createElement("div")
  document.body.append(div)
  const root = createRoot(div)
  const modelSelect = () => div.querySelector<HTMLSelectElement>(".session-model-filter select")!
  const listElement = () => div.querySelector<HTMLElement>(".session-list")!
  const nextFrame = () =>
    new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()))
  const rowHeight = 57
  const position = (list: HTMLElement) => {
    const spacer = list.firstElementChild as HTMLElement
    const spacerHeight = Number.parseFloat(spacer.style.height)
    const rows = [...list.querySelectorAll<HTMLElement>(".session-select")]
    const firstVisible = Math.floor((list.scrollTop - spacerHeight) / rowHeight)
    return {
      top: list.scrollTop,
      firstVirtual: rows[0]?.getAttribute("aria-label"),
      anchor: rows[firstVisible]?.getAttribute("aria-label"),
      offset: list.scrollTop - spacerHeight - firstVisible * rowHeight,
    }
  }
  try {
    await act(async () => root.render(<SessionList {...sameProject} revealed />))
    expect(div.querySelector(".workspace-session-heading h2")?.getAttribute("title")).toBe(
      "Synthetic",
    )
    const selector = modelSelect()
    expect([...selector.options].map((option) => option.value)).toContain(JSON.stringify(model))
    await act(async () => {
      selector.value = JSON.stringify(model)
      selector.dispatchEvent(new Event("change", { bubbles: true }))
    })
    expect(modelSelect().value).toBe(JSON.stringify(model))
    expect(div.querySelector(".session-select")?.getAttribute("aria-label")).toBe("Session 399")
    expect(div.querySelectorAll(".session-item").length).toBeLessThan(30)

    const list = listElement()
    await act(async () => {
      list.scrollTop = 200 * rowHeight + 19
      list.dispatchEvent(new Event("scroll"))
      await nextFrame()
    })
    const before = position(list)
    expect(before).toEqual({
      top: 11419,
      firstVirtual: "Session 207",
      anchor: "Session 199",
      offset: 19,
    })
    expect(list.querySelector('[aria-label="Session 399"]')).toBeNull()

    await act(async () => root.render(<SessionList {...sameProject} revealed={false} />))
    expect(list.isConnected).toBe(false)
    expect(div.querySelector(".session-list")).toBeNull()
    expect(div.querySelectorAll(".session-item")).toHaveLength(0)
    expect(div.querySelector(".session-model-filter")).toBeNull()

    await act(async () => root.render(<SessionList {...sameProject} revealed />))
    await act(async () => nextFrame())
    expect(div.querySelector(".workspace-session-heading h2")?.getAttribute("title")).toBe(
      "Synthetic",
    )
    expect(modelSelect().value).toBe(JSON.stringify(model))
    const reopened = listElement()
    expect(reopened).not.toBe(list)
    expect(
      position(reopened),
      "same project and filter must retain the virtual anchor and intra-row offset",
    ).toEqual(before)
  } finally {
    await act(async () => root.unmount())
    div.remove()
  }
})

it("restores an exact archive anchor across new rows even when the hide precedes the scroll frame", async () => {
  const frames = new Map<number, FrameRequestCallback>()
  let nextFrame = 0
  const requestFrame = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    frames.set(++nextFrame, callback)
    return nextFrame
  })
  const cancelFrame = vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
    frames.delete(id)
  })
  const sessions = data(320)
  const initial = props(sessions)
  const div = document.createElement("div")
  document.body.append(div)
  const root = createRoot(div)
  try {
    await act(async () => root.render(<SessionList {...initial} revealed />))
    const list = div.querySelector<HTMLElement>(".session-list")!
    expect(list.querySelector(".session-select")?.getAttribute("aria-label")).toBe("Session 319")
    await act(async () => {
      list.scrollTop = 150 * 57 + 23
      list.dispatchEvent(new Event("scroll"))
      expect(frames.size).toBe(1)
      // The target has not been virtualized yet. The hide must use actual scrollTop.
      expect(list.querySelector('[aria-label="Session 169"]')).toBeNull()
      root.render(<SessionList {...initial} revealed={false} />)
    })
    expect(list.isConnected).toBe(false)
    expect(div.querySelector(".session-list")).toBeNull()
    expect(frames.size).toBe(0)
    const inserted = data(5).map((session, index) => ({
      ...session,
      id: `new-${index}`,
      filePath: `/synthetic/new-${index}.jsonl`,
      title: `New ${index}`,
      updatedAt: 1000 + index,
    }))
    const updated = props([...inserted, ...sessions])
    await act(async () => root.render(<SessionList {...updated} revealed={false} />))
    expect(div.querySelector(".session-list")).toBeNull()
    await act(async () => root.render(<SessionList {...updated} revealed />))
    const reopened = div.querySelector<HTMLElement>(".session-list")!
    expect(reopened.scrollTop).toBe(155 * 57 + 23)
    const rows = [...reopened.querySelectorAll<HTMLElement>(".session-select")]
    const spacer = Number.parseFloat((reopened.firstElementChild as HTMLElement).style.height)
    const first = Math.floor((reopened.scrollTop - spacer) / 57)
    expect(rows[first]?.getAttribute("aria-label")).toBe("Session 169")
    expect(reopened.scrollTop - spacer - first * 57).toBe(23)
    expect(rows.length).toBeLessThan(30)
  } finally {
    await act(async () => root.unmount())
    div.remove()
    requestFrame.mockRestore()
    cancelFrame.mockRestore()
  }
})

it.each([
  "owner-aba",
  "query-aba",
  "selection-aba",
  "native-pin-aba",
  "removed",
  "removed-returned",
  "replaced",
  "ambiguous",
  "collapsed-group",
] as const)(
  "discards a hidden archive position when the anchor or reading intent is no longer valid (%s)",
  async (mode) => {
    const sessions = data(320, mode === "collapsed-group")
    const initial = props(sessions)
    const div = document.createElement("div")
    document.body.append(div)
    const root = createRoot(div)
    const nextFrame = () =>
      new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()))
    const render = (view: SessionListProps, revealed: boolean) =>
      act(async () => root.render(<SessionList {...view} revealed={revealed} />))
    const anchor = sessions[169]
    try {
      await render(initial, true)
      if (mode === "collapsed-group") {
        const expand = div.querySelector<HTMLButtonElement>(".session-group-actions button")!
        expect(expand.disabled).toBe(false)
        await act(async () => expand.click())
      }
      const list = div.querySelector<HTMLElement>(".session-list")!
      await act(async () => {
        list.scrollTop = 150 * 57 + 23
        list.dispatchEvent(new Event("scroll"))
        await nextFrame()
      })
      expect(list.scrollTop).toBe(8573)
      expect(list.querySelector('[aria-label="Session 169"]')).not.toBeNull()
      await render(initial, false)
      expect(list.isConnected).toBe(false)
      expect(div.querySelector(".session-list")).toBeNull()
      let reopen = initial
      if (mode === "owner-aba") {
        const other = sessions.map((session) => ({
          ...session,
          cwd: "/other",
          projectKey: "/other",
          filePath: `/other/${session.id}.jsonl`,
        }))
        await render(
          { ...props(other), selectedWorkspacePath: "/other", selectedWorkspaceName: "Other" },
          false,
        )
        await render(initial, false)
      } else if (mode === "query-aba") {
        await render(props(sessions, "s0"), false)
        await render(initial, false)
      } else if (mode === "selection-aba") {
        await render({ ...initial, selectedSessionId: sessions[0].id }, false)
        await render(initial, false)
      } else if (mode === "native-pin-aba") {
        await render(
          {
            ...initial,
            nativePinLocate: {
              id: anchor.id,
              filePath: anchor.filePath,
              cwd: anchor.cwd,
              createdAt: anchor.createdAt,
              selectionRequest: 1,
              workspaceRequest: 1,
            },
          },
          false,
        )
        await render(initial, false)
      } else if (mode === "removed" || mode === "removed-returned") {
        const removed = props(sessions.filter((session) => session.id !== anchor.id))
        if (mode === "removed-returned") {
          await render(removed, false)
          await render(initial, false)
        } else reopen = removed
      } else if (mode === "replaced") {
        reopen = props(
          sessions.map((session) =>
            session.id === anchor.id
              ? { ...session, id: "replacement", createdAt: "2026-10-02T00:00:00Z" }
              : session,
          ),
        )
      } else if (mode === "ambiguous") {
        reopen = props([
          ...sessions,
          { ...anchor, id: "ambiguous", createdAt: "2026-10-02T00:00:00Z" },
        ])
      }
      expect(div.querySelector(".session-list")).toBeNull()
      await render(reopen, true)
      await act(async () => nextFrame())
      const restored = div.querySelector<HTMLElement>(".session-list")!
      expect(restored.scrollTop).toBe(0)
      expect(restored.querySelector(".session-select")?.getAttribute("aria-label")).toBe(
        "Session 319",
      )
      if (mode === "collapsed-group")
        expect(restored.querySelectorAll(".session-item")).toHaveLength(1)
    } finally {
      await act(async () => root.unmount())
      div.remove()
    }
  },
)

it.each(["bottom-one", "bottom-zero", "padding-boundary-insertion"] as const)(
  "retains the exact reading anchor with native-like padded scroll metrics (%s)",
  async (mode) => {
    const sessions = data(320)
    const initial = props(sessions)
    const viewport = mode === "bottom-zero" ? 460 : 459
    const style = document.createElement("style")
    style.textContent =
      ".session-list { padding-top: 2px !important; padding-bottom: 4px !important; }"
    document.head.append(style)
    const clientHeight = vi
      .spyOn(HTMLElement.prototype, "clientHeight", "get")
      .mockImplementation(function (this: HTMLElement) {
        return this.classList.contains("session-list") ? viewport : 0
      })
    const scrollHeight = vi
      .spyOn(HTMLElement.prototype, "scrollHeight", "get")
      .mockImplementation(function (this: HTMLElement) {
        if (!this.classList.contains("session-list")) return 0
        return [...this.children].reduce(
          (height, child) => height + (Number.parseFloat((child as HTMLElement).style.height) || 0),
          6,
        )
      })
    const nativeScrollTop = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!.set!
    const scrollTop = vi
      .spyOn(HTMLElement.prototype, "scrollTop", "set")
      .mockImplementation(function (this: HTMLElement, value: number) {
        nativeScrollTop.call(
          this,
          this.classList.contains("session-list")
            ? Math.max(0, Math.min(value, this.scrollHeight - this.clientHeight))
            : value,
        )
      })
    const div = document.createElement("div")
    document.body.append(div)
    const root = createRoot(div)
    const nextFrame = () =>
      new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()))
    const position = (list: HTMLElement) => {
      const padding = Number.parseFloat(getComputedStyle(list).paddingTop)
      const spacer = Number.parseFloat((list.firstElementChild as HTMLElement).style.height)
      const rows = [...list.querySelectorAll<HTMLElement>(".session-select")]
      const relative = list.scrollTop - padding - spacer
      const first = Math.floor(relative / 57)
      return {
        top: list.scrollTop,
        anchor: rows[first]?.getAttribute("aria-label"),
        offset: relative - first * 57,
      }
    }
    try {
      await act(async () => root.render(<SessionList {...initial} revealed />))
      const list = div.querySelector<HTMLElement>(".session-list")!
      expect(getComputedStyle(list).paddingTop).toBe("2px")
      expect(getComputedStyle(list).paddingBottom).toBe("4px")
      expect(list.clientHeight).toBe(viewport)
      expect(list.scrollHeight).toBe(320 * 57 + 6)
      const boundary = mode === "padding-boundary-insertion"
      const top = boundary ? 100 * 57 + 1 : list.scrollHeight - list.clientHeight
      await act(async () => {
        list.scrollTop = top
        list.dispatchEvent(new Event("scroll"))
        await nextFrame()
      })
      const before = position(list)
      expect(before).toEqual(
        boundary
          ? { top: 5701, anchor: "Session 220", offset: 56 }
          : { top, anchor: "Session 7", offset: 460 - viewport },
      )
      await act(async () => root.render(<SessionList {...initial} revealed={false} />))
      expect(list.isConnected).toBe(false)
      expect(div.querySelector(".session-list")).toBeNull()
      const current = boundary
        ? props([
            ...sessions,
            {
              ...sessions[220],
              id: "between",
              filePath: "/synthetic/between.jsonl",
              title: "Between",
              updatedAt: 220.5,
            },
          ])
        : initial
      await act(async () => root.render(<SessionList {...current} revealed />))
      await act(async () => nextFrame())
      const reopened = div.querySelector<HTMLElement>(".session-list")!
      expect(reopened.clientHeight).toBe(viewport)
      expect(reopened.scrollHeight).toBe((boundary ? 321 : 320) * 57 + 6)
      expect(
        position(reopened),
        "the padded native viewport must restore the exact visual anchor and offset",
      ).toEqual(before)
    } finally {
      await act(async () => root.unmount())
      div.remove()
      style.remove()
      scrollTop.mockRestore()
      scrollHeight.mockRestore()
      clientHeight.mockRestore()
    }
  },
)
