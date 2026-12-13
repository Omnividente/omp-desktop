import type { Terminal } from "@xterm/xterm"

type DragEvent = "press" | "release" | "cancel"

// xterm 6 ends drag scrolling on a document mouseup. Chromium can deliver only
// pointerup if the release lands on a disabled button (including its SVG).
export function guardTerminalSelection(
  host: HTMLElement,
  terminal: Terminal,
  ended: () => void,
  record: (event: DragEvent) => void,
) {
  let pointer: number | null = null
  let fallback: number | undefined
  const finish = (cancel: boolean) => {
    if (pointer === null) return
    const id = pointer
    pointer = null
    window.clearTimeout(fallback)
    fallback = undefined
    window.removeEventListener("blur", abort)
    window.removeEventListener("mouseup", mouseUp)
    window.removeEventListener("pointerup", pointerUp, true)
    window.removeEventListener("pointercancel", pointerCancel, true)
    window.removeEventListener("pointermove", move, true)
    document.removeEventListener("visibilitychange", visibility)
    if (host.hasPointerCapture?.(id)) host.releasePointerCapture(id)
    ended()
    record(cancel ? "cancel" : "release")
    // A normal mouseup leaves xterm's selection intact. On cancellation, stop its
    // timer without synthesizing input or reselecting rows that can later be trimmed.
    if (cancel) terminal.clearSelection()
  }
  const abort = () => finish(true)
  const visibility = () => {
    if (document.hidden) abort()
  }
  const mouseUp = (event: MouseEvent) => {
    if (event.button === 0) finish(false)
  }
  const pointerUp = (event: PointerEvent) => {
    if (event.pointerId === pointer && event.button === 0) {
      if (event.altKey) {
        const bounds = host.getBoundingClientRect()
        if (
          event.clientX < bounds.left ||
          event.clientX >= bounds.right ||
          event.clientY < bounds.top ||
          event.clientY >= bounds.bottom
        ) {
          // A retargeted mouseup outside the terminal is not an xterm Alt+click.
          // Stop the document listener before it can move the input cursor.
          abort()
          return
        }
      }
      // The compatibility mouseup follows pointerup in the same task.
      fallback = window.setTimeout(abort, 0)
    }
  }
  const pointerCancel = (event: PointerEvent) => {
    if (event.pointerId === pointer) abort()
  }
  const move = (event: PointerEvent) => {
    if (event.pointerId === pointer && !(event.buttons & 1)) abort()
  }
  const leave = (event: PointerEvent) => {
    if (event.pointerId !== pointer || !(event.buttons & 1)) return
    // Capture only after leaving the terminal. Normal clicks, links and
    // application mouse reporting must keep their original targets.
    try {
      host.setPointerCapture(event.pointerId)
    } catch {
      // A detached view or an already-released pointer cannot be captured.
      // The pointerup/blur guards remain installed.
    }
  }
  const down = (event: PointerEvent) => {
    if (event.pointerType !== "mouse" || event.button !== 0) return
    abort()
    if (!(event.target instanceof Element) || !event.target.closest(".xterm-screen")) return
    // Mirror xterm 6's selection override; do not capture PTY mouse reporting.
    const mac = ["Macintosh", "MacIntel", "MacPPC", "Mac68K"].includes(navigator.platform)
    const forceSelection = mac
      ? event.altKey && terminal.options.macOptionClickForcesSelection
      : event.shiftKey
    if (terminal.modes.mouseTrackingMode !== "none" && !forceSelection) return
    pointer = event.pointerId
    record("press")
    window.addEventListener("blur", abort)
    window.addEventListener("mouseup", mouseUp)
    window.addEventListener("pointerup", pointerUp, true)
    window.addEventListener("pointercancel", pointerCancel, true)
    window.addEventListener("pointermove", move, true)
    document.addEventListener("visibilitychange", visibility)
  }
  host.addEventListener("pointerdown", down, true)
  host.addEventListener("pointerleave", leave)
  return {
    abort,
    dispose() {
      abort()
      host.removeEventListener("pointerdown", down, true)
      host.removeEventListener("pointerleave", leave)
    },
  }
}
