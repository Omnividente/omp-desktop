/** @vitest-environment jsdom */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { writeText } from "@tauri-apps/plugin-clipboard-manager"
import { ProjectPromptDraftDialog } from "./ProjectPromptDraftDialog"
import {
  MAX_PROJECT_PROMPT_DRAFT_CHARS,
  readProjectPromptDraft,
  saveProjectPromptDraft,
} from "./projectPromptDraft"

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  writeText: vi.fn().mockResolvedValue(undefined),
}))
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const project = { path: "/synthetic/a", name: "Synthetic" }
let container: HTMLDivElement
let opener: HTMLButtonElement
let root: Root
const error = vi.fn()

beforeEach(() => {
  localStorage.clear()
  vi.mocked(writeText).mockClear()
  error.mockClear()
  opener = document.createElement("button")
  opener.textContent = "Opener"
  container = document.createElement("div")
  document.body.append(opener, container)
  opener.focus()
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  opener.remove()
  container.remove()
  vi.restoreAllMocks()
})

function show(target: Parameters<typeof ProjectPromptDraftDialog>[0]["project"] = project) {
  return act(async () =>
    root.render(
      <ProjectPromptDraftDialog
        key={target.path}
        project={target}
        lang="en"
        onClose={() => root.render(null)}
        onError={error}
      />,
    ),
  )
}

const field = () => container.querySelector("textarea")!
const control = (label: string) =>
  [...container.querySelectorAll("button")].find(
    (button) => button.textContent === label || button.getAttribute("aria-label") === label,
  )!
async function write(value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      field(),
      value,
    )
    field().dispatchEvent(new Event("input", { bubbles: true }))
  })
}
async function press(label: string) {
  await act(async () => control(label).click())
}

it("saves and restores only the focused project's draft, copying only on request", async () => {
  await show()
  expect(control("Save draft").disabled).toBe(true)
  await write("<script>not executable</script>\n A synthetic local prompt  ")
  expect(readProjectPromptDraft(project.path)).toEqual({ status: "ready", text: "" })
  expect(writeText).not.toHaveBeenCalled()
  await press("Save draft")
  expect(container.querySelector("script")).toBeNull()
  expect(container.textContent).toContain("Draft saved.")
  expect(writeText).not.toHaveBeenCalled()
  await press("Close")
  expect(document.activeElement).toBe(opener)
  await show({ ...project, path: "/synthetic/a ", name: "Same title" })
  expect(field().value).toBe("")
  await press("Close")
  await show()
  const restored = field().value
  expect(restored).toBe("<script>not executable</script>\n A synthetic local prompt  ")
  await press("Copy prompt text")
  expect(writeText).toHaveBeenCalledExactlyOnceWith(restored)
})

it("keeps unsaved text through Escape and a concurrent edit without overwriting", async () => {
  await show()
  await write("my unsaved draft")
  await act(async () =>
    field().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  )
  expect(container.querySelector('section[role="dialog"]')).toBeTruthy()
  expect(container.textContent).toContain("Close without saving changes?")
  await press("Keep editing")
  expect(document.activeElement).toBe(field())
  expect(field().value).toBe("my unsaved draft")
  expect(saveProjectPromptDraft(project.path, "", "other saved draft")).toBe("saved")
  await press("Save draft")
  expect(field().value).toBe("my unsaved draft")
  expect(container.textContent).toContain("The saved draft has changed.")
  expect(readProjectPromptDraft(project.path)).toEqual({
    status: "ready",
    text: "other saved draft",
  })
  await press("Close")
  await press("Close without saving")
  expect(container.querySelector('section[role="dialog"]')).toBeNull()
  expect(writeText).not.toHaveBeenCalled()
})

it("keeps the existing draft until explicit editor replacement and a separate save", async () => {
  expect(saveProjectPromptDraft(project.path, "", "saved earlier")).toBe("saved")
  const proposedText = "  edit this loaded message\n"
  await show({ ...project, proposedText })
  expect(field().value).toBe("saved earlier")
  expect(control("Save draft").disabled).toBe(true)
  await press("Use the message in the editor")
  expect(field().value).toBe(proposedText)
  expect(document.activeElement).toBe(field())
  expect(readProjectPromptDraft(project.path)).toEqual({ status: "ready", text: "saved earlier" })
  expect(writeText).not.toHaveBeenCalled()
  await press("Save draft")
  expect(readProjectPromptDraft(project.path)).toEqual({ status: "ready", text: proposedText })
})

it("keeps oversized input intact and refuses to save a truncated prompt", async () => {
  await show()
  expect(field().hasAttribute("maxlength")).toBe(false)
  const oversized = "x".repeat(MAX_PROJECT_PROMPT_DRAFT_CHARS) + "do not lose this tail"
  await write(oversized)
  expect(field().value).toBe(oversized)
  expect(field().getAttribute("aria-invalid")).toBe("true")
  expect(container.textContent).toContain("This text is too long to save.")
  expect(control("Save draft").disabled).toBe(true)
  expect(readProjectPromptDraft(project.path)).toEqual({ status: "ready", text: "" })
  await press("Copy prompt text")
  expect(writeText).toHaveBeenCalledExactlyOnceWith(oversized)
  await write("shortened")
  expect(control("Save draft").disabled).toBe(false)
  await press("Save draft")
  expect(readProjectPromptDraft(project.path)).toEqual({ status: "ready", text: "shortened" })
})
