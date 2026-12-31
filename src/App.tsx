import { createPortal } from "react-dom"
import { StartupWorkspaceRecovery } from "./StartupWorkspaceRecovery"
import type { StartupWorkspaceWarning } from "./types"
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, SetStateAction } from "react"
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { useDesktopTheme } from "./useDesktopTheme"
import { SavedAnswerComparison } from "./SavedAnswerComparison"
import { useProjectFolderDrop } from "./useProjectFolderDrop"
import { getVersion } from "@tauri-apps/api/app"
import { listen } from "@tauri-apps/api/event"
import { confirm, open } from "@tauri-apps/plugin-dialog"
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener"
import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification"
import {
  addWorkspace,
  addProjectWorktree,
  readProjectWorktreeRegistration,
  type LinkedGitWorktree,
  type WorktreeRegistration,
  resolveStartupWorkspace,
  bootstrap as loadBootstrap,
  backendErrorCode,
  checkOmpUpdate,
  closeSavedTerminal,
  closeTerminal,
  copyWorkspaceLaunchPreset,
  discardSwitchInputRecovery,
  deleteSession,
  errorMessage,
  importSessions,
  listCodexSessions,
  loadOmpConfig,
  OMP_CONFIG_STALE_MS,
  type OmpConfigRuntime,
  openSettingsFolder,
  recheckOmpRuntime,
  removeWorkspace as removeWorkspaceFromList,
  reconnectWorkspace,
  renameWorkspace,
  sampleResourceHealth,
  sampleTerminalWorkingSet,
  saveSettingsBundle,
  saveWorkspaceSelection,
  setSessionTitlePin,
  setWorkspaceGroup,
  setTerminalPrimaryProviderPin,
  setWorkspaceFavorite,
  sendSwitchInputRecovery,
  sessionLeaseConflictDetails,
  settingsUnavailableDetails,
  startTerminal,
  startWithDefaults,
  subscribeSettingsUnavailable,
  switchTerminal,
  switchInputRecoveryDetails,
  writeTerminal,
} from "./api"
import { sameProjectSessionIdentity } from "./projectSessionShortcutStore"
import { SavedWorkTabsPanel } from "./SavedWorkTabsPanel"
import { savedWorkTabAction } from "./savedWorkTabs"
import {
  closedSavedTab,
  closedSessionKey,
  recordClosedTab,
  resolveClosedSavedTab,
  savedSessionIdentity,
  type RecentlyClosedTab,
} from "./closedSavedTab"
import { CodexImportModal } from "./CodexImportModal"
import { importFailureMessage } from "./importFailure"
import { IncidentCenter } from "./IncidentCenter"
import { SessionScanWarnings } from "./SessionScanWarnings"
import { SessionCopyModal } from "./SessionCopyModal"
import { DesktopNavigation, type NavigationDestination } from "./DesktopNavigation"
import { FileReferenceDialog } from "./FileReferenceDialog"
import { ScheduledSessionsModal } from "./ScheduledSessionsModal"
import { NativeSessionPinsModal } from "./NativeSessionPinsModal"
import type { NativePinLocateRequest } from "./SessionList"
import { ImportSessionModal } from "./ImportSessionModal"
import { Icon } from "./Icon"
import { thinkingOptionsForModel } from "./ModelPicker"
import { catalogModelForSelector } from "./modelPassportMetadata"
import {
  applySessionSelection,
  clearSessionSelection,
  sessionControlSelection,
  sessionModelSelection,
  stampedModelEvidence,
} from "./sessionModelSelection"
import { resolveLang, t, type Lang, type UiKey } from "./i18n"
import { prepareSessionDeletionConfirmation } from "./sessionDeletionConfirmation"
import { SessionDeletionDialog, type SessionDeletionDetails } from "./SessionDeletionDialog"
import { ProjectInstructionsModal } from "./ProjectInstructionsModal"
import {
  canRestoreProjectDialogueSearch,
  ProjectDialogueSearchDialog,
  type ProjectDialogueSearchSnapshot,
} from "./ProjectDialogueSearchDialog"
import { ProjectSwitcher } from "./ProjectSwitcher"
import { RecentlyClosedTabsDialog } from "./RecentlyClosedTabsDialog"
import { ProjectRail } from "./ProjectRail"
import { ProjectRailResize, readProjectRailSize } from "./ProjectRailResize"
import { ProjectPromptDraftDialog, type ProjectPromptDraftTarget } from "./ProjectPromptDraftDialog"
import { projectDraftMessageText, projectTemplateDraftIssue } from "./projectPromptDraft"
import {
  hasMatchingProjectPresetEvidence,
  launchPresetIsAvailable,
  OneTimeLaunchDialog,
  presetModelSummary,
  presetThinkingLevels,
  projectPresetEvidence,
  ProjectLaunchPresetDialog,
  sameProjectLaunchPreset,
  visibleProjectLaunchPresets,
  savedSessionModelStart,
  settleProjectPresetRequest,
  supportsOneTimeLaunch,
} from "./ProjectLaunchPresetDialog"
import {
  applyRuntimeEventToTab,
  selectionAfterReceipt,
  selectorFollows,
  rememberPendingRuntimeTab,
  type PendingRuntimeTab,
  runtimeEventFeedback,
  suppressTransientProxyError,
  runtimeFeedbackDedupeKey,
} from "./runtimeEvents"
import { forgetTerminalContinuity } from "./terminalContinuity"
import {
  activeRuntimeTerminalCount,
  applyRuntimeIncidentEvent,
  clearResolvedRuntimeIncidents,
  createRuntimeIncidentState,
  endRuntimeIncidentTerminal,
  runtimeHealthStatus,
  type RuntimeHealthStatus,
} from "./runtimeIncidents"
import { OtherProjectHistory } from "./OtherProjectHistory"
import { differentResumeProfile } from "./ompResumeProfile"
import { ResourceHealthPanel } from "./ResourceHealthPanel"
import { SettingsPanel } from "./SettingsPanel"
import { SettingsRecoveryScreen } from "./SettingsRecoveryScreen"
import { TerminalTabPicker } from "./TerminalTabPicker"
import { TerminalWorkspace } from "./TerminalWorkspace"
import { Topbar } from "./Topbar"
import { TranscriptModal } from "./TranscriptModal"
import { ReferenceSessionsPanel } from "./ReferenceSessionsPanel"
import {
  bookmarkMatchesSession,
  projectBookmarkCandidates,
  type TranscriptBookmark,
} from "./transcriptBookmarks"
import { UpdateNotice } from "./UpdateNotice"
import {
  persistUpdateReminderSnooze,
  readUpdateReminderSnoozedUntil,
  UPDATE_REMINDER_SNOOZE_MS,
} from "./updateReminder"
import { ToastContainer } from "./ToastContainer"
import {
  createToastState,
  dismissToast as dismissToastFromState,
  enqueueToast,
  type ToastRequest,
} from "./toastQueue"
import type {
  BootstrapPayload,
  CodexSessionSummary,
  ImportItemResult,
  ImportMode,
  OmpUpdateInfo,
  ResourceHealthSnapshot,
  RailMode,
  PtyExitEvent,
  PtyRuntimeEvent,
  PtySelectionEvent,
  PtySessionEvent,
  PtySessionTitleEvent,
  PtyUpdateEvent,
  OmpConfigSnapshot,
  SavedSessionIdentity,
  SavedWorkTab,
  SessionSummary,
  SettingsUnavailableDetails,
  SettingsSavePayload,
  SingleInstanceEvent,
  TerminalStarted,
  TerminalTab,
  WorkspaceSummary,
  StartupModelSelection,
  WorkspaceLaunchPreset,
} from "./types"
import {
  isSuccessfulTerminalTab,
  parseTerminalWorkingLabel,
  localeTag,
  mergeSessionIntoPayload,
  normalizedPath,
  otherTerminalProject,
  replaceTerminalAfterRestart,
  reorderTerminalTabs,
  refreshTabLabels,
  indexTabTitleSessions,
  catalogTitleRow,
  replacedTabTitleIdentity,
  tabTitleBinding,
  rawTitleNeedsAlias,
  verifiedTitleAlias,
  tabTitleTarget,
  tabMatchesSession,
} from "./uiUtils"
import { useClientUpdater } from "./useClientUpdater"
import { useExtensionUpdates } from "./extensions"
import { useWindowActivity } from "./useWindowActivity"
import { useTranscript } from "./useTranscript"
import {
  SessionNextStepEditor,
  SessionNextStepsPanel,
  useSessionNextSteps,
} from "./SessionNextSteps"
import {
  nextStepIdentityKey,
  resolveNextStep,
  verifiedNextStepTarget,
} from "./sessionNextStepStore"
import packageMetadata from "../package.json"
import "./App.css"

const OMP_RELEASE_NOTES_URL = "https://github.com/can1357/oh-my-pi/releases/tag/"
const DESKTOP_RELEASE_NOTES_URL = "https://github.com/Omnividente/omp-desktop/releases/tag/"

type PendingUpdateRestart = {
  updateTerminalId: string
  sourceTab: TerminalTab | null
}
type PendingLaunchDiscovery = {
  freshSession: boolean
  startupModel?: StartupModelSelection
  terminalId: string | null
  workspaceSelectionRequest: number
  superseded: boolean
}
type StampedSelector = {
  toolApprovalScope: number
  selectorThrough: number
  selectorGeneration?: number
}

type ExplicitResumeSelectorState = {
  prepared?: Pick<
    TerminalTab,
    "id" | "status" | "toolApprovalScope" | "selection" | "requiresLiveSelection"
  >
  observed?: StampedSelector
}

function hasPendingResumeSelector(tab: TerminalTab, observed?: StampedSelector): boolean {
  if (!observed || tab.toolApprovalScope === undefined) return false
  // A verified handoff can advance the live scope before the previous tab commits.
  if (observed.toolApprovalScope !== tab.toolApprovalScope)
    return observed.toolApprovalScope > tab.toolApprovalScope
  const generation = observed.selectorGeneration ?? 0
  const renderedGeneration = tab.selection?.generation ?? 0
  return (
    generation > renderedGeneration ||
    (generation === renderedGeneration &&
      (tab.selection?.through === undefined || observed.selectorThrough > tab.selection.through))
  )
}

type PendingRuntimeEvent = {
  prepublication: boolean
  event: PtyRuntimeEvent
  receivedAt: number
  terminalLabel: string | null
}

type SessionLaunchTarget = Pick<
  SessionSummary,
  | "id"
  | "title"
  | "pinnedTitle"
  | "cwd"
  | "filePath"
  | "model"
  | "thinkingLevel"
  | "configuredThinkingLevel"
  | "thinkingReset"
  | "selectionTruncated"
  | "historicalRetryEffort"
  | "primaryProviderPinned"
> & { createdAt?: string }

// A complete summary can describe the archive, but it does not confirm the new process.
function savedSelection(session: SessionLaunchTarget): TerminalTab["selection"] {
  if (!session.model || session.selectionTruncated || session.historicalRetryEffort)
    return { phase: "unconfirmed" }
  return {
    phase: "unconfirmed",
    saved: {
      model: session.model,
      modelRole: null,
      thinkingLevel: session.thinkingLevel,
      configuredThinkingLevel: session.configuredThinkingLevel,
      thinkingReset: session.thinkingReset,
    },
  }
}

function reconnectPathMatches(left: string, right: string, platform: string): boolean {
  return platform === "windows"
    ? normalizedPath(left, platform) === normalizedPath(right, platform)
    : left.replace(/\/+$/, "") === right.replace(/\/+$/, "")
}

function explicitResumeModelAvailable(
  snapshot: OmpConfigSnapshot | null,
  override: StartupModelSelection,
): boolean {
  const candidates = snapshot?.models.filter(
    (model) =>
      (model.kind ?? "chat") === "chat" &&
      model.selector.toLowerCase() === override.selector.toLowerCase(),
  )
  if (!candidates || candidates.length !== 1) return false
  const [model] = candidates
  return (
    model.available &&
    model.selector === override.selector &&
    model.selector === `${model.provider}/${model.id}` &&
    (override.thinkingLevel === null ||
      (model.reasoning !== false && presetThinkingLevels(model).includes(override.thinkingLevel)))
  )
}

const MAX_ENDED_RUNTIME_TERMINALS = 256

async function runWithSessionLeaseReclaim<T>(
  language: Lang,
  confirmationKey: UiKey,
  operation: (forceSessionLease: boolean) => Promise<T>,
  confirmReclaim?: (warning: string) => Promise<boolean>,
): Promise<T | null> {
  try {
    return await operation(false)
  } catch (error) {
    if (backendErrorCode(error) !== "session_lease_stale") throw error
    const conflict = sessionLeaseConflictDetails(error)
    const owner = conflict?.ownerPid
      ? t(language, "sessionLeaseOwnerPid").replace("{pid}", String(conflict.ownerPid))
      : t(language, "unknownSessionLeaseOwner")
    const warning = t(language, confirmationKey).replace("{owner}", owner)
    const accepted = confirmReclaim
      ? await confirmReclaim(warning)
      : await confirm(warning, {
          title: t(language, "reclaimSessionLeaseTitle"),
          kind: "warning",
        })
    if (!accepted) return null
    return operation(true)
  }
}

function summarizeImport(items: ImportItemResult[], language: Lang): string {
  const counts = {
    imported: items.filter((item) => item.status === "imported").length,
    updated: items.filter((item) => item.status === "updated").length,
    copied: items.filter((item) => item.status === "copied").length,
    skipped: items.filter((item) => item.status === "skipped").length,
    failed: items.filter((item) => item.status === "failed").length,
  }
  return [
    `${t(language, "imported")}: ${counts.imported}`,
    `${t(language, "updated")}: ${counts.updated}`,
    `${t(language, "copied")}: ${counts.copied}`,
    `${t(language, "skipped")}: ${counts.skipped}`,
    `${t(language, "failed")}: ${counts.failed}`,
  ].join(" · ")
}

function rememberEndedRuntimeTerminal(terminalIds: string[], terminalId: string): void {
  const existing = terminalIds.indexOf(terminalId)
  if (existing >= 0) terminalIds.splice(existing, 1)
  terminalIds.push(terminalId)
  if (terminalIds.length > MAX_ENDED_RUNTIME_TERMINALS) {
    terminalIds.splice(0, terminalIds.length - MAX_ENDED_RUNTIME_TERMINALS)
  }
}

function forgetEndedRuntimeTerminal(terminalIds: string[], terminalId: string): void {
  const existing = terminalIds.indexOf(terminalId)
  if (existing >= 0) terminalIds.splice(existing, 1)
}

function notifyBackgroundExit(
  tab: TerminalTab,
  event: PtyExitEvent,
  activeId: string | null,
  lang: Lang,
) {
  const viewing =
    activeId === event.terminalId && document.visibilityState === "visible" && document.hasFocus()
  if (tab.kind === "agent" && !viewing) void notifyTerminalCompletion(tab, event, lang)
}

async function notifyTerminalCompletion(
  tab: TerminalTab,
  event: PtyExitEvent,
  lang: Lang,
): Promise<void> {
  try {
    let granted = await isPermissionGranted()
    if (!granted) {
      granted = (await requestPermission()) === "granted"
    }
    if (!granted) return

    const title = t(lang, event.success ? "notificationSuccessTitle" : "notificationFailureTitle")
    const template = t(lang, event.success ? "notificationSuccessBody" : "notificationFailureBody")
    const body = template.replace(/\{title\}|\{code\}/g, (placeholder) => {
      if (placeholder === "{title}") return tab.label
      return event.error || String(event.exitCode ?? "?")
    })
    sendNotification({ title, body })
  } catch {
    // Notifications are optional and must never interfere with terminal cleanup.
  }
}
function visibleDialogueSession(
  payload: BootstrapPayload | null,
  workspacePath: string,
  session: SessionSummary,
): boolean {
  return Boolean(
    payload?.workspaces.some(
      (item) => item.key === session.projectKey && item.path === workspacePath,
    ) &&
    payload.sessions.some(
      (item) =>
        item.projectKey === session.projectKey &&
        item.filePath === session.filePath &&
        item.id === session.id &&
        item.cwd === session.cwd &&
        item.createdAt === session.createdAt,
    ),
  )
}

type DialogueSearchOrigin = {
  key: string
  path: string
  generation: number
  trigger: HTMLElement | null
}

type DialogueSearchRoute = { token: symbol; origin: DialogueSearchOrigin } & (
  | { kind: "search"; snapshot?: ProjectDialogueSearchSnapshot }
  | { kind: "reader"; snapshot: ProjectDialogueSearchSnapshot; lineage: symbol }
)

type TerminalCloseReason = "ordinary" | "acknowledged-delete"

type SessionDeletionPrompt = {
  id: number
  sessionId: string
  details: SessionDeletionDetails
  language: Lang
  warning: string
  reclaim: boolean
}

type DeletionReturnFocus = {
  element: HTMLElement | null
  workspaceRequest: number
  selectionRequest: number
}

function App() {
  const [payload, setPayload] = useState<BootstrapPayload | null>(null)
  // An automatic discovery refresh overlays just one live row onto the real
  // catalog. Keep a negative catalog result for that row, not for the PTY.
  const rejectedTitleRow = useRef<SavedSessionIdentity | undefined>(undefined)
  const titlePayloadRef = useRef(payload)
  titlePayloadRef.current = payload
  const mountedRef = useRef(false)
  const payloadRevisionRef = useRef(0)
  const refreshRequestRef = useRef(0)
  const activeRefreshesRef = useRef(new Map<number, Promise<void>>())
  useEffect(() => {
    ++refreshRequestRef.current
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  const runtimePlatformRef = useRef(payload?.runtime.platform ?? "")
  runtimePlatformRef.current = payload?.runtime.platform ?? ""
  const proxyProvidersRef = useRef<readonly string[]>([])
  proxyProvidersRef.current = payload?.settings.proxyProviders ?? []
  const [appVersion, setAppVersion] = useState(packageMetadata.version)
  const [instructionsTarget, setInstructionsTarget] = useState<{
    key: string
    path: string
  } | null>(null)
  const [dialogueSearchRoute, setDialogueSearchRouteState] = useState<DialogueSearchRoute | null>(
    null,
  )
  const dialogueSearchRouteRef = useRef<DialogueSearchRoute | null>(null)
  const dialogueSearchReturnFocus = useRef<DialogueSearchOrigin | null>(null)
  const dialogueReaderCloseFocus = useRef<{ lineage: symbol; origin: DialogueSearchOrigin } | null>(
    null,
  )
  const setDialogueSearchRoute = useCallback((next: DialogueSearchRoute | null) => {
    dialogueSearchRouteRef.current = next
    setDialogueSearchRouteState(next)
  }, [])
  const [selectedWorkspaceKey, setSelectedWorkspaceKey] = useState<string | null>(null)
  const [projectSwitcherOpen, setProjectSwitcherOpen] = useState(false)
  const projectSwitcherTabIntent = useRef<{ identity: string } | null>(null)
  const selectedWorkspace = useMemo(() => {
    if (!payload || !selectedWorkspaceKey) return null
    return (
      payload.workspaces.find(
        (workspace) => workspace.key === selectedWorkspaceKey && !workspace.favoriteUnavailable,
      ) ?? null
    )
  }, [payload, selectedWorkspaceKey])
  const showInstructions = Boolean(
    instructionsTarget &&
    selectedWorkspace?.pinned &&
    selectedWorkspace.key === instructionsTarget.key &&
    selectedWorkspace.path === instructionsTarget.path,
  )
  useEffect(() => {
    if (instructionsTarget && !showInstructions) setInstructionsTarget(null)
  }, [instructionsTarget, showInstructions])

  const selectedWorkspacePath = payload ? (selectedWorkspace?.path ?? null) : undefined
  const currentWorkspacePathRef = useRef(selectedWorkspacePath)
  currentWorkspacePathRef.current = selectedWorkspacePath
  const workspaceSelectionRequestRef = useRef(0)
  const reconnectWorkspaceInFlightRef = useRef(false)
  const projectDropRequestRef = useRef(0)
  const projectDropSelectionRef = useRef<{ request: number; workspace: number } | null>(null)
  const workspaceSaveQueueRef = useRef<Promise<void> | null>(null)
  const workspaceSaveRequestRef = useRef(0)
  const [workspaceSaveRetry, setWorkspaceSaveRetry] = useState(0)
  const [workspaceSaveFailure, setWorkspaceSaveFailure] = useState<{
    path: string | null
    message: string
  } | null>(null)
  const [workspaceSaveBusy, setWorkspaceSaveBusy] = useState(false)
  const workspaceSaveRetryPendingRef = useRef(false)
  const [selectedSessionPath, setSelectedSessionPath] = useState<string | null>(null)
  const sessionSelectionRequestRef = useRef(0)
  const pendingLaunchDiscoveriesRef = useRef(new Map<symbol, PendingLaunchDiscovery>())
  const [search, setSearch] = useState("")
  const [tabs, setTabs] = useState<TerminalTab[]>([])
  const [recentlyClosedTabs, setRecentlyClosedTabs] = useState<RecentlyClosedTab[]>([])
  const [recentlyClosedOpen, setRecentlyClosedOpen] = useState(false)
  const closedSavedTabSequenceRef = useRef(0)
  const latestCloseAttempt = useRef(new Map<string, number>())
  const [savedCloseCount, setSavedCloseCount] = useState(0)
  // A saved close can receive pty-exit before the native close acknowledgement.
  // Keep the first exit for replay only if the tab has to stay open.
  const closingSavedTerminalIds = useRef(new Map<string, (() => void) | null>())
  const reopeningClosedTabRef = useRef(false)
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  const runtimeModelsRef = useRef(
    new Map<
      string,
      Pick<TerminalTab, "currentModel" | "currentModelRole" | "firstVerifiedSwitch">
    >(),
  )
  const unpublishedTerminalIdsRef = useRef(new Set<string>())
  const explicitResumeSelectorsRef = useRef(new Map<string, ExplicitResumeSelectorState>())
  useLayoutEffect(() => {
    const unpublished = unpublishedTerminalIdsRef.current
    // A command response may race tab closure; keep only owned live identities.
    for (const terminalId of runtimeModelsRef.current.keys()) {
      if (!tabs.some((tab) => tab.id === terminalId) && !unpublished.has(terminalId))
        runtimeModelsRef.current.delete(terminalId)
    }
    for (const [terminalId, state] of explicitResumeSelectorsRef.current) {
      if (tabs.some((tab) => tab.id === terminalId)) state.prepared = undefined
      else if (!unpublished.has(terminalId)) explicitResumeSelectorsRef.current.delete(terminalId)
    }
    if (unpublished.size === 0) return
    // A spawned process remains guarded until its tab reaches the committed tree.
    for (const tab of tabs) unpublished.delete(tab.id)
    for (const [key, pending] of pendingLaunchDiscoveriesRef.current) {
      if (pending.terminalId && tabs.some((tab) => tab.id === pending.terminalId))
        pendingLaunchDiscoveriesRef.current.delete(key)
    }
  }, [tabs])
  const [runtimeIncidentState, setRuntimeIncidentState] = useState(() =>
    createRuntimeIncidentState(Date.now()),
  )
  const [incidentCenterOpen, setIncidentCenterOpen] = useState(false)
  const incidentCenterTriggerRef = useRef<HTMLButtonElement>(null)
  const endedRuntimeTerminalIdsRef = useRef<string[]>([])
  const pendingProxyErrorsRef = useRef(new Set<string>())
  const discoveredSessionsRef = useRef(
    new Map<
      string,
      SessionSummary & {
        titleIdentity?: SavedSessionIdentity
        titleUnavailable?: boolean
        runtimeSnapshotEnd?: number
        selectorScope?: number
        selectorBinding?: PtySessionEvent["selectorBinding"]
        selectorThrough?: number
        selectorGeneration?: number
        changing?: boolean
      }
    >(),
  )
  const earlyRuntimeRef = useRef(
    new Map<
      string,
      PendingRuntimeTab & { startupPresetAttested?: boolean; startupPresetAutoSeen?: boolean }
    >(),
  )
  const earlyApprovalRef = useRef(new Map<string, PendingRuntimeTab>())
  // For a pending fresh snapshot only, remember whether all later accepted
  // selector receipts were effort-only. This is display provenance, not a
  // source of current model/effort values or a retained event log.
  const earlySelectionRef = useRef(
    new Map<string, PtySelectionEvent & { effortOnlyThrough?: number | null }>(),
  )
  const completionNotifiedRef = useRef(new Set<string>())
  const settingsWarningShownRef = useRef<string | null>(null)
  const pendingInitialInputRef = useRef(new Map<string, string>())
  const readyTerminalIdsRef = useRef(new Set<string>())
  const restartingTerminalIdsRef = useRef(new Set<string>())
  const restartExitEventsRef = useRef(new Map<string, PtyExitEvent>())
  const [{ activeTabId, unreadAnswerPaths }, setTabAttention] = useState<{
    activeTabId: string | null
    unreadAnswerPaths: ReadonlyMap<string, string>
  }>(() => ({ activeTabId: null, unreadAnswerPaths: new Map() }))
  // Answer receipt and selection share one state queue so IPC batching cannot
  // reclassify an answer after a later tab switch.
  const setActiveTabId = useCallback((action: SetStateAction<string | null>) => {
    setTabAttention((current) => {
      const active = typeof action === "function" ? action(current.activeTabId) : action
      if (!active || !current.unreadAnswerPaths.has(active)) {
        return active === current.activeTabId ? current : { ...current, activeTabId: active }
      }
      const paths = new Map(current.unreadAnswerPaths)
      paths.delete(active)
      return { activeTabId: active, unreadAnswerPaths: paths }
    })
  }, [])
  const keepAnswerPaths = useCallback((keep: (terminalId: string, path: string) => boolean) => {
    setTabAttention((current) => {
      const paths = new Map([...current.unreadAnswerPaths].filter(([id, path]) => keep(id, path)))
      return paths.size === current.unreadAnswerPaths.size
        ? current
        : { ...current, unreadAnswerPaths: paths }
    })
  }, [])
  useEffect(() => {
    const ids = new Set([...tabs.map((tab) => tab.id), ...unpublishedTerminalIdsRef.current])
    keepAnswerPaths((id) => ids.has(id))
  }, [keepAnswerPaths, tabs])
  const tabSelectionRequestRef = useRef(0)
  const activeTabIdRef = useRef(activeTabId)
  activeTabIdRef.current = activeTabId
  const [terminalFocusRequest, setTerminalFocusRequest] = useState<{
    terminalId: string
    sequence: number
  } | null>(null)
  const [refreshing, setRefreshing] = useState(true)
  const [recheckingRuntime, setRecheckingRuntime] = useState(false)
  const runtimeRecheckInFlight = useRef(false)
  const acceptedRuntimeRecheckRef = useRef<BootstrapPayload["runtime"] | null>(null)
  const [toastState, setToastState] = useState(createToastState)
  const [launching, setLaunching] = useState<string | null>(null)
  const launchingRef = useRef(false)
  const [navigationOpen, setNavigationOpen] = useState(false)
  const navigationSearchOrigin = useRef<DialogueSearchOrigin | null>(null)
  const [navigationTabPickerOpen, setNavigationTabPickerOpen] = useState(false)
  const [navigationFocusWorkspace, setNavigationFocusWorkspace] = useState<{
    path: string
    workspace: number
    session: number
    tab: number
  } | null>(null)
  const [settingsOpenedAt, setSettingsOpenedAt] = useState<number | null>(null)
  const settingsOpen = settingsOpenedAt !== null
  const settingsSaveGenerationRef = useRef(0)
  const [startupError, setStartupError] = useState<string | null>(null)
  const [startupWorkspaceWarning, setStartupWorkspaceWarning] =
    useState<StartupWorkspaceWarning | null>(null)
  const startupWorkspaceWarningRef = useRef<StartupWorkspaceWarning | null>(null)
  const [startupWorkspaceBusy, setStartupWorkspaceBusy] = useState(false)
  const startupWorkspaceBusyRef = useRef(false)
  const [startupWorkspaceError, setStartupWorkspaceError] = useState<string | null>(null)
  const acceptStartupWorkspaceWarning = useCallback((warning: StartupWorkspaceWarning | null) => {
    startupWorkspaceWarningRef.current = warning
    setStartupWorkspaceWarning(warning)
  }, [])

  const [settingsRecovery, setSettingsRecovery] = useState<SettingsUnavailableDetails | null>(null)
  const settingsRecoveryRef = useRef<SettingsUnavailableDetails | null>(null)
  const [settingsRecoveryBusy, setSettingsRecoveryBusy] = useState(false)
  const [settingsRecoveryActionError, setSettingsRecoveryActionError] = useState<string | null>(
    null,
  )
  const [settingsRecoveryRefreshError, setSettingsRecoveryRefreshError] = useState<string | null>(
    null,
  )
  const settingsRecoveryActionRef = useRef<{
    request: number
    active: number | null
  }>({ request: 0, active: null })
  // Imported session IDs can repeat across projects; a rename belongs to one file.
  const [renamingSessionPath, setRenamingSessionPath] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState("")
  const sessionRenameRequestRef = useRef(0)
  const sessionRenamePendingRef = useRef<number | null>(null)
  const [renamingWorkspaceKey, setRenamingWorkspaceKey] = useState<string | null>(null)
  const [workspaceNameValue, setWorkspaceNameValue] = useState("")
  const workspaceRenameRequestRef = useRef(0)
  const workspaceRenamePendingRef = useRef<number | null>(null)
  const [workspaceBusyKey, setWorkspaceBusyKey] = useState<string | null>(null)
  const favoriteRequestRef = useRef<string | null>(null)
  const [favoriteBusyKey, setFavoriteBusyKey] = useState<string | null>(null)
  const [deletingSessionId, setDeletingSessionId] = useState<string | null>(null)
  const [deletionPrompt, setDeletionPrompt] = useState<SessionDeletionPrompt | null>(null)
  const deletionTransaction = useRef<symbol | null>(null)
  const deletionPromptSequence = useRef(0)
  const pendingDeletionPrompt = useRef<{
    prompt: SessionDeletionPrompt
    resolve: (accepted: boolean) => void
    focus: DeletionReturnFocus
  } | null>(null)
  const deletionReturnFocus = useRef<DeletionReturnFocus | null>(null)
  useEffect(
    () => () => {
      const pending = pendingDeletionPrompt.current
      pendingDeletionPrompt.current = null
      deletionTransaction.current = null
      deletionReturnFocus.current = null
      pending?.resolve(false)
    },
    [],
  )
  const [updateInfo, setUpdateInfo] = useState<OmpUpdateInfo | null>(null)
  const [updateSourceTerminalId, setUpdateSourceTerminalId] = useState<string | null>(null)
  const pendingUpdateRestartRef = useRef<PendingUpdateRestart | null>(null)
  const [checkingUpdate, setCheckingUpdate] = useState(false)
  const updateCheckRequestRef = useRef(0)
  const updateRuntimeKeyRef = useRef<string | null>(null)
  const [updateNoticeVisible, setUpdateNoticeVisible] = useState(false)
  const updateInfoRef = useRef(updateInfo)
  updateInfoRef.current = updateInfo
  const updateSourceTerminalIdRef = useRef(updateSourceTerminalId)
  const changeUpdateSource = useCallback((next: SetStateAction<string | null>) => {
    const value = typeof next === "function" ? next(updateSourceTerminalIdRef.current) : next
    if (value !== updateSourceTerminalIdRef.current) {
      ++updateCheckRequestRef.current
      setCheckingUpdate(false)
    }
    updateSourceTerminalIdRef.current = value
    setUpdateSourceTerminalId(value)
  }, [])
  const ignoredUpdateReminderKeysRef = useRef(new Set<string>())
  const updateReminderSnoozedUntilRef = useRef(readUpdateReminderSnoozedUntil())
  const updateReminderTimerRef = useRef<number | null>(null)
  const [codexOpen, setCodexOpen] = useState(false)
  const [codexSessions, setCodexSessions] = useState<CodexSessionSummary[]>([])
  const [codexSelected, setCodexSelected] = useState<Record<string, boolean>>({})
  const [codexFailures, setCodexFailures] = useState<Record<string, string>>({})
  const codexViewRef = useRef(0)
  const codexContextRef = useRef<{ open: boolean; path: string | null | undefined }>({
    open: false,
    path: undefined,
  })
  const [codexLoading, setCodexLoading] = useState(false)
  const [importing, setImporting] = useState(false)
  const [importTargetPath, setImportTargetPath] = useState<string | null>(null)
  const [importMode, setImportMode] = useState<ImportMode>("skip")
  const [ompFilePickerOpen, setOmpFilePickerOpen] = useState(false)
  const [projectPromptDraft, setProjectPromptDraft] = useState<ProjectPromptDraftTarget | null>(
    null,
  )
  const [pinWorkspace, setPinWorkspace] = useState<string | null>(null)
  const [nativePinLocate, setNativePinLocate] = useState<NativePinLocateRequest | null>(null)
  const pinModalOpen = pinWorkspace !== null && pinWorkspace === selectedWorkspace?.path
  const validatedNativePinLocate = (() => {
    const pending = nativePinLocate
    if (
      !pending ||
      !payload ||
      pending.cwd !== selectedWorkspace?.path ||
      pending.workspaceRequest !== workspaceSelectionRequestRef.current ||
      pending.selectionRequest !== sessionSelectionRequestRef.current
    ) {
      return null
    }
    const matches = payload.sessions.filter((session) => session.id === pending.id)
    const match = matches[0]
    return matches.length === 1 &&
      match.source === "omp" &&
      match.projectKey === selectedWorkspace?.key &&
      match.filePath === pending.filePath &&
      match.cwd === pending.cwd &&
      match.createdAt === pending.createdAt
      ? pending
      : null
  })()
  useLayoutEffect(() => {
    if (nativePinLocate && !validatedNativePinLocate) setNativePinLocate(null)
  }, [nativePinLocate, validatedNativePinLocate])
  useLayoutEffect(() => {
    if (pinWorkspace !== null && pinWorkspace !== selectedWorkspace?.path) {
      setPinWorkspace(null)
    }
  }, [pinWorkspace, selectedWorkspace?.path])
  const copyCloseFocusRef = useRef<{ workspace: number; session: number } | null>(null)
  const [copySession, setCopySession] = useState<{
    session: SessionSummary
    selectionRequest: number
    sessionRequest: number
    payloadRevision: number
  } | null>(null)
  useLayoutEffect(() => {
    const pending = copyCloseFocusRef.current
    if (copySession || !pending) return
    copyCloseFocusRef.current = null
    if (
      pending.workspace !== workspaceSelectionRequestRef.current ||
      pending.session !== sessionSelectionRequestRef.current ||
      document.activeElement !== document.body ||
      document.querySelector('[aria-modal="true"]')
    )
      return
    const targets = [
      document.querySelector<HTMLElement>(".session-item.is-selected .session-select"),
      document.querySelector<HTMLElement>(".project-item.is-active"),
      document.querySelector<HTMLElement>(".rail-open-folder"),
    ]
    for (const target of targets) {
      if (!target) continue
      if (target.matches(":disabled") || target.closest("[hidden], [inert]")) continue
      let visible = true
      for (let node: HTMLElement | null = target; node; node = node.parentElement) {
        const style = getComputedStyle(node)
        if (
          style.display === "none" ||
          style.visibility === "hidden" ||
          style.visibility === "collapse"
        )
          visible = false
      }
      if (!visible) continue
      target.focus({ preventScroll: false })
      if (document.activeElement === target) break
    }
  }, [copySession])
  const [pendingOmpImportPath, setPendingOmpImportPath] = useState<string | null>(null)
  const [resourceHealth, setResourceHealth] = useState<ResourceHealthSnapshot | null>(null)
  const [resourceHealthError, setResourceHealthError] = useState<string | null>(null)
  const [answerComparisonKey, setAnswerComparisonKey] = useState<string | null>(null)
  const [resourceHealthOpen, setResourceHealthOpen] = useState(false)
  const [fileReferencesPath, setFileReferencesPath] = useState<string | null>(null)
  const [resourceHealthRefresh, setResourceHealthRefresh] = useState(0)
  const resourceHealthTriggerRef = useRef<HTMLButtonElement>(null)
  const resourceHealthSamplingRef = useRef(false)
  const resourceHealthPendingRefreshRef = useRef<(() => void) | null>(null)
  const [railAutoOpen, setRailAutoOpen] = useState(false)
  const [railModeSaving, setRailModeSaving] = useState(false)
  const [railWidth, setRailWidth] = useState(() => readProjectRailSize("width"))

  const [oneTimeLaunch, setOneTimeLaunch] = useState<{
    workspace: Pick<WorkspaceSummary, "key" | "path" | "name">
    workspaceRequest: number
    payloadRevision: number
    catalogRequest: number
    snapshot: OmpConfigSnapshot
    runtimeKey: string | null
  } | null>(null)
  const [presetEditor, setPresetEditorWorkspace] = useState<WorkspaceSummary | null>(null)
  const presetEditorWorkspace =
    presetEditor &&
    selectedWorkspace?.key === presetEditor.key &&
    selectedWorkspace.path === presetEditor.path
      ? presetEditor
      : null
  useEffect(() => {
    if (presetEditor && !presetEditorWorkspace) setPresetEditorWorkspace(null)
  }, [presetEditor, presetEditorWorkspace])
  const [selectedPreset, setSelectedPreset] = useState<{
    workspaceKey: string
    preset: WorkspaceLaunchPreset
  } | null>(null)
  const [ompConfig, setOmpConfig] = useState<OmpConfigSnapshot | null>(null)
  const [ompConfigError, setOmpConfigError] = useState<string | null>(null)
  const [ompConfigLoading, setOmpConfigLoading] = useState(false)
  const [ompConfigAttempt, setOmpConfigAttempt] = useState(0)
  const ompConfigRequestRef = useRef(0)
  const ompConfigBaselineRef = useRef<{ runtime: OmpConfigRuntime; loadedAt: number } | null>(null)
  const acceptOmpConfig = useCallback((snapshot: OmpConfigSnapshot, runtime: OmpConfigRuntime) => {
    ++ompConfigRequestRef.current
    ompConfigBaselineRef.current = { runtime, loadedAt: Date.now() }
    setOmpConfig(snapshot)
    setOmpConfigError(null)
    setOmpConfigLoading(false)
  }, [])

  useDesktopTheme(payload?.settings.desktopTheme ?? "dark")

  const appFontSize = payload?.settings.appFontSize
  useEffect(() => {
    if (appFontSize === undefined) return
    const root = document.documentElement
    const previousFontSize = root.style.fontSize
    root.style.fontSize = `${appFontSize}px`
    return () => {
      root.style.fontSize = previousFontSize
    }
  }, [appFontSize])

  const lang: Lang = resolveLang(payload?.settings.language)
  useEffect(() => {
    const root = document.documentElement
    const previousLanguage = root.getAttribute("lang")
    root.lang = localeTag(lang)
    return () => {
      if (previousLanguage === null) root.removeAttribute("lang")
      else root.setAttribute("lang", previousLanguage)
    }
  }, [lang])

  const langRef = useRef(lang)
  langRef.current = lang
  const ompVersionRef = useRef(payload?.runtime.ompVersion ?? null)
  ompVersionRef.current = payload?.runtime.ompVersion ?? null

  const ompAvailable = payload?.runtime.ompAvailable
  const ompExecutable = payload?.runtime.ompExecutable
  const ompVersion = payload?.runtime.ompVersion

  useEffect(() => {
    const request = ++ompConfigRequestRef.current
    let disposed = false
    const current = () => !disposed && request === ompConfigRequestRef.current
    setOmpConfigError(null)
    setOmpConfig(null)
    ompConfigBaselineRef.current = null
    setOmpConfigLoading(Boolean(ompAvailable))
    if (!ompAvailable || ompExecutable === undefined) return
    const runtime = { ompAvailable, ompExecutable, ompVersion: ompVersion ?? null }
    void loadOmpConfig(runtime)
      .then((snapshot) => {
        if (current()) acceptOmpConfig(snapshot, runtime)
      })
      .catch((error) => {
        if (current()) setOmpConfigError(errorMessage(error, langRef.current))
      })
      .finally(() => {
        if (current()) setOmpConfigLoading(false)
      })
    return () => {
      disposed = true
    }
  }, [acceptOmpConfig, ompConfigAttempt, ompAvailable, ompExecutable, ompVersion])
  const railMode = payload?.settings.railMode ?? "expanded"
  const {
    transcriptSession,
    otherProjectRead,
    transcript,
    transcriptRequestedPath,
    transcriptLoading,
    transcriptError,
    transcriptMatchMissing,
    transcriptSearch,
    transcriptMode,
    transcriptSavedBranchAllowed,
    transcriptInitialPosition,
    transcriptBookmarkReader,
    transcriptBookmarkEntryId,
    transcriptFromShortcut,
    transcriptFromReference,
    transcriptInitialSourceMode,
    transcriptSearchWorkspacePath,
    transcriptDialogueLineage,
    ownsDialogueLineage,
    transcriptDialogueTarget,
    visibleEntries: visibleTranscriptEntries,
    loadTranscript,
    loadDialogueMatch,
    refreshTranscript,
    loadTranscriptPath,
    loadTranscriptBookmark,
    loadProjectShortcut,
    closeTranscript,
    prepareCloseCurrentTranscript,
    setSearch: setTranscriptSearch,
    setMode: setTranscriptMode,
  } = useTranscript(lang)
  const nextStepCatalogue = payload?.sessions
  const allNextStepWorkspaces = payload?.workspaces
  const nextStepHiddenPaths = payload?.settings.hiddenWorkspaces
  const nextStepPlatform = payload?.runtime.platform
  const nextStepWorkspaces = useMemo(() => {
    if (!allNextStepWorkspaces || !nextStepHiddenPaths || !nextStepPlatform) return []
    const hidden = new Set(
      nextStepHiddenPaths.map((path) => normalizedPath(path, nextStepPlatform)),
    )
    return allNextStepWorkspaces.filter(
      (workspace) => !hidden.has(normalizedPath(workspace.path, nextStepPlatform)),
    )
  }, [allNextStepWorkspaces, nextStepHiddenPaths, nextStepPlatform])
  const nextStepTarget = useMemo(
    () =>
      !transcriptLoading &&
      !transcriptError &&
      nextStepCatalogue &&
      transcriptSession &&
      transcriptRequestedPath === transcriptSession.filePath &&
      transcriptMode !== "savedBranch"
        ? verifiedNextStepTarget(
            transcript,
            transcriptSession,
            nextStepCatalogue,
            nextStepWorkspaces,
          )
        : null,
    [
      transcriptLoading,
      transcriptError,
      nextStepCatalogue,
      nextStepWorkspaces,
      transcriptSession,
      transcriptRequestedPath,
      transcriptMode,
      transcript,
    ],
  )
  // Keep the memory-only draft bound to the active reader, independently of
  // the temporarily unavailable verified target (refresh, branch, hidden project).
  const nextStepScope =
    transcriptSession && transcriptRequestedPath === transcriptSession.filePath
      ? nextStepIdentityKey(transcriptSession)
      : null
  const nextSteps = useSessionNextSteps(
    nextStepScope,
    nextStepTarget && !projectPromptDraft ? nextStepIdentityKey(nextStepTarget) : null,
  )
  const [projectBookmarkScope, setProjectBookmarkScope] = useState<{
    workspacePath: string
    bookmark: TranscriptBookmark
  } | null>(null)
  const otherProjectReadHidden = useMemo(
    () =>
      otherProjectRead &&
      transcriptSession !== null &&
      (!allNextStepWorkspaces?.some(
        (workspace) => workspace.key === transcriptSession.projectKey,
      ) ||
        (transcriptFromShortcut &&
          !resolveNextStep(transcriptSession, nextStepCatalogue ?? [], nextStepWorkspaces)) ||
        (transcriptFromReference &&
          nextStepWorkspaces.filter((workspace) => workspace.path === transcriptSession.cwd)
            .length !== 1)),
    [
      otherProjectRead,
      transcriptSession,
      allNextStepWorkspaces,
      transcriptFromShortcut,
      transcriptFromReference,
      nextStepCatalogue,
      nextStepWorkspaces,
    ],
  )
  useEffect(() => {
    if (otherProjectReadHidden) closeTranscript()
  }, [otherProjectReadHidden, closeTranscript])
  const dialogueOriginCurrent = (origin: DialogueSearchOrigin) =>
    origin.generation === workspaceSelectionRequestRef.current &&
    origin.key === selectedWorkspace?.key &&
    origin.path === selectedWorkspace.path &&
    origin.path === currentWorkspacePathRef.current
  const dialogueOriginValid =
    dialogueSearchRoute !== null && dialogueOriginCurrent(dialogueSearchRoute.origin)
  const dialogueSnapshot = dialogueSearchRoute?.snapshot
  const dialogueSnapshotValid = useMemo(
    () =>
      !dialogueSnapshot ||
      Boolean(
        payload &&
        selectedWorkspace &&
        canRestoreProjectDialogueSearch(
          dialogueSnapshot,
          selectedWorkspace,
          payload.workspaces,
          payload.sessions,
        ),
      ),
    [dialogueSnapshot, payload, selectedWorkspace],
  )
  const dialogueOtherModal = Boolean(
    settingsOpen ||
    settingsRecovery ||
    startupWorkspaceWarning ||
    incidentCenterOpen ||
    resourceHealthOpen ||
    codexOpen ||
    ompFilePickerOpen ||
    copySession ||
    deletionPrompt ||
    pendingOmpImportPath ||
    projectPromptDraft ||
    projectSwitcherOpen ||
    recentlyClosedOpen ||
    fileReferencesPath ||
    pinModalOpen ||
    navigationOpen ||
    navigationTabPickerOpen ||
    oneTimeLaunch ||
    presetEditorWorkspace ||
    answerComparisonKey ||
    showInstructions,
  )
  const dialogueSearchOpen =
    dialogueSearchRoute?.kind === "search" &&
    dialogueOriginValid &&
    dialogueSnapshotValid &&
    !dialogueOtherModal &&
    !transcriptSession
  const dialogueReaderReady =
    dialogueSearchRoute?.kind === "reader" &&
    dialogueOriginValid &&
    dialogueSnapshotValid &&
    !dialogueOtherModal &&
    transcriptDialogueLineage === dialogueSearchRoute.lineage &&
    transcriptSearchWorkspacePath === dialogueSearchRoute.snapshot.hit.workspace.path &&
    transcriptRequestedPath === dialogueSearchRoute.snapshot.hit.session.filePath &&
    transcriptSession !== null &&
    transcriptSession.projectKey === dialogueSearchRoute.snapshot.hit.session.projectKey &&
    sameProjectSessionIdentity(transcriptSession, dialogueSearchRoute.snapshot.hit.session) &&
    visibleDialogueSession(
      payload,
      dialogueSearchRoute.snapshot.hit.workspace.path,
      dialogueSearchRoute.snapshot.hit.session,
    )
  useLayoutEffect(() => {
    if (dialogueSearchRoute && !dialogueSearchOpen && !dialogueReaderReady)
      setDialogueSearchRoute(null)
  }, [dialogueSearchRoute, dialogueSearchOpen, dialogueReaderReady, setDialogueSearchRoute])
  useLayoutEffect(() => {
    // Drop the snapshot independently of the still-owned reader's eventual explicit Close.
    const focus = dialogueReaderCloseFocus.current
    if (
      focus &&
      (focus.lineage !== transcriptDialogueLineage ||
        dialogueOtherModal ||
        focus.origin.generation !== workspaceSelectionRequestRef.current ||
        focus.origin.key !== selectedWorkspace?.key ||
        focus.origin.path !== selectedWorkspace.path)
    ) {
      dialogueReaderCloseFocus.current = null
    }
  }, [dialogueSearchRoute, dialogueOtherModal, transcriptDialogueLineage, selectedWorkspace])
  useLayoutEffect(() => {
    const origin = dialogueSearchReturnFocus.current
    if (!origin || dialogueSearchRoute || transcriptSession) return
    dialogueSearchReturnFocus.current = null
    if (
      origin.generation !== workspaceSelectionRequestRef.current ||
      origin.key !== selectedWorkspace?.key ||
      origin.path !== selectedWorkspace.path ||
      document.activeElement !== document.body ||
      document.querySelector('[aria-modal="true"]')
    )
      return
    const target = origin.trigger
    if (
      target?.isConnected &&
      !target.matches(":disabled") &&
      !target.closest("[hidden], [inert]")
    ) {
      let visible = true
      for (let node: HTMLElement | null = target; node; node = node.parentElement) {
        const style = getComputedStyle(node)
        if (
          style.display === "none" ||
          style.visibility === "hidden" ||
          style.visibility === "collapse"
        )
          visible = false
      }
      if (visible) {
        target.focus({ preventScroll: true })
        if (document.activeElement === target) return
      }
    }
    document.getElementById("workspace-main")?.focus({ preventScroll: true })
  }, [dialogueSearchRoute, transcriptSession, selectedWorkspace])
  const openDialogueSearch = (trigger?: HTMLElement | null) => {
    if (!selectedWorkspace || dialogueSearchRouteRef.current) return
    const active = document.activeElement
    dialogueSearchReturnFocus.current = null
    dialogueReaderCloseFocus.current = null
    setDialogueSearchRoute({
      token: Symbol(),
      kind: "search",
      origin: {
        key: selectedWorkspace.key,
        path: selectedWorkspace.path,
        generation: workspaceSelectionRequestRef.current,
        trigger:
          trigger !== undefined
            ? trigger
            : active instanceof HTMLElement && active !== document.body
              ? active
              : null,
      },
    })
  }
  const closeDialogueSearch = (token: symbol) => {
    const route = dialogueSearchRouteRef.current
    if (!route || route.token !== token || route.kind !== "search") return
    if (dialogueOriginCurrent(route.origin)) dialogueSearchReturnFocus.current = route.origin
    setDialogueSearchRoute(null)
  }
  const backToDialogueSearch = () => {
    const route = dialogueSearchRouteRef.current
    if (route?.kind !== "reader" || !ownsDialogueLineage(route.lineage)) return
    if (
      !dialogueReaderReady ||
      !dialogueOriginCurrent(route.origin) ||
      !payload ||
      !selectedWorkspace ||
      !canRestoreProjectDialogueSearch(
        route.snapshot,
        selectedWorkspace,
        payload.workspaces,
        payload.sessions,
      )
    ) {
      setDialogueSearchRoute(null)
      return
    }
    dialogueReaderCloseFocus.current = null
    closeTranscript()
    setDialogueSearchRoute({
      token: route.token,
      origin: route.origin,
      kind: "search",
      snapshot: route.snapshot,
    })
  }
  const closeDialogueReader = () => {
    const focus = dialogueReaderCloseFocus.current
    dialogueReaderCloseFocus.current = null
    if (focus && ownsDialogueLineage(focus.lineage) && dialogueOriginCurrent(focus.origin)) {
      dialogueSearchReturnFocus.current = focus.origin
    }
    const route = dialogueSearchRouteRef.current
    if (route?.kind === "reader" && ownsDialogueLineage(route.lineage)) setDialogueSearchRoute(null)
    closeTranscript()
  }
  const scopedTranscriptVisible =
    transcriptSearchWorkspacePath === null ||
    (transcriptSession !== null &&
      visibleDialogueSession(payload, transcriptSearchWorkspacePath, transcriptSession))
  useLayoutEffect(() => {
    if (!scopedTranscriptVisible) closeTranscript()
  }, [closeTranscript, scopedTranscriptVisible])
  const transcriptReadOnly =
    transcriptBookmarkReader ||
    transcriptFromShortcut ||
    otherProjectRead ||
    transcriptSearchWorkspacePath !== null
  const knownSessionPathsRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    if (!payload) return
    const nextPaths = new Set(payload.sessions.map((session) => session.filePath))
    if (
      transcriptSession &&
      knownSessionPathsRef.current.has(transcriptSession.filePath) &&
      !nextPaths.has(transcriptSession.filePath)
    ) {
      // A partial scan cannot establish that the loaded history was removed.
      // Keep its known identity until a later warning-free snapshot can reconcile it.
      if (payload.sessionWarnings.length > 0) nextPaths.add(transcriptSession.filePath)
      else closeTranscript()
    }
    knownSessionPathsRef.current = nextPaths
  }, [payload, transcriptSession, closeTranscript])

  useEffect(() => {
    void getVersion()
      .then(setAppVersion)
      .catch(() => undefined)
  }, [])

  useWindowActivity(tabs, activeTabId)
  const pushToast = useCallback((request: ToastRequest) => {
    setToastState((current) => enqueueToast(current, request, Date.now()))
  }, [])

  const showError = useCallback(
    (message: string) => pushToast({ kind: "error", message }),
    [pushToast],
  )

  const readTerminalTranscript = useCallback(
    (path: string) => {
      void loadTranscriptPath(path).catch((error) => showError(errorMessage(error, lang)))
    },
    [lang, loadTranscriptPath, showError],
  )

  const openReleaseNotes = useCallback(
    (baseUrl: string, version: string) => {
      const normalizedVersion = version.trim()
      if (!normalizedVersion) return
      const tag = normalizedVersion.startsWith("v") ? normalizedVersion : `v${normalizedVersion}`
      void openUrl(`${baseUrl}${encodeURIComponent(tag)}`).catch((error) =>
        showError(errorMessage(error, lang)),
      )
    },
    [lang, showError],
  )

  const showNotice = useCallback(
    (message: string) => pushToast({ kind: "notice", message }),
    [pushToast],
  )
  const extensionProject =
    selectedWorkspace?.pinned && !selectedWorkspace.directoryMissing ? selectedWorkspace.path : null
  useExtensionUpdates(
    Boolean(payload?.runtime.ompAvailable) && !settingsOpen,
    extensionProject,
    lang,
    showNotice,
  )

  useEffect(
    () =>
      subscribeSettingsUnavailable((recovery) => {
        ++settingsRecoveryActionRef.current.request
        setSettingsRecoveryActionError(null)
        setSettingsRecoveryRefreshError(null)
        settingsRecoveryRef.current = recovery
        setSettingsRecovery(recovery)
        setStartupError(recovery.message)
        setRefreshing(false)
        setSettingsRecoveryBusy(settingsRecoveryActionRef.current.active !== null)
      }),
    [],
  )

  const dismissToast = useCallback((id: string) => {
    setToastState((current) => dismissToastFromState(current, id, Date.now()))
  }, [])
  const updateReminderKey = useCallback((terminalId: string) => {
    const tab = tabsRef.current.find((candidate) => candidate.id === terminalId)
    return tab?.sessionPath ?? tab?.sessionId ?? `terminal:${terminalId}`
  }, [])
  const updateReminderAllowed = useCallback(
    (terminalId: string | null) =>
      Date.now() >= updateReminderSnoozedUntilRef.current &&
      (!terminalId || !ignoredUpdateReminderKeysRef.current.has(updateReminderKey(terminalId))),
    [updateReminderKey],
  )
  const clearUpdateReminderTimer = useCallback(() => {
    if (updateReminderTimerRef.current === null) return
    window.clearTimeout(updateReminderTimerRef.current)
    updateReminderTimerRef.current = null
  }, [])
  const releaseUpdateReminderSnooze = useCallback(() => {
    updateReminderTimerRef.current = null
    updateReminderSnoozedUntilRef.current = 0
    persistUpdateReminderSnooze(0)
    const terminalId = updateSourceTerminalIdRef.current
    if (updateInfoRef.current?.hasUpdate && updateReminderAllowed(terminalId)) {
      setUpdateNoticeVisible(true)
    }
  }, [updateReminderAllowed])
  const scheduleUpdateReminderTimer = useCallback(
    (until: number) => {
      clearUpdateReminderTimer()
      const delay = Math.max(0, until - Date.now())
      if (delay === 0) {
        releaseUpdateReminderSnooze()
        return
      }
      updateReminderTimerRef.current = window.setTimeout(releaseUpdateReminderSnooze, delay)
    },
    [clearUpdateReminderTimer, releaseUpdateReminderSnooze],
  )
  const remindUpdateLater = useCallback(() => {
    const until = Date.now() + UPDATE_REMINDER_SNOOZE_MS
    updateReminderSnoozedUntilRef.current = until
    persistUpdateReminderSnooze(until)
    setUpdateNoticeVisible(false)
    scheduleUpdateReminderTimer(until)
  }, [scheduleUpdateReminderTimer])
  const dismissUpdateForSession = useCallback(() => {
    const terminalId = updateSourceTerminalIdRef.current
    if (terminalId) {
      ignoredUpdateReminderKeysRef.current.add(updateReminderKey(terminalId))
    }
    clearUpdateReminderTimer()
    updateReminderSnoozedUntilRef.current = 0
    persistUpdateReminderSnooze(0)
    setUpdateNoticeVisible(false)
  }, [clearUpdateReminderTimer, updateReminderKey])
  useEffect(() => {
    const until = updateReminderSnoozedUntilRef.current
    if (until > Date.now()) scheduleUpdateReminderTimer(until)
    else persistUpdateReminderSnooze(0)
    return clearUpdateReminderTimer
  }, [clearUpdateReminderTimer, scheduleUpdateReminderTimer])
  const {
    update: clientUpdate,
    installing: installingClientUpdate,
    installed: clientUpdateInstalled,
    isInstalling: isInstallingClientUpdate,
    checking: checkingClientUpdate,
    checkNow: checkClientUpdateNow,
    remindLater: remindClientUpdateLater,
    install: installAvailableClientUpdate,
  } = useClientUpdater(lang, showError, showNotice, () => ({
    runningTerminalCount: tabsRef.current.reduce(
      (count, tab) => count + Number(tab.status === "running"),
      0,
    ),
    launching:
      launchingRef.current ||
      unpublishedTerminalIdsRef.current.size > 0 ||
      restartingTerminalIdsRef.current.size > 0 ||
      tabsRef.current.some((tab) => tab.primaryProviderPinPending),
  }))
  const sendPendingInitialInput = useCallback(
    async (terminalId: string) => {
      const initialInput = pendingInitialInputRef.current.get(terminalId)
      if (initialInput === undefined) return
      pendingInitialInputRef.current.delete(terminalId)
      try {
        await writeTerminal(terminalId, initialInput)
      } catch (error) {
        showError(errorMessage(error, lang))
      }
    },
    [lang, showError],
  )

  const queueInitialInput = useCallback(
    async (terminalId: string, initialInput: string) => {
      if (!initialInput) return
      pendingInitialInputRef.current.set(terminalId, initialInput)
      if (readyTerminalIdsRef.current.has(terminalId)) {
        await sendPendingInitialInput(terminalId)
      }
    },
    [sendPendingInitialInput],
  )

  const handleTerminalReady = useCallback(
    (terminalId: string) => {
      readyTerminalIdsRef.current.add(terminalId)
      void sendPendingInitialInput(terminalId)
    },
    [sendPendingInitialInput],
  )

  const acceptRuntimeIdentity = useCallback((runtime: BootstrapPayload["runtime"]) => {
    const runtimeKey = JSON.stringify([
      runtime.ompAvailable,
      runtime.ompExecutable,
      runtime.ompVersion,
    ])
    if (runtimeKey !== updateRuntimeKeyRef.current) {
      // Invalidate before React commits this payload, including batched IPC replies.
      ++updateCheckRequestRef.current
      updateRuntimeKeyRef.current = runtimeKey
      setCheckingUpdate(false)
    }
  }, [])

  const applyPayload = useCallback(
    (next: BootstrapPayload, preferredWorkspace?: string, rejected?: SavedSessionIdentity) => {
      ++payloadRevisionRef.current
      acceptRuntimeIdentity(next.runtime)
      rejectedTitleRow.current = rejected
      titlePayloadRef.current = next
      setPayload(next)
      // Ordinary mutations may omit this add-only field; they cannot dismiss the launch intent.
      if (next.startupWorkspaceWarning) acceptStartupWorkspaceWarning(next.startupWorkspaceWarning)
      settingsRecoveryRef.current = null
      setSettingsRecovery(null)
      ++settingsRecoveryActionRef.current.request
      setSettingsRecoveryBusy(settingsRecoveryActionRef.current.active !== null)
      setSettingsRecoveryActionError(null)
      setSettingsRecoveryRefreshError(null)
      setTabs((current) =>
        refreshTabLabels(current, next.sessions, next.runtime.platform, rejected),
      )
      setStartupError(null)
      const warning = next.settings.settingsWarning
      const warningKey = warning ? `${warning.code}:${warning.details ?? ""}` : null
      if (warning && settingsWarningShownRef.current !== warningKey) {
        settingsWarningShownRef.current = warningKey
        const warningLang: Lang = resolveLang(next.settings.language)
        showNotice(
          warning.code === "settings_recovered"
            ? t(warningLang, "settingsRecovered").replace(
                "{path}",
                () => warning.details ?? "settings.invalid.json",
              )
            : warning.message,
        )
      }
      setSelectedWorkspaceKey((current) => {
        const preferred = preferredWorkspace ?? current ?? next.settings.lastWorkspace
        if (preferred) {
          const preferredPathKey = normalizedPath(preferred, next.runtime.platform)
          const match = next.workspaces.find(
            (workspace) =>
              !workspace.favoriteUnavailable &&
              (workspace.key === preferred ||
                normalizedPath(workspace.path, next.runtime.platform) === preferredPathKey),
          )
          if (match) return match.key
        }
        return next.workspaces.find((workspace) => !workspace.favoriteUnavailable)?.key ?? null
      })
      setSelectedSessionPath((current) =>
        // Partial discovery cannot establish removal. Retain only the path intent;
        // selectedSession still resolves exclusively from the current workspace snapshot.
        current &&
        (next.sessions.some((session) => session.filePath === current) ||
          next.sessionWarnings.length > 0)
          ? current
          : null,
      )
    },
    [acceptRuntimeIdentity, acceptStartupWorkspaceWarning, showNotice],
  )

  const acceptCheckedRuntime = useCallback(
    (runtime: BootstrapPayload["runtime"]) => {
      acceptedRuntimeRecheckRef.current = runtime
      acceptRuntimeIdentity(runtime)
      setPayload((previous) => (previous ? { ...previous, runtime } : previous))
    },
    [acceptRuntimeIdentity],
  )

  const recheckRuntime = useCallback(
    async (beforePublish?: (next: BootstrapPayload["runtime"]) => void) => {
      if (refreshing || runtimeRecheckInFlight.current) return
      const revision = payloadRevisionRef.current
      const refreshRequest = refreshRequestRef.current
      const current = () =>
        mountedRef.current &&
        revision === payloadRevisionRef.current &&
        refreshRequest === refreshRequestRef.current
      runtimeRecheckInFlight.current = true
      setRecheckingRuntime(true)
      try {
        const runtime = await recheckOmpRuntime()
        if (!current()) return
        beforePublish?.(runtime)
        acceptCheckedRuntime(runtime)
      } catch (error) {
        if (current()) showError(errorMessage(error, langRef.current))
      } finally {
        runtimeRecheckInFlight.current = false
        if (mountedRef.current) setRecheckingRuntime(false)
      }
    },
    [acceptCheckedRuntime, refreshing, showError],
  )

  const acceptExtensionVersion = useCallback(
    (version: string) => {
      const runtime = payload?.runtime
      if (
        !runtime?.ompAvailable ||
        !version ||
        runtime.ompVersion === version ||
        runtimeRecheckInFlight.current ||
        refreshing
      )
        return
      // Extension requests can pin a bare command on a different PATH.
      // Only a fixed executable can share the extension's version directly.
      const absolute =
        runtime.platform === "windows"
          ? /^(?:[a-z]:[\\/]|[\\/]{2})/i.test(runtime.ompExecutable)
          : runtime.ompExecutable.startsWith("/")
      if (absolute) acceptCheckedRuntime({ ...runtime, ompVersion: version })
      else void recheckRuntime()
    },
    [acceptCheckedRuntime, payload?.runtime, recheckRuntime, refreshing],
  )

  const handleSettingsSaved = useCallback(
    (result: SettingsSavePayload, generation?: number) => {
      if (generation !== undefined && generation !== settingsSaveGenerationRef.current) return
      if (result.ompConfig) {
        acceptOmpConfig(result.ompConfig, result.bootstrap.runtime)
      } else if (
        ompAvailable !== result.bootstrap.runtime.ompAvailable ||
        ompExecutable !== result.bootstrap.runtime.ompExecutable ||
        ompVersion !== result.bootstrap.runtime.ompVersion
      ) {
        ++ompConfigRequestRef.current
        setOmpConfig(null)
        ompConfigBaselineRef.current = null
        setOmpConfigError(null)
        setOmpConfigLoading(result.bootstrap.runtime.ompAvailable)
        setOmpConfigAttempt((attempt) => attempt + 1)
      }
      applyPayload(result.bootstrap)
    },
    [acceptOmpConfig, applyPayload, ompAvailable, ompExecutable, ompVersion],
  )

  const changeRailMode = useCallback(
    async (mode: RailMode) => {
      if (!payload || railModeSaving || mode === payload.settings.railMode) return
      setRailModeSaving(true)
      try {
        const result = await saveSettingsBundle({ update: { railMode: mode }, ompConfig: null })
        applyPayload(result.bootstrap)
        setRailAutoOpen(mode === "autoHide")
      } catch (error) {
        showError(errorMessage(error, lang))
      } finally {
        setRailModeSaving(false)
      }
    },
    [applyPayload, lang, payload, railModeSaving, showError],
  )

  const startWorkspaceRename = useCallback((workspace: WorkspaceSummary) => {
    ++workspaceRenameRequestRef.current
    setRenamingWorkspaceKey(workspace.key)
    setWorkspaceNameValue(workspace.name)
  }, [])

  const changeWorkspaceName = useCallback((value: string) => {
    ++workspaceRenameRequestRef.current
    setWorkspaceNameValue(value)
  }, [])

  const submitWorkspaceRename = useCallback(
    async (workspace: WorkspaceSummary) => {
      if (renamingWorkspaceKey !== workspace.key || workspaceBusyKey === workspace.key) return
      const name = workspaceNameValue.trim()
      const request = workspaceRenameRequestRef.current
      if (workspaceRenamePendingRef.current === request) return
      if (!name || name === workspace.name) {
        setRenamingWorkspaceKey(null)
        setWorkspaceNameValue("")
        return
      }
      workspaceRenamePendingRef.current = request
      setWorkspaceBusyKey(workspace.key)
      try {
        applyPayload(await renameWorkspace(workspace.path, name))
        if (request === workspaceRenameRequestRef.current) {
          setRenamingWorkspaceKey(null)
          setWorkspaceNameValue("")
        }
      } catch (error) {
        showError(errorMessage(error, lang))
      } finally {
        if (workspaceRenamePendingRef.current === request) workspaceRenamePendingRef.current = null
        setWorkspaceBusyKey((current) => (current === workspace.key ? null : current))
      }
    },
    [applyPayload, lang, renamingWorkspaceKey, showError, workspaceBusyKey, workspaceNameValue],
  )

  const handleWorkspaceRenameKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement>, workspace: WorkspaceSummary) => {
      if (event.key === "Enter") {
        event.preventDefault()
        void submitWorkspaceRename(workspace)
      } else if (event.key === "Escape") {
        event.preventDefault()
        ++workspaceRenameRequestRef.current
        setRenamingWorkspaceKey(null)
        setWorkspaceNameValue(workspace.name)
      }
    },
    [submitWorkspaceRename],
  )

  const removeWorkspace = useCallback(
    async (workspace: WorkspaceSummary) => {
      if (workspaceBusyKey === workspace.key) return
      let shouldRemove: boolean
      try {
        shouldRemove = await confirm(
          t(lang, "removeProjectConfirm").replace("{name}", () => workspace.name),
          { title: t(lang, "removeProject"), kind: "warning" },
        )
      } catch (error) {
        showError(errorMessage(error, lang))
        return
      }
      if (!shouldRemove) return
      setWorkspaceBusyKey(workspace.key)
      try {
        applyPayload(await removeWorkspaceFromList(workspace.path))
        setRenamingWorkspaceKey((current) => (current === workspace.key ? null : current))
      } catch (error) {
        showError(errorMessage(error, lang))
      } finally {
        setWorkspaceBusyKey((current) => (current === workspace.key ? null : current))
      }
    },
    [applyPayload, lang, showError, workspaceBusyKey],
  )

  const focusPersistentRailControl = useCallback(() => {
    const activeElement = document.activeElement
    if (!(activeElement instanceof HTMLElement)) return
    const widthResize = activeElement.closest(".project-rail-resize.is-width")
    const rail =
      activeElement.closest<HTMLElement>(".project-rail") ??
      widthResize?.parentElement?.querySelector<HTMLElement>(":scope > .project-rail")
    if (
      !rail ||
      !activeElement.closest(
        ".project-actions, .project-sessions, .project-search, .project-order, .project-rail-resize",
      )
    )
      return
    rail.querySelector<HTMLButtonElement>(".rail-open-folder")?.focus()
  }, [])

  const refresh = useCallback(
    async (reconcile?: (next: BootstrapPayload) => BootstrapPayload, publishIf?: () => boolean) => {
      ++settingsRecoveryActionRef.current.request
      setSettingsRecoveryBusy(settingsRecoveryActionRef.current.active !== null)
      const request = ++refreshRequestRef.current
      const revision = payloadRevisionRef.current
      let finish: () => void = () => {}
      const completion = new Promise<void>((resolve) => {
        finish = resolve
      })
      // Track completion without changing admission or ordering of ordinary
      // refreshes. A deletion readback can wait rather than supersede one.
      activeRefreshesRef.current.set(request, completion)
      const current = () =>
        mountedRef.current &&
        request === refreshRequestRef.current &&
        revision === payloadRevisionRef.current &&
        (publishIf?.() ?? true)
      setRefreshing(true)
      try {
        const next = await loadBootstrap()
        if (current()) {
          acceptStartupWorkspaceWarning(next.startupWorkspaceWarning ?? null)
          applyPayload(reconcile ? reconcile(next) : next)
        }
      } catch (error) {
        if (!current()) return
        const recovery = settingsUnavailableDetails(error)
        if (recovery) {
          setSettingsRecoveryActionError(null)
          setSettingsRecoveryRefreshError(null)
          settingsRecoveryRef.current = recovery
          setSettingsRecovery(recovery)
          setStartupError(recovery.message)
        } else {
          const message = errorMessage(error, langRef.current)
          setStartupError(message)
          if (settingsRecoveryRef.current) setSettingsRecoveryRefreshError(message)
          else showError(message)
        }
      } finally {
        activeRefreshesRef.current.delete(request)
        finish()
        if (mountedRef.current && request === refreshRequestRef.current) setRefreshing(false)
      }
    },
    [acceptStartupWorkspaceWarning, applyPayload, showError],
  )

  const toggleWorkspaceFavorite = useCallback(
    async (workspace: WorkspaceSummary) => {
      if (favoriteRequestRef.current || workspaceBusyKey === workspace.key) return
      favoriteRequestRef.current = workspace.key
      setFavoriteBusyKey(workspace.key)
      try {
        const next = await setWorkspaceFavorite(workspace.path, !workspace.favorite)
        if (!mountedRef.current) return
        const updated = next.workspaces.find((item) => item.key === workspace.key)
        ++payloadRevisionRef.current
        // Favorite acknowledgement is not a history refresh. It must not overwrite
        // a newer terminal discovery, selected session, or unrelated project edit.
        setPayload(
          (current) =>
            current && {
              ...current,
              settings: {
                ...current.settings,
                favoriteWorkspaces: next.settings.favoriteWorkspaces,
              },
              workspaces: current.workspaces.flatMap((item) =>
                item.key !== workspace.key
                  ? [item]
                  : updated
                    ? [
                        {
                          ...item,
                          favorite: updated.favorite,
                          favoriteUnavailable: updated.favoriteUnavailable,
                        },
                      ]
                    : [],
              ),
            },
        )
        if (!updated || updated.favoriteUnavailable) {
          setSelectedWorkspaceKey((current) =>
            current === workspace.key
              ? (next.workspaces.find((item) => !item.favoriteUnavailable)?.key ?? null)
              : current,
          )
        }
      } catch (error) {
        if (mountedRef.current) showError(errorMessage(error, lang))
      } finally {
        favoriteRequestRef.current = null
        if (mountedRef.current) setFavoriteBusyKey(null)
      }
    },
    [lang, showError, workspaceBusyKey],
  )

  const runSettingsRecoveryAction = useCallback(
    async (action: "folder" | "retry" | "defaults") => {
      if (!settingsRecovery || settingsRecoveryActionRef.current.active !== null) return
      const request = ++settingsRecoveryActionRef.current.request
      ++refreshRequestRef.current
      setRefreshing(false)
      settingsRecoveryActionRef.current.active = request
      const current = () =>
        mountedRef.current && request === settingsRecoveryActionRef.current.request
      setSettingsRecoveryBusy(true)
      setSettingsRecoveryActionError(null)
      setSettingsRecoveryRefreshError(null)
      try {
        if (action === "folder") {
          await openSettingsFolder()
          return
        }
        if (action === "defaults") {
          const accepted = await confirm(t(lang, "startWithDefaultsConfirm"), {
            title: t(lang, "startWithDefaultsConfirmTitle"),
            kind: "warning",
          })
          if (!accepted || !current()) return
        }
        const next = await (action === "retry" ? loadBootstrap() : startWithDefaults())
        if (current()) {
          acceptStartupWorkspaceWarning(next.startupWorkspaceWarning ?? null)
          applyPayload(next)
        }
      } catch (error) {
        if (!current()) return
        const recovery = settingsUnavailableDetails(error)
        if (recovery) {
          settingsRecoveryRef.current = recovery
          setSettingsRecovery(recovery)
          setStartupError(recovery.message)
        } else {
          setSettingsRecoveryActionError(errorMessage(error, lang))
        }
      } finally {
        if (settingsRecoveryActionRef.current.active === request) {
          settingsRecoveryActionRef.current.active = null
          if (mountedRef.current) setSettingsRecoveryBusy(false)
        }
      }
    },
    [acceptStartupWorkspaceWarning, applyPayload, lang, settingsRecovery],
  )

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    let disposed = false
    let stop: (() => void) | undefined
    let latestRequest = 0
    let pendingRequests = 0
    let needsReconcile = false
    void listen<SingleInstanceEvent>("single-instance", async (event) => {
      if (disposed) return
      if (event.payload.error) {
        ++latestRequest
        ++workspaceSelectionRequestRef.current
        showError(event.payload.error)
        return
      }
      const requested = event.payload.workspace
      if (requested) {
        const request = ++latestRequest
        const selectionRequest = ++workspaceSelectionRequestRef.current
        ++pendingRequests
        // A bootstrap started before this intent must not remove its workspace later.
        ++payloadRevisionRef.current
        try {
          const next = await addWorkspace(requested)
          if (disposed) return
          if (request !== latestRequest) {
            needsReconcile = true
            return
          }
          const selectRequested = selectionRequest === workspaceSelectionRequestRef.current
          acceptStartupWorkspaceWarning(null)
          applyPayload(next, selectRequested ? requested : undefined)
          if (selectRequested) {
            setSelectedSessionPath(null)
            setSearch("")
          }
          return
        } catch (error) {
          if (!disposed && request === latestRequest) {
            showError(errorMessage(error, langRef.current))
            // The request invalidated in-flight bootstrap reads, even if no payload loaded yet.
            needsReconcile = true
          }
          return
        } finally {
          --pendingRequests
          if (!disposed && pendingRequests === 0 && needsReconcile) {
            needsReconcile = false
            // Backend commits can run in a different order from requests or responses.
            // Read the complete committed state; never merge or publish a stale snapshot.
            void refresh()
          }
        }
      }
      if (!disposed) void refresh()
    })
      .then((unlisten) => {
        if (disposed) unlisten()
        else stop = unlisten
      })
      .catch((error) => {
        if (!disposed) showError(errorMessage(error, langRef.current))
      })
    return () => {
      disposed = true
      stop?.()
    }
  }, [acceptStartupWorkspaceWarning, applyPayload, refresh, showError])
  const readStartedApproval = useCallback((started: TerminalStarted) => {
    const cache = earlyApprovalRef.current
    const early = cache.get(started.terminalId)
    cache.delete(started.terminalId)
    const toolApprovalScope = early?.toolApprovalScope ?? started.toolApprovalScope
    return {
      toolApprovalScope,
      toolApprovalPendingScope:
        early?.toolApprovalPendingScope === toolApprovalScope
          ? early?.toolApprovalPendingScope
          : null,
    }
  }, [])

  useEffect(() => {
    let disposed = false
    const earlyApprovals = earlyApprovalRef.current
    const earlyRuntime = earlyRuntimeRef.current
    const earlySelections = earlySelectionRef.current
    const runtimeModels = runtimeModelsRef.current
    let runtimeFrame: number | null = null
    let runtimeFrameGeneration = 0
    const runtimeBatchLimit = 64
    let pendingRuntimeEvents: PendingRuntimeEvent[] = []

    const flushRuntimeEvents = () => {
      runtimeFrameGeneration++
      runtimeFrame = null
      if (disposed) {
        pendingRuntimeEvents = []
        return
      }
      const batch = pendingRuntimeEvents.filter(
        ({ event }) => !endedRuntimeTerminalIdsRef.current.includes(event.terminalId),
      )
      pendingRuntimeEvents = []
      if (batch.length === 0) return

      setRuntimeIncidentState((current) =>
        batch.reduce(
          (next, item) =>
            applyRuntimeIncidentEvent(next, item.event, item.receivedAt, item.terminalLabel),
          current,
        ),
      )
      const eventsByTerminal = new Map<string, PtyRuntimeEvent[]>()
      for (const { event, prepublication } of batch) {
        if (prepublication) continue
        const events = eventsByTerminal.get(event.terminalId)
        if (events) events.push(event)
        else eventsByTerminal.set(event.terminalId, [event])
      }
      setTabs((current) =>
        current.map((tab) =>
          (eventsByTerminal.get(tab.id) ?? []).reduce(
            (current, event) => settleProjectPresetRequest(applyRuntimeEventToTab(current, event)),
            tab,
          ),
        ),
      )
    }

    const queueRuntimeEvent = (
      event: PtyRuntimeEvent,
      terminalLabel: string | null,
      prepublication: boolean,
    ) => {
      pendingRuntimeEvents.push({ event, receivedAt: Date.now(), terminalLabel, prepublication })
      // A hidden WebView can deliver IPC while pausing animation frames.
      // Bound this batch by event count without dropping intermediate transitions.
      if (pendingRuntimeEvents.length >= runtimeBatchLimit) {
        if (runtimeFrame !== null) window.cancelAnimationFrame(runtimeFrame)
        flushRuntimeEvents()
      } else if (runtimeFrame === null) {
        const generation = ++runtimeFrameGeneration
        runtimeFrame = window.requestAnimationFrame(() => {
          if (generation === runtimeFrameGeneration) flushRuntimeEvents()
        })
      }
    }

    const unpublishedPresetForEvent = (terminalId: string) =>
      launchingRef.current && !tabsRef.current.some((tab) => tab.id === terminalId)
        ? [...pendingLaunchDiscoveriesRef.current.values()].find(
            (pending) => pending.terminalId === null,
          )
        : undefined

    const rememberStartupAttestation = (
      terminalId: string,
      observation: Parameters<typeof hasMatchingProjectPresetEvidence>[0],
    ) => {
      const existing = earlyRuntimeRef.current.get(terminalId)
      if (!existing && earlyRuntimeRef.current.size >= 64) {
        earlyRuntimeRef.current.delete(earlyRuntimeRef.current.keys().next().value!)
      }
      const { requestedStartupModel, ...reported } = observation
      const next: PendingRuntimeTab & {
        startupPresetAttested?: boolean
        startupPresetAutoSeen?: boolean
      } = {
        ...existing,
        id: terminalId,
        ...Object.fromEntries(
          Object.entries(reported).filter(([, value]) => value !== undefined && value !== null),
        ),
        startupPresetAutoSeen:
          existing?.startupPresetAutoSeen ||
          (requestedStartupModel?.thinkingLevel === "auto" &&
            reported.currentThinkingConfigured === "auto"),
      }
      next.startupPresetAttested =
        existing?.startupPresetAttested ||
        hasMatchingProjectPresetEvidence({ ...next, requestedStartupModel })
      earlyRuntimeRef.current.set(terminalId, next)
    }

    const unlistenSession = listen<PtySessionEvent>("pty-session", ({ payload: event }) => {
      if (disposed) return
      forgetEndedRuntimeTerminal(endedRuntimeTerminalIdsRef.current, event.terminalId)
      const { session, toolApprovalScope, runtimeSnapshotEnd, selectorBinding } = event
      const priorBinding = discoveredSessionsRef.current.get(event.terminalId)
      if (
        toolApprovalScope !== undefined &&
        priorBinding?.selectorScope !== undefined &&
        toolApprovalScope <= priorBinding.selectorScope
      )
        return
      const titleIdentity = verifiedTitleAlias(session, event.titleIdentity, toolApprovalScope)
      const titleUnavailable =
        !titleIdentity &&
        (event.titleIdentity !== undefined ||
          rawTitleNeedsAlias(
            session.filePath,
            titlePayloadRef.current?.runtime.sessionRoot,
            runtimePlatformRef.current,
          ))
      discoveredSessionsRef.current.set(event.terminalId, {
        ...session,
        titleIdentity,
        titleUnavailable,
        runtimeSnapshotEnd,
        selectorScope: toolApprovalScope,
        selectorBinding,
      })
      keepAnswerPaths((id, path) => id !== event.terminalId || path === session.filePath)
      const pendingLaunch = unpublishedPresetForEvent(event.terminalId)
      if (selectorBinding === "handoff") earlyRuntime.delete(event.terminalId)
      if (pendingLaunch?.startupModel && !selectorBinding && !session.selectionTruncated) {
        rememberStartupAttestation(event.terminalId, {
          requestedStartupModel: pendingLaunch.startupModel,
          currentModel: session.model ?? undefined,
          currentThinking: session.thinkingLevel,
          currentThinkingConfigured: session.configuredThinkingLevel,
        })
      }
      const published = tabsRef.current.find((tab) => tab.id === event.terminalId)
      // A discovered session can still carry the historical model, not a startup acknowledgement.
      if (
        toolApprovalScope !== undefined &&
        !tabsRef.current.some((tab) => tab.id === event.terminalId) &&
        (launchingRef.current || restartingTerminalIdsRef.current.size > 0)
      ) {
        const prior = earlyApprovals.get(event.terminalId)
        if (!prior && earlyApprovals.size >= 64)
          earlyApprovals.delete(earlyApprovals.keys().next().value!)
        earlyApprovals.set(event.terminalId, {
          ...prior,
          id: event.terminalId,
          toolApprovalScope,
          toolApprovalPendingScope:
            prior?.toolApprovalPendingScope === toolApprovalScope ? toolApprovalScope : null,
        })
      }
      const reset = selectorBinding === "handoff" || selectorBinding === "fresh"
      const restored = selectorBinding === "restored"
      const retryCapture =
        !reset &&
        session.historicalRetryEffort === true &&
        !explicitResumeSelectorsRef.current.has(event.terminalId)
      const partial = !reset && (!!session.selectionTruncated || retryCapture)
      if (selectorBinding === "handoff") runtimeModels.delete(event.terminalId)
      const cachedRuntime = runtimeModelsRef.current.get(event.terminalId)
      const verified = cachedRuntime?.firstVerifiedSwitch
      const olderThanVerifiedSwitch = (observation: TerminalTab["firstVerifiedSwitch"]) =>
        observation !== undefined &&
        observation.path === session.filePath &&
        runtimeSnapshotEnd !== undefined &&
        runtimeSnapshotEnd <= observation.through
      if (
        !olderThanVerifiedSwitch(verified) &&
        !reset &&
        !restored &&
        !partial &&
        session.model &&
        !explicitResumeSelectorsRef.current.has(event.terminalId) &&
        (published || unpublishedTerminalIdsRef.current.has(event.terminalId) || cachedRuntime)
      ) {
        runtimeModelsRef.current.set(event.terminalId, {
          currentModel: session.model,
          currentModelRole: cachedRuntime?.currentModelRole ?? published?.currentModelRole,
        })
      } else if (verified && !olderThanVerifiedSwitch(verified) && cachedRuntime) {
        runtimeModelsRef.current.set(event.terminalId, {
          ...cachedRuntime,
          firstVerifiedSwitch: undefined,
        })
      }
      setPayload((current) =>
        current ? mergeSessionIntoPayload(current, session, current.runtime.platform) : current,
      )

      // Published background tabs and superseded unpublished launches must not reclaim navigation.
      const background =
        activeTabIdRef.current !== event.terminalId &&
        tabsRef.current.some((tab) => tab.id === event.terminalId)
      const supersededLaunch =
        !tabsRef.current.some((tab) => tab.id === event.terminalId) &&
        [...pendingLaunchDiscoveriesRef.current.values()].some(
          (pending) =>
            (pending.superseded ||
              pending.workspaceSelectionRequest !== workspaceSelectionRequestRef.current) &&
            (pending.terminalId === null || pending.terminalId === event.terminalId),
        )
      const workspacePath = currentWorkspacePathRef.current
      const otherWorkspace =
        !workspacePath ||
        normalizedPath(workspacePath, runtimePlatformRef.current) !==
          normalizedPath(session.cwd, runtimePlatformRef.current)
      const sessionSelectionRequest =
        background || supersededLaunch || otherWorkspace
          ? null
          : ++sessionSelectionRequestRef.current
      if (sessionSelectionRequest !== null) {
        setSelectedSessionPath(session.filePath)
        setSearch("")
      }
      // Apply already received runtime events before binding this session. A
      // delayed frame must not apply the previous session's effort afterwards.
      if (
        pendingRuntimeEvents.some(({ event: pending }) => pending.terminalId === event.terminalId)
      ) {
        if (runtimeFrame !== null) window.cancelAnimationFrame(runtimeFrame)
        flushRuntimeEvents()
      }
      setTabs((current) =>
        current.map((tab) => {
          if (tab.id !== event.terminalId) return tab
          const sameSession = tab.sessionId === session.id && tab.sessionPath === session.filePath
          const savedEffortKnown =
            session.thinkingReset === true ||
            session.configuredThinkingLevel != null ||
            session.thinkingLevel != null
          const verified = tab.firstVerifiedSwitch
          const keepVerifiedSwitch =
            selectorBinding !== "handoff" && olderThanVerifiedSwitch(verified)
          const keepLiveRetrySelection =
            retryCapture &&
            sameSession &&
            tab.requiresLiveSelection &&
            toolApprovalScope !== undefined &&
            toolApprovalScope === tab.toolApprovalScope &&
            tab.selection?.through !== undefined
          if (reset && !keepVerifiedSwitch) {
            tab = clearSessionSelection(tab, selectorBinding === "fresh" ? "fresh" : "bound")
          } else if (restored && !keepVerifiedSwitch && !sameSession) {
            tab = {
              ...clearSessionSelection(tab, "unconfirmed"),
              selection: savedSelection(session),
            }
          } else if (
            partial &&
            !keepLiveRetrySelection &&
            !keepVerifiedSwitch &&
            tab.resumeModelUnconfirmed === undefined
          ) {
            tab = clearSessionSelection(tab, "unconfirmed")
          }
          const useSavedEffort =
            !restored &&
            !tab.requiresLiveSelection &&
            !reset &&
            !partial &&
            !keepVerifiedSwitch &&
            savedEffortKnown &&
            (!sameSession || tab.currentThinkingReset === undefined)
          const retainedIdentity =
            tab.savedSessionIdentity?.id === session.id &&
            tab.savedSessionIdentity.filePath === session.filePath
              ? tab.savedSessionIdentity
              : undefined
          const priorTitle =
            tab.retainedTitleIdentity ?? tab.titleBinding?.identity ?? tab.savedSessionIdentity
          const replacedTitleIdentity =
            replacedTabTitleIdentity(
              priorTitle,
              titleIdentity ? { ...session, ...titleIdentity } : session,
              runtimePlatformRef.current,
            ) ??
            (priorTitle &&
            !sameProjectSessionIdentity(priorTitle, titleIdentity ?? session) &&
            replacedTabTitleIdentity(tab.savedSessionIdentity, session, runtimePlatformRef.current)
              ? priorTitle
              : undefined)

          return settleProjectPresetRequest({
            ...tab,
            firstVerifiedSwitch: keepVerifiedSwitch ? verified : undefined,
            retainedTitleIdentity: replacedTitleIdentity,
            titleBinding: tabTitleBinding(
              savedSessionIdentity(session),
              titleIdentity,
              toolApprovalScope,
              tab.cwd,
              titleUnavailable,
            ),
            label: replacedTitleIdentity ? tab.label : session.title,
            pinnedTitle: replacedTitleIdentity ? tab.pinnedTitle : session.pinnedTitle,
            sessionId: session.id,
            sessionPath: session.filePath,
            ...(toolApprovalScope !== undefined
              ? {
                  toolApprovalScope,
                  toolApprovalPendingScope:
                    tab.toolApprovalPendingScope === toolApprovalScope ? toolApprovalScope : null,
                }
              : {}),
            savedSessionIdentity: retainedIdentity ?? savedSessionIdentity(session),
            currentModel:
              !reset &&
              !restored &&
              !partial &&
              !keepVerifiedSwitch &&
              !tab.requiresLiveSelection &&
              tab.resumeModelUnconfirmed === undefined
                ? (session.model ?? tab.currentModel)
                : tab.currentModel,
            ...(useSavedEffort
              ? {
                  currentThinkingReset: session.thinkingReset === true,
                  resumeThinkingUnconfirmed: session.historicalRetryEffort,
                  currentThinking: session.historicalRetryEffort ? null : session.thinkingLevel,
                  currentThinkingConfigured: session.historicalRetryEffort
                    ? null
                    : (session.configuredThinkingLevel ?? session.thinkingLevel),
                }
              : {}),
            primaryProviderPinned: session.primaryProviderPinned,
            primaryProviderPinPending: false,
          })
        }),
      )
      const workspaceSelectionRequest = workspaceSelectionRequestRef.current
      const payloadRevision = payloadRevisionRef.current
      const acceptedRuntimeRecheck = acceptedRuntimeRecheckRef.current
      void loadBootstrap()
        .then((next) => {
          if (disposed || payloadRevision !== payloadRevisionRef.current) return
          const latest = discoveredSessionsRef.current.get(event.terminalId)
          if (latest && latest.id !== session.id) return
          // Keep the discovered session, but a snapshot started before a manual check must
          // not put its older runtime status back in Settings.
          const rechecked = acceptedRuntimeRecheckRef.current
          const current =
            rechecked && rechecked !== acceptedRuntimeRecheck
              ? { ...next, runtime: rechecked }
              : next
          const live = latest ?? session
          const identity = latest?.titleIdentity ?? live
          const verified = catalogTitleRow(
            identity,
            indexTabTitleSessions(current.sessions, current.runtime.platform),
            current.runtime.platform,
            live.filePath,
          )
          applyPayload(
            mergeSessionIntoPayload(current, live, current.runtime.platform),
            undefined,
            verified?.filePath === identity.filePath ? undefined : identity,
          )
          if (
            sessionSelectionRequest !== null &&
            sessionSelectionRequest === sessionSelectionRequestRef.current &&
            workspaceSelectionRequest === workspaceSelectionRequestRef.current
          ) {
            setSelectedSessionPath(session.filePath)
          }
        })
        .catch((error) => {
          if (!disposed) showError(errorMessage(error, langRef.current))
        })
    }).catch((error) => {
      if (!disposed) showError(errorMessage(error, langRef.current))
      return null
    })

    const unlistenSessionTitle = listen<PtySessionTitleEvent>(
      "pty-session-title",
      ({ payload: event }) => {
        if (disposed) return
        const title = event.title.trim()
        const terminal = tabsRef.current.find((tab) => tab.id === event.terminalId)
        const discovered = discoveredSessionsRef.current.get(event.terminalId)
        const binding =
          discovered?.titleIdentity ??
          discovered ??
          terminal?.titleBinding?.identity ??
          terminal?.savedSessionIdentity
        const source = savedSessionIdentity(event.sourceIdentity)
        // A retired watcher can finish after the PTY has rebound to another
        // history. A terminal id (or a title alone) is not a source.
        if (
          endedRuntimeTerminalIdsRef.current.includes(event.terminalId) ||
          discovered?.changing ||
          discovered?.titleUnavailable ||
          !Number.isSafeInteger(event.scope) ||
          !binding ||
          !source ||
          (rejectedTitleRow.current &&
            sameProjectSessionIdentity(rejectedTitleRow.current, source)) ||
          !sameProjectSessionIdentity(binding, source) ||
          event.scope !== (discovered?.selectorScope ?? terminal?.toolApprovalScope) ||
          !event.sessionPath ||
          // Discovery supplies a literal live path. Direct resume has only the
          // catalog spelling, which can use a symlink root; in that case the
          // header + catalog path proven by native on the opened file is authoritative.
          (discovered && event.sessionPath !== discovered.filePath)
        )
          return
        // Provider restart returns a new scope. An old alias mapping is not
        // reusable until this scope actually reports the same opened source.
        let confirmed = terminal
        const previous = terminal?.titleBinding
        if (
          terminal &&
          previous &&
          previous.scope !== event.scope &&
          terminal.toolApprovalScope === event.scope &&
          previous.rawPath === terminal.sessionPath &&
          previous.cwd === terminal.cwd &&
          sameProjectSessionIdentity(previous.identity, source)
        ) {
          const renewed = { ...previous, scope: event.scope }
          confirmed = { ...terminal, titleBinding: renewed }
          setTabs((items) =>
            items.map((item) =>
              item.id === terminal.id &&
              item.titleBinding === previous &&
              item.toolApprovalScope === event.scope
                ? { ...item, titleBinding: renewed }
                : item,
            ),
          )
        }
        const bound =
          terminal?.retainedTitleIdentity ??
          terminal?.titleBinding?.identity ??
          terminal?.savedSessionIdentity
        const titleSnapshot = titlePayloadRef.current
        // The new binding can publish a title before React commits the handoff.
        // Never treat a different header at the same path as such a handoff.
        const newHandoff =
          bound &&
          discovered?.selectorBinding === "handoff" &&
          !sameProjectSessionIdentity(bound, source) &&
          !replacedTabTitleIdentity(
            bound,
            { ...discovered, ...source },
            runtimePlatformRef.current,
          ) &&
          !replacedTabTitleIdentity(
            terminal?.savedSessionIdentity,
            discovered,
            runtimePlatformRef.current,
          )
        if (
          !title ||
          discovered?.pinnedTitle != null ||
          (!newHandoff && terminal?.pinnedTitle != null)
        )
          return
        if (
          bound &&
          !newHandoff &&
          (!confirmed ||
            !titleSnapshot ||
            !sameProjectSessionIdentity(bound, source) ||
            !tabTitleTarget(
              confirmed,
              indexTabTitleSessions(titleSnapshot.sessions, titleSnapshot.runtime.platform),
              titleSnapshot.runtime.platform,
            ))
        )
          return
        // A discovered session may publish its generated title before its tab commits.
        if (
          !terminal &&
          (!discovered ||
            ![...pendingLaunchDiscoveriesRef.current.values()].some(
              (pending) =>
                pending.freshSession &&
                (pending.terminalId === null || pending.terminalId === event.terminalId),
            ))
        ) {
          return
        }

        setTabs((current) =>
          current.map((tab) =>
            tab.id === event.terminalId &&
            tab.pinnedTitle === null &&
            !tab.retainedTitleIdentity &&
            tab.savedSessionIdentity &&
            sameProjectSessionIdentity(
              source,
              tab.titleBinding?.identity ?? tab.savedSessionIdentity,
            )
              ? { ...tab, label: title }
              : tab,
          ),
        )
        if (discovered && discovered.pinnedTitle === null) {
          discoveredSessionsRef.current.set(event.terminalId, { ...discovered, title })
        }
        setPayload((current) => {
          if (!current) return current
          const row = catalogTitleRow(
            source,
            indexTabTitleSessions(current.sessions, current.runtime.platform),
            current.runtime.platform,
            discovered?.titleIdentity ? discovered.filePath : undefined,
          )
          if (!row || row.pinnedTitle !== null || row.title === title) return current
          return {
            ...current,
            sessions: current.sessions.map((session) =>
              session === row ? { ...row, title } : session,
            ),
          }
        })
      },
    ).catch((error) => {
      if (!disposed) showError(errorMessage(error, langRef.current))
      return null
    })

    const unlistenSelection = listen<PtySelectionEvent>("pty-selection", ({ payload: event }) => {
      const { terminalId, scope } = event
      if (disposed || endedRuntimeTerminalIdsRef.current.includes(terminalId)) return
      const discovered = discoveredSessionsRef.current.get(terminalId)
      if (discovered && discovered.selectorScope !== scope) return
      if (event.kind === "snapshot") {
        if (
          discovered?.selectorBinding !== "fresh" ||
          discovered.filePath !== event.sessionPath ||
          discovered.changing ||
          discovered.selectorThrough !== undefined
        )
          return
        const verified = runtimeModels.get(terminalId)?.firstVerifiedSwitch
        if (verified?.path === event.sessionPath && verified.through >= event.through) return
        discovered.selectorThrough = event.through
        if (event.state.model)
          runtimeModels.set(terminalId, {
            currentModel: event.state.model,
            currentModelRole: event.state.modelRole,
          })
        else runtimeModels.delete(terminalId)
      } else if (event.kind === "restored") {
        // Only a direct resume has a pending saved-state proof. A newer
        // live selector may still be queued for the next animation frame.
        if (discovered || earlySelections.get(terminalId)?.kind === "invalidated") return
        if (pendingRuntimeEvents.some(({ event }) => event.terminalId === terminalId)) {
          if (runtimeFrame !== null) window.cancelAnimationFrame(runtimeFrame)
          flushRuntimeEvents()
        }
      } else if (event.kind === "invalidated") {
        if (discovered) discovered.changing = true
        runtimeModels.delete(terminalId)
        earlyRuntime.delete(terminalId)
      } else return
      if (unpublishedPresetForEvent(terminalId)) {
        if (!earlySelections.has(terminalId) && earlySelections.size >= 64)
          earlySelections.delete(earlySelections.keys().next().value!)
        earlySelections.set(terminalId, event)
      }
      setTabs((current) =>
        current.map((tab) => {
          const next = applySessionSelection(tab, event)
          return next === tab ? tab : settleProjectPresetRequest(next)
        }),
      )
    }).catch((error) => {
      if (!disposed) showError(errorMessage(error, langRef.current))
      return null
    })

    const unlistenRuntime = listen<PtyRuntimeEvent>("pty-runtime", ({ payload: event }) => {
      if (disposed) return
      if (endedRuntimeTerminalIdsRef.current.includes(event.terminalId)) return
      const terminal = tabsRef.current.find((tab) => tab.id === event.terminalId)
      const discovered = discoveredSessionsRef.current.get(event.terminalId)
      if (event.selectorThrough !== undefined) {
        const scope = discovered?.selectorScope ?? terminal?.toolApprovalScope
        if (
          discovered?.changing ||
          (scope !== undefined && scope !== event.toolApprovalScope) ||
          !selectorFollows(event, discovered?.selectorThrough, discovered?.selectorGeneration)
        )
          return
        if (discovered) {
          discovered.selectorThrough = event.selectorThrough
          discovered.selectorGeneration = event.selectorGeneration
        }
      }
      // Keep batching React updates; just stop relative controls from using a
      // selection that an accepted receipt has already superseded.
      const resumeSelector = explicitResumeSelectorsRef.current.get(event.terminalId)
      const rendered = terminal ?? resumeSelector?.prepared
      // An accepted handoff resets the selector on its own scope, even if React
      // still holds the old tab. Never compare the new file's offsets to that tab.
      const handoffScope =
        discovered?.selectorBinding === "handoff" ? discovered.selectorScope : undefined
      const selectorTab =
        resumeSelector &&
        rendered &&
        handoffScope !== undefined &&
        handoffScope !== rendered.toolApprovalScope
          ? {
              id: rendered.id,
              status: rendered.status,
              toolApprovalScope: handoffScope,
              selection: undefined,
            }
          : rendered
      if (
        resumeSelector &&
        selectorTab?.status === "running" &&
        event.toolApprovalScope !== undefined &&
        event.toolApprovalScope === selectorTab.toolApprovalScope &&
        event.selectorThrough !== undefined
      ) {
        const observed = resumeSelector.observed
        if (
          (!observed ||
            observed.toolApprovalScope !== event.toolApprovalScope ||
            selectorFollows(event, observed.selectorThrough, observed.selectorGeneration)) &&
          applyRuntimeEventToTab(selectorTab, event).selection !== selectorTab.selection
        ) {
          resumeSelector.observed = {
            toolApprovalScope: event.toolApprovalScope,
            selectorThrough: event.selectorThrough,
            selectorGeneration: event.selectorGeneration,
          }
        }
      }
      const savedPath = event.savedAnswerPath
      if (
        savedPath &&
        (terminal || unpublishedTerminalIdsRef.current.has(event.terminalId)) &&
        (discoveredSessionsRef.current.get(event.terminalId)?.filePath ?? terminal?.sessionPath) ===
          savedPath
      ) {
        setTabAttention((current) => {
          if (
            current.activeTabId === event.terminalId ||
            current.unreadAnswerPaths.get(event.terminalId) === savedPath
          )
            return current
          const paths = new Map(current.unreadAnswerPaths)
          paths.set(event.terminalId, savedPath)
          return { ...current, unreadAnswerPaths: paths }
        })
      }
      if (event.kind === "toolApprovalPending" || event.kind === "toolApprovalCleared") {
        if (!terminal && (launchingRef.current || restartingTerminalIdsRef.current.size > 0)) {
          rememberPendingRuntimeTab(earlyApprovals, event)
        }
        // Apply independently of the runtime health batch so a discovery,
        // publication and a cue in one React commit keep native IPC order.
        setTabs((current) => current.map((tab) => applyRuntimeEventToTab(tab, event)))
        return
      }
      // Error records may omit their model. Classification must follow IPC order,
      // including model changes waiting for a frame or a batched React commit.
      if (
        event.model !== null &&
        (terminal ||
          unpublishedTerminalIdsRef.current.has(event.terminalId) ||
          runtimeModelsRef.current.has(event.terminalId))
      ) {
        const cachedRuntime = runtimeModelsRef.current.get(event.terminalId)
        const next = applyRuntimeEventToTab(
          { id: event.terminalId, ...terminal, ...cachedRuntime },
          event,
        )
        runtimeModelsRef.current.set(event.terminalId, {
          currentModel: next.currentModel,
          currentModelRole: next.currentModelRole,
          firstVerifiedSwitch: cachedRuntime
            ? cachedRuntime.firstVerifiedSwitch
            : terminal?.firstVerifiedSwitch,
        })
      }
      if (
        suppressTransientProxyError(
          pendingProxyErrorsRef.current,
          event,
          runtimeModelsRef.current.get(event.terminalId)?.currentModel ??
            (explicitResumeSelectorsRef.current.has(event.terminalId)
              ? undefined
              : terminal?.currentModel) ??
            earlyRuntimeRef.current.get(event.terminalId)?.currentModel,
          proxyProvidersRef.current,
        )
      ) {
        return
      }
      // A watcher can report before the start IPC acknowledgement publishes its tab.
      // Retain state, not an unbounded event log; incidents still consume every event once.
      const pendingLaunch = unpublishedPresetForEvent(event.terminalId)
      const prepublication = pendingLaunch !== undefined
      if (prepublication) {
        rememberPendingRuntimeTab(earlyRuntimeRef.current, event)
        const early = earlyRuntimeRef.current.get(event.terminalId)
        const pendingSnapshot = earlySelections.get(event.terminalId)
        if (
          pendingSnapshot?.kind === "snapshot" &&
          (event.kind === "modelChange" ||
            event.kind === "thinkingLevelChange" ||
            event.kind === "retryFallbackApplied")
        ) {
          const through = event.selectorThrough
          const effortOnlyThrough =
            pendingSnapshot.effortOnlyThrough !== null &&
            event.kind === "thinkingLevelChange" &&
            event.model === null &&
            event.modelRole === null &&
            event.toolApprovalScope === pendingSnapshot.scope &&
            (event.selectorGeneration ?? 0) === 0 &&
            through !== undefined &&
            Number.isSafeInteger(through) &&
            through > (pendingSnapshot.effortOnlyThrough ?? pendingSnapshot.through) &&
            early?.selection?.phase === "bound" &&
            early.selection.scope === pendingSnapshot.scope &&
            (early.selection.generation ?? 0) === 0 &&
            early.selection.through === through &&
            (early.currentModel == null || early.currentModel === pendingSnapshot.state.model) &&
            early.currentModelRole !== "fallback"
              ? through
              : null
          earlySelections.set(event.terminalId, { ...pendingSnapshot, effortOnlyThrough })
        }
        if (early && pendingLaunch.startupModel) {
          rememberStartupAttestation(event.terminalId, {
            ...early,
            requestedStartupModel: pendingLaunch.startupModel,
          })
        }
      }
      queueRuntimeEvent(event, terminal?.label ?? null, prepublication)
      const feedback = runtimeEventFeedback(event)
      if (feedback) {
        // Retries repeat the same feedback: coalesce exact repeats, but keep
        // different terminals, roles, fallback edges, and reasons separate.
        pushToast({
          kind: feedback.kind === "fallback" ? "notice" : "error",
          message:
            feedback.kind === "fallback"
              ? t(langRef.current, "fallbackSwitched").replace("{model}", feedback.model)
              : feedback.message,
          dedupeKey: runtimeFeedbackDedupeKey(event, feedback),
        })
      }
      // Tab and incident state are applied together by flushRuntimeEvents.
    }).catch((error) => {
      if (!disposed) showError(errorMessage(error, langRef.current))
      return null
    })

    const unlistenUpdate = listen<PtyUpdateEvent>("omp-update-notice", ({ payload: event }) => {
      if (disposed) return
      changeUpdateSource(event.terminalId)
      setUpdateInfo((current) =>
        current?.hasUpdate
          ? current
          : {
              hasUpdate: true,
              currentVersion: ompVersionRef.current,
              latestVersion: null,
              message: "",
            },
      )
      if (updateReminderAllowed(event.terminalId)) setUpdateNoticeVisible(true)
    }).catch((error) => {
      if (!disposed) showError(errorMessage(error, langRef.current))
      return null
    })

    return () => {
      disposed = true
      runtimeFrameGeneration++
      if (runtimeFrame !== null) window.cancelAnimationFrame(runtimeFrame)
      runtimeFrame = null
      pendingRuntimeEvents = []
      earlyRuntime.clear()
      earlyApprovals.clear()
      earlySelections.clear()
      void unlistenSelection.then((stop) => stop?.())
      runtimeModels.clear()
      void unlistenSession.then((stop) => stop?.())
      void unlistenSessionTitle.then((stop) => stop?.())
      void unlistenRuntime.then((stop) => stop?.())
      void unlistenUpdate.then((stop) => stop?.())
    }
  }, [
    applyPayload,
    changeUpdateSource,
    keepAnswerPaths,
    pushToast,
    showError,
    updateReminderAllowed,
  ])

  const checkForUpdates = useCallback(async () => {
    const request = ++updateCheckRequestRef.current
    const runtimeKey = updateRuntimeKeyRef.current
    const sourceTerminalId = updateSourceTerminalIdRef.current
    const isCurrent = () =>
      mountedRef.current &&
      request === updateCheckRequestRef.current &&
      runtimeKey === updateRuntimeKeyRef.current &&
      sourceTerminalId === updateSourceTerminalIdRef.current
    setCheckingUpdate(true)
    try {
      const info = await checkOmpUpdate()
      if (!isCurrent()) return
      const reconcile = (current: OmpUpdateInfo | null) => {
        if (!info.hasUpdate && current?.hasUpdate) {
          // A registry notice can expire once that exact offer is installed.
          // An unverified check must not erase a notice from a running terminal.
          const installedOffer =
            sourceTerminalId === null &&
            info.confirmedCurrent === true &&
            info.currentVersion !== null &&
            info.currentVersion === current.latestVersion
          if (!installedOffer) return current
        }
        return info
      }
      setUpdateInfo((current) => (isCurrent() ? reconcile(current) : current))
      const effectiveHasUpdate = reconcile(updateInfoRef.current).hasUpdate
      setUpdateNoticeVisible(
        effectiveHasUpdate && updateReminderAllowed(updateSourceTerminalIdRef.current),
      )
    } catch {
      // A live PTY notice remains authoritative when the registry check is temporarily unavailable.
    } finally {
      if (isCurrent()) setCheckingUpdate(false)
    }
  }, [updateReminderAllowed])

  useEffect(() => {
    const invalidateCheck = () => {
      ++updateCheckRequestRef.current
    }
    if (!payload?.runtime.ompAvailable) {
      invalidateCheck()
      setUpdateInfo(null)
      changeUpdateSource(null)
      setUpdateNoticeVisible(false)
      setCheckingUpdate(false)
      pendingUpdateRestartRef.current = null
      return
    }
    const check = () => void checkForUpdates()
    check()
    const interval = window.setInterval(check, 15 * 60 * 1_000)
    const handleVisibility = () => {
      if (document.visibilityState === "visible") check()
    }
    document.addEventListener("visibilitychange", handleVisibility)
    return () => {
      invalidateCheck()
      window.clearInterval(interval)
      document.removeEventListener("visibilitychange", handleVisibility)
    }
  }, [
    checkForUpdates,
    changeUpdateSource,
    payload?.runtime.ompAvailable,
    payload?.runtime.ompExecutable,
    payload?.runtime.ompVersion,
    updateSourceTerminalId,
  ])

  codexContextRef.current = { open: codexOpen, path: selectedWorkspacePath }
  useEffect(() => {
    // Feedback belongs to this import view and destination, not another project.
    codexViewRef.current += 1
    setCodexFailures({})
  }, [codexOpen, selectedWorkspacePath])
  useEffect(() => {
    const request = ++workspaceSaveRequestRef.current
    if (selectedWorkspacePath === undefined || startupWorkspaceWarning) return
    workspaceSaveRetryPendingRef.current = false
    setWorkspaceSaveBusy(true)
    setWorkspaceSaveFailure((failure) => (failure?.path === selectedWorkspacePath ? failure : null))
    // Serialize commits, not just responses; an older disk write must never win after a newer one.
    // Skip superseded queued selections and never apply bootstrap data from background persistence.
    workspaceSaveQueueRef.current = (workspaceSaveQueueRef.current ?? Promise.resolve())
      .then(async () => {
        if (!mountedRef.current || request !== workspaceSaveRequestRef.current) return
        await saveWorkspaceSelection(selectedWorkspacePath)
        if (
          mountedRef.current &&
          request === workspaceSaveRequestRef.current &&
          currentWorkspacePathRef.current === selectedWorkspacePath
        ) {
          setWorkspaceSaveFailure(null)
        }
      })
      .catch((error) => {
        if (
          mountedRef.current &&
          request === workspaceSaveRequestRef.current &&
          currentWorkspacePathRef.current === selectedWorkspacePath
        ) {
          setWorkspaceSaveFailure({
            path: selectedWorkspacePath,
            message: errorMessage(error, langRef.current),
          })
        }
      })
      .finally(() => {
        if (mountedRef.current && request === workspaceSaveRequestRef.current) {
          setWorkspaceSaveBusy(false)
          workspaceSaveRetryPendingRef.current = false
        }
      })
  }, [selectedWorkspacePath, startupWorkspaceWarning, workspaceSaveRetry])

  function retryWorkspaceSelection() {
    if (
      !mountedRef.current ||
      workspaceSaveBusy ||
      workspaceSaveRetryPendingRef.current ||
      !workspaceSaveFailure ||
      workspaceSaveFailure.path !== currentWorkspacePathRef.current
    )
      return
    workspaceSaveRetryPendingRef.current = true
    setWorkspaceSaveRetry((revision) => revision + 1)
  }

  useEffect(() => {
    let disposed = false
    setResourceHealth(null)
    setResourceHealthError(null)
    const poll = async (refreshAfterCurrent = false) => {
      if (disposed || document.visibilityState !== "visible") return
      if (resourceHealthSamplingRef.current) {
        // Explicit invalidations need one latest sample; periodic ticks must not
        // create a continuous backlog when sampling takes longer than the interval.
        if (refreshAfterCurrent) resourceHealthPendingRefreshRef.current = catchUp
        return
      }
      resourceHealthSamplingRef.current = true
      try {
        const snapshot = await sampleResourceHealth(selectedWorkspace?.path ?? null)
        if (!disposed) {
          setResourceHealth(snapshot)
          setResourceHealthError(null)
        }
      } catch (error) {
        if (!disposed) {
          setResourceHealth(null)
          setResourceHealthError(errorMessage(error, lang))
        }
      } finally {
        resourceHealthSamplingRef.current = false
        const pendingRefresh = resourceHealthPendingRefreshRef.current
        resourceHealthPendingRefreshRef.current = null
        pendingRefresh?.()
      }
    }
    const catchUp = () => void poll()
    const handleVisibility = () => {
      if (document.visibilityState === "visible") void poll(true)
    }
    void poll(true)
    const interval = window.setInterval(() => void poll(), 30_000)
    document.addEventListener("visibilitychange", handleVisibility)
    return () => {
      disposed = true
      window.clearInterval(interval)
      document.removeEventListener("visibilitychange", handleVisibility)
      if (resourceHealthPendingRefreshRef.current === catchUp) {
        resourceHealthPendingRefreshRef.current = null
      }
    }
  }, [lang, selectedWorkspace?.path, resourceHealthRefresh])

  const workspaceSessions = useMemo(() => {
    if (!payload || !selectedWorkspace) return []
    return payload.sessions.filter((session) => session.projectKey === selectedWorkspace.key)
  }, [payload, selectedWorkspace])
  const answerComparisonOpen =
    answerComparisonKey !== null && answerComparisonKey === selectedWorkspace?.key
  useLayoutEffect(() => {
    if (answerComparisonKey !== null && !answerComparisonOpen) setAnswerComparisonKey(null)
  }, [answerComparisonKey, answerComparisonOpen])
  const canCompareSavedAnswers = useMemo(() => {
    const eligible = workspaceSessions.filter((session) => session.hasMessages)
    const paths = new Set(eligible.map((session) => session.filePath))
    // Preserve the existing two-session route. Its single-session fallback
    // must not open on a path whose identity is ambiguous in the catalog.
    if (paths.size >= 2) return true
    if (paths.size !== 1) return false
    const [path] = paths
    return workspaceSessions.filter((item) => item.filePath === path).length === 1
  }, [workspaceSessions])

  const bookmarkSessions = useMemo(
    () =>
      payload && selectedWorkspace
        ? projectBookmarkCandidates(payload.sessions, selectedWorkspace)
        : [],
    [payload, selectedWorkspace],
  )

  useLayoutEffect(() => {
    if (!transcriptBookmarkReader || !projectBookmarkScope) return
    if (
      selectedWorkspace?.path !== projectBookmarkScope.workspacePath ||
      !bookmarkSessions.some((session) =>
        bookmarkMatchesSession(projectBookmarkScope.bookmark, session),
      )
    ) {
      closeTranscript()
    }
  }, [
    bookmarkSessions,
    closeTranscript,
    projectBookmarkScope,
    selectedWorkspace?.path,
    transcriptBookmarkReader,
  ])

  const [scheduleWorkspacePath, setScheduleWorkspacePath] = useState<string | null>(null)
  const scheduleDialogOpen =
    scheduleWorkspacePath !== null && scheduleWorkspacePath === selectedWorkspace?.path
  useEffect(() => {
    if (scheduleWorkspacePath !== null && !scheduleDialogOpen) setScheduleWorkspacePath(null)
  }, [scheduleDialogOpen, scheduleWorkspacePath])

  const sessionQuery = search.trim().normalize("NFC").toLowerCase()
  const searchingSessions = sessionQuery !== ""
  // Like Codex history, use Unicode casing independent of the UI language.
  // Build once per active search and release the extra strings when it ends.
  const sessionSearchText = useMemo(() => {
    if (!searchingSessions) return null
    return workspaceSessions.map(({ title, model, id, source }) =>
      `${title} ${model ?? ""} ${id} ${source}`.normalize("NFC").toLowerCase(),
    )
  }, [searchingSessions, workspaceSessions])
  const visibleSessions = useMemo(
    () =>
      sessionSearchText
        ? workspaceSessions.filter((_, index) => sessionSearchText[index].includes(sessionQuery))
        : workspaceSessions,
    [sessionQuery, sessionSearchText, workspaceSessions],
  )

  const selectedSession =
    workspaceSessions.find((session) => session.filePath === selectedSessionPath) ?? null

  const runtimeStatusByTerminal = useMemo<Record<string, RuntimeHealthStatus>>(
    () =>
      Object.fromEntries(
        tabs.map((tab) => [tab.id, runtimeHealthStatus(runtimeIncidentState, tab.id)]),
      ),
    [runtimeIncidentState, tabs],
  )
  const activeRuntimeTerminals = useMemo(
    () => activeRuntimeTerminalCount(runtimeIncidentState),
    [runtimeIncidentState],
  )

  const focusTab = useCallback(
    (tabId: string) => {
      const target = tabs.find((tab) => tab.id === tabId)
      if (!target) return
      ++tabSelectionRequestRef.current
      for (const [key, pending] of pendingLaunchDiscoveriesRef.current)
        pendingLaunchDiscoveriesRef.current.set(key, { ...pending, superseded: true })
      ++sessionSelectionRequestRef.current
      setActiveTabId(target.id)
      if (target.sessionPath) {
        setSelectedSessionPath(target.sessionPath)
      }
    },
    [setActiveTabId, tabs],
  )
  const requestTerminalFocus = useCallback((tabId: string) => {
    setTerminalFocusRequest((current) => ({
      terminalId: tabId,
      sequence: (current?.sequence ?? 0) + 1,
    }))
  }, [])

  const focusTerminal = useCallback(
    (tabId: string) => {
      if (!tabs.some((tab) => tab.id === tabId)) return
      focusTab(tabId)
      requestTerminalFocus(tabId)
    },
    [focusTab, requestTerminalFocus, tabs],
  )

  const focusActiveTerminal = useCallback(
    (tabId: string) => {
      if (activeTabIdRef.current === tabId) requestTerminalFocus(tabId)
    },
    [requestTerminalFocus],
  )

  const focusResourceTerminal = useCallback(
    (terminalId: string, processId: number) => {
      // Recheck the current tab at activation; a retained sample is not a live process lease.
      const target = tabsRef.current.find((tab) => tab.id === terminalId)
      if (target?.status !== "running" || target.processId !== processId) return false
      focusTerminal(terminalId)
      return true
    },
    [focusTerminal],
  )

  const closeResourceHealth = useCallback(() => setResourceHealthOpen(false), [])
  const closeIncidentCenter = useCallback(() => setIncidentCenterOpen(false), [])
  const openIncidentCenter = useCallback(() => {
    setSettingsOpenedAt(null)
    setCodexOpen(false)
    closeTranscript()
    setResourceHealthOpen(false)
    setIncidentCenterOpen(true)
  }, [closeTranscript])
  const openResourceHealth = useCallback(() => {
    setSettingsOpenedAt(null)
    setCodexOpen(false)
    closeTranscript()
    setIncidentCenterOpen(false)
    setResourceHealthOpen(true)
  }, [closeTranscript])
  const clearResolvedIncidents = useCallback(() => {
    setRuntimeIncidentState((current) => clearResolvedRuntimeIncidents(current, Date.now()))
  }, [])

  const selectSession = useCallback(
    (session: SessionSummary) => {
      ++sessionSelectionRequestRef.current
      setSelectedSessionPath(session.filePath)
      setSearch("")
      const platform = payload?.runtime.platform ?? "windows"
      const target =
        tabs.find((tab) => tab.status === "running" && tabMatchesSession(tab, session, platform)) ??
        tabs.find((tab) => tabMatchesSession(tab, session, platform))
      if (target) {
        focusTab(target.id)
      }
    },
    [focusTab, payload?.runtime.platform, tabs],
  )

  const openFolder = useCallback(async () => {
    if (startupWorkspaceBusyRef.current) return
    const recovering = startupWorkspaceWarningRef.current !== null
    if (recovering) {
      startupWorkspaceBusyRef.current = true
      setStartupWorkspaceBusy(true)
      setStartupWorkspaceError(null)
    }
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: t(lang, "pickProjectDir"),
      })
      if (typeof selected !== "string") return
      const selectionRequest = ++workspaceSelectionRequestRef.current
      const next = await addWorkspace(selected)
      if (!mountedRef.current) return
      const selectRequested = selectionRequest === workspaceSelectionRequestRef.current
      if (!selectRequested) {
        // The folder was added, but its snapshot cannot replace newer navigation.
        void refresh()
        return
      }
      acceptStartupWorkspaceWarning(null)
      applyPayload(next, selectRequested ? selected : undefined)
      if (selectRequested) {
        setSelectedSessionPath(null)
        setSearch("")
      }
    } catch (error) {
      const message = errorMessage(error, lang)
      if (recovering) setStartupWorkspaceError(message)
      else showError(message)
    } finally {
      if (recovering) {
        startupWorkspaceBusyRef.current = false
        setStartupWorkspaceBusy(false)
      }
    }
  }, [acceptStartupWorkspaceWarning, applyPayload, lang, refresh, showError])

  const addingLinkedWorktree = useRef(false)
  const applyWorktreeRegistration = useCallback(
    (observedRevision: number, patch: WorktreeRegistration | null) => {
      if (!mountedRef.current || observedRevision !== payloadRevisionRef.current) return false
      if (!patch) return true
      ++payloadRevisionRef.current
      setPayload((current) => {
        if (!current) return current
        const workspace = {
          ...patch.workspace,
          ...current.sessions.reduce(
            (summary, session) =>
              session.projectKey === patch.workspace.key
                ? {
                    sessionCount: summary.sessionCount + 1,
                    lastActive: Math.max(summary.lastActive, session.updatedAt),
                  }
                : summary,
            { sessionCount: 0, lastActive: 0 },
          ),
        }
        // Retrying an already registered item must not move it to the front.
        const existing = current.workspaces.findIndex((item) => item.key === workspace.key)
        const workspaces =
          existing >= 0 && current.workspaces[existing].pinned
            ? current.workspaces.map((item, index) => (index === existing ? workspace : item))
            : [workspace, ...current.workspaces.filter((item) => item.key !== workspace.key)]
        return {
          ...current,
          settings: {
            ...current.settings,
            recentWorkspaces: patch.recentWorkspaces,
            hiddenWorkspaces: patch.hiddenWorkspaces,
          },
          workspaces,
        }
      })
      return true
    },
    [],
  )
  const addLinkedWorktree = useCallback(
    async (workspacePath: string, row: LinkedGitWorktree) => {
      if (addingLinkedWorktree.current) return "busy" as const
      if (
        !mountedRef.current ||
        currentWorkspacePathRef.current !== workspacePath ||
        startupWorkspaceWarningRef.current ||
        settingsRecoveryRef.current ||
        isInstallingClientUpdate()
      ) {
        throw new Error("Cannot add a project in the current view")
      }
      addingLinkedWorktree.current = true
      try {
        const observedRevision = payloadRevisionRef.current
        const result = await addProjectWorktree(workspacePath, row)
        if (result.kind === "limitReached") return result.kind
        if (applyWorktreeRegistration(observedRevision, result.registration)) return result.kind

        // A newer broader payload won. Re-read only committed registration;
        // never bootstrap (which can recover or scan unrelated session files).
        for (let attempt = 0; attempt < 2 && mountedRef.current; attempt += 1) {
          const revision = payloadRevisionRef.current
          try {
            const latest = await readProjectWorktreeRegistration(row.path)
            if (applyWorktreeRegistration(revision, latest))
              return latest ? result.kind : ("removed" as const)
          } catch {
            break
          }
        }
        return "savedNeedsRefresh" as const
      } finally {
        addingLinkedWorktree.current = false
      }
    },
    [applyWorktreeRegistration, isInstallingClientUpdate],
  )

  const handleReconnectWorkspace = useCallback(
    async (workspace: WorkspaceSummary) => {
      if (!workspace.directoryMissing || reconnectWorkspaceInFlightRef.current || workspaceBusyKey)
        return
      const request = workspaceSelectionRequestRef.current
      const current = () =>
        mountedRef.current &&
        request === workspaceSelectionRequestRef.current &&
        currentWorkspacePathRef.current === workspace.path &&
        !startupWorkspaceWarningRef.current &&
        !settingsRecoveryRef.current &&
        !isInstallingClientUpdate()
      const canReconnect = () => {
        if (!current() || launchingRef.current) return false
        const platform = runtimePlatformRef.current
        if (
          tabsRef.current.some(
            (tab) =>
              tab.status === "running" && reconnectPathMatches(tab.cwd, workspace.path, platform),
          )
        ) {
          showError(t(lang, "workspaceReconnectRunning"))
          return false
        }
        return true
      }
      if (!canReconnect()) return
      reconnectWorkspaceInFlightRef.current = true
      setWorkspaceBusyKey(workspace.key)
      try {
        const destination = await open({
          directory: true,
          multiple: false,
          title: t(lang, "workspaceReconnect"),
        })
        if (typeof destination !== "string" || !current()) return
        const accepted = await confirm(
          t(lang, "workspaceReconnectConfirm").replace(/\{previous\}|\{destination\}/g, (token) =>
            token === "{previous}" ? workspace.path : destination,
          ),
          { title: t(lang, "workspaceReconnect"), kind: "warning" },
        )
        if (!accepted || !canReconnect()) return
        const revision = payloadRevisionRef.current
        const next = await reconnectWorkspace(workspace.path, destination)
        if (!mountedRef.current) return
        if (!current() || revision !== payloadRevisionRef.current) {
          if (!startupWorkspaceWarningRef.current && !settingsRecoveryRef.current)
            showNotice(t(lang, "workspaceReconnectRefresh"))
          return
        }
        applyPayload(next, destination)
        setSelectedSessionPath(null)
        setSearch("")
      } catch (error) {
        if (current()) showError(errorMessage(error, lang))
      } finally {
        reconnectWorkspaceInFlightRef.current = false
        if (mountedRef.current) setWorkspaceBusyKey((key) => (key === workspace.key ? null : key))
      }
    },
    [applyPayload, isInstallingClientUpdate, lang, showError, showNotice, workspaceBusyKey],
  )

  const prepareDroppedProjects = useCallback(
    (paths: string[]) => {
      const allowed = () =>
        mountedRef.current &&
        !startupWorkspaceWarningRef.current &&
        !settingsRecoveryRef.current &&
        !isInstallingClientUpdate()
      if (!allowed()) return
      // A later drop may supersede an earlier drop, but neither may take back
      // navigation that happened after the user released it.
      const workspaceSelection = () => {
        const previous = projectDropSelectionRef.current
        const request = workspaceSelectionRequestRef.current
        return previous?.request === request ? previous.workspace : request
      }
      const workspace = workspaceSelection()
      const session = sessionSelectionRequestRef.current
      const tab = tabSelectionRequestRef.current
      const discoveries = new Map(discoveredSessionsRef.current)
      const keepNewSessions = (next: BootstrapPayload) => {
        for (const [terminalId, discovered] of discoveredSessionsRef.current) {
          if (
            discoveries.get(terminalId) !== discovered &&
            next.workspaces.some((item) => item.key === discovered.projectKey) &&
            !next.sessions.some((item) => item.filePath === discovered.filePath)
          ) {
            next = mergeSessionIntoPayload(next, discovered, next.runtime.platform)
          }
        }
        return next
      }

      return async () => {
        if (!allowed()) return
        // Keep the original spelling. The backend validates directories and deduplicates aliases.
        const unique = [...new Set(paths.filter((path) => path.length > 0))]
        if (unique.length === 0) return
        const drop = ++projectDropRequestRef.current
        const revision = ++payloadRevisionRef.current
        // Enqueue the whole gesture before any later bootstrap command can interleave.
        const results = await Promise.allSettled(unique.map((path) => addWorkspace(path)))
        if (!mountedRef.current || drop !== projectDropRequestRef.current) return

        let last = results.length - 1
        while (last >= 0 && results[last].status !== "fulfilled") --last
        const added = results[last]
        const failure = results.find((result) => result.status === "rejected")
        if (added?.status === "fulfilled" && revision === payloadRevisionRef.current && allowed()) {
          const select =
            workspace === workspaceSelection() &&
            session === sessionSelectionRequestRef.current &&
            tab === tabSelectionRequestRef.current
          // The write's reply may predate a PTY event that already made a session visible.
          applyPayload(keepNewSessions(added.value), select ? unique[last] : undefined)
          if (select) {
            projectDropSelectionRef.current = {
              request: ++workspaceSelectionRequestRef.current,
              workspace,
            }
            setSelectedSessionPath(null)
            setSearch("")
          }
        } else {
          // A write may have succeeded even when its reply is obsolete or rejected.
          void refresh(keepNewSessions)
        }
        if (failure) showError(errorMessage(failure.reason, langRef.current))
      }
    },
    [applyPayload, isInstallingClientUpdate, refresh, showError],
  )
  const projectDropActive = useProjectFolderDrop(payload?.runtime.platform, prepareDroppedProjects)

  const resolveStartup = useCallback(
    async (action: "retry" | "continue") => {
      const warning = startupWorkspaceWarningRef.current
      if (!warning || startupWorkspaceBusyRef.current) return
      startupWorkspaceBusyRef.current = true
      setStartupWorkspaceBusy(true)
      setStartupWorkspaceError(null)
      const selectionRequest = ++workspaceSelectionRequestRef.current
      ++payloadRevisionRef.current
      try {
        const next = await resolveStartupWorkspace(warning.requestedPath, action)
        if (!mountedRef.current) return
        // An acknowledgement owns only this failed launch intent, not newer navigation.
        if (startupWorkspaceWarningRef.current?.requestedPath === warning.requestedPath) {
          acceptStartupWorkspaceWarning(next.startupWorkspaceWarning ?? null)
        }
        if (selectionRequest !== workspaceSelectionRequestRef.current) {
          void refresh()
          return
        }
        const selectRequested =
          action === "retry" &&
          !next.startupWorkspaceWarning &&
          selectionRequest === workspaceSelectionRequestRef.current
        applyPayload(next, selectRequested ? warning.requestedPath : undefined)
      } catch (error) {
        if (mountedRef.current && selectionRequest === workspaceSelectionRequestRef.current)
          setStartupWorkspaceError(errorMessage(error, lang))
      } finally {
        startupWorkspaceBusyRef.current = false
        if (mountedRef.current) setStartupWorkspaceBusy(false)
      }
    },
    [acceptStartupWorkspaceWarning, applyPayload, lang, refresh],
  )

  const reveal = useCallback(
    (path: string) => {
      void revealItemInDir(path).catch((error) => showError(errorMessage(error, lang)))
    },
    [lang, showError],
  )

  const transcriptOtherProfile = differentResumeProfile(
    ompConfig?.resumeProfileScope,
    transcriptSession?.filePath ?? null,
    payload?.runtime.platform ?? "",
  )

  const viewedResumeIdentity =
    !transcriptReadOnly &&
    !transcriptLoading &&
    !transcriptError &&
    transcript &&
    transcriptRequestedPath === transcript.session.filePath
      ? savedSessionIdentity(transcript.session)
      : undefined
  const resumeTranscriptIdentity =
    viewedResumeIdentity && resolveClosedSavedTab(viewedResumeIdentity, payload?.sessions ?? [])
      ? viewedResumeIdentity
      : undefined
  const resumeTranscriptKey = resumeTranscriptIdentity
    ? closedSessionKey(resumeTranscriptIdentity)
    : null
  const resumeTranscriptKeyRef = useRef(resumeTranscriptKey)
  useLayoutEffect(() => {
    resumeTranscriptKeyRef.current = resumeTranscriptKey
  }, [resumeTranscriptKey])

  const launchSession = useCallback(
    async (
      session?: SessionLaunchTarget,
      initialInput?: string,
      startupModel?: StartupModelSelection,
      resumeOverride?: StartupModelSelection,
      onStarted?: () => void,
      resumeIdentity?: SavedSessionIdentity & { copyWriteNonce?: string; fileStamp?: string },
    ) => {
      if (
        !payload ||
        startupWorkspaceWarningRef.current ||
        launchingRef.current ||
        isInstallingClientUpdate()
      )
        return
      const cwd = session?.cwd ?? selectedWorkspace?.path
      if (!cwd) {
        showError(t(lang, "requireProjectDir"))
        return
      }
      if (!payload.runtime.ompAvailable) {
        setSettingsOpenedAt(Date.now())
        showError(t(lang, "requireOmp"))
        return
      }
      if (
        startupModel &&
        (session || !launchPresetIsAvailable(ompConfig?.models ?? [], startupModel))
      ) {
        showError(t(lang, "projectLaunchPresetUnavailable"))
        return
      }
      const resumeModelSelector = resumeOverride?.selector
      const resumeEffort = resumeOverride?.thinkingLevel ?? null
      const explicitIdentityKey = resumeIdentity ? closedSessionKey(resumeIdentity) : null
      if (resumeOverride) {
        const otherProfile = differentResumeProfile(
          ompConfig?.resumeProfileScope,
          session?.filePath ?? null,
          payload.runtime.platform,
        )
        if (otherProfile) {
          showNotice(t(lang, "resumeOtherProfile").replace("{profile}", () => otherProfile))
          return
        }
        const viewed = savedSessionIdentity(session ?? null)
        if (
          !viewed ||
          !explicitIdentityKey ||
          closedSessionKey(viewed) !== explicitIdentityKey ||
          resumeTranscriptKeyRef.current !== explicitIdentityKey ||
          initialInput
        )
          return
        if (!explicitResumeModelAvailable(ompConfig, resumeOverride)) return
      }
      if (session && !resumeIdentity?.copyWriteNonce && !resumeIdentity?.fileStamp) {
        const platform = payload.runtime.platform
        const existing = (resumeModelSelector === undefined ? tabs : tabsRef.current).find(
          (tab) =>
            tab.status === "running" &&
            (resumeIdentity
              ? closedSavedTab(tab)?.createdAt === resumeIdentity.createdAt &&
                tab.sessionId === session.id &&
                tab.sessionPath === session.filePath &&
                tab.savedSessionIdentity?.cwd === resumeIdentity.cwd
              : tabMatchesSession(tab, session, platform)),
        )
        if (existing) {
          if (resumeModelSelector !== undefined) {
            showNotice(t(lang, "transcriptResumeModelAlreadyRunning"))
            return
          }
          focusTab(existing.id)
          if (initialInput) await queueInitialInput(existing.id, initialInput)
          return true
        }
      }
      if (
        payload.workspaces.some(
          (workspace) =>
            workspace.directoryMissing &&
            reconnectPathMatches(workspace.path, cwd, payload.runtime.platform),
        )
      ) {
        showError(t(lang, "workspaceFolderMissingError"))
        return
      }
      const launchKey = session?.id ?? "new"
      launchingRef.current = true
      setLaunching(launchKey)
      const tabSelectionRequest = tabSelectionRequestRef.current
      const workspaceSelectionRequest = workspaceSelectionRequestRef.current
      const reopenFocusOrigin = resumeIdentity ? document.activeElement : null
      const pendingDiscovery = Symbol()
      pendingLaunchDiscoveriesRef.current.set(pendingDiscovery, {
        freshSession: !session,
        startupModel,
        terminalId: null,
        workspaceSelectionRequest: workspaceSelectionRequestRef.current,
        superseded: false,
      })
      try {
        // An explicit model uses a fresh process, never a saved-session lease.
        const started = startupModel
          ? await startTerminal(cwd, null, 120, 36, null, false, startupModel)
          : await runWithSessionLeaseReclaim(
              lang,
              "reclaimSessionLeaseConfirm",
              async (forceSessionLease): Promise<TerminalStarted | null> => {
                if (forceSessionLease && resumeOverride && resumeIdentity) {
                  const canRetry = () =>
                    mountedRef.current &&
                    resumeTranscriptKeyRef.current === explicitIdentityKey &&
                    !startupWorkspaceWarningRef.current &&
                    !isInstallingClientUpdate() &&
                    !tabsRef.current.some(
                      (tab) =>
                        tab.status === "running" &&
                        session &&
                        tabMatchesSession(tab, session, payload.runtime.platform),
                    )
                  const rejectRetry = () => {
                    showError(t(lang, "transcriptResumeSelectionChanged"))
                    return null
                  }
                  if (!canRetry()) return rejectRetry()
                  // The confirmation may outlive the selected journal or OMP configuration.
                  // Do not change lease ownership until both were reread against that request.
                  const fresh = await loadBootstrap()
                  if (!canRetry() || !resolveClosedSavedTab(resumeIdentity, fresh.sessions))
                    return rejectRetry()
                  if (
                    !fresh.runtime.ompAvailable ||
                    fresh.runtime.ompVersion !== payload.runtime.ompVersion ||
                    fresh.runtime.ompExecutable !== payload.runtime.ompExecutable ||
                    fresh.runtime.platform !== payload.runtime.platform
                  )
                    return rejectRetry()
                  const snapshot = await loadOmpConfig(fresh.runtime)
                  const priorScope = ompConfig?.resumeProfileScope
                  const currentScope = snapshot.resumeProfileScope
                  if (
                    !canRetry() ||
                    !priorScope ||
                    !currentScope ||
                    currentScope.profilesRoot !== priorScope.profilesRoot ||
                    currentScope.catalogProfile !== priorScope.catalogProfile ||
                    differentResumeProfile(
                      currentScope,
                      resumeIdentity.filePath,
                      fresh.runtime.platform,
                    ) ||
                    snapshot.warnings.some((warning) => warning.source === "models") ||
                    !explicitResumeModelAvailable(snapshot, resumeOverride)
                  )
                    return rejectRetry()
                }
                return resumeModelSelector !== undefined || resumeIdentity
                  ? startTerminal(
                      cwd,
                      session?.filePath ?? null,
                      120,
                      36,
                      null,
                      forceSessionLease,
                      null,
                      resumeOverride,
                      resumeIdentity && {
                        id: resumeIdentity.id,
                        cwd: resumeIdentity.cwd,
                        createdAt: resumeIdentity.createdAt,
                        ...(resumeIdentity.copyWriteNonce && {
                          copyWriteNonce: resumeIdentity.copyWriteNonce,
                        }),
                        ...(resumeIdentity.fileStamp && { fileStamp: resumeIdentity.fileStamp }),
                      },
                    )
                  : startTerminal(cwd, session?.filePath ?? null, 120, 36, null, forceSessionLease)
              },
            )
        if (!started) return
        onStarted?.()
        forgetEndedRuntimeTerminal(endedRuntimeTerminalIdsRef.current, started.terminalId)
        const discoveredSession = discoveredSessionsRef.current.get(started.terminalId) ?? null
        const binding = discoveredSession?.selectorBinding
        // The watcher can rebind a resumed PTY before startTerminal returns.
        const runtimeSession =
          binding === "handoff" ? discoveredSession : (session ?? discoveredSession)
        const retainedTitleIdentity = replacedTabTitleIdentity(
          savedSessionIdentity(session ?? null),
          binding === "handoff" && discoveredSession
            ? { ...discoveredSession, ...discoveredSession.titleIdentity }
            : null,
          payload.runtime.platform,
        )
        const titleSession = retainedTitleIdentity ? session : runtimeSession
        const requestedResume =
          resumeOverride &&
          (started.scopedSelection || resumeEffort !== null) &&
          (!binding || binding === "restored")
        const restoring = !!(
          (!binding || binding === "restored") &&
          (requestedResume ||
            (started.scopedSelection && runtimeSession) ||
            binding === "restored" ||
            runtimeSession?.selectionTruncated ||
            started.restoringSelection ||
            // A plain resume may silently substitute the saved model. A subsequent
            // effort receipt proves only effort, not the model to cycle against.
            (resumeModelSelector === undefined && runtimeSession?.historicalRetryEffort))
        )
        const scoped = restoring || (started.scopedSelection && !session)
        const selectorSession = scoped ? null : runtimeSession
        const defaultSelector =
          ompConfig?.roles.find((role) => role.role === "default")?.selector ?? ""
        const initialSelector = sessionModelSelection(
          ompConfig?.models.filter((model) => (model.kind ?? "chat") === "chat") ?? [],
          resumeModelSelector ??
            selectorSession?.model ??
            (startupModel || scoped ? "" : defaultSelector),
        )
        const initialConfiguredThinking =
          initialSelector.thinking ??
          selectorSession?.configuredThinkingLevel ??
          selectorSession?.thinkingLevel ??
          (startupModel || scoped ? null : ompConfig?.defaultThinkingLevel) ??
          null
        const initialThinking = selectorSession?.thinkingLevel ?? initialConfiguredThinking
        const approval = readStartedApproval(started)
        const startupSaved = savedSessionIdentity(runtimeSession)
        const startupTab: TerminalTab = {
          id: started.terminalId,
          ...approval,
          titleBinding: tabTitleBinding(
            startupSaved,
            startupSaved &&
              discoveredSession &&
              sameProjectSessionIdentity(startupSaved, discoveredSession)
              ? discoveredSession.titleIdentity
              : undefined,
            approval.toolApprovalScope,
            started.cwd,
            discoveredSession?.titleUnavailable,
          ),
          label:
            titleSession?.title ??
            `${lang === "en" ? "New" : lang === "zh" ? "新建" : "Новая"} · ${
              selectedWorkspace?.name ?? "OMP"
            }`,
          pinnedTitle: titleSession?.pinnedTitle ?? null,
          retainedTitleIdentity,
          cwd: started.cwd,
          processId: started.processId,
          effortBridge: started.effortBridge,
          sessionId: runtimeSession?.id ?? null,
          sessionPath: runtimeSession?.filePath ?? null,
          savedSessionIdentity: startupSaved,
          preserveFocusOnAttach:
            resumeIdentity !== undefined &&
            document.activeElement !== reopenFocusOrigin &&
            document.activeElement !== document.body,
          status: "running",
          activity: "idle",
          exitCode: null,
          kind: "agent",
          switching: false,
          switchRecovery: null,
          currentModel: requestedResume ? undefined : initialSelector.base || undefined,
          requiresLiveSelection: restoring,
          selection: requestedResume
            ? { phase: "requested", requested: resumeOverride }
            : restoring && runtimeSession
              ? savedSelection(runtimeSession)
              : !scoped
                ? undefined
                : binding
                  ? { phase: binding === "fresh" ? "fresh" : "bound" }
                  : startupModel
                    ? { phase: "requested", requested: startupModel }
                    : { phase: "waiting" },
          requestedStartupModel: startupModel,
          resumeModelUnconfirmed:
            resumeModelSelector === undefined
              ? undefined
              : !earlyRuntimeRef.current.get(started.terminalId)?.currentModel,
          currentModelRole: null,
          resumeThinkingUnconfirmed: selectorSession?.historicalRetryEffort,
          currentThinking:
            selectorSession?.thinkingReset || selectorSession?.historicalRetryEffort
              ? null
              : initialThinking,
          currentThinkingConfigured:
            selectorSession?.thinkingReset || selectorSession?.historicalRetryEffort
              ? null
              : initialConfiguredThinking,
          currentThinkingReset: selectorSession?.thinkingReset,
          primaryProviderPinned: runtimeSession?.primaryProviderPinned ?? false,
          primaryProviderPinPending: false,
          success: null,
        }
        // Match a published handoff before applying any live evidence for the new scope.
        const tab = binding === "handoff" ? clearSessionSelection(startupTab, "bound") : startupTab
        if (initialInput) pendingInitialInputRef.current.set(tab.id, initialInput)
        const discovery = pendingLaunchDiscoveriesRef.current.get(pendingDiscovery)
        if (discovery)
          pendingLaunchDiscoveriesRef.current.set(pendingDiscovery, {
            ...discovery,
            terminalId: tab.id,
          })
        const earlyState = earlyRuntimeRef.current.get(tab.id)
        const { startupPresetAttested, startupPresetAutoSeen, ...early } = earlyState ?? {}
        const earlyProof =
          earlyState?.selection?.through !== undefined &&
          earlyState.selection.scope === tab.toolApprovalScope
        const earlyRuntime =
          (restoring || tab.resumeThinkingUnconfirmed) && !earlyProof
            ? {
                activity: earlyState?.activity,
                completedResponseVersion: earlyState?.completedResponseVersion,
              }
            : early
        const pendingSelection = earlySelectionRef.current.get(tab.id)
        const initial =
          pendingSelection &&
          !(pendingSelection.kind === "restored" && earlyProof && earlyState.currentModel)
            ? applySessionSelection(tab, pendingSelection)
            : tab
        // The fresh snapshot may arrive before the start ACK, followed by a
        // newer effort-only journal receipt. Keep its actual model proof only
        // if the snapshot was accepted for this tab and every later selector
        // receipt is a matching, newer effort observation in its lineage.
        const snapshotEvidence = initial.selection?.modelEvidence
        const keepSnapshotEvidence =
          pendingSelection?.kind === "snapshot" &&
          initial !== tab &&
          initial.selection?.phase === "bound" &&
          snapshotEvidence?.selector === initial.currentModel &&
          snapshotEvidence?.scope === initial.toolApprovalScope &&
          snapshotEvidence?.generation === 0 &&
          earlyProof &&
          earlyState.selection?.phase === "bound" &&
          !earlyState.selection.modelEvidence &&
          earlyState.selection.scope === snapshotEvidence.scope &&
          (earlyState.selection.generation ?? 0) === 0 &&
          pendingSelection.effortOnlyThrough === earlyState.selection.through &&
          earlyState.selection.through !== undefined &&
          earlyState.selection.through > pendingSelection.through &&
          (earlyState.currentModel == null ||
            earlyState.currentModel === snapshotEvidence.selector) &&
          earlyState.currentModelRole !== "fallback"
            ? snapshotEvidence
            : undefined
        const publishedTab = settleProjectPresetRequest({
          ...initial,
          ...Object.fromEntries(
            Object.entries(earlyRuntime).filter(([, value]) => value !== undefined),
          ),
          ...(earlyProof && earlyState.selection && !earlyState.selection.generation
            ? {
                selection: selectionAfterReceipt(
                  initial.selection,
                  keepSnapshotEvidence
                    ? { ...earlyState.selection, modelEvidence: keepSnapshotEvidence }
                    : earlyState.selection,
                  earlyState.currentModel,
                  earlyState.currentThinking != null ||
                    earlyState.currentThinkingConfigured != null ||
                    !!earlyState.currentThinkingReset,
                ),
              }
            : {}),
          requestedStartupModel: startupPresetAttested ? undefined : tab.requestedStartupModel,
          startupPresetAutoSeen: startupPresetAttested ? undefined : startupPresetAutoSeen,
        })
        if (resumeModelSelector !== undefined) {
          // A receipt can arrive after this ACK but before React publishes the tab.
          const { id, status, toolApprovalScope, selection, requiresLiveSelection } = publishedTab
          explicitResumeSelectorsRef.current.set(id, {
            prepared: { id, status, toolApprovalScope, selection, requiresLiveSelection },
          })
        }
        if (publishedTab.currentModel && !publishedTab.resumeModelUnconfirmed)
          runtimeModelsRef.current.set(tab.id, {
            currentModel: publishedTab.currentModel,
            currentModelRole: publishedTab.currentModelRole,
          })
        unpublishedTerminalIdsRef.current.add(tab.id)
        setTabs((current) => [...current, publishedTab])
        // Publish the new terminal without taking back a newer explicit tab choice.
        if (
          tabSelectionRequest === tabSelectionRequestRef.current &&
          (!resumeIdentity || workspaceSelectionRequest === workspaceSelectionRequestRef.current)
        )
          setActiveTabId(tab.id)
        return true
      } catch (error) {
        showError(
          backendErrorCode(error) === "reopen_session_unavailable"
            ? t(lang, "reopenClosedSessionUnavailable")
            : errorMessage(error, lang),
        )
      } finally {
        if (pendingLaunchDiscoveriesRef.current.get(pendingDiscovery)?.terminalId === null)
          pendingLaunchDiscoveriesRef.current.delete(pendingDiscovery)
        earlyRuntimeRef.current.clear()
        earlySelectionRef.current.clear()
        launchingRef.current = false
        setLaunching(null)
      }
    },
    [
      focusTab,
      lang,
      isInstallingClientUpdate,
      ompConfig,
      payload,
      queueInitialInput,
      readStartedApproval,
      selectedWorkspace,
      setActiveTabId,
      showError,
      showNotice,
      tabs,
    ],
  )

  const saveProjectPreset = useCallback(
    async (
      workspace: WorkspaceSummary,
      previous: WorkspaceLaunchPreset | null,
      preset: WorkspaceLaunchPreset | null,
    ) => {
      if (currentWorkspacePathRef.current !== workspace.path) return false
      const selectionRequest = workspaceSelectionRequestRef.current
      const revision = ++payloadRevisionRef.current
      try {
        const result = await saveSettingsBundle({
          update: {
            workspaceLaunchPreset: {
              workspacePath: workspace.path,
              workspaceKey: workspace.key,
              previous,
              preset,
            },
          },
          ompConfig: null,
        })
        if (revision === payloadRevisionRef.current) applyPayload(result.bootstrap)
        else void refresh()
        if (
          preset &&
          mountedRef.current &&
          currentWorkspacePathRef.current === workspace.path &&
          workspaceSelectionRequestRef.current === selectionRequest &&
          result.bootstrap.workspaces.some(
            (candidate) => candidate.key === workspace.key && candidate.path === workspace.path,
          )
        ) {
          setSelectedPreset({ workspaceKey: workspace.key, preset })
        }
        return true
      } catch (error) {
        showError(errorMessage(error, lang))
        return false
      }
    },
    [applyPayload, lang, refresh, showError],
  )

  const reopenClosedSavedTab = useCallback(
    async (record: RecentlyClosedTab) => {
      if (
        !recentlyClosedTabs.includes(record) ||
        !payload?.runtime.ompAvailable ||
        startupWorkspaceWarningRef.current ||
        launchingRef.current ||
        reopeningClosedTabRef.current ||
        closingSavedTerminalIds.current.size > 0 ||
        isInstallingClientUpdate()
      )
        return
      const target = record.identity
      const session = resolveClosedSavedTab(target, payload.sessions)
      if (!session) {
        showError(t(lang, "reopenClosedSessionUnavailable"))
        return
      }
      setRecentlyClosedOpen(false)
      reopeningClosedTabRef.current = true
      try {
        if (await launchSession(session, undefined, undefined, undefined, undefined, target)) {
          setRecentlyClosedTabs((current) => current.filter((entry) => entry !== record))
        }
      } finally {
        reopeningClosedTabRef.current = false
      }
    },
    [isInstallingClientUpdate, lang, recentlyClosedTabs, launchSession, payload, showError],
  )

  const copyProjectPreset = useCallback(
    async (
      source: WorkspaceSummary,
      destination: WorkspaceSummary,
      preset: WorkspaceLaunchPreset,
    ) => {
      if (currentWorkspacePathRef.current !== source.path) return false
      try {
        const copied = await copyWorkspaceLaunchPreset({
          sourcePath: source.path,
          sourceKey: source.key,
          destinationPath: destination.path,
          destinationKey: destination.key,
          preset,
        })
        setPayload((current) => {
          if (
            !current?.workspaces.some(
              (workspace) =>
                workspace.key === destination.key &&
                workspace.path === destination.path &&
                workspace.pinned,
            )
          )
            return current
          const presets = current.settings.workspaceLaunchPresets ?? {}
          const existing = presets[destination.key] ?? []
          if (existing.length >= 8 || existing.some((item) => item.name === copied.name))
            return current
          return {
            ...current,
            settings: {
              ...current.settings,
              workspaceLaunchPresets: { ...presets, [destination.key]: [...existing, copied] },
            },
          }
        })
        showNotice(t(lang, "projectLaunchPresetCopied"))
        return true
      } catch (error) {
        showError(errorMessage(error, lang))
        return false
      }
    },
    [lang, showError, showNotice],
  )

  const savedWorkSessions = useMemo(() => {
    if (!payload) return []
    const availableProjects = new Set(
      payload.workspaces
        .filter((workspace) => !workspace.directoryMissing)
        .map((workspace) => workspace.key),
    )
    return payload.sessions.filter((session) => availableProjects.has(session.projectKey))
  }, [payload])

  const openSavedWorkSession = useCallback(
    (target: SavedWorkTab) => {
      if (
        closingSavedTerminalIds.current.size > 0 ||
        launchingRef.current ||
        isInstallingClientUpdate()
      )
        return
      const session = resolveClosedSavedTab(target, savedWorkSessions)
      if (!session) {
        showError(t(lang, "savedWorkTabsMissing"))
        return
      }
      const action = savedWorkTabAction(target, tabsRef.current)
      if (action.kind === "focus") focusTerminal(action.terminalId)
      else if (action.kind === "resume")
        void launchSession(session, undefined, undefined, undefined, undefined, target)
    },
    [focusTerminal, isInstallingClientUpdate, lang, launchSession, savedWorkSessions, showError],
  )

  const openAndRereadSession = useCallback(
    async (session: SessionSummary) => {
      if (
        payload &&
        tabsRef.current.some(
          (tab) =>
            tab.status === "running" &&
            tabMatchesSession(tab, session, payload.runtime.platform) &&
            (restartingTerminalIdsRef.current.has(tab.id) || tab.primaryProviderPinPending),
        )
      ) {
        showNotice(t(lang, "transcriptRereadRestartPending"))
        return
      }
      const prompt = `${t(lang, "transcriptRereadPrompt").replace(
        "{path}",
        () => session.filePath,
      )}\r`
      // This navigation owns the current reader, not one opened while launch/input is pending.
      closeTranscript()
      await launchSession(session, prompt)
    },
    [closeTranscript, lang, launchSession, payload, showNotice],
  )

  const launchUpdate = useCallback(async () => {
    if (!payload?.runtime.ompAvailable || launchingRef.current || isInstallingClientUpdate()) return
    if (!selectedWorkspace?.path) {
      showError(t(lang, "requireProjectDir"))
      return
    }
    const sourceTab =
      tabs.find((tab) => tab.id === updateSourceTerminalId && tab.status === "running") ??
      tabs.find((tab) => tab.status === "running" && tab.kind === "agent") ??
      null
    pendingUpdateRestartRef.current = null
    launchingRef.current = true
    setLaunching("update")
    try {
      const started = await startTerminal(selectedWorkspace.path, null, 120, 36, ["update"])
      forgetEndedRuntimeTerminal(endedRuntimeTerminalIdsRef.current, started.terminalId)
      pendingUpdateRestartRef.current = {
        updateTerminalId: started.terminalId,
        sourceTab,
      }
      const tab: TerminalTab = {
        id: started.terminalId,
        label: t(lang, "updateTabTitle"),
        pinnedTitle: null,
        cwd: started.cwd,
        processId: started.processId,
        sessionId: null,
        sessionPath: null,
        status: "running",
        activity: "thinking",
        exitCode: null,
        success: null,
        kind: "utility",
        switching: false,
        switchRecovery: null,
        primaryProviderPinned: false,
        primaryProviderPinPending: false,
      }
      unpublishedTerminalIdsRef.current.add(tab.id)
      setTabs((current) => [...current, tab])
      setActiveTabId(tab.id)
    } catch (error) {
      showError(errorMessage(error, lang))
    } finally {
      launchingRef.current = false
      setLaunching(null)
    }
  }, [
    isInstallingClientUpdate,
    lang,
    payload?.runtime.ompAvailable,
    selectedWorkspace?.path,
    setActiveTabId,
    showError,
    tabs,
    updateSourceTerminalId,
  ])

  const openCodexImport = useCallback(() => {
    if (codexOpen) return
    setCodexFailures({})
    setCodexSessions([])
    setCodexSelected({})
    setRailAutoOpen(true)
    setCodexOpen(true)
    setCodexLoading(true)
    setImportMode("skip")
  }, [codexOpen])

  useEffect(() => {
    if (!codexOpen) return
    let cancelled = false
    // Discovery belongs to this opening, not a later dialog or its selection.
    void listCodexSessions()
      .then(
        (sessions) => {
          if (!cancelled) setCodexSessions(sessions)
        },
        (error) => {
          if (!cancelled) showError(errorMessage(error, langRef.current))
        },
      )
      .finally(() => {
        if (!cancelled) setCodexLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [codexOpen, showError])

  const importCodexSelected = useCallback(async () => {
    if (!selectedWorkspace?.path) {
      showError(t(lang, "requireProjectDir"))
      return
    }
    const selected = codexSessions.filter((session) => codexSelected[session.filePath])
    if (selected.length === 0) return
    const view = codexViewRef.current
    const targetPath = selectedWorkspace.path
    const currentView = () =>
      codexViewRef.current === view &&
      codexContextRef.current.open &&
      codexContextRef.current.path === targetPath
    setCodexFailures((current) => {
      const next = { ...current }
      for (const session of selected) delete next[session.filePath]
      return next
    })
    setImportTargetPath(targetPath)
    setImporting(true)
    try {
      const result = await importSessions(
        selected.map((session) => ({
          path: session.filePath,
          targetCwd: targetPath,
          mode: importMode,
        })),
      )
      if (result.bootstrap) applyPayload(result.bootstrap)
      const failures = result.items.filter((item) => item.status === "failed")
      const completed = result.items.filter((item) => item.status !== "failed")
      if (currentView() && completed.length > 0) {
        setCodexSelected((current) => {
          const next = { ...current }
          for (const item of completed) delete next[item.sourcePath]
          return next
        })
      }
      showNotice(summarizeImport(result.items, lang))
      if (failures.length > 0) {
        if (currentView()) {
          setCodexFailures((current) => ({
            ...current,
            ...Object.fromEntries(
              failures.map((item) => {
                const message = importFailureMessage(item, lang) || t(lang, "importItemFailed")
                return [
                  item.sourcePath,
                  message.slice(0, 2048) + (message.length > 2048 ? "…" : ""),
                ]
              }),
            ),
          }))
        }
        showError(failures.map((item) => importFailureMessage(item, lang)).join("\n"))
      } else if (currentView()) {
        setCodexOpen(false)
      }
      if (result.refreshError) {
        showError(errorMessage(result.refreshError, lang, { includeDetails: true }))
      }
    } catch (error) {
      showError(errorMessage(error, lang))
    } finally {
      setImporting(false)
      setImportTargetPath(null)
    }
  }, [
    applyPayload,
    codexSelected,
    codexSessions,
    importMode,
    lang,
    selectedWorkspace?.path,
    showError,
    showNotice,
  ])

  const importOmpFile = useCallback(async () => {
    if (!selectedWorkspace?.path) {
      showError(t(lang, "requireProjectDir"))
      return
    }
    setRailAutoOpen(true)
    setOmpFilePickerOpen(true)
    try {
      const selected = await open({
        directory: false,
        multiple: false,
        filters: [{ name: "Session", extensions: ["jsonl"] }],
        title: t(lang, "importSession"),
      })
      if (typeof selected !== "string") return
      setImportMode("skip")
      setPendingOmpImportPath(selected)
    } catch (error) {
      showError(errorMessage(error, lang))
    } finally {
      setOmpFilePickerOpen(false)
    }
  }, [lang, selectedWorkspace?.path, showError])

  const importPendingOmp = useCallback(async () => {
    if (!pendingOmpImportPath || !selectedWorkspace?.path) return
    const targetPath = selectedWorkspace.path
    setImportTargetPath(targetPath)
    setImporting(true)
    try {
      const result = await importSessions([
        {
          path: pendingOmpImportPath,
          targetCwd: targetPath,
          mode: importMode,
        },
      ])
      if (result.bootstrap) applyPayload(result.bootstrap)
      const failure = result.items.find((item) => item.status === "failed")
      showNotice(summarizeImport(result.items, lang))
      if (failure) {
        showError(importFailureMessage(failure, lang))
      } else {
        setPendingOmpImportPath(null)
      }
      if (result.refreshError) {
        showError(errorMessage(result.refreshError, lang, { includeDetails: true }))
      }
    } catch (error) {
      showError(errorMessage(error, lang))
    } finally {
      setImporting(false)
      setImportTargetPath(null)
    }
  }, [
    applyPayload,
    importMode,
    lang,
    pendingOmpImportPath,
    selectedWorkspace?.path,
    showError,
    showNotice,
  ])

  const switchTerminalRuntime = useCallback(
    async (terminalId: string, model: string, thinking: string | null) => {
      const tab = tabs.find((candidate) => candidate.id === terminalId)
      if (
        !tab ||
        !ompConfig ||
        tab.selection?.phase === "changing" ||
        tab.kind !== "agent" ||
        tab.status !== "running" ||
        differentResumeProfile(
          ompConfig?.resumeProfileScope,
          tab.sessionPath,
          payload?.runtime.platform ?? "",
        ) ||
        tab.switching ||
        tab.switchRecovery
      ) {
        return
      }
      const targetModel = catalogModelForSelector(
        ompConfig?.models.filter((candidate) => (candidate.kind ?? "chat") === "chat") ?? [],
        model,
        model,
      )

      const initialDiscovery = discoveredSessionsRef.current.get(terminalId)
      const generation = tab.selection?.generation ?? 0
      const source = sessionControlSelection(tab, ompConfig)
      if (
        initialDiscovery?.changing ||
        (initialDiscovery?.selectorGeneration ?? generation) !== generation ||
        (thinking !== null &&
          (source.thinkingUnconfirmed ||
            !source.sourceModel ||
            hasPendingResumeSelector(
              tab,
              explicitResumeSelectorsRef.current.get(tab.id)?.observed,
            )))
      )
        return
      const sameBinding = (candidate: TerminalTab) =>
        candidate.sessionId === tab.sessionId &&
        candidate.sessionPath === tab.sessionPath &&
        candidate.toolApprovalScope === tab.toolApprovalScope &&
        candidate.selection?.phase !== "changing"
      setTabs((current) =>
        current.map((candidate) =>
          candidate.id === terminalId ? { ...candidate, switching: true } : candidate,
        ),
      )
      try {
        const runtime = await switchTerminal(
          terminalId,
          model,
          thinking,
          thinkingOptionsForModel(targetModel),
          source.sourceModel,
          source.sourceThinking,
          source.sourceConfigured,
          !source.awaitingLiveSelection && !!tab.currentThinkingReset,
          tab.toolApprovalScope,
          generation,
        )
        const announced = discoveredSessionsRef.current.get(terminalId)
        const latest = tabsRef.current.find((candidate) => candidate.id === terminalId)
        // A fresh tab can bind its first file while Rust is already verifying
        // the switch against that file. A speculative fresh response has no path.
        const firstVerifiedSwitch =
          tab.sessionPath === null &&
          runtime.sessionPath !== undefined &&
          runtime.verifiedThrough !== undefined
            ? { path: runtime.sessionPath, through: runtime.verifiedThrough }
            : undefined
        const firstConfirmedBinding =
          firstVerifiedSwitch &&
          announced &&
          (announced.selectorBinding === "fresh" ||
            (!tab.selection && !announced.selectorBinding)) &&
          announced.filePath === firstVerifiedSwitch.path &&
          announced.runtimeSnapshotEnd !== undefined &&
          announced.runtimeSnapshotEnd <= firstVerifiedSwitch.through
            ? announced
            : null
        const hasCurrentBinding = (candidate: TerminalTab) =>
          sameBinding(candidate) ||
          (firstConfirmedBinding !== null &&
            candidate.selection?.phase !== "changing" &&
            candidate.toolApprovalScope === firstConfirmedBinding.selectorScope &&
            candidate.sessionId === firstConfirmedBinding.id &&
            candidate.sessionPath === firstConfirmedBinding.filePath)
        const superseded =
          runtime.terminalId !== terminalId ||
          !latest ||
          !hasCurrentBinding(latest) ||
          announced?.changing ||
          (announced?.selectorGeneration ?? latest.selection?.generation ?? 0) !== generation ||
          (latest.selection?.phase === "temporary" && tab.selection?.phase !== "temporary") ||
          (announced?.selectorScope !== undefined &&
            announced.selectorScope !== tab.toolApprovalScope &&
            !firstConfirmedBinding) ||
          (runtime.sessionPath !== undefined &&
            latest.sessionPath !== null &&
            runtime.sessionPath !== latest.sessionPath) ||
          (runtime.verifiedThrough !== undefined &&
            announced?.selectorThrough !== undefined &&
            announced.selectorThrough > runtime.verifiedThrough) ||
          (!firstConfirmedBinding &&
            announced &&
            announced !== initialDiscovery &&
            (announced.id !== tab.sessionId || announced.filePath !== tab.sessionPath))
        const tentative =
          !!tab.selection &&
          (runtime.sessionPath === undefined || runtime.verifiedThrough === undefined)
        if (!superseded && !tentative) {
          runtimeModelsRef.current.set(terminalId, {
            currentModel: runtime.model,
            currentModelRole: runtime.modelRole,
            firstVerifiedSwitch,
          })
        }
        setTabs((current) =>
          current.map((candidate) => {
            if (candidate.id !== terminalId) return candidate
            if (
              superseded ||
              !hasCurrentBinding(candidate) ||
              (candidate.selection?.generation ?? 0) !== generation ||
              (candidate.selection?.phase === "temporary" &&
                tab.selection?.phase !== "temporary") ||
              (runtime.verifiedThrough !== undefined &&
                candidate.selection?.through !== undefined &&
                candidate.selection.through > runtime.verifiedThrough)
            )
              return { ...candidate, switching: false }
            if (tentative)
              return {
                ...candidate,
                switching: false,
                requestedStartupModel: undefined,
                startupPresetAutoSeen: undefined,
                selection: {
                  phase: "requested" as const,
                  requested: { selector: runtime.model, thinkingLevel: null },
                },
              }
            // The Rust switch only waits for a new model record when the
            // requested model differs from its command source. A verified
            // effort-only response can retain, but cannot create, model proof.
            const previousEvidence = candidate.selection?.modelEvidence
            const modelEvidence =
              runtime.sessionPath === candidate.sessionPath &&
              runtime.modelRole !== "fallback" &&
              runtime.model.toLowerCase() === model.toLowerCase() &&
              (source.sourceModel?.toLowerCase() !== model.toLowerCase() ||
                (previousEvidence?.selector === runtime.model &&
                  previousEvidence.scope === candidate.toolApprovalScope &&
                  previousEvidence.generation === generation))
                ? stampedModelEvidence(
                    runtime.model,
                    candidate.toolApprovalScope,
                    runtime.verifiedThrough,
                    generation,
                  )
                : undefined
            return {
              ...candidate,
              switching: false,
              switchRecovery: null,
              selection: candidate.selection && {
                phase: "bound" as const,
                generation,
                through: runtime.verifiedThrough,
                ...(modelEvidence ? { modelEvidence } : {}),
              },
              requestedStartupModel: undefined,
              startupPresetAutoSeen: undefined,
              currentModel: runtime.model,
              resumeModelUnconfirmed:
                candidate.resumeModelUnconfirmed === undefined ? undefined : false,
              currentModelRole: runtime.modelRole,
              currentThinking: runtime.thinkingLevel,
              currentThinkingConfigured: runtime.configuredThinkingLevel,
              resumeThinkingUnconfirmed:
                candidate.resumeThinkingUnconfirmed &&
                runtime.configuredThinkingLevel == null &&
                runtime.thinkingLevel == null,
              currentThinkingReset: runtime.thinkingReset,
              firstVerifiedSwitch,
            }
          }),
        )
        if (!superseded) void refresh()
      } catch (error) {
        const recovery = switchInputRecoveryDetails(error)
        setTabs((current) =>
          current.map((candidate) =>
            candidate.id === terminalId && candidate.status === "running"
              ? { ...candidate, switching: false, switchRecovery: recovery }
              : candidate,
          ),
        )
        if (!recovery) showError(errorMessage(error, lang))
      }
    },
    [lang, ompConfig, payload?.runtime.platform, refresh, showError, tabs],
  )

  const sendRecoveredSwitchInput = useCallback(
    async (terminalId: string) => {
      const tab = tabsRef.current.find((candidate) => candidate.id === terminalId)
      const recovery = tab?.switchRecovery
      if (!recovery || recovery.state !== "pending") return
      const sessionRequest = sessionSelectionRequestRef.current
      const workspaceRequest = workspaceSelectionRequestRef.current
      let accepted: boolean
      try {
        accepted = await confirm(
          t(lang, "switchRecoverySendConfirm").replace("{count}", String(recovery.byteCount)),
          { title: t(lang, "switchRecoveryTitle"), kind: "warning" },
        )
      } catch (error) {
        showError(errorMessage(error, lang))
        return
      }
      if (!accepted) return

      setTabs((current) =>
        current.map((candidate) =>
          candidate.id === terminalId && candidate.switchRecovery?.token === recovery.token
            ? {
                ...candidate,
                switchRecovery: { ...candidate.switchRecovery, state: "sending" },
              }
            : candidate,
        ),
      )
      try {
        await sendSwitchInputRecovery(terminalId, recovery.generation, recovery.token)
        setTabs((current) =>
          current.map((candidate) =>
            candidate.id === terminalId ? { ...candidate, switchRecovery: null } : candidate,
          ),
        )
        if (
          mountedRef.current &&
          !launchingRef.current &&
          unpublishedTerminalIdsRef.current.size === 0 &&
          !endedRuntimeTerminalIdsRef.current.includes(terminalId) &&
          activeTabIdRef.current === terminalId &&
          sessionSelectionRequestRef.current === sessionRequest &&
          workspaceSelectionRequestRef.current === workspaceRequest &&
          tabsRef.current.some((candidate) => candidate.id === terminalId)
        ) {
          focusTerminal(terminalId)
        }
      } catch (error) {
        const currentRecovery = switchInputRecoveryDetails(error)
        setTabs((current) =>
          current.map((candidate) =>
            candidate.id === terminalId && candidate.switchRecovery?.token === recovery.token
              ? {
                  ...candidate,
                  // A generic failure may follow an uncertain PTY write. Never offer a second send.
                  switchRecovery: currentRecovery ?? {
                    ...candidate.switchRecovery,
                    state: "failedSend",
                  },
                }
              : candidate,
          ),
        )
        showError(errorMessage(error, lang))
      }
    },
    [focusTerminal, lang, showError],
  )

  const discardRecoveredSwitchInput = useCallback(
    async (terminalId: string) => {
      const tab = tabsRef.current.find((candidate) => candidate.id === terminalId)
      const recovery = tab?.switchRecovery
      if (!recovery || recovery.state === "sending") return
      const sessionRequest = sessionSelectionRequestRef.current
      const workspaceRequest = workspaceSelectionRequestRef.current
      try {
        await discardSwitchInputRecovery(terminalId, recovery.generation, recovery.token)
        setTabs((current) =>
          current.map((candidate) =>
            candidate.id === terminalId ? { ...candidate, switchRecovery: null } : candidate,
          ),
        )
        if (
          mountedRef.current &&
          !launchingRef.current &&
          unpublishedTerminalIdsRef.current.size === 0 &&
          !endedRuntimeTerminalIdsRef.current.includes(terminalId) &&
          activeTabIdRef.current === terminalId &&
          sessionSelectionRequestRef.current === sessionRequest &&
          workspaceSelectionRequestRef.current === workspaceRequest &&
          tabsRef.current.some((candidate) => candidate.id === terminalId)
        ) {
          focusTerminal(terminalId)
        }
      } catch (error) {
        const currentRecovery = switchInputRecoveryDetails(error)
        if (currentRecovery) {
          setTabs((current) =>
            current.map((candidate) =>
              candidate.id === terminalId
                ? { ...candidate, switchRecovery: currentRecovery }
                : candidate,
            ),
          )
        }
        showError(errorMessage(error, lang))
      }
    },
    [focusTerminal, lang, showError],
  )

  const togglePrimaryProviderPin = useCallback(
    async (terminalId: string, pinned: boolean) => {
      const tab = tabsRef.current.find((candidate) => candidate.id === terminalId)
      if (
        isInstallingClientUpdate() ||
        restartingTerminalIdsRef.current.has(terminalId) ||
        !tab ||
        tab.kind !== "agent" ||
        tab.status !== "running" ||
        tab.activity === "thinking" ||
        hasPendingResumeSelector(tab, explicitResumeSelectorsRef.current.get(tab.id)?.observed) ||
        tab.sessionPath === null ||
        tab.selection?.phase === "changing" ||
        tab.selection?.phase === "temporary" ||
        (tab.requiresLiveSelection &&
          (!ompConfig || sessionControlSelection(tab, ompConfig).awaitingLiveSelection)) ||
        (tab.selection &&
          runtimeModelsRef.current.get(terminalId)?.currentModelRole === "fallback") ||
        differentResumeProfile(
          ompConfig?.resumeProfileScope,
          tab.sessionPath,
          payload?.runtime.platform ?? "",
        ) ||
        tab.switching ||
        tab.resumeModelUnconfirmed ||
        tab.switchRecovery ||
        projectPresetEvidence(tab).pending ||
        tab.primaryProviderPinPending ||
        tab.primaryProviderPinned === pinned
      ) {
        return
      }

      // Keep never-sent reread input on its current terminal. Restart exits clear that queue.
      if (pendingInitialInputRef.current.has(terminalId)) {
        showNotice(t(langRef.current, "primaryProviderPinQueuedInput"))
        return
      }

      restartingTerminalIdsRef.current.add(terminalId)
      restartExitEventsRef.current.delete(terminalId)
      setTabs((current) =>
        current.map((candidate) =>
          candidate.id === terminalId
            ? { ...candidate, primaryProviderPinPending: true }
            : candidate,
        ),
      )

      try {
        const started = await setTerminalPrimaryProviderPin(
          terminalId,
          pinned,
          tab.toolApprovalScope,
          tab.selection?.generation ?? 0,
        )
        restartingTerminalIdsRef.current.delete(terminalId)
        restartExitEventsRef.current.delete(terminalId)
        forgetTerminalContinuity(terminalId)
        rememberEndedRuntimeTerminal(endedRuntimeTerminalIdsRef.current, terminalId)
        forgetEndedRuntimeTerminal(endedRuntimeTerminalIdsRef.current, started.terminalId)

        const discoveredSession = discoveredSessionsRef.current.get(terminalId)
        discoveredSessionsRef.current.delete(terminalId)
        const latestTab = tabsRef.current.find((candidate) => candidate.id === terminalId)
        const currentModelEvidence = runtimeModelsRef.current.get(terminalId) ?? latestTab
        const runtimeModel =
          !tab.requiresLiveSelection && currentModelEvidence
            ? {
                currentModel: currentModelEvidence.currentModel,
                currentModelRole: currentModelEvidence.currentModelRole,
              }
            : undefined
        runtimeModelsRef.current.delete(terminalId)
        if (runtimeModel) runtimeModelsRef.current.set(started.terminalId, runtimeModel)
        if (discoveredSession) {
          discoveredSessionsRef.current.set(started.terminalId, {
            ...discoveredSession,
            selectorScope: started.toolApprovalScope,
            selectorThrough: undefined,
            selectorGeneration: undefined,
            primaryProviderPinned: pinned,
          })
        }
        const pendingInput = pendingInitialInputRef.current.get(terminalId)
        pendingInitialInputRef.current.delete(terminalId)
        if (pendingInput) pendingInitialInputRef.current.set(started.terminalId, pendingInput)
        readyTerminalIdsRef.current.delete(terminalId)
        completionNotifiedRef.current.delete(terminalId)
        completionNotifiedRef.current.delete(started.terminalId)

        const approval = readStartedApproval(started)
        setTabs((current) =>
          current.map((candidate) =>
            candidate.id === terminalId
              ? {
                  ...replaceTerminalAfterRestart(
                    candidate.requiresLiveSelection
                      ? clearSessionSelection(candidate, "unconfirmed")
                      : {
                          ...candidate,
                          ...runtimeModel,
                          resumeModelUnconfirmed: undefined,
                          selection: candidate.selection && { phase: "bound" },
                          firstVerifiedSwitch: undefined,
                        },
                    terminalId,
                    started,
                    pinned,
                  ),
                  ...approval,
                }
              : candidate,
          ),
        )
        setActiveTabId((current) => (current === terminalId ? started.terminalId : current))
        setTerminalFocusRequest((current) =>
          current?.terminalId === terminalId
            ? { ...current, terminalId: started.terminalId }
            : current,
        )
        changeUpdateSource((current) => (current === terminalId ? started.terminalId : current))
        void refresh()
      } catch (error) {
        restartingTerminalIdsRef.current.delete(terminalId)
        const exitEvent = restartExitEventsRef.current.get(terminalId)
        const stopped =
          exitEvent !== undefined || backendErrorCode(error) === "terminal_restart_stopped"
        restartExitEventsRef.current.delete(terminalId)
        if (stopped) runtimeModelsRef.current.delete(terminalId)
        setTabs((current) =>
          current.map((candidate) =>
            candidate.id === terminalId
              ? {
                  ...candidate,
                  primaryProviderPinPending: false,
                  ...(stopped
                    ? {
                        activity: "idle" as const,
                        status: "exited" as const,
                        exitCode: exitEvent?.exitCode ?? null,
                        success: exitEvent?.success ?? false,
                        switching: false,
                        switchRecovery: null,
                      }
                    : {}),
                }
              : candidate,
          ),
        )
        showError(errorMessage(error, langRef.current))
      }
    },
    [
      changeUpdateSource,
      isInstallingClientUpdate,
      ompConfig,
      payload?.runtime.platform,
      readStartedApproval,
      refresh,
      setActiveTabId,
      showError,
      showNotice,
    ],
  )

  const setTabWorkingLabel = useCallback((tabId: string, value: string | null) => {
    if (launchingRef.current || activeTabIdRef.current !== tabId) return
    const workingLabel = value === null ? undefined : parseTerminalWorkingLabel(value)
    if (workingLabel === null) return
    setTabs((current) =>
      current.map((tab) =>
        tab.id === tabId &&
        !tab.switching &&
        !tab.primaryProviderPinPending &&
        tab.workingLabel !== workingLabel
          ? { ...tab, workingLabel }
          : tab,
      ),
    )
  }, [])

  const handleReorderTabs = useCallback((draggedId: string, targetId: string) => {
    setTabs((current) => reorderTerminalTabs(current, draggedId, targetId))
  }, [])

  const closingSuccessfulTabsRef = useRef(false)
  useEffect(() => {
    closingSuccessfulTabsRef.current = false
  }, [tabs])

  const performCloseTab = useCallback(
    (terminalId: string, nativeAlreadyClosed = false, reason: TerminalCloseReason = "ordinary") => {
      forgetTerminalContinuity(terminalId)
      rememberEndedRuntimeTerminal(endedRuntimeTerminalIdsRef.current, terminalId)
      setRuntimeIncidentState((current) =>
        endRuntimeIncidentTerminal(current, terminalId, Date.now()),
      )
      if (pendingUpdateRestartRef.current?.updateTerminalId === terminalId) {
        pendingUpdateRestartRef.current = null
      }
      pendingInitialInputRef.current.delete(terminalId)
      readyTerminalIdsRef.current.delete(terminalId)
      discoveredSessionsRef.current.delete(terminalId)
      pendingProxyErrorsRef.current.delete(terminalId)
      runtimeModelsRef.current.delete(terminalId)
      completionNotifiedRef.current.delete(terminalId)
      restartingTerminalIdsRef.current.delete(terminalId)
      restartExitEventsRef.current.delete(terminalId)
      if (nativeAlreadyClosed) {
        void refresh()
      } else {
        void closeTerminal(terminalId)
          .then(() => {
            // An acknowledged history deletion already owns its catalog
            // receipt/readback. Closing its inactive terminal only releases
            // native process state; an independent scan would race that read.
            if (reason === "ordinary") return refresh()
          })
          .catch((error) => showError(errorMessage(error, lang)))
      }
      setTabs((current) => {
        const index = current.findIndex((tab) => tab.id === terminalId)
        const remaining = current.filter((tab) => tab.id !== terminalId)
        setActiveTabId((active) => {
          if (active !== terminalId) return active
          return remaining[Math.min(Math.max(index, 0), remaining.length - 1)]?.id ?? null
        })
        return remaining
      })
    },
    [lang, refresh, setActiveTabId, showError],
  )

  const closeSuccessfulTabs = useCallback(() => {
    if (closingSuccessfulTabsRef.current) return
    // Recheck the current tabs, not the count from the triggering render.
    const completed = tabsRef.current.filter(
      (tab) => isSuccessfulTerminalTab(tab) && !closingSavedTerminalIds.current.has(tab.id),
    )
    if (completed.length === 0) return
    closingSuccessfulTabsRef.current = true
    for (const tab of completed) performCloseTab(tab.id)
  }, [performCloseTab])

  const closeTab = useCallback(
    (terminalId: string, rememberSavedSession = true, reason: TerminalCloseReason = "ordinary") => {
      const target = tabsRef.current.find((tab) => tab.id === terminalId)
      if (!target || target.switching || target.primaryProviderPinPending) return
      if (reason === "acknowledged-delete" && (rememberSavedSession || target.status === "running"))
        return
      const close = () => {
        const current = tabsRef.current.find((tab) => tab.id === terminalId)
        if (!current || current.switching || current.primaryProviderPinPending) return
        if (reason === "acknowledged-delete" && current.status === "running") return
        if (closingSavedTerminalIds.current.has(terminalId)) return
        const closedSession = rememberSavedSession ? closedSavedTab(current) : null
        if (!closedSession) {
          performCloseTab(terminalId, false, reason)
          return
        }
        const sequence = ++closedSavedTabSequenceRef.current
        const identityKey = closedSessionKey(closedSession)
        latestCloseAttempt.current.set(identityKey, sequence)
        closingSavedTerminalIds.current.set(terminalId, null)
        setSavedCloseCount(closingSavedTerminalIds.current.size)
        void closeSavedTerminal(terminalId)
          .then(({ confirmedExit, independentFailure }) => {
            if (!mountedRef.current) return
            if (independentFailure && !endedRuntimeTerminalIdsRef.current.includes(terminalId)) {
              notifyBackgroundExit(
                current,
                independentFailure,
                activeTabIdRef.current,
                langRef.current,
              )
            }
            if (latestCloseAttempt.current.get(identityKey) === sequence) {
              setRecentlyClosedTabs((current) =>
                recordClosedTab(current, { identity: closedSession, sequence }, confirmedExit),
              )
            }
            if (!confirmedExit) showNotice(t(langRef.current, "savedSessionClosedWithoutReopen"))
            performCloseTab(terminalId, true)
          })
          .catch((error) => {
            if (!mountedRef.current) return
            const replayExit = closingSavedTerminalIds.current.get(terminalId)
            closingSavedTerminalIds.current.delete(terminalId)
            replayExit?.()
            showError(errorMessage(error, langRef.current))
          })
          .finally(() => {
            if (latestCloseAttempt.current.get(identityKey) === sequence) {
              latestCloseAttempt.current.delete(identityKey)
            }
            closingSavedTerminalIds.current.delete(terminalId)
            if (mountedRef.current) setSavedCloseCount(closingSavedTerminalIds.current.size)
          })
      }
      if (target.status === "running") {
        void confirm(t(lang, "stopAndCloseConfirm"), {
          title: target.label,
          kind: "warning",
        }).then(
          (shouldClose) => {
            if (shouldClose) close()
          },
          (error) => showError(errorMessage(error, lang)),
        )
      } else {
        close()
      }
    },
    [lang, performCloseTab, showError, showNotice],
  )

  useEffect(() => {
    const pending = pendingUpdateRestartRef.current
    if (!pending) return
    const updateTab = tabs.find((tab) => tab.id === pending.updateTerminalId)
    // Only clear if the tab existed but is no longer a running utility tab.
    // Do NOT clear if the tab hasn't been registered yet (race between setTabs and ref write).
    if (updateTab && (updateTab.kind !== "utility" || updateTab.status !== "running")) {
      pendingUpdateRestartRef.current = null
    }
  }, [tabs])

  const settleDeletionPrompt = useCallback((id: number, accepted: boolean) => {
    const current = pendingDeletionPrompt.current
    if (current?.prompt.id !== id) return
    // Consume this exact prompt before either React or IPC can run. A stale
    // click or callback cannot answer the next (lease-reclaim) prompt.
    pendingDeletionPrompt.current = null
    const active = document.activeElement
    if (active === document.body || active?.closest(".session-deletion-dialog")) {
      deletionReturnFocus.current = current.focus
    }
    if (accepted && !current.prompt.reclaim) setDeletingSessionId(current.prompt.sessionId)
    setDeletionPrompt(null)
    current.resolve(accepted)
  }, [])

  useLayoutEffect(() => {
    const pending = deletionReturnFocus.current
    if (deletionPrompt || !pending) return
    deletionReturnFocus.current = null
    if (
      pending.workspaceRequest !== workspaceSelectionRequestRef.current ||
      pending.selectionRequest !== sessionSelectionRequestRef.current ||
      document.activeElement !== document.body ||
      document.querySelector('[aria-modal="true"]')
    )
      return
    for (const candidate of [
      pending.element,
      document.querySelector<HTMLElement>(".session-list"),
      document.getElementById("workspace-main"),
    ]) {
      if (
        !candidate?.isConnected ||
        candidate.matches(":disabled") ||
        candidate.closest("[inert], [hidden]")
      )
        continue
      if (candidate === document.body) continue
      let visible = true
      for (let node: HTMLElement | null = candidate; node; node = node.parentElement) {
        const style = getComputedStyle(node)
        if (
          style.display === "none" ||
          style.visibility === "hidden" ||
          style.visibility === "collapse"
        ) {
          visible = false
          break
        }
      }
      if (!visible) continue
      candidate.focus({ preventScroll: true })
      if (document.activeElement === candidate) break
    }
  }, [deletionPrompt])

  useEffect(() => {
    if (deletionPrompt && (startupWorkspaceWarning || settingsRecovery || installingClientUpdate)) {
      settleDeletionPrompt(deletionPrompt.id, false)
    }
  }, [
    deletionPrompt,
    startupWorkspaceWarning,
    settingsRecovery,
    installingClientUpdate,
    settleDeletionPrompt,
  ])

  const deleteOmpSession = useCallback(
    async (session: SessionSummary) => {
      if (
        deletionTransaction.current ||
        launchingRef.current ||
        startupWorkspaceWarningRef.current ||
        settingsRecoveryRef.current ||
        isInstallingClientUpdate() ||
        document.querySelector('[aria-modal="true"]')
      )
        return
      const requested = { ...session }
      const platform = payload?.runtime.platform ?? "windows"
      const sessionRoot = payload?.runtime.sessionRoot
      const workspacePath = currentWorkspacePathRef.current
      const workspaceRequest = workspaceSelectionRequestRef.current
      const selectionRequest = sessionSelectionRequestRef.current
      const matchingTabs = tabsRef.current.filter((tab) =>
        tabMatchesSession(tab, requested, platform),
      )
      if (matchingTabs.some((tab) => tab.status === "running")) {
        showError(t(lang, "closeSessionBeforeDelete"))
        return
      }
      const confirmation = prepareSessionDeletionConfirmation(requested, lang)
      if (!confirmation) {
        showError(t(lang, "deleteSessionPathTooLong"))
        return
      }
      const transaction = Symbol("session-deletion")
      deletionTransaction.current = transaction
      const sentAttempt: { current: { revision: number; refreshRequest: number } | null } = {
        current: null,
      }

      const sameRecordedIdentity = (row: SessionSummary) =>
        row.filePath === requested.filePath &&
        row.id === requested.id &&
        row.cwd === requested.cwd &&
        row.projectKey === requested.projectKey &&
        row.createdAt === requested.createdAt &&
        row.source === requested.source

      const currentTarget = () => {
        const latest = titlePayloadRef.current
        const rows = latest?.sessions.filter((row) => row.filePath === requested.filePath)
        const row = rows?.[0]
        if (
          !mountedRef.current ||
          deletionTransaction.current !== transaction ||
          workspaceRequest !== workspaceSelectionRequestRef.current ||
          selectionRequest !== sessionSelectionRequestRef.current ||
          currentWorkspacePathRef.current !== workspacePath ||
          launchingRef.current ||
          startupWorkspaceWarningRef.current ||
          settingsRecoveryRef.current ||
          isInstallingClientUpdate() ||
          latest?.runtime.platform !== platform ||
          latest?.runtime.sessionRoot !== sessionRoot ||
          rows?.length !== 1 ||
          !row ||
          !sameRecordedIdentity(row) ||
          row.title !== requested.title
        ) {
          if (mountedRef.current && deletionTransaction.current === transaction) {
            showError(t(lang, "deleteSessionTargetChanged"))
          }
          return false
        }
        if (
          tabsRef.current.some(
            (tab) => tab.status === "running" && tabMatchesSession(tab, requested, platform),
          )
        ) {
          showError(t(lang, "closeSessionBeforeDelete"))
          return false
        }
        return true
      }

      const ask = (warning: string, reclaim: boolean): Promise<boolean> => {
        if (
          !currentTarget() ||
          pendingDeletionPrompt.current ||
          document.querySelector('[aria-modal="true"]:not(.session-deletion-dialog)')
        ) {
          return Promise.resolve(false)
        }
        const prompt: SessionDeletionPrompt = {
          id: ++deletionPromptSequence.current,
          sessionId: requested.id,
          details: confirmation,
          language: lang,
          warning,
          reclaim,
        }
        const focus: DeletionReturnFocus = {
          element: document.activeElement instanceof HTMLElement ? document.activeElement : null,
          workspaceRequest,
          selectionRequest,
        }
        return new Promise((resolve) => {
          pendingDeletionPrompt.current = { prompt, resolve, focus }
          setDeletionPrompt(prompt)
        })
      }

      try {
        if (!(await ask(confirmation.warning, false))) return
        const next = await runWithSessionLeaseReclaim(
          lang,
          "reclaimSessionLeaseDeleteConfirm",
          async (forceSessionLease) => {
            if (!currentTarget()) return null
            // Stamp each actual IPC attempt, including the separately approved
            // force. A stale-lease rejection is not the final receipt.
            sentAttempt.current = {
              revision: payloadRevisionRef.current,
              refreshRequest: refreshRequestRef.current,
            }
            return deleteSession(requested.filePath, forceSessionLease)
          },
          (warning) => ask(warning, true),
        )
        if (!next || !mountedRef.current) return
        for (const tab of matchingTabs) {
          const latest = tabsRef.current.find((item) => item.id === tab.id)
          if (
            latest &&
            latest.status !== "running" &&
            tabMatchesSession(latest, requested, platform)
          ) {
            closeTab(latest.id, false, "acknowledged-delete")
          }
        }
        // The deletion acknowledgement is authoritative for the target, not
        // for an older whole-catalog snapshot. Never roll back later workspace
        // requests, a newer bootstrap, or a settings recovery screen.
        const observed = sentAttempt.current
        const safeToPublish = () =>
          mountedRef.current &&
          !startupWorkspaceWarningRef.current &&
          !startupWorkspaceBusyRef.current &&
          !settingsRecoveryRef.current &&
          settingsRecoveryActionRef.current.active === null &&
          !isInstallingClientUpdate()
        if (
          observed &&
          observed.revision === payloadRevisionRef.current &&
          observed.refreshRequest === refreshRequestRef.current &&
          safeToPublish()
        ) {
          setSelectedSessionPath((current) => (current === requested.filePath ? null : current))
          applyPayload(next)
        } else {
          const promptSequence = deletionPromptSequence.current
          const currentSource = () => {
            const latest = titlePayloadRef.current
            return latest?.runtime.platform === platform &&
              latest.runtime.sessionRoot === sessionRoot
              ? latest
              : null
          }
          const mayReconcile = () =>
            safeToPublish() &&
            deletionPromptSequence.current === promptSequence &&
            (deletionTransaction.current === null || deletionTransaction.current === transaction) &&
            currentSource() !== null
          const latest = currentSource()
          // A replacement row at the same spelling is not the acknowledged
          // deletion's identity. Preserve its newer selection and catalog.
          if (
            mayReconcile() &&
            latest &&
            !latest.sessions.some(
              (row) => row.filePath === requested.filePath && !sameRecordedIdentity(row),
            )
          ) {
            setSelectedSessionPath((current) => (current === requested.filePath ? null : current))
          }
          // Reconcile in the background only if the acknowledged old row is
          // still present after existing reads finish. One guarded reread; no
          // retry of the mutation, and a newer deletion supersedes this readback.
          const reconcileDeletion = async () => {
            while (mayReconcile() && activeRefreshesRef.current.size > 0) {
              await Promise.all([...activeRefreshesRef.current.values()])
            }
            if (mayReconcile() && currentSource()?.sessions.some(sameRecordedIdentity)) {
              await refresh(undefined, mayReconcile)
            }
          }
          void reconcileDeletion()
        }
        showNotice(t(lang, "sessionDeleted"))
      } catch (error) {
        if (mountedRef.current) showError(errorMessage(error, lang))
      } finally {
        if (deletionTransaction.current === transaction) {
          deletionTransaction.current = null
          if (mountedRef.current) setDeletingSessionId(null)
        }
      }
    },
    [
      applyPayload,
      closeTab,
      lang,
      payload?.runtime.platform,
      payload?.runtime.sessionRoot,
      refresh,
      showError,
      showNotice,
      isInstallingClientUpdate,
    ],
  )

  const updateSessionTitlePin = useCallback(
    async (session: SessionSummary, title: string | null) => {
      try {
        const next = await setSessionTitlePin(session.filePath, title)
        const paths = indexTabTitleSessions(next.sessions, next.runtime.platform)
        for (const [terminalId, discovered] of discoveredSessionsRef.current) {
          const identity = discovered.titleIdentity ?? discovered
          if (
            !sameProjectSessionIdentity(session, discovered) &&
            !sameProjectSessionIdentity(session, identity)
          )
            continue
          // The row command keeps its raw-path contract; its snapshot carries
          // the literal catalog row, including a confirmed unpin after aliasing.
          const saved = catalogTitleRow(identity, paths, next.runtime.platform)
          if (saved)
            discoveredSessionsRef.current.set(terminalId, {
              ...discovered,
              title: saved.title,
              pinnedTitle: saved.pinnedTitle,
            })
        }
        applyPayload(next)
        return true
      } catch (error) {
        showError(errorMessage(error, lang))
        return false
      }
    },
    [applyPayload, lang, showError],
  )

  const startRenameSession = useCallback((session: SessionSummary) => {
    ++sessionRenameRequestRef.current
    setRenameValue(session.title)
    setRenamingSessionPath(session.filePath)
  }, [])

  const changeRenameValue = useCallback((value: string) => {
    ++sessionRenameRequestRef.current
    setRenameValue(value)
  }, [])

  const toggleSessionTitlePin = useCallback(
    (session: SessionSummary) => {
      void updateSessionTitlePin(session, session.pinnedTitle ? null : session.title)
    },
    [updateSessionTitlePin],
  )

  const submitRenameSession = useCallback(
    async (session: SessionSummary) => {
      if (renamingSessionPath !== session.filePath) return
      const request = sessionRenameRequestRef.current
      if (sessionRenamePendingRef.current === request) return
      const trimmed = renameValue.trim()
      if (!trimmed) {
        setRenamingSessionPath(null)
        return
      }
      sessionRenamePendingRef.current = request
      try {
        if (await updateSessionTitlePin(session, trimmed)) {
          if (request === sessionRenameRequestRef.current) setRenamingSessionPath(null)
        }
      } finally {
        if (sessionRenamePendingRef.current === request) sessionRenamePendingRef.current = null
      }
    },
    [renameValue, renamingSessionPath, updateSessionTitlePin],
  )

  const setTabTextSize = useCallback((tabId: string, textSizeOverride: number | undefined) => {
    if (launchingRef.current) return
    setTabs((current) =>
      current.map((tab) =>
        tab.id === tabId &&
        !tab.switching &&
        !tab.primaryProviderPinPending &&
        tab.textSizeOverride !== textSizeOverride
          ? { ...tab, textSizeOverride }
          : tab,
      ),
    )
  }, [])

  const titlePinPlatform = payload?.runtime.platform ?? ""
  const titlePinRows = payload?.sessions
  const titlePinPaths = useMemo(
    () => indexTabTitleSessions(titlePinRows ?? [], titlePinPlatform),
    [titlePinRows, titlePinPlatform],
  )
  const tabTitlePinTarget = useCallback(
    (tab: TerminalTab) =>
      tabTitleTarget(tab, titlePinPaths, titlePinPlatform, rejectedTitleRow.current),
    [titlePinPaths, titlePinPlatform],
  )
  const titlePinRevision = payloadRevisionRef.current
  const tabPinsInFlight = useRef(new Set<string>())
  const toggleTabTitlePin = useCallback(
    async (tab: TerminalTab) => {
      const current = tabsRef.current.find((item) => item.id === tab.id)
      if (
        !current ||
        current.switching ||
        current.primaryProviderPinPending ||
        titlePinRevision !== payloadRevisionRef.current ||
        tabPinsInFlight.current.has(tab.id)
      )
        return
      const session = tabTitlePinTarget(tab)
      const announced = discoveredSessionsRef.current.get(tab.id)
      const currentTarget = tabTitlePinTarget(current)
      if (
        !session ||
        !currentTarget ||
        !sameProjectSessionIdentity(currentTarget, session) ||
        announced?.changing ||
        announced?.titleUnavailable ||
        (announced && !sameProjectSessionIdentity(announced.titleIdentity ?? announced, session))
      )
        return
      tabPinsInFlight.current.add(tab.id)
      try {
        const { id, cwd, createdAt } = session
        const receipt = await setSessionTitlePin(
          session.filePath,
          session.pinnedTitle ? null : session.title,
          { id, cwd, createdAt },
        )
        const resolve = (snapshot: BootstrapPayload, rawPath?: string) =>
          catalogTitleRow(
            session,
            indexTabTitleSessions(snapshot.sessions, snapshot.runtime.platform),
            snapshot.runtime.platform,
            rawPath,
          )
        // The command acknowledges this title, not a rollback of the whole
        // catalog. A newer refresh of the same row may still need the receipt.
        const saved = resolve(receipt)
        const latest = titlePayloadRef.current
        const discovered = discoveredSessionsRef.current.get(tab.id)
        if (
          !mountedRef.current ||
          (rejectedTitleRow.current &&
            sameProjectSessionIdentity(rejectedTitleRow.current, session)) ||
          !saved ||
          !latest ||
          !resolve(latest, tab.titleBinding?.rawPath) ||
          discovered?.changing ||
          discovered?.titleUnavailable ||
          (discovered &&
            !sameProjectSessionIdentity(discovered.titleIdentity ?? discovered, session))
        )
          return
        const titleFields = { title: saved.title, pinnedTitle: saved.pinnedTitle }
        for (const [terminalId, item] of discoveredSessionsRef.current)
          if (sameProjectSessionIdentity(item.titleIdentity ?? item, session))
            discoveredSessionsRef.current.set(terminalId, { ...item, ...titleFields })
        ++payloadRevisionRef.current
        setPayload((snapshot) => {
          const row = snapshot && resolve(snapshot, tab.titleBinding?.rawPath)
          if (!row || !snapshot) return snapshot
          return {
            ...snapshot,
            sessions: snapshot.sessions.map((item) =>
              item === row ? { ...item, ...titleFields } : item,
            ),
          }
        })
        const paths = indexTabTitleSessions(latest.sessions, latest.runtime.platform)
        setTabs((items) =>
          items.map((item) => {
            const row = tabTitleTarget(item, paths, latest.runtime.platform)
            if (!row || !sameProjectSessionIdentity(row, session)) return item
            return { ...item, label: saved.title, pinnedTitle: saved.pinnedTitle }
          }),
        )
      } catch (error) {
        if (mountedRef.current) showError(errorMessage(error, lang))
      } finally {
        tabPinsInFlight.current.delete(tab.id)
      }
    },
    [titlePinRevision, tabTitlePinTarget, lang, showError],
  )

  const handleRenameKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement>, session: SessionSummary) => {
      if (event.key === "Enter") {
        event.preventDefault()
        submitRenameSession(session)
      } else if (event.key === "Escape") {
        event.preventDefault()
        ++sessionRenameRequestRef.current
        setRenamingSessionPath(null)
      }
    },
    [submitRenameSession],
  )

  const applyTerminalExit = useCallback(
    (event: PtyExitEvent) => {
      earlyRuntimeRef.current.delete(event.terminalId)
      earlyApprovalRef.current.delete(event.terminalId)
      if (!restartingTerminalIdsRef.current.has(event.terminalId))
        runtimeModelsRef.current.delete(event.terminalId)
      rememberEndedRuntimeTerminal(endedRuntimeTerminalIdsRef.current, event.terminalId)
      setRuntimeIncidentState((current) =>
        endRuntimeIncidentTerminal(current, event.terminalId, Date.now()),
      )
      if (restartingTerminalIdsRef.current.has(event.terminalId)) {
        restartExitEventsRef.current.set(event.terminalId, event)
        pendingInitialInputRef.current.delete(event.terminalId)
        readyTerminalIdsRef.current.delete(event.terminalId)
        return
      }
      if (completionNotifiedRef.current.has(event.terminalId)) return
      completionNotifiedRef.current.add(event.terminalId)
      if (pendingInitialInputRef.current.delete(event.terminalId)) {
        showError(t(lang, "transcriptRereadNotSent"))
      }
      readyTerminalIdsRef.current.delete(event.terminalId)
      const pendingUpdate =
        pendingUpdateRestartRef.current?.updateTerminalId === event.terminalId
          ? pendingUpdateRestartRef.current
          : null
      if (pendingUpdate) pendingUpdateRestartRef.current = null

      const target = tabs.find((tab) => tab.id === event.terminalId)
      setTabs((current) =>
        current.map((tab) =>
          tab.id === event.terminalId
            ? {
                ...tab,
                activity: "idle",
                status: "exited",
                exitCode: event.exitCode,
                success: event.success,
                switching: false,
                switchRecovery: null,
              }
            : tab,
        ),
      )

      if (target) notifyBackgroundExit(target, event, activeTabId, lang)

      if (event.success) {
        if (pendingUpdate) {
          setUpdateInfo(null)
          changeUpdateSource(null)
          setUpdateNoticeVisible(false)
          clearUpdateReminderTimer()
          ignoredUpdateReminderKeysRef.current.clear()
          persistUpdateReminderSnooze(0)
          updateReminderSnoozedUntilRef.current = 0
          showNotice(t(lang, "updateInstalled"))
          if (pendingUpdate.sourceTab?.sessionId && pendingUpdate.sourceTab.sessionPath) {
            const targetSession: SessionLaunchTarget = {
              id: pendingUpdate.sourceTab.sessionId,
              title: pendingUpdate.sourceTab.label,
              pinnedTitle: pendingUpdate.sourceTab.pinnedTitle,
              cwd: pendingUpdate.sourceTab.cwd,
              filePath: pendingUpdate.sourceTab.sessionPath,
              createdAt: pendingUpdate.sourceTab.savedSessionIdentity?.createdAt,
              model: pendingUpdate.sourceTab.currentModel ?? null,
              thinkingLevel: pendingUpdate.sourceTab.currentThinking ?? null,
              configuredThinkingLevel: pendingUpdate.sourceTab.currentThinkingConfigured ?? null,
              thinkingReset: pendingUpdate.sourceTab.currentThinkingReset,
              historicalRetryEffort: pendingUpdate.sourceTab.resumeThinkingUnconfirmed,
              primaryProviderPinned: pendingUpdate.sourceTab.primaryProviderPinned,
            }
            void launchSession(targetSession)
          }
        }
        void checkForUpdates()
        void refresh()
      }
    },
    [
      activeTabId,
      checkForUpdates,
      changeUpdateSource,
      clearUpdateReminderTimer,
      lang,
      launchSession,
      refresh,
      showError,
      showNotice,
      tabs,
    ],
  )

  const handleExit = useCallback(
    (event: PtyExitEvent) => {
      const { terminalId } = event
      // A listener can still deliver a queued exit after performCloseTab, before unmount.
      if (endedRuntimeTerminalIdsRef.current.includes(terminalId)) return
      const pendingClose = closingSavedTerminalIds.current.get(terminalId)
      if (pendingClose === undefined) {
        applyTerminalExit(event)
      } else if (pendingClose === null) {
        closingSavedTerminalIds.current.set(terminalId, () => applyTerminalExit(event))
      }
    },
    [applyTerminalExit],
  )

  const navigationEnterHeld = useRef(false)
  useEffect(() => {
    const stopRepeatedEnter = (event: KeyboardEvent) => {
      if (!navigationEnterHeld.current || event.key !== "Enter") return
      if (!event.repeat) {
        navigationEnterHeld.current = false
        return
      }
      event.preventDefault()
      event.stopPropagation()
    }
    const releaseEnter = (event: KeyboardEvent) => {
      if (event.key === "Enter") navigationEnterHeld.current = false
    }
    const reset = () => {
      navigationEnterHeld.current = false
    }
    window.addEventListener("keydown", stopRepeatedEnter, true)
    window.addEventListener("keyup", releaseEnter, true)
    window.addEventListener("blur", reset)
    return () => {
      window.removeEventListener("keydown", stopRepeatedEnter, true)
      window.removeEventListener("keyup", releaseEnter, true)
      window.removeEventListener("blur", reset)
    }
  }, [])

  const navigationAvailable = Boolean(
    payload &&
    !startupWorkspaceWarning &&
    !settingsRecovery &&
    !installingClientUpdate &&
    !launching &&
    !incidentCenterOpen &&
    !resourceHealthOpen &&
    !settingsOpen &&
    !codexOpen &&
    !ompFilePickerOpen &&
    !copySession &&
    !deletionPrompt &&
    !pendingOmpImportPath &&
    !transcriptSession &&
    !dialogueSearchOpen &&
    !scheduleDialogOpen &&
    !projectPromptDraft &&
    !answerComparisonOpen &&
    !projectSwitcherOpen &&
    !recentlyClosedOpen &&
    fileReferencesPath === null &&
    !showInstructions &&
    !presetEditorWorkspace &&
    !oneTimeLaunch &&
    !navigationTabPickerOpen,
  )
  useEffect(() => {
    if (!navigationAvailable) {
      navigationSearchOrigin.current = null
      setNavigationOpen(false)
    }
  }, [navigationAvailable])
  useLayoutEffect(() => {
    const origin = navigationSearchOrigin.current
    // A background catalogue refresh can change projects without a new selection request.
    // Once an opener loses ownership in a committed view, even an A→B→A refresh must not revive it.
    if (navigationOpen && origin && !dialogueOriginCurrent(origin)) {
      navigationSearchOrigin.current = null
    }
  })
  useEffect(() => {
    if (tabs.length === 0) setNavigationTabPickerOpen(false)
  }, [tabs.length])
  const captureNavigationSearchOrigin = useCallback(() => {
    const active = document.activeElement
    navigationSearchOrigin.current = selectedWorkspace
      ? {
          key: selectedWorkspace.key,
          path: selectedWorkspace.path,
          generation: workspaceSelectionRequestRef.current,
          trigger: active instanceof HTMLElement && active !== document.body ? active : null,
        }
      : null
  }, [selectedWorkspace])
  const openDesktopNavigation = () => {
    if (
      navigationAvailable &&
      !launchingRef.current &&
      !isInstallingClientUpdate() &&
      !document.querySelector('[aria-modal="true"]')
    ) {
      captureNavigationSearchOrigin()
      setNavigationOpen(true)
    }
  }
  const requestWorkspaceFocus = (path: string) => {
    setNavigationFocusWorkspace({
      path,
      workspace: workspaceSelectionRequestRef.current,
      session: sessionSelectionRequestRef.current,
      tab: tabSelectionRequestRef.current,
    })
  }
  useLayoutEffect(() => {
    const request = navigationFocusWorkspace
    if (!request) return
    setNavigationFocusWorkspace(null)
    if (
      request.path === currentWorkspacePathRef.current &&
      request.workspace === workspaceSelectionRequestRef.current &&
      request.session === sessionSelectionRequestRef.current &&
      request.tab === tabSelectionRequestRef.current &&
      activeTabIdRef.current === null &&
      !document.querySelector('[aria-modal="true"]')
    ) {
      document.getElementById("workspace-main")?.focus({ preventScroll: true })
    }
  }, [navigationFocusWorkspace])
  const navigateTo = (where: NavigationDestination, fromEnter: boolean) => {
    if (
      !navigationOpen ||
      !navigationAvailable ||
      launchingRef.current ||
      isInstallingClientUpdate()
    )
      return
    // A held Enter belongs to the navigation dialog, not the next screen's focused control.
    navigationEnterHeld.current = fromEnter
    const searchOrigin = navigationSearchOrigin.current
    navigationSearchOrigin.current = null
    setNavigationOpen(false)
    if (where === "workspace") {
      if (!selectedWorkspace) return
      ++sessionSelectionRequestRef.current
      setActiveTabId(null)
      requestWorkspaceFocus(selectedWorkspace.path)
    } else if (where === "tabs") {
      if (tabsRef.current.length) setNavigationTabPickerOpen(true)
    } else if (where === "dialogue") {
      // Hand off the original navigation opener, not the input about to unmount.
      openDialogueSearch(
        searchOrigin && dialogueOriginCurrent(searchOrigin) ? searchOrigin.trigger : null,
      )
    } else if (where === "settings") {
      setSettingsOpenedAt(Date.now())
    } else if (where === "resources") {
      openResourceHealth()
    } else if (where === "incidents") {
      openIncidentCenter()
    }
  }

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        startupWorkspaceWarningRef.current ||
        settingsRecoveryRef.current ||
        pendingDeletionPrompt.current
      )
        return
      if (
        answerComparisonOpen ||
        incidentCenterOpen ||
        presetEditorWorkspace ||
        oneTimeLaunch ||
        dialogueSearchOpen ||
        projectSwitcherOpen ||
        recentlyClosedOpen ||
        fileReferencesPath !== null ||
        resourceHealthOpen ||
        scheduleDialogOpen ||
        settingsOpen ||
        codexOpen ||
        ompFilePickerOpen ||
        projectPromptDraft ||
        copySession ||
        pinModalOpen ||
        pendingOmpImportPath ||
        transcriptSession ||
        showInstructions ||
        navigationOpen ||
        navigationTabPickerOpen
      )
        return
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return
      const modifier = (event.ctrlKey || event.metaKey) && !event.altKey
      if (modifier && event.shiftKey && event.code === "KeyP") {
        if (
          event.repeat ||
          target?.closest(".xterm") ||
          !navigationAvailable ||
          launchingRef.current ||
          isInstallingClientUpdate() ||
          document.querySelector('[aria-modal="true"]')
        )
          return
        event.preventDefault()
        captureNavigationSearchOrigin()
        setNavigationOpen(true)
      } else if (modifier && event.shiftKey && event.code === "KeyO") {
        event.preventDefault()
        void openFolder()
      } else if (modifier && !event.shiftKey && event.code === "KeyB") {
        event.preventDefault()
        if (railMode === "autoHide") {
          if (railAutoOpen) focusPersistentRailControl()
          setRailAutoOpen((current) => !current)
        } else {
          if (railMode === "expanded") focusPersistentRailControl()
          void changeRailMode(railMode === "expanded" ? "collapsed" : "expanded")
        }
      } else if (modifier && event.code === "KeyN") {
        event.preventDefault()
        void launchSession()
      } else if (modifier && !event.shiftKey && event.code === "KeyW" && activeTabId) {
        event.preventDefault()
        closeTab(activeTabId)
      }
    }
    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [
    activeTabId,
    answerComparisonOpen,
    captureNavigationSearchOrigin,
    changeRailMode,
    closeTab,
    closeTranscript,
    codexOpen,
    focusPersistentRailControl,
    fileReferencesPath,
    incidentCenterOpen,
    presetEditorWorkspace,
    oneTimeLaunch,
    isInstallingClientUpdate,
    navigationAvailable,
    navigationOpen,
    navigationTabPickerOpen,
    dialogueSearchOpen,
    projectSwitcherOpen,
    recentlyClosedOpen,
    launchSession,
    openFolder,
    ompFilePickerOpen,
    projectPromptDraft,
    pendingOmpImportPath,
    copySession,
    pinModalOpen,
    railMode,
    railAutoOpen,
    resourceHealthOpen,
    settingsOpen,
    transcriptSession,
    showInstructions,
    scheduleDialogOpen,
  ])

  if (settingsRecovery) {
    return (
      <SettingsRecoveryScreen
        busy={settingsRecoveryBusy || refreshing}
        actionError={
          [settingsRecoveryActionError, settingsRecoveryRefreshError].filter(Boolean).join("\n") ||
          null
        }
        language={lang}
        recovery={settingsRecovery}
        onOpenFolder={() => void runSettingsRecoveryAction("folder")}
        onRetry={() => void runSettingsRecoveryAction("retry")}
        onStartWithDefaults={() => void runSettingsRecoveryAction("defaults")}
      />
    )
  }

  if (!payload) {
    return (
      <main className="splash-screen">
        <div className="splash-logo">
          <Icon name="logo" size={58} />
        </div>
        <h1>OMP Desktop</h1>
        {refreshing ? (
          <p role="status">
            <span aria-hidden="true" className="loading-dot" /> {t("ru", "loading")}
          </p>
        ) : (
          <>
            <p className="splash-error">{startupError ?? t("ru", "loadError")}</p>
            <button className="button primary" onClick={() => void refresh()} type="button">
              <Icon name="refresh" /> {t("ru", "retry")}
            </button>
          </>
        )}
      </main>
    )
  }

  const storedProjectPresets = selectedWorkspace
    ? (payload.settings.workspaceLaunchPresets?.[selectedWorkspace.key] ?? [])
    : []
  const projectPresets = visibleProjectLaunchPresets(storedProjectPresets)
  const hasAmbiguousPresets = projectPresets.length !== storedProjectPresets.length
  const heldPreset =
    selectedPreset?.workspaceKey === selectedWorkspace?.key ? selectedPreset?.preset : undefined
  const savedProjectPreset = heldPreset
    ? projectPresets.find((preset) => sameProjectLaunchPreset(preset, heldPreset))
    : projectPresets.length === 1
      ? projectPresets[0]
      : undefined
  const showPresetChooser =
    projectPresets.length > 1 ||
    (Boolean(heldPreset) && !savedProjectPreset && projectPresets.length > 0)
  const presetSummary = savedProjectPreset
    ? presetModelSummary(lang, savedProjectPreset.model)
    : undefined
  const canLaunchPreset = savedProjectPreset
    ? launchPresetIsAvailable(ompConfig?.models ?? [], savedProjectPreset.model)
    : false

  const canChooseLaunchModel =
    payload.runtime.ompAvailable && supportsOneTimeLaunch(payload.runtime.ompVersion)
  const launchCatalogIsCurrent = () => {
    const baseline = ompConfigBaselineRef.current?.runtime
    return (
      canChooseLaunchModel &&
      !ompConfigLoading &&
      !refreshing &&
      !runtimeRecheckInFlight.current &&
      baseline?.ompAvailable === payload.runtime.ompAvailable &&
      baseline.ompExecutable === payload.runtime.ompExecutable &&
      baseline.ompVersion === payload.runtime.ompVersion
    )
  }
  const oneTimeLaunchIsCurrent = () =>
    oneTimeLaunch &&
    launchCatalogIsCurrent() &&
    activeTabIdRef.current === null &&
    !selectedWorkspace?.directoryMissing &&
    selectedWorkspace?.key === oneTimeLaunch.workspace.key &&
    currentWorkspacePathRef.current === oneTimeLaunch.workspace.path &&
    workspaceSelectionRequestRef.current === oneTimeLaunch.workspaceRequest &&
    payloadRevisionRef.current === oneTimeLaunch.payloadRevision &&
    ompConfigRequestRef.current === oneTimeLaunch.catalogRequest &&
    ompConfig === oneTimeLaunch.snapshot &&
    updateRuntimeKeyRef.current === oneTimeLaunch.runtimeKey
  const openOneTimeLaunch = () => {
    if (
      !selectedWorkspace ||
      selectedWorkspace.directoryMissing ||
      !ompConfig ||
      !launchCatalogIsCurrent() ||
      launchingRef.current ||
      isInstallingClientUpdate() ||
      document.querySelector('[aria-modal="true"]')
    )
      return
    setOneTimeLaunch({
      workspace: selectedWorkspace,
      workspaceRequest: workspaceSelectionRequestRef.current,
      payloadRevision: payloadRevisionRef.current,
      catalogRequest: ompConfigRequestRef.current,
      snapshot: ompConfig,
      runtimeKey: updateRuntimeKeyRef.current,
    })
  }

  const readTabProjectShortcut = () => {
    const tab = tabsRef.current.find(({ id }) => id === activeTabIdRef.current)
    if (
      tab?.status !== "running" ||
      !readyTerminalIdsRef.current.has(tab.id) ||
      closingSavedTerminalIds.current.has(tab.id) ||
      restartingTerminalIdsRef.current.has(tab.id) ||
      !selectedWorkspace ||
      currentWorkspacePathRef.current !== selectedWorkspace.path
    )
      return null
    const platform = payload.runtime.platform
    const workspace = otherTerminalProject(tab.cwd, selectedWorkspace, payload.workspaces, platform)
    if (
      !workspace ||
      payload.settings.hiddenWorkspaces.some(
        (path) => normalizedPath(path, platform) === workspace.key,
      )
    )
      return null
    return {
      workspace,
      identity: JSON.stringify([
        tab.id,
        tab.cwd,
        selectedWorkspace.key,
        selectedWorkspace.path,
        workspace.key,
        workspace.path,
        workspaceSelectionRequestRef.current,
        sessionSelectionRequestRef.current,
        tabSelectionRequestRef.current,
      ]),
    }
  }
  // A shortcut belongs only to the context in which this chooser opened.
  // Never reuse it for another tab or project after a background change.
  const tabIntent = projectSwitcherOpen ? projectSwitcherTabIntent.current : null
  const tabProject = tabIntent ? readTabProjectShortcut() : null
  const tabProjectRevision = payloadRevisionRef.current
  const closeProjectSwitcher = () => {
    projectSwitcherTabIntent.current = null
    setProjectSwitcherOpen(false)
  }
  const selectSwitcherProject = (key: string, fromEnter: boolean, focusPath?: string) => {
    if (
      launchingRef.current ||
      isInstallingClientUpdate() ||
      !payload.workspaces.some((project) => project.key === key && !project.favoriteUnavailable)
    )
      return
    ++workspaceSelectionRequestRef.current
    ++sessionSelectionRequestRef.current
    ++tabSelectionRequestRef.current
    for (const [terminalId, pending] of pendingLaunchDiscoveriesRef.current) {
      pendingLaunchDiscoveriesRef.current.set(terminalId, { ...pending, superseded: true })
    }
    setSelectedWorkspaceKey(key)
    setSelectedSessionPath(null)
    setSearch("")
    setActiveTabId(null)
    navigationEnterHeld.current = fromEnter
    closeProjectSwitcher()
    if (focusPath) requestWorkspaceFocus(focusPath)
  }

  return (
    <div
      inert={startupWorkspaceWarning !== null || deletionPrompt !== null}
      className={`app-shell${payload.runtime.platform === "linux" ? " is-linux" : ""}`}
      style={{ fontFamily: payload.settings.appFontFamily }}
    >
      <a
        className="workspace-skip-link"
        href="#workspace-main"
        onClick={(event) => {
          event.preventDefault()
          const shell = event.currentTarget.closest(".app-shell")
          if (shell?.hasAttribute("inert") || document.querySelector('[aria-modal="true"]')) return
          shell?.querySelector<HTMLElement>("#workspace-main")?.focus({ preventScroll: true })
        }}
      >
        {t(lang, "skipToWorkspace")}
      </a>
      <Topbar
        appVersion={appVersion}
        checkingUpdate={checkingUpdate}
        checkingDesktopUpdate={checkingClientUpdate}
        installingDesktopUpdate={installingClientUpdate}
        onCheckDesktopUpdate={checkClientUpdateNow}
        incidentActiveTerminalCount={activeRuntimeTerminals}
        incidentCenterOpen={incidentCenterOpen}
        incidentTriggerRef={incidentCenterTriggerRef}
        language={lang}
        resourceHealth={resourceHealth}
        resourceHealthOpen={resourceHealthOpen}
        resourceTriggerRef={resourceHealthTriggerRef}
        navigationAvailable={navigationAvailable || navigationOpen || navigationTabPickerOpen}
        onOpenNavigation={openDesktopNavigation}
        onOpenIncidentCenter={openIncidentCenter}
        onOpenFileReferences={
          selectedWorkspace && ["linux", "windows"].includes(payload.runtime.platform)
            ? () => {
                if (
                  document.querySelector('[aria-modal="true"]') ||
                  launchingRef.current ||
                  isInstallingClientUpdate()
                )
                  return
                setFileReferencesPath(selectedWorkspace.path)
              }
            : undefined
        }
        onOpenResourceHealth={openResourceHealth}
        onOpenSettings={() => {
          closeTranscript()
          setSettingsOpenedAt(Date.now())
        }}
        onRefresh={() => void refresh()}
        onReopenClosedSession={
          recentlyClosedTabs.length
            ? () => {
                if (
                  document.querySelector('[aria-modal="true"]') ||
                  startupWorkspaceWarningRef.current ||
                  settingsRecoveryRef.current ||
                  launchingRef.current ||
                  reopeningClosedTabRef.current ||
                  closingSavedTerminalIds.current.size > 0 ||
                  isInstallingClientUpdate()
                )
                  return
                setRecentlyClosedOpen(true)
              }
            : undefined
        }
        reopenClosedSessionDisabled={
          launching !== null || installingClientUpdate || savedCloseCount > 0
        }
        onUpdate={() => void launchUpdate()}
        refreshing={refreshing}
        runtime={payload.runtime}
        canSwitchProject={payload.workspaces.some((workspace) => !workspace.favoriteUnavailable)}
        projectSwitcherOpen={projectSwitcherOpen}
        onOpenProjectSwitcher={(trigger) => {
          if (
            document.querySelector('[aria-modal="true"]') ||
            launchingRef.current ||
            isInstallingClientUpdate()
          )
            return
          // WebView pointer and assistive activation need not focus a clicked button.
          trigger.focus({ preventScroll: true })
          projectSwitcherTabIntent.current = readTabProjectShortcut()
          setProjectSwitcherOpen(true)
        }}
        selectedWorkspace={selectedWorkspace}
        updateInfo={updateInfo}
      />

      {projectSwitcherOpen && (
        <ProjectSwitcher
          language={lang}
          platform={payload.runtime.platform}
          projects={payload.workspaces.filter((workspace) => !workspace.favoriteUnavailable)}
          currentKey={selectedWorkspace?.key ?? null}
          onClose={closeProjectSwitcher}
          onSelect={selectSwitcherProject}
          activeTabProject={
            tabProject && tabProject.identity === tabIntent?.identity
              ? {
                  name: tabProject.workspace.name,
                  path: tabProject.workspace.path,
                  open: (fromEnter) => {
                    if (
                      !mountedRef.current ||
                      startupWorkspaceWarningRef.current ||
                      settingsRecoveryRef.current ||
                      tabIntent !== projectSwitcherTabIntent.current ||
                      tabProjectRevision !== payloadRevisionRef.current ||
                      readTabProjectShortcut()?.identity !== tabIntent.identity ||
                      document.querySelector('[aria-modal="true"]:not(.project-switcher)')
                    )
                      return
                    selectSwitcherProject(
                      tabProject.workspace.key,
                      fromEnter,
                      tabProject.workspace.path,
                    )
                  },
                }
              : undefined
          }
        />
      )}

      <div className="app-notices">
        {(ompConfigLoading || ompConfigError) && (
          <div
            className="transcript-truncated app-notice"
            role={ompConfigError ? "alert" : "status"}
          >
            <Icon name={ompConfigError ? "alert" : "refresh"} size={16} />
            <div className="app-notice-text">
              <strong>{t(lang, ompConfigError ? "ompConfigLoadError" : "ompConfigLoading")}</strong>
              {ompConfigError && <span>{ompConfigError}</span>}
            </div>
            {ompConfigError && (
              <button
                className="button secondary"
                onClick={() => setOmpConfigAttempt((value) => value + 1)}
                type="button"
              >
                <Icon name="refresh" size={14} /> {t(lang, "retry")}
              </button>
            )}
          </div>
        )}
        {workspaceSaveFailure && workspaceSaveFailure.path === selectedWorkspacePath && (
          <div
            className="transcript-truncated app-notice workspace-selection-warning"
            role="status"
          >
            <div className="app-notice-text">
              <strong>{t(lang, "workspaceSelectionNotSaved")}</strong>
              <span>{workspaceSaveFailure.path ?? t(lang, "noProject")}</span>
              <span>{workspaceSaveFailure.message}</span>
            </div>
            <button
              className="button secondary"
              type="button"
              disabled={workspaceSaveBusy}
              onClick={retryWorkspaceSelection}
            >
              <Icon name="refresh" size={14} /> {t(lang, "retry")}
            </button>
          </div>
        )}
        {payload.sessionWarnings.length > 0 && (
          <SessionScanWarnings
            lang={lang}
            warnings={payload.sessionWarnings}
            refreshing={refreshing}
            onRetry={refresh}
            onReveal={reveal}
          />
        )}
      </div>

      <div
        className={`workbench rail-${railMode === "autoHide" ? "auto-hide" : railMode}`}
        style={
          railWidth === null
            ? undefined
            : ({ "--rail-preferred-width": `${railWidth}px` } as CSSProperties)
        }
      >
        <ProjectRail
          autoHidePaused={
            dialogueSearchOpen ||
            projectSwitcherOpen ||
            recentlyClosedOpen ||
            answerComparisonOpen ||
            codexOpen ||
            fileReferencesPath !== null ||
            ompFilePickerOpen ||
            projectPromptDraft !== null ||
            copySession !== null ||
            deletionPrompt !== null ||
            scheduleDialogOpen ||
            pinModalOpen ||
            pendingOmpImportPath !== null ||
            transcriptSession !== null ||
            presetEditorWorkspace !== null ||
            oneTimeLaunch !== null ||
            showInstructions ||
            navigationOpen ||
            navigationTabPickerOpen
          }
          autoOpen={railAutoOpen}
          dropActive={projectDropActive}
          mode={railMode}
          modeSaving={railModeSaving}
          onAutoOpenChange={setRailAutoOpen}
          onModeChange={(mode) => void changeRailMode(mode)}
          onOpenFolder={() => void openFolder()}
          onSelectWorkspace={(key) => {
            if (payload.workspaces.find((workspace) => workspace.key === key)?.favoriteUnavailable)
              return
            ++workspaceSelectionRequestRef.current
            setSelectedWorkspaceKey(key)
            setSelectedSessionPath(null)
            setSearch("")
          }}
          selectedWorkspace={selectedWorkspace}
          renamingWorkspaceKey={renamingWorkspaceKey}
          workspaceBusyKey={workspaceBusyKey}
          favoriteBusyKey={favoriteBusyKey}
          onToggleWorkspaceFavorite={(workspace) => void toggleWorkspaceFavorite(workspace)}
          workspaceNameValue={workspaceNameValue}
          onRemoveWorkspace={(workspace) => void removeWorkspace(workspace)}
          workspaceGroups={payload.settings.workspaceGroups}
          onSetWorkspaceGroup={async (workspace, group) => {
            const savedGroup = await setWorkspaceGroup(workspace.path, workspace.key, group)
            setPayload((current) => {
              if (
                !current?.workspaces.some(
                  (entry) =>
                    entry.key === workspace.key && entry.path === workspace.path && entry.pinned,
                )
              )
                return current
              const workspaceGroups = { ...current.settings.workspaceGroups }
              if (savedGroup === null) delete workspaceGroups[workspace.path]
              else workspaceGroups[workspace.path] = savedGroup
              return { ...current, settings: { ...current.settings, workspaceGroups } }
            })
          }}
          onStartWorkspaceRename={startWorkspaceRename}
          onSubmitWorkspaceRename={(workspace) => void submitWorkspaceRename(workspace)}
          onWorkspaceNameChange={changeWorkspaceName}
          onWorkspaceRenameKeyDown={handleWorkspaceRenameKeyDown}
          sessionList={{
            canLaunch: payload.runtime.ompAvailable && !installingClientUpdate,
            onShowProjectInstructions: selectedWorkspace?.pinned
              ? () =>
                  setInstructionsTarget({
                    key: selectedWorkspace.key,
                    path: selectedWorkspace.path,
                  })
              : undefined,
            allSessions: workspaceSessions,
            deletingSessionId,
            lang,
            launching,
            onClearSearch: () => setSearch(""),
            onDeleteSession: (session) => void deleteOmpSession(session),
            onImportOmp: () => void importOmpFile(),
            onCopySession: (session) => {
              if (
                launchingRef.current ||
                tabs.some(
                  (tab) =>
                    tab.status === "running" &&
                    tabMatchesSession(tab, session, payload.runtime.platform),
                )
              )
                return
              setCopySession({
                session,
                selectionRequest: workspaceSelectionRequestRef.current,
                sessionRequest: sessionSelectionRequestRef.current,
                payloadRevision: payloadRevisionRef.current,
              })
            },
            onLaunchSession: (session) => void launchSession(session),
            onLoadTranscript: (session) => void loadTranscript(session),
            onNewSession: () => void launchSession(),
            projectPresetActions: selectedWorkspace && (
              <div className="project-preset-actions">
                {showPresetChooser && (
                  <select
                    aria-label={t(lang, "projectLaunchPresetChoose")}
                    onChange={(event) => {
                      const preset = projectPresets.find(
                        (candidate) => candidate.name === event.target.value,
                      )
                      setSelectedPreset(
                        preset ? { workspaceKey: selectedWorkspace.key, preset } : null,
                      )
                    }}
                    value={savedProjectPreset?.name ?? ""}
                  >
                    <option value="">{t(lang, "projectLaunchPresetChoose")}</option>
                    {projectPresets.map((preset) => (
                      <option key={preset.name} value={preset.name}>
                        {preset.name}
                      </option>
                    ))}
                  </select>
                )}
                {savedProjectPreset && (
                  <button
                    className="button secondary"
                    disabled={
                      !canLaunchPreset ||
                      launching !== null ||
                      !payload.runtime.ompAvailable ||
                      installingClientUpdate
                    }
                    onClick={() =>
                      void launchSession(undefined, undefined, savedProjectPreset.model)
                    }
                    title={
                      canLaunchPreset ? presetSummary : t(lang, "projectLaunchPresetUnavailable")
                    }
                    type="button"
                  >
                    {t(lang, "projectLaunchPresetStart").replace(
                      "{name}",
                      () => savedProjectPreset.name,
                    )}
                    {" · "}
                    {presetSummary}
                  </button>
                )}
                <button
                  className="button secondary"
                  onClick={(event) => {
                    event.currentTarget.focus({ preventScroll: true })
                    setPresetEditorWorkspace(selectedWorkspace)
                  }}
                  type="button"
                >
                  {t(lang, "projectLaunchPreset")}
                </button>
                {hasAmbiguousPresets && (
                  <span className="field-help" role="status">
                    {t(lang, "projectLaunchPresetAmbiguous")}
                  </span>
                )}
                {savedProjectPreset && ompConfig && !canLaunchPreset && (
                  <span className="field-help" role="status">
                    {t(lang, "projectLaunchPresetUnavailable")}
                  </span>
                )}
              </div>
            ),
            onOpenSavedSchedules: () => {
              if (!document.querySelector('[aria-modal="true"]')) {
                setScheduleWorkspacePath(selectedWorkspace?.path ?? null)
              }
            },
            onOpenCodex: () => void openCodexImport(),
            nativePinLocate: validatedNativePinLocate,
            onNativePinSettled: (pending, revealed) => {
              if (validatedNativePinLocate !== pending) return
              setNativePinLocate(null)
              if (
                revealed &&
                currentWorkspacePathRef.current === pending.cwd &&
                workspaceSelectionRequestRef.current === pending.workspaceRequest &&
                sessionSelectionRequestRef.current === pending.selectionRequest
              ) {
                setSelectedSessionPath(pending.filePath)
              }
            },
            onOpenNativePins: () => {
              if (!document.querySelector('[aria-modal="true"]') && !isInstallingClientUpdate()) {
                setPinWorkspace(selectedWorkspace?.path ?? null)
              }
            },
            onRenameKeyDown: handleRenameKeyDown,
            onRenameValueChange: changeRenameValue,
            onRevealWorkspace: reveal,
            onSearchChange: setSearch,
            onSearchDialogue: selectedWorkspace
              ? () => {
                  if (!document.querySelector('[aria-modal="true"]')) {
                    openDialogueSearch(
                      document.querySelector<HTMLElement>(".project-dialogue-trigger"),
                    )
                  }
                }
              : undefined,
            onSelectSession: selectSession,
            onStartRename: startRenameSession,
            onSubmitRename: submitRenameSession,
            onToggleTitlePin: toggleSessionTitlePin,
            platform: payload.runtime.platform,
            renameValue,
            renamingSessionId:
              workspaceSessions.find((session) => session.filePath === renamingSessionPath)?.id ??
              null,
            search,
            selectedSessionId: selectedSession?.id ?? null,
            selectedWorkspaceName: selectedWorkspace?.name ?? null,
            selectedWorkspacePath: selectedWorkspace?.path ?? null,
            tabs,
            visibleSessions,
            workspaceSessionsCount: workspaceSessions.length,
          }}
          workspaces={payload.workspaces}
        />
        {railMode === "expanded" && (
          <ProjectRailResize dimension="width" lang={lang} onChange={setRailWidth} />
        )}
        <TerminalWorkspace
          activeTabId={activeTabId}
          focusRequest={terminalFocusRequest}
          language={lang}
          completedAnswersExpandFill={payload.settings.completedAnswersExpandFill}
          terminalFontFamily={payload.settings.terminalFontFamily}
          terminalFontSize={payload.settings.terminalFontSize}
          launching={installingClientUpdate ? "desktop-update" : launching}
          installingDesktopUpdate={installingClientUpdate}
          ompConfig={ompConfig}
          onDiscardSwitchRecovery={(terminalId) => void discardRecoveredSwitchInput(terminalId)}
          onCloseTab={closeTab}
          tabsWithNewAnswers={
            new Set(
              tabs
                .filter(
                  (tab) => tab.sessionPath && unreadAnswerPaths.get(tab.id) === tab.sessionPath,
                )
                .map((tab) => tab.id),
            )
          }
          onCloseSuccessfulTabs={closeSuccessfulTabs}
          onError={showError}
          onExit={handleExit}
          canSetEffortNow={(tab) => {
            const discovery = discoveredSessionsRef.current.get(tab.id)
            return (
              activeTabIdRef.current === tab.id &&
              !launchingRef.current &&
              !isInstallingClientUpdate() &&
              !restartingTerminalIdsRef.current.has(tab.id) &&
              !discovery?.changing &&
              (discovery?.selectorScope === undefined ||
                discovery.selectorScope === tab.toolApprovalScope) &&
              (discovery?.selectorGeneration === undefined ||
                discovery.selectorGeneration === (tab.selection?.generation ?? 0)) &&
              (!discovery ||
                (discovery.id === tab.sessionId && discovery.filePath === tab.sessionPath)) &&
              !hasPendingResumeSelector(
                tab,
                explicitResumeSelectorsRef.current.get(tab.id)?.observed,
              )
            )
          }}
          onFocusActiveTerminal={focusActiveTerminal}
          onFocusTab={focusTab}
          onFocusTerminal={focusTerminal}
          onShowWorkspace={() => {
            if (launchingRef.current || isInstallingClientUpdate()) return
            ++sessionSelectionRequestRef.current
            setActiveTabId(null)
          }}
          onLaunch={(session) => void launchSession(session)}
          onChooseLaunchModel={canChooseLaunchModel ? openOneTimeLaunch : undefined}
          launchModelChoiceDisabled={!ompConfig || !launchCatalogIsCurrent()}
          onLaunchWithSavedModel={(session) => {
            if (!selectedWorkspace) return
            const selection = savedSessionModelStart(
              ompConfig?.models ?? [],
              selectedWorkspace.path,
              session,
            )
            if (selection) void launchSession(undefined, undefined, selection)
          }}
          onAddWorktree={addLinkedWorktree}
          onOpenFolder={() => void openFolder()}
          onCompareSavedAnswers={
            selectedWorkspace && canCompareSavedAnswers && !installingClientUpdate
              ? () => {
                  if (!document.querySelector('[aria-modal="true"]'))
                    setAnswerComparisonKey(selectedWorkspace.key)
                }
              : undefined
          }
          onReconnectWorkspace={(workspace) => void handleReconnectWorkspace(workspace)}
          onReadTranscript={readTerminalTranscript}
          bookmarkSessions={bookmarkSessions}
          onOpenBookmark={(session, bookmark) => {
            if (
              !selectedWorkspace ||
              !bookmarkSessions.includes(session) ||
              !bookmarkMatchesSession(bookmark, session)
            )
              return
            setProjectBookmarkScope({ workspacePath: selectedWorkspace.path, bookmark })
            void loadTranscriptBookmark(session, bookmark)
          }}
          onReadShortcut={(session) => {
            if (workspaceSessions.includes(session)) void loadProjectShortcut(session)
          }}
          transcriptReaderOpen={transcriptSession !== null}
          onOpenProjectPromptDraft={(template) => {
            if (
              !selectedWorkspace ||
              installingClientUpdate ||
              document.querySelector('[aria-modal="true"]')
            )
              return
            if (
              template &&
              (currentWorkspacePathRef.current !== template.workspacePath ||
                selectedWorkspace.key !== template.workspaceKey ||
                selectedWorkspace.path !== template.workspacePath ||
                !selectedWorkspace.pinned ||
                selectedWorkspace.directoryMissing ||
                projectTemplateDraftIssue(template.text) !== null)
            )
              return
            setProjectPromptDraft({
              path: selectedWorkspace.path,
              name: selectedWorkspace.name,
              ...(template && {
                proposedText: template.text,
                templatePath: template.relativePath,
              }),
            })
          }}
          onReorderTabs={handleReorderTabs}
          onReady={handleTerminalReady}
          onSendSwitchRecovery={(terminalId) => void sendRecoveredSwitchInput(terminalId)}
          onReveal={reveal}
          onSwitch={(tabId, model, thinking) => void switchTerminalRuntime(tabId, model, thinking)}
          onTogglePrimaryProviderPin={(terminalId, pinned) =>
            void togglePrimaryProviderPin(terminalId, pinned)
          }
          tabTitlePinTarget={tabTitlePinTarget}
          onToggleTitlePin={toggleTabTitlePin}
          onSetTabTextSize={setTabTextSize}
          onSetTabWorkingLabel={setTabWorkingLabel}
          runtime={payload.runtime}
          runtimeStatusByTerminal={runtimeStatusByTerminal}
          selectedSession={selectedSession}
          selectedWorkspace={selectedWorkspace}
          tabs={tabs}
          fileJournalSessions={payload.sessions}
          nextStepsPanel={
            <SessionNextStepsPanel
              {...nextSteps}
              lang={lang}
              sessions={payload.sessions}
              workspaces={nextStepWorkspaces}
              onRead={(identity) => {
                const target = resolveNextStep(identity, payload.sessions, nextStepWorkspaces)
                if (target && !isInstallingClientUpdate())
                  void loadProjectShortcut(target.session, true)
              }}
            />
          }
          referenceSessions={
            <ReferenceSessionsPanel
              lang={lang}
              sessions={payload.sessions}
              workspaces={nextStepWorkspaces}
              readerOpen={transcriptSession !== null}
              onRead={(session) => {
                const target = resolveNextStep(session, payload.sessions, nextStepWorkspaces)
                if (!target || isInstallingClientUpdate()) return false
                void loadProjectShortcut(target.session, true, "reference")
                return true
              }}
            />
          }
          savedWorkTabs={
            <SavedWorkTabsPanel
              lang={lang}
              tabs={tabs}
              sessions={savedWorkSessions}
              launchDisabled={
                launching !== null ||
                !payload.runtime.ompAvailable ||
                installingClientUpdate ||
                savedCloseCount > 0
              }
              onResume={openSavedWorkSession}
            />
          }
          workspaceSessions={workspaceSessions}
          otherProjectHistory={
            selectedWorkspace && (
              <OtherProjectHistory
                key={selectedWorkspace.key}
                lang={lang}
                platform={payload.runtime.platform}
                onRead={(session) => void loadTranscript(session, true)}
                projectKey={selectedWorkspace.key}
                sessions={payload.sessions}
                workspaces={payload.workspaces}
              />
            )
          }
        />
      </div>

      {navigationOpen && navigationAvailable && (
        <DesktopNavigation
          available={[
            ...(selectedWorkspace ? ["workspace" as const] : []),
            ...(tabs.length ? ["tabs" as const] : []),
            ...(selectedWorkspace ? ["dialogue" as const] : []),
            "settings",
            "resources",
            "incidents",
          ]}
          language={lang}
          onClose={() => {
            navigationSearchOrigin.current = null
            setNavigationOpen(false)
          }}
          onNavigate={navigateTo}
        />
      )}
      {navigationTabPickerOpen && tabs.length > 0 && (
        <TerminalTabPicker
          activeTabId={activeTabId}
          language={lang}
          platform={payload.runtime.platform}
          onClose={() => setNavigationTabPickerOpen(false)}
          onSelect={(id) => {
            setNavigationTabPickerOpen(false)
            focusTerminal(id)
          }}
          runtimeStatusByTerminal={runtimeStatusByTerminal}
          tabs={tabs}
        />
      )}
      {fileReferencesPath !== null && (
        <FileReferenceDialog
          language={lang}
          onClose={() => setFileReferencesPath(null)}
          platform={payload.runtime.platform}
          projectPath={fileReferencesPath}
        />
      )}
      {resourceHealthOpen && (
        <ResourceHealthPanel
          error={resourceHealthError}
          language={lang}
          onClose={closeResourceHealth}
          onFocusTerminal={focusResourceTerminal}
          onInspectMemory={
            payload.runtime.platform === "windows" ? sampleTerminalWorkingSet : undefined
          }
          onRefresh={() => setResourceHealthRefresh((revision) => revision + 1)}
          returnFocusRef={resourceHealthTriggerRef}
          sessionInventory={{
            workspaces: payload.workspaces,
            sessions: payload.sessions,
            incomplete: payload.sessionWarnings.length > 0,
          }}
          snapshot={resourceHealth}
          tabs={tabs}
        />
      )}

      {incidentCenterOpen && (
        <IncidentCenter
          incidents={runtimeIncidentState.incidents}
          language={lang}
          onClearResolved={clearResolvedIncidents}
          onClose={closeIncidentCenter}
          onFocusTerminal={focusTerminal}
          returnFocusRef={incidentCenterTriggerRef}
          tabs={tabs}
        />
      )}

      {oneTimeLaunch && (
        <OneTimeLaunchDialog
          language={lang}
          models={oneTimeLaunch.snapshot.models}
          onClose={() => setOneTimeLaunch(null)}
          onLaunch={(selection) => {
            if (
              !oneTimeLaunchIsCurrent() ||
              !ompConfig ||
              !launchPresetIsAvailable(ompConfig.models, selection, true) ||
              launchingRef.current ||
              isInstallingClientUpdate()
            )
              return
            setOneTimeLaunch(null)
            void launchSession(undefined, undefined, selection)
          }}
          stale={!oneTimeLaunchIsCurrent()}
          workspace={oneTimeLaunch.workspace}
        />
      )}

      {presetEditorWorkspace && (
        <ProjectLaunchPresetDialog
          language={lang}
          models={ompConfig?.models ?? []}
          key={presetEditorWorkspace.key}
          onClose={() =>
            setPresetEditorWorkspace((current) =>
              current === presetEditorWorkspace ? null : current,
            )
          }
          onSave={(previous, preset) => saveProjectPreset(presetEditorWorkspace, previous, preset)}
          copyTargets={
            presetEditorWorkspace.pinned
              ? payload.workspaces.filter(
                  (workspace) => workspace.pinned && workspace.key !== presetEditorWorkspace.key,
                )
              : []
          }
          onCopy={(destination, preset) =>
            copyProjectPreset(presetEditorWorkspace, destination, preset)
          }
          presets={projectPresets}
          initialPreset={savedProjectPreset ?? projectPresets[0] ?? null}
          workspaceName={presetEditorWorkspace.name}
        />
      )}

      {settingsOpenedAt !== null && (
        <SettingsPanel
          appVersion={appVersion}
          extensionProject={extensionProject}
          initialOmpConfig={
            ompConfig &&
            ompConfigBaselineRef.current?.runtime.ompAvailable === payload.runtime.ompAvailable &&
            ompConfigBaselineRef.current.runtime.ompExecutable === payload.runtime.ompExecutable &&
            ompConfigBaselineRef.current.runtime.ompVersion === payload.runtime.ompVersion &&
            settingsOpenedAt - ompConfigBaselineRef.current.loadedAt < OMP_CONFIG_STALE_MS
              ? ompConfig
              : null
          }
          onClose={() => setSettingsOpenedAt(null)}
          onConfigLoaded={acceptOmpConfig}
          onRuntimeVersion={acceptExtensionVersion}
          onError={showError}
          onNotice={showNotice}
          onSaveStarted={() => {
            ++payloadRevisionRef.current
            ++refreshRequestRef.current
            setRefreshing(false)
            return ++settingsSaveGenerationRef.current
          }}
          onReconciled={(actual, generation) =>
            handleSettingsSaved({ bootstrap: actual, ompConfig: null }, generation)
          }
          onSaved={handleSettingsSaved}
          onRecheckRuntime={recheckRuntime}
          recheckingRuntime={recheckingRuntime}
          runtimeRefreshPending={refreshing}
          runtime={payload.runtime}
          settings={payload.settings}
        />
      )}

      {projectPromptDraft && (
        <ProjectPromptDraftDialog
          key={projectPromptDraft.path}
          project={projectPromptDraft}
          lang={lang}
          onClose={() => setProjectPromptDraft(null)}
          onError={showError}
        />
      )}

      {answerComparisonOpen && selectedWorkspace && (
        <SavedAnswerComparison
          key={selectedWorkspace.key}
          lang={lang}
          onClose={() => setAnswerComparisonKey(null)}
          platform={payload.runtime.platform}
          sessions={workspaceSessions}
          workspace={selectedWorkspace}
        />
      )}

      {scheduleDialogOpen && selectedWorkspace && (
        <ScheduledSessionsModal
          language={lang}
          onClose={() => setScheduleWorkspacePath(null)}
          workspace={selectedWorkspace}
          workspaces={payload.workspaces}
          sessions={payload.sessions}
        />
      )}

      {showInstructions && instructionsTarget && (
        <ProjectInstructionsModal
          language={lang}
          path={instructionsTarget.path}
          workspaceKey={instructionsTarget.key}
          onClose={() => setInstructionsTarget(null)}
        />
      )}

      {recentlyClosedOpen && (
        <RecentlyClosedTabsDialog
          language={lang}
          records={recentlyClosedTabs}
          sessions={payload.sessions}
          onClose={() => setRecentlyClosedOpen(false)}
          onReopen={(record) => void reopenClosedSavedTab(record)}
        />
      )}

      {dialogueSearchOpen && dialogueSearchRoute?.kind === "search" && selectedWorkspace && (
        <ProjectDialogueSearchDialog
          key={JSON.stringify([
            selectedWorkspace.key,
            selectedWorkspace.path,
            dialogueSearchRoute.origin.generation,
          ])}
          language={lang}
          workspace={selectedWorkspace}
          workspaces={payload.workspaces}
          sessions={payload.sessions}
          initialSnapshot={dialogueSearchRoute.snapshot}
          onRestored={() => {
            const route = dialogueSearchRouteRef.current
            if (
              route?.kind === "search" &&
              route.token === dialogueSearchRoute.token &&
              route.snapshot
            ) {
              setDialogueSearchRoute({ token: route.token, origin: route.origin, kind: "search" })
            }
          }}
          onClose={() => closeDialogueSearch(dialogueSearchRoute.token)}
          onRead={(workspace, session, query, anchor, snapshot) => {
            const route = dialogueSearchRouteRef.current
            if (
              route?.kind !== "search" ||
              route.token !== dialogueSearchRoute.token ||
              !dialogueOriginCurrent(route.origin) ||
              workspace.key !== snapshot.hit.workspace.key ||
              workspace.path !== snapshot.hit.workspace.path ||
              session.projectKey !== snapshot.hit.session.projectKey ||
              !sameProjectSessionIdentity(session, snapshot.hit.session) ||
              query !== snapshot.query.trim() ||
              anchor.byteOffset !== snapshot.hit.anchor.byteOffset ||
              anchor.rowSha256 !== snapshot.hit.anchor.rowSha256 ||
              !visibleDialogueSession(payload, workspace.path, session) ||
              !canRestoreProjectDialogueSearch(
                snapshot,
                selectedWorkspace,
                payload.workspaces,
                payload.sessions,
              )
            )
              return
            const lineage = Symbol()
            dialogueReaderCloseFocus.current = { lineage, origin: route.origin }
            setDialogueSearchRoute({
              token: route.token,
              origin: route.origin,
              kind: "reader",
              snapshot,
              lineage,
            })
            void loadDialogueMatch(session, query, anchor, workspace.path, lineage)
          }}
        />
      )}

      {pinModalOpen && selectedWorkspace && (
        <NativeSessionPinsModal
          key={selectedWorkspace.path}
          inventory={payload.sessions}
          language={lang}
          workspaceKey={selectedWorkspace.key}
          workspaceName={selectedWorkspace.name}
          workspacePath={selectedWorkspace.path}
          onClose={() => setPinWorkspace(null)}
          onLocate={(session) => {
            setPinWorkspace(null)
            if (session.cwd !== currentWorkspacePathRef.current) return
            setSearch("")
            const { id, filePath, cwd, createdAt } = session
            setNativePinLocate({
              id,
              filePath,
              cwd,
              createdAt,
              selectionRequest: ++sessionSelectionRequestRef.current,
              workspaceRequest: workspaceSelectionRequestRef.current,
            })
          }}
        />
      )}

      {transcriptSession && !otherProjectReadHidden && scopedTranscriptVisible && (
        <TranscriptModal
          suspended={projectPromptDraft !== null}
          initialPosition={transcriptInitialPosition}
          initialSourceMode={transcriptInitialSourceMode}
          dialogueTarget={transcriptDialogueTarget}
          resumeProfileNote={
            !transcriptReadOnly && transcriptOtherProfile
              ? t(lang, "resumeOtherProfile").replace("{profile}", () => transcriptOtherProfile)
              : undefined
          }
          resumeModels={
            resumeTranscriptIdentity &&
            !transcriptOtherProfile &&
            !transcriptReadOnly &&
            !ompConfigLoading &&
            !ompConfigError &&
            !tabs.some(
              (tab) =>
                tab.status === "running" &&
                tabMatchesSession(tab, transcriptSession, payload.runtime.platform),
            )
              ? (ompConfig?.models ?? [])
              : []
          }
          onResumeWithModel={(selector, thinkingLevel, identity) => {
            if (
              !resumeTranscriptKey ||
              closedSessionKey(identity) !== resumeTranscriptKey ||
              transcriptOtherProfile ||
              transcriptBookmarkReader ||
              transcriptReadOnly ||
              launchingRef.current ||
              isInstallingClientUpdate() ||
              startupWorkspaceWarningRef.current
            )
              return
            if (
              tabsRef.current.some(
                (tab) =>
                  tab.status === "running" &&
                  tabMatchesSession(tab, transcriptSession, payload.runtime.platform),
              )
            )
              return
            void launchSession(
              transcriptSession,
              undefined,
              undefined,
              { selector, thinkingLevel },
              prepareCloseCurrentTranscript(),
              identity,
            )
          }}
          nextStepEditor={
            nextStepTarget && !installingClientUpdate ? (
              <SessionNextStepEditor
                key={nextStepIdentityKey(nextStepTarget)}
                identity={nextStepTarget}
                {...nextSteps}
                lang={lang}
              />
            ) : undefined
          }
          initialBookmarkEntryId={transcriptBookmarkEntryId}
          bookmarkReader={transcriptBookmarkReader}
          lang={lang}
          launching={launching}
          onClearSearch={() => setTranscriptSearch("")}
          onClose={transcriptDialogueLineage !== null ? closeDialogueReader : closeTranscript}
          onBackToSearch={dialogueReaderReady ? backToDialogueSearch : undefined}
          restoreFocus={transcriptDialogueLineage === null}
          onError={showError}
          onModeChange={setTranscriptMode}
          onRefresh={
            transcriptMatchMissing ? undefined : () => void refreshTranscript(transcriptSession)
          }
          onReread={
            transcriptReadOnly ? undefined : () => void openAndRereadSession(transcriptSession)
          }
          onSearchChange={setTranscriptSearch}
          onUsePromptDraft={
            selectedWorkspace &&
            !transcriptReadOnly &&
            !installingClientUpdate &&
            transcript?.sourceIdentityVerified === true &&
            !transcriptLoading &&
            !transcriptError &&
            transcriptRequestedPath === transcript.session.filePath &&
            transcript.session.cwd === selectedWorkspace.path &&
            payload.sessions.some(
              (known) =>
                known.filePath === transcriptRequestedPath &&
                known.id === transcript.session.id &&
                known.cwd === transcript.session.cwd &&
                known.createdAt === transcript.session.createdAt,
            )
              ? (entry) => {
                  if (!transcript.entries.includes(entry)) return
                  const proposedText = projectDraftMessageText(entry)
                  if (proposedText !== null) {
                    setProjectPromptDraft({
                      path: selectedWorkspace.path,
                      name: selectedWorkspace.name,
                      proposedText,
                    })
                  }
                }
              : undefined
          }
          runtimeAvailable={
            payload.runtime.ompAvailable && !installingClientUpdate && !transcriptReadOnly
          }
          transcript={transcript}
          transcriptError={transcriptError}
          transcriptLoading={transcriptLoading}
          transcriptMode={transcriptMode}
          savedBranchAllowed={transcriptSavedBranchAllowed}
          transcriptSearch={transcriptSearch}
          transcriptSession={transcriptSession}
          visibleEntries={visibleTranscriptEntries}
        />
      )}

      {codexOpen && (
        <CodexImportModal
          failures={codexFailures}
          importing={importing}
          language={lang}
          loading={codexLoading}
          mode={importMode}
          onClose={() => {
            if (!importing) setCodexOpen(false)
          }}
          onImport={() => void importCodexSelected()}
          onModeChange={setImportMode}
          onSelectedChange={setCodexSelected}
          selected={codexSelected}
          sessions={codexSessions}
          targetPath={importing ? importTargetPath : (selectedWorkspace?.path ?? null)}
        />
      )}

      {copySession && (
        <SessionCopyModal
          key={copySession.session.filePath}
          session={copySession.session}
          workspaces={payload.workspaces.filter((workspace) => !workspace.favoriteUnavailable)}
          language={lang}
          sourceBusy={
            launching === copySession.session.id ||
            tabs.some(
              (tab) =>
                tab.status === "running" &&
                tabMatchesSession(tab, copySession.session, payload.runtime.platform),
            )
          }
          onClose={() => {
            copyCloseFocusRef.current = {
              workspace: workspaceSelectionRequestRef.current,
              session: sessionSelectionRequestRef.current,
            }
            setCopySession(null)
          }}
          canOpenCopy={
            payload.runtime.ompAvailable && launching === null && !installingClientUpdate
          }
          onOpenCopy={(selectedCopy) => {
            // A later scan may have removed the copy or replaced its identity after success.
            // Do not leave the dialog or start another session if this exact row is gone.
            const matches = payload.sessions.filter(
              (candidate) => candidate.filePath === selectedCopy.filePath,
            )
            const [currentCopy] = matches
            if (
              matches.length !== 1 ||
              currentCopy.id !== selectedCopy.id ||
              currentCopy.cwd !== selectedCopy.cwd ||
              currentCopy.createdAt !== selectedCopy.createdAt ||
              currentCopy.source !== "omp" ||
              !currentCopy.hasMessages ||
              tabsRef.current.some(
                (tab) =>
                  tab.status === "running" &&
                  tabMatchesSession(tab, currentCopy, payload.runtime.platform),
              ) ||
              startupWorkspaceWarningRef.current ||
              launchingRef.current ||
              isInstallingClientUpdate() ||
              !payload.runtime.ompAvailable
            )
              return false
            const exact = savedSessionIdentity(currentCopy)
            if (!exact) return false
            void launchSession(
              currentCopy,
              undefined,
              undefined,
              undefined,
              () => setCopySession(null),
              {
                ...exact,
                copyWriteNonce: selectedCopy.copyWriteNonce,
              },
            )
            return true
          }}
          onImported={(result) => {
            if (!result.bootstrap) return
            if (payloadRevisionRef.current !== copySession.payloadRevision) {
              void refresh()
              return
            }
            const item = result.items[0]
            const imported = result.bootstrap.sessions.find(
              (session) => session.filePath === item?.destinationPath,
            )
            const selectCopy =
              imported &&
              workspaceSelectionRequestRef.current === copySession.selectionRequest &&
              sessionSelectionRequestRef.current === copySession.sessionRequest
            applyPayload(result.bootstrap, selectCopy ? imported.cwd : undefined)
            if (selectCopy) {
              setSelectedSessionPath(imported.filePath)
              setSearch("")
            }
          }}
        />
      )}
      {pendingOmpImportPath && (
        <ImportSessionModal
          importing={importing}
          language={lang}
          mode={importMode}
          onClose={() => {
            if (!importing) setPendingOmpImportPath(null)
          }}
          onImport={() => void importPendingOmp()}
          onModeChange={setImportMode}
          path={pendingOmpImportPath}
          targetPath={importing ? importTargetPath : (selectedWorkspace?.path ?? null)}
        />
      )}

      <div className="notification-stack">
        {updateNoticeVisible && updateInfo?.hasUpdate && (
          <UpdateNotice
            disabled={launching !== null}
            title={t(lang, "updateToastTitle")}
            message={t(lang, "updateToastBody")
              .replace("{current}", updateInfo.currentVersion ?? t(lang, "notFound"))
              .replace("{latest}", updateInfo.latestVersion ?? t(lang, "updateAvailable"))}
            actionLabel={t(lang, "updateNow")}
            language={lang}
            onDismissSession={updateSourceTerminalId ? dismissUpdateForSession : undefined}
            onRemindLater={remindUpdateLater}
            onViewChanges={
              updateInfo.latestVersion
                ? () => openReleaseNotes(OMP_RELEASE_NOTES_URL, updateInfo.latestVersion ?? "")
                : undefined
            }
            onUpdate={() => void launchUpdate()}
          />
        )}

        {clientUpdate && (
          <UpdateNotice
            title={t(
              lang,
              clientUpdateInstalled ? "desktopUpdateInstalled" : "desktopUpdateAvailable",
            )}
            prerelease={clientUpdate.prerelease}
            message={t(lang, "desktopUpdateVersion").replace("{version}", clientUpdate.version)}
            actionLabel={t(
              lang,
              installingClientUpdate
                ? "desktopUpdateInstalling"
                : clientUpdateInstalled
                  ? "desktopUpdateRelaunch"
                  : "desktopUpdateInstall",
            )}
            disabled={installingClientUpdate || checkingClientUpdate || launching !== null}
            language={lang}
            onRemindLater={remindClientUpdateLater}
            onUpdate={installAvailableClientUpdate}
            onViewChanges={() => openReleaseNotes(DESKTOP_RELEASE_NOTES_URL, clientUpdate.version)}
          />
        )}

        <ToastContainer language={lang} onDismiss={dismissToast} toasts={toastState.items} />
      </div>
      {deletionPrompt &&
        !startupWorkspaceWarning &&
        !settingsRecovery &&
        createPortal(
          <SessionDeletionDialog
            key={deletionPrompt.id}
            details={deletionPrompt.details}
            warning={deletionPrompt.warning}
            reclaim={deletionPrompt.reclaim}
            language={deletionPrompt.language}
            fontFamily={payload.settings.appFontFamily}
            onDecision={(accepted) => settleDeletionPrompt(deletionPrompt.id, accepted)}
          />,
          document.body,
        )}
      {startupWorkspaceWarning &&
        createPortal(
          <StartupWorkspaceRecovery
            warning={startupWorkspaceWarning}
            fallbackPath={selectedWorkspace?.path ?? null}
            language={lang}
            busy={startupWorkspaceBusy}
            error={startupWorkspaceError}
            onRetry={() => void resolveStartup("retry")}
            onContinue={() => void resolveStartup("continue")}
            onChoose={() => void openFolder()}
          />,
          document.body,
        )}
    </div>
  )
}

export default App
