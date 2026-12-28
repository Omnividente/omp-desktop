import { t, type Lang } from "./i18n"
import type { SessionSummary } from "./types"

// These are text budgets, not screen geometry guarantees. Allow roughly four
// times a typical 260-unit Windows path without silently shortening a target.
export const DELETION_PATH_DISPLAY_LIMIT = 1024
const TITLE_DISPLAY_LIMIT = 96
const FOLDER_DISPLAY_LIMIT = 160
const DATE_DISPLAY_LIMIT = 48

// A display-only representation: it can never replace the literal IPC path.
// Include all default-ignorable code points, even when they are not Cc/Cf
// (e.g. variation selectors), and lone UTF-16 surrogates.
const special = /[\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}]/u

function encoded(value: string, escape: boolean): string {
  if (!escape) return value
  return Array.from(value, (character) => {
    if (character === "\\" || character === '"') return "\\" + character
    if (special.test(character)) {
      return "\\u{" + character.codePointAt(0)!.toString(16).padStart(4, "0") + "}"
    }
    return character
  }).join("")
}

function exactPath(value: string, language: Lang) {
  if (!value || value.length > DELETION_PATH_DISPLAY_LIMIT) return null
  const escape = special.test(value)
  const display = escape ? '"' + encoded(value, true) + '"' : value
  if (display.length > DELETION_PATH_DISPLAY_LIMIT) return null
  // Distinguish the escaping mode as well as quoting/escaping its contents:
  // a literal backslash sequence can otherwise look like an escaped code point.
  const label =
    t(language, "sessionDetailsFile") +
    (escape ? " (" + t(language, "deleteSessionEscaped") + ")" : "")
  return { label, value: display }
}

function completePrefix(value: string, limit: number): string {
  const end = Math.min(value.length, limit + 2)
  const last = value.charCodeAt(end - 1)
  const next = value.charCodeAt(end)
  return value.slice(
    0,
    last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff ? end - 1 : end,
  )
}

function metadata(value: string, limit: number, language: Lang): string {
  if (!value) return t(language, "sessionDetailsMissing")
  const prefix = completePrefix(value, limit)
  const escape = special.test(prefix)
  const wrap = (text: string) => (escape ? '"' + text + '"' : text)
  const suffix = escape ? " (" + t(language, "deleteSessionEscaped") + ")" : ""
  if (prefix.length === value.length && wrap(encoded(prefix, escape)).length <= limit) {
    return wrap(encoded(prefix, escape)) + suffix
  }
  // Inspect only a bounded prefix. Drop the last grapheme at an artificial
  // source boundary, since additional code points might have continued it.
  // Never split surrogate pairs, combining clusters or encoded escape tokens.
  if (typeof Intl.Segmenter !== "function") return "…"
  const pieces = [...new Intl.Segmenter(language, { granularity: "grapheme" }).segment(prefix)]
  if (prefix.length !== value.length) pieces.pop()
  const capacity = limit - (escape ? 2 : 0) - 1
  let body = ""
  for (const { segment } of pieces) {
    const next = encoded(segment, escape)
    if (body.length + next.length > capacity) break
    body += next
  }
  return wrap(body) + "…" + suffix
}

export function prepareSessionDeletionConfirmation(
  session: Pick<SessionSummary, "filePath" | "cwd" | "title" | "createdAt">,
  language: Lang,
) {
  const path = exactPath(session.filePath, language)
  if (path === null) return null
  const title = metadata(session.title, TITLE_DISPLAY_LIMIT, language)
  const folder =
    t(language, "sessionDetailsWorkspace") +
    ": " +
    metadata(session.cwd, FOLDER_DISPLAY_LIMIT, language)
  const created =
    t(language, "sessionDetailsCreated") +
    ": " +
    metadata(session.createdAt, DATE_DISPLAY_LIMIT, language)
  const warning = t(language, "deleteSessionConfirm").replace("{title}", () => title)
  const withWarning = (message: string) =>
    [path.label + ": " + path.value, "", message, "", folder, created].join("\n")
  return {
    path,
    warning,
    folder,
    created,
    message: withWarning(warning),
    withWarning,
  }
}
