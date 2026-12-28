/** @vitest-environment jsdom */
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { captureSavedWorkTabStamps } from "./api"
import { SavedWorkTabsPanel } from "./SavedWorkTabsPanel"
import { mutateNamedWorkSets, readNamedWorkSets, NAMED_WORK_SETS_KEY } from "./namedWorkSets"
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
  localStorage.removeItem(NAMED_WORK_SETS_KEY)
  vi.mocked(captureSavedWorkTabStamps).mockReset()
})
afterEach(() => {
  localStorage.removeItem(key)
  localStorage.removeItem(NAMED_WORK_SETS_KEY)
  vi.restoreAllMocks()
})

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

it("shares current exact catalogue matches between the saved row and chooser without writing or stale titles", () => {
  const { sessions } = fixtures(3)
  const target = saved(sessions[0])
  expect(saveWorkTabs([target])).toBe("saved")
  const h = setup()
  const raw = localStorage.getItem(key)
  const writes = vi.spyOn(Storage.prototype, "setItem")
  const row = () => h.host.querySelector<HTMLButtonElement>(".saved-work-tabs-resume")!
  try {
    const first = { ...sessions[0], title: "First exact history" }
    const later = { ...sessions[0], title: "Later exact history" }
    const mismatch = { ...sessions[0], createdAt: "different", title: "Wrong history" }
    let visited = 0
    const observed = new Proxy([mismatch, first, sessions[1], sessions[2], later], {
      get(rows, key, receiver) {
        if (typeof key === "string" && /^\d+$/.test(key)) visited += 1
        return Reflect.get(rows, key, receiver)
      },
    })
    h.render(h.tabs, observed)
    expect(visited).toBe(4)
    expect(row().textContent).toContain(first.title)
    expect(row().textContent).not.toContain(mismatch.title)
    expect(row().textContent).not.toContain(later.title)
    visited = 0
    h.open()
    // Opening the chooser does not scan the catalogue again for its own rows.
    expect(visited).toBe(4)
    expect(h.modal().textContent).toContain(first.title)
    expect(h.modal().textContent).not.toContain(later.title)
    const input = h.check(0)
    input.focus()
    act(() => input.click())
    expect(visited).toBe(4)
    expect(document.activeElement).toBe(h.check(0))
    h.render(h.tabs, [mismatch, later, sessions[1], sessions[2], first])
    expect(row().textContent).toContain(later.title)
    expect(h.modal().textContent).toContain(later.title)
    expect(h.modal().textContent).not.toContain(first.title)
    expect(h.check(0).checked).toBe(true)
    expect(document.activeElement).toBe(h.check(0))
    // Hide the exact history while retaining a same-ID and same-path collision.
    h.render(h.tabs, [mismatch, sessions[1], sessions[2]])
    expect(row().disabled).toBe(true)
    expect(row().textContent).not.toContain(target.cwd)
    expect(row().textContent).not.toContain(first.title)
    expect(row().textContent).not.toContain(later.title)
    expect(h.modal().textContent).not.toContain(mismatch.title)
    expect(h.inputs()).toHaveLength(2)
    expect(h.inputs().every((checkbox) => !checkbox.checked)).toBe(true)
    h.render(h.tabs, [later, sessions[1], sessions[2]])
    expect(h.inputs()).toHaveLength(3)
    expect(h.inputs().every((checkbox) => !checkbox.checked)).toBe(true)
    act(() => h.cancel().click())
    expect(document.activeElement).toBe(h.choose())
    expect(row().disabled).toBe(false)
    expect(captureSavedWorkTabStamps).not.toHaveBeenCalled()
    expect(h.onResume).not.toHaveBeenCalled()
    expect(writes).not.toHaveBeenCalled()
    act(() => row().click())
    expect(h.onResume).toHaveBeenCalledExactlyOnceWith(target)
    expect(writes).not.toHaveBeenCalled()
    expect(localStorage.getItem(key)).toBe(raw)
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

function namedRaw() {
  return localStorage.getItem(NAMED_WORK_SETS_KEY)
}
function setName(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
}
function pickSet(host: HTMLElement, id: number | null) {
  const select = host.querySelector<HTMLSelectElement>(".named-work-sets-select")!
  act(() => {
    select.value = id === null ? "" : String(id)
    select.dispatchEvent(new Event("change", { bubbles: true }))
  })
}
function namedAction(host: HTMLElement, action: "create" | "replace" | "rename" | "delete") {
  return host.querySelector<HTMLButtonElement>(`.named-work-set-${action}`)!
}
function openNamed(
  h: ReturnType<typeof setup>,
  action: "create" | "replace" | "rename" | "delete",
) {
  const button = namedAction(h.host, action)
  act(() => {
    button.focus()
    button.click()
  })
  return button
}
async function createNamed(
  h: ReturnType<typeof setup>,
  name: string,
  index: number,
  stamp: string,
) {
  openNamed(h, "create")
  setName(h.modal().querySelector<HTMLInputElement>("input[type=text]")!, name)
  act(() => h.check(index).click())
  vi.mocked(captureSavedWorkTabStamps).mockResolvedValueOnce([stamp])
  await act(async () => h.save().click())
  expect(h.modal()).toBeNull()
}
function seedNamed(name: string, tabs: SavedWorkTab[]) {
  const result = mutateNamedWorkSets(namedRaw(), { kind: "create", name, tabs })
  if (result.status !== "saved") throw Error(result.status)
  return result.id
}

it("creates independent named sets from exact running tabs with the same ID, preserves the last list, and opens only the explicitly selected row after remount", async () => {
  const fixture = fixtures(3)
  const legacyRaw = JSON.stringify([saved(fixture.sessions[2])], null, 2)
  localStorage.setItem(key, legacyRaw)
  const h = setup()
  const writes = vi.spyOn(Storage.prototype, "setItem")
  try {
    const opener = openNamed(h, "create")
    const input = h.modal().querySelector<HTMLInputElement>("input[type=text]")!
    expect(h.save().disabled).toBe(true)
    setName(input, "Release {count} $&")
    act(() => h.check(0).click())
    expect(namedRaw()).toBeNull()
    expect(captureSavedWorkTabStamps).not.toHaveBeenCalled()
    vi.mocked(captureSavedWorkTabStamps).mockResolvedValueOnce(["unix:2:3:4"])
    await act(async () => h.save().click())
    expect(h.modal()).toBeNull()
    expect(document.activeElement).toBe(opener)
    const first = readNamedWorkSets().sets[0]
    expect(first).toEqual({
      id: 1,
      name: "Release {count} $&",
      tabs: [saved(h.sessions[0], "unix:2:3:4")],
    })
    expect(
      h.host.querySelector<HTMLSelectElement>(".named-work-sets-select")!.selectedOptions[0]
        .textContent,
    ).toBe("Set: Release {count} $& (1)")
    await createNamed(h, "Sub2API 中文", 1, "windows:7:8:9")
    const second = readNamedWorkSets().sets[1]
    expect(second.tabs).toEqual([saved(h.sessions[1], "windows:7:8:9")])
    expect(readNamedWorkSets().sets).toEqual([first, second])
    expect(captureSavedWorkTabStamps).toHaveBeenNthCalledWith(1, [
      { ...h.tabs[0].savedSessionIdentity, terminalId: h.tabs[0].id },
    ])
    expect(captureSavedWorkTabStamps).toHaveBeenNthCalledWith(2, [
      { ...h.tabs[1].savedSessionIdentity, terminalId: h.tabs[1].id },
    ])
    expect(writes.mock.calls.every(([name]) => name === NAMED_WORK_SETS_KEY)).toBe(true)
    expect(writes).toHaveBeenCalledTimes(2)
    expect(localStorage.getItem(key)).toBe(legacyRaw)
    expect(h.onResume).not.toHaveBeenCalled()
    const snapshot = namedRaw()
    pickSet(h.host, first.id)
    expect(h.host.querySelector(".saved-work-tabs-resume")?.textContent).toContain(
      h.sessions[0].cwd,
    )
    pickSet(h.host, null)
    expect(h.host.querySelector(".saved-work-tabs-resume")?.textContent).toContain(
      h.sessions[2].cwd,
    )
    expect(namedRaw()).toBe(snapshot)
    expect(writes).toHaveBeenCalledTimes(2)
    h.cleanup()
    const remount = setup()
    try {
      remount.render([], remount.sessions)
      expect(remount.onResume).not.toHaveBeenCalled()
      expect(remount.host.querySelector<HTMLSelectElement>(".named-work-sets-select")!.value).toBe(
        "",
      )
      pickSet(remount.host, second.id)
      expect(remount.host.querySelectorAll(".saved-work-tabs-resume")).toHaveLength(1)
      const row = remount.host.querySelector<HTMLButtonElement>(".saved-work-tabs-resume")!
      act(() => row.click())
      expect(remount.onResume).toHaveBeenCalledExactlyOnceWith(second.tabs[0])
      expect(namedRaw()).toBe(snapshot)
      expect(localStorage.getItem(key)).toBe(legacyRaw)
      expect(writes).toHaveBeenCalledTimes(2)
    } finally {
      remount.cleanup()
    }
  } finally {
    if (h.host.isConnected) h.cleanup()
  }
})

it("renames, replaces, removes and deletes only the selected named set, with explicit confirmation and focus return", async () => {
  const { sessions } = fixtures(3)
  const alpha = seedNamed("Alpha", [saved(sessions[0])])
  const beta = seedNamed("Beta", [saved(sessions[1], "windows:2:3:4")])
  localStorage.setItem(key, "legacy bytes remain even when unreadable")
  const h = setup()
  try {
    pickSet(h.host, alpha)
    const previous = namedRaw()
    openNamed(h, "rename")
    let edit = h.host.querySelector<HTMLElement>(".named-work-set-edit")!
    setName(edit.querySelector("input")!, "BETA")
    expect(edit.querySelector<HTMLButtonElement>(".named-work-set-commit")!.disabled).toBe(true)
    setName(edit.querySelector("input")!, "Alpha renamed")
    expect(namedRaw()).toBe(previous)
    act(() => edit.querySelector<HTMLButtonElement>(".named-work-set-commit")!.click())
    expect(document.activeElement).toBe(namedAction(h.host, "rename"))
    expect(readNamedWorkSets().sets[0].name).toBe("Alpha renamed")
    expect(captureSavedWorkTabStamps).not.toHaveBeenCalled()
    openNamed(h, "replace")
    expect(h.modal().textContent).toContain("Alpha renamed")
    act(() => h.check(2).click())
    vi.mocked(captureSavedWorkTabStamps).mockResolvedValueOnce(["unix:3:4:5"])
    await act(async () => h.save().click())
    expect(document.activeElement).toBe(namedAction(h.host, "replace"))
    expect(readNamedWorkSets().sets).toEqual([
      { id: alpha, name: "Alpha renamed", tabs: [saved(sessions[2], "unix:3:4:5")] },
      { id: beta, name: "Beta", tabs: [saved(sessions[1], "windows:2:3:4")] },
    ])
    const remove = h.host.querySelector<HTMLButtonElement>(".saved-work-tabs-remove")!
    act(() => {
      remove.focus()
      remove.click()
    })
    expect(readNamedWorkSets().sets[0].tabs).toEqual([])
    expect(h.host.textContent).toContain("This set is empty.")
    expect(document.activeElement).toBe(h.host.querySelector("h2"))
    const snapshot = namedRaw()
    const del = openNamed(h, "delete")
    edit = h.host.querySelector<HTMLElement>(".named-work-set-edit")!
    expect(edit.textContent).toContain("Alpha renamed")
    expect(namedRaw()).toBe(snapshot)
    act(() =>
      edit.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    )
    expect(h.host.querySelector(".named-work-set-edit")).toBeNull()
    expect(document.activeElement).toBe(del)
    expect(namedRaw()).toBe(snapshot)
    openNamed(h, "delete")
    act(() => h.host.querySelector<HTMLButtonElement>(".named-work-set-commit")!.click())
    expect(h.host.querySelector(".named-work-set-edit")).toBeNull()
    expect(readNamedWorkSets().sets).toEqual([
      { id: beta, name: "Beta", tabs: [saved(sessions[1], "windows:2:3:4")] },
    ])
    expect(document.activeElement).toBe(h.host.querySelector("h2"))
    expect(localStorage.getItem(key)).toBe("legacy bytes remain even when unreadable")
    expect(h.onResume).not.toHaveBeenCalled()
    expect(captureSavedWorkTabStamps).toHaveBeenCalledTimes(1)
  } finally {
    h.cleanup()
  }
})

it.each(["other set changed", "observed ABA", "selected process ABA", "cancel", "quota"] as const)(
  "does not overwrite either store on pending named capture: %s",
  async (variant) => {
    const { sessions } = fixtures(3)
    const alpha = seedNamed("Alpha", [saved(sessions[0])])
    const beta = seedNamed("Beta", [saved(sessions[1])])
    const prior = namedRaw()!
    const legacyRaw = JSON.stringify([saved(sessions[2])])
    localStorage.setItem(key, legacyRaw)
    const h = setup()
    try {
      pickSet(h.host, alpha)
      openNamed(h, "replace")
      act(() => h.check(2).click())
      const pending = deferred()
      vi.mocked(captureSavedWorkTabStamps).mockReturnValueOnce(pending.promise)
      act(() => h.save().click())
      let expected = prior
      if (variant === "other set changed" || variant === "observed ABA") {
        expect(
          mutateNamedWorkSets(prior, { kind: "rename", id: beta, name: "New Beta" }).status,
        ).toBe("saved")
        expected = namedRaw()!
        if (variant === "observed ABA") {
          act(() => {
            window.dispatchEvent(
              new StorageEvent("storage", {
                key: NAMED_WORK_SETS_KEY,
                oldValue: prior,
                newValue: expected,
              }),
            )
            localStorage.setItem(NAMED_WORK_SETS_KEY, prior)
            window.dispatchEvent(
              new StorageEvent("storage", {
                key: NAMED_WORK_SETS_KEY,
                oldValue: expected,
                newValue: prior,
              }),
            )
          })
          expected = prior
        }
      } else if (variant === "selected process ABA") {
        h.render(h.tabs.map((tab, i) => (i === 2 ? { ...tab, processId: 900 } : tab)))
        h.render()
      } else if (variant === "cancel") act(() => h.cancel().click())
      else
        vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
          throw Error("quota")
        })
      await act(async () => pending.resolve(["unix:5:6:7"]))
      expect(namedRaw()).toBe(expected)
      expect(localStorage.getItem(key)).toBe(legacyRaw)
      expect(h.onResume).not.toHaveBeenCalled()
      expect(captureSavedWorkTabStamps).toHaveBeenCalledTimes(1)
      if (variant === "other set changed" || variant === "quota" || variant === "observed ABA")
        expect(h.modal().querySelector("[role=alert]")).not.toBeNull()
    } finally {
      h.cleanup()
    }
  },
)

it("refuses stale named row/edit gestures and hides unresolved histories without touching storage", () => {
  const { sessions } = fixtures(3)
  const setId = seedNamed("Alpha", [saved(sessions[0]), saved(sessions[1])])
  const h = setup()
  try {
    h.render([], [sessions[0]])
    pickSet(h.host, setId)
    const rows = [...h.host.querySelectorAll<HTMLButtonElement>(".saved-work-tabs-resume")]
    expect(rows).toHaveLength(2)
    expect(rows[1].disabled).toBe(true)
    expect(rows[1].parentElement!.outerHTML).not.toContain(sessions[1].filePath)
    expect(rows[1].parentElement!.outerHTML).not.toContain(sessions[1].cwd)
    const old = namedRaw()
    expect(mutateNamedWorkSets(old, { kind: "rename", id: setId, name: "Outside" }).status).toBe(
      "saved",
    )
    const changed = namedRaw()
    act(() => rows[0].click())
    expect(h.onResume).not.toHaveBeenCalled()
    expect(namedRaw()).toBe(changed)
    openNamed(h, "rename")
    const edit = h.host.querySelector<HTMLElement>(".named-work-set-edit")!
    setName(edit.querySelector("input")!, "Stale")
    expect(mutateNamedWorkSets(changed, { kind: "delete", id: setId }).status).toBe("saved")
    const deleted = namedRaw()
    act(() => edit.querySelector<HTMLButtonElement>(".named-work-set-commit")!.click())
    expect(namedRaw()).toBe(deleted)
    expect(edit.querySelector("[role=alert]")?.textContent).toContain("changed")
    expect(captureSavedWorkTabStamps).not.toHaveBeenCalled()
  } finally {
    h.cleanup()
  }
})

it("protects malformed named storage without disabling the legacy chooser or offering an overwrite", () => {
  localStorage.setItem(NAMED_WORK_SETS_KEY, '{"version":9}')
  const h = setup()
  try {
    expect(namedAction(h.host, "create").disabled).toBe(true)
    expect(h.host.textContent).toContain("stored data was left unchanged")
    expect(h.choose().disabled).toBe(false)
    h.open()
    act(() => h.cancel().click())
    expect(namedRaw()).toBe('{"version":9}')
    expect(captureSavedWorkTabStamps).not.toHaveBeenCalled()
  } finally {
    h.cleanup()
  }
})
