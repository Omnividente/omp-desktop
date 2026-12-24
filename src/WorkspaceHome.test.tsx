/** @vitest-environment jsdom */
import { act, type ComponentProps } from "react"
import { createRoot } from "react-dom/client"
import { expect, it, vi } from "vitest"
import { WorkspaceHome } from "./WorkspaceHome"
import type { SessionSummary } from "./types"
import { projectBookmarkCandidates } from "./transcriptBookmarks"

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

function session(id: string): SessionSummary {
  return {
    id,
    title: `Synthetic ${id}`,
    pinnedTitle: null,
    cwd: "/synthetic",
    projectKey: "/synthetic",
    filePath: `/synthetic/${id}.jsonl`,
    parentSessionPath: null,
    createdAt: "2026-10-01T00:00:00Z",
    updatedAt: 1,
    model: null,
    thinkingLevel: null,
    configuredThinkingLevel: null,
    source: "omp",
    hasMessages: true,
    primaryProviderPinned: false,
  }
}

it("keeps four other sessions with separate read and resume actions", () => {
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  const read = vi.fn(),
    launch = vi.fn(),
    openComparison = vi.fn(() => document.activeElement)
  const prompt = vi.fn()
  const sessions = ["one", "two", "three", "four", "five"].map(session)
  const props = {
    primaryActionRef: { current: null },
    workspace: {
      key: "/synthetic",
      path: "/synthetic",
      name: "Synthetic",
      sessionCount: 5,
      lastActive: 1,
      pinned: false,
    },
    sessions,
    selectedSession: { ...sessions[1] },
    runtime: {
      platform: "linux",
      arch: "x64",
      language: "en",
      ompAvailable: true,
      ompExecutable: "omp",
      ompVersion: null,
      sessionRoot: "/synthetic",
    },
    launching: null,
    lang: "en" as const,
    onLaunch: launch,
    onCompareSavedAnswers: openComparison,
    onError: vi.fn(),
    onReadTranscript: read,
    onReveal: vi.fn(),
    onOpenProjectPromptDraft: prompt,
    onOpenFolder: vi.fn(),
  }
  try {
    act(() => root.render(<WorkspaceHome {...props} />))
    const promptButton = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Prompt draft",
    )!
    expect(document.activeElement).not.toBe(promptButton)
    act(() => promptButton.click())
    expect(document.activeElement).toBe(promptButton)
    expect(prompt).toHaveBeenCalledOnce()
    expect(launch).not.toHaveBeenCalled()
    const compare = container.querySelector<HTMLButtonElement>(
      '.workspace-recent-heading [aria-haspopup="dialog"]',
    )!
    act(() => compare.click())
    expect(openComparison).toHaveBeenCalledTimes(1)
    expect(openComparison.mock.results[0].value).toBe(compare)
    expect(launch).not.toHaveBeenCalled()
    expect(read).not.toHaveBeenCalled()
    const expected = [sessions[0], ...sessions.slice(2)]
    const reads = container.querySelectorAll<HTMLButtonElement>(".recent-read")
    expect(reads).toHaveLength(4)
    expect(container.querySelectorAll(".recent-resume")).toHaveLength(4)
    reads.forEach((button, index) => {
      expect(button.textContent).toContain("Read")
      expect(button.getAttribute("aria-label")).toContain(expected[index].title)
      act(() => button.click())
      expect(read).toHaveBeenLastCalledWith(expected[index].filePath)
    })
    expect(launch).not.toHaveBeenCalled()
    act(() => container.querySelector<HTMLButtonElement>(".recent-resume")!.click())
    expect(launch).toHaveBeenCalledExactlyOnceWith(sessions[0])
    expect(read).toHaveBeenCalledTimes(4)
    act(() =>
      root.render(<WorkspaceHome {...props} sessions={[sessions[0]]} selectedSession={null} />),
    )
    const only = container.querySelector<HTMLButtonElement>(
      ".workspace-recent-heading .answer-comparison-trigger",
    )!
    expect(container.querySelectorAll(".answer-comparison-trigger")).toHaveLength(1)
    expect(container.querySelector(".workspace-recent .inline-empty")).toBeNull()
    expect(only).toBe(compare)
    act(() => only.click())
    expect(openComparison.mock.results.at(-1)?.value).toBe(only)
    expect(read).toHaveBeenCalledTimes(4)
    expect(launch).toHaveBeenCalledTimes(1)
    act(() =>
      root.render(
        <WorkspaceHome {...props} sessions={sessions.slice(0, 2)} selectedSession={null} />,
      ),
    )
    expect(container.querySelector(".workspace-recent-heading .answer-comparison-trigger")).toBe(
      only,
    )
    act(() => root.render(<WorkspaceHome {...props} sessions={[]} selectedSession={null} />))
    expect(container.querySelector(".recent-read")).toBeNull()
    expect(container.textContent).toContain("No sessions")
  } finally {
    act(() => root.unmount())
    container.remove()
  }
})

it.each(["en", "ru"] as const)(
  "blocks recent resumes during unavailable launches without blocking history (%s)",
  (lang) => {
    const container = document.createElement("div")
    document.body.append(container)
    const root = createRoot(container)
    const sessions = ["one", "two"].map(session)
    const launch = vi.fn()
    const read = vi.fn()
    const props = {
      primaryActionRef: { current: null },
      workspace: {
        key: "/synthetic",
        path: "/synthetic",
        name: "Synthetic",
        sessionCount: 2,
        lastActive: 1,
        pinned: false,
      },
      sessions,
      selectedSession: null,
      runtime: {
        platform: "linux",
        arch: "x64",
        language: lang,
        ompAvailable: true,
        ompExecutable: "omp",
        ompVersion: null,
        sessionRoot: "/synthetic",
      },
      launching: null,
      lang,
      onLaunch: launch,
      onError: vi.fn(),
      onReadTranscript: read,
      onReveal: vi.fn(),
      onOpenFolder: vi.fn(),
    }
    try {
      for (const [launching, ompAvailable] of [
        ["one", true],
        ["new", true],
        [null, false],
        ["one", false],
      ] as const) {
        act(() =>
          root.render(
            <WorkspaceHome
              {...props}
              launching={launching}
              runtime={{ ...props.runtime, ompAvailable }}
            />,
          ),
        )
        const resumes = container.querySelectorAll<HTMLButtonElement>(
          ".workspace-resume, .recent-resume",
        )
        const reads = container.querySelectorAll<HTMLButtonElement>(
          ".workspace-continuation button[aria-label], .recent-read",
        )
        expect(resumes).toHaveLength(2)
        resumes.forEach((button) => {
          expect(button.disabled).toBe(true)
          act(() => button.click())
        })
        expect(launch).not.toHaveBeenCalled()
        reads.forEach((button, index) => {
          expect(button.disabled).toBe(false)
          act(() => button.click())
          expect(read).toHaveBeenLastCalledWith(sessions[index].filePath)
        })
      }
      act(() => root.render(<WorkspaceHome {...props} />))
      const resumed = container.querySelector<HTMLButtonElement>(".recent-resume")!
      expect(resumed.disabled).toBe(false)
      act(() => resumed.click())
      expect(launch).toHaveBeenCalledExactlyOnceWith(sessions[1])
      expect(read).toHaveBeenCalledTimes(8)
    } finally {
      act(() => root.unmount())
      container.remove()
    }
  },
)

it("lists old bookmarked sessions only in the current project, without opening one until clicked", () => {
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  const recent = session("recent")
  const old = session("old")
  const duplicate = session("duplicate")
  const changed = session("changed")
  const foreign = { ...session("foreign"), cwd: "/other", projectKey: "/other" }
  const bookmark = (value: SessionSummary) => ({
    path: value.filePath,
    cwd: value.cwd,
    createdAt: value.createdAt,
    sessionId: value.id,
    entryId: "marked",
  })
  const store = "omp-desktop:transcript-bookmarks-v1"
  localStorage.setItem(
    store,
    JSON.stringify([
      bookmark(old),
      bookmark(duplicate),
      bookmark(foreign),
      { ...bookmark(changed), createdAt: "old-version" },
    ]),
  )
  const onOpenBookmark = vi.fn()
  const onLaunch = vi.fn()
  const onReadTranscript = vi.fn()
  const props = {
    primaryActionRef: { current: null },
    workspace: {
      key: "/synthetic",
      path: "/synthetic",
      name: "Synthetic",
      sessionCount: 6,
      lastActive: 1,
      pinned: true,
    },
    sessions: [recent],
    bookmarkSessions: [recent, old, changed, duplicate, { ...duplicate }],
    selectedSession: null,
    runtime: {
      platform: "linux",
      arch: "x64",
      language: "en",
      ompAvailable: false,
      ompExecutable: "omp",
      ompVersion: null,
      sessionRoot: "/synthetic",
    },
    launching: null,
    lang: "en" as const,
    onLaunch,
    onError: vi.fn(),
    onOpenBookmark,
    onReadTranscript,
    onReveal: vi.fn(),
    onOpenFolder: vi.fn(),
  }
  try {
    act(() => root.render(<WorkspaceHome {...props} />))
    const panel = container.querySelector<HTMLElement>(".project-bookmarks")!
    const trigger = panel.querySelector<HTMLButtonElement>(".project-bookmark-disclosure")!
    const list = panel.querySelector<HTMLUListElement>("ul")!
    expect(trigger.getAttribute("aria-expanded")).toBe("false")
    expect(list.hidden).toBe(true)
    expect(panel.textContent).toContain("Message bookmarks")
    expect(list.querySelectorAll("button")).toHaveLength(1)
    expect(panel.textContent).toContain(old.title)
    expect(onOpenBookmark).not.toHaveBeenCalled()
    act(() => trigger.click())
    expect(trigger.getAttribute("aria-expanded")).toBe("true")
    expect(list.hidden).toBe(false)
    act(() => list.querySelector("button")!.click())
    expect(onOpenBookmark).toHaveBeenCalledExactlyOnceWith(old, bookmark(old))
    expect(onReadTranscript).not.toHaveBeenCalled()
    expect(onLaunch).not.toHaveBeenCalled()
    // With project templates and bookmarks mounted together, switching projects
    // must not leave the old project's bookmark disclosure in the DOM.
    act(() =>
      root.render(
        <WorkspaceHome
          {...props}
          workspace={{ ...props.workspace, path: "/other", key: "/other", name: "Other" }}
          sessions={[]}
          bookmarkSessions={[]}
        />,
      ),
    )
    expect(container.querySelector(".project-bookmarks")).toBeNull()
    act(() => root.render(<WorkspaceHome {...props} />))
    expect(container.querySelector(".project-bookmarks")).not.toBeNull()
    act(() => root.render(<WorkspaceHome {...props} transcriptReaderOpen />))
    localStorage.removeItem(store)
    act(() => root.render(<WorkspaceHome {...props} transcriptReaderOpen={false} />))
    expect(container.querySelector(".project-bookmarks")).toBeNull()
  } finally {
    localStorage.removeItem(store)
    act(() => root.unmount())
    container.remove()
  }
})

it("uses the current project's raw folder as well as its normalized key and refuses duplicated paths across projects", () => {
  const selected = { key: "/root/team/api", path: "/root/team/api" }
  const exact = { ...session("one"), projectKey: selected.key, cwd: selected.path }
  const alien = { ...session("two"), projectKey: selected.key, cwd: "/root/team\\api" }
  const dupe = { ...session("three"), projectKey: selected.key, cwd: selected.path }
  const dupeOther = { ...dupe, projectKey: "/other", cwd: "/other" }
  expect(projectBookmarkCandidates([exact, alien, dupe, dupeOther], selected)).toEqual([exact])
})

it("searches existing file journals only on submit, exposes the path and drops old scope results", async () => {
  const api = await import("./api")
  const journal = vi.spyOn(api, "readRecordedFileChanges")
  const edits = vi.spyOn(api, "readRecordedFileEdits")
  let finish!: (value: Awaited<ReturnType<typeof api.readRecordedFileEdits>>) => void
  const accepted = {
    writes: [
      {
        at: 123,
        preview: {
          kind: "inline" as const,
          hunks: [
            {
              originalLine: 3,
              removedLines: 1,
              insertedLines: 1,
              insertedText: "<test>literal old result</test>",
              shortened: false,
            },
          ],
          omittedHunks: 0,
        },
      },
    ],
    omittedWrites: 0,
  }

  edits
    .mockResolvedValueOnce(accepted)
    .mockResolvedValueOnce(null)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  function native(n: number) {
    const id = "345678ab-ff02-7000-aabb-" + String(n).padStart(12, "0")
    const row = { ...session(id), createdAt: "2026-10-01T00:00:00.000Z" }
    return {
      ...row,
      filePath: "/synthetic/" + row.createdAt.replaceAll(/[:.]/g, "-") + "_" + id + ".jsonl",
    }
  }
  const alpha = native(1)
  const old = native(2)
  const other = { ...session("another-project"), projectKey: "/other", cwd: "/other" }
  journal.mockResolvedValueOnce(null).mockResolvedValueOnce({
    files: [{ path: "/synthetic/src/a.ts", changes: 2, lastChangeAt: 123 }],
    omittedPaths: 1,
    skippedRecords: 0,
    revision: "a".repeat(64),
  })
  const props = {
    primaryActionRef: { current: null },
    workspace: {
      key: "/synthetic",
      path: "/synthetic",
      name: "Synthetic",
      sessionCount: 2,
      lastActive: 1,
      pinned: false,
    },
    sessions: [alpha],
    fileJournalSessions: [alpha, old, other],
    otherProjectHistory: <section key="/synthetic" data-other-project-history />,
    selectedSession: null,
    runtime: {
      platform: "linux",
      arch: "x64",
      language: "en",
      ompAvailable: false,
      ompExecutable: "fixture",
      ompVersion: null,
      sessionRoot: "/synthetic",
    },
    launching: null,
    lang: "en" as const,
    onLaunch: vi.fn(),
    onError: vi.fn(),
    onReadTranscript: vi.fn(),
    onReveal: vi.fn(),
    onOpenFolder: vi.fn(),
  }
  try {
    act(() => root.render(<WorkspaceHome {...props} />))
    expect(container.querySelectorAll(".project-file-journal")).toHaveLength(1)
    expect(container.querySelectorAll("[data-other-project-history]")).toHaveLength(1)
    const panel = container.querySelector<HTMLElement>(".project-file-journal")!
    const toggle = panel.querySelector<HTMLButtonElement>("h2 button")!
    expect(toggle.getAttribute("aria-expanded")).toBe("false")
    act(() => toggle.click())
    expect(toggle.getAttribute("aria-expanded")).toBe("true")
    const input = panel.querySelector("input")!
    const submit = panel.querySelector("form")!
    const type = (value: string) =>
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          value,
        )
        input.dispatchEvent(new Event("input", { bubbles: true }))
      })
    type("../a.ts")
    act(() => submit.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })))
    expect(input.getAttribute("aria-invalid")).toBe("true")
    expect(journal).not.toHaveBeenCalled()
    type("a.ts")
    act(() => {
      input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }))
      submit.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
    })
    expect(journal).not.toHaveBeenCalled()
    act(() => input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true })))
    await act(async () =>
      submit.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    )
    expect(journal.mock.calls).toEqual([[alpha], [old]])
    const results = panel.querySelector(".recorded-files-list")!
    expect(results.textContent).toContain(old.title)
    expect(results.textContent).toContain("src/a.ts")
    expect(results.textContent).not.toContain(alpha.title)
    expect(panel.querySelector('[role="status"]')?.textContent).toContain(
      "unavailable: 1; partial: 1",
    )
    expect(edits).not.toHaveBeenCalled()
    const preview = results.querySelector<HTMLButtonElement>("li button")!
    expect(preview?.textContent).toBe("View edits")
    expect(preview.getAttribute("aria-expanded")).toBe("false")
    await act(async () => preview.click())
    expect(edits.mock.calls).toEqual([[old, "/synthetic/src/a.ts", "a".repeat(64)]])
    expect(results.querySelector("pre")?.textContent).toBe("<test>literal old result</test>")
    expect(results.querySelector("test")).toBeNull()
    act(() => preview.click())
    expect(results.querySelector("pre")).toBeNull()
    await act(async () => preview.click())
    expect(panel.textContent).toContain("search again")
    expect(journal).toHaveBeenCalledTimes(2)
    act(() => preview.click())
    expect(preview.getAttribute("aria-expanded")).toBe("false")
    act(() => preview.click())
    expect(preview.getAttribute("aria-expanded")).toBe("true")
    expect(panel.textContent).toContain("Reading recorded edits")
    // Native buttons activate on Enter keydown, including auto-repeat unless canceled.
    for (let index = 0; index < 10; index++) {
      const repeat = new KeyboardEvent("keydown", {
        key: "Enter",
        repeat: true,
        bubbles: true,
        cancelable: true,
      })
      expect(preview.dispatchEvent(repeat)).toBe(false)
    }
    expect(preview.getAttribute("aria-expanded")).toBe("true")
    expect(edits).toHaveBeenCalledTimes(3)
    for (const [key, repeat] of [
      ["Enter", false],
      [" ", true],
      [" ", false],
    ] as const) {
      expect(
        preview.dispatchEvent(
          new KeyboardEvent("keydown", { key, repeat, bubbles: true, cancelable: true }),
        ),
      ).toBe(true)
    }
    expect(props.onLaunch).not.toHaveBeenCalled()
    expect(props.onReadTranscript).not.toHaveBeenCalled()
    expect(props.onReveal).not.toHaveBeenCalled()
    const changed = { ...old, filePath: "/synthetic/replaced.jsonl" }
    act(() => root.render(<WorkspaceHome {...props} fileJournalSessions={[alpha, changed]} />))
    expect(panel.querySelector(".recorded-files-list")).toBeNull()
    act(() => root.render(<WorkspaceHome {...props} />))
    expect(panel.querySelector(".recorded-files-list")).toBeNull()
    expect(container.querySelectorAll(".project-file-journal")).toHaveLength(1)
    expect(container.querySelectorAll("[data-other-project-history]")).toHaveLength(1)
    expect(input.value).toBe("a.ts")
    await act(async () => finish(accepted))
    expect(panel.textContent).not.toContain("literal old result")
    expect(journal).toHaveBeenCalledTimes(2)
    expect(edits).toHaveBeenCalledTimes(3)
  } finally {
    act(() => root.unmount())
    container.remove()
    journal.mockRestore()
    edits.mockRestore()
  }
})

it("keeps a selected history outside Recent and scopes the shortcut to its project", () => {
  const container = document.body.appendChild(document.createElement("div"))
  const root = createRoot(container)
  const latest = session("latest")
  const recent = session("recent")
  const old = session("old")
  const storageKey = "omp-desktop.project-session-shortcut.v1:/synthetic"
  const props: ComponentProps<typeof WorkspaceHome> = {
    primaryActionRef: { current: null },
    workspace: {
      key: "/synthetic",
      path: "/synthetic",
      name: "Synthetic",
      sessionCount: 3,
      lastActive: 1,
      pinned: false,
    },
    sessions: [latest, recent],
    shortcutSessions: [latest, recent, old],
    selectedSession: old,
    runtime: {
      platform: "linux",
      arch: "x64",
      language: "en",
      ompAvailable: false,
      ompExecutable: "fixture",
      ompVersion: null,
      sessionRoot: "/synthetic/sessions",
    },
    launching: null,
    lang: "en",
    bookmarkSessions: [latest, old],
    onOpenBookmark: vi.fn(),
    onLaunch: vi.fn(),
    onError: vi.fn(),
    onReadTranscript: vi.fn(),
    onReadShortcut: vi.fn(),
    onReveal: vi.fn(),
    onOpenFolder: vi.fn(),
  }
  const card = () => container.querySelector(".project-session-shortcut")
  const button = (label: string) =>
    Array.from(card()?.querySelectorAll<HTMLButtonElement>("button") ?? []).find(
      (element) => element.textContent?.trim() === label,
    )
  const render = (overrides: Partial<ComponentProps<typeof WorkspaceHome>> = {}) =>
    act(() => root.render(<WorkspaceHome {...props} {...overrides} />))

  localStorage.removeItem(storageKey)
  try {
    render()
    const save = button("Save shortcut: Synthetic old")!
    save.focus()
    act(() => save.click())
    expect(document.activeElement).toBe(card()!.querySelector("h2"))

    act(() => root.render(null))
    render({ selectedSession: null })
    expect(card()?.textContent).toContain(old.title)
    expect(container.querySelector(".workspace-recent")?.textContent).toContain(recent.title)
    expect(container.querySelector(".workspace-recent")?.textContent).not.toContain(old.title)
    act(() => button("Read")!.click())
    expect(props.onReadShortcut).toHaveBeenCalledExactlyOnceWith(old)
    expect(props.onLaunch).not.toHaveBeenCalled()

    render({
      workspace: { ...props.workspace!, path: "/other-project" },
      selectedSession: null,
    })
    expect(card()).toBeNull()

    render({
      selectedSession: null,
      shortcutSessions: [latest, { ...old, createdAt: "different creation" }],
    })
    expect(card()?.textContent).toContain("This history is currently unavailable.")
    expect(button("Read")).toBeUndefined()
    act(() => button("Remove shortcut")!.click())
    expect(localStorage.getItem(storageKey)).toBeNull()
    expect(card()?.textContent).toContain("History is unchanged.")

    act(() => root.render(null))
    localStorage.setItem(storageKey, "{bad json")
    render({ selectedSession: null })
    expect(card()?.textContent).toContain("This shortcut is damaged.")
    expect(localStorage.getItem(storageKey)).toBe("{bad json")
    expect(button("Read")).toBeUndefined()
    const removeDamaged = button("Remove shortcut")!
    removeDamaged.focus()
    act(() => removeDamaged.click())
    expect(localStorage.getItem(storageKey)).toBeNull()
    expect(document.activeElement).toBe(card()!.querySelector("h2"))

    render()
    act(() => button("Save shortcut: Synthetic old")!.click())
    expect(card()?.textContent).toContain(old.title)
    expect(props.onReadShortcut).toHaveBeenCalledTimes(1)
    expect(props.onReadTranscript).not.toHaveBeenCalled()
    expect(props.onLaunch).not.toHaveBeenCalled()
  } finally {
    act(() => root.unmount())
    localStorage.removeItem(storageKey)
    container.remove()
  }
})
