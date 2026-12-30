import { backendErrorCode } from "./api"
import { t, type Lang } from "./i18n"
import type { ImportItemResult } from "./types"

/** Import can reject an active session in this Desktop, not only another process. */
export function importFailureMessage(item: ImportItemResult, language: Lang): string {
  const detail = item.message ?? item.sourcePath
  const code = backendErrorCode(item.message)
  if (code === "session_import_invalid_encoding") {
    return t(language, "importSessionInvalidUtf8")
  }
  if (code === "session_import_invalid_codex_json") {
    return t(language, "importSessionInvalidCodexJson")
  }
  if (code === "session_import_thread_identity") {
    return `${t(language, "importSessionThreadIdentity")}\n${detail}`
  }
  if (code !== "session_lease_active") return detail
  // Keep the original diagnostic: it can contain a target path absent from the result.
  return `${t(language, "importSessionInUse")}\n${detail}`
}
