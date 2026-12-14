/** @vitest-environment jsdom */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { Terminal } from "@xterm/xterm"
import { TerminalView } from "./TerminalView"
import { openContentLink, writeTerminal } from "./api"
import { forgetTerminalContinuity } from "./terminalContinuity"
import type { PtyOutputEvent, TerminalTab } from "./types"

const terminalEvents = vi.hoisted(() => ({
  output: null as ((event: { payload: PtyOutputEvent }) => void) | null,
}))
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, callback: (event: { payload: PtyOutputEvent }) => void) => {
    if (name.startsWith("pty-output:")) terminalEvents.output = callback
    return () => undefined
  }),
}))
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: vi.fn() }))
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    activate() {}
    fit() {}
    dispose() {}
  },
}))
vi.mock("./api", () => ({
  openContentLink: vi.fn().mockResolvedValue(undefined),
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
  id: "link-selection-test",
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
let terminal: Terminal

beforeEach(async () => {
  vi.clearAllMocks()
  terminalEvents.output = null
  forgetTerminalContinuity(tab.id)
  // jsdom supplies events but not layout; keep xterm's real linkifier and selection service.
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
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 0, 800, 560),
  )
  const open = vi.spyOn(Terminal.prototype, "open")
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
  terminal = open.mock.contexts[0] as Terminal
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function mouse(type: string, x: number, buttons = 0) {
  const screen = container.querySelector(".xterm-screen")!
  act(() =>
    screen.dispatchEvent(
      new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: 10,
        button: 0,
        buttons,
        detail: 1,
      }),
    ),
  )
}

it.each([
  {
    kind: "OSC-8 folder",
    uri: "file:///tmp/folder",
    output: "\x1b]8;;file:///tmp/folder\x1b\\Folder link\x1b]8;;\x1b\\",
  },
  { kind: "plain web URL", uri: "https://example.test/path", output: "https://example.test/path" },
])("ends the selection gesture when opening a $kind", async ({ uri, output }) => {
  await act(
    async () =>
      new Promise<void>((resolve) => terminal.write(output + " trailing text\r\n", resolve)),
  )
  mouse("mousemove", 25)
  await vi.waitFor(() =>
    expect(container.querySelector(".terminal-link-preview")?.textContent).toBe(uri),
  )
  mouse("mousedown", 25, 1)
  mouse("mouseup", 25)
  expect(openContentLink).toHaveBeenCalledExactlyOnceWith(uri, tab.sessionPath)
  mouse("mousemove", 355)
  expect(terminal.getSelection()).toBe("")

  // A deliberate drag can still select link text without following the link.
  mouse("mousemove", 25)
  await vi.waitFor(() =>
    expect(container.querySelector(".terminal-link-preview")?.textContent).toBe(uri),
  )
  mouse("mousedown", 25, 1)
  mouse("mousemove", 75, 1)
  mouse("mouseup", 75)
  const selected = terminal.getSelection()
  expect(selected).toBe(uri.startsWith("file:") ? "lder " : "tps:/")
  expect(openContentLink).toHaveBeenCalledTimes(1)
  mouse("mousemove", 355)
  expect(terminal.getSelection()).toBe(selected)
})

it.each(["http://[::1]", "https://[2001:db8::1]"])(
  "opens the complete bare IPv6 authority %s before sentence punctuation",
  async (uri) => {
    await act(
      async () =>
        new Promise<void>((resolve) => terminal.write(`${uri}. trailing text\r\n`, resolve)),
    )
    mouse("mousemove", 25)
    await vi.waitFor(() =>
      expect(container.querySelector(".terminal-link-preview")?.textContent).toBe(uri),
    )
    mouse("mousedown", 25, 1)
    mouse("mouseup", 25)
    expect(openContentLink).toHaveBeenCalledExactlyOnceWith(uri, tab.sessionPath)
  },
)

it.each(["https://example.test/report", "local://report.md"])(
  "opens %s without surrounding asterisk delimiters",
  async (uri) => {
    await act(
      async () =>
        new Promise<void>((resolve) => terminal.write(`**${uri}** trailing text\r\n`, resolve)),
    )
    mouse("mousemove", 45)
    await vi.waitFor(() =>
      expect(container.querySelector(".terminal-link-preview")?.textContent).toBe(uri),
    )
    mouse("mousedown", 45, 1)
    mouse("mouseup", 45)
    expect(openContentLink).toHaveBeenCalledExactlyOnceWith(uri, tab.sessionPath)
  },
)

async function output(data: string, seq: number) {
  expect(terminalEvents.output).not.toBeNull()
  await act(
    async () =>
      new Promise<void>((resolve) => {
        const parsed = terminal.onWriteParsed(() => {
          parsed.dispose()
          resolve()
        })
        terminalEvents.output!({
          payload: { terminalId: tab.id, generation: 1, seq, data: btoa(data) },
        })
      }),
  )
}

function scrollIntoHistory() {
  act(() => {
    container
      .querySelector(".terminal-host")!
      .dispatchEvent(new WheelEvent("wheel", { bubbles: true }))
    terminal.scrollLines(-10)
  })
}

const clearTerminalHistory = "\x1b[H\x1b[2J\x1b[3J"

function indexedOutput(first: number, last: number) {
  return Array.from(
    { length: last - first + 1 },
    (_, index) => "row " + (first + index) + "\r\n",
  ).join("")
}

it.each(["single", "split"] as const)(
  "does not resume live follow after a %s history repaint while reading",
  async (kind) => {
    await output(indexedOutput(1, 90), 1)
    scrollIntoHistory()
    expect(container.querySelector(".terminal-scroll-bottom")).not.toBeNull()
    if (kind === "split") {
      await output(clearTerminalHistory, 2)
      expect(terminal.buffer.active.baseY).toBe(0)
      expect(container.querySelector(".terminal-scroll-bottom")).toBeNull()
      await output(indexedOutput(1, 90), 3)
    } else {
      await output(clearTerminalHistory + indexedOutput(1, 90), 2)
    }
    const buffer = terminal.buffer.active
    expect(buffer.baseY).toBeGreaterThan(0)
    expect(buffer.viewportY).toBe(0)
    expect(buffer.getLine(0)?.translateToString(true)).toBe("row 1")
    const jump = container.querySelector<HTMLButtonElement>(".terminal-scroll-bottom")!
    expect(jump).not.toBeNull()
    await output(indexedOutput(91, 110), kind === "split" ? 4 : 3)
    expect(buffer.viewportY).toBe(0)
    act(() => jump.click())
    await output(indexedOutput(111, 130), kind === "split" ? 5 : 4)
    expect(buffer.viewportY).toBe(buffer.baseY)
    expect(container.querySelector(".terminal-scroll-bottom")).toBeNull()
  },
)

it("still follows a repaint after the reader deliberately wheels down on the cleared screen", async () => {
  await output(indexedOutput(1, 90), 1)
  scrollIntoHistory()
  await output(clearTerminalHistory, 2)
  act(() => {
    container
      .querySelector(".terminal-host")!
      .dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 120 }))
  })
  await output(indexedOutput(1, 90), 3)
  expect(terminal.buffer.active.baseY).toBeGreaterThan(0)
  expect(terminal.buffer.active.viewportY).toBe(terminal.buffer.active.baseY)
})

it("keeps reading through split CSI bytes and a short repaint before scrollback exists", async () => {
  await output(indexedOutput(1, 90), 1)
  scrollIntoHistory()
  await output("\x1b[H\x1b[2J\x1b[", 2)
  await output("3J" + indexedOutput(1, 5), 3)
  expect(terminal.buffer.active.baseY).toBe(0)
  await output(indexedOutput(6, 90), 4)
  expect(terminal.buffer.active.baseY).toBeGreaterThan(0)
  expect(terminal.buffer.active.viewportY).toBe(0)
  expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe("row 1")
})

it("keeps live follow through separated history clearing and output", async () => {
  await output(indexedOutput(1, 90), 1)
  await output(clearTerminalHistory, 2)
  await output(indexedOutput(1, 90), 3)
  expect(terminal.buffer.active.baseY).toBeGreaterThan(0)
  expect(terminal.buffer.active.viewportY).toBe(terminal.buffer.active.baseY)
})

it("does not mistake a temporary alternate screen during a repaint for a return to the bottom", async () => {
  await output(indexedOutput(1, 90), 1)
  scrollIntoHistory()
  await output(clearTerminalHistory, 2)
  await output("\x1b[?1049hfullscreen", 3)
  expect(terminal.buffer.active.type).toBe("alternate")
  await output("\x1b[?1049l", 4)
  await output(indexedOutput(1, 90), 5)
  expect(terminal.buffer.active.baseY).toBeGreaterThan(0)
  expect(terminal.buffer.active.viewportY).toBe(0)
})

it.each(["End", "PageDown", "Enter", "a"])(
  "resumes follow after deliberately using %s on a cleared terminal",
  async (key) => {
    await output(indexedOutput(1, 90), 1)
    scrollIntoHistory()
    await output(clearTerminalHistory, 2)
    act(() => {
      container
        .querySelector(".xterm-helper-textarea")!
        .dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key }))
    })
    await output(indexedOutput(1, 90), 3)
    expect(terminal.buffer.active.baseY).toBeGreaterThan(0)
    expect(terminal.buffer.active.viewportY).toBe(terminal.buffer.active.baseY)
  },
)

it.each([
  [{ key: "v", code: "KeyV", ctrlKey: true }, "\x16"],
  [{ key: "Insert", code: "Insert", shiftKey: true }, "\x16"],
  [{ key: "д", code: "KeyL", ctrlKey: true }, "\x0c"],
] as const)(
  "follows after an explicit agent shortcut %j without inserting twice",
  async (key, data) => {
    await output(indexedOutput(1, 90), 1)
    scrollIntoHistory()
    await output(clearTerminalHistory, 2)
    vi.mocked(writeTerminal).mockClear()
    act(() => {
      container
        .querySelector(".xterm-helper-textarea")!
        .dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...key }))
    })
    expect(writeTerminal).toHaveBeenCalledExactlyOnceWith(tab.id, data)
    await output(indexedOutput(1, 90), 3)
    expect(terminal.buffer.active.viewportY).toBe(terminal.buffer.active.baseY)
  },
)

it.each(["IME", "cancelled"])(
  "does not resume follow from a %s key with no committed input",
  async (kind) => {
    await output(indexedOutput(1, 90), 1)
    scrollIntoHistory()
    await output(clearTerminalHistory, 2)
    act(() => {
      const field = container.querySelector(".xterm-helper-textarea")!
      const event = new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key: kind === "IME" ? "Enter" : "End",
        keyCode: kind === "IME" ? 229 : 35,
      })
      if (kind === "cancelled") event.preventDefault()
      field.dispatchEvent(event)
    })
    await output(indexedOutput(1, 90), 3)
    expect(terminal.buffer.active.baseY).toBeGreaterThan(0)
    expect(terminal.buffer.active.viewportY).toBe(0)
  },
)

it.each([47, 1047, 1049])(
  "preserves normal history after alternate-screen mode %i",
  async (mode) => {
    await output("synthetic history\r\n".repeat(80), 1)
    scrollIntoHistory()
    const before = terminal.buffer.active.viewportY
    expect(before).toBe(terminal.buffer.active.baseY - 10)
    expect(container.querySelector(".terminal-scroll-bottom")).not.toBeNull()

    await output(`\x1b[?${mode}hfullscreen`, 2)
    expect(terminal.buffer.active.type).toBe("alternate")
    expect(container.querySelector(".terminal-scroll-bottom")).toBeNull()

    await output(`\x1b[?${mode}l`, 3)
    expect(terminal.buffer.active.type).toBe("normal")
    expect(terminal.buffer.active.viewportY).toBe(before)
    expect(container.querySelector(".terminal-scroll-bottom")).not.toBeNull()

    await output("later normal output\r\n", 4)
    expect(terminal.buffer.active.viewportY).toBe(before)
  },
)

it("resumes live follow after explicitly returning from history to the bottom", async () => {
  await output("synthetic history\r\n".repeat(80), 1)
  scrollIntoHistory()
  await output("\x1b[?1049hfullscreen", 2)
  await output("\x1b[?1049l", 3)
  const jump = container.querySelector<HTMLButtonElement>(".terminal-scroll-bottom")!
  expect(jump).not.toBeNull()
  act(() => jump.click())
  await output("later normal output\r\n", 4)
  expect(terminal.buffer.active.viewportY).toBe(terminal.buffer.active.baseY)
  expect(container.querySelector(".terminal-scroll-bottom")).toBeNull()
})

it.each([
  {
    kind: "OSC-8 folder",
    uri: "file:///tmp/folder",
    output: "\x1b]8;;file:///tmp/folder\x1b\\Folder link\x1b]8;;\x1b\\",
  },
  { kind: "plain web URL", uri: "https://example.test/path", output: "https://example.test/path" },
])("keeps exited transcript selection and $kind links usable", async ({ uri, output }) => {
  await act(async () =>
    root.render(
      <TerminalView
        tab={{ ...tab, status: "exited" }}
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

  await act(
    async () =>
      new Promise<void>((resolve) => terminal.write(output + " trailing text\r\n", resolve)),
  )
  mouse("mousemove", 25)
  await vi.waitFor(() =>
    expect(container.querySelector(".terminal-link-preview")?.textContent).toBe(uri),
  )
  mouse("mousedown", 25, 1)
  mouse("mouseup", 25)
  expect(openContentLink).toHaveBeenCalledExactlyOnceWith(uri, tab.sessionPath)
  mouse("mousemove", 355)
  expect(terminal.getSelection()).toBe("")

  // A deliberate drag can still select link text without following the link.
  mouse("mousemove", 25)
  await vi.waitFor(() =>
    expect(container.querySelector(".terminal-link-preview")?.textContent).toBe(uri),
  )
  mouse("mousedown", 25, 1)
  mouse("mousemove", 75, 1)
  mouse("mouseup", 75)
  const selected = terminal.getSelection()
  expect(selected).toBe(uri.startsWith("file:") ? "lder " : "tps:/")
  expect(openContentLink).toHaveBeenCalledTimes(1)
  mouse("mousemove", 355)
  expect(terminal.getSelection()).toBe(selected)
})

function pointer(type: string, buttons: number, options?: MouseEventInit) {
  const event = new MouseEvent(type, { bubbles: true, button: 0, buttons, ...options })
  Object.defineProperties(event, { pointerType: { value: "mouse" }, pointerId: { value: 1 } })
  act(() => {
    container.querySelector(".xterm-screen")!.dispatchEvent(event)
  })
}

it.each(["blur", "pointerup", "pointercancel", "pointermove", "tab switch", "hidden"])(
  "ends xterm's unfinished selection on %s without mouseup",
  async (end) => {
    await act(
      async () =>
        new Promise<void>((resolve) => terminal.write("0123456789 some more output\r\n", resolve)),
    )
    pointer("pointerdown", 1)
    mouse("mousedown", 25, 1)
    mouse("mousemove", 75, 1)
    const selected = terminal.getSelection()
    expect(selected).toBe("23456")
    if (end === "blur")
      act(() => {
        window.dispatchEvent(new Event("blur"))
      })
    else if (end === "tab switch")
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
    else if (end === "hidden") {
      vi.spyOn(document, "hidden", "get").mockReturnValue(true)
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"))
      })
    } else pointer(end, 0)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
    mouse("mousemove", 215)
    expect(terminal.getSelection()).toBe("")
    expect(writeTerminal).not.toHaveBeenCalled()
    expect(document.querySelector(".content-action-menu")).toBeNull()
  },
)

it("lets ordinary pointer releases complete the selection and open the copy menu", async () => {
  await act(
    async () =>
      new Promise<void>((resolve) => terminal.write("0123456789 some more output\r\n", resolve)),
  )
  pointer("pointerdown", 1)
  mouse("mousedown", 25, 1)
  mouse("mousemove", 75, 1)
  pointer("pointerup", 0)
  mouse("mouseup", 75)
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10))
  })
  expect(terminal.getSelection()).toBe("23456")
  expect(document.querySelector(".content-action-menu button svg")).not.toBeNull()
  expect(writeTerminal).not.toHaveBeenCalled()
})

it("cancels a retargeted Alt release outside the terminal before xterm gets mouseup", async () => {
  await act(
    async () =>
      new Promise<void>((resolve) => terminal.write("0123456789 some more output", resolve)),
  )
  pointer("pointerdown", 1)
  mouse("mousedown", 25, 1)
  mouse("mousemove", 75, 1)
  expect(terminal.getSelection()).toBe("23456")
  pointer("pointerup", 0, { altKey: true, clientX: 25, clientY: -10 })
  // No timeout: a compatibility mouseup follows pointerup in the same task.
  expect(terminal.getSelection()).toBe("")
  const retargeted = new MouseEvent("mouseup", {
    altKey: true,
    bubbles: true,
    button: 0,
    clientX: 25,
    clientY: -10,
  })
  act(() => {
    container.querySelector(".xterm-screen")!.dispatchEvent(retargeted)
  })
  expect(writeTerminal).not.toHaveBeenCalled()
  expect(document.querySelector(".content-action-menu")).toBeNull()
})
