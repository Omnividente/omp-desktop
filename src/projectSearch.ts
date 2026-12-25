import type { WorkspaceSummary } from "./types"
import { overviewLiteralPath } from "./uiUtils"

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
    // A quoted path selects a specific folder, including on case-sensitive NTFS.
    const key = overviewLiteralPath(quoted, platform)
    return ({ path }) => key !== null && overviewLiteralPath(path, platform) === key
  }

  const term = fold(trimmed)
  const pathTerm = windows ? windowsSlashes(term) : term
  return ({ name, path }) => {
    if (fold(name).includes(term)) return true
    const candidate = fold(path)
    return (windows ? windowsSlashes(candidate) : candidate).includes(pathTerm)
  }
}
