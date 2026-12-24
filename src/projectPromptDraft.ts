import type { TranscriptEntry } from "./types"

/** A user-written note in this Desktop profile; never sourced from or sent to OMP. */
export const MAX_PROJECT_PROMPT_DRAFT_CHARS = 16_384

export interface ProjectPromptTemplateDraft {
  workspaceKey: string
  workspacePath: string
  relativePath: string
  text: string
}

export function projectTemplateDraftIssue(text: string): "empty" | "too-long" | null {
  if (text.length > MAX_PROJECT_PROMPT_DRAFT_CHARS) return "too-long"
  return text.trim() ? null : "empty"
}

const STORAGE_PREFIX = "omp-desktop.project-prompt-draft.v1:"

type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">
type DraftRead = { status: "ready"; text: string } | { status: "unavailable" }
type DraftWrite = "saved" | "changed" | "unavailable" | "too-long"

function keyFor(projectPath: string): string {
  // Use exactly the selected workspace path. Do not fold case or strip spaces.
  return STORAGE_PREFIX + JSON.stringify(projectPath)
}

function draftText(raw: string | null): string | undefined {
  if (raw === null) return ""
  // Serialized escape sequences can occupy up to six UTF-16 code units each.
  if (raw.length > MAX_PROJECT_PROMPT_DRAFT_CHARS * 6 + 2) return undefined
  const value: unknown = JSON.parse(raw)
  if (typeof value !== "string" || value.length > MAX_PROJECT_PROMPT_DRAFT_CHARS) return undefined
  return value
}

export function readProjectPromptDraft(projectPath: string, storage?: DraftStorage): DraftRead {
  if (!projectPath) return { status: "unavailable" }
  try {
    const text = draftText((storage ?? window.localStorage).getItem(keyFor(projectPath)))
    return text === undefined ? { status: "unavailable" } : { status: "ready", text }
  } catch {
    return { status: "unavailable" }
  }
}

export function saveProjectPromptDraft(
  projectPath: string,
  expectedText: string,
  nextText: string,
  storage?: DraftStorage,
): DraftWrite {
  if (nextText.length > MAX_PROJECT_PROMPT_DRAFT_CHARS) return "too-long"
  if (!projectPath) return "unavailable"
  try {
    const profile = storage ?? window.localStorage
    const key = keyFor(projectPath)
    const previous = draftText(profile.getItem(key))
    if (previous === undefined) return "unavailable"
    if (previous !== expectedText) return "changed"
    if (nextText === "") profile.removeItem(key)
    else profile.setItem(key, JSON.stringify(nextText))
    return "saved"
  } catch {
    return "unavailable"
  }
}

/** Only the exact loaded textual part of a saved user message is reusable. */
export function projectDraftMessageText(entry: TranscriptEntry): string | null {
  const text = entry.dialogueText
  return entry.category === "dialogue" &&
    entry.role.trim().toLowerCase() === "user" &&
    typeof text === "string" &&
    text.length <= MAX_PROJECT_PROMPT_DRAFT_CHARS &&
    text.trim()
    ? text
    : null
}
