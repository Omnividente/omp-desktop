import type { SessionSummary } from "./types"

const prefix = "omp-desktop.project-session-shortcut.v1:"
const maxRecordChars = 32_768

type StorageReader = Pick<Storage, "getItem">
type StorageWriter = Pick<Storage, "getItem" | "setItem" | "removeItem">
type SessionIdentity = Pick<SessionSummary, "filePath" | "id" | "cwd" | "createdAt">

export type ProjectShortcutSnapshot =
  | { kind: "empty"; project: string; raw: null }
  | { kind: "stored"; project: string; raw: string; identity: SessionIdentity }
  | { kind: "invalid"; project: string; raw: string }
  | { kind: "unavailable" }

const fields = ["filePath", "id", "cwd", "createdAt"] as const
const nonblank = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0

function projectKey(path: string) {
  return nonblank(path) ? prefix + path : null
}

function validIdentity(value: unknown): value is SessionIdentity {
  return (
    typeof value === "object" &&
    value !== null &&
    fields.every(
      (key) => Object.hasOwn(value, key) && nonblank((value as Record<string, unknown>)[key]),
    )
  )
}

// The Desktop importer can recreate the same file path, ID and timestamp for
// an updated/re-created copy. Those histories cannot use this shortcut.
export function canUseProjectShortcut(identity: SessionIdentity): boolean {
  const basename = identity.filePath.split(/[\\/]/).at(-1) ?? ""
  return !/^imported-/i.test(identity.id) && !/^imported-/i.test(basename)
}

export function readProjectSessionShortcut(
  storage: StorageReader,
  project: string,
): ProjectShortcutSnapshot {
  const key = projectKey(project)
  if (!key) return { kind: "unavailable" }
  try {
    const raw = storage.getItem(key)
    if (raw === null) return { kind: "empty", project, raw }
    const invalid = { kind: "invalid", project, raw } as const
    if (raw.length > maxRecordChars) return invalid
    try {
      const identity: unknown = JSON.parse(raw)
      return validIdentity(identity) && canUseProjectShortcut(identity)
        ? { kind: "stored", project, raw, identity }
        : invalid
    } catch {
      return invalid
    }
  } catch {
    return { kind: "unavailable" }
  }
}

export function sameProjectSessionIdentity(left: SessionIdentity, right: SessionIdentity): boolean {
  return fields.every((key) => left[key] === right[key])
}

export function matchingProjectSession(
  sessions: readonly SessionSummary[],
  identity: SessionIdentity,
): SessionSummary | null {
  if (!canUseProjectShortcut(identity)) return null
  let found: SessionSummary | null = null
  for (const session of sessions) {
    if (session.filePath !== identity.filePath) continue
    // Any second listing for one path is ambiguous, not a match by the first label.
    if (found || !session.hasMessages || !sameProjectSessionIdentity(session, identity)) return null
    found = session
  }
  return found
}

export function writeProjectSessionShortcut(
  storage: StorageWriter,
  project: string,
  baseline: ProjectShortcutSnapshot,
  session: SessionSummary | null,
): "saved" | "changed" | "unavailable" {
  const key = projectKey(project)
  if (!key || baseline.kind === "unavailable" || baseline.project !== project) return "unavailable"
  if (baseline.kind === "invalid" && session !== null) return "unavailable"
  try {
    if (storage.getItem(key) !== baseline.raw) return "changed"
    if (session === null) {
      storage.removeItem(key)
    } else {
      const identity = {
        filePath: session.filePath,
        id: session.id,
        cwd: session.cwd,
        createdAt: session.createdAt,
      }
      if (!session.hasMessages || !validIdentity(identity) || !canUseProjectShortcut(identity))
        return "unavailable"
      const raw = JSON.stringify(identity)
      if (raw.length > maxRecordChars) return "unavailable"
      storage.setItem(key, raw)
    }
    return "saved"
  } catch {
    return "unavailable"
  }
}
