import { sameProjectSessionIdentity } from "./projectSessionShortcutStore"
import { t, type Lang } from "./i18n"
import type {
  BootstrapPayload,
  PtyExitEvent,
  SavedSessionIdentity,
  SessionSummary,
  TerminalStarted,
  TerminalTab,
  WorkspaceSummary,
} from "./types"

type SessionIdentity = Pick<SessionSummary, "id" | "filePath" | "cwd">

export function localeTag(lang: Lang): string {
  return lang === "en" ? "en" : lang === "zh" ? "zh-CN" : "ru"
}

export function formatShortcut(shortcut: string, platform: string): string {
  return platform === "macos" ? shortcut.replace(/\bCtrl\b/g, "⌘") : shortcut
}

export function formatTerminalExitLine(event: PtyExitEvent, language: Lang): string {
  if (event.error) {
    return `\r\n\x1b[38;2;239;112;112m${t(language, "ompTerminated")}: ${event.error}\x1b[0m\r\n`
  }
  const color = event.success ? "129;201;149" : "239;170;103"
  const code = event.exitCode ?? "?"
  return `\r\n\x1b[38;2;${color}m${t(language, "ompExitedCode").replace("{code}", String(code))}\x1b[0m\r\n`
}

const relativeFormatters = {
  en: {
    relative: new Intl.RelativeTimeFormat("en", { numeric: "auto" }),
    date: new Intl.DateTimeFormat("en", {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    }),
    dateWithEra: new Intl.DateTimeFormat("en", {
      day: "numeric",
      month: "short",
      year: "numeric",
      era: "short",
      timeZone: "UTC",
    }),
  },
  ru: {
    relative: new Intl.RelativeTimeFormat("ru", { numeric: "auto" }),
    date: new Intl.DateTimeFormat("ru", {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    }),
    dateWithEra: new Intl.DateTimeFormat("ru", {
      day: "numeric",
      month: "short",
      year: "numeric",
      era: "short",
      timeZone: "UTC",
    }),
  },
  zh: {
    relative: new Intl.RelativeTimeFormat("zh-CN", { numeric: "auto" }),
    date: new Intl.DateTimeFormat("zh-CN", {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    }),
    dateWithEra: new Intl.DateTimeFormat("zh-CN", {
      day: "numeric",
      month: "short",
      year: "numeric",
      era: "short",
      timeZone: "UTC",
    }),
  },
} satisfies Record<
  Lang,
  {
    relative: Intl.RelativeTimeFormat
    date: Intl.DateTimeFormat
    dateWithEra: Intl.DateTimeFormat
  }
>

export function formatRelative(timestamp: number, lang: Lang): string {
  if (!timestamp) {
    return lang === "en" ? "no runs" : lang === "zh" ? "无运行记录" : "нет запусков"
  }
  const { relative: relativeTime, date, dateWithEra } = relativeFormatters[lang]
  const seconds = Math.round((timestamp - Date.now()) / 1000)
  const absolute = Math.abs(seconds)
  if (absolute < 60) return relativeTime.format(seconds, "second")
  if (absolute < 3_600) return relativeTime.format(Math.round(seconds / 60), "minute")
  if (absolute < 86_400) return relativeTime.format(Math.round(seconds / 3_600), "hour")
  if (absolute < 604_800) return relativeTime.format(Math.round(seconds / 86_400), "day")
  // Keep the live local date without constructing formatters per row. A leap-year
  // surrogate avoids both Date.UTC's 0–99 remapping and UTC projection overflow
  // at the Date limits. Only replace the year part in these EN/RU Gregorian labels.
  const localDate = new Date(timestamp)
  const year = localDate.getFullYear()
  const calendarDate = year > 0 ? date : dateWithEra
  const surrogate = Date.UTC(year > 0 ? 2000 : -400, localDate.getMonth(), localDate.getDate())
  return calendarDate
    .formatToParts(surrogate)
    .map((part) => (part.type === "year" ? String(year > 0 ? year : 1 - year) : part.value))
    .join("")
}

export function normalizedPath(path: string, platform: string): string {
  const normalized = path.replaceAll("\\", "/").replace(/\/+$/, "")
  return platform === "windows" ? normalized.toLocaleLowerCase("en-US") : normalized
}

export function uniqueArchiveReadTarget(
  catalog: readonly SessionSummary[],
  target: SessionSummary,
  platform: string,
): boolean {
  const key = (path: string) => (platform === "windows" ? normalizedPath(path, platform) : path)
  const path = key(target.filePath)
  let found = false
  for (const row of catalog) {
    if (row.id !== target.id && key(row.filePath) !== path) continue
    if (
      found ||
      row.id !== target.id ||
      row.filePath !== target.filePath ||
      row.projectKey !== target.projectKey ||
      row.cwd !== target.cwd ||
      row.createdAt !== target.createdAt ||
      row.source !== target.source
    )
      return false
    found = true
  }
  return found
}

export function overviewLiteralPath(path: string, platform: string): string | null {
  if (path.includes("\0") || path.includes("\ufffd")) return null
  if (platform === "windows") {
    const separated = path.replaceAll("\\", "/")
    // TerminalStarted reports drive-absolute or normalized UNC paths. Drive
    // letters are case-insensitive syntax, unlike the path components.
    if (!/^(?:[a-z]:\/|\/\/[^/.?][^/]*\/[^/]+(?:\/|$))/i.test(separated)) return null
    return separated.replace(/^[a-z]:/i, (drive) => drive.toLowerCase()).replace(/\/+$/, "")
  }
  if (platform !== "linux" && platform !== "macos") return null
  // The legacy workspace key replaces '\' even on Unix, where it is literal.
  if (!path.startsWith("/") || path.includes("\\")) return null
  return path.replace(/\/+$/, "") || null
}

/** Group reported launch folders, not guessed workspace names or lexical path keys. */
export function terminalLaunchFolderKey(cwd: string, platform: string): string {
  // Start returns a physical folder. Reuse the conservative path spelling used
  // for overview navigation: never fold distinct component case, Unicode or a
  // literal POSIX backslash. Unknown spellings remain exact literal choices,
  // tagged so a drive-relative spelling cannot collide with a drive root.
  const literal = overviewLiteralPath(cwd, platform)
  return JSON.stringify(literal === null ? ["raw", cwd] : ["physical", literal])
}

export function otherTerminalProject(
  cwd: string,
  selected: WorkspaceSummary,
  workspaces: readonly WorkspaceSummary[],
  platform: string,
): WorkspaceSummary | null {
  // TerminalStarted.cwd is already physical. Use the bootstrap key to narrow
  // candidates, but require literal equality too: a folded Windows key may
  // collapse genuinely distinct directories from a case-sensitive filesystem.
  const literal = overviewLiteralPath(cwd, platform)
  const selectedLiteral = overviewLiteralPath(selected.path, platform)
  if (!literal || !selectedLiteral) return null
  const key = normalizedPath(literal, platform)
  if (
    key === selected.key ||
    normalizedPath(selectedLiteral, platform) !== selected.key ||
    workspaces.filter((workspace) => workspace.key === selected.key).length !== 1
  ) {
    return null
  }
  const matches = workspaces.filter((workspace) => workspace.key === key)
  const target = matches[0]
  if (
    matches.length !== 1 ||
    !target ||
    target.favoriteUnavailable !== false ||
    target.directoryMissing !== false ||
    overviewLiteralPath(target.path, platform) !== literal
  ) {
    return null
  }
  return target
}

export function tabMatchesSession(
  tab: TerminalTab,
  session: SessionIdentity,
  platform: string,
): boolean {
  // Imported IDs are source-derived and can repeat in different projects.
  return (
    (tab.sessionId === session.id &&
      normalizedPath(tab.cwd, platform) === normalizedPath(session.cwd, platform)) ||
    Boolean(
      tab.sessionPath &&
      normalizedPath(tab.sessionPath, platform) === normalizedPath(session.filePath, platform),
    )
  )
}

// A title pin needs one exact history. The lifecycle matcher above is
// intentionally looser and cannot identify the recipient of a persistent write.
const titleIndexes = new WeakMap<
  readonly SessionSummary[],
  { platform: string; paths: ReadonlyMap<string, SessionSummary | null> }
>()
export function indexTabTitleSessions(sessions: readonly SessionSummary[], platform: string) {
  // Accepted payloads and PTY updates replace the catalog array. Share its one
  // index between label reconciliation and command resolution.
  const cached = titleIndexes.get(sessions)
  if (cached?.platform === platform) return cached.paths
  const paths = new Map<string, SessionSummary | null>()
  for (const session of sessions) {
    const key = normalizedPath(session.filePath, platform)
    paths.set(key, paths.has(key) ? null : session)
  }
  titleIndexes.set(sessions, { platform, paths })
  return paths
}

export function catalogTitleRow(
  identity: SavedSessionIdentity,
  paths: ReadonlyMap<string, SessionSummary | null>,
  platform: string,
  rawPath = identity.filePath,
): SessionSummary | null {
  const key = normalizedPath(identity.filePath, platform)
  if (rawPath === identity.filePath) {
    const row = paths.get(key)
    return row && sameProjectSessionIdentity(row, identity) ? row : null
  }
  // With a native alias proof the live merge can represent this catalog row
  // under the raw path; a later bootstrap can represent it under the saved
  // spelling. Two listed rows (or a collision at either path) are ambiguous.
  const rawKey = normalizedPath(rawPath, platform)
  if (key !== rawKey && paths.has(key) && paths.has(rawKey)) return null
  const row = paths.get(paths.has(key) ? key : rawKey)
  return row &&
    (sameProjectSessionIdentity(row, identity) ||
      sameProjectSessionIdentity(row, { ...identity, filePath: rawPath }))
    ? row
    : null
}

export function verifiedTitleAlias(
  session: SavedSessionIdentity,
  alias: SavedSessionIdentity | undefined,
  scope: number | undefined,
) {
  return Number.isSafeInteger(scope) &&
    alias?.filePath &&
    sameProjectSessionIdentity(session, { ...alias, filePath: session.filePath })
    ? alias
    : undefined
}

// A raw discovery outside the configured root is not a catalog filename. The
// native proof, not a basename/prefix substitution in the UI, must map it.
export function rawTitleNeedsAlias(
  path: string,
  root: string | null | undefined,
  platform: string,
) {
  if (!root) return false
  const key = (value: string) =>
    platform === "windows" ? normalizedPath(value, platform) : value.replace(/\/+$/, "")
  return !key(path).startsWith(key(root) + "/")
}

export function tabTitleBinding(
  saved: SavedSessionIdentity | undefined,
  alias: SavedSessionIdentity | undefined,
  scope: number | undefined,
  cwd: string,
  unavailable = false,
): TerminalTab["titleBinding"] {
  if (unavailable) return null
  if (
    !saved ||
    scope === undefined ||
    !Number.isSafeInteger(scope) ||
    (!alias && saved.cwd === cwd)
  )
    return undefined
  return { identity: alias ?? saved, rawPath: saved.filePath, scope, cwd }
}

// A case/separator alias on Windows can refer to the same physical slot. It
// can block a title rebind, but never proves the literal history identity.
export function replacedTabTitleIdentity(
  prior: SavedSessionIdentity | undefined,
  next: SessionSummary | null,
  platform: string,
): SavedSessionIdentity | undefined {
  return prior &&
    next &&
    (prior.filePath === next.filePath ||
      (platform === "windows" &&
        normalizedPath(prior.filePath, platform) === normalizedPath(next.filePath, platform))) &&
    !sameProjectSessionIdentity(prior, next)
    ? prior
    : undefined
}

export function tabTitleTarget(
  tab: TerminalTab,
  paths: ReadonlyMap<string, SessionSummary | null>,
  platform: string,
  rejected?: SavedSessionIdentity,
): SessionSummary | null {
  // A refresh alone cannot undo a conflicting live binding at the same path.
  if (tab.retainedTitleIdentity || tab.titleBinding === null || tab.selection?.phase === "changing")
    return null
  const saved = tab.savedSessionIdentity
  const proof = tab.titleBinding
  if (
    proof &&
    (!saved ||
      proof.scope !== tab.toolApprovalScope ||
      proof.rawPath !== tab.sessionPath ||
      proof.cwd !== tab.cwd ||
      !sameProjectSessionIdentity(saved, { ...proof.identity, filePath: proof.rawPath }))
  )
    return null
  if (
    !saved?.id ||
    !saved.cwd ||
    !saved.createdAt ||
    !saved.filePath ||
    tab.kind !== "agent" ||
    tab.sessionId !== saved.id ||
    tab.sessionPath !== saved.filePath ||
    (!proof &&
      tab.cwd !== saved.cwd &&
      !(
        platform === "windows" &&
        overviewLiteralPath(tab.cwd, platform) !== null &&
        overviewLiteralPath(saved.cwd, platform) !== null &&
        normalizedPath(tab.cwd, platform) === normalizedPath(saved.cwd, platform)
      ))
  )
    return null
  const identity = proof?.identity ?? saved
  if (rejected && sameProjectSessionIdentity(identity, rejected)) return null
  const row = catalogTitleRow(identity, paths, platform, proof?.rawPath)
  return row && identity.filePath !== row.filePath ? { ...row, filePath: identity.filePath } : row
}

// Unbound tabs retain the legacy first match for display only.
export function refreshTabLabels(
  tabs: TerminalTab[],
  sessions: SessionSummary[],
  platform: string,
  rejected?: SavedSessionIdentity,
): TerminalTab[] {
  // Keep the accepted refresh observable even when no title changed: window
  // activity retries a failed taskbar update on the next tab-list update.
  const result = tabs.slice()
  if (!tabs.length || !sessions.length) return result
  const byPath = new Map<string, number[]>()
  const byId = new Map<string, Map<string, number[]>>()
  const pending = new Set<number>()
  const add = (map: Map<string, number[]>, key: string, index: number) => {
    const group = map.get(key)
    if (group) group.push(index)
    else map.set(key, [index])
    pending.add(index)
  }
  let titlePaths: ReturnType<typeof indexTabTitleSessions> | undefined
  tabs.forEach((tab, index) => {
    if (tab.savedSessionIdentity || tab.retainedTitleIdentity) {
      titlePaths ??= indexTabTitleSessions(sessions, platform)
      const row = tabTitleTarget(tab, titlePaths, platform, rejected)
      if (row && (tab.label !== row.title || tab.pinnedTitle !== row.pinnedTitle))
        result[index] = { ...tab, label: row.title, pinnedTitle: row.pinnedTitle }
      return
    }
    if (tab.sessionPath) add(byPath, normalizedPath(tab.sessionPath, platform), index)
    if (tab.sessionId !== null) {
      const byCwd = byId.get(tab.sessionId) ?? new Map<string, number[]>()
      add(byCwd, normalizedPath(tab.cwd, platform), index)
      byId.set(tab.sessionId, byCwd)
    }
  })
  const apply = (groupMap: Map<string, number[]>, key: string, session: SessionSummary) => {
    const group = groupMap.get(key)
    if (!group) return
    groupMap.delete(key)
    for (const index of group) {
      if (!pending.delete(index)) continue
      const tab = tabs[index]
      if (tab.label === session.title && tab.pinnedTitle === session.pinnedTitle) continue
      result[index] = { ...tab, label: session.title, pinnedTitle: session.pinnedTitle }
    }
  }
  for (const session of sessions) {
    if (!pending.size) break
    const byCwd = byId.get(session.id)
    if (byCwd) {
      apply(byCwd, normalizedPath(session.cwd, platform), session)
      if (!byCwd.size) byId.delete(session.id)
    }
    if (byPath.size && pending.size)
      apply(byPath, normalizedPath(session.filePath, platform), session)
  }
  return result
}

const MAX_TERMINAL_WORKING_LABEL = 80

export function terminalTabLabel(tab: Pick<TerminalTab, "label" | "workingLabel">): string {
  return tab.workingLabel ?? tab.label
}

export function parseTerminalWorkingLabel(value: string): string | null {
  const cleaned = value.trim()
  let length = 0
  for (const char of cleaned) {
    if (++length > MAX_TERMINAL_WORKING_LABEL || /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(char))
      return null
  }
  if (!/[\p{L}\p{N}\p{P}\p{S}]/u.test(cleaned)) return null
  return cleaned
}

export function isSuccessfulTerminalTab(tab: TerminalTab): boolean {
  return (
    tab.status === "exited" &&
    tab.success === true &&
    !tab.switching &&
    !tab.primaryProviderPinPending &&
    tab.switchRecovery === null
  )
}

export function reorderTerminalTabs(
  tabs: TerminalTab[],
  draggedId: string,
  targetId: string,
): TerminalTab[] {
  if (draggedId === targetId) return tabs
  const draggedIndex = tabs.findIndex((tab) => tab.id === draggedId)
  const targetIndex = tabs.findIndex((tab) => tab.id === targetId)
  if (draggedIndex < 0 || targetIndex < 0) return tabs
  const reordered = [...tabs]
  const [moved] = reordered.splice(draggedIndex, 1)
  reordered.splice(targetIndex, 0, moved)
  return reordered
}

export function mergeSessionIntoPayload(
  payload: BootstrapPayload,
  session: SessionSummary,
  platform: string,
): BootstrapPayload {
  const sessionPath = normalizedPath(session.filePath, platform)
  const sessionCwd = normalizedPath(session.cwd, platform)
  const sessions = [
    session,
    ...payload.sessions.filter(
      (candidate) =>
        (candidate.id !== session.id || normalizedPath(candidate.cwd, platform) !== sessionCwd) &&
        normalizedPath(candidate.filePath, platform) !== sessionPath,
    ),
  ].sort((left, right) => right.updatedAt - left.updatedAt)

  return { ...payload, sessions }
}

export function replaceTerminalAfterRestart(
  tab: TerminalTab,
  previousTerminalId: string,
  started: TerminalStarted,
  primaryProviderPinned: boolean,
): TerminalTab {
  if (tab.id !== previousTerminalId) return tab
  return {
    ...tab,
    id: started.terminalId,
    effortBridge: started.effortBridge,
    cwd: started.cwd,
    processId: started.processId,
    status: "running",
    activity: "idle",
    exitCode: null,
    success: null,
    switching: false,
    switchRecovery: null,
    requestedStartupModel: undefined,
    startupPresetAutoSeen: undefined,
    primaryProviderPinned,
    primaryProviderPinPending: false,
    preserveFocusOnAttach: true,
  }
}

export interface SessionTreeNode {
  session: SessionSummary
  children: SessionTreeNode[]
}

export interface FlattenedSessionTreeItem {
  session: SessionSummary
  depth: number
  hasChildren: boolean
  expanded: boolean
}

function latestTreeActivity(node: SessionTreeNode, cache: Map<string, number>): number {
  const cached = cache.get(node.session.id)
  if (cached !== undefined) return cached
  const stack = [{ node, nextChild: 0, latest: node.session.updatedAt }]
  let latest = node.session.updatedAt
  while (stack.length > 0) {
    const frame = stack[stack.length - 1]
    if (frame.nextChild < frame.node.children.length) {
      const child = frame.node.children[frame.nextChild++]
      const childActivity = cache.get(child.session.id)
      if (childActivity !== undefined) {
        frame.latest = Math.max(frame.latest, childActivity)
      } else {
        stack.push({ node: child, nextChild: 0, latest: child.session.updatedAt })
      }
      continue
    }
    latest = frame.latest
    cache.set(frame.node.session.id, latest)
    stack.pop()
    if (stack.length > 0) {
      const parent = stack[stack.length - 1]
      parent.latest = Math.max(parent.latest, latest)
    }
  }
  return latest
}

export function latestSessionInTree(node: SessionTreeNode): SessionSummary {
  const stack = [{ node, nextChild: 0, latest: node.session }]
  let latest = node.session
  while (stack.length > 0) {
    const frame = stack[stack.length - 1]
    if (frame.nextChild < frame.node.children.length) {
      const child = frame.node.children[frame.nextChild++]
      stack.push({ node: child, nextChild: 0, latest: child.session })
      continue
    }
    latest = frame.latest
    stack.pop()
    if (stack.length > 0) {
      const parent = stack[stack.length - 1]
      if (latest.updatedAt > parent.latest.updatedAt) parent.latest = latest
    }
  }
  return latest
}

export function buildSessionTree(sessions: SessionSummary[], platform: string): SessionTreeNode[] {
  const nodes = sessions.map<SessionTreeNode>((session) => ({ session, children: [] }))
  const nodesByPath = new Map(
    nodes.map((node) => [normalizedPath(node.session.filePath, platform), node]),
  )
  const nodesById = new Map(nodes.map((node) => [node.session.id, node]))
  const previousById = new Map<string, SessionTreeNode>()

  for (const node of nodes) {
    const parentReference = node.session.parentSessionPath?.trim()
    if (!parentReference) continue
    const previous =
      nodesByPath.get(normalizedPath(parentReference, platform)) ?? nodesById.get(parentReference)
    if (previous && previous.session.id !== node.session.id) {
      previousById.set(node.session.id, previous)
    }
  }

  // Each previous-session edge is visited once. Mark the whole path, not only
  // cycle members: sessions leading into a cycle must also remain unlinked.
  const lineageState = new Map<string, "visiting" | "acyclic" | "cyclic">()
  for (const node of nodes) {
    if (lineageState.has(node.session.id)) continue
    const path: string[] = []
    let current: SessionTreeNode | undefined = node
    while (current && !lineageState.has(current.session.id)) {
      const id = current.session.id
      lineageState.set(id, "visiting")
      path.push(id)
      current = previousById.get(id)
    }
    const state = current && lineageState.get(current.session.id)
    const settled = state === "visiting" || state === "cyclic" ? "cyclic" : "acyclic"
    for (const id of path) lineageState.set(id, settled)
  }

  // OMP stores the previous session in child.parentSession. The UI puts the
  // newest session at the group root and displays archived predecessors below it.
  const newerByPreviousId = new Map<string, SessionTreeNode[]>()
  for (const node of nodes) {
    const previous = previousById.get(node.session.id)
    if (!previous || lineageState.get(node.session.id) === "cyclic") continue
    const newerSessions = newerByPreviousId.get(previous.session.id)
    if (newerSessions) newerSessions.push(node)
    else newerByPreviousId.set(previous.session.id, [node])
  }

  const hasDisplayParent = new Set<string>()
  for (const [previousId, newerSessions] of newerByPreviousId) {
    newerSessions.sort(
      (left, right) =>
        right.session.updatedAt - left.session.updatedAt ||
        left.session.id.localeCompare(right.session.id),
    )
    const newest = newerSessions[0]
    const previous = nodesById.get(previousId)
    if (!newest || !previous) continue
    newest.children.push(previous)
    hasDisplayParent.add(previousId)
  }

  const roots = nodes.filter((node) => !hasDisplayParent.has(node.session.id))
  const activityCache = new Map<string, number>()
  const sortByLatestActivity = (left: SessionTreeNode, right: SessionTreeNode): number =>
    latestTreeActivity(right, activityCache) - latestTreeActivity(left, activityCache) ||
    right.session.updatedAt - left.session.updatedAt ||
    left.session.id.localeCompare(right.session.id)
  const pending = [...roots]
  while (pending.length > 0) {
    const node = pending.pop()!
    node.children.sort(sortByLatestActivity)
    for (const child of node.children) pending.push(child)
  }
  roots.sort(sortByLatestActivity)
  return roots
}

export function filterSessionTree(
  nodes: SessionTreeNode[],
  matchingSessionIds: ReadonlySet<string>,
): SessionTreeNode[] {
  const filtered: SessionTreeNode[] = []
  for (const node of nodes) {
    const stack = [{ node, nextChild: 0, children: [] as SessionTreeNode[] }]
    while (stack.length > 0) {
      const frame = stack[stack.length - 1]
      if (frame.nextChild < frame.node.children.length) {
        const child = frame.node.children[frame.nextChild++]
        stack.push({ node: child, nextChild: 0, children: [] })
        continue
      }
      stack.pop()
      if (!matchingSessionIds.has(frame.node.session.id) && frame.children.length === 0) continue
      const target = stack.length > 0 ? stack[stack.length - 1].children : filtered
      target.push({ session: frame.node.session, children: frame.children })
    }
  }
  return filtered
}

export function flattenSessionTree(
  nodes: SessionTreeNode[],
  expandedSessionIds: ReadonlySet<string>,
  forceExpand = false,
): FlattenedSessionTreeItem[] {
  const items: FlattenedSessionTreeItem[] = []
  const stack = [{ nodes, index: 0 }]
  while (stack.length > 0) {
    const frame = stack[stack.length - 1]
    if (frame.index === frame.nodes.length) {
      stack.pop()
      continue
    }
    const node = frame.nodes[frame.index++]
    const hasChildren = node.children.length > 0
    const expanded = hasChildren && (forceExpand || expandedSessionIds.has(node.session.id))
    items.push({ session: node.session, depth: stack.length - 1, hasChildren, expanded })
    if (expanded) stack.push({ nodes: node.children, index: 0 })
  }
  return items
}

function sessionTreePath(nodes: SessionTreeNode[], sessionId: string): SessionTreeNode[] {
  const path: SessionTreeNode[] = []
  const stack = [{ nodes, index: 0 }]
  while (stack.length > 0) {
    const frame = stack[stack.length - 1]
    if (frame.index === frame.nodes.length) {
      stack.pop()
      path.pop()
      continue
    }
    const node = frame.nodes[frame.index++]
    path.push(node)
    if (node.session.id === sessionId) return path
    if (node.children.length > 0) stack.push({ nodes: node.children, index: 0 })
    else path.pop()
  }
  return path
}

export function sessionAncestorIds(nodes: SessionTreeNode[], sessionId: string): string[] {
  const path = sessionTreePath(nodes, sessionId)
  path.pop()
  return path.map((node) => node.session.id)
}

export function sessionGroupExpansionIds(nodes: SessionTreeNode[], sessionId: string): string[] {
  const path = sessionTreePath(nodes, sessionId)
  if (path.length > 0 && path[path.length - 1].children.length === 0) path.pop()
  return path.map((node) => node.session.id)
}
