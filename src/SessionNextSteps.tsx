import { useId, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Icon } from "./Icon"
import { t, type Lang } from "./i18n"
import {
  mutateNextSteps,
  nextStepIdentityKey,
  NEXT_STEP_TEXT_LIMIT,
  readNextSteps,
  resolveNextSteps,
  SESSION_NEXT_STEPS_KEY,
  SESSION_NEXT_STEPS_LIMIT,
  validNextStepText,
  type ChangeNextSteps,
  type NextStepIdentity,
  type NextStepWrite,
  type NextStepsState,
} from "./sessionNextStepStore"
import type { SessionSummary, WorkspaceSummary } from "./types"
import "./SessionNextSteps.css"

export interface NextStepEdit {
  revision: string | null
  epoch: number
  text: string
  feedback?: NextStepWrite
}

export function useSessionNextSteps(scope: string | null, verifiedScope: string | null) {
  const [state, setState] = useState(readNextSteps)
  const epochRef = useRef(0)
  const [epoch, setEpoch] = useState(0)
  const [draft, setDraft] = useState<{ scope: string; edit: NextStepEdit } | null>(null)
  const activeScope = useRef({ scope, verifiedScope })
  useLayoutEffect(() => {
    activeScope.current = { scope, verifiedScope }
    // Temporary reader refreshes, errors and subviews can hide the editor,
    // not retarget it. A closed or changed active reader retires its private draft.
    setDraft((current) => (current && current.scope !== scope ? null : current))
  }, [scope, verifiedScope])
  useLayoutEffect(() => {
    const refresh = (event: StorageEvent) => {
      if (event.key !== SESSION_NEXT_STEPS_KEY && event.key !== null) return
      // The exact saved revision is not sufficient after an observed foreign ABA.
      epochRef.current += 1
      setEpoch(epochRef.current)
      setState(readNextSteps())
    }
    window.addEventListener("storage", refresh)
    return () => window.removeEventListener("storage", refresh)
  }, [])
  const change: ChangeNextSteps = (expected, expectedEpoch, mutation) => {
    const result =
      expectedEpoch !== epochRef.current ||
      (mutation.kind === "save" &&
        nextStepIdentityKey(mutation.identity) !== activeScope.current.verifiedScope)
        ? "stale"
        : mutateNextSteps(expected, mutation)
    // A failed read or uncertain write must not leave the old catalogue exposed.
    // Conversely, quota failure with a valid read keeps the actual records visible.
    const actual = readNextSteps()
    setState(actual)
    if (result !== "saved") return result
    if (actual.status !== "ready") return "unavailable"
    const saved = actual.notes.find(
      (note) => nextStepIdentityKey(note.identity) === nextStepIdentityKey(mutation.identity),
    )
    if (mutation.kind === "save" ? saved?.text !== mutation.text.trim() : saved !== undefined)
      return "stale"
    return "saved"
  }
  const editor = draft && draft.scope === scope ? draft.edit : null
  const setEditor = (edit: NextStepEdit | null) => {
    if (!scope || scope !== activeScope.current.scope) return
    setDraft(edit ? { scope, edit } : null)
  }
  return { state, epoch, change, retry: () => setState(readNextSteps()), editor, setEditor }
}

function feedback(lang: Lang, result: NextStepWrite) {
  return t(
    lang,
    {
      saved: "nextStepSaved",
      stale: "nextStepsChanged",
      limit: "nextStepsLimit",
      invalid: "nextStepInvalid",
      unavailable: "nextStepsUnavailable",
    }[result] as
      | "nextStepSaved"
      | "nextStepsChanged"
      | "nextStepsLimit"
      | "nextStepInvalid"
      | "nextStepsUnavailable",
  )
}

export function SessionNextStepEditor({
  identity,
  state,
  epoch,
  change,
  retry,
  editor,
  setEditor,
  lang,
}: {
  identity: NextStepIdentity
  state: NextStepsState
  epoch: number
  change: ChangeNextSteps
  retry: () => void
  editor: NextStepEdit | null
  setEditor: (edit: NextStepEdit | null) => void
  lang: Lang
}) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const key = nextStepIdentityKey(identity)
  const existing = state.notes.find((note) => nextStepIdentityKey(note.identity) === key)
  const [status, setStatus] = useState<NextStepWrite | null>(null)
  const finish = () => {
    setEditor(null)
    trigger.current?.focus({ preventScroll: true })
  }
  const save = () => {
    if (!editor || !validNextStepText(editor.text.trim())) return
    const result = change(editor.revision, editor.epoch, {
      kind: "save",
      identity,
      text: editor.text,
    })
    if (result === "saved") {
      setStatus(result)
      finish()
    } else setEditor({ ...editor, feedback: result })
  }
  const unavailable = state.status !== "ready"
  const atLimit = !existing && state.notes.length >= SESSION_NEXT_STEPS_LIMIT
  const notice = editor?.feedback ?? status
  const invalidInput = !!editor?.text && !validNextStepText(editor.text.trim())
  return (
    <div
      className={`session-next-step-editor${editor ? " is-open" : ""}`}
      onKeyDown={(event) => {
        if (
          !editor ||
          event.key !== "Escape" ||
          event.nativeEvent.isComposing ||
          event.keyCode === 229
        )
          return
        event.preventDefault()
        event.stopPropagation()
        setStatus(null)
        finish()
      }}
    >
      <button
        ref={trigger}
        className="button secondary next-step-trigger"
        type="button"
        aria-expanded={editor !== null}
        aria-controls={editor ? id : undefined}
        disabled={!editor && (unavailable || atLimit)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && event.repeat) event.preventDefault()
        }}
        onClick={() => {
          if (editor) {
            setStatus(null)
            finish()
            return
          }
          if (state.status !== "ready" || atLimit) return
          setStatus(null)
          setEditor({ revision: state.revision, epoch, text: existing?.text ?? "" })
        }}
      >
        <Icon name="edit" size={14} />
        {t(lang, existing ? "nextStepEdit" : "nextStepAdd")}
      </button>
      {editor && (
        <label className="next-step-label" htmlFor={`${id}-text`}>
          {t(lang, "nextStepLabel")}
        </label>
      )}
      {!editor && existing && (
        <span
          className="next-step-preview"
          tabIndex={0}
          role="group"
          aria-label={t(lang, "nextStepLabel")}
        >
          <bdi>{existing.text}</bdi>
        </span>
      )}
      {editor && (
        <div className="next-step-form" id={id}>
          <textarea
            id={`${id}-text`}
            rows={2}
            value={editor.text}
            aria-invalid={invalidInput || undefined}
            aria-describedby={`${id}-help${invalidInput ? ` ${id}-error` : ""}`}
            onChange={(event) => {
              setEditor({ ...editor, text: event.currentTarget.value, feedback: undefined })
              setStatus(null)
            }}
          />
          <div className="next-step-form-footer">
            <div className="next-step-form-messages">
              <small id={`${id}-help`}>
                {t(lang, "nextStepHelp")} ·{" "}
                {editor.text.length > NEXT_STEP_TEXT_LIMIT * 2
                  ? `>${NEXT_STEP_TEXT_LIMIT}`
                  : [...editor.text.trim()].length}
                /{NEXT_STEP_TEXT_LIMIT}
              </small>
              {invalidInput && (
                <small id={`${id}-error`} role="status">
                  {t(lang, "nextStepInvalid")}
                </small>
              )}
            </div>
            <div className="next-step-actions">
              <button
                type="button"
                className="button primary"
                disabled={!validNextStepText(editor.text.trim()) || unavailable}
                onClick={save}
              >
                {t(lang, "save")}
              </button>
              <button
                type="button"
                className="button secondary"
                onClick={() => {
                  setStatus(null)
                  finish()
                }}
              >
                {t(lang, "cancel")}
              </button>
            </div>
          </div>
        </div>
      )}
      {unavailable && (
        <button className="button secondary" type="button" onClick={retry}>
          {t(lang, "refresh")}
        </button>
      )}
      {(notice || unavailable || atLimit) && (
        <small role="status" className="next-step-feedback">
          {unavailable
            ? t(lang, "nextStepsUnavailable")
            : notice
              ? feedback(lang, notice)
              : t(lang, "nextStepsLimit")}
        </small>
      )}
    </div>
  )
}

export function SessionNextStepsPanel({
  state,
  epoch,
  change,
  retry,
  sessions,
  workspaces,
  onRead,
  lang,
}: {
  state: NextStepsState
  epoch: number
  change: ChangeNextSteps
  retry: () => void
  sessions: readonly SessionSummary[]
  workspaces: readonly WorkspaceSummary[]
  onRead: (identity: NextStepIdentity) => void
  lang: Lang
}) {
  const disclosure = useRef<HTMLElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [pending, setPending] = useState<{
    key: string
    revision: string | null
    epoch: number
  } | null>(null)
  const [status, setStatus] = useState<NextStepWrite | null>(null)
  const resolvedRows = useMemo(
    () =>
      expanded
        ? resolveNextSteps(
            state.notes.map((note) => note.identity),
            sessions,
            workspaces,
          )
        : [],
    [expanded, state.notes, sessions, workspaces],
  )
  if (!state.notes.length && state.status === "ready" && !status) return null
  return (
    <details className="recent-card session-next-steps" open={expanded}>
      <summary
        ref={disclosure}
        onKeyDown={(event) => {
          if (event.key === "Enter" && event.repeat) event.preventDefault()
        }}
        onClick={(event) => {
          event.preventDefault()
          if (expanded) setPending(null)
          setExpanded(!expanded)
        }}
      >
        {t(lang, "nextStepsTitle")} <span className="muted-count">{state.notes.length}</span>
      </summary>
      {expanded &&
        (state.status !== "ready" ? (
          <p role="status">
            {t(lang, "nextStepsUnavailable")}{" "}
            <button className="button secondary" type="button" onClick={retry}>
              {t(lang, "refresh")}
            </button>
          </p>
        ) : (
          <ul className="recent-list next-steps-list">
            {state.notes.map((note, index) => {
              const key = nextStepIdentityKey(note.identity)
              const resolved = resolvedRows[index]
              const confirming = pending?.key === key
              return (
                <li className="recent-session next-step-row" key={key}>
                  <div className="recent-copy">
                    {resolved ? (
                      <>
                        <strong>
                          <bdi>{note.text}</bdi>
                        </strong>
                        <small>
                          <bdi>{resolved.workspace.name}</bdi> · <bdi>{resolved.session.title}</bdi>
                        </small>
                        <small className="next-step-path">
                          <bdi>{resolved.workspace.path}</bdi> ·{" "}
                          <bdi>{resolved.session.filePath}</bdi>
                        </small>
                      </>
                    ) : (
                      <strong>
                        {t(lang, "nextStepUnavailableRow").replace("{number}", String(index + 1))}
                      </strong>
                    )}
                  </div>
                  <div className="next-step-actions">
                    <button
                      className="button secondary"
                      type="button"
                      disabled={!resolved}
                      aria-label={
                        resolved
                          ? `${t(lang, "transcriptRead")}: ${resolved.session.title} · ${resolved.session.filePath}`
                          : t(lang, "transcriptRead")
                      }
                      onClick={(event) => {
                        if (!resolved) return
                        event.currentTarget.focus({ preventScroll: true })
                        onRead(note.identity)
                      }}
                    >
                      {t(lang, "transcriptRead")}
                    </button>
                    <button
                      className="button secondary"
                      type="button"
                      aria-expanded={confirming}
                      aria-label={`${t(lang, "done")} (${index + 1})`}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && event.repeat) event.preventDefault()
                      }}
                      onClick={(event) => {
                        event.currentTarget.focus({ preventScroll: true })
                        setStatus(null)
                        setPending(confirming ? null : { key, revision: state.revision, epoch })
                      }}
                    >
                      {t(lang, "done")}
                    </button>
                    {confirming && (
                      <div
                        className="next-step-confirm"
                        onKeyDown={(event) => {
                          if (
                            event.key === "Escape" &&
                            !event.nativeEvent.isComposing &&
                            event.keyCode !== 229
                          ) {
                            event.preventDefault()
                            event.stopPropagation()
                            setPending(null)
                            disclosure.current?.focus({ preventScroll: true })
                          }
                        }}
                      >
                        <span>{t(lang, "nextStepRemoveConfirm")}</span>
                        <button
                          className="button secondary"
                          type="button"
                          onClick={() => {
                            if (!pending) return
                            const result = change(pending.revision, pending.epoch, {
                              kind: "remove",
                              identity: note.identity,
                            })
                            setStatus(result)
                            setPending(null)
                            disclosure.current?.focus({ preventScroll: true })
                          }}
                        >
                          {t(lang, "nextStepRemove")}
                        </button>
                        <button
                          className="button secondary"
                          type="button"
                          onClick={() => {
                            setPending(null)
                            disclosure.current?.focus({ preventScroll: true })
                          }}
                        >
                          {t(lang, "cancel")}
                        </button>
                      </div>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        ))}
      {expanded && status && (
        <p role="status">
          {t(
            lang,
            status === "saved"
              ? "nextStepRemoved"
              : status === "stale"
                ? "nextStepsChanged"
                : "nextStepsUnavailable",
          )}
        </p>
      )}
    </details>
  )
}
