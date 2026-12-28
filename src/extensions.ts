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

export interface ExtensionCapability {
  kind: string
  scope: string
  source: string
  op: string
  allowed: boolean
  reason?: string
}

export interface ExtensionCapabilityNotice {
  authority: string
  generation: number
}

// An event is only an invalidation hint, never permission to write.
export function extensionCapabilityStamp(
  authority: unknown,
  generation: unknown,
): ExtensionCapabilityNotice | null {
  return typeof authority === "string" &&
    /^[a-f0-9]{64}$/.test(authority) &&
    typeof generation === "number" &&
    Number.isSafeInteger(generation) &&
    generation >= 0
    ? { authority, generation }
    : null
}

export interface ExtensionResult {
  // Native admission evidence for operations without an installed row.
  capabilities?: ExtensionCapability[]
  capabilityAuthority?: string
  capabilityGeneration?: number
  runtimeVersion?: string
  warnings?: { kind: string; scope: string; status: string }[]
  items: ExtensionItem[]
  history: { time: number; op: string; name: string; scope: string; status: string }[]
  checkedAt: number
}

const installBlockReasons = new Set([
  "lockContract",
  "pluginContract",
  "untrustedProject",
  "sourcePaused",
  "npmPluginRoot",
  "unsupported",
  "unsafe",
  "unavailable",
  "missing",
  "contractPending",
])
const nativeErrorCodes = new Set([
  ...installBlockReasons,
  "mcpInstallDeferred",
  "busy",
  "conflict",
  "failed",
  "invalid",
  "modified",
  "network",
  "permission",
  "timeout",
])

// Capabilities apply only to the exact operation/source/scope. Installed
// rows retain their independently admitted action lists. An older response
// without the optional map keeps the existing native admission path.
export function extensionInstallBlock(
  capabilities: ExtensionResult["capabilities"],
  { kind, scope, source }: Pick<ExtensionRequest, "kind" | "scope" | "source">,
): string | null {
  if (capabilities === undefined) return null
  const runtimeBound = kind === "mcp" || kind === "plugin"
  const normalized = kind === "mcp" && source === "mcp-registry" ? "manual" : source
  const matches = Array.isArray(capabilities)
    ? capabilities.filter(
        (entry) =>
          entry?.kind === kind &&
          entry?.scope === scope &&
          entry?.source === normalized &&
          entry?.op === "install",
      )
    : []
  if (matches.length === 0) return runtimeBound ? "contractPending" : null
  if (matches.length !== 1) return "contractPending"
  const capability = matches[0]
  if (capability.allowed === true && (capability.reason === undefined || capability.reason === ""))
    return null
  if (capability.allowed === false && capability.reason === "contractPending")
    return "contractChecking"
  return capability.allowed === false &&
    typeof capability.reason === "string" &&
    installBlockReasons.has(capability.reason)
    ? capability.reason
    : "contractPending"
}

export async function extensionRequest(request: ExtensionRequest): Promise<ExtensionResult> {
  try {
    return await invoke<ExtensionResult>("extension_request", { request })
  } catch (error) {
    throw new Error(typeof error === "string" && nativeErrorCodes.has(error) ? error : "failed")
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
