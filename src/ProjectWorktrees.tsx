import { useId, useLayoutEffect, useRef, useState } from "react"
import { writeText } from "@tauri-apps/plugin-clipboard-manager"
import {
  confirmProjectWorktreePath,
  listProjectWorktrees,
  type LinkedGitWorktree,
  type ProjectWorktreeCatalog,
} from "./api"
import { t, type Lang } from "./i18n"

type State =
  | { kind: "closed" | "loading" | "unavailable" }
  | { kind: "ready"; catalog: ProjectWorktreeCatalog; result: "idle" | "failed" | "copied" }

export function ProjectWorktrees({ workspacePath, lang }: { workspacePath: string; lang: Lang }) {
  const panelId = useId()
  const toggleButton = useRef<HTMLButtonElement>(null)
  const request = useRef(0)
  const copying = useRef(false)
  const [state, setState] = useState<State>({ kind: "closed" })
  const [copyingId, setCopyingId] = useState<string | null>(null)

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
    if (copying.current) return
    ++request.current
    setState({ kind: "closed" })
    toggleButton.current?.focus()
  }

  async function copy(row: LinkedGitWorktree, catalog: ProjectWorktreeCatalog) {
    if (copying.current) return
    copying.current = true
    const current = ++request.current
    setCopyingId(row.id)
    setState({ kind: "ready", catalog, result: "idle" })
    try {
      const confirmed = await confirmProjectWorktreePath(workspacePath, row)
      if (current !== request.current) return
      if (confirmed !== row.path) throw new Error("Unconfirmed worktree path")
      await writeText(confirmed)
      if (current === request.current) setState({ kind: "ready", catalog, result: "copied" })
    } catch {
      if (current === request.current) setState({ kind: "ready", catalog, result: "failed" })
    } finally {
      if (current === request.current) {
        copying.current = false
        setCopyingId(null)
      }
    }
  }

  return (
    <div
      className="project-worktrees"
      onKeyDown={(event) => {
        if (event.key === "Escape" && state.kind !== "closed" && !copying.current) {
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
        aria-disabled={copyingId !== null}
        onClick={() => (state.kind === "closed" ? void load() : close())}
      >
        {t(lang, "projectWorktreesTitle")}
      </button>
      <div id={panelId} hidden={state.kind === "closed"}>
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
            {copyingId !== null && <p role="status">{t(lang, "copying")}</p>}
            <ul className="project-worktree-list">
              {state.catalog.rows.map((row) => (
                <li key={row.id}>
                  <button
                    className="button secondary project-worktree-row"
                    aria-disabled={copyingId !== null}
                    aria-label={`${t(lang, "projectWorktreesCopy")}: ${row.branch ?? t(lang, "projectWorktreesDetached")}, ${row.path}`}
                    onClick={() => void copy(row, state.catalog)}
                    type="button"
                  >
                    <strong>{row.branch ?? t(lang, "projectWorktreesDetached")}</strong>
                    <span>{t(lang, "projectWorktreesCopy")}</span>
                    <span>{row.path}</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </div>
  )
}
