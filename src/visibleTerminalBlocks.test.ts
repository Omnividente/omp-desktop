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
it("refuses an ambiguous exact-width wrap and offscreen blocks without a visible delimiter", async () => {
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

const longRows = Array.from(
  { length: 34 },
  (_, index) =>
    `  section ${String(index + 1).padStart(2, "0")}: Привет 世界 / exact ${index * index + 17}`,
)
const longBody = `${longRows.join("\n")}\n`
const longSource = `\`\`\`text\n${longBody}\`\`\``

it("binds a visible opening and a visible closing to the whole exact saved source, not a terminal scrape", async () => {
  const terminal = await screen(longSource, 70, 18)
  const source = savedBlockSource(longSource, null)
  terminal.scrollToTop()
  const prefix = visibleFenceAt(terminal, 4)!
  expect(prefix).toMatchObject({ boundary: "opening", language: "text", start: 0 })
  expect(prefix.body).toBe(`${longRows.slice(0, 16).join("\n")}\n`)
  expect(source.bodyFor(prefix)).toBe(longBody)
  expect(visibleFenceAt(terminal, 17)).toBeNull() // no proof of the final visible logical row's end
  terminal.scrollToLine(9)
  expect(visibleFenceAt(terminal, 13)).toBeNull() // no literal delimiter on screen
  terminal.scrollToBottom()
  const suffix = visibleFenceAt(terminal, terminal.buffer.active.viewportY + 2)!
  expect(suffix.boundary).toBe("closing")
  expect(suffix.language).toBeNull()
  expect(longBody.endsWith(suffix.body)).toBe(true)
  expect(suffix.body.length).toBeLessThan(longBody.length)
  expect(source.bodyFor(suffix)).toBe(longBody)
  expect(sameVisibleFence(prefix, suffix)).toBe(false)
})

it("reassembles actual full-cell soft wraps in the visible prefix and refuses manual wraps", async () => {
  const url = `  URL: https://example.invalid/${"literal-path-".repeat(15)}tail`
  const body = `${[...longRows.slice(0, 2), url, ...longRows.slice(2)].join("\n")}\n`
  const markdown = `\`\`\`text\n${body}\`\`\``
  const terminal = await screen(markdown, 70, 18)
  terminal.scrollToTop()
  expect(terminal.buffer.active.getLine(4)?.isWrapped).toBe(true)
  const prefix = visibleFenceAt(terminal, 5)!
  expect(prefix.boundary).toBe("opening")
  expect(prefix.body).toContain(`${url}\n`)
  expect(savedBlockSource(markdown, null).bodyFor(prefix)).toBe(body)
  const manual = await screen(
    markdown.replace(url, `${url.slice(0, 65)}\n${url.slice(65)}`),
    70,
    18,
  )
  manual.scrollToTop()
  const hit = visibleFenceAt(manual, 5)
  expect(hit && savedBlockSource(markdown, null).bodyFor(hit)).toBeFalsy()
})

it("can match a complete visible block containing an exact soft-wrapped logical line", async () => {
  const body = `line ${"x".repeat(122)} Привет 世界\nlast\n`
  const markdown = `\`\`\`text\n${body}\`\`\``
  const terminal = await screen(markdown, 70, 18)
  const hit = visibleFenceAt(terminal, 2)!
  expect(hit.boundary).toBe("complete")
  expect(hit.body).toBe(body)
  expect(savedBlockSource(markdown, null).bodyFor(hit)).toBe(body)
})

it.each([
  ["same source repeated", longSource + "\n\n" + longSource],
  [
    "another source block with same prefix and different unseen suffix",
    longSource + `\n\n\`\`\`text\n${longRows.slice(0, 20).join("\n")}\nother tail\n\`\`\``,
  ],
  ["matching fragment only inside another block", `\`\`\`text\nother line\n${longBody}\`\`\``],
  ["unclosed source fence", longSource.slice(0, -3)],
  ["another language", longSource.replace("```text", "```js")],
  ["concealed source format", longSource.replace("section 33", "section\u200b33")],
  ["unseen trailing spaces", longSource.replace("exact 1041", "exact 1041  ")],
  ["repeat inside one source block", `\`\`\`text\n${longBody}${longBody}\`\`\``],
  ["nonliteral source fence", longSource.replace(/^```text/, "~~~~text").replace(/```$/, "~~~~")],
  ["wrong visible prefix", longSource.replace("section 05", "changed 05")],
])(
  "does not infer an ambiguous or incomplete whole source from a visible prefix: %s",
  async (_label, markdown) => {
    const terminal = await screen(longSource, 70, 18)
    terminal.scrollToTop()
    const prefix = visibleFenceAt(terminal, 4)!
    expect(prefix.boundary).toBe("opening")
    expect(savedBlockSource(markdown, null).bodyFor(prefix)).toBeNull()
  },
)

it("does not infer a unique suffix when another language or internal block repeats it", async () => {
  const terminal = await screen(longSource, 70, 18)
  const suffix = visibleFenceAt(terminal, terminal.buffer.active.viewportY + 2)!
  expect(suffix.boundary).toBe("closing")
  const other = `\n\n\`\`\`js\nother\n${suffix.body}\`\`\``
  expect(savedBlockSource(longSource + other, null).bodyFor(suffix)).toBeNull()
})

it.each([
  ["concealed visible body", longSource.replace("section 05", "\x1b[8msection 05\x1b[28m")],
  ["concealed visible fence", longSource.replace("```text", "\x1b[8m```text\x1b[28m")],
  [
    "zero contrast visible body",
    longSource.replace("section 05", "\x1b[38;2;1;2;3;48;2;1;2;3msection 05\x1b[0m"),
  ],
  ["visible unsafe trailing spaces", longSource.replace("exact 33\n", "exact 33  \n")],
  [
    "visible wide glyph gap at wrap boundary",
    `\`\`\`text\n${"a".repeat(69)}世界\n${longBody}\`\`\``,
  ],
])("rejects unsafe projected cells of a partial block: %s", async (_label, output) => {
  const terminal = await screen(output, 70, 18)
  terminal.scrollToTop()
  expect(visibleFenceAt(terminal, 4)).toBeNull()
})

it("does not copy from an opening that is incomplete at the live buffer end or a one-row fragment", async () => {
  const terminal = await screen(`\`\`\`text\n${longRows.slice(0, 9).join("\n")}`, 70, 18)
  expect(visibleFenceAt(terminal, 4)).toBeNull()
  const tiny = await screen(longSource, 70, 3)
  tiny.scrollToTop()
  expect(visibleFenceAt(tiny, 1)).toBeNull()
})

it("uses a complete visible suffix after a safely clipped soft-wrapped first row", async () => {
  const url = `  URL: https://example.invalid/${"literal-path-".repeat(15)}tail`
  const body = `${[...longRows.slice(0, 8), url, ...longRows.slice(8, 15)].join("\n")}\n`
  const markdown = `\`\`\`text\n${body}\`\`\``
  const terminal = await screen(
    markdown + "\n" + Array.from({ length: 20 }, (_, i) => `later ${i}`).join("\n"),
    70,
    18,
  )
  terminal.scrollToLine(10)
  const viewport = terminal.buffer.active.viewportY
  expect(terminal.buffer.active.getLine(viewport)?.isWrapped).toBe(true)
  const suffix = visibleFenceAt(terminal, viewport + 5)!
  expect(suffix.boundary).toBe("closing")
  expect(suffix.start).toBeGreaterThan(viewport)
  expect(visibleFenceAt(terminal, viewport)).toBeNull()
  expect(savedBlockSource(markdown, null).bodyFor(suffix)).toBe(body)
})

it("rejects contradictory visible characters in the final clipped opening row", async () => {
  const terminal = await screen(longSource, 70, 18)
  terminal.scrollToTop()
  const clean = visibleFenceAt(terminal, 4)!
  expect(clean.clippedEnd).toEqual({ text: longRows[16], atEdge: false })
  const changed = await screen(longSource.replace("section 17", "changed 17"), 70, 18)
  changed.scrollToTop()
  const contradictory = visibleFenceAt(changed, 4)!
  expect(contradictory.body).toBe(clean.body)
  expect(contradictory.clippedEnd?.text).toContain("changed 17")
  expect(sameVisibleFence(clean, contradictory)).toBe(false)
  expect(savedBlockSource(longSource, null).bodyFor(contradictory)).toBeNull()
})

it("matches visible edge characters of an opening whose last logical row continues offscreen", async () => {
  const url = `  URL: https://example.invalid/${"literal-path-".repeat(15)}tail`
  const body = `${[...longRows.slice(0, 16), url, ...longRows.slice(16)].join("\n")}\n`
  const markdown = `\`\`\`text\n${body}\`\`\``
  const terminal = await screen(markdown, 70, 18)
  terminal.scrollToTop()
  const clean = visibleFenceAt(terminal, 4)!
  expect(clean.clippedEnd).toEqual({ text: url.slice(0, 70), atEdge: true })
  expect(savedBlockSource(markdown, null).bodyFor(clean)).toBe(body)
  const changed = await screen(
    markdown.replace(url, url.slice(0, 64) + "CHANGE" + url.slice(70)),
    70,
    18,
  )
  changed.scrollToTop()
  const contradictory = visibleFenceAt(changed, 4)!
  expect(contradictory.body).toBe(clean.body)
  expect(sameVisibleFence(clean, contradictory)).toBe(false)
  expect(savedBlockSource(markdown, null).bodyFor(contradictory)).toBeNull()
})

it("rejects contradictory visible continuation characters in a clipped closing fragment", async () => {
  const url = `  URL: https://example.invalid/${"literal-path-".repeat(15)}tail`
  const body = `${[...longRows.slice(0, 8), url, ...longRows.slice(8, 15)].join("\n")}\n`
  const markdown = `\`\`\`text\n${body}\`\`\``
  const later = "\n" + Array.from({ length: 20 }, (_, i) => `later ${i}`).join("\n")
  const terminal = await screen(markdown + later, 70, 18)
  terminal.scrollToLine(10)
  const clean = visibleFenceAt(terminal, terminal.buffer.active.viewportY + 5)!
  expect(clean.clippedStart).toBe(url.slice(70))
  const changed = await screen(
    markdown.replace(url, url.slice(0, 75) + "XXXXX" + url.slice(80)) + later,
    70,
    18,
  )
  changed.scrollToLine(10)
  const contradictory = visibleFenceAt(changed, changed.buffer.active.viewportY + 5)!
  expect(contradictory.body).toBe(clean.body)
  expect(contradictory.clippedStart).toContain("XXXXX")
  expect(sameVisibleFence(clean, contradictory)).toBe(false)
  expect(savedBlockSource(markdown, null).bodyFor(contradictory)).toBeNull()
})
