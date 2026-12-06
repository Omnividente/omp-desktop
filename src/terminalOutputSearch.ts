import type { IBuffer } from "@xterm/xterm"

export const TERMINAL_OUTPUT_QUERY_LIMIT = 128
export const TERMINAL_OUTPUT_ROW_LIMIT = 256
export const TERMINAL_OUTPUT_TAB_LIMIT = 12
const COLUMN_LIMIT = 512
const ROW_TEXT_LIMIT = 16_384
const BUFFER_TEXT_LIMIT = 128 * 1024

export type TerminalOutputMatch = "match" | "none" | "unavailable"
export type TerminalOutputReader = (needle: string, language: string) => TerminalOutputMatch

export function terminalOutputNeedle(query: string, language: string): string {
  return query.length <= TERMINAL_OUTPUT_QUERY_LIMIT
    ? query.trim().normalize("NFC").toLocaleLowerCase(language)
    : ""
}

/** A read-only check of the rendered buffer. Never join separate display rows. */
export function findTerminalOutputRow(
  buffer: Pick<IBuffer, "length" | "getLine">,
  cols: number,
  needle: string,
  language: string,
): TerminalOutputMatch {
  if (cols <= 0 || cols > COLUMN_LIMIT || !needle) return "unavailable"
  let incomplete = false
  let remaining = BUFFER_TEXT_LIMIT
  for (
    let index = buffer.length - 1;
    index >= Math.max(0, buffer.length - TERMINAL_OUTPUT_ROW_LIMIT);
    index--
  ) {
    const row = buffer.getLine(index)?.translateToString(true, 0, cols)
    if (row === undefined || row.length > ROW_TEXT_LIMIT) {
      incomplete = true
      continue
    }
    remaining -= row.length
    if (remaining < 0) return "unavailable"
    if (row.normalize("NFC").toLocaleLowerCase(language).includes(needle)) return "match"
  }
  return incomplete ? "unavailable" : "none"
}

export function searchOpenTerminalOutput(
  ids: readonly string[],
  activeId: string | null,
  needle: string,
  language: string,
  read: (id: string, needle: string, language: string) => TerminalOutputMatch,
) {
  // Ordered like the tab strip; prioritize the current terminal and tabs nearest its new-tab end.
  const chosen = ids.slice(-TERMINAL_OUTPUT_TAB_LIMIT).reverse()
  if (activeId && ids.includes(activeId)) {
    const index = chosen.indexOf(activeId)
    if (index >= 0) chosen.splice(index, 1)
    chosen.unshift(activeId)
    if (chosen.length > TERMINAL_OUTPUT_TAB_LIMIT) chosen.pop()
  }
  const matches = new Set<string>()
  let unavailable = 0
  for (const id of chosen) {
    const result = read(id, needle, language)
    if (result === "match") matches.add(id)
    if (result === "unavailable") unavailable++
  }
  return {
    matches,
    checked: chosen.length - unavailable,
    unavailable,
    omitted: ids.length - chosen.length,
  }
}
