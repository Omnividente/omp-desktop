import type { WorkspaceSummary } from "./types"
import { normalizedPath } from "./uiUtils"

const fold = (value: string) => value.normalize("NFC").toLowerCase()
const windowsSlashes = (value: string) => value.replaceAll("\\", "/")
const absoluteWindowsFolder = /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/.?][^\\/]*[\\/][^\\/]+)/i

export function projectSearchMatcher(
  query: string,
  platform: string,
): (project: Pick<WorkspaceSummary, "name" | "path">) => boolean {
  const trimmed = query.trim()
  if (!trimmed) return () => true

  const windows = platform === "windows"
  const quoted = windows ? /^"([^"]+)"$/.exec(trimmed)?.[1] : undefined
  if (quoted && absoluteWindowsFolder.test(quoted)) {
    // Match the backend's lexical path spelling, not NFC search text. Verify
    // both roots before dropping trailing separators so D: never matches D:/.
    const key = normalizedPath(quoted, platform)
    return ({ path }) => absoluteWindowsFolder.test(path) && normalizedPath(path, platform) === key
  }

  const term = fold(trimmed)
  const pathTerm = windows ? windowsSlashes(term) : term
  return ({ name, path }) => {
    if (fold(name).includes(term)) return true
    const candidate = fold(path)
    return (windows ? windowsSlashes(candidate) : candidate).includes(pathTerm)
  }
}
