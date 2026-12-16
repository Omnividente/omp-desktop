import type { IMarker, Terminal } from "@xterm/xterm"

export function scrollImmediately(terminal: Terminal, line: number, retry = true) {
  const duration = terminal.options.smoothScrollDuration
  try {
    terminal.options.smoothScrollDuration = 0
    terminal.scrollToLine(line)
    // xterm 6 scrolls by a relative pixel delta. After a resize the physical
    // scrollbar can lag the buffer by the change in height. Correct once.
    if (retry && terminal.buffer.active.viewportY !== line) terminal.scrollToLine(line)
  } finally {
    terminal.options.smoothScrollDuration = duration
  }
}

// A marker follows inserted, removed and trimmed rows. Attach it to the start
// of the logical line, since reflow can delete individual continuation rows.
export function terminalReadingPosition(terminal: Terminal, onRestored: () => void) {
  let anchor: { marker: IMarker; offset: number } | undefined
  let frame: number | undefined
  type Recovery = {
    cols: number
    rows: number
    displaced: number
    phase: "normal-await" | "first-alt" | "normal-return"
    epoch: number
    queued: boolean
    drainUsed: boolean
    remainingWrites: number
  }
  let recovery: Recovery | undefined
  let fitting = false
  function cancel() {
    if (frame !== undefined) window.cancelAnimationFrame(frame)
    frame = undefined
    const marker = anchor?.marker
    anchor = undefined
    recovery = undefined
    if (marker && !marker.isDisposed) marker.dispose()
  }
  function cancelRecovery() {
    if (recovery) cancel()
  }
  function anchorTarget() {
    const buffer = terminal.buffer.active
    if (!anchor || anchor.marker.isDisposed || buffer.type !== "normal") return undefined
    let line = anchor.marker.line
    const last = line + anchor.offset
    while (line < last && line < buffer.baseY && buffer.getLine(line + 1)?.isWrapped) line++
    return Math.min(line, buffer.baseY)
  }
  function applyAnchor() {
    const target = anchorTarget()
    if (target !== undefined && terminal.buffer.active.viewportY !== target)
      scrollImmediately(terminal, target)
  }
  function beforeRendererResize() {
    if (fitting) applyAnchor()
  }
  function finish() {
    cancel()
    onRestored()
  }
  function restore() {
    frame = undefined
    applyAnchor()
    finish()
  }
  function bufferChanged() {
    const attempt = recovery
    if (!attempt) {
      cancel()
      return
    }
    attempt.epoch++
    attempt.queued = false
    attempt.remainingWrites = 0
    const type = terminal.buffer.active.type
    if (type === "alternate" && attempt.phase === "normal-await") {
      attempt.phase = "first-alt"
    } else if (type === "normal" && attempt.phase === "first-alt") {
      attempt.phase = "normal-return"
    } else {
      finish()
    }
  }
  // null means recovery is no longer eligible; otherwise report the number
  // of already submitted terminal.write calls that must finish parsing.
  function afterRender(writes: () => number | null) {
    const attempt = recovery
    if (!attempt || attempt.queued || terminal.buffer.active.type !== "normal") return
    const epoch = attempt.epoch
    attempt.queued = true
    queueMicrotask(() => {
      if (recovery !== attempt || attempt.epoch !== epoch) return
      attempt.queued = false
      const buffer = terminal.buffer.active
      const pending = writes()
      if (pending === null || terminal.cols !== attempt.cols || terminal.rows !== attempt.rows) {
        finish()
        return
      }
      if (buffer.type !== "normal") return
      if (attempt.remainingWrites) return
      if (pending) {
        if (attempt.drainUsed) finish()
        else {
          attempt.drainUsed = true
          attempt.remainingWrites = pending
        }
        return
      }
      const target = anchorTarget()
      try {
        // A live line can move the tail down without moving the viewport from
        // the exact old position selected by reflow. Never reclaim other rows.
        if (
          target !== undefined &&
          target < buffer.baseY &&
          target !== buffer.viewportY &&
          (buffer.viewportY === buffer.baseY ||
            (buffer.viewportY === attempt.displaced && buffer.baseY > attempt.displaced))
        ) {
          scrollImmediately(terminal, target, false)
        }
      } finally {
        finish()
      }
    })
  }
  function writeFinished(writes: () => number | null) {
    const attempt = recovery
    if (!attempt?.remainingWrites || --attempt.remainingWrites > 0) return
    // One drain of the writes that existed at the original render, not
    // repeated waiting for new output. Use a render, not the parser callback,
    // for the final scrollbar update.
    if (writes() !== 0 || terminal.buffer.active.type !== "normal") finish()
    else if (!attempt.queued) terminal.refresh(0, terminal.rows - 1)
  }
  function fit(resize: () => void, recoverWidening = false) {
    const { cols, rows } = terminal
    if (recovery) {
      // A layout notification with the same grid does not invalidate a recovery.
      let completed = false
      try {
        resize()
        completed = true
      } finally {
        if (!completed || cols !== terminal.cols || rows !== terminal.rows) cancel()
      }
      return
    }
    const buffer = terminal.buffer.active
    const wasReading = buffer.type === "normal" && buffer.viewportY < buffer.baseY
    if (!anchor && wasReading) {
      let first = buffer.viewportY
      while (first > 0 && buffer.getLine(first)?.isWrapped) first--
      const marker = terminal.registerMarker(first - buffer.baseY - buffer.cursorY)
      if (marker) anchor = { marker, offset: buffer.viewportY - first }
    }
    try {
      fitting = true
      try {
        resize()
      } finally {
        fitting = false
      }
      if (anchor && (cols !== terminal.cols || rows !== terminal.rows)) {
        const buffer = terminal.buffer.active
        const target = anchorTarget()
        if (
          recoverWidening &&
          wasReading &&
          terminal.cols > cols &&
          target !== undefined &&
          target < buffer.baseY &&
          buffer.viewportY === buffer.baseY
        ) {
          // Reflow caught the reader at the tail while the scrollbar still has
          // the old geometry. Do not use the stale relative scroll or lose the
          // normal marker if the PTY briefly enters the alternate buffer.
          if (frame !== undefined) window.cancelAnimationFrame(frame)
          frame = undefined
          const attempt: Recovery = {
            cols: terminal.cols,
            rows: terminal.rows,
            displaced: buffer.viewportY,
            phase: "normal-await",
            epoch: 0,
            queued: false,
            drainUsed: false,
            remainingWrites: 0,
          }
          recovery = attempt
          anchor.marker.onDispose(() => {
            queueMicrotask(() => {
              if (recovery === attempt) finish()
            })
          })
          return
        }
        // xterm draws before it syncs the scrollbar range. Restore the logical
        // line now, then recheck after sync in case the old range clamped it.
        applyAnchor()
        if (frame !== undefined) window.cancelAnimationFrame(frame)
        frame = window.requestAnimationFrame(restore)
      }
    } finally {
      if (frame === undefined && !recovery) cancel()
    }
  }
  return {
    fit,
    cancel,
    cancelRecovery,
    bufferChanged,
    beforeRendererResize,
    afterRender,
    writeFinished,
    pending: () => !!anchor,
  }
}
