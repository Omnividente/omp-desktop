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

it("restores a wrapped line before xterm draws and avoids a duplicate jump after sync", () => {
  const { marker, terminal, position, active, restored, resize, flush } = reader()
  terminal.scrollToLine.mockImplementationOnce(() => {
    active.viewportY = 16
  })
  position.fit(resize)
  expect(position.pending()).toBe(true)
  expect(terminal.registerMarker).toHaveBeenCalledWith(-83)
  expect(terminal.scrollToLine).toHaveBeenCalledTimes(2)
  expect(active.viewportY).toBe(19)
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
  terminal.scrollToLine.mockClear()
  terminal.buffer.active.viewportY = 8
  position.cancel()
  flush()
  expect(terminal.buffer.active.viewportY).toBe(8)
  expect(marker.dispose).toHaveBeenCalledOnce()
  expect(terminal.scrollToLine).not.toHaveBeenCalled()
})
it("does not revive a trimmed line or keep a marker after a failed fit", () => {
  const { marker, terminal, position, resize, flush } = reader()
  position.fit(resize)
  terminal.scrollToLine.mockClear()
  terminal.buffer.active.viewportY = 7
  marker.isDisposed = true
  flush()
  expect(terminal.scrollToLine).not.toHaveBeenCalled()
  expect(terminal.buffer.active.viewportY).toBe(7)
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

it("rechecks on the next frame when the previous scrollbar range clamps both passes", () => {
  const { terminal, position, active, restored, resize, flush } = reader()
  const clamp = () => {
    active.viewportY = 16
  }
  terminal.scrollToLine.mockImplementationOnce(clamp).mockImplementationOnce(clamp)
  position.fit(resize)
  expect(active.viewportY).toBe(16)
  flush()
  expect(active.viewportY).toBe(19)
  expect(terminal.scrollToLine).toHaveBeenCalledTimes(3)
  expect(restored).toHaveBeenCalledOnce()
})

it("a second reflow uses the same logical marker until the range has settled", () => {
  const { terminal, position, active, marker, restored, resize, flush } = reader()
  position.fit(resize)
  expect(active.viewportY).toBe(19)
  position.fit(() => {
    terminal.cols = 80
    marker.line = 12
    active.viewportY = 24
  })
  expect(active.viewportY).toBe(13)
  expect(terminal.registerMarker).toHaveBeenCalledOnce()
  flush()
  expect(active.viewportY).toBe(13)
  expect(terminal.scrollToLine).toHaveBeenCalledTimes(2)
  expect(marker.dispose).toHaveBeenCalledOnce()
  expect(restored).toHaveBeenCalledOnce()
})

it("never restores a marker trimmed by the reflow itself", () => {
  const { terminal, position, active, marker, resize, flush } = reader()
  position.fit(() => {
    resize()
    marker.isDisposed = true
  })
  flush()
  expect(terminal.scrollToLine).not.toHaveBeenCalled()
  expect(active.viewportY).toBe(3)
  expect(position.pending()).toBe(false)
})

it("does not scroll a viewport that reflow has already positioned correctly", () => {
  const { terminal, position, active, resize, flush } = reader()
  position.fit(() => {
    resize()
    active.viewportY = 19
  })
  flush()
  expect(terminal.scrollToLine).not.toHaveBeenCalled()
  expect(active.viewportY).toBe(19)
  expect(position.pending()).toBe(false)
})

it("restores the reading anchor before the synchronous DOM renderer can draw reflowed rows", () => {
  const { terminal, position, active, resize, flush } = reader()
  let painted: number | undefined
  position.fit(() => {
    resize()
    position.beforeRendererResize()
    painted = active.viewportY
  })
  expect(painted).toBe(19)
  expect(position.pending()).toBe(true)
  expect(terminal.scrollToLine).toHaveBeenCalledOnce()
  flush()
  expect(terminal.scrollToLine).toHaveBeenCalledOnce()
})

it("ignores an early render callback outside the active fit", () => {
  const { terminal, position, active, resize, flush } = reader()
  position.fit(resize)
  terminal.scrollToLine.mockClear()
  active.viewportY = 7
  position.beforeRendererResize()
  expect(terminal.scrollToLine).not.toHaveBeenCalled()
  expect(active.viewportY).toBe(7)
  flush()
  expect(active.viewportY).toBe(19)
})

it("tries the old range early and reconciles once the new range is available", () => {
  const { terminal, position, active, resize, flush } = reader()
  const clamp = () => {
    active.viewportY = 16
  }
  for (let i = 0; i < 4; i++) terminal.scrollToLine.mockImplementationOnce(clamp)
  position.fit(() => {
    resize()
    position.beforeRendererResize()
    expect(active.viewportY).toBe(16)
  })
  expect(active.viewportY).toBe(16)
  flush()
  expect(active.viewportY).toBe(19)
  expect(terminal.scrollToLine).toHaveBeenCalledTimes(5)
})
