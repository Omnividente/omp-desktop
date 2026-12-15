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
  const hidden = { ...otherSession, updatedAt: 100, projectKey: "/hidden", cwd: "/hidden" }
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
    expect(onRead).toHaveBeenCalledExactlyOnceWith(other, otherSession, "fixture", anchor)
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
    expect(onRead).toHaveBeenCalledExactlyOnceWith(workspace, session, "fixture", anchor)
    expect(searchProjectDialogue).toHaveBeenCalledTimes(1)

    act(() => root.render(view(newer)))
    expect(hit()).toBeNull()
    expect(container.textContent).toContain("The session changed")
  } finally {
    act(() => root.unmount())
    container.remove()
  }
})
