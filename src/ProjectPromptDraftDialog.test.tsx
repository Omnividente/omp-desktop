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

it("identifies staged template source, retains the saved draft through replacement/discard, then saves only explicitly", async () => {
  expect(saveProjectPromptDraft(project.path, "", "saved earlier")).toBe("saved")
  const proposedText = "  ---\ndescription: Test\n---\n$1 {{ args[0] }}\n  "
  const target = { ...project, proposedText, templatePath: "team/проверка.md" }
  await show(target)
  expect(field().value).toBe("saved earlier")
  expect(container.textContent).toContain("Loaded template source (arguments are not expanded)")
  expect(container.textContent).toContain(target.templatePath)
  expect(control("Save draft").disabled).toBe(true)
  await press("Use the template source in the editor")
  expect(field().value).toBe(proposedText)
  expect(readProjectPromptDraft(project.path)).toEqual({ status: "ready", text: "saved earlier" })
  await press("Close")
  await press("Close without saving")
  expect(readProjectPromptDraft(project.path)).toEqual({ status: "ready", text: "saved earlier" })
  await show(target)
  await press("Use the template source in the editor")
  await press("Save draft")
  expect(readProjectPromptDraft(project.path)).toEqual({ status: "ready", text: proposedText })
  expect(writeText).not.toHaveBeenCalled()
})

async function enter(
  button: HTMLButtonElement,
  kind: "keydown" | "keyup",
  options: KeyboardEventInit = {},
) {
  const event = new KeyboardEvent(kind, {
    bubbles: true,
    cancelable: true,
    key: "Enter",
    code: "Enter",
    ...options,
  })
  await act(async () => button.dispatchEvent(event))
  return event.defaultPrevented
}

it.each(["template", "message"] as const)(
  "defers %s replacement until the same unmodified Enter is released",
  async (kind) => {
    expect(saveProjectPromptDraft(project.path, "", "saved earlier")).toBe("saved")
    const proposedText = "raw\r\n" + "😀".repeat(8189) + "x"
    expect(proposedText.length).toBe(MAX_PROJECT_PROMPT_DRAFT_CHARS)
    await show({
      ...project,
      proposedText,
      ...(kind === "template" ? { templatePath: "same.md" } : {}),
    })
    const replace = control(
      kind === "template"
        ? "Use the template source in the editor"
        : "Use the message in the editor",
    )
    replace.focus()
    // A repeat without an originating keydown, a modified key, mismatched code and
    // loss of focus must not later activate the button.
    expect(await enter(replace, "keydown", { repeat: true })).toBe(true)
    await enter(replace, "keyup")
    expect(field().value).toBe("saved earlier")
    await enter(replace, "keydown", { shiftKey: true })
    await act(async () => replace.click())
    expect(document.activeElement).toBe(replace)
    await enter(replace, "keydown", { repeat: true })
    await enter(replace, "keyup")
    expect(field().value).toBe("saved earlier")
    await enter(replace, "keydown", { ctrlKey: true })
    await enter(replace, "keyup", { ctrlKey: true })
    expect(field().value).toBe("saved earlier")
    await enter(replace, "keydown")
    await enter(replace, "keyup", { code: "NumpadEnter" })
    expect(field().value).toBe("saved earlier")
    await enter(replace, "keydown")
    field().focus()
    replace.focus()
    await enter(replace, "keyup")
    expect(field().value).toBe("saved earlier")
    await enter(replace, "keydown")
    window.dispatchEvent(new Event("blur"))
    await enter(replace, "keyup")
    expect(field().value).toBe("saved earlier")

    expect(await enter(replace, "keydown")).toBe(true)
    // Native pointer/Space activation can produce clicks while Enter is armed.
    // These clicks must not transfer focus or clear the pending Enter intent.
    await act(async () => replace.click())
    await act(async () =>
      replace.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 })),
    )
    expect(field().value).toBe("saved earlier")
    for (let i = 0; i < 5; i++) expect(await enter(replace, "keydown", { repeat: true })).toBe(true)
    expect(document.activeElement).toBe(replace)
    expect(field().value).toBe("saved earlier")
    expect(control("Save draft").disabled).toBe(true)
    expect(await enter(replace, "keyup")).toBe(true)
    expect(document.activeElement).toBe(field())
    expect(field().value).toBe(proposedText.replaceAll("\r\n", "\n"))
    expect(control("Save draft").disabled).toBe(false)
    expect(readProjectPromptDraft(project.path)).toEqual({ status: "ready", text: "saved earlier" })
    await press("Save draft")
    expect(readProjectPromptDraft(project.path)).toEqual({ status: "ready", text: proposedText })
    expect(writeText).not.toHaveBeenCalled()
  },
)

it("only returns to editing after the armed Enter is released, preserving unsaved text", async () => {
  await show()
  await write("unsaved line")
  await act(async () =>
    field().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  )
  const keep = control("Keep editing")
  keep.focus()
  expect(await enter(keep, "keydown")).toBe(true)
  await act(async () => keep.click())
  await act(async () => keep.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 })))
  expect(await enter(keep, "keydown", { repeat: true })).toBe(true)
  expect(document.activeElement).toBe(keep)
  expect(field().value).toBe("unsaved line")
  await enter(keep, "keyup")
  expect(document.activeElement).toBe(field())
  expect(field().value).toBe("unsaved line")
  expect(readProjectPromptDraft(project.path)).toEqual({ status: "ready", text: "" })
  await write("unsaved line\nnew line")
  expect(field().value).toBe("unsaved line\nnew line")
})

it("accepts a fresh pointer action after canceling the pending Enter on blur", async () => {
  expect(saveProjectPromptDraft(project.path, "", "saved earlier")).toBe("saved")
  await show({ ...project, proposedText: "fresh snapshot", templatePath: "same.md" })
  const replace = control("Use the template source in the editor")
  replace.focus()
  await enter(replace, "keydown")
  field().focus()
  replace.focus()
  await enter(replace, "keyup")
  expect(field().value).toBe("saved earlier")
  await act(async () => replace.click())
  expect(field().value).toBe("fresh snapshot")
  expect(document.activeElement).toBe(field())
  expect(readProjectPromptDraft(project.path)).toEqual({ status: "ready", text: "saved earlier" })
})
