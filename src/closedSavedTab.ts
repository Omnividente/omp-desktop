import type { SavedSessionIdentity, SessionSummary, TerminalTab } from "./types"

/** Remember only saved history identity, never an input draft or PTY output. */
export function savedSessionIdentity(
  session: (Omit<SavedSessionIdentity, "createdAt"> & { createdAt?: string }) | null,
): SavedSessionIdentity | undefined {
  if (!session?.id || !session.filePath || !session.cwd || !session.createdAt) return undefined
  const { id, filePath, cwd, createdAt } = session
  return { id, filePath, cwd, createdAt }
}

export function closedSavedTab(tab: TerminalTab): SavedSessionIdentity | null {
  const saved = tab.savedSessionIdentity
  return tab.kind === "agent" &&
    saved &&
    saved.id === tab.sessionId &&
    saved.filePath === tab.sessionPath
    ? saved
    : null
}

export function resolveClosedSavedTab(
  target: SavedSessionIdentity,
  sessions: readonly SessionSummary[],
): SessionSummary | null {
  return (
    sessions.find(
      ({ id, filePath, cwd, createdAt }) =>
        id === target.id &&
        filePath === target.filePath &&
        cwd === target.cwd &&
        createdAt === target.createdAt,
    ) ?? null
  )
}

/** Resolve only the requested identities, in catalogue order, without indexing unrelated history. */
export function resolveClosedSavedTabs(
  targets: readonly SavedSessionIdentity[],
  sessions: readonly SessionSummary[],
): ReadonlyMap<SavedSessionIdentity, SessionSummary> {
  const resolved = new Map<SavedSessionIdentity, SessionSummary>()
  if (targets.length === 0 || sessions.length === 0) return resolved
  if (targets.length === 1) {
    const target = targets[0]
    const session = resolveClosedSavedTab(target, sessions)
    if (session) resolved.set(target, session)
    return resolved
  }

  const pending = new Map<string, Set<SavedSessionIdentity>>()
  for (const target of targets) {
    let pathTargets = pending.get(target.filePath)
    if (!pathTargets) pending.set(target.filePath, (pathTargets = new Set()))
    pathTargets.add(target)
  }
  for (const session of sessions) {
    const pathTargets = pending.get(session.filePath)
    if (!pathTargets) continue
    for (const target of pathTargets) {
      if (
        session.id !== target.id ||
        session.cwd !== target.cwd ||
        session.createdAt !== target.createdAt
      )
        continue
      resolved.set(target, session)
      // Like the single lookup, each exact target keeps its first catalogue match.
      pathTargets.delete(target)
    }
    if (pathTargets.size === 0) pending.delete(session.filePath)
    if (pending.size === 0) break
  }
  return resolved
}

export const RECENTLY_CLOSED_LIMIT = 8

export interface RecentlyClosedTab {
  identity: SavedSessionIdentity
  sequence: number
}

export function closedSessionKey(identity: SavedSessionIdentity): string {
  return JSON.stringify([identity.id, identity.filePath, identity.cwd, identity.createdAt])
}

/** Close order is set at confirmation, not when asynchronous teardown finishes. */
export function recordClosedTab(
  records: readonly RecentlyClosedTab[],
  entry: RecentlyClosedTab,
  confirmedExit: boolean,
): RecentlyClosedTab[] {
  const identity = closedSessionKey(entry.identity)
  const others = records.filter((record) => closedSessionKey(record.identity) !== identity)
  if (!confirmedExit) return others
  return [...others, entry].sort((a, b) => b.sequence - a.sequence).slice(0, RECENTLY_CLOSED_LIMIT)
}
