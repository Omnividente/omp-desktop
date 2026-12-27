import { invoke } from "@tauri-apps/api/core"
import { useEffect } from "react"
import { t, type Lang } from "./i18n"
import { extensionLabel } from "./extensionLabels"

export interface ExtensionItem {
  kind: string
  name: string
  scope: string
  source: string
  version: string
  latest: string
  description: string
  author: string
  detail: string
  enabled: boolean
  modified: boolean
  actions: string[]
  tools: string[]
  policy: string
  issue: string
  revision: string
}

export interface ExtensionRequest {
  op: string
  kind?: string
  name?: string
  scope?: string
  source?: string
  value?: string
  revision?: string
  version?: string
  project?: string | null
  policy?: string
}

export interface ExtensionResult {
  warnings?: { kind: string; scope: string; status: string }[]
  items: ExtensionItem[]
  history: { time: number; op: string; name: string; scope: string; status: string }[]
  checkedAt: number
}

export async function extensionRequest(request: ExtensionRequest): Promise<ExtensionResult> {
  try {
    return await invoke<ExtensionResult>("extension_request", { request })
  } catch (error) {
    throw new Error(typeof error === "string" && /^[a-z_]+$/.test(error) ? error : "failed")
  }
}

export function extensionBackgroundNotice(
  language: Lang,
  result: ExtensionResult,
): string | undefined {
  const { history, items, warnings = [] } = result
  const metadataFailed =
    warnings.some((warning) => warning.status === "metadata-failed") ||
    history.some((entry) => entry.status === "metadata-failed")
  const checkStateFailed =
    warnings.some((warning) => warning.status === "check-state-failed") ||
    history.some((entry) => entry.status === "check-state-failed")
  const otherFailures =
    warnings.some(
      (warning) =>
        !["metadata-failed", "check-state-failed", "auto-paused"].includes(warning.status),
    ) ||
    history.some(
      (entry) =>
        !["ok", "metadata-failed", "check-state-failed", "auto-paused"].includes(entry.status),
    )
  const updatesAvailable = items.some((item) => item.latest && item.latest !== item.version)
  const notices: string[] = []
  if (metadataFailed) notices.push(extensionLabel(language, "metadata-failed"))
  if (checkStateFailed) notices.push(extensionLabel(language, "check-state-failed"))
  if (otherFailures) notices.push(t(language, "extensionFailed"))
  if (updatesAvailable) {
    notices.push(t(language, "extensionUpdates"))
    if (warnings.some((warning) => warning.status === "auto-paused"))
      notices.push(extensionLabel(language, "auto-paused"))
  } else if (
    !metadataFailed &&
    !checkStateFailed &&
    !otherFailures &&
    history.some((entry) => entry.op === "update" && entry.status === "ok")
  ) {
    notices.push(t(language, "extensionUpdated"))
  }
  return notices.length ? notices.join(" ") : undefined
}

// The native side owns the persisted per-installation schedule. Timing the first
// tick here keeps workspace startup independent of OMP and remote registries.
export function useExtensionUpdates(
  enabled: boolean,
  project: string | null,
  language: Lang,
  notify: (message: string) => void,
) {
  useEffect(() => {
    if (!enabled) return
    let stopped = false
    let timer: number
    const check = async () => {
      try {
        const result = await extensionRequest({ op: "background", project })
        if (stopped) return
        const notice = extensionBackgroundNotice(language, result)
        if (notice) notify(notice)
      } catch (error) {
        if (!stopped && error instanceof Error && error.message !== "busy")
          notify(t(language, "extensionFailed"))
      } finally {
        if (!stopped) timer = window.setTimeout(check, 60 * 60 * 1000)
      }
    }
    timer = window.setTimeout(check, 30_000)
    return () => {
      stopped = true
      window.clearTimeout(timer)
    }
  }, [enabled, project, language, notify])
}
