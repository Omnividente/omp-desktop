/** @vitest-environment jsdom */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { readProjectInstructions } from "./api"
import { ProjectInstructionsModal } from "./ProjectInstructionsModal"

vi.mock("./api", () => ({ readProjectInstructions: vi.fn() }))
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
let root: Root
let container: HTMLDivElement
let opener: HTMLButtonElement

beforeEach(() => {
  opener = document.createElement("button")
  container = document.createElement("div")
  document.body.append(opener, container)
  root = createRoot(container)
  opener.focus()
  vi.resetAllMocks()
})

afterEach(() => {
  act(() => root.unmount())
  opener.remove()
  container.remove()
})

it("shows literal file contents, switches to a missing file, and restores focus on Escape", async () => {
  const text = '<a href="https://invalid.example">link</a>\n@outside.md'
  vi.mocked(readProjectInstructions).mockResolvedValueOnce([
    { name: "AGENTS.md", preview: { status: "ready", text } },
    { name: ".omp/RULES.md", preview: { status: "missing" } },
  ])
  await act(async () => {
    root.render(
      <ProjectInstructionsModal
        language="en"
        path="/synthetic/project"
        workspaceKey="known"
        onClose={() => root.render(null)}
      />,
    )
  })
  expect(readProjectInstructions).toHaveBeenCalledExactlyOnceWith("/synthetic/project", "known")
  expect(container.querySelector("pre")?.textContent).toBe(text)
  expect(container.querySelector("a")).toBeNull()
  const global = vi.fn()
  window.addEventListener("keydown", global)
  try {
    act(() =>
      container
        .querySelector("pre")
        ?.dispatchEvent(
          new KeyboardEvent("keydown", { code: "KeyN", ctrlKey: true, bubbles: true }),
        ),
    )
    expect(global).not.toHaveBeenCalled()
  } finally {
    window.removeEventListener("keydown", global)
  }

  const missing = [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.includes(".omp/RULES.md"),
  )
  act(() => missing?.click())
  expect(container.querySelector('[role="status"]')?.textContent).toBe("File not found")
  expect(container.querySelector("pre")).toBeNull()
  act(() =>
    container
      .querySelector('[role="dialog"]')
      ?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  )
  expect(container.querySelector('[role="dialog"]')).toBeNull()
  expect(document.activeElement).toBe(opener)
})
