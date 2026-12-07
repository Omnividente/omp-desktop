/** @vitest-environment jsdom */
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, expect, it, vi } from "vitest"
import { writeText } from "@tauri-apps/plugin-clipboard-manager"
import { listProjectPrompts, readProjectPrompt } from "./api"
import { ProjectPromptTemplates } from "./ProjectPromptTemplates"

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: vi.fn() }))
vi.mock("./api", () => ({
  listProjectPrompts: vi.fn(),
  readProjectPrompt: vi.fn(),
  errorMessage: vi.fn(),
}))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

function mount() {
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  const onError = vi.fn()
  const render = (path: string) =>
    act(() =>
      root.render(
        <ProjectPromptTemplates key={path} workspacePath={path} lang="en" onError={onError} />,
      ),
    )
  const click = async (label: string) => {
    const button = Array.from(container.querySelectorAll("button")).find(
      (el) => el.textContent === label || el.getAttribute("aria-label") === label,
    )
    expect(button, label).toBeDefined()
    await act(async () => {
      button!.focus()
      button!.click()
    })
  }
  return {
    container,
    render,
    click,
    cleanup: () => {
      act(() => root.unmount())
      container.remove()
    },
  }
}

afterEach(() => vi.resetAllMocks())

it("lists filenames on demand and reads and copies literal source only after explicit actions", async () => {
  const fixture =
    "---\ndescription: Preview\n---\n{{ args[0] }} [not a link](https://example.test/) $1"
  vi.mocked(listProjectPrompts).mockResolvedValue({ paths: ["team/проверка.md"], partial: true })
  vi.mocked(readProjectPrompt).mockResolvedValue(fixture)
  vi.mocked(writeText).mockResolvedValue(undefined)
  const view = mount()
  try {
    view.render("/isolated/a")
    expect(listProjectPrompts).not.toHaveBeenCalled()
    await view.click("Browse templates")
    expect(listProjectPrompts).toHaveBeenCalledWith("/isolated/a")
    expect(readProjectPrompt).not.toHaveBeenCalled()
    expect(view.container.textContent).toContain("This list is not complete.")
    await view.click("team/проверка.md")
    expect(readProjectPrompt).toHaveBeenCalledWith("/isolated/a", "team/проверка.md")
    expect(view.container.querySelector("textarea")?.value).toBe(fixture)
    expect(document.activeElement).toBe(view.container.querySelector("textarea"))
    expect(view.container.querySelector("a")).toBeNull()
    expect(writeText).not.toHaveBeenCalled()
    await view.click("Copy source")
    expect(writeText).toHaveBeenCalledExactlyOnceWith(fixture)
  } finally {
    view.cleanup()
  }
})

it("ignores an earlier read and clears the old preview after another file fails or the project changes", async () => {
  let finishFirst: (value: string) => void = () => {}
  vi.mocked(listProjectPrompts).mockResolvedValue({ paths: ["a.md", "b.md"], partial: false })
  vi.mocked(readProjectPrompt)
    .mockReturnValueOnce(new Promise((resolve) => (finishFirst = resolve)))
    .mockResolvedValueOnce("source B")
    .mockRejectedValueOnce(new Error("not available"))
  const view = mount()
  try {
    view.render("/isolated/a")
    await view.click("Browse templates")
    await view.click("a.md")
    await view.click("b.md")
    await act(async () => finishFirst("stale source A"))
    expect(view.container.querySelector("textarea")?.value).toBe("source B")
    await view.click("a.md")
    expect(view.container.querySelector("textarea")).toBeNull()
    expect(view.container.querySelector('[aria-label="Copy source"]')).toBeNull()
    expect(view.container.textContent).toContain("This file is unavailable")
    view.render("/isolated/b")
    expect(view.container.textContent).not.toContain("a.md")
    await view.click("Browse templates")
    expect(listProjectPrompts).toHaveBeenLastCalledWith("/isolated/b")
  } finally {
    view.cleanup()
  }
})
