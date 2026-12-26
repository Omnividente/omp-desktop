/** @vitest-environment jsdom */
import { act, useLayoutEffect, useRef } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { Terminal } from "@xterm/xterm"
import { writeText } from "@tauri-apps/plugin-clipboard-manager"
import { VisibleTerminalBlockCopy } from "./VisibleTerminalBlockCopy"
import {
  savedBlockSource,
  TerminalBlockCopyScope,
  useTerminalBlockSource,
} from "./TerminalBlockCopyScope"

vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: vi.fn() }))
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const source = "```txt\nbody\n```"
let terminal: Terminal
let container: HTMLDivElement
let root: Root
let reverseKeydown: EventListener | null
let settledReady: boolean
let terminalInput: string[]
let hitTestDescriptor: PropertyDescriptor | undefined
const elementAt = vi.fn<(x: number, y: number) => Element | null>()

function Publisher({ value, version }: { value: string; version: number }) {
  const store = useTerminalBlockSource()
  useLayoutEffect(() => {
    const snapshot = savedBlockSource(value, null)
    store?.set(snapshot)
    return () => {
      if (store?.get() === snapshot) store.set(null)
    }
  }, [store, value, version])
  return null
}

function Harness({ value, active, version }: { value: string; active: boolean; version: number }) {
  const host = useRef<HTMLDivElement>(null)
  const fallback = useRef<HTMLDivElement>(null)
  const invalidator = useRef<(() => void) | null>(null)
  const settled = useRef(() => settledReady)
  useLayoutEffect(() => {
    terminal.open(host.current!)
  }, [])
  return (
    <TerminalBlockCopyScope>
      <Publisher value={value} version={version} />
      <div>
        <div ref={host} />
        <VisibleTerminalBlockCopy
          terminal={terminal}
          host={host}
          enabled={active}
          lang="en"
          onError={() => undefined}
          invalidateRef={invalidator}
          settledRef={settled}
          focusFallback={fallback}
          focusAllowed={active}
        />
        <div className="terminal-output-mark" tabIndex={-1} ref={fallback} id="fallback-group">
          <button type="button" id="intentional-target">
            Toolbar
          </button>
          <button type="button" id="later-target">
            Next
          </button>
        </div>
      </div>
    </TerminalBlockCopyScope>
  )
}

beforeEach(async () => {
  vi.clearAllMocks()
  reverseKeydown = null
  settledReady = true
  terminalInput = []
  const addListener = EventTarget.prototype.addEventListener
  vi.spyOn(EventTarget.prototype, "addEventListener").mockImplementation(function (
    this: EventTarget,
    type,
    listener,
    options,
  ) {
    if (
      this instanceof HTMLElement &&
      this.id === "fallback-group" &&
      type === "keydown" &&
      typeof listener === "function"
    )
      reverseKeydown = listener
    addListener.call(this, type, listener, options)
  })
  hitTestDescriptor = Object.getOwnPropertyDescriptor(document, "elementFromPoint")
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: elementAt,
  })
  elementAt.mockImplementation(() => container.querySelector(".terminal-visible-block-copy"))
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  )
  vi.stubGlobal("matchMedia", () => ({ addListener() {}, removeListener() {} }))
  vi.stubGlobal(
    "OffscreenCanvas",
    class {
      getContext() {
        return {
          measureText: (text: string) => ({
            width: text.length * 10,
            fontBoundingBoxAscent: 16,
            fontBoundingBoxDescent: 4,
          }),
        }
      }
    },
  )
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.classList.contains("terminal-visible-block-copy"))
      return new DOMRect(
        parseFloat(this.style.left),
        parseFloat(this.style.top),
        parseFloat(this.style.width),
        parseFloat(this.style.height),
      )
    return this.id === "fallback-group" ? new DOMRect(700, 0, 90, 30) : new DOMRect(0, 0, 800, 560)
  })
  terminal = new Terminal({ cols: 70, rows: 18 })
  terminal.onData((data) => terminalInput.push(data))
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  await act(async () => root.render(<Harness value={source} version={0} active />))
  await act(
    async () =>
      new Promise<void>((resolve) =>
        terminal.write(
          "above\r\nabove\r\nabove\r\n" + source.replaceAll("\n", "\r\n") + "\r\nend",
          resolve,
        ),
      ),
  )
  const screen = container.querySelector(".xterm-screen")!
  const move = new MouseEvent("pointermove", {
    bubbles: true,
    clientX: 40,
    clientY: (4.5 * 560) / 18,
    buttons: 0,
  })
  Object.defineProperty(move, "pointerType", { value: "mouse" })
  await act(async () => {
    screen.dispatchEvent(move)
    await new Promise((resolve) => setTimeout(resolve, 270))
  })
  const copy = container.querySelector<HTMLButtonElement>(".terminal-visible-block-copy")!
  expect(copy).not.toBeNull()
  act(() => copy.focus())
  expect(document.activeElement).toBe(copy)
})

afterEach(() => {
  act(() => root.unmount())
  terminal.dispose()
  container.remove()
  document.querySelectorAll("[data-synthetic-modal]").forEach((node) => node.remove())
  if (hitTestDescriptor) Object.defineProperty(document, "elementFromPoint", hitTestDescriptor)
  else Reflect.deleteProperty(document, "elementFromPoint")
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it.each(["replacement", "same-source-refresh"] as const)(
  "repairs document focus after React removes the owned copy button: %s",
  async (kind) => {
    await act(async () =>
      root.render(
        <Harness value={kind === "replacement" ? "new answer" : source} version={1} active />,
      ),
    )
    expect(container.querySelector(".terminal-visible-block-copy")).toBeNull()
    expect(document.activeElement).toBe(container.querySelector("#fallback-group"))
    expect(writeText).not.toHaveBeenCalled()
  },
)

it.each(["intentional-focus", "modal", "inactive"] as const)(
  "does not revive toolbar focus after %s",
  async (kind) => {
    if (kind === "intentional-focus") {
      act(() => container.querySelector<HTMLButtonElement>("#intentional-target")!.focus())
    } else if (kind === "modal") {
      const dialog = document.createElement("div")
      dialog.setAttribute("aria-modal", "true")
      dialog.dataset.syntheticModal = ""
      document.body.append(dialog)
    }
    await act(async () =>
      root.render(<Harness value="new answer" version={1} active={kind !== "inactive"} />),
    )
    expect(container.querySelector(".terminal-visible-block-copy")).toBeNull()
    if (kind === "intentional-focus")
      expect(document.activeElement).toBe(container.querySelector("#intentional-target"))
    else expect(document.activeElement).not.toBe(container.querySelector("#fallback-group"))
    expect(writeText).not.toHaveBeenCalled()
  },
)

function moveToRow(row: number, x = 40) {
  const screen = container.querySelector(".xterm-screen")!
  const move = new MouseEvent("pointermove", {
    bubbles: true,
    clientX: x,
    clientY: ((row + 0.5) * 560) / 18,
    buttons: 0,
  })
  Object.defineProperty(move, "pointerType", { value: "mouse" })
  screen.dispatchEvent(move)
}

it("restarts the dwell when returning to the same checked row before the outside timer completes", async () => {
  const visits = vi.spyOn(terminal.buffer.active, "getLine")
  await act(async () => {
    moveToRow(0)
    moveToRow(4)
    await new Promise((resolve) => setTimeout(resolve, 270))
  })
  expect(container.querySelector(".terminal-visible-block-copy")).not.toBeNull()
  // The abandoned outside row is not projected, and there is no repeated
  // scan on movement within the reidentified block.
  expect(visits).toHaveBeenCalledTimes(terminal.rows)
  await act(async () => {
    moveToRow(4, 45)
    moveToRow(4, 49)
    await new Promise((resolve) => setTimeout(resolve, 270))
  })
  expect(visits).toHaveBeenCalledTimes(terminal.rows)
  expect(writeText).not.toHaveBeenCalled()
})

it("keeps a negative result cached while continuously hovering the same row", async () => {
  const visits = vi.spyOn(terminal.buffer.active, "getLine")
  await act(async () => {
    moveToRow(0)
    await new Promise((resolve) => setTimeout(resolve, 270))
  })
  expect(container.querySelector(".terminal-visible-block-copy")).toBeNull()
  expect(visits).toHaveBeenCalledTimes(terminal.rows)
  await act(async () => {
    moveToRow(0, 45)
    moveToRow(0, 49)
    await new Promise((resolve) => setTimeout(resolve, 270))
  })
  expect(visits).toHaveBeenCalledTimes(terminal.rows)
  expect(writeText).not.toHaveBeenCalled()
})

// DOM KeyboardEvent.isTrusted cannot be set in jsdom. Exercise the exact
// registered native listener with a controlled event-shaped input; native
// trusted delivery and the engine-specific mapping are covered separately.
function reverseInput(overrides: Partial<KeyboardEvent> = {}) {
  const preventDefault = vi.fn()
  const stopPropagation = vi.fn()
  const event = {
    key: "Unidentified",
    code: "Tab",
    shiftKey: true,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    repeat: false,
    isComposing: false,
    keyCode: 9,
    isTrusted: true,
    cancelable: true,
    defaultPrevented: false,
    target: container.querySelector("#intentional-target"),
    preventDefault,
    stopPropagation,
    ...overrides,
  } as unknown as KeyboardEvent
  act(() => reverseKeydown?.call(container.querySelector("#fallback-group"), event))
  return { preventDefault, stopPropagation }
}

async function hoverFromMark(target = "#intentional-target") {
  const mark = container.querySelector<HTMLButtonElement>(target)!
  act(() => mark.focus())
  await act(async () => {
    moveToRow(4)
    await new Promise((resolve) => setTimeout(resolve, 270))
  })
  const copy = container.querySelector<HTMLButtonElement>(".terminal-visible-block-copy")
  expect(copy).not.toBeNull()
  expect(document.activeElement).toBe(mark)
  return { mark, copy: copy! }
}

it("bridges only the trusted reverse-Tab anomaly to the current visible Copy without activation", async () => {
  const { copy } = await hoverFromMark()
  const viewport = terminal.buffer.active.viewportY
  const visit = vi.spyOn(terminal.buffer.active, "getLine")
  const focus = vi.spyOn(copy, "focus")
  const handled = reverseInput()
  expect(document.activeElement).toBe(copy)
  expect(focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true })
  expect(handled.preventDefault).toHaveBeenCalledOnce()
  expect(handled.stopPropagation).toHaveBeenCalledOnce()
  expect(terminal.buffer.active.viewportY).toBe(viewport)
  expect(visit).toHaveBeenCalledTimes(terminal.rows)
  expect(terminalInput).toEqual([])
  expect(writeText).not.toHaveBeenCalled()
  // The repeated physical key now targets Copy, and a focus operation
  // never becomes a clipboard action.
  const repeated = reverseInput({ target: copy, repeat: true })
  expect(repeated.preventDefault).not.toHaveBeenCalled()
  expect(writeText).not.toHaveBeenCalled()
})

it("leaves ordinary traversal, other keys/modifiers, repeats, composition and untrusted events alone", async () => {
  const { mark } = await hoverFromMark()
  const visit = vi.spyOn(terminal.buffer.active, "getLine")
  const cases: Partial<KeyboardEvent>[] = [
    { key: "Tab" },
    { key: "Enter" },
    { code: "KeyA" },
    { shiftKey: false },
    { ctrlKey: true },
    { altKey: true },
    { metaKey: true },
    { repeat: true },
    { isComposing: true },
    { keyCode: 229 },
    { isTrusted: false },
    { cancelable: false },
    { defaultPrevented: true },
    { target: container.querySelector("#fallback-group") },
  ]
  for (const event of cases) {
    const handled = reverseInput(event)
    expect(handled.preventDefault).not.toHaveBeenCalled()
    expect(handled.stopPropagation).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(mark)
  }
  expect(visit).not.toHaveBeenCalled()
  expect(terminalInput).toEqual([])
  expect(writeText).not.toHaveBeenCalled()
})

it("does not bridge a reverse key from another output control", async () => {
  const { mark } = await hoverFromMark("#later-target")
  const handled = reverseInput({ target: mark })
  expect(handled.preventDefault).not.toHaveBeenCalled()
  expect(handled.stopPropagation).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(mark)
  expect(writeText).not.toHaveBeenCalled()
})

it.each([
  "source-replaced",
  "unsettled",
  "stale-cells",
  "stale-geometry",
  "obscured",
  "modal",
  "window-unfocused",
  "focus-failed",
  "hidden",
  "inactive",
] as const)("does not intercept the reverse key with %s", async (kind) => {
  const { mark, copy } = await hoverFromMark()
  if (kind === "source-replaced" || kind === "inactive")
    await act(async () =>
      root.render(<Harness value="new source" version={1} active={kind !== "inactive"} />),
    )
  else if (kind === "unsettled") settledReady = false
  else if (kind === "stale-cells") {
    const buffer = terminal.buffer.active
    const getLine = buffer.getLine.bind(buffer)
    vi.spyOn(buffer, "getLine").mockImplementation((row) => (row === 4 ? undefined : getLine(row)))
  } else if (kind === "stale-geometry") copy.style.left = "10px"
  else if (kind === "obscured") elementAt.mockReturnValue(document.body)
  else if (kind === "modal") {
    const dialog = document.createElement("div")
    dialog.setAttribute("aria-modal", "true")
    dialog.dataset.syntheticModal = ""
    document.body.append(dialog)
  } else if (kind === "window-unfocused") vi.spyOn(document, "hasFocus").mockReturnValue(false)
  else if (kind === "focus-failed") vi.spyOn(copy, "focus").mockImplementation(() => undefined)
  else if (kind === "hidden") copy.hidden = true
  const handled = reverseInput()
  expect(handled.preventDefault).not.toHaveBeenCalled()
  expect(handled.stopPropagation).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(mark)
  expect(terminalInput).toEqual([])
  expect(writeText).not.toHaveBeenCalled()
})

const longCopyBody =
  Array.from({ length: 36 }, (_, i) => `  row ${i}: Привет 世界 / ${i * i}`).join("\n") + "\n"
const longCopySource = `\`\`\`text\n${longCopyBody}\`\`\``
async function hoverLongBlock(boundary: "opening" | "closing") {
  await act(async () => root.render(<Harness value={longCopySource} version={1} active />))
  await act(
    async () =>
      new Promise<void>((resolve) =>
        terminal.write("\x1bc" + longCopySource.replaceAll("\n", "\r\n"), resolve),
      ),
  )
  await act(async () => {
    if (boundary === "opening") terminal.scrollToTop()
    else terminal.scrollToBottom()
    moveToRow(4)
    await new Promise((resolve) => setTimeout(resolve, 270))
  })
  const copy = container.querySelector<HTMLButtonElement>(".terminal-visible-block-copy")!
  expect(copy?.getAttribute("aria-label")).toBe("Copy whole block from answer")
  expect(writeText).not.toHaveBeenCalled()
  return copy
}

it.each(["opening", "closing"] as const)(
  "copies the whole saved block on explicit activation of a visible %s fragment",
  async (boundary) => {
    const copy = await hoverLongBlock(boundary)
    const viewport = terminal.buffer.active.viewportY
    if (boundary === "opening") {
      // The opening is now beneath the top-right controls; the button must use
      // a verified blank body row rather than cover the toolbar or the text.
      expect(copy.getBoundingClientRect().top).toBeGreaterThanOrEqual(30)
    }
    await act(async () => copy.click())
    expect(writeText).toHaveBeenCalledExactlyOnceWith(longCopyBody)
    expect(terminal.buffer.active.viewportY).toBe(viewport)
    expect(terminalInput).toEqual([])
  },
)

it("invalidates an exposed partial-source copy on a new source snapshot or terminal redraw", async () => {
  let copy = await hoverLongBlock("opening")
  act(() => copy.focus())
  await act(async () => root.render(<Harness value={longCopySource} version={2} active />))
  expect(container.querySelector(".terminal-visible-block-copy")).toBeNull()
  expect(document.activeElement).toBe(container.querySelector("#fallback-group"))
  await act(async () => {
    moveToRow(4)
    await new Promise((resolve) => setTimeout(resolve, 270))
  })
  copy = container.querySelector<HTMLButtonElement>(".terminal-visible-block-copy")!
  expect(copy).not.toBeNull()
  await act(async () => new Promise<void>((resolve) => terminal.write("\r\nnew output", resolve)))
  expect(container.querySelector(".terminal-visible-block-copy")).toBeNull()
  await act(async () => copy.click())
  expect(writeText).not.toHaveBeenCalled()
  expect(terminalInput).toEqual([])
})
