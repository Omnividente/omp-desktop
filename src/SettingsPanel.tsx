import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react"
import { confirm, open } from "@tauri-apps/plugin-dialog"
import { openUrl } from "@tauri-apps/plugin-opener"
import {
  bootstrap,
  desktopUpdateReconcileSettings,
  errorMessage,
  loadOmpConfig,
  OMP_CONFIG_STALE_MS,
  refreshOmpConfig,
  type OmpConfigReadWitness,
  saveSettingsBundle,
  settingsUnavailableDetails,
} from "./api"
import { Icon } from "./Icon"
import { KeyboardShortcuts } from "./KeyboardShortcuts"
import {
  SettingsJump,
  type OperationSearchEntry,
  type SettingDestination,
  type SettingsSection,
} from "./SettingsJump"
import {
  resolveLang,
  roleDescription,
  roleLabel,
  statusDescription,
  statusLabel,
  t,
  thinkingLevelLabel,
  type Lang,
  type UiKey,
} from "./i18n"
import { localeTag } from "./uiUtils"
import { AgentDefinitionPassport } from "./AgentDefinitionPassport"
import { ExtensionsPanel } from "./ExtensionsPanel"
import { ModelPicker } from "./ModelPicker"
import { ModelContextEditor } from "./ModelContextEditor"
import { useModalFocus } from "./useModalFocus"
import { SupportEnvironmentReport } from "./SupportEnvironmentReport"
import "./WorkspaceDialogs.css"
import type {
  AppSettings,
  BootstrapPayload,
  DesktopTheme,
  SettingsSavePayload,
  SettingsSaveRequest,
  OmpConfigSnapshot,
  OmpAccountUsageInfo,
  OmpAgentInfo,
  OmpAgentChange,
  OmpRoleInfo,
  OmpModelInfo,
  OmpCredentialInfo,
  OmpCustomProviderRequest,
  OmpOperationalChange,
  OmpOperationalSetting,
  RuntimeInfo,
} from "./types"

function operationLabels(key: string): [UiKey, UiKey] | undefined {
  switch (key) {
    case "steeringTarget":
      return ["operationSteeringTarget", "operationSteeringTargetHelp"]
    case "modelRoleStorage":
      return ["operationRoleStorage", "operationRoleStorageHelp"]
    case "input.confirmClear":
      return ["operationConfirmClear", "operationConfirmClearHelp"]
    case "input.confirmExit":
      return ["operationConfirmExit", "operationConfirmExitHelp"]
    case "input.confirmInterrupt":
      return ["operationConfirmInterrupt", "operationConfirmInterruptHelp"]
  }
}

function operationHelp(language: Lang, setting: OmpOperationalSetting, key: UiKey): string {
  const help = t(language, key)
  return setting.key === "modelRoleStorage" && setting.choices.includes("session")
    ? help + (language === "zh" ? "" : " ") + t(language, "operationRoleStoragePresetHelp")
    : help
}

// The global search receives display metadata only, not current values or drafts.
function operationSearchEntry(
  language: Lang,
  setting: OmpOperationalSetting,
): OperationSearchEntry {
  const labels = operationLabels(setting.key)
  return {
    key: setting.key,
    label: labels ? t(language, labels[0]) : setting.key,
    description: labels
      ? `${setting.description} ${operationHelp(language, setting, labels[1])}`
      : setting.description,
  }
}

function operationMatchesQuery(
  language: Lang,
  setting: OmpOperationalSetting,
  search: string,
): boolean {
  const query = search.trim().toLocaleLowerCase()
  if (!query) return true
  const labels = operationLabels(setting.key)
  const localized = labels
    ? t(language, labels[0]) + " " + operationHelp(language, setting, labels[1])
    : ""
  return `${setting.key} ${setting.description} ${localized} ${t(language, OPERATION_LABELS[setting.category])}`
    .toLocaleLowerCase()
    .includes(query)
}

function operationChoice(language: Lang, key: string, choice: string): string {
  if (key === "steeringTarget") {
    if (choice === "steer") return t(language, "operationSteeringDirect")
    if (choice === "aside") return t(language, "operationSteeringAside")
    return choice
  }
  if (key === "modelRoleStorage") {
    switch (choice) {
      case "global":
        return t(language, "operationRoleStorageGlobal")
      case "project":
        return t(language, "operationRoleStorageProject")
      case "session":
        return t(language, "operationRoleStorageSession")
      default:
        return choice
    }
  }
  switch (choice) {
    case "off":
      return t(language, "operationConfirmOff")
    case "double":
      return t(language, "operationConfirmDouble")
    case "confirm":
      return t(language, "operationConfirmAsk")
    default:
      return choice
  }
}

function SettingsDraftReview({
  language,
  fields,
}: {
  language: Lang
  fields: readonly Parameters<typeof t>[1][]
}) {
  const [expanded, setExpanded] = useState(false)
  const listId = useId()
  const label = t(language, "settingsDraftReview")
  return (
    <div className="settings-draft-review">
      <button
        type="button"
        className="button secondary"
        aria-expanded={expanded}
        aria-controls={listId}
        onClick={() => setExpanded((open) => !open)}
      >
        {label}
      </button>
      <ul id={listId} aria-label={label} hidden={!expanded} tabIndex={0}>
        {fields.map((field) => (
          <li key={field}>{t(language, field)}</li>
        ))}
      </ul>
    </div>
  )
}

function SettingsDiscardConfirmation({
  language,
  onKeepEditing,
  onDiscard,
}: {
  language: Lang
  onKeepEditing: () => void
  onDiscard: () => void
}) {
  const dialogRef = useRef<HTMLElement>(null)
  const keepEditingRef = useRef<HTMLButtonElement>(null)
  const handleKeyDown = useModalFocus(dialogRef, onKeepEditing)
  useLayoutEffect(() => {
    keepEditingRef.current?.focus({ preventScroll: true })
  }, [])
  return (
    <div
      className="settings-backdrop"
      style={{ alignItems: "center", justifyContent: "center" }}
      role="presentation"
      onMouseDown={(event) => {
        event.stopPropagation()
        onKeepEditing()
      }}
    >
      <section
        className="settings-panel"
        style={{
          width: "min(440px, calc(100vw - 32px))",
          height: "auto",
          maxHeight: "calc(100vh - 32px)",
          overflowY: "auto",
        }}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="settings-discard-title"
        aria-describedby="settings-discard-description"
        ref={dialogRef}
        tabIndex={-1}
        onKeyDown={handleKeyDown}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="settings-header">
          <div>
            <h2 id="settings-discard-title">{t(language, "settingsDiscardTitle")}</h2>
            <p id="settings-discard-description">{t(language, "settingsDiscardDescription")}</p>
          </div>
        </header>
        <footer className="settings-actions">
          <button
            className="button primary"
            type="button"
            ref={keepEditingRef}
            onClick={onKeepEditing}
          >
            {t(language, "settingsKeepEditing")}
          </button>
          <button className="button secondary" type="button" onClick={onDiscard}>
            {t(language, "settingsDiscardChanges")}
          </button>
        </footer>
      </section>
    </div>
  )
}

const OMP_PROBE_SOURCE_LABELS = {
  configured: "ompProbeSourceConfigured",
  environment: "ompProbeSourceEnvironment",
  localInstall: "ompProbeSourceLocalInstall",
  userLocalBin: "ompProbeSourceUserLocalBin",
  userNpmBin: "ompProbeSourceUserNpmBin",
  systemLocalBin: "ompProbeSourceSystemLocalBin",
  searchPath: "ompProbeSourceSearchPath",
} as const

const OMP_PROBE_REASON_LABELS = {
  pathUnavailable: "ompProbePathUnavailable",
  launchFailed: "ompProbeLaunchFailed",
  timeout: "ompProbeTimeout",
  outputLimit: "ompProbeOutputLimit",
  ioFailed: "ompProbeIoFailed",
  unsuccessfulExit: "ompProbeUnsuccessfulExit",
  emptyVersion: "ompProbeEmptyVersion",
} as const

function ompProbeFailureMessage(value: unknown, language: Lang): string {
  const failure =
    value !== null && typeof value === "object" ? (value as Record<string, unknown>) : undefined
  const source = failure?.source
  const reason = failure?.reason
  const sourceKey =
    typeof source === "string" && Object.hasOwn(OMP_PROBE_SOURCE_LABELS, source)
      ? OMP_PROBE_SOURCE_LABELS[source as keyof typeof OMP_PROBE_SOURCE_LABELS]
      : "ompProbeSourceUnknown"
  const reasonKey =
    typeof reason === "string" && Object.hasOwn(OMP_PROBE_REASON_LABELS, reason)
      ? OMP_PROBE_REASON_LABELS[reason as keyof typeof OMP_PROBE_REASON_LABELS]
      : "ompProbeUnknown"
  return `${t(language, sourceKey)}: ${t(language, reasonKey)}`
}

interface SettingsPanelProps {
  extensionProject?: string | null
  appVersion?: string
  settings: AppSettings
  runtime: RuntimeInfo
  initialOmpConfig: OmpConfigSnapshot | null
  onClose: () => void
  onRecheckRuntime?: (beforePublish?: (next: RuntimeInfo) => void) => Promise<void>
  onRuntimeVersion?: (version: string) => void
  recheckingRuntime?: boolean
  runtimeRefreshPending?: boolean
  onSaveStarted?: (desktopOnly: boolean) => number
  onSaveFinished?: (generation?: number) => void
  onSaved: (payload: SettingsSavePayload, generation?: number) => void
  onReconciled?: (payload: BootstrapPayload, generation?: number) => void
  onConfigLoaded?: (snapshot: OmpConfigSnapshot, source: RuntimeInfo) => void
  onConfigReadStarted?: () => OmpConfigReadWitness & {
    record: (snapshot: OmpConfigSnapshot, sessionRoot: string) => void
  }
  onError: (message: string) => void
  onNotice?: (message: string) => void
}

// Classify the actual submission, not UI dirty flags. Newly added fields
// must be reviewed before a previous OMP observation may survive this save.
const desktopPreviewFields = new Set([
  "ompExecutable",
  "sessionRoot",
  "language",
  "desktopTheme",
  "desktopUpdatePrereleases",
  "completedAnswersExpandFill",
  "appFontFamily",
  "appFontSize",
  "terminalFontFamily",
  "terminalFontSize",
])
function onlyDesktopSettings(request: SettingsSaveRequest, baseline: AppSettings) {
  return (
    request.ompConfig === null &&
    request.update.ompExecutable === baseline.ompExecutable &&
    request.update.sessionRoot === baseline.sessionRoot &&
    Object.keys(request.update).every((key) => desktopPreviewFields.has(key))
  )
}

const CONFIG_REFRESH_COOLDOWN_MS = 30_000
const MANAGED_PROVIDER_KEY_PREFIX = "OMP_DESKTOP_PROVIDER_"
const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max", "auto"]
const PRIMARY_MODEL_ROLES = ["default", "smol", "slow", "plan"]

function modelsForRole(models: OmpModelInfo[], role: string): OmpModelInfo[] {
  const kinds =
    role === "image"
      ? ["image"]
      : role === "web"
        ? ["search", "chat"]
        : role === "speech"
          ? ["tts"]
          : role === "dictation"
            ? ["stt"]
            : role === "judge"
              ? ["judge", "tiny", "chat"]
              : role === "tiny" || role === "memory"
                ? ["tiny", "chat"]
                : ["chat"]
  return models.filter((model) => kinds.includes(model.kind ?? "chat"))
}

type AgentDraft = Pick<OmpAgentInfo, "enabled" | "modelOverride">

function agentOverridesEqual(left: string[] | null, right: string[] | null): boolean {
  if (left === right) return true
  if (left === null || right === null) return false
  return left.length === right.length && left.every((selector, index) => selector === right[index])
}
function providerEnvDraft(keys: string[]) {
  return Object.fromEntries(keys.map((key) => [key, ""]))
}

type SubmittedConfigDraft = Pick<
  OmpConfigSnapshot,
  "advisorEnabled" | "autoResume" | "defaultThinkingLevel" | "proxyProviders" | "disabledProviders"
> & { removedCustomProviders: string[]; proxyDisableRevisions: ReadonlyMap<string, number> }

function reconcileProviderList(
  current: string[],
  submitted: string[],
  committed: string[],
  editedProviders?: ReadonlySet<string>,
) {
  return [...new Set([...committed, ...current])]
    .filter((provider) =>
      editedProviders?.has(provider) || current.includes(provider) !== submitted.includes(provider)
        ? current.includes(provider)
        : committed.includes(provider),
    )
    .sort()
}

type OperationalDraft = { value: string; reset: boolean }
const OPERATION_CATEGORIES = ["agent", "context", "retry", "tools", "terminal", "tasks"] as const
const OPERATION_LABELS = {
  agent: "operationsAgent",
  context: "operationsContext",
  retry: "operationsRetry",
  tools: "operationsTools",
  terminal: "operationsTerminal",
  tasks: "operationsTasks",
} as const

interface FallbackChainDraft {
  id: string
  key: string
  selectors: string[]
}

function serializeFallbackChains(
  drafts: FallbackChainDraft[],
  language: Lang,
): Record<string, string[]> {
  const chains: Record<string, string[]> = Object.create(null)
  for (const draft of drafts) {
    const key = draft.key.trim()
    if (!key) {
      throw new Error(t(language, "fallbackEmptyKeyError"))
    }
    if (Object.hasOwn(chains, key)) {
      throw new Error(t(language, "fallbackDuplicateKeyError"))
    }
    const selectors = draft.selectors.map((selector) => selector.trim())
    if (selectors.some((selector) => !selector)) {
      throw new Error(t(language, "fallbackEmptyModelError"))
    }
    chains[key] = selectors
  }
  return chains
}

function fallbackChainsEqual(
  left: Record<string, string[]>,
  right: Record<string, string[]>,
): boolean {
  const leftKeys = Object.keys(left).sort()
  const rightKeys = Object.keys(right).sort()
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key, index) =>
        key === rightKeys[index] &&
        left[key].length === right[key].length &&
        left[key].every((selector, selectorIndex) => selector === right[key][selectorIndex]),
    )
  )
}
function credentialSourceLabel(language: Lang, source: OmpCredentialInfo["source"]): string {
  switch (source) {
    case "desktop":
      return t(language, "credentialSourceDesktop")
    case "environment":
      return t(language, "credentialSourceEnvironment")
    case "command":
      return t(language, "credentialSourceCommand")
    case "omp":
      return t(language, "credentialSourceOmp")
    default:
      return t(language, "credentialSourceModels")
  }
}

function credentialStatusLabel(language: Lang, credential: OmpCredentialInfo): string {
  if (credential.status === "disabled") return t(language, "providerDisabled")
  if (
    credential.status === "auth-error" ||
    credential.status === "limited" ||
    credential.status === "exhausted" ||
    credential.status === "unavailable"
  ) {
    return statusLabel(language, credential.status)
  }
  if (!credential.available || credential.status === "missing") {
    return t(language, "credentialMissing")
  }
  return t(
    language,
    credential.status === "ready" || credential.status === "ok"
      ? "credentialReady"
      : "credentialConfigured",
  )
}

function isScopedChatRoute(provider: string, routeId: string): boolean {
  return (provider === "stencil" || provider === "zai") && routeId === `${provider}:chat`
}

function hasScopedChatEstimate(account: OmpAccountUsageInfo): boolean {
  return (
    account.status === "limited" &&
    account.routingEvidence === "usage" &&
    account.routingEligible &&
    account.routes.some(
      (route) => isScopedChatRoute(account.provider, route.id) && route.routingEligible,
    )
  )
}

function accountStatusLabel(language: Lang, account: OmpAccountUsageInfo): string {
  if (hasScopedChatEstimate(account)) return t(language, "accountStatusChatEstimate")
  if (
    account.status === "limited" &&
    account.routingEligible &&
    account.routes.some((route) => route.status === "unavailable")
  ) {
    return t(language, "accountStatusPartial")
  }
  const keys = {
    ready: "accountStatusReady",
    limited: "accountStatusLimited",
    exhausted: "accountStatusExhausted",
    unavailable: "accountStatusUnavailable",
    unknown: "accountStatusUnknown",
    disabled: "accountStatusDisabled",
  } as const
  return t(language, keys[account.status])
}

function accountCredentialTypeLabel(
  language: Lang,
  type: OmpAccountUsageInfo["credentialType"],
): string {
  if (type === "oauth") return t(language, "accountCredentialOauth")
  if (type === "api_key") return t(language, "accountCredentialApiKey")
  return t(language, "accountCredentialUnknown")
}

function accountRoutingLabel(language: Lang, account: OmpAccountUsageInfo): string {
  if (hasScopedChatEstimate(account)) return t(language, "accountRoutingChatAllowedByLimits")
  if (account.routingEvidence === "usage") {
    if (!account.routingEligible && account.status === "unavailable") {
      return t(language, "accountRoutingUnavailable")
    }
    return t(
      language,
      account.routingEligible ? "accountRoutingAllowedByLimits" : "accountRoutingBlockedByLimits",
    )
  }
  if (account.routingEvidence === "unknown") return t(language, "accountRoutingUnknown")
  return t(
    language,
    account.routingEligible ? "accountRoutingEligible" : "accountRoutingIneligible",
  )
}

function accountRouteStatusLabel(
  language: Lang,
  status: OmpAccountUsageInfo["routes"][number]["status"],
): string {
  if (status === "ready") return t(language, "accountStatusReady")
  if (status === "limited") return t(language, "accountStatusLimited")
  if (status === "exhausted") return t(language, "accountStatusExhausted")
  if (status === "unavailable") return t(language, "accountStatusUnavailable")
  return t(language, "accountStatusUnknown")
}

// Usage timestamps cross a u64 bridge, whose range exceeds JavaScript Date.
function accountTimestamp(value: number | null | undefined): number | null {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    Number.isFinite(new Date(value).getTime())
    ? value
    : null
}

// A fresh CLI envelope can contain older per-account reports. Future times cannot prove freshness.
function usageReportAge(timestamp: number | null, now: number): "recent" | "old" | "unknown" {
  if (timestamp === null || timestamp > now) return "unknown"
  return now - timestamp > OMP_CONFIG_STALE_MS ? "old" : "recent"
}

function AccountCredits({
  language,
  account,
  now,
}: {
  language: Lang
  account: OmpAccountUsageInfo
  now: number
}) {
  const credits = account.credits
  if (
    account.provider !== "openai-codex" ||
    account.credentialType === "api_key" ||
    !credits ||
    credits.unit !== "credits"
  )
    return null
  const fundingLabels = {
    included: "accountCreditsFundingIncluded",
    credits: "accountCreditsFundingCredits",
    blocked: "accountCreditsFundingBlocked",
    unknown: "accountCreditsFundingUnknown",
  } as const
  if (!Object.hasOwn(fundingLabels, credits.funding)) return null
  const balance = credits.balance ?? t(language, "accountCreditsBalanceUnknown")
  const age = credits.ageUnverified === true ? "unknown" : usageReportAge(account.fetchedAt, now)
  return (
    <section className="provider-account-credits" aria-label={t(language, "accountCreditsTitle")}>
      <strong>{t(language, "accountCreditsTitle")}</strong>
      <dl>
        <div>
          <dt>{t(language, "accountCreditsBalance")}</dt>
          <dd>
            <bdi>{balance}</bdi>
          </dd>
        </div>
        {credits.hasCredits !== undefined && (
          <div>
            <dt>{t(language, "accountCreditsPossession")}</dt>
            <dd>
              {t(language, credits.hasCredits ? "accountCreditsPresent" : "accountCreditsAbsent")}
            </dd>
          </div>
        )}
        <div>
          <dt>{t(language, "accountCreditsFunding")}</dt>
          <dd>{t(language, fundingLabels[credits.funding])}</dd>
        </div>
        {credits.includedUsageAllowed !== undefined && (
          <div>
            <dt>{t(language, "accountCreditsIncluded")}</dt>
            <dd>
              {t(
                language,
                credits.includedUsageAllowed
                  ? "accountCreditsIncludedAllowed"
                  : "accountCreditsIncludedDenied",
              )}
            </dd>
          </div>
        )}
      </dl>
      {credits.unlimited === true && <small>{t(language, "accountCreditsUnlimited")}</small>}
      {credits.overageLimitReached === true && (
        <small>{t(language, "accountCreditsOverageCap")}</small>
      )}
      {credits.spendCapReached === true && <small>{t(language, "accountCreditsSpendCap")}</small>}
      {age !== "recent" && (
        <small>
          {t(language, age === "old" ? "accountCreditsAgeOld" : "accountCreditsAgeUnknown")}
        </small>
      )}
    </section>
  )
}

function formatAccountCountdown(language: Lang, target: number, now: number): string {
  const remainingSeconds = Math.max(0, Math.ceil((target - now) / 1_000))
  if (remainingSeconds === 0) return t(language, "accountCountdownNow")
  const days = Math.floor(remainingSeconds / 86_400)
  const hours = Math.floor((remainingSeconds % 86_400) / 3_600)
  const minutes = Math.floor((remainingSeconds % 3_600) / 60)
  const seconds = remainingSeconds % 60
  const units =
    language === "en"
      ? ["d", "h", "m", "s"]
      : language === "zh"
        ? ["天", "时", "分", "秒"]
        : ["д", "ч", "м", "с"]
  if (days > 0) return `${days}${units[0]} ${hours}${units[1]}`
  if (hours > 0) return `${hours}${units[1]} ${minutes}${units[2]}`
  if (minutes > 0) return `${minutes}${units[2]} ${seconds}${units[3]}`
  return `${seconds}${units[3]}`
}

function formatAccountTimestamp(language: Lang, timestamp: number): string {
  return new Intl.DateTimeFormat(localeTag(language), {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(timestamp)
}

function formatAccountPercent(language: Lang, percent: number): string {
  return new Intl.NumberFormat(localeTag(language), {
    maximumFractionDigits: 2,
  }).format(Math.min(100, Math.max(0, percent)))
}

function accountReasonLabel(language: Lang, reason: string): string {
  if (reason === "usage limits were not reported") return t(language, "accountReasonNotReported")
  if (reason === "credential disabled; sign in again") return t(language, "accountReasonDisabled")
  return reason
}

function catalogProfileName(snapshot: OmpConfigSnapshot | null): string | null | undefined {
  const name = snapshot?.resumeProfileScope?.catalogProfile
  if (name === null) return null // Explicit default profile; an absent scope is unknown.
  if (
    typeof name !== "string" ||
    !name.trim() ||
    name === "." ||
    name === ".." ||
    /[/\\]/.test(name) ||
    /^[a-z]:/i.test(name)
  )
    return undefined
  return name
}

export function SettingsPanel({
  extensionProject = null,
  appVersion,
  settings,
  runtime,
  initialOmpConfig,
  onClose,
  onSaveStarted,
  onSaveFinished,
  onRecheckRuntime,
  onRuntimeVersion,
  recheckingRuntime = false,
  runtimeRefreshPending = false,
  onReconciled,
  onSaved,
  onConfigLoaded,
  onConfigReadStarted,
  onError,
  onNotice,
}: SettingsPanelProps) {
  const lang: Lang = resolveLang(settings.language)
  const panelRef = useRef<HTMLElement>(null)

  const [discardOpen, setDiscardOpen] = useState(false)
  const dismissTriggerRef = useRef<HTMLElement | null>(null)

  const executableInputRef = useRef<HTMLInputElement>(null)
  const [executable, setExecutable] = useState(settings.ompExecutable ?? "")
  const [sessionRoot, setSessionRoot] = useState(settings.sessionRoot ?? "")
  const [language, setLanguage] = useState<Lang>(lang)
  const [desktopTheme, setDesktopTheme] = useState<DesktopTheme>(settings.desktopTheme ?? "dark")
  const [desktopUpdatePrereleases, setDesktopUpdatePrereleases] = useState(
    settings.desktopUpdatePrereleases,
  )
  const [completedAnswersExpandFill, setCompletedAnswersExpandFill] = useState(
    settings.completedAnswersExpandFill,
  )
  const settingsBaselineRef = useRef(settings)
  const generalDraftRevisionsRef = useRef(new Map<string, number>())
  const markGeneralDraft = (field: string) => {
    const revisions = generalDraftRevisionsRef.current
    revisions.set(field, (revisions.get(field) ?? 0) + 1)
  }
  const [saving, setSaving] = useState(false)
  const [writingModelContext, setWritingModelContext] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saveSucceeded, setSaveSucceeded] = useState(false)
  const [loadingConfig, setLoadingConfig] = useState(false)
  const [loadingSlow, setLoadingSlow] = useState(false)
  const [ompConfig, setOmpConfig] = useState<OmpConfigSnapshot | null>(initialOmpConfig)
  const latestOmpConfig = useRef(ompConfig)
  useLayoutEffect(() => {
    latestOmpConfig.current = ompConfig
  }, [ompConfig])
  const configGenerationRef = useRef(0)
  const disposedRef = useRef(false)
  const configRuntimeRef = useRef<RuntimeInfo | null>(initialOmpConfig ? runtime : null)
  const invalidateConfig = useCallback(() => ++configGenerationRef.current, [])
  const [configError, setConfigError] = useState<string | null>(null)
  const [clockNow, setClockNow] = useState(() => Date.now())
  const [refreshCooldownUntil, setRefreshCooldownUntil] = useState(0)
  const [catalogConfirmedGeneration, setCatalogConfirmedGeneration] = useState<number | null>(null)
  const [openRole, setOpenRole] = useState<string | null>(null)
  const [roleDrafts, setRoleDrafts] = useState<Record<string, string>>(() =>
    Object.fromEntries(initialOmpConfig?.roles.map((role) => [role.role, role.selector]) ?? []),
  )
  const [agentSearch, setAgentSearch] = useState("")
  const agentSearchRef = useRef<HTMLInputElement>(null)
  const [agentDrafts, setAgentDrafts] = useState<Record<string, AgentDraft>>({})
  const [advisorEnabled, setAdvisorEnabled] = useState(initialOmpConfig?.advisorEnabled ?? false)
  const [autoResume, setAutoResume] = useState(initialOmpConfig?.autoResume ?? false)
  const [thinkingLevel, setThinkingLevel] = useState(
    initialOmpConfig?.defaultThinkingLevel ?? "medium",
  )
  const [modelFallbackEnabled, setModelFallbackEnabled] = useState(
    initialOmpConfig?.modelFallbackEnabled ?? true,
  )
  const fallbackDraftSequence = useRef(0)
  const [fallbackChains, setFallbackChains] = useState<FallbackChainDraft[]>(() =>
    Object.entries(initialOmpConfig?.fallbackChains ?? {}).map(([key, selectors]) => ({
      id: `fallback-chain-${fallbackDraftSequence.current++}`,
      key,
      selectors,
    })),
  )
  const [proxyProviders, setProxyProviders] = useState<string[]>(
    initialOmpConfig?.proxyProviders ?? [],
  )
  const proxyDisableRevisionsRef = useRef(new Map<string, number>())
  const [disabledProviders, setDisabledProviders] = useState<string[]>(
    initialOmpConfig?.disabledProviders ?? [],
  )
  const [removedCustomProviders, setRemovedCustomProviders] = useState<string[]>([])
  const [customProviderId, setCustomProviderId] = useState("")
  const [customProviderUrl, setCustomProviderUrl] = useState("")
  const [customProviderApi, setCustomProviderApi] =
    useState<OmpCustomProviderRequest["api"]>("openai-completions")
  const [customProviderKey, setCustomProviderKey] = useState("")
  const [appFontFamily, setAppFontFamily] = useState(settings.appFontFamily)
  const [appFontSize, setAppFontSize] = useState(settings.appFontSize)
  const [terminalFontFamily, setTerminalFontFamily] = useState(
    settings.terminalFontFamily ?? "monospace",
  )
  const [terminalFontSize, setTerminalFontSize] = useState(String(settings.terminalFontSize ?? 14))
  const [providerEnv, setProviderEnv] = useState<Record<string, string>>(() =>
    providerEnvDraft(settings.providerEnvKeys ?? []),
  )
  const providerEnvKeysRef = useRef(settings.providerEnvKeys)
  const [newKeyName, setNewKeyName] = useState("OPENAI_API_KEY")
  const [newKeyValue, setNewKeyValue] = useState("")
  const [addedKeyName, setAddedKeyName] = useState("OPENAI_API_KEY")
  const [activeSection, setActiveSection] = useState<SettingsSection>("general")
  const [settingDestination, setSettingDestination] = useState<SettingDestination | null>(null)
  const [operationDrafts, setOperationDrafts] = useState<Record<string, OperationalDraft>>({})
  const [operationSearch, setOperationSearch] = useState("")
  const [operationCategory, setOperationCategory] = useState("all")
  const [operationsModifiedOnly, setOperationsModifiedOnly] = useState(false)

  const nextFallbackChainId = () => `fallback-chain-${fallbackDraftSequence.current++}`
  const fallbackDraftsFromSnapshot = (chains: Record<string, string[]>) =>
    Object.entries(chains).map(([key, selectors]) => ({
      id: nextFallbackChainId(),
      key,
      selectors,
    }))

  const acceptConfig = (snapshot: OmpConfigSnapshot | null, submitted?: SubmittedConfigDraft) => {
    const disabledSinceSubmission = submitted
      ? new Set(
          [...proxyDisableRevisionsRef.current]
            .filter(
              ([provider, revision]) => revision !== submitted.proxyDisableRevisions.get(provider),
            )
            .map(([provider]) => provider),
        )
      : undefined
    setOmpConfig(snapshot)
    setOperationDrafts({})
    setRoleDrafts(
      Object.fromEntries(snapshot?.roles.map((role) => [role.role, role.selector]) ?? []),
    )
    setAgentDrafts({})
    setOpenRole(null)
    // A save advances the baseline, but controls that remain editable may have newer drafts.
    setAdvisorEnabled((current) =>
      submitted && current !== submitted.advisorEnabled
        ? current
        : (snapshot?.advisorEnabled ?? false),
    )
    setAutoResume((current) =>
      submitted && current !== submitted.autoResume ? current : (snapshot?.autoResume ?? false),
    )
    setThinkingLevel((current) =>
      submitted && current !== submitted.defaultThinkingLevel
        ? current
        : (snapshot?.defaultThinkingLevel ?? "medium"),
    )
    setModelFallbackEnabled(snapshot?.modelFallbackEnabled ?? true)
    setFallbackChains(fallbackDraftsFromSnapshot(snapshot?.fallbackChains ?? {}))
    setProxyProviders((current) =>
      submitted
        ? reconcileProviderList(
            current,
            submitted.proxyProviders,
            snapshot?.proxyProviders ?? [],
            disabledSinceSubmission,
          )
        : (snapshot?.proxyProviders ?? []),
    )
    setDisabledProviders((current) =>
      submitted
        ? reconcileProviderList(
            current,
            submitted.disabledProviders,
            snapshot?.disabledProviders ?? [],
          )
        : (snapshot?.disabledProviders ?? []),
    )
    setRemovedCustomProviders((current) =>
      submitted
        ? current.filter((provider) => !submitted.removedCustomProviders.includes(provider))
        : [],
    )
    setClockNow(Date.now())
  }

  const acceptCatalog = (snapshot: OmpConfigSnapshot) => {
    setOmpConfig((current) =>
      current
        ? {
            ...current,
            models: snapshot.models,
            roles: [
              ...current.roles.map(
                (role) =>
                  snapshot.roles.find(
                    (fresh) => fresh.role === role.role && fresh.selector === role.selector,
                  ) ?? role,
              ),
              ...snapshot.roles.filter(
                (role) => !current.roles.some((old) => old.role === role.role),
              ),
            ],
            agents: [
              ...(current.agents ?? []).map((agent) => {
                const fresh = snapshot.agents?.find((candidate) => candidate.name === agent.name)
                return fresh
                  ? { ...fresh, enabled: agent.enabled, modelOverride: agent.modelOverride }
                  : agent
              }),
              ...(snapshot.agents ?? []).filter(
                (agent) => !(current.agents ?? []).some((old) => old.name === agent.name),
              ),
            ],
            agentSettingsSupported: snapshot.agentSettingsSupported,
            accounts: snapshot.accounts,
            usageObservedAt: snapshot.usageObservedAt,
            credentials: snapshot.credentials,
            resumeProfileScope: snapshot.resumeProfileScope,
            warnings: snapshot.warnings,
          }
        : snapshot,
    )
  }

  const refreshConfig = async (
    forceCatalog = false,
    requestRuntime = runtime,
    resetDrafts = false,
  ) => {
    const generation = invalidateConfig()
    const isCurrent = () => !disposedRef.current && generation === configGenerationRef.current
    configRuntimeRef.current = requestRuntime
    if (disposedRef.current) return
    setConfigError(null)
    setLoadingConfig(requestRuntime.ompAvailable)
    const recordRead = onConfigReadStarted?.()
    if (!requestRuntime.ompAvailable) return
    if (forceCatalog) {
      const requestedAt = Date.now()
      setClockNow(requestedAt)
      setRefreshCooldownUntil(requestedAt + CONFIG_REFRESH_COOLDOWN_MS)
    }
    try {
      let request: Promise<OmpConfigSnapshot> | undefined
      if (forceCatalog && onRecheckRuntime) {
        // Start the forced read before App publishes the version. Otherwise
        // the ordinary runtime effect can supersede this request with a cached read.
        await onRecheckRuntime((checked) => {
          if (!isCurrent() || !checked.ompAvailable) return
          if (checked.ompExecutable !== requestRuntime.ompExecutable) return
          requestRuntime = checked
          configRuntimeRef.current = checked
          request = refreshOmpConfig(checked, recordRead)
        })
        if (!request) return
      } else {
        request = forceCatalog
          ? refreshOmpConfig(requestRuntime, recordRead)
          : loadOmpConfig(requestRuntime, recordRead)
      }
      const snapshot = await request
      if (isCurrent()) {
        if (ompConfig && !resetDrafts) acceptCatalog(snapshot)
        else acceptConfig(snapshot)
        if (forceCatalog && snapshot.modelCatalogRefreshed === true) {
          setCatalogConfirmedGeneration(generation)
        }
        recordRead?.record(snapshot, requestRuntime.sessionRoot)
        onConfigLoaded?.(snapshot, requestRuntime)
      }
    } catch (error) {
      if (!isCurrent()) return
      const message = errorMessage(error, language)
      setConfigError(message)
      if (!settingsUnavailableDetails(error)) onError(message)
    } finally {
      if (isCurrent()) setLoadingConfig(false)
    }
  }

  useLayoutEffect(() => {
    disposedRef.current = false
    return () => {
      disposedRef.current = true
      invalidateConfig()
      configRuntimeRef.current = null
    }
  }, [invalidateConfig])

  useEffect(() => {
    const previous = configRuntimeRef.current
    if (
      previous?.ompAvailable === runtime.ompAvailable &&
      previous.ompExecutable === runtime.ompExecutable &&
      previous.ompVersion === runtime.ompVersion
    )
      return
    if (previous === null && initialOmpConfig) {
      configRuntimeRef.current = runtime
      acceptConfig(initialOmpConfig)
      return
    }
    // A replacement at the same path changes the catalog, not the user's draft.
    const resetDrafts = previous?.ompExecutable !== runtime.ompExecutable
    if (resetDrafts) acceptConfig(null)
    void refreshConfig(false, runtime, resetDrafts)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runtime.ompAvailable, runtime.ompExecutable, runtime.ompVersion, initialOmpConfig])

  useEffect(() => {
    const previousKeys = providerEnvKeysRef.current
    const nextKeys = settings.providerEnvKeys
    providerEnvKeysRef.current = nextKeys
    setProviderEnv((current) => {
      let next = { ...current }
      for (const key of previousKeys) {
        if (!nextKeys.includes(key) && next[key] === "") delete next[key]
      }
      for (const key of nextKeys) {
        if (!previousKeys.includes(key) && !Object.hasOwn(next, key)) next = { ...next, [key]: "" }
      }
      return next
    })
  }, [settings.providerEnvKeys])

  useEffect(() => {
    // A late commit advances untouched controls, never a reopened panel's explicit draft.
    // Track edits rather than comparing values: a new draft may equal the old baseline.
    const previous = settingsBaselineRef.current
    settingsBaselineRef.current = settings
    const dirty = generalDraftRevisionsRef.current
    if (!dirty.has("omp-executable") && previous.ompExecutable !== settings.ompExecutable)
      setExecutable(settings.ompExecutable ?? "")
    if (!dirty.has("session-root") && previous.sessionRoot !== settings.sessionRoot)
      setSessionRoot(settings.sessionRoot ?? "")
    if (!dirty.has("language-select") && previous.language !== settings.language)
      setLanguage(settings.language)
    if (!dirty.has("desktop-theme-select") && previous.desktopTheme !== settings.desktopTheme)
      setDesktopTheme(settings.desktopTheme)
    if (
      !dirty.has("desktop-update-prereleases") &&
      previous.desktopUpdatePrereleases !== settings.desktopUpdatePrereleases
    )
      setDesktopUpdatePrereleases(settings.desktopUpdatePrereleases)
    if (
      !dirty.has("completed-answers-expand-fill") &&
      previous.completedAnswersExpandFill !== settings.completedAnswersExpandFill
    )
      setCompletedAnswersExpandFill(settings.completedAnswersExpandFill)
    if (!dirty.has("app-font-family") && previous.appFontFamily !== settings.appFontFamily)
      setAppFontFamily(settings.appFontFamily)
    if (!dirty.has("app-font-size") && previous.appFontSize !== settings.appFontSize)
      setAppFontSize(settings.appFontSize)
    if (
      !dirty.has("terminal-font-family") &&
      previous.terminalFontFamily !== settings.terminalFontFamily
    )
      setTerminalFontFamily(settings.terminalFontFamily)
    if (!dirty.has("terminal-font-size") && previous.terminalFontSize !== settings.terminalFontSize)
      setTerminalFontSize(String(settings.terminalFontSize))
  }, [settings])

  useEffect(() => {
    if (!loadingConfig) {
      setLoadingSlow(false)
      return
    }
    const timeout = window.setTimeout(() => setLoadingSlow(true), 4_000)
    return () => window.clearTimeout(timeout)
  }, [loadingConfig])

  // Only provider usage and the manual refresh cooldown display wall-clock time.
  const needsClock = activeSection === "providers" || refreshCooldownUntil > clockNow
  useLayoutEffect(() => {
    if (!needsClock) return
    const tick = () => setClockNow(Date.now())
    // Catch up before painting Providers after a long stay in another section.
    tick()
    const interval = window.setInterval(tick, 1_000)
    return () => window.clearInterval(interval)
  }, [needsClock])

  const orderedRoles = ompConfig?.roles ?? []
  const primaryRoles = PRIMARY_MODEL_ROLES.flatMap((name) =>
    orderedRoles.filter((role) => role.role === name),
  )
  const auxiliaryRoles = orderedRoles.filter((role) => !PRIMARY_MODEL_ROLES.includes(role.role))
  const agents = ompConfig?.agents ?? []
  const agentQuery = agentSearch.trim().normalize("NFC").toLocaleLowerCase()
  const visibleAgents = agentQuery
    ? agents.filter((agent) =>
        [agent.name, agent.description, agent.source].some((value) =>
          value.normalize("NFC").toLocaleLowerCase().includes(agentQuery),
        ),
      )
    : agents
  const agentChanges = useMemo(() => {
    const changes: Record<string, OmpAgentChange> = Object.create(null)
    if (!ompConfig?.agentSettingsSupported) return changes
    for (const agent of ompConfig.agents ?? []) {
      const draft = Object.hasOwn(agentDrafts, agent.name) ? agentDrafts[agent.name] : undefined
      if (!draft) continue
      const change: OmpAgentChange = {}
      if (draft.enabled !== agent.enabled) {
        change.enabled = draft.enabled
        change.expectedEnabled = agent.enabled
      }
      if (!agentOverridesEqual(draft.modelOverride, agent.modelOverride)) {
        change.modelOverride = draft.modelOverride
        change.expectedModelOverride = agent.modelOverride
      }
      if (Object.keys(change).length > 0) changes[agent.name] = change
    }
    return changes
  }, [agentDrafts, ompConfig])
  const updateAgent = (agent: OmpAgentInfo, change: Partial<AgentDraft>) =>
    setAgentDrafts((current) => ({
      ...current,
      [agent.name]: {
        ...(Object.hasOwn(current, agent.name)
          ? current[agent.name]
          : { enabled: agent.enabled, modelOverride: agent.modelOverride }),
        ...change,
      },
    }))
  const visibleCatalogProfile =
    runtime.ompAvailable &&
    !loadingConfig &&
    !configError &&
    !saving &&
    !recheckingRuntime &&
    !runtimeRefreshPending &&
    !ompConfig?.warnings.some(
      ({ code }) => code === "omp_models_failed" || code === "omp_models_refresh_failed",
    )
      ? catalogProfileName(ompConfig)
      : undefined
  const credentials = useMemo(() => ompConfig?.credentials ?? [], [ompConfig?.credentials])
  const providerFileReadOnly = ompConfig?.warnings.some(
    ({ code }) =>
      code === "omp_custom_provider_profile_read_only" || code === "omp_agent_directory_failed",
  )
  const visibleCredentials = useMemo(
    () => credentials.filter((credential) => !removedCustomProviders.includes(credential.provider)),
    [credentials, removedCustomProviders],
  )
  const accounts = useMemo(
    () =>
      (ompConfig?.accounts ?? []).map((account) => ({
        ...account,
        fetchedAt: accountTimestamp(account.fetchedAt),
        limits: account.limits.map((limit) => ({
          ...limit,
          resetsAt: accountTimestamp(limit.resetsAt),
        })),
      })),
    [ompConfig?.accounts],
  )
  const accountGroups = useMemo(() => {
    const grouped = new Map<string, OmpAccountUsageInfo[]>()
    for (const account of accounts ?? []) {
      const providerAccounts = grouped.get(account.provider) ?? []
      providerAccounts.push(account)
      grouped.set(account.provider, providerAccounts)
    }
    return [...grouped.entries()].map(([provider, providerAccounts]) => ({
      provider,
      accounts: providerAccounts,
    }))
  }, [accounts])
  const usageObservedAt = accountTimestamp(ompConfig?.usageObservedAt)
  const usageAge = usageReportAge(usageObservedAt, clockNow)
  const oldLimitAccounts = new Set<string>()
  const unknownLimitAgeAccounts = new Set<string>()
  for (const account of accounts) {
    if (!account.reporting) continue
    const age = usageReportAge(account.fetchedAt, clockNow)
    if (age === "old") oldLimitAccounts.add(account.id)
    if (age === "unknown") unknownLimitAgeAccounts.add(account.id)
  }
  const refreshCooldownSeconds = Math.max(0, Math.ceil((refreshCooldownUntil - clockNow) / 1_000))

  const operationCatalogSearch = useMemo(
    () =>
      (ompConfig?.operationalSettings ?? []).map((setting) =>
        operationSearchEntry(language, setting),
      ),
    [ompConfig?.operationalSettings, language],
  )
  const operationGroups = useMemo(() => {
    const visible = (ompConfig?.operationalSettings ?? []).filter(
      (setting) =>
        (operationCategory === "all" || setting.category === operationCategory) &&
        (!operationsModifiedOnly || operationDrafts[setting.key] !== undefined) &&
        operationMatchesQuery(language, setting, operationSearch),
    )
    return OPERATION_CATEGORIES.map((category) => ({
      category,
      settings: visible.filter((setting) => setting.category === category),
    })).filter((group) => group.settings.length > 0)
  }, [
    ompConfig?.operationalSettings,
    operationSearch,
    operationCategory,
    operationsModifiedOnly,
    operationDrafts,
    language,
  ])

  const setOperationValue = (setting: OmpOperationalSetting, value: string) => {
    setOperationDrafts((current) => {
      const next = { ...current }
      if (setting.value !== null && value === String(setting.value)) delete next[setting.key]
      else next[setting.key] = { value, reset: false }
      return next
    })
  }

  const undoOperation = (key: string) =>
    setOperationDrafts((current) => {
      const next = { ...current }
      delete next[key]
      return next
    })

  const updateFallbackChain = (
    chainId: string,
    transform: (chain: FallbackChainDraft) => FallbackChainDraft,
  ) => {
    setFallbackChains((current) =>
      current.map((chain) => (chain.id === chainId ? transform(chain) : chain)),
    )
  }

  const addFallbackChain = () => {
    const usedKeys = new Set(fallbackChains.map((chain) => chain.key.trim()))
    const suggestedKey = orderedRoles.find((role) => !usedKeys.has(role.role))?.role ?? ""
    setFallbackChains((current) => [
      ...current,
      { id: nextFallbackChainId(), key: suggestedKey, selectors: [""] },
    ])
  }

  const moveFallback = (chainId: string, index: number, direction: -1 | 1) => {
    updateFallbackChain(chainId, (chain) => {
      const target = index + direction
      if (target < 0 || target >= chain.selectors.length) return chain
      const selectors = [...chain.selectors]
      ;[selectors[index], selectors[target]] = [selectors[target], selectors[index]]
      return { ...chain, selectors }
    })
    setOpenRole(null)
  }

  const chooseExecutable = async () => {
    try {
      const selected = await open({
        directory: false,
        multiple: false,
        title: t(language, "executableLabel"),
      })
      if (typeof selected === "string") {
        markGeneralDraft("omp-executable")
        setExecutable(selected)
      }
    } catch (error) {
      onError(errorMessage(error, language))
    }
  }

  const chooseSessionRoot = async () => {
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: t(language, "sessionRootLabel"),
      })
      if (typeof selected === "string") {
        markGeneralDraft("session-root")
        setSessionRoot(selected)
      }
    } catch (error) {
      onError(errorMessage(error, language))
    }
  }

  const addProviderKey = () => {
    const key = newKeyName.trim()
    const value = newKeyValue.trim()
    if (!key || !value) {
      return
    }
    setProviderEnv((current) => ({ ...current, [key]: value }))
    setNewKeyValue("")
    setAddedKeyName(key)
  }

  const setProviderProxyMode = (provider: string, enabled: boolean) => {
    setProxyProviders((current) => {
      if (!enabled) return current.filter((candidate) => candidate !== provider)
      return current.includes(provider) ? current : [...current, provider].sort()
    })
  }
  const setProviderEnabled = (provider: string, enabled: boolean) => {
    setDisabledProviders((current) => {
      if (enabled) return current.filter((candidate) => candidate !== provider)
      return current.includes(provider) ? current : [...current, provider].sort()
    })
    if (!enabled) {
      // Disabling clears proxy mode even if this panel's draft already shows it as off.
      const revisions = proxyDisableRevisionsRef.current
      proxyDisableRevisionsRef.current = new Map(revisions).set(
        provider,
        (revisions.get(provider) ?? 0) + 1,
      )
      setProxyProviders((current) => current.filter((candidate) => candidate !== provider))
    }
  }

  const removeCustomProvider = async (provider: string) => {
    let accepted: boolean
    try {
      accepted = await confirm(
        t(language, "removeCustomProviderConfirm").replace("{provider}", provider),
        { title: t(language, "removeCustomProvider"), kind: "warning" },
      )
    } catch (error) {
      onError(errorMessage(error, language))
      return
    }
    if (!accepted) return
    setRemovedCustomProviders((current) =>
      current.includes(provider) ? current : [...current, provider],
    )
    setProxyProviders((current) => current.filter((candidate) => candidate !== provider))
    setDisabledProviders((current) => current.filter((candidate) => candidate !== provider))
  }

  const customProviderStarted =
    customProviderId.trim() !== "" ||
    customProviderUrl.trim() !== "" ||
    customProviderKey.trim() !== ""
  const customProviderReady =
    customProviderId.trim() !== "" &&
    customProviderUrl.trim() !== "" &&
    customProviderKey.trim() !== ""
  const executableDraft = executable.trim() ? executable : null
  const savedExecutable = settings.ompExecutable?.trim() ? settings.ompExecutable : null
  const waitForExecutableSave =
    !runtime.ompAvailable && !!onRecheckRuntime && executableDraft !== savedExecutable
  const { hasChanges, generalDraftFields, providerEnvChanged, ompConfigChanged } = useMemo(() => {
    const generalComparisons = [
      ["executableLabel", executableDraft !== settings.ompExecutable],
      ["sessionRootLabel", (sessionRoot.trim() ? sessionRoot : null) !== settings.sessionRoot],
      ["language", language !== settings.language],
      ["desktopTheme", desktopTheme !== (settings.desktopTheme ?? "dark")],
      ["desktopUpdatePrereleases", desktopUpdatePrereleases !== settings.desktopUpdatePrereleases],
      [
        "completedAnswerExpandFill",
        completedAnswersExpandFill !== settings.completedAnswersExpandFill,
      ],
      ["appFontFamily", appFontFamily !== settings.appFontFamily],
      ["appFontSize", appFontSize !== settings.appFontSize],
      ["terminalFontFamily", terminalFontFamily !== settings.terminalFontFamily],
      ["terminalFontSize", Number(terminalFontSize) !== settings.terminalFontSize],
    ] as const satisfies readonly (readonly [Parameters<typeof t>[1], boolean])[]
    const generalDraftFields = generalComparisons
      .filter(([, changed]) => changed)
      .map(([field]) => field)

    const initialProviderEnvKeys = settings.providerEnvKeys
    const currentProviderEnvKeys = Object.keys(providerEnv)
    const providerEnvChanged =
      currentProviderEnvKeys.length !== initialProviderEnvKeys.length ||
      currentProviderEnvKeys.some((key) => !initialProviderEnvKeys.includes(key)) ||
      Object.values(providerEnv).some((value) => value.trim() !== "")

    let ompConfigChanged = false
    if (runtime.ompAvailable && ompConfig) {
      const rolesChanged = ompConfig.roles.some(
        (role) => Object.hasOwn(roleDrafts, role.role) && roleDrafts[role.role] !== role.selector,
      )
      let fallbackChainsChanged = false
      try {
        fallbackChainsChanged = !fallbackChainsEqual(
          serializeFallbackChains(fallbackChains, language),
          ompConfig.fallbackChains,
        )
      } catch {
        fallbackChainsChanged = true
      }

      ompConfigChanged =
        rolesChanged ||
        Object.keys(agentChanges).length > 0 ||
        Object.keys(operationDrafts).length > 0 ||
        advisorEnabled !== ompConfig.advisorEnabled ||
        autoResume !== ompConfig.autoResume ||
        thinkingLevel !== (ompConfig.defaultThinkingLevel ?? "medium") ||
        modelFallbackEnabled !== ompConfig.modelFallbackEnabled ||
        [...proxyProviders].sort().join("\u0000") !==
          [...ompConfig.proxyProviders].sort().join("\u0000") ||
        [...disabledProviders].sort().join("\u0000") !==
          [...ompConfig.disabledProviders].sort().join("\u0000") ||
        fallbackChainsChanged
    }

    return {
      generalDraftFields,
      hasChanges:
        generalDraftFields.length > 0 ||
        providerEnvChanged ||
        ompConfigChanged ||
        removedCustomProviders.length > 0 ||
        customProviderStarted,
      providerEnvChanged,
      ompConfigChanged,
    }
  }, [
    advisorEnabled,
    agentChanges,
    customProviderStarted,
    disabledProviders,
    desktopTheme,
    desktopUpdatePrereleases,
    completedAnswersExpandFill,
    appFontFamily,
    appFontSize,
    autoResume,
    executableDraft,
    fallbackChains,
    language,
    modelFallbackEnabled,
    ompConfig,
    operationDrafts,
    providerEnv,
    removedCustomProviders,
    proxyProviders,
    roleDrafts,
    runtime.ompAvailable,
    sessionRoot,
    settings,
    terminalFontFamily,
    terminalFontSize,
    thinkingLevel,
  ])

  // Save eligibility does not include a provider-key entry until Add is pressed.
  // Protect and report that meaningful input without changing the save payload or button.
  const unaddedKeyDraft =
    newKeyValue.trim() !== "" || (newKeyName.trim() !== "" && newKeyName.trim() !== addedKeyName)
  const hasUnsavedDraft = hasChanges || unaddedKeyDraft
  const draftReview: Parameters<typeof t>[1][] = [...generalDraftFields]
  if (ompConfigChanged) draftReview.push("settingsDraftRuntime")
  if (providerEnvChanged) draftReview.push("providerKeys")
  if (removedCustomProviders.length > 0) draftReview.push("settingsDraftProviderRemoval")
  if (customProviderStarted)
    draftReview.push(
      customProviderReady ? "customProviderTitle" : "settingsDraftProviderIncomplete",
    )
  if (unaddedKeyDraft) draftReview.push("settingsDraftUnaddedKey")
  const requestDismiss = () => {
    // An in-flight write is not cancelled by closing. Never queue a close for its ACK.
    if (saving || writingModelContext || discardOpen) return
    if (!hasUnsavedDraft) {
      onClose()
      return
    }
    dismissTriggerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    setDiscardOpen(true)
  }
  // Keep the original opener for this entire panel lifetime. The confirmation is
  // a sibling, so its events never reach this hidden/inert section's handler.
  const handleModalKeyDown = useModalFocus(panelRef, requestDismiss)
  useLayoutEffect(() => {
    if (!settingDestination) return
    const scroller = panelRef.current?.querySelector<HTMLElement>(".settings-scroll")
    // Operational keys contain literal dots; find the ID, not a CSS selector.
    const element = document.getElementById(settingDestination.id)
    const target = element && scroller?.contains(element) ? element : null
    if (scroller) {
      // Extensions starts with a loading fieldset. Focus its labelled tabpanel,
      // but retain the inner section as the scroll anchor.
      const focus =
        target && target.id !== "settings-extensions" && !target.matches(":disabled")
          ? target
          : scroller
      focus.focus({ preventScroll: true })
      if (target) {
        scroller.scrollTop +=
          target.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 14
      } else {
        scroller.scrollTop = 0
      }
    }
    setSettingDestination(null)
  }, [settingDestination])
  useLayoutEffect(() => {
    if (discardOpen) return
    const trigger = dismissTriggerRef.current
    dismissTriggerRef.current = null
    if (trigger?.isConnected) trigger.focus({ preventScroll: true })
  }, [discardOpen])

  const save = async () => {
    const proxyDisableRevisions = proxyDisableRevisionsRef.current
    const submittedDraftRevisions = new Map(generalDraftRevisionsRef.current)
    let saveGeneration: number | undefined
    let submitted = false
    const reloadConfigOnFailure = loadingConfig && ompConfig === null
    const generation = invalidateConfig()
    setLoadingConfig(false)
    setSaving(true)
    setSaveError(null)
    setSaveSucceeded(false)
    try {
      if (customProviderStarted && !customProviderReady) {
        throw new Error(t(language, "customProviderFieldsRequired"))
      }
      if (customProviderReady && (!runtime.ompAvailable || ompConfig === null)) {
        throw new Error(t(language, "customProviderConfigRequired"))
      }
      const includeOmpConfig =
        runtime.ompAvailable &&
        ompConfig !== null &&
        (ompConfigChanged || customProviderReady || removedCustomProviders.length > 0)
      const fallbackConfig = includeOmpConfig
        ? serializeFallbackChains(fallbackChains, language)
        : null
      const operationalChanges: Record<string, OmpOperationalChange> = {}
      for (const setting of ompConfig?.operationalSettings ?? []) {
        const draft = operationDrafts[setting.key]
        if (!draft) continue
        if (
          !draft.reset &&
          setting.type === "number" &&
          (draft.value.trim() === "" || !Number.isFinite(Number(draft.value)))
        ) {
          throw new Error(t(language, "operationsInvalidNumber").replace("{key}", setting.key))
        }
        operationalChanges[setting.key] = {
          expectedValue: setting.value,
          reset: draft.reset,
          value: draft.reset
            ? null
            : setting.type === "boolean"
              ? draft.value === "true"
              : setting.type === "number"
                ? Number(draft.value)
                : draft.value,
        }
      }
      const request: SettingsSaveRequest = {
        update: {
          ompExecutable: executableDraft,
          sessionRoot: sessionRoot.trim() ? sessionRoot : null,
          language,
          desktopTheme,
          desktopUpdatePrereleases,
          completedAnswersExpandFill,
          appFontFamily,
          appFontSize,
          terminalFontFamily,
          terminalFontSize: Number(terminalFontSize),
          ...(providerEnvChanged ? { providerEnv } : {}),
        },
        ompConfig: includeOmpConfig
          ? {
              roles: Object.fromEntries(
                Object.entries(roleDrafts).filter(
                  ([role, selector]) =>
                    ompConfig.roles.find((baseline) => baseline.role === role)?.selector !==
                    selector,
                ),
              ),
              agentChanges: Object.keys(agentChanges).length > 0 ? agentChanges : undefined,
              advisorEnabled:
                advisorEnabled !== ompConfig?.advisorEnabled ? advisorEnabled : undefined,
              autoResume: autoResume !== ompConfig?.autoResume ? autoResume : undefined,
              defaultThinkingLevel:
                thinkingLevel !== (ompConfig?.defaultThinkingLevel ?? "medium")
                  ? thinkingLevel
                  : undefined,
              modelFallbackEnabled:
                modelFallbackEnabled !== ompConfig?.modelFallbackEnabled
                  ? modelFallbackEnabled
                  : undefined,
              fallbackChains:
                fallbackConfig &&
                ompConfig &&
                !fallbackChainsEqual(fallbackConfig, ompConfig.fallbackChains)
                  ? fallbackConfig
                  : undefined,
              proxyProviders:
                ompConfig &&
                [...proxyProviders].sort().join("\u0000") !==
                  [...ompConfig.proxyProviders].sort().join("\u0000")
                  ? proxyProviders
                  : undefined,
              disabledProviders:
                ompConfig &&
                [...disabledProviders].sort().join("\u0000") !==
                  [...ompConfig.disabledProviders].sort().join("\u0000")
                  ? disabledProviders
                  : undefined,
              operationalChanges,
              customProviderUpserts: customProviderReady
                ? [
                    {
                      provider: customProviderId,
                      baseUrl: customProviderUrl,
                      api: customProviderApi,
                      apiKey: customProviderKey,
                    },
                  ]
                : [],
              removedCustomProviders,
            }
          : null,
      }
      saveGeneration = onSaveStarted?.(onlyDesktopSettings(request, settings))
      submitted = true
      const result = await saveSettingsBundle(request)
      invalidateConfig()
      const nextRuntime = result.bootstrap.runtime
      const sameRuntime =
        runtime.ompAvailable === nextRuntime.ompAvailable &&
        runtime.ompExecutable === nextRuntime.ompExecutable
      configRuntimeRef.current = nextRuntime
      if (!disposedRef.current) {
        for (const [field, revision] of submittedDraftRevisions) {
          if (generalDraftRevisionsRef.current.get(field) === revision) {
            // The backend may normalize a font draft back to its existing saved value.
            // Reconcile only the acknowledged revision, even if the prop baseline is unchanged.
            if (field === "app-font-family") {
              setAppFontFamily(result.bootstrap.settings.appFontFamily)
            } else if (field === "terminal-font-family") {
              setTerminalFontFamily(result.bootstrap.settings.terminalFontFamily)
            }
            generalDraftRevisionsRef.current.delete(field)
          }
        }
      }
      onSaved(result, saveGeneration)
      if (disposedRef.current) {
        // This result belongs to the submitted snapshot, not a reopened panel's draft.
        const savedLanguage = resolveLang(result.bootstrap.settings.language)
        onNotice?.(t(savedLanguage, "settingsSaveSucceeded"))
        return
      }
      setConfigError(null)
      setLoadingConfig(false)
      if (result.ompConfig) {
        if (includeOmpConfig || !sameRuntime || !ompConfig) {
          acceptConfig(
            result.ompConfig,
            includeOmpConfig && sameRuntime
              ? {
                  advisorEnabled,
                  autoResume,
                  defaultThinkingLevel: thinkingLevel,
                  proxyProviders,
                  disabledProviders,
                  removedCustomProviders,
                  proxyDisableRevisions,
                }
              : undefined,
          )
        } else acceptCatalog(result.ompConfig)
        if (customProviderReady) {
          setCustomProviderId((current) => (current === customProviderId ? "" : current))
          setCustomProviderUrl((current) => (current === customProviderUrl ? "" : current))
          setCustomProviderKey((current) => (current === customProviderKey ? "" : current))
        }
      } else if (!sameRuntime || !ompConfig) {
        acceptConfig(null)
        void refreshConfig(false, nextRuntime, true)
      } else if (runtime.ompVersion !== nextRuntime.ompVersion) {
        void refreshConfig(false, nextRuntime)
      }
      if (providerEnvChanged) {
        setProviderEnv((current) => {
          let next = providerEnvDraft(result.bootstrap.settings.providerEnvKeys)
          for (const [key, value] of Object.entries(current)) {
            if (providerEnv[key] !== value) next = { ...next, [key]: value }
          }
          for (const key of Object.keys(providerEnv)) {
            if (!Object.hasOwn(current, key)) delete next[key]
          }
          return next
        })
      }
      setSaveSucceeded(true)
    } catch (error) {
      const message = errorMessage(error, language, { includeDetails: true })
      if (!settingsUnavailableDetails(error)) onError(message)
      if (!disposedRef.current) setSaveError(message)
      if (submitted) {
        // A failed IPC response does not prove a failed disk commit. Never resubmit Save.
        await desktopUpdateReconcileSettings().catch(() => undefined)
        try {
          const actual = await bootstrap()
          onReconciled?.(actual, saveGeneration)
        } catch {
          // The original save error remains visible; updater policy stays fail-closed.
        }
      }
      if (disposedRef.current) return
      if (reloadConfigOnFailure && generation === configGenerationRef.current) {
        void refreshConfig(false, configRuntimeRef.current ?? runtime)
      }
    } finally {
      if (submitted) onSaveFinished?.(saveGeneration)
      if (!disposedRef.current) setSaving(false)
    }
  }

  const acceptVerifiedContext = (target: OmpModelInfo, before: number, after: number) => {
    if (disposedRef.current) return
    const current = latestOmpConfig.current
    if (!current) return
    const update = (model: OmpModelInfo) =>
      model.provider === target.provider &&
      model.id === target.id &&
      model.selector === target.selector &&
      model.kind === target.kind &&
      model.contextWindow === before
        ? { ...model, contextWindow: after }
        : model
    const next = {
      ...current,
      models: current.models.map(update),
      roles: current.roles.map((role) => ({
        ...role,
        model: role.model ? update(role.model) : role.model,
      })),
    }
    invalidateConfig()
    setLoadingConfig(false)
    setOmpConfig(next)
    onConfigLoaded?.(next, runtime)
  }

  const renderRole = (role: OmpRoleInfo) => (
    <article className="role-row" data-role={role.role} key={role.role}>
      <div className="role-head">
        <div>
          <strong>{roleLabel(language, role.role)}</strong>
          <code title={t(language, "roleCode")}>{role.role}</code>
        </div>
        <span className={`role-status is-${role.status}`}>
          {statusLabel(language, role.status)}
        </span>
      </div>
      <p className="role-description">{roleDescription(language, role.role)}</p>
      {role.selector.includes(",") ? (
        <>
          <div
            aria-label={t(language, "roleSelectorList")}
            className="role-selector-list"
            role="group"
            tabIndex={0}
          >
            <code>{role.selector}</code>
          </div>
          <p className="role-health">{t(language, "roleSelectorListHelp")}</p>
        </>
      ) : (
        <>
          <ModelPicker
            language={language}
            models={modelsForRole(ompConfig?.models ?? [], role.role)}
            onChange={(selector) =>
              setRoleDrafts((current) => ({ ...current, [role.role]: selector }))
            }
            onOpenChange={(open) => setOpenRole(open ? role.role : null)}
            open={openRole === role.role}
            role={role.role}
            value={Object.hasOwn(roleDrafts, role.role) ? roleDrafts[role.role] : role.selector}
          />
          <p className={`role-health is-${role.status}`}>
            {statusDescription(language, role.status)}
          </p>
        </>
      )}
    </article>
  )

  return (
    <div
      className={`settings-backdrop${runtime.platform === "linux" ? " is-linux" : ""}`}
      onMouseDown={requestDismiss}
      role="presentation"
    >
      <section
        hidden={discardOpen}
        inert={discardOpen}
        style={discardOpen ? { display: "none" } : undefined}
        aria-labelledby="settings-title"
        aria-modal="true"
        className="settings-panel workspace-settings"
        lang={language}
        ref={panelRef}
        tabIndex={-1}
        onKeyDown={handleModalKeyDown}
        onMouseDown={(event) => event.stopPropagation()}
        role="dialog"
      >
        <header className="settings-header">
          <div>
            <h2 id="settings-title">{t(language, "settingsTitle")}</h2>
          </div>
          <button
            className="icon-button"
            onClick={requestDismiss}
            title={t(language, "close")}
            type="button"
          >
            <Icon name="close" />
          </button>
        </header>

        <SettingsJump
          language={language}
          operations={operationCatalogSearch}
          onChoose={(destination) => {
            setOpenRole(null)
            setActiveSection(destination.section)
            if ("operationKey" in destination) {
              const setting = ompConfig?.operationalSettings?.find(
                (item) => item.key === destination.operationKey,
              )
              if (setting) {
                // Reveal the chosen row without discarding changes or resetting filters that already include it.
                if (operationCategory !== "all" && operationCategory !== setting.category)
                  setOperationCategory(setting.category)
                if (operationsModifiedOnly && operationDrafts[setting.key] === undefined)
                  setOperationsModifiedOnly(false)
                if (!operationMatchesQuery(language, setting, operationSearch))
                  setOperationSearch(setting.key)
              }
            }
            setSettingDestination(destination)
          }}
        />

        <div className="settings-body">
          <nav
            aria-label={t(language, "settingsCategories")}
            aria-orientation="horizontal"
            className="settings-nav"
            onKeyDown={(event) => {
              if (
                event.defaultPrevented ||
                event.nativeEvent.isComposing ||
                event.keyCode === 229 ||
                event.altKey ||
                event.ctrlKey ||
                event.metaKey ||
                event.shiftKey
              )
                return
              const tabs = Array.from(
                event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
              )
              const index = tabs.indexOf(event.target as HTMLButtonElement)
              if (index < 0) return
              const next =
                event.key === "ArrowRight" || event.key === "ArrowDown"
                  ? (index + 1) % tabs.length
                  : event.key === "ArrowLeft" || event.key === "ArrowUp"
                    ? (index + tabs.length - 1) % tabs.length
                    : event.key === "Home"
                      ? 0
                      : event.key === "End"
                        ? tabs.length - 1
                        : null
              if (next === null) return
              event.preventDefault()
              const target = tabs[next]
              target.focus({ preventScroll: true })
              // Reveal only inside the category strip, not the dialog or page.
              const nav = event.currentTarget
              const bounds = nav.getBoundingClientRect()
              const tabBounds = target.getBoundingClientRect()
              const left = bounds.left + nav.clientLeft
              const top = bounds.top + nav.clientTop
              if (tabBounds.left < left) nav.scrollLeft += tabBounds.left - left
              else if (tabBounds.right > left + nav.clientWidth)
                nav.scrollLeft += Math.min(
                  tabBounds.left - left,
                  tabBounds.right - left - nav.clientWidth,
                )
              if (tabBounds.top < top) nav.scrollTop += tabBounds.top - top
              else if (tabBounds.bottom > top + nav.clientHeight)
                nav.scrollTop += Math.min(
                  tabBounds.top - top,
                  tabBounds.bottom - top - nav.clientHeight,
                )
              target.click()
            }}
            role="tablist"
          >
            <button
              aria-controls="settings-panel-general"
              aria-selected={activeSection === "general"}
              className={activeSection === "general" ? "is-active" : ""}
              id="settings-tab-general"
              tabIndex={activeSection === "general" ? 0 : -1}
              onClick={() => {
                setActiveSection("general")
                setOpenRole(null)
              }}
              role="tab"
              type="button"
            >
              <Icon name="settings" size={15} />
              <span>{t(language, "settingsGeneralTab")}</span>
            </button>
            <button
              aria-controls="settings-panel-behavior"
              aria-selected={activeSection === "behavior"}
              className={activeSection === "behavior" ? "is-active" : ""}
              id="settings-tab-behavior"
              tabIndex={activeSection === "behavior" ? 0 : -1}
              onClick={() => {
                setActiveSection("behavior")
                setOpenRole(null)
              }}
              role="tab"
              type="button"
            >
              <Icon name="command" size={15} />
              <span>{t(language, "settingsBehaviorTab")}</span>
            </button>
            <button
              aria-controls="settings-panel-operations"
              aria-selected={activeSection === "operations"}
              className={activeSection === "operations" ? "is-active" : ""}
              id="settings-tab-operations"
              tabIndex={activeSection === "operations" ? 0 : -1}
              onClick={() => {
                setActiveSection("operations")
                setOpenRole(null)
              }}
              role="tab"
              type="button"
            >
              <Icon name="settings" size={15} />
              <span>{t(language, "operationsTab")}</span>
            </button>
            <button
              aria-controls="settings-panel-extensions"
              aria-selected={activeSection === "extensions"}
              className={activeSection === "extensions" ? "is-active" : ""}
              id="settings-tab-extensions"
              tabIndex={activeSection === "extensions" ? 0 : -1}
              onClick={() => {
                setActiveSection("extensions")
                setOpenRole(null)
              }}
              role="tab"
              type="button"
            >
              <Icon name="agents" size={15} />
              <span>{t(language, "settingsExtensionsTab")}</span>
            </button>
            <button
              aria-controls="settings-panel-models"
              aria-selected={activeSection === "models"}
              className={activeSection === "models" ? "is-active" : ""}
              id="settings-tab-models"
              tabIndex={activeSection === "models" ? 0 : -1}
              onClick={() => {
                setActiveSection("models")
                setOpenRole(null)
              }}
              role="tab"
              type="button"
            >
              <Icon name="spark" size={15} />
              <span>{t(language, "settingsModelsTab")}</span>
            </button>
            <button
              aria-controls="settings-panel-providers"
              aria-selected={activeSection === "providers"}
              className={activeSection === "providers" ? "is-active" : ""}
              id="settings-tab-providers"
              tabIndex={activeSection === "providers" ? 0 : -1}
              onClick={() => {
                setActiveSection("providers")
                setOpenRole(null)
              }}
              role="tab"
              type="button"
            >
              <Icon name="terminal" size={15} />
              <span>{t(language, "settingsProvidersTab")}</span>
            </button>
          </nav>

          <div
            aria-labelledby={`settings-tab-${activeSection}`}
            className="settings-scroll"
            id={`settings-panel-${activeSection}`}
            onChangeCapture={(event) => {
              const target = event.target
              if (
                (target instanceof HTMLInputElement || target instanceof HTMLSelectElement) &&
                target.id
              )
                markGeneralDraft(target.id)
            }}
            role="tabpanel"
            tabIndex={0}
          >
            {activeSection === "extensions" && (
              <div id="settings-extensions">
                <ExtensionsPanel
                  key={JSON.stringify([extensionProject, runtime.ompExecutable])}
                  language={language}
                  onRuntimeVersion={saving ? undefined : onRuntimeVersion}
                  project={extensionProject}
                />
              </div>
            )}
            {activeSection === "general" && (
              <div className="settings-fields workspace-interface">
                <section className="settings-section">
                  <div className="settings-section-heading">
                    <div>
                      <h3>{t(language, "interfaceSection")}</h3>
                      <p>{t(language, "interfaceSectionHelp")}</p>
                    </div>
                  </div>
                  <div className="workspace-interface-field">
                    <label className="field-label" htmlFor="language-select">
                      {t(language, "language")}
                    </label>
                    <div className="path-field select-field">
                      <select
                        id="language-select"
                        onChange={(event) => setLanguage(event.target.value as Lang)}
                        value={language}
                      >
                        <option value="ru">Русский</option>
                        <option value="en">English</option>
                        <option value="zh">简体中文</option>
                      </select>
                      <Icon className="select-chevron" name="chevron" size={14} />
                    </div>
                    <p className="field-help">{t(language, "languageHelp")}</p>
                  </div>
                  <div className="workspace-interface-field">
                    <label className="field-label" htmlFor="desktop-theme-select">
                      {t(language, "desktopTheme")}
                    </label>
                    <div className="path-field select-field">
                      <select
                        id="desktop-theme-select"
                        aria-describedby="desktop-theme-help"
                        onChange={(event) => setDesktopTheme(event.target.value as DesktopTheme)}
                        value={desktopTheme}
                      >
                        <option value="dark">{t(language, "desktopThemeDark")}</option>
                        <option value="light">{t(language, "desktopThemeLight")}</option>
                        <option value="system">{t(language, "desktopThemeSystem")}</option>
                      </select>
                      <Icon className="select-chevron" name="chevron" size={14} />
                    </div>
                    <p className="field-help" id="desktop-theme-help">
                      {t(language, "desktopThemeHelp")}
                    </p>
                  </div>
                  <div className="workspace-interface-field">
                    <label className="field-label" htmlFor="app-font-family">
                      {t(language, "appFontFamily")}
                    </label>
                    <div className="path-field">
                      <input
                        id="app-font-family"
                        onChange={(event) => setAppFontFamily(event.target.value)}
                        spellCheck={false}
                        value={appFontFamily}
                      />
                    </div>
                    <p className="field-help">{t(language, "appFontFamilyHelp")}</p>
                  </div>
                  <div className="workspace-interface-field">
                    <label className="field-label" htmlFor="app-font-size">
                      {t(language, "appFontSize")}
                    </label>
                    <div className="path-field select-field">
                      <select
                        aria-describedby="app-font-size-help"
                        id="app-font-size"
                        onChange={(event) => setAppFontSize(Number(event.target.value))}
                        value={appFontSize}
                      >
                        {Array.from({ length: 17 }, (_, index) => index + 16).map((size) => (
                          <option key={size} value={size}>
                            {Math.round((size / 16) * 100)}%
                          </option>
                        ))}
                      </select>
                      <Icon className="select-chevron" name="chevron" size={14} />
                    </div>
                    <p className="field-help" id="app-font-size-help">
                      {t(language, "appFontSizeHelp")}
                    </p>
                  </div>
                  <p className="app-font-preview" style={{ fontSize: `${appFontSize}px` }}>
                    {t(language, "appFontPreview")}
                  </p>

                  <label className="toggle-row" htmlFor="completed-answers-expand-fill">
                    <input
                      id="completed-answers-expand-fill"
                      type="checkbox"
                      checked={completedAnswersExpandFill}
                      onChange={(event) => setCompletedAnswersExpandFill(event.target.checked)}
                      aria-describedby="completed-answers-expand-fill-help"
                    />
                    <span>
                      <strong>{t(language, "completedAnswerExpandFill")}</strong>
                      <small id="completed-answers-expand-fill-help">
                        {t(language, "completedAnswerExpandFillHelp")}
                      </small>
                    </span>
                  </label>
                  <label className="toggle-row" htmlFor="desktop-update-prereleases">
                    <input
                      id="desktop-update-prereleases"
                      type="checkbox"
                      checked={desktopUpdatePrereleases}
                      onChange={(event) => setDesktopUpdatePrereleases(event.target.checked)}
                      aria-describedby="desktop-update-prereleases-help"
                    />
                    <span>
                      <strong>{t(language, "desktopUpdatePrereleases")}</strong>
                      <small id="desktop-update-prereleases-help">
                        {t(language, "desktopUpdatePrereleasesHelp")}
                      </small>
                    </span>
                  </label>
                </section>
              </div>
            )}
            <div className={`runtime-card ${runtime.ompAvailable ? "is-ready" : "is-error"}`}>
              <span className="runtime-card-icon">
                <Icon name={runtime.ompAvailable ? "check" : "alert"} />
              </span>
              <div>
                <strong role="status">
                  {recheckingRuntime
                    ? t(language, "ompRechecking")
                    : runtime.ompAvailable
                      ? t(language, "ompConnected")
                      : t(language, "ompUnavailable")}
                </strong>
                {waitForExecutableSave ? (
                  <small>{t(language, "ompRecheckSavePathFirst")}</small>
                ) : (
                  <span>{runtime.ompVersion ?? t(language, "ompPathHelp")}</span>
                )}
                {!runtime.ompAvailable &&
                  Array.isArray(runtime.ompProbeFailures) &&
                  runtime.ompProbeFailures.length > 0 && (
                    <ul aria-label={t(language, "ompProbeSummary")}>
                      {runtime.ompProbeFailures.slice(0, 5).map((failure, index) => (
                        <li key={index}>{ompProbeFailureMessage(failure, language)}</li>
                      ))}
                    </ul>
                  )}
                {!runtime.ompAvailable && activeSection === "general" && (
                  <div className="runtime-setup-actions">
                    <button
                      className="button secondary"
                      onClick={() =>
                        void openUrl("https://github.com/can1357/oh-my-pi#install").catch((error) =>
                          onError(errorMessage(error, language)),
                        )
                      }
                      type="button"
                    >
                      {t(language, "ompInstallInstructions")}
                    </button>
                    <button
                      className="button secondary"
                      onClick={() => executableInputRef.current?.focus()}
                      type="button"
                    >
                      {t(language, "ompSetExecutablePath")}
                    </button>
                  </div>
                )}
              </div>
              {(runtime.ompAvailable || onRecheckRuntime) && (
                <button
                  className="button secondary"
                  onClick={() =>
                    void (runtime.ompAvailable ? refreshConfig(true) : onRecheckRuntime?.())
                  }
                  disabled={
                    saving ||
                    recheckingRuntime ||
                    runtimeRefreshPending ||
                    (runtime.ompAvailable
                      ? loadingConfig || refreshCooldownSeconds > 0
                      : waitForExecutableSave)
                  }
                  type="button"
                >
                  {!runtime.ompAvailable ? (
                    t(language, "ompRecheck")
                  ) : loadingConfig ? (
                    <>
                      <span aria-hidden="true" className="mini-loader" />
                      {t(language, "refreshingModels")}
                    </>
                  ) : refreshCooldownSeconds > 0 ? (
                    `${t(language, "refreshModels")} · ${refreshCooldownSeconds}s`
                  ) : (
                    t(language, "refreshModels")
                  )}
                </button>
              )}
            </div>

            <div className="settings-model-refresh-feedback" role="status">
              {runtime.ompAvailable &&
              !loadingConfig &&
              catalogConfirmedGeneration === configGenerationRef.current
                ? t(language, "modelsRefreshConfirmed")
                : ""}
            </div>

            {activeSection === "general" && (
              <SupportEnvironmentReport
                facts={{
                  desktopVersion: appVersion,
                  platform: runtime.platform,
                  arch: runtime.arch,
                  ompAvailable: runtime.ompAvailable,
                  ompVersion: runtime.ompVersion,
                  prereleases: settings.desktopUpdatePrereleases,
                  configState: loadingConfig
                    ? "loading"
                    : configError
                      ? "failed"
                      : ompConfig
                        ? "ready"
                        : "unknown",
                }}
                language={language}
                onError={onError}
              />
            )}

            {configError && ompConfig && !loadingConfig && (
              <div className="settings-secret-warning" role="alert">
                <Icon name="alert" size={16} />
                <span>{configError}</span>
              </div>
            )}

            {ompConfig && ompConfig.warnings.length > 0 && (
              <div className="settings-secret-warning" role="status">
                <Icon name="alert" size={16} />
                <span>
                  <strong>{t(language, "configWarningsTitle")}</strong>
                  {ompConfig.warnings.map((warning) => (
                    <small key={`${warning.source}:${warning.code}`}>
                      {warning.source}: {warning.message}
                    </small>
                  ))}
                </span>
              </div>
            )}

            {loadingConfig && (
              <div
                aria-atomic="true"
                aria-live="polite"
                className={`settings-loading-banner${loadingSlow ? " is-slow" : ""}`}
                data-testid="omp-settings-loading"
                role="status"
              >
                <span aria-hidden="true" className="settings-loading-orbit">
                  <Icon name={loadingSlow ? "clock" : "spark"} size={16} />
                </span>
                <span className="settings-loading-copy">
                  <strong>
                    {t(language, loadingSlow ? "loadingSlowTitle" : "loadingBannerTitle")}
                  </strong>
                  <small>
                    {t(language, loadingSlow ? "loadingSlowBody" : "loadingBannerBody")}
                  </small>
                </span>
                <span aria-hidden="true" className="settings-loading-progress">
                  <span />
                </span>
              </div>
            )}

            <div className="settings-fields">
              {activeSection === "general" && (
                <>
                  <section className="settings-section">
                    <div className="settings-section-heading">
                      <div>
                        <h3>{t(language, "pathsSection")}</h3>
                        <p>{t(language, "pathsSectionHelp")}</p>
                      </div>
                    </div>
                    <label className="field-label" htmlFor="omp-executable">
                      {t(language, "executableLabel")}
                    </label>
                    <div className="path-field">
                      <input
                        id="omp-executable"
                        ref={executableInputRef}
                        onChange={(event) => setExecutable(event.target.value)}
                        placeholder={runtime.ompExecutable}
                        spellCheck={false}
                        value={executable}
                      />
                      <button onClick={() => void chooseExecutable()} type="button">
                        <Icon name="folderOpen" size={16} />
                        {t(language, "browse")}
                      </button>
                    </div>
                    <p className="field-help">{t(language, "executableHelp")}</p>

                    <label className="field-label" htmlFor="session-root">
                      {t(language, "sessionRootLabel")}
                    </label>
                    <div className="path-field">
                      <input
                        id="session-root"
                        onChange={(event) => setSessionRoot(event.target.value)}
                        placeholder={runtime.sessionRoot}
                        spellCheck={false}
                        value={sessionRoot}
                      />
                      <button onClick={() => void chooseSessionRoot()} type="button">
                        <Icon name="folderOpen" size={16} />
                        {t(language, "browse")}
                      </button>
                    </div>
                    <p className="field-help">{t(language, "sessionRootHelp")}</p>
                  </section>

                  <section className="settings-section">
                    <KeyboardShortcuts language={language} platform={runtime.platform} />
                  </section>
                </>
              )}

              {activeSection === "behavior" && (
                <section className="settings-section">
                  <div className="settings-section-heading">
                    <div>
                      <h3>{t(language, "behaviorSection")}</h3>
                      <p>{t(language, "behaviorSectionHelp")}</p>
                    </div>
                  </div>
                  <div className="settings-options">
                    <label className="toggle-row">
                      <input
                        checked={advisorEnabled}
                        onChange={(event) => setAdvisorEnabled(event.target.checked)}
                        type="checkbox"
                      />
                      <span>
                        <strong>{t(language, "advisorEnabled")}</strong>
                        <small>{t(language, "advisorHelp")}</small>
                      </span>
                    </label>
                    <label className="toggle-row">
                      <input
                        checked={autoResume}
                        onChange={(event) => setAutoResume(event.target.checked)}
                        type="checkbox"
                      />
                      <span>
                        <strong>{t(language, "autoResume")}</strong>
                        <small>{t(language, "autoResumeHelp")}</small>
                      </span>
                    </label>
                  </div>
                  <label className="field-label" htmlFor="thinking-level">
                    {t(language, "thinkingLevel")}
                  </label>
                  <div className="path-field select-field">
                    <select
                      id="thinking-level"
                      onChange={(event) => setThinkingLevel(event.target.value)}
                      value={thinkingLevel}
                    >
                      {(thinkingLevel === "persistent" ||
                        ompConfig?.defaultThinkingLevel === "persistent") && (
                        <option value="persistent">
                          {thinkingLevelLabel(language, "persistent")}
                        </option>
                      )}
                      {THINKING_LEVELS.map((level) => (
                        <option key={level} value={level}>
                          {thinkingLevelLabel(language, level)}
                        </option>
                      ))}
                    </select>
                    <Icon className="select-chevron" name="chevron" size={14} />
                  </div>
                  <p className="field-help">{t(language, "thinkingLevelHelp")}</p>

                  <label className="field-label" htmlFor="terminal-font-family">
                    {t(language, "terminalFontFamily")}
                  </label>
                  <div className="path-field">
                    <input
                      id="terminal-font-family"
                      onChange={(event) => setTerminalFontFamily(event.target.value)}
                      spellCheck={false}
                      value={terminalFontFamily}
                    />
                  </div>
                  <p className="field-help">{t(language, "terminalFontFamilyHelp")}</p>

                  <label className="field-label" htmlFor="terminal-font-size">
                    {t(language, "terminalFontSize")}
                  </label>
                  <div className="path-field select-field">
                    <select
                      id="terminal-font-size"
                      onChange={(event) => setTerminalFontSize(event.target.value)}
                      value={terminalFontSize}
                    >
                      {Array.from({ length: 25 }, (_, index) => index + 8).map((size) => (
                        <option key={size} value={size}>
                          {size}px
                        </option>
                      ))}
                    </select>
                    <Icon className="select-chevron" name="chevron" size={14} />
                  </div>
                  <p className="field-help">{t(language, "terminalFontSizeHelp")}</p>
                </section>
              )}

              {activeSection === "operations" && (
                <section className="settings-section settings-operations">
                  <div className="settings-section-heading">
                    <div>
                      <h3>{t(language, "operationsTab")}</h3>
                      <p>{t(language, "operationsHelp")}</p>
                    </div>
                    <span className="settings-count">
                      {ompConfig?.operationalSettings?.length ?? 0}
                    </span>
                  </div>
                  <div className="settings-operation-filters">
                    <input
                      aria-label={t(language, "operationsSearch")}
                      id="settings-operation-search"
                      onChange={(event) => setOperationSearch(event.target.value)}
                      placeholder={t(language, "operationsSearch")}
                      type="search"
                      value={operationSearch}
                    />
                    <select
                      aria-label={t(language, "settingsCategories")}
                      onChange={(event) => setOperationCategory(event.target.value)}
                      value={operationCategory}
                    >
                      <option value="all">{t(language, "operationsAll")}</option>
                      {OPERATION_CATEGORIES.map((category) => (
                        <option key={category} value={category}>
                          {t(language, OPERATION_LABELS[category])}
                        </option>
                      ))}
                    </select>
                    <label className="toggle-row">
                      <input
                        checked={operationsModifiedOnly}
                        onChange={(event) => setOperationsModifiedOnly(event.target.checked)}
                        type="checkbox"
                      />
                      <span>{t(language, "operationsModified")}</span>
                    </label>
                  </div>
                  {!ompConfig?.operationalSettings?.length ? (
                    <p className="field-help" role="status">
                      {t(language, "operationsUnavailable")}
                    </p>
                  ) : operationGroups.length === 0 ? (
                    <p className="field-help" role="status">
                      {t(language, "operationsEmpty")}
                    </p>
                  ) : (
                    operationGroups.map((group) => (
                      <fieldset className="settings-operation-group" key={group.category}>
                        <legend>
                          {t(language, OPERATION_LABELS[group.category])} · {group.settings.length}
                        </legend>
                        {group.settings.map((setting) => {
                          const draft = operationDrafts[setting.key]
                          const labels = operationLabels(setting.key)
                          const value =
                            draft && !draft.reset
                              ? draft.value
                              : setting.value === null
                                ? ""
                                : String(setting.value)
                          const inputId = `operation-${setting.key}`
                          const descriptionId = `${inputId}-description`
                          const disabled = saving || loadingConfig || draft?.reset === true
                          return (
                            <div
                              className={`settings-operation-row${draft ? " is-modified" : ""}`}
                              key={setting.key}
                            >
                              <label className="field-label" htmlFor={inputId}>
                                {labels
                                  ? `${t(language, labels[0])} (${setting.key})`
                                  : setting.key}
                              </label>
                              {setting.type === "number" ? (
                                <input
                                  aria-describedby={descriptionId}
                                  disabled={disabled}
                                  id={inputId}
                                  onChange={(event) =>
                                    setOperationValue(setting, event.target.value)
                                  }
                                  placeholder={t(language, "operationsUnset")}
                                  step="any"
                                  type="number"
                                  value={value}
                                />
                              ) : (
                                <select
                                  aria-describedby={descriptionId}
                                  disabled={disabled}
                                  id={inputId}
                                  onChange={(event) =>
                                    setOperationValue(setting, event.target.value)
                                  }
                                  value={value}
                                >
                                  {value === "" && (
                                    <option value="" disabled>
                                      {t(language, "operationsUnset")}
                                    </option>
                                  )}
                                  {setting.type === "boolean" ? (
                                    <>
                                      <option value="true">{t(language, "operationsOn")}</option>
                                      <option value="false">{t(language, "operationsOff")}</option>
                                    </>
                                  ) : (
                                    setting.choices.map((choice) => (
                                      <option key={choice} value={choice}>
                                        {labels
                                          ? operationChoice(language, setting.key, choice)
                                          : choice}
                                      </option>
                                    ))
                                  )}
                                </select>
                              )}
                              <p className="field-help" id={descriptionId}>
                                {labels
                                  ? operationHelp(language, setting, labels[1])
                                  : setting.description}
                              </p>
                              <small className="settings-operation-effective">
                                {t(language, "operationsEffective")}:{" "}
                                {setting.value === null
                                  ? t(language, "operationsUnset")
                                  : labels && setting.type === "enum"
                                    ? operationChoice(language, setting.key, String(setting.value))
                                    : String(setting.value)}
                                {draft?.reset && ` · ${t(language, "operationsResetPending")}`}
                              </small>
                              <div className="settings-operation-actions">
                                <button
                                  className="button secondary"
                                  disabled={saving || loadingConfig || draft?.reset}
                                  onClick={() =>
                                    setOperationDrafts((current) => ({
                                      ...current,
                                      [setting.key]: { value: "", reset: true },
                                    }))
                                  }
                                  title={t(language, "operationsResetHelp")}
                                  type="button"
                                >
                                  {t(language, "operationsReset")}
                                </button>
                                {draft && (
                                  <button
                                    className="button secondary"
                                    disabled={saving || loadingConfig}
                                    onClick={() => undoOperation(setting.key)}
                                    type="button"
                                  >
                                    {t(language, "operationsUndo")}
                                  </button>
                                )}
                              </div>
                            </div>
                          )
                        })}
                      </fieldset>
                    ))
                  )}
                  <p className="field-help">{t(language, "operationsResetHelp")}</p>
                </section>
              )}

              {activeSection === "models" && (
                <fieldset
                  className="settings-models-controls"
                  disabled={saving || !runtime.ompAvailable}
                >
                  <section className="settings-section settings-models-section">
                    <div className="settings-section-heading">
                      <div>
                        <h3
                          className="settings-jump-heading"
                          id="settings-model-roles-label"
                          tabIndex={0}
                        >
                          {t(language, "primaryModelRoles")}
                        </h3>
                        <p>{t(language, "modelRolesHelp")}</p>
                      </div>
                      {ompConfig && (
                        <span className="settings-count">
                          {ompConfig.models.length} {t(language, "modelsAvailable")}
                        </span>
                      )}
                    </div>

                    {loadingConfig && !ompConfig && (
                      <div aria-hidden="true" className="settings-role-skeletons">
                        {Array.from({ length: 3 }, (_, index) => (
                          <span className="settings-role-skeleton" key={index}>
                            <i />
                            <b />
                            <em />
                          </span>
                        ))}
                      </div>
                    )}
                    {configError && !loadingConfig && !ompConfig && (
                      <div className="settings-state is-error">
                        <Icon name="alert" size={16} />
                        <span>{t(language, "modelLoadFailed")}</span>
                        <button
                          className="button secondary"
                          onClick={() => void refreshConfig()}
                          type="button"
                        >
                          {t(language, "retryModels")}
                        </button>
                      </div>
                    )}

                    {ompConfig && primaryRoles.map(renderRole)}
                  </section>

                  {ompConfig && (
                    <ModelContextEditor
                      blocked={hasUnsavedDraft || loadingConfig || saving}
                      language={language}
                      models={ompConfig.models}
                      supported={runtime.platform === "linux"}
                      manualOnly={runtime.platform === "windows"}
                      onApplyStart={() => setWritingModelContext(true)}
                      onApplyEnd={() => setWritingModelContext(false)}
                      onApplied={acceptVerifiedContext}
                    />
                  )}

                  {ompConfig && (
                    <section className="settings-section settings-fallbacks-section">
                      <div className="settings-section-heading">
                        <div>
                          <h3>{t(language, "fallbackChains")}</h3>
                          <p>{t(language, "fallbackChainsHelp")}</p>
                        </div>
                        <button
                          className="button secondary"
                          onClick={addFallbackChain}
                          type="button"
                        >
                          <Icon name="plus" size={13} />
                          {t(language, "addFallbackChain")}
                        </button>
                      </div>

                      <div className="settings-options">
                        <label className="toggle-row">
                          <input
                            checked={modelFallbackEnabled}
                            onChange={(event) => setModelFallbackEnabled(event.target.checked)}
                            type="checkbox"
                          />
                          <span>
                            <strong>{t(language, "fallbackModelToggle")}</strong>
                            <small>{t(language, "fallbackModelToggleHelp")}</small>
                          </span>
                        </label>
                      </div>

                      {fallbackChains.length === 0 && (
                        <div className="settings-state">
                          <Icon name="history" size={16} />
                          <span>{t(language, "noFallbackChains")}</span>
                        </div>
                      )}

                      <div className="fallback-chain-list">
                        {fallbackChains.map((chain) => (
                          <article className="fallback-chain" key={chain.id}>
                            <div className="fallback-chain-head">
                              <label className="fallback-chain-key">
                                <span>{t(language, "fallbackChainKey")}</span>
                                <input
                                  onChange={(event) =>
                                    updateFallbackChain(chain.id, (current) => ({
                                      ...current,
                                      key: event.target.value,
                                    }))
                                  }
                                  placeholder={t(language, "fallbackChainKeyPlaceholder")}
                                  spellCheck={false}
                                  value={chain.key}
                                />
                              </label>
                              <button
                                aria-label={t(language, "removeFallbackChain")}
                                className="icon-button fallback-chain-remove"
                                onClick={() =>
                                  setFallbackChains((current) =>
                                    current.filter((item) => item.id !== chain.id),
                                  )
                                }
                                title={t(language, "removeFallbackChain")}
                                type="button"
                              >
                                <Icon name="trash" size={14} />
                              </button>
                            </div>
                            <p className="fallback-chain-help">
                              {t(language, "fallbackChainKeyHelp")}
                            </p>

                            <div className="fallback-chain-label">
                              <strong>{t(language, "fallbackModels")}</strong>
                              <small>
                                {t(
                                  language,
                                  chain.selectors.length === 0
                                    ? "fallbackEmptyChainHelp"
                                    : "fallbackModelsHelp",
                                )}
                              </small>
                            </div>
                            <div className="fallback-entry-list">
                              {chain.selectors.map((selector, index) => {
                                const pickerId = `fallback-${chain.id}-${index}`
                                return (
                                  <div className="fallback-entry" key={pickerId}>
                                    <span className="fallback-entry-index">{index + 1}</span>
                                    <ModelPicker
                                      language={language}
                                      models={ompConfig.models}
                                      onChange={(nextSelector) =>
                                        updateFallbackChain(chain.id, (current) => {
                                          const selectors = [...current.selectors]
                                          selectors[index] = nextSelector
                                          return { ...current, selectors }
                                        })
                                      }
                                      onOpenChange={(open) => setOpenRole(open ? pickerId : null)}
                                      open={openRole === pickerId}
                                      role={pickerId}
                                      value={selector}
                                    />
                                    <div className="fallback-entry-actions">
                                      <button
                                        aria-label={t(language, "moveFallbackUp")}
                                        className="icon-button"
                                        disabled={index === 0}
                                        onClick={() => moveFallback(chain.id, index, -1)}
                                        title={t(language, "moveFallbackUp")}
                                        type="button"
                                      >
                                        <Icon
                                          className="fallback-arrow is-up"
                                          name="arrow"
                                          size={13}
                                        />
                                      </button>
                                      <button
                                        aria-label={t(language, "moveFallbackDown")}
                                        className="icon-button"
                                        disabled={index === chain.selectors.length - 1}
                                        onClick={() => moveFallback(chain.id, index, 1)}
                                        title={t(language, "moveFallbackDown")}
                                        type="button"
                                      >
                                        <Icon
                                          className="fallback-arrow is-down"
                                          name="arrow"
                                          size={13}
                                        />
                                      </button>
                                      <button
                                        aria-label={t(language, "removeFallbackModel")}
                                        className="icon-button"
                                        disabled={chain.selectors.length === 1}
                                        onClick={() =>
                                          updateFallbackChain(chain.id, (current) => ({
                                            ...current,
                                            selectors: current.selectors.filter(
                                              (_, selectorIndex) => selectorIndex !== index,
                                            ),
                                          }))
                                        }
                                        title={t(language, "removeFallbackModel")}
                                        type="button"
                                      >
                                        <Icon name="trash" size={13} />
                                      </button>
                                    </div>
                                  </div>
                                )
                              })}
                            </div>
                            <button
                              className="button secondary fallback-add-model"
                              onClick={() =>
                                updateFallbackChain(chain.id, (current) => ({
                                  ...current,
                                  selectors: [...current.selectors, ""],
                                }))
                              }
                              type="button"
                            >
                              <Icon name="plus" size={12} />
                              {t(language, "addFallbackModel")}
                            </button>
                          </article>
                        ))}
                      </div>
                    </section>
                  )}
                  {ompConfig && (
                    <section className="settings-section settings-auxiliary-section">
                      <div className="settings-section-heading">
                        <div>
                          <h3>{t(language, "auxiliaryModelRoles")}</h3>
                          <p>{t(language, "auxiliaryModelRolesHelp")}</p>
                        </div>
                      </div>
                      {auxiliaryRoles.map(renderRole)}
                      <section
                        className="settings-task-agents"
                        aria-labelledby="settings-task-agents-title"
                      >
                        <h3 id="settings-task-agents-title">{t(language, "taskAgents")}</h3>
                        <p className="field-help">{t(language, "taskAgentsHelp")}</p>
                        <p className="field-help">{t(language, "taskAgentsCatalogHelp")}</p>
                        {!ompConfig.agentSettingsSupported && (
                          <p className="field-help" role="status">
                            {t(language, "taskAgentsUnsupported")}
                          </p>
                        )}
                        <div className="agent-search-controls">
                          <label htmlFor="task-agent-search">
                            {t(language, "taskAgentsSearch")}
                          </label>
                          <div className="agent-search-row">
                            <input
                              id="task-agent-search"
                              ref={agentSearchRef}
                              type="search"
                              value={agentSearch}
                              aria-describedby="task-agent-search-help"
                              onChange={(event) => {
                                setAgentSearch(event.target.value)
                                setOpenRole(null)
                              }}
                            />
                            <button
                              className="button secondary"
                              type="button"
                              disabled={agentSearch.length === 0}
                              onClick={() => {
                                setAgentSearch("")
                                setOpenRole(null)
                                agentSearchRef.current?.focus()
                              }}
                            >
                              {t(language, "clearSearch")}
                            </button>
                          </div>
                          <p className="field-help" id="task-agent-search-help">
                            {t(language, "taskAgentsSearchHelp")}
                          </p>
                          <p className="field-help" role="status">
                            {agents.length === 0
                              ? t(language, "taskAgentsEmpty")
                              : visibleAgents.length === 0
                                ? t(language, "taskAgentsNoMatches")
                                : `${t(language, "taskAgentsShown")}: ${visibleAgents.length} / ${agents.length}`}
                          </p>
                        </div>
                        {visibleAgents.map((agent) => {
                          const draft = Object.hasOwn(agentDrafts, agent.name)
                            ? agentDrafts[agent.name]
                            : agent
                          return (
                            <article
                              className="role-row agent-row"
                              data-agent={agent.name}
                              key={agent.name}
                            >
                              <div className="role-head">
                                <strong>{agent.name}</strong>
                              </div>
                              <p className="role-description">{agent.description}</p>
                              <dl className="agent-definition">
                                <dt>{t(language, "agentSource")}</dt>
                                <dd>{agent.source}</dd>
                                <dt>{t(language, "agentDefinitionModels")}</dt>
                                <dd>
                                  {agent.defaultModelSelectors.length > 0
                                    ? agent.defaultModelSelectors.join(" → ")
                                    : t(language, "agentRuntimeDefault")}
                                </dd>
                              </dl>
                              <AgentDefinitionPassport agent={agent} language={language} />
                              <fieldset
                                className="agent-controls"
                                disabled={!ompConfig.agentSettingsSupported}
                              >
                                <label className="toggle-row">
                                  <input
                                    type="checkbox"
                                    checked={draft.enabled}
                                    onChange={(event) =>
                                      updateAgent(agent, { enabled: event.target.checked })
                                    }
                                  />
                                  <span>{t(language, "agentEnabled")}</span>
                                </label>
                                <label className="agent-model-mode">
                                  <span>{t(language, "agentModelMode")}</span>
                                  <select
                                    value={draft.modelOverride === null ? "inherit" : "override"}
                                    onChange={(event) => {
                                      updateAgent(agent, {
                                        modelOverride:
                                          event.target.value === "inherit" ? null : ["@default"],
                                      })
                                      setOpenRole(null)
                                    }}
                                  >
                                    <option value="inherit">{t(language, "agentInherit")}</option>
                                    <option value="override">
                                      {t(language, "agentConfigure")}
                                    </option>
                                  </select>
                                </label>
                                {draft.modelOverride?.map((selector, index) => {
                                  const pickerId = `agent-${agent.name}-${index}`
                                  return (
                                    <div className="agent-model-entry" key={pickerId}>
                                      <ModelPicker
                                        language={language}
                                        models={modelsForRole(ompConfig.models, "task")}
                                        selectorSuggestions={orderedRoles
                                          .filter(
                                            (role) =>
                                              ![
                                                "image",
                                                "speech",
                                                "dictation",
                                                "web",
                                                "tiny",
                                                "memory",
                                                "judge",
                                              ].includes(role.role),
                                          )
                                          .map((role) => `@${role.role}`)}
                                        onChange={(nextSelector) => {
                                          const selectors = [...(draft.modelOverride ?? [])]
                                          selectors[index] = nextSelector
                                          updateAgent(agent, { modelOverride: selectors })
                                        }}
                                        onOpenChange={(open) => setOpenRole(open ? pickerId : null)}
                                        open={openRole === pickerId}
                                        role={pickerId}
                                        value={selector}
                                      />
                                      <button
                                        className="button secondary"
                                        type="button"
                                        aria-label={t(language, "agentRemoveModel")}
                                        onClick={() => {
                                          const selectors =
                                            draft.modelOverride?.filter(
                                              (_, position) => position !== index,
                                            ) ?? []
                                          updateAgent(agent, {
                                            modelOverride: selectors.length > 0 ? selectors : null,
                                          })
                                          setOpenRole(null)
                                        }}
                                      >
                                        {t(language, "remove")}
                                      </button>
                                    </div>
                                  )
                                })}
                                {draft.modelOverride !== null && (
                                  <button
                                    className="button secondary"
                                    type="button"
                                    onClick={() =>
                                      updateAgent(agent, {
                                        modelOverride: [...(draft.modelOverride ?? []), "@default"],
                                      })
                                    }
                                  >
                                    {t(language, "agentAddModel")}
                                  </button>
                                )}
                                <p className="field-help">
                                  {t(language, "agentModelSelectorsHelp")}
                                </p>
                              </fieldset>
                            </article>
                          )
                        })}
                      </section>
                    </section>
                  )}
                </fieldset>
              )}

              {activeSection === "providers" && (
                <>
                  {settings.secretStorageWarning && (
                    <div className="settings-secret-warning" role="status">
                      <Icon name="alert" size={16} />
                      <span>
                        <strong>
                          {t(
                            language,
                            settings.secretStorageWarning === "pending_deletion"
                              ? "secretStoragePendingDeletionTitle"
                              : "secretStorageWarningTitle",
                          )}
                        </strong>
                        <small>
                          {t(
                            language,
                            settings.secretStorageWarning === "pending_deletion"
                              ? "secretStoragePendingDeletionBody"
                              : settings.secretStorageWarning === "fallback_file"
                                ? "secretStorageFallbackBody"
                                : "secretStorageUnavailableBody",
                          )}
                        </small>
                      </span>
                    </div>
                  )}
                  <section className="settings-section settings-accounts-section">
                    <div className="settings-section-heading">
                      <div>
                        <h3
                          className="settings-jump-heading"
                          id="settings-accounts-label"
                          tabIndex={0}
                        >
                          {t(language, "connectedAccounts")}
                        </h3>
                        <p>{t(language, "connectedAccountsHelp")}</p>
                      </div>
                      {ompConfig && (
                        <span className="settings-count">
                          {accounts.length} {t(language, "accountsCount")}
                        </span>
                      )}
                    </div>
                    {ompConfig && (
                      <div
                        className={`provider-account-freshness${usageAge === "old" ? " is-stale" : ""}`}
                      >
                        <div className="provider-account-report-summary">
                          <span>
                            {t(
                              language,
                              usageAge === "unknown"
                                ? "accountUsageUnknown"
                                : usageAge === "old"
                                  ? "accountUsageStale"
                                  : "accountUsageFresh",
                            )}
                          </span>
                          {oldLimitAccounts.size > 0 && (
                            <span className="provider-account-age-summary">
                              {t(language, "accountLimitsOldCount").replace(
                                "{count}",
                                String(oldLimitAccounts.size),
                              )}
                            </span>
                          )}
                          {unknownLimitAgeAccounts.size > 0 && (
                            <span className="provider-account-age-summary">
                              {t(language, "accountLimitsUnknownCount").replace(
                                "{count}",
                                String(unknownLimitAgeAccounts.size),
                              )}
                            </span>
                          )}
                        </div>
                        {usageObservedAt !== null && (
                          <time dateTime={new Date(usageObservedAt).toISOString()}>
                            {formatAccountTimestamp(language, usageObservedAt)}
                          </time>
                        )}
                      </div>
                    )}
                    {loadingConfig && !ompConfig && (
                      <div aria-hidden="true" className="settings-role-skeletons is-compact">
                        {Array.from({ length: 2 }, (_, index) => (
                          <span className="settings-role-skeleton" key={index}>
                            <i />
                            <b />
                            <em />
                          </span>
                        ))}
                      </div>
                    )}
                    {ompConfig && accounts.length === 0 && (
                      <div className="settings-state">
                        <Icon name="terminal" size={16} />
                        <span>{t(language, "noConnectedAccounts")}</span>
                      </div>
                    )}
                    {ompConfig && accounts.length > 0 && (
                      <div className="provider-account-groups">
                        {accountGroups.map((group) => {
                          const configured = group.accounts.filter(
                            (account) => account.configured,
                          ).length
                          const reporting = group.accounts.filter(
                            (account) => account.reporting,
                          ).length
                          const routingKnown = group.accounts.filter(
                            (account) => account.routingEvidence !== "unknown",
                          ).length
                          const routable = group.accounts.filter(
                            (account) =>
                              account.routingEvidence !== "unknown" && account.routingEligible,
                          ).length
                          return (
                            <section className="provider-account-group" key={group.provider}>
                              <header className="provider-account-group-header">
                                <strong>{group.provider}</strong>
                                <span>
                                  {configured}/{group.accounts.length}{" "}
                                  {t(language, "accountsConfigured")} · {reporting}/
                                  {group.accounts.length} {t(language, "accountsReporting")} ·{" "}
                                  {routable}/{routingKnown} {t(language, "accountsRoutable")}
                                </span>
                              </header>
                              <div className="provider-account-list">
                                {group.accounts.map((account) => (
                                  <details
                                    className={`provider-account is-${account.status}`}
                                    data-testid={`provider-account-${account.id}`}
                                    key={account.id}
                                  >
                                    <summary className="provider-account-header">
                                      <div>
                                        <strong>{account.label}</strong>
                                        <span>
                                          {accountCredentialTypeLabel(
                                            language,
                                            account.credentialType,
                                          )}
                                        </span>
                                        {(oldLimitAccounts.has(account.id) ||
                                          unknownLimitAgeAccounts.has(account.id)) && (
                                          <span className="provider-account-usage-age">
                                            {t(
                                              language,
                                              oldLimitAccounts.has(account.id)
                                                ? "accountLimitsOld"
                                                : "accountLimitsUnknown",
                                            )}
                                          </span>
                                        )}
                                      </div>
                                      <span className={`credential-status is-${account.status}`}>
                                        {accountStatusLabel(language, account)}
                                      </span>
                                    </summary>
                                    <div className="provider-account-health">
                                      <span>
                                        {t(
                                          language,
                                          account.reporting
                                            ? "accountReportingYes"
                                            : "accountReportingNo",
                                        )}
                                      </span>
                                      <span
                                        className={
                                          account.routingEligible ? "is-eligible" : "is-ineligible"
                                        }
                                      >
                                        {accountRoutingLabel(language, account)}
                                      </span>
                                    </div>
                                    {account.statusReason && (
                                      <small className="provider-account-status-reason">
                                        {accountReasonLabel(language, account.statusReason)}
                                      </small>
                                    )}
                                    {account.fetchedAt !== null && (
                                      <small className="provider-account-fetched-at">
                                        {t(language, "accountObservedAt")}:{" "}
                                        {formatAccountTimestamp(language, account.fetchedAt)}
                                      </small>
                                    )}
                                    <AccountCredits
                                      account={account}
                                      language={language}
                                      now={clockNow}
                                    />
                                    {account.routes.length > 0 && (
                                      <div className="provider-account-routes">
                                        {account.routes.map((route) => (
                                          <span
                                            className={`provider-account-route is-${route.status}`}
                                            key={route.id}
                                          >
                                            {route.label}
                                            {isScopedChatRoute(account.provider, route.id)
                                              ? ` · ${t(language, "accountRouteChat")}`
                                              : ""}
                                            : {accountRouteStatusLabel(language, route.status)}
                                          </span>
                                        ))}
                                      </div>
                                    )}
                                    {account.limits.length > 0 ? (
                                      <div className="provider-account-limits">
                                        {account.limits.map((limit) => {
                                          const usedPercent = limit.usedPercent
                                          return (
                                            <div className="provider-account-limit" key={limit.id}>
                                              <div>
                                                <span>
                                                  {limit.label}
                                                  {limit.windowLabel
                                                    ? ` · ${limit.windowLabel}`
                                                    : ""}
                                                </span>
                                                <strong>
                                                  {usedPercent === null
                                                    ? limit.status === "exhausted"
                                                      ? t(language, "accountStatusExhausted")
                                                      : limit.status === "warning"
                                                        ? t(language, "accountStatusLimited")
                                                        : "—"
                                                    : `${formatAccountPercent(language, usedPercent)}% · ${formatAccountPercent(language, 100 - usedPercent)}% ${t(language, "accountRemaining")}`}
                                                </strong>
                                              </div>
                                              <span
                                                aria-label={
                                                  usedPercent === null
                                                    ? undefined
                                                    : `${formatAccountPercent(language, usedPercent)}%`
                                                }
                                                aria-valuemax={
                                                  usedPercent === null ? undefined : 100
                                                }
                                                aria-valuemin={usedPercent === null ? undefined : 0}
                                                aria-valuenow={usedPercent ?? undefined}
                                                className={`provider-account-meter is-${limit.status}`}
                                                role={usedPercent === null ? undefined : "meter"}
                                              >
                                                <i
                                                  style={{
                                                    width: `${Math.min(100, Math.max(0, limit.usedPercent ?? 0))}%`,
                                                  }}
                                                />
                                              </span>
                                              <small>
                                                {limit.resetsAt === null
                                                  ? t(language, "accountResetUnknown")
                                                  : `${t(language, "accountResetsAt")}: ${formatAccountTimestamp(language, limit.resetsAt)} · ${t(language, "accountResetIn")} ${formatAccountCountdown(language, limit.resetsAt, clockNow)}`}
                                              </small>
                                            </div>
                                          )
                                        })}
                                      </div>
                                    ) : (
                                      <small className="provider-account-empty">
                                        {t(language, "accountNoLimits")}
                                      </small>
                                    )}
                                  </details>
                                ))}
                              </div>
                            </section>
                          )
                        })}
                      </div>
                    )}
                  </section>

                  <section className="settings-section">
                    <div className="settings-section-heading">
                      <div>
                        <h3>{t(language, "connectedProviders")}</h3>
                        <p>{t(language, "connectedProvidersHelp")}</p>
                        <p className="provider-catalog-profile" role="status">
                          {t(language, "providerCatalogProfile")}{" "}
                          <strong>
                            <bdi>
                              {visibleCatalogProfile === undefined
                                ? t(language, "providerCatalogProfileUnknown")
                                : (visibleCatalogProfile ??
                                  t(language, "providerCatalogProfileDefault"))}
                            </bdi>
                          </strong>
                        </p>
                      </div>
                    </div>
                    {loadingConfig && !ompConfig && (
                      <div aria-hidden="true" className="settings-role-skeletons is-compact">
                        {Array.from({ length: 3 }, (_, index) => (
                          <span className="settings-role-skeleton" key={index}>
                            <i />
                            <b />
                            <em />
                          </span>
                        ))}
                      </div>
                    )}
                    {configError && !loadingConfig && !ompConfig && (
                      <div className="settings-state is-error">
                        <Icon name="alert" size={16} />
                        <span>{t(language, "modelLoadFailed")}</span>
                        <button
                          className="button secondary"
                          onClick={() => void refreshConfig()}
                          type="button"
                        >
                          {t(language, "retryModels")}
                        </button>
                      </div>
                    )}
                    {ompConfig && visibleCredentials.length === 0 && (
                      <div className="settings-state">
                        <Icon name="terminal" size={16} />
                        <span>{t(language, "noConnectedProviders")}</span>
                      </div>
                    )}
                    {ompConfig && visibleCredentials.length > 0 && (
                      <div className="provider-credential-list">
                        {visibleCredentials.map((credential) => {
                          const enabled = !disabledProviders.includes(credential.provider)
                          return (
                            <article
                              className={`provider-credential${enabled ? "" : " is-disabled"}`}
                              key={credential.provider}
                            >
                              <div className="provider-credential-main">
                                <strong>{credential.provider}</strong>
                                {credential.custom && (
                                  <span className="provider-custom-badge">
                                    {t(language, "customProviderBadge")}
                                  </span>
                                )}
                                {credential.keyName &&
                                  !credential.keyName.startsWith(MANAGED_PROVIDER_KEY_PREFIX) && (
                                    <code>{credential.keyName}</code>
                                  )}
                              </div>
                              <span className="provider-credential-source">
                                {credentialSourceLabel(language, credential.source)}
                              </span>
                              <span
                                className={`credential-status is-${enabled ? credential.status : "disabled"}`}
                              >
                                {enabled
                                  ? credential.provider === "zai" &&
                                    credential.available &&
                                    credential.status === "limited" &&
                                    accounts.some(
                                      (account) =>
                                        account.provider === "zai" &&
                                        hasScopedChatEstimate(account),
                                    )
                                    ? t(language, "accountStatusChatEstimate")
                                    : credentialStatusLabel(language, credential)
                                  : t(language, "providerDisabled")}
                              </span>
                              <small>
                                {t(language, "credentialModels").replace(
                                  "{count}",
                                  String(credential.modelCount),
                                )}
                              </small>
                              {credential.baseUrl && (
                                <code className="provider-base-url">{credential.baseUrl}</code>
                              )}
                              <div className="provider-management-actions">
                                <label className="toggle-row provider-enabled-toggle">
                                  <input
                                    checked={enabled}
                                    onChange={(event) =>
                                      setProviderEnabled(credential.provider, event.target.checked)
                                    }
                                    type="checkbox"
                                  />
                                  <span>
                                    <strong>{t(language, "providerEnabled")}</strong>
                                    <small>{t(language, "providerEnabledHelp")}</small>
                                  </span>
                                </label>
                                {credential.custom && (
                                  <button
                                    className="button danger provider-remove-button"
                                    disabled={providerFileReadOnly}
                                    onClick={() => void removeCustomProvider(credential.provider)}
                                    type="button"
                                  >
                                    <Icon name="trash" size={13} />
                                    {t(language, "removeCustomProvider")}
                                  </button>
                                )}
                              </div>
                              <label className="toggle-row provider-proxy-toggle">
                                <input
                                  checked={proxyProviders.includes(credential.provider)}
                                  disabled={!enabled}
                                  onChange={(event) =>
                                    setProviderProxyMode(credential.provider, event.target.checked)
                                  }
                                  type="checkbox"
                                />
                                <span>
                                  <strong>{t(language, "providerProxyMode")}</strong>
                                  <small>{t(language, "providerProxyModeHelp")}</small>
                                </span>
                              </label>
                            </article>
                          )
                        })}
                      </div>
                    )}
                  </section>

                  <section className="settings-section">
                    <div className="settings-section-heading">
                      <div>
                        <h3>{t(language, "customProviderTitle")}</h3>
                        <p>{t(language, "customProviderHelp")}</p>
                      </div>
                    </div>
                    <div className="custom-provider-form">
                      <label>
                        <span>{t(language, "customProviderId")}</span>
                        <div className="path-field">
                          <input
                            aria-describedby="custom-provider-id-help"
                            autoComplete="off"
                            disabled={providerFileReadOnly}
                            onChange={(event) => setCustomProviderId(event.target.value)}
                            placeholder="my-gateway"
                            spellCheck={false}
                            value={customProviderId}
                          />
                        </div>
                        <small id="custom-provider-id-help">
                          {t(language, "customProviderIdHelp")}
                        </small>
                      </label>
                      <label>
                        <span>{t(language, "customProviderUrl")}</span>
                        <div className="path-field">
                          <input
                            autoComplete="off"
                            disabled={providerFileReadOnly}
                            onChange={(event) => setCustomProviderUrl(event.target.value)}
                            placeholder="https://gateway.example.com/v1"
                            spellCheck={false}
                            value={customProviderUrl}
                          />
                        </div>
                      </label>
                      <label>
                        <span>{t(language, "customProviderApi")}</span>
                        <div className="path-field select-field">
                          <select
                            disabled={providerFileReadOnly}
                            aria-describedby="custom-provider-api-help"
                            onChange={(event) =>
                              setCustomProviderApi(
                                event.target.value as OmpCustomProviderRequest["api"],
                              )
                            }
                            value={customProviderApi}
                          >
                            <option value="openai-completions">Chat Completions</option>
                            <option value="openai-responses">Responses API</option>
                            <option value="anthropic-messages">Anthropic Messages</option>
                          </select>
                          <Icon className="select-chevron" name="chevron" size={14} />
                        </div>
                        <small id="custom-provider-api-help">
                          {t(language, "customProviderApiHelp")}{" "}
                          {t(
                            language,
                            customProviderApi === "anthropic-messages"
                              ? "customProviderAnthropicHelp"
                              : customProviderApi === "openai-completions"
                                ? "customProviderChatHelp"
                                : "customProviderResponsesHelp",
                          )}
                        </small>
                      </label>
                      <label>
                        <span>{t(language, "customProviderKey")}</span>
                        <div className="path-field">
                          <input
                            autoComplete="new-password"
                            disabled={providerFileReadOnly}
                            onChange={(event) => setCustomProviderKey(event.target.value)}
                            placeholder={t(language, "keyValue")}
                            spellCheck={false}
                            type="password"
                            value={customProviderKey}
                          />
                        </div>
                      </label>
                    </div>
                    <small className="custom-provider-note">
                      {t(language, "customProviderSecretHelp")}
                    </small>
                  </section>

                  <section className="settings-section">
                    <div className="settings-section-heading">
                      <div>
                        <h3>{t(language, "providerKeys")}</h3>
                        <p>{t(language, "providerKeysHelp")}</p>
                      </div>
                    </div>
                    {Object.entries(providerEnv)
                      .filter(([key]) => !key.startsWith(MANAGED_PROVIDER_KEY_PREFIX))
                      .sort(([left], [right]) => left.localeCompare(right))
                      .map(([key]) => (
                        <div className="provider-key-row" key={key}>
                          <code>{key}</code>
                          <span>••••••••</span>
                          <button
                            className="button secondary"
                            onClick={() =>
                              setProviderEnv((current) => {
                                const next = { ...current }
                                delete next[key]
                                return next
                              })
                            }
                            type="button"
                          >
                            {t(language, "remove")}
                          </button>
                        </div>
                      ))}
                    <div className="provider-add-row">
                      <input
                        onChange={(event) => setNewKeyName(event.target.value)}
                        placeholder={t(language, "keyName")}
                        spellCheck={false}
                        value={newKeyName}
                      />
                      <input
                        onChange={(event) => setNewKeyValue(event.target.value)}
                        placeholder={t(language, "keyValue")}
                        spellCheck={false}
                        type="password"
                        value={newKeyValue}
                      />
                      <button className="button secondary" onClick={addProviderKey} type="button">
                        {t(language, "addProviderKey")}
                      </button>
                    </div>
                    {(ompConfig?.providerEnvKeys.length ?? 0) > 0 && (
                      <div className="provider-key-suggestions">
                        <span>{t(language, "commonKeys")}</span>
                        <div>
                          {ompConfig?.providerEnvKeys.slice(0, 10).map((key) => (
                            <button key={key} onClick={() => setNewKeyName(key)} type="button">
                              {key}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </section>
                </>
              )}
            </div>
          </div>
        </div>

        {hasUnsavedDraft && <SettingsDraftReview language={language} fields={draftReview} />}
        <footer className="workspace-settings-footer">
          <div className="settings-meta">
            <span>{t(language, "platform")}</span>
            <strong>
              {runtime.platform} · {runtime.arch}
            </strong>
          </div>

          {saveError && (
            <div className="settings-state is-error settings-save-error" role="alert">
              {saveError}
            </div>
          )}

          <div
            className={`settings-save-status${saving || saveSucceeded ? " settings-state" : ""}`}
            role="status"
            aria-atomic="true"
          >
            {saving
              ? t(language, "saving")
              : saveSucceeded
                ? t(language, "settingsSaveSucceeded")
                : ""}
          </div>

          <div className="settings-actions">
            <button className="button secondary" onClick={onClose} type="button">
              {t(language, "cancel")}
            </button>
            <button
              className="button primary"
              disabled={saving || writingModelContext || !hasChanges}
              onClick={() => void save()}
              type="button"
            >
              {saving ? t(language, "saving") : t(language, "save")}
            </button>
          </div>
        </footer>
      </section>
      {discardOpen && (
        <SettingsDiscardConfirmation
          language={language}
          onKeepEditing={() => setDiscardOpen(false)}
          onDiscard={() => {
            if (!saving) onClose()
          }}
        />
      )}
    </div>
  )
}
