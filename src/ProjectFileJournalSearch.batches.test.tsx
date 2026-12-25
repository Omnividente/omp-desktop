/** @vitest-environment jsdom */
import { act } from "react"
import { createRoot } from "react-dom/client"
import { expect, test, vi } from "vitest"
import * as api from "./api"
import { ProjectFileJournalSearch } from "./ProjectFileJournalSearch"
import type { SessionSummary } from "./types"

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const createdAt = "2026-10-01T00:00:00.000Z"
function row(n: number): SessionSummary {
  const id = "345678ab-ff02-7000-aabb-" + String(n).padStart(12, "0")
  return {
    id,
    title: "Journal " + n,
    pinnedTitle: null,
    cwd: "/synthetic",
    projectKey: "/synthetic",
    filePath: "/sessions/" + createdAt.replaceAll(/[:.]/g, "-") + "_" + id + ".jsonl",
    parentSessionPath: null,
    createdAt,
    updatedAt: 100 - n,
    model: null,
    thinkingLevel: null,
    configuredThinkingLevel: null,
    source: "omp",
    hasMessages: true,
    primaryProviderPinned: false,
  }
}
function setup(sessions: SessionSummary[]) {
  const host = document.body.appendChild(document.createElement("div"))
  const root = createRoot(host)
  const render = (next = sessions) =>
    act(() =>
      root.render(
        <ProjectFileJournalSearch
          lang="en"
          platform="linux"
          projectKey="/synthetic"
          workspacePath="/synthetic"
          sessions={next}
        />,
      ),
    )
  render()
  const toggle = host.querySelector<HTMLButtonElement>("h2 button")!
  act(() => toggle.click())
  const input = host.querySelector<HTMLInputElement>("input")!
  const form = host.querySelector<HTMLFormElement>("form")!
  function type(value: string) {
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
  }
  function submit() {
    return act(async () =>
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    )
  }
  function older() {
    const button = [...host.querySelectorAll("button")].find(
      (item) => item.textContent === "Search older sessions",
    )
    expect(button).toBeDefined()
    return button!
  }
  return {
    host,
    render,
    toggle,
    input,
    type,
    submit,
    older,
    cleanup: () => {
      act(() => root.unmount())
      host.remove()
    },
  }
}

test("same-title matches identify the exact journal before reading any edits", async () => {
  const sessions = [row(1), { ...row(2), title: row(1).title }]
  const journal = vi.spyOn(api, "readRecordedFileChanges").mockResolvedValue({
    files: [{ path: "/synthetic/src/a.ts", changes: 1, lastChangeAt: 123 }],
    omittedPaths: 0,
    skippedRecords: 0,
    revision: "a".repeat(64),
  })
  const edits = vi.spyOn(api, "readRecordedFileEdits").mockResolvedValue(null)
  const ui = setup(sessions)
  try {
    ui.type("a.ts")
    await ui.submit()
    const buttons = ui.host.querySelectorAll<HTMLButtonElement>(".recorded-edits-button")
    for (const [i, session] of sessions.entries()) {
      expect(buttons[i].closest("li")?.textContent).toContain(session.filePath)
      expect(buttons[i].getAttribute("aria-label")).toContain(session.filePath)
    }
    expect(edits).not.toHaveBeenCalled()
    await act(async () => buttons[1].click())
    expect(edits.mock.calls).toEqual([[sessions[1], "/synthetic/src/a.ts", "a".repeat(64)]])
  } finally {
    ui.cleanup()
    journal.mockRestore()
    edits.mockRestore()
  }
})

test("explicit older batches reach an edit outside the sixteen most recent eligible sessions", async () => {
  const sessions = Array.from({ length: 17 }, (_, i) => row(i + 1))
  const duplicate = row(90)
  const journal = vi.spyOn(api, "readRecordedFileChanges").mockImplementation(async (session) => ({
    files:
      session.id === sessions[16].id
        ? [{ path: "/synthetic/src/a.ts", changes: 2, lastChangeAt: 123 }]
        : [],
    omittedPaths: 0,
    skippedRecords: 0,
    revision: session.id === sessions[16].id ? "b".repeat(64) : "a".repeat(64),
  }))
  const edits = vi.spyOn(api, "readRecordedFileEdits").mockResolvedValue(null)
  const ui = setup([duplicate, ...sessions, { ...duplicate, cwd: "/else", projectKey: "/else" }])
  try {
    ui.type("a.ts")
    expect(journal).not.toHaveBeenCalled()
    await ui.submit()
    expect(journal.mock.calls).toEqual(sessions.slice(0, 8).map((s) => [s]))
    expect(ui.host.textContent).toContain("No matches")
    expect(ui.host.textContent).toContain("Sessions 1–8 of 17 eligible")
    expect(ui.host.textContent).toContain("Older eligible sessions not checked: 9.")
    await act(async () => ui.older().click())
    expect(journal.mock.calls).toEqual(sessions.slice(0, 16).map((s) => [s]))
    expect(ui.host.textContent).toContain("Sessions 9–16 of 17 eligible")
    expect(ui.host.textContent).toContain("Older eligible sessions not checked: 1.")
    await act(async () => {
      ui.older().focus()
      ui.older().click()
    })
    expect(journal.mock.calls).toEqual(sessions.map((s) => [s]))
    expect(ui.host.textContent).toContain("Journal 17")
    expect(ui.host.textContent).toContain("src/a.ts")
    expect(ui.host.textContent).toContain("Sessions 17–17 of 17 eligible")
    expect(ui.host.textContent).not.toContain("Older eligible sessions not checked:")
    expect(ui.host.textContent).not.toContain("Search older sessions")
    expect(document.activeElement).toBe(ui.input)
    expect(edits).not.toHaveBeenCalled()
    await act(async () =>
      ui.host.querySelector<HTMLButtonElement>(".recorded-edits-button")!.click(),
    )
    expect(edits.mock.calls).toEqual([[sessions[16], "/synthetic/src/a.ts", "b".repeat(64)]])
    expect(journal).toHaveBeenCalledTimes(17)
    // An ordinary Find restarts at the newest sessions; no older results survive.
    await ui.submit()
    expect(journal.mock.calls.slice(17)).toEqual(sessions.slice(0, 8).map((s) => [s]))
    expect(ui.host.textContent).not.toContain("Journal 17")
  } finally {
    ui.cleanup()
    journal.mockRestore()
    edits.mockRestore()
  }
})

test("caps matches per batch, replaces results and resets when query or any eligible summary changes", async () => {
  const sessions = Array.from({ length: 17 }, (_, i) => row(i + 1))
  const journal = vi.spyOn(api, "readRecordedFileChanges").mockImplementation(async (session) => {
    if (session.id === sessions[8].id) return null
    if (session.id === sessions[9].id) throw new Error("Unusable")
    return {
      files: Array.from({ length: 4 }, (_, i) => ({
        path: "/synthetic/" + session.title + "/" + i + "/item.ts",
        changes: 1,
        lastChangeAt: 123,
      })),
      omittedPaths: session.id === sessions[10].id ? 1 : 0,
      skippedRecords: 0,
      revision: "a".repeat(64),
    }
  })
  const ui = setup(sessions)
  try {
    ui.type("item.ts")
    await ui.submit()
    expect(ui.host.querySelectorAll(".recorded-edits-button")).toHaveLength(24)
    expect(ui.host.textContent).toContain("first 24 matches in this batch")
    expect(ui.host.textContent).toContain("Journal 1")
    const repeat = (node: HTMLElement) =>
      node.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          repeat: true,
          bubbles: true,
          cancelable: true,
        }),
      )
    expect(repeat(ui.input)).toBe(false)
    expect(repeat(ui.older())).toBe(false)
    expect(journal).toHaveBeenCalledTimes(8)
    await act(async () => ui.older().click())
    expect(journal).toHaveBeenCalledTimes(16)
    expect(ui.host.querySelectorAll(".recorded-edits-button")).toHaveLength(24)
    expect(ui.host.textContent).not.toContain("Journal 1/0")
    expect(ui.host.textContent).toContain("Journal 11")
    expect(ui.host.textContent).toContain("unavailable: 2; partial: 1")
    // Refresh of an unaffected newer array with identical identity is harmless.
    ui.render(sessions.map((s) => ({ ...s })))
    expect(ui.host.textContent).toContain("Sessions 9–16 of 17 eligible")
    // A changed as-yet-unchecked summary invalidates the cursor, never auto-reads.
    const changed = [...sessions.slice(0, -1), { ...sessions[16], updatedAt: 400 }]
    ui.render(changed)
    expect(ui.host.textContent).not.toContain("Search older sessions")
    expect(ui.host.querySelector(".recorded-files-list")).toBeNull()
    ui.render(sessions)
    expect(ui.host.textContent).not.toContain("Search older sessions")
    expect(journal).toHaveBeenCalledTimes(16)
    await ui.submit()
    expect(journal.mock.calls.slice(16)).toEqual(sessions.slice(0, 8).map((s) => [s]))
    ui.type("no.ts")
    expect(ui.host.textContent).not.toContain("Search older sessions")
    await ui.submit()
    expect(journal.mock.calls.slice(24)).toEqual(sessions.slice(0, 8).map((s) => [s]))
    expect(ui.host.textContent).toContain("No matches")
  } finally {
    ui.cleanup()
    journal.mockRestore()
  }
})

test.each(["scope refresh", "close"] as const)(
  "cancels the next read and rejects late results after %s",
  async (reason) => {
    const sessions = Array.from({ length: 17 }, (_, i) => row(i + 1))
    let release!: (value: api.RecordedFileChanges) => void
    const empty = { files: [], omittedPaths: 0, skippedRecords: 0, revision: "a".repeat(64) }
    const journal = vi.spyOn(api, "readRecordedFileChanges").mockResolvedValue(empty)
    const ui = setup(sessions)
    try {
      ui.type("a.ts")
      await ui.submit()
      journal.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = resolve
          }),
      )
      const older = ui.older()
      act(() => {
        older.focus()
        older.click()
        older.click()
      })
      expect(journal.mock.calls).toEqual(sessions.slice(0, 9).map((s) => [s]))
      expect(ui.host.textContent).toContain("Reading journals")
      expect(document.activeElement).toBe(ui.input)
      // A held Enter now targets the input; neither it nor implicit form submit can enqueue.
      act(() => {
        for (let i = 0; i < 10; i++) {
          expect(
            ui.input.dispatchEvent(
              new KeyboardEvent("keydown", {
                key: "Enter",
                repeat: true,
                bubbles: true,
                cancelable: true,
              }),
            ),
          ).toBe(false)
        }
      })
      await ui.submit()
      expect(journal).toHaveBeenCalledTimes(9)
      if (reason === "close") {
        act(() => ui.toggle.click())
        act(() => ui.toggle.click())
      } else {
        ui.render([...sessions].reverse())
      }
      await ui.submit()
      expect(ui.host.textContent).toContain("previous search is still finishing")
      expect(journal).toHaveBeenCalledTimes(9)
      await act(async () =>
        release({
          ...empty,
          files: [{ path: "/synthetic/a.ts", changes: 1, lastChangeAt: 123 }],
        }),
      )
      expect(journal).toHaveBeenCalledTimes(9)
      expect(ui.host.querySelector(".recorded-files-list")).toBeNull()
      expect(ui.host.textContent).not.toContain("Search older sessions")
      await ui.submit()
      const expected = reason === "scope refresh" ? [...sessions].reverse() : sessions
      expect(journal.mock.calls.slice(9)).toEqual(expected.slice(0, 8).map((s) => [s]))
      expect(ui.host.textContent).toContain("Sessions 1–8 of 17 eligible")
    } finally {
      ui.cleanup()
      journal.mockRestore()
    }
  },
)
