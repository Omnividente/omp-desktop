import { describe, expect, it, vi } from "vitest"
import {
  findTerminalOutputRow,
  searchOpenTerminalOutput,
  terminalOutputNeedle,
  TERMINAL_OUTPUT_QUERY_LIMIT,
  TERMINAL_OUTPUT_ROW_LIMIT,
} from "./terminalOutputSearch"

const buffer = (lines: string[]) => ({
  length: lines.length,
  getLine: vi.fn((index: number) => ({
    translateToString: () => lines[index],
  })) as unknown as Parameters<typeof findTerminalOutputRow>[0]["getLine"],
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
    ).toBe("unavailable")
    expect(findTerminalOutputRow(mock, 513, "error", "en")).toBe("unavailable")
    expect(findTerminalOutputRow(buffer(["x".repeat(16_385)]), 80, "error", "en")).toBe(
      "unavailable",
    )
    expect(findTerminalOutputRow(buffer(["error", "x".repeat(16_385)]), 80, "error", "en")).toBe(
      "match",
    )
  })

  it("prioritizes the active tab within the scan budget and returns no output or snippets", () => {
    const ids = Array.from({ length: 15 }, (_, i) => String(i))
    const read = vi.fn((id: string) =>
      id === "12" ? "unavailable" : id === "14" || id === "0" ? "match" : "none",
    )
    const result = searchOpenTerminalOutput(ids, "0", "text", "en", read)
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
    expect(result).toEqual({
      matches: new Set(["0", "14"]),
      checked: 11,
      unavailable: 1,
      omitted: 3,
    })
  })
})
