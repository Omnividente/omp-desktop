import { Fragment, useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react"
import type { AddWorktree } from "./ProjectWorktrees"
import { CopyButton } from "./CopyButton"
import { Icon } from "./Icon"
import { ProjectLaunchDeclaration } from "./ProjectLaunchDeclaration"
import { ProjectFileJournalSearch } from "./ProjectFileJournalSearch"
import { ProjectSessionShortcut } from "./ProjectSessionShortcut"
import { ProjectPromptTemplates } from "./ProjectPromptTemplates"
import type { ProjectPromptTemplateDraft } from "./projectPromptDraft"
import { ProjectWorktrees } from "./ProjectWorktrees"
import { ProjectTranscriptBookmarks, type OpenProjectBookmark } from "./ProjectTranscriptBookmarks"
import { t, type Lang } from "./i18n"
import type {
  OmpConfigSnapshot,
  OmpModelInfo,
  RuntimeInfo,
  SessionSummary,
  WorkspaceSummary,
} from "./types"
import { savedSessionModelStart } from "./ProjectLaunchPresetDialog"
import { formatRelative, formatShortcut } from "./uiUtils"
import "./WorkspaceHome.css"

interface WorkspaceHomeProps {
  primaryActionRef: RefObject<HTMLButtonElement | null>
  workspace: WorkspaceSummary | null
  sessions: SessionSummary[]
  shortcutSessions?: readonly SessionSummary[]
  fileJournalSessions?: readonly SessionSummary[]
  selectedSession: SessionSummary | null
  runtime: RuntimeInfo
  launching: string | null
  lang: Lang
  onLaunch: (session?: SessionSummary) => void
  onChooseLaunchModel?: () => void
  launchModelChoiceDisabled?: boolean
  models?: OmpModelInfo[]
  plainNewSettings?: Pick<OmpConfigSnapshot, "roles" | "defaultThinkingLevel"> | null
  onLaunchWithSavedModel?: (session: SessionSummary) => void
  bookmarkSessions?: SessionSummary[]
  transcriptReaderOpen?: boolean
  onOpenBookmark?: OpenProjectBookmark
  onCompareSavedAnswers?: () => void
  onReadTranscript: (path: string) => void
  onReadShortcut?: (session: SessionSummary) => void
  onError: (message: string) => void
  onReveal: (path: string) => void
  onAddWorktree?: AddWorktree
  otherProjectHistory?: ReactNode
  nextStepsPanel?: ReactNode
  referenceSessions?: ReactNode
  savedWorkTabs?: ReactNode
  onOpenFolder: () => void
  onOpenProjectPromptDraft?: (template?: ProjectPromptTemplateDraft) => void
  onReconnectWorkspace?: (workspace: WorkspaceSummary) => void
}

function settingsValue(value: unknown, lang: Lang) {
  if (value === undefined || value === null || value === "")
    return t(lang, "launchSettingsUnspecified")
  // Keep the configured selector literal, including role chains and level suffixes.
  // Don't let control characters or unexpectedly large values take over the header.
  if (typeof value !== "string" || value.length > 256 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value))
    return t(lang, "launchDeclarationUnsupported")
  if (!value.trim()) return t(lang, "launchSettingsUnspecified")
  return <code dir="auto">{value}</code>
}

function sessionDetails(session: SessionSummary, lang: Lang) {
  const { model } = session
  const label = model === null ? t(lang, "noModel") : model.slice(model.lastIndexOf("/") + 1)
  return `${label} / ${formatRelative(session.updatedAt, lang)}`
}

export function WorkspaceHome({
  primaryActionRef,
  workspace,
  sessions,
  shortcutSessions = sessions,
  fileJournalSessions,
  selectedSession,
  runtime,
  launching,
  lang,
  onLaunch,
  onChooseLaunchModel,
  launchModelChoiceDisabled,
  models,
  plainNewSettings,
  onLaunchWithSavedModel,
  bookmarkSessions,
  transcriptReaderOpen = false,
  onOpenBookmark,
  onCompareSavedAnswers,
  onReadTranscript,
  onReadShortcut,
  onError,
  onReveal,
  onAddWorktree,
  onOpenFolder,
  otherProjectHistory,
  nextStepsPanel,
  referenceSessions,
  savedWorkTabs,
  onOpenProjectPromptDraft,
  onReconnectWorkspace,
}: WorkspaceHomeProps) {
  const launchDeclarationId = useId()
  const settingsPreviewId = useId()
  const savedModelDescriptionId = useId()
  const homeRef = useRef<HTMLDivElement>(null)
  const continuationRef = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (homeRef.current) homeRef.current.scrollTop = 0
  }, [workspace?.path])
  const selectedPath = selectedSession?.filePath
  useLayoutEffect(() => {
    if (selectedPath) continuationRef.current?.scrollIntoView?.({ block: "nearest" })
  }, [selectedPath])
  if (!workspace) {
    return (
      <div className="empty-workspace" ref={homeRef}>
        <div className="workspace-sheet">
          <Icon name="folderOpen" size={32} />
          <h1>{t(lang, "emptyTitle")}</h1>
          <p>{t(lang, "emptyDesc")}</p>
          <div className="empty-workspace-actions">
            <button
              className="button primary large"
              onClick={onOpenFolder}
              ref={primaryActionRef}
              type="button"
            >
              <Icon name="plus" />
              {t(lang, "btnOpenFolder")}
            </button>
            <kbd>{formatShortcut("Ctrl + Shift + O", runtime.platform)}</kbd>
          </div>
          {nextStepsPanel}
          {referenceSessions && (
            <section className="recent-card project-saved-history" key="saved-history">
              <Fragment key="reference-sessions">{referenceSessions}</Fragment>
            </section>
          )}
          {savedWorkTabs}
        </div>
      </div>
    )
  }

  const sessionShortcut = onReadShortcut && (
    <ProjectSessionShortcut
      key={workspace.path}
      project={workspace.path}
      sessions={shortcutSessions}
      selected={selectedSession}
      lang={lang}
      onRead={onReadShortcut}
    />
  )
  const missing = workspace.directoryMissing === true
  const showSettings = !missing && runtime.ompAvailable && !!plainNewSettings
  const newDescription = [
    showSettings && settingsPreviewId,
    workspace.pinned && !missing && launchDeclarationId,
  ]
    .filter(Boolean)
    .join(" ")
  const latest = sessions[0] ?? null
  const focusSession = selectedSession ?? latest
  const savedModel =
    focusSession?.source === "omp" &&
    !focusSession.selectionTruncated &&
    focusSession.cwd === workspace.path &&
    (focusSession.model?.length ?? 0) <= 512
      ? focusSession.model
      : null
  const savedModelUsable =
    focusSession && savedSessionModelStart(models ?? [], workspace.path, focusSession)
  const isSelected = selectedSession !== null && selectedSession.filePath !== latest?.filePath
  const canLaunch = !missing && launching === null && runtime.ompAvailable
  const recentSessions: SessionSummary[] = []
  for (const session of sessions) {
    if (session.filePath === focusSession?.filePath) continue
    recentSessions.push(session)
    if (recentSessions.length === 4) break
  }

  const compareSavedAnswers = onCompareSavedAnswers && (
    <button
      aria-haspopup="dialog"
      className="button secondary answer-comparison-trigger"
      onClick={(event) => {
        event.currentTarget.focus({ preventScroll: true })
        onCompareSavedAnswers()
      }}
      type="button"
    >
      <Icon name="split" size={15} />
      {t(lang, "answerCompareTitle")}
    </button>
  )

  return (
    <div className="workspace-home" ref={homeRef}>
      <div className="workspace-sheet">
        <header className="workspace-heading">
          <h1>{workspace.name}</h1>
          <div className="workspace-heading-actions">
            {missing && onReconnectWorkspace ? (
              <button
                className="button primary large workspace-new"
                onClick={() => onReconnectWorkspace(workspace)}
                ref={primaryActionRef}
                type="button"
              >
                <Icon name="folderOpen" />
                {t(lang, "workspaceReconnect")}
              </button>
            ) : (
              <button
                className="button primary large workspace-new"
                aria-describedby={newDescription || undefined}
                disabled={!canLaunch}
                onClick={() => onLaunch()}
                ref={primaryActionRef}
                type="button"
              >
                <Icon name="plus" />
                {launching === "new" ? t(lang, "launching") : t(lang, "btnNewSession")}
              </button>
            )}
            {!missing && onChooseLaunchModel && (
              <button
                aria-haspopup="dialog"
                className="button secondary workspace-one-time-launch"
                disabled={!canLaunch || launchModelChoiceDisabled}
                onClick={(event) => {
                  event.currentTarget.focus({ preventScroll: true })
                  onChooseLaunchModel()
                }}
                onKeyDown={(event) => {
                  // Escape can return focus here while the Start key is still held.
                  if (event.key === "Enter" && event.repeat) event.preventDefault()
                }}
                type="button"
              >
                {t(lang, "oneTimeLaunch")}
              </button>
            )}
            {onOpenProjectPromptDraft && (
              <button
                aria-haspopup="dialog"
                className="button secondary workspace-prompt-draft"
                onClick={(event) => {
                  event.currentTarget.focus({ preventScroll: true })
                  onOpenProjectPromptDraft()
                }}
                type="button"
              >
                <Icon name="edit" size={15} />
                {t(lang, "projectPromptDraft")}
              </button>
            )}
          </div>
          {showSettings && (
            <div className="workspace-launch-settings" id={settingsPreviewId}>
              <span>{t(lang, "launchSettingsSource")}</span>
              <span>
                {t(lang, "launchDeclarationModel")}:{" "}
                {settingsValue(
                  plainNewSettings.roles.find((role) => role.role === "default")?.selector,
                  lang,
                )}
              </span>
              <span>
                {t(lang, "thinkingLevel")}:{" "}
                {settingsValue(plainNewSettings.defaultThinkingLevel, lang)}
              </span>
            </div>
          )}
          {workspace.pinned && !missing && (
            <ProjectLaunchDeclaration
              key={JSON.stringify([workspace.key, workspace.path])}
              id={launchDeclarationId}
              path={workspace.path}
              workspaceKey={workspace.key}
              lang={lang}
            />
          )}
          <div className="workspace-path-actions">
            <button
              aria-label={`${t(lang, "showInExplorer")}: ${workspace.path}`}
              className="workspace-path"
              disabled={missing}
              onClick={() => onReveal(workspace.path)}
              title={`${t(lang, "showInExplorer")}\n${workspace.path}`}
              type="button"
            >
              <Icon name="folder" size={15} />
              <span>{workspace.path}</span>
              <Icon name="external" size={13} />
            </button>
            <CopyButton
              text={workspace.path}
              label={t(lang, "copyWorkspacePath")}
              lang={lang}
              onError={onError}
            />
          </div>
        </header>

        <dl className="workspace-facts">
          <div>
            <dt>{t(lang, "statSessions")}</dt>
            <dd>{workspace.sessionCount}</dd>
          </div>
          <div>
            <dt title={t(lang, "statByFileTime")}>{t(lang, "statLastRun")}</dt>
            <dd className="workspace-last-active">{formatRelative(workspace.lastActive, lang)}</dd>
          </div>
          <div>
            <dt>{t(lang, "platform")}</dt>
            <dd>
              {runtime.platform} {runtime.arch}
            </dd>
          </div>
        </dl>
        {missing && (
          <p className="workspace-runtime-note" role="status">
            <strong>{t(lang, "workspaceFolderMissing")}. </strong>
            {t(lang, "workspaceFolderMissingHelp")}
          </p>
        )}
        {!runtime.ompAvailable && !missing && (
          <p className="workspace-runtime-note">{t(lang, "workspaceOmpHint")}</p>
        )}

        {focusSession && (
          <section className="workspace-continuation" ref={continuationRef}>
            <div>
              <h2>{t(lang, isSelected ? "workspaceSelectedSession" : "workspaceLastSession")}</h2>
              <p>{focusSession.title}</p>
              <small>{sessionDetails(focusSession, lang)}</small>
            </div>
            <div className="workspace-continuation-actions">
              <button
                aria-label={`${t(lang, "openTranscript")}: ${focusSession.title}`}
                className="button secondary"
                onClick={() => onReadTranscript(focusSession.filePath)}
                type="button"
              >
                <Icon name="history" size={15} />
                {t(lang, "transcriptRead")}
              </button>
              <button
                className="button secondary workspace-resume"
                disabled={!canLaunch}
                onClick={() => onLaunch(focusSession)}
                type="button"
              >
                <Icon name="play" size={15} />
                {t(lang, isSelected ? "btnResumeSelected" : "btnResumeLast")}
              </button>
            </div>
            {savedModel && focusSession && onLaunchWithSavedModel && (
              <div className="hero-saved-model">
                <button
                  aria-describedby={savedModelDescriptionId}
                  className="button secondary"
                  disabled={!savedModelUsable || !canLaunch}
                  onClick={() => onLaunchWithSavedModel(focusSession)}
                  type="button"
                >
                  <Icon name="plus" size={14} />
                  {t(lang, "newWithSavedModel")}
                </button>
                <small id={savedModelDescriptionId}>
                  <code>{savedModel}</code>
                  {" · "}
                  {t(
                    lang,
                    savedModelUsable ? "newWithSavedModelHint" : "newWithSavedModelUnavailable",
                  )}
                </small>
              </div>
            )}
          </section>
        )}

        {nextStepsPanel}

        {(onOpenBookmark && bookmarkSessions) || sessionShortcut || referenceSessions ? (
          <section className="recent-card project-saved-history" key="saved-history">
            {onOpenBookmark && bookmarkSessions ? (
              <ProjectTranscriptBookmarks
                key={"project-bookmarks:" + workspace.path}
                language={lang}
                sessions={bookmarkSessions}
                readerOpen={transcriptReaderOpen}
                onOpen={onOpenBookmark}
                sessionShortcut={sessionShortcut}
              />
            ) : (
              sessionShortcut
            )}
            {/* Keep the global shelf outside the project-keyed bookmark subtree. */}
            <Fragment key="reference-sessions">{referenceSessions}</Fragment>
          </section>
        ) : null}

        {(recentSessions.length > 0 || !focusSession || compareSavedAnswers) && (
          <section className="workspace-recent">
            <div className="workspace-recent-heading">
              <h2 className={focusSession && recentSessions.length === 0 ? "sr-only" : undefined}>
                {t(
                  lang,
                  focusSession && recentSessions.length === 0 ? "answerCompareTitle" : "recent",
                )}
              </h2>
              {compareSavedAnswers}
            </div>
            {recentSessions.length === 0 ? (
              !focusSession && (
                <div className="inline-empty">
                  <Icon name="history" />
                  <div>
                    <strong>{t(lang, "noSessionsYet")}</strong>
                    {runtime.ompAvailable && <p>{t(lang, "noSessionsDesc")}</p>}
                  </div>
                </div>
              )
            ) : (
              <ul className="recent-list">
                {recentSessions.map((session) => (
                  <li className="recent-session" key={session.filePath}>
                    <div className="recent-copy">
                      <strong title={session.title}>{session.title}</strong>
                      <small>{sessionDetails(session, lang)}</small>
                    </div>
                    <div className="recent-actions">
                      <button
                        className="button secondary recent-read"
                        aria-label={`${t(lang, "openTranscript")}: ${session.title}`}
                        onClick={() => onReadTranscript(session.filePath)}
                        type="button"
                      >
                        <Icon name="history" size={14} />
                        {t(lang, "transcriptRead")}
                      </button>
                      <button
                        className="button secondary recent-resume"
                        aria-label={`${t(lang, "resumeSession")}: ${session.title}`}
                        disabled={!canLaunch}
                        onClick={() => onLaunch(session)}
                        type="button"
                      >
                        <Icon name="play" size={14} />
                        {t(lang, "workspaceResumeShort")}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
        {workspace.pinned && !missing && (
          <ProjectWorktrees
            key={"worktrees:" + workspace.path}
            workspacePath={workspace.path}
            lang={lang}
            onAdd={onAddWorktree}
          />
        )}
        {workspace.pinned && !missing && (
          <ProjectPromptTemplates
            key={JSON.stringify(["templates", workspace.key, workspace.path])}
            workspacePath={workspace.path}
            lang={lang}
            onError={onError}
            onUseDraft={
              onOpenProjectPromptDraft
                ? (relativePath, text) =>
                    onOpenProjectPromptDraft({
                      workspaceKey: workspace.key,
                      workspacePath: workspace.path,
                      relativePath,
                      text,
                    })
                : undefined
            }
          />
        )}
        {fileJournalSessions && (
          <ProjectFileJournalSearch
            key={"file-journal:" + workspace.key}
            lang={lang}
            platform={runtime.platform}
            projectKey={workspace.key}
            sessions={fileJournalSessions}
            workspacePath={workspace.path}
          />
        )}
        {savedWorkTabs}
        {otherProjectHistory}
      </div>
    </div>
  )
}
