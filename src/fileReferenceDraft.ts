export const MAX_REFERENCE_FILES = 16
const MAX_DRAFT_LENGTH = 8192

type DraftResult =
  { text: string } | { error: "tooMany" | "unsupportedPath" | "notProjectRelative" }

function isSupportedAbsolutePath(path: string, platform: string) {
  const absoluteFile =
    platform === "windows"
      ? /^[A-Za-z]:[\\/][^:]+$/.test(path) && !/[\\/]$/.test(path)
      : platform === "linux" && /^\/[^/]/.test(path) && !path.endsWith("/") && !path.includes("\\")
  return (
    absoluteFile &&
    path === path.trim() &&
    !/[\u00a0\u2000-\u200a\u202f\u205f\u3000\ufffd\p{Cc}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/u.test(
      path,
    )
  )
}

function asProjectRelative(path: string, root: string, platform: string) {
  const toSlashes = (value: string) =>
    platform === "windows" ? value.replaceAll("\\", "/") : value
  const base = toSlashes(root)
  const absolute = toSlashes(path)
  const prefix = base.endsWith("/") ? base : base + "/"
  // Match exact case even on Windows: individual directories can be case-sensitive.
  // Refuse dot segments and repeated separators rather than normalizing a path.
  const segments = absolute.slice(platform === "windows" ? 3 : 1).split("/")
  if (
    !absolute.startsWith(prefix) ||
    segments.some(
      (segment) =>
        !segment ||
        segment === "." ||
        segment === ".." ||
        (platform === "windows" && /[. ]$/.test(segment)),
    )
  ) {
    return null
  }
  return "./" + absolute.slice(prefix.length)
}

// Oh My Pi v19.3 accepts single/double quoted @mentions and strips outer
// whitespace. Its read-path resolver also normalizes certain Unicode spaces.
// Do not escape or normalize: that could produce a reference to a different file.
export function makeFileReferenceDraft(
  paths: string[],
  platform: string,
  projectRoot?: string,
): DraftResult {
  const unique = [...new Set(paths)]
  if (unique.length > MAX_REFERENCE_FILES) return { error: "tooMany" }

  const mentions: string[] = []
  for (const absolute of unique) {
    if (!isSupportedAbsolutePath(absolute, platform)) return { error: "unsupportedPath" }
    const path =
      projectRoot === undefined ? absolute : asProjectRelative(absolute, projectRoot, platform)
    if (path === null) return { error: "notProjectRelative" }
    const quote = !path.includes('"') ? '"' : !path.includes("'") ? "'" : null
    if (quote === null) return { error: "unsupportedPath" }
    mentions.push(`@${quote}${path}${quote}`)
  }
  // One line, so even a terminal without bracketed paste cannot interpret
  // embedded line breaks as submission. There is no terminal write here.
  const text = mentions.join(" ")
  return text.length > MAX_DRAFT_LENGTH ? { error: "tooMany" } : { text }
}
