import type { Terminal } from "@xterm/xterm"

const interval = 250
const lifetime = 60_000
const capacity = lifetime / interval
const counters = {
  press: 0,
  release: 0,
  cancel: 0,
  focus: 0,
  blur: 0,
  wheelUp: 0,
  wheelDown: 0,
  scrolls: 0,
  resizes: 0,
  jumps: 0,
  writes: 0,
  outputBytes: 0,
}
type Sample = typeof counters & {
  at: number
  viewport: number
  base: number
  minViewport: number
  maxViewport: number
  rows: number
  cols: number
  alternate: boolean
  following: boolean
}

export type ScrollSample = Omit<Sample, "at"> & { ageMs: number }

// Fixed memory per terminal, no polling, wall clock, identifiers or terminal text.
export function terminalTrace(terminal: Terminal, now = () => performance.now()) {
  const ring: Sample[] = []
  let current: Sample | undefined
  let next = 0
  function record(event: keyof typeof counters | "state", following: boolean, bytes = 0) {
    const at = Math.floor(now() / interval) * interval
    const buffer = terminal.buffer.active
    const y = buffer.viewportY
    if (current?.at !== at) {
      current = {
        ...counters,
        at,
        viewport: y,
        minViewport: y,
        maxViewport: y,
        base: buffer.baseY,
        rows: terminal.rows,
        cols: terminal.cols,
        alternate: false,
        following,
      }
      ring[next] = current
      next = (next + 1) % capacity
    }
    current.viewport = y
    current.minViewport = Math.min(current.minViewport, y)
    current.maxViewport = Math.max(current.maxViewport, y)
    current.base = buffer.baseY
    current.rows = terminal.rows
    current.cols = terminal.cols
    current.alternate = buffer.type === "alternate"
    current.following = following
    if (event !== "state") current[event]++
    current.outputBytes = Math.min(0xffffffff, current.outputBytes + bytes)
  }
  function snapshot(): ScrollSample[] {
    const end = Math.floor(now())
    return ring
      .filter((row) => end - row.at < lifetime)
      .sort((a, b) => a.at - b.at)
      .map(({ at, ...row }) => ({ ...row, ageMs: end - at }))
  }
  return { record, snapshot }
}
