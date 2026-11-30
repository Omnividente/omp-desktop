export const MAX_REFERENCE_FILES = 16
const MAX_DRAFT_LENGTH = 8192

type DraftResult = { text: string } | { error: "tooMany" | "unsupportedPath" }

// Oh My Pi v19.3 accepts single/double quoted @mentions and strips outer
// whitespace. Its read-path resolver also normalizes certain Unicode spaces.
// Do not escape or normalize: that could produce a reference to a different file.
export function makeFileReferenceDraft(paths: string[], platform: string): DraftResult {
  const unique = [...new Set(paths)]
  if (unique.length > MAX_REFERENCE_FILES) return { error: "tooMany" }

  const mentions: string[] = []
  for (const path of unique) {
    const windows = platform === "windows"
    const absoluteFile = windows
      ? /^[A-Za-z]:[\\/][^:]+$/.test(path) && !/[\\/]$/.test(path)
      : platform === "linux" && /^\/[^/]/.test(path) && !path.endsWith("/") && !path.includes("\\")
    if (
      !absoluteFile ||
      path !== path.trim() ||
      /[\u00a0\u2000-\u200a\u202f\u205f\u3000\ufffd\p{Cc}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/u.test(
        path,
      )
    ) {
      return { error: "unsupportedPath" }
    }
    const quote = !path.includes('"') ? '"' : !path.includes("'") ? "'" : null
    if (quote === null) return { error: "unsupportedPath" }
    mentions.push(`@${quote}${path}${quote}`)
  }
  // One line, so even a terminal without bracketed paste cannot interpret
  // embedded line breaks as submission. There is no terminal write here.
  const text = mentions.join(" ")
  return text.length > MAX_DRAFT_LENGTH ? { error: "tooMany" } : { text }
}
