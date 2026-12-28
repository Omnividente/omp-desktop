/** @vitest-environment jsdom */
import { act } from "react"
import { createRoot } from "react-dom/client"
import { expect, it, vi } from "vitest"
import { ReferenceSessionsPanel } from "./ReferenceSessionsPanel"
import { makeReferenceMark, referenceMarksKey } from "./transcriptReferenceMarks"
import { t } from "./i18n"
import type { SessionSummary, WorkspaceSummary } from "./types"

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const base: SessionSummary = {
  id: "same",
  title: "Private title",
  cwd: "/private",
  projectKey: "p",
  filePath: "/private-history.jsonl",
  pinnedTitle: null,
  parentSessionPath: null,
  createdAt: "2026-01-01",
  updatedAt: 1,
  model: null,
  thinkingLevel: null,
  configuredThinkingLevel: null,
  source: "omp",
  hasMessages: true,
  primaryProviderPinned: false,
}
const workspace: WorkspaceSummary = {
  key: "p",
  path: base.cwd,
  name: "Private name",
  pinned: true,
  sessionCount: 12000,
  lastActive: 1,
}
function harness(rows: readonly SessionSummary[] = [base]) {
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container),
    onRead = vi.fn(() => true)
  const render = (
    sessions: readonly SessionSummary[] = rows,
    workspaces: readonly WorkspaceSummary[] = [workspace],
    readerOpen = false,
  ) =>
    act(() =>
      root.render(
        <ReferenceSessionsPanel
          lang="en"
          sessions={sessions}
          workspaces={workspaces}
          readerOpen={readerOpen}
          onRead={onRead}
        />,
      ),
    )
  const disclosure = () =>
    container.querySelector<HTMLButtonElement>(".reference-session-shelf > button")!
  const read = () =>
    container.querySelector<HTMLButtonElement>(".reference-session-list li button")!
  const close = () => {
    act(() => root.unmount())
    container.remove()
    localStorage.removeItem(referenceMarksKey)
    vi.restoreAllMocks()
  }
  localStorage.setItem(referenceMarksKey, JSON.stringify([makeReferenceMark(base, "a")]))
  return { container, render, disclosure, read, close, onRead }
}
it("does not scan while collapsed, scans once on disclosure, never writes or reads a transcript", () => {
  let visits = 0
  const rows = [
    base,
    ...Array.from({ length: 11999 }, (_, i) => ({ ...base, filePath: `/${i}.jsonl` })),
  ]
  const measured = new Proxy(rows, {
    get(target, key, receiver) {
      if (key === Symbol.iterator)
        return function* () {
          for (const row of target) {
            visits++
            yield row
          }
        }
      return Reflect.get(target, key, receiver)
    },
  })
  const h = harness(measured)
  const writes = vi.spyOn(Storage.prototype, "setItem")
  try {
    h.render()
    expect(visits).toBe(0)
    expect(h.read()).toBeNull()
    act(() => h.disclosure().click())
    expect(visits).toBe(12000)
    expect(h.read()).not.toBeNull()
    act(() => h.disclosure().click())
    h.render([...rows])
    expect(visits).toBe(12000)
    expect(writes).not.toHaveBeenCalled()
    expect(h.onRead).not.toHaveBeenCalled()
  } finally {
    h.close()
  }
})
it.each(["denied", "invalid", "removed"] as const)(
  "re-reads storage before explicit Read and redacts stale metadata (%s)",
  (mode) => {
    const h = harness()
    const raw = localStorage.getItem(referenceMarksKey)!
    try {
      h.render()
      act(() => h.disclosure().click())
      expect(h.container.textContent).toContain(base.title)
      const stale = h.read()
      const real = Storage.prototype.getItem
      const spy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
        this: Storage,
        key: string,
      ) {
        if (mode === "denied" && key === referenceMarksKey) throw Error("denied")
        return real.call(this, key)
      })
      if (mode !== "denied")
        localStorage.setItem(referenceMarksKey, mode === "invalid" ? "bad record" : "[]")
      const writes = vi.spyOn(Storage.prototype, "setItem")
      act(() => stale.click())
      expect(h.onRead).not.toHaveBeenCalled()
      expect(h.container.outerHTML).not.toContain(base.title)
      expect(h.container.outerHTML).not.toContain(base.filePath)
      expect(h.container.outerHTML).not.toContain(workspace.path)
      expect(h.read()).toBeNull()
      expect(document.activeElement).toBe(h.disclosure())
      expect(writes).not.toHaveBeenCalled()
      if (mode !== "removed")
        expect(h.container.textContent).toContain(t("en", "referenceSessionsUnavailable"))
      else expect(h.container.textContent).toContain(t("en", "referenceSessionsChanged"))
      spy.mockRestore()
      writes.mockRestore()
      localStorage.setItem(referenceMarksKey, raw)
      if (mode !== "removed") {
        const refresh = [...h.container.querySelectorAll<HTMLButtonElement>("button")].find(
          (button) => button.textContent === t("en", "refresh"),
        )!
        act(() => refresh.click())
      } else
        act(() =>
          window.dispatchEvent(
            new StorageEvent("storage", { key: referenceMarksKey, newValue: raw }),
          ),
        )
      expect(h.read()).not.toBeNull()
      act(() => h.read().click())
      expect(h.onRead).toHaveBeenCalledWith(base)
      expect(localStorage.getItem(referenceMarksKey)).toBe(raw)
    } finally {
      h.close()
    }
  },
)
it("reconciles foreign changes, hides a formerly visible project, and restores only when exact identity returns", () => {
  const h = harness()
  const raw = localStorage.getItem(referenceMarksKey)!
  try {
    h.render()
    act(() => h.disclosure().click())
    h.read().focus()
    h.render([base], [])
    expect(h.read()).toBeNull()
    expect(h.container.outerHTML).not.toContain(base.title)
    expect(h.container.outerHTML).not.toContain(base.filePath)
    expect(h.container.textContent).toContain("Unavailable pins: 1.")
    expect(document.activeElement).toBe(h.disclosure())
    h.render([{ ...base, createdAt: "wrong" }])
    expect(h.read()).toBeNull()
    h.render([base])
    expect(h.read()).not.toBeNull()
    localStorage.setItem(referenceMarksKey, "invalid")
    act(() =>
      window.dispatchEvent(
        new StorageEvent("storage", { key: referenceMarksKey, newValue: "invalid" }),
      ),
    )
    expect(h.read()).toBeNull()
    expect(h.container.outerHTML).not.toContain(base.filePath)
    localStorage.setItem(referenceMarksKey, raw)
    act(() =>
      window.dispatchEvent(new StorageEvent("storage", { key: referenceMarksKey, newValue: raw })),
    )
    expect(h.read()).not.toBeNull()
    expect(h.onRead).not.toHaveBeenCalled()
  } finally {
    h.close()
  }
})

it("does not open a stale group after an unobserved pin-membership change", () => {
  const h = harness()
  try {
    h.render()
    act(() => h.disclosure().click())
    const stale = h.read()
    const changed = JSON.stringify([makeReferenceMark(base, "a"), makeReferenceMark(base, "b")])
    localStorage.setItem(referenceMarksKey, changed)
    act(() => stale.click())
    expect(h.onRead).not.toHaveBeenCalled()
    expect(h.container.textContent).toContain("Pins: 2")
    expect(h.container.textContent).toContain(t("en", "referenceSessionsChanged"))
    act(() => h.read().click())
    expect(h.onRead).toHaveBeenCalledExactlyOnceWith(base)
    expect(localStorage.getItem(referenceMarksKey)).toBe(changed)
  } finally {
    h.close()
  }
})
