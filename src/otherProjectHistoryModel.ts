import { type Lang } from "./i18n"
import { localeTag } from "./uiUtils"
import type { SessionSummary, WorkspaceSummary } from "./types"

const MAX_RECENT = 8
export const OTHER_PROJECT_HISTORY_QUERY_LIMIT = 4096

export interface OtherProjectHistoryRow {
  session: SessionSummary
  workspace: WorkspaceSummary
}

function isAbsolutePath(value: string, platform: string): boolean {
  return (
    value.startsWith("/") || (platform === "windows" && /^(?:[a-z]:[\\/]|[\\/]{2})/i.test(value))
  )
}

function pathKey(value: string, platform: string): string {
  // Unlike text search or the legacy workspace key, never fold the spelling of
  // a literal path component (including Unicode). Windows drive syntax and
  // separators can differ in a copied path without changing its identity.
  return platform === "windows"
    ? value.replaceAll("\\", "/").replace(/^[a-z]:/i, (drive) => drive.toLowerCase())
    : value
}

function absolutePathQuery(value: string, platform: string): string | null {
  const raw = value.trimStart()
  // Explorer's Copy as path wraps the literal in quotes. Preserve even trailing
  // spaces inside an unquoted absolute path or inside the quotes.
  const quoted = /^"([\s\S]*)"$/.exec(raw.trimEnd())?.[1]
  const literal = quoted ?? raw
  return isAbsolutePath(literal, platform) ? pathKey(literal, platform) : null
}

function folderKey(value: string): string {
  return value.replace(/\/+$/, "") || "/"
}

export function listOtherProjectHistory(
  sessions: readonly SessionSummary[],
  workspaces: readonly WorkspaceSummary[],
  currentProjectKey: string,
  searchQuery: string,
  lang: Lang,
  platform: string,
): { rows: OtherProjectHistoryRow[]; more: boolean } {
  if (searchQuery.length > OTHER_PROJECT_HISTORY_QUERY_LIMIT) return { rows: [], more: false }
  const locale = localeTag(lang)
  const fold = (value: string) => value.normalize("NFC").toLocaleLowerCase(locale)
  const term = searchQuery.trim()
  const query = fold(term)
  const pathQuery = absolutePathQuery(searchQuery, platform)
  const pathTerm = platform === "windows" ? query.replaceAll("\\", "/") : query
  const visible = new Map<string, WorkspaceSummary | null>()
  for (const workspace of workspaces) {
    visible.set(workspace.key, visible.has(workspace.key) ? null : workspace)
  }
  const counts = new Map<string, number>()
  const fileIdentity = (path: string) =>
    isAbsolutePath(path, platform) ? pathKey(path, platform) : path
  for (const { filePath } of sessions) {
    const key = fileIdentity(filePath)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }

  const exact: OtherProjectHistoryRow[] = []
  const rows: OtherProjectHistoryRow[] = []
  let matches = 0
  // The backend snapshot is already sorted by descending activity. Read all
  // eligible metadata for an identity query, but keep only bounded results per rank.
  for (const session of sessions) {
    if (session.projectKey === currentProjectKey || !session.hasMessages || !session.createdAt)
      continue
    const workspace = visible.get(session.projectKey)
    if (
      !workspace ||
      workspace.path !== session.cwd ||
      counts.get(fileIdentity(session.filePath)) !== 1
    )
      continue
    let priority = false
    if (pathQuery !== null) {
      // An absolute path is an identity lookup, never fuzzy matching against
      // titles, Unicode-equivalent names or a child/similarly named folder.
      priority =
        isAbsolutePath(session.filePath, platform) &&
        pathKey(session.filePath, platform) === pathQuery
      if (
        !priority &&
        (!isAbsolutePath(workspace.path, platform) ||
          folderKey(pathKey(workspace.path, platform)) !== folderKey(pathQuery))
      ) {
        continue
      }
    } else if (query) {
      priority = session.id === term || session.filePath === term
      if (
        !priority &&
        ![session.title, workspace.name, session.model ?? "", session.id].some((value) =>
          fold(value).includes(query),
        ) &&
        ![workspace.path, session.filePath].some((value) => {
          const text = fold(value)
          return (platform === "windows" ? text.replaceAll("\\", "/") : text).includes(pathTerm)
        })
      ) {
        continue
      }
    }
    matches++
    const group = priority ? exact : rows
    if (group.length < MAX_RECENT) group.push({ session, workspace })
    if (!query && pathQuery === null && matches > MAX_RECENT) return { rows, more: true }
  }
  return { rows: [...exact, ...rows].slice(0, MAX_RECENT), more: matches > MAX_RECENT }
}

export function matchesOtherProjectHistory(
  expected: SessionSummary,
  candidate: SessionSummary,
): boolean {
  return (
    expected.filePath === candidate.filePath &&
    expected.id === candidate.id &&
    expected.projectKey === candidate.projectKey &&
    expected.cwd === candidate.cwd &&
    expected.createdAt.length > 0 &&
    expected.createdAt === candidate.createdAt
  )
}
