import type { Terminal } from "@xterm/xterm"
import { afterEach, expect, it, vi } from "vitest"
import { terminalReadingPosition } from "./terminalReading"
import { trackTerminalReadingDrag } from "./terminalSelection"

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
  let onDispose: (() => void) | undefined
  const marker = {
    line: 12,
    isDisposed: false,
    onDispose: (fn: () => void) => {
      onDispose = fn
      return { dispose() {} }
    },
    dispose: vi.fn(() => {
      marker.isDisposed = true
      onDispose?.()
    }),
  }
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
    refresh: vi.fn(),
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

function clampedWidening() {
  const r = reader()
  const widen = () => {
    r.terminal.cols = 139
    r.terminal.rows = 41
    r.marker.line = 18
    r.active.baseY = 50
    r.active.viewportY = r.active.baseY
  }
  r.position.fit(widen, true)
  return r
}

it("restores the reading marker once after normal render, not during transient alternate", async () => {
  const { active, marker, position, terminal, restored, flush } = clampedWidening()
  expect(position.pending()).toBe(true)
  expect(marker.isDisposed).toBe(false)
  flush()
  expect(terminal.scrollToLine).not.toHaveBeenCalled()

  active.type = "alternate"
  active.viewportY = active.baseY = 0
  position.bufferChanged()
  position.afterRender(() => 0)
  await Promise.resolve()
  expect(position.pending()).toBe(true)
  expect(marker.dispose).not.toHaveBeenCalled()
  expect(terminal.scrollToLine).not.toHaveBeenCalled()

  active.type = "normal"
  active.viewportY = active.baseY = 50
  position.bufferChanged()
  let pending = 1
  position.afterRender(() => pending)
  position.afterRender(() => 0)
  pending = 0
  expect(active.viewportY).toBe(50)
  await Promise.resolve()
  expect(terminal.scrollToLine).toHaveBeenCalledExactlyOnceWith(19)
  expect(active.viewportY).toBe(19)
  expect(restored).toHaveBeenCalledOnce()
  expect(position.pending()).toBe(false)
  expect(marker.dispose).toHaveBeenCalledOnce()
})

it("does not restore after real interaction in fullscreen or snap back on later renders", async () => {
  const { active, marker, position, terminal } = clampedWidening()
  active.type = "alternate"
  position.bufferChanged()
  position.cancelRecovery()
  active.type = "normal"
  position.bufferChanged()
  position.afterRender(() => 0)
  await Promise.resolve()
  expect(marker.dispose).toHaveBeenCalledOnce()
  expect(terminal.scrollToLine).not.toHaveBeenCalled()
})

it("retains through same-size layout but rejects a newer grid before queued recovery", async () => {
  const { position, terminal, marker, restored } = clampedWidening()
  position.fit(() => undefined, true)
  expect(position.pending()).toBe(true)
  position.afterRender(() => 0)
  position.fit(() => {
    terminal.cols++
  }, true)
  expect(position.pending()).toBe(false)
  await Promise.resolve()
  expect(terminal.scrollToLine).not.toHaveBeenCalled()
  expect(marker.dispose).toHaveBeenCalledOnce()
  expect(restored).not.toHaveBeenCalled()
})

it.each(["clear or stream continuity loss", "hidden or closed tab"])(
  "rejects queued recovery after %s",
  async () => {
    const { position, terminal, marker } = clampedWidening()
    position.afterRender(() => 0)
    position.cancel()
    await Promise.resolve()
    expect(terminal.scrollToLine).not.toHaveBeenCalled()
    expect(marker.dispose).toHaveBeenCalledOnce()
  },
)

it("drops a disposed marker even if no render arrives", async () => {
  const { position, terminal, marker, restored } = clampedWidening()
  marker.dispose()
  await Promise.resolve()
  expect(position.pending()).toBe(false)
  expect(terminal.scrollToLine).not.toHaveBeenCalled()
  expect(marker.dispose).toHaveBeenCalledOnce()
  expect(restored).toHaveBeenCalledOnce()
})

it("waits for a settled render and uses the current live marker after genuine output", async () => {
  const { active, marker, position, terminal } = clampedWidening()
  position.afterRender(() => 1)
  await Promise.resolve()
  expect(position.pending()).toBe(true)
  expect(terminal.scrollToLine).not.toHaveBeenCalled()
  active.baseY = 51
  marker.line = 20
  position.writeFinished(() => 0)
  expect(terminal.refresh).toHaveBeenCalledExactlyOnceWith(0, terminal.rows - 1)
  position.afterRender(() => 0)
  await Promise.resolve()
  expect(terminal.scrollToLine).toHaveBeenCalledExactlyOnceWith(20)
})

it.each([19, 24])("does not scroll if the settled viewport already reads at %i", async (line) => {
  const { active, position, terminal } = clampedWidening()
  active.viewportY = line
  position.afterRender(() => 0)
  await Promise.resolve()
  expect(terminal.scrollToLine).not.toHaveBeenCalled()
  expect(active.viewportY).toBe(line)
  expect(position.pending()).toBe(false)
})

it("keeps the original live-tail behavior on widening", () => {
  const { active, position, terminal, flush } = reader()
  active.viewportY = active.baseY
  position.fit(() => {
    terminal.cols++
  }, true)
  flush()
  expect(terminal.registerMarker).not.toHaveBeenCalled()
  expect(terminal.scrollToLine).not.toHaveBeenCalled()
})

it("does not keep a second recovery attempt when a settled scroll fails", async () => {
  const { active, position, terminal } = clampedWidening()
  terminal.scrollToLine.mockImplementation(() => undefined)
  position.afterRender(() => 0)
  await Promise.resolve()
  position.afterRender(() => 0)
  await Promise.resolve()
  expect(active.viewportY).toBe(50)
  expect(terminal.scrollToLine).toHaveBeenCalledExactlyOnceWith(19)
  expect(position.pending()).toBe(false)
})

it("discards a render queued in normal before an alternate round trip", async () => {
  const { active, marker, position, terminal } = clampedWidening()
  position.afterRender(() => 0)
  active.type = "alternate"
  position.bufferChanged()
  active.type = "normal"
  position.bufferChanged()
  await Promise.resolve()
  expect(marker.isDisposed).toBe(false)
  expect(terminal.scrollToLine).not.toHaveBeenCalled()
  position.afterRender(() => 0)
  await Promise.resolve()
  expect(terminal.scrollToLine).toHaveBeenCalledExactlyOnceWith(19)
})

it("cannot carry the first resize recovery across a second alternate entry", async () => {
  const { active, marker, position, terminal, restored } = clampedWidening()
  active.type = "alternate"
  position.bufferChanged()
  active.type = "normal"
  position.bufferChanged()
  position.afterRender(() => 2)
  await Promise.resolve()
  active.type = "alternate"
  position.bufferChanged()
  expect(marker.isDisposed).toBe(true)
  expect(position.pending()).toBe(false)
  active.type = "normal"
  position.bufferChanged()
  position.writeFinished(() => 0)
  position.afterRender(() => 0)
  await Promise.resolve()
  expect(terminal.scrollToLine).not.toHaveBeenCalled()
  expect(terminal.refresh).not.toHaveBeenCalled()
  expect(restored).toHaveBeenCalledOnce()
})

it("does not keep a pending guard once normal render sees ineligibility", async () => {
  const { active, marker, position, terminal, restored } = clampedWidening()
  position.afterRender(() => 2)
  await Promise.resolve()
  expect(position.pending()).toBe(true)
  position.afterRender(() => null)
  await Promise.resolve()
  expect(position.pending()).toBe(false)
  expect(marker.dispose).toHaveBeenCalledOnce()
  expect(active.viewportY).toBe(active.baseY)
  expect(restored).toHaveBeenCalledOnce()
  expect(terminal.scrollToLine).not.toHaveBeenCalled()
})

it("does not extend the drain to unrelated writes added after the candidate render", async () => {
  const { position, terminal, marker } = clampedWidening()
  position.afterRender(() => 2)
  await Promise.resolve()
  position.writeFinished(() => 2)
  expect(position.pending()).toBe(true)
  position.writeFinished(() => 1)
  expect(position.pending()).toBe(false)
  expect(marker.dispose).toHaveBeenCalledOnce()
  position.writeFinished(() => 0)
  position.afterRender(() => 0)
  await Promise.resolve()
  expect(terminal.refresh).not.toHaveBeenCalled()
  expect(terminal.scrollToLine).not.toHaveBeenCalled()
})

it("allows exactly one normal render after a drain learns the new scrollbar range", async () => {
  const { position, terminal, marker } = clampedWidening()
  position.afterRender(() => 2)
  await Promise.resolve()
  position.writeFinished(() => 1)
  expect(terminal.refresh).not.toHaveBeenCalled()
  position.writeFinished(() => 0)
  expect(terminal.refresh).toHaveBeenCalledExactlyOnceWith(0, terminal.rows - 1)
  position.afterRender(() => 1)
  await Promise.resolve()
  expect(position.pending()).toBe(false)
  expect(marker.dispose).toHaveBeenCalledOnce()
  position.writeFinished(() => 0)
  expect(terminal.refresh).toHaveBeenCalledTimes(1)
  expect(terminal.scrollToLine).not.toHaveBeenCalled()
})

it("does not overwrite any other position when output has advanced the live tail", async () => {
  const { active, position, terminal } = clampedWidening()
  active.baseY++
  active.viewportY--
  position.afterRender(() => 0)
  await Promise.resolve()
  expect(terminal.scrollToLine).not.toHaveBeenCalled()
  expect(active.viewportY).toBe(49)
})

function fakeDragTarget() {
  const listeners = new Map<string, Set<(e: PointerEvent) => void>>()
  return {
    addEventListener(type: string, cb: (e: PointerEvent) => void) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type)!.add(cb)
    },
    removeEventListener(type: string, cb: (e: PointerEvent) => void) {
      listeners.get(type)?.delete(cb)
    },
    count(type: string) {
      return listeners.get(type)?.size ?? 0
    },
    emit(type: string, props: Partial<PointerEvent> = {}) {
      const e = {
        type,
        isTrusted: true,
        isPrimary: true,
        pointerId: 51,
        button: 0,
        buttons: 1,
        screenX: 800,
        screenY: 300,
        ...props,
      } as PointerEvent
      for (const cb of [...(listeners.get(type) ?? [])]) cb(e)
    },
  }
}

function trackedDrag(onDrag: () => void) {
  const window = fakeDragTarget()
  const source = fakeDragTarget()
  const host = Object.assign(source, { ownerDocument: { defaultView: window } })
  const drag = trackTerminalReadingDrag(host as unknown as HTMLElement, onDrag)
  return { drag, source, window }
}

it("lets a same-terminal trusted scrollbar drag continue if it began before a clamping fit", async () => {
  const { active, position, terminal, marker } = reader()
  const { drag, source, window } = trackedDrag(position.cancel)
  source.emit("pointerdown")
  expect(drag.active()).toBe(false)
  position.fit(() => {
    terminal.cols = 139
    terminal.rows = 41
    marker.line = 18
    active.viewportY = active.baseY = 55
  }, true)
  expect(position.pending()).toBe(true)
  // Real xterm can send the captured movement to the slider or to window.
  // A deliberate move to the displaced tail must win over the queued restore.
  window.emit("pointermove", { screenY: 400 })
  expect(drag.active()).toBe(true)
  expect(position.pending()).toBe(false)
  position.afterRender(() => 0)
  await Promise.resolve()
  expect(active.viewportY).toBe(55)
  expect(terminal.scrollToLine).not.toHaveBeenCalled()
  expect(marker.dispose).toHaveBeenCalledOnce()
  window.emit("pointerup", { buttons: 0 })
  expect(drag.active()).toBe(false)
  expect(window.count("pointermove")).toBe(0)
  drag.dispose()
})

it("ignores hover, layout-only, synthetic and unrelated pointer events", () => {
  const onDrag = vi.fn()
  const { drag, source, window } = trackedDrag(onDrag)
  window.emit("pointermove", { screenY: 400 })
  source.emit("pointerdown", { isTrusted: false })
  source.emit("pointerdown", { isPrimary: false })
  source.emit("pointerdown", { button: 2, buttons: 2 })
  expect(window.count("pointermove")).toBe(0)

  source.emit("pointerdown")
  window.emit("pointermove", { pointerId: 52, screenY: 400 })
  window.emit("pointermove", { isTrusted: false, screenY: 400 })
  window.emit("pointermove", { clientY: 400 })
  expect(drag.active()).toBe(false)
  expect(onDrag).not.toHaveBeenCalled()
  window.emit("pointermove", { buttons: 0, screenY: 400 })
  expect(window.count("pointermove")).toBe(0)
  drag.dispose()
})

it.each(["pointerup", "pointercancel", "blur", "reset", "dispose"])(
  "releases the captured pointer monitor on %s",
  (end) => {
    const onDrag = vi.fn()
    const { drag, source, window } = trackedDrag(onDrag)
    source.emit("pointerdown")
    window.emit("pointermove", { screenY: 320 })
    expect(drag.active()).toBe(true)
    expect(onDrag).toHaveBeenCalledOnce()
    if (end === "reset" || end === "dispose") drag[end]()
    else window.emit(end, { buttons: 0 })
    expect(drag.active()).toBe(false)
    expect(window.count("pointermove")).toBe(0)
    window.emit("pointermove", { screenY: 430 })
    expect(onDrag).toHaveBeenCalledOnce()
    drag.dispose()
    expect(source.count("pointerdown")).toBe(0)
  },
)

it("does not block ordinary resize recovery after hover and an earlier release", async () => {
  const { active, position, terminal } = clampedWidening()
  const { drag, source, window } = trackedDrag(position.cancel)
  source.emit("pointerdown")
  window.emit("pointerup", { buttons: 0 })
  window.emit("pointermove", { buttons: 0, screenY: 600 })
  expect(drag.active()).toBe(false)
  position.afterRender(() => 0)
  await Promise.resolve()
  expect(active.viewportY).toBe(19)
  expect(terminal.scrollToLine).toHaveBeenCalledExactlyOnceWith(19)
  drag.dispose()
})
