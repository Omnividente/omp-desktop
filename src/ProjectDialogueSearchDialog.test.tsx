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

it("does not display a hit under a session that replaced the submitted identity", async () => {
  const container = document.createElement("div")
  document.body.appendChild(container)
  const root = createRoot(container)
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
    const input = container.querySelector("input")!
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
