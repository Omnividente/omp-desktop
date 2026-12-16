/** @vitest-environment jsdom */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { DesktopNavigation, type NavigationDestination } from "./DesktopNavigation"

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
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  opener.remove()
})

function show(available: NavigationDestination[]) {
  const navigate = vi.fn()
  act(() =>
    root.render(
      <DesktopNavigation
        available={available}
        language="ru"
        onClose={() => root.render(null)}
        onNavigate={navigate}
      />,
    ),
  )
  const input = container.querySelector<HTMLInputElement>('[role="combobox"]')!
  return { input, navigate }
}

function key(target: HTMLElement, value: string, extra?: KeyboardEventInit) {
  act(() =>
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true, ...extra }),
    ),
  )
}

function type(input: HTMLInputElement, text: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text)
  act(() => input.dispatchEvent(new Event("input", { bubbles: true })))
}

it("filters by translated words, then opens only the highlighted available destination", () => {
  const { input, navigate } = show(["settings", "resources"])
  expect(document.activeElement).toBe(input)
  expect(container.querySelectorAll('[role="option"]')).toHaveLength(2)
  key(input, "ArrowDown")
  expect(container.querySelector('[aria-selected="true"]')?.textContent).toContain("ресурсах")
  key(input, "Enter", { isComposing: true })
  expect(navigate).not.toHaveBeenCalled()
  type(input, "параметры модели")
  expect(container.querySelectorAll('[role="option"]')).toHaveLength(1)
  key(input, "Enter", { code: "NumpadEnter" })
  expect(navigate).toHaveBeenCalledExactlyOnceWith("settings", "NumpadEnter")
})

it("hides message search if there is no available project", () => {
  const { input, navigate } = show(["settings"])
  type(input, "переписка")
  expect(container.querySelectorAll('[role="option"]')).toHaveLength(0)
  key(input, "Enter")
  expect(navigate).not.toHaveBeenCalled()
})

it("makes unavailable destinations unsearchable and returns focus on Escape", () => {
  const { input, navigate } = show(["settings"])
  type(input, "вкладки")
  expect(container.textContent).toContain("Ничего не найдено")
  expect(input.hasAttribute("aria-activedescendant")).toBe(false)
  key(input, "Enter")
  expect(navigate).not.toHaveBeenCalled()
  key(input, "Escape")
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(document.activeElement).toBe(opener)
})
