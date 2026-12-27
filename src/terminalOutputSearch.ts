import type { IBuffer, IBufferLine, Terminal } from "@xterm/xterm"
import { visibleColorCheck } from "./terminalVisibleColors"

export const TERMINAL_OUTPUT_QUERY_LIMIT = 128
export const TERMINAL_OUTPUT_ROW_LIMIT = 256
export const TERMINAL_OUTPUT_TAB_LIMIT = 12
const COLUMN_LIMIT = 512
const ROW_TEXT_LIMIT = 16_384
const BUFFER_TEXT_LIMIT = 128 * 1024

type BufferView = Pick<IBuffer, "length" | "getLine">
type RowMatcher = (line: IBufferLine, textUnits: number) => boolean

// Acquire the live palette once per explicit page or verification, never from
// initial theme options. Each contiguous run is normalized independently: a
// hidden cell is a boundary, not text or a space connecting its neighbours.
export function renderedOutputMatcher(
  terminal: Terminal,
  cols: number,
  needle: string,
  language: string,
): RowMatcher | null {
  const visible = visibleColorCheck(terminal)
  if (!visible) return null
  const work = terminal.buffer.active.getNullCell()
  const defaultContrast = visible(work)
  const plainCase = language === "en" || language === "ru" || language === "zh"
  const matches = (s: string) =>
    (plainCase && /^[ -~]*$/.test(s)
      ? s.toLowerCase()
      : s.normalize("NFC").toLocaleLowerCase(language)
    ).includes(needle)
  return (line, textUnits) => {
    let run = ""
    let remaining = textUnits
    // xterm trims unoccupied trailing cells. Its translated length is solely
    // a traversal bound: raw characters never enter normalization or matching.
    for (let x = 0; remaining > 0 && x < Math.min(line.length, cols); x++) {
      const cell = line.getCell(x, work)
      if (!cell) return false
      const w = cell.getWidth()
      const chars = cell.getChars()
      remaining -= chars.length || 1
      const code = chars.charCodeAt(0)
      const simple = !chars || (chars.length === 1 && code >= 32 && code <= 126)
      const defaultStyle =
        defaultContrast &&
        cell.isFgDefault() &&
        cell.isBgDefault() &&
        !cell.isInvisible() &&
        !cell.isBlink() &&
        !cell.isDim()
      let ok =
        (w === 1 || w === 2) &&
        (defaultStyle || visible(cell)) &&
        (simple || !/[\p{C}\p{Zl}\p{Zp}]/u.test(chars))
      if (w === 2) {
        const trail = x + 1 < cols && x + 1 < line.length ? line.getCell(x + 1, work) : undefined
        if (!trail || trail.getWidth() !== 0 || trail.getChars()) ok = false
        else x++
      }
      if (!ok) {
        if (run && matches(run)) return true
        run = ""
      } else {
        run += chars || " "
      }
    }
    return !!run && matches(run)
  }
}

// A receipt carries no terminal text. Continuations and selection remain
// bound to the exact display revision in which their row indices were read.
export interface TerminalOutputHit {
  verify: () => boolean
  row: number
  reveal?: () => boolean
}
export type TerminalOutputPage =
  | { status: "unavailable" }
  | { status: "match"; hit: TerminalOutputHit }
  | { status: "none" | "partial"; older?: () => TerminalOutputPage }
export type TerminalOutputReader = (needle: string, language: string) => TerminalOutputPage

export function terminalOutputNeedle(query: string, language: string): string {
  return query.length <= TERMINAL_OUTPUT_QUERY_LIMIT
    ? query.trim().normalize("NFC").toLocaleLowerCase(language)
    : ""
}

/** Never join separate display rows or read earlier windows without another action. */
export function findTerminalOutputRow(
  buffer: BufferView,
  cols: number,
  needle: string,
  current: () => boolean,
  prepareVisible: () => RowMatcher | null,
  revealRow?: (index: number) => boolean,
): TerminalOutputPage {
  if (cols <= 0 || cols > COLUMN_LIMIT || !needle) return { status: "unavailable" }
  const hit = (index: number): TerminalOutputPage => {
    const verify = () => {
      if (!current()) return false
      const line = buffer.getLine(index)
      const visible = prepareVisible()
      if (!line || !visible) return false
      const value = line.translateToString(true, 0, cols)
      return value.length <= ROW_TEXT_LIMIT && visible(line, value.length)
    }
    return {
      status: "match",
      hit: {
        row: index + 1,
        verify,
        reveal: revealRow ? () => verify() && revealRow(index) : undefined,
      },
    }
  }
  const page = (end: number): TerminalOutputPage => {
    if (!current()) return { status: "unavailable" }
    const visible = prepareVisible()
    if (!visible) return { status: "unavailable" }
    let partial = false
    let remaining = BUFFER_TEXT_LIMIT
    const start = Math.max(0, end - TERMINAL_OUTPUT_ROW_LIMIT)
    for (let index = end - 1; index >= start; index--) {
      const line = buffer.getLine(index)
      if (!line) {
        partial = true
        continue
      }
      const row = line.translateToString(true, 0, cols)
      if (row.length > ROW_TEXT_LIMIT) {
        partial = true
        continue
      }
      if (row.length > remaining) {
        // This valid row didn't fit *this* click. The next click starts on it,
        // rather than skipping to the previous 256-row boundary.
        return { status: partial ? "partial" : "none", older: () => page(index + 1) }
      }
      remaining -= row.length
      if (visible(line, row.length)) return hit(index)
    }
    return {
      status: partial ? "partial" : "none",
      older: start > 0 ? () => page(start) : undefined,
    }
  }
  return page(buffer.length)
}

type Job = { id: string; older?: () => TerminalOutputPage }
interface OutputProgress {
  matches: Map<string, TerminalOutputHit>
  partial: Set<string>
  jobs: Job[]
  checked: number
  unavailable: number
  omitted: number
}

export function searchOpenTerminalOutput(
  ids: readonly string[],
  activeId: string | null,
  needle: string,
  language: string,
  read: (id: string, needle: string, language: string) => TerminalOutputPage,
  previous?: OutputProgress,
): OutputProgress {
  // Recent rows in *every* eligible tab precede older windows. One explicit
  // action does at most the original 12 x 256 rows, even with one huge tab.
  const ordered = previous ? [] : ids.filter((id) => id !== activeId).reverse()
  if (!previous && activeId && ids.includes(activeId)) ordered.unshift(activeId)
  const pending = previous?.jobs ?? ordered.map((id): Job => ({ id }))
  const batch = pending.slice(0, TERMINAL_OUTPUT_TAB_LIMIT)
  const jobs = pending.slice(batch.length)
  const matches = new Map(previous?.matches)
  const partial = new Set(previous?.partial)
  let omitted = previous?.omitted ?? ids.length
  for (const job of batch) {
    const result = job.older ? job.older() : read(job.id, needle, language)
    if (!job.older) omitted--
    if (result.status === "match") {
      matches.set(job.id, result.hit)
      partial.delete(job.id)
    } else {
      if (result.status !== "none") partial.add(job.id)
      if ("older" in result && result.older) jobs.push({ id: job.id, older: result.older })
    }
  }
  return {
    matches,
    partial,
    jobs,
    checked: ids.length - omitted - partial.size,
    unavailable: partial.size,
    omitted,
  }
}
