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
  const settled = useRef(() => true)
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
        </div>
      </div>
    </TerminalBlockCopyScope>
  )
}

beforeEach(async () => {
  vi.clearAllMocks()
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
    return this.id === "fallback-group" ? new DOMRect(700, 0, 90, 30) : new DOMRect(0, 0, 800, 560)
  })
  terminal = new Terminal({ cols: 70, rows: 18 })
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
