/** @vitest-environment jsdom */
import { act, StrictMode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { FileReferenceDialog } from "./FileReferenceDialog"

const bridge = vi.hoisted(() => ({ pick: vi.fn(), copy: vi.fn(), invoke: vi.fn() }))
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: bridge.pick }))
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: bridge.copy }))
vi.mock("@tauri-apps/api/core", () => ({ invoke: bridge.invoke }))
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLDivElement
let trigger: HTMLButtonElement
async function renderDialog(onClose = vi.fn()) {
  await act(async () =>
    root.render(
      <StrictMode>
        <FileReferenceDialog
          language="en"
          platform="linux"
          projectPath="/tmp/synthetic project"
          onClose={onClose}
        />
      </StrictMode>,
    ),
  )
}

function button(label: string) {
  return [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) => node.textContent === label,
  )!
}
const choose = () => button("Choose files")
const copy = () => button("Copy references")
const preview = () => container.querySelector<HTMLTextAreaElement>("textarea")!
const message = (role: string) => container.querySelector(`[role="${role}"]`)?.textContent
async function press(key: string) {
  await act(async () => {
    const active = document.activeElement!
    active.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }))
  })
}

describe("File references for OMP", () => {
  beforeEach(() => {
    vi.resetAllMocks()
    trigger = document.createElement("button")
    container = document.createElement("div")
    document.body.append(trigger, container)
    trigger.focus()
    root = createRoot(container)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    expect(document.activeElement).toBe(trigger)
    expect(bridge.invoke).not.toHaveBeenCalled()
    container.remove()
    trigger.remove()
  })

  it("requires two explicit actions and copies only the exact preview", async () => {
    bridge.pick.mockResolvedValue(["/tmp/synthetic project/report 1.txt", "/tmp/README"])
    bridge.copy.mockResolvedValue(undefined)
    await renderDialog()
    expect(copy().disabled).toBe(true)
    expect(bridge.pick).not.toHaveBeenCalled()
    await act(async () => choose().click())
    const expected = '@"/tmp/synthetic project/report 1.txt" @"/tmp/README"'
    expect(preview().value).toBe(expected)
    expect(bridge.pick).toHaveBeenCalledExactlyOnceWith({
      defaultPath: "/tmp/synthetic project",
      directory: false,
      multiple: true,
      title: "Choose files",
    })
    expect(preview().readOnly).toBe(true)
    expect(bridge.copy).not.toHaveBeenCalled()
    await act(async () => copy().click())
    expect(message("status")).toBeTruthy()
    expect(bridge.copy).toHaveBeenCalledExactlyOnceWith(expected)
  })

  it("keeps a preview on cancel but does not offer a stale one after invalid selection", async () => {
    bridge.pick
      .mockResolvedValueOnce(["/tmp/report"])
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(["/tmp/report", "/tmp/non\nrepresentable"])
    await renderDialog()
    await act(async () => choose().click())
    expect(copy().disabled).toBe(false)
    await act(async () => choose().click())
    expect(preview().value).toBe('@"/tmp/report"')
    await act(async () => choose().click())
    expect(message("alert")).toContain("No references were created.")
    expect(preview().value).toBe("")
    expect(copy().disabled).toBe(true)
    expect(bridge.copy).not.toHaveBeenCalled()
  })

  it("does not copy twice or claim clipboard success on failure", async () => {
    let fail!: (reason: Error) => void
    bridge.pick.mockResolvedValue(["/tmp/report"])
    bridge.copy.mockReturnValue(
      new Promise<void>((_resolve, reject) => {
        fail = reject
      }),
    )
    const close = vi.fn()
    await renderDialog(close)
    await act(async () => choose().click())
    await act(async () => {
      copy().click()
      copy().click()
    })
    await press("Escape")
    expect(close).not.toHaveBeenCalled()
    await act(async () => fail(new Error("/tmp/raw-private-diagnostic")))
    expect(message("alert")).toContain("Couldn't copy the references.")
    expect(container.textContent).not.toContain("raw-private-diagnostic")
    expect(message("status")).toBeUndefined()
    expect(preview().value).toBe('@"/tmp/report"')
    expect(bridge.copy).toHaveBeenCalledTimes(1)
    await press("Escape")
    expect(close).toHaveBeenCalledTimes(1)
  })
})
