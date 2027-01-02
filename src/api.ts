import { invoke as tauriInvoke, type InvokeArgs, type InvokeOptions } from "@tauri-apps/api/core"
import type { ScrollSample } from "./terminalTrace"
import type {
  BootstrapPayload,
  DesktopUpdateStatus,
  CodexSessionSummary,
  ImportBatchPayload,
  ImportSessionRequest,
  OmpConfigSnapshot,
  OmpUpdateInfo,
  ProjectInstructionFile,
  ProjectDialogueAnchor,
  ProjectDialogueReadScope,
  ProjectDialogueSearch,
  PtyExitEvent,
  SessionSummary,
  SavedSessionIdentity,
  SavedAnswerPreview,
  SavedAnswerPreviewBatch,
  SessionTranscript,
  TranscriptPage,
  TranscriptPageCursor,
  ResourceHealthSnapshot,
  TerminalWorkingSet,
  RuntimeInfo,
  WorkTabStampRequest,
  SettingsSavePayload,
  SettingsSaveRequest,
  SettingsUnavailableDetails,
  TerminalAttachment,
  TerminalCapture,
  TerminalStarted,
  StartupModelSelection,
  TerminalRuntime,
  SwitchInputRecoveryMetadata,
  WorkspaceLaunchPreset,
} from "./types"
import type { Lang } from "./i18n"

type SettingsUnavailableListener = (details: SettingsUnavailableDetails) => void

const settingsUnavailableListeners = new Set<SettingsUnavailableListener>()

export const OMP_CONFIG_STALE_MS = 10 * 60_000

export type OmpConfigRuntime = Pick<RuntimeInfo, "ompAvailable" | "ompExecutable" | "ompVersion">

// Optional consumer evidence only. A shared IPC call still serves all callers,
// but a read begun before this preview context cannot certify its settings.
export interface OmpConfigReadWitness {
  context: object
  rejectSharedRead: () => void
}

let ompConfigFlight: {
  previewContext?: object
  runtime: OmpConfigRuntime
  request: Promise<OmpConfigSnapshot>
} | null = null

async function invoke<T>(cmd: string, args?: InvokeArgs, options?: InvokeOptions): Promise<T> {
  try {
    return await tauriInvoke<T>(cmd, args, options)
  } catch (error) {
    const details = settingsUnavailableDetails(error)
    if (details) {
      for (const listener of settingsUnavailableListeners) listener(details)
    }
    throw error
  }
}

let bootstrapQueue: Promise<unknown> = Promise.resolve()

function invokeBootstrap<T>(cmd: string, args?: InvokeArgs): Promise<T> {
  // A full snapshot replaces the UI state. Serialize reads as well as mutations so a
  // delayed response cannot undo a newer commit. PTY and other independent IPC stay live.
  const result = bootstrapQueue.then(() => invoke<T>(cmd, args))
  bootstrapQueue = result.then(
    () => undefined,
    () => undefined,
  )
  return result
}

export function subscribeSettingsUnavailable(listener: SettingsUnavailableListener): () => void {
  settingsUnavailableListeners.add(listener)
  return () => {
    settingsUnavailableListeners.delete(listener)
  }
}

export function bootstrap(): Promise<BootstrapPayload> {
  return invokeBootstrap("bootstrap")
}

export interface ProjectPromptCatalog {
  paths: string[]
  partial: boolean
}

export function listProjectPrompts(workspacePath: string): Promise<ProjectPromptCatalog> {
  return invoke("list_project_prompts", { workspacePath })
}

export function readProjectPrompt(workspacePath: string, relativePath: string): Promise<string> {
  return invoke("read_project_prompt", { workspacePath, relativePath })
}

export type ProjectGitCheckout =
  { kind: "branch"; name: string } | { kind: "detached"; short: string }

export function readProjectGitCheckout(workspacePath: string): Promise<ProjectGitCheckout> {
  return invoke("read_project_git_checkout", { workspacePath })
}

export interface LinkedGitWorktree {
  id: string
  path: string
  branch: string | null
}

export interface ProjectWorktreeCatalog {
  rows: LinkedGitWorktree[]
  partial: boolean
}

export function listProjectWorktrees(workspacePath: string): Promise<ProjectWorktreeCatalog> {
  return invoke("list_project_worktrees", { workspacePath })
}

export function confirmProjectWorktreePath(
  workspacePath: string,
  row: LinkedGitWorktree,
): Promise<string> {
  return invoke("confirm_project_worktree_path", {
    workspacePath,
    worktreeId: row.id,
    path: row.path,
  })
}

export type WorktreeAddOutcome =
  "added" | "alreadyAdded" | "limitReached" | "busy" | "savedNeedsRefresh" | "removed"

export interface WorktreeRegistration {
  workspace: BootstrapPayload["workspaces"][number]
  recentWorkspaces: string[]
  hiddenWorkspaces: string[]
}

export type WorktreeAddResult =
  { kind: "limitReached" } | { kind: "added" | "alreadyAdded"; registration: WorktreeRegistration }

export function readProjectWorktreeRegistration(
  path: string,
): Promise<WorktreeRegistration | null> {
  return invoke("read_project_worktree_registration", { path })
}

export function addProjectWorktree(
  workspacePath: string,
  row: LinkedGitWorktree,
): Promise<WorktreeAddResult> {
  return invoke("add_project_worktree", {
    workspacePath,
    worktreeId: row.id,
    path: row.path,
  })
}

export function recheckOmpRuntime(): Promise<RuntimeInfo> {
  return invoke("recheck_omp_runtime")
}

export function resolveStartupWorkspace(
  requestedPath: string,
  action: "retry" | "continue",
): Promise<BootstrapPayload> {
  return invokeBootstrap("resolve_startup_workspace", { requestedPath, action })
}

export function startWithDefaults(): Promise<BootstrapPayload> {
  return invokeBootstrap("start_with_defaults")
}

export function openSettingsFolder(): Promise<void> {
  return invoke("open_settings_folder")
}

export function desktopUpdateStatus(): Promise<DesktopUpdateStatus> {
  return invoke("desktop_update_status")
}

export function desktopUpdateCheck(): Promise<DesktopUpdateStatus> {
  return invoke("desktop_update_check")
}

export function desktopUpdateInstall(candidateId: string): Promise<DesktopUpdateStatus> {
  return invoke("desktop_update_install", { candidateId })
}

export function desktopUpdateReconcileSettings(): Promise<DesktopUpdateStatus> {
  return invoke("desktop_update_reconcile_settings")
}

export function addWorkspace(path: string): Promise<BootstrapPayload> {
  return invokeBootstrap("add_workspace", { path })
}

export function renameWorkspace(path: string, name: string): Promise<BootstrapPayload> {
  return invokeBootstrap("rename_workspace", { path, name })
}

export function setWorkspaceGroup(
  path: string,
  expectedKey: string,
  group: string | null,
): Promise<string | null> {
  return invokeBootstrap("set_workspace_group", { path, expectedKey, group })
}

export function reconnectWorkspace(
  previous: string,
  destination: string,
): Promise<BootstrapPayload> {
  return invokeBootstrap("reconnect_workspace", { previous, destination })
}

export function removeWorkspace(path: string): Promise<BootstrapPayload> {
  return invokeBootstrap("remove_workspace", { path })
}

export function copyWorkspaceLaunchPreset(request: {
  sourcePath: string
  sourceKey: string
  destinationPath: string
  destinationKey: string
  preset: WorkspaceLaunchPreset
}): Promise<WorkspaceLaunchPreset> {
  return invokeBootstrap("copy_workspace_launch_preset", { request })
}

export function setWorkspaceFavorite(path: string, favorite: boolean): Promise<BootstrapPayload> {
  return invokeBootstrap("set_workspace_favorite", { path, favorite })
}

export function saveWorkspaceSelection(path: string | null): Promise<void> {
  return invoke("save_workspace_selection", { path })
}

export async function saveSettingsBundle(
  request: SettingsSaveRequest,
): Promise<SettingsSavePayload> {
  ompConfigFlight = null
  try {
    return await invokeBootstrap("save_settings_bundle", { request })
  } finally {
    ompConfigFlight = null
  }
}

export function startTerminal(
  cwd: string,
  resumePath: string | null,
  cols = 120,
  rows = 36,
  args: string[] | null = null,
  forceSessionLease = false,
  startupModel: StartupModelSelection | null = null,
  resumeOverride?: StartupModelSelection,
  resumeIdentity?: {
    id: string
    cwd: string
    createdAt: string
    copyWriteNonce?: string
    fileStamp?: string
  },
): Promise<TerminalStarted> {
  return invoke("start_terminal", {
    request: {
      cwd,
      resumePath,
      cols,
      rows,
      args,
      forceSessionLease,
      ...(startupModel ? { startupModel } : {}),
      ...(resumeOverride && { resumeModelSelector: resumeOverride.selector }),
      ...(resumeIdentity && { resumeIdentity }),
      ...(resumeOverride?.thinkingLevel != null && {
        resumeThinkingLevel: resumeOverride.thinkingLevel,
      }),
    },
  })
}

export function captureSavedWorkTabStamps(requests: WorkTabStampRequest[]): Promise<unknown> {
  return invoke("capture_saved_work_tab_stamps", { requests })
}

export interface SessionEffortRequest {
  terminalId: string
  expectedScope: number
  expectedGeneration: number
}

export type SessionControlBlock =
  | "compaction"
  | "retry"
  | "approval"
  | "transition"
  | "paused"
  | "policy"
  | "fallback"
  | "journal"
  | "unsupported"
  | "busy"
  | "clear"

export interface SessionEffortState {
  terminalId: string
  scope: number
  generation: number
  runtimeGeneration: number
  selectionRevision: number
  effortBlock: SessionControlBlock | null
  modelBlock: SessionControlBlock | null
  sessionId: string
  sessionPath: string | null
  boundSessionPath: string | null
  provider: string
  modelId: string
  effectiveLevel: string | null
  configuredLevel: string | null
  supportedLevels: string[]
  canSet: boolean
  canSetModel: boolean
  clearPending: boolean
}

export type SessionEffortRead = SessionEffortState | "busy" | null

export function getSessionEffortState(request: SessionEffortRequest): Promise<SessionEffortRead> {
  return invoke("get_session_effort_state", { request })
}

function sessionWriteTarget(state: SessionEffortState) {
  return {
    terminalId: state.terminalId,
    expectedScope: state.scope,
    expectedGeneration: state.generation,
    runtimeGeneration: state.runtimeGeneration,
    selectionRevision: state.selectionRevision,
    sessionId: state.sessionId,
    sessionPath: state.sessionPath,
    provider: state.provider,
    modelId: state.modelId,
  }
}

export function setSessionEffort(
  state: SessionEffortState,
  level: string,
): Promise<SessionEffortState> {
  return invoke("set_session_effort", { request: { ...sessionWriteTarget(state), level } })
}

export function setSessionModel(
  state: SessionEffortState,
  nextProvider: string,
  nextModelId: string,
): Promise<SessionEffortState> {
  return invoke("set_session_model", {
    request: { ...sessionWriteTarget(state), nextProvider, nextModelId },
  })
}

export function switchTerminal(
  terminalId: string,
  modelSelector: string,
  thinkingLevel: string | null,
  supportedThinking: string[],
  currentModel: string | null,
  currentThinking: string | null,
  currentThinkingConfigured: string | null,
  currentThinkingReset = false,
  expectedScope?: number,
  expectedGeneration = 0,
): Promise<TerminalRuntime> {
  return invoke("switch_terminal", {
    request: {
      terminalId,
      modelSelector,
      thinkingLevel,
      supportedThinking,
      currentModel,
      currentThinking,
      currentThinkingConfigured,
      ...(currentThinkingReset && { currentThinkingReset }),
      ...(expectedScope !== undefined && { expectedScope }),
      ...(expectedGeneration && { expectedGeneration }),
    },
  })
}

export function sendSwitchInputRecovery(
  terminalId: string,
  generation: number,
  token: string,
): Promise<void> {
  return invoke("send_switch_input_recovery", {
    request: { terminalId, generation, token },
  })
}

export function discardSwitchInputRecovery(
  terminalId: string,
  generation: number,
  token: string,
): Promise<void> {
  return invoke("discard_switch_input_recovery", {
    request: { terminalId, generation, token },
  })
}

export function setTerminalPrimaryProviderPin(
  terminalId: string,
  pinned: boolean,
  expectedScope?: number,
  expectedGeneration = 0,
): Promise<TerminalStarted> {
  return invoke("set_terminal_primary_provider_pin", {
    request: { terminalId, pinned, expectedScope, expectedGeneration },
  })
}

export function attachTerminal(
  terminalId: string,
  attachmentId: string,
  generation: number | null,
  afterSeq: number | null,
): Promise<TerminalAttachment> {
  return invoke("attach_terminal", {
    request: { terminalId, attachmentId, generation, afterSeq },
  })
}

export function detachTerminal(terminalId: string, attachmentId: string): Promise<void> {
  return invoke("detach_terminal", { request: { terminalId, attachmentId } })
}

export function saveTerminalCapture(terminalId: string): Promise<TerminalCapture> {
  return invoke("save_terminal_capture", { terminalId })
}

export function writeTerminal(terminalId: string, data: string): Promise<void> {
  return invoke("write_terminal", { terminalId, data })
}

export function writeTerminalBinary(terminalId: string, data: string): Promise<void> {
  return invoke("write_terminal_binary", { terminalId, data })
}

export function resizeTerminal(terminalId: string, cols: number, rows: number): Promise<void> {
  return invoke("resize_terminal", { terminalId, cols, rows })
}

export function closeTerminal(terminalId: string): Promise<void> {
  return invoke("close_terminal", { terminalId })
}

export interface SavedTerminalClose {
  confirmedExit: boolean
  independentFailure: PtyExitEvent | null
}

export function closeSavedTerminal(terminalId: string): Promise<SavedTerminalClose> {
  return invoke("close_saved_terminal", { terminalId })
}

export function setSessionTitlePin(
  path: string,
  title: string | null,
  expectedIdentity?: Omit<SavedSessionIdentity, "filePath">,
): Promise<BootstrapPayload> {
  return invokeBootstrap("set_session_title_pin", {
    path,
    title,
    ...(expectedIdentity && { expectedIdentity }),
  })
}

export function deleteSession(path: string, forceSessionLease = false): Promise<BootstrapPayload> {
  return invokeBootstrap("delete_session", { path, forceSessionLease })
}

export function pickNativeSessionPins(): Promise<string[] | null> {
  return invoke("pick_native_session_pins")
}

export function readSessionTranscript(
  path: string,
  selector?: Pick<SessionSummary, "id" | "cwd" | "createdAt"> | ProjectDialogueAnchor,
  projectDialogueScope?: ProjectDialogueReadScope,
): Promise<SessionTranscript> {
  const identity = selector && !("byteOffset" in selector) ? selector : undefined
  const anchor = selector && "byteOffset" in selector ? selector : undefined
  if (identity && projectDialogueScope) {
    return Promise.reject(
      new Error("Cannot combine transcript identity with a project search scope"),
    )
  }
  return invoke("read_session_transcript", {
    path,
    ...(identity ? { expectedIdentity: identity } : {}),
    ...(anchor ? { dialogueAnchor: anchor } : {}),
    ...(projectDialogueScope ? { projectDialogueScope } : {}),
  })
}

export function readTranscriptPage(
  transcript: SessionTranscript,
  continuation: TranscriptPageCursor | null,
): Promise<TranscriptPage> {
  const { filePath, id, cwd, createdAt } = transcript.session
  return invoke("read_transcript_page", {
    request: {
      path: filePath,
      overviewUpdatedAt: transcript.updatedAt,
      expectedIdentity: { id, cwd, createdAt },
      continuation,
    },
  })
}

export function searchProjectDialogue(
  workspacePath: string,
  candidates: { path: string; sessionId: string }[],
  query: string,
): Promise<ProjectDialogueSearch> {
  return invoke("search_project_dialogue", { workspacePath, candidates, query })
}

export interface SavedSideTurn {
  question: string
  answer: string
  status: "running" | "complete" | "cancelled" | "error" | "interrupted"
  updatedAt: number
  textShortened: boolean
}

export interface SavedDelegatedAgent {
  agentId: string
  sessionId: string
  createdAt: string
  revision: string
}

export interface SavedDelegatedAgents {
  agents: SavedDelegatedAgent[]
  skipped: number
  unchecked: number
  omitted: number
  directoryLimited: boolean
  artifactsAbsent: boolean
}

export interface SavedDelegatedDialogue {
  messages: { role: "user" | "assistant"; text: string; shortened: boolean }[]
  earlierBytesOmitted: boolean
  omittedMessages: number
  skippedLongRecords: number
  unreadableRecords: number
  incompleteLastRecord: boolean
}

export function listSavedDelegatedAgents(
  session: SessionSummary,
): Promise<SavedDelegatedAgents | null> {
  const { filePath: path, id, cwd, createdAt } = session
  return invoke("list_saved_delegated_agents", { request: { path, id, cwd, createdAt } })
}

export function readSavedDelegatedDialogue(
  session: SessionSummary,
  agent: SavedDelegatedAgent,
): Promise<SavedDelegatedDialogue | null> {
  const { filePath: path, id, cwd, createdAt } = session
  return invoke("read_saved_delegated_dialogue", {
    request: { path, id, cwd, createdAt },
    agentId: agent.agentId,
    expectedSessionId: agent.sessionId,
    expectedRevision: agent.revision,
  })
}

export interface SavedSideQuestions {
  topics: {
    id: string
    first: SavedSideTurn
    followUps: SavedSideTurn[]
    omittedFollowUps: number
  }[]
  skippedTopics: number
  omittedTopics: number
}

export function readSavedSideQuestions(
  session: SessionSummary,
): Promise<SavedSideQuestions | null> {
  const { filePath: path, id, cwd, createdAt } = session
  return invoke("read_saved_side_questions", { request: { path, id, cwd, createdAt } })
}

export interface RecordedFileChanges {
  files: { path: string; changes: number; lastChangeAt: number }[]
  omittedPaths: number
  skippedRecords: number
  revision: string
}

export interface RecordedFileEdits {
  writes: {
    at: number
    preview:
      | { kind: "inline"; hunks: RecordedEditHunk[]; omittedHunks: number }
      | { kind: "external" | "unavailable" }
  }[]
  omittedWrites: number
}

export interface RecordedEditHunk {
  originalLine: number
  removedLines: number
  insertedLines: number
  insertedText: string
  shortened: boolean
}

export function readRecordedFileEdits(
  session: SessionSummary,
  literalPath: string,
  expectedRevision: string,
): Promise<RecordedFileEdits | null> {
  const { filePath: path, id, cwd, createdAt } = session
  return invoke("read_recorded_file_edits", {
    request: { path, id, cwd, createdAt },
    literalPath,
    expectedRevision,
  })
}

export function readRecordedFileChanges(
  session: SessionSummary,
): Promise<RecordedFileChanges | null> {
  const { filePath: path, id, cwd, createdAt } = session
  return invoke("read_recorded_file_changes", { request: { path, id, cwd, createdAt } })
}

export function readScopedSessionTranscript(
  { filePath, id, cwd, createdAt }: Pick<SessionSummary, "filePath" | "id" | "cwd" | "createdAt">,
  view: "savedBranch" | "ordinary",
): Promise<SessionTranscript | null> {
  return invoke("read_scoped_session_transcript", {
    expected: { filePath, id, cwd, createdAt },
    view,
  })
}

export function readSessionAnswers(path: string): Promise<SessionTranscript> {
  return invoke("read_session_answers", { path })
}

export function saveTerminalScrollTrace(
  samples: ScrollSample[],
  language: Lang,
): Promise<string | null> {
  return invoke("save_terminal_scroll_trace", { samples, language })
}

export function saveLoadedDialogue(markdown: string, language: Lang): Promise<string | null> {
  return invoke("save_loaded_dialogue", { markdown, language })
}

export function readSavedAnswerPreview(
  path: string,
  expectedId: string,
  expectedProjectKey: string,
  expectedCreatedAt: string,
): Promise<SavedAnswerPreview> {
  return invoke("read_saved_answer_preview", {
    path,
    expectedId,
    expectedProjectKey,
    expectedCreatedAt,
  })
}

// Same verified reader, explicit batch request only; legacy preview calls do
// not request or receive older answer bodies.
export function readSavedAnswerPreviews(
  path: string,
  expectedId: string,
  expectedProjectKey: string,
  expectedCreatedAt: string,
  expectedCwd: string,
): Promise<SavedAnswerPreviewBatch> {
  return invoke("read_saved_answer_preview", {
    path,
    expectedId,
    expectedProjectKey,
    expectedCreatedAt,
    expectedCwd,
    recentAnswers: true,
  })
}

export function openContentLink(
  uri: string,
  sessionPath?: string | null,
  action: "open" | "reveal" = "open",
): Promise<void> {
  return invoke("open_content_link", { request: { uri, sessionPath, action } })
}

export function importSessions(requests: ImportSessionRequest[]): Promise<ImportBatchPayload> {
  return invokeBootstrap("import_sessions", { requests })
}

export function listCodexSessions(): Promise<CodexSessionSummary[]> {
  return invoke("list_codex_sessions")
}

export function loadOmpConfig(
  runtime: OmpConfigRuntime,
  witness?: OmpConfigReadWitness,
): Promise<OmpConfigSnapshot> {
  if (
    ompConfigFlight &&
    ompConfigFlight.runtime.ompAvailable === runtime.ompAvailable &&
    ompConfigFlight.runtime.ompExecutable === runtime.ompExecutable &&
    ompConfigFlight.runtime.ompVersion === runtime.ompVersion
  ) {
    if (witness && ompConfigFlight.previewContext !== witness.context) witness.rejectSharedRead()
    return ompConfigFlight.request
  }
  return requestOmpConfig(runtime, "load_omp_config", witness)
}

export function refreshOmpConfig(
  runtime: OmpConfigRuntime,
  witness?: OmpConfigReadWitness,
): Promise<OmpConfigSnapshot> {
  // A changed runtime also triggers App's ordinary load. Let it share this
  // fresh request, but never let a manual refresh reuse an earlier read.
  return requestOmpConfig(runtime, "refresh_omp_config", witness)
}

function requestOmpConfig(
  runtime: OmpConfigRuntime,
  command: "load_omp_config" | "refresh_omp_config",
  witness?: OmpConfigReadWitness,
): Promise<OmpConfigSnapshot> {
  const request = invoke<OmpConfigSnapshot>(command).finally(() => {
    if (ompConfigFlight?.request === request) ompConfigFlight = null
  })
  ompConfigFlight = { runtime, request, previewContext: witness?.context }
  return request
}

export interface ModelContextPreview {
  ticket?: string
  manual?: { path: string; beforeLine: number; yaml: string }
  selector: string
  currentWindow: number
  nextWindow: number
}

export function previewModelContext(
  provider: string,
  modelId: string,
  window: number | null,
): Promise<ModelContextPreview> {
  return invoke("preview_model_context", { request: { provider, modelId, window } })
}

export function applyModelContext(ticket: string): Promise<number> {
  ompConfigFlight = null
  return invoke("apply_model_context", { ticket })
}

export function checkOmpUpdate(): Promise<OmpUpdateInfo> {
  return invoke("check_omp_update")
}

export function sampleResourceHealth(
  workspacePath: string | null,
): Promise<ResourceHealthSnapshot> {
  return invoke("sample_resource_health", { workspacePath })
}

export function sampleTerminalWorkingSet(
  terminalId: string,
  processId: number,
): Promise<TerminalWorkingSet> {
  return invoke("sample_terminal_working_set", { terminalId, processId })
}

interface BackendError {
  code?: string
  message?: string
  details?: string
  settingsPath?: string
  backupPath?: string | null
  failureStage?: string
  recovery?: SwitchInputRecoveryMetadata | null
}

export interface SessionLeaseConflictDetails {
  metadataState: "valid" | "corrupt" | "missing" | "reclaim_pending"
  ownerPid: number | null
  ownerStartedAt: string | null
  acquiredAt: string | null
  sessionPath: string
}

const BACKEND_ERROR_TEXT: Record<string, Record<Lang, string>> = {
  session_import_refresh_failed: {
    ru: "Результаты импорта получены, но не удалось обновить список сессий.",
    en: "Import results were received, but the session list could not refresh.",

    zh: "导入结果已获取，但会话列表刷新失败。",
  },
  backend_join_failed: {
    ru: "Фоновая операция backend завершилась аварийно",
    en: "The backend background operation failed",

    zh: "backend 后台操作失败",
  },
  bootstrap_failed: {
    ru: "Не удалось загрузить данные OMP",
    en: "Failed to load OMP data",
    zh: "加载 OMP 数据失败",
  },
  settings_unavailable: {
    ru: "Настройки OMP Desktop недоступны",
    en: "OMP Desktop settings are unavailable",

    zh: "OMP Desktop 设置不可用",
  },
  workspace_add_failed: {
    ru: "Не удалось добавить проект",
    en: "Failed to add the project",
    zh: "添加项目失败",
  },
  workspace_rename_failed: {
    ru: "Не удалось переименовать проект",
    en: "Failed to rename the project",

    zh: "重命名项目失败",
  },
  workspace_group_failed: {
    ru: "Не удалось изменить группу проекта",
    en: "Failed to change the project group",
    zh: "无法更改项目分组",
  },
  workspace_preset_copy_failed: {
    ru: "Не удалось скопировать пресет запуска.",
    en: "Could not copy the launch preset.",
    zh: "无法复制启动预设。",
  },
  workspace_preset_copy_project_changed: {
    ru: "Папка проекта недоступна или изменилась. Выберите доступный добавленный проект.",
    en: "A project folder changed or is unavailable. Choose an available added project.",
    zh: "项目文件夹已更改或不可用。请选择可用的已添加项目。",
  },
  workspace_preset_copy_stale: {
    ru: "Исходный пресет изменился. Откройте настройки пресетов заново.",
    en: "The original preset changed. Reopen the preset editor.",
    zh: "原预设已更改。请重新打开预设编辑器。",
  },
  workspace_preset_copy_duplicate: {
    ru: "В выбранном проекте уже есть пресет с таким именем. Он не изменён.",
    en: "The destination already has a preset with this name. It was not changed.",
    zh: "目标项目已有同名预设，原预设未更改。",
  },
  workspace_preset_copy_full: {
    ru: "В выбранном проекте уже восемь пресетов. Выберите другой проект.",
    en: "The destination already has eight presets. Choose a different project.",
    zh: "目标项目已有八个预设。请选择其他项目。",
  },
  workspace_reconnect_failed: {
    ru: "Не удалось изменить папку проекта",
    en: "Could not change the project folder",
    zh: "无法更改项目文件夹",
  },
  workspace_reconnect_destination_presets: {
    ru: "В выбранной папке уже есть пресеты запуска. Папка проекта не изменена.",
    en: "The selected folder already has launch presets. The project folder was not changed.",
    zh: "所选文件夹已有启动预设，项目文件夹未更改。",
  },
  workspace_remove_failed: {
    ru: "Не удалось удалить проект из списка",
    en: "Failed to remove the project from the list",

    zh: "从列表中删除项目失败",
  },
  settings_save_failed: {
    ru: "Не удалось сохранить настройки",
    en: "Failed to save settings",
    zh: "保存设置失败",
  },
  content_link_failed: {
    ru: "Не удалось открыть ссылку",
    en: "Failed to open link",

    zh: "打开链接失败",
  },
  resource_health_failed: {
    ru: "Не удалось проверить системные ресурсы",
    en: "Failed to check system resources",

    zh: "检查系统资源失败",
  },
  saved_terminal_close_failed: {
    ru: "Не удалось подтвердить завершение сессии. Вкладка оставлена открытой.",
    en: "Session exit could not be confirmed. The tab was kept open.",
    zh: "无法确认会话已退出，标签页仍保持打开。",
  },
  terminal_capture_failed: {
    ru: "Не удалось сохранить вывод терминала",
    en: "Failed to save terminal output",

    zh: "保存终端输出失败",
  },
  session_active_rename: {
    ru: "Сначала остановите активную сессию OMP",
    en: "Stop the active OMP session before renaming it",

    zh: "重命名前请先停止当前活动的 OMP 会话",
  },
  session_active_delete: {
    ru: "Сначала остановите активную сессию OMP",
    en: "Stop the active OMP session before deleting it",

    zh: "删除前请先停止当前活动的 OMP 会话",
  },
  session_lease_active: {
    ru: "Эта сессия уже открыта другим процессом OMP Desktop",
    en: "This session is already open in another OMP Desktop process",

    zh: "该会话已在另一个 OMP Desktop 进程中打开",
  },
  session_lease_stale: {
    ru: "После аварийного завершения осталась запись владельца сессии",
    en: "A stale session owner record remains after an interrupted run",

    zh: "中断运行后残留了会话所有者记录",
  },
  session_lease_failed: {
    ru: "Не удалось безопасно получить владение сессией",
    en: "Failed to acquire session ownership safely",

    zh: "安全获取会话租约失败",
  },
  session_rename_failed: {
    ru: "Не удалось переименовать сессию",
    en: "Failed to rename the session",

    zh: "重命名会话失败",
  },
  session_title_pin_failed: {
    ru: "Не удалось зафиксировать название сессии",
    en: "Failed to save the session title",
    zh: "保存会话标题失败",
  },
  session_delete_failed: {
    ru: "Не удалось удалить сессию",
    en: "Failed to delete the session",
    zh: "删除会话失败",
  },
  session_import_failed: {
    ru: "Не удалось импортировать сессию",
    en: "Failed to import the session",

    zh: "导入会话失败",
  },
  codex_sessions_load_failed: {
    ru: "Не удалось загрузить сессии Codex",
    en: "Failed to load Codex sessions",

    zh: "加载 Codex 会话失败",
  },
  transcript_read_failed: {
    ru: "Не удалось прочитать транскрипт",
    en: "Failed to read the transcript",

    zh: "读取会话记录失败",
  },
  omp_config_load_failed: {
    ru: "Не удалось загрузить настройки OMP",
    en: "Failed to load OMP settings",

    zh: "加载 OMP 设置失败",
  },
  omp_config_save_failed: {
    ru: "Не удалось сохранить настройки OMP",
    en: "Failed to save OMP settings",

    zh: "保存 OMP 设置失败",
  },
  omp_update_check_failed: {
    ru: "Не удалось проверить обновление OMP",
    en: "Failed to check for OMP updates",

    zh: "检查 OMP 更新失败",
  },
  omp_timeout: {
    ru: "OMP не ответил вовремя и был остановлен",
    en: "OMP timed out and was stopped",

    zh: "OMP 超时并已停止",
  },
  omp_output_limit: {
    ru: "OMP вернул слишком большой объём данных",
    en: "OMP returned too much data",

    zh: "OMP 返回的数据量过大",
  },
  omp_spawn_failed: {
    ru: "Не удалось запустить OMP",
    en: "Failed to start OMP",
    zh: "启动 OMP 失败",
  },
  omp_io_failed: {
    ru: "Ошибка обмена данными с OMP",
    en: "Failed to communicate with OMP",
    zh: "与 OMP 通信失败",
  },
  omp_invalid_json: {
    ru: "OMP вернул некорректные данные",
    en: "OMP returned invalid data",
    zh: "OMP 返回了无效数据",
  },
  omp_command_failed: {
    ru: "Команда OMP завершилась с ошибкой",
    en: "The OMP command failed",
    zh: "OMP 命令执行失败",
  },
  terminal_switch_failed: {
    ru: "Не удалось сменить модель",
    en: "Failed to switch models",
    zh: "切换模型失败",
  },
  terminal_switch_thinking_unconfirmed: {
    ru: "Уровень рассуждений ещё не подтверждён. Выберите модель и уровень в терминале.",
    en: "The reasoning level isn’t confirmed yet. Choose the model and level in the terminal.",
    zh: "推理级别尚未确认，请在终端中选择模型和级别。",
  },
  terminal_switch_busy: {
    ru: "Смена модели уже выполняется",
    en: "A model switch is in progress",
    zh: "模型切换正在进行中",
  },
  terminal_switch_input_recovery: {
    ru: "Смена модели не завершилась; ввод сохранён",
    en: "The model switch failed; input was preserved",

    zh: "模型切换未完成；输入已保留",
  },
  terminal_switch_recovery_pending: {
    ru: "Сначала обработайте сохранённый ввод",
    en: "Resolve the preserved input first",

    zh: "请先处理已保留的输入",
  },
  terminal_switch_recovery_send_failed: {
    ru: "Не удалось безопасно отправить сохранённый ввод",
    en: "Failed to send the preserved input safely",

    zh: "安全发送已保留的输入失败",
  },
  terminal_switch_recovery_stale: {
    ru: "Состояние сохранённого ввода уже изменилось",
    en: "The preserved input state has changed",

    zh: "已保留输入的状态已发生变化",
  },
  terminal_switch_recovery_busy: {
    ru: "Сохранённый ввод уже отправляется",
    en: "The preserved input is already being sent",

    zh: "已保留的输入正在发送中",
  },
}

export function errorMessage(
  error: unknown,
  language: Lang = "ru",
  { includeDetails = false }: { includeDetails?: boolean } = {},
): string {
  const parsed = parseBackendError(error)
  const message =
    (parsed.code && BACKEND_ERROR_TEXT[parsed.code]?.[language]) ||
    parsed.message ||
    parsed.details ||
    (language === "en" ? "Unknown error" : language === "zh" ? "未知错误" : "Неизвестная ошибка")
  const details = parsed.details?.trim()
  return includeDetails && details && details !== message
    ? `${message}: ${boundedBackendErrorText(details)}`
    : message
}

export function backendErrorCode(error: unknown): string | null {
  return parseBackendError(error).code ?? null
}

export function sessionLeaseConflictDetails(error: unknown): SessionLeaseConflictDetails | null {
  const parsed = parseBackendError(error)
  if (parsed.code !== "session_lease_active" && parsed.code !== "session_lease_stale") return null
  if (!parsed.details) return null
  try {
    const details = JSON.parse(parsed.details) as Partial<SessionLeaseConflictDetails>
    if (
      !["valid", "corrupt", "missing", "reclaim_pending"].includes(details.metadataState ?? "") ||
      typeof details.sessionPath !== "string" ||
      (details.ownerPid !== null &&
        details.ownerPid !== undefined &&
        !Number.isSafeInteger(details.ownerPid)) ||
      (details.ownerStartedAt !== null &&
        details.ownerStartedAt !== undefined &&
        typeof details.ownerStartedAt !== "string") ||
      (details.acquiredAt !== null &&
        details.acquiredAt !== undefined &&
        typeof details.acquiredAt !== "string")
    ) {
      return null
    }
    return {
      metadataState: details.metadataState as SessionLeaseConflictDetails["metadataState"],
      ownerPid: details.ownerPid ?? null,
      ownerStartedAt: details.ownerStartedAt ?? null,
      acquiredAt: details.acquiredAt ?? null,
      sessionPath: details.sessionPath,
    }
  } catch {
    return null
  }
}

export function settingsUnavailableDetails(error: unknown): SettingsUnavailableDetails | null {
  const parsed = parseBackendError(error)
  if (parsed.code !== "settings_unavailable") return null
  return {
    code: "settings_unavailable",
    message: parsed.message || "Настройки OMP Desktop недоступны",
    details: parsed.details || null,
    settingsPath: parsed.settingsPath?.trim() || "settings.json",
    backupPath: parsed.backupPath?.trim() || null,
    failureStage: parsed.failureStage?.trim() || "unknown",
  }
}

export function switchInputRecoveryDetails(error: unknown): SwitchInputRecoveryMetadata | null {
  const recovery = parseBackendError(error).recovery
  if (!recovery || typeof recovery !== "object") return null
  if (
    typeof recovery.terminalId !== "string" ||
    !["pending", "sending", "failedSend"].includes(recovery.state) ||
    !Number.isSafeInteger(recovery.generation) ||
    recovery.generation < 0 ||
    !Number.isSafeInteger(recovery.byteCount) ||
    recovery.byteCount < 0 ||
    typeof recovery.token !== "string" ||
    recovery.token.length === 0
  ) {
    return null
  }
  return {
    terminalId: recovery.terminalId,
    state: recovery.state,
    generation: recovery.generation,
    byteCount: recovery.byteCount,
    token: recovery.token,
  }
}

const MAX_BACKEND_ERROR_TEXT = 8 * 1024

function normalizeBackendError(value: unknown): BackendError | null {
  if (!value || typeof value !== "object" || value instanceof Error) return null
  const candidate = value as Record<string, unknown>
  const normalized: BackendError = {}
  if (typeof candidate.code === "string") normalized.code = candidate.code
  if (typeof candidate.message === "string") normalized.message = candidate.message
  if (typeof candidate.details === "string") normalized.details = candidate.details
  if (typeof candidate.settingsPath === "string") normalized.settingsPath = candidate.settingsPath
  if (candidate.backupPath === null || typeof candidate.backupPath === "string") {
    normalized.backupPath = candidate.backupPath
  }
  if (typeof candidate.failureStage === "string") normalized.failureStage = candidate.failureStage
  if (candidate.recovery && typeof candidate.recovery === "object") {
    normalized.recovery = candidate.recovery as SwitchInputRecoveryMetadata
  }
  return normalized.code || normalized.message || normalized.details ? normalized : null
}

function boundedBackendErrorText(value: string): string {
  return value.length <= MAX_BACKEND_ERROR_TEXT
    ? value
    : `${value.slice(0, MAX_BACKEND_ERROR_TEXT)}…`
}

function parseBackendError(error: unknown): BackendError {
  const structured = normalizeBackendError(error)
  if (structured) return structured

  let raw: string
  if (error instanceof Error) raw = error.message
  else if (typeof error === "string") raw = error
  else {
    try {
      raw = JSON.stringify(error) ?? ""
    } catch {
      raw = String(error)
    }
  }
  raw = boundedBackendErrorText(raw)
  const coded = /^\[([a-z_]+)]\s*([\s\S]*)$/.exec(raw)
  if (coded) {
    return { code: coded[1], details: coded[2] || undefined }
  }
  if (raw.startsWith("{") && raw.endsWith("}")) {
    try {
      const parsed = normalizeBackendError(JSON.parse(raw))
      if (parsed) return parsed
    } catch {
      // Fall through to the plain message.
    }
  }
  return { message: raw || undefined }
}

export function readProjectInstructions(path: string, workspaceKey: string) {
  return invoke<ProjectInstructionFile[]>("read_project_instructions", { path, workspaceKey })
}

export type ProjectDeclarationField =
  { state: "unset" | "unsupported" } | { state: "literal"; value: string }

export function readProjectLaunchDeclaration(path: string, workspaceKey: string) {
  return invoke<{
    modelSelector: ProjectDeclarationField
    defaultThinkingLevel: ProjectDeclarationField
  } | null>("read_project_launch_declaration", { path, workspaceKey })
}
