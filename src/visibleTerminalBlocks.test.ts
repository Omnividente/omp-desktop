/** @vitest-environment jsdom */
import { Terminal } from "@xterm/xterm"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { marked } from "marked"
import { savedBlockSource } from "./TerminalBlockCopyScope"
import { visibleFenceAt, sameVisibleFence } from "./visibleTerminalBlocks"

const terminals: Terminal[] = []
const hosts: HTMLElement[] = []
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
          measureText: (text: string) => ({
            width: text.length * 10,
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
})
async function screen(text: string, cols = 60, rows = 12) {
  const terminal = new Terminal({ cols, rows, scrollback: 100 })
  terminals.push(terminal)
  const host = document.createElement("div")
  document.body.append(host)
  hosts.push(host)
  terminal.open(host)
  await new Promise<void>((resolve) => terminal.write(text.replaceAll("\n", "\r\n"), resolve))
  return terminal
}
afterEach(() => {
  for (const terminal of terminals.splice(0)) terminal.dispose()
  for (const host of hosts.splice(0)) host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
const literal = "```txt\n  Привет 世界\nline two\n```"
it("reads exact complete literal cells and matches a single selected saved CodeNode", async () => {
  const terminal = await screen("above\n" + literal + "\nbelow")
  const hit = visibleFenceAt(terminal, 2)!
  expect(hit).toMatchObject({
    start: 1,
    end: 4,
    body: "  Привет 世界\nline two\n",
    language: "txt",
  })
  const spy = vi.spyOn(marked, "lexer")
  try {
    const source = savedBlockSource("other\n\n" + literal, null)
    expect(spy).not.toHaveBeenCalled()
    expect(source.matches(hit)).toBe(true)
    expect(source.matches(hit)).toBe(true)
    expect(spy).toHaveBeenCalledTimes(1)
    expect(sameVisibleFence(hit, visibleFenceAt(terminal, 1))).toBe(true)
    expect(sameVisibleFence(hit, visibleFenceAt(terminal, 5))).toBe(false)
  } finally {
    spy.mockRestore()
  }
})
it.each([
  ["normalized tabs", "```txt\n   foo\n```", "```txt\n\tfoo\n```"],
  ["manual wraps", "```txt\nlong line\ncontinuation\n```", "```txt\nlong line continuation\n```"],
  ["source absent", "```txt\nactual\n```", "```txt\nother\n```"],
  ["duplicate source", literal, literal + "\n\n" + literal],
  ["language mismatch", literal, literal.replace("txt", "js")],
  ["diagram", "\u2500\u2500 txt\nbody\n\u2500\u2500", "```txt\nbody\n```"],
  ["trailing spaces", "```txt\nfoo  \n```", "```txt\nfoo  \n```"],
  ["no closer", "```txt\nfoo", "```txt\nfoo\n```"],
  ["ambiguous marker", "```txt\n```js\nfoo\n```", "```js\nfoo\n```"],
  ["identical visible", literal + "\n" + literal, literal],
  ["control", "```txt\na\u200bb\n```", "```txt\na\u200bb\n```"],
])(
  "does not offer an inferred or ambiguous clipboard payload: %s",
  async (_label, output, source) => {
    const terminal = await screen(output)
    const hit = visibleFenceAt(terminal, 1)
    expect(hit && savedBlockSource(source, null).matches(hit)).toBeFalsy()
  },
)
it("refuses xterm soft wraps and blocks with one delimiter outside the visible viewport", async () => {
  const source = "```txt\n" + "long".repeat(25) + "\n```"
  const terminal = await screen(source, 25, 16)
  expect(visibleFenceAt(terminal, 2)).toBeNull()
  const truncated = await screen(
    literal + "\n" + Array.from({ length: 10 }, (_, i) => "tail " + i).join("\n"),
    60,
    6,
  )
  expect(visibleFenceAt(truncated, truncated.buffer.active.viewportY)).toBeNull()
})
it("does not offer a block in alternate screen or when selecting", async () => {
  const terminal = await screen("\x1b[?1049h" + literal)
  expect(terminal.buffer.active.type).toBe("alternate")
  expect(visibleFenceAt(terminal, 1)).toBeNull()
  const normal = await screen(literal)
  vi.spyOn(normal, "hasSelection").mockReturnValue(true)
  expect(visibleFenceAt(normal, 1)).toBeNull()
})
it("bounds the viewport and refuses oversized source without Markdown parsing", async () => {
  const terminal = await screen(literal, 600, 60)
  expect(visibleFenceAt(terminal, 1)).toBeNull()
  const small = await screen(literal)
  const hit = visibleFenceAt(small, 1)!
  const parser = vi.spyOn(marked, "lexer")
  try {
    expect(savedBlockSource("x".repeat(131_073) + literal, null).matches(hit)).toBe(false)
    expect(parser).not.toHaveBeenCalled()
  } finally {
    parser.mockRestore()
  }
})

it.each([
  ["concealed body", "", "```txt", "show \x1b[8mHIDDEN\x1b[28m ok", "```", "show HIDDEN ok"],
  ["concealed opening", "", "\x1b[8m```txt\x1b[28m", "body", "```", "body"],
  ["concealed closing", "", "```txt", "body", "\x1b[8m```\x1b[28m", "body"],
  ["blink", "", "```txt", "\x1b[5mhidden\x1b[25m", "```", "hidden"],
  ["equal RGB", "", "```txt", "\x1b[38;2;1;2;3;48;2;1;2;3mhidden\x1b[0m", "```", "hidden"],
  ["OSC 10 default equal", "\x1b]10;#000000\x07", "```txt", "hidden", "```", "hidden"],
  ["OSC 11 default equal", "\x1b]11;#ffffff\x07", "```txt", "hidden", "```", "hidden"],
  [
    "OSC 4 ANSI equal",
    "\x1b]4;1;#112233\x07\x1b]4;2;#112233\x07",
    "```txt",
    "\x1b[31;42mhidden\x1b[0m",
    "```",
    "hidden",
  ],
  [
    "bold palette promotion",
    "\x1b]4;9;#112233\x07\x1b]4;2;#112233\x07",
    "```txt",
    "\x1b[1;31;42mhidden\x1b[0m",
    "```",
    "hidden",
  ],
  [
    "inverse bold palette promotion",
    "\x1b]4;1;#112233\x07\x1b]4;10;#112233\x07",
    "```txt",
    "\x1b[1;7;31;42mhidden\x1b[0m",
    "```",
    "hidden",
  ],
  [
    "ANSI foreground vs default background",
    "\x1b]4;1;#000000\x07",
    "```txt",
    "\x1b[31mhidden\x1b[0m",
    "```",
    "hidden",
  ],
  [
    "inverse default vs RGB",
    "",
    "```txt",
    "\x1b[7;48;2;255;255;255mhidden\x1b[0m",
    "```",
    "hidden",
  ],
  ["implicit blank cells", "", "```txt", "a\x1b[5Gb", "```", "a   b"],
])(
  "does not copy invisible or ambiguous cell contents: %s",
  async (_label, palette, open, body, close, sourceBody) => {
    const terminal = await screen(palette + open + "\n" + body + "\n" + close)
    const source = savedBlockSource("```txt\n" + sourceBody + "\n```", null)
    const candidate = visibleFenceAt(terminal, 1)
    expect(candidate && source.matches(candidate)).toBeFalsy()
    expect(candidate).toBeNull()
  },
)

it("accepts ordinary ANSI/truecolor syntax highlighting and valid CJK continuations", async () => {
  const body = "const 文 = '世界'\n"
  const terminal = await screen(
    "```ts\n\x1b[1;32mconst\x1b[0m \x1b[38;2;55;170;230m文\x1b[0m = \x1b[33m'世界'\x1b[0m\n```",
  )
  const candidate = visibleFenceAt(terminal, 1)!
  expect(candidate.body).toBe(body)
  expect(savedBlockSource("```ts\n" + body + "```", null).matches(candidate)).toBe(true)
})

it("uses the current OSC palette, not the initial options, and rejects a formerly valid hit", async () => {
  const terminal = await screen("```txt\n\x1b[31mcolor\x1b[0m\n```")
  const old = visibleFenceAt(terminal, 1)!
  expect(old.body).toBe("color\n")
  await new Promise<void>((resolve) => terminal.write("\x1b]4;1;#000000\x07", resolve))
  expect(visibleFenceAt(terminal, 1)).toBeNull()
  expect(sameVisibleFence(old, visibleFenceAt(terminal, 1))).toBe(false)
})

it("fails closed when the live renderer theme is unavailable", async () => {
  const terminal = new Terminal({ cols: 60, rows: 12 })
  terminals.push(terminal)
  await new Promise<void>((resolve) => terminal.write("```txt\r\nbody\r\n```", resolve))
  expect(visibleFenceAt(terminal, 1)).toBeNull()
})
