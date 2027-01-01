/** @vitest-environment jsdom */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { writeText } from "@tauri-apps/plugin-clipboard-manager"
import { listen } from "@tauri-apps/api/event"
import {
  saveTerminalScrollTrace,
  attachTerminal,
  resizeTerminal,
  writeTerminal,
  writeTerminalBinary,
} from "./api"
import { TerminalView } from "./TerminalView"
import type { PtyOutputEvent, PtyExitEvent, TerminalTab } from "./types"
import { forgetTerminalContinuity } from "./terminalContinuity"
import type { TerminalOutputReader } from "./terminalOutputSearch"

type MockBuffer = {
  viewportY: number
  baseY: number
  cursorY: number
  length: number
  type: "normal" | "alternate"
}
type MockMarker = { line: number; isDisposed: boolean; dispose: () => void }

// The mount harness supplies plain string rows. Cell/color coverage uses the
// actual xterm parser in terminalOutputSearch.test and the native UI witness.
vi.mock("./terminalOutputSearch", async (original) => ({
  ...(await original<typeof import("./terminalOutputSearch")>()),
  renderedOutputMatcher:
    (_terminal: unknown, cols: number, needle: string, language: string) =>
    (line: { translateToString: (trim: boolean, start: number, end: number) => string }) =>
      line
        .translateToString(true, 0, cols)
        .normalize("NFC")
        .toLocaleLowerCase(language)
        .includes(needle),
}))

const terminalState = vi.hoisted(() => ({
  selection: "",
  searchNext: vi.fn(),
  searchPrevious: vi.fn(),
  searchClear: vi.fn(),
  searchDispose: vi.fn(),
  parsedFind: null as (() => void) | null,
  rendered: null as (() => void) | null,
  mockLineCount: 0,
  mockWrapGroup: 0,
  keyHandler: null as ((event: KeyboardEvent) => boolean) | null,
  binaryHandler: null as ((data: string) => void) | null,
  dataHandler: null as ((data: string) => void) | null,
  selectionRange: { start: { x: 2, y: 0 }, end: { x: 6, y: 0 } },
  initialScrollDuration: undefined as unknown,
  focus: vi.fn(),
  paste: vi.fn(),
  clear: vi.fn(),
  selectionChanged: null as (() => void) | null,
  lineFeed: null as (() => void) | null,
  scrollChanged: null as (() => void) | null,
  exitListener: null as ((event: { payload: PtyExitEvent }) => void) | null,
  outputListener: null as ((event: { payload: PtyOutputEvent }) => void) | null,
  writeCallbacks: [] as Array<() => void>,
  written: [] as string[],
  searchRows: [] as string[],
  scrollToBottom: vi.fn(),
  delaySmoothBottom: false,
  scrollToLine: vi.fn(),
  markJumpAppliedImmediately: false,
  registerMarker: vi.fn(),
  bufferChanged: null as ((buffer?: MockBuffer) => void) | null,
  marker: null as MockMarker | null,
  fitThrows: false,
  fitAction: null as (() => void) | null,
  hardReset: null as (() => boolean) | null,
  instance: null as {
    cols: number
    rows: number
    options: Record<string, unknown>
    modes: { mouseTrackingMode: string }
    buffer: { active: MockBuffer }
  } | null,
}))
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  writeText: vi.fn().mockResolvedValue(undefined),
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, callback: (event: { payload: PtyOutputEvent }) => void) => {
    if (name === "pty-exit")
      terminalState.exitListener = callback as unknown as (event: { payload: PtyExitEvent }) => void
    if (name.startsWith("pty-output:")) terminalState.outputListener = callback
    return () => undefined
  }),
}))
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    proposeDimensions() {
      return { cols: 80, rows: 24 }
    }
    fit() {
      if (terminalState.fitThrows) throw new Error("zero-sized terminal")
      if (terminalState.fitAction) return terminalState.fitAction()
      if (terminalState.instance) {
        terminalState.instance.cols = terminalState.instance.options.fontSize === 16 ? 70 : 80
      }
    }
  },
}))
vi.mock("@xterm/addon-search", () => ({
  SearchAddon: class {
    findNext(query: string, options: unknown) {
      return terminalState.searchNext(query, options)
    }
    findPrevious(query: string, options: unknown) {
      return terminalState.searchPrevious(query, options)
    }
    dispose() {
      terminalState.searchDispose()
    }
    clearDecorations() {
      terminalState.searchClear()
    }
  },
}))
vi.mock("@xterm/addon-web-links", () => ({ WebLinksAddon: class {} }))
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80
    rows = 24
    modes = { bracketedPasteMode: false, mouseTrackingMode: "none" }
    parser = {
      registerCsiHandler: () => ({ dispose: () => undefined }),
      registerEscHandler: (_id: unknown, cb: () => boolean) => {
        terminalState.hardReset = cb
        return {
          dispose: () => {
            terminalState.hardReset = null
          },
        }
      },
    }
    buffer = {
      active: {
        viewportY: 0,
        baseY: 0,
        cursorX: 6,
        cursorY: 0,
        get length() {
          return Math.max(
            this.markLength,
            terminalState.searchRows.length,
            terminalState.mockLineCount,
          )
        },
        set length(value: number) {
          this.markLength = value
        },
        markLength: 24,
        getLine(index: number) {
          return {
            isWrapped: terminalState.mockWrapGroup > 0 && index % terminalState.mockWrapGroup !== 0,
            translateToString: () => terminalState.searchRows[index] ?? "",
          }
        },
        type: "normal",
      } as MockBuffer & {
        cursorX: number
        markLength: number
        getLine: (index: number) => { isWrapped: boolean; translateToString: () => string }
      },
      listeners: new Set<(buffer: MockBuffer) => void>(),
      onBufferChange(callback: (buffer: MockBuffer) => void) {
        this.listeners.add(callback)
        const active = this.active
        terminalState.bufferChanged = (buffer = active) => {
          for (const listener of this.listeners) listener(buffer)
        }
        return { dispose: () => this.listeners.delete(callback) }
      },
    }
    registerMarker(offset: number) {
      terminalState.registerMarker(offset)
      const listeners: Array<() => void> = []
      const marker = {
        line: this.buffer.active.baseY + this.buffer.active.cursorY + offset,
        isDisposed: false,
        dispose() {
          if (marker.isDisposed) return
          marker.isDisposed = true
          marker.line = -1
          for (const listener of listeners) listener()
        },
        onDispose(listener: () => void) {
          listeners.push(listener)
        },
      }
      terminalState.marker = marker
      return marker
    }
    scrollToLine(line: number) {
      terminalState.scrollToLine(line)
      terminalState.markJumpAppliedImmediately = this.options.smoothScrollDuration === 0
      if (!terminalState.markJumpAppliedImmediately) return
      this.buffer.active.viewportY = Math.min(line, this.buffer.active.baseY)
      terminalState.scrollChanged?.()
    }
    options: Record<string, unknown>
    private readonly input = document.createElement("textarea")
    constructor(options: Record<string, unknown>) {
      terminalState.initialScrollDuration = options.smoothScrollDuration
      this.options = options
      terminalState.instance = this
    }
    loadAddon() {}
    open(container: HTMLElement) {
      this.input.className = "mock-terminal-input"
      container.appendChild(this.input)
      const screen = document.createElement("div")
      screen.className = "xterm-screen"
      screen.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 240 }) as DOMRect
      container.appendChild(screen)
    }
    refresh() {}
    attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean) {
      terminalState.keyHandler = handler
    }
    onSelectionChange(callback: () => void) {
      terminalState.selectionChanged = callback
      return { dispose() {} }
    }
    onLineFeed(callback: () => void) {
      terminalState.lineFeed = callback
      return {
        dispose() {
          terminalState.lineFeed = null
        },
      }
    }
    onRender(callback: () => void) {
      terminalState.rendered = callback
      return {
        dispose: () => {
          terminalState.rendered = null
        },
      }
    }
    onWriteParsed(callback: () => void) {
      terminalState.parsedFind = callback
      return { dispose() {} }
    }
    onResize() {
      return { dispose() {} }
    }
    onScroll(callback: () => void) {
      terminalState.scrollChanged = callback
      return { dispose() {} }
    }
    onData(handler: (data: string) => void) {
      terminalState.dataHandler = handler
      return { dispose() {} }
    }
    onBinary(handler: (data: string) => void) {
      terminalState.binaryHandler = handler
      return { dispose() {} }
    }
    hasSelection() {
      return terminalState.selection.length > 0
    }
    getSelection() {
      return terminalState.selection
    }
    getSelectionPosition() {
      return terminalState.selection ? terminalState.selectionRange : undefined
    }
    clearSelection() {
      terminalState.clear()
      terminalState.selection = ""
      terminalState.selectionChanged?.()
    }
    focus() {
      terminalState.focus()
      this.input.focus()
    }
    paste(input: string) {
      terminalState.paste(input)
    }
    scrollToBottom() {
      terminalState.scrollToBottom()
      if (terminalState.delaySmoothBottom && this.options.smoothScrollDuration) return
      this.buffer.active.viewportY = this.buffer.active.baseY
      terminalState.scrollChanged?.()
    }
    write(data: string | Uint8Array, callback?: () => void) {
      terminalState.written.push(typeof data === "string" ? data : new TextDecoder().decode(data))
      if (callback) terminalState.writeCallbacks.push(callback)
    }
    dispose() {
      this.input.remove()
    }
  },
}))
vi.mock("./api", () => ({
  openContentLink: vi.fn().mockResolvedValue(undefined),
  saveTerminalScrollTrace: vi.fn().mockResolvedValue(null),
  attachTerminal: vi.fn().mockResolvedValue({
    data: "",
    generation: 1,
    firstSeq: null,
    lastSeq: null,
    nextSeq: 1,
    truncated: false,
    droppedBytes: 0,
    baselineReset: false,
    exited: false,
    exitCode: null,
    success: true,
    error: null,
  }),
  detachTerminal: vi.fn().mockResolvedValue(undefined),
  resizeTerminal: vi.fn().mockResolvedValue(undefined),
  writeTerminal: vi.fn().mockResolvedValue(undefined),
  writeTerminalBinary: vi.fn().mockResolvedValue(undefined),
  errorMessage: (error: unknown) => String(error),
}))
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const tab: TerminalTab = {
  id: "selection-test",
  label: "Synthetic",
  pinnedTitle: null,
  cwd: "/tmp/project",
  processId: 1,
  sessionId: "synthetic",
  sessionPath: "/tmp/synthetic.jsonl",
  status: "running",
  activity: "idle",
  exitCode: null,
  success: null,
  kind: "agent",
  switching: false,
  switchRecovery: null,
  currentModel: "provider/model",
  currentModelRole: "default",
  currentThinking: null,
  currentThinkingConfigured: null,
  primaryProviderPinned: false,
  primaryProviderPinPending: false,
}
let container: HTMLDivElement
let root: Root
beforeEach(async () => {
  vi.clearAllMocks()
  terminalState.selection = ""
  terminalState.mockLineCount = 0
  terminalState.mockWrapGroup = 0
  terminalState.keyHandler = null
  terminalState.dataHandler = null
  terminalState.selectionRange = { start: { x: 2, y: 0 }, end: { x: 6, y: 0 } }
  terminalState.fitThrows = false
  terminalState.fitAction = null
  terminalState.hardReset = null
  terminalState.rendered = null
  terminalState.instance = null
  terminalState.scrollChanged = null
  terminalState.bufferChanged = null
  terminalState.marker = null
  terminalState.outputListener = null
  terminalState.writeCallbacks = []
  terminalState.written = []
  terminalState.searchRows = []
  forgetTerminalContinuity(tab.id)
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  )
  vi.stubGlobal("requestAnimationFrame", () => 1)
  vi.stubGlobal("cancelAnimationFrame", () => undefined)
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () =>
    root.render(
      <TerminalView
        tab={tab}
        active
        focusRequestSequence={0}
        language="en"
        terminalFontFamily="monospace"
        terminalFontSize={14}
        platform="linux"
        onExit={() => undefined}
        onError={() => undefined}
        onReady={() => undefined}
      />,
    ),
  )
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})
function showSelection(text: string) {
  terminalState.selection = text
  const host = container.querySelector(".terminal-host")!
  const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 2 })
  act(() => host.dispatchEvent(down))
  expect(down.defaultPrevented).toBe(true)
  act(() => host.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })))
}
function menuButton(label: string) {
  return Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(
    (button) => button.textContent === label,
  )!
}

function terminalKey(code: string, init: KeyboardEventInit = {}, type = "keydown") {
  const event = new KeyboardEvent(type, { code, bubbles: true, cancelable: true, ...init })
  let allowed = true
  act(() => {
    allowed = terminalState.keyHandler!(event)
  })
  return { event, allowed }
}

function dragSelection(text: string, backward = false) {
  const host = container.querySelector(".terminal-host")!
  act(() => {
    host.dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: backward ? 60 : 20 }),
    )
    terminalState.selection = text
    host.dispatchEvent(
      new MouseEvent("mouseup", { bubbles: true, button: 0, clientX: backward ? 20 : 60 }),
    )
  })
}

it.each([false, true])(
  "consumes destructive keys after %s backward drag without editing, clearing or losing Copy/Reply",
  async (backward) => {
    dragSelection("A👩‍👩‍👧‍👦é", backward)
    for (const code of ["Backspace", "Delete"]) {
      for (const modifiers of [
        {},
        { ctrlKey: true },
        { altKey: true },
        { metaKey: true },
        { shiftKey: true },
      ]) {
        const { event, allowed } = terminalKey(code, modifiers)
        expect(allowed).toBe(false)
        expect(event.defaultPrevented).toBe(true)
      }
    }
    expect(writeTerminal).not.toHaveBeenCalled()
    expect(terminalState.clear).not.toHaveBeenCalled()
    expect(terminalState.selection).toBe("A👩‍👩‍👧‍👦é")
    expect(terminalKey("KeyC", { ctrlKey: true }).allowed).toBe(false)
    expect(writeText).toHaveBeenCalledWith("A👩‍👩‍👧‍👦é")
    expect(terminalState.selection).toBe("A👩‍👩‍👧‍👦é")
    const reply = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ).find((button) => button.textContent !== "Copy")!
    await act(async () => reply.click())
    expect(terminalState.paste.mock.calls[0][0]).toContain("A👩‍👩‍👧‍👦é")
    expect(terminalState.clear).toHaveBeenCalledOnce()
    expect(writeTerminal).not.toHaveBeenCalled()
  },
)

it("consumes unmapped and changed selection instead of falling through to raw deletion", () => {
  terminalState.selection = "pending mouse-up"
  expect(terminalKey("Delete").allowed).toBe(false)
  dragSelection("initial")
  terminalState.selection = "changed after drag"
  terminalState.selectionRange = { start: { x: 10, y: 15 }, end: { x: 70, y: 18 } }
  expect(terminalKey("Backspace").allowed).toBe(false)
  expect(writeTerminal).not.toHaveBeenCalled()
  expect(terminalState.clear).not.toHaveBeenCalled()
  expect(terminalState.selection).toBe("changed after drag")
})

it("preserves ordinary typing, no-selection deletion and existing Ctrl+A clear behavior", () => {
  dragSelection("readonly selection")
  expect(terminalKey("KeyQ").allowed).toBe(true)
  act(() => terminalState.dataHandler!("q"))
  expect(writeTerminal).toHaveBeenLastCalledWith(tab.id, "q")
  terminalState.selection = ""
  expect(terminalKey("Backspace").allowed).toBe(true)
  act(() => terminalState.dataHandler!("\x7f"))
  expect(writeTerminal).toHaveBeenLastCalledWith(tab.id, "\x7f")
  expect(terminalKey("Delete").allowed).toBe(true)
  act(() => terminalState.dataHandler!("\x1b[3~"))
  expect(writeTerminal).toHaveBeenLastCalledWith(tab.id, "\x1b[3~")
  expect(terminalKey("KeyA", { ctrlKey: true }).allowed).toBe(false)
  expect(terminalKey("Backspace").allowed).toBe(false)
  expect(writeTerminal).toHaveBeenLastCalledWith(tab.id, "\x03")
})

it("does not intercept keyup, keypress or composing events", () => {
  terminalState.selection = "selected"
  expect(terminalKey("Delete", {}, "keyup").allowed).toBe(true)
  expect(terminalKey("Delete", {}, "keypress").allowed).toBe(true)
  expect(terminalKey("Backspace", { isComposing: true }).allowed).toBe(true)
  expect(writeTerminal).not.toHaveBeenCalled()
  expect(terminalState.selection).toBe("selected")
})

it("does not let the selection menu consume IME-marked keys or move terminal focus", () => {
  const input = container.querySelector<HTMLTextAreaElement>(".mock-terminal-input")!
  act(() => input.focus())
  showSelection("Synthetic selection")
  const item = menuButton("Copy")
  for (const target of [input, item]) {
    act(() => target.focus())
    for (const key of ["Escape", "Tab", "ArrowDown", "ArrowUp"]) {
      const event = new KeyboardEvent("keydown", {
        key,
        keyCode: 229,
        bubbles: true,
        cancelable: true,
      })
      act(() => target.dispatchEvent(event))
      expect(event.defaultPrevented).toBe(false)
      expect(document.activeElement).toBe(target)
      expect(document.querySelector('[role="menu"]')).not.toBeNull()
      expect(terminalState.selection).toBe("Synthetic selection")
    }
  }
  expect(writeText).not.toHaveBeenCalled()
  expect(writeTerminal).not.toHaveBeenCalled()
  expect(terminalState.clear).not.toHaveBeenCalled()
  expect(terminalState.paste).not.toHaveBeenCalled()
  const escape = new KeyboardEvent("keydown", {
    key: "Escape",
    bubbles: true,
    cancelable: true,
  })
  act(() => item.dispatchEvent(escape))
  expect(escape.defaultPrevented).toBe(true)
  expect(document.querySelector('[role="menu"]')).toBeNull()
  expect(document.activeElement).toBe(input)
})

it.each([
  ["KeyC", { key: "c", ctrlKey: true }],
  ["KeyC", { key: "c", metaKey: true }],
  ["Insert", { key: "Insert", ctrlKey: true }],
  ["KeyV", { key: "v", ctrlKey: true }],
  ["KeyV", { key: "v", ctrlKey: true, shiftKey: true }],
  ["Insert", { key: "Insert", shiftKey: true }],
  ["KeyA", { key: "a", ctrlKey: true }],
  ["Backspace", { key: "Backspace" }],
  ["Delete", { key: "Delete" }],
  ["KeyZ", { key: "z", ctrlKey: true }],
  ["Enter", { key: "Enter", ctrlKey: true }],
] as const)("leaves IME-marked %s to xterm without Desktop actions", (code, modifiers) => {
  terminalState.selection = "synthetic selection"
  const { event, allowed } = terminalKey(code, { ...modifiers, keyCode: 229 })
  expect(event.isComposing).toBe(false)
  expect(event.keyCode).toBe(229)
  expect(allowed).toBe(true)
  expect(event.defaultPrevented).toBe(false)
  expect(writeTerminal).not.toHaveBeenCalled()
  expect(writeText).not.toHaveBeenCalled()
  expect(terminalState.clear).not.toHaveBeenCalled()
  expect(terminalState.selection).toBe("synthetic selection")
})

it("keeps the existing clear arm untouched through an IME-marked deletion", () => {
  expect(terminalKey("KeyA", { key: "a", ctrlKey: true }).allowed).toBe(false)
  terminalState.clear.mockClear()
  const { event, allowed } = terminalKey("Backspace", { key: "Backspace", keyCode: 229 })
  expect(allowed).toBe(true)
  expect(event.defaultPrevented).toBe(false)
  expect(writeTerminal).not.toHaveBeenCalled()
  expect(terminalState.clear).not.toHaveBeenCalled()
  expect(terminalKey("Backspace", { key: "Backspace" }).allowed).toBe(false)
  expect(writeTerminal).toHaveBeenCalledExactlyOnceWith(tab.id, "\x03")
})

it("does not arm a later clear from IME-marked select all", () => {
  const { allowed } = terminalKey("KeyA", { key: "a", ctrlKey: true, keyCode: 229 })
  expect(allowed).toBe(true)
  expect(terminalKey("Backspace", { key: "Backspace" }).allowed).toBe(true)
  expect(writeTerminal).not.toHaveBeenCalled()
  expect(terminalState.clear).not.toHaveBeenCalled()
})

it("gives a new visible selection precedence over an earlier Ctrl+A clear arm", () => {
  expect(terminalKey("KeyA", { ctrlKey: true }).allowed).toBe(false)
  terminalState.selection = "selection appeared after Ctrl+A"
  terminalState.clear.mockClear()
  expect(terminalKey("Delete").allowed).toBe(false)
  expect(terminalKey("Backspace").allowed).toBe(false)
  expect(writeTerminal).not.toHaveBeenCalled()
  expect(terminalState.clear).not.toHaveBeenCalled()
  expect(terminalState.selection).toBe("selection appeared after Ctrl+A")
  expect(terminalKey("KeyC", { ctrlKey: true }).allowed).toBe(false)
  expect(writeText).toHaveBeenCalledWith("selection appeared after Ctrl+A")
  terminalState.selection = ""
  expect(terminalKey("Delete").allowed).toBe(true)
  expect(writeTerminal).not.toHaveBeenCalled()
})

it("preserves utility-terminal deletion passthrough with a selection", async () => {
  await act(async () =>
    root.render(
      <TerminalView
        tab={{ ...tab, kind: "utility" }}
        active
        focusRequestSequence={0}
        language="en"
        terminalFontFamily="monospace"
        terminalFontSize={14}
        platform="linux"
        onExit={() => undefined}
        onError={() => undefined}
        onReady={() => undefined}
      />,
    ),
  )
  terminalState.selection = "shell output"
  expect(terminalKey("Backspace").allowed).toBe(true)
  expect(terminalKey("Delete").allowed).toBe(true)
  act(() => terminalState.dataHandler!("\x7f"))
  expect(writeTerminal).toHaveBeenCalledWith(tab.id, "\x7f")
  expect(terminalState.clear).not.toHaveBeenCalled()
})

it("copies the exact selection captured before menu interaction without pasting or clearing it", async () => {
  showSelection("  selected\ntext  ")
  const copy = menuButton("Copy")
  const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true })
  act(() => copy.dispatchEvent(down))
  expect(down.defaultPrevented).toBe(true)
  expect(terminalState.clear).not.toHaveBeenCalled()
  await act(async () => copy.click())
  expect(writeText).toHaveBeenCalledWith("  selected\ntext  ")
  expect(terminalState.selection).toBe("  selected\ntext  ")
  expect(terminalState.paste).not.toHaveBeenCalled()
  expect(document.querySelector('[role="menu"]')).toBeNull()
  expect(terminalState.focus).toHaveBeenCalled()
})

it("retains Reply quoting and clears only after choosing Reply; Escape dismisses without clearing", async () => {
  showSelection("first\nsecond")
  const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
  act(() => window.dispatchEvent(escape))
  expect(escape.defaultPrevented).toBe(true)
  expect(terminalState.selection).toBe("first\nsecond")
  expect(terminalState.paste).not.toHaveBeenCalled()
  showSelection("first\nsecond")
  const reply = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(
    (button) => button.textContent !== "Copy",
  )!
  await act(async () => reply.click())
  expect(terminalState.paste.mock.calls[0][0]).toContain("first")
  expect(terminalState.paste.mock.calls[0][0]).toContain("second")
  expect(terminalState.clear).toHaveBeenCalledOnce()
  expect(writeText).not.toHaveBeenCalled()
})

it("resizes the PTY when font metrics change without container resize", async () => {
  const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800)
  const height = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600)
  const rects = vi
    .spyOn(HTMLElement.prototype, "getClientRects")
    .mockReturnValue({ length: 1 } as DOMRectList)
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback))
  try {
    await act(async () =>
      root.render(
        <TerminalView
          tab={tab}
          active
          focusRequestSequence={1}
          language="en"
          terminalFontFamily="monospace"
          terminalFontSize={14}
          platform="linux"
          onExit={() => undefined}
          onError={() => undefined}
          onReady={() => undefined}
        />,
      ),
    )
    await act(async () => frames.splice(0).forEach((frame) => frame(0)))
    vi.mocked(resizeTerminal).mockClear()

    await act(async () =>
      root.render(
        <TerminalView
          tab={tab}
          active
          focusRequestSequence={1}
          language="en"
          terminalFontFamily="monospace"
          terminalFontSize={16}
          platform="linux"
          onExit={() => undefined}
          onError={() => undefined}
          onReady={() => undefined}
        />,
      ),
    )
    await act(async () => frames.splice(0).forEach((frame) => frame(0)))
    expect(resizeTerminal).toHaveBeenCalledWith(tab.id, 70, 24)
  } finally {
    width.mockRestore()
    height.mockRestore()
    rects.mockRestore()
  }
})

it("restores keyboard focus when fit fails during tab activation", async () => {
  const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800)
  const height = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600)
  const rects = vi
    .spyOn(HTMLElement.prototype, "getClientRects")
    .mockReturnValue({ length: 1 } as DOMRectList)
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback))
  try {
    await act(async () =>
      root.render(
        <TerminalView
          tab={tab}
          active={false}
          focusRequestSequence={0}
          language="en"
          terminalFontFamily="monospace"
          terminalFontSize={14}
          platform="linux"
          onExit={() => undefined}
          onError={() => undefined}
          onReady={() => undefined}
        />,
      ),
    )
    terminalState.fitThrows = true
    terminalState.focus.mockClear()
    await act(async () =>
      root.render(
        <TerminalView
          tab={tab}
          active
          focusRequestSequence={0}
          language="en"
          terminalFontFamily="monospace"
          terminalFontSize={14}
          platform="linux"
          onExit={() => undefined}
          onError={() => undefined}
          onReady={() => undefined}
        />,
      ),
    )
    await act(async () => frames.splice(0).forEach((frame) => frame(0)))
    expect(terminalState.focus).toHaveBeenCalled()
  } finally {
    width.mockRestore()
    height.mockRestore()
    rects.mockRestore()
  }
})

it("preserves replacement focus while allowing explicit requests and later tab activation", async () => {
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback))
  const outside = document.createElement("button")
  document.body.appendChild(outside)
  const replacement = { ...tab, id: "replacement-focus", preserveFocusOnAttach: true }
  const render = (focusRequestSequence: number, active = true) =>
    root.render(
      <TerminalView
        tab={replacement}
        active={active}
        focusRequestSequence={focusRequestSequence}
        language="en"
        terminalFontFamily="monospace"
        terminalFontSize={14}
        platform="linux"
        onExit={() => undefined}
        onError={() => undefined}
        onReady={() => undefined}
      />,
    )
  try {
    outside.focus()
    await act(async () => render(0))
    await act(async () => frames.splice(0).forEach((frame) => frame(0)))
    expect(document.activeElement).toBe(outside)
    await act(async () => render(1))
    await act(async () => frames.splice(0).forEach((frame) => frame(0)))
    expect(document.activeElement).toBe(container.querySelector(".mock-terminal-input"))
    outside.focus()
    await act(async () => render(1, false))
    await act(async () => render(1, true))
    await act(async () => frames.splice(0).forEach((frame) => frame(0)))
    expect(document.activeElement).toBe(container.querySelector(".mock-terminal-input"))
  } finally {
    outside.remove()
  }
})

it("does not take focus from open tab search during attachment, activation or delayed explicit requests", async () => {
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback))
  const picker = document.createElement("section")
  picker.className = "terminal-tab-picker"
  const input = document.createElement("input")
  picker.appendChild(input)
  document.body.appendChild(picker)
  const replacement = { ...tab, id: "tab-picker-focus" }
  const render = (active: boolean, sequence = 0) =>
    root.render(
      <TerminalView
        tab={replacement}
        active={active}
        focusRequestSequence={sequence}
        language="en"
        terminalFontFamily="monospace"
        terminalFontSize={14}
        platform="linux"
        onExit={() => undefined}
        onError={() => undefined}
        onReady={() => undefined}
      />,
    )
  try {
    input.focus()
    terminalState.focus.mockClear()
    await act(async () => render(true))
    await act(async () => frames.splice(0).forEach((frame) => frame(0)))
    expect(document.activeElement).toBe(input)
    expect(terminalState.focus).not.toHaveBeenCalled()
    await act(async () => render(false))
    await act(async () => render(true))
    await act(async () => frames.splice(0).forEach((frame) => frame(0)))
    expect(document.activeElement).toBe(input)
    expect(terminalState.focus).not.toHaveBeenCalled()
    await act(async () => render(true, 1))
    await act(async () => frames.splice(0).forEach((frame) => frame(0)))
    expect(document.activeElement).toBe(input)
    expect(terminalState.focus).not.toHaveBeenCalled()
    picker.remove()
    // The delayed request was consumed, not queued to steal focus after dismissal.
    await act(async () => render(true, 1))
    await act(async () => frames.splice(0).forEach((frame) => frame(0)))
    expect(terminalState.focus).not.toHaveBeenCalled()
    await act(async () => render(true, 2))
    await act(async () => frames.splice(0).forEach((frame) => frame(0)))
    expect(document.activeElement).toBe(container.querySelector(".mock-terminal-input"))
  } finally {
    picker.remove()
  }
})

async function checkControlFocus(control: string) {
  const attachment = await vi.mocked(attachTerminal).mock.results[0].value
  let finishAttachment!: (value: typeof attachment) => void
  vi.mocked(attachTerminal).mockReturnValueOnce(
    new Promise((resolve) => {
      finishAttachment = resolve
    }),
  )
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback))
  const previous = document.createElement("button")
  previous.className = control
  document.body.appendChild(previous)
  const pending = { ...tab, id: "previous-tab-pending" }
  const render = (active: boolean, sequence: number) =>
    root.render(
      <TerminalView
        tab={pending}
        active={active}
        focusRequestSequence={sequence}
        language="en"
        terminalFontFamily="monospace"
        terminalFontSize={14}
        platform="linux"
        onExit={() => undefined}
        onError={() => undefined}
        onReady={() => undefined}
      />,
    )
  const flush = async () => act(async () => frames.splice(0).forEach((frame) => frame(0)))
  try {
    await act(async () => render(true, 1))
    await flush()
    await act(async () => render(false, 0))
    previous.focus()
    terminalState.focus.mockClear()
    await act(async () => render(true, 0))
    await flush()
    expect(document.activeElement).toBe(previous)
    expect(terminalState.focus).not.toHaveBeenCalled()
    await act(async () => finishAttachment(attachment))
    await flush()
    expect(document.activeElement).toBe(previous)
    expect(terminalState.focus).not.toHaveBeenCalled()
    if (control === "terminal-monitor-swap") {
      // A stale explicit request must not take a held activation into xterm.
      await act(async () => render(true, 2))
      await flush()
      expect(document.activeElement).toBe(previous)
      expect(terminalState.focus).not.toHaveBeenCalled()
      previous.remove() // A successful workspace swap removes the old caption.
    }
    await act(async () => render(true, 3))
    await flush()
    expect(document.activeElement).toBe(container.querySelector(".mock-terminal-input"))
  } finally {
    previous.remove()
  }
}

it("keeps the previous-tab control focused through passive reactivation and delayed attachment", () =>
  checkControlFocus("terminal-previous-tab"))
it("keeps terminal-monitor-swap focused until a released action removes its caption", () =>
  checkControlFocus("terminal-monitor-swap"))

it.each(["linux", "windows"] as const)(
  "does not take modal input focus when a delayed %s attachment finishes",
  async (platform) => {
    const baseline = await vi.mocked(attachTerminal).mock.results[0].value
    let resolveAttachment!: (value: typeof baseline) => void
    vi.mocked(attachTerminal).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveAttachment = resolve
      }),
    )
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      return frames.push(callback)
    })
    const dialog = document.createElement("section")
    dialog.setAttribute("role", "dialog")
    dialog.setAttribute("aria-modal", "true")
    const input = document.createElement("input")
    dialog.appendChild(input)
    try {
      await act(async () =>
        root.render(
          <TerminalView
            tab={{ ...tab, id: `modal-attach-${platform}` }}
            active
            focusRequestSequence={0}
            language="en"
            terminalFontFamily="monospace"
            terminalFontSize={14}
            platform={platform}
            onExit={() => undefined}
            onError={() => undefined}
            onReady={() => undefined}
          />,
        ),
      )
      await act(async () => frames.splice(0).forEach((frame) => frame(0)))
      document.body.appendChild(dialog)
      input.focus()
      terminalState.focus.mockClear()
      await act(async () => resolveAttachment(baseline))
      await act(async () => frames.splice(0).forEach((frame) => frame(0)))
      expect(terminalState.focus).not.toHaveBeenCalled()
      expect(document.activeElement).toBe(input)
    } finally {
      dialog.remove()
    }
  },
)

it.each(["linux", "windows"] as const)(
  "does not take tab-search trigger focus when a delayed %s attachment finishes",
  async (platform) => {
    const baseline = await vi.mocked(attachTerminal).mock.results[0].value
    let resolveAttachment!: (value: typeof baseline) => void
    vi.mocked(attachTerminal).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveAttachment = resolve
      }),
    )
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      return frames.push(callback)
    })
    const trigger = document.createElement("button")
    trigger.className = "terminal-tab-picker-trigger"
    try {
      await act(async () =>
        root.render(
          <TerminalView
            tab={{ ...tab, id: `trigger-attach-${platform}` }}
            active
            focusRequestSequence={0}
            language="en"
            terminalFontFamily="monospace"
            terminalFontSize={14}
            platform={platform}
            onExit={() => undefined}
            onError={() => undefined}
            onReady={() => undefined}
          />,
        ),
      )
      await act(async () => frames.splice(0).forEach((frame) => frame(0)))
      expect(document.activeElement).toBe(container.querySelector(".mock-terminal-input"))
      document.body.appendChild(trigger)
      trigger.focus()
      terminalState.focus.mockClear()
      await act(async () => resolveAttachment(baseline))
      await act(async () => frames.splice(0).forEach((frame) => frame(0)))
      expect(terminalState.focus).not.toHaveBeenCalled()
      expect(document.activeElement).toBe(trigger)
    } finally {
      trigger.remove()
    }
  },
)

it.each(["linux", "windows"] as const)(
  "consumes %s focus requests made in a modal and permits a later request",
  async (platform) => {
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      return frames.push(callback)
    })
    const dialog = document.createElement("section")
    dialog.setAttribute("role", "dialog")
    dialog.setAttribute("aria-modal", "true")
    const input = document.createElement("input")
    dialog.appendChild(input)
    const outside = document.createElement("button")
    document.body.appendChild(outside)
    const render = (active: boolean, sequence: number) =>
      root.render(
        <TerminalView
          tab={tab}
          active={active}
          focusRequestSequence={sequence}
          language="en"
          terminalFontFamily="monospace"
          terminalFontSize={14}
          platform={platform}
          onExit={() => undefined}
          onError={() => undefined}
          onReady={() => undefined}
        />,
      )
    try {
      await act(async () => render(false, 0))
      await act(async () => frames.splice(0).forEach((frame) => frame(0)))
      document.body.appendChild(dialog)
      input.focus()
      terminalState.focus.mockClear()
      await act(async () => render(true, 1))
      await act(async () => frames.splice(0).forEach((frame) => frame(0)))
      expect(terminalState.focus).not.toHaveBeenCalled()
      expect(document.activeElement).toBe(input)

      await act(async () => render(true, 2))
      dialog.remove()
      outside.focus()
      await act(async () => frames.splice(0).forEach((frame) => frame(0)))
      expect(terminalState.focus).not.toHaveBeenCalled()
      expect(document.activeElement).toBe(outside)

      await act(async () => render(true, 3))
      await act(async () => frames.splice(0).forEach((frame) => frame(0)))
      expect(document.activeElement).toBe(container.querySelector(".mock-terminal-input"))
      terminalState.focus.mockClear()

      await act(async () => render(true, 4))
      document.body.appendChild(dialog)
      input.focus()
      await act(async () => frames.splice(0).forEach((frame) => frame(0)))
      expect(terminalState.focus).not.toHaveBeenCalled()
      expect(document.activeElement).toBe(input)
    } finally {
      dialog.remove()
      outside.remove()
    }
  },
)

it("returns to the latest output only while scrolled back", async () => {
  const buffer = terminalState.instance!.buffer.active
  expect(container.querySelector(".terminal-scroll-bottom")).toBeNull()
  act(() => {
    buffer.baseY = 26
    buffer.viewportY = 8
    terminalState.scrollChanged?.()
  })
  const button = container.querySelector<HTMLButtonElement>(".terminal-scroll-bottom")!
  await act(async () => button.click())
  expect(buffer.viewportY).toBe(buffer.baseY)
  expect(container.querySelector(".terminal-scroll-bottom")).toBeNull()
  expect(terminalState.focus).toHaveBeenCalled()
})

it("follows new output from a formerly scrolled tab in preview without focusing its terminal", async () => {
  const buffer = terminalState.instance!.buffer.active
  act(() => {
    buffer.baseY = 26
    buffer.viewportY = 8
    terminalState.scrollChanged?.()
  })
  expect(container.querySelector(".terminal-scroll-bottom")).not.toBeNull()
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback))
  await act(async () =>
    root.render(
      <TerminalView
        tab={tab}
        active={false}
        monitoring
        focusRequestSequence={0}
        language="en"
        terminalFontFamily="monospace"
        terminalFontSize={14}
        platform="linux"
        onExit={() => undefined}
        onError={() => undefined}
        onReady={() => undefined}
      />,
    ),
  )
  act(() => frames.splice(0).forEach((frame) => frame(0)))
  expect(buffer.viewportY).toBe(26)
  act(() => {
    terminalState.dataHandler?.("preview should not send")
    terminalState.binaryHandler?.("x")
  })
  expect(writeTerminal).not.toHaveBeenCalled()
  expect(writeTerminalBinary).not.toHaveBeenCalled()
  expect(terminalState.focus).not.toHaveBeenCalled()
  expect(container.querySelector(".terminal-scroll-bottom")).toBeNull()

  act(() => {
    terminalState.outputListener?.({
      payload: { terminalId: tab.id, generation: 1, seq: 1, data: btoa("newest\r\n") },
    })
    buffer.baseY = 35
    buffer.viewportY = 13
    terminalState.scrollChanged?.()
    terminalState.writeCallbacks.shift()?.()
  })
  expect(buffer.viewportY).toBe(35)
  expect(terminalState.instance!.buffer.active).toBe(buffer)
  expect(terminalState.focus).not.toHaveBeenCalled()
  expect(attachTerminal).toHaveBeenCalledOnce()
})

it("recovers an output-induced viewport jump when following live output", () => {
  const buffer = terminalState.instance!.buffer.active
  const sendOutput = (seq: number) => {
    terminalState.outputListener?.({
      payload: { terminalId: tab.id, generation: 1, seq, data: btoa("next\r\n") },
    })
  }
  act(() => sendOutput(1))
  expect(terminalState.writeCallbacks).toHaveLength(1)
  act(() => {
    buffer.baseY = 30
    buffer.viewportY = 8
    terminalState.scrollChanged?.()
    terminalState.writeCallbacks.shift()?.()
  })
  expect(buffer.viewportY).toBe(30)
  expect(terminalState.scrollToBottom).toHaveBeenCalledOnce()
})

it.each([
  ["none", { deltaX: 10, deltaY: -120 }, {}],
  ["x10", { deltaX: 10, deltaY: -120 }, {}],
  ["none", { deltaX: 120, deltaY: -1 }, { wheelDeltaX: -120, wheelDeltaY: 120 }],
  ["none", {}, { wheelDeltaX: 0, wheelDeltaY: 0, wheelDelta: 120 }],
] as const)(
  "keeps a wheel scroll consumed by xterm while output is pending (%s, %j, %j)",
  (mode, delta, legacy) => {
    terminalState.instance!.modes.mouseTrackingMode = mode
    const buffer = terminalState.instance!.buffer.active
    const wheelSurface = document.createElement("div")
    container.querySelector(".terminal-host")!.append(wheelSurface)
    // xterm consumes wheel events after scrolling its viewport.
    wheelSurface.addEventListener("wheel", (event) => event.stopPropagation())
    act(() => {
      terminalState.outputListener?.({
        payload: { terminalId: tab.id, generation: 1, seq: 1, data: btoa("next\r\n") },
      })
      const event = new WheelEvent("wheel", { bubbles: true, ...delta })
      for (const [key, value] of Object.entries(legacy)) {
        Object.defineProperty(event, key, { value })
      }
      wheelSurface.dispatchEvent(event)
      buffer.baseY = 31
      buffer.viewportY = 11
      terminalState.scrollChanged?.()
      terminalState.writeCallbacks.shift()?.()
    })
    expect(buffer.viewportY).toBe(11)
    expect(terminalState.scrollToBottom).not.toHaveBeenCalled()
    expect(container.querySelector(".terminal-scroll-bottom")).not.toBeNull()
  },
)

it.each([
  ["a horizontal wheel event", { deltaX: 120 }, "none", undefined],
  ["a predominantly horizontal wheel event", { deltaX: 120, deltaY: 1 }, "none", undefined],
  ["a Shift-wheel event", { deltaY: -120, shiftKey: true }, "none", undefined],
  ["a wheel event reported to the PTY", { deltaY: -120 }, "any", undefined],
  [
    "a wheel event with an explicitly horizontal legacy axis",
    { deltaX: 1, deltaY: -120 },
    "none",
    { wheelDeltaX: { value: -120 }, wheelDeltaY: { value: 0 } },
  ],
] as const)("does not stop following output for %s", (_label, delta, mouseTrackingMode, legacy) => {
  const terminal = terminalState.instance!
  terminal.modes.mouseTrackingMode = mouseTrackingMode
  const buffer = terminal.buffer.active
  act(() => {
    terminalState.outputListener?.({
      payload: { terminalId: tab.id, generation: 1, seq: 1, data: btoa("next\r\n") },
    })
    const event = new WheelEvent("wheel", { bubbles: true, ...delta })
    if (legacy) Object.defineProperties(event, legacy)
    container.querySelector(".terminal-host")!.dispatchEvent(event)
    buffer.baseY = 31
    buffer.viewportY = 11
    terminalState.scrollChanged?.()
    terminalState.writeCallbacks.shift()?.()
  })
  expect(buffer.viewportY).toBe(31)
  expect(terminalState.scrollToBottom).toHaveBeenCalledOnce()
})

it("replays a new display and de-duplicates live events received while attachment is pending", async () => {
  const attachment = vi.mocked(attachTerminal).mock.results[0].value
  const baseline = await attachment
  act(() =>
    terminalState.outputListener?.({
      payload: {
        terminalId: tab.id,
        generation: 1,
        seq: 1,
        data: btoa("old retained output\r\n"),
      },
    }),
  )
  act(() => root.render(null))
  terminalState.written = []
  let resolve!: (value: typeof baseline) => void
  vi.mocked(attachTerminal).mockReturnValueOnce(
    new Promise((done) => {
      resolve = done
    }),
  )
  await act(async () =>
    root.render(
      <TerminalView
        tab={tab}
        active
        focusRequestSequence={0}
        language="en"
        terminalFontFamily="monospace"
        terminalFontSize={14}
        platform="linux"
        onExit={() => undefined}
        onError={() => undefined}
        onReady={() => undefined}
      />,
    ),
  )
  act(() => {
    terminalState.outputListener?.({
      payload: { terminalId: tab.id, generation: 1, seq: 2, data: btoa("during attach\r\n") },
    })
    terminalState.outputListener?.({
      payload: { terminalId: tab.id, generation: 1, seq: 3, data: btoa("after snapshot\r\n") },
    })
  })
  await act(async () =>
    resolve({
      ...baseline,
      data: btoa("old retained output\r\nduring attach\r\n"),
      firstSeq: 1,
      lastSeq: 2,
      nextSeq: 3,
      baselineReset: true,
    }),
  )
  expect(terminalState.written.join("")).toBe(
    "old retained output\r\nduring attach\r\nafter snapshot\r\n",
  )
})

it("reports buffered terminal text as unavailable until the attachment replay is parsed", async () => {
  const snapshot = await vi.mocked(attachTerminal).mock.results[0].value
  await act(async () => root.render(null))
  vi.mocked(attachTerminal).mockResolvedValueOnce({
    ...snapshot,
    data: btoa("snapshot marker"),
    generation: 1,
    firstSeq: 1,
    lastSeq: 1,
    nextSeq: 2,
  })
  const register = vi.fn<(id: string, reader: TerminalOutputReader | null) => void>()
  await act(async () =>
    root.render(
      <TerminalView
        active={false}
        focusRequestSequence={0}
        language="en"
        platform="windows"
        terminalFontFamily="monospace"
        terminalFontSize={14}
        onError={vi.fn()}
        onExit={vi.fn()}
        onReady={vi.fn()}
        registerOutputReader={register}
        tab={tab}
      />,
    ),
  )
  const read = register.mock.lastCall?.[1]
  expect(terminalState.writeCallbacks).toHaveLength(1)
  expect(read?.("snapshot marker", "en").status).toBe("unavailable")
  act(() => {
    terminalState.searchRows = ["snapshot marker"]
    terminalState.writeCallbacks.shift()?.()
  })
  const hit = read?.("snapshot marker", "en")
  if (hit?.status !== "match") throw new Error("Missing match")
  expect(hit.hit.verify()).toBe(true)
  act(() => {
    terminalState.bufferChanged?.()
  })
  expect(hit.hit.verify()).toBe(false)
  expect(hit.hit.reveal?.()).toBe(false)
  const beforeReplacement = read?.("snapshot marker", "en")
  if (beforeReplacement?.status !== "match") throw new Error("Missing replacement control")
  act(() => {
    terminalState.outputListener?.({
      payload: { terminalId: tab.id, generation: 2, seq: 1, data: "" },
    })
  })
  expect(beforeReplacement.hit.verify()).toBe(false)
  expect(beforeReplacement.hit.reveal?.()).toBe(false)
  expect(terminalState.scrollToLine).not.toHaveBeenCalled()
  expect(writeTerminal).not.toHaveBeenCalled()
  await act(async () => root.render(null))
  expect(register).toHaveBeenLastCalledWith(tab.id, null)
  expect(read?.("snapshot marker", "en").status).toBe("unavailable")
})

async function renderMotionTerminal(platform = "windows", fontSize = 14, active = true) {
  await act(async () =>
    root.render(
      <TerminalView
        tab={tab}
        active={active}
        focusRequestSequence={0}
        language="en"
        terminalFontFamily="monospace"
        terminalFontSize={fontSize}
        platform={platform}
        onExit={() => undefined}
        onError={() => undefined}
        onReady={() => undefined}
      />,
    ),
  )
}

function mockMotion(reduced: boolean) {
  let listener: (() => void) | undefined
  const add = vi.fn((_event: unknown, callback?: () => void) => {
    listener = callback
  })
  const remove = vi.fn()
  const query = { matches: reduced, addEventListener: add, removeEventListener: remove }
  const matchMedia = vi.fn(() => query)
  vi.stubGlobal("matchMedia", matchMedia)
  return { query, matchMedia, add, remove, notify: () => listener?.() }
}

it("honors reduced motion and changes xterm scrolling without replacing its instance", async () => {
  const media = mockMotion(true)
  await renderMotionTerminal()
  const terminal = terminalState.instance!
  expect(terminalState.initialScrollDuration).toBe(0)
  expect(terminal.options.smoothScrollDuration).toBe(0)
  expect(media.matchMedia).toHaveBeenCalledWith("(prefers-reduced-motion: reduce)")
  const attachments = vi.mocked(attachTerminal).mock.calls.length
  media.query.matches = false
  act(() => media.notify())
  expect(terminal.options.smoothScrollDuration).toBe(90)
  media.query.matches = true
  act(() => media.notify())
  expect(terminal.options.smoothScrollDuration).toBe(0)
  expect(terminalState.instance).toBe(terminal)
  expect(vi.mocked(attachTerminal).mock.calls.length).toBe(attachments)
  await act(async () => root.render(null))
  expect(media.remove).toHaveBeenCalledTimes(1)
  expect(media.remove).toHaveBeenCalledWith("change", media.add.mock.calls[0][1])
  media.query.matches = false
  act(() => media.notify())
  expect(terminal.options.smoothScrollDuration).toBe(0)
})

it("retains Windows scrolling when no preference is requested", async () => {
  mockMotion(false)
  await renderMotionTerminal()
  expect(terminalState.instance?.options.smoothScrollDuration).toBe(90)
})

it("keeps Linux scrolling immediate independently of reduced-motion support", async () => {
  const media = mockMotion(false)
  await renderMotionTerminal("linux")
  expect(terminalState.instance?.options.smoothScrollDuration).toBe(0)
  expect(media.matchMedia).not.toHaveBeenCalled()
})

it.each([
  undefined,
  () => {
    throw new Error("unsupported")
  },
])("retains existing scrolling when media queries are unavailable or throw", async (matchMedia) => {
  vi.stubGlobal("matchMedia", matchMedia)
  await renderMotionTerminal()
  expect(terminalState.instance?.options.smoothScrollDuration).toBe(90)
})

it("blocks input synchronously on exit but preserves selection copy and replacement input", async () => {
  const onExit = vi.fn()
  const render = async (current: TerminalTab) =>
    act(async () =>
      root.render(
        <TerminalView
          tab={current}
          active
          focusRequestSequence={0}
          language="en"
          terminalFontFamily="monospace"
          terminalFontSize={14}
          platform="linux"
          onExit={onExit}
          onError={() => undefined}
          onReady={() => undefined}
        />,
      ),
    )
  await render({ ...tab, status: "exited" })
  act(() => {
    terminalState.dataHandler!("already-exited")
    terminalState.binaryHandler!("x")
  })
  expect(writeTerminal).not.toHaveBeenCalled()
  expect(writeTerminalBinary).not.toHaveBeenCalled()
  await render(tab)
  const oldInput = terminalState.dataHandler!
  const oldBinary = terminalState.binaryHandler!
  act(() => {
    terminalState.exitListener!({
      payload: {
        terminalId: tab.id,
        exitCode: 0,
        success: true,
        error: null,
      },
    })
    // No parent status render yet: the event itself must fence old input.
    oldInput("late")
    oldBinary("x")
  })
  expect(writeTerminal).not.toHaveBeenCalled()
  expect(writeTerminalBinary).not.toHaveBeenCalled()
  await render({ ...tab, status: "exited" })
  showSelection("saved transcript")
  await act(async () => menuButton("Copy").click())
  expect(writeText).toHaveBeenCalledExactlyOnceWith("saved transcript")
  expect(terminalState.selection).toBe("saved transcript")
  expect(terminalState.clear).not.toHaveBeenCalled()
  await render({ ...tab, id: "replacement-live", status: "running" })
  act(() => {
    oldInput("obsolete")
    oldBinary("x")
    terminalState.dataHandler!("new")
    terminalState.binaryHandler!("y")
  })
  expect(writeTerminal).toHaveBeenCalledExactlyOnceWith("replacement-live", "new")
  expect(writeTerminalBinary).toHaveBeenCalledExactlyOnceWith("replacement-live", btoa("y"))
})

it("blocks a received exit while attachment replay is pending without losing replay", async () => {
  const snapshot = await vi.mocked(attachTerminal).mock.results[0].value
  let resolve!: (value: Awaited<ReturnType<typeof attachTerminal>>) => void
  vi.mocked(attachTerminal).mockReturnValueOnce(
    new Promise((done) => {
      resolve = done
    }),
  )
  const pendingTab = { ...tab, id: "attachment-pending" }
  const onExit = vi.fn()
  const onReady = vi.fn()
  await act(async () =>
    root.render(
      <TerminalView
        tab={pendingTab}
        active
        focusRequestSequence={0}
        language="en"
        terminalFontFamily="monospace"
        terminalFontSize={14}
        platform="linux"
        onExit={onExit}
        onError={() => undefined}
        onReady={onReady}
      />,
    ),
  )
  const event = { payload: { terminalId: pendingTab.id, exitCode: 0, success: true, error: null } }
  act(() => {
    terminalState.exitListener!(event)
    terminalState.dataHandler!("late")
    terminalState.binaryHandler!("x")
  })
  expect(writeTerminal).not.toHaveBeenCalled()
  expect(writeTerminalBinary).not.toHaveBeenCalled()
  expect(onExit).not.toHaveBeenCalled()
  await act(async () => resolve({ ...snapshot, data: btoa("final replay") }))
  expect(terminalState.written).toContain("final replay")
  expect(onExit).toHaveBeenCalledExactlyOnceWith(event.payload)
  expect(onReady).not.toHaveBeenCalled()
  act(() => {
    terminalState.exitListener!(event)
    terminalState.dataHandler!("still late")
    terminalState.binaryHandler!("x")
  })
  expect(onExit).toHaveBeenCalledTimes(1)
  expect(writeTerminal).not.toHaveBeenCalled()
  expect(writeTerminalBinary).not.toHaveBeenCalled()
})

it.each(["attach", "output listener", "exit listener"])(
  "does not send blind input after %s fails and recovers on a different live terminal",
  async (stage) => {
    const failure = new Error("Synthetic connection failure")
    if (stage === "attach") vi.mocked(attachTerminal).mockRejectedValueOnce(failure)
    else {
      if (stage === "exit listener")
        vi.mocked(listen).mockImplementationOnce(vi.mocked(listen).getMockImplementation()!)
      vi.mocked(listen).mockRejectedValueOnce(failure)
    }
    const onError = vi.fn()
    const onReady = vi.fn()
    const renderTab = async (id: string) =>
      act(async () =>
        root.render(
          <TerminalView
            tab={{ ...tab, id }}
            active
            focusRequestSequence={0}
            language="en"
            terminalFontFamily="monospace"
            terminalFontSize={14}
            platform="linux"
            onExit={() => undefined}
            onError={onError}
            onReady={onReady}
          />,
        ),
      )
    await renderTab("failed-attachment")
    expect(onError).toHaveBeenCalledWith("Error: Synthetic connection failure")
    expect(onReady).not.toHaveBeenCalled()
    const oldData = terminalState.dataHandler!
    const oldBinary = terminalState.binaryHandler!
    act(() => {
      oldData("unsafe prompt\r")
      oldBinary("x")
    })
    expect(writeTerminal).not.toHaveBeenCalled()
    expect(writeTerminalBinary).not.toHaveBeenCalled()
    expect(attachTerminal).toHaveBeenCalledTimes(stage === "attach" ? 2 : 1)
    showSelection("Synthetic retained text")
    await act(async () => menuButton("Copy").click())
    expect(writeText).toHaveBeenCalledWith("Synthetic retained text")
    await renderTab("fresh-attachment")
    act(() => {
      oldData("late old\r")
      oldBinary("z")
      terminalState.dataHandler!("new\r")
      terminalState.binaryHandler!("y")
    })
    expect(writeTerminal).toHaveBeenCalledExactlyOnceWith("fresh-attachment", "new\r")
    expect(writeTerminalBinary).toHaveBeenCalledExactlyOnceWith("fresh-attachment", btoa("y"))
    expect(onReady).toHaveBeenCalledExactlyOnceWith("fresh-attachment")
  },
)

it.each(["exit listener", "attachment"])(
  "cleans failed initialization after %s rejects",
  async (stage) => {
    let reject!: (error: Error) => void
    const pending = new Promise<never>((_resolve, fail) => {
      reject = fail
    })
    const stopOutput = vi.fn(),
      stopExit = vi.fn()
    let output!: (event: { payload: PtyOutputEvent }) => void
    let exit!: (event: { payload: PtyExitEvent }) => void
    vi.mocked(listen)
      .mockImplementationOnce(async (_name, callback) => {
        output = callback as typeof output
        return stopOutput
      })
      .mockImplementationOnce(async (_name, callback) => {
        exit = callback as unknown as typeof exit
        if (stage === "exit listener") return pending
        return stopExit
      })
    if (stage === "attachment") vi.mocked(attachTerminal).mockReturnValueOnce(pending)
    const onError = vi.fn(),
      onExit = vi.fn(),
      onReady = vi.fn()
    const render = async (id: string) =>
      act(async () =>
        root.render(
          <TerminalView
            tab={{ ...tab, id }}
            active
            focusRequestSequence={0}
            language="en"
            terminalFontFamily="monospace"
            terminalFontSize={14}
            platform="linux"
            onError={onError}
            onExit={onExit}
            onReady={onReady}
          />,
        ),
      )
    await render("cleanup-failed")
    const event = {
      terminalId: "cleanup-failed",
      generation: 1,
      seq: 1,
      data: btoa("synthetic queued"),
    } as PtyOutputEvent
    const exitEvent = {
      terminalId: "cleanup-failed",
      exitCode: 0,
      success: true,
      error: null,
    }
    act(() => {
      output({ payload: event })
      if (stage === "attachment") exit({ payload: exitEvent })
    })
    await act(async () => reject(new Error("Synthetic initialization failure")))
    expect(onError).toHaveBeenCalledOnce()
    expect(stopOutput).toHaveBeenCalledOnce()
    expect(stopExit).toHaveBeenCalledTimes(stage === "attachment" ? 1 : 0)
    const writes = terminalState.written.length
    act(() => {
      output({ payload: { ...event, seq: 2 } })
      exit({ payload: exitEvent })
    })
    expect(terminalState.written).toHaveLength(writes)
    expect(onExit).not.toHaveBeenCalled()
    expect(onReady).not.toHaveBeenCalled()
    await render("cleanup-healthy")
    expect(onReady).toHaveBeenCalledExactlyOnceWith("cleanup-healthy")
    act(() => terminalState.dataHandler!("synthetic healthy\r"))
    expect(writeTerminal).toHaveBeenCalledExactlyOnceWith("cleanup-healthy", "synthetic healthy\r")
    await act(async () => root.render(null))
    expect(stopOutput).toHaveBeenCalledOnce()
    expect(stopExit).toHaveBeenCalledTimes(stage === "attachment" ? 1 : 0)
  },
)

it("searches only in the terminal buffer and returns focus without sending the query", async () => {
  terminalState.searchNext.mockReturnValueOnce(true)
  terminalState.searchPrevious.mockReturnValueOnce(false)
  const key = new KeyboardEvent("keydown", {
    key: "F",
    code: "KeyF",
    ctrlKey: true,
    shiftKey: true,
    bubbles: true,
    cancelable: true,
  })
  act(() => expect(terminalState.keyHandler?.(key)).toBe(false))
  const panel = container.querySelector<HTMLElement>(".terminal-buffer-find")!
  const input = panel.querySelector("input")!
  expect(panel.hidden).toBe(false)
  expect(document.activeElement).toBe(input)
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      input,
      "[exact]",
    )
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
  const press = (key: string, shiftKey = false, isComposing = false) => {
    act(() =>
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key,
          shiftKey,
          isComposing,
          bubbles: true,
          cancelable: true,
        }),
      ),
    )
  }
  press("Enter", false, true)
  expect(terminalState.searchNext).not.toHaveBeenCalled()
  press("Enter")
  expect(terminalState.searchNext).toHaveBeenCalledWith("[exact]", {
    caseSensitive: true,
    regex: false,
  })
  expect(panel.querySelector('[role="status"]')?.textContent).toBe("Match selected.")
  press("Enter", true)
  expect(terminalState.searchPrevious).toHaveBeenCalledWith("[exact]", {
    caseSensitive: true,
    regex: false,
  })
  expect(panel.querySelector('[role="status"]')?.textContent).toBe(
    "Not found in the current buffer.",
  )
  act(() => terminalState.bufferChanged?.())
  expect(terminalState.searchDispose).toHaveBeenCalledOnce()
  expect(panel.querySelector('[role="status"]')?.textContent).toBe("")
  press("Escape")
  expect(panel.hidden).toBe(true)
  expect(document.activeElement).toBe(container.querySelector(".mock-terminal-input"))
  expect(input.value).toBe("")
  expect(writeTerminal).not.toHaveBeenCalled()
  expect(writeTerminalBinary).not.toHaveBeenCalled()
  expect(writeText).not.toHaveBeenCalled()
})

it("removes search and its xterm selection before terminal focus can accept input", async () => {
  terminalState.searchNext.mockImplementationOnce(() => {
    terminalState.selection = "fixture match"
    return true
  })
  const trigger = container.querySelector<HTMLButtonElement>(".terminal-buffer-find-trigger")!
  const panel = container.querySelector<HTMLElement>(".terminal-buffer-find")!
  const input = panel.querySelector("input")!
  act(() => trigger.click())
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      input,
      "fixture match",
    )
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
  act(() => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })))
  expect(terminalState.selection).toBe("fixture match")
  const terminal = container.querySelector<HTMLTextAreaElement>(".mock-terminal-input")!
  act(() => terminal.focus())
  expect(document.activeElement).toBe(terminal)
  expect(panel.hidden).toBe(true)
  expect(terminalState.selection).toBe("")
  expect(writeTerminal).not.toHaveBeenCalled()

  terminalState.selection = "user selection before search"
  act(() => trigger.click())
  act(() => terminal.focus())
  expect(panel.hidden).toBe(true)
  expect(terminalState.selection).toBe("user selection before search")
})

it("invalidates cached text after redraw and bounds a pathological wrapped line", async () => {
  terminalState.searchNext.mockReturnValue(true)
  const trigger = container.querySelector<HTMLButtonElement>(".terminal-buffer-find-trigger")!
  const panel = container.querySelector<HTMLElement>(".terminal-buffer-find")!
  const input = panel.querySelector("input")!
  act(() => trigger.click())
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      input,
      "literal",
    )
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
  const enter = () =>
    act(() => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })))
  enter()
  expect(terminalState.searchNext).toHaveBeenCalledOnce()
  act(() => terminalState.parsedFind?.())
  expect(panel.querySelector('[role="status"]')?.textContent).toBe("")
  enter()
  expect(terminalState.searchDispose).toHaveBeenCalledOnce()
  terminalState.mockLineCount = 600
  terminalState.mockWrapGroup = 999
  enter()
  expect(terminalState.searchNext).toHaveBeenCalledTimes(2)
  expect(panel.querySelector('[role="status"]')?.textContent).toBe(
    "The current buffer is too large to search.",
  )
  terminalState.mockLineCount = 5000
  terminalState.mockWrapGroup = 100
  enter()
  expect(terminalState.searchNext).toHaveBeenCalledTimes(2)
  expect(panel.querySelector('[role="status"]')?.textContent).toBe(
    "The current buffer is too large to search.",
  )
  terminalState.mockLineCount = 12000
  terminalState.mockWrapGroup = 0
  enter()
  expect(terminalState.searchNext).toHaveBeenCalledTimes(3)
  expect(panel.querySelector('[role="status"]')?.textContent).toBe("Match selected.")
  expect(writeTerminal).not.toHaveBeenCalled()
})

function buttonNamed(label: string) {
  return container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
}

it("marks the visible scrollback and jumps without focusing or writing to the terminal", () => {
  const b = terminalState.instance!.buffer.active
  Object.assign(b, { viewportY: 20, baseY: 72, cursorY: 8, length: 96 })
  const pin = buttonNamed("Mark the top visible line")
  pin.focus()
  act(() => pin.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })))
  act(() => pin.click())
  expect(terminalState.registerMarker).toHaveBeenCalledWith(-60)
  expect(document.activeElement).toBe(pin)
  Object.assign(b, { viewportY: 80, baseY: 80, length: 104 })
  terminalState.marker!.line = 19
  const jump = buttonNamed("Jump to mark")
  jump.focus()
  act(() => jump.click())
  expect(terminalState.scrollToLine).toHaveBeenCalledWith(19)
  expect(b.viewportY).toBe(19)
  expect(document.activeElement).toBe(jump)
  expect(terminalState.focus).not.toHaveBeenCalled()
  expect(writeTerminal).not.toHaveBeenCalled()
  expect(writeTerminalBinary).not.toHaveBeenCalled()
})

it("replaces a mark and refuses a jump after its line leaves the buffer", () => {
  act(() => buttonNamed("Mark the top visible line").click())
  const original = terminalState.marker!
  act(() => buttonNamed("Mark the top visible line").click())
  expect(original.isDisposed).toBe(true)
  act(() => terminalState.marker!.dispose())
  const jump = buttonNamed("Jump to mark")
  expect(jump.getAttribute("aria-disabled")).toBe("true")
  expect(jump.title).toBe("The mark is no longer available")
  act(() => jump.click())
  expect(terminalState.scrollToLine).not.toHaveBeenCalled()
})

it("invalidates the old mark on full-screen buffer changes and rejects marking there", () => {
  act(() => buttonNamed("Mark the top visible line").click())
  const b = terminalState.instance!.buffer.active
  const marker = terminalState.marker!
  const jump = buttonNamed("Jump to mark")
  jump.focus()
  act(() => {
    b.type = "alternate"
    terminalState.bufferChanged?.(b)
  })
  expect(marker.isDisposed).toBe(true)
  const pin = buttonNamed("Mark the top visible line")
  expect(pin.getAttribute("aria-disabled")).toBe("true")
  act(() => pin.click())
  expect(terminalState.registerMarker).toHaveBeenCalledTimes(1)
  expect(jump.getAttribute("aria-disabled")).toBe("true")
  expect(document.activeElement).toBe(jump)
  act(() => {
    b.type = "normal"
    terminalState.bufferChanged?.(b)
  })
  expect(pin.getAttribute("aria-disabled")).toBe("false")
  expect(jump.getAttribute("aria-disabled")).toBe("true")
  expect(document.activeElement).toBe(jump)
})

it("cannot use an old mark after the output generation changes", () => {
  act(() => buttonNamed("Mark the top visible line").click())
  const marker = terminalState.marker!
  act(() =>
    terminalState.outputListener?.({
      payload: { terminalId: tab.id, generation: 2, seq: 1, data: btoa("new output\r\n") },
    }),
  )
  expect(marker.isDisposed).toBe(true)
  act(() => buttonNamed("Jump to mark").click())
  expect(terminalState.scrollToLine).not.toHaveBeenCalled()
})

it("waits for the initial replay and never gives toolbar focus to the delayed attachment", async () => {
  const attachment = await vi.mocked(attachTerminal).mock.results[0].value
  await act(async () => root.render(null))
  const frames = new Map<number, FrameRequestCallback>()
  let sequence = 0
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++sequence, callback)
    return sequence
  })
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id))
  let resolve!: (value: typeof attachment) => void
  vi.mocked(attachTerminal).mockReturnValueOnce(
    new Promise((done) => {
      resolve = done
    }),
  )
  await renderMotionTerminal("linux")
  const pin = buttonNamed("Mark the top visible line")
  pin.focus()
  act(() => pin.click())
  expect(pin.getAttribute("aria-disabled")).toBe("true")
  expect(terminalState.registerMarker).not.toHaveBeenCalled()
  await act(async () =>
    resolve({
      ...attachment,
      data: btoa("saved output\r\n"),
      firstSeq: 1,
      lastSeq: 1,
      nextSeq: 2,
    }),
  )
  act(() => {
    for (const [id, frame] of [...frames]) {
      frames.delete(id)
      frame(performance.now())
    }
    pin.click()
  })
  expect(document.activeElement).toBe(pin)
  expect(terminalState.focus).not.toHaveBeenCalled()
  expect(pin.getAttribute("aria-disabled")).toBe("true")
  expect(terminalState.registerMarker).not.toHaveBeenCalled()
  act(() => terminalState.writeCallbacks.shift()?.())
  expect(pin.getAttribute("aria-disabled")).toBe("false")
  act(() => pin.click())
  expect(terminalState.registerMarker).toHaveBeenCalledOnce()
  expect(writeTerminal).not.toHaveBeenCalled()
})

it("commits an output mark jump immediately under Windows smooth-scroll settings", async () => {
  mockMotion(false)
  await renderMotionTerminal()
  const instance = terminalState.instance!
  Object.assign(instance.buffer.active, { viewportY: 3, baseY: 24, cursorY: 12, length: 48 })
  act(() => buttonNamed("Mark the top visible line").click())
  instance.buffer.active.viewportY = 24
  expect(instance.options.smoothScrollDuration).toBe(90)
  act(() => buttonNamed("Jump to mark").click())
  expect(terminalState.markJumpAppliedImmediately).toBe(true)
  expect(instance.options.smoothScrollDuration).toBe(90)
  expect(instance.buffer.active.viewportY).toBe(3)
  await act(async () =>
    terminalState.outputListener?.({
      payload: { terminalId: tab.id, generation: 1, seq: 1, data: btoa("next row\r\n") },
    }),
  )
  expect(instance.buffer.active.viewportY).toBe(3)
})

it("keeps the normal-buffer mark during find and clears both on a fullscreen transition", async () => {
  const b = terminalState.instance!.buffer.active
  Object.assign(b, { viewportY: 3, baseY: 24, cursorY: 12, length: 48 })
  const pin = buttonNamed("Mark the top visible line")
  const jump = buttonNamed("Jump to mark")
  act(() => pin.click())
  const marker = terminalState.marker!
  act(() => container.querySelector<HTMLButtonElement>(".terminal-buffer-find-trigger")!.click())
  const panel = container.querySelector<HTMLElement>(".terminal-buffer-find")!
  const input = panel.querySelector("input")!
  expect(document.activeElement).toBe(input)
  expect(marker.isDisposed).toBe(false)
  expect(jump.getAttribute("aria-disabled")).toBe("false")
  terminalState.searchNext.mockReturnValueOnce(true)
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "needle")
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
  act(() => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })))
  expect(panel.querySelector('[role="status"]')?.textContent).toBe("Match selected.")
  act(() => {
    b.type = "alternate"
    terminalState.bufferChanged?.(b)
  })
  expect(marker.isDisposed).toBe(true)
  expect(jump.getAttribute("aria-disabled")).toBe("true")
  expect(panel.querySelector('[role="status"]')?.textContent).toBe("")
  expect(document.activeElement).toBe(input)
  expect(writeTerminal).not.toHaveBeenCalled()
})

it("prioritizes Linux replies after Enter without speeding up typing or logs", async () => {
  vi.useFakeTimers()
  try {
    const output = (seq: number, text: string) => {
      terminalState.outputListener?.({
        payload: { terminalId: tab.id, generation: 1, seq, data: btoa(text) },
      })
    }
    act(() => {
      output(1, "log")
      terminalState.dataHandler!("q")
      output(2, " pending")
      vi.advanceTimersByTime(10)
    })
    expect(terminalState.written.join("")).toBe("log")
    act(() => {
      terminalState.dataHandler!("\r")
      output(3, "q")
      output(4, "reply")
      vi.advanceTimersByTime(20)
    })
    expect(terminalState.written.join("")).toBe("log pendingqreply")
    await renderMotionTerminal("linux", 14, false)
    act(() => {
      output(5, "bg")
      output(6, " pending")
      vi.advanceTimersByTime(20)
    })
    expect(terminalState.written.join("")).toBe("log pendingqreply")
    await renderMotionTerminal("linux")
    act(() => {
      terminalState.dataHandler!("\r")
      output(7, "r")
      vi.advanceTimersByTime(20)
    })
    expect(terminalState.written.join("")).toBe("log pendingqreplybg pendingr")
    act(() => {
      vi.advanceTimersByTime(1000)
    })
    terminalKey("PageUp", { key: "PageUp", shiftKey: true })
    act(() => {
      terminalState.dataHandler!("\x1b[1;1R")
      output(8, "log")
      output(9, " more")
      output(10, " text")
      vi.advanceTimersByTime(20)
    })
    expect(terminalState.written.at(-1)).toBe("log")
    act(() => {
      vi.advanceTimersByTime(40)
    })
    expect(terminalState.written.at(-1)).toBe(" more text")
  } finally {
    vi.useRealTimers()
  }
})

it.each(["expired", "bulk", "used"])("resumes Linux batching: %s", (reason) => {
  vi.useFakeTimers()
  try {
    let seq = 0
    const output = (text: string) => {
      terminalState.outputListener?.({
        payload: { terminalId: tab.id, generation: 1, seq: ++seq, data: btoa(text) },
      })
    }
    act(() => {
      terminalState.dataHandler!("\r")
      if (reason === "expired") vi.advanceTimersByTime(150)
      if (reason === "bulk") output("x".repeat(4096))
      if (reason === "used") {
        output("echo")
        output("reply")
      }
      output("line")
      output(" tail")
      vi.advanceTimersByTime(20)
    })
    expect(terminalState.written.join("")).not.toContain(" tail")
    if (reason === "used") expect(terminalState.written.join("")).toBe("echoreply")
    act(() => {
      vi.advanceTimersByTime(40)
    })
    expect(terminalState.written.join("")).toMatch(/line tail$/)
  } finally {
    vi.useRealTimers()
  }
})

it("counts only new normal-buffer line feeds while reading and resets at the bottom", () => {
  vi.useFakeTimers()
  try {
    const buffer = terminalState.instance!.buffer.active
    const button = () => container.querySelector<HTMLButtonElement>(".terminal-scroll-bottom")
    act(() => {
      terminalState.lineFeed?.()
      buffer.baseY = 55
      buffer.viewportY = 12
      terminalState.scrollChanged?.()
      terminalState.lineFeed?.()
      terminalState.lineFeed?.()
      buffer.type = "alternate"
      terminalState.lineFeed?.()
      buffer.type = "normal"
      vi.advanceTimersByTime(149)
    })
    expect(button()?.textContent).toBe("")
    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(button()?.textContent).toBe("+2")
    act(() => {
      for (let i = 0; i < 2000; i++) terminalState.lineFeed?.()
      vi.advanceTimersByTime(200)
    })
    expect(button()?.textContent).toBe("999+")
    act(() => button()!.click())
    expect(button()).toBeNull()
    act(() => {
      buffer.viewportY = 12
      terminalState.scrollChanged?.()
    })
    expect(button()?.textContent).toBe("")
  } finally {
    vi.useRealTimers()
  }
})

it("freezes an explicit scroll log before the picker and ignores overlapping saves", async () => {
  let finish!: (name: string | null) => void
  vi.mocked(saveTerminalScrollTrace).mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve
    }),
  )
  const host = container.querySelector(".terminal-host")!
  const button = container.querySelector<HTMLButtonElement>(".terminal-trace-save")!
  act(() => {
    host.dispatchEvent(new WheelEvent("wheel", { deltaY: -5 }))
  })
  expect(saveTerminalScrollTrace).not.toHaveBeenCalled()
  act(() => {
    button.click()
    button.click()
  })
  expect(saveTerminalScrollTrace).toHaveBeenCalledTimes(1)
  const [snapshot, lang] = vi.mocked(saveTerminalScrollTrace).mock.calls[0]
  act(() => {
    host.dispatchEvent(new WheelEvent("wheel", { deltaY: -5 }))
  })
  expect(lang).toBe("en")
  expect(snapshot.reduce((total, row) => total + row.wheelUp, 0)).toBe(1)
  expect(JSON.stringify(snapshot)).not.toContain(tab.id)
  expect(button.getAttribute("aria-busy")).toBe("true")
  await act(async () => finish("omp-terminal-scroll.json"))
  expect(container.querySelector(".terminal-trace-status")?.textContent).toContain(
    "omp-terminal-scroll.json",
  )
  expect(button.getAttribute("aria-busy")).toBe("false")
})
it("handles cancelling or failing a scroll log export without revealing error details", async () => {
  const status = () => container.querySelector(".terminal-trace-status")?.textContent
  const button = container.querySelector<HTMLButtonElement>(".terminal-trace-save")!
  await act(async () => button.click())
  expect(status()).toBe("")
  vi.mocked(saveTerminalScrollTrace).mockRejectedValueOnce(new Error("/sensitive/path"))
  await act(async () => button.click())
  expect(status()).toBe("Could not save scroll log")
})

it("does not restore a reading anchor over a pending smooth jump to the bottom", async () => {
  mockMotion(false)
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800)
  const frames = new Map<number, FrameRequestCallback>()
  let next = 0
  vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => {
    frames.set(++next, frame)
    return next
  })
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id))
  const flush = () => {
    for (const [id, frame] of [...frames]) {
      frames.delete(id)
      frame(performance.now())
    }
  }
  await renderMotionTerminal()
  act(flush)
  const terminal = terminalState.instance!
  Object.assign(terminal.buffer.active, { viewportY: 3, baseY: 40, cursorY: 12, length: 64 })
  act(() => terminalState.scrollChanged?.())
  terminalState.delaySmoothBottom = true
  try {
    act(() => container.querySelector<HTMLButtonElement>(".terminal-scroll-bottom")!.click())
    expect(terminal.buffer.active.viewportY).toBe(3)
    await renderMotionTerminal("windows", 16)
    act(flush)
    act(flush)
    expect(terminal.cols).toBe(70)
    expect(terminalState.registerMarker).not.toHaveBeenCalled()
    expect(terminalState.scrollToBottom).toHaveBeenCalledTimes(2)
  } finally {
    terminalState.delaySmoothBottom = false
  }
})

it.each([
  ["following output", false, 30],
  ["reading after a wheel scroll", true, 8],
] as const)(
  "preserves intent across a fit between writes while %s",
  async (_label, reading, finalY) => {
    mockMotion(false)
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800)
    const frames = new Map<number, FrameRequestCallback>()
    let next = 0
    vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => {
      frames.set(++next, frame)
      return next
    })
    vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id))
    const flush = () => {
      for (const [id, frame] of [...frames]) {
        frames.delete(id)
        frame(performance.now())
      }
    }
    await renderMotionTerminal()
    act(flush)
    const terminal = terminalState.instance!
    const buffer = terminal.buffer.active
    Object.assign(buffer, { viewportY: 30, baseY: 30, cursorY: 12, length: 64 })
    act(() => terminalState.scrollChanged?.())
    act(() => {
      terminalState.outputListener?.({
        payload: { terminalId: tab.id, generation: 1, seq: 1, data: btoa("first") },
      })
      // Hit the batch limit to queue a second terminal.write without waiting on timers.
      terminalState.outputListener?.({
        payload: { terminalId: tab.id, generation: 1, seq: 2, data: btoa("x".repeat(256 * 1024)) },
      })
    })
    expect(terminalState.writeCallbacks).toHaveLength(2)
    act(() => {
      if (reading) {
        container
          .querySelector(".terminal-host")!
          .dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -120 }))
      }
      buffer.viewportY = 8
      terminalState.scrollChanged?.()
      terminalState.writeCallbacks.shift()?.()
    })
    await renderMotionTerminal("windows", 16)
    act(flush)
    expect(terminal.cols).toBe(70)
    act(() => terminalState.writeCallbacks.shift()?.())
    act(flush)
    expect(buffer.viewportY).toBe(finalY)
    expect(terminalState.registerMarker).toHaveBeenCalledTimes(reading ? 1 : 0)
  },
)

it("counts live line feeds while a queued write follows the attachment replay", async () => {
  const baseline = await vi.mocked(attachTerminal).mock.results[0].value
  let finish!: (value: typeof baseline) => void
  vi.mocked(attachTerminal).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
  await renderMotionTerminal()
  const buffer = terminalState.instance!.buffer.active
  Object.assign(buffer, { viewportY: 3, baseY: 40, cursorY: 12, length: 64 })
  act(() => {
    terminalState.scrollChanged?.()
    terminalState.outputListener?.({
      payload: { terminalId: tab.id, generation: 1, seq: 2, data: btoa("live\r\n") },
    })
  })
  await act(async () =>
    finish({
      ...baseline,
      data: btoa("replay\r\n"),
      firstSeq: 1,
      lastSeq: 1,
      nextSeq: 2,
    }),
  )
  expect(terminalState.writeCallbacks).toHaveLength(2)
  vi.useFakeTimers()
  try {
    act(() => {
      terminalState.lineFeed?.() // replay
      terminalState.writeCallbacks.shift()?.()
      terminalState.lineFeed?.() // deferred live output, before queue drains
      vi.advanceTimersByTime(150)
    })
    expect(container.querySelector(".terminal-scroll-bottom")?.textContent).toBe("+1")
  } finally {
    vi.useRealTimers()
  }
})

it.each([
  "return",
  "output before render",
  "fullscreen input",
  "gap",
  "hard reset",
  "sibling Reply",
] as const)("keeps native fit recovery scoped to the same stream: %s", async (action) => {
  const frames = new Map<number, FrameRequestCallback>()
  let next = 0
  vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => {
    frames.set(++next, frame)
    return next
  })
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id))
  const flush = () => {
    for (const [id, frame] of [...frames]) {
      frames.delete(id)
      frame(performance.now())
    }
  }
  const host = container.querySelector<HTMLElement>(".terminal-host")!
  vi.spyOn(host, "clientWidth", "get").mockReturnValue(1480)
  vi.spyOn(host, "clientHeight", "get").mockReturnValue(740)
  vi.spyOn(host, "getClientRects").mockReturnValue({ length: 1 } as DOMRectList)
  const terminal = terminalState.instance!
  const buffer = terminal.buffer.active
  Object.assign(buffer, { viewportY: 18, baseY: 96, cursorY: 12, length: 120 })
  act(() => terminalState.scrollChanged?.())
  const jump = () => container.querySelector(".terminal-scroll-bottom")
  expect(jump()).not.toBeNull()
  if (action === "sibling Reply") {
    terminal.rows = 41
    showSelection("Synthetic retained selection")
  }
  terminalState.fitAction = () => {
    terminal.cols = 139
    terminal.rows = 41
    Object.assign(buffer, { viewportY: 55, baseY: 55, cursorY: 20 })
    terminalState.marker!.line = 14
  }
  await renderMotionTerminal("linux", 16)
  act(flush)
  const marker = terminalState.marker!
  expect(marker.isDisposed).toBe(false)
  expect(terminalState.scrollToLine).not.toHaveBeenCalled()
  if (action === "sibling Reply") {
    const button = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ).find((entry) => entry.textContent !== "Copy")!
    expect(button).toBeDefined()
    expect(host.contains(button)).toBe(false)
    await act(async () => button.click())
    expect(terminalState.paste).toHaveBeenCalledTimes(1)
    expect(marker.isDisposed).toBe(true)
    await act(async () => terminalState.rendered?.())
    expect(buffer.viewportY).toBe(55)
    expect(terminalState.scrollToLine).not.toHaveBeenCalled()
    return
  }
  act(() => {
    Object.assign(buffer, { type: "alternate", viewportY: 0, baseY: 0 })
    terminalState.bufferChanged?.(buffer)
    terminalState.scrollChanged?.()
    // xterm can answer the terminal itself. This is not a user's key press.
    terminalState.dataHandler?.("\x1b[1;1R")
  })
  expect(jump()).toBeNull()
  expect(marker.isDisposed).toBe(false)

  if (action === "fullscreen input")
    act(() => host.dispatchEvent(new KeyboardEvent("keydown", { key: "x", bubbles: true })))
  if (action === "gap")
    act(() =>
      terminalState.outputListener?.({
        payload: { terminalId: tab.id, generation: 1, seq: 3, data: btoa("fresh terminal data") },
      }),
    )
  if (action === "hard reset") act(() => terminalState.hardReset?.())
  const restore = action === "return" || action === "output before render"
  expect(marker.isDisposed).toBe(!restore)

  if (action === "output before render") vi.useFakeTimers()
  try {
    await act(async () => {
      Object.assign(buffer, { type: "normal", viewportY: 55, baseY: 55 })
      terminalState.bufferChanged?.(buffer)
      terminalState.scrollChanged?.()
      if (action === "output before render") {
        buffer.baseY++
        terminalState.lineFeed?.()
        vi.advanceTimersByTime(150)
      }
      terminalState.rendered?.()
    })
    if (action === "output before render") {
      expect(jump()?.textContent).toBe("+1")
      expect(buffer.viewportY).toBe(14)
      expect(terminalState.scrollToLine).toHaveBeenCalledExactlyOnceWith(14)
      expect(marker.isDisposed).toBe(true)
      return
    }
  } finally {
    if (action === "output before render") vi.useRealTimers()
  }
  expect(buffer.viewportY).toBe(restore ? 14 : 55)
  expect(marker.isDisposed).toBe(true)
  if (!restore) {
    expect(terminalState.scrollToLine).not.toHaveBeenCalled()
    return
  }
  expect(terminalState.scrollToLine).toHaveBeenCalledExactlyOnceWith(14)
  expect(jump()?.textContent).toBe("")
  vi.useFakeTimers()
  try {
    act(() => {
      buffer.baseY++
      terminalState.lineFeed?.()
      vi.advanceTimersByTime(150)
    })
    expect(jump()?.textContent).toBe("+1")
    expect(buffer.viewportY).toBe(14)
  } finally {
    vi.useRealTimers()
  }
})
