/** @vitest-environment jsdom */

import { act } from "react"
import { createRoot } from "react-dom/client"
import { expect, it, vi } from "vitest"
import { searchProjectDialogue } from "./api"
import { ProjectDialogueSearchDialog } from "./ProjectDialogueSearchDialog"
import type { ProjectDialogueSearch, SessionSummary, WorkspaceSummary } from "./types"

vi.mock("./api", () => ({
  searchProjectDialogue: vi.fn(),
  errorMessage: (error: unknown) => String(error),
}))
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const workspace: WorkspaceSummary = {
  key: "/project",
  path: "/project",
  name: "Project",
  pinned: false,
  sessionCount: 1,
  lastActive: 1,
}
const session: SessionSummary = {
  id: "first",
  filePath: "/state/session.jsonl",
  title: "Original",
  pinnedTitle: null,
  cwd: "/project",
  projectKey: "/project",
  parentSessionPath: null,
  createdAt: "",
  updatedAt: 1,
  model: null,
  thinkingLevel: null,
  configuredThinkingLevel: null,
  source: "omp",
  hasMessages: true,
  primaryProviderPinned: false,
}

it("does not display a hit under a session that replaced the submitted identity", async () => {
  const container = document.createElement("div")
  document.body.appendChild(container)
  const root = createRoot(container)
  const onRead = vi.fn()
  const onClose = vi.fn()
  let resolve!: (result: ProjectDialogueSearch) => void
  vi.mocked(searchProjectDialogue).mockReturnValueOnce(
    new Promise((done) => {
      resolve = done
    }),
  )
  const view = (value: SessionSummary) => (
    <ProjectDialogueSearchDialog
      language="en"
      workspace={workspace}
      workspaces={[workspace]}
      sessions={[value]}
      onClose={onClose}
      onRead={onRead}
    />
  )
  try {
    act(() => root.render(view(session)))
    const input = container.querySelector<HTMLInputElement>("input[type=search]")!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "fixture",
      )
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    act(() => container.querySelector<HTMLButtonElement>("button[type=submit]")!.click())
    expect(searchProjectDialogue).toHaveBeenCalledExactlyOnceWith(
      workspace.path,
      [{ path: session.filePath, sessionId: session.id }],
      "fixture",
    )
    act(() => root.render(view({ ...session, id: "replacement", title: "New title" })))
    await act(async () =>
      resolve({
        hits: [
          {
            path: session.filePath,
            role: "user",
            excerpt: "fixture old text",
            anchor: { byteOffset: "42", rowSha256: "a".repeat(64) },
          },
        ],
        scannedSessions: 1,
        partialSessions: 0,
        skippedSessions: 0,
      }),
    )
    expect(container.querySelector(".project-dialogue-hit")).toBeNull()
    expect(container.textContent).toContain("The session changed")
    expect(container.textContent).not.toContain("fixture old text")
    expect(onRead).not.toHaveBeenCalled()
  } finally {
    act(() => root.unmount())
    container.remove()
  }
})

it("lets the user search two projects explicitly and opens the match in its own project", async () => {
  vi.mocked(searchProjectDialogue).mockReset()
  const other = { ...workspace, key: "/other", path: "/other", name: "Other project" }
  const otherSession = {
    ...session,
    projectKey: other.key,
    cwd: other.path,
    id: "other",
    filePath: "/state/other.jsonl",
    title: "Other session",
  }
  const anchor = { byteOffset: "42", rowSha256: "a".repeat(64) }
  const tooOld = Array.from({ length: 25 }, (_, index) => ({
    ...session,
    updatedAt: -index,
    id: "older-" + index,
    filePath: "/state/older-" + index + ".jsonl",
  }))
  const hidden = {
    ...otherSession,
    id: "hidden",
    filePath: "/state/hidden.jsonl",
    updatedAt: 100,
    projectKey: "/hidden",
    cwd: "/hidden",
  }
  let failFirstProject!: () => void
  vi.mocked(searchProjectDialogue).mockImplementation((path) =>
    path === workspace.path
      ? new Promise((_, reject) => {
          failFirstProject = () => reject(new Error("Project removed during search"))
        })
      : Promise.resolve({
          hits: [
            {
              path: otherSession.filePath,
              role: "user",
              excerpt: "fixture in other project",
              anchor,
            },
          ],
          scannedSessions: 1,
          partialSessions: 0,
          skippedSessions: 0,
        }),
  )
  const container = document.createElement("div")
  document.body.appendChild(container)
  const root = createRoot(container)
  const onRead = vi.fn()
  try {
    act(() =>
      root.render(
        <ProjectDialogueSearchDialog
          language="en"
          workspace={workspace}
          workspaces={[workspace, other]}
          sessions={[session, otherSession, hidden, ...tooOld]}
          onClose={vi.fn()}
          onRead={onRead}
        />,
      ),
    )
    const select = container.querySelector("select")!
    const all = [...select.options].find((item) => item.textContent === "All visible projects")
    expect(all).toBeDefined()
    act(() => {
      select.value = all!.value
      select.dispatchEvent(new Event("change", { bubbles: true }))
      const input = container.querySelector<HTMLInputElement>("input[type=search]")!
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "fixture",
      )
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    expect(searchProjectDialogue).not.toHaveBeenCalled()
    act(() => container.querySelector<HTMLButtonElement>("button[type=submit]")!.click())
    expect(searchProjectDialogue).toHaveBeenCalledTimes(1)
    expect(vi.mocked(searchProjectDialogue).mock.calls[0]?.[0]).toBe(workspace.path)
    expect(vi.mocked(searchProjectDialogue).mock.calls[0]?.[1]).toHaveLength(19)
    await act(async () => failFirstProject())
    expect(searchProjectDialogue).toHaveBeenCalledTimes(2)
    expect(container.textContent).toContain("Searched: 1. Partial: 0. Skipped: 19.")
    expect(searchProjectDialogue).toHaveBeenCalledWith(
      other.path,
      [{ path: otherSession.filePath, sessionId: otherSession.id }],
      "fixture",
    )
    expect(container.textContent).toContain(other.name)
    const result = container.querySelector<HTMLButtonElement>(".project-dialogue-hit")!
    expect(result.textContent).toContain(other.name)
    act(() => result.click())
    expect(onRead).toHaveBeenCalledExactlyOnceWith(
      other,
      otherSession,
      "fixture",
      anchor,
      expect.objectContaining({
        query: "fixture",
        date: "",
        scope: "__all-visible-projects__",
        completed: expect.objectContaining({
          attemptedProjects: new Map([
            [workspace.key, workspace.path],
            [other.key, other.path],
          ]),
        }),
        hit: { workspace: other, session: otherSession, anchor },
      }),
    )
  } finally {
    act(() => root.unmount())
    container.remove()
  }
})

it("keeps a completed hit when newer histories move it below the next search limit", async () => {
  vi.mocked(searchProjectDialogue).mockReset()
  const anchor = { byteOffset: "42", rowSha256: "a".repeat(64) }
  vi.mocked(searchProjectDialogue).mockResolvedValueOnce({
    hits: [{ path: session.filePath, role: "user", excerpt: "fixture result", anchor }],
    scannedSessions: 1,
    partialSessions: 0,
    skippedSessions: 0,
  })
  const container = document.createElement("div")
  document.body.appendChild(container)
  const root = createRoot(container)
  const onRead = vi.fn()
  const onClose = vi.fn()
  const view = (sessions: SessionSummary[]) => (
    <ProjectDialogueSearchDialog
      language="en"
      workspace={workspace}
      workspaces={[workspace]}
      sessions={sessions}
      onClose={onClose}
      onRead={onRead}
    />
  )
  const newer = Array.from({ length: 20 }, (_, index) => ({
    ...session,
    id: "newer-" + index,
    filePath: "/state/newer-" + index + ".jsonl",
    updatedAt: index + 2,
  }))
  const hit = () => container.querySelector<HTMLButtonElement>(".project-dialogue-hit")
  try {
    act(() => root.render(view([session])))
    const input = container.querySelector<HTMLInputElement>("input[type=search]")!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "fixture",
      )
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await act(async () =>
      container.querySelector<HTMLButtonElement>("button[type=submit]")!.click(),
    )
    expect(hit()).not.toBeNull()
    expect(hit()!.textContent).toContain("fixture result")

    act(() => root.render(view([session, ...newer])))
    expect(hit()).not.toBeNull()
    expect(hit()!.textContent).toContain("fixture result")
    expect(container.textContent).not.toContain("The session changed")
    act(() => hit()!.click())
    expect(onRead).toHaveBeenCalledExactlyOnceWith(
      workspace,
      session,
      "fixture",
      anchor,
      expect.objectContaining({
        query: "fixture",
        date: "",
        scope: null,
        hit: { workspace, session, anchor },
      }),
    )
    expect(searchProjectDialogue).toHaveBeenCalledTimes(1)

    act(() => root.render(view(newer)))
    expect(hit()).toBeNull()
    expect(container.textContent).toContain("The session changed")
  } finally {
    act(() => root.unmount())
    container.remove()
  }
})

it.each([
  [
    "en",
    "Search",
    "Search more (2)",
    "Sessions submitted so far: 20.",
    "Sessions submitted so far: 22.",
    "Results below are for the latest batch.",
  ],
  [
    "ru",
    "Найти",
    "Искать ещё (2)",
    "Всего выбрано для поиска: 20.",
    "Всего выбрано для поиска: 22.",
    "Ниже результаты последней группы.",
  ],
  [
    "zh",
    "搜索",
    "继续搜索（2）",
    "目前共已提交 20 个会话。",
    "目前共已提交 22 个会话。",
    "下方仅显示本批结果。",
  ],
] as const)(
  "continues after a failed batch using live session identities (%s)",
  async (language, search, moreLabel, attempted, updated, resultsLabel) => {
    const mock = vi.mocked(searchProjectDialogue).mockReset()
    const histories = Array.from({ length: 22 }, (_, i) => ({
      ...session,
      updatedAt: 100 - i,
      id: "s" + i,
      filePath: "/state/" + i + ".jsonl",
    }))
    mock.mockRejectedValueOnce(new Error("Fixture read unavailable"))
    mock.mockImplementation(async (_project, targets) => ({
      hits: [],
      scannedSessions: targets.length,
      partialSessions: 0,
      skippedSessions: 0,
    }))
    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    const render = (items: SessionSummary[]) =>
      act(() =>
        root.render(
          <ProjectDialogueSearchDialog
            language={language}
            workspace={workspace}
            workspaces={[workspace]}
            sessions={items}
            onClose={vi.fn()}
            onRead={vi.fn()}
          />,
        ),
      )
    const button = (label: string) =>
      [...container.querySelectorAll("button")].find((b) => b.textContent === label)
    const change = (input: HTMLInputElement, value: string) =>
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          value,
        )
        input.dispatchEvent(new Event("input", { bubbles: true }))
      })
    try {
      render(histories)
      const input = container.querySelector<HTMLInputElement>("input[type=search]")!
      change(input, "saved answer")
      await act(async () => button(search)!.click())
      expect(container.querySelector("[role=alert]")?.textContent).toContain(
        "Fixture read unavailable",
      )
      expect(button(moreLabel)).toBeDefined()
      expect(container.textContent).toContain(attempted)
      expect(container.textContent).not.toContain(resultsLabel)
      // #21 disappeared, the first path was replaced, and a previously attempted session moved to the end.
      const replacement = { ...histories[0], id: "replacement" }
      render([
        replacement,
        ...histories.slice(1, 19),
        { ...histories[19], updatedAt: 5 },
        histories[21],
      ])
      expect(mock).toHaveBeenCalledTimes(1)
      const more = button(moreLabel)!
      await act(async () => {
        more.click()
        more.click()
      })
      expect(mock).toHaveBeenCalledTimes(2)
      expect(mock.mock.calls[1][1].map((s) => s.sessionId)).toEqual(["replacement", "s21"])
      expect(button(moreLabel)).toBeUndefined()
      expect(container.textContent).toContain(updated)
      expect(container.textContent).toContain(resultsLabel)
      const repeat = new KeyboardEvent("keydown", {
        key: "Enter",
        repeat: true,
        cancelable: true,
        bubbles: true,
      })
      expect(input.dispatchEvent(repeat)).toBe(false)
      change(input, "new query")
      expect(container.textContent).not.toContain(updated)
      expect(container.textContent).not.toContain(resultsLabel)
      expect(mock).toHaveBeenCalledTimes(2)
      await act(async () => button(search)!.click())
      expect(mock.mock.calls[2][1]).toHaveLength(20)
      expect(mock.mock.calls[2][1][0].sessionId).toBe("replacement")
      expect(mock.mock.calls[2][2]).toBe("new query")
    } finally {
      act(() => root.unmount())
      container.remove()
    }
  },
)
