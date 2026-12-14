import type { IMarker, Terminal } from "@xterm/xterm"

export function scrollImmediately(terminal: Terminal, line: number) {
  const duration = terminal.options.smoothScrollDuration
  try {
    terminal.options.smoothScrollDuration = 0
    terminal.scrollToLine(line)
    // xterm 6 scrolls by a relative pixel delta. After a resize the physical
    // scrollbar can lag the buffer by the change in height. Correct once.
    if (terminal.buffer.active.viewportY !== line) terminal.scrollToLine(line)
  } finally {
    terminal.options.smoothScrollDuration = duration
  }
}

// A marker follows inserted, removed and trimmed rows. Attach it to the start
// of the logical line, since reflow can delete individual continuation rows.
export function terminalReadingPosition(terminal: Terminal, onRestored: () => void) {
  let anchor: { marker: IMarker; offset: number } | undefined
  let frame: number | undefined
  let fitting = false
  function cancel() {
    if (frame !== undefined) window.cancelAnimationFrame(frame)
    frame = undefined
    anchor?.marker.dispose()
    anchor = undefined
  }
  function applyAnchor() {
    const buffer = terminal.buffer.active
    if (anchor && !anchor.marker.isDisposed && buffer.type === "normal") {
      let line = anchor.marker.line
      const last = line + anchor.offset
      while (line < last && line < buffer.baseY && buffer.getLine(line + 1)?.isWrapped) line++
      const target = Math.min(line, buffer.baseY)
      if (buffer.viewportY !== target) scrollImmediately(terminal, target)
    }
  }
  function beforeRendererResize() {
    if (fitting) applyAnchor()
  }
  function restore() {
    frame = undefined
    applyAnchor()
    cancel()
    onRestored()
  }
  function fit(resize: () => void) {
    const buffer = terminal.buffer.active
    if (!anchor && buffer.type === "normal" && buffer.viewportY < buffer.baseY) {
      let first = buffer.viewportY
      while (first > 0 && buffer.getLine(first)?.isWrapped) first--
      const marker = terminal.registerMarker(first - buffer.baseY - buffer.cursorY)
      if (marker) anchor = { marker, offset: buffer.viewportY - first }
    }
    const { cols, rows } = terminal
    try {
      fitting = true
      try {
        resize()
      } finally {
        fitting = false
      }
      if (anchor && (cols !== terminal.cols || rows !== terminal.rows)) {
        // xterm draws before it syncs the scrollbar range. Restore the logical
        // line now, then recheck after sync in case the old range clamped it.
        applyAnchor()
        if (frame !== undefined) window.cancelAnimationFrame(frame)
        frame = window.requestAnimationFrame(restore)
      }
    } finally {
      if (frame === undefined) cancel()
    }
  }
  return { fit, cancel, beforeRendererResize, pending: () => !!anchor }
}
