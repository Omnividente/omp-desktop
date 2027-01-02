import type { Lang } from "./i18n"

export interface SettingsUnavailableDetails {
  code: "settings_unavailable"
  message: string
  details: string | null
  settingsPath: string
  backupPath: string | null
  failureStage: string
}

export interface SingleInstanceEvent {
  workspace: string | null
  error: string | null
}

export interface SettingsWarning {
  code: string
  message: string
  details: string | null
}

export type RailMode = "expanded" | "collapsed" | "autoHide"

export type DesktopTheme = "dark" | "light" | "system"

export interface ClientUpdateInfo {
  candidateId: string
  version: string
  date: string | null
  body: string | null
  prerelease: boolean
  releaseId: string
  releaseUrl: string
}

export interface DesktopUpdateStatus {
  policyState: "notReady" | "ready" | "changing" | "uncertain"
  includePrereleases: boolean | null
  revision: string
  checking: boolean
  installState: "idle" | "downloading" | "installing" | "installed" | "uncertain"
  update: ClientUpdateInfo | null
  installed: ClientUpdateInfo | null
}

export interface StartupModelSelection {
  selector: string
  thinkingLevel: string | null
}

export interface WorkspaceLaunchPreset {
  name: string
  model: StartupModelSelection
}

export interface AppSettings {
  ompExecutable: string | null
  sessionRoot: string | null
  recentWorkspaces: string[]
  favoriteWorkspaces?: string[]
  lastWorkspace: string | null
  workspaceNames: Record<string, string>
  workspaceLaunchPresets?: Record<string, WorkspaceLaunchPreset[]>
  workspaceGroups?: Record<string, string>
  hiddenWorkspaces: string[]
  sessionTitlePins: Record<string, string>
  primaryProviderPins: string[]
  proxyProviders: string[]
  railMode: RailMode
  language: Lang
  desktopTheme: DesktopTheme
  desktopUpdatePrereleases: boolean
  completedAnswersExpandFill: boolean
  appFontFamily: string
  appFontSize: number
  terminalFontFamily: string
  terminalFontSize: number
  providerEnvKeys: string[]
  secretStorageWarning: string | null
  settingsWarning: SettingsWarning | null
}

export interface OmpProbeFailure {
  source:
    | "configured"
    | "environment"
    | "localInstall"
    | "userLocalBin"
    | "userNpmBin"
    | "systemLocalBin"
    | "searchPath"
  reason:
    | "pathUnavailable"
    | "launchFailed"
    | "timeout"
    | "outputLimit"
    | "ioFailed"
    | "unsuccessfulExit"
    | "emptyVersion"
}

export interface RuntimeInfo {
  platform: string
  arch: string
  language: string
  ompAvailable: boolean
  ompExecutable: string
  ompVersion: string | null
  ompProbeFailures?: OmpProbeFailure[]
  sessionRoot: string
}

export type ResourceSeverity = "ok" | "warning" | "critical"

export interface ResourceMemorySnapshot {
  availableBytes: number
  totalBytes: number
  usedSwapBytes: number
  totalSwapBytes: number
  availableSeverity: ResourceSeverity
  swapSeverity: ResourceSeverity
  severity: ResourceSeverity
}

export interface ResourceVolumeSnapshot {
  mountPath: string
  availableBytes: number
  totalBytes: number
  purposes: string[]
  severity: ResourceSeverity
}

export interface ResourceUnavailableVolume {
  path: string
  purpose: string
  error: string
}

export interface TerminalWorkingSet {
  terminalId: string
  processId: number
  rows: { processId: number; residentBytes: number }[]
  partial: boolean
}

export interface ResourceProcessSnapshot {
  terminalId: string | null
  processId: number
  residentBytes: number
  source: "desktop" | "omp"
}

export interface ResourceHealthSnapshot {
  sampledAt: number
  severity: ResourceSeverity
  memory: ResourceMemorySnapshot
  volumes: ResourceVolumeSnapshot[]
  unavailableVolumes: ResourceUnavailableVolume[]
  processes: ResourceProcessSnapshot[]
}

export interface SessionSummary {
  id: string
  title: string
  pinnedTitle: string | null
  cwd: string
  projectKey: string
  filePath: string
  fileSizeBytes?: number
  parentSessionPath: string | null
  createdAt: string
  updatedAt: number
  model: string | null
  thinkingLevel: string | null
  configuredThinkingLevel: string | null
  thinkingReset?: boolean
  selectionTruncated?: boolean
  historicalRetryEffort?: boolean
  source: string
  hasMessages: boolean
  primaryProviderPinned: boolean
  savedSchedule?: SavedScheduleSummary
}

export interface SavedScheduleSummary {
  count: number
  earliestDueAt: number
}

export interface TranscriptAnswerTiming {
  requestMs: number
  firstTokenMs?: number
}

export type RecordedModelFallback =
  "request-error" | "agent-loop" | "usage-preflight" | "missing-credential" | "unspecified"

export type RecordedModelEvent =
  | { type: "model"; role: string | null; fallback: RecordedModelFallback | null }
  | { type: "thinking"; effective: string | null; configured: string | null }

export interface TranscriptEntry {
  id: string
  bookmarkable?: boolean
  timestamp: string
  role: string
  text: string
  dialogueText: string | null
  hasAudio?: boolean
  category: "dialogue" | "service" | "compaction"
  contextTokensBefore?: number
  contextTokensAfter?: number
  compactionMethod?:
    "remote" | "snapcompact" | "handoff" | "shake" | "soft" | "spotlight" | "smolscan"
  idleCompaction?: {
    trigger: "cold-resume" | "idle-timer" | "model-switch"
    fallbackFrom?: TranscriptEntry["compactionMethod"]
  }
  kind?: string
  model?: string
  answerOutcome?: "interrupted" | "error" | "limit"
  answerTiming?: TranscriptAnswerTiming
  recordedModelEvent?: RecordedModelEvent
}

export interface SessionTranscript {
  session: SessionSummary
  entries: TranscriptEntry[]
  ompLabels?: { items: Array<{ entryId: string; label: string }>; limited: boolean }
  sourceIdentityVerified?: boolean
  updatedAt: number
  truncated: boolean
  malformedRecords: number
  incompleteLastRecord: boolean
  recordedExit?: { kind: "signal" | "fatal" | "processExit"; recordedAt: string }
  savedSchedule?: SavedScheduleSummary
  matchedEntryIndex?: number
}

export interface TranscriptPageCursor {
  index: number
  snapshot: string
}

export interface TranscriptPage extends TranscriptPageCursor {
  total: number
  dialogue: Array<{ role: "user" | "assistant"; text: string }>
  skippedLongRecord: boolean
  unreadableRecords: number
}

export interface ProjectDialogueAnchor {
  byteOffset: string
  rowSha256: string
}

export interface ProjectDialogueReadScope {
  workspacePath: string
  sessionId: string
  cwd: string
  createdAt: string
}

export interface ProjectDialogueSearch {
  hits: {
    path: string
    role: "user" | "assistant"
    excerpt: string
    anchor: ProjectDialogueAnchor
  }[]
  scannedSessions: number
  partialSessions: number
  skippedSessions: number
}

export interface ProjectInstructionFile {
  name: string
  preview:
    | { status: "ready"; text: string }
    | { status: "missing" | "unavailable" | "too_large" | "not_utf8" }
}

export interface SavedAnswerPreview {
  body: string
  timestamp: string | null
  authorModel: { id: string; provider: string | null } | null
  recordedTokens: {
    input: number
    cacheRead: number
    cacheWrite: number
    output: number
  } | null
  recordedTiming: TranscriptAnswerTiming | null
  partial: boolean
  cropped: boolean
}

export interface SavedAnswerPreviewBatch {
  answers: SavedAnswerPreview[]
  partial: boolean
  olderOmitted: boolean
}

export interface WorkspaceSummary {
  key: string
  path: string
  name: string
  sessionCount: number
  lastActive: number
  pinned: boolean
  favorite?: boolean
  favoriteUnavailable?: boolean
  directoryMissing?: boolean
}

export interface SessionScanWarning {
  path: string
  message: string
}

export interface StartupWorkspaceWarning {
  requestedPath: string
  message: string
}

export interface BootstrapPayload {
  startupWorkspaceWarning?: StartupWorkspaceWarning | null
  settings: AppSettings
  runtime: RuntimeInfo
  workspaces: WorkspaceSummary[]
  sessions: SessionSummary[]
  sessionWarnings: SessionScanWarning[]
}

export type ImportMode = "skip" | "update" | "copy"

export interface ImportSessionRequest {
  path: string
  targetCwd: string
  mode: ImportMode
}

export type ImportItemStatus = "imported" | "updated" | "copied" | "skipped" | "failed"

export interface ImportItemResult {
  sourcePath: string
  destinationPath: string | null
  status: ImportItemStatus
  message: string | null
  committedCopy?: Omit<SavedSessionIdentity, "filePath"> & {
    sourceId: string
    sourceCwd: string
    writeNonce: string
  }
}

export interface ImportRefreshError {
  code: string
  message: string
  details: string | null
}

export interface ImportBatchPayload {
  bootstrap: BootstrapPayload | null
  items: ImportItemResult[]
  refreshError?: ImportRefreshError
}

export interface SettingsUpdate {
  desktopTheme?: DesktopTheme | null
  desktopUpdatePrereleases?: boolean | null
  completedAnswersExpandFill?: boolean | null
  ompExecutable?: string | null
  appFontFamily?: string | null
  appFontSize?: number | null

  terminalFontFamily?: string | null
  terminalFontSize?: number | null
  sessionRoot?: string | null
  language?: Lang | null
  railMode?: RailMode | null
  workspaceLaunchPreset?: {
    workspacePath: string
    workspaceKey: string
    previous: WorkspaceLaunchPreset | null
    preset: WorkspaceLaunchPreset | null
  }
  providerEnv?: Record<string, string> | null
}

export interface OmpModelCost {
  input?: number
  output?: number
  cacheRead?: number
  cacheWrite?: number
  longContext?: unknown
  timeBased?: unknown
}

export interface OmpModelInfo {
  provider: string
  id: string
  selector: string
  name: string
  available: boolean
  status: string
  detail: string | null
  thinking: string[]
  contextWindow?: number | null
  maxTokens?: number | null
  reasoning?: boolean | null
  input?: string[] | null
  cost?: OmpModelCost | null
  pricingStatus?: string | null
  kind?: string
}

export interface OmpRoleInfo {
  role: string
  selector: string
  model: OmpModelInfo | null
  available: boolean
  status: string
  detail: string | null
}

export interface OmpAgentDefinitionField {
  state: string
  text: string | null
}

export interface OmpAgentDefinition {
  sourceFile: string
  sourceFileTruncated?: boolean
  observedAt: number
  contextCwd: string | null
  fields: Record<string, OmpAgentDefinitionField>
}

export interface OmpAgentInfo {
  definition?: OmpAgentDefinition | null
  name: string
  description: string
  source: string
  enabled: boolean
  modelOverride: string[] | null
  defaultModelSelectors: string[]
}

export interface OmpAgentChange {
  enabled?: boolean
  expectedEnabled?: boolean
  modelOverride?: string[] | null
  expectedModelOverride?: string[] | null
}

export interface OmpAccountLimitInfo {
  id: string
  label: string
  status: string
  usedPercent: number | null
  windowLabel: string | null
  resetsAt: number | null
}

export interface OmpAccountRouteInfo {
  id: string
  label: string
  status: "ready" | "limited" | "exhausted" | "unavailable" | "unknown"
  routingEligible: boolean
}

/** Provider-reported purchased usage credits, not banked resets or currency. */
export interface OmpAccountCreditsInfo {
  balance: string | null
  unit: "credits"
  funding: "included" | "credits" | "blocked" | "unknown"
  hasCredits?: boolean
  unlimited?: boolean
  overageLimitReached?: boolean
  spendCapReached?: boolean
  includedUsageAllowed?: boolean
  /** A merged report timestamp cannot establish the age of its credit block. */
  ageUnverified?: boolean
}

export interface OmpAccountUsageInfo {
  id: string
  provider: string
  configured: boolean
  reporting: boolean
  statusReason: string | null
  routes: OmpAccountRouteInfo[]
  credentialType: "api_key" | "oauth" | "unknown"
  label: string
  status: "ready" | "limited" | "exhausted" | "unavailable" | "unknown" | "disabled"
  routingEligible: boolean
  routingEvidence: "reported" | "usage" | "unknown"
  limits: OmpAccountLimitInfo[]
  credits?: OmpAccountCreditsInfo
  fetchedAt: number | null
}

export interface OmpCredentialInfo {
  provider: string
  keyName: string | null
  source: "desktop" | "environment" | "command" | "models" | "omp"
  status:
    | "ready"
    | "configured"
    | "ok"
    | "limited"
    | "exhausted"
    | "unavailable"
    | "auth-error"
    | "missing"
    | "disabled"
  available: boolean
  modelCount: number
  custom: boolean
  baseUrl: string | null
  api: string | null
}

export interface OmpConfigWarning {
  source: "models" | "usage" | string
  code: string
  message: string
}

export type OmpOperationalValue = boolean | number | string | null

export interface OmpOperationalSetting {
  key: string
  category: "agent" | "context" | "retry" | "tools" | "terminal" | "tasks"
  type: "boolean" | "number" | "enum"
  description: string
  value: OmpOperationalValue
  choices: string[]
}

export interface OmpOperationalChange {
  expectedValue: OmpOperationalValue
  value: OmpOperationalValue
  reset: boolean
}

export interface OmpResumeProfileScope {
  profilesRoot: string
  catalogProfile: string | null
}

export interface OmpConfigSnapshot {
  resumeProfileScope?: OmpResumeProfileScope | null
  roles: OmpRoleInfo[]
  agents: OmpAgentInfo[]
  agentSettingsSupported: boolean
  models: OmpModelInfo[]
  modelCatalogRefreshed?: boolean
  accounts: OmpAccountUsageInfo[]
  advisorEnabled: boolean
  autoResume: boolean
  defaultThinkingLevel: string | null
  modelFallbackEnabled: boolean
  fallbackChains: Record<string, string[]>
  proxyProviders: string[]
  disabledProviders: string[]
  providerEnvKeys: string[]
  usageObservedAt: number | null
  credentials: OmpCredentialInfo[]
  warnings: OmpConfigWarning[]
  operationalSettings?: OmpOperationalSetting[]
}

export interface OmpCustomProviderRequest {
  provider: string
  baseUrl: string
  api: "openai-completions" | "openai-responses" | "anthropic-messages"
  apiKey: string
}

export interface OmpConfigSaveRequest {
  /** Partial updates; omitted roles keep their current on-disk assignments. */
  roles: Record<string, string>
  advisorEnabled?: boolean | null
  autoResume?: boolean | null
  defaultThinkingLevel?: string | null
  modelFallbackEnabled?: boolean | null
  fallbackChains?: Record<string, string[]> | null
  proxyProviders?: string[] | null
  disabledProviders?: string[] | null
  customProviderUpserts?: OmpCustomProviderRequest[]
  removedCustomProviders?: string[]
  providerEnv?: Record<string, string> | null
  operationalChanges?: Record<string, OmpOperationalChange>
  agentChanges?: Record<string, OmpAgentChange>
}

export interface SettingsSaveRequest {
  update: SettingsUpdate
  ompConfig: OmpConfigSaveRequest | null
}

export interface SettingsSavePayload {
  bootstrap: BootstrapPayload
  ompConfig: OmpConfigSnapshot | null
}

export interface OmpUpdateInfo {
  hasUpdate: boolean
  confirmedCurrent?: boolean
  currentVersion: string | null
  latestVersion: string | null
  message: string
}

export interface CodexSessionSummary {
  id: string
  title: string
  cwd: string
  filePath: string
  createdAt: string
  updatedAt: number
  model: string | null
  preview: string
}

export interface TerminalStarted {
  effortBridge?: true
  terminalId: string
  scopedSelection?: boolean
  restoringSelection?: boolean
  toolApprovalScope?: number
  processId: number | null
  cwd: string
}

export interface TerminalRuntime {
  terminalId: string
  model: string
  modelRole: string | null
  thinkingLevel: string | null
  configuredThinkingLevel: string | null
  thinkingReset?: boolean
  sessionPath?: string
  verifiedThrough?: number
}

export type SwitchInputRecoveryState = "pending" | "sending" | "failedSend"

export interface SwitchInputRecoveryMetadata {
  terminalId: string
  state: SwitchInputRecoveryState
  generation: number
  byteCount: number
  token: string
}

export interface TerminalAttachment {
  data: string
  generation: number
  firstSeq: number | null
  lastSeq: number | null
  nextSeq: number
  truncated: boolean
  droppedBytes: number
  baselineReset: boolean
  exited: boolean
  exitCode: number | null
  success: boolean
  error: string | null
}

export interface TerminalCapture {
  path: string
  metadataPath: string
  bytes: number
  firstSeq: number | null
  lastSeq: number | null
  truncated: boolean
  droppedBytes: number
}

export type PtySelectionEvent = { terminalId: string; scope: number } & (
  | { kind: "invalidated" }
  | {
      kind: "snapshot"
      sessionPath: string
      through: number
      state: Pick<
        TerminalRuntime,
        "modelRole" | "thinkingLevel" | "configuredThinkingLevel" | "thinkingReset"
      > & { model: string | null }
    }
  | {
      kind: "restored"
      identity: SavedSessionIdentity
      through: number
      state: Pick<
        TerminalRuntime,
        "model" | "modelRole" | "thinkingLevel" | "configuredThinkingLevel" | "thinkingReset"
      >
    }
)

export interface PtySessionEvent {
  terminalId: string
  toolApprovalScope?: number
  titleIdentity?: SavedSessionIdentity
  selectorBinding?: "fresh" | "restored" | "handoff"
  runtimeSnapshotEnd?: number
  session: SessionSummary
}

export interface PtySessionTitleEvent {
  terminalId: string
  scope: number
  sessionPath: string
  sourceIdentity: SavedSessionIdentity | null
  title: string
}

export type PtyRuntimeEventKind =
  | "activity"
  | "toolApprovalPending"
  | "toolApprovalCleared"
  | "runtimeError"
  | "modelChange"
  | "retryFallbackApplied"
  | "thinkingLevelChange"
  | "modelError"

export interface PtyRuntimeEvent {
  terminalId: string
  selectorThrough?: number
  selectorGeneration?: number
  kind: PtyRuntimeEventKind
  model: string | null
  modelRole: string | null
  thinkingLevel: string | null
  configuredThinkingLevel: string | null
  activity: TerminalActivity | null
  errorMessage: string | null
  fallbackFrom: string | null
  fallbackTo: string | null
  fallbackRole: string | null
  resolvedModelIsFallback: boolean | null
  savedAnswerPath?: string
  toolApprovalScope?: number
}

export interface PtyUpdateEvent {
  terminalId: string
}

export interface PtyOutputEvent {
  terminalId: string
  data: string
  generation: number
  seq: number
}

export interface PtyExitEvent {
  terminalId: string
  exitCode: number | null
  success: boolean
  error: string | null
}

export type SavedSessionIdentity = Pick<SessionSummary, "id" | "filePath" | "cwd" | "createdAt">
export type WorkTabStampRequest = SavedSessionIdentity & { terminalId: string }
export type SavedWorkTab = SavedSessionIdentity & { fileStamp: string }

export type TerminalStatus = "running" | "exited"
export type TerminalActivity = "idle" | "thinking" | "error"

export interface TerminalTab {
  effortBridge?: true
  id: string
  label: string
  workingLabel?: string
  pinnedTitle: string | null
  cwd: string
  processId: number | null
  sessionId: string | null
  sessionPath: string | null
  savedSessionIdentity?: SavedSessionIdentity
  /** Native launch/binding proof for title projection only. Other features keep the raw identity. */
  titleBinding?: {
    identity: SavedSessionIdentity
    rawPath: string
    cwd: string
    scope: number
  } | null
  /** Pin-only anchor if the live watcher reports a different header at the same path. */
  retainedTitleIdentity?: SavedSessionIdentity
  status: TerminalStatus
  activity: TerminalActivity
  exitCode: number | null
  success: boolean | null
  kind: "agent" | "utility"
  switching: boolean
  switchRecovery: SwitchInputRecoveryMetadata | null
  requiresLiveSelection?: boolean
  selection?: {
    phase: "waiting" | "requested" | "fresh" | "bound" | "changing" | "temporary" | "unconfirmed"
    saved?: Extract<PtySelectionEvent, { kind: "restored" }>["state"]
    scope?: number
    requested?: StartupModelSelection
    through?: number
    generation?: number
    // Display-only provenance: a stamped model observation, not an effort
    // receipt or a configured/requested selector. Never a PTY command source.
    modelEvidence?: { selector: string; scope: number; generation: number }
  }
  requestedStartupModel?: StartupModelSelection
  startupPresetAutoSeen?: boolean
  currentModel?: string
  resumeModelUnconfirmed?: boolean
  resumeThinkingUnconfirmed?: boolean
  currentModelRole?: string | null
  currentThinking?: string | null
  currentThinkingConfigured?: string | null
  currentThinkingReset?: boolean
  firstVerifiedSwitch?: { path: string; through: number }
  completedResponseVersion?: number
  toolApprovalScope?: number
  toolApprovalPendingScope?: number | null
  primaryProviderPinned: boolean
  primaryProviderPinPending: boolean
  preserveFocusOnAttach?: boolean
  textSizeOverride?: number
}
