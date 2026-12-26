import type { IBufferCell, IBufferLine, Terminal } from "@xterm/xterm"
import { visibleColorCheck } from "./terminalVisibleColors"

// Bounds cover only one visible viewport, never scrollback or the whole output.
export const MAX_VISIBLE_BLOCK_CELL_VISITS = 32_768
export const MAX_HOVER_MARKDOWN_LENGTH = 131_072

export interface VisibleFence {
  start: number
  end: number
  viewport: number
  rows: number
  cols: number
  bufferLength: number
  boundary: "complete" | "opening" | "closing"
  language: string | null
  /** Exact visible logical rows, not a reconstruction of offscreen source. */
  body: string
  /** Visible pieces of clipped logical rows, used for consistency only. */
  clippedStart: string | null
  clippedEnd: { text: string; atEdge: boolean } | null
  anchors: { row: number; columns: number }[]
}

const opening = /^```([a-zA-Z0-9_+#.-]{1,32})$/
const fenceLike = /^ {0,3}(?:`{3,}|~{3,})/
export const safeLiteral = (text: string) =>
  // Whitespace other than normal spaces and LF, controls, hidden formatting,
  // and trailing spaces cannot establish a literal source match.
  !/[\p{C}\p{Z}]/u.test(text.replace(/[ \n]/g, "")) && !/ +(?:\n|$)/.test(text)

function projectRow(
  line: IBufferLine,
  cols: number,
  workCell: IBufferCell,
  visibleColor: (cell: IBufferCell) => boolean,
) {
  // Retain the raw text for identifying ambiguous delimiters, but never offer
  // a payload from a row whose actual cell presentation cannot be established.
  if (line.length !== cols) return null
  const text = line.translateToString(true)
  let safe = true
  let hole = false
  let continuation = false
  let edge = false
  let occupied = 0
  for (let x = 0; x < cols; x++) {
    const cell = line.getCell(x, workCell)
    if (!cell) return null
    const chars = cell.getChars()
    const width = cell.getWidth()
    if (cell.isInvisible() || cell.isBlink()) safe = false
    if (width === 0) {
      // Normal wide-glyph continuation is empty; a stray zero-width cell is
      // not evidence for source characters or a space.
      if (!continuation || chars) safe = false
      continuation = false
    } else {
      if (continuation || (width !== 1 && width !== 2)) safe = false
      continuation = width === 2
      if (chars) {
        if (hole || /^\p{M}/u.test(chars) || !visibleColor(cell)) safe = false
      } else {
        if (width !== 1) safe = false
        hole = true
      }
    }
    if (chars || width === 0) occupied = x + 1
    if (x === cols - 1) edge = !!chars || width === 0
  }
  if (continuation) safe = false
  return { text, safe, edge, occupied, wrapped: line.isWrapped }
}

type ProjectedRow = NonNullable<ReturnType<typeof projectRow>>

// Only xterm's actual soft-wrap continuations may be joined. A full preceding
// physical row is required: a gap from a wide glyph at the edge, a stray cell,
// an invisible character or a manually wrapped line is never guessed away.
function logicalBody(
  visible: (ProjectedRow | null)[],
  from: number,
  to: number,
  closingVisible: boolean,
) {
  const logical: { text: string; end: number }[] = []
  let current: { text: string; end: number } | null = null
  let previous: ProjectedRow | null = null
  for (let i = from; i < to; i++) {
    const row = visible[i]
    if (!row?.safe) return null
    if (row.wrapped) {
      if (!current || !previous?.edge) return null
      current.text += row.text
      current.end = i
    } else {
      if (current) {
        if (previous?.edge) return null
        logical.push(current)
      }
      current = { text: row.text, end: i }
    }
    previous = row
  }
  if (closingVisible && current) {
    if (previous?.edge) return null
    logical.push(current)
  }
  // When the closer is offscreen, the final physical/logical row can have an
  // unseen continuation. Only retain logical rows whose end is established by
  // the next unwrapped visible row; do not read outside the viewport.
  const body = logical.map((line) => line.text).join("\n") + "\n"
  const last = logical.at(-1)?.end
  if (last === undefined || !body.trim() || !safeLiteral(body)) return null
  return {
    body,
    last,
    nonblank: logical.filter((line) => line.text.trim()).length,
    clippedEnd:
      !closingVisible && current ? { text: current.text, atEdge: !!previous?.edge } : null,
  }
}

export function containsLineFragment(body: string, fragment: string) {
  for (let at = body.indexOf(fragment); at !== -1; at = body.indexOf(fragment, at + 1)) {
    if (at === 0 || body[at - 1] === "\n") return true
  }
  return false
}

export function visibleFenceAt(terminal: Terminal, hoverRow: number): VisibleFence | null {
  const { rows, cols } = terminal
  const buffer = terminal.buffer.active
  const viewport = buffer.viewportY
  const bufferLength = buffer.length
  if (
    buffer.type !== "normal" ||
    terminal.modes.mouseTrackingMode !== "none" ||
    terminal.hasSelection() ||
    rows * cols > MAX_VISIBLE_BLOCK_CELL_VISITS ||
    cols < 12 ||
    hoverRow < viewport ||
    hoverRow >= viewport + rows
  )
    return null

  // Read only rows currently on screen. Reject, rather than trim, a row that
  // is padded with real trailing spaces, has ambiguous cells, or is missing.
  const visibleColor = visibleColorCheck(terminal)
  if (!visibleColor) return null
  const workCell = buffer.getNullCell()
  const visible = Array.from({ length: rows }, (_, offset) => {
    const line = buffer.getLine(viewport + offset)
    return line ? projectRow(line, cols, workCell, visibleColor) : null
  })
  const relative = hoverRow - viewport
  const markers = visible.flatMap((row, i) =>
    row && !row.wrapped && fenceLike.test(row.text) ? [i] : [],
  )
  const blocks: VisibleFence[] = []
  const add = (
    before: number,
    after: number,
    boundary: VisibleFence["boundary"],
    language: string | null,
  ) => {
    if (
      (boundary !== "closing" && (!visible[before]?.safe || visible[before + 1]?.wrapped)) ||
      (boundary !== "opening" && (!visible[after]?.safe || visible[after + 1]?.wrapped))
    )
      return
    let bodyStart = boundary === "closing" ? before : before + 1
    // The top can cut a logical line. Keep its exact visible suffix as extra
    // evidence; never infer or discard contradictory visible characters.
    let clippedStart: string | null = null
    if (boundary === "closing" && visible[bodyStart]?.wrapped) {
      let previous: ProjectedRow | null = null
      clippedStart = ""
      while (bodyStart < after && visible[bodyStart]?.wrapped) {
        const row = visible[bodyStart]!
        if (!row.safe || (previous && !previous.edge)) return
        clippedStart += row.text
        previous = row
        bodyStart++
      }
      if (!clippedStart || previous?.edge) return
    }
    const literal = logicalBody(
      visible,
      bodyStart,
      boundary === "opening" ? after + 1 : after,
      boundary !== "opening",
    )
    if (!literal || (boundary !== "complete" && literal.nonblank < 2)) return
    const start = boundary === "closing" ? bodyStart : before
    const end = boundary === "opening" ? literal.last : after
    blocks.push({
      start: viewport + start,
      end: viewport + end,
      viewport,
      rows,
      cols,
      bufferLength,
      boundary,
      language,
      body: literal.body,
      clippedStart,
      clippedEnd: literal.clippedEnd,
      anchors: visible.slice(start, end + 1).map((row, index) => ({
        row: viewport + start + index,
        columns: row?.occupied ?? cols,
      })),
    })
  }

  // A single unmatched closer at the top or opener at the bottom is allowed
  // only if there are additional buffer rows in the missing direction. This
  // does not prove what is offscreen; the exact saved source supplies the rest.
  // Other marker sequences fail.
  let index = 0
  if (markers.length && visible[markers[0]]?.text === "```") {
    if (viewport === 0) return null
    add(0, markers[0], "closing", null)
    index = 1
  }
  for (; index < markers.length; index += 2) {
    const before = markers[index]
    const header = opening.exec(visible[before]?.text ?? "")
    if (!header) return null
    const after = markers[index + 1]
    if (after === undefined) {
      if (viewport + rows >= bufferLength) return null
      add(before, rows - 1, "opening", header[1])
    } else {
      if (visible[after]?.text !== "```") return null
      add(before, after, "complete", header[1])
    }
  }
  const candidate = blocks.find(
    (block) => relative >= block.start - viewport && relative <= block.end - viewport,
  )
  if (!candidate) return null
  if (
    blocks.some(
      (block) =>
        block !== candidate &&
        (candidate.boundary === "complete"
          ? block.language === candidate.language && block.body === candidate.body
          : containsLineFragment(block.body, candidate.body)),
    )
  )
    return null
  return candidate
}

export function sameVisibleFence(a: VisibleFence, b: VisibleFence | null) {
  return (
    !!b &&
    a.start === b.start &&
    a.end === b.end &&
    a.viewport === b.viewport &&
    a.rows === b.rows &&
    a.cols === b.cols &&
    a.bufferLength === b.bufferLength &&
    a.boundary === b.boundary &&
    a.language === b.language &&
    a.body === b.body &&
    a.clippedStart === b.clippedStart &&
    a.clippedEnd?.text === b.clippedEnd?.text &&
    a.clippedEnd?.atEdge === b.clippedEnd?.atEdge &&
    a.anchors.length === b.anchors.length &&
    a.anchors.every(
      (anchor, i) => anchor.row === b.anchors[i].row && anchor.columns === b.anchors[i].columns,
    )
  )
}
