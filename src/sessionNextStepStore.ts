import { canUseProjectShortcut } from "./projectSessionShortcutStore"
import type { SessionSummary, SessionTranscript, WorkspaceSummary } from "./types"

export const SESSION_NEXT_STEPS_KEY = "omp-desktop:session-next-steps-v1"
export const SESSION_NEXT_STEPS_LIMIT = 32
export const NEXT_STEP_TEXT_LIMIT = 240
const maxRecordLength = 1_000_000

type NoteStorage = Pick<Storage, "getItem" | "setItem">
export type NextStepIdentity = Pick<
  SessionSummary,
  "filePath" | "id" | "cwd" | "createdAt" | "projectKey"
>
export type NextStep = { identity: NextStepIdentity; text: string }
interface NoteRecord {
  version: 1
  generation: number
  notes: NextStep[]
}
export type NextStepsState =
  | { status: "ready"; revision: string | null; generation: number; notes: NextStep[] }
  | { status: "invalid" | "unavailable"; notes: [] }
export type NextStepMutation =
  | { kind: "save"; identity: NextStepIdentity; text: string }
  | { kind: "remove"; identity: NextStepIdentity }
export type NextStepWrite = "saved" | "stale" | "limit" | "invalid" | "unavailable"
export type ChangeNextSteps = (
  expected: string | null,
  epoch: number,
  mutation: NextStepMutation,
) => NextStepWrite

export function nextStepIdentityKey(identity: NextStepIdentity): string {
  return JSON.stringify([
    identity.filePath,
    identity.id,
    identity.cwd,
    identity.createdAt,
    identity.projectKey,
  ])
}

function bounded(value: unknown, limit: number): value is string {
  return (
    typeof value === "string" && value.length <= limit && !!value.trim() && !value.includes("\0")
  )
}

function identityFrom(value: unknown): NextStepIdentity | null {
  if (!value || typeof value !== "object") return null
  const { filePath, id, cwd, createdAt, projectKey } = value as Partial<NextStepIdentity>
  if (
    !bounded(filePath, 4096) ||
    !bounded(id, 128) ||
    !bounded(cwd, 4096) ||
    !bounded(createdAt, 128) ||
    !bounded(projectKey, 4096)
  )
    return null
  const identity = { filePath, id, cwd, createdAt, projectKey }
  return canUseProjectShortcut(identity) ? identity : null
}

export function validNextStepText(text: string): boolean {
  return (
    text === text.trim() &&
    !!text &&
    text.length <= NEXT_STEP_TEXT_LIMIT * 2 &&
    [...text].length <= NEXT_STEP_TEXT_LIMIT &&
    !/[\p{Cs}\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(text) &&
    /[^\p{White_Space}\p{Cf}\p{Mn}]/u.test(text)
  )
}

function parseRecord(raw: string): NoteRecord | null {
  if (raw.length > maxRecordLength) return null
  try {
    const value = JSON.parse(raw) as Partial<NoteRecord> | null
    if (
      !value ||
      value.version !== 1 ||
      typeof value.generation !== "number" ||
      !Number.isSafeInteger(value.generation) ||
      value.generation < 1 ||
      !Array.isArray(value.notes) ||
      value.notes.length > SESSION_NEXT_STEPS_LIMIT
    )
      return null
    const notes: NextStep[] = []
    const keys = new Set<string>()
    for (const note of value.notes) {
      const identity = identityFrom(note?.identity)
      if (!identity || typeof note.text !== "string" || !validNextStepText(note.text)) return null
      const key = nextStepIdentityKey(identity)
      if (keys.has(key)) return null
      keys.add(key)
      notes.push({ identity, text: note.text })
    }
    const record = { version: 1 as const, generation: value.generation, notes }
    // Canonical encoding rejects unknown fields, duplicate JSON keys and corrupt data.
    return JSON.stringify(record) === raw ? record : null
  } catch {
    return null
  }
}

export function readNextSteps(storage?: NoteStorage): NextStepsState {
  try {
    const revision = (storage ?? window.localStorage).getItem(SESSION_NEXT_STEPS_KEY)
    if (revision === null) return { status: "ready", revision, generation: 0, notes: [] }
    const record = parseRecord(revision)
    return record
      ? { status: "ready", revision, generation: record.generation, notes: record.notes }
      : { status: "invalid", notes: [] }
  } catch {
    return { status: "unavailable", notes: [] }
  }
}

// Single-main-WebView synchronous compare-and-set. Never merge a stale edit,
// evict older notes, repair an invalid record or rewrite storage on read.
export function mutateNextSteps(
  expected: string | null,
  mutation: NextStepMutation,
  storage?: NoteStorage,
): NextStepWrite {
  try {
    const profile = storage ?? window.localStorage
    const current = readNextSteps(profile)
    if (current.status !== "ready") return current.status
    if (current.revision !== expected) return "stale"
    const identity = identityFrom(mutation.identity)
    if (!identity) return "invalid"
    const key = nextStepIdentityKey(identity)
    const index = current.notes.findIndex((note) => nextStepIdentityKey(note.identity) === key)
    let notes = current.notes
    if (mutation.kind === "remove") {
      if (index < 0) return "stale"
      notes = notes.filter((_, position) => position !== index)
    } else {
      const text = mutation.text.trim()
      if (!validNextStepText(text)) return "invalid"
      if (index < 0 && notes.length >= SESSION_NEXT_STEPS_LIMIT) return "limit"
      if (index >= 0 && notes[index].text === text) return "saved"
      notes =
        index < 0
          ? [...notes, { identity, text }]
          : notes.map((note, position) => (position === index ? { identity, text } : note))
    }
    const generation = current.generation + 1
    if (!Number.isSafeInteger(generation)) return "invalid"
    const raw = JSON.stringify({ version: 1, generation, notes })
    if (raw.length > maxRecordLength) return "limit"
    profile.setItem(SESSION_NEXT_STEPS_KEY, raw)
    return profile.getItem(SESSION_NEXT_STEPS_KEY) === raw ? "saved" : "unavailable"
  } catch {
    return "unavailable"
  }
}

type ResolvedNextStep = { session: SessionSummary; workspace: WorkspaceSummary }

export function resolveNextSteps(
  identities: readonly NextStepIdentity[],
  sessions: readonly SessionSummary[],
  workspaces: readonly WorkspaceSummary[],
): (ResolvedNextStep | null)[] {
  const valid = identities.map(identityFrom)
  const wantedPaths = new Set<string>()
  const wantedProjects = new Set<string>()
  for (const identity of valid) {
    if (!identity) continue
    wantedPaths.add(identity.filePath)
    wantedProjects.add(identity.projectKey)
  }
  if (!wantedPaths.size) return valid.map(() => null)
  // One bounded, disposable pass over each catalogue. Only requested paths and
  // project keys get buckets. Any duplicate becomes ambiguous, even if one
  // row's metadata would match. Preserve literal spelling and object identity.
  const projectRows = new Map<string, WorkspaceSummary | null>()
  for (const workspace of workspaces) {
    if (!wantedProjects.has(workspace.key)) continue
    projectRows.set(workspace.key, projectRows.has(workspace.key) ? null : workspace)
  }
  const sessionRows = new Map<string, SessionSummary | null>()
  for (const session of sessions) {
    if (!wantedPaths.has(session.filePath)) continue
    sessionRows.set(session.filePath, sessionRows.has(session.filePath) ? null : session)
  }
  return valid.map((identity) => {
    if (!identity) return null
    const workspace = projectRows.get(identity.projectKey)
    const session = sessionRows.get(identity.filePath)
    if (
      !workspace ||
      workspace.path !== identity.cwd ||
      workspace.directoryMissing ||
      workspace.favoriteUnavailable ||
      !session ||
      session.source !== "omp" ||
      !session.hasMessages ||
      nextStepIdentityKey(session) !== nextStepIdentityKey(identity)
    )
      return null
    return { session, workspace }
  })
}

export function resolveNextStep(
  identity: NextStepIdentity,
  sessions: readonly SessionSummary[],
  workspaces: readonly WorkspaceSummary[],
): ResolvedNextStep | null {
  return resolveNextSteps([identity], sessions, workspaces)[0]
}

export function verifiedNextStepTarget(
  snapshot: SessionTranscript | null,
  selected: SessionSummary,
  sessions: readonly SessionSummary[],
  workspaces: readonly WorkspaceSummary[],
): NextStepIdentity | null {
  if (
    !snapshot ||
    snapshot.sourceIdentityVerified !== true ||
    snapshot.truncated ||
    snapshot.malformedRecords !== 0 ||
    snapshot.incompleteLastRecord ||
    snapshot.session.source !== "omp" ||
    !snapshot.session.hasMessages ||
    nextStepIdentityKey(snapshot.session) !== nextStepIdentityKey(selected)
  )
    return null
  const identity = identityFrom(selected)
  return identity && resolveNextStep(identity, sessions, workspaces) ? identity : null
}
