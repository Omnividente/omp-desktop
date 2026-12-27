// @vitest-environment jsdom
import { Terminal } from "@xterm/xterm"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  findTerminalOutputRow as scan,
  renderedOutputMatcher,
  searchOpenTerminalOutput,
  terminalOutputNeedle,
  TERMINAL_OUTPUT_QUERY_LIMIT,
  TERMINAL_OUTPUT_ROW_LIMIT,
} from "./terminalOutputSearch"

const buffer = (lines: string[]) => ({
  length: lines.length,
  getLine: vi.fn((index: number) => ({
    translateToString: () => lines[index],
  })) as unknown as Parameters<typeof scan>[0]["getLine"] & ReturnType<typeof vi.fn>,
})

// Plain synthetic rows are already projected in the paging-only tests.
const mockProjection =
  (cols: number, needle: string, language: string) =>
  () =>
  (line: { translateToString: (trim: boolean, start: number, end: number) => string }) =>
    line
      .translateToString(true, 0, cols)
      .normalize("NFC")
      .toLocaleLowerCase(language)
      .includes(needle)

const findTerminalOutputRow = (
  buffer: Parameters<typeof scan>[0],
  cols: number,
  needle: string,
  language: string,
) => scan(buffer, cols, needle, () => true, mockProjection(cols, needle, language)).status

describe("rendered xterm output", () => {
  let terminal: Terminal
  let host: HTMLElement
  const write = (value: string) => new Promise<void>((done) => terminal.write(value, done))
  beforeEach(() => {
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
            measureText: (s: string) => ({
              width: s.length * 10,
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
    terminal = new Terminal({ cols: 350, rows: 24, scrollback: 1024 })
    host = document.createElement("div")
    document.body.append(host)
    terminal.open(host)
  })
  afterEach(() => {
    terminal.dispose()
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })
  const read = (q: string, reveal = () => true) => {
    const n = terminalOutputNeedle(q, "en")
    return scan(
      terminal.buffer.active,
      terminal.cols,
      n,
      () => true,
      () => renderedOutputMatcher(terminal, terminal.cols, n, "en"),
      reveal,
    )
  }
  it("resumes a page at the first unread real row after the text budget, without dropping row 80", async () => {
    const chars = "A\u0301\u0327"
    const rows = Array.from({ length: 257 }, (_, i) =>
      i === 80 ? "needle" + chars.repeat(343) : chars.repeat(349),
    )
    await write(rows.join("\r\n"))
    expect(terminal.buffer.active.length).toBe(257)
    expect(terminal.buffer.active.getLine(256)?.translateToString(true).length).toBe(1047)
    const getLine = vi.spyOn(terminal.buffer.active, "getLine")
    const first = read("needle")
    expect(first.status).toBe("none")
    const lastChecked = getLine.mock.calls.at(-1)?.[0]
    getLine.mockClear()
    if (first.status !== "none" || !first.older) throw new Error("Missing continuation")
    const second = first.older()
    expect(getLine.mock.calls[0][0]).toBe(lastChecked)
    expect(second.status).toBe("match")
    if (second.status === "match") {
      expect(second.hit.row).toBe(81)
      expect(second.hit.verify()).toBe(true)
    }
  })
  it.each(["Α", "!"])(
    "normalizes the same visible Greek ending independently of the concealed suffix %s",
    async (suffix) => {
      await write("ΟΣ\x1b[8m" + suffix + "\x1b[28m")
      const go = vi.fn(() => true)
      const result = read("ος", go)
      if (result.status !== "match") throw new Error("Visible final sigma missing")
      expect(result.hit.verify()).toBe(true)
      expect(result.hit.reveal?.()).toBe(true)
      expect(go).toHaveBeenCalledExactlyOnceWith(0)
      expect(read("οσ").status).toBe("none")
    },
  )
  it("uses the same currently rendered cells for discovery, recheck, and explicit reveal", async () => {
    await write(
      "shown \x1b[8mquiet\x1b[28m Cafe\u0301 世界\r\n\x1b[38;2;15;15;15;48;2;15;15;15mflat\x1b[0m\r\n\x1b[31mred\x1b[0m",
    )
    expect(read("quiet").status).toBe("none")
    expect(read("flat").status).toBe("none")
    expect(read("n  Café").status).toBe("none")
    expect(read("CAFÉ 世界").status).toBe("match")
    const reveal = vi.fn(() => true)
    const hit = read("red", reveal)
    if (hit.status !== "match") throw new Error("Missing colored control")
    expect(hit.hit.verify()).toBe(true)
    // A real live palette change must invalidate the action even if the
    // surrounding display-generation guard is deliberately held constant.
    terminal.options.theme = { background: "#000000", red: "#000000" }
    expect(read("red").status).toBe("none")
    expect(hit.hit.verify()).toBe(false)
    expect(hit.hit.reveal?.()).toBe(false)
    expect(reveal).not.toHaveBeenCalled()
  })
})

describe("bounded terminal output search", () => {
  it("matches normalized case-insensitive text without combining separate rows", () => {
    const mock = buffer(["message left", "right", "CafÉ ERRor", "long word"])
    const match = (query: string) =>
      findTerminalOutputRow(mock, 80, terminalOutputNeedle(query, "en"), "en")
    expect(match(" Cafe\u0301 ERROR ")).toBe("match")
    expect(match("left right")).toBe("none")
    expect(match("Caf.")).toBe("none")
    expect(terminalOutputNeedle("a".repeat(TERMINAL_OUTPUT_QUERY_LIMIT + 1), "en")).toBe("")
  })

  it("does not match cells retained past the current render width", () => {
    const translateToString = vi.fn((_trim?: boolean, start?: number, end?: number) =>
      "visible hidden".slice(start, end),
    )
    const share = {
      length: 1,
      getLine: () => ({
        translateToString,
        isWrapped: false,
        length: 14,
        getCell: () => undefined,
      }),
    }
    expect(findTerminalOutputRow(share, 7, "visible", "en")).toBe("match")
    expect(findTerminalOutputRow(share, 7, "hidden", "en")).toBe("none")
    expect(translateToString).toHaveBeenLastCalledWith(true, 0, 7)
  })

  it("checks only the latest rows and treats unreadable regions separately", () => {
    const mock = buffer(["old error", ...Array(TERMINAL_OUTPUT_ROW_LIMIT).fill("safe")])
    expect(findTerminalOutputRow(mock, 80, "error", "en")).toBe("none")
    expect(mock.getLine).toHaveBeenCalledTimes(TERMINAL_OUTPUT_ROW_LIMIT)
    expect(mock.getLine).not.toHaveBeenCalledWith(0)
    expect(
      findTerminalOutputRow(buffer(Array(9).fill("a".repeat(16_384))), 80, "error", "en"),
    ).toBe("none")
    expect(findTerminalOutputRow(mock, 513, "error", "en")).toBe("unavailable")
    expect(findTerminalOutputRow(buffer(["x".repeat(16_385)]), 80, "error", "en")).toBe("partial")
    expect(findTerminalOutputRow(buffer(["error", "x".repeat(16_385)]), 80, "error", "en")).toBe(
      "match",
    )
  })

  it("continues after the first twelve tabs and behind row 256, within each click budget", () => {
    const ids = Array.from({ length: 15 }, (_, i) => String(i))
    const buffers = ids.map((id) =>
      buffer([id === "2" ? "error" : "no", ...Array(256).fill("safe")]),
    )
    const moves = vi.fn(() => true)
    const read = vi.fn((id: string, q: string, lang: string) =>
      scan(buffers[Number(id)], 80, q, () => true, mockProjection(80, q, lang), moves),
    )
    let state = searchOpenTerminalOutput(ids, "0", "error", "en", read)
    expect(read.mock.calls.map(([id]) => id)).toEqual([
      "0",
      "14",
      "13",
      "12",
      "11",
      "10",
      "9",
      "8",
      "7",
      "6",
      "5",
      "4",
    ])
    expect(state.matches.size).toBe(0)
    expect(state.omitted).toBe(3)
    const counts = () => buffers.reduce((sum, b) => sum + b.getLine.mock.calls.length, 0)
    while (state.jobs.length) {
      const before = counts()
      state = searchOpenTerminalOutput(ids, "0", "error", "en", read, state)
      expect(counts() - before).toBeLessThanOrEqual(12 * 256)
    }
    expect(state.omitted).toBe(0)
    expect([...state.matches.keys()]).toEqual(["2"])
    expect(read).toHaveBeenCalledTimes(15)
    expect(moves).not.toHaveBeenCalled()
    const hit = state.matches.get("2")!
    expect(hit.row).toBe(1)
    expect(hit.verify()).toBe(true)
    expect(hit.reveal?.()).toBe(true)
    expect(moves).toHaveBeenCalledExactlyOnceWith(0)
  })

  it("refuses stale windows, another matching row and retired receipts without scrolling", () => {
    const rows = ["target", "unrelated", ...Array(255).fill("ok")]
    const source = buffer(rows)
    let fresh = true
    const reveal = vi.fn(() => true)
    const first = scan(
      source,
      80,
      "target",
      () => fresh,
      mockProjection(80, "target", "en"),
      reveal,
    )
    if (first.status !== "none" || !first.older) throw new Error("Missing continuation")
    const older = first.older()
    if (older.status !== "match") throw new Error("Missing older hit")
    rows[0] = "gone"
    rows[1] = "target"
    expect(older.hit.reveal?.()).toBe(false)
    rows[0] = "target"
    fresh = false
    const before = source.getLine.mock.calls.length
    expect(first.older().status).toBe("unavailable")
    expect(older.hit.verify()).toBe(false)
    expect(older.hit.reveal?.()).toBe(false)
    expect(source.getLine).toHaveBeenCalledTimes(before)
    expect(reveal).not.toHaveBeenCalled()
  })
})
