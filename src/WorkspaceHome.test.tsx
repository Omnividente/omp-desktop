/** @vitest-environment jsdom */
import { act } from "react"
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
    const compare = container.querySelector<HTMLButtonElement>('.workspace-recent-heading [aria-haspopup="dialog"]')!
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
