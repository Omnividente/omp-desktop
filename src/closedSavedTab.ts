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
