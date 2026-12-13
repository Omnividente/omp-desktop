import type { Terminal } from "@xterm/xterm"
import { afterEach, expect, it, vi } from "vitest"
import { terminalReadingPosition } from "./terminalReading"

function reader() {
  let frame: FrameRequestCallback | undefined
  vi.stubGlobal("window", {
    requestAnimationFrame: (cb: FrameRequestCallback) => {
      frame = cb
      return 0
    },
    cancelAnimationFrame: () => {
      frame = undefined
    },
  })
  const marker = { line: 12, isDisposed: false, dispose: vi.fn() }
  const active = {
    type: "normal",
    baseY: 80,
    cursorY: 15,
    viewportY: 13,
    getLine: (y: number) => ({ isWrapped: y === 13 || y === 19 }),
  }
  const terminal = {
    buffer: { active },
    cols: 80,
    rows: 24,
    options: { smoothScrollDuration: 90 },
    registerMarker: vi.fn(() => marker),
    scrollToLine: vi.fn((line: number) => {
      active.viewportY = line
    }),
  }
  const restored = vi.fn()
  const position = terminalReadingPosition(terminal as unknown as Terminal, restored)
  const resize = () => {
    terminal.cols = 60
    marker.line = 18
    active.viewportY = 3
  }
  return { marker, terminal, active, restored, position, resize, flush: () => frame?.(0) }
}

afterEach(() => vi.unstubAllGlobals())

it("keeps a wrapped line after the scrollbar range settles and corrects one stale pixel delta", () => {
  const { marker, terminal, position, active, restored, resize, flush } = reader()
  terminal.scrollToLine.mockImplementationOnce(() => {
    active.viewportY = 16
  })
  position.fit(resize)
  expect(position.pending()).toBe(true)
  expect(terminal.registerMarker).toHaveBeenCalledWith(-83)
  expect(terminal.scrollToLine).not.toHaveBeenCalled()
  flush()
  expect(terminal.scrollToLine).toHaveBeenCalledTimes(2)
  expect(active.viewportY).toBe(19)
  expect(terminal.options.smoothScrollDuration).toBe(90)
  expect(position.pending()).toBe(false)
  expect(marker.dispose).toHaveBeenCalledOnce()
  expect(restored).toHaveBeenCalledOnce()
})
it("does not undo a wheel, search or explicit jump before the next frame", () => {
  const { marker, terminal, position, resize, flush } = reader()
  position.fit(resize)
  position.cancel()
  flush()
  expect(marker.dispose).toHaveBeenCalledOnce()
  expect(terminal.scrollToLine).not.toHaveBeenCalled()
})
it("does not revive a trimmed line or keep a marker after a failed fit", () => {
  const { marker, terminal, position, resize, flush } = reader()
  position.fit(resize)
  marker.isDisposed = true
  flush()
  expect(terminal.scrollToLine).not.toHaveBeenCalled()
  expect(() =>
    position.fit(() => {
      throw Error("fit")
    }),
  ).toThrow("fit")
  expect(position.pending()).toBe(false)
})
it("does not anchor the live tail or a full-screen application", () => {
  const { terminal, position, resize, active } = reader()
  active.viewportY = active.baseY
  position.fit(resize)
  active.type = "alternate"
  position.fit(resize)
  expect(terminal.registerMarker).not.toHaveBeenCalled()
})
