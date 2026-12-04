import { useId, useLayoutEffect, useRef, useState } from "react"
import { writeText } from "@tauri-apps/plugin-clipboard-manager"
import {
  confirmProjectWorktreePath,
  listProjectWorktrees,
  type LinkedGitWorktree,
  type ProjectWorktreeCatalog,
  type WorktreeAddOutcome,
} from "./api"
import { t, type Lang } from "./i18n"
import { ProjectCheckout } from "./ProjectCheckout"

type State =
  | { kind: "closed" | "loading" | "unavailable" }
  | {
      kind: "ready"
      catalog: ProjectWorktreeCatalog
      result: "idle" | "failed" | "copied" | "addFailed" | WorktreeAddOutcome
    }

export type AddWorktree = (
  workspacePath: string,
  row: LinkedGitWorktree,
) => Promise<WorktreeAddOutcome>

export function ProjectWorktrees({
  workspacePath,
  lang,
  onAdd,
}: {
  workspacePath: string
  lang: Lang
  onAdd?: AddWorktree
}) {
  const panelId = useId()
  const toggleButton = useRef<HTMLButtonElement>(null)
  const request = useRef(0)
  const operation = useRef(false)
  const [state, setState] = useState<State>({ kind: "closed" })
  const [pending, setPending] = useState<"copy" | "add" | null>(null)

  useLayoutEffect(
    () => () => {
      ++request.current
    },
    [workspacePath],
  )

  async function load() {
    const current = ++request.current
    setState({ kind: "loading" })
    try {
      const catalog = await listProjectWorktrees(workspacePath)
      if (current === request.current) setState({ kind: "ready", catalog, result: "idle" })
    } catch {
      if (current === request.current) setState({ kind: "unavailable" })
    }
  }

  function close() {
    if (operation.current) return
    ++request.current
    setState({ kind: "closed" })
    toggleButton.current?.focus()
  }

  async function run(
    kind: "copy" | "add",
    row: LinkedGitWorktree,
    catalog: ProjectWorktreeCatalog,
  ) {
    if (operation.current || (kind === "add" && !onAdd)) return
    operation.current = true
    const current = ++request.current
    setPending(kind)
    setState({ kind: "ready", catalog, result: "idle" })
    try {
      if (kind === "add" && onAdd) {
        const result = await onAdd(workspacePath, row)
        if (current === request.current) setState({ kind: "ready", catalog, result })
        return
      }
      const confirmed = await confirmProjectWorktreePath(workspacePath, row)
      if (current !== request.current) return
      if (confirmed !== row.path) throw new Error("Unconfirmed worktree path")
      await writeText(confirmed)
      if (current === request.current) setState({ kind: "ready", catalog, result: "copied" })
    } catch {
      if (current === request.current)
        setState({ kind: "ready", catalog, result: kind === "add" ? "addFailed" : "failed" })
    } finally {
      if (current === request.current) {
        operation.current = false
        setPending(null)
      }
    }
  }

  return (
    <div
      className="project-worktrees"
      onKeyDown={(event) => {
        if (event.key === "Escape" && state.kind !== "closed") {
          event.stopPropagation()
          close()
        }
      }}
    >
      <button
        ref={toggleButton}
        type="button"
        className="button secondary"
        aria-expanded={state.kind !== "closed"}
        aria-controls={panelId}
        aria-disabled={pending !== null}
        onClick={() => (state.kind === "closed" ? void load() : close())}
      >
        {t(lang, "projectWorktreesTitle")}
      </button>
      <div id={panelId} hidden={state.kind === "closed"}>
        {state.kind !== "closed" && (
          <ProjectCheckout key={workspacePath} workspacePath={workspacePath} lang={lang} />
        )}
        {state.kind === "loading" && <p role="status">{t(lang, "projectWorktreesLoading")}</p>}
        {state.kind === "unavailable" && (
          <p role="status">{t(lang, "projectWorktreesUnavailable")}</p>
        )}
        {state.kind === "ready" && (
          <>
            {state.catalog.rows.length === 0 && !state.catalog.partial && (
              <p>{t(lang, "projectWorktreesEmpty")}</p>
            )}
            {state.catalog.partial && <p>{t(lang, "projectWorktreesPartial")}</p>}
            {state.catalog.rows.length > 0 && <p>{t(lang, "projectWorktreesHint")}</p>}
            {state.result === "failed" && (
              <p role="status">{t(lang, "projectWorktreesCopyError")}</p>
            )}
            {state.result === "copied" && <p role="status">{t(lang, "clipboardCopied")}</p>}
            {state.result === "addFailed" && (
              <p role="status">{t(lang, "projectWorktreesAddError")}</p>
            )}
            {state.result === "added" && <p role="status">{t(lang, "projectWorktreesAdded")}</p>}
            {state.result === "alreadyAdded" && (
              <p role="status">{t(lang, "projectWorktreesAlreadyAdded")}</p>
            )}
            {state.result === "busy" && <p role="status">{t(lang, "projectWorktreesBusy")}</p>}
            {state.result === "removed" && (
              <p role="status">{t(lang, "projectWorktreesRemoved")}</p>
            )}
            {state.result === "savedNeedsRefresh" && (
              <p role="status">{t(lang, "projectWorktreesRefresh")}</p>
            )}
            {state.result === "limitReached" && (
              <p role="status">{t(lang, "projectWorktreesLimit")}</p>
            )}
            {pending !== null && (
              <p role="status">
                {t(lang, pending === "add" ? "projectWorktreesAdding" : "copying")}
              </p>
            )}
            <ul className="project-worktree-list">
              {state.catalog.rows.map((row) => (
                <li key={row.id} className={onAdd ? "project-worktree-actions" : undefined}>
                  <button
                    className="button secondary project-worktree-row"
                    aria-disabled={pending !== null}
                    aria-label={`${t(lang, "projectWorktreesCopy")}: ${row.branch ?? t(lang, "projectWorktreesDetached")}, ${row.path}`}
                    onClick={() => void run("copy", row, state.catalog)}
                    type="button"
                  >
                    <strong>{row.branch ?? t(lang, "projectWorktreesDetached")}</strong>
                    <span>{t(lang, "projectWorktreesCopy")}</span>
                    <span>{row.path}</span>
                  </button>
                  {onAdd && (
                    <button
                      type="button"
                      className="button secondary project-worktree-add"
                      aria-disabled={pending !== null}
                      aria-label={`${t(lang, "projectWorktreesAdd")}: ${row.branch ?? t(lang, "projectWorktreesDetached")}, ${row.path}`}
                      onClick={() => void run("add", row, state.catalog)}
                    >
                      {t(lang, "projectWorktreesAdd")}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </div>
  )
}
