import { type Lang } from "./i18n"
import { localeTag } from "./uiUtils"
import type { SessionSummary, WorkspaceSummary } from "./types"

const MAX_RECENT = 8

export interface OtherProjectHistoryRow {
  session: SessionSummary
  workspace: WorkspaceSummary
}

export function listOtherProjectHistory(
  sessions: readonly SessionSummary[],
  workspaces: readonly WorkspaceSummary[],
  currentProjectKey: string,
  titleQuery: string,
  lang: Lang,
): { rows: OtherProjectHistoryRow[]; more: boolean } {
  const locale = localeTag(lang)
  const query = titleQuery.trim().normalize("NFC").toLocaleLowerCase(locale)
  const visible = new Map(workspaces.map((workspace) => [workspace.key, workspace]))
  const counts = new Map<string, number>()
  for (const { filePath } of sessions) counts.set(filePath, (counts.get(filePath) ?? 0) + 1)

  const rows: OtherProjectHistoryRow[] = []
  // The backend snapshot is already sorted by descending activity. Do not rescan or open files.
  for (const session of sessions) {
    if (session.projectKey === currentProjectKey || !session.hasMessages || !session.createdAt)
      continue
    const workspace = visible.get(session.projectKey)
    if (!workspace || workspace.path !== session.cwd || counts.get(session.filePath) !== 1) continue
    if (query && !session.title.normalize("NFC").toLocaleLowerCase(locale).includes(query)) continue
    if (rows.length === MAX_RECENT) return { rows, more: true }
    rows.push({ session, workspace })
  }
  return { rows, more: false }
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
