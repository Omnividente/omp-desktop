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

// Bound a single active fuzzy-search context. Count raw and folded UTF-16
// code units as well as entries: neither a huge individual field nor many
// short unique strings can make the cache grow without limit. These limits
// do not truncate the catalogue or search results; uncached work uses exactly
// the same matching logic.
export const OTHER_PROJECT_HISTORY_CONTEXT_LIMITS = {
  sessions: 20_000,
  workspaces: 4_096,
  entries: 48_000,
  units: 4_000_000,
} as const

export function isOtherProjectHistoryFuzzyQuery(query: string, platform: string): boolean {
  return (
    query.length <= OTHER_PROJECT_HISTORY_QUERY_LIMIT &&
    query.trim().length > 0 &&
    absolutePathQuery(query, platform) === null
  )
}

function eligibleWorkspaceFor(
  sessions: readonly SessionSummary[],
  workspaces: readonly WorkspaceSummary[],
  currentProjectKey: string,
  platform: string,
): (session: SessionSummary) => WorkspaceSummary | null {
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

  return (session) => {
    if (session.projectKey === currentProjectKey || !session.hasMessages || !session.createdAt)
      return null
    const workspace = visible.get(session.projectKey)
    if (
      !workspace ||
      workspace.path !== session.cwd ||
      counts.get(fileIdentity(session.filePath)) !== 1
    )
      return null
    return workspace
  }
}

interface SearchScope {
  sessions: readonly SessionSummary[]
  workspaces: readonly WorkspaceSummary[]
  currentProjectKey: string
  lang: Lang
  platform: string
}

// No index is persisted or shared between components. The caller owns its
// lifetime. A cleared context can be rebuilt lazily (including StrictMode's
// effect cleanup/replay); old React memo references contain no cached data.
export class OtherProjectHistorySearchContext {
  private scope: SearchScope | null = null
  private readonly eligible: OtherProjectHistoryRow[] = []
  private readonly folds = new Map<string, string>()
  private units = 0

  clear(): void {
    this.scope = null
    this.eligible.length = 0
    this.folds.clear()
    this.units = 0
  }

  prepare(
    sessions: readonly SessionSummary[],
    workspaces: readonly WorkspaceSummary[],
    currentProjectKey: string,
    lang: Lang,
    platform: string,
  ): readonly OtherProjectHistoryRow[] | null {
    if (
      sessions.length > OTHER_PROJECT_HISTORY_CONTEXT_LIMITS.sessions ||
      workspaces.length > OTHER_PROJECT_HISTORY_CONTEXT_LIMITS.workspaces
    ) {
      this.clear()
      return null
    }
    const scope = this.scope
    if (
      scope?.sessions === sessions &&
      scope.workspaces === workspaces &&
      scope.currentProjectKey === currentProjectKey &&
      scope.lang === lang &&
      scope.platform === platform
    )
      return this.eligible
    this.clear()
    const workspaceFor = eligibleWorkspaceFor(sessions, workspaces, currentProjectKey, platform)
    for (const session of sessions) {
      const workspace = workspaceFor(session)
      if (workspace) this.eligible.push({ session, workspace })
    }
    this.scope = { sessions, workspaces, currentProjectKey, lang, platform }
    return this.eligible
  }

  fold(value: string, locale: string): string {
    if (this.scope === null || localeTag(this.scope.lang) !== locale)
      return value.normalize("NFC").toLocaleLowerCase(locale)
    const cached = this.folds.get(value)
    if (cached !== undefined) return cached
    const text = value.normalize("NFC").toLocaleLowerCase(locale)
    const units = value.length + text.length
    if (
      this.folds.size < OTHER_PROJECT_HISTORY_CONTEXT_LIMITS.entries &&
      units <= OTHER_PROJECT_HISTORY_CONTEXT_LIMITS.units - this.units
    ) {
      this.folds.set(value, text)
      this.units += units
    }
    return text
  }
}

export function createOtherProjectHistorySearchContext(
  sessions: readonly SessionSummary[],
  workspaces: readonly WorkspaceSummary[],
  currentProjectKey: string,
  lang: Lang,
  platform: string,
): OtherProjectHistorySearchContext | null {
  const context = new OtherProjectHistorySearchContext()
  return context.prepare(sessions, workspaces, currentProjectKey, lang, platform) ? context : null
}

export function listOtherProjectHistory(
  sessions: readonly SessionSummary[],
  workspaces: readonly WorkspaceSummary[],
  currentProjectKey: string,
  searchQuery: string,
  lang: Lang,
  platform: string,
  context?: OtherProjectHistorySearchContext | null,
): { rows: OtherProjectHistoryRow[]; more: boolean } {
  if (searchQuery.length > OTHER_PROJECT_HISTORY_QUERY_LIMIT) {
    context?.clear()
    return { rows: [], more: false }
  }
  const locale = localeTag(lang)
  const fold = (value: string) => value.normalize("NFC").toLocaleLowerCase(locale)
  const term = searchQuery.trim()
  const query = fold(term)
  const pathQuery = absolutePathQuery(searchQuery, platform)
  const pathTerm = platform === "windows" ? query.replaceAll("\\", "/") : query
  const prepared =
    query && pathQuery === null
      ? context?.prepare(sessions, workspaces, currentProjectKey, lang, platform)
      : null
  if (!query || pathQuery !== null) context?.clear()
  const foldField = prepared && context ? (value: string) => context.fold(value, locale) : fold

  const exact: OtherProjectHistoryRow[] = []
  const rows: OtherProjectHistoryRow[] = []
  let matches = 0
  // The backend snapshot is already sorted by descending activity. Read all
  // eligible metadata for an identity query, but keep only bounded results per rank.
  const visit = (session: SessionSummary, workspace: WorkspaceSummary): boolean => {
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
        return false
      }
    } else if (query) {
      priority = session.id === term || session.filePath === term
      if (
        !priority &&
        ![session.title, workspace.name, session.model ?? "", session.id].some((value) =>
          foldField(value).includes(query),
        ) &&
        ![workspace.path, session.filePath].some((value) => {
          const text = foldField(value)
          return (platform === "windows" ? text.replaceAll("\\", "/") : text).includes(pathTerm)
        })
      ) {
        return false
      }
    }
    matches++
    const group = priority ? exact : rows
    if (group.length < MAX_RECENT) group.push({ session, workspace })
    return !query && pathQuery === null && matches > MAX_RECENT
  }
  if (prepared) {
    for (const { session, workspace } of prepared) if (visit(session, workspace)) break
  } else {
    const workspaceFor = eligibleWorkspaceFor(sessions, workspaces, currentProjectKey, platform)
    for (const session of sessions) {
      const workspace = workspaceFor(session)
      if (workspace && visit(session, workspace)) break
    }
  }
  return { rows: [...exact, ...rows].slice(0, MAX_RECENT), more: matches > MAX_RECENT }
}

// Retain only the last *committed* view result separately from the optional
// fuzzy index. A concurrent render can be abandoned, so it must neither
// replace that result nor start retaining a catalogue while the committed
// view is inactive. Closing/reopening the exact same query does no scan.
export class OtherProjectHistorySearchRunner {
  private scope: SearchScope | null = null
  private last: { query: string; result: ReturnType<typeof listOtherProjectHistory> } | null = null
  private context: OtherProjectHistorySearchContext | null = null
  private committedActive = false

  constructor(
    sessions: readonly SessionSummary[],
    workspaces: readonly WorkspaceSummary[],
    currentProjectKey: string,
    lang: Lang,
    platform: string,
  ) {
    this.scope = { sessions, workspaces, currentProjectKey, lang, platform }
  }

  private sameScope(
    sessions: readonly SessionSummary[],
    workspaces: readonly WorkspaceSummary[],
    currentProjectKey: string,
    lang: Lang,
    platform: string,
  ): boolean {
    const scope = this.scope
    return (
      scope?.sessions === sessions &&
      scope.workspaces === workspaces &&
      scope.currentProjectKey === currentProjectKey &&
      scope.lang === lang &&
      scope.platform === platform
    )
  }

  clearFuzzy(): void {
    this.committedActive = false
    this.context?.clear()
    this.context = null
  }

  clear(): void {
    this.clearFuzzy()
    this.scope = null
    this.last = null
  }

  // Called exclusively for a committed view from its layout effect. An
  // inactive commit always releases the index, even false -> false. A
  // StrictMode effect replay may bind the already rendered result again.
  rememberCommitted(
    sessions: readonly SessionSummary[],
    workspaces: readonly WorkspaceSummary[],
    currentProjectKey: string,
    query: string,
    lang: Lang,
    platform: string,
    activeFuzzy: boolean,
    result: ReturnType<typeof listOtherProjectHistory>,
  ): void {
    if (!this.sameScope(sessions, workspaces, currentProjectKey, lang, platform)) {
      this.clear()
      this.scope = { sessions, workspaces, currentProjectKey, lang, platform }
    }

    if (activeFuzzy && isOtherProjectHistoryFuzzyQuery(query, platform)) {
      this.committedActive = true
    } else {
      this.clearFuzzy()
    }
    this.last =
      query.length <= OTHER_PROJECT_HISTORY_QUERY_LIMIT && result.rows.length <= MAX_RECENT
        ? { query, result }
        : null
  }

  lookup(
    sessions: readonly SessionSummary[],
    workspaces: readonly WorkspaceSummary[],
    currentProjectKey: string,
    query: string,
    lang: Lang,
    platform: string,
    activeFuzzy: boolean,
  ): ReturnType<typeof listOtherProjectHistory> {
    const sameScope = this.sameScope(sessions, workspaces, currentProjectKey, lang, platform)

    // Read the committed result before preparing anything. A speculative
    // different scope/query can compute an exact uncached result, but cannot
    // evict this key or bind a different scope before React commits it.
    if (sameScope && this.last?.query === query) return this.last.result
    const context =
      sameScope &&
      this.committedActive &&
      activeFuzzy &&
      isOtherProjectHistoryFuzzyQuery(query, platform)
        ? (this.context ??= createOtherProjectHistorySearchContext(
            sessions,
            workspaces,
            currentProjectKey,
            lang,
            platform,
          ))
        : null
    return listOtherProjectHistory(
      sessions,
      workspaces,
      currentProjectKey,
      query,
      lang,
      platform,
      context,
    )
  }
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
