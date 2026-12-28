import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react"
import { captureSavedWorkTabStamps } from "./api"
import { Icon } from "./Icon"
import { SavedWorkTabsChooser, type NamedWorkSetCapture } from "./SavedWorkTabsChooser"
import { NamedWorkSetEditDialog } from "./NamedWorkSetEditDialog"
import { resolveClosedSavedTabs } from "./closedSavedTab"
import { t, type Lang } from "./i18n"
import {
  mutateNamedWorkSets,
  readNamedWorkSets,
  NAMED_WORK_SETS_KEY,
  NAMED_WORK_SETS_LIMIT,
  type NamedWorkSet,
  type NamedWorkSetsState,
  type WorkSetMutation,
  type WorkSetWriteStatus,
} from "./namedWorkSets"
import {
  bindWorkTabStamps,
  clearSavedWorkTabs,
  collectSavedWorkTabs,
  readSavedWorkTabs,
  readSavedWorkTabsRevision,
  removeSavedWorkTab,
  savedWorkTabAction,
  saveWorkTabs,
  SAVED_WORK_TABS_LIMIT,
} from "./savedWorkTabs"
import type { SavedWorkTab, SessionSummary, TerminalTab } from "./types"

// Compare labels as read, not as filesystem identities. HTML and accessible
// names collapse runs of whitespace; canonically equivalent text can look alike.
function displayKey(text: string): string {
  return text.normalize("NFC").trim().replace(/\s+/gu, " ")
}

type NamedDialog = {
  kind: "create" | "replace" | "rename" | "delete"
  revision: string | null
  epoch: number
  target: NamedWorkSet | null
  existingNames: string[]
}
type WorkDialog = ({ kind: "legacy"; revision: string | null } | NamedDialog) & { serial: number }
type NewWorkDialog = Omit<Extract<WorkDialog, { kind: "legacy" }>, "serial"> | NamedDialog

function ignoreRepeat(event: KeyboardEvent<HTMLButtonElement>) {
  if (event.key === "Enter" && event.repeat) event.preventDefault()
}

interface SavedWorkTabsPanelProps {
  lang: Lang
  tabs: readonly TerminalTab[]
  sessions: readonly SessionSummary[]
  launchDisabled: boolean
  onResume: (target: SavedWorkTab) => void
}

export function SavedWorkTabsPanel({
  lang,
  tabs,
  sessions,
  launchDisabled,
  onResume,
}: SavedWorkTabsPanelProps) {
  const [saved, setSaved] = useState(readSavedWorkTabs)
  const [named, setNamed] = useState(readNamedWorkSets)
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const selectionRef = useRef<number | null>(null)
  const [epoch, setEpoch] = useState(0)
  const epochRef = useRef(0)
  const [announcement, setAnnouncement] = useState<{ error: boolean; text: string } | null>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const [dialog, setDialog] = useState<WorkDialog | null>(null)
  const dialogRef = useRef<WorkDialog | null>(null)
  const dialogSerial = useRef(0)
  const chooseRef = useRef<HTMLButtonElement>(null)
  const openerRef = useRef<HTMLButtonElement | null>(null)
  const namedActionRefs = useRef<Partial<Record<NamedDialog["kind"], HTMLButtonElement | null>>>({})
  const restoreFocus = useRef<{
    kind: WorkDialog["kind"]
    opener: HTMLButtonElement | null
    targetId: number | null
  } | null>(null)
  const restoreNamedRowFocus = useRef(false)
  const selectedSet = named.sets.find((set) => set.id === selectedId)
  const legacy = selectedId === null
  const visibleTabs = legacy ? saved.tabs : (selectedSet?.tabs ?? [])
  const namedDialog = dialog && dialog.kind !== "legacy" ? dialog : null
  const namedStale =
    !!namedDialog &&
    (named.status !== "ready" ||
      named.revision !== namedDialog.revision ||
      epoch !== namedDialog.epoch)
  const chooser =
    dialog && (dialog.kind === "legacy" || dialog.kind === "create" || dialog.kind === "replace")
      ? dialog
      : null

  const selectSet = useCallback((id: number | null) => {
    selectionRef.current = id
    setSelectedId(id)
  }, [])
  const updateNamed = useCallback(
    (next: NamedWorkSetsState) => {
      const active = document.activeElement
      if (
        selectionRef.current !== null &&
        active?.closest(".named-work-set-actions, .saved-work-tabs-list, .named-work-sets-bar") &&
        headingRef.current?.closest(".saved-work-tabs")?.contains(active)
      )
        restoreNamedRowFocus.current = true
      setNamed(next)
      if (
        selectionRef.current !== null &&
        !next.sets.some((set) => set.id === selectionRef.current)
      )
        selectSet(null)
    },
    [selectSet],
  )
  useLayoutEffect(() => {
    // The application has one main WebView. A foreign storage change, including
    // an observed ABA, retires every outstanding named-set transaction.
    const changed = (event: StorageEvent) => {
      if (event.key !== NAMED_WORK_SETS_KEY && event.key !== null) return
      epochRef.current += 1
      setEpoch(epochRef.current)
      if (
        selectionRef.current !== null ||
        (dialogRef.current && dialogRef.current.kind !== "legacy")
      )
        setAnnouncement({ error: true, text: t(lang, "namedWorkSetsChanged") })
      updateNamed(readNamedWorkSets())
    }
    window.addEventListener("storage", changed)
    return () => window.removeEventListener("storage", changed)
  }, [lang, updateNamed])
  useLayoutEffect(() => {
    if (!dialog && restoreFocus.current) {
      const target = restoreFocus.current
      restoreFocus.current = null
      if (document.activeElement === document.body || !document.activeElement?.isConnected) {
        const sameSet = target.targetId === selectedId
        const button =
          target.kind === "legacy"
            ? chooseRef.current
            : target.kind === "create" || sameSet
              ? (namedActionRefs.current[target.kind] ?? target.opener)
              : null
        if (button?.isConnected && !button.disabled) button.focus({ preventScroll: true })
        else headingRef.current?.focus({ preventScroll: true })
      }
    }
    if (!dialog && restoreNamedRowFocus.current) {
      restoreNamedRowFocus.current = false
      if (document.activeElement === document.body || !document.activeElement?.isConnected)
        headingRef.current?.focus({ preventScroll: true })
    }
  }, [dialog, named, selectedId])
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const mounted = useRef(false)
  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const requestedTabs = collectSavedWorkTabs(tabs)
  // Share this render's exact targets with the chooser; do not retain a catalogue index.
  const resolvedSessions = resolveClosedSavedTabs([...requestedTabs, ...visibleTabs], sessions)
  const candidates = requestedTabs.filter((target) => resolvedSessions.has(target))
  if (
    !dialog &&
    !announcement &&
    candidates.length === 0 &&
    saved.status !== "invalid" &&
    !saved.tabs.length &&
    !named.sets.length &&
    named.status !== "invalid"
  )
    return null

  function openDialog(next: NewWorkDialog, opener: HTMLButtonElement | null) {
    if (dialogRef.current) return
    const opened: WorkDialog = { ...next, serial: ++dialogSerial.current }
    dialogRef.current = opened
    openerRef.current = opener
    setDialog(opened)
  }

  function openChooser() {
    if (
      !legacy ||
      dialogRef.current ||
      launchDisabled ||
      savingRef.current ||
      candidates.length < 2
    )
      return
    const revision = readSavedWorkTabsRevision()
    if (revision === undefined) {
      setAnnouncement({ error: true, text: t(lang, "savedWorkTabsSaveFailed") })
      return
    }
    openDialog({ kind: "legacy", revision }, chooseRef.current)
  }

  function closeDialog() {
    if (!dialogRef.current) return
    if (
      document.activeElement === document.body ||
      document.activeElement?.closest(".saved-work-chooser, .named-work-set-edit")
    ) {
      restoreFocus.current = {
        kind: dialogRef.current.kind,
        opener: openerRef.current,
        targetId:
          dialogRef.current.kind === "legacy" ? null : (dialogRef.current.target?.id ?? null),
      }
    }
    dialogRef.current = null
    openerRef.current = null
    setDialog(null)
  }

  function verifyNamedView() {
    const current = readNamedWorkSets()
    if (
      named.status === "ready" &&
      current.status === "ready" &&
      named.revision === current.revision &&
      epochRef.current === epoch
    )
      return current
    updateNamed(current)
    setAnnouncement({ error: true, text: t(lang, "namedWorkSetsChanged") })
    return null
  }

  function openNamedDialog(kind: NamedDialog["kind"], opener: HTMLButtonElement) {
    if (
      dialogRef.current ||
      savingRef.current ||
      ((kind === "create" || kind === "replace") && (launchDisabled || candidates.length === 0))
    )
      return
    const current = verifyNamedView()
    if (!current) return
    const target =
      kind === "create" ? null : current.sets.find((set) => set.id === selectionRef.current)
    if (
      kind === "create"
        ? current.sets.length >= NAMED_WORK_SETS_LIMIT
        : !target || target.id !== selectedId
    )
      return
    openDialog(
      {
        kind,
        revision: current.revision,
        epoch,
        target: target ?? null,
        existingNames: current.sets.filter((set) => set.id !== target?.id).map((set) => set.name),
      },
      opener,
    )
  }

  function namedDialogCurrent(target: NamedDialog): boolean {
    if (!mounted.current || dialogRef.current !== target || epochRef.current !== target.epoch)
      return false
    const current = readNamedWorkSets()
    return current.status === "ready" && current.revision === target.revision
  }

  function namedWrite(target: NamedDialog, mutation: WorkSetMutation): WorkSetWriteStatus {
    if (!namedDialogCurrent(target)) return "stale"
    const result = mutateNamedWorkSets(target.revision, mutation)
    updateNamed(readNamedWorkSets())
    if (result.status === "saved") selectSet(mutation.kind === "delete" ? null : result.id)
    return result.status
  }

  function commitNamedEdit(target: NamedDialog, name: string) {
    if (!target.target || (target.kind !== "rename" && target.kind !== "delete")) return "stale"
    const result = namedWrite(
      target,
      target.kind === "rename"
        ? { kind: "rename", id: target.target.id, name }
        : { kind: "delete", id: target.target.id },
    )
    if (result === "saved") {
      setAnnouncement({
        error: false,
        text: t(lang, target.kind === "delete" ? "namedWorkSetDeleted" : "namedWorkSetSaved"),
      })
      closeDialog()
    }
    return result
  }

  const namedCapture: NamedWorkSetCapture | undefined =
    namedDialog && (namedDialog.kind === "create" || namedDialog.kind === "replace")
      ? {
          kind: namedDialog.kind,
          name: namedDialog.target?.name ?? "",
          existingNames: namedDialog.existingNames,
          stale: namedStale,
          isCurrent: () => namedDialogCurrent(namedDialog),
          commit: (name, snapshot) =>
            namedDialog.kind === "create"
              ? namedWrite(namedDialog, { kind: "create", name, tabs: snapshot })
              : namedDialog.target
                ? namedWrite(namedDialog, {
                    kind: "replace",
                    id: namedDialog.target.id,
                    tabs: snapshot,
                  })
                : "stale",
        }
      : undefined

  async function save() {
    if (
      !legacy ||
      dialogRef.current ||
      launchDisabled ||
      savingRef.current ||
      candidates.length > SAVED_WORK_TABS_LIMIT
    )
      return
    savingRef.current = true
    setSaving(true)
    setAnnouncement(null)
    try {
      const stamps = await captureSavedWorkTabStamps(candidates)
      if (!mounted.current) return
      const snapshot = bindWorkTabStamps(candidates, stamps)
      const result = snapshot ? saveWorkTabs(snapshot) : "invalid"
      setSaved(readSavedWorkTabs())
      setAnnouncement({
        error: result !== "saved",
        text: t(lang, result === "saved" ? "savedWorkTabsSaved" : "savedWorkTabsSaveFailed"),
      })
    } catch {
      if (mounted.current)
        setAnnouncement({ error: true, text: t(lang, "savedWorkTabsVerificationFailed") })
    } finally {
      if (mounted.current) {
        savingRef.current = false
        setSaving(false)
      }
    }
  }

  function clear() {
    if (!legacy || dialogRef.current || savingRef.current) return
    const result = clearSavedWorkTabs()
    if (result === "cleared") headingRef.current?.focus({ preventScroll: true })
    setSaved(readSavedWorkTabs())
    setAnnouncement({
      error: result !== "cleared",
      text: t(lang, result === "cleared" ? "savedWorkTabsCleared" : "savedWorkTabsSaveFailed"),
    })
  }

  function remove(target: SavedWorkTab, button: HTMLButtonElement) {
    if (dialogRef.current || savingRef.current || selectionRef.current !== selectedId) return
    if (!legacy) {
      if (!selectedSet) return
      const current = verifyNamedView()
      if (!current) return
      const result = mutateNamedWorkSets(current.revision, {
        kind: "remove",
        id: selectedSet.id,
        tab: target,
      })
      if (document.activeElement === button && result.status === "saved")
        headingRef.current?.focus({ preventScroll: true })
      updateNamed(readNamedWorkSets())
      setAnnouncement({
        error: result.status !== "saved",
        text: t(
          lang,
          result.status === "saved"
            ? "savedWorkTabRemoved"
            : result.status === "stale"
              ? "namedWorkSetsChanged"
              : "namedWorkSetsSaveFailed",
        ),
      })
      return
    }
    const result = removeSavedWorkTab(target)
    if ((result === "removed" || result === "stale") && document.activeElement === button) {
      headingRef.current?.focus({ preventScroll: true })
    }
    setSaved(readSavedWorkTabs())
    setAnnouncement({
      error: result !== "removed",
      text: t(
        lang,
        result === "removed"
          ? "savedWorkTabRemoved"
          : result === "stale"
            ? "savedWorkTabChanged"
            : "savedWorkTabsSaveFailed",
      ),
    })
  }

  const rowCounts = new Map<string, number>()
  const rows = visibleTabs.map((target) => {
    const session = resolvedSessions.get(target) ?? null
    // Only confirmed, visible sessions may contribute a title or a path.
    const group = session
      ? JSON.stringify([displayKey(session.title), displayKey(target.cwd)])
      : null
    if (group !== null) rowCounts.set(group, (rowCounts.get(group) ?? 0) + 1)
    return { target, session, group }
  })

  return (
    <section
      aria-busy={saving}
      className="workspace-recent saved-work-tabs"
      aria-label={t(lang, "savedWorkTabs")}
    >
      <div className="workspace-recent-heading">
        <h2 ref={headingRef} tabIndex={-1}>
          {t(lang, "savedWorkTabs")}
        </h2>
      </div>
      <p>{t(lang, "savedWorkTabsDescription")}</p>
      {(candidates.length > 0 || named.sets.length > 0) && (
        <div className="named-work-sets-bar">
          {named.sets.length > 0 && (
            <label>
              <span>{t(lang, "namedWorkSets")}</span>
              <select
                className="named-work-sets-select"
                value={selectedSet ? String(selectedSet.id) : ""}
                disabled={saving || !!dialog}
                onChange={(event) => {
                  if (savingRef.current || dialogRef.current) return
                  const id = event.currentTarget.value
                  if (!id) {
                    selectSet(null)
                    setAnnouncement(null)
                    return
                  }
                  const current = verifyNamedView()
                  if (current?.sets.some((set) => String(set.id) === id)) {
                    selectSet(Number(id))
                    setAnnouncement(null)
                  }
                }}
              >
                <option value="">{t(lang, "namedWorkSetsLastList")}</option>
                {named.sets.map((set) => (
                  <option key={set.id} value={set.id}>
                    {t(lang, "namedWorkSetOption")
                      .replace("{count}", String(set.tabs.length))
                      .replace("{name}", () => set.name)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {candidates.length > 0 && (
            <button
              className="button secondary named-work-set-create"
              ref={(button) => {
                namedActionRefs.current.create = button
              }}
              type="button"
              aria-haspopup="dialog"
              disabled={
                launchDisabled ||
                saving ||
                !!dialog ||
                named.status !== "ready" ||
                named.sets.length >= NAMED_WORK_SETS_LIMIT
              }
              onKeyDown={ignoreRepeat}
              onClick={(event) => openNamedDialog("create", event.currentTarget)}
            >
              {t(lang, "namedWorkSetCreate")}
            </button>
          )}
        </div>
      )}
      {named.status !== "ready" && (
        <p>
          {t(lang, named.status === "invalid" ? "namedWorkSetsInvalid" : "savedWorkTabsStorage")}
        </p>
      )}
      {named.sets.length >= NAMED_WORK_SETS_LIMIT && <p>{t(lang, "namedWorkSetsLimit")}</p>}
      {legacy ? (
        <div
          className="saved-work-tabs-actions"
          key={dialog ? "actions:choosing" : "actions:ordinary"}
        >
          {candidates.length > 0 && (
            <button
              className="button secondary"
              disabled={
                launchDisabled ||
                saving ||
                !!dialog ||
                saved.status !== "ready" ||
                candidates.length > SAVED_WORK_TABS_LIMIT
              }
              onClick={() => void save()}
              type="button"
            >
              {t(lang, saved.tabs.length ? "savedWorkTabsReplace" : "savedWorkTabsSave").replace(
                "{count}",
                String(candidates.length),
              )}
            </button>
          )}
          {candidates.length > 1 && (
            <button
              ref={chooseRef}
              className="button secondary saved-work-tabs-choose"
              aria-haspopup="dialog"
              disabled={launchDisabled || saving || !!dialog || saved.status !== "ready"}
              onKeyDown={(event) => {
                if (event.key === "Enter" && event.repeat) event.preventDefault()
              }}
              onClick={openChooser}
              type="button"
            >
              {t(lang, "savedWorkTabsChoose")}
            </button>
          )}
          {(saved.tabs.length > 0 || saved.status === "invalid") && (
            <button
              className="button secondary"
              disabled={saving || !!dialog}
              onClick={clear}
              type="button"
            >
              {t(lang, "savedWorkTabsClear")}
            </button>
          )}
        </div>
      ) : (
        selectedSet && (
          <div
            className="saved-work-tabs-actions named-work-set-actions"
            key={`set:${selectedSet.id}:${named.status === "ready" ? named.generation : 0}:${epoch}`}
          >
            <button
              className="button secondary named-work-set-replace"
              ref={(button) => {
                namedActionRefs.current.replace = button
              }}
              type="button"
              aria-haspopup="dialog"
              disabled={launchDisabled || saving || !!dialog || !candidates.length}
              onKeyDown={ignoreRepeat}
              onClick={(event) => openNamedDialog("replace", event.currentTarget)}
            >
              {t(lang, "namedWorkSetReplace")}
            </button>
            <button
              className="button secondary named-work-set-rename"
              ref={(button) => {
                namedActionRefs.current.rename = button
              }}
              type="button"
              aria-haspopup="dialog"
              disabled={saving || !!dialog}
              onKeyDown={ignoreRepeat}
              onClick={(event) => openNamedDialog("rename", event.currentTarget)}
            >
              {t(lang, "namedWorkSetRename")}
            </button>
            <button
              className="button secondary named-work-set-delete"
              ref={(button) => {
                namedActionRefs.current.delete = button
              }}
              type="button"
              aria-haspopup="dialog"
              disabled={saving || !!dialog}
              onKeyDown={ignoreRepeat}
              onClick={(event) => openNamedDialog("delete", event.currentTarget)}
            >
              {t(lang, "namedWorkSetDelete")}
            </button>
          </div>
        )
      )}
      {!legacy && !visibleTabs.length && <p>{t(lang, "namedWorkSetEmpty")}</p>}
      {legacy && candidates.length > SAVED_WORK_TABS_LIMIT && (
        <p>{t(lang, "savedWorkTabsLimit").replace("{count}", String(SAVED_WORK_TABS_LIMIT))}</p>
      )}
      {legacy && saved.status !== "ready" && (
        <p>
          {t(lang, saved.status === "invalid" ? "savedWorkTabsInvalid" : "savedWorkTabsStorage")}
        </p>
      )}
      {announcement && <p role={announcement.error ? "alert" : "status"}>{announcement.text}</p>}
      {visibleTabs.length > 0 && (
        <ol
          className="recent-list saved-work-tabs-list"
          key={
            legacy
              ? dialog
                ? "list:choosing"
                : "list:ordinary"
              : `named:${selectedId}:${named.status === "ready" ? named.generation : 0}:${epoch}:${!!dialog}`
          }
        >
          {rows.map(({ target, session, group }, index) => {
            const showPath = group !== null && (rowCounts.get(group) ?? 0) > 1
            const position = showPath
              ? t(lang, "savedWorkTabPosition").replace("{position}", String(index + 1))
              : null
            const title = session?.title ?? t(lang, "savedWorkTabsMissing")
            const description = session
              ? `${title} · ${target.cwd}${position ? ` · ${position} · ${target.filePath}` : ""}`
              : `${title} (${index + 1})`
            const action = savedWorkTabAction(target, tabs)
            const label = t(
              lang,
              action.kind === "focus" ? "savedWorkTabsFocus" : "savedWorkTabsOpen",
            )
            return (
              <li className="recent-session" key={target.filePath}>
                <button
                  aria-label={session ? `${label}: ${description}` : undefined}
                  className="button secondary saved-work-tabs-resume"
                  disabled={
                    !session || launchDisabled || saving || !!dialog || action.kind === "blocked"
                  }
                  onKeyDown={legacy ? undefined : ignoreRepeat}
                  onClick={() => {
                    if (
                      dialogRef.current ||
                      savingRef.current ||
                      selectionRef.current !== selectedId
                    )
                      return
                    if (!legacy && !verifyNamedView()) return
                    onResume(target)
                  }}
                  type="button"
                >
                  <span className="recent-icon">
                    <Icon name={session ? "history" : "alert"} />
                  </span>
                  <span className="recent-copy">
                    <strong title={title}>{title}</strong>
                    {session && <small title={target.cwd}>{target.cwd}</small>}
                    {position && (
                      <small>
                        {position} · <bdi>{target.filePath}</bdi>
                      </small>
                    )}
                    {session && action.kind !== "resume" && (
                      <small>
                        {action.kind === "focus" ? label : t(lang, "savedWorkTabsAlreadyOpen")}
                      </small>
                    )}
                  </span>
                  {session && <Icon name="arrow" size={16} />}
                </button>
                <button
                  aria-label={`${t(lang, "savedWorkTabRemove")}: ${description}`}
                  className="button secondary saved-work-tabs-remove"
                  disabled={saving || !!dialog}
                  onKeyDown={legacy ? undefined : ignoreRepeat}
                  onClick={(event) => remove(target, event.currentTarget)}
                  title={t(lang, "savedWorkTabRemove")}
                  type="button"
                >
                  <Icon name="close" size={14} />
                </button>
              </li>
            )
          })}
        </ol>
      )}
      {chooser && (
        <SavedWorkTabsChooser
          key={chooser.serial}
          lang={lang}
          candidates={candidates}
          tabs={tabs}
          resolvedSessions={resolvedSessions}
          disabled={launchDisabled}
          revision={chooser.revision}
          namedSet={namedCapture}
          onClose={closeDialog}
          onSaved={() => {
            if (chooser.kind === "legacy") setSaved(readSavedWorkTabs())
            setAnnouncement({
              error: false,
              text: t(lang, chooser.kind === "legacy" ? "savedWorkTabsSaved" : "namedWorkSetSaved"),
            })
            closeDialog()
          }}
        />
      )}
      {namedDialog?.target && (namedDialog.kind === "rename" || namedDialog.kind === "delete") && (
        <NamedWorkSetEditDialog
          key={dialog?.serial}
          lang={lang}
          kind={namedDialog.kind}
          currentName={namedDialog.target.name}
          existingNames={namedDialog.existingNames}
          stale={namedStale}
          onClose={closeDialog}
          onCommit={(name) => commitNamedEdit(namedDialog, name)}
        />
      )}
    </section>
  )
}
