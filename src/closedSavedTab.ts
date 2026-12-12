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
