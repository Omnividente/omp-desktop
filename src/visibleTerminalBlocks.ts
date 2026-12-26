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
  language: string
  body: string
}

const opening = /^```([a-zA-Z0-9_+#.-]{1,32})$/
const fenceLike = /^ {0,3}(?:`{3,}|~{3,})/
const safeLiteral = (text: string) =>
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
  if (line.isWrapped || line.length !== cols) return null
  const text = line.translateToString(true)
  let safe = true
  let hole = false
  let continuation = false
  let edge = false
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
    if (x === cols - 1) edge = !!chars || width === 0
  }
  if (continuation) safe = false
  return { text, safe, edge }
}

export function visibleFenceAt(terminal: Terminal, hoverRow: number): VisibleFence | null {
  const { rows, cols } = terminal
  const buffer = terminal.buffer.active
  const viewport = buffer.viewportY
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
  // is padded with real trailing spaces, has been reflowed, or is missing.
  const visibleColor = visibleColorCheck(terminal)
  if (!visibleColor) return null
  const workCell = buffer.getNullCell()
  const visible = Array.from({ length: rows }, (_, offset) => {
    const line = buffer.getLine(viewport + offset)
    return line ? projectRow(line, cols, workCell, visibleColor) : null
  })
  const relative = hoverRow - viewport
  const markers = visible.flatMap((row, i) => (row && fenceLike.test(row.text) ? [i] : []))
  // An unmatched or nested-looking marker is ambiguous. Fail closed even
  // if one pair happens to resemble text in the saved answer.
  if (markers.length % 2 !== 0) return null
  const blocks: VisibleFence[] = []
  for (let i = 0; i < markers.length; i += 2) {
    const before = markers[i]
    const after = markers[i + 1]
    const header = opening.exec(visible[before]?.text ?? "")
    if (!header || visible[after]?.text !== "```") return null
    if (!visible[before]?.safe || !visible[after]?.safe) continue
    const literalRows = visible.slice(before + 1, after)
    if (!literalRows.length || literalRows.some((row) => !row || !row.safe || row.edge)) continue
    const body = literalRows.map((row) => row!.text).join("\n") + "\n"
    if (!body.trim() || !safeLiteral(body)) continue
    blocks.push({
      start: viewport + before,
      end: viewport + after,
      viewport,
      rows,
      cols,
      language: header[1],
      body,
    })
  }
  const candidate = blocks.find(
    (block) => relative >= block.start - viewport && relative <= block.end - viewport,
  )
  if (
    !candidate ||
    blocks.filter((block) => block.language === candidate.language && block.body === candidate.body)
      .length !== 1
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
    a.language === b.language &&
    a.body === b.body
  )
}
