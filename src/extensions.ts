import { invoke } from "@tauri-apps/api/core"
import { useEffect } from "react"
import { t, type Lang } from "./i18n"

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
        const { history, items, warnings } = await extensionRequest({ op: "background", project })
        if (stopped) return
        if (warnings?.length || history.some((entry) => entry.status !== "ok"))
          notify(t(language, "extensionFailed"))
        else if (items.some((item) => item.latest && item.latest !== item.version))
          notify(t(language, "extensionUpdates"))
        else if (history.some((entry) => entry.op === "update"))
          notify(t(language, "extensionUpdated"))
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
