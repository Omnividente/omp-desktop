/** @vitest-environment jsdom */

import { act } from "react"
import { createRoot } from "react-dom/client"
import { expect, it, vi } from "vitest"
import { searchProjectDialogue } from "./api"
import { ProjectDialogueSearchDialog } from "./ProjectDialogueSearchDialog"
import type { SessionSummary, WorkspaceSummary } from "./types"

vi.mock("./api", () => ({
  searchProjectDialogue: vi.fn(),
  errorMessage: (error: unknown) => String(error),
}))
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

it("moves focus through search results without reopening search or handling modified arrows", async () => {
  const container = document.createElement("div")
  document.body.appendChild(container)
  const root = createRoot(container)
  const workspace: WorkspaceSummary = {
    key: "/project",
    path: "/project",
    name: "Project",
    pinned: false,
    sessionCount: 2,
    lastActive: 1,
  }
  const sessions: SessionSummary[] = ["first", "second"].map((id, index) => ({
    id,
    filePath: `/state/${id}.jsonl`,
    title: id,
    pinnedTitle: null,
    cwd: workspace.path,
    projectKey: workspace.key,
    parentSessionPath: null,
    createdAt: "",
    updatedAt: 2 - index,
    model: null,
    thinkingLevel: null,
    configuredThinkingLevel: null,
    source: "omp",
    hasMessages: true,
    primaryProviderPinned: false,
  }))
  const anchor = { byteOffset: "42", rowSha256: "a".repeat(64) }
  vi.mocked(searchProjectDialogue)
    .mockClear()
    .mockResolvedValueOnce({
      hits: sessions.map((session) => ({
        path: session.filePath,
        role: "user",
        excerpt: "fixture text",
        anchor,
      })),
      scannedSessions: 2,
      partialSessions: 0,
      skippedSessions: 0,
    })
  const onRead = vi.fn()
  const onClose = vi.fn()
  function key(key: string, options: KeyboardEventInit = {}) {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options })
    act(() => document.activeElement?.dispatchEvent(event))
    return event.defaultPrevented
  }
  try {
    act(() =>
      root.render(
        <ProjectDialogueSearchDialog
          language="en"
          workspace={workspace}
          workspaces={[workspace]}
          sessions={sessions}
          onClose={onClose}
          onRead={onRead}
        />,
      ),
    )
    const query = container.querySelector<HTMLInputElement>("input[type=search]")!
    expect(key("ArrowDown")).toBe(false)
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        query,
        "fixture",
      )
      query.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await act(async () =>
      container.querySelector<HTMLButtonElement>("button[type=submit]")!.click(),
    )
    const [first, second] = container.querySelectorAll<HTMLButtonElement>(".project-dialogue-hit")
    expect(document.activeElement).toBe(query)
    expect(key("ArrowDown", { shiftKey: true })).toBe(false)
    expect(key("ArrowDown", { isComposing: true })).toBe(false)
    expect(document.activeElement).toBe(query)
    expect(key("ArrowDown")).toBe(true)
    expect(document.activeElement).toBe(first)
    expect(key("ArrowDown")).toBe(true)
    expect(document.activeElement).toBe(second)
    expect(key("ArrowDown")).toBe(true)
    expect(document.activeElement).toBe(second)
    expect(key("ArrowUp")).toBe(true)
    expect(document.activeElement).toBe(first)
    expect(key("ArrowUp")).toBe(true)
    expect(document.activeElement).toBe(query)
    expect(onRead).not.toHaveBeenCalled()
    key("ArrowDown")
    key("ArrowDown")
    act(() => second.click())
    expect(onRead).toHaveBeenCalledExactlyOnceWith(
      workspace,
      sessions[1],
      "fixture",
      anchor,
      expect.objectContaining({
        query: "fixture",
        date: "",
        scope: null,
        hit: { workspace, session: sessions[1], anchor },
      }),
    )
    expect(searchProjectDialogue).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()
  } finally {
    act(() => root.unmount())
    container.remove()
  }
})
