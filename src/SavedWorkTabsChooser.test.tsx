/** @vitest-environment jsdom */
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { captureSavedWorkTabStamps } from "./api"
import { SavedWorkTabsPanel } from "./SavedWorkTabsPanel"
import { readSavedWorkTabs, saveWorkTabs } from "./savedWorkTabs"
import type { SavedWorkTab, SessionSummary, TerminalTab } from "./types"

vi.mock("./api", () => ({ captureSavedWorkTabStamps: vi.fn() }))
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const key = "omp-desktop:saved-work-tabs-v2"
const createdAt = "2026-12-24T00:00:00Z"
function fixtures(count: number) {
  const sessions: SessionSummary[] = Array.from({ length: count }, (_, i) => ({
    id: i < 2 ? "shared" : `id-${i}`,
    title: i < 2 ? "Same title" : `Task ${i}`,
    filePath: `/sessions/${i}.jsonl`,
    cwd: `/projects/${i}`,
    createdAt,
    pinnedTitle: null,
    projectKey: `/projects/${i}`,
    parentSessionPath: null,
    updatedAt: 1,
    model: null,
    thinkingLevel: null,
    configuredThinkingLevel: null,
    source: "omp",
    hasMessages: true,
    primaryProviderPinned: false,
  }))
  const tabs: TerminalTab[] = sessions.map((s, i) => ({
    id: `term-${i}`,
    label: s.title,
    pinnedTitle: null,
    cwd: s.cwd,
    processId: 100 + i,
    toolApprovalScope: 1,
    sessionId: s.id,
    sessionPath: s.filePath,
    savedSessionIdentity: { id: s.id, filePath: s.filePath, cwd: s.cwd, createdAt: s.createdAt },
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
  return { tabs, sessions }
}

function saved(s: SessionSummary, fileStamp = "unix:1:2:3"): SavedWorkTab {
  const { id, filePath, cwd, createdAt } = s
  return { id, filePath, cwd, createdAt, fileStamp }
}

function setup(count = 3) {
  const data = fixtures(count)
  const host = document.body.appendChild(document.createElement("div"))
  const root = createRoot(host)
  const onResume = vi.fn()
  const render = (tabs = data.tabs, sessions = data.sessions, launchDisabled = false) =>
    act(() =>
      root.render(
        <SavedWorkTabsPanel
          lang="en"
          tabs={tabs}
          sessions={sessions}
          launchDisabled={launchDisabled}
          onResume={onResume}
        />,
      ),
    )
  const choose = () => host.querySelector<HTMLButtonElement>(".saved-work-tabs-choose")!
  const open = () =>
    act(() => {
      choose().focus()
      choose().click()
    })
  const modal = () => host.querySelector<HTMLElement>(".saved-work-chooser")!
  const inputs = () =>
    Array.from(modal().querySelectorAll<HTMLInputElement>("input[type=checkbox]"))
  const check = (i: number) => inputs()[i]
  const save = () => modal().querySelector<HTMLButtonElement>(".saved-work-chooser-save")!
  const cancel = () =>
    Array.from(modal().querySelectorAll("button")).find((b) => b.textContent === "Cancel")!
  render()
  return {
    ...data,
    host,
    render,
    choose,
    open,
    modal,
    inputs,
    check,
    save,
    cancel,
    onResume,
    cleanup: () => {
      act(() => root.unmount())
      host.remove()
    },
  }
}

function deferred() {
  let resolve!: (value: unknown) => void
  const promise = new Promise((done) => {
    resolve = done
  })
  return { promise, resolve }
}

beforeEach(() => {
  localStorage.removeItem(key)
  vi.mocked(captureSavedWorkTabStamps).mockReset()
})
afterEach(() => localStorage.removeItem(key))

it("allows 1–16 exact choices above the save-all limit without closing any tab or writing on open/select/cancel", () => {
  const h = setup(17)
  try {
    expect(
      h.host.querySelector<HTMLButtonElement>(".saved-work-tabs-actions button")!.disabled,
    ).toBe(true)
    h.open()
    expect(h.inputs()).toHaveLength(17)
    expect(h.modal().textContent).toContain("/sessions/0.jsonl")
    expect(h.modal().textContent).toContain("/projects/0")
    expect(h.modal().textContent).toContain("/sessions/1.jsonl")
    expect(h.save().disabled).toBe(true)
    for (let i = 0; i < 16; i++) act(() => h.check(i).click())
    expect(h.inputs().filter((input) => input.checked)).toHaveLength(16)
    expect(h.check(16).disabled).toBe(true)
    expect(h.save().disabled).toBe(false)
    expect(captureSavedWorkTabStamps).not.toHaveBeenCalled()
    expect(localStorage.getItem(key)).toBeNull()
    act(() => h.cancel().click())
    expect(h.modal()).toBeNull()
    expect(document.activeElement).toBe(h.choose())
    expect(h.host.querySelectorAll(".saved-work-tabs-choose")).toHaveLength(1)
    expect(h.onResume).not.toHaveBeenCalled()
    expect(localStorage.getItem(key)).toBeNull()
  } finally {
    h.cleanup()
  }
})

it("captures only selected exact identities, replaces the previous list once after complete stamps, and leaves other tabs alone", async () => {
  const h = setup()
  try {
    const previous = saved(h.sessions[2])
    expect(saveWorkTabs([previous])).toBe("saved")
    h.render()
    const old = localStorage.getItem(key)
    h.open()
    act(() => h.check(0).click())
    act(() => h.check(1).click())
    const pending = deferred()
    vi.mocked(captureSavedWorkTabStamps).mockReturnValueOnce(pending.promise)
    act(() => h.save().click())
    expect(h.inputs().every((input) => input.disabled)).toBe(true)
    expect(localStorage.getItem(key)).toBe(old)
    expect(captureSavedWorkTabStamps).toHaveBeenCalledExactlyOnceWith(
      h.tabs.slice(0, 2).map((tab) => ({ ...tab.savedSessionIdentity, terminalId: tab.id })),
    )
    // An unrelated newly exited tab does not become selected or cancel the selected pair.
    h.render(h.tabs.map((tab, i) => (i === 2 ? { ...tab, status: "exited" } : tab)))
    await act(async () => pending.resolve(["unix:2:3:4", "unix:2:3:5"]))
    expect(h.modal()).toBeNull()
    expect(readSavedWorkTabs()).toEqual({
      status: "ready",
      tabs: [saved(h.sessions[0], "unix:2:3:4"), saved(h.sessions[1], "unix:2:3:5")],
    })
    expect(document.activeElement).toBe(h.choose())
    expect(h.onResume).not.toHaveBeenCalled()
  } finally {
    h.cleanup()
  }
})

it.each(["exit", "replacement", "catalog"] as const)(
  "invalidates an observed selected %s and exact ABA while capture pending, preserving the old bytes",
  async (change) => {
    const h = setup()
    try {
      expect(saveWorkTabs([saved(h.sessions[2])])).toBe("saved")
      const old = localStorage.getItem(key)
      h.render()
      h.open()
      act(() => h.check(0).click())
      act(() => h.check(1).click())
      const pending = deferred()
      vi.mocked(captureSavedWorkTabStamps).mockReturnValueOnce(pending.promise)
      act(() => h.save().click())
      if (change === "catalog") h.render(h.tabs, h.sessions.slice(1))
      else
        h.render(
          h.tabs.map((tab, i) =>
            i !== 0
              ? tab
              : change === "exit"
                ? { ...tab, status: "exited" }
                : { ...tab, processId: 999, toolApprovalScope: 2 },
          ),
        )
      expect(h.inputs().filter((input) => input.checked)).toHaveLength(0)
      expect(h.modal().querySelector("[role=alert]")).not.toBeNull()
      h.render()
      expect(h.inputs().filter((input) => input.checked)).toHaveLength(0)
      await act(async () => pending.resolve(["unix:1:2:3", "unix:1:2:4"]))
      expect(h.save().disabled).toBe(true)
      expect(localStorage.getItem(key)).toBe(old)
      expect(captureSavedWorkTabStamps).toHaveBeenCalledOnce()
    } finally {
      h.cleanup()
    }
  },
)

it("closes pending chooser without saving, fresh reopened chooser unaffected by old completion", async () => {
  const h = setup()
  try {
    expect(saveWorkTabs([saved(h.sessions[2])])).toBe("saved")
    const old = localStorage.getItem(key)
    h.render()
    h.open()
    act(() => h.check(0).click())
    const late = deferred()
    vi.mocked(captureSavedWorkTabStamps).mockReturnValueOnce(late.promise)
    act(() => h.save().click())
    act(() => h.cancel().click())
    h.open()
    act(() => h.check(1).click())
    await act(async () => late.resolve(["unix:1:2:5"]))
    expect(localStorage.getItem(key)).toBe(old)
    expect(h.check(1).checked).toBe(true)
    expect(h.save().disabled).toBe(false)
    expect(captureSavedWorkTabStamps).toHaveBeenCalledOnce()
  } finally {
    h.cleanup()
  }
})

it("does not overwrite a changed saved-list revision or save a partial/failed stamp response", async () => {
  const h = setup()
  try {
    expect(saveWorkTabs([saved(h.sessions[2])])).toBe("saved")
    h.render()
    h.open()
    act(() => h.check(0).click())
    const pending = deferred()
    vi.mocked(captureSavedWorkTabStamps).mockReturnValueOnce(pending.promise)
    act(() => h.save().click())
    const newer = saved(h.sessions[1])
    expect(saveWorkTabs([newer])).toBe("saved")
    const expected = localStorage.getItem(key)
    await act(async () => pending.resolve(["unix:1:2:5"]))
    expect(localStorage.getItem(key)).toBe(expected)
    expect(h.modal().querySelector("[role=alert]")?.textContent).toContain("saved list changed")
    await act(async () => h.save().click())
    expect(captureSavedWorkTabStamps).toHaveBeenCalledOnce()
    act(() => h.cancel().click())
    h.open()
    act(() => h.check(0).click())
    act(() => h.check(1).click())
    vi.mocked(captureSavedWorkTabStamps).mockResolvedValueOnce(["unix:1:2:1"])
    await act(async () => h.save().click())
    expect(localStorage.getItem(key)).toBe(expected)
    vi.mocked(captureSavedWorkTabStamps).mockRejectedValueOnce(Error("no lease"))
    await act(async () => h.save().click())
    expect(localStorage.getItem(key)).toBe(expected)
    expect(h.modal().querySelector("[role=alert]")).not.toBeNull()
  } finally {
    h.cleanup()
  }
})

it("retires actual native activation nodes on checkbox/confirm changes, preserves focused fresh checkbox and unrelated node", () => {
  const h = setup()
  try {
    h.open()
    const old = h.check(0)
    const oldLabel = old.closest("label")!
    const other = h.check(1)
    old.focus()
    act(() => old.click())
    const fresh = h.check(0)
    expect(old.isConnected).toBe(false)
    expect(oldLabel.isConnected).toBe(false)
    expect(document.activeElement).toBe(fresh)
    expect(h.check(1)).toBe(other)
    const oldSave = h.save()
    act(() => h.check(1).click())
    expect(oldSave.isConnected).toBe(false)
    act(() => {
      oldLabel.click()
      oldSave.click()
    })
    expect(h.check(0).checked).toBe(true)
    expect(h.check(1).checked).toBe(true)
    expect(captureSavedWorkTabStamps).not.toHaveBeenCalled()
    expect(localStorage.getItem(key)).toBeNull()
  } finally {
    h.cleanup()
  }
})
