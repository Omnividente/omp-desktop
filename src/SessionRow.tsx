import React, {
  KeyboardEvent as ReactKeyboardEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react"
import { createPortal } from "react-dom"
import type { SessionSummary } from "./types"
import type { Lang } from "./i18n"
import { Icon } from "./Icon"
import { t } from "./i18n"
import { formatRelative } from "./uiUtils"
import "./WorkspaceNavigation.css"

interface SessionRowProps {
  session: SessionSummary
  currentModel?: string | null
  modelIsLive?: boolean
  lang: Lang
  selected: boolean
  busy: boolean
  renaming: boolean
  sessionOpen: boolean
  sessionRunning: boolean
  sessionThinking: boolean
  deleting: boolean
  actionsDisabled: boolean
  renameValue: string
  launchDisabled: boolean
  depth: number
  hasChildren: boolean
  childrenExpanded: boolean
  groupToggleDisabled?: boolean
  onSelect: () => void
  onDoubleLaunch: () => void
  onKeySelect: (e: ReactKeyboardEvent<HTMLDivElement>) => void
  onToggleChildren: () => void
  onCopyToWorkspace?: (event: React.MouseEvent) => void
  onLaunch: () => void
  onTranscript: (e: React.MouseEvent) => void
  onStartRename: (e: React.MouseEvent) => void
  onToggleTitlePin: (e: React.MouseEvent) => void
  onDelete: (e: React.MouseEvent) => void
  onSubmitRename: () => void
  onRenameChange: (v: string) => void
  onRenameKeyDown: (e: ReactKeyboardEvent<HTMLInputElement>) => void
}

export function SessionRow({
  session,
  currentModel,
  modelIsLive,
  lang,
  selected,
  busy,
  renaming,
  sessionOpen,
  sessionRunning,
  sessionThinking,
  deleting,
  actionsDisabled,
  renameValue,
  launchDisabled,
  depth,
  hasChildren,
  childrenExpanded,
  groupToggleDisabled = false,
  onSelect,
  onDoubleLaunch,
  onKeySelect,
  onToggleChildren,
  onCopyToWorkspace,
  onLaunch,
  onTranscript,
  onStartRename,
  onToggleTitlePin,
  onDelete,
  onSubmitRename,
  onRenameChange,
  onRenameKeyDown,
}: SessionRowProps) {
  const titleAnchorRef = useRef<HTMLDivElement>(null)
  const renameFinishedByKeyboardRef = useRef(false)
  const titleTooltipId = useId()
  const partial = currentModel === null || !!session.selectionTruncated
  const model = currentModel ?? (partial && sessionRunning ? null : session.model)
  const shortModel = model?.split("/").at(-1)
  const modelLabel =
    currentModel && !modelIsLive && shortModel
      ? t(lang, "savedSessionModelPreview").replace("{model}", () => shortModel)
      : (shortModel ?? t(lang, partial ? "awaitingSessionModel" : "noModel"))
  const modelDescription =
    session.source !== "omp"
      ? null
      : model
        ? `${t(lang, modelIsLive && currentModel ? "sessionModel" : "sessionDetailsModel")}: ${model}`
        : partial
          ? t(lang, "awaitingSessionModel")
          : null
  const descriptionId = modelDescription ? `${titleTooltipId}-model` : titleTooltipId
  const [titleTooltipOpen, setTitleTooltipOpen] = useState(false)
  const [titleTooltipPosition, setTitleTooltipPosition] = useState({
    left: 0,
    top: 0,
    width: 240,
    above: false,
  })

  const handleTitleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (
      titleTooltipOpen &&
      event.key === "Escape" &&
      !event.defaultPrevented &&
      !event.nativeEvent.isComposing &&
      event.keyCode !== 229
    ) {
      event.preventDefault()
      event.stopPropagation()
      setTitleTooltipOpen(false)
      return
    }
    onKeySelect(event)
  }

  useLayoutEffect(() => {
    renameFinishedByKeyboardRef.current = false
  }, [renaming])

  useLayoutEffect(() => {
    if (!titleTooltipOpen) return undefined
    const updatePosition = () => {
      const bounds = titleAnchorRef.current?.getBoundingClientRect()
      if (!bounds) return
      const width = Math.min(520, Math.max(240, bounds.width), window.innerWidth - 24)
      const left = Math.min(Math.max(12, bounds.left), window.innerWidth - width - 12)
      const above = bounds.bottom + 110 > window.innerHeight
      setTitleTooltipPosition({
        left,
        top: above ? bounds.top - 7 : bounds.bottom + 7,
        width,
        above,
      })
    }
    updatePosition()
    window.addEventListener("resize", updatePosition)
    window.addEventListener("scroll", updatePosition, true)
    return () => {
      window.removeEventListener("resize", updatePosition)
      window.removeEventListener("scroll", updatePosition, true)
    }
  }, [titleTooltipOpen])

  return (
    <>
      <article
        className={`session-item workspace-navigation-row${onCopyToWorkspace ? " has-copy-action" : ""}${selected ? " is-selected" : ""}${sessionOpen ? " is-open" : ""}${sessionThinking ? " is-thinking" : ""}${renaming ? " is-renaming" : ""}${depth > 0 ? " is-child" : ""}${hasChildren ? " has-children" : ""}`}
      >
        {!renaming && hasChildren && (
          <button
            aria-expanded={childrenExpanded}
            aria-label={`${t(lang, childrenExpanded ? "collapseSessionGroup" : "expandSessionGroup")}: ${session.title}`}
            className="session-group-toggle"
            disabled={groupToggleDisabled}
            onClick={(event) => {
              event.stopPropagation()
              onToggleChildren()
            }}
            title={t(
              lang,
              groupToggleDisabled
                ? "sessionGroupsSearchHint"
                : childrenExpanded
                  ? "collapseSessionGroup"
                  : "expandSessionGroup",
            )}
            type="button"
          >
            <Icon name="chevron" size={13} />
          </button>
        )}

        <div
          aria-pressed={renaming ? undefined : selected}
          aria-describedby={titleTooltipOpen && !renaming ? descriptionId : undefined}
          aria-label={renaming ? undefined : session.title}
          className="session-select"
          onBlur={() => setTitleTooltipOpen(false)}
          onClick={renaming ? undefined : onSelect}
          onDoubleClick={renaming ? undefined : onDoubleLaunch}
          onKeyDown={renaming ? undefined : handleTitleKeyDown}
          onFocus={() => {
            if (!renaming) setTitleTooltipOpen(true)
          }}
          onMouseEnter={() => {
            if (!renaming) setTitleTooltipOpen(true)
          }}
          onMouseLeave={() => setTitleTooltipOpen(false)}
          role={renaming ? undefined : "button"}
          tabIndex={renaming ? undefined : 0}
          ref={titleAnchorRef}
          style={{ paddingInlineStart: `calc(var(--session-indent) + min(${depth * 10}px, 15%))` }}
        >
          <span className="session-copy">
            {renaming ? (
              <input
                autoFocus
                aria-label={t(lang, "editFixedTitle")}
                className="session-rename"
                onBlur={() => {
                  if (!renameFinishedByKeyboardRef.current) onSubmitRename()
                }}
                onChange={(e) => {
                  renameFinishedByKeyboardRef.current = false
                  onRenameChange(e.target.value)
                }}
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                  e.stopPropagation()
                  // Enter/Escape can confirm or dismiss IME candidates, not the rename.
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return
                  if (e.key === "Enter" || e.key === "Escape") {
                    renameFinishedByKeyboardRef.current = true
                  }
                  onRenameKeyDown(e)
                }}
                value={renameValue}
              />
            ) : (
              <strong>{session.title}</strong>
            )}
            <small>
              {sessionOpen && (
                <>
                  <span
                    aria-label={
                      sessionThinking
                        ? t(lang, "sessionThinkingTitle")
                        : sessionRunning
                          ? t(lang, "sessionOpenTitle")
                          : t(lang, "sessionOpenShort")
                    }
                    className={`session-live-marker${sessionRunning ? " is-running" : ""}${sessionThinking ? " is-thinking" : ""}`}
                    title={
                      sessionThinking
                        ? t(lang, "sessionThinkingTitle")
                        : sessionRunning
                          ? t(lang, "sessionOpenTitle")
                          : t(lang, "sessionOpenShort")
                    }
                  >
                    <span className="session-live-dot" />
                    {sessionThinking && <b>{t(lang, "thinkingShort")}</b>}
                  </span>
                  <i>·</i>
                </>
              )}
              <span>{formatRelative(session.updatedAt, lang)}</span>
              <i>·</i>
              <span className="workspace-session-model">{modelLabel}</span>
              {session.source !== "omp" ? <i>· {session.source}</i> : null}
            </small>
          </span>
        </div>
        {!renaming && (
          <div className="workspace-session-actions">
            <button
              className="session-play"
              disabled={actionsDisabled}
              onClick={onStartRename}
              title={t(lang, "editFixedTitle")}
              type="button"
            >
              <Icon name="edit" size={14} />
            </button>
            {onCopyToWorkspace && (
              <button
                className="session-play"
                disabled={actionsDisabled || busy || sessionRunning}
                onClick={onCopyToWorkspace}
                title={t(lang, "sessionCopyTitle")}
                type="button"
              >
                <Icon name="folderOpen" size={14} />
              </button>
            )}
            <button
              className="session-play session-delete"
              disabled={actionsDisabled || sessionRunning}
              onClick={onDelete}
              title={
                sessionRunning ? t(lang, "closeSessionBeforeDelete") : t(lang, "deleteSession")
              }
              type="button"
            >
              {deleting ? <span className="mini-loader" /> : <Icon name="trash" size={14} />}
            </button>
            <button
              aria-pressed={session.pinnedTitle !== null}
              className={`session-play session-pin${session.pinnedTitle ? " is-pinned" : ""}`}
              disabled={actionsDisabled}
              onClick={onToggleTitlePin}
              title={t(lang, session.pinnedTitle ? "unpinSessionTitle" : "pinSessionTitle")}
              type="button"
            >
              <Icon name="pin" size={14} />
            </button>
            <button
              className="session-play session-transcript"
              disabled={actionsDisabled}
              onClick={onTranscript}
              title={t(lang, "openTranscript")}
              type="button"
            >
              <Icon name="history" size={14} />
            </button>
            <button
              className="session-play"
              disabled={launchDisabled}
              onClick={onLaunch}
              title={t(lang, "resumeSession")}
              type="button"
            >
              {busy ? <span className="mini-loader" /> : <Icon name="play" size={14} />}
            </button>
          </div>
        )}
      </article>
      {titleTooltipOpen &&
        !renaming &&
        createPortal(
          <div
            className="session-title-tooltip"
            id={titleTooltipId}
            role="tooltip"
            style={{
              left: titleTooltipPosition.left,
              top: titleTooltipPosition.top,
              width: titleTooltipPosition.width,
              transform: titleTooltipPosition.above ? "translateY(-100%)" : undefined,
            }}
          >
            {modelDescription && <div id={descriptionId}>{modelDescription}</div>}
            {session.title}
          </div>,
          document.body,
        )}
    </>
  )
}
