import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react"
import { Icon, type IconName } from "./Icon"
import { t } from "./i18n"
import { visibleProjectGroups, workspaceGroupFor, workspaceMatchesGroup } from "./projectGroups"
import { ProjectRailResize, readProjectRailSize } from "./ProjectRailResize"
import { SessionList, type SessionListProps } from "./SessionList"
import type { RailMode, WorkspaceSummary } from "./types"
import { formatShortcut, localeTag } from "./uiUtils"
import "./WorkspaceNavigation.css"

interface ProjectRailProps {
  autoHidePaused: boolean
  autoOpen: boolean
  dropActive?: boolean
  mode: RailMode
  modeSaving: boolean
  workspaces: WorkspaceSummary[]
  selectedWorkspace: WorkspaceSummary | null
  sessionList: SessionListProps
  renamingWorkspaceKey: string | null
  workspaceNameValue: string
  workspaceBusyKey: string | null
  workspaceGroups?: Readonly<Record<string, string>>
  onSetWorkspaceGroup?: (workspace: WorkspaceSummary, group: string | null) => Promise<void>
  favoriteBusyKey?: string | null
  onToggleWorkspaceFavorite?: (workspace: WorkspaceSummary) => void
  onAutoOpenChange: (open: boolean) => void
  onModeChange: (mode: RailMode) => void
  onOpenFolder: () => void
  onSelectWorkspace: (key: string) => void
  onStartWorkspaceRename: (workspace: WorkspaceSummary) => void
  onSubmitWorkspaceRename: (workspace: WorkspaceSummary) => void
  onWorkspaceNameChange: (value: string) => void
  onWorkspaceRenameKeyDown: (
    event: ReactKeyboardEvent<HTMLInputElement>,
    workspace: WorkspaceSummary,
  ) => void
  onRemoveWorkspace: (workspace: WorkspaceSummary) => void
}

const NO_GROUPS: Readonly<Record<string, string>> = {}

const MODE_OPTIONS: Array<{
  mode: RailMode
  icon: IconName
  label: "railModeExpanded" | "railModeCollapsed" | "railModeAutoHide"
}> = [
  { mode: "expanded", icon: "panel", label: "railModeExpanded" },
  { mode: "collapsed", icon: "chevron", label: "railModeCollapsed" },
  { mode: "autoHide", icon: "pin", label: "railModeAutoHide" },
]

function commonProjectDirectoryLength(
  left: string,
  right: string,
  limit: number,
  windows: boolean,
): number {
  const separator = (char: string) => char === "/" || (windows && char === "\\")
  const lastComponentEnd = (path: string) => {
    let end = path.length
    while (end > 0 && separator(path[end - 1])) end -= 1
    return end
  }
  if (windows && /^[\\/]{2}[.?][\\/]/.test(left)) return 0
  const root = windows
    ? (left.match(/^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/]+[^\\/]+[\\/]*)/i)?.[0].length ?? 0)
    : left.startsWith("/")
      ? 1
      : 0
  const end = Math.min(lastComponentEnd(left), lastComponentEnd(right), limit)
  let boundary = 0
  for (let i = 0; i < end && left[i] === right[i]; i++) {
    if (separator(left[i])) boundary = i + 1
  }
  return boundary > root ? boundary : 0
}

export function ProjectRail({
  autoHidePaused,
  autoOpen,
  dropActive = false,
  mode,
  modeSaving,
  workspaces,
  selectedWorkspace,
  sessionList,
  renamingWorkspaceKey,
  workspaceNameValue,
  workspaceBusyKey,
  workspaceGroups = NO_GROUPS,
  onSetWorkspaceGroup,
  favoriteBusyKey,
  onToggleWorkspaceFavorite,
  onAutoOpenChange,
  onModeChange,
  onOpenFolder,
  onSelectWorkspace,
  onStartWorkspaceRename,
  onSubmitWorkspaceRename,
  onWorkspaceNameChange,
  onWorkspaceRenameKeyDown,
  onRemoveWorkspace,
}: ProjectRailProps) {
  const { lang, platform } = sessionList
  const [projectSearch, setProjectSearch] = useState("")
  const [projectOrder, setProjectOrder] = useState("default")
  const [groupFilter, setGroupFilter] = useState("")
  const [groupEditor, setGroupEditor] = useState<{
    key: string
    path: string
    draft: string
    failed: boolean
  } | null>(null)
  const [groupSaving, setGroupSaving] = useState(false)
  const groupRequest = useRef(false)
  const groupOrigin = useRef<HTMLButtonElement | null>(null)
  const groupInputRef = useRef<HTMLInputElement>(null)
  const groupEditorRef = useRef<HTMLElement>(null)
  const groupFilterRef = useRef<HTMLSelectElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const groupRestoreFocus = useRef(false)
  const groupOptions = useMemo(
    () => visibleProjectGroups(workspaces, workspaceGroups, localeTag(lang)),
    [lang, workspaceGroups, workspaces],
  )
  const editingWorkspace = groupEditor
    ? workspaces.find(
        (workspace) =>
          workspace.key === groupEditor.key &&
          workspace.path === groupEditor.path &&
          workspace.pinned,
      )
    : undefined
  const draftGroup = groupEditor?.draft.trim() ?? ""
  const invalidGroup =
    Array.from(draftGroup).length > 40 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(draftGroup)
  const orderedWorkspaces = useMemo(() => {
    const collator =
      projectOrder === "name"
        ? new Intl.Collator(localeTag(lang), { numeric: true, sensitivity: "base" })
        : null
    return [...workspaces].sort((a, b) => {
      const favoriteOrder = Number(Boolean(b.favorite)) - Number(Boolean(a.favorite))
      if (favoriteOrder || !collator) return favoriteOrder
      return (
        collator.compare(a.name, b.name) ||
        collator.compare(a.path, b.path) ||
        (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
      )
    })
  }, [lang, projectOrder, workspaces])
  const repeatedNames = useMemo(() => {
    const firstPaths = new Map<string, string>()
    const prefixLengths = new Map<string, number>()
    for (const { name, path } of workspaces) {
      const key = name.normalize("NFC").toLowerCase()
      const firstPath = firstPaths.get(key)
      if (firstPath === undefined) {
        firstPaths.set(key, path)
      } else {
        prefixLengths.set(
          key,
          commonProjectDirectoryLength(
            firstPath,
            path,
            prefixLengths.get(key) ?? Infinity,
            platform === "windows",
          ),
        )
      }
    }
    return prefixLengths
  }, [platform, workspaces])
  const shortcutHint = formatShortcut(t(lang, "railModeShortcut"), sessionList.platform)
  const [projectListHeight, setProjectListHeight] = useState(() => readProjectRailSize("height"))
  const railRef = useRef<HTMLElement>(null)
  const openFolderRef = useRef<HTMLButtonElement>(null)
  const removalFocusRef = useRef<{ key: string; button: HTMLButtonElement } | null>(null)
  const favoriteFocusRef = useRef<{ key: string; button: HTMLButtonElement } | null>(null)
  const renameFocusRef = useRef<{
    key: string
    input: HTMLInputElement
    row: HTMLElement | null
  } | null>(null)
  const openTimerRef = useRef<number | null>(null)
  const closeTimerRef = useRef<number | null>(null)
  const revealed = mode === "expanded" || (mode === "autoHide" && autoOpen)
  const compact = mode === "collapsed" || !revealed
  const query = revealed ? projectSearch.trim().normalize("NFC").toLowerCase() : ""
  const effectiveGroupFilter =
    revealed &&
    groupOptions.length > 0 &&
    (groupFilter === "ungrouped" || groupOptions.some((group) => `group:${group}` === groupFilter))
      ? groupFilter
      : ""
  const visibleWorkspaces = orderedWorkspaces.filter(
    (workspace) =>
      workspace.key === renamingWorkspaceKey ||
      (workspaceMatchesGroup(
        effectiveGroupFilter,
        workspace.pinned ? workspaceGroupFor(workspaceGroups, workspace.path) : "",
      ) &&
        [workspace.name, workspace.path].some((value) =>
          value.normalize("NFC").toLowerCase().includes(query),
        )),
  )

  const closeGroupEditor = () => {
    groupRestoreFocus.current =
      document.activeElement === document.body ||
      Boolean(groupEditorRef.current?.contains(document.activeElement))
    setGroupEditor(null)
  }
  const saveGroup = async () => {
    if (
      !editingWorkspace ||
      !groupEditor ||
      !onSetWorkspaceGroup ||
      invalidGroup ||
      groupRequest.current
    )
      return
    if (draftGroup === workspaceGroupFor(workspaceGroups, editingWorkspace.path)) {
      closeGroupEditor()
      return
    }
    groupRequest.current = true
    setGroupSaving(true)
    try {
      await onSetWorkspaceGroup(editingWorkspace, draftGroup || null)
      closeGroupEditor()
    } catch {
      setGroupEditor((current) => current && { ...current, failed: true })
      if (groupEditorRef.current?.contains(document.activeElement)) groupInputRef.current?.focus()
    } finally {
      groupRequest.current = false
      setGroupSaving(false)
    }
  }

  useLayoutEffect(() => {
    if (groupEditor || !groupRestoreFocus.current) return
    groupRestoreFocus.current = false
    const origin = groupOrigin.current
    groupOrigin.current = null
    if (origin?.isConnected && !origin.disabled && !compact) origin.focus({ preventScroll: true })
    else
      (groupFilterRef.current ?? searchRef.current ?? openFolderRef.current)?.focus({
        preventScroll: true,
      })
  }, [compact, groupEditor])

  useLayoutEffect(() => {
    if (revealed && groupFilter !== effectiveGroupFilter) setGroupFilter(effectiveGroupFilter)
  }, [effectiveGroupFilter, groupFilter, revealed])

  useLayoutEffect(() => {
    if (groupEditor && (!editingWorkspace || compact) && !groupSaving) {
      // The DOM row may be reused for a different path with the same normalized key.
      groupOrigin.current = null
      groupRestoreFocus.current = document.activeElement === document.body
      setGroupEditor(null)
    }
  }, [compact, editingWorkspace, groupEditor, groupSaving])

  useEffect(() => {
    if (autoHidePaused && closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }, [autoHidePaused])

  // A newer explicit reveal/collapse or mode change supersedes pending hover intent.
  useLayoutEffect(
    () => () => {
      if (openTimerRef.current !== null) window.clearTimeout(openTimerRef.current)
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current)
      openTimerRef.current = null
      closeTimerRef.current = null
    },
    [autoOpen, mode],
  )

  useEffect(() => {
    const cancelFavoriteFocus = (event: Event) => {
      const pending = favoriteFocusRef.current
      if (
        !pending ||
        event.target === pending.button ||
        pending.button.contains(event.target as Node)
      )
        return
      // Reordering the focused node can briefly send focus to the body.
      if (event.type === "focusin" && event.target === document.body) return
      favoriteFocusRef.current = null
    }
    document.addEventListener("focusin", cancelFavoriteFocus)
    document.addEventListener("pointerdown", cancelFavoriteFocus)
    return () => {
      document.removeEventListener("focusin", cancelFavoriteFocus)
      document.removeEventListener("pointerdown", cancelFavoriteFocus)
    }
  }, [])

  useLayoutEffect(() => {
    const pending = favoriteFocusRef.current
    if (!pending || favoriteBusyKey === pending.key) return
    favoriteFocusRef.current = null
    if (document.activeElement !== document.body) return
    const target = pending.button.isConnected && revealed ? pending.button : openFolderRef.current
    target?.focus({ preventScroll: true })
  }, [favoriteBusyKey, revealed, workspaces])

  useEffect(() => {
    const cancelRemovalFocus = (event: Event) => {
      const pending = removalFocusRef.current
      if (
        !pending ||
        event.target === pending.button ||
        pending.button.contains(event.target as Node)
      )
        return
      // Disabling/removing the initiating button may itself move focus to the body.
      if (
        event.type === "focusin" &&
        event.target === document.body &&
        (pending.button.disabled || !pending.button.isConnected)
      )
        return
      removalFocusRef.current = null
    }
    document.addEventListener("focusin", cancelRemovalFocus)
    document.addEventListener("pointerdown", cancelRemovalFocus)
    return () => {
      document.removeEventListener("focusin", cancelRemovalFocus)
      document.removeEventListener("pointerdown", cancelRemovalFocus)
    }
  }, [])

  useEffect(() => {
    const cancelRenameFocus = (event: Event) => {
      const pending = renameFocusRef.current
      if (!pending || event.target === pending.input) return
      // Input removal can itself leave focus on body; explicit navigation cannot.
      if (event.type === "focusin" && event.target === document.body && !pending.input.isConnected)
        return
      renameFocusRef.current = null
    }
    document.addEventListener("focusin", cancelRenameFocus)
    document.addEventListener("pointerdown", cancelRenameFocus)
    return () => {
      document.removeEventListener("focusin", cancelRenameFocus)
      document.removeEventListener("pointerdown", cancelRenameFocus)
    }
  }, [])

  useLayoutEffect(() => {
    const pending = removalFocusRef.current
    if (!pending || workspaces.some((workspace) => workspace.key === pending.key)) return
    removalFocusRef.current = null
    if (document.activeElement === document.body || document.activeElement === pending.button) {
      openFolderRef.current?.focus()
    }
  }, [workspaces])

  useLayoutEffect(() => {
    const pending = renameFocusRef.current
    if (!pending) return
    if (renamingWorkspaceKey === pending.key && pending.input.isConnected) {
      // A failed save leaves the editor open; do not retain a future focus claim.
      if (workspaceBusyKey !== pending.key) renameFocusRef.current = null
      return
    }
    renameFocusRef.current = null
    if (document.activeElement !== document.body && document.activeElement !== pending.input) return
    const target = pending.row?.isConnected
      ? pending.row.querySelector<HTMLButtonElement>(
          compact ? "button.project-item:not(:disabled)" : ".project-actions button:not(:disabled)",
        )
      : null
    ;(target ?? openFolderRef.current)?.focus({ preventScroll: true })
  })

  const cancelAutoOpen = () => {
    if (openTimerRef.current === null) return
    window.clearTimeout(openTimerRef.current)
    openTimerRef.current = null
  }
  const cancelAutoClose = () => {
    if (closeTimerRef.current === null) return
    window.clearTimeout(closeTimerRef.current)
    closeTimerRef.current = null
  }
  const scheduleAutoOpen = () => {
    cancelAutoClose()
    if (mode !== "autoHide" || autoOpen) return
    cancelAutoOpen()
    const timer = window.setTimeout(() => {
      if (openTimerRef.current !== timer) return
      openTimerRef.current = null
      // Revealing must not remove a compact project row that just received focus.
      setProjectSearch("")
      setGroupFilter("")
      onAutoOpenChange(true)
    }, 220)
    openTimerRef.current = timer
  }
  const scheduleAutoClose = () => {
    cancelAutoOpen()
    if (mode !== "autoHide" || !autoOpen || autoHidePaused) return
    cancelAutoClose()
    const timer = window.setTimeout(() => {
      if (closeTimerRef.current !== timer) return
      closeTimerRef.current = null
      if (!railRef.current?.contains(document.activeElement)) onAutoOpenChange(false)
    }, 320)
    closeTimerRef.current = timer
  }
  const handleBlur = (event: FocusEvent<HTMLElement>) => {
    if (!railRef.current?.contains(event.relatedTarget as Node | null)) scheduleAutoClose()
  }

  return (
    <aside
      className={`project-rail workspace-navigation is-${mode === "autoHide" ? "auto-hide" : mode}${revealed ? " is-revealed" : ""}${compact ? " is-compact" : ""}${dropActive ? " is-drop-target" : ""}`}
      data-project-drop-target=""
      id="project-rail"
      onBlur={handleBlur}
      onFocusCapture={() => {
        cancelAutoClose()
        cancelAutoOpen()
        if (mode === "autoHide") {
          if (!autoOpen) {
            setProjectSearch("")
            setGroupFilter("")
          }
          onAutoOpenChange(true)
        }
      }}
      onMouseEnter={scheduleAutoOpen}
      onMouseLeave={scheduleAutoClose}
      ref={railRef}
      style={
        projectListHeight === null
          ? undefined
          : ({ "--rail-preferred-height": `${projectListHeight}px` } as CSSProperties)
      }
    >
      {dropActive && !compact && (
        <div className="project-drop-hint" role="status">
          {t(lang, "dropProjectHint")}
        </div>
      )}
      <div className="rail-toolbar">
        <h2 className="rail-heading">{t(lang, "projects")}</h2>
        <div
          className="rail-mode-controls"
          role="group"
          aria-label={shortcutHint}
          title={shortcutHint}
        >
          {MODE_OPTIONS.map((option) => (
            <button
              aria-label={t(lang, option.label)}
              aria-pressed={mode === option.mode}
              className="rail-mode-button"
              disabled={modeSaving}
              key={option.mode}
              onClick={() => onModeChange(option.mode)}
              title={t(lang, option.label)}
              type="button"
            >
              <Icon name={option.icon} size={14} />
            </button>
          ))}
        </div>
        <button
          aria-label={t(lang, "btnOpenFolder")}
          className="rail-open-folder"
          onClick={onOpenFolder}
          ref={openFolderRef}
          title={t(lang, "btnOpenFolder")}
          type="button"
        >
          <Icon name="folderOpen" size={16} />
        </button>
        {revealed && (
          <div className="project-search">
            <input
              aria-label={t(lang, "searchProjects")}
              disabled={renamingWorkspaceKey !== null || groupEditor !== null}
              ref={searchRef}
              onChange={(event) => setProjectSearch(event.target.value)}
              onKeyDown={(event) => {
                if (
                  event.key === "Escape" &&
                  !event.nativeEvent.isComposing &&
                  event.keyCode !== 229
                ) {
                  event.preventDefault()
                  event.stopPropagation()
                  setProjectSearch("")
                }
              }}
              placeholder={t(lang, "projectSearchPlaceholder")}
              type="search"
              value={projectSearch}
            />
            <span aria-atomic="true" aria-live="polite" className="project-search-count">
              {query || effectiveGroupFilter
                ? t(lang, "projectsShown").replace("{count}", String(visibleWorkspaces.length))
                : ""}
            </span>
          </div>
        )}
        {revealed && (
          <label className="project-order">
            <span>{t(lang, "projectOrder")}</span>
            <select
              disabled={
                workspaces.length < 2 || renamingWorkspaceKey !== null || groupEditor !== null
              }
              onChange={(event) => setProjectOrder(event.target.value)}
              value={projectOrder}
            >
              <option value="default">{t(lang, "projectOrderDefault")}</option>
              <option value="name">{t(lang, "projectOrderName")}</option>
            </select>
          </label>
        )}
        {revealed && groupOptions.length > 0 && (
          <label className="project-order project-group-filter">
            <span>{t(lang, "projectGroup")}</span>
            <select
              ref={groupFilterRef}
              disabled={groupEditor !== null || renamingWorkspaceKey !== null}
              value={effectiveGroupFilter}
              onChange={(event) => setGroupFilter(event.target.value)}
            >
              <option value="">{t(lang, "projectGroupsAll")}</option>
              <option value="ungrouped">{t(lang, "projectGroupsNone")}</option>
              {groupOptions.map((group) => (
                <option key={group} value={`group:${group}`}>
                  {group}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      {revealed && groupEditor && editingWorkspace && (
        <section
          className="project-group-editor"
          aria-label={t(lang, "projectGroupEdit")}
          ref={groupEditorRef}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return
            if (event.key === "Escape") {
              event.preventDefault()
              event.stopPropagation()
              if (!groupRequest.current) closeGroupEditor()
            }
          }}
        >
          <strong title={editingWorkspace.path}>{editingWorkspace.name}</strong>
          <small title={editingWorkspace.path}>{editingWorkspace.path}</small>
          <label>
            {t(lang, "projectGroupName")}
            <input
              autoFocus
              ref={groupInputRef}
              readOnly={groupSaving}
              value={groupEditor.draft}
              aria-invalid={invalidGroup || undefined}
              onChange={(event) => {
                const draft = event.currentTarget.value
                setGroupEditor((current) => current && { ...current, draft, failed: false })
              }}
              onKeyDown={(event) => {
                if (
                  event.key === "Enter" &&
                  !event.nativeEvent.isComposing &&
                  event.keyCode !== 229
                ) {
                  event.preventDefault()
                  event.stopPropagation()
                }
              }}
            />
          </label>
          <small>{t(lang, "projectGroupHelp")}</small>
          {(invalidGroup || groupEditor.failed) && (
            <small role="alert">
              {t(lang, invalidGroup ? "projectGroupInvalid" : "projectGroupSaveFailed")}
            </small>
          )}
          <div className="project-group-actions">
            <button
              type="button"
              className="button secondary"
              onClick={closeGroupEditor}
              disabled={groupSaving}
            >
              {t(lang, "cancel")}
            </button>
            <button
              type="button"
              className="button"
              aria-disabled={groupSaving || invalidGroup}
              onClick={() => void saveGroup()}
            >
              {t(lang, "save")}
            </button>
          </div>
        </section>
      )}
      <nav className="project-list" id="project-rail-list" aria-label={t(lang, "projects")}>
        {effectiveGroupFilter && visibleWorkspaces.length === 0 && (
          <small className="project-search-count">{t(lang, "projectGroupEmpty")}</small>
        )}
        {visibleWorkspaces.map((workspace) => {
          const active = selectedWorkspace?.key === workspace.key
          const renaming = renamingWorkspaceKey === workspace.key
          const busy = workspaceBusyKey === workspace.key
          const group = workspace.pinned ? workspaceGroupFor(workspaceGroups, workspace.path) : ""
          const recentStatus = workspace.pinned ? t(lang, "projectInRecentList") : null
          const favoriteStatus = workspace.favorite ? t(lang, "favoriteProject") : null
          const offlineStatus = workspace.favoriteUnavailable
            ? t(lang, "favoriteProjectOffline")
            : null
          const detail =
            offlineStatus ??
            (query
              ? workspace.path
              : workspace.directoryMissing
                ? t(lang, "workspaceFolderMissing")
                : `${group && revealed ? `${group} · ` : ""}${workspace.sessionCount} ${t(lang, "sessShort")}`)
          const prefixLength = repeatedNames.get(workspace.name.normalize("NFC").toLowerCase())
          const showPath = !query && prefixLength !== undefined
          const visiblePath = prefixLength
            ? `…${workspace.path.slice(prefixLength - 1)}`
            : workspace.path
          const accessibleName = `${workspace.name}, ${detail}${showPath ? `, ${workspace.path}` : ""}${revealed && group ? `, ${t(lang, "projectGroup")}: ${group}` : ""}`
          return (
            <div className={`project-item-row${active ? " is-active" : ""}`} key={workspace.key}>
              {renaming ? (
                <div className="project-item is-active is-renaming">
                  <span className="project-glyph">
                    <Icon name="folder" size={17} />
                  </span>
                  <span className="project-copy">
                    <input
                      aria-label={t(lang, "projectName")}
                      autoFocus
                      className="project-rename"
                      onBlur={() => onSubmitWorkspaceRename(workspace)}
                      onChange={(event) => {
                        renameFocusRef.current = null
                        onWorkspaceNameChange(event.target.value)
                      }}
                      onKeyDown={(event) => {
                        // IME candidate keys do not finish the project rename.
                        if (event.nativeEvent.isComposing || event.keyCode === 229) return
                        if (
                          (event.key === "Escape" || event.key === "Enter") &&
                          document.activeElement === event.currentTarget
                        ) {
                          renameFocusRef.current = {
                            key: workspace.key,
                            input: event.currentTarget,
                            row: event.currentTarget.closest<HTMLElement>(".project-item-row"),
                          }
                        }
                        onWorkspaceRenameKeyDown(event, workspace)
                      }}
                      value={workspaceNameValue}
                    />
                    <small>{workspace.path}</small>
                  </span>
                </div>
              ) : (
                <button
                  aria-expanded={active && revealed}
                  aria-label={[accessibleName, favoriteStatus].filter(Boolean).join(", ")}
                  className={`project-item${active ? " is-active" : ""}`}
                  disabled={busy || Boolean(offlineStatus)}
                  onClick={() => {
                    setProjectSearch("")
                    onSelectWorkspace(workspace.key)
                  }}
                  title={[
                    workspace.name,
                    workspace.path,
                    favoriteStatus,
                    offlineStatus,
                    recentStatus,
                    group ? t(lang, "projectGroup") + ": " + group : null,
                  ]
                    .filter(Boolean)
                    .join("\n")}
                  type="button"
                >
                  <span className="project-glyph">
                    <Icon name="folder" size={17} />
                  </span>
                  <span className="project-copy">
                    {showPath ? (
                      <>
                        <span className="project-disambiguation-title">
                          <strong>{workspace.name}</strong>
                          <small>{detail}</small>
                        </span>
                        <small className="project-disambiguation-path">{visiblePath}</small>
                      </>
                    ) : (
                      <>
                        <strong>{workspace.name}</strong>
                        <small
                          className={
                            query && prefixLength !== undefined
                              ? "project-disambiguation-path"
                              : undefined
                          }
                        >
                          {detail}
                        </small>
                      </>
                    )}
                  </span>
                  {favoriteStatus ? (
                    <span
                      aria-hidden="true"
                      className="project-favorite-marker"
                      title={favoriteStatus}
                    >
                      <Icon name="star" size={11} />
                    </span>
                  ) : recentStatus ? (
                    <span aria-hidden="true" className="pin-dot" title={recentStatus} />
                  ) : null}
                </button>
              )}
              {!renaming && (
                <div className="project-actions">
                  {revealed && workspace.pinned && !offlineStatus && onSetWorkspaceGroup && (
                    <button
                      aria-label={t(lang, "projectGroupEdit")}
                      disabled={busy || groupEditor !== null || renamingWorkspaceKey !== null}
                      onClick={(event) => {
                        groupOrigin.current = event.currentTarget
                        setGroupEditor({
                          key: workspace.key,
                          path: workspace.path,
                          draft: group,
                          failed: false,
                        })
                      }}
                      title={t(lang, "projectGroupEdit")}
                      type="button"
                    >
                      <Icon name="tag" size={12} />
                    </button>
                  )}
                  <button
                    aria-label={t(lang, "renameProject")}
                    disabled={busy || groupEditor !== null || Boolean(offlineStatus)}
                    onClick={() => onStartWorkspaceRename(workspace)}
                    title={t(lang, "renameProject")}
                    type="button"
                  >
                    <Icon name="edit" size={12} />
                  </button>
                  {onToggleWorkspaceFavorite && (
                    <button
                      aria-disabled={busy || favoriteBusyKey != null}
                      aria-label={`${t(lang, "favoriteProject")}: ${workspace.name}`}
                      aria-pressed={Boolean(workspace.favorite)}
                      className="project-favorite"
                      onClick={(event) => {
                        if (busy || favoriteBusyKey != null) return
                        favoriteFocusRef.current =
                          document.activeElement === event.currentTarget
                            ? { key: workspace.key, button: event.currentTarget }
                            : null
                        onToggleWorkspaceFavorite(workspace)
                      }}
                      title={t(
                        lang,
                        workspace.favorite ? "removeProjectFavorite" : "addProjectFavorite",
                      )}
                      type="button"
                    >
                      <Icon name="star" size={12} />
                    </button>
                  )}
                  <button
                    aria-label={t(lang, "removeProject")}
                    className="project-remove"
                    disabled={busy || groupEditor !== null}
                    onClick={(event) => {
                      removalFocusRef.current =
                        document.activeElement === event.currentTarget
                          ? { key: workspace.key, button: event.currentTarget }
                          : null
                      onRemoveWorkspace(workspace)
                    }}
                    title={t(lang, "removeProject")}
                    type="button"
                  >
                    {busy ? <span className="mini-loader" /> : <Icon name="trash" size={12} />}
                  </button>
                </div>
              )}
            </div>
          )
        })}
      </nav>
      {revealed && (
        <ProjectRailResize dimension="height" lang={lang} onChange={setProjectListHeight} />
      )}

      <SessionList {...sessionList} revealed={revealed} />
    </aside>
  )
}
