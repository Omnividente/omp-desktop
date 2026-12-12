/** @vitest-environment jsdom */
import { act, StrictMode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { SessionList, type SessionListProps } from "./SessionList"
import type { SessionSummary } from "./types"

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const noop = () => undefined
function sessions(count: number, prefix = "chain"): SessionSummary[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `${prefix}-${index}`,
    title: `${prefix} ${index}`,
    pinnedTitle: null,
    cwd: "/synthetic",
    projectKey: "synthetic",
    filePath: `/synthetic/${prefix}-${index}.jsonl`,
    parentSessionPath: index > 0 ? `/synthetic/${prefix}-${index - 1}.jsonl` : null,
    createdAt: "2026-10-01T00:00:00Z",
    updatedAt: index + 1,
    model: null,
    thinkingLevel: null,
    configuredThinkingLevel: null,
    source: "omp",
    hasMessages: true,
    primaryProviderPinned: false,
  }))
}
function props(allSessions: SessionSummary[]): SessionListProps {
  return {
    allSessions,
    visibleSessions: allSessions,
    workspaceSessionsCount: allSessions.length,
    lang: "en",
    search: "",
    onSearchChange: noop,
    onClearSearch: noop,
    selectedSessionId: null,
    launching: null,
    renamingSessionId: null,
    renameValue: "",
    deletingSessionId: null,
    tabs: [],
    platform: "linux",
    onSelectSession: vi.fn(),
    onLaunchSession: vi.fn(),
    onNewSession: vi.fn(),
    onLoadTranscript: vi.fn(),
    onStartRename: noop,
    onToggleTitlePin: vi.fn(),
    onDeleteSession: vi.fn(),
    onSubmitRename: noop,
    onRenameValueChange: noop,
    onRenameKeyDown: noop,
    onOpenCodex: vi.fn(),
    onImportOmp: vi.fn(),
    onRevealWorkspace: vi.fn(),
    selectedWorkspacePath: "/synthetic",
    selectedWorkspaceName: "Synthetic",
    canLaunch: true,
  }
}
let container: HTMLDivElement
let root: Root
let current: SessionListProps
let frames: Map<number, FrameRequestCallback>
let nextFrame: number
async function render(overrides: Partial<SessionListProps> = {}) {
  current = { ...current, ...overrides }
  await act(async () => root.render(<SessionList {...current} />))
}
function button(label: string) {
  const node = Array.from(container.querySelectorAll("button")).find(
    (node) => node.textContent === label || node.getAttribute("aria-label") === label,
  )
  expect(node).toBeDefined()
  return node!
}
async function click(label: string) {
  const node = button(label)
  await act(async () => {
    node.focus()
    node.click()
  })
  return node
}
function titles() {
  return Array.from(container.querySelectorAll(".session-select"), (node) =>
    node.getAttribute("aria-label"),
  )
}
async function scroll(top: number) {
  await act(async () => {
    const list = container.querySelector<HTMLElement>(".session-list")!
    list.scrollTop = top
    list.dispatchEvent(new Event("scroll"))
    const pending = [...frames.values()]
    frames.clear()
    for (const callback of pending) callback(performance.now())
  })
}
beforeEach(() => {
  frames = new Map()
  nextFrame = 0
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    frames.set(++nextFrame, callback)
    return nextFrame
  })
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => frames.delete(id))
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  current = props([...sessions(3, "alpha"), ...sessions(2, "beta"), ...sessions(1, "single")])
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

it("expands every nested group and collapses back to the same roots without launching or selecting", async () => {
  await render()
  expect(titles()).toEqual(["alpha 2", "beta 1", "single 0"])
  const expand = await click("Expand all")
  expect(titles()).toEqual(["alpha 2", "alpha 1", "alpha 0", "beta 1", "beta 0", "single 0"])
  expect(document.activeElement).toBe(expand)
  await click("Expand all")
  expect(titles()).toHaveLength(6)
  const collapse = await click("Collapse all")
  expect(titles()).toEqual(["alpha 2", "beta 1", "single 0"])
  expect(document.activeElement).toBe(collapse)
  await click("Collapse all")
  expect(titles()).toHaveLength(3)
  for (const callback of [
    current.onSelectSession,
    current.onLaunchSession,
    current.onNewSession,
    current.onLoadTranscript,
    current.onToggleTitlePin,
    current.onDeleteSession,
    current.onOpenCodex,
    current.onImportOmp,
    current.onRevealWorkspace,
  ]) {
    expect(callback).not.toHaveBeenCalled()
  }
})

it("leaves search expansion alone and restores prior partial expansion after clearing", async () => {
  await render()
  await click("Expand child sessions: alpha 2")
  expect(titles()).toEqual(["alpha 2", "alpha 1", "beta 1", "single 0"])
  await render({ search: "alpha 0", visibleSessions: [current.allSessions[0]] })
  expect(titles()).toEqual(["alpha 2", "alpha 1", "alpha 0"])
  expect(button("Expand all").disabled).toBe(true)
  expect(button("Collapse all").disabled).toBe(true)
  await click("Collapse all")
  await render({ search: "", visibleSessions: current.allSessions })
  expect(titles()).toEqual(["alpha 2", "alpha 1", "beta 1", "single 0"])
  expect(button("Expand all").disabled).toBe(false)
})

it("does not hide an active rename editor with bulk controls", async () => {
  await render()
  await click("Expand all")
  await render({ renamingSessionId: "alpha-0", renameValue: "Unsent title" })
  const input = container.querySelector<HTMLInputElement>(".session-rename")!
  expect(input.value).toBe("Unsent title")
  input.focus()
  expect(button("Expand all").disabled).toBe(true)
  expect(button("Collapse all").disabled).toBe(true)
  await act(async () => button("Collapse all").click())
  expect(document.activeElement).toBe(input)
  expect(input.value).toBe("Unsent title")
  await render({ renamingSessionId: null })
  expect(button("Collapse all").disabled).toBe(false)
})

it("resets bulk expansion on a workspace change even when session IDs are reused", async () => {
  await render()
  await click("Expand all")
  await render({ selectedWorkspacePath: "/synthetic-other", selectedWorkspaceName: "Other" })
  expect(titles()).toEqual(["alpha 2", "beta 1", "single 0"])
})

it("preserves selection and still reveals a newly selected archived session", async () => {
  await render({ selectedSessionId: "alpha-0" })
  expect(titles()).toContain("alpha 0")
  await click("Collapse all")
  expect(titles()).not.toContain("alpha 0")
  expect(current.onSelectSession).not.toHaveBeenCalled()
  await render({ selectedSessionId: "beta-0" })
  expect(titles()).toContain("beta 0")
  expect(
    container.querySelector('.session-select[aria-pressed="true"]')?.getAttribute("aria-label"),
  ).toBe("beta 0")
})

it("keeps the selected group collapsed after equivalent fresh snapshots", async () => {
  await render({ selectedSessionId: "alpha-0" })
  const collapse = await click("Collapse all")
  for (let refresh = 0; refresh < 2; refresh++) {
    const next = current.allSessions.map((session) => ({ ...session }))
    await render({ allSessions: next, visibleSessions: next })
    expect(titles()).toEqual(["alpha 2", "beta 1", "single 0"])
    expect(document.activeElement).toBe(collapse)
  }
  expect(current.onSelectSession).not.toHaveBeenCalled()
  expect(current.onLaunchSession).not.toHaveBeenCalled()
})

it("preserves a single collapsed group across title and model metadata updates", async () => {
  await render({ selectedSessionId: "alpha-0" })
  const collapse = await click("Collapse child sessions: alpha 1")
  const next = current.allSessions.map((session) =>
    session.id === "alpha-0"
      ? { ...session, title: "Renamed archive", model: "new-model" }
      : session,
  )
  await render({ allSessions: next, visibleSessions: next })
  expect(titles()).toEqual(["alpha 2", "alpha 1", "beta 1", "single 0"])
  expect(document.activeElement).toBe(collapse)
  await click("Expand child sessions: alpha 1")
  expect(titles()).toContain("Renamed archive")
})

it("keeps the selected path collapsed when unrelated sessions arrive", async () => {
  await render({ selectedSessionId: "alpha-0" })
  await click("Collapse all")
  const next = [...current.allSessions, ...sessions(2, "incoming")]
  await render({ allSessions: next, visibleSessions: next })
  expect(titles()).toContain("incoming 1")
  expect(titles()).not.toContain("alpha 1")
  expect(titles()).not.toContain("alpha 0")
})

it("reveals the selected archive when its continuation path changes", async () => {
  await render({ selectedSessionId: "alpha-0" })
  await click("Collapse all")
  const next = sessions(4, "alpha")
  await render({ allSessions: next, visibleSessions: next })
  expect(titles()).toEqual(["alpha 3", "alpha 2", "alpha 1", "alpha 0"])
})

it("reveals a selected session after it disappears and returns", async () => {
  await render({ selectedSessionId: "alpha-0" })
  await click("Collapse all")
  const next = current.allSessions.filter((session) => session.id !== "alpha-0")
  await render({ allSessions: next, visibleSessions: next })
  const restored = sessions(3, "alpha")
  await render({ allSessions: restored, visibleSessions: restored })
  expect(titles()).toEqual(["alpha 2", "alpha 1", "alpha 0"])
})

it("reveals a selected root when its archived ancestry becomes available", async () => {
  const initial = sessions(1, "alpha")
  await render({ allSessions: initial, visibleSessions: initial, selectedSessionId: "alpha-0" })
  const next = sessions(3, "alpha")
  await render({ allSessions: next, visibleSessions: next })
  expect(titles()).toEqual(["alpha 2", "alpha 1", "alpha 0"])
})

it("reveals the same selected ID after deselection or a workspace change", async () => {
  await render({ selectedSessionId: "alpha-0" })
  await click("Collapse all")
  await render({ selectedSessionId: null })
  await render({ selectedSessionId: "alpha-0" })
  expect(titles()).toContain("alpha 0")
  await click("Collapse all")
  await render({ selectedWorkspacePath: "/synthetic-other" })
  expect(titles()).toContain("alpha 0")
})

it("preserves initial selection reveal through StrictMode effect replay", async () => {
  current = { ...current, selectedSessionId: "alpha-0" }
  const renderStrict = async () => {
    await act(async () =>
      root.render(
        <StrictMode>
          <SessionList {...current} />
        </StrictMode>,
      ),
    )
  }
  await renderStrict()
  expect(titles()).toContain("alpha 0")
  await click("Collapse all")
  const next = current.allSessions.map((session) => ({ ...session }))
  current = { ...current, allSessions: next, visibleSessions: next }
  await renderStrict()
  expect(titles()).not.toContain("alpha 0")
})

it("hides controls in empty and ungrouped projects and translates them", async () => {
  const ungrouped = sessions(3).map((session) => ({ ...session, parentSessionPath: null }))
  await render({ allSessions: ungrouped, visibleSessions: ungrouped })
  expect(container.querySelector(".session-group-actions")).toBeNull()
  await render({ allSessions: [], visibleSessions: [] })
  expect(container.querySelector(".session-group-actions")).toBeNull()
  const chain = sessions(2)
  await render({ allSessions: chain, visibleSessions: chain, lang: "ru" })
  expect(button("Раскрыть все")).toBeDefined()
  expect(button("Свернуть все")).toBeDefined()
  expect(
    container.querySelector('.session-group-actions[aria-label="Группы сессий"]'),
  ).not.toBeNull()
})

it("expands a 10,000-session chain with bounded mounted rows then returns to the roots", async () => {
  const chain = sessions(10_000)
  await render({ allSessions: chain, visibleSessions: chain })
  expect(titles()).toEqual(["chain 9999"])
  await click("Expand all")
  expect(titles()).toContain("chain 9998")
  expect(container.querySelectorAll(".session-item").length).toBeLessThanOrEqual(26)
  await scroll(9999 * 57)
  expect(titles()).toContain("chain 0")
  await click("Collapse all")
  expect(titles()).toEqual(["chain 9999"])
  expect(container.querySelector<HTMLElement>(".session-list")!.scrollTop).toBe(0)
})

it("does not change saved group expansion while a recorded-model filter expands context", async () => {
  const allSessions = current.allSessions.map((session) => ({
    ...session,
    model: session.id === "alpha-0" ? "selected/model" : null,
  }))
  await render({ allSessions, visibleSessions: allSessions })
  await click("Expand all")
  const expandedTitles = titles()
  const filter = container.querySelector<HTMLSelectElement>(".session-model-filter select")!
  await act(async () => {
    filter.value = JSON.stringify("selected/model")
    filter.dispatchEvent(new Event("change", { bubbles: true }))
  })
  expect(titles()).toEqual(["alpha 2", "alpha 1", "alpha 0"])
  expect(button("Expand all").disabled).toBe(true)
  expect(button("Collapse all").disabled).toBe(true)
  await click("Collapse all")
  await act(async () => {
    filter.value = "all"
    filter.dispatchEvent(new Event("change", { bubbles: true }))
  })
  expect(titles()).toEqual(expandedTitles)
  expect(button("Collapse all").disabled).toBe(false)
})

it.each(
  ["text", "model", "combined"].flatMap((filter) =>
    ["collapsed", "partial", "expanded"].map((expansion) => ({ filter, expansion })),
  ),
)("preserves $expansion groups with $filter filters", async ({ filter, expansion }) => {
  const allSessions = current.allSessions.map((session) => ({
    ...session,
    model: session.id === "alpha-0" ? "selected/model" : null,
  }))
  await render({ allSessions, visibleSessions: allSessions })
  if (expansion === "partial") await click("Expand child sessions: alpha 2")
  if (expansion === "expanded") await click("Expand all")
  const previousTitles = titles()
  if (filter !== "model") {
    await render({ search: "alpha 0", visibleSessions: [allSessions[0]] })
  }
  const model = container.querySelector<HTMLSelectElement>(".session-model-filter select")!
  if (filter !== "text") {
    await act(async () => {
      model.value = JSON.stringify("selected/model")
      model.dispatchEvent(new Event("change", { bubbles: true }))
    })
  }
  expect(titles()).toEqual(["alpha 2", "alpha 1", "alpha 0"])
  for (const title of ["alpha 2", "alpha 1"]) {
    const toggle = button(`Collapse child sessions: ${title}`)
    expect(toggle.disabled).toBe(true)
    expect(toggle.getAttribute("aria-expanded")).toBe("true")
    expect(toggle.title).toBe("Groups are expanded automatically while searching or filtering")
    await act(async () => {
      toggle.click()
      toggle.click()
      toggle.click()
    })
  }
  expect(titles()).toEqual(["alpha 2", "alpha 1", "alpha 0"])
  if (filter !== "model") await render({ search: "", visibleSessions: allSessions })
  if (filter === "combined") {
    expect(button("Collapse child sessions: alpha 2").disabled).toBe(true)
  }
  if (filter !== "text") {
    await act(async () => {
      model.value = "all"
      model.dispatchEvent(new Event("change", { bubbles: true }))
    })
  }
  expect(titles()).toEqual(previousTitles)
  const rootLabel = `${expansion === "collapsed" ? "Expand" : "Collapse"} child sessions: alpha 2`
  expect(button(rootLabel).disabled).toBe(false)
  await click(rootLabel)
  expect(titles()).not.toEqual(previousTitles)
  expect(current.onSelectSession).not.toHaveBeenCalled()
  expect(current.onLaunchSession).not.toHaveBeenCalled()
})

it("translates the row hint and leaves whitespace-only search enabled", async () => {
  await render({ lang: "ru", search: "   " })
  const rootToggle = container.querySelector<HTMLButtonElement>(".session-group-toggle")!
  expect(rootToggle.disabled).toBe(false)
  await act(async () => rootToggle.click())
  const previousTitles = titles()
  await render({ search: "alpha 0", visibleSessions: [current.allSessions[0]] })
  for (const toggle of container.querySelectorAll<HTMLButtonElement>(".session-group-toggle")) {
    expect(toggle.disabled).toBe(true)
    expect(toggle.title).toBe("При поиске или фильтре группы раскрыты автоматически")
  }
  await render({ search: "   ", visibleSessions: current.allSessions })
  expect(titles()).toEqual(previousTitles)
  expect(container.querySelector<HTMLButtonElement>(".session-group-toggle")!.disabled).toBe(false)
})

it("reveals the exact pinned history card in a collapsed hierarchy without opening a session", async () => {
  const target = current.allSessions[0]
  const settle = vi.fn()
  const request = { ...target, selectionRequest: 1, workspaceRequest: 1 }
  await render({ onOpenNativePins: noop, onNativePinSettled: settle })
  const pinTrigger = button("Pinned in OMP")
  pinTrigger.focus()
  await render({ nativePinLocate: request })
  expect(document.activeElement?.getAttribute("aria-label")).toBe(target.title)
  expect(settle).toHaveBeenCalledWith(request, true)
  expect(current.onSelectSession).not.toHaveBeenCalled()
  expect(current.onLaunchSession).not.toHaveBeenCalled()
  expect(current.onLoadTranscript).not.toHaveBeenCalled()
})

it("does not follow a pin if its exact known card has changed", async () => {
  const target = current.allSessions[0]
  const settle = vi.fn()
  const request = { ...target, selectionRequest: 1, workspaceRequest: 1 }
  await render({ onOpenNativePins: noop, onNativePinSettled: settle })
  const pinTrigger = button("Pinned in OMP")
  pinTrigger.focus()
  const changed = current.allSessions.map((session) =>
    session === target ? { ...session, createdAt: "different" } : session,
  )
  await render({
    nativePinLocate: request,
    allSessions: changed,
    visibleSessions: changed,
  })
  expect(document.activeElement).toBe(pinTrigger)
  expect(settle).toHaveBeenCalledWith(request, false)
  expect(current.onLoadTranscript).not.toHaveBeenCalled()
})

it("does not scroll or change focus if the refreshed history makes a pin ambiguous", async () => {
  const target = current.allSessions[0]
  const request = { ...target, selectionRequest: 1, workspaceRequest: 1 }
  const settle = vi.fn()
  await render({ onOpenNativePins: noop, onNativePinSettled: settle })
  const pinTrigger = button("Pinned in OMP")
  pinTrigger.focus()
  const changed = [
    ...current.allSessions,
    { ...target, filePath: "/synthetic/other.jsonl", title: "Late duplicate" },
  ]
  await render({ nativePinLocate: request, allSessions: changed, visibleSessions: changed })
  expect(document.activeElement).toBe(pinTrigger)
  expect(settle).toHaveBeenCalledWith(request, false)
  expect(current.onSelectSession).not.toHaveBeenCalled()
  expect(current.onLaunchSession).not.toHaveBeenCalled()
})

it("locates an offscreen pin in a narrow fractional viewport", async () => {
  const allSessions = sessions(150, "wide").map((session) => ({
    ...session,
    parentSessionPath: null,
  }))
  const target = allSessions[0]
  const request = { ...target, selectionRequest: 1, workspaceRequest: 1 }
  const settle = vi.fn()
  await render({
    allSessions,
    visibleSessions: allSessions,
    onOpenNativePins: noop,
    onNativePinSettled: settle,
  })
  const list = container.querySelector<HTMLElement>(".session-list")!
  Object.defineProperty(list, "clientHeight", { configurable: true, get: () => 175 })
  list.style.paddingTop = "6.5px"
  const pinTrigger = button("Pinned in OMP")
  pinTrigger.focus()
  expect(titles()).not.toContain(target.title)
  await render({ nativePinLocate: request })
  expect(list.scrollTop).toBeGreaterThan(1000)
  expect(document.activeElement?.getAttribute("aria-label")).toBe(target.title)
  expect(settle).toHaveBeenCalledWith(request, true)
  expect(current.onLaunchSession).not.toHaveBeenCalled()
})

it("clears the visible model filter to reveal a different pinned OMP model", async () => {
  const allSessions = current.allSessions.map((session, index) => ({
    ...session,
    model: index === 0 ? "fixture/alternate" : "fixture/current",
  }))
  const target = allSessions[0]
  const settle = vi.fn()
  const request = { ...target, selectionRequest: 1, workspaceRequest: 1 }
  await render({
    allSessions,
    visibleSessions: allSessions,
    onOpenNativePins: noop,
    onNativePinSettled: settle,
  })
  const select = container.querySelector<HTMLSelectElement>(".session-model-filter select")!
  await act(async () => {
    select.value = JSON.stringify("fixture/current")
    select.dispatchEvent(new Event("change", { bubbles: true }))
  })
  expect(titles()).not.toContain(target.title)
  button("Pinned in OMP").focus()
  await render({ nativePinLocate: request })
  expect(select.value).toBe("all")
  expect(document.activeElement?.getAttribute("aria-label")).toBe(target.title)
  expect(settle).toHaveBeenCalledWith(request, true)
  expect(current.onLaunchSession).not.toHaveBeenCalled()
  expect(current.onLoadTranscript).not.toHaveBeenCalled()
})

it("starts a new filter or project at the top without moving the list on refresh", async () => {
  const now = Date.now()
  const data = sessions(150, "entry").map((row, i) => ({
    ...row,
    parentSessionPath: null,
    model: i % 2 ? "one" : "two",
    updatedAt: now - i,
  }))
  await render(props(data))
  const list = container.querySelector<HTMLElement>(".session-list")!
  const input = container.querySelector<HTMLInputElement>(".search-box input")!
  input.focus()
  await scroll(57 * 25)
  await render({ search: "entry", visibleSessions: [...data] })
  expect(list.scrollTop).toBe(0)
  expect(titles()[0]).toBe("entry 0")
  expect(document.activeElement).toBe(input)

  await scroll(57 * 20)
  const refreshed = data.map((row) => ({ ...row }))
  await render({ allSessions: refreshed, visibleSessions: refreshed })
  expect(list.scrollTop).toBe(57 * 20)
  expect(titles()).not.toContain("entry 0")
  const model = container.querySelector<HTMLSelectElement>(".session-model-filter select")!
  await act(async () => {
    model.value = JSON.stringify("two")
    model.dispatchEvent(new Event("change", { bubbles: true }))
  })
  expect(list.scrollTop).toBe(0)
  expect(titles()[0]).toBe("entry 0")
  await scroll(57 * 20)
  const date = container.querySelector<HTMLSelectElement>(".session-date-filter select")!
  await act(async () => {
    date.value = "week"
    date.dispatchEvent(new Event("change", { bubbles: true }))
  })
  expect(list.scrollTop).toBe(0)
  await scroll(57 * 20)
  await render({ selectedWorkspacePath: "/another" })
  expect(list.scrollTop).toBe(0)
  expect(titles()[0]).toBe("entry 0")
  expect(current.onLaunchSession).not.toHaveBeenCalled()
})

it("reports direct text matches independently of visible ancestors and total sessions", async () => {
  const data = sessions(3, "chain")
  await render({ ...props(data), search: "chain 0", visibleSessions: [data[0]] })
  expect(titles()).toHaveLength(3)
  const footer = container.querySelector(".session-footer")!
  expect(footer.textContent).toContain("Matches: 1.")
  expect(footer.textContent).toContain("Total sessions: 3")
  await render({ search: "", visibleSessions: data })
  expect(footer.textContent).toBe("Total sessions: 3")
})

it("stops chasing a clamped scroll position after clearing the search", async () => {
  const data = sessions(150, "entry").map((row) => ({ ...row, parentSessionPath: null }))
  await render({ ...props(data), search: "entry 0", visibleSessions: [data[0]] })
  const list = container.querySelector<HTMLElement>(".session-list")!
  // Simulate a WebView that cannot scroll to a row while the spacers are resizing.
  const write = vi.fn()
  Object.defineProperty(list, "scrollTop", { configurable: true, get: () => 0, set: write })
  const target = container.querySelector<HTMLElement>(".session-select")!
  await act(async () => {
    target.focus()
    target.click()
  })
  await render({ search: "", selectedSessionId: data[0].id, visibleSessions: data })
  expect(write).toHaveBeenCalled()
  write.mockClear()
  for (let frame = 0; frame < 5; frame++) {
    await act(async () => {
      list.dispatchEvent(new Event("scroll"))
      const scheduled = [...frames.values()]
      frames.clear()
      for (const callback of scheduled) callback(performance.now())
    })
  }
  expect(write).not.toHaveBeenCalled()
  expect(titles()[0]).toBe("entry 149")
  expect(current.onLaunchSession).not.toHaveBeenCalled()
})
