import { expect, it } from "vitest"
import type { Terminal } from "@xterm/xterm"
import { terminalTrace } from "./terminalTrace"

const makeTerminal = () =>
  ({
    cols: 80,
    rows: 24,
    buffer: { active: { baseY: 90, viewportY: 55, type: "normal", text: "sensitive output" } },
  }) as unknown as Terminal

it("groups rapid events without retaining terminal data and freezes a manual snapshot", () => {
  const terminal = makeTerminal()
  const trace = terminalTrace(terminal, () => 500)
  trace.record("press", false)
  for (let i = 0; i < 1000; i++) trace.record("writes", false, 256)
  Object.assign(terminal.buffer.active, { viewportY: 40 })
  trace.record("scrolls", false)
  const saved = trace.snapshot()
  trace.record("cancel", false)
  expect(saved).toEqual([
    {
      ageMs: 0,
      press: 1,
      release: 0,
      cancel: 0,
      focus: 0,
      blur: 0,
      wheelDown: 0,
      wheelUp: 0,
      scrolls: 1,
      resizes: 0,
      jumps: 0,
      writes: 1000,
      outputBytes: 256000,
      base: 90,
      minViewport: 40,
      maxViewport: 55,
      viewport: 40,
      rows: 24,
      cols: 80,
      alternate: false,
      following: false,
    },
  ])
  expect(trace.snapshot()[0].cancel).toBe(1)
})
it("retains at most 240 intervals in order and expires idle samples", () => {
  let now = 0
  const trace = terminalTrace(makeTerminal(), () => now)
  for (let i = 0; i < 1001; i++) {
    now = i * 250
    trace.record("wheelUp", false)
  }
  expect(trace.snapshot()).toHaveLength(240)
  expect(trace.snapshot()[0].ageMs).toBe(59750)
  expect(trace.snapshot().at(-1)?.ageMs).toBe(0)
  now += 60000
  expect(trace.snapshot()).toEqual([])
})
