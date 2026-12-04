/** @vitest-environment jsdom */
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, expect, it, vi } from "vitest"
import { writeText } from "@tauri-apps/plugin-clipboard-manager"
import {
  confirmProjectWorktreePath,
  listProjectWorktrees,
  readProjectGitCheckout,
  type ProjectGitCheckout,
  type ProjectWorktreeCatalog,
  type WorktreeAddOutcome,
} from "./api"
import { ProjectWorktrees, type AddWorktree } from "./ProjectWorktrees"

vi.mock("./api", () => ({
  listProjectWorktrees: vi.fn(),
  confirmProjectWorktreePath: vi.fn(),
  readProjectGitCheckout: vi.fn(),
}))
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: vi.fn() }))
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const project = "/isolated/source"
const candidate = { id: "linked", path: "/isolated/новая ветка", branch: "review" }

function mount(onAdd?: AddWorktree) {
  const container = document.body.appendChild(document.createElement("div"))
  const root = createRoot(container)
  const render = (path: string) =>
    act(() =>
      root.render(<ProjectWorktrees key={path} workspacePath={path} lang="en" onAdd={onAdd} />),
    )
  const button = (text: string) => {
    const found = Array.from(container.querySelectorAll("button")).find(
      (el) => el.textContent === text || el.getAttribute("aria-label") === text,
    )
    expect(found).toBeDefined()
    return found!
  }
  return {
    container,
    render,
    button,
    click: (text: string) => act(async () => button(text).click()),
    cleanup: () => {
      act(() => root.unmount())
      container.remove()
    },
  }
}

afterEach(() => vi.resetAllMocks())

it("lists only on request, and confirms and copies the exact chosen path only after a click", async () => {
  vi.mocked(listProjectWorktrees).mockResolvedValue({
    rows: [candidate, { id: "detached", path: "/isolated/other folder", branch: null }],
    partial: true,
  })
  vi.mocked(confirmProjectWorktreePath).mockResolvedValue(candidate.path)
  const view = mount()
  try {
    view.render(project)
    expect(listProjectWorktrees).not.toHaveBeenCalled()
    await view.click("Git worktrees")
    expect(listProjectWorktrees).toHaveBeenCalledExactlyOnceWith(project)
    expect(view.container.textContent).toContain("Detached HEAD")
    expect(view.container.textContent).toContain("Only some worktrees are shown")
    expect(confirmProjectWorktreePath).not.toHaveBeenCalled()
    expect(writeText).not.toHaveBeenCalled()
    await view.click("Copy path: review, /isolated/новая ветка")
    expect(confirmProjectWorktreePath).toHaveBeenCalledExactlyOnceWith(project, candidate)
    expect(writeText).toHaveBeenCalledExactlyOnceWith(candidate.path)
  } finally {
    view.cleanup()
  }
})

it("ignores an older catalog after closing and keeps the failed choice usable", async () => {
  let finish: (value: ProjectWorktreeCatalog) => void = () => {}
  vi.mocked(listProjectWorktrees)
    .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
    .mockResolvedValueOnce({ rows: [candidate], partial: false })
  const view = mount()
  try {
    view.render(project)
    await view.click("Git worktrees")
    await view.click("Git worktrees")
    await act(async () => finish({ rows: [candidate], partial: false }))
    expect(view.container.textContent).not.toContain(candidate.path)
    expect(document.activeElement).toBe(view.button("Git worktrees"))
    await view.click("Git worktrees")
    vi.mocked(confirmProjectWorktreePath).mockRejectedValueOnce(new Error("stale"))
    const row = view.button("Copy path: review, /isolated/новая ветка")
    row.focus()
    await view.click("Copy path: review, /isolated/новая ветка")
    expect(view.container.textContent).toContain("Could not copy a verified path")
    expect(writeText).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(row)
    act(() => row.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })))
    expect(document.activeElement).toBe(view.button("Git worktrees"))
    expect(view.container.textContent).not.toContain(candidate.path)
  } finally {
    view.cleanup()
  }
})

it("does not copy when a pending confirmation resolves after a project switch", async () => {
  let complete: (value: string) => void = () => {}
  vi.mocked(listProjectWorktrees).mockResolvedValue({ rows: [candidate], partial: false })
  vi.mocked(confirmProjectWorktreePath).mockReturnValueOnce(
    new Promise((resolve) => (complete = resolve)),
  )
  const view = mount()
  try {
    view.render(project)
    await view.click("Git worktrees")
    await view.click("Copy path: review, /isolated/новая ветка")
    view.render("/isolated/new project")
    await act(async () => complete(candidate.path))
    expect(writeText).not.toHaveBeenCalled()
  } finally {
    view.cleanup()
  }
})

it("adds only the chosen exact worktree on explicit action and keeps copy separate", async () => {
  let complete: (value: WorktreeAddOutcome) => void = () => {}
  const add = vi.fn<AddWorktree>(() => new Promise((resolve) => (complete = resolve)))
  vi.mocked(listProjectWorktrees).mockResolvedValue({ rows: [candidate], partial: false })
  const view = mount(add)
  try {
    view.render(project)
    await view.click("Git worktrees")
    expect(add).not.toHaveBeenCalled()
    const label = "Add to projects: review, /isolated/новая ветка"
    const row = view.button(label)
    row.focus()
    await view.click(label)
    await view.click(label)
    await view.click("Copy path: review, /isolated/новая ветка")
    expect(add).toHaveBeenCalledExactlyOnceWith(project, candidate)
    expect(row.getAttribute("aria-disabled")).toBe("true")
    expect(confirmProjectWorktreePath).not.toHaveBeenCalled()
    expect(writeText).not.toHaveBeenCalled()
    await act(async () => complete("added"))
    expect(view.container.textContent).toContain("The open project stayed the same")
    expect(document.activeElement).toBe(row)
    expect(row.getAttribute("aria-disabled")).toBe("false")
  } finally {
    view.cleanup()
  }
})

it("distinguishes an existing project, a full list, and a failed add", async () => {
  const add = vi
    .fn<AddWorktree>()
    .mockResolvedValueOnce("alreadyAdded")
    .mockResolvedValueOnce("limitReached")
    .mockRejectedValueOnce(new Error("worktree moved"))
  vi.mocked(listProjectWorktrees).mockResolvedValue({ rows: [candidate], partial: false })
  const view = mount(add)
  try {
    view.render(project)
    await view.click("Git worktrees")
    const label = "Add to projects: review, /isolated/новая ветка"
    for (const text of [
      "already in your projects",
      "Remove one before adding",
      "Could not add the worktree",
    ]) {
      await view.click(label)
      expect(view.container.querySelector('[role="status"]')?.textContent).toContain(text)
    }
    expect(writeText).not.toHaveBeenCalled()
  } finally {
    view.cleanup()
  }
})

it("checks the selected folder only on disclosure and can refresh from branch to detached", async () => {
  vi.mocked(listProjectWorktrees).mockRejectedValue(new Error("not a main folder"))
  vi.mocked(readProjectGitCheckout)
    .mockResolvedValueOnce({ kind: "branch", name: "доработка/ui/fix" })
    .mockResolvedValueOnce({ kind: "detached", short: "deadbeef1234" })
  const view = mount()
  try {
    view.render(project)
    expect(readProjectGitCheckout).not.toHaveBeenCalled()
    await view.click("Git worktrees")
    expect(readProjectGitCheckout).toHaveBeenCalledExactlyOnceWith(project)
    expect(view.container.querySelector(".project-checkout code")?.textContent).toBe(
      "доработка/ui/fix",
    )
    const refresh = view.button("Check branch again")
    refresh.focus()
    await view.click("Check branch again")
    expect(view.container.querySelector(".project-checkout code")?.textContent).toBe("deadbeef1234")
    expect(document.activeElement).toBe(refresh)
    expect(listProjectWorktrees).toHaveBeenCalledTimes(1)
    expect(confirmProjectWorktreePath).not.toHaveBeenCalled()
    expect(writeText).not.toHaveBeenCalled()
  } finally {
    view.cleanup()
  }
})

it("omits stale branch snapshots after the project changes, even when the new lookup is unavailable", async () => {
  let finish: (value: ProjectGitCheckout) => void = () => {}
  vi.mocked(listProjectWorktrees).mockResolvedValue({ rows: [], partial: false })
  vi.mocked(readProjectGitCheckout)
    .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
    .mockRejectedValueOnce(new Error("SHOULD NOT DISCLOSE PATH"))
  const view = mount()
  try {
    view.render(project)
    await view.click("Git worktrees")
    expect(view.button("Check branch again").getAttribute("aria-disabled")).toBe("true")
    view.render("/isolated/new project")
    await view.click("Git worktrees")
    await act(async () => finish({ kind: "branch", name: "old-project" }))
    expect(view.container.querySelector(".project-checkout")?.textContent).toContain(
      "Branch unavailable for this folder",
    )
    expect(view.container.textContent).not.toContain("old-project")
    expect(view.container.textContent).not.toContain("SHOULD NOT DISCLOSE PATH")
  } finally {
    view.cleanup()
  }
})
