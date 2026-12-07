import type { ImportBatchPayload, SessionSummary } from "./types"

/**
 * The importer can skip an existing destination, commit without refreshing, or
 * return a stale/malformed result. Only a confirmed fresh copy in this snapshot
 * may offer a launch. Never substitute a session by its title, id, or recency.
 */
export type VerifiedCopyLaunchTarget = SessionSummary & { copyWriteNonce: string }

export function sessionCopyLaunchTarget(
  result: ImportBatchPayload,
  source: Pick<SessionSummary, "filePath" | "id" | "cwd" | "createdAt">,
): VerifiedCopyLaunchTarget | null {
  if (result.refreshError || result.items.length !== 1 || !result.bootstrap) return null
  const [item] = result.items
  const exact = item.committedCopy
  if (
    (item.status !== "copied" && item.status !== "imported") ||
    item.sourcePath !== source.filePath ||
    !item.destinationPath ||
    item.destinationPath === source.filePath ||
    !exact?.id ||
    !exact.cwd ||
    !exact.createdAt ||
    typeof exact.writeNonce !== "string" ||
    !/^[0-9a-f]{32}$/.test(exact.writeNonce) ||
    exact.id === source.id ||
    exact.sourceId !== source.id ||
    exact.sourceCwd !== source.cwd ||
    exact.createdAt !== source.createdAt
  )
    return null

  const matches = result.bootstrap.sessions.filter(
    (session) => session.filePath === item.destinationPath,
  )
  const [target] = matches
  return matches.length === 1 &&
    target.source === "omp" &&
    target.id === exact.id &&
    target.cwd === exact.cwd &&
    target.createdAt === exact.createdAt &&
    target.hasMessages
    ? { ...target, copyWriteNonce: exact.writeNonce }
    : null
}
